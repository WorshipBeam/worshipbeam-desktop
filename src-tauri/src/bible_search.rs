//! Search a Bible by the words in its verses. Each Bible gets a small search index of its own (an FTS5 table in
//! `<app data>/search/<id>.fts`), built the first time it is searched and again if the Bible is updated.
//! It uses the same Indic-aware tokenizer as the song search, plus stemming so "loved" finds "love".

use crate::db::nfc;
use crate::songs::build_fts_query;
use crate::tokenchars::INDIC_TOKENCHARS;
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use std::path::Path;

const INDEX_VERSION: i64 = 1;

#[derive(Serialize, Debug, PartialEq)]
pub struct Hit {
    pub book: String,
    pub chapter: i64,
    pub verse: i64,
    pub text: String,
}

/// What the index was built from, so a changed Bible gets a fresh one.
fn source_stamp(bible: &Connection) -> rusqlite::Result<String> {
    let revision: Option<i64> = bible.query_row("SELECT revision FROM meta LIMIT 1", [], |r| r.get(0))?;
    let verses: i64 = bible.query_row("SELECT count(*) FROM verses", [], |r| r.get(0))?;
    Ok(format!("v{INDEX_VERSION}:r{}:n{verses}", revision.unwrap_or(0)))
}

fn index_is_current(index: &Path, stamp: &str) -> bool {
    let Ok(conn) = Connection::open_with_flags(index, OpenFlags::SQLITE_OPEN_READ_ONLY) else { return false };
    conn.query_row("SELECT value FROM info WHERE key='stamp'", [], |r| r.get::<_, String>(0)).is_ok_and(|s| s == stamp)
}

