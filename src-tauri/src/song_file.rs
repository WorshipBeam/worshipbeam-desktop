//! Songs as a `.wbsongs` file: songs of the library written out as plain JSON, and read back in.
//! Importing (here and from other apps, see `song_import`) only adds: a song that is already in the library (same title, language and lyrics) is skipped,
//! and one with the same title but other lyrics becomes a separate song.

use crate::songs::{self, SongInput};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const FORMAT: &str = "worshipbeam-songs";
/// A songs file bigger than this is not a songs file.
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;

/// One song as read from a file, before it is checked or added to the library.
#[derive(Serialize, Deserialize, Debug, Default)]
pub struct FileSong {
    pub title: String,
    pub lang: String,
    pub body: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tempo: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_signature: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<String>,
    /// Why an importer cannot use this song (it is listed in the preview, never added).
    #[serde(skip)]
    pub problem: Option<String>,
    /// Count the song as already there when the library has the same lyrics under any title, however they are spaced.
    #[serde(skip)]
    pub match_lyrics: bool,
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
    /// Songs already in the library that got the tags from the files.
    pub tagged: usize,
    pub skipped: usize,
    pub invalid: usize,
}

/// The songs with these ids as the text of a `.wbsongs` file, and how many of them there are.
pub fn export(conn: &Connection, ids: &[i64]) -> Result<(String, usize), String> {
    let wanted: HashSet<i64> = ids.iter().copied().collect();
    let mut st = conn.prepare("SELECT id, title, lang, body, author, key, tags, tempo, time_signature, media_url FROM songs ORDER BY id").map_err(|e| e.to_string())?;
    let mut rows = st.query([]).map_err(|e| e.to_string())?;
    let mut songs = Vec::new();
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let text = |i| r.get::<_, String>(i).map_err(|e| e.to_string());
        let optional = |i| r.get::<_, Option<String>>(i).map_err(|e| e.to_string());
        if wanted.contains(&r.get(0).map_err(|e| e.to_string())?) {
            songs.push(FileSong { title: text(1)?, lang: text(2)?, body: text(3)?, author: optional(4)?, key: optional(5)?, tags: optional(6)?, tempo: r.get(7).map_err(|e| e.to_string())?, time_signature: optional(8)?, links: optional(9)?, ..Default::default() });
        }
    }
    if songs.is_empty() {
        return Err("Select at least one song to export.".into());
    }
    let count = songs.len();
    let text = serde_json::to_string_pretty(&SongsFile { format: FORMAT.into(), version: 1, songs }).map_err(|e| e.to_string())?;
    Ok((text, count))
}

/// What makes two songs the same one: title, language and lyrics.
fn identity(title: &str, lang: &str, body: &str) -> String {
    format!("{}\0{}\0{}", crate::db::nfc(title.trim()), lang.trim().to_ascii_lowercase(), crate::db::nfc(body.replace("\r\n", "\n").trim()))
}

impl FileSong {
    /// Whether the song brings its own transliteration (`~` lines).
    pub fn has_translit(&self) -> bool {
        self.body.lines().any(|l| l.starts_with('~'))
    }

    /// Why this song cannot be added, if it cannot. Such a song never counts as seen, so it cannot hide another one.
    pub fn why_not(&self) -> Option<String> {
        self.problem.clone().or_else(|| songs::check(&self.title, &self.lang, &self.body).err().map(|e| e.0.to_string()))
    }
}

/// The words alone: no tags, chords, transliteration, spacing, punctuation or verse numbers. None when no words are
/// left (an instrumental of only chords, say): such songs cannot be told apart this way.
fn lyrics_identity(lang: &str, body: &str) -> Option<String> {
    let words: String = crate::lyrics::slides(&crate::db::nfc(body))
        .iter()
        .flat_map(|s| s.text.chars())
        .filter(|c| !(c.is_whitespace() || c.is_ascii_punctuation() || c.is_ascii_digit() || matches!(c, '\u{200b}'..='\u{200d}' | '\u{2013}'..='\u{2026}')))
        .flat_map(char::to_lowercase)
        .collect();
    (!words.is_empty()).then(|| format!("{}\0{words}", lang.trim().to_ascii_lowercase()))
}

/// What importing one of the chosen songs would do.
#[derive(Debug, PartialEq, Clone)]
pub enum Verdict {
    New,
    InLibrary,
    /// The same song as the one at this index of the chosen songs, which is the copy that is kept.
    Repeated(usize),
    Invalid(String),
}

