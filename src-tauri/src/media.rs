//! Media library: images, videos and audio copied into the app's own folder, so an event keeps working
//! if the original file moves. Rows live in the events database; files in `<app data>/media/`.

use crate::db::nfc;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::io::Read;
use std::path::Path;

const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_VIDEO_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_AUDIO_BYTES: u64 = 500 * 1024 * 1024;
const MAX_THUMB_BYTES: usize = 600 * 1024;

#[derive(Serialize, Debug)]
pub struct MediaItem {
    pub id: i64,
    pub kind: String,
    pub name: String,
    pub bytes: i64,
    /// Absolute paths; the webview loads them through the scoped asset protocol.
    pub path: String,
    pub thumb: Option<String>,
    pub last_used: Option<String>,
    /// A picture pasted into a theme or a slide design: it is not shown in the Media tab or its pickers.
    pub design_only: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Usage {
    pub events: i64,
    pub items: i64,
}

const MEDIA_DDL: &str = "(
           id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio')),
           name TEXT NOT NULL, file TEXT, thumb TEXT, bytes INTEGER NOT NULL DEFAULT 0,
           last_used TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
           design_only INTEGER NOT NULL DEFAULT 0)";

pub fn init(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(&format!("CREATE TABLE IF NOT EXISTS media {MEDIA_DDL};"))?;
    // A library made before audio existed only allows images and videos: rebuild the table to allow audio too.
    let sql: String = conn.query_row("SELECT sql FROM sqlite_master WHERE type='table' AND name='media'", [], |r| r.get(0))?;
    if !sql.contains("'audio'") {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(&format!(
            "CREATE TABLE media_new {MEDIA_DDL};
             INSERT INTO media_new (id, kind, name, file, thumb, bytes, last_used, created_at)
               SELECT id, kind, name, file, thumb, bytes, last_used, created_at FROM media;
             DROP TABLE media;
             ALTER TABLE media_new RENAME TO media;"
        ))?;
        tx.commit()?;
    }
    // Pictures pasted into a theme or a design stay out of the Media tab. Only adds a column, so the released app, which
    // shares this folder, keeps working.
    let has_flag: i64 = conn.query_row("SELECT count(*) FROM pragma_table_info('media') WHERE name='design_only'", [], |r| r.get(0))?;
    if has_flag == 0 {
        conn.execute_batch("ALTER TABLE media ADD COLUMN design_only INTEGER NOT NULL DEFAULT 0;")?;
    }
    Ok(())
}

/// (kind, extension) from the first bytes, so a renamed or damaged file is refused instead of stored.
fn detect(head: &[u8]) -> Option<(&'static str, &'static str)> {
    if head.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some(("image", "png"))
    } else if head.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("image", "jpg"))
    } else if head.starts_with(b"GIF8") {
        Some(("image", "gif"))
    } else if head.len() > 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        Some(("image", "webp"))
    } else if head.len() >= 12 && &head[4..8] == b"ftyp" {
        match &head[8..12] {
            b"M4A " | b"M4B " => Some(("audio", "m4a")),
            [b'q', b't', ..] => Some(("video", "mov")),
            _ => Some(("video", "mp4")),
        }
    } else if head.starts_with(b"ID3") || (head.len() >= 2 && head[0] == 0xFF && head[1] & 0xE0 == 0xE0) {
        Some(("audio", "mp3"))
    } else if head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WAVE" {
        Some(("audio", "wav"))
    } else if head.starts_with(b"OggS") {
        Some(("audio", "ogg"))
    } else if head.starts_with(b"fLaC") {
        Some(("audio", "flac"))
    } else if head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        Some(("video", "webm"))
    } else {
        None
    }
}

