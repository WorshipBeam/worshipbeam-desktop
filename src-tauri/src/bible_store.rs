//! Bibles that are not bundled: listed from the online catalog and downloaded on request.
//! A downloaded Bible is an ordinary `<id>.sqlite` in the app data folder, so it works offline afterwards.

use crate::{err, open_bible, Dbs};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

const CATALOG_URL: &str = "https://api.testamentbible.com/v1/bibles";
const CATALOG_HOST_PREFIX: &str = "https://api.testamentbible.com/";
const DOWNLOAD_HOST_PREFIX: &str = "https://cdn.testamentbible.com/";

/// Bibles in the catalog that the app does not offer (for now).
const NOT_OFFERED: &[&str] = &["engerv"];

#[derive(Deserialize)]
struct Remote {
    title: String,
    abbreviation: Option<String>,
    language: String,
    revision: Option<i64>,
    downloadable: Option<bool>,
    download_url: Option<String>,
}

#[derive(Serialize)]
pub struct RemoteBible {
    id: String,
    name: String,
    abbr: String,
    lang: String,
    revision: i64,
}

#[derive(Serialize, Clone)]
struct Progress {
    id: String,
    done: u64,
    total: u64,
}

fn agent() -> ureq::Agent {
    // Redirects are followed by hand (see `get`), so they can only go to our own hosts.
    ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(30)).build()
}

/// A Bible file is a few tens of MB; anything bigger than this is refused.
const MAX_BIBLE_BYTES: u64 = 200 * 1024 * 1024;

/// Only our own hosts, over HTTPS.
fn trusted(url: &str) -> bool {
    url.starts_with(CATALOG_HOST_PREFIX) || url.starts_with(DOWNLOAD_HOST_PREFIX)
}

/// GET that follows a few redirects, but only to trusted hosts.
fn get(url: &str) -> Result<ureq::Response, String> {
    let mut url = url.to_string();
    for _ in 0..4 {
        if !trusted(&url) {
            return Err("The server sent us somewhere we do not trust.".into());
        }
        let resp = agent().get(&url).call().map_err(|e| format!("Could not reach the Bible server: {e}"))?;
        if (300..400).contains(&resp.status()) {
            url = resp.header("location").ok_or("The server sent a bad redirect.")?.to_string();
            continue;
        }
        return Ok(resp);
    }
    Err("The server redirected too many times.".into())
}

/// The file name (without `.sqlite`) is the Bible's id. Only plain names on our download host are accepted.
fn id_from_url(url: &str) -> Option<String> {
    let name = url.strip_prefix(DOWNLOAD_HOST_PREFIX)?.rsplit('/').next()?.strip_suffix(".sqlite")?;
    (!name.is_empty() && name != "crossrefs" && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')).then(|| name.to_string())
}

fn fetch_catalog() -> Result<Vec<Remote>, String> {
    let resp = get(CATALOG_URL).map_err(|e| format!("Could not reach the Bible catalog: {e}"))?;
    serde_json::from_reader(resp.into_reader().take(4 * 1024 * 1024)).map_err(|e| format!("The Bible catalog was not understood: {e}"))
}

fn downloadable(r: &Remote) -> Option<(String, &str)> {
    let url = r.download_url.as_deref()?;
    let id = id_from_url(url)?;
    (!NOT_OFFERED.contains(&id.as_str())).then_some(())?;
    (r.downloadable.unwrap_or(false)).then_some(())?;
    Some((id, url))
}

/// Bibles offered online, each with the id it will have once downloaded.
#[tauri::command]
pub async fn remote_bibles() -> Result<Vec<RemoteBible>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        Ok(fetch_catalog()?
            .iter()
            .filter_map(|r| {
                let (id, _) = downloadable(r)?;
                let abbr = r.abbreviation.clone().unwrap_or_else(|| id.to_uppercase());
                Some(RemoteBible { id, name: r.title.clone(), abbr, lang: crate::lang_code(&r.language).into(), revision: r.revision.unwrap_or(0) })
            })
            .collect())
    })
    .await
    .map_err(err)?
}

fn download(app: &AppHandle, id: &str, url: &str, part: &std::path::Path) -> Result<(), String> {
    let resp = get(url)?;
    let total: u64 = resp.header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if total > MAX_BIBLE_BYTES {
        return Err("That file is larger than a Bible should be, so it was not downloaded.".into());
    }
    let mut reader = resp.into_reader().take(MAX_BIBLE_BYTES + 1);
    let mut file = std::fs::File::create(part).map_err(err)?;
    let mut buf = vec![0u8; 64 * 1024];
    let (mut done, mut last_sent) = (0u64, 0u64);
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("Download failed: {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(err)?;
        done += n as u64;
        if done > MAX_BIBLE_BYTES {
            return Err("That file is larger than a Bible should be, so it was not downloaded.".into());
        }
        if done - last_sent >= 256 * 1024 {
            last_sent = done;
            let _ = app.emit("bible:progress", Progress { id: id.into(), done, total });
        }
    }
    file.flush().map_err(err)?;
    let _ = app.emit("bible:progress", Progress { id: id.into(), done, total: done });
    Ok(())
}

