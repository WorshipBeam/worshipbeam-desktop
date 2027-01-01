use crate::db::nfc;
use crate::lyrics::{self, Slide};
use crate::tokenchars::INDIC_TOKENCHARS;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use serde::{Deserialize, Serialize};

const SCHEMA_VERSION: i64 = 5;

#[derive(Serialize, Debug, PartialEq)]
pub struct SongHit {
    pub id: i64,
    pub title: String,
    pub lang: String,
}

#[derive(Serialize, Debug)]
pub struct Song {
    pub id: i64,
    pub title: String,
    pub lang: String,
    pub body: String,
    pub author: Option<String>,
    pub key: Option<String>,
    /// The key as stored (`key` is the one shown, which may be transposed).
    pub original_key: Option<String>,
    /// Beats per minute.
    pub tempo: Option<i64>,
    /// Such as "6/8".
    pub time_signature: Option<String>,
    /// Occasion and theme tags such as Hope or Funeral, separated by commas.
    pub tags: Option<String>,
    pub slides: Vec<Slide>,
    /// Addresses of the song on streaming services, separated by commas.
    pub links: Option<String>,
}

fn fts_ddl() -> String {
    format!(
        "DROP TABLE IF EXISTS songs_fts;
         CREATE VIRTUAL TABLE songs_fts USING fts5(
           title, search_text, content='songs', content_rowid='id',
           tokenize=\"unicode61 tokenchars '{INDIC_TOKENCHARS}'\");
         INSERT INTO songs_fts(songs_fts) VALUES('rebuild');
         DROP TRIGGER IF EXISTS songs_ai; DROP TRIGGER IF EXISTS songs_ad; DROP TRIGGER IF EXISTS songs_au;
         CREATE TRIGGER songs_ai AFTER INSERT ON songs BEGIN
           INSERT INTO songs_fts(rowid, title, search_text) VALUES (new.id, new.title, COALESCE(new.search_text, new.body)); END;
         CREATE TRIGGER songs_ad AFTER DELETE ON songs BEGIN
           INSERT INTO songs_fts(songs_fts, rowid, title, search_text) VALUES ('delete', old.id, old.title, COALESCE(old.search_text, old.body)); END;
         CREATE TRIGGER songs_au AFTER UPDATE ON songs BEGIN
           INSERT INTO songs_fts(songs_fts, rowid, title, search_text) VALUES ('delete', old.id, old.title, COALESCE(old.search_text, old.body));
           INSERT INTO songs_fts(rowid, title, search_text) VALUES (new.id, new.title, COALESCE(new.search_text, new.body)); END;
         PRAGMA user_version = {SCHEMA_VERSION};"
    )
}

/// The user's song library lives in the app data folder, because the folder an installed app ships in is
/// read-only. The first time, it starts as a copy of the library that ships with the app. After that it is
/// the user's own: the shipped file is never read again or changed. A build without a shipped library starts the user
/// with an empty one.
pub fn open_user_library(work_path: &Path, shipped_path: &Path) -> Result<Connection, String> {
    if !work_path.exists() {
        if let Some(parent) = work_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if !shipped_path.exists() {
            let conn = Connection::open(work_path).map_err(|e| e.to_string())?;
            create_empty(&conn).map_err(|e| format!("Could not create your song library: {e}"))?;
            return Ok(conn);
        }
        // Copy beside it first and rename, so an interrupted copy never leaves a half-written library behind.
        let partial = work_path.with_extension("db.part");
        let copied = std::fs::copy(shipped_path, &partial).and_then(|_| std::fs::rename(&partial, work_path));
        if let Err(e) = copied {
            let _ = std::fs::remove_file(&partial);
            return Err(format!("Could not create your song library: {e}"));
        }
    }
    let conn = Connection::open(work_path).map_err(|e| e.to_string())?;
    migrate(&conn).map_err(|e| e.to_string())?;
    Ok(conn)
}

/// An empty library at the current schema, the same tables and indexes `migrate` leaves behind.
fn create_empty(conn: &Connection) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "CREATE TABLE songs (
           id INTEGER PRIMARY KEY, title TEXT NOT NULL,
           lang TEXT NOT NULL CHECK (length(lang) BETWEEN 2 AND 8),
           body TEXT NOT NULL, author TEXT, media_url TEXT, notes TEXT, key TEXT, updated_at TEXT,
           search_text TEXT, cloud_id INTEGER);
         CREATE INDEX songs_lang ON songs(lang);",
    )?;
    add_cloud_id(&tx)?;
    add_tags(&tx)?;
    add_meter(&tx)?;
    add_downloads(&tx)?;
    tx.execute_batch(&fts_ddl())?;
    tx.commit()
}

/// One-off upgrades, tracked by `PRAGMA user_version`:
///  v1: NFC-normalize stored text and rebuild FTS with an Indic-aware tokenizer (the default
///      `unicode61` splits Malayalam/Tamil words at vowel signs and virama).
///  v2: drop the `lang IN ('ml','en')` CHECK so any language code can be stored.
///  v3: `search_text` (lyrics without tags/chords) so chords inside words never break search.
///  v4: `cloud_id`, the id a song has in the online catalog (set only on songs added from it).
///  v5: drop `book_numbers`, the songbook numbers nothing used; tidy 26 Malayalam titles (`TITLE_FIXES`).
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    upgrade(conn)?;
    rename_video_url(conn)?;
    add_tags(conn)?;
    add_meter(conn)?;
    split_keys(conn)?;
    add_downloads(conn)
}

/// For downloaded song libraries (`song_library`): the file each language came from, and `pristine` on a song that
/// is still as downloaded. Any change to what the song says clears it, so a later download leaves the song alone.
/// The trigger is kept in the file, so it also works when an older version of the app edits the song.
fn add_downloads(conn: &Connection) -> rusqlite::Result<()> {
    if !conn.prepare("SELECT 1 FROM pragma_table_info('songs') WHERE name='pristine'")?.exists([])? {
        conn.execute_batch("ALTER TABLE songs ADD COLUMN pristine INTEGER")?;
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS downloads (code TEXT PRIMARY KEY, etag TEXT NOT NULL);
         CREATE TRIGGER IF NOT EXISTS songs_edited AFTER UPDATE OF title, lang, body, author, key, tags, tempo, time_signature, media_url ON songs
           WHEN old.pristine = 1 BEGIN UPDATE songs SET pristine = 0 WHERE id = new.id; END;",
    )
}

/// `video_url` became `media_url`, as it holds links to audio as well.
fn rename_video_url(conn: &Connection) -> rusqlite::Result<()> {
    if conn.prepare("SELECT 1 FROM pragma_table_info('songs') WHERE name='video_url'")?.exists([])? {
        conn.execute_batch("ALTER TABLE songs RENAME COLUMN video_url TO media_url")?;
    }
    Ok(())
}

/// `tags` is an extra column that older versions of the app never read or write, so it needs no schema version.
fn add_tags(conn: &Connection) -> rusqlite::Result<()> {
    if !conn.prepare("SELECT 1 FROM pragma_table_info('songs') WHERE name='tags'")?.exists([])? {
        conn.execute_batch("ALTER TABLE songs ADD COLUMN tags TEXT")?;
    }
    Ok(())
}

/// `tempo` (beats per minute) and `time_signature` (such as "6/8"): extra columns like `tags`.
fn add_meter(conn: &Connection) -> rusqlite::Result<()> {
    for (name, kind) in [("tempo", "INTEGER"), ("time_signature", "TEXT")] {
        if !conn.prepare("SELECT 1 FROM pragma_table_info('songs') WHERE name=?1")?.exists([name])? {
            conn.execute_batch(&format!("ALTER TABLE songs ADD COLUMN {name} {kind}"))?;
        }
    }
    Ok(())
}

/// The key alone, with the tempo and time signature typed beside it, as in "F 100 4/4". None when there is nothing to
/// move, or the text holds anything more than those (such as "Ps145" or "E scale").
fn split_key(text: &str) -> Option<(String, Option<i64>, Option<String>)> {
    let (mut key, mut tempo, mut time) = (None, None, None);
    for part in text.split(|c: char| c.is_whitespace() || matches!(c, '-' | '\u{2013}' | ',')).filter(|p| !p.is_empty()) {
        let number = |p: &str| !p.is_empty() && p.len() <= 3 && p.bytes().all(|b| b.is_ascii_digit());
        if time.is_none() && part.split_once('/').is_some_and(|(a, b)| number(a) && number(b)) {
            time = Some(part.to_string());
        } else if let Some(bpm) = number(part).then(|| part.parse().ok()).flatten().filter(|n| TEMPOS.contains(n) && tempo.is_none()) {
            tempo = Some(bpm);
        } else if key.is_none() && is_key(part) {
            key = Some(part.to_string());
        } else {
            return None;
        }
    }
    (tempo.is_some() || time.is_some()).then_some(())?;
    Some((key?, tempo, time))
}