/// A verdict for every song, in order. Of the copies of one song in the files, the first with its own transliteration
/// is the new one, or the first of all when none has it. `progress(done)` is called before each song.
pub fn plan(conn: &Connection, songs: &[FileSong], progress: &dyn Fn(usize)) -> Result<Vec<Verdict>, String> {
    // Comparing lyrics is only prepared when one of the songs asks for it.
    let by_lyrics = songs.iter().any(|s| s.match_lyrics);
    let (mut library, mut library_lyrics) = (HashSet::new(), HashSet::new());
    let mut st = conn.prepare("SELECT title, lang, body FROM songs").map_err(|e| e.to_string())?;
    let mut rows = st.query([]).map_err(|e| e.to_string())?;
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let get = |i| r.get::<_, String>(i).map_err(|e| e.to_string());
        let (title, lang, body) = (get(0)?, get(1)?, get(2)?);
        library.insert(identity(&title, &lang, &body));
        if by_lyrics {
            library_lyrics.extend(lyrics_identity(&lang, &body));
        }
    }

    // A group is one song met in the files: `kept[group]` is the copy to import.
    let mut kept: Vec<usize> = Vec::new();
    let (mut exact, mut lyrics) = (HashMap::new(), HashMap::new());
    let mut found: Vec<Result<usize, Verdict>> = Vec::with_capacity(songs.len());
    for (i, s) in songs.iter().enumerate() {
        progress(i);
        if let Some(why) = s.why_not() {
            found.push(Err(Verdict::Invalid(why)));
            continue;
        }
        let same = identity(&s.title, &s.lang, &s.body);
        let words = lyrics_identity(&s.lang, &s.body).filter(|_| s.match_lyrics);
        if library.contains(&same) || words.as_ref().is_some_and(|w| library_lyrics.contains(w)) {
            found.push(Err(Verdict::InLibrary));
            continue;
        }
        let group = exact.get(&same).or_else(|| words.as_ref().and_then(|w| lyrics.get(w))).copied().unwrap_or_else(|| {
            kept.push(i);
            kept.len() - 1
        });
        if s.has_translit() && !songs[kept[group]].has_translit() {
            kept[group] = i;
        }
        exact.insert(same, group);
        if let Some(w) = words {
            lyrics.insert(w, group);
        }
        found.push(Ok(group));
    }
    Ok(found
        .into_iter()
        .enumerate()
        .map(|(i, f)| match f {
            Ok(group) if kept[group] == i => Verdict::New,
            Ok(group) => Verdict::Repeated(kept[group]),
            Err(verdict) => verdict,
        })
        .collect())
}

/// For every song of the files that is already in the library: the library song to give its tags to, if that one has
/// none. A song's own tags are never replaced.
pub fn tag_targets(conn: &Connection, songs: &[FileSong], verdicts: &[Verdict]) -> Result<Vec<Option<i64>>, String> {
    let brings = |i: usize| verdicts[i] == Verdict::InLibrary && songs[i].tags.as_deref().and_then(songs::clean_tags).is_some();
    let mut targets = vec![None; songs.len()];
    if !(0..songs.len()).any(brings) {
        return Ok(targets);
    }
    let by_lyrics = songs.iter().any(|s| s.match_lyrics);
    let (mut exact, mut words) = (HashMap::new(), HashMap::new());
    // Every song is looked at, tagged or not: the match is found first, so that tags never go to another song with the
    // same words.
    let mut st = conn.prepare("SELECT id, title, lang, body, IFNULL(tags, '') FROM songs").map_err(|e| e.to_string())?;
    let mut rows = st.query([]).map_err(|e| e.to_string())?;
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let get = |i| r.get::<_, String>(i).map_err(|e| e.to_string());
        let (id, title, lang, body): (i64, _, _, _) = (r.get(0).map_err(|e| e.to_string())?, get(1)?, get(2)?, get(3)?);
        let found = (id, get(4)?.is_empty());
        exact.insert(identity(&title, &lang, &body), found);
        if by_lyrics {
            if let Some(w) = lyrics_identity(&lang, &body) {
                words.insert(w, found);
            }
        }
    }
    for (i, s) in songs.iter().enumerate().filter(|(i, _)| brings(*i)) {
        let same_words = || s.match_lyrics.then(|| lyrics_identity(&s.lang, &s.body)).flatten().and_then(|w| words.get(&w));
        targets[i] = exact.get(&identity(&s.title, &s.lang, &s.body)).or_else(same_words).filter(|(_, untagged)| *untagged).map(|(id, _)| *id);
    }
    Ok(targets)
}

/// The songs of a `.wbsongs` file.
pub fn parse(text: &str) -> Result<Vec<FileSong>, String> {
    let file: SongsFile = serde_json::from_str(text).map_err(|_| "That is not a WorshipBeam songs file.".to_string())?;
    if file.format != FORMAT {
        return Err("That is not a WorshipBeam songs file.".into());
    }
    if file.version > 1 {
        return Err("That songs file was made by a newer version of WorshipBeam. Update the app to read it.".into());
    }
    Ok(file.songs)
}

