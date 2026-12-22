//! Designed slides: a design is one or more free-form slides made in the designer, to show in an event. Each slide has
//! the shape of a theme (a background and layers) and is checked by the same code, but it keeps to the layers that need
//! no song or verse: text, pictures, shapes, groups, a clock and a timer. Stored as JSON in the events database: a
//! design with one slide is stored as that slide's theme (the shape every earlier version wrote), one with several as
//! `{"slides": [...]}`.

use crate::db::nfc;
use crate::themes::{Background, Layer, Theme};
use rusqlite::{params, Connection};
use serde::Serialize;

/// Most slides one design can hold.
pub const MAX_SLIDES: usize = 50;

/// The layers that show a song or a verse have nothing to show on a designed slide.
const KINDS: [&str; 7] = ["text", "image", "shape", "group", "clock", "timer", "qr"];

#[derive(Serialize, Debug)]
pub struct DesignRow {
    pub id: i64,
    pub name: String,
    /// At least one.
    pub slides: Vec<Theme>,
    /// Made by a newer version of the app: it can be shown and deleted, not changed.
    pub newer: bool,
}

pub fn init(conn: &Connection) -> rusqlite::Result<()> {
    // AUTOINCREMENT: the id of a deleted slide is never given to a new one, so a run-sheet item that pointed at it stays
    // missing instead of showing some other slide.
    conn.execute_batch("CREATE TABLE IF NOT EXISTS designs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, json TEXT NOT NULL);")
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

/// Checks every slide of a design: there must be at least one, and not too many.
pub fn check_slides(slides: Vec<Theme>) -> Result<Vec<Theme>, String> {
    if slides.is_empty() {
        return Err("A design needs at least one slide.".into());
    }
    if slides.len() > MAX_SLIDES {
        return Err(format!("A design can have at most {MAX_SLIDES} slides."));
    }
    slides.into_iter().map(check).collect()
}

/// What goes in the `json` column: the slide's own theme for a single slide, so an older version of the app can still
/// read it, else the list.
fn to_json(slides: &[Theme]) -> Result<String, String> {
    match slides {
        [one] => serde_json::to_string(one),
        many => serde_json::to_string(&serde_json::json!({ "slides": many })),
    }
    .map_err(|e| e.to_string())
}

/// The slides in a `json` column, in either shape. A slide that cannot be read or fails the checks is dropped, so one
/// damaged slide does not cost the others; a row with nothing usable becomes one empty slide.
fn from_json(json: &str) -> Vec<Theme> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(json) else { return vec![Theme::default()] };
    let items = match value.get("slides") {
        Some(serde_json::Value::Array(list)) => list.clone(),
        Some(_) => Vec::new(),
        None => vec![value],
    };
    let mut slides: Vec<Theme> = items
        .into_iter()
        .filter_map(Theme::read)
        .filter_map(|mut t| {
            if !t.is_newer() {
                return check(t).ok();
            }
            t.layers.retain(|l| only_design_layers(std::slice::from_ref(l)));
            Some(t)
        })
        .collect();
    slides.truncate(MAX_SLIDES);
    if slides.is_empty() { vec![Theme::default()] } else { slides }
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
        let slides = from_json(&json);
        out.push(DesignRow { id, name, newer: slides.iter().any(Theme::is_newer), slides });
    }
    Ok(out)
}

