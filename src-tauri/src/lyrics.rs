//! Song body format. A body is stanzas separated by blank lines. A stanza may start with a tag
//! line (`#Verse 1`, `#Chorus`, `#Bridge @b`) and lyric lines may carry inline chords (`[C]Amazing [G]grace`).
//!
//! Lines starting with `~` are a hand-written transliteration of the stanza (shown instead of the automatic one).
//!
//! Tag keys are hotkeys for jumping to a stanza: `Verse N` -> `N`, `Chorus` -> `c`, `Pre-Chorus` -> `p`,
//! `Bridge` -> `b`, `Tag` -> `t`, `Intro` -> `i`, `Outro` -> `o`, `Ending` -> `e`; `@x` sets any key.

use serde::{Deserialize, Serialize};

/// A run of lyric text, optionally preceded by the chord to play at its start.
#[derive(Serialize, Debug, PartialEq)]
pub struct Segment {
    pub chord: Option<String>,
    pub text: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Line {
    /// Lyrics with chords removed.
    pub text: String,
    pub segments: Vec<Segment>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Slide {
    pub label: Option<String>,
    pub key: Option<String>,
    /// A later part of a stanza that was split by the lines-per-slide limit (the first part is false). Lets the lists group a stanza's slides.
    pub continued: bool,
    /// The key set explicitly with `@x` (as opposed to the one derived from the label).
    pub custom_key: Option<String>,
    /// Lyric lines exactly as typed (chords included, tag and `~` lines removed): what the editor shows.
    pub raw: String,
    /// Plain lyrics (no tag, no chords): what is shown on the output and transliterated.
    pub text: String,
    pub lines: Vec<Line>,
    /// Hand-written transliteration (`~` lines), if the stanza has one.
    pub translit: Option<String>,
}

fn note_len(c: &[char]) -> usize {
    match c.first() {
        Some('A'..='G') => if matches!(c.get(1), Some('#' | 'b' | '♯' | '♭')) { 2 } else { 1 },
        _ => 0,
    }
}

/// Conservative chord check, so `[Chorus]`, `[x2]` or `[എത്ര നാൾ]` stay ordinary text.
pub(crate) fn is_chord(s: &str) -> bool {
    if s == "N.C." {
        return true;
    }
    let c: Vec<char> = s.chars().collect();
    if c.len() > 14 {
        return false;
    }
    let mut i = note_len(&c);
    if i == 0 {
        return false;
    }
    const WORDS: [&str; 7] = ["maj", "min", "dim", "aug", "sus", "add", "M"];
    while i < c.len() {
        if c[i] == '/' {
            let n = note_len(&c[i + 1..]);
            if n == 0 {
                return false;
            }
            i += 1 + n;
            continue;
        }
        let rest: String = c[i..].iter().collect();
        if let Some(w) = WORDS.iter().find(|w| rest.starts_with(**w)) {
            i += w.len();
        } else if matches!(c[i], 'm' | '0'..='9' | '+' | '-' | '(' | ')' | '#' | 'b' | ',' | '°' | 'ø') {
            i += 1;
        } else {
            return false;
        }
    }
    true
}

fn parse_line(raw: &str) -> Line {
    let mut segments = Vec::new();
    let mut chord: Option<String> = None;
    let mut text = String::new();
    let mut rest = raw;
    while let Some(open) = rest.find('[') {
        let inner = rest[open + 1..].find(']').map(|c| &rest[open + 1..open + 1 + c]);
        match inner.filter(|s| is_chord(s)) {
            Some(name) => {
                text.push_str(&rest[..open]);
                if chord.is_some() || !text.is_empty() {
                    segments.push(Segment { chord: chord.take(), text: std::mem::take(&mut text) });
                }
                chord = Some(name.to_string());
                rest = &rest[open + 1 + name.len() + 1..];
            }
            None => {
                text.push_str(&rest[..=open]);
                rest = &rest[open + 1..];
            }
        }
    }
    text.push_str(rest);
    if chord.is_some() || !text.is_empty() {
        segments.push(Segment { chord, text });
    }
    Line { text: segments.iter().map(|s| s.text.as_str()).collect(), segments }
}

fn default_key(label: &str) -> Option<String> {
    let lower = label.to_lowercase();
    let mut words = lower.split_whitespace();
    let key = match words.next()? {
        "verse" => words.next().filter(|n| n.len() == 1 && n.chars().all(|c| c.is_ascii_digit()))?,
        "chorus" => "c",
        "pre-chorus" | "prechorus" => "p",
        "bridge" => "b",
        "tag" => "t",
        "intro" => "i",
        "outro" => "o",
        "ending" => "e",
        _ => return None,
    };
    Some(key.to_string())
}

/// `#Bridge @b` -> ("Bridge", Some("b"), Some("b")). Returns None if the line is not a tag.
fn parse_tag(line: &str) -> Option<(String, Option<String>, Option<String>)> {
    let content = line.trim().strip_prefix('#')?.trim();
    let (name, explicit) = match content.rfind('@') {
        Some(at) => (content[..at].trim(), Some(content[at + 1..].trim())),
        None => (content, None),
    };
    if name.is_empty() {
        return None;
    }
    let explicit = explicit
        .filter(|k| k.chars().count() == 1 && k.chars().all(char::is_alphanumeric))
        .map(str::to_lowercase);
    let mut label = name.to_string();
    if let Some(first) = label.chars().next() {
        label = first.to_uppercase().collect::<String>() + &label[first.len_utf8()..];
    }
    let key = explicit.clone().or_else(|| default_key(name));
    Some((label, key, explicit))
}

/// Stanza label words as sites write them -> the name the app uses. Pallavi, Anupallavi and Charanam are the usual
/// parts of an Indian song; the native spellings are included because lyrics sites often label in the song's script.
const LABEL_WORDS: [(&[&str], &str); 13] = [
    (&["chorus", "refrain"], "Chorus"),
    (&["pre-chorus", "prechorus"], "Pre-Chorus"),
    (&["bridge"], "Bridge"),
    (&["intro"], "Intro"),
    (&["outro"], "Outro"),
    (&["ending"], "Ending"),
    (&["tag"], "Tag"),
    (&["pallavi", "പല്ലവി", "பல்லவி", "పల్లవి", "ಪಲ್ಲವಿ", "मुखड़ा"], "Pallavi"),
    (&["anupallavi", "അനുപല്ലവി", "அனுபல்லவி", "అనుపల్లవి", "ಅನುಪಲ್ಲವಿ"], "Anupallavi"),
    (&["charanam", "saranam", "ചരണം", "சரணம்", "చరణం", "ಚರಣ"], "Charanam"),
    (&["antara", "अंतरा"], "Antara"),
    (&["verse", "stanza"], "Verse"),
    (&["interlude"], "Interlude"),
];

/// The label a line holds, in the app's spelling (`[Chorus]` -> "Chorus", `2.` -> "Verse 2"), or None for a lyric line.
/// `verses` counts the verses seen so far, so a plain "Verse" gets the next number.
fn pasted_label(line: &str, verses: &mut u32) -> Option<String> {
    let trim = |s: &str| s.trim().trim_matches(|c: char| "[](){}*:-.|#".contains(c)).trim().to_string();
    let bare = trim(line).to_lowercase();
    let bare = bare.split_whitespace().collect::<Vec<_>>().join(" ").replace("pre chorus", "pre-chorus");
    // A repeat note after the label ("Chorus x2", "Chorus (2x)") is not part of its name.
    let words: Vec<&str> = bare.split(' ').collect();
    let is_repeat = |w: &str| {
        let w = w.trim_matches(|c| c == '(' || c == ')' || c == '[' || c == ']');
        let n = w.strip_prefix(['x', '×']).or_else(|| w.strip_suffix(['x', '×'])).unwrap_or("");
        !n.is_empty() && n.len() <= 2 && n.chars().all(|c| c.is_ascii_digit())
    };
    let bare = match words.split_last() {
        Some((last, rest)) if !rest.is_empty() && is_repeat(last) => trim(&rest.join(" ")),
        _ => bare,
    };
    if bare.is_empty() || bare.chars().count() > 24 {
        return None;
    }
    let mut words: Vec<&str> = bare.split(' ').collect();
    let number = words.last().and_then(|w| (w.len() <= 2 && w.chars().all(|c| c.is_ascii_digit())).then(|| w.parse::<u32>().ok()).flatten());
    if number.is_some() {
        words.pop();
    }
    let head = words.join(" ");
    if head.is_empty() {
        // A line with only a number is a verse number, but only when it is written like one ("2." or "(2)"). A bare
        // "2" could be a lyric or a page number.
        if line.trim().chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let n = number?;
        *verses = n;
        return Some(format!("Verse {n}"));
    }
    let name = LABEL_WORDS.iter().find(|(spellings, _)| spellings.contains(&head.as_str()))?.1;
    if name == "Verse" {
        let n = number.unwrap_or(*verses + 1);
        *verses = n;
        return Some(format!("Verse {n}"));
    }
    Some(match number {
        Some(n) => format!("{name} {n}"),
        None => name.to_string(),
    })
}

/// Lyrics copied from a web page, tidied into the song text format: stanza labels on their own line (`[Chorus]`,
/// `Verse 2:`, `1.`, `Pallavi`) become tag lines (`#Chorus`, `#Verse 2`), a label is kept with the stanza it names,
/// runs of blank lines become one, and stray spaces are removed.
pub fn tidy_pasted(text: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut verses = 0;
    let mut after_label = false;
    for raw in text.replace('\r', "").lines() {
        let line = raw.replace(['\u{a0}', '\u{200b}'], " ");
        let line = line.trim_end();
        let separator = line.trim().chars().count() >= 3 && line.trim().chars().all(|c| "-_*=•|".contains(c));
        if line.trim().is_empty() || separator {
            // Blank lines after a label are dropped, so the label stays with its stanza.
            if !after_label && out.last().is_some_and(|l| !l.is_empty()) {
                out.push(String::new());
            }
            continue;
        }
        if let Some(label) = pasted_label(line, &mut verses) {
            if out.last().is_some_and(|l| !l.is_empty()) {
                out.push(String::new());
            }
            out.push(format!("#{label}"));
            after_label = true;
        } else {
            out.push(line.trim_start().to_string());
            after_label = false;
        }
    }
    while out.last().is_some_and(|l| l.is_empty()) {
        out.pop();
    }
    out.join("\n")
}

pub fn slides(body: &str) -> Vec<Slide> {
    let mut out = Vec::new();
    let mut block: Vec<&str> = Vec::new();
    type Tag = (String, Option<String>, Option<String>);
    let mut pending: Option<Tag> = None;

    let mut flush = |block: &mut Vec<&str>, pending: &mut Option<Tag>| {
        if block.is_empty() {
            return;
        }
        let mut tag = None;
        if let Some(t) = parse_tag(block[0]) {
            tag = Some(t);
            block.remove(0);
        }
        let (translit_lines, lyric_lines): (Vec<&str>, Vec<&str>) = block.iter().partition(|l| l.trim_start().starts_with('~'));
        *block = lyric_lines;
        if block.is_empty() {
            // A tag on its own labels the next stanza.
            *pending = tag.or_else(|| pending.take());
            return;
        }
        let (label, key, custom_key) = match tag.or_else(|| pending.take()) {
            Some((l, k, c)) => (Some(l), k, c),
            None => (None, None, None),
        };
        let raw = block.join("\n");
        let lines: Vec<Line> = block.iter().map(|l| parse_line(l)).collect();
        let text = lines.iter().map(|l| l.text.as_str()).filter(|t| !t.trim().is_empty()).collect::<Vec<_>>().join("\n");
        let translit: Vec<&str> = translit_lines.iter().map(|l| l.trim_start()[1..].trim()).filter(|l| !l.is_empty()).collect();
        let translit = (!translit.is_empty()).then(|| translit.join("\n"));
        out.push(Slide { label, key, continued: false, custom_key, raw, text, lines, translit });
        block.clear();
    };

    for line in body.lines().map(str::trim_end).chain(std::iter::once("")) {
        if line.trim().is_empty() {
            flush(&mut block, &mut pending);
        } else {
            block.push(line);
        }
    }
    out
}

const SHARPS: [&str; 12] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLATS: [&str; 12] = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
/// For chords written without accidentals: the usual guitar spellings.
const USUAL: [&str; 12] = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

/// Semitone number (C = 0) of a note name such as `F#`, `Bb`, `A`.
fn note_value(note: &str) -> Option<i32> {
    let mut chars = note.chars();
    let base = match chars.next()? {
        'C' => 0, 'D' => 2, 'E' => 4, 'F' => 5, 'G' => 7, 'A' => 9, 'B' => 11,
        _ => return None,
    };
    match chars.next() {
        None => Some(base),
        Some('#' | '♯') => Some((base + 1) % 12),
        Some('b' | '♭') => Some((base + 11) % 12),
        _ => None,
    }
}

/// Which spellings to use: a chord written with a sharp stays in sharps, one with a flat stays in flats
/// (Bb up 2 is C, F#m up 2 is G#m), and plain chords get the usual ones (C#, Eb, F#, Ab, Bb).
fn spelling(notes: &[&str], flats: Option<bool>) -> &'static [&'static str; 12] {
    match flats {
        Some(true) => return &FLATS,
        Some(false) => return &SHARPS,
        None => {}
    }
    for note in notes {
        match note.chars().nth(1) {
            Some('#' | '♯') => return &SHARPS,
            Some('b' | '♭') => return &FLATS,
            _ => {}
        }
    }
    &USUAL
}

fn move_note(note: &str, semitones: i32, names: &[&str; 12]) -> String {
    match note_value(note) {
        Some(value) => names[(value + semitones).rem_euclid(12) as usize].to_string(),
        None => note.to_string(),
    }
}

/// `F#m7/C#` moved by `semitones`: both the chord and the bass note move, the rest (m7, sus4 ...) stays.
fn move_chord(chord: &str, semitones: i32, flats: Option<bool>) -> String {
    if chord == "N.C." || semitones == 0 {
        return chord.to_string();
    }
    let chars: Vec<char> = chord.chars().collect();
    let root = note_len(&chars);
    let (note, rest): (String, String) = (chars[..root].iter().collect(), chars[root..].iter().collect());
    match rest.split_once('/') {
        Some((suffix, bass)) => {
            let bass_chars: Vec<char> = bass.chars().collect();
            let n = note_len(&bass_chars);
            let (bass_note, bass_rest): (String, String) = (bass_chars[..n].iter().collect(), bass_chars[n..].iter().collect());
            let names = spelling(&[&note, &bass_note], flats);
            format!("{}{suffix}/{}{bass_rest}", move_note(&note, semitones, names), move_note(&bass_note, semitones, names))
        }
        None => format!("{}{rest}", move_note(&note, semitones, spelling(&[&note], flats))),
    }
}

/// Moves every chord in a song body (`[C]`, `[G/B]` ...) by `semitones`. Text in brackets that is not a chord is left alone.
#[cfg(test)]
pub fn transpose_text(body: &str, semitones: i32) -> String {
    transpose_text_in(body, semitones, None)
}

/// Keys that are written with flats: F, Bb, Eb, Ab, Db, Gb and their minors (Dm, Gm, Cm, Fm, Bbm, Ebm).
pub fn prefers_flats(key: &str) -> bool {
    let c: Vec<char> = key.chars().collect();
    let n = note_len(&c);
    if n == 0 {
        return false;
    }
    let root: String = c[..n].iter().collect();
    let rest: String = c[n..].iter().collect();
    let minor = rest.starts_with('m') && !rest.starts_with("maj");
    if minor {
        matches!(root.as_str(), "D" | "G" | "C" | "F" | "Bb" | "Eb")
    } else {
        matches!(root.as_str(), "F" | "Bb" | "Eb" | "Ab" | "Db" | "Gb")
    }
}

/// Whether a song moved by `semitones` from `key` is written with flats. None when the song has no key that is a chord name
/// (an empty or free-text key): the chords then keep the spelling they have.
pub fn flats_after(key: &str, semitones: i32) -> Option<bool> {
    is_chord(key).then(|| prefers_flats(&transpose_key(key, semitones)))
}

/// Like `transpose_text`, but with the spelling forced: `Some(true)` writes every moved chord with flats, `Some(false)` with sharps.
pub fn transpose_text_in(body: &str, semitones: i32, flats: Option<bool>) -> String {
    let semitones = semitones.rem_euclid(12);
    if semitones == 0 {
        return body.to_string();
    }
    let mut out = String::with_capacity(body.len());
    let mut rest = body;
    while let Some(open) = rest.find('[') {
        out.push_str(&rest[..=open]);
        rest = &rest[open + 1..];
        if let Some(close) = rest.find(']') {
            let inner = &rest[..close];
            if is_chord(inner) {
                out.push_str(&move_chord(inner, semitones, flats));
                out.push(']');
                rest = &rest[close + 1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// A song's key ("G", "Am") moved by `semitones`; anything that is not a chord name is returned as it is.
pub fn transpose_key(key: &str, semitones: i32) -> String {
    let t = semitones.rem_euclid(12);
    if t != 0 && is_chord(key) { move_chord(key, t, None) } else { key.to_string() }
}

/// Splits stanzas longer than `max_lines` into several slides of nearly equal length (5 lines and a limit of 4
/// become 3 + 2, not 4 + 1). Only the first part keeps the hotkey; the others are labeled "Verse 1 (2)".
pub fn limit_lines(slides: Vec<Slide>, max_lines: usize) -> Vec<Slide> {
    if max_lines == 0 {
        return slides;
    }
    let mut out = Vec::with_capacity(slides.len());
    for slide in slides {
        let count = slide.lines.len();
        if count <= max_lines {
            out.push(slide);
            continue;
        }
        let parts = count.div_ceil(max_lines);
        let size = count.div_ceil(parts);
        let raw: Vec<&str> = slide.raw.lines().collect();
        let translit: Option<Vec<&str>> = slide.translit.as_deref().map(|t| t.lines().collect());
        let translit_fits = translit.as_ref().is_some_and(|t| t.len() == count); // line for line, so it can be cut the same way
        let mut lines = slide.lines.into_iter();
        for part in 0..parts {
            let from = part * size;
            let chunk: Vec<Line> = lines.by_ref().take(size).collect();
            let to = from + chunk.len();
            let text = chunk.iter().map(|l| l.text.as_str()).filter(|t| !t.trim().is_empty()).collect::<Vec<_>>().join("\n");
            out.push(Slide {
                label: slide.label.as_ref().map(|l| if part == 0 { l.clone() } else { format!("{l} ({})", part + 1) }),
                key: if part == 0 { slide.key.clone() } else { None },
                continued: part > 0,
                custom_key: if part == 0 { slide.custom_key.clone() } else { None },
                raw: if raw.len() == count { raw[from..to].join("\n") } else { chunk.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\n") },
                text,
                lines: chunk,
                translit: match (&translit, translit_fits) {
                    (Some(t), true) => Some(t[from..to].join("\n")),
                    (Some(_), false) if part == 0 => slide.translit.clone(),
                    _ => None,
                },
            });
        }
    }
    out
}

/// One stanza as the editor sees it. `label` "Verse" is numbered automatically (Verse 1, Verse 2 ...).
#[derive(Deserialize, Debug, Default)]
pub struct StanzaInput {
    pub label: Option<String>,
    pub key: Option<String>,
    pub lyrics: String,
    pub translit: Option<String>,
}

/// Builds a song body from editor stanzas. Empty stanzas are skipped; blank lines inside a stanza are
/// dropped (a blank line would start a new slide).
pub fn compose(stanzas: &[StanzaInput]) -> String {
    let lines_of = |text: &str| -> Vec<String> {
        text.lines().map(|l| l.trim_end().to_string()).filter(|l| !l.trim().is_empty()).collect()
    };
    let mut verse = 0;
    let mut blocks = Vec::new();
    for st in stanzas {
        let lyrics = lines_of(&st.lyrics);
        if lyrics.is_empty() {
            continue;
        }
        let mut block = Vec::new();
        let label = st.label.as_deref().map(str::trim).filter(|l| !l.is_empty());
        if let Some(label) = label {
            let mut tag = if label.eq_ignore_ascii_case("verse") {
                verse += 1;
                format!("#Verse {verse}")
            } else {
                format!("#{label}")
            };
            if let Some(k) = st.key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
                tag.push_str(&format!(" @{k}"));
            }
            block.push(tag);
        }
        block.extend(lyrics);
        block.extend(lines_of(st.translit.as_deref().unwrap_or("")).into_iter().map(|l| format!("~ {}", l.trim_start_matches('~').trim())));
        blocks.push(block.join("\n"));
    }
    blocks.join("\n\n")
}

/// Lyrics and hand-written transliteration (tags and chords removed), for the search index.
pub fn plain_text(body: &str) -> String {
    let stanzas = slides(body).into_iter().map(|s| match s.translit {
        Some(t) => format!("{}\n{}", s.text, t),
        None => s.text,
    });
    stanzas.collect::<Vec<_>>().join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pasted_labels_become_tags_and_stay_with_their_stanza() {
        let pasted = "Verse 1:\n\nAmazing grace\nHow sweet\n\n\n\n[Chorus]\nMy chains are gone\n\n2.\nThe Lord has promised\n\n(Chorus)\nMy chains are gone";
        assert_eq!(
            tidy_pasted(pasted),
            "#Verse 1\nAmazing grace\nHow sweet\n\n#Chorus\nMy chains are gone\n\n#Verse 2\nThe Lord has promised\n\n#Chorus\nMy chains are gone"
        );
    }

    #[test]
    fn plain_verse_labels_are_numbered_and_native_labels_are_known() {
        assert_eq!(tidy_pasted("Verse\nA\n\nVerse\nB"), "#Verse 1\nA\n\n#Verse 2\nB");
        assert_eq!(tidy_pasted("പല്ലവി\nഎന്റെ യേശുവേ\n\nசரணம் 1\nஅன்பின் தெய்வமே"), "#Pallavi\nഎന്റെ യേശുവേ\n\n#Charanam 1\nஅன்பின் தெய்வமே");
    }

    #[test]
    fn repeat_notes_numbers_and_separators_are_handled() {
        assert_eq!(tidy_pasted("(Chorus x2)\nA\n\nChorus (2x)\nB"), "#Chorus\nA\n\n#Chorus\nB");
        assert_eq!(tidy_pasted("2\nA lyric line"), "2\nA lyric line");
        assert_eq!(tidy_pasted("(2)\nA"), "#Verse 2\nA");
        assert_eq!(tidy_pasted("A\n-----\nB"), "A\n\nB");
    }

    #[test]
    fn lyric_lines_are_not_mistaken_for_labels() {
        let lyrics = "Bridge the gap between us\nWe sing 2 you\nChorus of angels sing";
        assert_eq!(tidy_pasted(lyrics), lyrics);
    }

    fn seg(chord: Option<&str>, text: &str) -> Segment {
        Segment { chord: chord.map(String::from), text: text.into() }
    }

    #[test]
    fn inline_chords_split_into_segments_and_are_stripped() {
        let l = parse_line("[C]Amazing [G/B]grace, how [Am7]sweet");
        assert_eq!(l.text, "Amazing grace, how sweet");
        assert_eq!(l.segments, vec![seg(Some("C"), "Amazing "), seg(Some("G/B"), "grace, how "), seg(Some("Am7"), "sweet")]);
        // Text before the first chord has no chord; a trailing chord keeps its place.
        let l = parse_line("In the [D]end[E]");
        assert_eq!(l.segments, vec![seg(None, "In the "), seg(Some("D"), "end"), seg(Some("E"), "")]);
    }

    #[test]
    fn chords_work_with_malayalam_and_tamil() {
        let l = parse_line("[C]ദൈവം [G]സ്നേഹം ആകുന്നു");
        assert_eq!(l.text, "ദൈവം സ്നേഹം ആകുന്നു");
        assert_eq!(l.segments[1], seg(Some("G"), "സ്നേഹം ആകുന്നു"));
        assert_eq!(parse_line("[F#m]ஆண்டவர்").text, "ஆண்டவர்");
    }

    #[test]
    fn brackets_that_are_not_chords_stay_literal() {
        for t in ["എന്റെ നായകൻ [2]", "[Chorus]", "do it [x2]", "[എത്ര നാൾ]", "open [ bracket", "[Bridge] go"] {
            let l = parse_line(t);
            assert_eq!(l.text, t);
            assert!(l.segments.iter().all(|s| s.chord.is_none()), "{t}");
        }
    }

    #[test]
    fn chord_names() {
        for ok in ["C", "Am", "F#m7", "Bb", "Dsus4", "Cadd9", "Gmaj7", "G/B", "E7b9", "N.C.", "C#dim", "Fm(maj7)"] {
            assert!(is_chord(ok), "{ok}");
        }
        for bad in ["", "H", "Chorus", "x2", "2", "c", "Am7 ", "G/", "Bridge", "Verse"] {
            assert!(!is_chord(bad), "{bad}");
        }
    }

    #[test]
    fn tags_label_stanzas_and_give_hotkeys() {
        let s = slides("#Verse 1\n[C]one\ntwo\n\n#chorus\nsing\n\n#Bridge @x\nbr\n\n#Special part\nsp\n\nplain");
        let got: Vec<(Option<&str>, Option<&str>, &str)> =
            s.iter().map(|s| (s.label.as_deref(), s.key.as_deref(), s.text.as_str())).collect();
        assert_eq!(
            got,
            vec![
                (Some("Verse 1"), Some("1"), "one\ntwo"),
                (Some("Chorus"), Some("c"), "sing"),
                (Some("Bridge"), Some("x"), "br"),
                (Some("Special part"), None, "sp"),
                (None, None, "plain"),
            ]
        );
    }

    #[test]
    fn a_tag_on_its_own_labels_the_next_stanza() {
        let s = slides("#Chorus\n\nsing along\n\nsecond");
        assert_eq!(s.len(), 2);
        assert_eq!((s[0].label.as_deref(), s[0].key.as_deref()), (Some("Chorus"), Some("c")));
        assert_eq!(s[1].label, None);
    }

    #[test]
    fn old_songs_without_markup_are_unchanged() {
        let s = slides("ഒന്ന്\r\nരണ്ട്\n\n\n  \nമൂന്ന്\n");
        assert_eq!(s.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), vec!["ഒന്ന്\nരണ്ട്", "മൂന്ന്"]);
        assert!(s.iter().all(|s| s.label.is_none() && s.key.is_none()));
        assert!(slides("  \n").is_empty());
    }

    #[test]
    fn plain_text_drops_tags_and_chords() {
        assert_eq!(plain_text("#Verse 1\n[C]hello [G]world\n\n#Chorus\nla"), "hello world\n\nla");
    }

    #[test]
    fn tilde_lines_are_a_manual_transliteration() {
        let s = slides("#Verse 1\n[C]ദൈവം സ്നേഹം\n~daivam sneham\n~ aakunnu\n\nമറ്റൊന്ന്");
        assert_eq!(s[0].text, "ദൈവം സ്നേഹം");
        assert_eq!(s[0].translit.as_deref(), Some("daivam sneham\naakunnu"));
        assert_eq!(s[1].translit, None);
        assert_eq!(plain_text("ab\n~xy"), "ab\nxy");
        // A block that is only transliteration is not a slide.
        assert!(slides("~only latin").is_empty());
    }

    #[test]
    fn compose_builds_a_body_that_parses_back() {
        let st = |label: Option<&str>, key: Option<&str>, lyrics: &str, tl: Option<&str>| StanzaInput {
            label: label.map(String::from),
            key: key.map(String::from),
            lyrics: lyrics.into(),
            translit: tl.map(String::from),
        };
        let body = compose(&[
            st(Some("Verse"), None, "[C]ഒന്ന്\n\n  \nരണ്ട്  ", Some("onnu\nrandu")),
            st(Some("Chorus"), None, "sing", None),
            st(None, None, "   ", None), // empty: skipped
            st(Some("Verse"), None, "three", None),
            st(Some("Bridge"), Some("x"), "bridge", None),
            st(None, None, "plain", None),
        ]);
        let s = slides(&body);
        let got: Vec<(Option<&str>, Option<&str>)> = s.iter().map(|s| (s.label.as_deref(), s.key.as_deref())).collect();
        assert_eq!(got, vec![(Some("Verse 1"), Some("1")), (Some("Chorus"), Some("c")), (Some("Verse 2"), Some("2")), (Some("Bridge"), Some("x")), (None, None)]);
        assert_eq!(s[0].raw, "[C]ഒന്ന്\nരണ്ട്");
        assert_eq!(s[0].text, "ഒന്ന്\nരണ്ട്");
        assert_eq!(s[0].translit.as_deref(), Some("onnu\nrandu"));
        assert_eq!(s[3].custom_key.as_deref(), Some("x"));
        assert_eq!(s[1].custom_key, None);
    }

    #[test]
    fn chord_only_lines_are_kept_for_display_but_not_for_the_output() {
        let s = slides("[C] [G]\nwords here");
        assert_eq!(s[0].lines.len(), 2);
        assert_eq!(s[0].text, "words here");
    }

    #[test]
    fn chords_move_with_their_bass_note_and_keep_their_suffix() {
        assert_eq!(transpose_text("[C]Amazing [G]grace [Am7]how [F]sweet", 2), "[D]Amazing [A]grace [Bm7]how [G]sweet");
        assert_eq!(transpose_text("[G/B]x [D/F#]y [Em7]z [Dsus4]w", 2), "[A/C#]x [E/G#]y [F#m7]z [Esus4]w");
        assert_eq!(transpose_text("[Bb]x [Eb]y [F]z", 2), "[C]x [F]y [G]z"); // flats stay flats
        assert_eq!(transpose_text("[C]x", -2), "[Bb]x");
        assert_eq!(transpose_text("[C]x", 1), "[C#]x");
        assert_eq!(transpose_text("[C]x [Db]y", 12), "[C]x [Db]y"); // a whole octave changes nothing
        assert_eq!(transpose_text("[E]x", -13), "[Eb]x"); // more than an octave wraps
    }

    #[test]
    fn the_target_key_decides_the_spelling() {
        assert_eq!(transpose_text_in("[C]x [F]y [G]z", 3, Some(true)), "[Eb]x [Ab]y [Bb]z");
        assert_eq!(transpose_text_in("[C]x [F]y [G]z", 3, Some(false)), "[D#]x [G#]y [A#]z");
        for k in ["F", "Bb", "Eb", "Ab", "Dm", "Gm", "Cm", "Bbm", "Fmaj7"] {
            assert!(prefers_flats(k), "{k}");
        }
        for k in ["C", "G", "D", "A", "E", "B", "F#", "Em", "Am", "Bm", "F#m", "Gmaj7", ""] {
            assert!(!prefers_flats(k), "{k}");
        }
    }

    #[test]
    fn sharps_and_flats_keep_their_spelling() {
        assert_eq!(transpose_text("[F#m]x [C#]y [Bbm]z", 2), "[G#m]x [D#]y [Cm]z");
        assert_eq!(transpose_key("G", 2), "A");
        assert_eq!(transpose_key("Am", -3), "F#m");
        assert_eq!(transpose_key("Bb", 0), "Bb");
        assert_eq!(transpose_key("not a key", 5), "not a key");
    }

    #[test]
    fn only_chords_are_transposed_not_other_bracketed_text() {
        assert_eq!(transpose_text("#Chorus\n[x2] [C]Praise [Chorus] [എത്ര നാൾ] [N.C.]", 3), "#Chorus\n[x2] [Eb]Praise [Chorus] [എത്ര നാൾ] [N.C.]");
        assert_eq!(transpose_text("an open [bracket and no end", 2), "an open [bracket and no end");
    }

    #[test]
    fn transposed_bodies_parse_to_transposed_slides() {
        let body = "#Verse 1\n[C]Amazing [G]grace\n[Am]How [F]sweet";
        let slides = slides(&transpose_text(body, 2));
        assert_eq!(slides[0].lines[0].segments[0].chord.as_deref(), Some("D"));
        assert_eq!(slides[0].raw, "[D]Amazing [A]grace\n[Bm]How [G]sweet");
        assert_eq!(slides[0].text, "Amazing grace\nHow sweet");
    }

    fn song(lines: usize) -> Vec<Slide> {
        let body = format!("#Verse 1\n{}", (1..=lines).map(|i| format!("[C]line {i}")).collect::<Vec<_>>().join("\n"));
        slides(&body)
    }

    #[test]
    fn long_stanzas_are_split_evenly() {
        let split = limit_lines(song(5), 4);
        assert_eq!(split.iter().map(|s| s.lines.len()).collect::<Vec<_>>(), vec![3, 2]); // not 4 + 1
        assert_eq!(split[0].label.as_deref(), Some("Verse 1"));
        assert_eq!(split[1].label.as_deref(), Some("Verse 1 (2)"));
        assert_eq!(split[0].key.as_deref(), Some("1"));
        assert_eq!(split[1].key, None);
        assert_eq!(split.iter().map(|s| s.continued).collect::<Vec<_>>(), vec![false, true]); // the lists group the parts of one stanza
        assert_eq!(split[1].text, "line 4\nline 5");
        assert_eq!(split[1].raw, "[C]line 4\n[C]line 5"); // chords stay in the editor text
        assert_eq!(limit_lines(song(8), 2).len(), 4);
        assert_eq!(limit_lines(song(4), 4).len(), 1); // already short enough
        assert_eq!(limit_lines(song(9), 0).len(), 1); // 0 means no limit
    }

    #[test]
    fn splitting_keeps_hand_written_transliteration_with_its_lines() {
        let body = "#Verse 1\nഒന്ന്\nരണ്ട്\nമൂന്ന്\n~one\n~two\n~three";
        let split = limit_lines(slides(body), 2);
        assert_eq!(split.len(), 2);
        assert_eq!(split[0].translit.as_deref(), Some("one\ntwo"));
        assert_eq!(split[1].translit.as_deref(), Some("three"));
        // Not line for line: it all stays with the first part rather than being cut wrongly.
        let uneven = limit_lines(slides("#Verse 1\na\nb\nc\n~only one line"), 2);
        assert_eq!(uneven[0].translit.as_deref(), Some("only one line"));
        assert_eq!(uneven[1].translit, None);
    }
}
