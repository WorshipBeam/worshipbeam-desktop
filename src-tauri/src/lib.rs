mod app_menu;
mod bible;
mod bible_import;
mod bible_search;
mod bible_store;
mod browser_output;
mod db;
mod designs;
mod events;
mod fonts;
mod legacy_data;
mod log;
mod lyrics;
mod media;
mod media_folders;
mod online_songs;
mod remote;
mod run_sheet;
mod song_file;
mod song_import;
mod song_library;
mod songs;
mod stories;
mod theme_file;
mod themes;
mod updates;
mod chord_sheet;
mod tokenchars;
mod web_browser;
mod windows;

use rusqlite::Connection;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use serde::Serialize;
use tauri::{Emitter, Manager, State, WindowEvent};

#[derive(Serialize, Clone)]
struct BibleVersion {
    id: String,
    name: String,
    abbr: String,
    lang: String,
    /// Downloaded by the user (can be removed); the bundled ones cannot.
    removable: bool,
    revision: i64,
}

type BibleConn = Arc<Mutex<Connection>>;

struct Dbs {
    songs: Mutex<Connection>,
    /// The user's library in the app data folder, and the one that ships with the app.
    songs_paths: (std::path::PathBuf, std::path::PathBuf),
    bibles: RwLock<HashMap<String, BibleConn>>,
    versions: RwLock<Vec<BibleVersion>>,
    /// Folder for Bibles the user downloads (inside the app data folder).
    bible_dir: std::path::PathBuf,
    /// Bibles being downloaded right now.
    downloading: Mutex<std::collections::HashSet<String>>,
    /// Folder of the verse search indexes, and a lock so one Bible's index is not built twice at once.
    search_dir: std::path::PathBuf,
    index_lock: Mutex<()>,
    crossrefs: Mutex<Connection>,
    events: Mutex<Connection>,
    media_dir: std::path::PathBuf,
}

fn lang_code(name: &str) -> &'static str {
    bible_import::language_code(name)
}

/// Opens one `<id>.sqlite` Bible; None when it is not a valid Bible file.
fn open_bible(path: &std::path::Path, removable: bool) -> Option<(BibleVersion, BibleConn)> {
    let id = path.file_stem()?.to_str()?.to_string();
    if id == "crossrefs" {
        return None;
    }
    let conn = db::open_readonly(path).ok()?;
    let (name, abbr, language, revision): (String, Option<String>, String, Option<i64>) = conn
        .query_row("SELECT title, abbreviation, language, revision FROM meta LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .ok()?;
    let version = BibleVersion { abbr: abbr.unwrap_or_else(|| id.to_uppercase()), lang: lang_code(&language).into(), name, id, removable, revision: revision.unwrap_or(0) };
    Some((version, Arc::new(Mutex::new(conn))))
}

/// Every `<id>.sqlite` with a `meta` row in the bundled data folder and in the downloads folder is a Bible version.
fn discover_bibles(bundled: &std::path::Path, downloaded: &std::path::Path) -> (HashMap<String, BibleConn>, Vec<BibleVersion>) {
    let mut bibles = HashMap::new();
    let mut versions = Vec::new();
    for (dir, removable) in [(bundled, false), (downloaded, true)] {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if entry.path().extension().and_then(|e| e.to_str()) != Some("sqlite") {
                continue;
            }
            if removable {
                let _ = bible_store::slim(&entry.path()); // older downloads: drop the unused HTML copy of the verses (once)
            }
            let Some((v, conn)) = open_bible(&entry.path(), removable) else { continue };
            if bibles.contains_key(&v.id) {
                continue;
            }
            bibles.insert(v.id.clone(), conn);
            versions.push(v);
        }
    }
    versions.sort_by(|a, b| a.name.cmp(&b.name));
    (bibles, versions)
}

fn err(e: impl ToString) -> String {
    let message = e.to_string();
    log::error(&message); // internal failures are kept in the log file
    message
}

fn is_ml(s: &Dbs, translation: &str) -> bool {
    s.versions.read().map(|v| v.iter().any(|v| v.id == translation && v.lang == "ml")).unwrap_or(false)
}

/// Locks several Bibles at once. Always in the same order whatever order they were asked for, so two requests that
/// want the same pair the other way round cannot each wait on the other for ever; the same Bible twice is refused,
/// since locking it again would wait on itself.
fn lock_all(handles: &[BibleConn]) -> Result<Vec<std::sync::MutexGuard<'_, Connection>>, String> {
    let mut order: Vec<usize> = (0..handles.len()).collect();
    order.sort_by_key(|&i| Arc::as_ptr(&handles[i]) as usize);
    if order.windows(2).any(|w| Arc::ptr_eq(&handles[w[0]], &handles[w[1]])) {
        return Err("Choose two different Bible versions.".into());
    }
    let mut slots: Vec<Option<std::sync::MutexGuard<'_, Connection>>> = handles.iter().map(|_| None).collect();
    for i in order {
        slots[i] = Some(handles[i].lock().map_err(err)?);
    }
    Ok(slots.into_iter().flatten().collect())
}

fn bible(s: &Dbs, id: &str) -> Result<BibleConn, String> {
    s.bibles.read().map_err(err)?.get(id).cloned().ok_or_else(|| format!("unknown translation: {id}"))
}

/// An error the web view could not handle by itself (a script error or an unhandled rejection).
#[tauri::command]
async fn log_frontend_error(message: String, source: Option<String>) {
    let text: String = message.chars().take(4000).collect();
    log::write("UI-ERROR", &match source {
        Some(src) => format!("{} ({text})", src.chars().take(200).collect::<String>()),
        None => text,
    });
}

/// The end of the log file, for "Copy log" in Settings.
#[tauri::command]
async fn read_log() -> String {
    log::tail(64 * 1024)
}

/// The version of the app that is running.
#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

/// The build number of the app that is running: it tells apart two builds of the same version.
#[tauri::command]
fn get_app_build() -> u64 {
    updates::current_build()
}

/// Searches the online song catalog. Only runs when the user asks.
#[tauri::command]
async fn search_online_songs(app: tauri::AppHandle, query: String, lang: Option<String>) -> Result<online_songs::OnlineHits, String> {
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let s = app.state::<Dbs>();
        online_songs::search(&s.songs, &query, lang.as_deref(), &version)
    })
    .await
    .map_err(err)?
}

/// One song of the online catalog, for the preview.
#[tauri::command]
async fn online_song(app: tauri::AppHandle, id: i64) -> Result<online_songs::OnlineSong, String> {
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || online_songs::song(&app.state::<Dbs>().songs, id, &version)).await.map_err(err)?
}

/// Copies one song of the online catalog into the user's library.
#[tauri::command]
async fn add_online_song(app: tauri::AppHandle, id: i64, search_extra: Option<String>) -> Result<online_songs::Added, String> {
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || online_songs::add(&app.state::<Dbs>().songs, id, search_extra, &version)).await.map_err(err)?
}

/// Looks for a newer version on worshipbeam.com. `None` when the site has no update file; an error when it cannot be
/// reached (the page decides whether to say so).
#[tauri::command]
async fn check_for_updates(app: tauri::AppHandle, beta: Option<bool>) -> Result<Option<updates::Status>, String> {
    let current = app.package_info().version.to_string();
    let beta = beta.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || updates::fetch(&current, beta)).await.map_err(err)?
}

