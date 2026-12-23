//! Songs from other apps and from text files: OpenLP (its OpenLyrics XML export or its song database), OpenSong, VerseView (its XML export
//! or its `songs.db`), plain text or chord sheets, and our own `.wbsongs`. Each file is turned into `FileSong`s, which are previewed first and then added with
//! the same rules as a songs file (see `song_file`).

use crate::bible_import::{attr, decode_entities, language_code};
use crate::db::nfc;
use crate::song_file::{self, FileSong, ImportResult, Verdict};
use crate::songs;
use crate::{chord_sheet, err, lyrics, Dbs};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::Path;
use tauri::{Emitter, Manager};

/// A single song file bigger than this is not a song.
const MAX_SONG_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    OpenLp,
    OpenSong,
    VerseView,
    Text,
    WorshipBeam,
}

#[derive(Serialize, Debug)]
pub struct PreviewSong {
    title: String,
    lang: String,
    author: Option<String>,
    /// Lyrics without tags and chords, for the preview and the Latin spelling.
    text: String,
    /// "new", "library" (already there), "repeated" (in these files) or "invalid"
    status: &'static str,
    /// For a repeated song, the index of the copy that is kept.
    repeat_of: Option<usize>,
    problem: Option<String>,
    /// The song brings its own transliteration, so no automatic one is needed for search.
    has_translit: bool,
    /// It is already in the library, where it has no tags and these files give it some.
    adds_tags: bool,
}

#[derive(Serialize, Debug)]
pub struct FileError {
    file: String,
    reason: String,
}

#[derive(Serialize, Debug)]
pub struct Preview {
    songs: Vec<PreviewSong>,
    errors: Vec<FileError>,
    /// What was read, to be handed back when importing.
    fingerprint: String,
}

// ----- reading files -----

/// UTF-8, or UTF-16 with a byte order mark (what Windows Notepad calls "Unicode").
fn decode(bytes: &[u8]) -> Result<String, String> {
    let bad = || "The text is not UTF-8 or UTF-16. Save the file as UTF-8 and try again.".to_string();
    let utf16 = |rest: &[u8], from: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = rest.as_chunks::<2>().0.iter().map(|p| from(*p)).collect();
        String::from_utf16(&units).map_err(|_| bad())
    };
    let text = match bytes {
        [0xff, 0xfe, rest @ ..] => utf16(rest, u16::from_le_bytes)?,
        [0xfe, 0xff, rest @ ..] => utf16(rest, u16::from_be_bytes)?,
        _ => std::str::from_utf8(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes)).map_err(|_| bad())?.to_string(),
    };
    if text.contains('\0') {
        return Err("This is not a text file.".into());
    }
    Ok(text.replace("\r\n", "\n").replace('\r', "\n"))
}

// ----- a small XML reader -----

enum Xml<'a> {
    /// Local name, the whole start tag (for `attr`), whether it closes itself.
    Start(&'a str, &'a str, bool),
    End(&'a str),
    Text(String),
}

fn local_name(tag: &str) -> &str {
    let name = tag.split_whitespace().next().unwrap_or("");
    name.rsplit(':').next().unwrap_or(name)
}

fn xml_events(xml: &str) -> Result<Vec<Xml<'_>>, String> {
    let broken = || "The XML in this file is cut off or damaged.".to_string();
    let mut out = Vec::new();
    let mut rest = xml;
    while !rest.is_empty() {
        let lt = rest.find('<').unwrap_or(rest.len());
        if lt > 0 {
            out.push(Xml::Text(decode_entities(&rest[..lt])));
        }
        rest = &rest[lt..];
        if rest.is_empty() {
            break;
        }
        if let Some(body) = rest.strip_prefix("<!--") {
            rest = &body[body.find("-->").ok_or_else(broken)? + 3..];
            continue;
        }
        if let Some(body) = rest.strip_prefix("<![CDATA[") {
            let end = body.find("]]>").ok_or_else(broken)?;
            out.push(Xml::Text(body[..end].to_string()));
            rest = &body[end + 3..];
            continue;
        }
        // The end of the tag: a '>' that is not inside a quoted attribute value.
        let mut quote = None;
        let end = rest.char_indices().skip(1).find_map(|(i, c)| match (quote, c) {
            (Some(q), c) => {
                if c == q {
                    quote = None;
                }
                None
            }
            (None, '"' | '\'') => {
                quote = Some(c);
                None
            }
            (None, '>') => Some(i),
            _ => None,
        });
        let end = end.ok_or_else(broken)?;
        let tag = &rest[1..end];
        rest = &rest[end + 1..];
        if tag.starts_with(['?', '!']) {
            continue;
        }
        if let Some(name) = tag.strip_prefix('/') {
            out.push(Xml::End(local_name(name)));
        } else {
            let body = tag.trim_end_matches('/');
            out.push(Xml::Start(local_name(body), body, tag.ends_with('/')));
        }
    }
    Ok(out)
}

// ----- stanza names -----

/// The short stanza names both OpenLyrics and OpenSong use (`v1`, `C`, `b2`) -> "Verse 1", "Chorus", "Bridge 2".
fn stanza_label(code: &str) -> String {
    let code = code.trim();
    let mut chars = code.chars();
    let Some(first) = chars.next() else { return String::new() };
    let number = chars.as_str().trim();
    // Anything but a letter with an optional number ("v1", "v1a") is already a name.
    if !(number.is_empty() || number.starts_with(|c: char| c.is_ascii_digit())) {
        return code.to_string();
    }
    let name = match first.to_ascii_lowercase() {
        'v' => "Verse",
        'c' => "Chorus",
        'p' => "Pre-Chorus",
        'b' => "Bridge",
        't' => "Tag",
        'i' => "Intro",
        'e' => "Ending",
        'o' => "Other",
        _ => return code.to_string(),
    };
    if number.is_empty() { name.into() } else { format!("{name} {number}") }
}

fn stanza(label: &str, lines: &[String]) -> String {
    // A blank line would split the stanza, and a lyric starting with '#' would read as a tag.
    let lines = lines.iter().map(|l| l.trim_end()).filter(|l| !l.trim().is_empty()).map(|l| l.trim_start_matches('#'));
    let body = lines.collect::<Vec<_>>().join("\n");
    match (label.is_empty(), body.is_empty()) {
        (_, true) => String::new(),
        (true, false) => body,
        (false, false) => format!("#{label}\n{body}"),
    }
}

// ----- OpenLP (OpenLyrics) -----

/// A chord of OpenLyrics 0.8 (`name="Dm7"`) or 0.9 (`root="D" structure="min7" bass="F"`).
fn openlyrics_chord(tag: &str) -> Option<String> {
    let name = attr(tag, "name").or_else(|| {
        let root = attr(tag, "root")?;
        let structure = attr(tag, "structure").unwrap_or_default();
        let kind = match structure.as_str() {
            "maj" => String::new(),
            "min" => "m".into(),
            "dom7" => "7".into(),
            s => match s.strip_prefix("min") {
                Some(rest) => format!("m{rest}"),
                None => s.to_string(),
            },
        };
        let bass = attr(tag, "bass").map(|b| format!("/{b}")).unwrap_or_default();
        Some(format!("{root}{kind}{bass}"))
    })?;
    lyrics::is_chord(&name).then_some(name)
}

struct Verse {
    name: String,
    lang: String,
    translit: bool,
    lines: Vec<String>,
}