fn row_to_item(dir: &Path, r: &rusqlite::Row) -> rusqlite::Result<MediaItem> {
    let file: Option<String> = r.get(4)?;
    let thumb: Option<String> = r.get(5)?;
    Ok(MediaItem {
        id: r.get(0)?,
        kind: r.get(1)?,
        name: r.get(2)?,
        bytes: r.get(3)?,
        path: file.map(|f| dir.join(f).to_string_lossy().into_owned()).unwrap_or_default(),
        thumb: thumb.map(|f| dir.join(f).to_string_lossy().into_owned()),
        last_used: r.get(6)?,
        design_only: r.get::<_, i64>(7)? != 0,
    })
}

const COLUMNS: &str = "id, kind, name, bytes, file, thumb, last_used, design_only";

pub fn list(conn: &Connection, dir: &Path) -> rusqlite::Result<Vec<MediaItem>> {
    // Recently used first (the picker shows the handful you reuse each week), then newest imports.
    let mut st = conn.prepare(&format!("SELECT {COLUMNS} FROM media ORDER BY last_used IS NULL, last_used DESC, id DESC"))?;
    let rows = st.query_map([], |r| row_to_item(dir, r))?;
    rows.collect()
}

pub fn get(conn: &Connection, dir: &Path, id: i64) -> rusqlite::Result<MediaItem> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM media WHERE id=?"), [id], |r| row_to_item(dir, r))
}

/// A file that has been checked and copied into the library folder, but not yet added to the library.
pub struct Staged {
    kind: &'static str,
    ext: &'static str,
    name: String,
    bytes: u64,
    path: std::path::PathBuf,
    design_only: bool,
}

impl Staged {
    pub fn is_image(&self) -> bool {
        self.kind == "image"
    }
}

static STAGED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Checks one image, video or audio file and copies it beside the library under a temporary name. This is the slow
/// part (a video can be gigabytes) and needs no database, so callers can run it without holding any lock.
pub fn stage_file(dir: &Path, src: &Path) -> Result<Staged, String> {
    let file_name = src.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let meta = std::fs::metadata(src).map_err(|_| format!("Could not read \"{file_name}\"."))?;
    if !meta.is_file() {
        return Err(format!("\"{file_name}\" is not a file."));
    }
    if meta.len() == 0 {
        return Err(format!("\"{file_name}\" is empty."));
    }
    let mut head = [0u8; 16];
    let n = std::fs::File::open(src).and_then(|mut f| f.read(&mut head)).map_err(|_| format!("Could not read \"{file_name}\"."))?;
    let (kind, ext) = detect(&head[..n]).ok_or_else(|| format!("\"{file_name}\" is not a supported image (PNG, JPEG, WebP, GIF), video (MP4, MOV, WebM) or audio (MP3, M4A, WAV, OGG, FLAC) file."))?;
    let (limit, limit_text) = match kind {
        "image" => (MAX_IMAGE_BYTES, "50 MB"),
        "video" => (MAX_VIDEO_BYTES, "2 GB"),
        _ => (MAX_AUDIO_BYTES, "500 MB"),
    };
    if meta.len() > limit {
        return Err(format!("\"{file_name}\" is larger than {limit_text}."));
    }
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("Media");
    let name = nfc(stem.trim());
    let name = if name.is_empty() { "Media".to_string() } else { name };
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{STAGING_PREFIX}{}-{}.tmp", std::process::id(), STAGED.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    if let Err(e) = std::fs::copy(src, &path) {
        let _ = std::fs::remove_file(&path);
        return Err(format!("Could not copy \"{file_name}\": {e}"));
    }
    Ok(Staged { kind, ext, name, bytes: meta.len(), path, design_only: false })
}

const STAGING_PREFIX: &str = ".import-";