/// Downloads the newer version, installs it and restarts the app. The download is checked against the public key in
/// tauri.conf.json, so a file that was not signed by us is refused. Progress goes to the page as `update:progress`.
#[tauri::command]
async fn install_update(app: tauri::AppHandle, channel: Option<String>) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    // Restarting closes the output screens, so never do it in the middle of a service.
    if app.webview_windows().keys().any(|label| label.starts_with("out-")) {
        return Err("Stop presenting first. WorshipBeam restarts to finish the update, which would close the screens.".into());
    }
    // The file the update was found in: the beta file only when that is where the newer version came from.
    let feed = if channel.as_deref() == Some("beta") { updates::BETA_URL } else { updates::LATEST_URL };
    let feed = tauri::Url::parse(feed).map_err(err)?;
    let update = app.updater_builder().endpoints(vec![feed]).map_err(err)?.version_comparator(|current, release| release.version >= current).build().map_err(err)?.check().await.map_err(err)?.ok_or("There is no newer version to install.")?;
    let mut downloaded: u64 = 0;
    let progress = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = progress.emit("update:progress", (downloaded, total));
            },
            || {},
        )
        .await
        .map_err(err)?;
    app.restart()
}

/// Opens a download page or file from worshipbeam.com in the browser. Only our own links are opened.
#[tauri::command]
async fn open_download(url: String) -> Result<(), String> {
    if !updates::trusted_link(&url) {
        return Err("That link is not on worshipbeam.com.".into());
    }
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(windows)]
    let opener = "explorer";
    #[cfg(all(unix, not(target_os = "macos")))]
    let opener = "xdg-open";
    std::process::Command::new(opener).arg(url).spawn().map(|_| ()).map_err(err)
}

/// Opens the system print dialog for the control window. The macOS webview ignores `window.print()`.
#[tauri::command]
fn print_page(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(err)
}

/// Shows the log folder in Finder, Explorer or the file manager.
#[tauri::command]
async fn open_log_folder() -> Result<(), String> {
    let dir = log::dir().ok_or("There is no log folder yet.")?;
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(windows)]
    let opener = "explorer";
    #[cfg(all(unix, not(target_os = "macos")))]
    let opener = "xdg-open";
    std::process::Command::new(opener).arg(dir).spawn().map(|_| ()).map_err(err)
}

#[tauri::command]
async fn search_songs(s: State<'_, Dbs>, query: String, lang: Option<String>, tag: Option<String>) -> Result<Vec<songs::SongHit>, String> {
    let c = s.songs.lock().map_err(err)?;
    songs::search_tagged(&c, &query, lang.as_deref(), tag.as_deref(), 10_000).map_err(err)
}

#[tauri::command]
async fn create_song(s: State<'_, Dbs>, song: songs::SongInput) -> Result<i64, String> {
    let c = s.songs.lock().map_err(err)?;
    songs::create(&c, song)
}

#[tauri::command]
async fn update_song(s: State<'_, Dbs>, id: i64, song: songs::SongInput) -> Result<(), String> {
    let c = s.songs.lock().map_err(err)?;
    songs::update(&c, id, song)
}

/// Whether the song library that came with this version of the app is newer than the user's own.
#[tauri::command]
async fn library_update_available(s: State<'_, Dbs>) -> Result<bool, String> {
    let c = s.songs.lock().map_err(err)?;
    songs::update_available(&c, &s.songs_paths.1)
}