fn openlyrics(xml: &str) -> Result<FileSong, String> {
    let mut song = FileSong::default();
    let mut authors: Vec<String> = Vec::new();
    let mut themes: Vec<(String, String)> = Vec::new(); // (language, theme)
    let mut theme_lang = String::new();
    let mut order = String::new();
    let mut verses: Vec<Verse> = Vec::new();
    let mut path: Vec<&str> = Vec::new();
    let mut text = String::new(); // the open title, author, key or verse order
    let mut line = String::new(); // lyrics of the open <lines>
    let (mut is_song, mut in_lines, mut skip) = (false, false, 0u32);

    for event in xml_events(xml)? {
        match event {
            Xml::Start(name, tag, closed) => {
                match name {
                    "song" if path.is_empty() => {
                        is_song = tag.contains("openlyrics") || attr(tag, "version").is_some();
                        song.lang = attr(tag, "xml:lang").unwrap_or_default();
                    }
                    "verse" => verses.push(Verse {
                        name: attr(tag, "name").unwrap_or_default(),
                        lang: attr(tag, "lang").unwrap_or_default(),
                        translit: attr(tag, "translit").is_some(),
                        lines: Vec::new(),
                    }),
                    "lines" => {
                        in_lines = !closed;
                        line.clear();
                    }
                    "br" if in_lines => line.push('\n'),
                    "chord" if in_lines && skip == 0 => {
                        if let Some(c) = openlyrics_chord(tag) {
                            line.push_str(&format!("[{c}]"));
                        }
                    }
                    "comment" if !closed => skip += 1,
                    "theme" => {
                        theme_lang = attr(tag, "lang").unwrap_or_default();
                        text.clear();
                    }
                    "title" | "author" | "key" | "tempo" | "timeSignature" | "verseOrder" => text.clear(),
                    _ => {}
                }
                if !closed {
                    path.push(name);
                }
            }
            Xml::Text(t) => {
                if in_lines {
                    if skip == 0 {
                        // Line breaks in the file are only layout: a new lyric line is a <br/>.
                        line.push_str(&t.replace(['\n', '\t'], " "));
                    }
                } else if matches!(path.last(), Some(&("title" | "author" | "key" | "tempo" | "timeSignature" | "verseOrder" | "theme"))) {
                    text.push_str(&t);
                }
            }
            Xml::End(name) => {
                path.pop();
                let value = text.trim();
                match name {
                    "title" if song.title.is_empty() => song.title = value.to_string(),
                    "author" if !value.is_empty() && !authors.iter().any(|a| a == value) => authors.push(value.to_string()),
                    "key" => song.key = Some(value.to_string()),
                    "tempo" => song.tempo = beats(value),
                    "timeSignature" => song.time_signature = meter(value),
                    "theme" => themes.push((theme_lang.clone(), value.to_string())),
                    "verseOrder" => order = value.to_string(),
                    "comment" => skip = skip.saturating_sub(1),
                    "lines" => {
                        in_lines = false;
                        if let Some(v) = verses.last_mut() {
                            v.lines.extend(line.split('\n').map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")));
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    if !is_song {
        return Err("This is not an OpenLyrics song. In OpenLP, use File > Export > Song.".into());
    }
    song.author = (!authors.is_empty()).then(|| authors.join(", "));

    // Stanzas follow the song's verse order (each once: a repeat is one key press while presenting).
    let place = |name: &str| order.split_whitespace().position(|n| n.eq_ignore_ascii_case(name)).unwrap_or(usize::MAX);
    verses.sort_by_key(|v| place(&v.name));
    // One language per song: translations are left out, and a transliteration becomes the stanza's `~` lines.
    let tagged: Vec<&str> = verses.iter().filter(|v| !v.translit && !v.lang.is_empty()).map(|v| v.lang.as_str()).collect();
    let main_lang = tagged.iter().find(|l| **l == song.lang).or(tagged.first()).map(|l| l.to_string()).unwrap_or_default();
    // Of the verses sharing a name, the one in the main language wins, then one without a language, then the first: a
    // translation is left out, but a verse that only exists once is never lost.
    let rank = |v: &Verse| if v.lang == main_lang { 0 } else if v.lang.is_empty() { 1 } else { 2 };
    let chosen = |i: usize, v: &Verse| {
        v.name.is_empty() || verses.iter().enumerate().filter(|(_, o)| !o.translit && o.name == v.name).min_by_key(|(j, o)| (rank(o), *j)).is_some_and(|(j, _)| j == i)
    };
    let stanzas: Vec<String> = verses
        .iter()
        .enumerate()
        .filter(|(i, v)| !v.translit && chosen(*i, v))
        .map(|(_, v)| {
            let mut lines = v.lines.clone();
            if let Some(t) = verses.iter().find(|t| t.translit && t.name == v.name) {
                lines.extend(t.lines.iter().filter(|l| !l.is_empty()).map(|l| format!("~{l}")));
            }
            stanza(&stanza_label(&v.name), &lines)
        })
        .filter(|s| !s.is_empty())
        .collect();
    if !main_lang.is_empty() {
        song.lang = main_lang;
    }
    // A translated theme is the same tag again: those of one language are taken, the song's own where there is one.
    let ours = |l: &str| l.is_empty() || l == song.lang;
    let other = themes.iter().find(|(l, _)| !l.is_empty()).map(|(l, _)| l.clone()).unwrap_or_default();
    let any_ours = themes.iter().any(|(l, _)| ours(l));
    let picked: Vec<&str> = themes.iter().filter(|(l, _)| if any_ours { ours(l) } else { *l == other }).map(|(_, t)| t.as_str()).collect();
    song.tags = songs::clean_tags(&picked.join(","));
    song.body = stanzas.join("\n\n");
    Ok(song)
}

// ----- OpenLP's database -----

/// OpenLP allows several chords in one pair of brackets, and German note names, where H is B. Both become the app's
/// chords; anything else in brackets stays as it is.
fn openlp_chords(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some((before, after)) = rest.split_once('[') {
        out.push_str(before);
        let Some((inner, tail)) = after.split_once(']').filter(|(inner, _)| !inner.contains('[')) else {
            out.push('[');
            rest = after;
            continue;
        };
        let chords: Vec<String> = inner
            .split_whitespace()
            .map(|c| {
                let english = match c.strip_prefix('H') {
                    Some(r) => format!("B{r}"),
                    None => c.to_string(),
                };
                english.replace("/H", "/B")
            })
            .collect();
        if !chords.is_empty() && chords.iter().all(|c| lyrics::is_chord(c)) {
            out.push_str(&chords.iter().map(|c| format!("[{c}]")).collect::<Vec<_>>().join(" "));
        } else {
            out.push_str(&format!("[{inner}]"));
        }
        rest = tail;
    }
    out.push_str(rest);
    out
}

/// The label a first line spells out ("CHORUS:", "[Verse 2]", "Verse: 1", "Chorus2"), if it is only a label.
fn written_label(line: &str) -> Option<String> {
    let bare = line.trim().trim_matches(|c: char| "[](){}:.*- ".contains(c)).replace(':', " ");
    // "Chorus2" -> "Chorus 2"
    let digits = bare.find(|c: char| c.is_ascii_digit()).unwrap_or(bare.len());
    let (word, number) = bare.split_at(digits);
    if word.trim().is_empty() {
        return None;
    }
    lyrics::tidy_pasted(format!("{} {number}", word.trim()).trim()).strip_prefix('#').map(String::from)
}

/// The stanzas of a song in OpenLP's database: `<verse type="c" label="1">` elements.
fn openlp_stanzas(xml: &str, order: &str) -> Result<String, String> {
    // Very old databases hold plain text.
    if !xml.trim_start().starts_with('<') {
        return Ok(lyrics::tidy_pasted(xml));
    }
    let mut verses: Vec<(String, String, String)> = Vec::new(); // type, number, text
    let mut open = false;
    for event in xml_events(xml)? {
        match event {
            Xml::Start("verse", tag, closed) => {
                verses.push((attr(tag, "type").unwrap_or_default(), attr(tag, "label").unwrap_or_default(), String::new()));
                open = !closed;
            }
            Xml::End("verse") => open = false,
            Xml::Text(t) if open => {
                if let Some(v) = verses.last_mut() {
                    v.2.push_str(&t);
                }
            }
            _ => {}
        }
    }
    let place = |kind: &str, number: &str| {
        let name = format!("{kind}{number}");
        order.split_whitespace().position(|n| n.eq_ignore_ascii_case(&name)).unwrap_or(usize::MAX)
    };
    verses.sort_by_key(|v| place(&v.0, &v.1));
    let stanzas: Vec<String> = verses
        .iter()
        .map(|(kind, number, text)| {
            // The only chorus (or bridge ...) of a song needs no number.
            let only = !kind.eq_ignore_ascii_case("v") && verses.iter().filter(|v| v.0 == *kind).count() == 1;
            let mut label = stanza_label(&format!("{kind}{}", if only { "" } else { number }));
            // `[-]` and `[---]` are places where OpenLP may split a slide; formatting tags such as `{r}` are not words.
            let mut lines: Vec<String> = text
                .lines()
                .map(str::trim)
                .filter(|l| !(l.starts_with("[-") && l.ends_with("-]") || *l == "[-]"))
                .map(|l| openlp_chords(&strip_format_tags(l)))
                .filter(|l| !l.is_empty())
                .collect();
            // Many songs also write the label as the first line: it is not sung, and it may say what the stanza really is.
            if let Some(written) = lines.first().and_then(|l| written_label(l)) {
                lines.remove(0);
                let word = |l: &str| l.split(' ').next().unwrap_or("").to_string();
                let bare_verse = written.starts_with("Verse") && !text.trim().lines().next().is_some_and(|l| l.contains(|c: char| c.is_ascii_digit()));
                if !bare_verse && word(&written) != word(&label) {
                    label = written;
                }
            }
            stanza(&label, &lines)
        })
        .filter(|s| !s.is_empty())
        .collect();
    Ok(stanzas.join("\n\n"))
}

fn strip_format_tags(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some((before, after)) = rest.split_once('{') {
        out.push_str(before);
        match after.split_once('}').filter(|(tag, _)| tag.len() <= 5 && tag.trim_start_matches('/').chars().all(|c| c.is_ascii_alphanumeric())) {
            Some((_, tail)) => rest = tail,
            None => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// OpenLP's own `songs.sqlite`, opened for reading only.
fn openlp_db(path: &Path) -> Result<Vec<FileSong>, String> {
    let bad = |_| "This is not an OpenLP song database.".to_string();
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(bad)?;
    // Authors live in their own table.
    let mut authors: HashMap<i64, Vec<String>> = HashMap::new();
    let mut st = conn.prepare("SELECT s.song_id, a.display_name FROM authors_songs s JOIN authors a ON a.id = s.author_id ORDER BY s.song_id, a.id").map_err(bad)?;
    let mut rows = st.query([]).map_err(bad)?;
    while let Some(row) = rows.next().map_err(bad)? {
        let names = authors.entry(row.get(0).map_err(bad)?).or_default();
        if let Ok(name) = row.get::<_, String>(1) {
            // One author listed for both words and music is named once.
            if !name.trim().is_empty() && !names.contains(&name) {
                names.push(name);
            }
        }
    }
    // Topics are OpenLP's tags. A database without their tables still imports.
    let mut topics: HashMap<i64, Vec<String>> = HashMap::new();
    if let Ok(mut st) = conn.prepare("SELECT s.song_id, t.name FROM songs_topics s JOIN topics t ON t.id = s.topic_id ORDER BY s.song_id, t.name") {
        let mut rows = st.query([]).map_err(bad)?;
        while let Some(row) = rows.next().map_err(bad)? {
            if let Ok(name) = row.get::<_, String>(1) {
                topics.entry(row.get(0).map_err(bad)?).or_default().push(name);
            }
        }
    }
    let mut st = conn.prepare("SELECT * FROM songs ORDER BY id").map_err(bad)?;
    let columns: Vec<String> = st.column_names().iter().map(|c| c.to_ascii_lowercase()).collect();
    if !["id", "title", "lyrics"].iter().all(|n| columns.iter().any(|c| c == n)) {
        return Err("This is not an OpenLP song database.".into());
    }
    let at = |name: &str| columns.iter().position(|c| c == name);
    let mut rows = st.query([]).map_err(bad)?;
    let mut songs = Vec::new();
    while let Some(row) = rows.next().map_err(bad)? {
        let text = |name: &str| at(name).and_then(|i| row.get::<_, Option<String>>(i).ok().flatten()).unwrap_or_default();
        // Songs OpenLP only keeps for an open service are not part of the library.
        if at("temporary").is_some_and(|i| row.get::<_, Option<bool>>(i).ok().flatten() == Some(true)) {
            continue;
        }
        let id: i64 = row.get(at("id").unwrap_or(0)).map_err(bad)?;
        let (body, problem) = match openlp_stanzas(&text("lyrics"), &text("verse_order")) {
            Ok(body) => (body, None),
            Err(e) => (String::new(), Some(e)),
        };
        songs.push(FileSong {
            title: text("title"),
            body,
            problem,
            author: authors.get(&id).map(|a| a.join(", ")),
            tags: topics.get(&id).and_then(|t| songs::clean_tags(&t.join(","))),
            match_lyrics: true,
            ..Default::default()
        });
    }
    Ok(songs)
}

// ----- OpenSong -----

/// OpenSong lyrics: `[V1]` starts a stanza, `.` lines are chords placed above the next lyric line (which starts with a
/// space), `;` lines are comments, and lines starting with a digit are several verses written under one set of chords.
fn opensong_lyrics(text: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut code = String::new();
    // The open section's lines, one list per verse number ("" for unnumbered lines).
    let mut parts: Vec<(String, Vec<String>)> = Vec::new();
    let mut chords: Option<String> = None;

    fn push(parts: &mut Vec<(String, Vec<String>)>, number: &str, line: String) {
        match parts.iter_mut().find(|p| p.0 == number) {
            Some(p) => p.1.push(line),
            None => parts.push((number.to_string(), vec![line])),
        }
    }
    fn flush(out: &mut Vec<String>, code: &str, parts: &mut Vec<(String, Vec<String>)>) {
        for (number, lines) in parts.drain(..) {
            let s = stanza(&stanza_label(&format!("{code}{number}")), &lines);
            if !s.is_empty() {
                out.push(s);
            }
        }
    }
    // A chord line with no lyric under it (an instrumental line) stays as chords.
    fn lone(parts: &mut Vec<(String, Vec<String>)>, chords: &mut Option<String>) {
        if let Some(found) = chords.take().and_then(|c| chord_sheet::chord_columns(&c)) {
            push(parts, "", found.iter().map(|(_, c)| format!("[{c}]")).collect::<Vec<_>>().join(" "));
        }
    }

    let mut used = false; // the pending chords were already placed over a numbered line
    for raw in text.lines() {
        let line = raw.trim_end();
        let header = line.trim().strip_prefix('[').and_then(|l| l.strip_suffix(']'));
        if let Some(name) = header {
            if !used {
                lone(&mut parts, &mut chords);
            }
            chords = None;
            flush(&mut out, &code, &mut parts);
            code = name.to_string();
        } else if let Some(c) = line.strip_prefix('.') {
            if !used {
                lone(&mut parts, &mut chords);
            }
            chords = Some(c.to_string());
            used = false;
        } else if line.starts_with(';') || line.starts_with("---") {
            continue;
        } else if line.trim().is_empty() || line.trim().chars().all(|c| c == '|') {
            if !used {
                lone(&mut parts, &mut chords);
            }
            chords = None;
            // A slide break inside a section starts a new stanza with the same name.
            flush(&mut out, &code, &mut parts);
        } else {
            let numbered = line.starts_with(|c: char| c.is_ascii_digit());
            let number = if numbered { &line[..1] } else { "" };
            let lyric = if numbered || line.starts_with(' ') { &line[1..] } else { line };
            let merged = match chords.as_deref().and_then(chord_sheet::chord_columns) {
                Some(found) => chord_sheet::merge(&found, lyric),
                None => lyric.to_string(),
            };
            // `_` pads a word under its chords; `|` marks a place to break the line.
            push(&mut parts, number, merged.replace(['_', '|'], "").trim().to_string());
            if numbered {
                used = true;
            } else {
                chords = None;
                used = false;
            }
        }
    }
    if !used {
        lone(&mut parts, &mut chords);
    }
    flush(&mut out, &code, &mut parts);
    out.join("\n\n")
}

fn opensong(xml: &str) -> Result<FileSong, String> {
    let mut song = FileSong::default();
    let mut lyrics_text = String::new();
    let mut theme = String::new();
    let mut path: Vec<&str> = Vec::new();
    let mut is_song = false;
    for event in xml_events(xml)? {
        match event {
            Xml::Start(name, _, closed) => {
                is_song |= path.is_empty() && name == "song";
                if !closed {
                    path.push(name);
                }
            }
            Xml::End(_) => {
                path.pop();
            }
            Xml::Text(t) => match path.as_slice() {
                ["song", "title"] => song.title.push_str(t.trim()),
                ["song", "author"] => song.author.get_or_insert_default().push_str(t.trim()),
                ["song", "key"] => song.key.get_or_insert_default().push_str(t.trim()),
                ["song", "tempo"] => song.tempo = beats(&t),
                ["song", "time_sig"] => song.time_signature = meter(&t),
                ["song", "lyrics"] => lyrics_text.push_str(&t),
                ["song", "theme"] => theme.push_str(&t),
                _ => {}
            },
        }
    }
    if !is_song || lyrics_text.trim().is_empty() {
        return Err("This is not an OpenSong song.".into());
    }
    song.body = opensong_lyrics(&lyrics_text);
    song.tags = songs::clean_tags(&theme.replace(';', ","));
    Ok(song)
}

// ----- VerseView -----

/// Fonts that draw an Indian script over Latin letter codes. Text typed for them is not Unicode.
const OLD_FONTS: [&str; 10] = ["tamil bible", "tamil-ananthi", "shusha", "kruti", "nudi", "jc_hindi", "ml-tt", "ml-nila", "ml_tt", "bamini"];

/// A song as VerseView stores it: the same fields in its XML export and its database.
#[derive(Default)]
struct VvSong {
    name: String,
    native_name: String,
    category: String,
    font: String,
    lyrics: String,
    /// The lyrics in English letters, slide for slide.
    romanized: String,
    key: String,
    copyright: String,
    tags: String,
}

impl VvSong {
    fn set(&mut self, field: &str, value: String) {
        // The database holds the word "null" where there is nothing.
        let value = if value.trim() == "null" { String::new() } else { value };
        let slot = match field {
            "name" => &mut self.name,
            "name2" | "title2" => &mut self.native_name,
            "category" | "cat" => &mut self.category,
            "font" => &mut self.font,
            "slide" | "lyrics" => &mut self.lyrics,
            "slide2" | "lyrics2" => &mut self.romanized,
            "key" => &mut self.key,
            "tags" => &mut self.tags,
            "copyright" | "copy" => &mut self.copyright,
            _ => return,
        };
        slot.push_str(&value);
    }
}

/// Replaces a tag such as `<BR>`, in any mix of capitals, with `with`.
fn replace_tag(text: &str, tag: &str, with: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    for (at, found) in lower.match_indices(tag) {
        out.push_str(&text[from..at]);
        out.push_str(with);
        from = at + found.len();
    }
    out.push_str(&text[from..]);
    out
}

/// The slides that have words, each as its lines.
fn vv_slides(text: &str) -> Vec<Vec<String>> {
    replace_tag(text, "<slide>", "\u{1}")
        .split('\u{1}')
        .map(|slide| replace_tag(slide, "<br>", "\n").lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect::<Vec<_>>())
        .filter(|lines| !lines.is_empty())
        .collect()
}

/// "2 words", "2. words" or "2) words" -> (2, "words"): how VerseView songs number their verses.
fn verse_number(line: &str) -> Option<(u32, &str)> {
    let rest = line.trim_start_matches(|c: char| c.is_ascii_digit());
    let digits = &line[..line.len() - rest.len()];
    let number = digits.parse().ok().filter(|n| (1..=30).contains(n))?;
    let text = match rest.strip_prefix(['.', ')']) {
        Some(t) => t,
        None if rest.is_empty() || rest.starts_with(char::is_whitespace) => rest,
        None => return None,
    };
    Some((number, text.trim_start()))
}

/// Takes the label off a slide ("2 words", or a line saying only "Chorus:") and returns it.
fn take_label(lines: &mut Vec<String>) -> Option<String> {
    let first = lines.first()?;
    if let Some((n, text)) = verse_number(first) {
        let text = text.to_string();
        if text.is_empty() {
            lines.remove(0);
        } else {
            lines[0] = text;
        }
        return Some(format!("Verse {n}"));
    }
    // The shared label reader knows the words; "ch" is VerseView users' short form.
    let bare = first.trim_end_matches([':', ' ']);
    let label = if bare.eq_ignore_ascii_case("ch") { Some("Chorus".to_string()) } else { lyrics::tidy_pasted(first).strip_prefix('#').map(String::from) };
    if label.is_some() {
        lines.remove(0);
    }
    label
}

fn vv_song(v: VvSong) -> FileSong {
    let title = [&v.name, &v.native_name].into_iter().find(|t| !t.trim().is_empty()).cloned().unwrap_or_default();
    let mut slides = vv_slides(&v.lyrics);
    let words = slides.iter().flatten().map(String::as_str).collect::<Vec<_>>().join("\n");
    let indic = script_language(&words);
    let old_font = indic.is_none() && OLD_FONTS.iter().any(|f| v.font.to_lowercase().contains(f));
    let mut romanized = vv_slides(&v.romanized);
    // The romanized slides are only used when they pair up with the lyrics, and when the lyrics are not Latin already.
    if indic.is_none() || romanized.len() != slides.len() {
        romanized.clear();
    }
    let stanzas: Vec<String> = slides
        .iter_mut()
        .enumerate()
        .map(|(i, lines)| {
            let label = take_label(lines).unwrap_or_default();
            if let Some(latin) = romanized.get_mut(i).filter(|_| !lines.is_empty()) {
                take_label(latin);
                lines.extend(latin.iter().map(|l| format!("~{l}")));
            }
            stanza(&label, lines)
        })
        .filter(|s| !s.is_empty())
        .collect();
    // A category such as "VV Tamil 2021" or "Spanish" names the language of songs written in Latin letters.
    // Only whole names count: short words such as "or" and "it" are also language codes.
    let lang = v
        .category
        .split(|c: char| !c.is_alphabetic())
        .filter(|word| word.len() > 3)
        .map(language_code)
        .find(|c| !c.is_empty())
        .unwrap_or("")
        .to_string();
    FileSong {
        title,
        lang,
        body: stanzas.join("\n\n"),
        author: Some(v.copyright),
        key: Some(v.key),
        tags: songs::clean_tags(&v.tags),
        problem: old_font.then(|| format!("Typed for the old font \"{}\", which is not Unicode, so it would show as scrambled letters.", v.font.trim())),
        match_lyrics: true,
        ..Default::default()
    }
}

fn verseview_xml(xml: &str) -> Result<Vec<FileSong>, String> {
    let mut songs = Vec::new();
    let mut song: Option<VvSong> = None;
    let mut field: Option<&str> = None;
    let mut is_export = false;
    for event in xml_events(xml)? {
        match event {
            // Only the export's own tags count: a <BR> or <slide> inside the lyrics is part of the CDATA text.
            Xml::Start(name, _, closed) => match (name, &song) {
                ("songDB", _) => is_export = true,
                ("song", None) => song = Some(VvSong::default()),
                (_, Some(_)) if !closed => field = Some(name),
                _ => {}
            },
            Xml::End(name) => {
                if name == "song" {
                    songs.extend(song.take().map(vv_song));
                }
                field = None;
            }
            Xml::Text(t) => {
                if let (Some(s), Some(f)) = (song.as_mut(), field) {
                    s.set(f, t);
                }
            }
        }
    }
    if !is_export {
        return Err("This is not a VerseView song export.".into());
    }
    Ok(songs)
}

/// VerseView's own `songs.db`, opened for reading only.
fn verseview_db(path: &Path) -> Result<Vec<FileSong>, String> {
    let bad = |_| "This is not a VerseView song database.".to_string();
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(bad)?;
    let mut st = conn.prepare("SELECT * FROM sm ORDER BY id").map_err(bad)?;
    // Versions of VerseView differ in which columns they have, so each is taken by name if it is there.
    let columns: Vec<String> = st.column_names().iter().map(|c| c.to_ascii_lowercase()).collect();
    if !["name", "lyrics"].iter().all(|n| columns.iter().any(|c| c == n)) {
        return Err("This is not a VerseView song database.".into());
    }
    let mut rows = st.query([]).map_err(bad)?;
    let mut songs = Vec::new();
    while let Some(row) = rows.next().map_err(bad)? {
        let mut v = VvSong::default();
        for (i, column) in columns.iter().enumerate() {
            if let Ok(Some(value)) = row.get::<_, Option<String>>(i) {
                v.set(column, value);
            }
        }
        songs.push(vv_song(v));
    }
    Ok(songs)
}

// ----- text files -----

/// The beats per minute in a tempo such as "100" or "100 bpm". A word such as "Moderate" is none.
fn beats(text: &str) -> Option<i64> {
    text.split_whitespace().next()?.parse().ok()
}

/// A time signature such as "6/8".
fn meter(text: &str) -> Option<String> {
    let (a, b) = text.trim().split_once('/')?;
    (a.parse::<u8>().is_ok() && b.parse::<u8>().is_ok()).then(|| text.trim().to_string())
}

/// The value of a ChordPro directive such as `{title: Grace}`.
fn directive_value<'a>(text: &'a str, names: &[&str]) -> Option<&'a str> {
    text.lines().find_map(|l| {
        let (name, value) = l.trim().strip_prefix('{')?.strip_suffix('}')?.split_once(':')?;
        names.contains(&name.trim().to_ascii_lowercase().as_str()).then(|| value.trim())
    })
}

/// One song per text file: lyrics or a chord sheet, with stanzas separated by blank lines.
fn text_song(text: &str) -> FileSong {
    FileSong {
        title: directive_value(text, &["title", "t"]).unwrap_or_default().to_string(),
        author: directive_value(text, &["artist", "author", "composer"]).map(String::from),
        key: directive_value(text, &["key"]).map(String::from),
        tempo: directive_value(text, &["tempo"]).and_then(beats),
        time_signature: directive_value(text, &["time"]).and_then(meter),
        body: lyrics::tidy_pasted(&chord_sheet::convert(text)),
        ..Default::default()
    }
}

// ----- language -----

/// The language of the script most of the letters are in, for scripts that point to one language.
fn script_language(text: &str) -> Option<&'static str> {
    const SCRIPTS: [(u32, u32, &str); 11] = [
        (0x0900, 0x097f, "hi"), (0x0980, 0x09ff, "bn"), (0x0a00, 0x0a7f, "pa"), (0x0a80, 0x0aff, "gu"),
        (0x0b00, 0x0b7f, "or"), (0x0b80, 0x0bff, "ta"), (0x0c00, 0x0c7f, "te"), (0x0c80, 0x0cff, "kn"),
        (0x0d00, 0x0d7f, "ml"), (0x0d80, 0x0dff, "si"), (0x0600, 0x06ff, "ar"),
    ];
    let mut counts = [0usize; SCRIPTS.len()];
    let mut latin = 0;
    for c in text.chars() {
        let n = c as u32;
        if c.is_ascii_alphabetic() {
            latin += 1;
        } else if let Some(i) = SCRIPTS.iter().position(|s| (s.0..=s.1).contains(&n)) {
            counts[i] += 1;
        }
    }
    let (i, &most) = counts.iter().enumerate().max_by_key(|c| *c.1)?;
    // Chords and the odd English line must not outvote the lyrics, but a few borrowed words do not make a song Indic.
    (most > 0 && most * 4 >= latin).then(|| SCRIPTS[i].2)
}

/// The chosen language; otherwise what the script says, then what the file says, then English.
fn language(chosen: Option<&str>, declared: &str, text: &str) -> String {
    if let Some(l) = chosen.filter(|l| !l.is_empty()) {
        return l.to_string();
    }
    // A well-formed code the app has no name for ("ro", "cs") is still what the file says.
    let code = declared.split(['-', '_']).next().unwrap_or("").trim().to_ascii_lowercase();
    let declared = match language_code(&code) {
        "" if (2..=3).contains(&code.len()) && code.chars().all(|c| c.is_ascii_alphabetic()) && !["und", "mul", "zxx"].contains(&code.as_str()) => code.as_str(),
        known => known,
    };
    match script_language(text) {
        // Assamese is written in the Bengali script.
        Some("bn") if declared == "as" => declared.into(),
        // Devanagari and Arabic script are shared by several languages: the file knows better.
        Some("hi") if matches!(declared, "mr" | "ne" | "sa") => declared.into(),
        Some("ar") if matches!(declared, "ur" | "fa") => declared.into(),
        Some(l) => l.into(),
        None if !declared.is_empty() => declared.into(),
        None => "en".into(),
    }
}

// ----- progress -----

/// Songs between two progress reports: often enough to see it move, rarely enough to cost nothing.
const REPORT_EVERY: usize = 50;

#[derive(Serialize, Clone)]
struct Progress {
    /// "reading" (files), "checking" or "adding" (songs)
    stage: &'static str,
    done: usize,
    total: usize,
}

fn report(app: &tauri::AppHandle, stage: &'static str, done: usize, total: usize) {
    let _ = app.emit_to("main", "songs:import-progress", Progress { stage, done, total });
}

// ----- the commands -----

fn read_file(source: Source, path: &Path, chosen: Option<&str>) -> Result<Vec<FileSong>, String> {
    if !path.is_absolute() {
        return Err("The file could not be read.".into());
    }
    let info = std::fs::metadata(path).map_err(|_| "The file could not be read.".to_string())?;
    if !info.is_file() {
        return Err("This is a folder. Choose the song files inside it.".into());
    }
    // A whole library in one file, or one song.
    let database = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("sqlite"));
    let library = matches!(source, Source::WorshipBeam | Source::VerseView) || (source == Source::OpenLp && database);
    let limit = if library { song_file::MAX_FILE_BYTES } else { MAX_SONG_BYTES };
    if info.len() > limit {
        return Err(if library { "The file is too big to be a songs file." } else { "The file is too big to be a song." }.into());
    }
    let bytes = std::fs::read(path).map_err(|_| "The file could not be read.".to_string())?;
    let is_database = bytes.starts_with(b"SQLite format 3\0");
    let mut found = match source {
        Source::VerseView if is_database => verseview_db(path)?,
        Source::OpenLp if is_database => openlp_db(path)?,
        _ => {
            let text = decode(&bytes)?;
            match source {
                Source::WorshipBeam => return song_file::parse(&text),
                Source::VerseView => verseview_xml(&text)?,
                Source::OpenLp => vec![openlyrics(&text)?],
                Source::OpenSong => vec![opensong(&text)?],
                Source::Text => vec![text_song(&text)],
            }
        }
    };
    for song in &mut found {
        // A file with one song may leave the title to the file name.
        if song.title.trim().is_empty() && !library {
            song.title = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        }
        // File names from macOS can arrive decomposed.
        song.title = nfc(song.title.trim());
        song.body = nfc(&song.body);
        song.author = song.author.take().filter(|a| !a.trim().is_empty());
        song.key = song.key.take().filter(|k| !k.trim().is_empty());
        song.lang = language(chosen, &song.lang, &format!("{}\n{}", song.title, lyrics::plain_text(&song.body)));
    }
    Ok(found)
}

/// Every song in the chosen files, in order, with the files that could not be read.
fn read_all(source: Source, paths: &[String], chosen: Option<&str>, progress: &dyn Fn(usize)) -> (Vec<FileSong>, Vec<FileError>) {
    let (mut found, mut errors) = (Vec::new(), Vec::new());
    for (i, p) in paths.iter().enumerate() {
        progress(i);
        let path = Path::new(p);
        match read_file(source, path, chosen) {
            Ok(songs) => found.extend(songs),
            Err(reason) => {
                let file = path.file_name().map_or_else(|| p.clone(), |n| n.to_string_lossy().into_owned());
                errors.push(FileError { file, reason });
            }
        }
    }
    (found, errors)
}

/// A short value that changes when the files would give different songs. It only has to match within one run of the app.
fn fingerprint(songs: &[FileSong], errors: &[FileError]) -> String {
    let mut h = DefaultHasher::new();
    for s in songs {
        (&s.title, &s.lang, &s.body, &s.author, &s.key, &s.tempo, &s.time_signature, &s.tags, &s.problem).hash(&mut h);
    }
    for e in errors {
        (&e.file, &e.reason).hash(&mut h);
    }
    format!("{:016x}", h.finish())
}

/// What an import would do, without changing the library.
#[tauri::command]
pub async fn preview_song_import(app: tauri::AppHandle, source: Source, paths: Vec<String>, lang: Option<String>) -> Result<Preview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let reading = |done: usize| {
            if done.is_multiple_of(REPORT_EVERY) {
                report(&app, "reading", done, paths.len());
            }
        };
        let (found, errors) = read_all(source, &paths, lang.as_deref(), &reading);
        let total = found.len();
        let fingerprint = fingerprint(&found, &errors);
        report(&app, "checking", 0, total);
        let checking = |done: usize| {
            if done.is_multiple_of(REPORT_EVERY) {
                report(&app, "checking", done, total);
            }
        };
        let (verdicts, targets) = {
            let s = app.state::<Dbs>();
            let c = s.songs.lock().map_err(err)?;
            let verdicts = song_file::plan(&c, &found, &checking)?;
            let targets = song_file::tag_targets(&c, &found, &verdicts)?;
            (verdicts, targets)
        };
        // Each library song is counted once, however many copies bring it tags.
        let mut counted = std::collections::HashSet::new();
        let songs = found
            .into_iter()
            .zip(verdicts.into_iter().zip(targets))
            .map(|(s, (verdict, target))| {
                let has_translit = s.has_translit();
                let (status, repeat_of, problem) = match verdict {
                    Verdict::New => ("new", None, None),
                    Verdict::InLibrary => ("library", None, None),
                    Verdict::Repeated(i) => ("repeated", Some(i), None),
                    Verdict::Invalid(why) => ("invalid", None, Some(why)),
                };
                PreviewSong { text: lyrics::plain_text(&s.body), title: s.title, lang: s.lang, author: s.author, status, repeat_of, problem, has_translit, adds_tags: target.is_some_and(|id| counted.insert(id)) }
            })
            .collect();
        Ok(Preview { songs, errors, fingerprint })
    })
    .await
    .map_err(err)?
}

/// Adds the songs of the chosen files. `search_extra` lines up with the preview's songs, so nothing is added if the
/// files no longer match its `expected` fingerprint. With `duplicates`, songs already in the library are added again.
#[tauri::command]
pub async fn import_song_files(app: tauri::AppHandle, source: Source, paths: Vec<String>, lang: Option<String>, search_extra: Vec<Option<String>>, duplicates: bool, expected: String) -> Result<ImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let reading = |done: usize| {
            if done.is_multiple_of(REPORT_EVERY) {
                report(&app, "reading", done, paths.len());
            }
        };
        let (found, errors) = read_all(source, &paths, lang.as_deref(), &reading);
        if fingerprint(&found, &errors) != expected {
            return Err("The files changed after they were checked, so nothing was imported. Check the list and import again.".to_string());
        }
        let total = found.len();
        let s = app.state::<Dbs>();
        let c = s.songs.lock().map_err(err)?;
        song_file::add(&c, found, &search_extra, duplicates, &|stage, done| {
            if done.is_multiple_of(REPORT_EVERY) {
                report(&app, stage, done, total);
            }
        })
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_names_match_the_frontend() {
        let names = r#"["openlp","opensong","verseview","text","worshipbeam"]"#;
        let all: Vec<Source> = serde_json::from_str(names).unwrap();
        assert_eq!(all, [Source::OpenLp, Source::OpenSong, Source::VerseView, Source::Text, Source::WorshipBeam]);
    }

    #[test]
    fn openlyrics_follows_the_verse_order_and_keeps_chords() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<song xmlns="http://openlyrics.info/namespace/2009/song" version="0.8">
  <properties>
    <titles><title>Grace &amp; Peace</title><title>Other name</title></titles>
    <authors><author>A</author><author>B</author></authors>
    <key>G</key>
    <verseOrder>v1 c v2 c</verseOrder>
  </properties>
  <lyrics>
    <verse name="v1"><lines><chord name="G"/>Amazing <chord root="D" structure="min7" bass="F"/>grace<br/>
        how sweet<comment>softly</comment></lines></verse>
    <verse name="v2"><lines>Second</lines></verse>
    <verse name="c"><lines>Sing<br/><tag name="r">again</tag></lines></verse>
  </lyrics>
</song>"#;
        let s = openlyrics(xml).unwrap();
        assert_eq!(s.title, "Grace & Peace");
        assert_eq!(s.author.as_deref(), Some("A, B"));
        assert_eq!(s.key.as_deref(), Some("G"));
        assert_eq!(s.body, "#Verse 1\n[G]Amazing [Dm7/F]grace\nhow sweet\n\n#Chorus\nSing\nagain\n\n#Verse 2\nSecond");
    }

    #[test]
    fn openlyrics_transliteration_is_kept_and_translations_are_left_out() {
        let xml = r#"<song version="0.9"><properties><titles><title>T</title></titles></properties><lyrics>
<verse name="v1" lang="ml"><lines>ദൈവം<br/>സ്നേഹം</lines></verse>
<verse name="v1" lang="en"><lines>God is love</lines></verse>
<verse name="v1" lang="ml" translit="en"><lines>daivam<br/>sneham</lines></verse>
</lyrics></song>"#;
        let s = openlyrics(xml).unwrap();
        assert_eq!(s.body, "#Verse 1\nദൈവം\nസ്നേഹം\n~daivam\n~sneham");
        assert_eq!(s.lang, "ml");
    }

    #[test]
    fn openlp_database_stanzas_labels_and_chords() {
        let xml = r#"<?xml version='1.0' encoding='UTF-8'?><song version="1.0"><lyrics>
<verse label="1" type="v"><![CDATA[Verse: 1
[G]Amazing {r}grace{/r}
[-]
[Hm]how [H/D#]sweet [C  G]]]></verse>
<verse label="1" type="c"><![CDATA[CHORUS:
Sing]]></verse>
<verse label="2" type="v"><![CDATA[[Chorus]
Again]]></verse>
<verse label="3" type="v"><![CDATA[Chorus2
More [x2]]]></verse></lyrics></song>"#;
        assert_eq!(openlp_stanzas(xml, "v1 c1 v2").unwrap(), "#Verse 1\n[G]Amazing grace\n[Bm]how [B/D#]sweet [C] [G]\n\n#Chorus\nSing\n\n#Chorus\nAgain\n\n#Chorus 2\nMore [x2]");
    }

    #[test]
    fn openlp_database_is_read_with_its_authors() {
        let path = std::env::temp_dir().join(format!("wb-olp-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch("CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT, lyrics TEXT, verse_order TEXT, temporary BOOLEAN);
                CREATE TABLE authors (id INTEGER PRIMARY KEY, display_name TEXT); CREATE TABLE authors_songs (author_id INTEGER, song_id INTEGER);
                INSERT INTO songs VALUES (1, 'Grace', '<song><lyrics><verse type=\"v\" label=\"1\"><![CDATA[Amazing]]></verse></lyrics></song>', '', 0), (2, 'Temp', 'x', '', 1);
                INSERT INTO authors VALUES (1, 'John Newton'); INSERT INTO authors_songs VALUES (1, 1), (1, 1);").unwrap();
        }
        let found = read_file(Source::OpenLp, &path, None).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].title.as_str(), found[0].author.as_deref(), found[0].body.as_str(), found[0].lang.as_str()), ("Grace", Some("John Newton"), "#Verse 1\nAmazing", "en"));
    }

    #[test]
    fn opensong_chords_sections_and_numbered_verses() {
        let xml = "<?xml version=\"1.0\"?>\n<song><title>Grace</title><author>N</author><lyrics>[V]\n.G    D\n1Amazing grace\n2Twas gr___ace\n\n[C]\n;a note\n.C\n Sing\n||\n More\n</lyrics></song>";
        let s = opensong(xml).unwrap();
        assert_eq!(s.title, "Grace");
        assert_eq!(s.body, "#Verse 1\n[G]Amazi[D]ng grace\n\n#Verse 2\n[G]Twas [D]grace\n\n#Chorus\n[C]Sing\n\n#Chorus\nMore");
    }

    #[test]
    fn verseview_slides_numbers_and_romanized_lines() {
        let xml = "<?xml version=\"1.0\"?><songDB><type>XMLsong</type><song><category>My Songs</category><name>aa mukham</name><font>Cabin</font><key></key><copyright>M E Cherian</copyright><slide><![CDATA[ആ മുഖം<BR>ആ മിഴി<slide>1 ലോകത്തിൻ<br>സ്‌നേഹം<slide>]]></slide><slide2><![CDATA[aa mukham <BR>aa mizhi <slide>1 lokatthin <BR>sneham <BR><slide>]]></slide2></song></songDB>";
        let found = verseview_xml(xml).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].title, "aa mukham");
        assert_eq!(found[0].author.as_deref(), Some("M E Cherian"));
        assert_eq!(found[0].body, "ആ മുഖം\nആ മിഴി\n~aa mukham\n~aa mizhi\n\n#Verse 1\nലോകത്തിൻ\nസ്‌നേഹം\n~lokatthin\n~sneham");
        assert!(found[0].problem.is_none());
    }

    #[test]
    fn verseview_old_fonts_are_flagged_and_labels_read() {
        let song = |font: &str, lyrics: &str| {
            let mut v = VvSong::default();
            for (field, value) in [("name", "T"), ("font", font), ("lyrics", lyrics), ("cat", "VV Tamil 2021"), ("key", "null")] {
                v.set(field, value.into());
            }
            vv_song(v)
        };
        assert!(song("Tamil-Ananthi", "Muhjid NjtNd").problem.is_some());
        // The same font name over Unicode text is fine.
        assert!(song("Tamil Bible", "இயேசு").problem.is_none());
        let s = song("Baloo", "Chorus:<BR>இயேசு<slide>ch<br>அன்பு<slide>2)<BR>தேவன்<slide>1000 நன்றி");
        assert_eq!(s.body, "#Chorus\nஇயேசு\n\n#Chorus\nஅன்பு\n\n#Verse 2\nதேவன்\n\n1000 நன்றி");
        assert_eq!((s.lang.as_str(), s.key.as_deref()), ("ta", Some("")));
    }

    #[test]
    fn verseview_database_is_read_and_known_lyrics_are_duplicates() {
        let path = std::env::temp_dir().join(format!("wb-vv-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch("PRAGMA encoding='UTF-16le'; CREATE TABLE sm (id INTEGER PRIMARY KEY, name TEXT, cat TEXT, font TEXT, lyrics TEXT, lyrics2 TEXT);
                INSERT INTO sm VALUES (1, 'New title', 'x', 'Baloo', '1 ദൈവം<BR>സ്നേഹം.', NULL);").unwrap();
        }
        let found = read_file(Source::VerseView, &path, None).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(found[0].body, "#Verse 1\nദൈവം\nസ്നേഹം.");
        let library = Connection::open_in_memory().unwrap();
        library.execute_batch("CREATE TABLE songs (title TEXT, lang TEXT, body TEXT); INSERT INTO songs VALUES ('Old title', 'ml', '1 ദൈവം  സ്നേഹം');").unwrap();
        assert_eq!(song_file::plan(&library, &found, &|_| {}).unwrap()[0], Verdict::InLibrary);
    }

    #[test]
    fn text_files_get_tags_and_chords() {
        let s = text_song("{title: Grace}\n{key: G}\n{start_of_chorus}\n[G]Amazing\n{end_of_chorus}");
        assert_eq!((s.title.as_str(), s.key.as_deref(), s.body.as_str()), ("Grace", Some("G"), "#Chorus\n[G]Amazing"));
        assert_eq!(text_song("Pallavi\nஇயேசு\n\n\n\nCharanam 1:\nஅன்பு\n").body, "#Pallavi\nஇயேசு\n\n#Charanam 1\nஅன்பு");
    }

    #[test]
    fn utf16_and_a_byte_order_mark_are_read() {
        let mut le = vec![0xff, 0xfe];
        le.extend("ദൈവം\r\nla".encode_utf16().flat_map(u16::to_le_bytes));
        assert_eq!(decode(&le).unwrap(), "ദൈവം\nla");
        assert_eq!(decode(b"\xef\xbb\xbfhi").unwrap(), "hi");
        assert!(decode(&[0xc0, 0x20]).is_err());
    }

    #[test]
    fn the_language_comes_from_the_choice_the_script_then_the_file() {
        assert_eq!(language(None, "en", "[x2] ദൈവം സ്നേഹം"), "ml");
        assert_eq!(language(None, "", "இயேசு"), "ta");
        assert_eq!(language(None, "mr", "येशू"), "mr");
        assert_eq!(language(None, "de-DE", "Gnade"), "de");
        assert_eq!(language(None, "", "Amazing grace"), "en");
        assert_eq!(language(Some("ta"), "en", "Yesu"), "ta");
    }

    #[test]
    fn declared_languages_are_kept() {
        assert_eq!(language(None, "ro", "Har minunat"), "ro");
        assert_eq!(language(None, "ron-RO", "Har"), "ron");
        assert_eq!(language(None, "und", "Grace"), "en");
        assert_eq!(language(None, "as", "যীচু"), "as");
        assert_eq!(language(None, "", "যীশু"), "bn");
    }

    #[test]
    fn a_verseview_category_names_a_language_only_by_a_whole_word() {
        let lang = |category: &str| vv_song(VvSong { category: category.into(), ..Default::default() }).lang;
        assert_eq!(lang("Hymns or Songs as it is"), "");
        assert_eq!(lang("VV Tamil 2021"), "ta");
        assert_eq!(lang("English1"), "en");
    }

    #[test]
    fn openlyrics_verses_are_not_lost_when_only_some_name_a_language() {
        let song = |first: &str, second: &str| {
            openlyrics(&format!(r#"<song version="0.9"><properties><titles><title>T</title></titles></properties><lyrics><verse name="v1"{first}><lines>One</lines></verse><verse name="c"{second}><lines>Two</lines></verse></lyrics></song>"#)).unwrap().body
        };
        let both = "#Verse 1\nOne\n\n#Chorus\nTwo";
        assert_eq!(song(r#" lang="ml""#, ""), both);
        assert_eq!(song("", r#" lang="ml""#), both);
        assert_eq!(song(r#" lang="ml""#, r#" lang="en""#), both);
    }

    #[test]
    fn changed_files_change_the_fingerprint() {
        let song = |body: &str| vec![FileSong { title: "T".into(), body: body.into(), ..Default::default() }];
        assert_eq!(fingerprint(&song("a"), &[]), fingerprint(&song("a"), &[]));
        assert_ne!(fingerprint(&song("a"), &[]), fingerprint(&song("b"), &[]));
    }

    #[test]
    fn other_files_are_refused() {
        assert!(openlyrics("<html><body/></html>").is_err());
        assert!(opensong("hello").is_err());
        assert!(openlyrics("<song version=\"0.9\"><lyrics><verse").is_err());
    }

    /// Reads a real file: `OLP_FILE=/path cargo test real_openlp -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_openlp_file() {
        let path = std::env::var("OLP_FILE").unwrap();
        let found = read_file(Source::OpenLp, Path::new(&path), None).unwrap();
        let library = Connection::open_with_flags(concat!(env!("CARGO_MANIFEST_DIR"), "/../data/songs.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let verdicts = song_file::plan(&library, &found, &|_| {}).unwrap();
        let mut counts = std::collections::BTreeMap::new();
        for (s, verdict) in found.iter().zip(verdicts) {
            let status = match verdict {
                Verdict::Repeated(_) => "repeated".to_string(),
                other => format!("{other:?}"),
            };
            *counts.entry((s.lang.clone(), status)).or_insert(0) += 1;
        }
        println!("{} songs: {counts:?}", found.len());
        for s in found.iter().take(2) {
            println!("== {} | {:?}\n{}", s.title, s.author, s.body);
        }
    }

    /// Reads a real file: `VV_FILE=/path cargo test real_verseview -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_verseview_file() {
        let path = std::env::var("VV_FILE").unwrap();
        let found = read_file(Source::VerseView, Path::new(&path), None).unwrap();
        let library = Connection::open_with_flags(concat!(env!("CARGO_MANIFEST_DIR"), "/../data/songs.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let verdicts = song_file::plan(&library, &found, &|_| {}).unwrap();
        let mut counts = std::collections::BTreeMap::new();
        for (s, verdict) in found.iter().zip(verdicts) {
            let status = match verdict {
                Verdict::Repeated(_) => "repeated".to_string(),
                other => format!("{other:?}"),
            };
            *counts.entry((s.lang.clone(), status)).or_insert(0) += 1;
        }
        println!("{} songs: {counts:?}", found.len());
        if found.len() < 3 {
            println!("{found:#?}");
        }
    }

    #[test]
    fn translated_openlyrics_themes_are_one_tag() {
        let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song" version="0.9"><properties><titles><title>T</title></titles><themes><theme lang="en">Hope</theme><theme lang="de">Hoffnung</theme></themes></properties><lyrics><verse name="v1"><lines>Words</lines></verse></lyrics></song>"#;
        assert_eq!(openlyrics(xml).unwrap().tags.as_deref(), Some("Hope"));
    }

    #[test]
    fn tempo_and_time_signature_are_read_where_a_format_has_them() {
        let both = |s: FileSong| (s.tempo, s.time_signature);
        let want = (Some(96), Some("6/8".to_string()));
        assert_eq!(both(text_song("{title: T}\n{tempo: 96}\n{time: 6/8}\nla")), want);
        assert_eq!(both(opensong("<song><title>T</title><tempo>96</tempo><time_sig>6/8</time_sig><lyrics>[V]\n la</lyrics></song>").unwrap()), want);
        let xml = "<song version=\"0.9\"><properties><titles><title>T</title></titles><tempo type=\"bpm\">96</tempo><timeSignature>6/8</timeSignature></properties><lyrics><verse name=\"v1\"><lines>la</lines></verse></lyrics></song>";
        assert_eq!(both(openlyrics(xml).unwrap()), want);
        assert_eq!(both(text_song("{tempo: Moderate}\n{time: common}\nla")), (None, None));
    }
}
