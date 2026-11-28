//! Turns a chord sheet pasted from the web into the song format (`[C]Amazing [G]grace`). Two layouts are understood:
//! chords on their own line above the lyrics (aligned by column), and ChordPro (`{start_of_chorus}`, inline `[C]`).

use crate::lyrics::is_chord;
use crate::tokenchars::INDIC_TOKENCHARS;

const VIRAMAS: [char; 10] = ['\u{94d}', '\u{9cd}', '\u{a4d}', '\u{acd}', '\u{b4d}', '\u{bcd}', '\u{c4d}', '\u{ccd}', '\u{d4d}', '\u{dca}'];

/// A line made only of chord names (and spaces or bars between them). Returns the chords with their columns.
pub(crate) fn chord_columns(line: &str) -> Option<Vec<(usize, String)>> {
    let line = line.replace('\t', "    ");
    let mut found = Vec::new();
    let mut col = 0;
    let mut chars = line.chars().peekable();
    while let Some(&c) = chars.peek() {
        if c.is_whitespace() || c == '|' {
            chars.next();
            col += 1;
            continue;
        }
        let start = col;
        let mut word = String::new();
        while let Some(&c) = chars.peek() {
            if c.is_whitespace() || c == '|' {
                break;
            }
            word.push(c);
            chars.next();
            col += 1;
        }
        if !is_chord(&word) {
            return None;
        }
        found.push((start, word));
    }
    if found.is_empty() { None } else { Some(found) }
}

/// Where a chord at `col` can go in `lyric` without cutting a letter and its marks (or a conjunct) in two.
fn snap(lyric: &[char], col: usize) -> usize {
    let mut i = col.min(lyric.len());
    while i > 0 && i < lyric.len() && INDIC_TOKENCHARS.contains(lyric[i]) {
        i += 1;
    }
    // A virama joins the next letter to the one before it: keep that pair together.
    while i > 0 && i < lyric.len() && VIRAMAS.contains(&lyric[i - 1]) {
        i += 1;
        while i < lyric.len() && INDIC_TOKENCHARS.contains(lyric[i]) {
            i += 1;
        }
    }
    i
}

pub(crate) fn merge(chords: &[(usize, String)], lyric: &str) -> String {
    let lyric = lyric.replace('\t', "    ");
    let chars: Vec<char> = lyric.chars().collect();
    let mut out = String::new();
    let mut at = 0;
    for (col, name) in chords {
        let pos = snap(&chars, *col).max(at);
        out.extend(&chars[at..pos]);
        out.push_str(&format!("[{name}]"));
        at = pos;
    }
    out.extend(&chars[at..]);
    out
}

/// "Verse 1", "[Chorus]", "Bridge:" -> the tag name ("Verse 1", "Chorus", "Bridge").
fn section(line: &str) -> Option<String> {
    let t = line.trim().trim_start_matches('[').trim_end_matches(':').trim_end_matches(']').trim();
    let lower = t.to_lowercase();
    let word = lower.split_whitespace().next()?;
    const NAMES: [&str; 9] = ["verse", "chorus", "pre-chorus", "prechorus", "bridge", "intro", "outro", "tag", "ending"];
    let rest = lower[word.len()..].trim();
    if t.len() > 24 || !NAMES.contains(&word) || !(rest.is_empty() || rest.chars().all(|c| c.is_ascii_digit())) {
        return None;
    }
    let mut name: String = word.chars().next()?.to_uppercase().chain(word.chars().skip(1)).collect();
    if name == "Prechorus" {
        name = "Pre-Chorus".into();
    }
    Some(if rest.is_empty() { name } else { format!("{name} {rest}") })
}

/// `{start_of_chorus}` -> `#Chorus`, `{comment: Bridge}` -> `#Bridge`; the other directives (title, key, tempo ...) are dropped.
/// Returns None if the line is not a directive.
fn directive(line: &str) -> Option<Option<String>> {
    let inner = line.trim().strip_prefix('{')?.strip_suffix('}')?;
    let (name, value) = inner.split_once(':').map_or((inner, ""), |(a, b)| (a, b.trim()));
    let tag = match name.trim().to_lowercase().as_str() {
        "soc" | "start_of_chorus" => Some("#Chorus".to_string()),
        "sov" | "start_of_verse" => Some(if value.is_empty() { "#Verse".to_string() } else { format!("#{value}") }),
        "sob" | "start_of_bridge" => Some("#Bridge".to_string()),
        "eoc" | "end_of_chorus" | "eov" | "end_of_verse" | "eob" | "end_of_bridge" => Some(String::new()), // ends the stanza
        "c" | "comment" | "ci" | "cb" if !value.is_empty() => Some(section(value).map_or_else(|| format!("#{value}"), |s| format!("#{s}"))),
        _ => None,
    };
    Some(tag)
}