/// Replaces the user's songs with the shipped library.
#[tauri::command]
async fn apply_library_update(app: tauri::AppHandle) -> Result<(), String> {
    // Copying the library takes a moment, so it runs off the async threads.
    tauri::async_runtime::spawn_blocking(move || {
        let s = app.state::<Dbs>();
        // Events first, then songs: the same order as every other command that needs both.
        let ev = s.events.lock().map_err(err)?;
        let mut c = s.songs.lock().map_err(err)?;
        // Event items for songs that are about to disappear become slides first. If the library then cannot be
        // replaced, the items simply stay slides that hold their lyrics.
        {
            let shipped = Connection::open_with_flags(&s.songs_paths.1, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
            let tx = ev.unchecked_transaction().map_err(err)?;
            events::songs_to_slides(&tx, &c, &shipped).map_err(err)?;
            tx.commit().map_err(err)?;
        }
        songs::replace_with_shipped(&mut c, &s.songs_paths.0, &s.songs_paths.1)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
async fn delete_song(s: State<'_, Dbs>, id: i64) -> Result<(), String> {
    let c = s.songs.lock().map_err(err)?;
    songs::delete(&c, id).map_err(err)
}

#[tauri::command]
async fn delete_songs(s: State<'_, Dbs>, ids: Vec<i64>) -> Result<(), String> {
    let c = s.songs.lock().map_err(err)?;
    songs::delete_many(&c, &ids).map_err(err)
}

/// Parses lyrics text the way the app will show it (used by the editor for transliteration).
#[tauri::command]
async fn preview_slides(body: String) -> Vec<lyrics::Slide> {
    lyrics::slides(&db::nfc(&body))
}

/// Pasted chord sheets (chords above the lyrics, or ChordPro) -> the song format with inline chords.
#[tauri::command]
async fn convert_chords(text: String) -> String {
    chord_sheet::convert(&db::nfc(&text))
}

/// Stanzas from the editor -> the text format stored in the database (used when switching to text view).
#[tauri::command]
async fn compose_body(stanzas: Vec<lyrics::StanzaInput>) -> String {
    lyrics::compose(&stanzas)
}

#[tauri::command]
async fn list_events(s: State<'_, Dbs>, templates: Option<bool>) -> Result<Vec<events::EventRow>, String> {
    let c = s.events.lock().map_err(err)?;
    events::list_events(&c, templates.unwrap_or(false)).map_err(err)
}

/// Duplicates an event (or turns it into a template, or starts an event from a template).
#[tauri::command]
async fn copy_event(s: State<'_, Dbs>, id: i64, name: String, as_template: bool) -> Result<i64, String> {
    let c = s.events.lock().map_err(err)?;
    events::copy_event(&c, id, &name, as_template)
}

#[tauri::command]
async fn create_event(s: State<'_, Dbs>, event: events::EventInput) -> Result<i64, String> {
    let c = s.events.lock().map_err(err)?;
    events::create_event(&c, event)
}

#[tauri::command]
async fn update_event(s: State<'_, Dbs>, id: i64, event: events::EventInput) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::update_event(&c, id, event)
}

#[tauri::command]
async fn delete_event(s: State<'_, Dbs>, id: i64) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::delete_event(&c, id).map_err(err)
}

/// Looks up the display name of a book in a version, reading each version's book list only once.
fn book_namer(s: &Dbs) -> impl Fn(&str, &str) -> Option<String> + '_ {
    let cache: std::cell::RefCell<HashMap<String, Vec<bible::Book>>> = Default::default();
    move |translation: &str, usfm: &str| {
        let mut cache = cache.borrow_mut();
        if !cache.contains_key(translation) {
            let handle = bible(s, translation).ok()?;
            let conn = handle.lock().ok()?;
            cache.insert(translation.to_string(), bible::books(&conn, is_ml(s, translation)).ok()?);
        }
        cache.get(translation)?.iter().find(|b| b.usfm == usfm).map(|b| b.name.clone())
    }
}

#[tauri::command]
async fn list_event_items(s: State<'_, Dbs>, event_id: i64) -> Result<Vec<events::ItemView>, String> {
    let book_name = book_namer(&s);
    let ev = s.events.lock().map_err(err)?;
    let songs = s.songs.lock().map_err(err)?;
    events::list_items(&ev, &songs, &book_name, event_id).map_err(err)
}

/// The run sheet as plain text, for saving or sharing. `transposes` are the key changes chosen for songs (song id -> semitones).
#[tauri::command]
async fn export_run_sheet_text(
    s: State<'_, Dbs>,
    event_id: i64,
    include_lyrics: bool,
    include_chords: bool,
    transposes: Option<HashMap<i64, i32>>,
) -> Result<String, String> {
    let book_name = book_namer(&s);
    let ev = s.events.lock().map_err(err)?;
    let songs = s.songs.lock().map_err(err)?;
    run_sheet::text(&ev, &songs, &book_name, event_id, &run_sheet::Options { lyrics: include_lyrics, chords: include_chords }, &transposes.unwrap_or_default())
}

/// Saves text at a place the user chose in the Save dialog. Only `.txt` files, and only at full paths.
#[tauri::command]
async fn save_text_file(path: String, content: String) -> Result<(), String> {
    let target = std::path::Path::new(&path);
    if !target.is_absolute() || target.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref() != Some("txt") {
        return Err("Choose a place to save a .txt file.".into());
    }
    std::fs::write(target, content).map_err(err)
}

#[tauri::command]
async fn add_event_item(s: State<'_, Dbs>, event_id: i64, item: events::ItemInput) -> Result<i64, String> {
    let c = s.events.lock().map_err(err)?;
    events::add_item(&c, event_id, item)
}

#[tauri::command]
async fn update_event_item(s: State<'_, Dbs>, id: i64, item: events::ItemInput) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::update_item(&c, id, item)
}

#[tauri::command]
async fn remove_event_item(s: State<'_, Dbs>, id: i64) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::remove_item(&c, id).map_err(err)
}

#[tauri::command]
async fn move_event_item(s: State<'_, Dbs>, id: i64, delta: i64) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::move_item(&c, id, delta).map_err(err)
}

#[tauri::command]
async fn move_event_item_to(s: State<'_, Dbs>, id: i64, index: i64, count: Option<i64>) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::move_items_to(&c, id, count.unwrap_or(1), index).map_err(err)
}

/// Verses of one chapter (a range, or all) in one to three translations, with display references.
#[tauri::command]
async fn bible_passage(
    s: State<'_, Dbs>,
    translations: Vec<String>,
    book: String,
    chapter: i64,
    verse_start: Option<i64>,
    verse_end: Option<i64>,
    names: Option<String>,
) -> Result<Vec<bible::PassageVerse>, String> {
    let handles = translations.iter().map(|t| bible(&s, t)).collect::<Result<Vec<_>, _>>()?;
    let guards = lock_all(&handles)?;
    let pairs: Vec<(&Connection, bool)> = guards.iter().zip(&translations).map(|(g, t)| (&**g, is_ml(&s, t))).collect();
    bible::passage(&pairs, &book, chapter, verse_start, verse_end, names.as_deref().unwrap_or("own")).map_err(err)
}

#[tauri::command]
async fn list_media(s: State<'_, Dbs>) -> Result<Vec<media::MediaItem>, String> {
    let c = s.events.lock().map_err(err)?;
    media::list(&c, &s.media_dir).map_err(err)
}

/// Deletes the picture kept for a preview (the dialog was closed without importing it).
#[tauri::command]
async fn discard_media_preview(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || media::remove_previews(&app.state::<Dbs>().media_dir)).await.map_err(err)
}

/// Downloads a picture to look at before it is imported. Returns the file to show.
#[tauri::command]
async fn preview_media_url(app: tauri::AppHandle, url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || media::preview_url(&app.state::<Dbs>().media_dir, &url)).await.map_err(err)?
}

/// Downloads a picture from a web address into the library (in `folder`, if given).
#[tauri::command]
async fn import_media_url(app: tauri::AppHandle, url: String, folder: Option<i64>) -> Result<media::ImportOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = app.state::<Dbs>();
        if let Some(f) = folder {
            let c = s.events.lock().map_err(err)?;
            if media_folders::list(&c).map_err(err)?.iter().any(|x| x.id == f && x.kind == "linked") {
                return Err("A linked folder shows the files that are in it on disk. Copy the file into that folder instead.".to_string());
            }
        }
        let mut outcome = media::import_url(&s.events, &s.media_dir, &url);
        if let Some(item) = outcome.item.as_mut().filter(|_| folder.is_some() && !outcome.duplicate) {
            let c = s.events.lock().map_err(err)?;
            let _ = media_folders::move_media(&c, &[item.id], folder);
            item.folder_id = folder;
        }
        Ok(outcome)
    })
    .await
    .map_err(err)?
}

/// Imports files by path (from the file chooser or a drop). The files are copied by the OS, so even a
/// multi-gigabyte video never passes through the webview. `folder` is where they are filed.
#[tauri::command]
async fn import_media_paths(app: tauri::AppHandle, paths: Vec<String>, folder: Option<i64>) -> Result<Vec<media::ImportOutcome>, String> {
    // On a worker thread of its own: copying a big video must not hold up the other commands.
    tauri::async_runtime::spawn_blocking(move || {
        let s = app.state::<Dbs>();
        if let Some(f) = folder {
            let c = s.events.lock().map_err(err)?;
            if media_folders::list(&c).map_err(err)?.iter().any(|x| x.id == f && x.kind == "linked") {
                return Err("A linked folder shows the files that are in it on disk. Copy the file into that folder instead.".to_string());
            }
        }
        let mut outcomes = media::import_paths(&s.events, &s.media_dir, &paths);
        if folder.is_some() {
            let c = s.events.lock().map_err(err)?;
            for o in outcomes.iter_mut() {
                if let Some(item) = o.item.as_mut().filter(|_| !o.duplicate) {
                    let _ = media_folders::move_media(&c, &[item.id], folder);
                    item.folder_id = folder;
                }
            }
        }
        Ok(outcomes)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
async fn list_media_folders(s: State<'_, Dbs>) -> Result<Vec<media_folders::Folder>, String> {
    let folders = {
        let c = s.events.lock().map_err(err)?;
        media_folders::list(&c).map_err(err)?
    };
    // Whether a linked folder is there reads the disk, which can stall (a drive that is gone): not with the database locked.
    tauri::async_runtime::spawn_blocking(move || media_folders::probe(folders)).await.map_err(err)
}

#[tauri::command]
async fn create_media_folder(s: State<'_, Dbs>, name: String) -> Result<media_folders::Folder, String> {
    let c = s.events.lock().map_err(err)?;
    media_folders::create(&c, &name)
}

#[tauri::command]
async fn rename_media_folder(s: State<'_, Dbs>, id: i64, name: String) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    media_folders::rename(&c, id, &name)
}

#[tauri::command]
async fn media_folder_usage(s: State<'_, Dbs>, id: i64) -> Result<media::Usage, String> {
    let c = s.events.lock().map_err(err)?;
    media_folders::usage(&c, id).map_err(err)
}

#[tauri::command]
async fn delete_media_folder(s: State<'_, Dbs>, id: i64) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    media_folders::delete(&c, &s.media_dir, id)
}

#[tauri::command]
async fn move_media(s: State<'_, Dbs>, ids: Vec<i64>, folder: Option<i64>) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    media_folders::move_media(&c, &ids, folder)
}

#[tauri::command]
async fn theme_assets_folder(s: State<'_, Dbs>) -> Result<i64, String> {
    let c = s.events.lock().map_err(err)?;
    media_folders::theme_folder(&c)
}

/// Lets the app show the files of a linked folder (the webview may only read the folders it is allowed).
fn allow_folder(app: &tauri::AppHandle, path: &str) {
    let _ = app.asset_protocol_scope().allow_directory(path, true);
}

#[tauri::command]
async fn link_media_folder(app: tauri::AppHandle, path: String) -> Result<media_folders::Folder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = app.state::<Dbs>();
        let folder = media_folders::link(&s.events, &s.media_dir, &path)?;
        if let Some(p) = &folder.path {
            allow_folder(&app, p);
        }
        Ok(folder)
    })
    .await
    .map_err(err)?
}