/// Adds songs to the library in one transaction. `search_extra[i]` is the Latin spelling of song `i`, for search.
/// Songs in the library and repeats within the files are skipped, unless the user asked for the `duplicates` too. `progress(stage, done)` is called
/// before each song, while "checking" for repeats and then while "adding".
pub fn add(conn: &Connection, songs: Vec<FileSong>, search_extra: &[Option<String>], duplicates: bool, progress: &dyn Fn(&'static str, usize)) -> Result<ImportResult, String> {
    let verdicts = plan(conn, &songs, &|done| progress("checking", done))?;
    let targets = tag_targets(conn, &songs, &verdicts)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut result = ImportResult { added: 0, tagged: 0, skipped: 0, invalid: 0 };
    // Several copies in the files can bring tags for one song: they are put together.
    let mut brought: HashMap<i64, Vec<String>> = HashMap::new();
    for (s, id) in songs.iter().zip(&targets) {
        if let (Some(tags), Some(id)) = (&s.tags, id) {
            brought.entry(*id).or_default().push(tags.clone());
        }
    }
    for (id, tags) in brought {
        if let Some(tags) = songs::clean_tags(&tags.join(",")) {
            result.tagged += tx.execute("UPDATE songs SET tags=?1 WHERE id=?2", rusqlite::params![tags, id]).map_err(|e| e.to_string())?;
        }
    }
    let mut songs = songs;
    for (i, verdict) in verdicts.iter().enumerate() {
        if let (Verdict::Repeated(kept), Some(tags)) = (verdict, songs[i].tags.clone()) {
            let all = songs[*kept].tags.iter().chain([&tags]).cloned().collect::<Vec<_>>().join(",");
            songs[*kept].tags = songs::clean_tags(&all);
        }
    }
    for (i, (s, verdict)) in songs.into_iter().zip(verdicts).enumerate() {
        progress("adding", i);
        match verdict {
            Verdict::Invalid(_) => {
                result.invalid += 1;
                continue;
            }
            Verdict::InLibrary | Verdict::Repeated(_) if !duplicates => {
                result.skipped += 1;
                continue;
            }
            _ => {}
        }
        let extra = search_extra.get(i).cloned().flatten();
        let input = SongInput { title: s.title, lang: s.lang, body: s.body, stanzas: None, author: s.author, key: s.key, tempo: s.tempo, time_signature: s.time_signature, search_extra: extra, tags: s.tags, links: s.links };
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

    fn export_all(c: &Connection) -> (String, usize) {
        let ids: Vec<i64> = c.prepare("SELECT id FROM songs").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        export(c, &ids).unwrap()
    }

    #[test]
    fn only_the_chosen_songs_are_exported() {
        let c = library();
        song(&c, "Amazing", "en", "Amazing grace");
        song(&c, "എന്റെ നായകൻ", "ml", "ഒന്നാം വരി");
        song(&c, "என் தேவன்", "ta", "முதல் வரி");
        let ids: Vec<i64> = c.prepare("SELECT id FROM songs WHERE lang IN ('ml','ta')").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        let (text, count) = export(&c, &ids).unwrap();
        assert_eq!(count, 2);
        assert_eq!(parse(&text).unwrap().iter().map(|s| s.lang.as_str()).collect::<Vec<_>>(), ["ml", "ta"]);
        assert!(export(&c, &[]).is_err());
    }

    fn import(c: &Connection, text: &str) -> Result<ImportResult, String> {
        add(c, parse(text)?, &[], false, &|_, _| {})
    }

    #[test]
    fn a_song_that_cannot_be_added_does_not_hide_another() {
        let c = library();
        let song = |title: &str, body: &str| FileSong { title: title.into(), lang: "en".into(), body: body.into(), match_lyrics: true, ..Default::default() };
        let songs = vec![song("", "Same words"), song("Titled", "Same words"), song("A", ""), song("B", "")];
        assert_eq!(add(&c, songs, &[], false, &|_, _| {}).unwrap(), ImportResult { added: 1, tagged: 0, skipped: 0, invalid: 3 });
    }

    #[test]
    fn songs_with_no_words_are_not_matched_by_their_words() {
        let c = library();
        let song = |title: &str, body: &str| FileSong { title: title.into(), lang: "en".into(), body: body.into(), match_lyrics: true, ..Default::default() };
        let songs = vec![song("One", "[G] [C]"), song("Two", "[Am] [F]")];
        assert_eq!(add(&c, songs, &[], false, &|_, _| {}).unwrap(), ImportResult { added: 2, tagged: 0, skipped: 0, invalid: 0 });
    }

    #[test]
    fn a_song_already_here_gets_tags_only_when_it_has_none() {
        let c = library();
        song(&c, "Old", "en", "Already here");
        let file = |tags: &str| vec![FileSong { title: "Other name".into(), lang: "en".into(), body: "Already, here".into(), tags: Some(tags.into()), match_lyrics: true, ..Default::default() }];
        assert_eq!(add(&c, file("HOPE"), &[], false, &|_, _| {}).unwrap(), ImportResult { added: 0, tagged: 1, skipped: 1, invalid: 0 });
        assert_eq!(add(&c, file("FUNERAL"), &[], false, &|_, _| {}).unwrap().tagged, 0);
        assert_eq!(songs::tags(&c).unwrap(), ["Hope"]);
        // Another untagged song with the same words is not given the tags of a song that already has its own.
        song(&c, "Twin", "en", "Already here!");
        assert_eq!(add(&c, vec![FileSong { title: "Old".into(), ..file("Wedding").remove(0) }].into_iter().map(|s| FileSong { body: "Already here".into(), ..s }).collect(), &[], false, &|_, _| {}).unwrap().tagged, 0);
    }

    #[test]
    fn tags_of_repeated_copies_are_kept() {
        let c = library();
        let copy = |tags: Option<&str>| FileSong { title: "A".into(), lang: "en".into(), body: "Words".into(), tags: tags.map(String::from), ..Default::default() };
        add(&c, vec![copy(None), copy(Some("Hope"))], &[], false, &|_, _| {}).unwrap();
        assert_eq!(songs::tags(&c).unwrap(), ["Hope"]);
    }

    #[test]
    fn repeats_in_the_files_keep_the_copy_with_transliteration() {
        let c = library();
        song(&c, "Old", "en", "Already here");
        let song = |title: &str, body: &str| FileSong { title: title.into(), lang: "en".into(), body: body.into(), match_lyrics: true, ..Default::default() };
        let songs = vec![song("One", "Same words"), song("Two", "Same, words\n~same words"), song("Three", "Same words"), song("Old again", "Already here"), song("", "x")];
        let verdicts = plan(&c, &songs, &|_| {}).unwrap();
        assert_eq!(verdicts[..4], [Verdict::Repeated(1), Verdict::New, Verdict::Repeated(1), Verdict::InLibrary]);
        assert!(matches!(verdicts[4], Verdict::Invalid(_)));
    }

    #[test]
    fn duplicates_are_added_when_asked_for() {
        let c = library();
        song(&c, "Amazing", "en", "Amazing grace");
        let (text, _) = export_all(&c);
        assert_eq!(add(&c, parse(&text).unwrap(), &[], true, &|_, _| {}).unwrap(), ImportResult { added: 1, tagged: 0, skipped: 0, invalid: 0 });
        let n: i64 = c.query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
    }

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
        songs::create(c, SongInput { title: title.into(), lang: lang.into(), body: body.into(), stanzas: None, author: Some("A".into()), key: None, tempo: None, time_signature: None, search_extra: None, tags: None, links: None }).unwrap();
    }

    #[test]
    fn links_come_across_in_a_song_file() {
        let b = library();
        let file = r#"{"format":"worshipbeam-songs","version":1,"songs":[{"title":"T","lang":"en","body":"Line","links":"https://youtu.be/a, https://open.spotify.com/track/b"}]}"#;
        assert_eq!(import(&b, file).unwrap().added, 1);
        let (text, _) = export_all(&b);
        assert_eq!(parse(&text).unwrap()[0].links.as_deref(), Some("https://youtu.be/a,https://open.spotify.com/track/b"));
    }

    #[test]
    fn a_library_exported_and_imported_again_adds_nothing() {
        let a = library();
        song(&a, "എന്റെ നായകൻ", "ml", "ഒന്നാം വരി\nരണ്ടാം വരി");
        song(&a, "Amazing", "en", "Amazing grace");
        let (text, count) = export_all(&a);
        assert_eq!(count, 2);
        assert_eq!(import(&a, &text).unwrap(), ImportResult { added: 0, tagged: 0, skipped: 2, invalid: 0 });
    }

    #[test]
    fn a_new_computer_gets_the_songs_and_a_changed_song_is_added_beside_the_old_one() {
        let a = library();
        song(&a, "Amazing", "en", "Amazing grace");
        let (text, _) = export_all(&a);
        let b = library();
        song(&b, "Amazing", "en", "Amazing grace, how sweet");
        assert_eq!(import(&b, &text).unwrap(), ImportResult { added: 1, tagged: 0, skipped: 0, invalid: 0 });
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
        assert_eq!(r, ImportResult { added: 1, tagged: 0, skipped: 0, invalid: 1 });
    }
}
