//! Search a Bible by the words in its verses. Each Bible gets a small search index of its own (an FTS5 table in
//! `<app data>/search/<id>.fts`), built the first time it is searched and again if the Bible is updated.
//! It uses the same Indic-aware tokenizer as the song search, plus stemming so "loved" finds "love".

use crate::db::nfc;
use crate::songs::build_fts_query;
use crate::tokenchars::INDIC_TOKENCHARS;
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;

const INDEX_VERSION: i64 = 2;

/// One spelling for matching, of the verses and of what is typed: NFC, atomic chillu letters, the old dot reph (ൎ) as
/// ർ, and no invisible joiners inside words. What is shown keeps the Bible's own spelling.
pub fn fold(text: &str) -> String {
    let mut s = nfc(text);
    for (base, chillu) in [("ണ", "ൺ"), ("ന", "ൻ"), ("ര", "ർ"), ("ല", "ൽ"), ("ള", "ൾ")] {
        s = s.replace(&format!("{base}\u{0d4d}\u{200d}"), chillu);
    }
    s.replace('\u{0d4e}', "ർ").replace(['\u{200c}', '\u{200d}'], "")
}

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
             CREATE VIRTUAL TABLE v USING fts5(text, shown UNINDEXED, book UNINDEXED, chapter UNINDEXED, verse UNINDEXED,
               tokenize=\"porter unicode61 tokenchars '{INDIC_TOKENCHARS}'\");"
        ))?;
        let tx = out.transaction()?;
        {
            let mut read = bible.prepare("SELECT book, chapter, verseid, COALESCE(versetexts, '') FROM verses ORDER BY canon_order")?;
            let mut put = tx.prepare("INSERT INTO v (text, shown, book, chapter, verse) VALUES (?1, ?2, ?3, ?4, ?5)")?;
            let mut rows = read.query([])?;
            while let Some(r) = rows.next()? {
                let (book, chapter, id, text): (String, i64, String, String) = (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?);
                let verse: i64 = id.rsplit('.').next().and_then(|n| n.parse().ok()).unwrap_or(0);
                let shown = nfc(&crate::bible::clean_verse(&text));
                let folded = fold(&shown);
                // The verse as written is kept only where it differs, which is in few Bibles.
                put.execute(params![folded, (folded != shown).then_some(&shown), book, chapter, verse])?;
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
    let Some(q) = build_fts_query(&fold(query)) else { return Ok(Vec::new()) };
    let conn = Connection::open_with_flags(index, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    let mut st = conn.prepare("SELECT book, chapter, verse, COALESCE(shown, text) FROM v WHERE v MATCH ?1 ORDER BY rank LIMIT ?2").map_err(|e| e.to_string())?;
    let rows = st
        .query_map(params![q, limit as i64], |r| Ok(Hit { book: r.get(0)?, chapter: r.get(1)?, verse: r.get(2)?, text: r.get(3)? }))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

/// (book, chapter) -> (times its words occur, times its rarest word does, that word's first verse, place in the Bible).
type Found = HashMap<(String, i64), (i64, i64, i64, i64)>;

/// Chapters that hold every word typed, spread over more than one verse perhaps: "david goliath" is 1 Samuel 17 as
/// well as the verses that name both. One hit per chapter, at the verse that has its rarest word; best chapters first.
pub fn chapters(index: &Path, query: &str, limit: usize) -> Result<Vec<Hit>, String> {
    let words: Vec<String> = fold(query)
        .split_whitespace()
        .filter(|w| w.chars().any(char::is_alphanumeric) && !["and", "the", "of", "a", "an", "in", "on", "to"].contains(&w.to_lowercase().as_str()))
        .map(str::to_string)
        .collect();
    if words.len() < 2 {
        return Ok(Vec::new()); // one word is in a verse or nowhere
    }
    let conn = Connection::open_with_flags(index, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    let run = || -> rusqlite::Result<Vec<Hit>> {
        let mut st = conn.prepare("SELECT book, chapter, count(*), min(CAST(verse AS INTEGER)), min(rowid) FROM v WHERE v MATCH ?1 GROUP BY book, chapter")?;
        let mut found: Option<Found> = None;
        for (i, word) in words.iter().enumerate() {
            let quoted = format!("\"{}\"{}", word.replace('"', "\"\""), if i + 1 == words.len() { "*" } else { "" });
            let rows = st.query_map([quoted], |r| Ok(((r.get(0)?, r.get(1)?), (r.get::<_, i64>(2)?, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?))))?;
            let this: HashMap<(String, i64), (i64, i64, i64)> = rows.collect::<rusqlite::Result<_>>()?;
            found = Some(match found {
                None => this.into_iter().map(|(k, (n, verse, row))| (k, (n, n, verse, row))).collect(),
                Some(mut all) => {
                    all.retain(|k, _| this.contains_key(k));
                    for (k, v) in all.iter_mut() {
                        let (n, verse, _) = this[k];
                        v.0 += n;
                        if n < v.1 {
                            (v.1, v.2) = (n, verse);
                        }
                    }
                    all
                }
            });
        }
        let mut best: Vec<_> = found.unwrap_or_default().into_iter().collect();
        best.sort_by_key(|(_, (times, _, _, row))| (-times, *row));
        let mut text = conn.prepare("SELECT COALESCE(shown, text) FROM v WHERE book = ?1 AND chapter = ?2 AND verse = ?3")?;
        best.into_iter()
            .take(limit)
            .map(|((book, chapter), (_, _, verse, _))| {
                let text = text.query_row(params![book, chapter, verse], |r| r.get(0))?;
                Ok(Hit { book, chapter, verse, text })
            })
            .collect()
    };
    run().map_err(|e| e.to_string())
}

/// Verses that name what a story is about: first those with every one of `words` anywhere in the Bible, then those
/// with any of them inside the story, `from` and `to` being (chapter, verse). The words may be unfinished.
pub fn naming(index: &Path, words: &[String], book: &str, from: (i64, i64), to: (i64, i64), limit: usize) -> Result<Vec<Hit>, String> {
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let terms: Vec<String> = words.iter().map(|w| format!("\"{}\"*", fold(w).replace('"', "\"\""))).collect();
    let conn = Connection::open_with_flags(index, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    let run = || -> rusqlite::Result<Vec<Hit>> {
        let hit = |r: &rusqlite::Row| Ok(Hit { book: r.get(0)?, chapter: r.get(1)?, verse: r.get(2)?, text: r.get(3)? });
        let mut st = conn.prepare("SELECT book, chapter, verse, COALESCE(shown, text) FROM v WHERE v MATCH ?1 ORDER BY rank LIMIT ?2")?;
        let anywhere: Vec<Hit> = st.query_map(params![terms.join(" "), limit as i64], hit)?.collect::<rusqlite::Result<_>>()?;
        let mut st = conn.prepare(
            "SELECT book, chapter, verse, COALESCE(shown, text) FROM v WHERE v MATCH ?1 AND book = ?2
             AND CAST(chapter AS INTEGER) * 1000 + CAST(verse AS INTEGER) BETWEEN ?3 AND ?4 ORDER BY rank LIMIT ?5",
        )?;
        let range = params![terms.join(" OR "), book, from.0 * 1000 + from.1, to.0 * 1000 + to.1, limit as i64];
        let within: Vec<Hit> = st.query_map(range, hit)?.collect::<rusqlite::Result<_>>()?;
        // Half the places are kept for the story's own verses; either side fills what the other leaves.
        let first = anywhere.len().min(limit - within.len().min(limit / 2));
        let mut hits: Vec<Hit> = Vec::new();
        for h in anywhere[..first].iter().chain(&within).chain(&anywhere[first..]) {
            if hits.len() < limit && !hits.contains(h) {
                hits.push(Hit { book: h.book.clone(), chapter: h.chapter, verse: h.verse, text: h.text.clone() });
            }
        }
        Ok(hits)
    };
    run().map_err(|e| e.to_string())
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
    fn words_spread_over_a_chapter_find_the_chapter() {
        let d = dir("chapters");
        let (src, idx) = (d.join("t.sqlite"), d.join("t.fts"));
        bible(&src, 1, &[("1SA", 17, 4, "A champion named Goliath came out."), ("1SA", 17, 12, "Now David was the son of Jesse."), ("1SA", 17, 17, "David took the grain.")]);
        ensure_index(&Connection::open(&src).unwrap(), &idx).unwrap();
        assert!(found(&idx, "david goliath").is_empty()); // no single verse has both
        let hits = chapters(&idx, "David & Goliath", 5).unwrap();
        assert_eq!(hits.iter().map(|h| (h.book.as_str(), h.chapter, h.verse)).collect::<Vec<_>>(), [("1SA", 17, 4)]); // at the rarer word
        assert!(chapters(&idx, "david shepherd", 5).unwrap().is_empty());
        assert!(chapters(&idx, "david", 5).unwrap().is_empty()); // one word needs no chapter search
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn a_storys_verses_are_those_naming_all_of_it_then_any_of_it_inside_the_passage() {
        let d = dir("naming");
        let (src, idx) = (d.join("t.sqlite"), d.join("t.fts"));
        bible(&src, 1, &[("1SA", 17, 4, "A champion named Goliath came out."), ("1SA", 21, 9, "The sword of Goliath, whom David killed."), ("2SA", 1, 1, "David returned.")]);
        ensure_index(&Connection::open(&src).unwrap(), &idx).unwrap();
        let words = ["david".to_string(), "goliath".to_string()];
        let hits = naming(&idx, &words, "1SA", (17, 1), (17, 58), 8).unwrap();
        assert_eq!(hits.iter().map(|h| (h.chapter, h.verse)).collect::<Vec<_>>(), [(21, 9), (17, 4)]); // not 2 Samuel
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn a_storys_own_verses_keep_places_when_the_words_are_everywhere() {
        let d = dir("places");
        let (src, idx) = (d.join("t.sqlite"), d.join("t.fts"));
        let mut extra: Vec<(&str, i64, i64, &str)> = (1..=6).map(|v| ("PSA", 1, v, "Lord hear my prayer.")).collect();
        extra.push(("MAT", 6, 9, "Pray like this."));
        extra.push(("MAT", 6, 6, "Say your prayer in secret."));
        bible(&src, 1, &extra);
        ensure_index(&Connection::open(&src).unwrap(), &idx).unwrap();
        let hits = naming(&idx, &["lord".into(), "prayer".into()], "MAT", (6, 5), (6, 15), 4).unwrap();
        assert_eq!(hits.len(), 4);
        assert!(hits.iter().any(|h| h.book == "MAT"));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn old_and_new_malayalam_spellings_match_and_the_verse_is_shown_as_written() {
        let d = dir("spelling");
        let (src, idx) = (d.join("t.sqlite"), d.join("t.fts"));
        let written = "എന്റെ പ്രാ\u{0d4e}ത്ഥന കേൾ\u{200c}ക്ക";
        bible(&src, 1, &[("PSA", 4, 1, written)]);
        ensure_index(&Connection::open(&src).unwrap(), &idx).unwrap();
        for q in ["പ്രാർത്ഥന", "പ്രാ\u{0d4e}ത്ഥന", "കേൾക്ക"] {
            assert_eq!(search(&idx, q, 5).unwrap().first().map(|h| h.text.as_str()), Some(written), "{q}");
        }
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