/// Looks at the linked folders again (all of them, or one) and says what changed. The disk is read on a worker thread.
#[tauri::command]
async fn scan_media_folders(app: tauri::AppHandle, id: Option<i64>) -> Result<media_folders::ScanReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = app.state::<Dbs>();
        media_folders::scan(&s.events, &s.media_dir, id)
    })
    .await
    .map_err(err)
}

#[tauri::command]
async fn save_media_thumb(s: State<'_, Dbs>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else { return Err("No thumbnail data was received.".into()) };
    let id: i64 = request.headers().get("x-id").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).ok_or("Missing id")?;
    let c = s.events.lock().map_err(err)?;
    media::save_thumb(&c, &s.media_dir, id, data)
}

#[tauri::command]
async fn rename_media(s: State<'_, Dbs>, id: i64, name: String) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    media::rename(&c, id, &name)
}

#[tauri::command]
async fn media_usage(s: State<'_, Dbs>, id: i64) -> Result<media::Usage, String> {
    let c = s.events.lock().map_err(err)?;
    media::usage(&c, id).map_err(err)
}

#[tauri::command]
async fn delete_media(s: State<'_, Dbs>, id: i64) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    media::delete(&c, &s.media_dir, id).map_err(err)
}

#[tauri::command]
async fn set_event_background(s: State<'_, Dbs>, id: i64, background: events::Bg) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::set_event_background(&c, id, background)
}

#[tauri::command]
async fn set_item_background(s: State<'_, Dbs>, id: i64, background: events::Bg) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::set_item_background(&c, id, background)
}

/// The fonts installed on this computer, with the scripts each can draw. The scan starts when the app does; a call
/// that comes before it is done waits for it.
#[tauri::command]
async fn list_system_fonts() -> Result<Vec<fonts::FontInfo>, String> {
    tauri::async_runtime::spawn_blocking(|| fonts::installed().to_vec()).await.map_err(err)
}

#[tauri::command]
async fn list_themes(s: State<'_, Dbs>) -> Result<Vec<themes::ThemeRow>, String> {
    let c = s.events.lock().map_err(err)?;
    themes::list(&c).map_err(err)
}

#[tauri::command]
async fn create_theme(s: State<'_, Dbs>, name: String, theme: themes::Theme) -> Result<i64, String> {
    let c = s.events.lock().map_err(err)?;
    themes::create(&c, &name, theme)
}

#[tauri::command]
async fn update_theme(s: State<'_, Dbs>, id: i64, name: String, theme: themes::Theme) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    themes::update(&c, id, &name, theme)
}

#[tauri::command]
async fn list_designs(s: State<'_, Dbs>) -> Result<Vec<designs::DesignRow>, String> {
    let c = s.events.lock().map_err(err)?;
    designs::list(&c).map_err(err)
}

#[tauri::command]
async fn create_design(s: State<'_, Dbs>, name: String, slides: Option<Vec<themes::Theme>>) -> Result<i64, String> {
    let c = s.events.lock().map_err(err)?;
    designs::create(&c, &name, slides)
}

#[tauri::command]
async fn update_design(s: State<'_, Dbs>, id: i64, name: String, slides: Vec<themes::Theme>) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    designs::update(&c, id, &name, slides)
}

#[tauri::command]
async fn delete_design(s: State<'_, Dbs>, id: i64) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    designs::delete(&c, id)
}

#[tauri::command]
async fn delete_theme(s: State<'_, Dbs>, id: i64) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    themes::delete(&c, id)
}

/// A path the user chose in a file dialog, which must be a full path to a `.wbtheme` or `.wbslide` file (by `kind`).
fn theme_file_path(path: &str, kind: theme_file::Kind) -> Result<&std::path::Path, String> {
    let p = std::path::Path::new(path);
    if !p.is_absolute() || p.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref() != Some(kind.extension()) {
        return Err(format!("Choose a .{} file.", kind.extension()));
    }
    Ok(p)
}

/// Files the system asked the app to open (a double-clicked `.wbtheme`, `.wbslide` or `.wbsongs`), until the page picks them up.
struct OpenedFiles(Mutex<Vec<String>>);

fn is_openable_file(path: &str) -> bool {
    let ext = std::path::Path::new(path).extension().and_then(|e| e.to_str()).map(str::to_lowercase);
    matches!(ext.as_deref(), Some("wbtheme" | "wbslide" | "wbsongs"))
}

#[tauri::command]
fn take_opened_files(opened: State<'_, OpenedFiles>) -> Vec<String> {
    std::mem::take(&mut *opened.0.lock().unwrap())
}

fn songs_file_path(path: &str) -> Result<&std::path::Path, String> {
    let p = std::path::Path::new(path);
    if !p.is_absolute() || p.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref() != Some("wbsongs") {
        return Err("Choose a .wbsongs file.".into());
    }
    Ok(p)
}

/// The songs to choose from for an export: every one that matches `query` (all of them, by title, when it is empty).
#[tauri::command]
async fn list_export_songs(app: tauri::AppHandle, query: String) -> Result<Vec<songs::SongHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = app.state::<Dbs>();
        let c = s.songs.lock().map_err(err)?;
        songs::search(&c, &query, None, i64::MAX as usize).map_err(err)
    })
    .await
    .map_err(err)?
}

/// Writes the chosen songs to a `.wbsongs` file at a place the user chose. Returns how many songs it holds.
#[tauri::command]
async fn export_songs(app: tauri::AppHandle, path: String, ids: Vec<i64>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = songs_file_path(&path)?;
        let (text, count) = {
            let s = app.state::<Dbs>();
            let c = s.songs.lock().map_err(err)?;
            song_file::export(&c, &ids)?
        };
        std::fs::write(target, text).map_err(err)?;
        Ok(count)
    })
    .await
    .map_err(err)?
}

