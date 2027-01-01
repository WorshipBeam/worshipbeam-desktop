//! Whole song libraries, one SQLite file per language, downloaded on request and merged into the user's own
//! library. The list (`libraries.json`) and the files are the ones the mobile apps download.
//!
//! A downloaded song is an ordinary song. It stays marked `pristine` until the user changes it (a trigger clears
//! the mark, see `songs::migrate`), and only pristine songs are refreshed by a later download.

use crate::db::{nfc, open_readonly};
use crate::songs::{self, SongInput};
use crate::{err, Dbs};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const BASE: &str = "https://cdn.worshipbeam.com/";
/// The newest file layout this app reads (`PRAGMA user_version`), set by the script that publishes the files.
const FORMAT_VERSION: i64 = 1;
const MAX_LIST_BYTES: u64 = 64 * 1024;
/// A library is a few tens of MB; anything bigger than this is refused.
const MAX_FILE_BYTES: u64 = 200 * 1024 * 1024;

#[derive(Deserialize)]
struct Listed {
    code: String,
    name: String,
    file: String,
}

#[derive(Deserialize)]
struct List {
    libraries: Vec<Listed>,
}

#[derive(Serialize)]
pub struct SongLibrary {
    code: String,
    name: String,
    /// In bytes; 0 when the server does not say.
    size: u64,
    /// "none", "downloaded" or "update".
    state: &'static str,
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Imported {
    added: usize,
    updated: usize,
}

#[derive(Serialize, Clone)]
struct Progress {
    code: String,
    /// "download" (`done` and `total` are bytes) or "add" (songs).
    stage: &'static str,
    done: u64,
    total: u64,
}

fn agent() -> ureq::Agent {
    // The CDN never redirects, so nothing is followed.
    ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(30)).build()
}

fn request(method: &str, file: &str) -> Result<ureq::Response, String> {
    // "identity": the real size and fingerprint, not those of a compressed copy.
    match agent().request(method, &format!("{BASE}{file}")).set("Accept-Encoding", "identity").call() {
        Ok(resp) if resp.status() == 200 => Ok(resp),
        Ok(_) => Err("The song server sent an unexpected answer.".into()),
        Err(ureq::Error::Status(code, _)) => Err(format!("The song server had a problem ({code}). Try again later.")),
        Err(_) => Err("Could not reach the song server. Check your internet connection.".into()),
    }
}

/// A language code and a plain file name, so nothing from the list can point somewhere else.
fn usable(l: &Listed) -> bool {
    let code = (2..=8).contains(&l.code.len()) && l.code.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
    let file = l.file.strip_suffix(".db").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    code && file && !l.name.trim().is_empty() && l.name.chars().count() <= 60
}

fn fetch_list() -> Result<Vec<Listed>, String> {
    let resp = request("GET", "libraries.json")?;
    let list: List = serde_json::from_reader(resp.into_reader().take(MAX_LIST_BYTES)).map_err(|_| "The song list was not understood.".to_string())?;
    Ok(list.libraries.into_iter().filter(usable).collect())
}

/// The server's fingerprint of a file. A compressing server marks the same file's ETag as weak ("W/").
fn etag(resp: &ureq::Response) -> Option<String> {
    resp.header("etag").map(|e| e.strip_prefix("W/").unwrap_or(e).to_string())
}

/// The fingerprint of the file last downloaded for a language, while songs in that language are still there.
fn downloaded(conn: &Connection, code: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT etag FROM downloads WHERE code=?1 AND EXISTS (SELECT 1 FROM songs WHERE lang=?1)",
        [code],
        |r| r.get(0),
    )
    .optional()
}