fn is_key(text: &str) -> bool {
    let mut chars = text.chars();
    matches!(chars.next(), Some('A'..='G')) && matches!(chars.as_str().trim_start_matches(['#', 'b', '\u{266f}', '\u{266d}']), "" | "m" | "M")
}

/// Moves a tempo or time signature typed into the key to its own column. A value already there is kept.
fn split_keys(conn: &Connection) -> rusqlite::Result<()> {
    let typed: Vec<(i64, String)> = {
        let mut st = conn.prepare("SELECT id, key FROM songs WHERE key GLOB '*[0-9]*'")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let found: Vec<_> = typed.into_iter().filter_map(|(id, text)| split_key(&text).map(|split| (id, split))).collect();
    if found.is_empty() {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    for (id, (key, tempo, time)) in found {
        tx.execute("UPDATE songs SET key=?1, tempo=COALESCE(tempo, ?2), time_signature=COALESCE(time_signature, ?3) WHERE id=?4", params![key, tempo, time, id])?;
    }
    tx.commit()
}

const TEMPOS: std::ops::RangeInclusive<i64> = 30..=300;

fn upgrade(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version >= SCHEMA_VERSION {
        return Ok(());
    }
    if version >= 3 {
        // Nothing else changed since v3, and redoing it would replace the saved search text of every song.
        let tx = conn.unchecked_transaction()?;
        add_cloud_id(&tx)?;
        tx.execute_batch("DROP TABLE IF EXISTS book_numbers")?;
        fix_titles(&tx)?;
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        return tx.commit();
    }
    // Rebuilding `songs` must not cascade through foreign keys, so FK enforcement is off meanwhile.
    conn.pragma_update(None, "foreign_keys", false)?;
    let result = (|| {
        let tx = conn.unchecked_transaction()?;
        if version < 1 {
            let rows: Vec<(i64, String, String)> = {
                let mut st = tx.prepare("SELECT id, title, body FROM songs")?;
                let it = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
                it.collect::<Result<_, _>>()?
            };
            for (id, title, body) in rows {
                let (t, b) = (nfc(&title), nfc(&body));
                if t != title || b != body {
                    tx.execute("UPDATE songs SET title=?, body=? WHERE id=?", params![t, b, id])?;
                }
            }
        }
        tx.execute_batch("DROP TRIGGER IF EXISTS songs_ai; DROP TRIGGER IF EXISTS songs_ad; DROP TRIGGER IF EXISTS songs_au; DROP TABLE IF EXISTS songs_fts;")?;
        if version < 2 {
            tx.execute_batch(
            "CREATE TABLE songs_new (
               id INTEGER PRIMARY KEY, title TEXT NOT NULL,
               lang TEXT NOT NULL CHECK (length(lang) BETWEEN 2 AND 8),
               body TEXT NOT NULL, author TEXT, video_url TEXT, notes TEXT, key TEXT, updated_at TEXT);
             INSERT INTO songs_new SELECT id, title, lang, body, author, video_url, notes, key, updated_at FROM songs;
             DROP TABLE songs;
             ALTER TABLE songs_new RENAME TO songs;
             CREATE INDEX IF NOT EXISTS songs_lang ON songs(lang);",
            )?;
        }
        let has_column: bool = tx
            .prepare("SELECT 1 FROM pragma_table_info('songs') WHERE name='search_text'")?
            .exists([])?;
        if !has_column {
            tx.execute_batch("ALTER TABLE songs ADD COLUMN search_text TEXT")?;
        }
        let rows: Vec<(i64, String)> = {
            let mut st = tx.prepare("SELECT id, body FROM songs")?;
            let it = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            it.collect::<Result<_, _>>()?
        };
        for (id, body) in rows {
            tx.execute("UPDATE songs SET search_text=? WHERE id=?", params![lyrics::plain_text(&body), id])?;
        }
        add_cloud_id(&tx)?;
        tx.execute_batch("DROP TABLE IF EXISTS book_numbers")?;
        fix_titles(&tx)?;
        tx.execute_batch(&fts_ddl())?;
        tx.commit()
    })();
    conn.pragma_update(None, "foreign_keys", true)?;
    result
}

/// Titles cleaned in the bundled library for v5 (stray scripture references, repeat marks and invisible characters):
/// song id, old title, new title. A user's song is renamed only if it still has the old title.
const TITLE_FIXES: [(i64, &str, &str); 26] = [
    (774, "Daiva snehathil ninnum(thankakireedam)", "Daiva snehathil ninnum (thankakireedam)"),
    (807, "Daivam nal\u{200d}kum vaagdatthngal\u{200d}kke", "Daivam nalkum vaagdatthngalkke"),
    (830, "Daivamam yahovaye s\u{200c}thuthicchiduvin", "Daivamam yahovaye sthuthicchiduvin"),
    (954, "Dushdanmaarin aalochana(vanchipatte)", "Dushdanmaarin aalochana (vanchipatte)"),
    (968, "El shadday\u{200c} sarvashakthan jeevikkunnu ente", "El shadday sarvashakthan jeevikkunnu ente"),
    (1023, "En aath\u{200c}ma sneharoopan", "En aathma sneharoopan"),
    (1095, "En manassuyarunnaho (psalm 45)", "En manassuyarunnaho"),
    (1526, "Ente yeshu velippedaaraay\u{200c}", "Ente yeshu velippedaaraay"),
    (1915, "Kaalam theraaraay kaanthan varaaraay\u{200c}", "Kaalam theraaraay kaanthan varaaraay"),
    (2697, "Nahum 1 15- Nisaaran ini ennil", "Nisaaran ini ennil"),
    (2744, "Nandi karettaam yeshuvin\u{200c}e", "Nandi karettaam yeshuvine"),
    (2976, "Ninnoden daivame njan(Nearer my God)", "Ninnoden daivame njan (Nearer my God)"),
    (3019, "Nithya nithya nithyakaalamaay\u{200c}", "Nithya nithya nithyakaalamaay"),
    (3114, "Njanente kannukal uyarthidunnu ps121", "Njanente kannukal uyarthidunnu"),
    (3194, "Oru daivamund (1 dina 4:9-10)", "Oru daivamund"),
    (3275, "Pandatthe\u{200b}ppole nallorukaalam", "Pandattheppole nallorukaalam"),
    (3367, "Parishudhathmaavin koottaay\u{200c}ma venam", "Parishudhathmaavin koottaayma venam"),
    (3668, "Sar\u{200d}vashakthan\u{200d} neeye", "Sarvashakthan neeye"),
    (4215, "Vag\u{200c}datham cheythavan njaan allayo", "Vagdatham cheythavan njaan allayo"),
    (4316, "Varuvin naam yahovaykku paaduka ps95", "Varuvin naam yahovaykku paaduka"),
    (4506, "Yahenna daivam ennidayanaho - psa 23", "Yahenna daivam ennidayanaho"),
    (4512, "Yahova en nallidayan (ps23 vanchipaattu)", "Yahova en nallidayan (vanchipaattu)"),
    (4527, "Yahova nissi (3) ennarthu paaduvin", "Yahova nissi ennarthu paaduvin"),
    (4551, "Yahovayin koodaram - Psalm 15", "Yahovayin koodaram"),
    (4635, "Yeshu mahonnathane (2) vegam", "Yeshu mahonnathane vegam"),
    (4864, "Yeshuvin pinpe pokanu (I have decided) 1", "Yeshuvin pinpe pokanu (I have decided)"),
];

fn fix_titles(conn: &Connection) -> rusqlite::Result<()> {
    let mut st = conn.prepare("UPDATE songs SET title=?3 WHERE id=?1 AND title=?2")?;
    for (id, old, new) in TITLE_FIXES {
        st.execute(params![id, old, new])?;
    }
    Ok(())
}

fn add_cloud_id(conn: &Connection) -> rusqlite::Result<()> {
    let has_column = conn.prepare("SELECT 1 FROM pragma_table_info('songs') WHERE name='cloud_id'")?.exists([])?;
    if !has_column {
        conn.execute_batch("ALTER TABLE songs ADD COLUMN cloud_id INTEGER")?;
    }
    // `songs_title` makes the "is this catalog song already here" check (same title, language and lyrics) cheap.
    conn.execute_batch("CREATE INDEX IF NOT EXISTS songs_cloud_id ON songs(cloud_id); CREATE INDEX IF NOT EXISTS songs_title ON songs(title)")
}

/// The revision of the shipped library, kept in the file's `application_id` (an integer SQLite never uses itself).
/// A library from before revisions reads as 0. The user's copy is replaced only when the shipped one is newer.
pub fn library_rev(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("PRAGMA application_id", [], |r| r.get(0))
}

/// Whether the library that ships with the app is newer than the user's own copy.
pub fn update_available(conn: &Connection, shipped_path: &Path) -> Result<bool, String> {
    if !shipped_path.exists() {
        return Ok(false);
    }
    let shipped = Connection::open_with_flags(shipped_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    Ok(library_rev(&shipped).map_err(|e| e.to_string())? > library_rev(conn).map_err(|e| e.to_string())?)
}

/// Replaces the user's library with the shipped one. A copy of the old library is saved beside it while the swap runs
/// and deleted once the new library is open, or once the user's old one is back in place. It stays only if the old
/// library could not be restored (a new copy never overwrites an old one).
/// `conn` ends up open on a usable library: the new one, or the user's old one if something failed.
pub fn replace_with_shipped(conn: &mut Connection, work_path: &Path, shipped_path: &Path) -> Result<(), String> {
    let backup = (1..)
        .map(|n| work_path.with_file_name(if n == 1 { "songs.before-update.db".to_string() } else { format!("songs.before-update-{n}.db") }))
        .find(|p| !p.exists())
        .expect("an unused backup name");
    conn.execute("VACUUM INTO ?1", [backup.to_string_lossy().as_ref()]).map_err(|e| format!("Could not save a copy of your songs: {e}"))?;
    // The old connection must be closed before the file is replaced (Windows will not replace an open file).
    *conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
    let partial = work_path.with_extension("db.part");
    let swapped = std::fs::copy(shipped_path, &partial).and_then(|_| {
        for ext in ["db-wal", "db-shm"] {
            let _ = std::fs::remove_file(work_path.with_extension(ext));
        }
        std::fs::rename(&partial, work_path)
    });
    if swapped.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    let open = |path: &Path| Connection::open(path).map_err(|e| e.to_string()).and_then(|c| migrate(&c).map(|_| c).map_err(|e| e.to_string()));
    match (swapped, open(work_path)) {
        (Ok(()), Ok(c)) => {
            *conn = c;
            let _ = std::fs::remove_file(&backup);
            Ok(())
        }
        (Err(e), Ok(c)) => {
            // The user's own library is still in place, so the copy is not needed.
            *conn = c;
            let _ = std::fs::remove_file(&backup);
            Err(format!("Could not update your song library: {e}"))
        }
        (_, Err(e)) => {
            // The new file will not open: put the user's songs back so the app keeps working.
            match std::fs::copy(&backup, work_path).map_err(|e| e.to_string()).and_then(|_| open(work_path)) {
                Ok(c) => {
                    *conn = c;
                    let _ = std::fs::remove_file(&backup);
                    Err(format!("Could not update your song library: {e}"))
                }
                Err(restore) => Err(format!("Could not update your song library: {e}. Your songs are saved in {} (restoring them failed: {restore}).", backup.display())),
            }
        }
    }
}

/// Fields the editor can change. `notes` is left untouched on update.
#[derive(Deserialize, Debug)]
pub struct SongInput {
    pub title: String,
    pub lang: String,
    /// Ignored when `stanzas` is given.
    #[serde(default)]
    pub body: String,
    /// Structured lyrics from the editor; composed into `body`.
    #[serde(default)]
    pub stanzas: Option<Vec<lyrics::StanzaInput>>,
    pub author: Option<String>,
    pub key: Option<String>,
    #[serde(default)]
    pub tempo: Option<i64>,
    #[serde(default)]
    pub time_signature: Option<String>,
    /// The automatic Latin spelling of the lyrics, which only the editor can make (the transliteration engine is
    /// JavaScript). Added to the search index so a song can be found by typing it in English letters.
    #[serde(default)]
    pub search_extra: Option<String>,
    /// Tags separated by commas.
    #[serde(default)]
    pub tags: Option<String>,
    /// Links separated by commas, kept in `media_url`. None leaves them as they are; empty takes them away.
    #[serde(default)]
    pub links: Option<String>,
}

#[derive(Debug, PartialEq)]
pub struct Invalid(pub &'static str);

impl std::fmt::Display for Invalid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

/// Tag names written in capitals by other apps, as they are shown here.
const TAG_NAMES: [(&str, &str); 5] = [("HOLYCOMMUNION", "Holy Communion"), ("SECONDCOMING", "Second Coming"), ("ACTIONSONG", "Action Song"), ("ACTIONSONGS", "Action Song"), ("CHRISTIANLIFE", "Christian Life")];

/// One form for a list of tags: trimmed, each once, and `HOPE` written as `Hope`. None when there are none.
pub fn clean_tags(raw: &str) -> Option<String> {
    let mut tags: Vec<String> = Vec::new();
    for part in raw.split(',') {
        let mut tag = nfc(&part.split_whitespace().collect::<Vec<_>>().join(" "));
        if let Some((_, name)) = TAG_NAMES.iter().find(|(from, _)| from.eq_ignore_ascii_case(&tag)) {
            tag = name.to_string();
        } else if !tag.is_empty() && tag.chars().all(|c| c.is_ascii_lowercase() || c == ' ' || c == '-') {
            tag = tag.split([' ', '-']).filter(|w| !w.is_empty()).map(|w| format!("{}{}", w[..1].to_ascii_uppercase(), &w[1..])).collect::<Vec<_>>().join(" ");
        } else if tag.chars().count() > 3 && tag.chars().all(|c| c.is_ascii_uppercase() || c == ' ') {
            tag = tag.split(' ').map(|w| format!("{}{}", &w[..1], w[1..].to_ascii_lowercase())).collect::<Vec<_>>().join(" ");
        }
        if !tag.is_empty() && !tags.iter().any(|t| t.to_lowercase() == tag.to_lowercase()) {
            tags.push(tag);
        }
    }
    (!tags.is_empty()).then(|| tags.join(","))
}

/// Web addresses one by one: trimmed, each once, anything else left out. None when there are none.
pub fn clean_links(raw: &str) -> Option<String> {
    let mut links: Vec<&str> = Vec::new();
    for link in raw.split(|c: char| c == ',' || c.is_whitespace()) {
        if (link.starts_with("https://") || link.starts_with("http://")) && !links.contains(&link) {
            links.push(link);
        }
    }
    (!links.is_empty()).then(|| links.join(","))
}

/// Every tag used in the library, in alphabetical order.
pub fn tags(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut st = conn.prepare("SELECT DISTINCT tags FROM songs WHERE tags IS NOT NULL")?;
    let lists = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut all: Vec<String> = lists.iter().flat_map(|l| l.split(',')).map(String::from).collect();
    all.sort_by_key(|t| (t.to_lowercase(), t.clone()));
    all.dedup_by_key(|t| t.to_lowercase());
    Ok(all)
}

/// Every writer named in the library, the most used first.
pub fn authors(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut st = conn.prepare("SELECT author FROM songs WHERE IFNULL(author, '') <> '' GROUP BY author ORDER BY COUNT(*) DESC, author")?;
    let rows = st.query_map([], |r| r.get(0))?;
    rows.collect()
}

/// Trims, NFC-normalizes and validates editor input.
pub(crate) fn clean(input: SongInput) -> Result<SongInput, Invalid> {
    let blank = |s: Option<String>| s.map(|s| nfc(s.trim())).filter(|s| !s.is_empty());
    let title = nfc(input.title.trim());
    let raw_body = match &input.stanzas {
        Some(stanzas) => lyrics::compose(stanzas),
        None => input.body.clone(),
    };
    let body = nfc(raw_body.replace("\r\n", "\n").trim());
    let lang = input.lang.trim().to_ascii_lowercase();
    if title.is_empty() {
        return Err(Invalid("Title is required"));
    }
    if body.is_empty() {
        return Err(Invalid("Lyrics are required"));
    }
    if !(2..=8).contains(&lang.len()) || !lang.chars().all(|c| c.is_ascii_alphabetic() || c == '-') {
        return Err(Invalid("Choose a language"));
    }
    let (mut key, mut tempo, mut time_signature) = (blank(input.key), input.tempo, blank(input.time_signature));
    // Songs from a file or the online catalog can still have these typed into the key.
    if let Some((alone, typed_tempo, typed_time)) = key.as_deref().and_then(split_key) {
        key = Some(alone);
        tempo = tempo.or(typed_tempo);
        time_signature = time_signature.or(typed_time);
    }
    let tempo = tempo.filter(|n| TEMPOS.contains(n));
    Ok(SongInput { title, lang, body, stanzas: None, author: blank(input.author), key, tempo, time_signature, search_extra: blank(input.search_extra), tags: input.tags.as_deref().and_then(clean_tags), links: input.links.as_deref().map(|l| clean_links(l).unwrap_or_default()) })
}

/// Why a song could not be saved, if it could not.
pub fn check(title: &str, lang: &str, body: &str) -> Result<(), Invalid> {
    clean(SongInput { title: title.into(), lang: lang.into(), body: body.into(), stanzas: None, author: None, key: None, tempo: None, time_signature: None, search_extra: None, tags: None, links: None }).map(|_| ())
}

/// What the search index holds for a song: its lyrics, any hand-written transliteration, then the automatic one.
pub(crate) fn search_text(s: &SongInput) -> String {
    let plain = lyrics::plain_text(&s.body);
    match &s.search_extra {
        Some(extra) => format!("{plain}\n\n{extra}"),
        None => plain,
    }
}

pub fn create(conn: &Connection, input: SongInput) -> Result<i64, String> {
    let s = clean(input).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO songs (title, lang, body, author, key, search_text, tags, tempo, time_signature, media_url, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULLIF(?10, ''), datetime('now'))",
        params![s.title, s.lang, s.body, s.author, s.key, search_text(&s), s.tags, s.tempo, s.time_signature, s.links],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// The song already in the library for an online catalog song: the one added from it, or an identical one
/// (same title, language and lyrics) such as a song that came with the app.
pub fn find_online(conn: &Connection, cloud_id: i64, input: &SongInput) -> Result<Option<i64>, String> {
    let by_id = conn.query_row("SELECT id FROM songs WHERE cloud_id=?", [cloud_id], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    if by_id.is_some() {
        return Ok(by_id);
    }
    let s = clean(SongInput { title: input.title.clone(), lang: input.lang.clone(), body: input.body.clone(), stanzas: None, author: None, key: None, tempo: None, time_signature: None, search_extra: None, tags: None, links: None })
        .map_err(|e| e.to_string())?;
    conn.query_row("SELECT id FROM songs WHERE title=?1 AND lang=?2 AND body=?3 LIMIT 1", params![s.title, s.lang, s.body], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())
}

/// Adds a song from the online catalog, or returns the one already there (and remembers its catalog id).
/// The boolean says whether a song was added.
pub fn add_online(conn: &Connection, cloud_id: i64, input: SongInput) -> Result<(i64, bool), String> {
    // One transaction, so a song is never left without its catalog id (a retry would then add it twice).
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    if let Some(id) = find_online(&tx, cloud_id, &input)? {
        tx.execute("UPDATE songs SET cloud_id=?1 WHERE id=?2 AND cloud_id IS NULL", params![cloud_id, id]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        return Ok((id, false));
    }
    let id = create(&tx, input)?;
    tx.execute("UPDATE songs SET cloud_id=?1 WHERE id=?2", params![cloud_id, id]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok((id, true))
}

/// Which of these catalog ids are already in the library: catalog id -> library id.
pub fn cloud_ids(conn: &Connection, cloud_ids: &[i64]) -> rusqlite::Result<std::collections::HashMap<i64, i64>> {
    let mut st = conn.prepare("SELECT id FROM songs WHERE cloud_id=?")?;
    let mut found = std::collections::HashMap::new();
    for &c in cloud_ids {
        if let Some(id) = st.query_row([c], |r| r.get(0)).optional()? {
            found.insert(c, id);
        }
    }
    Ok(found)
}

pub fn update(conn: &Connection, id: i64, input: SongInput) -> Result<(), String> {
    let s = clean(input).map_err(|e| e.to_string())?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let before = untouched(&tx, id).map_err(|e| e.to_string())?;
    let n = tx
        .execute(
            "UPDATE songs SET title=?1, lang=?2, body=?3, author=?4, key=?5, search_text=?6, tags=?7, tempo=?8, time_signature=?9, media_url=CASE WHEN ?11 IS NULL THEN media_url ELSE NULLIF(?11, '') END, updated_at=datetime('now') WHERE id=?10",
            params![s.title, s.lang, s.body, s.author, s.key, search_text(&s), s.tags, s.tempo, s.time_signature, id, s.links],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("Song not found".into());
    }
    // Saving a downloaded song without changing it must not stop later downloads from updating it. The editor may
    // lay the same lyrics out differently, so what is compared is what the song says.
    if let Some((old, search, updated_at)) = before {
        if content(&tx, id).map_err(|e| e.to_string())? == old {
            tx.execute("UPDATE songs SET pristine=1, search_text=?2, updated_at=?3 WHERE id=?1", params![id, search, updated_at]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

/// What a song says, for telling whether a save changed it.
type Said = (Option<String>, Option<String>, String, Option<String>); // label, key, lines, transliteration
/// A song as it was before a save: what it says, its search text and its date.
type Before = (Content, Option<String>, Option<String>);

#[derive(PartialEq)]
struct Content {
    fields: [Option<String>; 7],
    tempo: Option<i64>,
    slides: Vec<Said>,
}

fn content(conn: &Connection, id: i64) -> rusqlite::Result<Content> {
    conn.query_row("SELECT title, lang, author, key, tags, time_signature, media_url, tempo, body FROM songs WHERE id=?", [id], |r| {
        let mut fields: [Option<String>; 7] = Default::default();
        for (i, field) in fields.iter_mut().enumerate() {
            *field = r.get::<_, Option<String>>(i)?.filter(|v| !v.is_empty());
        }
        let slides = lyrics::slides(&r.get::<_, String>(8)?)
            .into_iter()
            // The editor numbers verses itself.
            .map(|s| (s.label.map(|l| l.trim_end_matches(|c: char| c.is_ascii_digit() || c == ' ').to_lowercase()), s.custom_key, s.raw, s.translit))
            .collect();
        Ok(Content { fields, tempo: r.get(7)?, slides })
    })
}

/// A still untouched downloaded song: what it says, and what a save would otherwise replace.
fn untouched(conn: &Connection, id: i64) -> rusqlite::Result<Option<Before>> {
    let kept = conn.query_row("SELECT search_text, updated_at FROM songs WHERE id=? AND pristine=1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    kept.map(|(search, updated_at)| Ok((content(conn, id)?, search, updated_at))).transpose()
}

pub fn delete(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM songs WHERE id=?", [id]).map(|_| ())
}

/// Deletes several songs at once: all of them, or none if one fails.
pub fn delete_many(conn: &Connection, ids: &[i64]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    // Taking songs out of the search index one at a time takes seconds for a whole library. For many songs it is
    // far quicker to delete them without the trigger and build the index again from what is left.
    let trigger: Option<String> = if ids.len() < REINDEX_AT {
        None
    } else {
        tx.query_row("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='songs_ad'", [], |r| r.get(0)).optional()?
    };
    if trigger.is_some() {
        tx.execute_batch("DROP TRIGGER songs_ad")?;
    }
    {
        let mut st = tx.prepare("DELETE FROM songs WHERE id=?")?;
        for id in ids {
            st.execute([id])?;
        }
    }
    if let Some(sql) = trigger {
        tx.execute_batch("INSERT INTO songs_fts(songs_fts) VALUES('rebuild')")?;
        tx.execute_batch(&sql)?;
    }
    tx.commit()
}

/// From this many songs, `delete_many` rebuilds the search index instead of updating it.
const REINDEX_AT: usize = 500;

/// Builds an FTS5 query: every whitespace-separated term is quoted (so user input
/// can't inject FTS syntax) and the last one is a prefix match, for search-as-you-type.
pub fn build_fts_query(input: &str) -> Option<String> {
    let terms: Vec<String> = nfc(input)
        .split_whitespace()
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect();
    let (last, rest) = terms.split_last()?;
    let mut q = rest.join(" ");
    if !q.is_empty() {
        q.push(' ');
    }
    q.push_str(last);
    q.push('*');
    Some(q)
}

/// The searches for `input`, best kind of match first, so that a title always comes before lyrics that merely repeat
/// its words: the title begins with the text, the title has every word, the lyrics (or their transliteration) have
/// the words together, and then any song with every word.
fn ranked_queries(input: &str) -> Vec<String> {
    let Some(all) = build_fts_query(input) else { return Vec::new() };
    let words: Vec<String> = nfc(input).split_whitespace().map(|t| format!("\"{}\"", t.replace('"', "\"\""))).collect();
    let together = format!("{} *", words.join(" + "));
    let mut queries = vec![format!("title : ^ {together}"), format!("title : ({all})")];
    if words.len() > 1 {
        queries.push(together); // one word is together with itself
    }
    queries.push(all);
    queries
}

/// A line as it is compared with what was typed: lower case, without punctuation, single spaces.
fn loose(line: &str) -> String {
    let kept: String = line.chars().filter(|c| !c.is_ascii_punctuation()).collect();
    kept.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Whether a song opens with `typed` (already `loose`): its first line, or its first line in Latin letters, which for
/// a song in another script is where the transliteration begins.
fn opens_with(text: &str, typed: &str) -> bool {
    let latin = text.lines().find(|l| l.chars().any(|c| c.is_ascii_alphabetic()));
    text.lines().next().into_iter().chain(latin).any(|l| loose(l).starts_with(typed))
}

/// Search by title and lyrics (a number in the text matches like any other word).
pub fn search(conn: &Connection, input: &str, lang: Option<&str>, limit: usize) -> rusqlite::Result<Vec<SongHit>> {
    search_tagged(conn, input, lang, None, limit)
}

/// `search`, kept to the songs that have `tag`.
pub fn search_tagged(conn: &Connection, input: &str, lang: Option<&str>, tag: Option<&str>, limit: usize) -> rusqlite::Result<Vec<SongHit>> {
    let input = input.trim();
    let mut ids: Vec<(i64, String, String)> = Vec::new();
    let lang = lang.unwrap_or("");
    let tag = tag.unwrap_or("");
    // Left out of the query without a tag, so that the plain search stays as it was.
    let tagged = |column: &str| if tag.is_empty() { "?4=''".to_string() } else { format!("instr(lower(',' || IFNULL({column}, '') || ','), lower(',' || ?4 || ',')) > 0") };
    let queries = ranked_queries(input);
    if !queries.is_empty() {
        let sql = |columns: &str, order: &str| {
            format!(
                "SELECT s.id, s.title, s.lang, {columns} FROM songs_fts f JOIN songs s ON s.id=f.rowid
                 WHERE songs_fts MATCH ?1 AND (?2='' OR s.lang=?2) AND {}
                 ORDER BY {order} LIMIT ?3",
                tagged("s.tags")
            )
        };
        let typed = loose(&nfc(input));
        let mut seen = std::collections::HashSet::new();
        for (tier, q) in queries.iter().enumerate() {
            if ids.len() >= limit {
                break;
            }
            // Among titles that begin with the text the shortest is first, so an exact title leads. In the lyrics,
            // songs that open with the text go before those that only have it further on.
            let lyrics = tier >= 2;
            let order = if tier == 0 { "length(s.title), bm25(songs_fts, 5.0, 1.0)" } else { "bm25(songs_fts, 5.0, 1.0)" };
            let mut st = conn.prepare(&sql(if lyrics { "COALESCE(s.search_text, s.body)" } else { "''" }, order))?;
            let rows = st.query_map(params![q, lang, limit as i64, tag], |r| {
                let opening = lyrics && !typed.is_empty() && opens_with(r.get_ref(3)?.as_str()?, &typed);
                Ok((opening, (r.get(0)?, r.get(1)?, r.get(2)?)))
            })?;
            let mut rows = rows.collect::<rusqlite::Result<Vec<(bool, (i64, String, String))>>>()?;
            rows.sort_by_key(|(opening, _)| !opening); // stable: the score still orders each half
            for (_, row) in rows {
                if ids.len() < limit && seen.insert(row.0) {
                    ids.push(row);
                }
            }
        }
    } else {
        let mut st = conn.prepare(&format!("SELECT id, title, lang FROM songs WHERE (?1='' OR lang=?1) AND {} ORDER BY title LIMIT ?2", tagged("tags").replace("?4", "?3")))?;
        let rows = st.query_map(params![lang, limit as i64, tag], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        for r in rows {
            ids.push(r?);
        }
    }
    Ok(ids.into_iter().map(|(id, title, lang)| SongHit { id, title, lang }).collect())
}

/// Distinct song languages (ISO codes) present in the library.
pub fn languages(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut st = conn.prepare("SELECT DISTINCT lang FROM songs ORDER BY lang")?;
    let rows = st.query_map([], |r| r.get(0))?;
    rows.collect()
}

/// A song as it is shown: chords moved by `transpose` semitones and stanzas longer than `max_lines` split
/// (0 means no limit). `body` stays exactly as stored, so editing a song never saves a moved or split version.
/// The spelling follows the new key, so a song in Eb shows Ab and Bb, not G# and A#.
pub fn view(conn: &Connection, id: i64, max_lines: usize, transpose: i32) -> rusqlite::Result<Song> {
    let mut song = get(conn, id)?;
    if transpose.rem_euclid(12) != 0 {
        let flats = song.original_key.as_deref().and_then(|k| lyrics::flats_after(k, transpose));
        song.slides = lyrics::slides(&lyrics::transpose_text_in(&song.body, transpose, flats));
        song.key = song.key.map(|k| lyrics::transpose_key(&k, transpose));
    }
    if max_lines > 0 {
        song.slides = lyrics::limit_lines(song.slides, max_lines);
    }
    Ok(song)
}

pub fn get(conn: &Connection, id: i64) -> rusqlite::Result<Song> {
    conn.query_row(
        "SELECT id, title, lang, body, author, key, tags, tempo, time_signature, media_url FROM songs WHERE id=?",
        [id],
        |r| {
            let body: String = r.get(3)?;
            Ok(Song {
                id: r.get(0)?,
                title: r.get(1)?,
                lang: r.get(2)?,
                slides: lyrics::slides(&body),
                body,
                author: r.get(4)?,
                original_key: r.get(5)?,
                key: r.get(5)?,
                tags: r.get(6)?,
                tempo: r.get(7)?,
                time_signature: r.get(8)?,
                links: r.get(9)?,
            })
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tempo_and_time_signature_typed_into_the_key_are_moved_out() {
        let split = |t: &str| split_key(t).map(|(k, tempo, time)| (k, tempo, time.unwrap_or_default()));
        assert_eq!(split("F 100 4/4"), Some(("F".into(), Some(100), "4/4".into())));
        assert_eq!(split("F#m-6/8"), Some(("F#m".into(), None, "6/8".into())));
        assert_eq!(split("A 68"), Some(("A".into(), Some(68), String::new())));
        for text in ["G", "Ps145", "E scale", "E to F#", "G7", "4/4"] {
            assert_eq!(split(text), None, "{text}");
        }
        let c = Connection::open_in_memory().unwrap();
        create_empty(&c).unwrap();
        c.execute("INSERT INTO songs(id,title,lang,body,key) VALUES(1,'a','en','x','Gm- 4/4')", []).unwrap();
        migrate(&c).unwrap();
        let song = get(&c, 1).unwrap();
        assert_eq!((song.key.as_deref(), song.tempo, song.time_signature.as_deref()), (Some("Gm"), None, Some("4/4")));
    }

    #[test]
    fn a_title_comes_before_lyrics_that_repeat_its_words() {
        let c = Connection::open_in_memory().unwrap();
        create_empty(&c).unwrap();
        let add = |title: &str, body: &str| create(&c, input(title, "en", body)).unwrap();
        let repeats = add("Morning", &"amazing grace ".repeat(20));
        let scattered = add("Evening", "grace that is amazing");
        let inside = add("The Amazing Grace Song", "other words");
        let title = add("Amazing Grace", "other words");
        let found = |q: &str| search(&c, q, None, 10).unwrap().iter().map(|h| h.id).collect::<Vec<_>>();
        assert_eq!(found("amazing gra"), vec![title, inside, repeats, scattered]);
        assert_eq!(search(&c, "amazing grace", None, 1).unwrap()[0].id, title);
        assert!(found("\"amazing OR (").is_empty()); // search syntax typed by the user is just text

        // An exact title leads a longer one, and a song that opens with the words leads one that repeats them later.
        let longer = add("Morning Star Reprise", "la");
        let exact = add("Morning Star", &"a long line of other words\n".repeat(30));
        assert_eq!(found("morning star"), vec![exact, longer]);
        let repeating = add("Praise", &format!("തുടക്കം\nthudakkam\n\n{}", "yeshuve nandi\n".repeat(20)));
        let opens = add("യേശുവേ", "യേശുവേ നന്ദി\nYeshuve, nandi\nmore words here");
        assert_eq!(found("yeshuve nandi"), vec![opens, repeating]);
    }

    #[test]
    fn tags_are_tidied_kept_and_searched() {
        assert_eq!(clean_tags(" HOPE, holycommunion ,HOLYCOMMUNION, Hope,, പ്രത്യാശ").as_deref(), Some("Hope,Holy Communion,പ്രത്യാശ"));
        assert_eq!(clean_tags("praise,christian-living").as_deref(), Some("Praise,Christian Living"));
        assert_eq!(clean_tags(" , "), None);
        let c = Connection::open_in_memory().unwrap();
        create_empty(&c).unwrap();
        let mut song = input("A", "ml", "ഒന്നാം വരി");
        song.tags = Some("HOPE,FUNERAL".into());
        let id = create(&c, song).unwrap();
        create(&c, input("B", "ml", "രണ്ടാം വരി")).unwrap();
        assert_eq!(get(&c, id).unwrap().tags.as_deref(), Some("Hope,Funeral"));
        assert_eq!(tags(&c).unwrap(), ["Funeral", "Hope"]);
        for query in ["", "ഒന്നാം"] {
            let hits = search_tagged(&c, query, None, Some("Funeral"), 10).unwrap();
            assert_eq!(hits.iter().map(|h| h.id).collect::<Vec<_>>(), [id]);
        }
        assert!(search_tagged(&c, "", None, Some("Fun"), 10).unwrap().is_empty());
        // Capitals never make a second tag.
        let mut other = input("C", "ml", "മൂന്നാം വരി");
        other.tags = Some("funERAL".into());
        create(&c, other).unwrap();
        assert_eq!(tags(&c).unwrap().len(), 2);
        assert_eq!(search_tagged(&c, "", None, Some("Funeral"), 10).unwrap().len(), 2);
    }

    #[test]
    fn deleting_very_many_songs_keeps_the_search_index_right() {
        let c = open_user_library(Path::new(":memory:"), Path::new("/nowhere")).unwrap();
        let ids: Vec<i64> = (0..REINDEX_AT + 1).map(|n| create(&c, input(&format!("Song {n}"), "ml", "ദൈവം")).unwrap()).collect();
        delete_many(&c, &ids[1..]).unwrap();
        assert_eq!(search(&c, "ദൈവം", None, 10).unwrap().len(), 1);
        // The trigger is back: a later delete still leaves the index.
        delete(&c, ids[0]).unwrap();
        assert!(search(&c, "ദൈവം", None, 10).unwrap().is_empty());
        c.execute_batch("INSERT INTO songs_fts(songs_fts, rank) VALUES('integrity-check', 1)").unwrap();
    }

    #[test]
    fn delete_many_removes_only_the_given_songs() {
        let c = fixture();
        delete_many(&c, &[1, 3]).unwrap();
        let left: i64 = c.query_row("SELECT group_concat(id, '') FROM (SELECT id FROM songs ORDER BY id)", [], |r| r.get::<_, String>(0)).unwrap().parse().unwrap();
        assert_eq!(left, 24);
    }

    fn fixture() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT NOT NULL, lang TEXT NOT NULL CHECK (lang IN ('ml','en')),
               body TEXT NOT NULL, author TEXT, video_url TEXT, notes TEXT, key TEXT, updated_at TEXT, tags TEXT);
             CREATE TABLE book_numbers (book TEXT NOT NULL, number TEXT NOT NULL, song_id INTEGER NOT NULL,
               PRIMARY KEY (book, number));
             CREATE VIRTUAL TABLE songs_fts USING fts5(title, body, content='songs', content_rowid='id');",
        )
        .unwrap();
        let rows = [
            (1, "ദൈവം സ്നേഹം ആകുന്നു", "ml", "ദൈവം സ്നേഹം ആകുന്നു\nഎന്നെ സ്നേഹിക്കുന്നു"),
            (2, "ദൈവ വചനം", "ml", "ദൈവ വചനം എന്റെ ദീപം"),
            (3, "ஆண்டவர் என் மேய்ப்பர்", "en", "ஆண்டவர் என் மேய்ப்பர் எனக்குக் குறைவில்லை"),
            (4, "Amazing Grace", "en", "Amazing grace how sweet the sound"),
        ];
        for (id, t, l, b) in rows {
            c.execute("INSERT INTO songs(id,title,lang,body) VALUES(?,?,?,?)", params![id, t, l, b]).unwrap();
        }
        c.execute("INSERT INTO book_numbers VALUES('VerseView','12',4)", []).unwrap(); // a library from before v5
        migrate(&c).unwrap();
        // Only possible because the migration relaxed the ('ml','en') language CHECK.
        c.execute("UPDATE songs SET lang='ta' WHERE id=3", []).unwrap();
        c
    }

    fn has_table(c: &Connection, name: &str) -> bool {
        c.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", [name], |r| r.get::<_, i64>(0)).unwrap() > 0
    }

    fn ids(c: &Connection, q: &str) -> Vec<i64> {
        let mut v: Vec<i64> = search(c, q, None, 50).unwrap().into_iter().map(|h| h.id).collect();
        v.sort();
        v
    }

    fn input(title: &str, lang: &str, body: &str) -> SongInput {
        SongInput { title: title.into(), lang: lang.into(), body: body.into(), stanzas: None, author: Some("  ".into()), key: Some("G".into()), search_extra: None, tempo: None, time_signature: None, tags: None, links: None }
    }

    #[test]
    fn create_update_delete_keep_search_in_sync() {
        let c = fixture();
        let id = create(&c, input("  പുതിയ ഗാനം ", "ML", "ഒന്നാം വരി\r\n\r\nരണ്ടാം വരി")).unwrap();
        assert_eq!(ids(&c, "പുതിയ"), vec![id]);
        let song = get(&c, id).unwrap();
        assert_eq!((song.title.as_str(), song.lang.as_str(), song.author, song.key.as_deref()), ("പുതിയ ഗാനം", "ml", None, Some("G")));
        assert_eq!(song.slides.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), vec!["ഒന്നാം വരി", "രണ്ടാം വരി"]);

        update(&c, id, input("മാറ്റം", "ml", "പുതിയ വരികൾ")).unwrap();
        assert_eq!(ids(&c, "പുതിയ"), vec![id]); // the new body still contains it
        assert_eq!(ids(&c, "ഒന്നാം"), Vec::<i64>::new()); // old lyrics are gone from the index
        assert_eq!(ids(&c, "മാറ്റം"), vec![id]);

        delete(&c, id).unwrap();
        assert!(ids(&c, "മാറ്റം").is_empty());
        assert!(get(&c, id).is_err());
    }

    #[test]
    fn songs_can_be_saved_from_editor_stanzas() {
        let c = fixture();
        let stanza = |label: &str, lyrics: &str| lyrics::StanzaInput { label: Some(label.into()), lyrics: lyrics.into(), ..Default::default() };
        let id = create(
            &c,
            SongInput {
                title: "ഘടന".into(), lang: "ml".into(), body: String::new(), author: None, key: None, search_extra: None, tempo: None, time_signature: None, tags: None, links: None,
                stanzas: Some(vec![stanza("Verse", "[C]ഒന്നാം വരി"), stanza("Chorus", "പല്ലവി")]),
            },
        )
        .unwrap();
        let song = get(&c, id).unwrap();
        assert_eq!(song.body, "#Verse 1\n[C]ഒന്നാം വരി\n\n#Chorus\nപല്ലവി");
        assert_eq!(song.slides.len(), 2);
        assert_eq!(ids(&c, "പല്ലവി"), vec![id]);
        // No stanzas with text: same validation message as an empty body.
        let empty = SongInput { title: "t".into(), lang: "ml".into(), body: String::new(), author: None, key: None, tags: None, search_extra: None, tempo: None, time_signature: None, stanzas: Some(vec![stanza("Verse", "  ")]), links: None };
        assert_eq!(create(&c, empty).unwrap_err(), "Lyrics are required");
    }

    #[test]
    fn an_older_library_has_its_link_column_renamed() {
        let c = Connection::open_in_memory().unwrap();
        create_empty(&c).unwrap();
        c.execute_batch("ALTER TABLE songs RENAME COLUMN media_url TO video_url; INSERT INTO songs (id, title, lang, body, video_url) VALUES (1, 't', 'en', 'words', 'https://youtu.be/a');").unwrap();
        migrate(&c).unwrap();
        assert_eq!(get(&c, 1).unwrap().links.as_deref(), Some("https://youtu.be/a"));
    }

    #[test]
    fn links_are_cleaned_kept_and_removed() {
        let c = fixture();
        let with = |links: Option<&str>| SongInput { links: links.map(String::from), ..input("t", "en", "words") };
        let id = create(&c, with(Some(" https://youtu.be/a ,\nnot-a-link, https://youtu.be/a,http://b.test/x"))).unwrap();
        assert_eq!(get(&c, id).unwrap().links.as_deref(), Some("https://youtu.be/a,http://b.test/x"));
        update(&c, id, with(None)).unwrap();
        assert!(get(&c, id).unwrap().links.is_some());
        update(&c, id, with(Some(""))).unwrap();
        assert_eq!(get(&c, id).unwrap().links, None);
    }

    #[test]
    fn editor_input_is_validated() {
        let c = fixture();
        assert_eq!(create(&c, input("  ", "ml", "x")).unwrap_err(), "Title is required");
        assert_eq!(create(&c, input("t", "ml", " \n ")).unwrap_err(), "Lyrics are required");
        assert_eq!(create(&c, input("t", "", "x")).unwrap_err(), "Choose a language");
        assert_eq!(create(&c, input("t", "m1; drop", "x")).unwrap_err(), "Choose a language");
        assert_eq!(update(&c, 12345, input("t", "ml", "x")).unwrap_err(), "Song not found");
    }

    #[test]
    fn migration_allows_any_language_and_keeps_data() {
        let c = fixture(); // fixture() already migrated a table that had the ('ml','en') CHECK
        let id = create(&c, input("தமிழ் பாடல்", "ta", "ஆண்டவர் நல்லவர்")).unwrap();
        assert_eq!(ids(&c, "ஆண்டவர்"), vec![3, id]);
        let n: i64 = c.query_row("SELECT count(*) FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 5);
        assert!(!has_table(&c, "book_numbers"), "the unused songbook numbers are dropped");
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
    }

    #[test]
    fn chords_and_tags_do_not_break_search() {
        let c = fixture();
        let id = create(&c, input("ഗാനം", "ml", "#Verse 1\n[C]ദൈവം [Dsus4]സ്നേഹം\n~daivam sneham")).unwrap();
        assert_eq!(ids(&c, "സ്നേഹം"), vec![1, id]); // song 1 also has it
        assert_eq!(ids(&c, "daivam"), vec![id]); // hand-written transliteration is searchable
        assert!(ids(&c, "verse").is_empty()); // tags are not lyrics
        assert!(ids(&c, "dsus4").is_empty()); // neither are chords
    }

    #[test]
    fn malayalam_word_is_not_split_at_vowel_signs() {
        let c = fixture();
        // "ദൈവം" (with anusvara) must not match song 2, which only has "ദൈവ".
        assert_eq!(ids(&c, "ദൈവം"), vec![1]);
        assert_eq!(ids(&c, "ദൈവ"), vec![1, 2]); // prefix search
    }

    #[test]
    fn conjuncts_and_tamil_pulli_are_searchable() {
        let c = fixture();
        assert_eq!(ids(&c, "സ്നേഹം"), vec![1]);
        assert_eq!(ids(&c, "மேய்ப்பர்"), vec![3]);
        assert_eq!(ids(&c, "ஆண்ட"), vec![3]);
    }

    #[test]
    fn decomposed_query_matches_nfc_data() {
        let c = fixture();
        // Tamil "கொ" typed as two vowel signs (U+0BC6 + U+0BBE) composes to U+0BCA.
        assert_eq!(ids(&c, "\u{b95}\u{bc6}\u{bbe}"), ids(&c, "\u{b95}\u{bca}"));
    }

    #[test]
    fn the_language_filter_works() {
        let c = fixture();
        assert!(search(&c, "grace", Some("ml"), 10).unwrap().is_empty());
        assert_eq!(search(&c, "grace", Some("en"), 10).unwrap()[0].title, "Amazing Grace");
    }

    #[test]
    fn a_song_can_be_shown_transposed_and_split_without_changing_what_is_stored() {
        let c = fixture();
        let body = "#Verse 1\n[C]one\n[G]two\n[Am]three\n[F]four\n[C]five";
        c.execute("INSERT INTO songs(id,title,lang,body,key) VALUES(50,'Shown','en',?,'C')", [body]).unwrap();
        let plain = view(&c, 50, 0, 0).unwrap();
        assert_eq!((plain.slides.len(), plain.key.as_deref()), (1, Some("C")));
        let shown = view(&c, 50, 3, 2).unwrap();
        assert_eq!(shown.slides.iter().map(|s| s.lines.len()).collect::<Vec<_>>(), vec![3, 2]);
        assert_eq!(shown.slides[0].raw, "[D]one\n[A]two\n[Bm]three");
        assert_eq!(shown.key.as_deref(), Some("D"));
        assert_eq!(shown.body, body); // the stored text is untouched, so the editor never sees a moved copy
        assert_eq!(get(&c, 50).unwrap().slides[0].raw, "[C]one\n[G]two\n[Am]three\n[F]four\n[C]five");
    }

    #[test]
    fn a_song_without_a_usable_key_keeps_its_own_spelling() {
        let c = fixture();
        c.execute("INSERT INTO songs(id,title,lang,body,key) VALUES(52,'NoKey','en','[Ab]one [Bb]two',''),(53,'Free','en','[Ab]one [Bb]two','Unknown')", []).unwrap();
        assert_eq!(view(&c, 52, 0, 2).unwrap().slides[0].raw, "[Bb]one [C]two");
        assert_eq!(view(&c, 53, 0, 1).unwrap().slides[0].raw, "[A]one [B]two");
    }

    #[test]
    fn a_transposed_song_is_spelled_for_its_new_key() {
        let c = fixture();
        c.execute("INSERT INTO songs(id,title,lang,body,key) VALUES(51,'Spell','en','[A]one [E]two [F#m]three [D]four','A')", []).unwrap();
        assert_eq!(view(&c, 51, 0, 1).unwrap().slides[0].raw, "[Bb]one [F]two [Gm]three [Eb]four"); // Bb is a flat key
        assert_eq!(view(&c, 51, 0, 2).unwrap().slides[0].raw, "[B]one [F#]two [G#m]three [E]four");
    }

    #[test]
    fn fts_syntax_in_input_is_neutralised() {
        let c = fixture();
        assert!(search(&c, "\" OR * (", None, 10).is_ok());
        assert_eq!(build_fts_query("a \"b"), Some("\"a\" \"\"\"b\"*".to_string()));
        assert_eq!(build_fts_query("   "), None);
    }

    #[test]
    fn triggers_keep_index_in_sync() {
        let c = fixture();
        c.execute("INSERT INTO songs(id,title,lang,body) VALUES(9,'പുതിയ','ml','പുതിയ ഗാനം')", []).unwrap();
        assert_eq!(ids(&c, "ഗാനം"), vec![9]);
        c.execute("DELETE FROM songs WHERE id=9", []).unwrap();
        assert!(ids(&c, "ഗാനം").is_empty());
    }

    #[test]
    fn the_first_launch_copies_the_shipped_library_and_after_that_it_is_the_users_own() {
        let dir = std::env::temp_dir().join(format!("wb-songs-copy-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let shipped = dir.join("shipped.db");
        {
            let c = Connection::open(&shipped).unwrap();
            c.execute_batch(
                "CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT NOT NULL, lang TEXT NOT NULL CHECK (lang IN ('ml','en')),
                   body TEXT NOT NULL, author TEXT, video_url TEXT, notes TEXT, key TEXT, updated_at TEXT);
                 CREATE TABLE book_numbers (book TEXT NOT NULL, number TEXT NOT NULL, song_id INTEGER NOT NULL, PRIMARY KEY (book, number));
                 INSERT INTO songs (id, title, lang, body) VALUES (1, 'Amazing Grace', 'en', 'Amazing grace how sweet the sound');",
            )
            .unwrap();
        }
        let work = dir.join("data").join("songs.db"); // the folder does not exist yet
        let c = open_user_library(&work, &shipped).unwrap();
        assert_eq!(search(&c, "grace", None, 10).unwrap().len(), 1);
        let mine = create(&c, input("My Song", "en", "My words")).unwrap();
        drop(c);
        // A later launch keeps the user's additions and does not copy the shipped file again.
        let c = open_user_library(&work, &shipped).unwrap();
        assert_eq!(get(&c, mine).unwrap().title, "My Song");
        // The shipped file is untouched.
        let s = Connection::open(&shipped).unwrap();
        let n: i64 = s.query_row("SELECT count(*) FROM songs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn without_a_shipped_library_the_user_starts_with_an_empty_one() {
        let dir = std::env::temp_dir().join(format!("wb_empty_lib_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (work, missing) = (dir.join("data").join("songs.db"), dir.join("missing.db"));
        let c = open_user_library(&work, &missing).unwrap();
        let count = |c: &Connection| -> i64 { c.query_row("SELECT count(*) FROM songs", [], |r| r.get(0)).unwrap() };
        assert_eq!(count(&c), 0);
        let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert!(!update_available(&c, &missing).unwrap());
        let id = create(&c, input("മഹത്വം", "ml", "ദൈവം നല്ലവൻ")).unwrap();
        assert_eq!(search(&c, "ദൈവം", Some("ml"), 10).unwrap().len(), 1);
        drop(c);
        // The next launch opens the same library and keeps the song.
        let c = open_user_library(&work, &missing).unwrap();
        assert_eq!(get(&c, id).unwrap().title, "മഹത്വം");
        assert_eq!(count(&c), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn extra_search_text_is_saved_and_replaced_on_every_save() {
        let c = fixture();
        let mut i = input("Song", "ml", "അദ്വിതീയം");
        i.search_extra = Some("advitheeyam".into());
        let id = create(&c, i).unwrap();
        assert_eq!(ids(&c, "advitheeyam"), vec![id]);
        assert_eq!(ids(&c, "അദ്വിതീയം"), vec![id]);
        // Saving without the extra drops the old one; a hand-written ~ line is always kept.
        update(&c, id, input("Song", "ml", "അദ്വിതീയം\n~ kripa")).unwrap();
        assert!(ids(&c, "advitheeyam").is_empty());
        assert_eq!(ids(&c, "kripa"), vec![id]);
    }

    #[test]
    fn a_newer_shipped_library_replaces_the_users_and_the_copy_goes_once_it_worked() {
        let dir = std::env::temp_dir().join(format!("worshipbeam_replace_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (work, shipped) = (dir.join("songs.db"), dir.join("shipped.db"));
        let make = |path: &Path, rev: i64, title: &str| {
            let c = Connection::open(path).unwrap();
            c.execute_batch(&format!(
                "CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT NOT NULL, lang TEXT NOT NULL CHECK (length(lang) BETWEEN 2 AND 8),
                   body TEXT NOT NULL, author TEXT, video_url TEXT, notes TEXT, key TEXT, updated_at TEXT, search_text TEXT);
                 CREATE TABLE book_numbers (book TEXT NOT NULL, number TEXT NOT NULL, song_id INTEGER NOT NULL, PRIMARY KEY (book, number));
                 INSERT INTO songs (title, lang, body) VALUES ('{title}', 'ml', 'x'); PRAGMA application_id = {rev};"
            ))
            .unwrap();
        };
        make(&work, 0, "mine");
        make(&shipped, 1, "new");
        let mut conn = open_user_library(&work, &shipped).unwrap();
        assert!(update_available(&conn, &shipped).unwrap());
        replace_with_shipped(&mut conn, &work, &shipped).unwrap();
        let title = |c: &Connection| c.query_row("SELECT title FROM songs", [], |r| r.get::<_, String>(0)).unwrap();
        assert_eq!(title(&conn), "new");
        assert!(!update_available(&conn, &shipped).unwrap());
        assert!(!dir.join("songs.before-update.db").exists(), "the copy is removed once the update worked");
        // A failed copy leaves the user's library in place and open, and no copy is left behind.
        let mut conn = Connection::open(&work).unwrap();
        assert!(replace_with_shipped(&mut conn, &work, &dir.join("missing.db")).is_err());
        assert_eq!(title(&conn), "new");
        assert!(!dir.join("songs.before-update.db").exists());
        // A shipped file that will not open: the user's songs are put back from the copy.
        std::fs::write(dir.join("broken.db"), b"this is not a database").unwrap();
        assert!(replace_with_shipped(&mut conn, &work, &dir.join("broken.db")).is_err());
        assert_eq!(title(&conn), "new");
        assert!(!dir.join("songs.before-update.db").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_v3_library_gets_cloud_id_without_losing_search_text() {
        let c = fixture();
        c.execute("UPDATE songs SET search_text='kept spelling' WHERE id=1", []).unwrap();
        c.execute_batch("DROP INDEX songs_cloud_id; ALTER TABLE songs DROP COLUMN cloud_id; PRAGMA user_version = 3;").unwrap();
        migrate(&c).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        assert_eq!(ids(&c, "kept"), vec![1]);
        c.execute("UPDATE songs SET cloud_id=7 WHERE id=1", []).unwrap();
    }

    #[test]
    fn title_fixes_rename_only_songs_that_still_have_the_old_title() {
        let c = fixture();
        let (id, old, new) = TITLE_FIXES[0];
        let other = TITLE_FIXES[1];
        c.execute_batch("PRAGMA user_version = 4").unwrap();
        c.execute("INSERT INTO songs(id,title,lang,body) VALUES(?,?,'ml','x')", params![id, old]).unwrap();
        c.execute("INSERT INTO songs(id,title,lang,body) VALUES(?,?,'ml','x')", params![other.0, "My own name"]).unwrap();
        migrate(&c).unwrap();
        let title = |i: i64| c.query_row("SELECT title FROM songs WHERE id=?", [i], |r| r.get::<_, String>(0)).unwrap();
        assert_eq!((title(id).as_str(), title(other.0).as_str()), (new, "My own name"));
        assert!(ids(&c, new.split(' ').next().unwrap()).contains(&id)); // the search index follows the new title
        migrate(&c).unwrap(); // running again changes nothing
        assert_eq!(title(id), new);
    }

    #[test]
    fn an_online_song_is_added_once_and_recognized_afterwards() {
        let c = fixture();
        let song = || input("ഓൺലൈൻ ഗാനം", "ml", "ആദ്യ വരി\nരണ്ടാം വരി");
        let (id, added) = add_online(&c, 41, song()).unwrap();
        assert!(added);
        assert_eq!(add_online(&c, 41, song()).unwrap(), (id, false));
        assert_eq!(cloud_ids(&c, &[41, 42]).unwrap().get(&41), Some(&id));
        assert!(!cloud_ids(&c, &[41, 42]).unwrap().contains_key(&42));
        // An identical song that was not added from the catalog (one that came with the app) is reused and tagged.
        let own = create(&c, input("My song", "en", "same words")).unwrap();
        assert_eq!(add_online(&c, 99, input("My song", "en", "same words")).unwrap(), (own, false));
        assert_eq!(cloud_ids(&c, &[99]).unwrap().get(&99), Some(&own));
        // The same title with other lyrics is a different song.
        let (other, added) = add_online(&c, 100, input("My song", "en", "other words")).unwrap();
        assert!(added && other != own);
    }

    #[test]
    fn real_library_if_present() {
        let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../data/songs.db");
        if !p.exists() {
            return;
        }
        let tmp = std::env::temp_dir().join("worshipbeam_songs_test.db");
        std::fs::copy(&p, &tmp).unwrap();
        let c = Connection::open(&tmp).unwrap();
        let count = |t: &str| -> i64 { c.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get(0)).unwrap() };
        let before = count("songs");
        migrate(&c).unwrap();
        assert_eq!(count("songs"), before, "migration lost rows");
        let gone: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE name LIKE '%book_numbers%'", [], |r| r.get(0)).unwrap();
        assert_eq!(gone, 0, "book_numbers and its indexes are dropped");
        let word = search(&c, "ദൈവം", Some("ml"), 5000).unwrap().len();
        let like: i64 = c
            .query_row("SELECT count(*) FROM songs WHERE lang='ml' AND (title LIKE '%ദൈവം%' OR body LIKE '%ദൈവം%')", [], |r| r.get(0))
            .unwrap();
        // LIKE also hits mid-word substrings, so allow a small shortfall; the old
        // tokenizer over-matched ~2x (1212 vs 555) because it split words at the anusvara.
        assert!(word as i64 * 100 >= like * 95, "{word} << {like}");
        assert!((word as i64) < like * 2, "{word} looks over-matched vs {like}");
        let _ = std::fs::remove_file(tmp);
    }
}