/// Saves a theme or a designed slide, with its pictures, as one `.wbtheme` or `.wbslide` file at a place the user chose.
/// Videos are too large to put in the file: when the background is one, the answer says so, so it is not lost silently.
fn export_theme_file(app: &tauri::AppHandle, kind: theme_file::Kind, id: i64, path: &str) -> Result<Option<String>, String> {
    let target = theme_file_path(path, kind)?;
    let s = app.state::<Dbs>();
    // Only the quick database reads are done under the lock; the picture files are read after it is released.
    let (name, mut slides, found, videos) = {
        let c = s.events.lock().map_err(err)?;
        let (name, slides) = match kind {
            theme_file::Kind::Theme => themes::list(&c).map_err(err)?.into_iter().find(|t| t.id == id).map(|t| (t.name, vec![t.theme])),
            theme_file::Kind::Slide => designs::list(&c).map_err(err)?.into_iter().find(|t| t.id == id).map(|t| (t.name, t.slides)),
        }
        .ok_or_else(|| format!("{} not found", kind.noun()))?;
        if slides.iter().any(themes::Theme::is_newer) {
            return Err(themes::NEWER.into());
        }
        // A picture that was deleted from the library is simply left out. A picture used on several slides goes in once.
        let mut used: Vec<i64> = Vec::new();
        for m in slides.iter().flat_map(themes::Theme::media_ids) {
            if !used.contains(&m) {
                used.push(m);
            }
        }
        let items: Vec<(i64, media::MediaItem)> = used.into_iter().filter_map(|mid| media::get(&c, &s.media_dir, mid).ok().map(|item| (mid, item))).collect();
        let videos: Vec<String> = items.iter().filter(|(_, item)| item.kind == "video").map(|(_, item)| item.name.clone()).collect();
        let found: Vec<(i64, media::MediaItem)> = items.into_iter().filter(|(_, item)| item.kind == "image").collect();
        (name, slides, found, videos)
    };
    let mut pictures: Vec<(String, Vec<u8>)> = Vec::new();
    let mut ids = Vec::new();
    for (mid, item) in found {
        let bytes = std::fs::read(&item.path).map_err(|_| format!("Could not read the picture \"{}\".", item.name))?;
        pictures.push((item.name, bytes));
        ids.push(mid);
    }
    for slide in &mut slides {
        slide.remap_media(|m| ids.iter().position(|x| *x == m).map(|i| i as i64));
    }
    let data = theme_file::pack(kind, &name, &slides, &pictures)?;
    std::fs::write(target, data).map_err(err)?;
    Ok((!videos.is_empty()).then(|| format!("The file was saved without the video background \"{}\": videos are too large to put in a {} file. Whoever opens it will see the event's background instead.", videos.join("\", \""), kind.noun())))
}

/// Adds the theme or slide in a file (and the pictures it brings) and returns its new id.
fn import_theme_file(app: &tauri::AppHandle, kind: theme_file::Kind, path: &str) -> Result<i64, String> {
    let source = theme_file_path(path, kind)?;
    let noun = kind.noun();
    let size = std::fs::metadata(source).map_err(|_| "Could not read that file.".to_string())?.len();
    if size > theme_file::MAX_FILE {
        return Err(format!("That file is too large to be a {noun}."));
    }
    let data = std::fs::read(source).map_err(|_| "Could not read that file.".to_string())?;
    let mut file = theme_file::unpack(kind, &data)?;
    if kind == theme_file::Kind::Slide {
        designs::check_slides(file.slides.clone())?; // before any picture is added to the library
    }
    let s = app.state::<Dbs>();
    // Pictures the library already has are reused, not added again.
    let found: Vec<Option<i64>> = file.pictures.iter().map(|(_, bytes)| media::find_same_bytes(&s.events, &s.media_dir, bytes).map(|m| m.id)).collect();
    // When every picture is already there, the file can match one in the list: refuse it before adding anything.
    if found.iter().all(Option::is_some) {
        let mut same = file.slides.clone();
        for slide in &mut same {
            slide.remap_media(|i| usize::try_from(i).ok().and_then(|i| found.get(i).copied().flatten()));
        }
        let c = s.events.lock().map_err(err)?;
        let already = match kind {
            theme_file::Kind::Theme => themes::list(&c).map_err(err)?.iter().any(|t| t.name == file.name && [&t.theme] == same.iter().collect::<Vec<_>>()[..]),
            theme_file::Kind::Slide => designs::list(&c).map_err(err)?.iter().any(|t| t.name == file.name && t.slides == same),
        };
        if already {
            return Err(format!("This {noun} is already in your list."));
        }
    }
    // The other pictures go into the media library like any other image.
    let mut new_ids: Vec<Option<i64>> = Vec::new();
    for (n, (name, bytes)) in file.pictures.iter().enumerate() {
        if found[n].is_some() {
            new_ids.push(found[n]);
            continue;
        }
        std::fs::create_dir_all(&s.media_dir).map_err(err)?;
        let temp = s.media_dir.join(format!(".{}-{}-{n}.tmp", kind.extension(), std::process::id()));
        std::fs::write(&temp, bytes).map_err(err)?;
        let staged = media::stage_file(&s.media_dir, &temp);
        let _ = std::fs::remove_file(&temp);
        let staged = staged?;
        if !staged.is_image() {
            return Err(format!("The picture \"{name}\" is not an image."));
        }
        let c = s.events.lock().map_err(err)?;
        let item = media::commit_staged(&c, &s.media_dir, staged)?;
        let _ = media::rename(&c, item.id, name);
        let _ = media_folders::file_in_theme_folder(&c, item.id); // the pictures of a theme or design have their own folder
        new_ids.push(Some(item.id));
    }
    for slide in &mut file.slides {
        slide.remap_media(|i| usize::try_from(i).ok().and_then(|i| new_ids.get(i).copied().flatten()));
    }
    let c = s.events.lock().map_err(err)?;
    match kind {
        theme_file::Kind::Theme => themes::create(&c, &file.name, file.slides.remove(0)),
        theme_file::Kind::Slide => designs::create(&c, &file.name, Some(file.slides)),
    }
}

#[tauri::command]
async fn export_theme(app: tauri::AppHandle, id: i64, path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || export_theme_file(&app, theme_file::Kind::Theme, id, &path)).await.map_err(err)?
}

#[tauri::command]
async fn import_theme(app: tauri::AppHandle, path: String) -> Result<i64, String> {
    tauri::async_runtime::spawn_blocking(move || import_theme_file(&app, theme_file::Kind::Theme, &path)).await.map_err(err)?
}

#[tauri::command]
async fn export_design(app: tauri::AppHandle, id: i64, path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || export_theme_file(&app, theme_file::Kind::Slide, id, &path)).await.map_err(err)?
}

#[tauri::command]
async fn import_design(app: tauri::AppHandle, path: String) -> Result<i64, String> {
    tauri::async_runtime::spawn_blocking(move || import_theme_file(&app, theme_file::Kind::Slide, &path)).await.map_err(err)?
}