/// What can be downloaded, and what the library already has of it.
#[tauri::command]
pub async fn song_libraries(app: AppHandle) -> Result<Vec<SongLibrary>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let listed = fetch_list()?;
        // A file that cannot be asked about still shows, without a size.
        let asked: Vec<(Option<String>, u64)> = listed
            .iter()
            .map(|l| request("HEAD", &l.file).map_or((None, 0), |r| (etag(&r), r.header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0))))
            .collect();
        let dbs = app.state::<Dbs>();
        let conn = dbs.songs.lock().map_err(err)?;
        listed
            .into_iter()
            .zip(asked)
            .map(|(l, (tag, size))| {
                let state = match downloaded(&conn, &l.code).map_err(err)? {
                    None => "none",
                    Some(have) if tag.is_some_and(|t| t != have) => "update",
                    Some(_) => "downloaded",
                };
                Ok(SongLibrary { code: l.code, name: l.name, size, state })
            })
            .collect()
    })
    .await
    .map_err(err)?
}

/// Writes the file to `part` and answers with its fingerprint.
fn download(app: &AppHandle, code: &str, file: &str, part: &Path) -> Result<String, String> {
    let resp = request("GET", file)?;
    let tag = etag(&resp).unwrap_or_default();
    let total: u64 = resp.header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    let too_big = || "That file is larger than a song library should be, so it was not downloaded.".to_string();
    if total > MAX_FILE_BYTES {
        return Err(too_big());
    }
    let mut reader = resp.into_reader().take(MAX_FILE_BYTES + 1);
    let mut out = std::fs::File::create(part).map_err(err)?;
    let mut buf = vec![0u8; 64 * 1024];
    let (mut done, mut last_sent) = (0u64, 0u64);
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("Download failed: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(err)?;
        done += n as u64;
        if done > MAX_FILE_BYTES {
            return Err(too_big());
        }
        if done - last_sent >= 256 * 1024 {
            last_sent = done;
            let _ = app.emit("songs:progress", Progress { code: code.into(), stage: "download", done, total });
        }
    }
    out.flush().map_err(err)?;
    if total > 0 && done != total {
        return Err("The download stopped part way. Try again.".into());
    }
    let _ = app.emit("songs:progress", Progress { code: code.into(), stage: "download", done, total: done });
    Ok(tag)
}

struct Row {
    id: i64,
    input: SongInput,
    search_text: Option<String>,
    updated_at: Option<String>,
}

/// The songs of a downloaded file. Its ids are the catalog ids that online search uses.
fn read_file(path: &Path) -> Result<Vec<Row>, String> {
    let bad = |_| "The downloaded file is not a valid song library.".to_string();
    let conn = open_readonly(path).map_err(bad)?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(bad)?;
    if version > FORMAT_VERSION {
        return Err("These songs need a newer version of WorshipBeam. Update the app and try again.".into());
    }
    if version != FORMAT_VERSION {
        return Err("The downloaded file is not a valid song library.".into());
    }
    let mut st = conn
        .prepare("SELECT id, title, lang, body, author, key, tags, updated_at, search_text, tempo, time_signature, links FROM songs ORDER BY id")
        .map_err(bad)?;
    let rows = st
        .query_map([], |r| {
            Ok(Row {
                id: r.get(0)?,
                input: SongInput { title: r.get(1)?, lang: r.get(2)?, body: r.get(3)?, stanzas: None, author: r.get(4)?, key: r.get(5)?, tags: r.get(6)?, tempo: r.get(9)?, time_signature: r.get(10)?, links: r.get(11)?, search_extra: None },
                updated_at: r.get(7)?,
                search_text: r.get(8)?,
            })
        })
        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
        .map_err(bad)?;
    if rows.is_empty() {
        return Err("The downloaded file has no songs.".into());
    }
    Ok(rows)
}