/// Removes copies left by an import that was interrupted.
pub fn clean_staging(dir: &Path) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with(STAGING_PREFIX) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Adds a staged file to the library: a quick database insert and a rename.
pub fn commit_staged(conn: &Connection, dir: &Path, staged: Staged) -> Result<MediaItem, String> {
    let Staged { kind, ext, name, bytes, path, design_only } = staged;
    let fail = |e: String| {
        let _ = std::fs::remove_file(&path);
        e
    };
    conn.execute("INSERT INTO media (kind, name, bytes, design_only) VALUES (?1, ?2, ?3, ?4)", params![kind, name, bytes as i64, design_only]).map_err(|e| fail(e.to_string()))?;
    let id = conn.last_insert_rowid();
    let file = format!("{id}.{ext}");
    if let Err(e) = std::fs::rename(&path, dir.join(&file)) {
        let _ = conn.execute("DELETE FROM media WHERE id=?", [id]);
        return Err(fail(format!("Could not save \"{name}\": {e}")));
    }
    conn.execute("UPDATE media SET file=?1 WHERE id=?2", params![file, id]).map_err(|e| e.to_string())?;
    get(conn, dir, id).map_err(|e| e.to_string())
}

/// True when both files hold the same bytes. They are read in pieces, since a video can be gigabytes.
fn same_bytes(a: &Path, b: &Path) -> bool {
    let (Ok(mut fa), Ok(mut fb)) = (std::fs::File::open(a), std::fs::File::open(b)) else { return false };
    let (mut ba, mut bb) = (vec![0u8; 64 * 1024], vec![0u8; 64 * 1024]);
    loop {
        let Ok(n) = fa.read(&mut ba) else { return false };
        if n == 0 {
            return matches!(fb.read(&mut bb), Ok(0));
        }
        if fb.read_exact(&mut bb[..n]).is_err() || ba[..n] != bb[..n] {
            return false;
        }
    }
}

/// The library items that are exactly `size` bytes long. The database lock is held only for this quick query, so
/// the slow comparison of file contents that follows never blocks the rest of the app.
fn same_size(conn: &std::sync::Mutex<Connection>, dir: &Path, size: u64) -> Vec<MediaItem> {
    let Ok(c) = conn.lock() else { return Vec::new() };
    list(&c, dir).unwrap_or_default().into_iter().filter(|m| m.bytes == size as i64).collect()
}

/// The library item that holds exactly the bytes of this file, if there is one. Checked before anything is copied.
pub fn find_same_file(conn: &std::sync::Mutex<Connection>, dir: &Path, src: &Path) -> Option<MediaItem> {
    let meta = std::fs::metadata(src).ok().filter(|m| m.is_file() && m.len() > 0)?;
    same_size(conn, dir, meta.len()).into_iter().find(|m| same_bytes(Path::new(&m.path), src))
}

/// The library item that holds exactly these bytes, if there is one.
pub fn find_same_bytes(conn: &std::sync::Mutex<Connection>, dir: &Path, bytes: &[u8]) -> Option<MediaItem> {
    same_size(conn, dir, bytes.len() as u64).into_iter().find(|m| std::fs::read(&m.path).is_ok_and(|b| b == bytes))
}

/// Copies one image, video or audio file into the library. The file is streamed by the OS copy, never loaded whole.
#[cfg(test)]
pub fn import_file(conn: &Connection, dir: &Path, src: &Path) -> Result<MediaItem, String> {
    commit_staged(conn, dir, stage_file(dir, src)?)
}

/// One dropped or chosen file: either imported or the reason it was refused.
#[derive(Serialize, Debug)]
pub struct ImportOutcome {
    pub item: Option<MediaItem>,
    pub error: Option<String>,
    /// The library already held this file, so `item` is the existing entry and nothing was added.
    pub duplicate: bool,
}

/// Imports several files. Each is copied without holding the database lock, which is only taken for the quick
/// insert, so a big video does not freeze the rest of the app while it copies.
pub fn import_paths(conn: &std::sync::Mutex<Connection>, dir: &Path, paths: &[String]) -> Vec<ImportOutcome> {
    paths
        .iter()
        .map(|p| {
            // A file the library already has is not copied again.
            if let Some(item) = find_same_file(conn, dir, Path::new(p)) {
                return ImportOutcome { item: Some(item), error: None, duplicate: true };
            }
            let result = stage_file(dir, Path::new(p)).and_then(|staged| {
                let c = conn.lock().map_err(|e| e.to_string())?;
                commit_staged(&c, dir, staged)
            });
            match result {
                Ok(item) => ImportOutcome { item: Some(item), error: None, duplicate: false },
                Err(error) => ImportOutcome { item: None, error: Some(error), duplicate: false },
            }
        })
        .collect()
}