#[tauri::command]
async fn reset_themes(s: State<'_, Dbs>) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    themes::reset(&c)
}

#[tauri::command]
async fn set_event_notes(s: State<'_, Dbs>, id: i64, notes: String) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::set_event_notes(&c, id, &notes)
}

#[tauri::command]
async fn set_event_theme(s: State<'_, Dbs>, id: i64, theme_id: Option<i64>) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::set_event_theme(&c, id, theme_id)
}

#[tauri::command]
async fn set_item_theme(s: State<'_, Dbs>, id: i64, theme_id: Option<i64>) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::set_item_theme(&c, id, theme_id)
}

#[tauri::command]
async fn set_event_display(s: State<'_, Dbs>, id: i64, display: Option<events::ItemDisplay>) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::set_event_display(&c, id, display)
}

#[tauri::command]
async fn set_item_display(s: State<'_, Dbs>, id: i64, display: Option<events::ItemDisplay>) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::set_item_display(&c, id, display)
}

#[tauri::command]
async fn set_item_transition(s: State<'_, Dbs>, id: i64, transition: Option<String>) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    events::set_item_transition(&c, id, transition)
}

/// Marks an image as just used (the picker lists recently used images first).
#[tauri::command]
async fn touch_media(s: State<'_, Dbs>, id: i64) -> Result<(), String> {
    let c = s.events.lock().map_err(err)?;
    media::touch(&c, id).map_err(err)
}

#[tauri::command]
async fn song_languages(s: State<'_, Dbs>) -> Result<Vec<String>, String> {
    let c = s.songs.lock().map_err(err)?;
    songs::languages(&c).map_err(err)
}

#[tauri::command]
async fn song_authors(s: State<'_, Dbs>) -> Result<Vec<String>, String> {
    let c = s.songs.lock().map_err(err)?;
    songs::authors(&c).map_err(err)
}

#[tauri::command]
async fn song_tags(s: State<'_, Dbs>) -> Result<Vec<String>, String> {
    let c = s.songs.lock().map_err(err)?;
    songs::tags(&c).map_err(err)
}

#[tauri::command]
async fn bible_versions(s: State<'_, Dbs>) -> Result<Vec<BibleVersion>, String> {
    Ok(s.versions.read().map_err(err)?.clone())
}

#[tauri::command]
async fn get_song(s: State<'_, Dbs>, id: i64, max_lines: Option<usize>, transpose: Option<i32>) -> Result<songs::Song, String> {
    let c = s.songs.lock().map_err(err)?;
    songs::view(&c, id, max_lines.unwrap_or(0), transpose.unwrap_or(0)).map_err(err)
}

#[tauri::command]
async fn bible_books(s: State<'_, Dbs>, translation: String) -> Result<Vec<bible::Book>, String> {
    let h = bible(&s, &translation)?;
    let c = h.lock().map_err(err)?;
    bible::books(&c, is_ml(&s, &translation)).map_err(err)
}

#[tauri::command]
async fn parse_reference(s: State<'_, Dbs>, translation: String, input: String) -> Result<Option<bible::Reference>, String> {
    let h = bible(&s, &translation)?;
    let c = h.lock().map_err(err)?;
    bible::parse_reference(&c, &input).map_err(err)
}

#[tauri::command]
async fn bible_chapter(s: State<'_, Dbs>, translations: Vec<String>, book: String, chapter: i64) -> Result<Vec<bible::MultiVerse>, String> {
    let mut chapters = Vec::with_capacity(translations.len());
    for t in &translations {
        let h = bible(&s, t)?;
        let c = h.lock().map_err(err)?;
        chapters.push(bible::chapter(&c, &book, chapter).map_err(err)?);
    }
    Ok(bible::merge_chapters(chapters))
}

/// A verse found by a word search.
#[derive(Serialize)]
struct BibleHit {
    book: String,
    chapter: i64,
    verse: i64,
    /// "John 3:16", with the book name of that version.
    label: String,
    text: String,
    /// "verse", "chapter" (the words are spread over it) or "story" (found by its name).
    kind: &'static str,
    /// The story's name.
    title: Option<&'static str>,
}

/// Verses that contain the words typed, in one Bible. The first search of a Bible builds its index (a moment), after
/// that it is instant. Slow: call it from a worker thread.
fn find_in_bible(app: &tauri::AppHandle, translation: &str, query: &str, limit: usize, names: &str) -> Result<Vec<BibleHit>, String> {
    let s = app.state::<Dbs>();
    let handle = bible(&s, translation)?;
    let path = s.search_dir.join(format!("{translation}.fts"));
    {
        let _building = s.index_lock.lock().map_err(err)?;
        let conn = handle.lock().map_err(err)?;
        bible_search::ensure_index(&conn, &path)?;
    }
    let hits = bible_search::search(&path, query, limit)?;
    let labels: HashMap<String, String> = {
        let conn = handle.lock().map_err(err)?;
        bible::books(&conn, is_ml(&s, translation)).map_err(err)?.into_iter().map(|b| (b.usfm.clone(), b.label(names))).collect()
    };
    Ok(hits
        .into_iter()
        .map(|h| BibleHit {
            label: format!("{} {}:{}", labels.get(&h.book).unwrap_or(&h.book), h.chapter, h.verse),
            book: h.book,
            chapter: h.chapter,
            verse: h.verse,
            text: h.text,
            kind: "verse",
            title: None,
        })
        .collect())
}

fn is_english(s: &Dbs, translation: &str) -> bool {
    s.versions.read().map(|v| v.iter().any(|v| v.id == translation && v.lang == "en")).unwrap_or(false)
}

/// Whether every letter typed is an English one.
fn typed_in_latin(query: &str) -> bool {
    query.chars().any(|c| c.is_ascii_alphabetic()) && query.chars().all(|c| !c.is_alphabetic() || c.is_ascii())
}

