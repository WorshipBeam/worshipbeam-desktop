//! Events: named run sheets (ordered lists of songs, Bible passages and text slides).
//! Stored in their own database in the app data folder, separate from the bundled song/Bible data.

use crate::db::nfc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

const SCHEMA_VERSION: i64 = 17;

fn items_ddl(table: &str) -> String {
    format!(
        "CREATE TABLE {table} (
           id INTEGER PRIMARY KEY,
           event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
           position INTEGER NOT NULL,
           kind TEXT NOT NULL CHECK (kind IN ('song', 'bible', 'slide', 'clock', 'timer')),
           title TEXT, song_id INTEGER, lang TEXT,
           translations TEXT, book TEXT, chapter INTEGER, verse_start INTEGER, verse_end INTEGER,
           body TEXT,
           timer_mode TEXT, duration_secs INTEGER, target_time TEXT,
           clock_format TEXT, show_seconds INTEGER);"
    )
}

/// Content that comes with the app (the starting themes, for now) is updated once for each version of it. `upgrades`
/// remembers, for each area, the version this computer has: a lower one means the area is brought up to date, and the
/// number is raised. Unlike `user_version`, an older app does not touch it, so going back and forth between versions
/// of the app never repeats an upgrade. A new computer (`fresh`) already has the latest and is only marked.
fn upgrade_content(conn: &Connection, fresh: bool) -> rusqlite::Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS upgrades (area TEXT PRIMARY KEY, version INTEGER NOT NULL);")?;
    upgrade_area(conn, fresh, "themes", crate::themes::VERSION, crate::themes::replace_starting_themes)
}

fn upgrade_area(conn: &Connection, fresh: bool, area: &str, latest: i64, bring_up_to_date: impl FnOnce(&Connection) -> rusqlite::Result<()>) -> rusqlite::Result<()> {
    let done: i64 = conn.query_row("SELECT version FROM upgrades WHERE area=?1", [area], |r| r.get(0)).unwrap_or(0);
    if done < latest {
        if !fresh {
            bring_up_to_date(conn)?;
            UPGRADED.lock().unwrap_or_else(|e| e.into_inner()).push(area.to_string());
        }
        conn.execute("INSERT OR REPLACE INTO upgrades (area, version) VALUES (?1, ?2)", rusqlite::params![area, latest])?;
    }
    Ok(())
}

/// The areas that were upgraded since the app started and that the user has not been told about. The window asks once.
static UPGRADED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

pub fn take_upgraded() -> Vec<String> {
    std::mem::take(&mut *UPGRADED.lock().unwrap_or_else(|e| e.into_inner()))
}

/// v1: events + items (song, bible, slide). v2: clock and timer items (needs a rebuilt items table,
/// because SQLite cannot change a CHECK constraint in place). v3: backgrounds (events and items) and the media library. v4: a text color that travels with a background. v5: a per-item transition. v6: how a background image or video fits the screen. v7: themes (an event and its items can pick one).
pub fn open(conn: &Connection) -> rusqlite::Result<()> {
    conn.pragma_update(None, "foreign_keys", true)?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version == 0 {
        conn.execute_batch(&format!(
            "CREATE TABLE events (
               id INTEGER PRIMARY KEY, name TEXT NOT NULL, date TEXT,
               created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
             {}
             CREATE INDEX event_items_event ON event_items(event_id, position);",
            items_ddl("event_items")
        ))?;
    } else if version == 1 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(&format!(
            "{}
             INSERT INTO event_items_new (id, event_id, position, kind, title, song_id, lang, translations, book, chapter, verse_start, verse_end, body)
               SELECT id, event_id, position, kind, title, song_id, lang, translations, book, chapter, verse_start, verse_end, body FROM event_items;
             DROP TABLE event_items;
             ALTER TABLE event_items_new RENAME TO event_items;
             CREATE INDEX event_items_event ON event_items(event_id, position);",
            items_ddl("event_items_new")
        ))?;
        tx.commit()?;
    }
    if version < 3 {
        let tx = conn.unchecked_transaction()?;
        for table in ["events", "event_items"] {
            tx.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN bg_mode TEXT NOT NULL DEFAULT 'inherit';
                 ALTER TABLE {table} ADD COLUMN bg_color TEXT;
                 ALTER TABLE {table} ADD COLUMN bg_media INTEGER;
                 ALTER TABLE {table} ADD COLUMN bg_dim INTEGER NOT NULL DEFAULT 0;"
            ))?;
        }
        tx.commit()?;
    }
    if version < 4 {
        let tx = conn.unchecked_transaction()?;
        for table in ["events", "event_items"] {
            tx.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN bg_text TEXT;"))?;
        }
        tx.commit()?;
    }
    if version < 5 {
        conn.execute_batch("ALTER TABLE event_items ADD COLUMN transition TEXT;")?;
    }
    if version < 6 {
        let tx = conn.unchecked_transaction()?;
        for table in ["events", "event_items"] {
            tx.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN bg_fit TEXT;"))?;
        }
        tx.commit()?;
    }
    if version < 7 {
        let tx = conn.unchecked_transaction()?;
        for table in ["events", "event_items"] {
            tx.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN theme_id INTEGER;"))?;
        }
        tx.commit()?;
    }
    if version < 8 {
        // Image, video and audio items: rebuild the table to allow the new kinds and add the media column.
        let cols = "id, event_id, position, kind, title, song_id, lang, translations, book, chapter, verse_start, verse_end, body,
                    timer_mode, duration_secs, target_time, clock_format, show_seconds,
                    bg_mode, bg_color, bg_media, bg_dim, bg_text, bg_fit, transition, theme_id";
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(&format!(
            "CREATE TABLE event_items_new (
               id INTEGER PRIMARY KEY,
               event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
               position INTEGER NOT NULL,
               kind TEXT NOT NULL CHECK (kind IN ('song', 'bible', 'slide', 'clock', 'timer', 'image', 'video', 'audio')),
               title TEXT, song_id INTEGER, lang TEXT,
               translations TEXT, book TEXT, chapter INTEGER, verse_start INTEGER, verse_end INTEGER,
               body TEXT,
               timer_mode TEXT, duration_secs INTEGER, target_time TEXT,
               clock_format TEXT, show_seconds INTEGER,
               bg_mode TEXT NOT NULL DEFAULT 'inherit', bg_color TEXT, bg_media INTEGER, bg_dim INTEGER NOT NULL DEFAULT 0,
               bg_text TEXT, bg_fit TEXT, transition TEXT, theme_id INTEGER,
               media_id INTEGER);
             INSERT INTO event_items_new ({cols}) SELECT {cols} FROM event_items;
             DROP TABLE event_items;
             ALTER TABLE event_items_new RENAME TO event_items;
             CREATE INDEX event_items_event ON event_items(event_id, position);"
        ))?;
        tx.commit()?;
    }
    if version < 9 {
        // Video items can wait for Play instead of starting as soon as they go live.
        conn.execute_batch("ALTER TABLE event_items ADD COLUMN autoplay INTEGER;")?;
    }
    if version < 10 {
        // Audio and video items can repeat.
        conn.execute_batch("ALTER TABLE event_items ADD COLUMN repeat INTEGER;")?;
    }
    if version < 11 {
        // Templates are events that are kept to start new ones from; they are listed on their own.
        conn.execute_batch("ALTER TABLE events ADD COLUMN template INTEGER NOT NULL DEFAULT 0;")?;
    }
    crate::media::init(conn)?;
    crate::themes::init(conn)?;
    crate::designs::init(conn)?;
    if version < 12 {
        // Live video items (a camera or capture card): the table is rebuilt to allow the new kind.
        let cols = "id, event_id, position, kind, title, song_id, lang, translations, book, chapter, verse_start, verse_end, body,
                    timer_mode, duration_secs, target_time, clock_format, show_seconds,
                    bg_mode, bg_color, bg_media, bg_dim, bg_text, bg_fit, transition, theme_id, media_id, autoplay, repeat";
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(&format!(
            "CREATE TABLE event_items_new (
               id INTEGER PRIMARY KEY,
               event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
               position INTEGER NOT NULL,
               kind TEXT NOT NULL CHECK (kind IN ('song', 'bible', 'slide', 'clock', 'timer', 'image', 'video', 'audio', 'camera')),
               title TEXT, song_id INTEGER, lang TEXT,
               translations TEXT, book TEXT, chapter INTEGER, verse_start INTEGER, verse_end INTEGER,
               body TEXT,
               timer_mode TEXT, duration_secs INTEGER, target_time TEXT,
               clock_format TEXT, show_seconds INTEGER,
               bg_mode TEXT NOT NULL DEFAULT 'inherit', bg_color TEXT, bg_media INTEGER, bg_dim INTEGER NOT NULL DEFAULT 0,
               bg_text TEXT, bg_fit TEXT, transition TEXT, theme_id INTEGER,
               media_id INTEGER, autoplay INTEGER, repeat INTEGER);
             INSERT INTO event_items_new ({cols}) SELECT {cols} FROM event_items;
             DROP TABLE event_items;
             ALTER TABLE event_items_new RENAME TO event_items;
             CREATE INDEX event_items_event ON event_items(event_id, position);"
        ))?;
        tx.commit()?;
    }
    if version < 13 {
        // A free-text note on each event, for the operator only (never shown on an output).
        conn.execute_batch("ALTER TABLE events ADD COLUMN notes TEXT NOT NULL DEFAULT '';")?;
    }
    if version < 15 {
        // This update: section headers (the new kind `section`), pictures and videos can fill the screen, fit inside it or stretch to it (`media_fit`), and a run-sheet
        // item can be a designed slide (`design_id`, and the new kind, which needs the table rebuilt because SQLite cannot
        // change a CHECK constraint in place). The released app shares this data folder and sets the version back to 13
        // whenever it starts, so either column may already be there: it is copied when it is.
        let has = |name: &str| -> rusqlite::Result<bool> {
            Ok(conn.query_row("SELECT count(*) FROM pragma_table_info('event_items') WHERE name=?", [name], |r| r.get::<_, i64>(0))? > 0)
        };
        let mut cols = String::from(
            "id, event_id, position, kind, title, song_id, lang, translations, book, chapter, verse_start, verse_end, body,
             timer_mode, duration_secs, target_time, clock_format, show_seconds,
             bg_mode, bg_color, bg_media, bg_dim, bg_text, bg_fit, transition, theme_id, media_id, autoplay, repeat",
        );
        for extra in ["media_fit", "design_id", "display"] {
            if has(extra)? {
                cols.push_str(", ");
                cols.push_str(extra);
            }
        }
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(&format!(
            "CREATE TABLE event_items_new (
               id INTEGER PRIMARY KEY,
               event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
               position INTEGER NOT NULL,
               kind TEXT NOT NULL CHECK (kind IN ('song', 'bible', 'slide', 'clock', 'timer', 'image', 'video', 'audio', 'camera', 'design', 'section')),
               title TEXT, song_id INTEGER, lang TEXT,
               translations TEXT, book TEXT, chapter INTEGER, verse_start INTEGER, verse_end INTEGER,
               body TEXT,
               timer_mode TEXT, duration_secs INTEGER, target_time TEXT,
               clock_format TEXT, show_seconds INTEGER,
               bg_mode TEXT NOT NULL DEFAULT 'inherit', bg_color TEXT, bg_media INTEGER, bg_dim INTEGER NOT NULL DEFAULT 0,
               bg_text TEXT, bg_fit TEXT, transition TEXT, theme_id INTEGER,
               media_id INTEGER, autoplay INTEGER, repeat INTEGER, media_fit TEXT, design_id INTEGER, display TEXT);
             INSERT INTO event_items_new ({cols}) SELECT {cols} FROM event_items;
             DROP TABLE event_items;
             ALTER TABLE event_items_new RENAME TO event_items;
             CREATE INDEX event_items_event ON event_items(event_id, position);"
        ))?;
        tx.commit()?;
    }
    if version < 16 {
        // An item can have its own display settings (transliteration, lines per slide ...): a small JSON text, or none. The
        // column may already be there (the table is rebuilt above with it when an older version of the app had reset the version).
        let has: i64 = conn.query_row("SELECT count(*) FROM pragma_table_info('event_items') WHERE name='display'", [], |r| r.get(0))?;
        if has == 0 {
            conn.execute_batch("ALTER TABLE event_items ADD COLUMN display TEXT;")?;
        }
    }
    if version < 17 {
        // An event can have display settings of its own, which its items follow unless they have their own.
        let has: i64 = conn.query_row("SELECT count(*) FROM pragma_table_info('events') WHERE name='display'", [], |r| r.get(0))?;
        if has == 0 {
            conn.execute_batch("ALTER TABLE events ADD COLUMN display TEXT;")?;
        }
    }
    upgrade_content(conn, version == 0)?;
    conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    Ok(())
}

