//! A run sheet as plain text, for sharing or saving as a file: the event name and date, then the items in
//! order, optionally with song lyrics (and chords above them) and the text of text slides.

use crate::events::{self, ItemView};
use crate::lyrics::Line;
use crate::songs;
use rusqlite::Connection;
use std::collections::HashMap;

pub struct Options {
    /// Song lyrics and the text of text slides.
    pub lyrics: bool,
    /// Chords above the lyrics (only with `lyrics`).
    pub chords: bool,
}

fn kind_label(kind: &str) -> &'static str {
    match kind {
        "song" => "Song",
        "bible" => "Bible",
        "slide" => "Text",
        "clock" => "Clock",
        "timer" => "Timer",
        "image" => "Image",
        "video" => "Video",
        "audio" => "Audio",
        "camera" => "Live video",
        "design" => "Designed slide",
        "section" => "Section",
        _ => "Item",
    }
}

fn header(conn: &Connection, event_id: i64) -> Result<(String, Option<String>), String> {
    conn.query_row("SELECT name, date FROM events WHERE id=?", [event_id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|_| "Event not found".to_string())
}

/// One lyric line with its chords on the line above, lined up with the words they sit on.
/// A chord longer than the words under it pushes the next words along, so chords never run together.
pub fn chord_chart(line: &Line) -> (String, String) {
    let (mut chords, mut lyric) = (String::new(), String::new());
    for seg in &line.segments {
        if let Some(chord) = &seg.chord {
            let column = lyric.chars().count();
            let reach = chords.chars().count();
            if reach > 0 && reach >= column {
                // the previous chord reaches this far: keep one space, and move the lyrics along to match
                chords.push(' ');
                while lyric.chars().count() < chords.chars().count() {
                    lyric.push(' ');
                }
            } else {
                while chords.chars().count() < column {
                    chords.push(' ');
                }
            }
            chords.push_str(chord);
        }
        lyric.push_str(&seg.text);
    }
    (chords.trim_end().to_string(), lyric)
}

fn push_song(out: &mut String, songs: &Connection, item: &ItemView, opts: &Options, transposes: &HashMap<i64, i32>) {
    let Some(id) = item.song_id else { return };
    let Ok(song) = songs::view(songs, id, 0, transposes.get(&id).copied().unwrap_or(0)) else { return };
    for (i, slide) in song.slides.iter().enumerate() {
        out.push_str(&format!("    {}\n", slide.label.clone().unwrap_or_else(|| format!("Slide {}", i + 1))));
        for line in &slide.lines {
            if opts.chords {
                let (chords, lyric) = chord_chart(line);
                if !chords.is_empty() {
                    out.push_str(&format!("    {chords}\n"));
                }
                out.push_str(&format!("    {lyric}\n"));
            } else if !line.text.trim().is_empty() {
                out.push_str(&format!("    {}\n", line.text));
            }
        }
        out.push('\n');
    }
}

/// The whole run sheet. `transposes` holds the key changes chosen for songs (song id -> semitones).
pub fn text(
    events_db: &Connection,
    songs_db: &Connection,
    book_name: &dyn Fn(&str, &str) -> Option<String>,
    event_id: i64,
    opts: &Options,
    transposes: &HashMap<i64, i32>,
) -> Result<String, String> {
    let (name, date) = header(events_db, event_id)?;
    let items = events::list_items(events_db, songs_db, book_name, event_id).map_err(|e| e.to_string())?;
    let mut out = format!("{name}\n");
    if let Some(date) = date {
        out.push_str(&format!("{date}\n"));
    }
    out.push('\n');
    let notes: String = events_db.query_row("SELECT notes FROM events WHERE id=?", [event_id], |r| r.get(0)).unwrap_or_default();
    if !notes.is_empty() {
        out.push_str(&format!("Notes:\n{notes}\n\n"));
    }
    let mut n = 0;
    for item in &items {
        if item.kind == "section" {
            // A section header stands over the items under it and is not numbered.
            out.push_str(&format!("\n== {} ==\n", item.title));
            continue;
        }
        n += 1;
        let mut line = format!("{n}. {}: {}", kind_label(&item.kind), item.title);
        match item.kind.as_str() {
            "song" if !item.missing => {
                if let Some(id) = item.song_id {
                    if let Ok(song) = songs::view(songs_db, id, 0, transposes.get(&id).copied().unwrap_or(0)) {
                        let meter: Vec<String> = [song.key.map(|k| format!("key {k}")), song.tempo.map(|t| format!("{t} BPM")), song.time_signature].into_iter().flatten().collect();
                        let details: Vec<String> = [(!meter.is_empty()).then(|| meter.join(" ")), song.author].into_iter().flatten().collect();
                        if !details.is_empty() {
                            line.push_str(&format!(" ({})", details.join(", ")));
                        }
                    }
                }
            }
            "bible" | "clock" | "timer" => line.push_str(&format!(" ({})", item.subtitle.split(" · ").last().unwrap_or(""))),
            _ => {}
        }
        out.push_str(&line);
        out.push('\n');
        if opts.lyrics {
            match item.kind.as_str() {
                "song" if !item.missing => {
                    out.push('\n');
                    push_song(&mut out, songs_db, item, opts, transposes);
                }
                "slide" => {
                    out.push('\n');
                    for l in item.body.as_deref().unwrap_or("").lines() {
                        out.push_str(&format!("    {l}\n"));
                    }
                    out.push('\n');
                }
                _ => {}
            }
        }
    }
    Ok(out.trim_end().to_string() + "\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::{add_item, create_event, ItemInput};

    fn fixtures() -> (Connection, Connection, i64) {
        let ev = Connection::open_in_memory().unwrap();
        events::open(&ev).unwrap();
        let songs = Connection::open_in_memory().unwrap();
        songs
            .execute_batch(
                "CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT, lang TEXT, body TEXT, author TEXT, key TEXT, tags TEXT, tempo INTEGER, time_signature TEXT, media_url TEXT);
                 INSERT INTO songs (id, title, lang, body, author, key) VALUES (1, 'Amazing Grace', 'en', '#Verse 1
[G]Amazing [C]grace how [G]sweet
[Em]the sound', 'John Newton', 'G');",
            )
            .unwrap();
        let id = create_event(&ev, events::EventInput { name: "Sunday service".into() }).unwrap();
        add_item(&ev, id, ItemInput { kind: "song".into(), song_id: Some(1), ..Default::default() }).unwrap();
        add_item(&ev, id, ItemInput { kind: "slide".into(), body: Some("Welcome\nto church".into()), ..Default::default() }).unwrap();
        add_item(&ev, id, ItemInput { kind: "clock".into(), clock_format: Some("24h".into()), ..Default::default() }).unwrap();
        (ev, songs, id)
    }

    fn run(opts: Options, transposes: &HashMap<i64, i32>) -> String {
        let (ev, songs, id) = fixtures();
        let names = |_: &str, _: &str| None;
        text(&ev, &songs, &names, id, &opts, transposes).unwrap()
    }

    #[test]
    fn the_outline_lists_items_in_order_with_their_details() {
        let out = run(Options { lyrics: false, chords: false }, &HashMap::new());
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines[0], "Sunday service");
        assert!(lines[1].starts_with("20"), "the date follows the name: {}", lines[1]);
        assert_eq!(&lines[3..], &["1. Song: Amazing Grace (key G, John Newton)", "2. Text: Welcome", "3. Clock: Clock (24h)"]);
    }

    #[test]
    fn lyrics_and_slide_text_can_be_included_with_chords_above_the_words() {
        let out = run(Options { lyrics: true, chords: true }, &HashMap::new());
        assert!(out.contains("    Verse 1\n    G       C         G\n    Amazing grace how sweet\n"), "{out}");
        assert!(out.contains("    Em\n    the sound\n"));
        assert!(out.contains("2. Text: Welcome\n\n    Welcome\n    to church\n"));
        let plain = run(Options { lyrics: true, chords: false }, &HashMap::new());
        assert!(plain.contains("    Amazing grace how sweet\n    the sound\n") && !plain.contains("    G "));
    }

    #[test]
    fn songs_are_written_in_the_key_chosen_for_them() {
        let out = run(Options { lyrics: true, chords: true }, &HashMap::from([(1, 2)]));
        assert!(out.contains("(key A, John Newton)"), "{out}");
        assert!(out.contains("    A       D         A\n    Amazing grace how sweet\n"), "{out}");
    }

    #[test]
    fn chords_longer_than_their_words_do_not_run_together() {
        let song = crate::lyrics::slides("[Dsus4]a[D]b[Dmaj7]c");
        let (chords, lyric) = chord_chart(&song[0].lines[0]);
        assert_eq!(chords, "Dsus4 D Dmaj7");
        assert_eq!(lyric.replace(' ', ""), "abc"); // only spaces were added to the words
        assert!(crate::lyrics::slides("[C]one").len() == 1);
    }
}
