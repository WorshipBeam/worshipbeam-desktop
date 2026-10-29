//! The fonts installed on this computer, and which scripts each can draw. Scanned once per session and kept. Only the
//! family names and the script list are kept, not the fonts themselves.

use serde::Serialize;
use std::sync::OnceLock;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct FontInfo {
    /// The family name, as the web view accepts it in `font-family`.
    pub name: String,
    /// The scripts it can draw, from the list below ("latin", "ml", "ta", ...).
    pub scripts: Vec<&'static str>,
}

/// A consonant, a virama (or similar) and a vowel sign from each script. A font that has all of them can draw the
/// script's joined letters; one that lacks them would show boxes.
const SCRIPTS: &[(&str, [char; 3])] = &[
    ("latin", ['A', 'a', 'g']),
    ("ml", ['\u{0D15}', '\u{0D4D}', '\u{0D3E}']),
    ("ta", ['\u{0B95}', '\u{0BCD}', '\u{0BBE}']),
    ("te", ['\u{0C15}', '\u{0C4D}', '\u{0C3E}']),
    ("kn", ['\u{0C95}', '\u{0CCD}', '\u{0CBE}']),
    ("hi", ['\u{0915}', '\u{094D}', '\u{093E}']),
    ("bn", ['\u{0995}', '\u{09CD}', '\u{09BE}']),
    ("gu", ['\u{0A95}', '\u{0ACD}', '\u{0ABE}']),
    ("pa", ['\u{0A15}', '\u{0A4D}', '\u{0A3E}']),
    ("or", ['\u{0B15}', '\u{0B4D}', '\u{0B3E}']),
    ("si", ['\u{0D9A}', '\u{0DCA}', '\u{0DCF}']),
];

/// One entry per face; faces of the same family are merged, and the result is sorted by name.
pub fn merge(entries: Vec<(String, Vec<&'static str>)>) -> Vec<FontInfo> {
    let mut out: Vec<FontInfo> = Vec::new();
    for (name, scripts) in entries {
        let name = name.trim().to_string();
        // Names starting with a dot are the system's own hidden interface fonts.
        if name.is_empty() || name.starts_with('.') {
            continue;
        }
        match out.iter_mut().find(|f| f.name == name) {
            Some(f) => {
                for s in scripts {
                    if !f.scripts.contains(&s) {
                        f.scripts.push(s);
                    }
                }
            }
            None => out.push(FontInfo { name, scripts }),
        }
    }
    out.sort_by_key(|f| f.name.to_lowercase());
    out
}

fn scan() -> Vec<FontInfo> {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    let faces: Vec<&fontdb::FaceInfo> = db.faces().collect();
    // Reading a few thousand font files is the slow part, so the faces are shared among a few threads.
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get()).clamp(1, 4);
    let share = faces.len().div_ceil(threads).max(1);
    let db = &db;
    let entries: Vec<(String, Vec<&'static str>)> = std::thread::scope(|scope| {
        let workers: Vec<_> = faces
            .chunks(share)
            .map(|part| {
                scope.spawn(move || {
                    part.iter()
                        .filter_map(|face| {
                            let (name, _) = face.families.first()?;
                            let scripts = db
                                .with_face_data(face.id, |data, index| {
                                    let face = ttf_parser::Face::parse(data, index).ok()?;
                                    Some(SCRIPTS.iter().filter(|(_, chars)| chars.iter().all(|c| face.glyph_index(*c).is_some())).map(|(s, _)| *s).collect::<Vec<_>>())
                                })
                                .flatten()
                                .unwrap_or_default();
                            Some((name.clone(), scripts))
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        workers.into_iter().flat_map(|w| w.join().unwrap_or_default()).collect()
    });
    merge(entries)
}

static INSTALLED: OnceLock<Vec<FontInfo>> = OnceLock::new();
pub fn installed() -> &'static [FontInfo] {
    INSTALLED.get_or_init(scan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn faces_of_a_family_are_merged_and_sorted() {
        let fonts = merge(vec![
            ("zeta".into(), vec!["latin"]),
            ("Alpha".into(), vec!["latin"]),
            ("Alpha".into(), vec!["latin", "ml"]), // another face of the same family
            (".SF NS".into(), vec!["latin"]),      // hidden system font
            ("  ".into(), vec![]),
            ("beta".into(), vec![]),
        ]);
        let names: Vec<&str> = fonts.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha", "beta", "zeta"]);
        assert_eq!(fonts[0].scripts, vec!["latin", "ml"]);
    }

    #[test]
    fn scanning_this_computer_works() {
        let fonts = installed();
        // Whatever is installed, the list is sorted and has no duplicates.
        let mut names: Vec<String> = fonts.iter().map(|f| f.name.to_lowercase()).collect();
        let sorted = names.clone();
        names.sort();
        assert_eq!(names, sorted);
        names.dedup();
        assert_eq!(names.len(), sorted.len());
    }
}