/// Makes sure `index` exists and matches `bible`. Building takes a moment for a whole Bible (once).
pub fn ensure_index(bible: &Connection, index: &Path) -> Result<(), String> {
    let stamp = source_stamp(bible).map_err(|e| e.to_string())?;
    if index_is_current(index, &stamp) {
        return Ok(());
    }
    if let Some(dir) = index.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = index.with_extension("fts.tmp");
    let _ = std::fs::remove_file(&tmp);
    let built = (|| -> rusqlite::Result<()> {
        let mut out = Connection::open(&tmp)?;
        out.execute_batch(&format!(
            "CREATE TABLE info (key TEXT PRIMARY KEY, value TEXT);
             CREATE VIRTUAL TABLE v USING fts5(text, book UNINDEXED, chapter UNINDEXED, verse UNINDEXED,
               tokenize=\"porter unicode61 tokenchars '{INDIC_TOKENCHARS}'\");"
        ))?;
        let tx = out.transaction()?;
        {
            let mut read = bible.prepare("SELECT book, chapter, verseid, COALESCE(versetexts, '') FROM verses ORDER BY canon_order")?;
            let mut put = tx.prepare("INSERT INTO v (text, book, chapter, verse) VALUES (?1, ?2, ?3, ?4)")?;
            let mut rows = read.query([])?;
            while let Some(r) = rows.next()? {
                let (book, chapter, id, text): (String, i64, String, String) = (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?);
                let verse: i64 = id.rsplit('.').next().and_then(|n| n.parse().ok()).unwrap_or(0);
                put.execute(params![nfc(&crate::bible::clean_verse(&text)), book, chapter, verse])?;
            }
        }
        tx.execute("INSERT INTO info VALUES ('stamp', ?1)", [&stamp])?;
        tx.commit()
    })();
    if let Err(e) = built {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    std::fs::rename(&tmp, index).map_err(|e| e.to_string())
}

/// Verses containing every word typed (the last word may be unfinished), best matches first.
pub fn search(index: &Path, query: &str, limit: usize) -> Result<Vec<Hit>, String> {
    let Some(q) = build_fts_query(query) else { return Ok(Vec::new()) };
    let conn = Connection::open_with_flags(index, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    let mut st = conn.prepare("SELECT book, chapter, verse, text FROM v WHERE v MATCH ?1 ORDER BY rank LIMIT ?2").map_err(|e| e.to_string())?;
    let rows = st
        .query_map(params![q, limit as i64], |r| Ok(Hit { book: r.get(0)?, chapter: r.get(1)?, verse: r.get(2)?, text: r.get(3)? }))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bible(path: &Path, revision: i64, extra: &[(&str, i64, i64, &str)]) {
        let _ = std::fs::remove_file(path);
        let c = Connection::open(path).unwrap();
        c.execute_batch(
            "CREATE TABLE meta (title TEXT, abbreviation TEXT, language TEXT, revision INTEGER);
             CREATE TABLE verses (canon_order TEXT, book TEXT, chapter INTEGER, verseid TEXT, versecontents TEXT, versetexts TEXT);",
        )
        .unwrap();
        c.execute("INSERT INTO meta VALUES ('T','T','English',?)", [revision]).unwrap();
        let mut all = vec![
            ("JHN", 3, 16, "For God so loved the world, that he gave his only begotten Son."),
            ("PSA", 23, 1, "¶ The LORD is my shepherd; I shall not want."),
            ("JHN", 10, 11, "I am the good shepherd: the good shepherd giveth his life for the sheep."),
            ("MAL", 1, 1, "യഹോവ ഇസ്രായേലിനോടു അരുളിച്ചെയ്ത വചനം"),
        ];
        all.extend_from_slice(extra);
        for (i, (book, chapter, verse, text)) in all.iter().enumerate() {
            c.execute(
                "INSERT INTO verses VALUES (?1, ?2, ?3, ?4, '', ?5)",
                params![format!("{i:05}"), book, chapter, format!("{book}.{chapter}.{verse}"), text],
            )
            .unwrap();
        }
    }

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("wb-bsearch-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn found(index: &Path, q: &str) -> Vec<String> {
        search(index, q, 50).unwrap().iter().map(|h| format!("{} {}:{}", h.book, h.chapter, h.verse)).collect()
    }

    #[test]
    fn words_find_verses_with_stemming_prefixes_and_every_word_required() {
        let d = dir("words");
        let (src, idx) = (d.join("t.sqlite"), d.join("t.fts"));
        bible(&src, 1, &[]);
        let conn = Connection::open(&src).unwrap();
        ensure_index(&conn, &idx).unwrap();
        assert_eq!(found(&idx, "shepherd"), vec!["JHN 10:11", "PSA 23:1"]); // the verse that says it twice ranks first
        assert_eq!(found(&idx, "good shepherd"), vec!["JHN 10:11"]); // every word is needed
        assert_eq!(found(&idx, "love"), vec!["JHN 3:16"]); // "loved" matches "love"
        assert_eq!(found(&idx, "sheph"), vec!["JHN 10:11", "PSA 23:1"]); // the last word may be unfinished
        assert_eq!(found(&idx, "LORD"), vec!["PSA 23:1"]); // case does not matter
        assert!(found(&idx, "pilgrim").is_empty());
        assert!(found(&idx, "   ").is_empty());
        assert!(found(&idx, "\"quote OR NOT (").is_empty()); // search syntax typed by the user is just text
        let hit = &search(&idx, "shepherd", 1).unwrap()[0];
        assert!(!hit.text.contains('¶'), "paragraph marks are not part of the verse");
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn malayalam_words_are_whole_words_not_split_at_vowel_signs() {
        let d = dir("ml");
        let (src, idx) = (d.join("t.sqlite"), d.join("t.fts"));
        bible(&src, 1, &[]);
        ensure_index(&Connection::open(&src).unwrap(), &idx).unwrap();
        assert_eq!(found(&idx, "ഇസ്രായേലിനോടു"), vec!["MAL 1:1"]);
        assert_eq!(found(&idx, "വചനം"), vec!["MAL 1:1"]);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn the_index_is_rebuilt_only_when_the_bible_changed() {
        let d = dir("rebuild");
        let (src, idx) = (d.join("t.sqlite"), d.join("t.fts"));
        bible(&src, 1, &[]);
        ensure_index(&Connection::open(&src).unwrap(), &idx).unwrap();
        let built = std::fs::metadata(&idx).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        ensure_index(&Connection::open(&src).unwrap(), &idx).unwrap(); // same Bible: nothing to do
        assert_eq!(std::fs::metadata(&idx).unwrap().modified().unwrap(), built);
        bible(&src, 2, &[("GEN", 1, 1, "In the beginning God created the heaven and the earth.")]);
        ensure_index(&Connection::open(&src).unwrap(), &idx).unwrap(); // a new revision gets a new index
        assert_eq!(found(&idx, "beginning"), vec!["GEN 1:1"]);
        assert!(!idx.with_extension("fts.tmp").exists());
        let _ = std::fs::remove_dir_all(d);
    }

    /// Needs a Bible file: `WB_TEST_BIBLE=/path/to/x.sqlite WB_TEST_QUERY=word cargo test -- --ignored local_bible --nocapture`.
    #[test]
    #[ignore]
    fn local_bible_search_prints_what_it_finds() {
        let (Ok(src), Ok(query)) = (std::env::var("WB_TEST_BIBLE"), std::env::var("WB_TEST_QUERY")) else { return };
        let d = dir("local");
        let idx = d.join("x.fts");
        ensure_index(&Connection::open(&src).unwrap(), &idx).unwrap();
        let hits = search(&idx, &query, 100).unwrap();
        println!("{} hits for {query}: {:?}", hits.len(), hits.iter().take(3).map(|h| format!("{} {}:{} {}", h.book, h.chapter, h.verse, h.text.chars().take(40).collect::<String>())).collect::<Vec<_>>());
        let _ = std::fs::remove_dir_all(d);
    }
}