/// A background setting. `inherit` means "same as before" (for an event: the app's own default).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Bg {
    pub mode: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub media_id: Option<i64>,
    #[serde(default)]
    pub dim: i64,
    /// How an image or video fills the screen: "cover" (fill and crop), "contain" (fit inside) or "stretch".
    #[serde(default)]
    pub fit: Option<String>,
}

impl Default for Bg {
    fn default() -> Self {
        Bg { mode: "inherit".into(), color: None, media_id: None, dim: 0, fit: None }
    }
}

/// The background that actually applies to an item, and where it was set (`from`: an item id, or None
/// for the event's own background).
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct EffBg {
    pub mode: String,
    pub color: Option<String>,
    pub media_id: Option<i64>,
    pub dim: i64,
    pub fit: Option<String>,
    pub from: Option<i64>,
}

fn hex_color(c: &str) -> Option<String> {
    let c = c.trim().to_lowercase();
    let ok = c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit());
    ok.then_some(c)
}

fn clean_bg(conn: &Connection, bg: Bg) -> Result<Bg, String> {
    match bg.mode.as_str() {
        "inherit" => Ok(Bg::default()),
        "color" => {
            let color = hex_color(bg.color.as_deref().unwrap_or("")).ok_or("Choose a color.")?;
            Ok(Bg { mode: "color".into(), color: Some(color), media_id: None, dim: 0, fit: None })
        }
        "media" => {
            let id = bg.media_id.ok_or("Choose an image.")?;
            let exists: bool = conn.prepare("SELECT 1 FROM media WHERE id=?").and_then(|mut st| st.exists([id])).map_err(|e| e.to_string())?;
            if !exists {
                return Err("That image is no longer in the library.".into());
            }
            if !(0..=80).contains(&bg.dim) {
                return Err("Darkening must be between 0 and 80%.".into());
            }
            let fit = bg.fit.as_deref().unwrap_or("cover");
            if !["cover", "contain", "stretch"].contains(&fit) {
                return Err("Unknown fit option.".into());
            }
            Ok(Bg { mode: "media".into(), color: None, media_id: Some(id), dim: bg.dim, fit: Some(fit.to_string()) })
        }
        "camera" => {
            // A camera or capture card behind the text. Its id and name are kept as JSON in the color column, like a Live video item's.
            let source = clean_source(bg.color.as_deref().unwrap_or(""))?;
            let fit = bg.fit.as_deref().unwrap_or("cover");
            if !["cover", "contain", "stretch"].contains(&fit) {
                return Err("Unknown fit option.".into());
            }
            Ok(Bg { mode: "camera".into(), color: Some(source), media_id: None, dim: 0, fit: Some(fit.to_string()) })
        }
        _ => Err("Unknown background type.".into()),
    }
}