/// A downloaded file must be a whole Bible: the expected tables, some verses, and an intact database.
pub(crate) fn check_bible_file(path: &std::path::Path) -> Result<(), String> {
    let bad = || "The downloaded file is not a valid Bible".to_string();
    let (_, conn) = open_bible(path, true).ok_or_else(bad)?;
    let conn = conn.lock().map_err(err)?;
    for table in ["books", "verses"] {
        let found: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", [table], |r| r.get(0)).map_err(|_| bad())?;
        if found == 0 {
            return Err(bad());
        }
    }
    let verses: i64 = conn.query_row("SELECT count(*) FROM verses", [], |r| r.get(0)).map_err(|_| bad())?;
    let state: String = conn.query_row("PRAGMA quick_check(1)", [], |r| r.get(0)).map_err(|_| bad())?;
    if verses == 0 || state != "ok" {
        return Err(bad());
    }
    Ok(())
}

/// Online Bibles carry an HTML copy of every verse (`versecontents`) that the app never reads. This removes it and
/// gives the space back. Returns whether the file was changed; a file without that column is left alone.
pub(crate) fn slim(path: &std::path::Path) -> rusqlite::Result<bool> {
    let conn = rusqlite::Connection::open(path)?;
    let has: i64 = conn.query_row("SELECT count(*) FROM pragma_table_info('verses') WHERE name='versecontents'", [], |r| r.get(0))?;
    if has == 0 {
        return Ok(false);
    }
    conn.execute_batch("PRAGMA journal_mode=DELETE; ALTER TABLE verses DROP COLUMN versecontents; VACUUM;")?;
    Ok(true)
}

/// Leftovers of downloads that were interrupted (the app closed or crashed part way).
pub fn clean_leftovers(dir: &std::path::Path) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if matches!(path.extension().and_then(|e| e.to_str()), Some("part" | "old")) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Marks a Bible as being downloaded, so two downloads of it cannot run at once.
struct Busy<'a>(&'a Dbs, String);
impl<'a> Busy<'a> {
    fn start(s: &'a Dbs, id: &str) -> Result<Self, String> {
        if !s.downloading.lock().map_err(err)?.insert(id.to_string()) {
            return Err("That Bible is already being downloaded.".into());
        }
        Ok(Busy(s, id.to_string()))
    }
}
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        if let Ok(mut set) = self.0.downloading.lock() {
            set.remove(&self.1);
        }
    }
}

/// Puts an opened Bible into the lists the rest of the app reads.
fn register(s: &Dbs, id: &str, version: crate::BibleVersion, conn: crate::BibleConn) -> Result<(), String> {
    s.bibles.write().map_err(err)?.insert(id.to_string(), conn);
    let mut versions = s.versions.write().map_err(err)?;
    versions.retain(|v| v.id != id);
    versions.push(version);
    versions.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(())
}

/// Swaps the downloaded file in for the old copy. If anything goes wrong the old copy comes back, so a failed
/// update never loses a Bible (on Windows a file that is still open cannot be replaced).
pub(crate) fn install(s: &Dbs, id: &str, part: &std::path::Path) -> Result<(), String> {
    let target = s.bible_dir.join(format!("{id}.sqlite"));
    let backup = s.bible_dir.join(format!("{id}.sqlite.old"));
    s.bibles.write().map_err(err)?.remove(id);
    s.versions.write().map_err(err)?.retain(|v| v.id != id);
    let had_old = target.exists();
    let restore = |msg: &str| -> String {
        if had_old {
            let _ = std::fs::remove_file(&target);
            let _ = std::fs::rename(&backup, &target);
            if let Some((v, c)) = open_bible(&target, true) {
                let _ = register(s, id, v, c);
            }
        }
        msg.to_string()
    };
    if had_old && std::fs::rename(&target, &backup).is_err() {
        if let Some((v, c)) = open_bible(&target, true) {
            let _ = register(s, id, v, c);
        }
        return Err("That Bible is in use right now. Try again in a moment.".into());
    }
    if std::fs::rename(part, &target).is_err() {
        return Err(restore("Could not save the Bible."));
    }
    let Some((version, conn)) = open_bible(&target, true) else {
        return Err(restore("The downloaded file is not a valid Bible"));
    };
    register(s, id, version, conn)?;
    let _ = std::fs::remove_file(&backup);
    Ok(())
}

