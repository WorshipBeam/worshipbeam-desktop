//! Folders for the media library. A folder is only a label on a file (one folder per file, no sub-folders), so
//! renaming or deleting one never moves or deletes a file. A linked folder is a real folder on the user's disk: its
//! files are listed in place, never copied, and the list follows the folder when it is scanned again.

use crate::db::nfc;
use crate::media::{self, Usage};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;

/// How far a linked folder is searched: its own files plus this many levels of folders inside it.
const MAX_DEPTH: usize = 4;
/// A folder with more files than this is only listed up to here (a linked home folder must not freeze the app).
const MAX_FILES: usize = 5000;
const MAX_NAME: usize = 60;
pub const THEME_ASSETS: &str = "Theme assets";

#[derive(Serialize, Debug, PartialEq)]
pub struct Folder {
    pub id: i64,
    pub name: String,
    /// "folder" (made in the app), "linked" (a folder on disk) or "theme" (where theme pictures go).
    pub kind: String,
    /// A linked folder's place on disk.
    pub path: Option<String>,
    /// False for a linked folder that cannot be read now (a drive that is not plugged in).
    pub available: bool,
}

pub fn init(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS media_folders (
           id INTEGER PRIMARY KEY, name TEXT NOT NULL,
           kind TEXT NOT NULL DEFAULT 'folder' CHECK (kind IN ('folder', 'linked', 'theme')),
           path TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);",
    )
}

/// The folders as saved. `available` is not looked at here (it reads the disk, which can stall for a drive that is not
/// there, and this is called with the database locked): call `probe` on the result once the lock is let go.
pub fn list(conn: &Connection) -> rusqlite::Result<Vec<Folder>> {
    let mut st = conn.prepare("SELECT id, name, kind, path FROM media_folders ORDER BY name COLLATE NOCASE, id")?;
    let rows = st.query_map([], |r| Ok(Folder { id: r.get(0)?, name: r.get(1)?, kind: r.get(2)?, path: r.get(3)?, available: true }))?;
    rows.collect()
}

/// Looks at the disk for each linked folder and sets `available`.
pub fn probe(mut folders: Vec<Folder>) -> Vec<Folder> {
    for f in &mut folders {
        f.available = f.path.as_deref().is_none_or(|p| Path::new(p).is_dir());
    }
    folders
}

fn get(conn: &Connection, id: i64) -> Result<Folder, String> {
    conn.query_row("SELECT id, name, kind, path FROM media_folders WHERE id=?", [id], |r| Ok(Folder { id: r.get(0)?, name: r.get(1)?, kind: r.get(2)?, path: r.get(3)?, available: true }))
        .map_err(|_| "That folder no longer exists.".into())
}

fn clean_name(name: &str) -> Result<String, String> {
    let name = nfc(name.trim());
    if name.is_empty() {
        return Err("Give the folder a name.".into());
    }
    if name.chars().count() > MAX_NAME {
        return Err(format!("A folder name can have up to {MAX_NAME} characters."));
    }
    Ok(name)
}

fn taken(conn: &Connection, name: &str, except: Option<i64>) -> rusqlite::Result<bool> {
    conn.prepare("SELECT 1 FROM media_folders WHERE name = ?1 COLLATE NOCASE AND id IS NOT ?2")?.exists(params![name, except])
}

/// `name`, or `name 2`, `name 3` ... when it is taken (for folders the app names itself).
fn free_name(conn: &Connection, name: &str) -> rusqlite::Result<String> {
    let mut candidate = name.to_string();
    let mut n = 2;
    while taken(conn, &candidate, None)? {
        candidate = format!("{name} {n}");
        n += 1;
    }
    Ok(candidate)
}

pub fn create(conn: &Connection, name: &str) -> Result<Folder, String> {
    let name = clean_name(name)?;
    if taken(conn, &name, None).map_err(|e| e.to_string())? {
        return Err("A folder with that name already exists.".into());
    }
    conn.execute("INSERT INTO media_folders (name) VALUES (?)", [&name]).map_err(|e| e.to_string())?;
    get(conn, conn.last_insert_rowid())
}