/// What the Bible search box lists: stories with that name, the verses with the words and, when those are few, the
/// chapters that have the words spread over them.
fn search_passages(app: &tauri::AppHandle, translation: &str, query: &str, names: &str) -> Result<Vec<BibleHit>, String> {
    let s = app.state::<Dbs>();
    let handle = bible(&s, translation)?;
    let mut verses = find_in_bible(app, translation, query, 100, names)?; // also builds the index the rest needs
    // Most people type in English whichever Bible is open. When its words are not in that Bible, an English one is
    // searched instead, and the verses found are shown from the Bible that is open.
    let english = s.versions.read().map_err(err)?.iter().find(|v| v.lang == "en").map(|v| v.id.clone());
    let source = match english {
        Some(id) if verses.is_empty() && id != translation && typed_in_latin(query) && !is_english(&s, translation) => {
            verses = find_in_bible(app, &id, query, 100, names)?;
            id
        }
        _ => translation.to_string(),
    };
    let index = s.search_dir.join(format!("{source}.fts"));
    let few = verses.len() < 5;
    let chapters = if few { bible_search::chapters(&index, query, 30)? } else { Vec::new() };
    let found_stories = stories::find(query, 6);
    // A story whose name was typed in another language or other words than the verses use still lists its verses.
    let named = match found_stories.first() {
        Some(t) if few => bible_search::naming(&index, &t.name_words(is_ml(&s, &source)), t.book, (t.chapter, t.verse), (t.last_chapter, t.last_verse), 8)?,
        _ => Vec::new(),
    };
    let conn = handle.lock().map_err(err)?;
    let labels: HashMap<String, String> =
        bible::books(&conn, is_ml(&s, translation)).map_err(err)?.into_iter().map(|b| (b.usfm.clone(), b.label(names))).collect();
    let mut hits = Vec::new();
    for h in named {
        if !verses.iter().any(|v| v.book == h.book && v.chapter == h.chapter && v.verse == h.verse) {
            verses.push(BibleHit {
                label: format!("{} {}:{}", labels.get(&h.book).unwrap_or(&h.book), h.chapter, h.verse),
                book: h.book,
                chapter: h.chapter,
                verse: h.verse,
                text: h.text,
                kind: "verse",
                title: None,
            });
        }
    }
    // Every verse whose words are wanted from the open Bible, read in one go.
    let mut wanted: Vec<(String, i64, i64)> = found_stories.iter().map(|t| (t.book.to_string(), t.chapter, t.verse)).collect();
    if source != translation {
        wanted.extend(verses.iter().map(|v| (v.book.clone(), v.chapter, v.verse)));
        wanted.extend(chapters.iter().map(|c| (c.book.clone(), c.chapter, c.verse)));
    }
    let here = bible::verse_texts(&conn, &wanted).map_err(err)?;
    if source != translation {
        verses.retain_mut(|v| {
            let Some(text) = here.get(&(v.book.clone(), v.chapter, v.verse)) else { return false };
            v.label = format!("{} {}:{}", labels.get(&v.book).unwrap_or(&v.book), v.chapter, v.verse);
            v.text = text.clone();
            true
        });
    }
    for story in found_stories {
        // A Bible without that book (a New Testament only) does not list it.
        let Some(label) = labels.get(story.book) else { continue };
        // Some versions join verses or leave a number out: the story is still listed, at its first verse's number.
        let text = here.get(&(story.book.to_string(), story.chapter, story.verse)).cloned().unwrap_or_default();
        let end = if story.last_chapter == story.chapter { story.last_verse.to_string() } else { format!("{}:{}", story.last_chapter, story.last_verse) };
        hits.push(BibleHit {
            label: format!("{label} {}:{}\u{2013}{end}", story.chapter, story.verse),
            book: story.book.to_string(),
            chapter: story.chapter,
            verse: story.verse,
            text,
            kind: "story",
            title: Some(story.title),
        });
    }
    let mut listed = 0;
    for c in chapters {
        if verses.iter().any(|v| v.book == c.book && v.chapter == c.chapter) || hits.iter().any(|h| h.book == c.book && h.chapter == c.chapter) {
            continue;
        }
        if listed == 5 {
            break;
        }
        let text = if source == translation {
            c.text
        } else {
            let Some(text) = here.get(&(c.book.clone(), c.chapter, c.verse)) else { continue };
            text.clone()
        };
        listed += 1;
        hits.push(BibleHit {
            label: format!("{} {}", labels.get(&c.book).unwrap_or(&c.book), c.chapter),
            book: c.book,
            chapter: c.chapter,
            verse: c.verse,
            text,
            kind: "chapter",
            title: None,
        });
    }
    // Stories first, then verses, then chapters.
    let after = hits.iter().position(|h| h.kind == "chapter").unwrap_or(hits.len());
    hits.splice(after..after, verses);
    Ok(hits)
}

/// Verses that contain the words typed.
#[tauri::command]
async fn search_bible(app: tauri::AppHandle, translation: String, query: String, names: Option<String>) -> Result<Vec<BibleHit>, String> {
    tauri::async_runtime::spawn_blocking(move || search_passages(&app, &translation, &query, names.as_deref().unwrap_or("own"))).await.map_err(err)?
}

#[tauri::command]
async fn cross_refs(s: State<'_, Dbs>, translation: String, reference: String, names: Option<String>) -> Result<Vec<bible::CrossRef>, String> {
    let h = bible(&s, &translation)?;
    let b = h.lock().map_err(err)?;
    let x = s.crossrefs.lock().map_err(err)?;
    bible::cross_refs(&b, &x, &reference, is_ml(&s, &translation), 30, names.as_deref().unwrap_or("own")).map_err(err)
}