pub fn create(conn: &Connection, name: &str, slides: Option<Vec<Theme>>) -> Result<i64, String> {
    let (name, slides) = (clean_name(name)?, check_slides(slides.unwrap_or_else(|| vec![starting_design()]))?);
    let json = to_json(&slides)?;
    conn.execute("INSERT INTO designs (name, json) VALUES (?1, ?2)", params![name, json]).map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

pub fn update(conn: &Connection, id: i64, name: &str, slides: Vec<Theme>) -> Result<(), String> {
    let (name, slides) = (clean_name(name)?, check_slides(slides)?);
    let json = to_json(&slides)?;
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
        assert_eq!(list(&c).unwrap()[0].slides[0].layers.len(), 1);
        update(&c, id, "Announcements", vec![starting_design()]).unwrap();
        assert_eq!(list(&c).unwrap()[0].name, "Announcements");
        assert!(exists(&c, id));
        delete(&c, id).unwrap();
        assert!(!exists(&c, id) && list(&c).unwrap().is_empty());
        assert!(update(&c, id, "Gone", vec![starting_design()]).is_err());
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
    fn a_design_has_no_song_or_verse_layers() {
        let c = db();
        for kind in ["lyrics", "translit", "reference", "next", "key", "title"] {
            assert!(create(&c, "A", Some(vec![with_layer(kind)])).is_err(), "{kind} should be refused");
            // One bad slide spoils the whole design.
            assert!(create(&c, "A", Some(vec![starting_design(), with_layer(kind)])).is_err(), "{kind} should be refused on a later slide");
        }
        for kind in ["text", "shape", "clock"] {
            create(&c, "A", Some(vec![with_layer(kind)])).unwrap();
        }
    }

    fn slide_saying(text: &str) -> Theme {
        let mut t = starting_design();
        t.layers[0].text = text.into();
        t
    }

    #[test]
    fn a_design_keeps_its_slides_in_order() {
        let c = db();
        let id = create(&c, "Announcements", Some(vec![slide_saying("സ്വാഗതം"), slide_saying("வரவேற்பு"), slide_saying("Offering")])).unwrap();
        let row = &list(&c).unwrap()[0];
        let texts: Vec<&str> = row.slides.iter().map(|s| s.layers[0].text.as_str()).collect();
        assert_eq!(texts, ["സ്വാഗതം", "வரவேற்பு", "Offering"]);
        update(&c, id, "Announcements", vec![slide_saying("Offering"), slide_saying("സ്വാഗതം")]).unwrap();
        assert_eq!(list(&c).unwrap()[0].slides.len(), 2);
        assert_eq!(list(&c).unwrap()[0].slides[0].layers[0].text, "Offering");
    }

    #[test]
    fn a_design_needs_between_one_and_fifty_slides() {
        let c = db();
        assert!(create(&c, "A", Some(vec![])).is_err());
        assert!(create(&c, "A", Some(vec![starting_design(); MAX_SLIDES])).is_ok());
        assert!(create(&c, "A", Some(vec![starting_design(); MAX_SLIDES + 1])).is_err());
        let id = create(&c, "B", None).unwrap();
        assert!(update(&c, id, "B", vec![]).is_err());
    }

    #[test]
    fn a_single_slide_is_stored_the_way_earlier_versions_wrote_it() {
        let c = db();
        create(&c, "One", Some(vec![slide_saying("Hi")])).unwrap();
        create(&c, "Two", Some(vec![slide_saying("Hi"), slide_saying("Bye")])).unwrap();
        let json = |name: &str| -> serde_json::Value {
            let text: String = c.query_row("SELECT json FROM designs WHERE name=?", [name], |r| r.get(0)).unwrap();
            serde_json::from_str(&text).unwrap()
        };
        assert!(json("One").get("slides").is_none() && json("One").get("layers").is_some());
        assert_eq!(json("Two")["slides"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn a_design_saved_by_an_earlier_version_is_one_slide() {
        let c = db();
        let old = serde_json::to_string(&slide_saying("Old")).unwrap();
        c.execute("INSERT INTO designs (name, json) VALUES ('Old', ?1)", [old]).unwrap();
        let row = &list(&c).unwrap()[0];
        assert_eq!((row.slides.len(), row.slides[0].layers[0].text.as_str()), (1, "Old"));
    }

    #[test]
    fn a_damaged_slide_does_not_cost_the_others() {
        let c = db();
        let good = serde_json::to_string(&slide_saying("Keep")).unwrap();
        let json = format!(r#"{{"slides":[{good},{{"layers":"x"}},{good}]}}"#);
        c.execute("INSERT INTO designs (name, json) VALUES ('Mixed', ?1)", [json]).unwrap();
        assert_eq!(list(&c).unwrap()[0].slides.len(), 2);
    }

    #[test]
    fn a_damaged_design_becomes_one_empty_slide() {
        let c = db();
        for (name, json) in [("a", "not json"), ("b", r#"{"slides":[]}"#), ("c", r#"{"slides":"x"}"#)] {
            c.execute("INSERT INTO designs (name, json) VALUES (?1, ?2)", [name, json]).unwrap();
        }
        assert!(list(&c).unwrap().iter().all(|d| d.slides == vec![Theme::default()]));
    }
}