fn set_background(conn: &Connection, table: &str, id: i64, bg: Bg) -> Result<(), String> {
    let bg = clean_bg(conn, bg)?;
    let n = conn
        .execute(
            &format!("UPDATE {table} SET bg_mode=?1, bg_color=?2, bg_media=?3, bg_dim=?4, bg_fit=?5 WHERE id=?6"),
            params![bg.mode, bg.color, bg.media_id, bg.dim, bg.fit, id],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("Not found".into());
    }
    if let Some(m) = bg.media_id {
        crate::media::touch(conn, m).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Transitions the output can play when a slide changes: the same list as a theme's.
use crate::themes::TRANSITIONS;

/// Sets (or, with None, clears) the transition used for one item's slides.
pub fn set_item_transition(conn: &Connection, id: i64, transition: Option<String>) -> Result<(), String> {
    if let Some(t) = &transition {
        if !TRANSITIONS.contains(&t.as_str()) {
            return Err("Unknown transition.".into());
        }
    }
    let n = conn.execute("UPDATE event_items SET transition=?1 WHERE id=?2", params![transition, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("Not found".into()) } else { Ok(()) }
}

/// Picks a theme for an event or an item; None means "the default".
fn set_theme(conn: &Connection, table: &str, id: i64, theme_id: Option<i64>) -> Result<(), String> {
    if let Some(t) = theme_id {
        if !crate::themes::exists(conn, t) {
            return Err("That theme no longer exists.".into());
        }
    }
    let n = conn.execute(&format!("UPDATE {table} SET theme_id=?1 WHERE id=?2"), params![theme_id, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("Not found".into()) } else { Ok(()) }
}

pub fn set_event_theme(conn: &Connection, id: i64, theme_id: Option<i64>) -> Result<(), String> {
    set_theme(conn, "events", id, theme_id)
}

pub fn set_item_theme(conn: &Connection, id: i64, theme_id: Option<i64>) -> Result<(), String> {
    set_theme(conn, "event_items", id, theme_id)
}

pub fn set_event_background(conn: &Connection, id: i64, bg: Bg) -> Result<(), String> {
    set_background(conn, "events", id, bg)
}

pub fn set_item_background(conn: &Connection, id: i64, bg: Bg) -> Result<(), String> {
    set_background(conn, "event_items", id, bg)
}

fn bg_from_row(r: &rusqlite::Row) -> rusqlite::Result<Bg> {
    Ok(Bg { mode: r.get("bg_mode")?, color: r.get("bg_color")?, media_id: r.get("bg_media")?, dim: r.get("bg_dim")?, fit: r.get("bg_fit")? })
}

#[derive(Serialize, Debug, PartialEq)]
pub struct EventRow {
    pub id: i64,
    pub name: String,
    pub date: Option<String>,
    pub items: i64,
    pub bg: Bg,
    pub theme_id: Option<i64>,
    pub template: bool,
    pub notes: String,
    /// The event's own display settings, when it has any.
    pub display: Option<ItemDisplay>,
}

#[derive(Deserialize, Debug)]
pub struct EventInput {
    pub name: String,
}

fn clean_event(input: EventInput) -> Result<String, String> {
    let name = nfc(input.name.trim());
    if name.is_empty() {
        return Err("Give the event a name.".into());
    }
    Ok(name)
}

/// The events (newest first), or the templates when `templates` is true.
pub fn list_events(conn: &Connection, templates: bool) -> rusqlite::Result<Vec<EventRow>> {
    let mut st = conn.prepare(
        "SELECT e.id, e.name, e.date, (SELECT count(*) FROM event_items i WHERE i.event_id = e.id AND i.kind <> 'section'),
                e.bg_mode, e.bg_color, e.bg_media, e.bg_dim, e.bg_fit, e.theme_id, e.template, e.notes, e.display
         FROM events e WHERE e.template = ?1 ORDER BY COALESCE(e.date, '') DESC, e.id DESC",
    )?;
    let rows = st.query_map([templates], |r| {
        Ok(EventRow { id: r.get(0)?, name: r.get(1)?, date: r.get(2)?, items: r.get(3)?, bg: bg_from_row(r)?, theme_id: r.get("theme_id")?, template: r.get("template")?, notes: r.get("notes")?, display: parse_item_display(r.get::<_, Option<String>>("display")?.as_deref()) })
    })?;
    rows.collect()
}

/// The date is the day the event was created (local time); it only orders the list, newest first.
pub fn create_event(conn: &Connection, input: EventInput) -> Result<i64, String> {
    let name = clean_event(input)?;
    conn.execute("INSERT INTO events (name, date) VALUES (?1, date('now', 'localtime'))", params![name]).map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// The columns of an item that are copied with it (everything except its own id and the event it belongs to).
const ITEM_COLUMNS: &str = "position, kind, title, song_id, lang, translations, book, chapter, verse_start, verse_end, body,
    timer_mode, duration_secs, target_time, clock_format, show_seconds, bg_mode, bg_color, bg_media, bg_dim, bg_fit,
    transition, theme_id, media_id, autoplay, repeat, media_fit, design_id, display";

/// A copy of an event with all its items, background, theme and transitions: a duplicate, or (when `as_template`)
/// a template to start new events from. Copying a template with `as_template` false starts an event from it.
pub fn copy_event(conn: &Connection, id: i64, name: &str, as_template: bool) -> Result<i64, String> {
    let name = clean_event(EventInput { name: name.to_string() })?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let n = tx
        .execute(
            "INSERT INTO events (name, date, bg_mode, bg_color, bg_media, bg_dim, bg_fit, theme_id, template, notes, display)
             SELECT ?1, date('now', 'localtime'), bg_mode, bg_color, bg_media, bg_dim, bg_fit, theme_id, ?2, notes, display FROM events WHERE id=?3",
            params![name, as_template, id],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("Event not found".into());
    }
    let copy = tx.last_insert_rowid();
    tx.execute(&format!("INSERT INTO event_items (event_id, {ITEM_COLUMNS}) SELECT ?1, {ITEM_COLUMNS} FROM event_items WHERE event_id=?2"), params![copy, id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(copy)
}

const MAX_NOTES: usize = 5000;

/// The operator's note on an event (empty clears it).
pub fn set_event_notes(conn: &Connection, id: i64, notes: &str) -> Result<(), String> {
    let notes = nfc(notes.trim_end());
    if notes.chars().count() > MAX_NOTES {
        return Err(format!("A note can have at most {MAX_NOTES} characters."));
    }
    let n = conn.execute("UPDATE events SET notes=?1 WHERE id=?2", params![notes, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("Event not found".into()) } else { Ok(()) }
}

pub fn update_event(conn: &Connection, id: i64, input: EventInput) -> Result<(), String> {
    let name = clean_event(input)?;
    let n = conn.execute("UPDATE events SET name=?1 WHERE id=?2", params![name, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("Event not found".into()) } else { Ok(()) }
}

pub fn delete_event(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM events WHERE id=?", [id])?;
    Ok(())
}

/// What the UI sends when adding or editing an item.
#[derive(Deserialize, Debug, Default)]
pub struct ItemInput {
    pub kind: String,
    pub title: Option<String>,
    pub song_id: Option<i64>,
    pub translations: Option<Vec<String>>,
    pub book: Option<String>,
    pub chapter: Option<i64>,
    pub verse_start: Option<i64>,
    pub verse_end: Option<i64>,
    pub body: Option<String>,
    /// Language of a text slide (ISO code).
    pub lang: Option<String>,
    /// Timer: "down" (set time), "until" (a clock time) or "up" (stopwatch).
    pub timer_mode: Option<String>,
    pub duration_secs: Option<i64>,
    /// "HH:MM", 24-hour, for "until" timers.
    pub target_time: Option<String>,
    /// Clock: "24h" or "12h".
    pub clock_format: Option<String>,
    pub show_seconds: Option<bool>,
    /// Image, video and audio items: the library file.
    pub media_id: Option<i64>,
    /// Video items: start playing as soon as the item goes live (default yes).
    pub autoplay: Option<bool>,
    /// Audio and video items: start again when they end (default no).
    pub repeat: Option<bool>,
    /// Image and video items: "fit" (all of it shows), "fill" (covers the screen, cropped) or "stretch" (default fit).
    pub media_fit: Option<String>,
    /// Designed-slide items: the design.
    pub design_id: Option<i64>,
}

fn valid_time(t: &str) -> bool {
    let b = t.as_bytes();
    b.len() == 5
        && b[2] == b':'
        && t[..2].parse::<u32>().is_ok_and(|h| h < 24)
        && t[3..].parse::<u32>().is_ok_and(|m| m < 60)
}

/// A video source (a camera or capture card) as saved: `{ "id": <device id>, "label": <its name> }`.
fn clean_source(raw: &str) -> Result<String, String> {
    let source: serde_json::Value = serde_json::from_str(raw).map_err(|_| "Choose a video source.")?;
    let text = |k: &str, max: usize| source.get(k).and_then(|v| v.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s.chars().count() <= max);
    let (id, label) = (text("id", 512).ok_or("Choose a video source.")?, text("label", 200).unwrap_or_else(|| "Video source".into()));
    Ok(serde_json::json!({ "id": id, "label": nfc(&label) }).to_string())
}

/// The files of a picture, video or audio item. An item made before items could hold several has only `media_id`; one
/// that holds several keeps them in `body` as `{"files":[{"id":3,"fit":"fill"},{"id":8}]}` (and `media_id` is the first).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct FileRef {
    pub id: i64,
    /// How this picture or video fills the screen when it differs from the item's `media_fit`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<String>,
}

const MAX_FILES: usize = 500;

#[derive(Serialize, Deserialize, Default)]
struct Files {
    files: Vec<FileRef>,
}

/// The files of a media item: the list in `body`, else the one in `media_id`.
pub fn item_files(body: Option<&str>, media_id: Option<i64>) -> Vec<FileRef> {
    if let Some(list) = body.and_then(|b| serde_json::from_str::<Files>(b).ok()).filter(|f| !f.files.is_empty()) {
        return list.files;
    }
    media_id.map(|id| vec![FileRef { id, fit: None }]).unwrap_or_default()
}

/// Checks and normalizes the list of files in `body` (none means the single file in `media_id`).
fn clean_files(i: &mut ItemInput, word: &str) -> Result<(), String> {
    let Some(raw) = i.body.take().filter(|b| !b.trim().is_empty()) else { return Ok(()) };
    let list: Files = serde_json::from_str(&raw).map_err(|_| format!("Choose {word}."))?;
    if list.files.is_empty() {
        return Err(format!("Choose {word}."));
    }
    if list.files.len() > MAX_FILES {
        return Err(format!("An item can hold up to {MAX_FILES} files."));
    }
    if list.files.iter().any(|f| f.fit.as_deref().is_some_and(|fit| !matches!(fit, "fit" | "fill" | "stretch"))) {
        return Err("Choose fit, fill or stretch.".into());
    }
    i.media_id = Some(list.files[0].id);
    i.body = Some(serde_json::to_string(&list).map_err(|e| e.to_string())?);
    Ok(())
}

/// What a section can do besides group items. Stored in the section's `body`: a bare color name (a section that only has
/// a color, as made before this) or this as JSON. With `auto` on, the section has a Play button that plays its items one
/// after another: videos and audio to their end, everything else for `seconds`. `end` is what happens after the last one:
/// "stop", "loop" (start again) or "random" (again, in a new random order). A custom background change (`bgfx`) is used
/// while one of its items is on the screen.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct SectionSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub auto: bool,
    #[serde(default = "default_seconds")]
    pub seconds: i64,
    #[serde(default = "default_end")]
    pub end: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bgfx: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bgfx_ms: Option<i64>,
}

fn is_false(b: &bool) -> bool {
    !*b
}
fn default_seconds() -> i64 {
    8
}
fn default_end() -> String {
    "stop".into()
}

impl Default for SectionSettings {
    fn default() -> Self {
        SectionSettings { color: None, auto: false, seconds: default_seconds(), end: default_end(), bgfx: None, bgfx_ms: None }
    }
}

/// The settings in a section's `body` (a bare color name, or JSON). Anything unreadable is a plain section.
pub fn section_settings(body: Option<&str>) -> SectionSettings {
    let Some(text) = body.map(str::trim).filter(|b| !b.is_empty()) else { return SectionSettings::default() };
    if text.starts_with('{') {
        serde_json::from_str(text).unwrap_or_default()
    } else {
        SectionSettings { color: Some(text.to_string()), ..Default::default() }
    }
}

/// The checked settings as stored: a bare color name when that is all there is (so older versions of the app still read it).
fn clean_section(body: Option<&str>) -> Result<Option<String>, String> {
    let mut s = section_settings(body);
    s.color = s.color.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
    if s.color.as_deref().is_some_and(|c| !SECTION_COLORS.contains(&c)) {
        return Err("Choose one of the section colors.".into());
    }
    if !(1..=3600).contains(&s.seconds) {
        return Err("Show each slide for 1 to 3600 seconds.".into());
    }
    if !matches!(s.end.as_str(), "stop" | "loop" | "random") {
        return Err("Choose what happens at the end: stop, loop or random.".into());
    }
    s.bgfx = s.bgfx.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    if s.bgfx.as_deref().is_some_and(|n| n.len() > 32 || !n.chars().all(|c| c.is_ascii_alphanumeric())) {
        return Err("Choose a background change from the list.".into());
    }
    if s.bgfx_ms.is_some_and(|ms| !(0..=5000).contains(&ms)) {
        return Err("The background change can last 0 to 5000 milliseconds.".into());
    }
    if s.bgfx.is_none() {
        s.bgfx_ms = None;
    }
    let plain = !s.auto && s.bgfx.is_none() && s.seconds == default_seconds() && s.end == "stop";
    if plain {
        return Ok(s.color);
    }
    serde_json::to_string(&s).map(Some).map_err(|e| e.to_string())
}

/// Display settings that one item can have of its own, using the names of the app's display settings. A missing one follows
/// the setting for every item. Stored in the item as JSON.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemDisplay {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translit_bible: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_numbers: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_repeats: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_lines: Option<i64>,
}

impl ItemDisplay {
    fn is_empty(&self) -> bool {
        *self == ItemDisplay::default()
    }
}

fn parse_item_display(raw: Option<&str>) -> Option<ItemDisplay> {
    raw.and_then(|r| serde_json::from_str::<ItemDisplay>(r).ok()).filter(|d| !d.is_empty())
}

/// Checks display settings and gives the text to store (none when every one is missing).
fn display_text(display: Option<ItemDisplay>) -> Result<Option<String>, String> {
    let one_of = |v: &Option<String>, allowed: &[&str], what: &str| match v {
        Some(x) if !allowed.contains(&x.as_str()) => Err(format!("Choose a valid {what}.")),
        _ => Ok(()),
    };
    let d = display.unwrap_or_default();
    one_of(&d.translit, &["off", "both", "only"], "transliteration")?;
    one_of(&d.translit_bible, &["off", "both", "only"], "transliteration")?;
    one_of(&d.show_version, &["show", "hide"], "choice")?;
    one_of(&d.hide_numbers, &["show", "hide"], "choice")?;
    one_of(&d.hide_repeats, &["show", "hide"], "choice")?;
    if d.max_lines.is_some_and(|n| !(0..=20).contains(&n)) {
        return Err("Lines per slide can be 0 to 20.".into());
    }
    if d.is_empty() { Ok(None) } else { serde_json::to_string(&d).map(Some).map_err(|e| e.to_string()) }
}

/// Gives an item its own display settings (none, or all missing, makes it follow the event's again).
pub fn set_item_display(conn: &Connection, id: i64, display: Option<ItemDisplay>) -> Result<(), String> {
    let text = display_text(display)?;
    let n = conn.execute("UPDATE event_items SET display=?1 WHERE id=?2", params![text, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("Not found".into()) } else { Ok(()) }
}

/// Gives an event its own display settings, which its items follow unless they have their own.
pub fn set_event_display(conn: &Connection, id: i64, display: Option<ItemDisplay>) -> Result<(), String> {
    let text = display_text(display)?;
    let n = conn.execute("UPDATE events SET display=?1 WHERE id=?2", params![text, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("Event not found".into()) } else { Ok(()) }
}

/// The colors a section can have.
const SECTION_COLORS: [&str; 7] = ["blue", "orange", "purple", "green", "pink", "teal", "gray"];

fn clean_item(mut i: ItemInput) -> Result<ItemInput, String> {
    i.title = i.title.map(|t| nfc(t.trim())).filter(|t| !t.is_empty());
    match i.kind.as_str() {
        "song" => {
            i.song_id.ok_or("Choose a song.")?;
        }
        "bible" => {
            let t = i.translations.as_ref().filter(|t| !t.is_empty() && t.len() <= 3).ok_or("Choose one to three Bible versions.")?;
            if t.iter().any(|v| v.contains(',') || v.trim().is_empty()) {
                return Err("Invalid Bible version.".into());
            }
            i.book.as_deref().filter(|b| !b.is_empty()).ok_or("Choose a book.")?;
            if i.chapter.filter(|c| *c >= 1).is_none() {
                return Err("Choose a chapter.".into());
            }
            match (i.verse_start, i.verse_end) {
                (None, Some(_)) => return Err("Give the first verse too.".into()),
                (Some(s), _) if s < 1 => return Err("Verse numbers start at 1.".into()),
                (Some(s), Some(e)) if e < s => return Err("The last verse comes before the first.".into()),
                _ => {}
            }
        }
        "slide" => {
            let body = nfc(i.body.as_deref().unwrap_or("").replace("\r\n", "\n").trim());
            if body.is_empty() {
                return Err("Type the text for the slide.".into());
            }
            i.body = Some(body);
            let lang = i.lang.as_deref().unwrap_or("en").trim().to_ascii_lowercase();
            if !(2..=8).contains(&lang.len()) || !lang.chars().all(|c| c.is_ascii_alphabetic() || c == '-') {
                return Err("Choose a language.".into());
            }
            i.lang = Some(lang);
        }
        "clock" => {
            let format = i.clock_format.as_deref().unwrap_or("24h");
            if format != "24h" && format != "12h" {
                return Err("Choose 12-hour or 24-hour time.".into());
            }
            i.clock_format = Some(format.to_string());
            i.show_seconds = Some(i.show_seconds.unwrap_or(false));
        }
        "timer" => match i.timer_mode.as_deref() {
            Some("down") => {
                if !i.duration_secs.is_some_and(|d| (1..=86_400).contains(&d)) {
                    return Err("Set a time between 1 second and 24 hours.".into());
                }
            }
            Some("until") => {
                if !i.target_time.as_deref().is_some_and(valid_time) {
                    return Err("Enter the time as HH:MM, for example 10:30.".into());
                }
            }
            Some("up") => {}
            _ => return Err("Choose a timer type.".into()),
        },
        "image" | "video" | "audio" => {
            let word = match i.kind.as_str() { "image" => "one or more images", "video" => "one or more videos", _ => "one or more audio files" };
            clean_files(&mut i, word)?;
            i.media_id.ok_or_else(|| format!("Choose {} from the library.", if i.kind == "image" { "an image" } else if i.kind == "video" { "a video" } else { "an audio file" }))?;
            if i.media_fit.as_deref().is_some_and(|f| !matches!(f, "fit" | "fill" | "stretch")) {
                return Err("Choose fit, fill or stretch.".into());
            }
        }
        "design" => {
            i.design_id.ok_or("Choose a slide.")?;
        }
        "camera" => i.body = Some(clean_source(i.body.as_deref().unwrap_or(""))?),
        "section" => {
            // A header that groups the items below it: just a name.
            let title = i.title.as_deref().ok_or("Name the section.")?;
            if title.chars().count() > 100 {
                return Err("A section name can have at most 100 characters.".into());
            }
            // Its color is one of a few names (the page draws each in the theme's own shade); none is the plain look. It can
            // also play its items by itself (see SectionSettings).
            i.body = clean_section(i.body.as_deref())?;
        }
        _ => return Err("Unknown item type.".into()),
    }
    Ok(i)
}

/// A media item must point at library files of the same kind.
fn check_media(conn: &Connection, i: &ItemInput) -> Result<(), String> {
    if !matches!(i.kind.as_str(), "image" | "video" | "audio") {
        return Ok(());
    }
    for f in item_files(i.body.as_deref(), i.media_id) {
        let kind: Option<String> = conn.query_row("SELECT kind FROM media WHERE id=?", [f.id], |r| r.get(0)).ok();
        if kind.as_deref() != Some(i.kind.as_str()) {
            return Err("That file is not in the library any more.".into());
        }
    }
    Ok(())
}

/// A designed-slide item must point at a design that exists.
fn check_design(conn: &Connection, i: &ItemInput) -> Result<(), String> {
    match i.design_id.filter(|_| i.kind == "design") {
        Some(d) if !crate::designs::exists(conn, d) => Err("That slide is not in the library any more.".into()),
        _ => Ok(()),
    }
}

/// The values of an item as named SQL parameters, so adding and editing cannot get a column and its value out of step.
macro_rules! item_params {
    ($i:expr) => {
        rusqlite::named_params! {
            ":kind": $i.kind, ":title": $i.title, ":song_id": $i.song_id, ":translations": $i.translations.as_ref().map(|t| t.join(",")),
            ":book": $i.book, ":chapter": $i.chapter, ":verse_start": $i.verse_start, ":verse_end": $i.verse_end, ":body": $i.body,
            ":lang": $i.lang, ":timer_mode": $i.timer_mode, ":duration_secs": $i.duration_secs, ":target_time": $i.target_time,
            ":clock_format": $i.clock_format, ":show_seconds": $i.show_seconds, ":media_id": $i.media_id, ":autoplay": $i.autoplay,
            ":repeat": $i.repeat, ":media_fit": $i.media_fit, ":design_id": $i.design_id,
        }
    };
}

pub fn add_item(conn: &Connection, event_id: i64, input: ItemInput) -> Result<i64, String> {
    let i = clean_item(input)?;
    check_media(conn, &i)?;
    check_design(conn, &i)?;
    let position: i64 = conn
        .query_row("SELECT COALESCE(MAX(position) + 1, 0) FROM event_items WHERE event_id=?", [event_id], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO event_items (event_id, position, kind, title, song_id, translations, book, chapter, verse_start, verse_end, body, lang,
                                  timer_mode, duration_secs, target_time, clock_format, show_seconds, media_id, autoplay, repeat, media_fit, design_id)
         VALUES (:event_id, :position, :kind, :title, :song_id, :translations, :book, :chapter, :verse_start, :verse_end, :body, :lang,
                 :timer_mode, :duration_secs, :target_time, :clock_format, :show_seconds, :media_id, :autoplay, :repeat, :media_fit, :design_id)",
        [&[(":event_id", &event_id as &dyn rusqlite::ToSql), (":position", &position)][..], item_params!(i)].concat().as_slice(),
    )
    .map_err(|e| e.to_string())?;
    let id = conn.last_insert_rowid();
    for f in item_files(i.body.as_deref(), i.media_id) {
        let _ = crate::media::touch(conn, f.id); // recently used files come first in the pickers
    }
    Ok(id)
}

pub fn update_item(conn: &Connection, id: i64, input: ItemInput) -> Result<(), String> {
    let i = clean_item(input)?;
    check_media(conn, &i)?;
    check_design(conn, &i)?;
    let n = conn
        .execute(
            "UPDATE event_items SET kind=:kind, title=:title, song_id=:song_id, translations=:translations, book=:book, chapter=:chapter,
                    verse_start=:verse_start, verse_end=:verse_end, body=:body, lang=:lang, timer_mode=:timer_mode, duration_secs=:duration_secs,
                    target_time=:target_time, clock_format=:clock_format, show_seconds=:show_seconds, media_id=:media_id, autoplay=:autoplay,
                    repeat=:repeat, media_fit=:media_fit, design_id=:design_id WHERE id=:id",
            [&[(":id", &id as &dyn rusqlite::ToSql)][..], item_params!(i)].concat().as_slice(),
        )
        .map_err(|e| e.to_string())?;
    if n == 0 { Err("Item not found".into()) } else { Ok(()) }
}

/// For a song library that is about to be replaced by `kept`: every song item whose song will not be in it becomes a
/// plain slide holding the song's lyrics, so the run sheet still works and a song added later cannot take over the old
/// id. An item whose song was already deleted loses its id for the same reason. Returns how many items were changed.
pub fn songs_to_slides(events: &Connection, songs: &Connection, kept: &Connection) -> rusqlite::Result<usize> {
    let items: Vec<(i64, i64)> = {
        let mut st = events.prepare("SELECT id, song_id FROM event_items WHERE kind='song' AND song_id IS NOT NULL")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<Result<_, _>>()?
    };
    let mut changed = 0;
    for (item, song_id) in items {
        if kept.query_row("SELECT 1 FROM songs WHERE id=?", [song_id], |_| Ok(())).optional()?.is_some() {
            continue;
        }
        let song: Option<(String, String, String)> = songs
            .query_row("SELECT title, lang, body FROM songs WHERE id=?", [song_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?;
        match song {
            Some((title, lang, body)) => events.execute(
                "UPDATE event_items SET kind='slide', title=?, lang=?, body=?, song_id=NULL WHERE id=?",
                params![title, lang, body, item],
            )?,
            None => events.execute("UPDATE event_items SET song_id=NULL WHERE id=?", [item])?,
        };
        changed += 1;
    }
    Ok(changed)
}

pub fn remove_item(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    let found: Option<(i64, i64)> = tx
        .query_row("SELECT event_id, position FROM event_items WHERE id=?", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok();
    if let Some((event_id, position)) = found {
        tx.execute("DELETE FROM event_items WHERE id=?", [id])?;
        tx.execute("UPDATE event_items SET position = position - 1 WHERE event_id=?1 AND position > ?2", params![event_id, position])?;
    }
    tx.commit()
}

/// Moves an item one step up (-1) or down (+1) in its event. Does nothing at the ends.
pub fn move_item(conn: &Connection, id: i64, delta: i64) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    let (event_id, position): (i64, i64) =
        tx.query_row("SELECT event_id, position FROM event_items WHERE id=?", [id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let target = position + delta.signum();
    let other: Option<i64> = tx
        .query_row("SELECT id FROM event_items WHERE event_id=?1 AND position=?2", params![event_id, target], |r| r.get(0))
        .ok();
    if let Some(other) = other {
        tx.execute("UPDATE event_items SET position=?1 WHERE id=?2", params![target, id])?;
        tx.execute("UPDATE event_items SET position=?1 WHERE id=?2", params![position, other])?;
    }
    tx.commit()
}

/// Moves `count` items that follow each other, starting with `id` (a section header and the items under it), so that
/// the first of them lands at `index` among the items that stay. A place past the end means the end.
pub fn move_items_to(conn: &Connection, id: i64, count: i64, index: i64) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    let event_id: i64 = tx.query_row("SELECT event_id FROM event_items WHERE id=?", [id], |r| r.get(0))?;
    let mut ids: Vec<i64> = {
        let mut q = tx.prepare("SELECT id FROM event_items WHERE event_id=? ORDER BY position")?;
        let rows = q.query_map([event_id], |r| r.get(0))?;
        rows.collect::<Result<_, _>>()?
    };
    let start = ids.iter().position(|x| *x == id).unwrap_or(0);
    let end = (start + count.max(1) as usize).min(ids.len());
    let block: Vec<i64> = ids.drain(start..end).collect();
    let at = (index.max(0) as usize).min(ids.len());
    ids.splice(at..at, block);
    for (position, item) in ids.iter().enumerate() {
        tx.execute("UPDATE event_items SET position=?1 WHERE id=?2", params![position as i64, item])?;
    }
    tx.commit()
}

/// An item as the run sheet shows it. Titles are looked up live, so renaming a song updates the event.
#[derive(Serialize, Debug)]
pub struct ItemView {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    /// The song this item points to no longer exists.
    pub missing: bool,
    pub song_id: Option<i64>,
    pub translations: Vec<String>,
    pub book: Option<String>,
    pub chapter: Option<i64>,
    pub verse_start: Option<i64>,
    pub verse_end: Option<i64>,
    pub body: Option<String>,
    pub custom_title: Option<String>,
    /// Song or text-slide language, for correct fonts and line spacing.
    pub lang: Option<String>,
    pub timer_mode: Option<String>,
    pub duration_secs: Option<i64>,
    pub target_time: Option<String>,
    pub clock_format: Option<String>,
    pub show_seconds: bool,
    /// Image, video and audio items: the library file (`missing` when it was deleted).
    pub media_id: Option<i64>,
    /// Video items start playing when they go live (the default) or wait for Play.
    pub autoplay: bool,
    /// Audio and video items start again when they end.
    pub repeat: bool,
    /// Image and video items: "fit", "fill" or "stretch".
    pub media_fit: String,
    /// Designed-slide items: the design (`missing` when it was deleted).
    pub design_id: Option<i64>,
    pub bg: Bg,
    /// The background that applies here (None: the app's default).
    pub eff: Option<EffBg>,
    /// This item's own transition between slides (None: the default from the display settings).
    pub transition: Option<String>,
    /// The theme chosen for this item, and the one that applies (the item's, else the event's; None: the default).
    pub theme_id: Option<i64>,
    pub theme_eff: Option<i64>,
    /// A section's settings (its color, whether it plays its items by itself and how, its own background change).
    pub section: Option<SectionSettings>,
    /// The item's own display settings, when it has any.
    pub display: Option<ItemDisplay>,
}

/// 300 -> "5:00", 3725 -> "1:02:05".
pub fn format_duration(secs: i64) -> String {
    let (h, m, s) = (secs / 3600, secs % 3600 / 60, secs % 60);
    if h > 0 { format!("{h}:{m:02}:{s:02}") } else { format!("{m}:{s:02}") }
}

/// "John 3:16", "John 3:16–18" or "John 3".
pub fn passage_label(book_name: &str, chapter: i64, start: Option<i64>, end: Option<i64>) -> String {
    match (start, end) {
        (Some(s), Some(e)) if e != s => format!("{book_name} {chapter}:{s}–{e}"),
        (Some(s), _) => format!("{book_name} {chapter}:{s}"),
        _ => format!("{book_name} {chapter}"),
    }
}

/// `book_name(translation, usfm)` supplies display names for Bible items.
pub fn list_items(
    conn: &Connection,
    songs: &Connection,
    book_name: &dyn Fn(&str, &str) -> Option<String>,
    event_id: i64,
) -> rusqlite::Result<Vec<ItemView>> {
    let event_bg = conn
        .query_row(
            "SELECT bg_mode, bg_color, bg_media, bg_dim, bg_fit FROM events WHERE id=?",
            [event_id],
            bg_from_row,
        )
        .unwrap_or_default();
    let event_theme: Option<i64> = conn.query_row("SELECT theme_id FROM events WHERE id=?", [event_id], |r| r.get(0)).unwrap_or(None);
    let mut section_theme: Option<i64> = None; // the theme of the section the items below belong to
    // Backgrounds are inherited down the run sheet: an item without its own uses the nearest one above.
    let mut current: Option<EffBg> = (event_bg.mode != "inherit")
        .then_some(EffBg { mode: event_bg.mode, color: event_bg.color, media_id: event_bg.media_id, dim: event_bg.dim, fit: event_bg.fit, from: None });

    let mut st = conn.prepare(
        "SELECT id, kind, title, song_id, translations, book, chapter, verse_start, verse_end, body, lang,
                timer_mode, duration_secs, target_time, clock_format, show_seconds, media_id, autoplay, repeat, media_fit, design_id,
                bg_mode, bg_color, bg_media, bg_dim, bg_fit, transition, theme_id, display
         FROM event_items WHERE event_id=? ORDER BY position",
    )?;
    let mut rows = st.query([event_id])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let id: i64 = r.get("id")?;
        let kind: String = r.get("kind")?;
        let custom_title: Option<String> = r.get("title")?;
        let song_id: Option<i64> = r.get("song_id")?;
        let translations: Vec<String> =
            r.get::<_, Option<String>>("translations")?.map(|t| t.split(',').map(String::from).collect()).unwrap_or_default();
        let (book, chapter): (Option<String>, Option<i64>) = (r.get("book")?, r.get("chapter")?);
        let (vs, ve): (Option<i64>, Option<i64>) = (r.get("verse_start")?, r.get("verse_end")?);
        let body: Option<String> = r.get("body")?;
        let mut lang: Option<String> = r.get("lang")?;
        let (timer_mode, duration_secs): (Option<String>, Option<i64>) = (r.get("timer_mode")?, r.get("duration_secs")?);
        let (target_time, clock_format): (Option<String>, Option<String>) = (r.get("target_time")?, r.get("clock_format")?);
        let show_seconds: Option<bool> = r.get("show_seconds")?;
        let media_id: Option<i64> = r.get("media_id")?;
        let autoplay: bool = r.get::<_, Option<bool>>("autoplay")?.unwrap_or(true);
        let repeat: bool = r.get::<_, Option<bool>>("repeat")?.unwrap_or(false);
        let design_id: Option<i64> = r.get("design_id")?;
        let media_fit: String = r.get::<_, Option<String>>("media_fit")?.unwrap_or_else(|| "fit".into());
        let bg = bg_from_row(r)?;
        let transition: Option<String> = r.get("transition")?;
        let theme_id: Option<i64> = r.get("theme_id")?;
        if kind == "section" {
            section_theme = theme_id; // a section's theme covers the items under it, up to the next section
        }
        if bg.mode != "inherit" {
            current = Some(EffBg { mode: bg.mode.clone(), color: bg.color.clone(), media_id: bg.media_id, dim: bg.dim, fit: bg.fit.clone(), from: Some(id) });
        }

        let (title, subtitle, missing) = match kind.as_str() {
            "song" => match song_id.and_then(|sid| songs.query_row("SELECT title, lang FROM songs WHERE id=?", [sid], |q| Ok((q.get::<_, String>(0)?, q.get::<_, String>(1)?))).ok()) {
                Some((t, l)) => {
                    let sub = format!("Song · {l}");
                    lang = Some(l);
                    (t, sub, false)
                }
                None => ("(song was deleted)".to_string(), "Song".to_string(), true),
            },
            "bible" => {
                let usfm = book.clone().unwrap_or_default();
                let name = translations.first().and_then(|t| book_name(t, &usfm)).unwrap_or(usfm);
                let abbr = translations.iter().map(|t| t.to_uppercase()).collect::<Vec<_>>().join(" + ");
                (passage_label(&name, chapter.unwrap_or(1), vs, ve), format!("Bible · {abbr}"), false)
            }
            "clock" => {
                let fmt = clock_format.clone().unwrap_or_else(|| "24h".into());
                (custom_title.clone().unwrap_or_else(|| "Clock".into()), format!("Clock · {fmt}"), false)
            }
            "timer" => {
                let what = match timer_mode.as_deref() {
                    Some("down") => format!("Countdown {}", format_duration(duration_secs.unwrap_or(0))),
                    Some("until") => format!("Countdown to {}", target_time.clone().unwrap_or_default()),
                    _ => "Stopwatch".to_string(),
                };
                (custom_title.clone().unwrap_or_else(|| what.clone()), format!("Timer · {what}"), false)
            }
            "section" => (custom_title.clone().unwrap_or_default(), "Section".to_string(), false),
            "camera" => {
                let source = body.as_deref().and_then(|b| serde_json::from_str::<serde_json::Value>(b).ok());
                let label = source.as_ref().and_then(|s| s.get("label")).and_then(|l| l.as_str()).unwrap_or("Video source").to_string();
                (custom_title.clone().unwrap_or(label), "Live video".to_string(), false)
            }
            "design" => match design_id.and_then(|d| conn.query_row("SELECT name FROM designs WHERE id=?", [d], |q| q.get::<_, String>(0)).ok()) {
                Some(name) => (custom_title.clone().unwrap_or(name), "Designed slide".to_string(), false),
                None => ("(slide was deleted)".to_string(), "Designed slide".to_string(), true),
            },
            "image" | "video" | "audio" => {
                let label = match kind.as_str() { "image" => "Image", "video" => "Video", _ => "Audio" };
                let files = item_files(body.as_deref(), media_id);
                let found: Vec<(String, bool)> = files
                    .iter()
                    .filter_map(|f| conn.query_row("SELECT name, missing FROM media WHERE id=?", [f.id], |q| Ok((q.get::<_, String>(0)?, q.get::<_, i64>(1)? != 0))).ok())
                    .collect();
                match found.first() {
                    Some((name, _)) => {
                        let gone = found.iter().all(|(_, gone)| *gone);
                        let sub = if files.len() > 1 {
                            let many = match kind.as_str() { "image" => "pictures", "video" => "videos", _ => "audio files" };
                            format!("{label} · {} {many}", files.len())
                        } else {
                            label.to_string()
                        };
                        (custom_title.clone().unwrap_or_else(|| name.clone()), sub, gone)
                    }
                    None => (format!("({} was deleted)", label.to_lowercase()), label.to_string(), true),
                }
            }
            _ => {
                let first = body.as_deref().and_then(|b| b.lines().next()).unwrap_or("").to_string();
                (custom_title.clone().unwrap_or(first), "Text slide".to_string(), false)
            }
        };
        let section = (kind == "section").then(|| section_settings(body.as_deref()));
        let display = parse_item_display(r.get::<_, Option<String>>("display")?.as_deref());
        out.push(ItemView {
            id, kind, title, subtitle, missing, song_id, translations, book, chapter, verse_start: vs, verse_end: ve, body,
            custom_title, lang, timer_mode, duration_secs, target_time, clock_format,
            show_seconds: show_seconds.unwrap_or(false), media_id, autoplay, repeat, media_fit, design_id, bg, eff: current.clone(), transition, theme_id, theme_eff: theme_id.or(section_theme).or(event_theme),
            section,
            display,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        open(&c).unwrap();
        c
    }

    #[test]
    fn the_starting_themes_are_updated_once_for_each_version() {
        let boxed = |c: &Connection| c.query_row("SELECT json FROM themes WHERE name='Boxed'", [], |r| r.get::<_, String>(0)).unwrap();
        let c = db(); // a new computer: it has the latest themes and is only marked
        let latest = boxed(&c);
        let version: i64 = c.query_row("SELECT version FROM upgrades WHERE area='themes'", [], |r| r.get(0)).unwrap();
        assert_eq!(version, crate::themes::VERSION);
        // A change the user makes is kept when the app starts again.
        c.execute("UPDATE themes SET json='{}' WHERE name='Boxed'", []).unwrap();
        open(&c).unwrap();
        assert_eq!(boxed(&c), "{}");
        // A computer from before the upgrades table has the old themes: they are replaced once.
        c.execute("DROP TABLE upgrades", []).unwrap();
        open(&c).unwrap();
        assert_eq!(boxed(&c), latest);
        assert!(take_upgraded().iter().any(|a| a == "themes"), "the window can tell the user");
        c.execute("UPDATE themes SET json='{}' WHERE name='Boxed'", []).unwrap();
        open(&c).unwrap();
        assert_eq!(boxed(&c), "{}", "and not again");
    }

    fn songs_db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT, lang TEXT); INSERT INTO songs VALUES (1, 'ദൈവം സ്നേഹം', 'ml');").unwrap();
        c
    }

    fn event(c: &Connection, name: &str) -> i64 {
        create_event(c, EventInput { name: name.into() }).unwrap()
    }

    fn slide(text: &str) -> ItemInput {
        ItemInput { kind: "slide".into(), body: Some(text.into()), ..Default::default() }
    }

    fn titles(c: &Connection, ev: i64) -> Vec<String> {
        let names = |_: &str, usfm: &str| Some(if usfm == "JHN" { "John".to_string() } else { usfm.to_string() });
        list_items(c, &songs_db(), &names, ev).unwrap().into_iter().map(|i| i.title).collect()
    }

    #[test]
    fn events_are_validated_and_listed_newest_first() {
        let c = db();
        assert_eq!(create_event(&c, EventInput { name: "  ".into() }).unwrap_err(), "Give the event a name.");
        let a = event(&c, "2026-10-11");
        let b = event(&c, "Youth night");
        let order: Vec<i64> = list_events(&c, false).unwrap().iter().map(|e| e.id).collect();
        assert_eq!(order, vec![b, a]); // same creation day: the newer one first
        assert!(list_events(&c, false).unwrap().iter().all(|e| e.date.is_some()));
        update_event(&c, a, EventInput { name: " Morning service ".into() }).unwrap();
        assert_eq!(list_events(&c, false).unwrap().iter().find(|e| e.id == a).unwrap().name, "Morning service");
        assert_eq!(update_event(&c, 999, EventInput { name: "x".into() }).unwrap_err(), "Event not found");
    }

    #[test]
    fn an_event_note_is_saved_copied_and_limited() {
        let c = db();
        let ev = event(&c, "Sunday");
        let notes = |id: i64| list_events(&c, false).unwrap().into_iter().find(|e| e.id == id).unwrap().notes;
        assert_eq!(notes(ev), "");
        set_event_notes(&c, ev, "Choir joins after song 2 \n\n").unwrap();
        assert_eq!(notes(ev), "Choir joins after song 2");
        let copy = copy_event(&c, ev, "Next Sunday", false).unwrap();
        assert_eq!(notes(copy), "Choir joins after song 2");
        set_event_notes(&c, ev, "").unwrap();
        assert_eq!(notes(ev), "");
        assert!(set_event_notes(&c, ev, &"x".repeat(MAX_NOTES + 1)).is_err());
        assert_eq!(set_event_notes(&c, 999, "x").unwrap_err(), "Event not found");
    }

    #[test]
    fn items_keep_order_move_and_renumber_on_remove() {
        let c = db();
        let ev = event(&c, "E");
        let ids: Vec<i64> = ["one", "two", "three"].iter().map(|t| add_item(&c, ev, slide(t)).unwrap()).collect();
        assert_eq!(titles(&c, ev), vec!["one", "two", "three"]);
        move_item(&c, ids[2], -1).unwrap();
        assert_eq!(titles(&c, ev), vec!["one", "three", "two"]);
        move_item(&c, ids[0], -1).unwrap(); // already first: no-op
        move_item(&c, ids[1], 1).unwrap(); // already last: no-op
        assert_eq!(titles(&c, ev), vec!["one", "three", "two"]);
        remove_item(&c, ids[0]).unwrap();
        assert_eq!(titles(&c, ev), vec!["three", "two"]);
        let again = add_item(&c, ev, slide("four")).unwrap();
        assert_eq!(titles(&c, ev), vec!["three", "two", "four"]);
        move_item(&c, again, -1).unwrap();
        assert_eq!(titles(&c, ev), vec!["three", "four", "two"]);
        assert_eq!(list_events(&c, false).unwrap()[0].items, 3);
    }

    #[test]
    fn an_item_can_be_moved_to_any_place() {
        let c = db();
        let ev = event(&c, "E");
        let ids: Vec<i64> = ["a", "b", "c", "d"].iter().map(|t| add_item(&c, ev, slide(t)).unwrap()).collect();
        move_items_to(&c, ids[0], 1, 2).unwrap();
        assert_eq!(titles(&c, ev), vec!["b", "c", "a", "d"]);
        move_items_to(&c, ids[3], 1, 0).unwrap();
        assert_eq!(titles(&c, ev), vec!["d", "b", "c", "a"]);
        move_items_to(&c, ids[3], 1, 99).unwrap(); // past the end: last
        assert_eq!(titles(&c, ev), vec!["b", "c", "a", "d"]);
        move_items_to(&c, ids[1], 1, 0).unwrap(); // where it already is: nothing changes
        assert_eq!(titles(&c, ev), vec!["b", "c", "a", "d"]);
    }

    fn section(name: &str) -> ItemInput {
        ItemInput { kind: "section".into(), title: Some(name.into()), ..Default::default() }
    }

    #[test]
    fn a_section_is_just_a_name_and_is_not_counted_as_an_item() {
        let c = db();
        let ev = event(&c, "E");
        assert_eq!(add_item(&c, ev, ItemInput { kind: "section".into(), ..Default::default() }).unwrap_err(), "Name the section.");
        assert_eq!(add_item(&c, ev, section(&"x".repeat(101))).unwrap_err(), "A section name can have at most 100 characters.");
        let colored = |color: &str| ItemInput { body: Some(color.into()), ..section("Worship") };
        assert_eq!(add_item(&c, ev, colored("chartreuse")).unwrap_err(), "Choose one of the section colors.");
        let id = add_item(&c, ev, colored("green")).unwrap();
        update_item(&c, id, colored("")).unwrap(); // no color is the plain look
        update_item(&c, id, colored("teal")).unwrap();
        add_item(&c, ev, slide("a")).unwrap();
        assert_eq!(list_items(&c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap()[0].body.as_deref(), Some("teal"));
        assert_eq!(list_events(&c, false).unwrap()[0].items, 1);
        let items = list_items(&c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap();
        assert_eq!((items[0].kind.as_str(), items[0].title.as_str(), items[0].subtitle.as_str()), ("section", "Worship", "Section"));
        // a copy of the event keeps its sections
        let copy = copy_event(&c, ev, "Copy", false).unwrap();
        assert_eq!(titles(&c, copy), vec!["Worship", "a"]);
    }

    #[test]
    fn a_section_moves_with_the_items_under_it() {
        let c = db();
        let ev = event(&c, "E");
        let w = add_item(&c, ev, section("W")).unwrap();
        add_item(&c, ev, slide("a")).unwrap();
        add_item(&c, ev, slide("b")).unwrap();
        let s = add_item(&c, ev, section("S")).unwrap();
        add_item(&c, ev, slide("c")).unwrap();
        move_items_to(&c, s, 2, 0).unwrap();
        assert_eq!(titles(&c, ev), vec!["S", "c", "W", "a", "b"]);
        move_items_to(&c, w, 3, 5).unwrap(); // past the end: last
        assert_eq!(titles(&c, ev), vec!["S", "c", "W", "a", "b"]);
        move_items_to(&c, s, 2, 3).unwrap();
        assert_eq!(titles(&c, ev), vec!["W", "a", "b", "S", "c"]);
    }

    #[test]
    fn deleting_an_event_deletes_its_items() {
        let c = db();
        let ev = event(&c, "E");
        add_item(&c, ev, slide("x")).unwrap();
        delete_event(&c, ev).unwrap();
        let n: i64 = c.query_row("SELECT count(*) FROM event_items", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn songs_and_bible_items_show_live_titles() {
        let c = db();
        let ev = event(&c, "E");
        add_item(&c, ev, ItemInput { kind: "song".into(), song_id: Some(1), ..Default::default() }).unwrap();
        add_item(&c, ev, ItemInput { kind: "song".into(), song_id: Some(99), ..Default::default() }).unwrap();
        let bible = |s, e| ItemInput { kind: "bible".into(), translations: Some(vec!["engkjv".into()]), book: Some("JHN".into()), chapter: Some(3), verse_start: s, verse_end: e, ..Default::default() };
        add_item(&c, ev, bible(Some(16), Some(18))).unwrap();
        add_item(&c, ev, bible(None, None)).unwrap();
        let mut titled = slide("Welcome\nto church");
        titled.lang = Some("ml".into());
        titled.title = Some("Welcome".into());
        add_item(&c, ev, titled).unwrap();
        assert_eq!(titles(&c, ev), vec!["ദൈവം സ്നേഹം", "(song was deleted)", "John 3:16–18", "John 3", "Welcome"]);
        let names = |_: &str, _: &str| None;
        let items = list_items(&c, &songs_db(), &names, ev).unwrap();
        assert!(items[1].missing && !items[0].missing);
        assert_eq!(items[2].subtitle, "Bible · ENGKJV");
        assert_eq!(items[0].lang.as_deref(), Some("ml"));
        assert_eq!(items[4].lang.as_deref(), Some("ml"));
    }

    #[test]
    fn songs_that_will_disappear_become_slides_and_the_rest_stay_linked() {
        let c = db();
        let ev = event(&c, "E");
        let user = Connection::open_in_memory().unwrap();
        user.execute_batch("CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT, lang TEXT, body TEXT);
            INSERT INTO songs VALUES (1, 'Bundled', 'ml', 'a'); INSERT INTO songs VALUES (7, 'Mine', 'ml', '#Chorus\nമൈൻ വരി');").unwrap();
        let kept = Connection::open_in_memory().unwrap();
        kept.execute_batch("CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT, lang TEXT, body TEXT); INSERT INTO songs VALUES (1, 'Bundled', 'ml', 'a');").unwrap();
        for id in [1, 7, 99] {
            add_item(&c, ev, ItemInput { kind: "song".into(), song_id: Some(id), ..Default::default() }).unwrap();
        }
        assert_eq!(songs_to_slides(&c, &user, &kept).unwrap(), 2);
        let row = |pos: i64| -> (String, Option<i64>, Option<String>, Option<String>) {
            c.query_row("SELECT kind, song_id, title, body FROM event_items WHERE position=?", [pos], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap()
        };
        assert_eq!(row(0).0, "song");
        assert_eq!(row(0).1, Some(1));
        assert_eq!((row(1).0.as_str(), row(1).1, row(1).2.as_deref(), row(1).3.as_deref()), ("slide", None, Some("Mine"), Some("#Chorus\nമൈൻ വരി")));
        // a song that was already deleted: the id is dropped so a new song with that id cannot take its place
        assert_eq!((row(2).0.as_str(), row(2).1), ("song", None));
        // the converted slide plays like any other item
        let names = |_: &str, _: &str| None;
        let items = list_items(&c, &kept, &names, ev).unwrap();
        assert_eq!((items[1].kind.as_str(), items[1].title.as_str(), items[1].missing), ("slide", "Mine", false));
    }

    #[test]
    fn items_are_validated() {
        let c = db();
        let ev = event(&c, "E");
        let err = |i: ItemInput| add_item(&c, ev, i).unwrap_err();
        assert_eq!(err(ItemInput { kind: "song".into(), ..Default::default() }), "Choose a song.");
        assert_eq!(err(slide("  ")), "Type the text for the slide.");
        assert_eq!(err(ItemInput { kind: "video".into(), ..Default::default() }), "Choose a video from the library.");
        assert_eq!(err(ItemInput { kind: "poem".into(), ..Default::default() }), "Unknown item type.");
        assert_eq!(err(ItemInput { lang: Some("e1!".into()), ..slide("x") }), "Choose a language.");
        let base = || ItemInput { kind: "bible".into(), translations: Some(vec!["engkjv".into()]), book: Some("JHN".into()), chapter: Some(3), ..Default::default() };
        assert_eq!(err(ItemInput { translations: Some(vec![]), ..base() }), "Choose one to three Bible versions.");
        assert_eq!(err(ItemInput { chapter: Some(0), ..base() }), "Choose a chapter.");
        assert_eq!(err(ItemInput { verse_start: Some(5), verse_end: Some(2), ..base() }), "The last verse comes before the first.");
        assert_eq!(err(ItemInput { verse_end: Some(2), ..base() }), "Give the first verse too.");
        assert!(add_item(&c, ev, base()).is_ok());
    }

    #[test]
    fn clock_and_timer_items_are_validated_and_described() {
        let c = db();
        let ev = event(&c, "E");
        let timer = |mode: &str, secs: Option<i64>, at: Option<&str>| ItemInput {
            kind: "timer".into(), timer_mode: Some(mode.into()), duration_secs: secs, target_time: at.map(String::from), ..Default::default()
        };
        let err = |i: ItemInput| add_item(&c, ev, i).unwrap_err();
        assert_eq!(err(timer("down", None, None)), "Set a time between 1 second and 24 hours.");
        assert_eq!(err(timer("down", Some(0), None)), "Set a time between 1 second and 24 hours.");
        assert_eq!(err(timer("down", Some(86_401), None)), "Set a time between 1 second and 24 hours.");
        assert_eq!(err(timer("until", None, Some("25:00"))), "Enter the time as HH:MM, for example 10:30.");
        assert_eq!(err(timer("until", None, Some("9:30"))), "Enter the time as HH:MM, for example 10:30.");
        assert_eq!(err(timer("sideways", None, None)), "Choose a timer type.");
        assert_eq!(err(ItemInput { kind: "clock".into(), clock_format: Some("13h".into()), ..Default::default() }), "Choose 12-hour or 24-hour time.");
        add_item(&c, ev, timer("down", Some(300), None)).unwrap();
        add_item(&c, ev, timer("until", None, Some("10:30"))).unwrap();
        add_item(&c, ev, timer("up", None, None)).unwrap();
        add_item(&c, ev, ItemInput { kind: "clock".into(), ..Default::default() }).unwrap();
        let mut named = timer("down", Some(3725), None);
        named.title = Some("Service starts in".into());
        add_item(&c, ev, named).unwrap();
        let names = |_: &str, _: &str| None;
        let items = list_items(&c, &songs_db(), &names, ev).unwrap();
        let t: Vec<&str> = items.iter().map(|i| i.title.as_str()).collect();
        assert_eq!(t, vec!["Countdown 5:00", "Countdown to 10:30", "Stopwatch", "Clock", "Service starts in"]);
        assert_eq!(items[4].subtitle, "Timer · Countdown 1:02:05");
        assert_eq!(items[3].clock_format.as_deref(), Some("24h"));
        assert!(!items[3].show_seconds);
    }

    #[test]
    fn a_version_1_database_is_upgraded_without_losing_items() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT NOT NULL, date TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
             CREATE TABLE event_items (
               id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE, position INTEGER NOT NULL,
               kind TEXT NOT NULL CHECK (kind IN ('song', 'bible', 'slide')),
               title TEXT, song_id INTEGER, lang TEXT, translations TEXT, book TEXT, chapter INTEGER, verse_start INTEGER, verse_end INTEGER, body TEXT);
             CREATE INDEX event_items_event ON event_items(event_id, position);
             INSERT INTO events (id, name) VALUES (1, 'Old event');
             INSERT INTO event_items (event_id, position, kind, body, lang) VALUES (1, 0, 'slide', 'Welcome', 'en');
             PRAGMA user_version = 1;",
        )
        .unwrap();
        open(&c).unwrap();
        assert_eq!(titles(&c, 1), vec!["Welcome"]);
        add_item(&c, 1, ItemInput { kind: "clock".into(), ..Default::default() }).unwrap();
        assert_eq!(titles(&c, 1), vec!["Welcome", "Clock"]);
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        delete_event(&c, 1).unwrap(); // cascade still works on the rebuilt table
        let n: i64 = c.query_row("SELECT count(*) FROM event_items", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    fn image(c: &Connection) -> i64 {
        c.execute("INSERT INTO media (kind, name, file) VALUES ('image', 'Sunrise', '1.png')", []).unwrap();
        c.last_insert_rowid()
    }

    fn bg_of(c: &Connection, ev: i64) -> Vec<Option<(String, Option<i64>)>> {
        let names = |_: &str, _: &str| None;
        list_items(c, &songs_db(), &names, ev).unwrap().into_iter().map(|i| i.eff.map(|e| (e.mode, e.from))).collect()
    }

    #[test]
    fn backgrounds_are_inherited_down_the_run_sheet() {
        let c = db();
        let ev = event(&c, "E");
        let ids: Vec<i64> = (0..6).map(|i| add_item(&c, ev, slide(&format!("s{i}"))).unwrap()).collect();
        let sunrise = image(&c);
        assert!(bg_of(&c, ev).iter().all(Option::is_none)); // nothing set: the app default applies

        // Items 0..=4 share one background set on the first; item 5 sets a different one.
        set_item_background(&c, ids[0], Bg { mode: "media".into(), media_id: Some(sunrise), dim: 40, ..Bg::default() }).unwrap();
        set_item_background(&c, ids[5], Bg { mode: "color".into(), color: Some("#0B1D3A".into()), ..Bg::default() }).unwrap();
        let got = bg_of(&c, ev);
        for (i, item) in got.iter().enumerate().take(5) {
            assert_eq!(*item, Some(("media".to_string(), Some(ids[0]))), "item {i}");
        }
        assert_eq!(got[5], Some(("color".to_string(), Some(ids[5]))));

        // The event's own background applies until an item sets one.
        set_event_background(&c, ev, Bg { mode: "color".into(), color: Some("#000000".into()), ..Bg::default() }).unwrap();
        assert_eq!(bg_of(&c, ev)[0], Some(("media".to_string(), Some(ids[0]))));
        set_item_background(&c, ids[0], Bg::default()).unwrap(); // back to inherit
        assert_eq!(bg_of(&c, ev)[1], Some(("color".to_string(), None)));
        let names = |_: &str, _: &str| None;
        let items = list_items(&c, &songs_db(), &names, ev).unwrap();
        assert_eq!(items[5].bg.color.as_deref(), Some("#0b1d3a")); // normalized
        assert_eq!(items[5].eff.as_ref().unwrap().dim, 0);
        assert_eq!(list_events(&c, false).unwrap()[0].bg.color.as_deref(), Some("#000000"));
    }

    #[test]
    fn a_section_can_play_its_items_and_has_its_own_theme() {
        let c = db();
        let ev = event(&c, "E");
        let section = |body: Option<&str>| ItemInput { kind: "section".into(), title: Some("Intro".into()), body: body.map(String::from), ..Default::default() };
        let names = |_: &str, _: &str| None;
        let view = |c: &Connection| list_items(c, &songs_db(), &names, ev).unwrap();
        let err = |r: Result<i64, String>| r.unwrap_err();
        // A color alone is stored as it was before, so an older app reads it.
        let plain = add_item(&c, ev, section(Some("blue"))).unwrap();
        assert_eq!(view(&c)[0].body.as_deref(), Some("blue"));
        assert_eq!(view(&c)[0].section, Some(SectionSettings { color: Some("blue".into()), ..Default::default() }));
        // Auto-play settings are stored as JSON and come back normalized.
        update_item(&c, plain, section(Some(r#"{"color":"green","auto":true,"seconds":12,"end":"random","bgfx":"crossfade","bgfx_ms":600}"#))).unwrap();
        let got = view(&c)[0].section.clone().unwrap();
        assert_eq!((got.color.as_deref(), got.auto, got.seconds, got.end.as_str(), got.bgfx.as_deref(), got.bgfx_ms), (Some("green"), true, 12, "random", Some("crossfade"), Some(600)));
        // Switching everything off goes back to the bare color.
        update_item(&c, plain, section(Some(r#"{"color":"green","auto":false,"seconds":8,"end":"stop"}"#))).unwrap();
        assert_eq!(view(&c)[0].body.as_deref(), Some("green"));
        for (body, message) in [
            (r#"{"seconds":0}"#, "Show each slide for 1 to 3600 seconds."),
            (r#"{"seconds":9000}"#, "Show each slide for 1 to 3600 seconds."),
            (r#"{"end":"forever"}"#, "Choose what happens at the end: stop, loop or random."),
            (r#"{"color":"red"}"#, "Choose one of the section colors."),
            (r#"{"bgfx":"a b"}"#, "Choose a background change from the list."),
            (r#"{"bgfx":"fade","bgfx_ms":99999}"#, "The background change can last 0 to 5000 milliseconds."),
        ] {
            assert_eq!(err(add_item(&c, ev, section(Some(body)))), message, "{body}");
        }
        // Its theme covers the items under it, up to the next section; an item's own theme wins.
        let a = add_item(&c, ev, slide("a")).unwrap();
        let b = add_item(&c, ev, slide("b")).unwrap();
        let second = add_item(&c, ev, section(None)).unwrap();
        let d = add_item(&c, ev, slide("d")).unwrap();
        let themes: Vec<i64> = crate::themes::list(&c).unwrap().into_iter().map(|t| t.id).collect();
        let eff = |c: &Connection| -> Vec<Option<i64>> { view(c).into_iter().map(|i| i.theme_eff).collect() };
        set_event_theme(&c, ev, Some(themes[0])).unwrap();
        set_item_theme(&c, plain, Some(themes[1])).unwrap();
        assert_eq!(eff(&c), vec![Some(themes[1]), Some(themes[1]), Some(themes[1]), Some(themes[0]), Some(themes[0])]);
        set_item_theme(&c, b, Some(themes[2])).unwrap();
        assert_eq!(eff(&c)[2], Some(themes[2]));
        let _ = (a, second, d);
    }

    #[test]
    fn a_section_can_set_the_background_for_the_items_under_it() {
        let c = db();
        let ev = event(&c, "E");
        let first = add_item(&c, ev, ItemInput { kind: "section".into(), title: Some("A".into()), ..Default::default() }).unwrap();
        let a = add_item(&c, ev, slide("a")).unwrap();
        let b = add_item(&c, ev, slide("b")).unwrap();
        let sunrise = image(&c);
        set_item_background(&c, first, Bg { mode: "media".into(), media_id: Some(sunrise), dim: 30, ..Bg::default() }).unwrap();
        // The section's background reaches the items under it; one with its own keeps that.
        set_item_background(&c, b, Bg { mode: "color".into(), color: Some("#101010".into()), ..Bg::default() }).unwrap();
        let got = bg_of(&c, ev);
        assert_eq!(got[1], Some(("media".to_string(), Some(first))));
        assert_eq!(got[2], Some(("color".to_string(), Some(b))));
        let _ = a;
    }

    #[test]
    fn an_item_can_have_its_own_display_settings() {
        let c = db();
        let ev = event(&c, "E");
        let a = add_item(&c, ev, slide("a")).unwrap();
        let names = |_: &str, _: &str| None;
        let own = |c: &Connection| list_items(c, &songs_db(), &names, ev).unwrap()[0].display.clone();
        assert_eq!(own(&c), None);
        set_item_display(&c, a, Some(ItemDisplay { translit: Some("both".into()), max_lines: Some(2), hide_numbers: Some("hide".into()), ..Default::default() })).unwrap();
        let got = own(&c).unwrap();
        assert_eq!((got.translit.as_deref(), got.max_lines, got.hide_numbers.as_deref(), got.show_version.clone()), (Some("both"), Some(2), Some("hide"), None));
        // A copy of the event keeps them.
        let copy = copy_event(&c, ev, "Copy", false).unwrap();
        assert_eq!(list_items(&c, &songs_db(), &names, copy).unwrap()[0].display, Some(got));
        // Bad values are refused; clearing every one goes back to the general settings.
        for bad in [
            ItemDisplay { translit: Some("both ".into()), ..Default::default() },
            ItemDisplay { show_version: Some("yes".into()), ..Default::default() },
            ItemDisplay { max_lines: Some(99), ..Default::default() },
        ] {
            assert!(set_item_display(&c, a, Some(bad)).is_err());
        }
        set_item_display(&c, a, Some(ItemDisplay::default())).unwrap();
        assert_eq!(own(&c), None);
        assert_eq!(set_item_display(&c, 999, None).unwrap_err(), "Not found");
        // An event has them too, and a copy keeps them.
        set_event_display(&c, ev, Some(ItemDisplay { show_version: Some("hide".into()), ..Default::default() })).unwrap();
        assert_eq!(list_events(&c, false).unwrap().iter().find(|e| e.id == ev).unwrap().display.as_ref().and_then(|d| d.show_version.as_deref()), Some("hide"));
        let copy2 = copy_event(&c, ev, "Copy 2", false).unwrap();
        assert_eq!(list_events(&c, false).unwrap().iter().find(|e| e.id == copy2).unwrap().display.as_ref().and_then(|d| d.show_version.as_deref()), Some("hide"));
        assert!(set_event_display(&c, ev, Some(ItemDisplay { translit: Some("x".into()), ..Default::default() })).is_err());
        set_event_display(&c, ev, None).unwrap();
        assert_eq!(list_events(&c, false).unwrap().iter().find(|e| e.id == ev).unwrap().display, None);
        // The JSON on its wire uses the names of the display settings.
        assert_eq!(serde_json::to_string(&ItemDisplay { translit_bible: Some("only".into()), max_lines: Some(0), ..Default::default() }).unwrap(), r#"{"translitBible":"only","maxLines":0}"#);
    }

    #[test]
    fn an_item_uses_its_own_theme_else_the_events() {
        let c = db();
        let ev = event(&c, "E");
        let a = add_item(&c, ev, slide("a")).unwrap();
        let b = add_item(&c, ev, slide("b")).unwrap();
        let ids: Vec<i64> = crate::themes::list(&c).unwrap().into_iter().map(|t| t.id).collect();
        let names = |_: &str, _: &str| None;
        let eff = |c: &Connection| -> Vec<Option<i64>> {
            list_items(c, &songs_db(), &names, ev).unwrap().into_iter().map(|i| i.theme_eff).collect()
        };
        assert_eq!(eff(&c), vec![None, None]); // the default theme applies
        set_event_theme(&c, ev, Some(ids[2])).unwrap();
        assert_eq!(eff(&c), vec![Some(ids[2]), Some(ids[2])]);
        set_item_theme(&c, b, Some(ids[1])).unwrap();
        assert_eq!(eff(&c), vec![Some(ids[2]), Some(ids[1])]);
        assert_eq!(list_events(&c, false).unwrap()[0].theme_id, Some(ids[2]));
        assert_eq!(set_item_theme(&c, a, Some(999)).unwrap_err(), "That theme no longer exists.");
        assert_eq!(set_item_theme(&c, 999, None).unwrap_err(), "Not found");
        set_item_theme(&c, b, None).unwrap(); // back to the event's theme
        assert_eq!(eff(&c)[1], Some(ids[2]));
        // Deleting a theme sends everything that used it back to the default.
        crate::themes::delete(&c, ids[2]).unwrap();
        assert_eq!(eff(&c), vec![None, None]);
    }

    #[test]
    fn backgrounds_have_a_fit_option() {
        let c = db();
        let ev = event(&c, "E");
        let id = add_item(&c, ev, slide("x")).unwrap();
        let m = image(&c);
        let names = |_: &str, _: &str| None;
        let fit = |c: &Connection| list_items(c, &songs_db(), &names, ev).unwrap()[0].eff.clone().and_then(|e| e.fit);
        set_item_background(&c, id, Bg { mode: "media".into(), media_id: Some(m), ..Bg::default() }).unwrap();
        assert_eq!(fit(&c).as_deref(), Some("cover")); // the default fills the screen
        set_item_background(&c, id, Bg { mode: "media".into(), media_id: Some(m), fit: Some("contain".into()), ..Bg::default() }).unwrap();
        assert_eq!(fit(&c).as_deref(), Some("contain"));
        let bad = Bg { mode: "media".into(), media_id: Some(m), fit: Some("zoomy".into()), ..Bg::default() };
        assert_eq!(set_item_background(&c, id, bad).unwrap_err(), "Unknown fit option.");
        set_item_background(&c, id, Bg { mode: "color".into(), color: Some("#000000".into()), fit: Some("contain".into()), ..Bg::default() }).unwrap();
        assert_eq!(fit(&c), None); // a plain color has no fit
    }

    #[test]
    fn items_can_have_their_own_transition() {
        let c = db();
        let ev = event(&c, "E");
        let a = add_item(&c, ev, slide("a")).unwrap();
        let b = add_item(&c, ev, slide("b")).unwrap();
        let names = |_: &str, _: &str| None;
        let tr = |c: &Connection| -> Vec<Option<String>> {
            list_items(c, &songs_db(), &names, ev).unwrap().into_iter().map(|i| i.transition).collect()
        };
        assert_eq!(tr(&c), vec![None, None]); // the default from the display settings applies
        set_item_transition(&c, a, Some("slideleft".into())).unwrap();
        set_item_transition(&c, b, Some("none".into())).unwrap();
        assert_eq!(tr(&c), vec![Some("slideleft".into()), Some("none".into())]);
        assert_eq!(set_item_transition(&c, a, Some("spin".into())).unwrap_err(), "Unknown transition.");
        assert_eq!(set_item_transition(&c, 999, None).unwrap_err(), "Not found");
        set_item_transition(&c, a, None).unwrap(); // back to the default
        assert_eq!(tr(&c)[0], None);
        // Editing an item's content leaves its transition alone.
        update_item(&c, b, slide("changed")).unwrap();
        assert_eq!(tr(&c)[1].as_deref(), Some("none"));
    }

    #[test]
    fn backgrounds_are_validated() {
        let c = db();
        let ev = event(&c, "E");
        let id = add_item(&c, ev, slide("x")).unwrap();
        let m = image(&c);
        let err = |bg: Bg| set_item_background(&c, id, bg).unwrap_err();
        assert_eq!(err(Bg { mode: "color".into(), color: Some("red".into()), ..Bg::default() }), "Choose a color.");
        let camera = |color: &str, fit: Option<&str>| Bg { mode: "camera".into(), color: Some(color.into()), fit: fit.map(String::from), ..Bg::default() };
        let ok = clean_bg(&c, camera(r#"{"id":" cam1 ","label":"Capture card"}"#, None)).unwrap();
        assert_eq!((ok.mode.as_str(), ok.color.as_deref(), ok.fit.as_deref(), ok.dim), ("camera", Some(r#"{"id":"cam1","label":"Capture card"}"#), Some("cover"), 0));
        assert_eq!(err(camera("nonsense", None)), "Choose a video source.");
        assert_eq!(err(camera(r#"{"id":"a"}"#, Some("zoomy"))), "Unknown fit option.");
        assert_eq!(err(Bg { mode: "media".into(), ..Bg::default() }), "Choose an image.");
        assert_eq!(err(Bg { mode: "media".into(), media_id: Some(999), ..Bg::default() }), "That image is no longer in the library.");
        assert_eq!(err(Bg { mode: "media".into(), media_id: Some(m), dim: 90, ..Bg::default() }), "Darkening must be between 0 and 80%.");
        assert_eq!(err(Bg { mode: "video".into(), ..Bg::default() }), "Unknown background type.");
        assert_eq!(set_item_background(&c, 999, Bg::default()).unwrap_err(), "Not found");
        set_item_background(&c, id, Bg { mode: "media".into(), media_id: Some(m), dim: 20, ..Bg::default() }).unwrap();
        let used: Option<String> = c.query_row("SELECT last_used FROM media WHERE id=?", [m], |r| r.get(0)).unwrap();
        assert!(used.is_some()); // using an image moves it to the top of the picker
    }

    #[test]
    fn a_version_2_database_gets_backgrounds_and_keeps_its_items() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(&format!(
            "CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT NOT NULL, date TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
             {}
             INSERT INTO events (id, name) VALUES (1, 'Old');
             INSERT INTO event_items (event_id, position, kind, body, lang) VALUES (1, 0, 'slide', 'Hello', 'en');
             PRAGMA user_version = 2;",
            "CREATE TABLE event_items (
               id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE, position INTEGER NOT NULL,
               kind TEXT NOT NULL CHECK (kind IN ('song', 'bible', 'slide', 'clock', 'timer')),
               title TEXT, song_id INTEGER, lang TEXT, translations TEXT, book TEXT, chapter INTEGER, verse_start INTEGER, verse_end INTEGER,
               body TEXT, timer_mode TEXT, duration_secs INTEGER, target_time TEXT, clock_format TEXT, show_seconds INTEGER);"
        ))
        .unwrap();
        open(&c).unwrap();
        assert_eq!(titles(&c, 1), vec!["Hello"]);
        assert_eq!(bg_of(&c, 1), vec![None]);
        assert_eq!(list_events(&c, false).unwrap()[0].bg, Bg::default());
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        open(&c).unwrap(); // opening again is a no-op
    }

    #[test]
    fn one_item_can_hold_several_files() {
        let c = db();
        let ev = event(&c, "Sunday");
        let a = image(&c);
        c.execute("INSERT INTO media (kind, name, file) VALUES ('image', 'Moon', '3.png')", []).unwrap();
        let b = c.last_insert_rowid();
        c.execute("INSERT INTO media (kind, name, file) VALUES ('video', 'Clip', '4.mp4')", []).unwrap();
        let clip = c.last_insert_rowid();
        let multi = |kind: &str, body: String| ItemInput { kind: kind.into(), body: Some(body), ..Default::default() };
        let err = |r: Result<i64, String>| r.unwrap_err();
        assert_eq!(err(add_item(&c, ev, multi("image", "nonsense".into()))), "Choose one or more images.");
        assert_eq!(err(add_item(&c, ev, multi("image", r#"{"files":[]}"#.into()))), "Choose one or more images.");
        assert_eq!(err(add_item(&c, ev, multi("image", format!(r#"{{"files":[{{"id":{a}}},{{"id":{clip}}}]}}"#)))), "That file is not in the library any more.");
        assert_eq!(err(add_item(&c, ev, multi("image", format!(r#"{{"files":[{{"id":{a},"fit":"zoom"}}]}}"#)))), "Choose fit, fill or stretch.");
        let id = add_item(&c, ev, multi("image", format!(r#"{{"files":[{{"id":{b},"fit":"fill"}},{{"id":{a}}}]}}"#))).unwrap();
        let views = list_items(&c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap();
        // The first file is the item's own, the others come from the list, and each keeps its fit.
        assert_eq!((views[0].media_id, views[0].title.as_str(), views[0].subtitle.as_str(), views[0].missing), (Some(b), "Moon", "Image · 2 pictures", false));
        let files = item_files(views[0].body.as_deref(), views[0].media_id);
        assert_eq!(files, vec![FileRef { id: b, fit: Some("fill".into()) }, FileRef { id: a, fit: None }]);
        // Either file counts as used, and the item stays while one of them is left.
        assert_eq!((crate::media::usage(&c, a).unwrap().items, crate::media::usage(&c, b).unwrap().items), (1, 1));
        crate::media::delete(&c, std::path::Path::new("."), b).unwrap();
        assert!(!list_items(&c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap()[0].missing);
        update_item(&c, id, multi("image", format!(r#"{{"files":[{{"id":{a}}}]}}"#))).unwrap();
        let views = list_items(&c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap();
        assert_eq!((views[0].media_id, views[0].subtitle.as_str()), (Some(a), "Image"));
    }

    #[test]
    fn a_live_video_item_needs_a_source_and_keeps_its_name() {
        let c = Connection::open_in_memory().unwrap();
        open(&c).unwrap();
        let ev = create_event(&c, EventInput { name: "E".into() }).unwrap();
        let item = |body: Option<&str>| ItemInput { kind: "camera".into(), body: body.map(String::from), ..Default::default() };
        let err = |r: Result<i64, String>| r.unwrap_err();
        assert_eq!(err(add_item(&c, ev, item(None))), "Choose a video source.");
        assert_eq!(err(add_item(&c, ev, item(Some("not json")))), "Choose a video source.");
        assert_eq!(err(add_item(&c, ev, item(Some(r#"{"id":"  "}"#)))), "Choose a video source.");
        add_item(&c, ev, item(Some(r#"{"id":"abc123","label":"  Capture card  "}"#))).unwrap();
        let views = list_items(&c, &songs_db(), &|_, _| None, ev).unwrap();
        assert_eq!((views[0].kind.as_str(), views[0].title.as_str(), views[0].subtitle.as_str(), views[0].missing), ("camera", "Capture card", "Live video", false));
    }

    #[test]
    fn media_items_need_a_library_file_of_the_same_kind() {
        let c = db();
        let ev = event(&c, "Sunday");
        let img = image(&c);
        let item = |kind: &str, media_id| ItemInput { kind: kind.into(), media_id, ..Default::default() };
        let err = |r: Result<i64, String>| r.unwrap_err();
        assert_eq!(err(add_item(&c, ev, item("image", None))), "Choose an image from the library.");
        assert_eq!(err(add_item(&c, ev, item("audio", Some(img)))), "That file is not in the library any more.");
        assert_eq!(err(add_item(&c, ev, item("image", Some(999)))), "That file is not in the library any more.");
        add_item(&c, ev, item("image", Some(img))).unwrap();
        c.execute("INSERT INTO media (kind, name, file) VALUES ('audio', 'Prelude', '2.mp3')", []).unwrap();
        let audio = c.last_insert_rowid();
        add_item(&c, ev, item("audio", Some(audio))).unwrap();
        let views = list_items(&c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap();
        assert_eq!(views.iter().map(|v| (v.kind.as_str(), v.title.as_str(), v.subtitle.as_str(), v.missing)).collect::<Vec<_>>(),
                   vec![("image", "Sunrise", "Image", false), ("audio", "Prelude", "Audio", false)]);
        assert_eq!(crate::media::usage(&c, img).unwrap().items, 1);
        assert!(views.iter().all(|v| v.autoplay && !v.repeat)); // start by themselves and play once unless told otherwise
        // deleting the file leaves the item in the run sheet, marked as missing
        crate::media::delete(&c, std::path::Path::new("."), audio).unwrap();
        let views = list_items(&c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap();
        assert!(views[1].missing && views[1].title == "(audio was deleted)");
    }

    #[test]
    fn a_designed_slide_is_an_item_that_goes_missing_with_its_design() {
        let c = db();
        let ev = event(&c, "Sunday");
        let design = crate::designs::create(&c, "Welcome", None).unwrap();
        let item = |design_id| ItemInput { kind: "design".into(), design_id, ..Default::default() };
        assert_eq!(add_item(&c, ev, item(None)).unwrap_err(), "Choose a slide.");
        assert_eq!(add_item(&c, ev, item(Some(999))).unwrap_err(), "That slide is not in the library any more.");
        add_item(&c, ev, item(Some(design))).unwrap();
        let view = |c: &Connection| list_items(c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap().remove(0);
        let v = view(&c);
        assert_eq!((v.title.as_str(), v.subtitle.as_str(), v.missing, v.design_id), ("Welcome", "Designed slide", false, Some(design)));
        crate::designs::update(&c, design, "Greeting", vec![crate::designs::starting_design()]).unwrap();
        assert_eq!(view(&c).title, "Greeting"); // renaming the design renames the item
        crate::designs::delete(&c, design).unwrap();
        let v = view(&c);
        assert!(v.missing && v.title == "(slide was deleted)");
    }

    #[test]
    fn a_database_from_the_released_app_upgrades_with_its_items() {
        // What 0.1.4 left behind: version 13, an items table without media_fit and design_id (and without the design kind),
        // and no designs table.
        let c = db();
        let ev = event(&c, "Sunday");
        let ids: Vec<i64> = ["one", "two"].iter().map(|t| add_item(&c, ev, slide(t)).unwrap()).collect();
        let cols = "id, event_id, position, kind, title, song_id, lang, translations, book, chapter, verse_start, verse_end, body,
                    timer_mode, duration_secs, target_time, clock_format, show_seconds,
                    bg_mode, bg_color, bg_media, bg_dim, bg_text, bg_fit, transition, theme_id, media_id, autoplay, repeat";
        c.execute_batch(&format!(
            "PRAGMA foreign_keys = OFF;
             CREATE TABLE old_items (
               id INTEGER PRIMARY KEY,
               event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
               position INTEGER NOT NULL,
               kind TEXT NOT NULL CHECK (kind IN ('song', 'bible', 'slide', 'clock', 'timer', 'image', 'video', 'audio', 'camera')),
               title TEXT, song_id INTEGER, lang TEXT,
               translations TEXT, book TEXT, chapter INTEGER, verse_start INTEGER, verse_end INTEGER,
               body TEXT,
               timer_mode TEXT, duration_secs INTEGER, target_time TEXT,
               clock_format TEXT, show_seconds INTEGER,
               bg_mode TEXT NOT NULL DEFAULT 'inherit', bg_color TEXT, bg_media INTEGER, bg_dim INTEGER NOT NULL DEFAULT 0,
               bg_text TEXT, bg_fit TEXT, transition TEXT, theme_id INTEGER,
               media_id INTEGER, autoplay INTEGER, repeat INTEGER);
             INSERT INTO old_items ({cols}) SELECT {cols} FROM event_items;
             DROP TABLE event_items;
             ALTER TABLE old_items RENAME TO event_items;
             CREATE INDEX event_items_event ON event_items(event_id, position);
             DROP TABLE designs;
             PRAGMA foreign_keys = ON;
             PRAGMA user_version = 13;"
        ))
        .unwrap();
        open(&c).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        assert_eq!(titles(&c, ev), vec!["one", "two"]); // nothing was lost
        // And the new things work: a designed slide in the same event, and a picture's fit.
        let design = crate::designs::create(&c, "Welcome", None).unwrap();
        add_item(&c, ev, ItemInput { kind: "design".into(), design_id: Some(design), ..Default::default() }).unwrap();
        add_item(&c, ev, section("Worship")).unwrap(); // and a section header
        assert_eq!(list_items(&c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap().len(), 4);
        assert!(ids.len() == 2);
    }

    #[test]
    fn an_older_version_number_over_a_newer_schema_starts_fine() {
        // The released app writes version 13 whenever it opens the shared database, whatever the tables hold.
        let c = db();
        c.execute_batch("PRAGMA user_version = 13;").unwrap();
        open(&c).unwrap();
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
    }

    #[test]
    fn an_image_keeps_its_fit() {
        let c = db();
        let ev = event(&c, "Sunday");
        let img = image(&c);
        let with = |fit: Option<&str>| ItemInput { kind: "image".into(), media_id: Some(img), media_fit: fit.map(Into::into), ..Default::default() };
        let id = add_item(&c, ev, with(None)).unwrap();
        let fit = |c: &Connection| list_items(c, &songs_db(), &|_: &str, _: &str| None, ev).unwrap()[0].media_fit.clone();
        assert_eq!(fit(&c), "fit"); // the default
        update_item(&c, id, with(Some("fill"))).unwrap();
        assert_eq!(fit(&c), "fill");
        assert!(update_item(&c, id, with(Some("zoom"))).is_err());
        assert_eq!(fit(&c), "fill");
    }

    #[test]
    fn every_item_column_is_copied_with_a_copied_event() {
        let c = db();
        let mut st = c.prepare("PRAGMA table_info(event_items)").unwrap();
        let mut columns: Vec<String> = st.query_map([], |r| r.get::<_, String>(1)).unwrap().map(Result::unwrap).collect();
        columns.retain(|n| n != "id" && n != "event_id" && n != "bg_text"); // bg_text is no longer used
        let mut listed: Vec<String> = ITEM_COLUMNS.split(',').map(|n| n.trim().to_string()).collect();
        columns.sort();
        listed.sort();
        assert_eq!(listed, columns, "a column was added to event_items but not to ITEM_COLUMNS, so copies would lose it");
    }

    #[test]
    fn an_event_can_be_duplicated_made_a_template_and_started_from_one() {
        let c = db();
        let ev = event(&c, "Sunday");
        let img = image(&c);
        add_item(&c, ev, slide("Welcome")).unwrap();
        add_item(&c, ev, ItemInput { kind: "clock".into(), clock_format: Some("12h".into()), show_seconds: Some(true), ..Default::default() }).unwrap();
        let photo = add_item(&c, ev, ItemInput { kind: "image".into(), media_id: Some(img), title: Some("Photo".into()), ..Default::default() }).unwrap();
        set_item_background(&c, photo, Bg { mode: "color".into(), color: Some("#112233".into()), ..Bg::default() }).unwrap();
        set_item_transition(&c, photo, Some("fade".into())).unwrap();
        set_event_background(&c, ev, Bg { mode: "color".into(), color: Some("#000000".into()), ..Bg::default() }).unwrap();

        let copy = copy_event(&c, ev, "Sunday (copy)", false).unwrap();
        let names = |_: &str, _: &str| None;
        let items = |id| list_items(&c, &songs_db(), &names, id).unwrap();
        let (a, b) = (items(ev), items(copy));
        assert_eq!(a.len(), 3);
        assert_eq!(a.iter().map(|i| (&i.kind, &i.title, i.show_seconds, i.media_id)).collect::<Vec<_>>(), b.iter().map(|i| (&i.kind, &i.title, i.show_seconds, i.media_id)).collect::<Vec<_>>());
        assert_eq!((b[2].bg.color.as_deref(), b[2].transition.as_deref()), (Some("#112233"), Some("fade")));
        let listed = list_events(&c, false).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed.iter().find(|e| e.id == copy).unwrap().bg.color.as_deref(), Some("#000000"));
        // editing the copy leaves the original alone
        remove_item(&c, b[0].id).unwrap();
        assert_eq!(items(ev).len(), 3);
        assert_eq!(items(copy).len(), 2);

        // a template is listed on its own, and an event started from it is an ordinary event
        let template = copy_event(&c, ev, "Sunday template", true).unwrap();
        assert_eq!(list_events(&c, true).unwrap().iter().map(|e| e.id).collect::<Vec<_>>(), vec![template]);
        assert_eq!(list_events(&c, false).unwrap().len(), 2);
        let started = copy_event(&c, template, "Next Sunday", false).unwrap();
        assert_eq!(items(started).len(), 3);
        assert!(!list_events(&c, false).unwrap().iter().find(|e| e.id == started).unwrap().template);
        assert!(copy_event(&c, 999, "x", false).unwrap_err().contains("not found"));
        assert!(copy_event(&c, ev, "  ", false).is_err());
        assert_eq!(list_events(&c, false).unwrap().len(), 3); // the refused copies left nothing behind
    }

    #[test]
    fn durations_format_like_a_timer() {
        assert_eq!(format_duration(300), "5:00");
        assert_eq!(format_duration(59), "0:59");
        assert_eq!(format_duration(3725), "1:02:05");
    }

    #[test]
    fn passage_labels() {
        assert_eq!(passage_label("John", 3, Some(16), Some(16)), "John 3:16");
        assert_eq!(passage_label("യോഹന്നാൻ", 3, Some(16), Some(18)), "യോഹന്നാൻ 3:16–18");
        assert_eq!(passage_label("John", 3, None, None), "John 3");
    }
}