/// A picture pasted into a theme or a design: kept in the library folder so it draws like any other picture, but marked
/// so the Media tab does not list it. A picture the library already holds is reused as it is.
pub fn import_picture_bytes(conn: &std::sync::Mutex<Connection>, dir: &Path, data: &[u8]) -> Result<MediaItem, String> {
    if let Some(item) = find_same_bytes(conn, dir, data) {
        return Ok(item);
    }
    match detect(&data[..data.len().min(16)]) {
        Some(("image", _)) => {}
        _ => return Err("The clipboard does not hold a PNG, JPEG, WebP or GIF picture.".into()),
    }
    if data.len() as u64 > MAX_IMAGE_BYTES {
        return Err("That picture is larger than 50 MB.".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let temp = dir.join(format!("{STAGING_PREFIX}paste-{}-{}.tmp", std::process::id(), STAGED.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    std::fs::write(&temp, data).map_err(|e| e.to_string())?;
    let mut staged = stage_file(dir, &temp);
    let _ = std::fs::remove_file(&temp);
    if let Ok(st) = staged.as_mut() {
        st.design_only = true;
        st.name = "Pasted picture".into();
    }
    let c = conn.lock().map_err(|e| e.to_string())?;
    commit_staged(&c, dir, staged?)
}

/// Removes pasted pictures that no theme or design uses any more. `used` holds every picture id the themes and designs refer to.
pub fn sweep_design_only(conn: &Connection, dir: &Path, used: &std::collections::HashSet<i64>) {
    let Ok(items) = list(conn, dir) else { return };
    for item in items.into_iter().filter(|m| m.design_only && !used.contains(&m.id)) {
        let _ = delete(conn, dir, item.id);
    }
}

pub fn save_thumb(conn: &Connection, dir: &Path, id: i64, data: &[u8]) -> Result<(), String> {
    if !data.starts_with(&[0xFF, 0xD8, 0xFF]) || data.len() > MAX_THUMB_BYTES {
        return Err("Invalid thumbnail.".into());
    }
    let file = format!("{id}-thumb.jpg");
    std::fs::write(dir.join(&file), data).map_err(|e| e.to_string())?;
    conn.execute("UPDATE media SET thumb=?1 WHERE id=?2", params![file, id]).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn rename(conn: &Connection, id: i64, name: &str) -> Result<(), String> {
    let name = nfc(name.trim());
    if name.is_empty() {
        return Err("Give it a name.".into());
    }
    let n = conn.execute("UPDATE media SET name=?1 WHERE id=?2", params![name, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("Not found".into()) } else { Ok(()) }
}

pub fn touch(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    // Sub-second ordering so two uses in the same second still sort newest first.
    conn.execute("UPDATE media SET last_used = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id=?", [id])?;
    Ok(())
}

pub fn usage(conn: &Connection, id: i64) -> rusqlite::Result<Usage> {
    Ok(Usage {
        events: conn.query_row("SELECT count(*) FROM events WHERE bg_media=?", [id], |r| r.get(0))?,
        items: conn.query_row("SELECT count(*) FROM event_items WHERE bg_media=?1 OR media_id=?1", [id], |r| r.get(0))?,
    })
}

/// Removes the file and the row. Anything using it as a background goes back to "inherit".
pub fn delete(conn: &Connection, dir: &Path, id: i64) -> rusqlite::Result<()> {
    if let Ok(item) = get(conn, dir, id) {
        for p in [Some(item.path), item.thumb].into_iter().flatten().filter(|p| !p.is_empty()) {
            let _ = std::fs::remove_file(p);
        }
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute("UPDATE events SET bg_mode='inherit', bg_media=NULL WHERE bg_media=?", [id])?;
    tx.execute("UPDATE event_items SET bg_mode='inherit', bg_media=NULL WHERE bg_media=?", [id])?;
    tx.execute("DELETE FROM media WHERE id=?", [id])?;
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static N: AtomicUsize = AtomicUsize::new(0);

    fn setup() -> (Connection, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("presenter-media-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        std::fs::create_dir_all(&dir).unwrap();
        let c = Connection::open_in_memory().unwrap();
        init(&c).unwrap();
        // The background columns normally come from the events schema.
        c.execute_batch(
            "CREATE TABLE events (id INTEGER PRIMARY KEY, bg_mode TEXT, bg_media INTEGER);
             CREATE TABLE event_items (id INTEGER PRIMARY KEY, bg_mode TEXT, bg_media INTEGER, media_id INTEGER);",
        )
        .unwrap();
        (c, dir)
    }

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 1, 2, 3, 4];
    const JPG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 1, 2];

    /// A source file somewhere outside the library.
    fn source(dir: &Path, name: &str, data: &[u8]) -> std::path::PathBuf {
        let src = dir.join("incoming");
        std::fs::create_dir_all(&src).unwrap();
        let p = src.join(name);
        std::fs::write(&p, data).unwrap();
        p
    }

    fn lib(dir: &Path) -> std::path::PathBuf {
        dir.join("library")
    }

    #[test]
    fn pasted_pictures_are_hidden_reused_and_swept() {
        let (c, dir) = setup();
        let lib = lib(&dir);
        let conn = std::sync::Mutex::new(c);
        let a = import_picture_bytes(&conn, &lib, PNG).unwrap();
        assert!(a.design_only);
        assert_eq!(import_picture_bytes(&conn, &lib, PNG).unwrap().id, a.id); // the same bytes are not stored twice
        assert!(import_picture_bytes(&conn, &lib, b"not a picture").is_err());
        let c = conn.lock().unwrap();
        let kept = import_file(&c, &lib, &source(&dir, "logo.jpg", JPG)).unwrap(); // a library picture is never swept
        sweep_design_only(&c, &lib, &std::collections::HashSet::from([a.id]));
        assert!(get(&c, &lib, a.id).is_ok());
        sweep_design_only(&c, &lib, &std::collections::HashSet::new());
        assert!(get(&c, &lib, a.id).is_err());
        assert!(!Path::new(&a.path).exists());
        assert!(get(&c, &lib, kept.id).is_ok());
    }

    #[test]
    fn imports_validate_the_file_contents_not_the_name() {
        let (c, dir) = setup();
        let lib = lib(&dir);
        let err = |name: &str, data: &[u8]| import_file(&c, &lib, &source(&dir, name, data)).unwrap_err();
        assert!(err("x.png", b"not an image").contains("not a supported image"));
        assert!(err("empty.png", b"").contains("is empty"));
        assert!(import_file(&c, &lib, &dir.join("missing.png")).unwrap_err().contains("Could not read"));
        assert!(import_file(&c, &lib, &dir).unwrap_err().contains("not a file"));
        // A JPEG named .png is stored as what it really is, and the original is left alone.
        let src = source(&dir, "Sun rise.png", JPG);
        let item = import_file(&c, &lib, &src).unwrap();
        assert_eq!((item.name.as_str(), item.kind.as_str()), ("Sun rise", "image"));
        assert!(item.path.ends_with(&format!("{}.jpg", item.id)));
        assert_eq!(std::fs::read(&item.path).unwrap(), JPG);
        assert!(src.exists());
        let webp = [b"RIFF".as_slice(), &[0, 0, 0, 0], b"WEBPVP8 "].concat();
        assert!(import_file(&c, &lib, &source(&dir, "a.webp", &webp)).unwrap().path.ends_with(".webp"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn importing_the_same_file_twice_adds_nothing() {
        let (c, dir) = setup();
        let lib = lib(&dir);
        let shared = std::sync::Mutex::new(c);
        let a = source(&dir, "Sun.png", PNG).to_string_lossy().to_string();
        let copy = source(&dir, "Sun copy.png", PNG).to_string_lossy().to_string();
        let other = source(&dir, "Moon.png", &[PNG, &[9]].concat()).to_string_lossy().to_string();
        let first = import_paths(&shared, &lib, std::slice::from_ref(&a));
        assert!(!first[0].duplicate);
        // The same bytes under another name are the same file; different bytes are not.
        let again = import_paths(&shared, &lib, &[a, copy, other]);
        assert!(again[0].duplicate && again[1].duplicate && !again[2].duplicate);
        assert_eq!(again[0].item.as_ref().unwrap().id, first[0].item.as_ref().unwrap().id);
        let c = shared.into_inner().unwrap();
        assert_eq!(list(&c, &lib).unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn videos_are_recognized_by_their_header() {
        let (c, dir) = setup();
        let lib = lib(&dir);
        let mp4 = [&[0, 0, 0, 0x18][..], b"ftypisom", &[0, 0, 0, 0]].concat();
        let mov = [&[0, 0, 0, 0x14][..], b"ftypqt  ", &[0, 0, 0, 0]].concat();
        let webm = [&[0x1A, 0x45, 0xDF, 0xA3][..], &[0; 12]].concat();
        let kinds: Vec<(String, String)> = [("clip.mp4", &mp4), ("clip.mov", &mov), ("clip.webm", &webm)]
            .iter()
            .map(|(n, d)| {
                let item = import_file(&c, &lib, &source(&dir, n, d)).unwrap();
                (item.kind, Path::new(&item.path).extension().unwrap().to_string_lossy().into_owned())
            })
            .collect();
        assert_eq!(kinds, vec![("video".into(), "mp4".into()), ("video".into(), "mov".into()), ("video".into(), "webm".into())]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn import_paths_reports_each_file_separately() {
        let (c, dir) = setup();
        let lib = lib(&dir);
        let good = source(&dir, "good.png", PNG);
        let bad = source(&dir, "notes.txt", b"hello");
        let shared = std::sync::Mutex::new(c);
        let out = import_paths(&shared, &lib, &[good.to_string_lossy().into(), bad.to_string_lossy().into(), "/no/such/file.png".into()]);
        let c = shared.into_inner().unwrap();
        assert!(out[0].item.is_some() && out[0].error.is_none());
        assert!(out[1].item.is_none() && out[1].error.as_deref().unwrap().contains("notes.txt"));
        assert!(out[2].error.is_some());
        assert_eq!(list(&c, &lib).unwrap().len(), 1); // refused files leave nothing behind
        let leftovers = std::fs::read_dir(&lib).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with(STAGING_PREFIX)).count();
        assert_eq!(leftovers, 0); // and no temporary copies
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn list_puts_recently_used_first_and_rename_works() {
        let (c, dir) = setup();
        let lib = lib(&dir);
        let add = |n: &str| import_file(&c, &lib, &source(&dir, n, PNG)).unwrap().id;
        let (a, b, d) = (add("a.png"), add("b.png"), add("c.png"));
        let order = |c: &Connection| list(c, &lib).unwrap().iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(order(&c), vec![d, b, a]); // nothing used yet: newest first
        touch(&c, a).unwrap();
        assert_eq!(order(&c), vec![a, d, b]);
        touch(&c, b).unwrap();
        assert_eq!(order(&c), vec![b, a, d]);
        rename(&c, a, "  Sunrise ").unwrap();
        assert_eq!(get(&c, &lib, a).unwrap().name, "Sunrise");
        assert_eq!(rename(&c, a, " ").unwrap_err(), "Give it a name.");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn audio_files_are_detected_by_content() {
        let m4a = [&[0, 0, 0, 0x18][..], b"ftypM4A ", &[0, 0, 0, 0]].concat();
        let wav = [&b"RIFF"[..], &[0, 0, 0, 0], b"WAVEfmt "].concat();
        let cases: Vec<(&[u8], &str, &str)> = vec![
            (b"ID3\x04\x00\x00\x00", "audio", "mp3"),
            (&[0xFF, 0xFB, 0x90, 0x00], "audio", "mp3"),
            (&m4a, "audio", "m4a"),
            (&wav, "audio", "wav"),
            (b"OggS\x00\x02", "audio", "ogg"),
            (b"fLaC\x00\x00", "audio", "flac"),
        ];
        for (head, kind, ext) in cases {
            assert_eq!(detect(head), Some((kind, ext)), "{ext}");
        }
        assert_eq!(detect(&[0xFF, 0xD8, 0xFF, 0xE0]), Some(("image", "jpg"))); // a JPEG is not mistaken for MP3
    }

    #[test]
    fn a_library_made_before_audio_is_upgraded_in_place() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE media (id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
               name TEXT NOT NULL, file TEXT, thumb TEXT, bytes INTEGER NOT NULL DEFAULT 0, last_used TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
             INSERT INTO media (kind, name, file) VALUES ('image', 'Old', '1.png');",
        )
        .unwrap();
        init(&c).unwrap();
        c.execute("INSERT INTO media (kind, name, file) VALUES ('audio', 'New', '2.mp3')", []).unwrap();
        let n: i64 = c.query_row("SELECT count(*) FROM media", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
        init(&c).unwrap(); // running it again changes nothing
    }

    #[test]
    fn thumbnails_must_be_small_jpegs() {
        let (c, dir) = setup();
        let lib = lib(&dir);
        let id = import_file(&c, &lib, &source(&dir, "a.png", PNG)).unwrap().id;
        assert!(save_thumb(&c, &lib, id, PNG).is_err());
        assert!(save_thumb(&c, &lib, id, &[0xFF, 0xD8, 0xFF, 0].repeat(MAX_THUMB_BYTES)).is_err());
        save_thumb(&c, &lib, id, JPG).unwrap();
        let t = get(&c, &lib, id).unwrap().thumb.unwrap();
        assert_eq!(std::fs::read(t).unwrap(), JPG);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn deleting_removes_files_and_resets_backgrounds_that_used_it() {
        let (c, dir) = setup();
        let lib = lib(&dir);
        let m = import_file(&c, &lib, &source(&dir, "a.png", PNG)).unwrap();
        save_thumb(&c, &lib, m.id, JPG).unwrap();
        c.execute("INSERT INTO events VALUES (1, 'media', ?)", [m.id]).unwrap();
        c.execute("INSERT INTO event_items (id, bg_mode, bg_media) VALUES (1, 'media', ?)", [m.id]).unwrap();
        c.execute("INSERT INTO event_items (id, bg_mode, bg_media) VALUES (2, 'color', NULL)", []).unwrap();
        assert_eq!(usage(&c, m.id).unwrap(), Usage { events: 1, items: 1 });
        let (file, thumb) = (m.path.clone(), get(&c, &lib, m.id).unwrap().thumb.unwrap());
        delete(&c, &lib, m.id).unwrap();
        assert!(!Path::new(&file).exists() && !Path::new(&thumb).exists());
        assert!(list(&c, &lib).unwrap().is_empty());
        let mode: String = c.query_row("SELECT bg_mode FROM event_items WHERE id=1", [], |r| r.get(0)).unwrap();
        let other: String = c.query_row("SELECT bg_mode FROM event_items WHERE id=2", [], |r| r.get(0)).unwrap();
        assert_eq!((mode.as_str(), other.as_str()), ("inherit", "color"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