pub fn run() {
    // Windows and Linux hand a double-clicked file over as an argument; macOS sends an open-file event (below).
    let launched_with: Vec<String> = std::env::args_os()
        .skip(1)
        .filter_map(|a| std::path::absolute(a).ok())
        .map(|p| p.to_string_lossy().into_owned())
        .filter(|p| is_openable_file(p))
        .collect();
    let builder = tauri::Builder::default();
    // A second launch (a shortcut clicked again, or a double-clicked file) hands over to the running app and exits,
    // so two copies never share the database. This plugin must be registered first.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        let paths: Vec<String> = args
            .iter()
            .skip(1)
            .filter_map(|a| std::path::absolute(a).ok())
            .map(|p| p.to_string_lossy().into_owned())
            .filter(|p| is_openable_file(p))
            .collect();
        if !paths.is_empty() {
            app.state::<OpenedFiles>().0.lock().unwrap().extend(paths);
            let _ = app.emit("file:opened", ());
        }
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }));
    // Installing a new version from inside the app: the files are checked against the public key in tauri.conf.json.
    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .manage(OpenedFiles(Mutex::new(launched_with)))
        .plugin(tauri_plugin_dialog::init())
        // A live video item opens a camera or capture card in the app's own pages. They are asked once by the system
        // (the first time) and need no extra prompt per window; nothing else is allowed here.
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Camera => tauri::webview::PermissionResponse::Allow,
            _ => tauri::webview::PermissionResponse::Default,
        })
        .on_menu_event(|app, event| {
            if event.id() == "new-song" {
                let _ = app.emit("menu:new-song", ());
            } else if event.id() == "new-event" {
                let _ = app.emit("menu:new-event", ());
            }
        })
        .setup(|app| {
            app.set_menu(app_menu::build_menu(app.handle())?)?;
            let dir = db::data_dir(app.path().resource_dir().ok());
            // Everything the user creates lives in the app data folder (writable in a packaged app).
            let data = app.path().app_data_dir()?;
            log::init(&data.join("logs"));
            legacy_data::migrate_legacy_data(&data, "app.hymns.presenter");
            std::fs::create_dir_all(&data)?;
            // The shipped songs are only a starting copy; from then on the library is the user's own.
            let songs_paths = (data.join("songs.db"), dir.join("songs.db"));
            let songs = songs::open_user_library(&songs_paths.0, &songs_paths.1)?;
            let events_conn = Connection::open(data.join("events.db"))?;
            events::open(&events_conn)?;
            media::clean_staging(&data.join("media"));
            for folder in media_folders::list(&events_conn)?.iter().filter(|f| f.kind == "linked") {
                if let Some(p) = &folder.path {
                    allow_folder(app.handle(), p);
                }
            }
            // The scan of the installed fonts takes a second or two: it starts now, on a thread of its own, so the font lists
            // are ready by the time one is opened. A call that comes before it is done simply waits for it.
            std::thread::spawn(|| {
                fonts::installed();
            });
            let bible_dir = data.join("bibles");
            std::fs::create_dir_all(&bible_dir)?;
            bible_store::clean_leftovers(&bible_dir);
            let (bibles, versions) = discover_bibles(&dir, &bible_dir);
            app.manage(browser_output::BrowserOutputs::default());
            app.manage(remote::Remote::default());
            app.manage(Dbs {
                songs: Mutex::new(songs),
                songs_paths,
                bibles: RwLock::new(bibles),
                versions: RwLock::new(versions),
                bible_dir,
                downloading: Mutex::new(Default::default()),
                search_dir: data.join("search"),
                index_lock: Mutex::new(()),
                crossrefs: Mutex::new(db::open_readonly(&dir.join("crossrefs.sqlite"))?),
                events: Mutex::new(events_conn),
                media_dir: data.join("media"),
            });
            Ok(())
        })
        .on_window_event(|w, e| {
            if windows::is_screen_label(w.label()) && matches!(e, WindowEvent::Destroyed) {
                let _ = w.app_handle().emit("screen:closed", w.label().to_string());
            }
            // Closing the control window ends the app, output windows included. Without this the output and stream
            // windows keep the app running with nothing to control it. The page gets a moment to save first.
            if let (true, WindowEvent::CloseRequested { api, .. }) = (w.label() == "main", e) {
                api.prevent_close();
                let app = w.app_handle().clone();
                let _ = app.emit_to("main", "app:closing", ());
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(350));
                    app.state::<browser_output::BrowserOutputs>().stop(); // the stream's web address stops answering
                    app.state::<remote::Remote>().stop();
                    app.exit(0);
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            log_frontend_error,
            read_log,
            open_log_folder,
            print_page,
            search_songs,
            windows::open_stream_window,
            web_browser::open_web_browser,
            bible_store::remote_bibles,
            bible_import::import_bible,
            bible_import::preview_bible_files,
            bible_store::download_bible,
            bible_store::remove_bible,
            song_languages,
            song_tags,
            song_authors,
            list_media,
            import_media_paths,
            import_media_url,
            preview_media_url,
            discard_media_preview,
            save_media_thumb,
            rename_media,
            media_usage,
            delete_media,
            list_media_folders,
            create_media_folder,
            rename_media_folder,
            delete_media_folder,
            media_folder_usage,
            link_media_folder,
            scan_media_folders,
            move_media,
            theme_assets_folder,
            set_event_background,
            set_item_background,
            set_item_transition,
            list_themes,
            get_app_version,
            get_app_build,
            take_opened_files,
            check_for_updates,
            install_update,
            search_online_songs,
            online_song,
            add_online_song,
            song_library::song_libraries,
            song_library::download_song_library,
            open_download,
            list_system_fonts,
            create_theme,
            update_theme,
            delete_theme,
            list_designs,
            create_design,
            export_design,
            import_design,
            update_design,
            delete_design,
            reset_themes,
            export_theme,
            export_songs,
            list_export_songs,
            song_import::preview_song_import,
            song_import::import_song_files,
            import_theme,
            set_event_notes,
            set_event_theme,
            set_item_theme,
            set_item_display,
            set_event_display,
            touch_media,
            list_events,
            copy_event,
            create_event,
            update_event,
            delete_event,
            list_event_items,
            export_run_sheet_text,
            save_text_file,
            add_event_item,
            update_event_item,
            remove_event_item,
            move_event_item,
            move_event_item_to,
            bible_passage,
            preview_slides,
            convert_chords,
            compose_body,
            create_song,
            update_song,
            delete_song,
            delete_songs,
            library_update_available,
            apply_library_update,
            bible_versions,
            get_song,
            bible_books,
            parse_reference,
            bible_chapter,
            cross_refs,
            search_bible,
            windows::list_monitors,
            windows::open_screen,
            windows::close_screen,
            windows::close_all_screens,
            windows::identify_screens,
            themes::qr_squares_for,
            browser_output::browser_output_start,
            browser_output::browser_output_stop,
            browser_output::browser_output_publish,
            browser_output::browser_output_ink,
            remote::remote_start,
            remote::remote_stop,
            remote::remote_publish
        ])
        .build(tauri::generate_context!())
        .expect("error while building app")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .filter(|p| is_openable_file(p))
                    .collect();
                if !paths.is_empty() {
                    _app.state::<OpenedFiles>().0.lock().unwrap().extend(paths);
                    let _ = _app.emit("file:opened", ());
                }
            }
        });
}

#[cfg(test)]
mod search_tests {
    #[test]
    fn english_typing_is_told_from_other_scripts() {
        for q in ["love your enemies", "david & goliath", "john 3"] {
            assert!(super::typed_in_latin(q), "{q}");
        }
        for q in ["സ്നേഹം", "God സ്നേഹം", "3:16", ""] {
            assert!(!super::typed_in_latin(q), "{q}");
        }
    }
}

#[cfg(test)]
mod lock_tests {
    use super::*;

    fn handle(tag: i64) -> BibleConn {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(&format!("CREATE TABLE t (v INTEGER); INSERT INTO t VALUES ({tag});")).unwrap();
        Arc::new(Mutex::new(c))
    }

    #[test]
    fn bibles_are_locked_together_in_the_order_asked_and_never_twice() {
        let (a, b) = (handle(1), handle(2));
        for pair in [vec![a.clone(), b.clone()], vec![b.clone(), a.clone()]] {
            let guards = lock_all(&pair).unwrap();
            let seen: Vec<i64> = guards.iter().map(|g| g.query_row("SELECT v FROM t", [], |r| r.get(0)).unwrap()).collect();
            assert_eq!(seen, if Arc::ptr_eq(&pair[0], &a) { vec![1, 2] } else { vec![2, 1] }); // results follow the request order
        }
        assert!(lock_all(&[a.clone(), a]).is_err());
    }
}

#[cfg(test)]
mod permission_tests {
    /// The names registered in `generate_handler!`.
    fn handler_commands() -> Vec<String> {
        let src = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs")).unwrap();
        let start = src.find("generate_handler![").unwrap() + "generate_handler![".len();
        let block = &src[start..start + src[start..].find("])").unwrap()];
        block.split(',').map(|n| n.trim().rsplit("::").next().unwrap().to_string()).filter(|n| !n.is_empty()).collect()
    }

    #[test]
    fn every_command_is_listed_for_the_main_window_and_only_the_output_needs_one() {
        let manifest = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/build.rs")).unwrap();
        let main_window = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities/default.json")).unwrap();
        let output = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities/output.json")).unwrap();
        let commands = handler_commands();
        assert!(commands.len() > 40);
        for name in &commands {
            assert!(manifest.contains(&format!("\"{name}\"")), "{name} is missing from build.rs");
            assert!(main_window.contains(&format!("\"allow-{}\"", name.replace('_', "-"))), "{name} is missing from capabilities/default.json");
        }
        assert_eq!(manifest.matches("    \"").count(), commands.len(), "build.rs lists a command that is not registered");
        // Output windows may only end the presentation.
        assert!(output.contains("allow-close-all-screens") && !output.contains("dialog"));
        assert_eq!(output.matches("allow-").count(), 1);
    }
}