/// Starts a new stanza (a blank line) unless one has just started.
fn break_stanza(out: &mut Vec<String>) {
    if out.last().is_some_and(|l| !l.is_empty()) {
        out.push(String::new());
    }
}

/// A line that already has an inline chord such as `[C]Amazing`.
fn has_inline_chord(line: &str) -> bool {
    let mut rest = line;
    while let Some(open) = rest.find('[') {
        let Some(close) = rest[open..].find(']') else { return false };
        if is_chord(&rest[open + 1..open + close]) {
            return true;
        }
        rest = &rest[open + close..];
    }
    false
}

/// The text with chords written inline and section names as tags. Text without chord lines comes back unchanged.
pub fn convert(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = text.lines().collect();
    // Plain lyrics (a line that only says "Bridge" is a lyric there) come back exactly as they were.
    if !lines.iter().any(|l| directive(l).is_some() || chord_columns(l).is_some() || has_inline_chord(l)) {
        return text;
    }
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        if let Some(tag) = directive(line) {
            if let Some(tag) = tag {
                break_stanza(&mut out);
                if !tag.is_empty() {
                    out.push(tag);
                }
            }
            i += 1;
        } else if let Some(name) = section(line) {
            break_stanza(&mut out);
            out.push(format!("#{name}"));
            i += 1;
        } else if let Some(chords) = chord_columns(line) {
            let lyric = lines.get(i + 1).copied().filter(|n| !n.trim().is_empty() && !n.starts_with(['#', '~']) && chord_columns(n).is_none() && section(n).is_none() && directive(n).is_none());
            if let Some(lyric) = lyric {
                out.push(merge(&chords, lyric));
                i += 2;
            } else {
                out.push(chords.iter().map(|(_, c)| format!("[{c}]")).collect::<Vec<_>>().join(" "));
                i += 1;
            }
        } else {
            out.push(line.trim_end().to_string());
            i += 1;
        }
    }
    while out.first().is_some_and(|l| l.is_empty()) {
        out.remove(0);
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chords_above_lyrics_go_inline() {
        let t = "G       D\nAmazing grace\nEm      C\nhow sweet the sound";
        assert_eq!(convert(t), "[G]Amazing [D]grace\n[Em]how swee[C]t the sound");
    }

    #[test]
    fn a_chord_past_the_end_goes_last_and_chord_only_lines_stay() {
        assert_eq!(convert("C          G\nHi\n\nAm F\n\nLa"), "[C]Hi[G]\n\n[Am] [F]\n\nLa");
    }

    #[test]
    fn plain_lyrics_are_left_alone() {
        assert_eq!(convert("Amazing grace\nhow sweet"), "Amazing grace\nhow sweet");
    }

    #[test]
    fn plain_lyrics_with_section_words_are_not_changed() {
        let t = "Bridge\nand a line  \n\nEnding\nmore";
        assert_eq!(convert(t), t);
    }

    #[test]
    fn the_end_of_a_chordpro_section_ends_the_stanza() {
        let t = "{start_of_chorus}\n[G]Amazing\n{end_of_chorus}\n[C]Next";
        assert_eq!(convert(t), "#Chorus\n[G]Amazing\n\n[C]Next");
    }

    #[test]
    fn a_chord_line_before_a_tag_stays_a_chord_line() {
        assert_eq!(convert("[C] [G]\n#Chorus\nC\nHi"), "[C] [G]\n#Chorus\n[C]Hi");
    }

    #[test]
    fn chordpro_directives_become_tags() {
        let t = "{title: Grace}\n{key: G}\n{start_of_chorus}\n[G]Amazing [D]grace\n{end_of_chorus}\n{comment: Verse 2}\n[C]Next";
        assert_eq!(convert(t), "#Chorus\n[G]Amazing [D]grace\n\n#Verse 2\n[C]Next");
    }

    #[test]
    fn section_names_become_tags() {
        assert_eq!(convert("[Verse 1]\nC\nHello\n\nChorus:\nG\nHey"), "#Verse 1\n[C]Hello\n\n#Chorus\n[G]Hey");
    }

    #[test]
    fn a_chord_never_lands_inside_a_letter_cluster() {
        assert_eq!(convert("C\nകാണും"), "[C]കാണും");
        // Column 1 is the vowel sign of "കാ", so the chord moves to after it.
        assert_eq!(convert(" C\nകാണും"), "കാ[C]ണും");
        // Column 2 is the consonant after a virama ("ക്ത"): the pair stays together.
        assert_eq!(convert("  C\nക്തം"), "ക്തം[C]");
    }
}