/// Downloads (or updates) one Bible, checks it is a usable Bible file, then makes it available.
#[tauri::command]
pub async fn download_bible(app: AppHandle, s: State<'_, Dbs>, id: String) -> Result<(), String> {
    let _busy = Busy::start(&s, &id)?;
    let part = s.bible_dir.join(format!("{id}.sqlite.part"));
    let (id2, part2, dir2) = (id.clone(), part.clone(), s.bible_dir.clone());
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let catalog = fetch_catalog()?;
        let url = catalog.iter().find_map(|r| downloadable(r).filter(|(rid, _)| *rid == id2).map(|(_, u)| u.to_string())).ok_or("That Bible is not in the catalog")?;
        std::fs::create_dir_all(&dir2).map_err(err)?;
        download(&app, &id2, &url, &part2)?;
        let _ = slim(&part2); // only saves space: a file that cannot be slimmed still works
        check_bible_file(&part2)
    })
    .await
    .map_err(err)?;
    if let Err(e) = result {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    let installed = install(&s, &id, &part);
    let _ = std::fs::remove_file(&part);
    installed
}

/// Removes a downloaded Bible. The bundled ones cannot be removed.
#[tauri::command]
pub async fn remove_bible(s: State<'_, Dbs>, id: String) -> Result<(), String> {
    let removable = s.versions.read().map_err(err)?.iter().any(|v| v.id == id && v.removable);
    if !removable {
        return Err("This Bible cannot be removed".into());
    }
    s.bibles.write().map_err(err)?.remove(&id);
    s.versions.write().map_err(err)?.retain(|v| v.id != id);
    let _ = std::fs::remove_file(s.search_dir.join(format!("{id}.fts"))); // its search index goes with it
    std::fs::remove_file(s.bible_dir.join(format!("{id}.sqlite"))).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_come_only_from_plain_names_on_the_download_host() {
        assert_eq!(id_from_url("https://cdn.testamentbible.com/bibles/mal10ro.sqlite").as_deref(), Some("mal10ro"));
        assert_eq!(id_from_url("https://evil.example.com/bibles/mal10ro.sqlite"), None);
        assert_eq!(id_from_url("https://cdn.testamentbible.com/bibles/../x/Bad Name.sqlite"), None);
        assert_eq!(id_from_url("https://cdn.testamentbible.com/bibles/crossrefs.sqlite"), None);
        assert_eq!(id_from_url("https://cdn.testamentbible.com/bibles/a.db"), None);
    }
}

#[cfg(test)]
mod online_tests {
    use super::*;

    /// Needs the network: `cargo test -- --ignored online`.
    #[test]
    #[ignore]
    fn online_catalog_lists_downloadable_bibles() {
        let list = fetch_catalog().unwrap();
        let ids: Vec<String> = list.iter().filter_map(|r| downloadable(r).map(|(id, _)| id)).collect();
        assert!(ids.contains(&"engkjv".to_string()) && ids.contains(&"mal10ro".to_string()), "{ids:?}");
    }
}