/// Merges a file's songs into the library, all or nothing. New songs are added, pristine ones are refreshed, and
/// songs the user made or changed are left alone.
fn merge(conn: &Connection, rows: Vec<Row>, progress: impl Fn(usize, usize)) -> Result<Imported, String> {
    let tx = conn.unchecked_transaction().map_err(err)?;
    let mut result = Imported::default();
    // Into a nearly empty library it is quicker to add the songs without indexing each one, then build the search
    // index once. (Songs added here are not changed again before that.)
    let few: bool = tx.query_row("SELECT count(*) < 500 FROM songs", [], |r| r.get(0)).map_err(err)?;
    let trigger: Option<String> = if few && rows.len() >= 500 {
        tx.query_row("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='songs_ai'", [], |r| r.get(0)).optional().map_err(err)?
    } else {
        None
    };
    if trigger.is_some() {
        tx.execute_batch("DROP TRIGGER songs_ai").map_err(err)?;
    }
    let total = rows.len();
    for (at, row) in rows.into_iter().enumerate() {
        if at % 100 == 0 {
            progress(at, total);
        }
        // A song the editor would refuse is skipped rather than failing the rest.
        let Ok(s) = songs::clean(row.input) else { continue };
        let search = row.search_text.map(|t| nfc(&t)).unwrap_or_else(|| songs::search_text(&s));
        let links = s.links.clone().filter(|l| !l.is_empty());
        let known: Option<(i64, bool, String, String)> = tx
            .prepare_cached("SELECT id, IFNULL(pristine, 0), title, body FROM songs WHERE cloud_id=?")
            .and_then(|mut st| st.query_row([row.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional())
            .map_err(err)?;
        if let Some((id, pristine, title, body)) = known {
            if !pristine {
                continue;
            }
            // A catalog id can be used again after a song is deleted there. A different song has a different
            // title and different lyrics: the old one keeps its place and the new one is added beside it.
            if title == s.title || body == s.body {
                let changed = tx
                    .prepare_cached(
                        "UPDATE songs SET title=?2, lang=?3, body=?4, author=?5, key=?6, tags=?7, tempo=?8, time_signature=?9, media_url=?10, search_text=?11, updated_at=?12
                         WHERE id=?1 AND (title IS NOT ?2 OR lang IS NOT ?3 OR body IS NOT ?4 OR author IS NOT ?5 OR key IS NOT ?6 OR tags IS NOT ?7
                           OR tempo IS NOT ?8 OR time_signature IS NOT ?9 OR media_url IS NOT ?10 OR search_text IS NOT ?11)",
                    )
                    .and_then(|mut st| st.execute(params![id, s.title, s.lang, s.body, s.author, s.key, s.tags, s.tempo, s.time_signature, links, search, row.updated_at]))
                    .map_err(err)?;
                if changed > 0 {
                    // The update just cleared the mark; this was not the user's change.
                    tx.execute("UPDATE songs SET pristine=1 WHERE id=?", [id]).map_err(err)?;
                    result.updated += 1;
                }
                continue;
            }
            tx.execute("UPDATE songs SET cloud_id=NULL, pristine=0 WHERE id=?", [id]).map_err(err)?;
        }
        // The same song already in the library (added from a file, say) is not added twice.
        let same: Option<i64> = tx
            .prepare_cached("SELECT id FROM songs WHERE title=?1 AND lang=?2 AND body=?3 LIMIT 1")
            .and_then(|mut st| st.query_row(params![s.title, s.lang, s.body], |r| r.get(0)).optional())
            .map_err(err)?;
        if let Some(id) = same {
            tx.execute("UPDATE songs SET cloud_id=?1 WHERE id=?2 AND cloud_id IS NULL", params![row.id, id]).map_err(err)?;
            continue;
        }
        tx.prepare_cached(
            "INSERT INTO songs (title, lang, body, author, key, tags, tempo, time_signature, media_url, search_text, updated_at, cloud_id, pristine)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1)",
        )
        .and_then(|mut st| st.execute(params![s.title, s.lang, s.body, s.author, s.key, s.tags, s.tempo, s.time_signature, links, search, row.updated_at, row.id]))
        .map_err(err)?;
        result.added += 1;
    }
    progress(total, total);
    if let Some(sql) = trigger {
        tx.execute_batch("INSERT INTO songs_fts(songs_fts) VALUES('rebuild')").map_err(err)?;
        tx.execute_batch(&sql).map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(result)
}

/// Downloads one language's songs (or a newer file of them) and merges them into the library.
#[tauri::command]
pub async fn download_song_library(app: AppHandle, s: State<'_, Dbs>, code: String) -> Result<Imported, String> {
    static BUSY: AtomicBool = AtomicBool::new(false);
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("Songs are already being downloaded.".into());
    }
    let part = s.songs_paths.0.with_file_name("library-download.part");
    let path = part.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<Imported, String> {
        let listed = fetch_list()?.into_iter().find(|l| l.code == code).ok_or("Those songs are no longer offered.")?;
        let tag = download(&app, &code, &listed.file, &path)?;
        let rows = read_file(&path)?;
        let dbs = app.state::<Dbs>();
        let conn = dbs.songs.lock().map_err(err)?;
        let result = merge(&conn, rows, |done, total| {
            let _ = app.emit("songs:progress", Progress { code: code.clone(), stage: "add", done: done as u64, total: total as u64 });
        })?;
        conn.execute("INSERT OR REPLACE INTO downloads (code, etag) VALUES (?1, ?2)", params![code, tag]).map_err(err)?;
        Ok(result)
    })
    .await
    .map_err(err);
    let _ = std::fs::remove_file(&part);
    BUSY.store(false, Ordering::SeqCst);
    result?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> Connection {
        songs::open_user_library(Path::new(":memory:"), Path::new("/nowhere")).unwrap()
    }

    fn row(id: i64, title: &str, body: &str) -> Row {
        Row { id, input: SongInput { title: title.into(), lang: "ml".into(), body: body.into(), stanzas: None, author: None, key: None, tempo: None, time_signature: None, search_extra: None, tags: None, links: None }, search_text: None, updated_at: Some("2026-01-01 00:00:00".into()) }
    }

    fn body_of(c: &Connection, title: &str) -> String {
        c.query_row("SELECT body FROM songs WHERE title=?", [title], |r| r.get(0)).unwrap()
    }

    #[test]
    fn a_download_adds_songs_once_and_they_are_searchable() {
        let c = library();
        assert_eq!(merge(&c, vec![row(1, "ദൈവം", "ദൈവം സ്നേഹം"), row(2, "அன்பு", "அன்பின் தேவன்")], |_, _| {}).unwrap(), Imported { added: 2, updated: 0 });
        assert_eq!(merge(&c, vec![row(1, "ദൈവം", "ദൈവം സ്നേഹം"), row(2, "அன்பு", "அன்பின் தேவன்")], |_, _| {}).unwrap(), Imported::default());
        assert_eq!(songs::search(&c, "സ്നേഹം", None, 10).unwrap().len(), 1);
        assert_eq!(songs::search(&c, "தேவன்", None, 10).unwrap().len(), 1);
    }

    #[test]
    fn an_update_refreshes_untouched_songs_and_keeps_edited_ones() {
        let c = library();
        merge(&c, vec![row(1, "One", "old one"), row(2, "Two", "old two")], |_, _| {}).unwrap();
        let id: i64 = c.query_row("SELECT id FROM songs WHERE title='Two'", [], |r| r.get(0)).unwrap();
        songs::update(&c, id, row(2, "Two", "my words").input).unwrap();
        assert_eq!(merge(&c, vec![row(1, "One", "new one"), row(2, "Two", "new two")], |_, _| {}).unwrap(), Imported { added: 0, updated: 1 });
        assert_eq!((body_of(&c, "One"), body_of(&c, "Two")), ("new one".into(), "my words".into()));
        // A refreshed song is still untouched, so the next update reaches it too.
        assert_eq!(merge(&c, vec![row(1, "One", "newer one")], |_, _| {}).unwrap().updated, 1);
    }

    #[test]
    fn saving_a_song_unchanged_keeps_it_updating() {
        let c = library();
        merge(&c, vec![row(1, "One", "#Chorus\nfirst line\nsecond line\n\n#Verse\nthird")], |_, _| {}).unwrap();
        let id: i64 = c.query_row("SELECT id FROM songs", [], |r| r.get(0)).unwrap();
        // The same words as the editor writes them back.
        songs::update(&c, id, row(1, "One", "#Chorus\nfirst line  \nsecond line\n\n\n#Verse 1\nthird").input).unwrap();
        assert_eq!(merge(&c, vec![row(1, "One", "#Chorus\nnew line")], |_, _| {}).unwrap().updated, 1);
        songs::update(&c, id, row(1, "One", "#Chorus\nmy line").input).unwrap();
        assert_eq!(merge(&c, vec![row(1, "One", "#Chorus\nnewer line")], |_, _| {}).unwrap().updated, 0);
    }

    #[test]
    fn a_reused_catalog_id_adds_a_song_instead_of_replacing_one() {
        let c = library();
        merge(&c, vec![row(1, "Gone", "gone words")], |_, _| {}).unwrap();
        assert_eq!(merge(&c, vec![row(1, "Other", "other words")], |_, _| {}).unwrap(), Imported { added: 1, updated: 0 });
        assert_eq!(body_of(&c, "Gone"), "gone words");
    }

    #[test]
    fn a_song_already_there_is_not_added_twice() {
        let c = library();
        let mine = songs::create(&c, row(0, "Mine", "same words").input).unwrap();
        assert_eq!(merge(&c, vec![row(9, "Mine", "same words")], |_, _| {}).unwrap(), Imported::default());
        assert_eq!(songs::cloud_ids(&c, &[9]).unwrap()[&9], mine);
    }

    #[test]
    fn a_whole_library_is_indexed_and_later_songs_are_too() {
        let c = library();
        let rows = (1..=600).map(|n| row(n, &format!("Song {n}"), "ദൈവം")).collect();
        assert_eq!(merge(&c, rows, |_, _| {}).unwrap().added, 600);
        assert_eq!(songs::search(&c, "ദൈവം", None, 1000).unwrap().len(), 600);
        songs::create(&c, row(0, "Later", "അൻപ്").input).unwrap();
        assert_eq!(songs::search(&c, "അൻപ്", None, 10).unwrap().len(), 1);
        c.execute_batch("INSERT INTO songs_fts(songs_fts, rank) VALUES('integrity-check', 1)").unwrap();
    }

    #[test]
    fn only_plain_names_from_the_list_are_used() {
        let listed = |code: &str, file: &str| Listed { code: code.into(), name: "X".into(), file: file.into() };
        assert!(usable(&listed("ml", "malayalam.db")));
        for (code, file) in [("ml", "../x.db"), ("ml", "https://elsewhere/x.db"), ("ml", "x.exe"), ("ml", ".db"), ("M1", "x.db")] {
            assert!(!usable(&listed(code, file)), "{code} {file}");
        }
    }

    #[test]
    #[ignore = "needs the internet and the published files"]
    fn the_published_library_downloads_and_merges() {
        let listed = fetch_list().unwrap();
        let path = std::env::temp_dir().join("worshipbeam-library-test.db");
        let mut out = std::fs::File::create(&path).unwrap();
        std::io::copy(&mut request("GET", &listed[0].file).unwrap().into_reader(), &mut out).unwrap();
        let rows = read_file(&path).unwrap();
        let count = rows.len();
        let c = library();
        let started = std::time::Instant::now();
        let imported = merge(&c, rows, |_, _| {}).unwrap();
        println!("{count} songs, {imported:?} in {:?}", started.elapsed());
        let _ = std::fs::remove_file(path);
    }
}
