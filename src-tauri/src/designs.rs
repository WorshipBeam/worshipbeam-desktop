//! Designed slides: one free-form slide made in the designer, to show in an event. A design has the shape of a
//! theme (a background and layers) and is checked by the same code, but it keeps to the layers that need no song
//! or verse: text, pictures, shapes, groups, a clock and a timer. Stored as JSON in the events database.

use crate::db::nfc;
use crate::themes::{Background, Layer, Theme};
use rusqlite::{params, Connection};
use serde::Serialize;

/// The layers that show a song or a verse have nothing to show on a designed slide.
const KINDS: [&str; 6] = ["text", "image", "shape", "group", "clock", "timer"];

#[derive(Serialize, Debug)]
pub struct DesignRow {
    pub id: i64,
    pub name: String,
    pub theme: Theme,
}

pub fn init(conn: &Connection) -> rusqlite::Result<()> {
    // AUTOINCREMENT: the id of a deleted slide is never given to a new one, so a run-sheet item that pointed at it stays
    // missing instead of showing some other slide.
    conn.execute_batch("CREATE TABLE IF NOT EXISTS designs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, json TEXT NOT NULL);")?;
    let sql: String = conn.query_row("SELECT sql FROM sqlite_master WHERE type='table' AND name='designs'", [], |r| r.get(0))?;
    if !sql.contains("AUTOINCREMENT") {
        // A table made before that: rebuilt with the same rows and ids.
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(
            "CREATE TABLE designs_new (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, json TEXT NOT NULL);
             INSERT INTO designs_new (id, name, json) SELECT id, name, json FROM designs;
             DROP TABLE designs;
             ALTER TABLE designs_new RENAME TO designs;",
        )?;
        tx.commit()?;
    }
    Ok(())
}

fn clean_name(name: &str) -> Result<String, String> {
    let n = nfc(name.trim());
    if n.is_empty() { Err("Give the slide a name.".into()) } else { Ok(n) }
}

fn only_design_layers(layers: &[Layer]) -> bool {
    layers.iter().all(|l| KINDS.contains(&l.kind.as_str()) && only_design_layers(&l.children))
}

pub fn check(theme: Theme) -> Result<Theme, String> {
    let theme = theme.validate()?;
    if !only_design_layers(&theme.layers) {
        return Err("A designed slide can have text, pictures, shapes, groups, a clock and a timer.".into());
    }
    Ok(theme)
}

/// What a new design starts as: a dark screen with one line of text to replace.
pub fn starting_design() -> Theme {
    let mut text = Layer { id: "t1".into(), kind: "text".into(), ..Layer::default() };
    text.x = 10.0;
    text.y = 38.0;
    text.w = 80.0;
    text.h = 24.0;
    text.fill_mode = "none".into();
    text.text = "Your text".into();
    text.size = 9.0;
    text.weight = Some(700);
    text.align = Some("center".into());
    Theme { background: Background { mode: "color".into(), color: "#101820".into(), ..Background::default() }, layers: vec![text], ..Theme::default() }
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<DesignRow>> {
    let mut st = conn.prepare("SELECT id, name, json FROM designs ORDER BY id")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
    let mut out = Vec::new();
    for row in rows {
        let (id, name, json) = row?;
        // A damaged row becomes an empty slide instead of breaking the list.
        let theme = serde_json::from_str(&json).ok().and_then(|t: Theme| check(t).ok()).unwrap_or_default();
        out.push(DesignRow { id, name, theme });
    }
    Ok(out)
}

pub fn create(conn: &Connection, name: &str, theme: Option<Theme>) -> Result<i64, String> {
    let (name, theme) = (clean_name(name)?, check(theme.unwrap_or_else(starting_design))?);
    let json = serde_json::to_string(&theme).map_err(|e| e.to_string())?;
    conn.execute("INSERT INTO designs (name, json) VALUES (?1, ?2)", params![name, json]).map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

pub fn update(conn: &Connection, id: i64, name: &str, theme: Theme) -> Result<(), String> {
    let (name, theme) = (clean_name(name)?, check(theme)?);
    let json = serde_json::to_string(&theme).map_err(|e| e.to_string())?;
    let n = conn.execute("UPDATE designs SET name=?1, json=?2 WHERE id=?3", params![name, json, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("Slide not found".into()) } else { Ok(()) }
}

/// Run-sheet items that showed the design stay in their events, marked as missing.
pub fn delete(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM designs WHERE id=?", [id]).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn exists(conn: &Connection, id: i64) -> bool {
    conn.prepare("SELECT 1 FROM designs WHERE id=?").and_then(|mut st| st.exists([id])).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        init(&c).unwrap();
        c
    }

    fn with_layer(kind: &str) -> Theme {
        let mut t = starting_design();
        t.layers.push(Layer { id: "x".into(), kind: kind.into(), ..Layer::default() });
        t
    }

    #[test]
    fn a_design_is_created_renamed_listed_and_deleted() {
        let c = db();
        let id = create(&c, "  Welcome ", None).unwrap();
        assert_eq!(list(&c).unwrap()[0].name, "Welcome");
        assert_eq!(list(&c).unwrap()[0].theme.layers.len(), 1);
        update(&c, id, "Announcements", starting_design()).unwrap();
        assert_eq!(list(&c).unwrap()[0].name, "Announcements");
        assert!(exists(&c, id));
        delete(&c, id).unwrap();
        assert!(!exists(&c, id) && list(&c).unwrap().is_empty());
        assert!(update(&c, id, "Gone", starting_design()).is_err());
        assert!(create(&c, "   ", None).is_err());
    }

    #[test]
    fn the_id_of_a_deleted_design_is_not_used_again() {
        let c = db();
        let a = create(&c, "A", None).unwrap();
        delete(&c, a).unwrap();
        assert_ne!(create(&c, "B", None).unwrap(), a);
    }

    #[test]
    fn a_table_from_before_is_rebuilt_with_its_rows() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE designs (id INTEGER PRIMARY KEY, name TEXT NOT NULL, json TEXT NOT NULL); INSERT INTO designs VALUES (7, 'Old', '{}');").unwrap();
        init(&c).unwrap();
        init(&c).unwrap(); // and nothing more happens the second time
        assert_eq!(list(&c).unwrap().iter().map(|d| (d.id, d.name.as_str())).collect::<Vec<_>>(), vec![(7, "Old")]);
        delete(&c, 7).unwrap();
        assert!(create(&c, "New", None).unwrap() > 7);
    }

    #[test]
    fn a_design_has_no_song_or_verse_layers() {
        let c = db();
        for kind in ["lyrics", "translit", "reference", "next", "key", "title"] {
            assert!(create(&c, "A", Some(with_layer(kind))).is_err(), "{kind} should be refused");
        }
        for kind in ["text", "shape", "clock"] {
            create(&c, "A", Some(with_layer(kind))).unwrap();
        }
    }
}
