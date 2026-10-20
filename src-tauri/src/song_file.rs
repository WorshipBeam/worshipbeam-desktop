//! Songs as a `.wbsongs` file: the whole library written out as plain JSON, and read back in.
//! Importing only adds: a song that is already in the library (same title, language and lyrics) is skipped,
//! and one with the same title but other lyrics becomes a separate song.

use crate::songs::{self, SongInput};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const FORMAT: &str = "worshipbeam-songs";
/// A songs file bigger than this is not a songs file.
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct FileSong {
    title: String,
    lang: String,
    body: String,
    #[serde(default)]
    author: Option<String>,
    #[serde(default)]
    key: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct SongsFile {
    format: String,
    version: u32,
    songs: Vec<FileSong>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct ImportResult {
    pub added: usize,
    pub skipped: usize,
    pub invalid: usize,
}

pub fn export(conn: &Connection) -> Result<(String, usize), String> {
    let mut st = conn.prepare("SELECT title, lang, body, author, key FROM songs ORDER BY id").map_err(|e| e.to_string())?;
    let songs: Vec<FileSong> = st
        .query_map([], |r| Ok(FileSong { title: r.get(0)?, lang: r.get(1)?, body: r.get(2)?, author: r.get(3)?, key: r.get(4)? }))
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    let count = songs.len();
    let text = serde_json::to_string_pretty(&SongsFile { format: FORMAT.into(), version: 1, songs }).map_err(|e| e.to_string())?;
    Ok((text, count))
}

fn identity(title: &str, lang: &str, body: &str) -> String {
    format!("{}\0{}\0{}", crate::db::nfc(title.trim()), lang.trim().to_ascii_lowercase(), crate::db::nfc(body.replace("\r\n", "\n").trim()))
}

pub fn import(conn: &Connection, text: &str) -> Result<ImportResult, String> {
    let file: SongsFile = serde_json::from_str(text).map_err(|_| "That is not a WorshipBeam songs file.".to_string())?;
    if file.format != FORMAT {
        return Err("That is not a WorshipBeam songs file.".into());
    }
    if file.version > 1 {
        return Err("That songs file was made by a newer version of WorshipBeam. Update the app to read it.".into());
    }
    let mut have: HashSet<String> = {
        let mut st = conn.prepare("SELECT title, lang, body FROM songs").map_err(|e| e.to_string())?;
        let rows = st.query_map([], |r| Ok(identity(&r.get::<_, String>(0)?, &r.get::<_, String>(1)?, &r.get::<_, String>(2)?))).map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
    };
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut result = ImportResult { added: 0, skipped: 0, invalid: 0 };
    for s in file.songs {
        if !have.insert(identity(&s.title, &s.lang, &s.body)) {
            result.skipped += 1;
            continue;
        }
        let input = SongInput { title: s.title, lang: s.lang, body: s.body, stanzas: None, author: s.author, key: s.key, search_extra: None };
        if songs::create(&tx, input).is_ok() {
            result.added += 1;
        } else {
            result.invalid += 1;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT NOT NULL, lang TEXT NOT NULL CHECK (lang IN ('ml','en')),
               body TEXT NOT NULL, author TEXT, video_url TEXT, notes TEXT, key TEXT, updated_at TEXT);
             CREATE TABLE book_numbers (book TEXT NOT NULL, number TEXT NOT NULL, song_id INTEGER NOT NULL, PRIMARY KEY (book, number));
             CREATE VIRTUAL TABLE songs_fts USING fts5(title, body, content='songs', content_rowid='id');",
        )
        .unwrap();
        songs::migrate(&c).unwrap();
        c
    }

    fn song(c: &Connection, title: &str, lang: &str, body: &str) {
        songs::create(c, SongInput { title: title.into(), lang: lang.into(), body: body.into(), stanzas: None, author: Some("A".into()), key: None, search_extra: None }).unwrap();
    }

    #[test]
    fn a_library_exported_and_imported_again_adds_nothing() {
        let a = library();
        song(&a, "എന്റെ നായകൻ", "ml", "ഒന്നാം വരി\nരണ്ടാം വരി");
        song(&a, "Amazing", "en", "Amazing grace");
        let (text, count) = export(&a).unwrap();
        assert_eq!(count, 2);
        assert_eq!(import(&a, &text).unwrap(), ImportResult { added: 0, skipped: 2, invalid: 0 });
    }

    #[test]
    fn a_new_computer_gets_the_songs_and_a_changed_song_is_added_beside_the_old_one() {
        let a = library();
        song(&a, "Amazing", "en", "Amazing grace");
        let (text, _) = export(&a).unwrap();
        let b = library();
        song(&b, "Amazing", "en", "Amazing grace, how sweet");
        assert_eq!(import(&b, &text).unwrap(), ImportResult { added: 1, skipped: 0, invalid: 0 });
        let n: i64 = b.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
    }

    #[test]
    fn other_files_and_bad_songs_are_refused_or_counted() {
        let c = library();
        assert!(import(&c, "hello").is_err());
        assert!(import(&c, r#"{"format":"other","version":1,"songs":[]}"#).is_err());
        assert!(import(&c, r#"{"format":"worshipbeam-songs","version":2,"songs":[]}"#).is_err());
        let r = import(&c, r#"{"format":"worshipbeam-songs","version":1,"songs":[{"title":"","lang":"en","body":"x"},{"title":"T","lang":"en","body":"Line"}]}"#).unwrap();
        assert_eq!(r, ImportResult { added: 1, skipped: 0, invalid: 1 });
    }
}