#[cfg(test)]
mod download_tests {
    #[test]
    fn a_part_file_with_a_valid_bible_is_accepted() {
        let dir = std::env::temp_dir().join(format!("wbp-part-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let part = dir.join("tiny.sqlite.part");
        let c = rusqlite::Connection::open(&part).unwrap();
        c.execute_batch("CREATE TABLE meta (title TEXT, abbreviation TEXT, language TEXT, revision INTEGER); INSERT INTO meta VALUES ('Tiny','TNY','English',1);").unwrap();
        drop(c);
        let (v, _) = crate::open_bible(&part, true).expect("valid Bible");
        assert_eq!((v.abbr.as_str(), v.lang.as_str()), ("TNY", "en"));
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod safety_tests {
    use super::*;

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("wb-store-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn bible(path: &std::path::Path, verses: bool) {
        let c = rusqlite::Connection::open(path).unwrap();
        c.execute_batch("CREATE TABLE meta (title TEXT, abbreviation TEXT, language TEXT, revision INTEGER); INSERT INTO meta VALUES ('T','T','English',1);
                         CREATE TABLE books (book_id INTEGER); CREATE TABLE verses (verseid TEXT);").unwrap();
        if verses {
            c.execute("INSERT INTO verses VALUES ('GEN.1.1')", []).unwrap();
        }
    }

    #[test]
    fn only_our_own_https_hosts_are_trusted() {
        assert!(trusted("https://cdn.testamentbible.com/bibles/a.sqlite"));
        assert!(trusted("https://api.testamentbible.com/v1/bibles"));
        assert!(!trusted("http://cdn.testamentbible.com/bibles/a.sqlite"));
        assert!(!trusted("https://cdn.testamentbible.com.evil.example/a.sqlite"));
        assert!(!trusted("https://evil.example/https://cdn.testamentbible.com/"));
    }

    #[test]
    fn the_html_copy_of_the_verses_is_removed_once() {
        let dir = temp("slim");
        let path = dir.join("a.sqlite");
        let c = rusqlite::Connection::open(&path).unwrap();
        c.execute_batch("CREATE TABLE verses (canon_order VARCHAR(16) PRIMARY KEY, verseid TEXT, versecontents TEXT NOT NULL, versetexts TEXT);
                         INSERT INTO verses VALUES ('01001001','GEN.1.1','<b>x</b>','x');").unwrap();
        drop(c);
        assert!(slim(&path).unwrap());
        assert!(!slim(&path).unwrap());
        let c = rusqlite::Connection::open(&path).unwrap();
        let text: String = c.query_row("SELECT versetexts FROM verses WHERE verseid='GEN.1.1'", [], |r| r.get(0)).unwrap();
        assert_eq!(text, "x");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_downloaded_file_must_be_a_whole_bible() {
        let dir = temp("check");
        let good = dir.join("good.sqlite.part");
        bible(&good, true);
        assert!(check_bible_file(&good).is_ok());
        let empty = dir.join("empty.sqlite.part");
        bible(&empty, false);
        assert!(check_bible_file(&empty).is_err());
        let missing_tables = dir.join("other.sqlite.part");
        rusqlite::Connection::open(&missing_tables).unwrap().execute_batch("CREATE TABLE meta (title TEXT, abbreviation TEXT, language TEXT, revision INTEGER); INSERT INTO meta VALUES ('T','T','English',1);").unwrap();
        assert!(check_bible_file(&missing_tables).is_err());
        let junk = dir.join("junk.sqlite.part");
        std::fs::write(&junk, b"this is not a database at all").unwrap();
        assert!(check_bible_file(&junk).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn leftovers_of_interrupted_downloads_are_removed_but_bibles_are_kept() {
        let dir = temp("leftovers");
        for f in ["a.sqlite", "b.sqlite.part", "c.sqlite.old"] {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        clean_leftovers(&dir);
        let mut left: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, vec!["a.sqlite"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Needs the network: `cargo test -- --ignored online`.
    #[test]
    #[ignore]
    fn online_a_real_bible_downloads_and_passes_the_checks() {
        let url = "https://cdn.testamentbible.com/bibles/engkjv.sqlite";
        let resp = get(url).unwrap();
        let total: u64 = resp.header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
        assert!(total > 0 && total < MAX_BIBLE_BYTES, "{total}");
        let dir = temp("online");
        let part = dir.join("engkjv.sqlite.part");
        std::io::copy(&mut resp.into_reader().take(MAX_BIBLE_BYTES), &mut std::fs::File::create(&part).unwrap()).unwrap();
        check_bible_file(&part).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Needs the network: builds the word-search index for a whole real Bible and searches it.
    #[test]
    #[ignore]
    fn online_a_real_bible_can_be_searched_by_words() {
        let resp = get("https://cdn.testamentbible.com/bibles/engkjv.sqlite").unwrap();
        let dir = temp("search");
        let part = dir.join("engkjv.sqlite");
        std::io::copy(&mut resp.into_reader().take(MAX_BIBLE_BYTES), &mut std::fs::File::create(&part).unwrap()).unwrap();
        let conn = rusqlite::Connection::open(&part).unwrap();
        let index = dir.join("engkjv.fts");
        let started = std::time::Instant::now();
        crate::bible_search::ensure_index(&conn, &index).unwrap();
        let built = started.elapsed();
        let started = std::time::Instant::now();
        let hits = crate::bible_search::search(&index, "shepherd", 100).unwrap();
        println!("built in {built:?}, searched in {:?}, {} hits, index {} KB", started.elapsed(), hits.len(), std::fs::metadata(&index).unwrap().len() / 1024);
        assert!(hits.iter().any(|h| h.book == "PSA" && h.chapter == 23 && h.verse == 1), "Psalm 23:1 should match");
        let love = crate::bible_search::search(&index, "so loved the world", 5).unwrap();
        assert_eq!((love[0].book.as_str(), love[0].chapter, love[0].verse), ("JHN", 3, 16));
        let _ = std::fs::remove_dir_all(dir);
    }
}