pub fn rename(conn: &Connection, id: i64, name: &str) -> Result<(), String> {
    let name = clean_name(name)?;
    if taken(conn, &name, Some(id)).map_err(|e| e.to_string())? {
        return Err("A folder with that name already exists.".into());
    }
    let n = conn.execute("UPDATE media_folders SET name=?1 WHERE id=?2", params![name, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("That folder no longer exists.".into()) } else { Ok(()) }
}

/// What deleting the folder would affect: for a linked folder, the events that use its files (they are forgotten).
pub fn usage(conn: &Connection, id: i64) -> rusqlite::Result<Usage> {
    let (mut events, mut items) = (0, 0);
    let mut st = conn.prepare("SELECT id FROM media WHERE folder_id=? AND source IS NOT NULL")?;
    for m in st.query_map([id], |r| r.get::<_, i64>(0))? {
        let u = media::usage(conn, m?)?;
        events += u.events;
        items += u.items;
    }
    Ok(Usage { events, items })
}

fn folder_files(conn: &Connection, id: i64) -> rusqlite::Result<Vec<i64>> {
    let mut st = conn.prepare("SELECT id FROM media WHERE folder_id=?")?;
    let rows = st.query_map([id], |r| r.get(0))?;
    rows.collect()
}

/// Removes the folder. A folder made in the app lets its files go back to "no folder"; a linked folder lets go of
/// its files (the ones on disk stay where they are).
pub fn delete(conn: &Connection, dir: &Path, id: i64) -> Result<(), String> {
    let folder = get(conn, id)?;
    if folder.kind == "linked" {
        for m in folder_files(conn, id).map_err(|e| e.to_string())? {
            media::forget(conn, dir, m).map_err(|e| e.to_string())?;
        }
    } else {
        conn.execute("UPDATE media SET folder_id=NULL WHERE folder_id=?", [id]).map_err(|e| e.to_string())?;
    }
    conn.execute("DELETE FROM media_folders WHERE id=?", [id]).map_err(|e| e.to_string())?;
    Ok(())
}

/// Files the library copied can be filed in any folder made in the app; a linked folder's files stay where they are.
pub fn move_media(conn: &Connection, ids: &[i64], folder: Option<i64>) -> Result<(), String> {
    if let Some(f) = folder {
        if get(conn, f)?.kind == "linked" {
            return Err("A linked folder shows the files that are in it on disk. To put a file there, copy it into that folder.".into());
        }
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for id in ids {
        let linked: Option<bool> = tx.query_row("SELECT source IS NOT NULL FROM media WHERE id=?", [id], |r| r.get(0)).ok();
        match linked {
            None => continue,
            Some(true) => return Err("A file from a linked folder cannot be moved. It belongs to the folder it is in.".into()),
            Some(false) => {
                tx.execute("UPDATE media SET folder_id=?1 WHERE id=?2", params![folder, id]).map_err(|e| e.to_string())?;
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

/// The folder for the pictures of themes and designs. It is made the first time one is needed.
pub fn theme_folder(conn: &Connection) -> Result<i64, String> {
    if let Ok(id) = conn.query_row("SELECT id FROM media_folders WHERE kind='theme' LIMIT 1", [], |r| r.get(0)) {
        return Ok(id);
    }
    let name = free_name(conn, THEME_ASSETS).map_err(|e| e.to_string())?;
    conn.execute("INSERT INTO media_folders (name, kind) VALUES (?, 'theme')", [name]).map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// Files a picture the library just copied in the theme folder.
pub fn file_in_theme_folder(conn: &Connection, media_id: i64) -> Result<(), String> {
    let folder = theme_folder(conn)?;
    move_media(conn, &[media_id], Some(folder))
}

/// Windows spells a canonical path as `\\?\C:\...`. The webview and the asset scope want the plain `C:\...`.
fn plain(p: std::path::PathBuf) -> std::path::PathBuf {
    let text = p.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => std::path::PathBuf::from(rest),
        _ => p,
    }
}

/// Links a folder on disk. Its files are listed at once.
pub fn link(conn: &Mutex<Connection>, media_dir: &Path, path: &str) -> Result<Folder, String> {
    let dir = plain(std::fs::canonicalize(path).map_err(|_| "That folder cannot be read.".to_string())?);
    if !dir.is_dir() {
        return Err("Choose a folder.".into());
    }
    if dir.parent().is_none() {
        return Err("Choose a folder inside a drive, not the whole drive.".into());
    }
    if std::fs::canonicalize(media_dir).map(plain).is_ok_and(|own| dir.starts_with(own)) {
        return Err("That folder belongs to the app already.".into());
    }
    let text = dir.to_string_lossy().into_owned();
    let folder = {
        let c = conn.lock().map_err(|e| e.to_string())?;
        // Two linked folders that share files would list each file twice, so one inside (or around) another is refused.
        let others: Vec<(String, String)> = {
            let mut st = c.prepare("SELECT name, path FROM media_folders WHERE kind='linked' AND path IS NOT NULL").map_err(|e| e.to_string())?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?;
            rows.flatten().collect()
        };
        for (name, other) in others {
            let other = Path::new(&other);
            if other == dir {
                return Err("That folder is already linked.".into());
            }
            if dir.starts_with(other) || other.starts_with(&dir) {
                return Err(format!("That folder overlaps \"{name}\", which is already linked. Unlink that one first, or link a folder that is separate from it."));
            }
        }
        let label = dir.file_name().map_or_else(|| "Linked folder".to_string(), |n| nfc(&n.to_string_lossy()));
        let name = free_name(&c, label.chars().take(MAX_NAME).collect::<String>().as_str()).map_err(|e| e.to_string())?;
        c.execute("INSERT INTO media_folders (name, kind, path) VALUES (?, 'linked', ?)", params![name, text]).map_err(|e| e.to_string())?;
        get(&c, c.last_insert_rowid())?
    };
    scan(conn, media_dir, Some(folder.id));
    Ok(folder)
}

// ----- scanning a linked folder -----

const IMAGES: [&str; 5] = ["png", "jpg", "jpeg", "webp", "gif"];
const VIDEOS: [&str; 4] = ["mp4", "m4v", "mov", "webm"];
const AUDIO: [&str; 6] = ["mp3", "m4a", "wav", "ogg", "oga", "flac"];

/// What a linked file is, from its name. The files are not read here: the player checks that they play.
fn kind_of(path: &Path) -> Option<(&'static str, u64)> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if IMAGES.contains(&ext.as_str()) {
        Some(("image", 50 * 1024 * 1024))
    } else if VIDEOS.contains(&ext.as_str()) {
        Some(("video", 2 * 1024 * 1024 * 1024))
    } else if AUDIO.contains(&ext.as_str()) {
        Some(("audio", 500 * 1024 * 1024))
    } else {
        None
    }
}

struct Found {
    path: String,
    name: String,
    kind: &'static str,
    bytes: i64,
    mtime: i64,
}

/// The pictures, videos and audio files in a folder (and the folders inside it, a few levels down). Hidden files,
/// shortcuts to other places, empty files and files too big for their kind are left out. None when the folder cannot
/// be read at all.
/// The second value is true when the folder had more files than the app lists (what is listed is then only part of it).
fn walk(root: &Path, limit: usize) -> Option<(Vec<Found>, bool)> {
    let mut found = Vec::new();
    let mut pending = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = pending.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) if dir == root => return None,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            if found.len() >= limit {
                return Some((found, true));
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(kind) = entry.file_type() else { continue };
            if name.starts_with('.') || kind.is_symlink() {
                continue;
            }
            let path = entry.path();
            if kind.is_dir() {
                if depth < MAX_DEPTH {
                    pending.push((path, depth + 1));
                }
                continue;
            }
            let Some((media_kind, limit)) = kind_of(&path) else { continue };
            let Ok(meta) = entry.metadata() else { continue };
            if meta.len() == 0 || meta.len() > limit {
                continue;
            }
            let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs() as i64);
            let stem = path.file_stem().map_or(String::new(), |s| nfc(&s.to_string_lossy()));
            found.push(Found { path: path.to_string_lossy().into_owned(), name: stem, kind: media_kind, bytes: meta.len() as i64, mtime });
        }
    }
    Some((found, false))
}

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct ScanReport {
    pub added: usize,
    pub removed: usize,
    pub changed: usize,
}

#[cfg(test)]
impl ScanReport {
    pub fn any(&self) -> bool {
        self.added + self.removed + self.changed > 0
    }
}

/// A linked file the library already lists.
struct Known {
    id: i64,
    source: String,
    bytes: i64,
    mtime: Option<i64>,
    missing: bool,
    thumb: Option<String>,
}

/// Makes the library match a linked folder: new files appear, changed ones are marked to get a new picture, and files
/// that are gone disappear. A gone file that an event still uses stays, marked missing, so the event keeps its place.
/// The disk is read without holding the database lock.
fn scan_one(conn: &Mutex<Connection>, dir: &Path, id: i64, path: &str, limit: usize) -> ScanReport {
    let mut report = ScanReport::default();
    let Some((found, partial)) = walk(Path::new(path), limit) else { return report }; // an unplugged drive loses nothing
    let Ok(c) = conn.lock() else { return report };
    let Ok(mut st) = c.prepare("SELECT id, source, bytes, mtime, missing, thumb FROM media WHERE folder_id=? AND source IS NOT NULL") else { return report };
    let known: Vec<Known> = st
        .query_map([id], |r| Ok(Known { id: r.get(0)?, source: r.get(1)?, bytes: r.get(2)?, mtime: r.get(3)?, missing: r.get::<_, i64>(4)? != 0, thumb: r.get(5)? }))
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default();
    drop(st);
    let Ok(tx) = c.unchecked_transaction() else { return report };
    let mut by_path: HashMap<&str, &Known> = known.iter().map(|k| (k.source.as_str(), k)).collect();
    for f in &found {
        match by_path.remove(f.path.as_str()) {
            Some(k) => {
                if k.bytes != f.bytes || k.mtime != Some(f.mtime) {
                    let _ = tx.execute("UPDATE media SET bytes=?1, mtime=?2, thumb=NULL, missing=0 WHERE id=?3", params![f.bytes, f.mtime, k.id]);
                    if let Some(t) = &k.thumb {
                        let _ = std::fs::remove_file(dir.join(t));
                    }
                    report.changed += 1;
                } else if k.missing {
                    let _ = tx.execute("UPDATE media SET missing=0 WHERE id=?", [k.id]);
                    report.changed += 1;
                }
            }
            None => {
                let done = tx.execute(
                    "INSERT INTO media (kind, name, bytes, source, mtime, folder_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![f.kind, f.name, f.bytes, f.path, f.mtime, id],
                );
                report.added += usize::from(done.is_ok());
            }
        }
    }
    // What is left was in the folder before and is not now. A list that was cut short at the limit says nothing about the
    // files it did not reach, so then nothing is taken away.
    let gone: HashSet<i64> = if partial { HashSet::new() } else { by_path.values().map(|k| k.id).collect() };
    let mut unused = Vec::new();
    for k in known.iter().filter(|k| gone.contains(&k.id)) {
        let used = media::usage(&tx, k.id).is_ok_and(|u| u.events + u.items > 0);
        if used {
            if !k.missing {
                let _ = tx.execute("UPDATE media SET missing=1 WHERE id=?", [k.id]);
                report.changed += 1;
            }
        } else {
            unused.push(k.id);
        }
    }
    let _ = tx.commit();
    for mid in unused {
        report.removed += usize::from(media::forget(&c, dir, mid).is_ok());
    }
    report
}

/// Scans one linked folder, or all of them.
pub fn scan(conn: &Mutex<Connection>, dir: &Path, only: Option<i64>) -> ScanReport {
    let linked: Vec<(i64, String)> = {
        let Ok(c) = conn.lock() else { return ScanReport::default() };
        let Ok(mut st) = c.prepare("SELECT id, path FROM media_folders WHERE kind='linked' AND path IS NOT NULL AND (?1 IS NULL OR id=?1)") else { return ScanReport::default() };
        st.query_map([only], |r| Ok((r.get(0)?, r.get(1)?))).map(|rows| rows.flatten().collect()).unwrap_or_default()
    };
    let mut total = ScanReport::default();
    for (id, path) in linked {
        let r = scan_one(conn, dir, id, &path, MAX_FILES);
        total.added += r.added;
        total.removed += r.removed;
        total.changed += r.changed;
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static N: AtomicUsize = AtomicUsize::new(0);

    fn setup() -> (Mutex<Connection>, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("presenter-folders-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        std::fs::create_dir_all(dir.join("library")).unwrap();
        let c = Connection::open_in_memory().unwrap();
        media::init(&c).unwrap();
        c.execute_batch(
            "CREATE TABLE events (id INTEGER PRIMARY KEY, bg_mode TEXT, bg_media INTEGER);
             CREATE TABLE event_items (id INTEGER PRIMARY KEY, kind TEXT, bg_mode TEXT, bg_media INTEGER, media_id INTEGER, body TEXT);",
        )
        .unwrap();
        (Mutex::new(c), dir)
    }

    fn put(dir: &Path, name: &str, data: &[u8]) {
        let p = dir.join(name);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, data).unwrap();
    }

    fn names(c: &Connection) -> Vec<String> {
        let mut v: Vec<String> = media::list(c, Path::new("lib")).unwrap().into_iter().map(|m| m.name).collect();
        v.sort();
        v
    }

    #[test]
    fn folder_names_are_checked() {
        let (c, dir) = setup();
        let c = c.lock().unwrap();
        let a = create(&c, "  Christmas ").unwrap();
        assert_eq!(a.name, "Christmas");
        assert_eq!(create(&c, "christmas").unwrap_err(), "A folder with that name already exists.");
        assert_eq!(create(&c, "   ").unwrap_err(), "Give the folder a name.");
        assert!(create(&c, &"x".repeat(61)).is_err());
        let b = create(&c, "Easter").unwrap();
        assert!(rename(&c, b.id, "CHRISTMAS").is_err());
        rename(&c, b.id, "Easter 2025").unwrap();
        rename(&c, a.id, "Christmas").unwrap(); // its own name is not a clash
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn deleting_a_folder_keeps_its_files() {
        let (c, dir) = setup();
        let c = c.lock().unwrap();
        c.execute("INSERT INTO media (kind, name, file) VALUES ('image', 'Sun', '1.png')", []).unwrap();
        let f = create(&c, "Backgrounds").unwrap();
        move_media(&c, &[1], Some(f.id)).unwrap();
        assert_eq!(media::list(&c, Path::new("lib")).unwrap()[0].folder_id, Some(f.id));
        delete(&c, &dir.join("library"), f.id).unwrap();
        let m = media::list(&c, Path::new("lib")).unwrap();
        assert_eq!((m.len(), m[0].folder_id), (1, None));
        assert!(list(&c).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn old_libraries_gain_the_folder_columns() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE media (id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio')),
               name TEXT NOT NULL, file TEXT, thumb TEXT, bytes INTEGER NOT NULL DEFAULT 0, last_used TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
             INSERT INTO media (kind, name, file, bytes) VALUES ('image', 'Old', '1.png', 5);",
        )
        .unwrap();
        media::init(&c).unwrap();
        media::init(&c).unwrap(); // running it again changes nothing
        let m = media::list(&c, Path::new("/lib")).unwrap();
        assert_eq!((m[0].name.as_str(), m[0].folder_id, m[0].linked, m[0].missing), ("Old", None, false, false));
        assert!(m[0].path.ends_with("1.png"));
    }

    #[test]
    fn the_theme_folder_is_made_once() {
        let (c, dir) = setup();
        let c = c.lock().unwrap();
        create(&c, "Theme assets").unwrap(); // the user already has a folder of that name
        let id = theme_folder(&c).unwrap();
        assert_eq!(theme_folder(&c).unwrap(), id);
        let f = get(&c, id).unwrap();
        assert_eq!((f.kind.as_str(), f.name.as_str()), ("theme", "Theme assets 2"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_linked_folder_follows_the_disk() {
        let (shared, dir) = setup();
        let lib = dir.join("library");
        let disk = dir.join("Lyric videos");
        put(&disk, "Song one.mp4", b"video bytes");
        put(&disk, "sub/cover.PNG", b"image bytes");
        put(&disk, "notes.txt", b"not media");
        put(&disk, ".hidden.png", b"hidden");
        put(&disk, "empty.png", b"");
        let folder = link(&shared, &lib, &disk.to_string_lossy()).unwrap();
        assert_eq!((folder.name.as_str(), folder.kind.as_str(), folder.available), ("Lyric videos", "linked", true));
        assert_eq!(link(&shared, &lib, &disk.to_string_lossy()).unwrap_err(), "That folder is already linked.");
        let ids = {
            let c = shared.lock().unwrap();
            assert_eq!(names(&c), vec!["Song one", "cover"]);
            let items = media::list(&c, &lib).unwrap();
            assert!(items.iter().all(|m| m.linked && m.folder_id == Some(folder.id)));
            items.iter().map(|m| m.id).collect::<Vec<_>>()
        };

        // Nothing changed: nothing is reported.
        assert!(!scan(&shared, &lib, None).any());

        // A new file appears, a changed one is marked for a new picture, a deleted one goes.
        put(&disk, "Song two.webm", b"more video");
        put(&disk, "sub/cover.PNG", b"image bytes, edited");
        std::fs::remove_file(disk.join("Song one.mp4")).unwrap();
        let report = scan(&shared, &lib, None);
        assert_eq!(report, ScanReport { added: 1, removed: 1, changed: 1 });
        let c = shared.lock().unwrap();
        assert_eq!(names(&c), vec!["Song two", "cover"]);
        assert!(!ids.contains(&media::list(&c, &lib).unwrap().iter().find(|m| m.name == "Song two").unwrap().id));
        drop(c);

        // A file an event uses stays, marked missing, until it comes back.
        let used = {
            let c = shared.lock().unwrap();
            let m = media::list(&c, &lib).unwrap().into_iter().find(|m| m.name == "Song two").unwrap().id;
            c.execute("INSERT INTO event_items (media_id) VALUES (?)", [m]).unwrap();
            m
        };
        std::fs::remove_file(disk.join("Song two.webm")).unwrap();
        scan(&shared, &lib, None);
        {
            let c = shared.lock().unwrap();
            assert!(media::get(&c, &lib, used).unwrap().missing);
        }
        put(&disk, "Song two.webm", b"more video");
        scan(&shared, &lib, None);
        let c = shared.lock().unwrap();
        assert!(!media::get(&c, &lib, used).unwrap().missing);

        // Deleting a linked file from the library is refused, and unlinking never touches the disk.
        assert!(media::delete(&c, &lib, used).unwrap_err().contains("linked folder"));
        assert!(move_media(&c, &[used], None).is_err());
        assert_eq!(usage(&c, folder.id).unwrap(), Usage { events: 0, items: 1 });
        delete(&c, &lib, folder.id).unwrap();
        assert!(names(&c).is_empty() && list(&c).unwrap().is_empty());
        assert!(disk.join("Song two.webm").exists() && disk.join("sub/cover.PNG").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_unplugged_folder_loses_nothing() {
        let (shared, dir) = setup();
        let lib = dir.join("library");
        let disk = dir.join("USB");
        put(&disk, "a.png", b"image");
        let folder = link(&shared, &lib, &disk.to_string_lossy()).unwrap();
        std::fs::remove_dir_all(&disk).unwrap();
        assert!(!scan(&shared, &lib, None).any());
        let c = shared.lock().unwrap();
        assert_eq!(names(&c), vec!["a"]);
        assert!(!probe(list(&c).unwrap()).iter().find(|f| f.id == folder.id).unwrap().available);
        drop(c);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn linked_folders_that_overlap_are_refused() {
        let (shared, dir) = setup();
        let lib = dir.join("library");
        put(&dir.join("Pictures"), "a.png", b"image");
        put(&dir.join("Pictures/Church"), "b.png", b"image");
        link(&shared, &lib, &dir.join("Pictures/Church").to_string_lossy()).unwrap();
        // One around it, and one inside it, would list the same files twice.
        assert!(link(&shared, &lib, &dir.join("Pictures").to_string_lossy()).unwrap_err().contains("overlaps"));
        std::fs::create_dir_all(dir.join("Pictures/Church/Sub")).unwrap();
        assert!(link(&shared, &lib, &dir.join("Pictures/Church/Sub").to_string_lossy()).unwrap_err().contains("overlaps"));
        // A folder next to it is fine, and so is one that only starts with the same letters.
        std::fs::create_dir_all(dir.join("Pictures/Church2")).unwrap();
        link(&shared, &lib, &dir.join("Pictures/Church2").to_string_lossy()).unwrap();
        assert_eq!(shared.lock().unwrap().query_row("SELECT count(*) FROM media WHERE source LIKE '%a.png'", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_list_cut_short_removes_nothing() {
        let (shared, dir) = setup();
        let lib = dir.join("library");
        let disk = dir.join("Big");
        for n in 0..5 {
            put(&disk, &format!("{n}.png"), b"image");
        }
        let folder = link(&shared, &lib, &disk.to_string_lossy()).unwrap();
        assert_eq!(names(&shared.lock().unwrap()).len(), 5);
        // Scanned with a limit lower than the number of files, the files it does not reach stay.
        let at = folder.path.clone().unwrap(); // the place as it was saved (the canonical one)
        let report = scan_one(&shared, &lib, folder.id, &at, 2);
        assert_eq!(report, ScanReport::default());
        assert_eq!(names(&shared.lock().unwrap()).len(), 5);
        // A complete list does take away what is gone.
        std::fs::remove_file(disk.join("0.png")).unwrap();
        assert_eq!(scan_one(&shared, &lib, folder.id, &at, 100).removed, 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn linking_refuses_the_wrong_places() {
        let (shared, dir) = setup();
        let lib = dir.join("library");
        assert!(link(&shared, &lib, "/").is_err());
        assert!(link(&shared, &lib, &lib.to_string_lossy()).unwrap_err().contains("belongs to the app"));
        put(&dir, "file.png", b"x");
        assert_eq!(link(&shared, &lib, &dir.join("file.png").to_string_lossy()).unwrap_err(), "Choose a folder.");
        assert!(link(&shared, &lib, &dir.join("nope").to_string_lossy()).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_files_name_is_normalized() {
        let (shared, dir) = setup();
        let lib = dir.join("library");
        let disk = dir.join("D");
        put(&disk, "e\u{301}glise.png", b"image"); // "é" as e + a combining accent
        link(&shared, &lib, &disk.to_string_lossy()).unwrap();
        assert_eq!(names(&shared.lock().unwrap()), vec!["\u{e9}glise"]);
        let _ = std::fs::remove_dir_all(dir);
    }
}
