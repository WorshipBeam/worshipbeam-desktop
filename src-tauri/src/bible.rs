use crate::db::nfc;
use rusqlite::Connection;
use serde::Serialize;
use std::collections::HashMap;

/// Malayalam book names (Malayalam Bible 1910 spellings), keyed by USFM code.
/// The Malayalam database only carries English names.
const ML_NAMES: [(&str, &str); 66] = [
    ("GEN", "ഉല്പത്തി"), ("EXO", "പുറപ്പാടു"), ("LEV", "ലേവ്യപുസ്തകം"), ("NUM", "സംഖ്യാപുസ്തകം"),
    ("DEU", "ആവർത്തനപുസ്തകം"), ("JOS", "യോശുവ"), ("JDG", "ന്യായാധിപന്മാർ"), ("RUT", "രൂത്ത്"),
    ("1SA", "1 ശമൂവേൽ"), ("2SA", "2 ശമൂവേൽ"), ("1KI", "1 രാജാക്കന്മാർ"), ("2KI", "2 രാജാക്കന്മാർ"),
    ("1CH", "1 ദിനവൃത്താന്തം"), ("2CH", "2 ദിനവൃത്താന്തം"), ("EZR", "എസ്രാ"), ("NEH", "നെഹെമ്യാവു"),
    ("EST", "എസ്ഥേർ"), ("JOB", "ഇയ്യോബ്"), ("PSA", "സങ്കീർത്തനങ്ങൾ"), ("PRO", "സദൃശവാക്യങ്ങൾ"),
    ("ECC", "സഭാപ്രസംഗി"), ("SNG", "ഉത്തമഗീതം"), ("ISA", "യെശയ്യാവു"), ("JER", "യിരെമ്യാവു"),
    ("LAM", "വിലാപങ്ങൾ"), ("EZK", "യെഹെസ്കേൽ"), ("DAN", "ദാനീയേൽ"), ("HOS", "ഹോശേയ"),
    ("JOL", "യോവേൽ"), ("AMO", "ആമോസ്"), ("OBA", "ഓബദ്യാവു"), ("JON", "യോനാ"),
    ("MIC", "മീഖാ"), ("NAM", "നഹൂം"), ("HAB", "ഹബക്കൂക്"), ("ZEP", "സെഫന്യാവു"),
    ("HAG", "ഹഗ്ഗായി"), ("ZEC", "സെഖര്യാവു"), ("MAL", "മലാഖി"), ("MAT", "മത്തായി"),
    ("MRK", "മർക്കൊസ്"), ("LUK", "ലൂക്കൊസ്"), ("JHN", "യോഹന്നാൻ"), ("ACT", "അപ്പൊസ്തലപ്രവൃത്തികൾ"),
    ("ROM", "റോമർ"), ("1CO", "1 കൊരിന്ത്യർ"), ("2CO", "2 കൊരിന്ത്യർ"), ("GAL", "ഗലാത്യർ"),
    ("EPH", "എഫെസ്യർ"), ("PHP", "ഫിലിപ്പിയർ"), ("COL", "കൊലൊസ്സ്യർ"), ("1TH", "1 തെസ്സലൊനീക്യർ"),
    ("2TH", "2 തെസ്സലൊനീക്യർ"), ("1TI", "1 തിമൊഥെയൊസ്"), ("2TI", "2 തിമൊഥെയൊസ്"), ("TIT", "തീത്തൊസ്"),
    ("PHM", "ഫിലേമോൻ"), ("HEB", "എബ്രായർ"), ("JAS", "യാക്കോബ്"), ("1PE", "1 പത്രൊസ്"),
    ("2PE", "2 പത്രൊസ്"), ("1JN", "1 യോഹന്നാൻ"), ("2JN", "2 യോഹന്നാൻ"), ("3JN", "3 യോഹന്നാൻ"),
    ("JUD", "യൂദാ"), ("REV", "വെളിപ്പാടു"),
];

/// Common abbreviations that are not a prefix of the English name.
const ALIASES: [(&str, &str); 10] = [
    ("gn", "GEN"), ("ex", "EXO"), ("dt", "DEU"), ("ps", "PSA"), ("pr", "PRO"),
    ("mt", "MAT"), ("mk", "MRK"), ("lk", "LUK"), ("jn", "JHN"), ("rv", "REV"),
];

fn ml_name(usfm: &str) -> Option<&'static str> {
    ML_NAMES.iter().find(|(u, _)| *u == usfm).map(|(_, n)| *n)
}

#[derive(Serialize, Debug)]
pub struct Book {
    pub usfm: String,
    /// The name in the Bible's own language.
    pub name: String,
    /// The English name (the same as `name` for an English Bible).
    pub english: String,
    pub chapters: i64,
}

impl Book {
    /// The name for a "book names" choice: "own", "english", or "both" (English, then the Bible's own in brackets
    /// when it differs).
    pub fn label(&self, mode: &str) -> String {
        match mode {
            "english" => self.english.clone(),
            "both" if self.english != self.name => format!("{} ({})", self.english, self.name),
            "both" => self.english.clone(),
            _ => self.name.clone(),
        }
    }
}

#[derive(Serialize, Debug)]
pub struct Verse {
    pub id: String,
    pub num: i64,
    pub text: String,
}

#[derive(Serialize, Debug)]
pub struct CrossRef {
    pub reference: String,
    pub label: String,
    pub book: String,
    pub chapter: i64,
    pub verse: i64,
    pub text: String,
    pub votes: i64,
}

/// Books in canonical order. `ml` selects Malayalam display names.
pub fn books(conn: &Connection, ml: bool) -> rusqlite::Result<Vec<Book>> {
    let mut st = conn.prepare("SELECT usfm, short_name, long_name, chapters FROM books ORDER BY book_id")?;
    let rows = st.query_map([], |r| {
        let usfm: String = r.get(0)?;
        let short: String = r.get(1)?;
        let long: Option<String> = r.get(2)?;
        // An imported Bible in its own script keeps the English name in the long name.
        let english = match long {
            Some(l) if !short.is_ascii() && !l.is_empty() => l,
            _ => short.clone(),
        };
        let name = if ml { ml_name(&usfm).map(String::from).unwrap_or(short) } else { short };
        Ok(Book { usfm, name, english, chapters: r.get(3)? })
    })?;
    rows.collect()
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Reference {
    pub book: String,
    pub chapter: i64,
    pub verse: Option<i64>,
    pub verse_end: Option<i64>,
}

fn norm_name(s: &str) -> String {
    nfc(s).chars().filter(|c| !c.is_whitespace() && *c != '.').flat_map(char::to_lowercase).collect()
}

/// Parses "john 3:16", "1 cor 13:4-7", "psalm 23", "യോഹന്നാൻ 3:16" against the book table.
/// Returns None for unknown books or out-of-range chapters.
pub fn parse_reference(conn: &Connection, input: &str) -> rusqlite::Result<Option<Reference>> {
    let input = nfc(input);
    let is_num_char = |c: char| c.is_ascii_digit() || c.is_whitespace() || matches!(c, ':' | '.' | '-' | '–');
    let chars: Vec<char> = input.trim().chars().collect();
    let Some(split) = chars.iter().rposition(|c| !is_num_char(*c)) else { return Ok(None) };
    let name: String = chars[..=split].iter().collect();
    let nums: String = chars[split + 1..].iter().collect();
    let q = norm_name(&name);

    let mut st = conn.prepare("SELECT usfm, short_name, long_name, chapters FROM books ORDER BY book_id")?;
    let books: Vec<(String, String, String, i64)> = st
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, Option<String>>(2)?.unwrap_or_default(), r.get(3)?)))?
        .collect::<Result<_, _>>()?;

    let names = |b: &(String, String, String, i64)| -> Vec<String> {
        let mut v = vec![norm_name(&b.0), norm_name(&b.1), norm_name(&b.2)];
        if let Some(m) = ml_name(&b.0) {
            v.push(norm_name(m));
        }
        v
    };
    let alias = ALIASES.iter().find(|(a, _)| *a == q).map(|(_, u)| *u);
    let found = books
        .iter()
        .find(|b| Some(b.0.as_str()) == alias || names(b).contains(&q))
        .or_else(|| books.iter().find(|b| [norm_name(&b.0), norm_name(&b.1)].iter().chain(ml_name(&b.0).map(norm_name).iter()).any(|n| n.starts_with(&q))))
        .or_else(|| books.iter().find(|b| norm_name(&b.2).starts_with(&q)));
    let Some(book) = found else { return Ok(None) };

    let groups: Vec<i64> = nums
        .split(|c: char| !c.is_ascii_digit())
        .filter(|g| !g.is_empty())
        .filter_map(|g| g.parse().ok())
        .collect();
    let chapter = groups.first().copied().unwrap_or(1);
    if chapter < 1 || chapter > book.3 {
        return Ok(None);
    }
    Ok(Some(Reference { book: book.0.clone(), chapter, verse: groups.get(1).copied(), verse_end: groups.get(2).copied() }))
}

/// Verse text as stored has paragraph marks (¶) that are not part of the verse.
pub fn clean_verse(text: &str) -> String {
    text.replace('¶', "").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Plain-text verses of one chapter (`versetexts`, never the HTML column).
pub fn chapter(conn: &Connection, book: &str, chapter: i64) -> rusqlite::Result<Vec<Verse>> {
    let mut st = conn.prepare_cached(
        "SELECT verseid, COALESCE(versetexts, '') FROM verses WHERE book=?1 AND chapter=?2 ORDER BY canon_order",
    )?;
    let rows = st.query_map(rusqlite::params![book, chapter], |r| {
        let id: String = r.get(0)?;
        let num = id.rsplit('.').next().and_then(|n| n.parse().ok()).unwrap_or(0);
        Ok(Verse { id, num, text: clean_verse(&r.get::<_, String>(1)?) })
    })?;
    rows.collect()
}

/// The words of these verses, by (book, chapter, verse); a verse the Bible does not have is left out. The table has no
/// index by book and chapter, so reading one chapter goes through the whole Bible: many verses are asked for at once.
pub fn verse_texts(conn: &Connection, wanted: &[(String, i64, i64)]) -> rusqlite::Result<HashMap<(String, i64, i64), String>> {
    let chapters: Vec<String> = wanted.iter().map(|(b, c, _)| format!("{b}.{c}")).collect();
    let keys = serde_json::to_string(&chapters).unwrap_or_default();
    let mut st = conn.prepare_cached(
        "SELECT book, chapter, verseid, COALESCE(versetexts, '') FROM verses
         WHERE book || '.' || chapter IN (SELECT value FROM json_each(?1))",
    )?;
    let mut rows = st.query([keys])?;
    let mut found = HashMap::new();
    while let Some(r) = rows.next()? {
        let (book, chapter, id): (String, i64, String) = (r.get(0)?, r.get(1)?, r.get(2)?);
        let verse = id.rsplit('.').next().and_then(|n| n.parse().ok()).unwrap_or(0);
        if wanted.iter().any(|(b, c, v)| *b == book && *c == chapter && *v == verse) {
            found.insert((book, chapter, verse), clean_verse(&r.get::<_, String>(3)?));
        }
    }
    Ok(found)
}

#[derive(Serialize, Debug)]
pub struct MultiVerse {
    pub id: String,
    pub num: i64,
    /// One text per requested translation, in request order; empty when that translation lacks the verse.
    pub texts: Vec<String>,
}

/// Merges the same chapter from several translations by verse number.
pub fn merge_chapters(chapters: Vec<Vec<Verse>>) -> Vec<MultiVerse> {
    let n = chapters.len();
    let mut by_num: std::collections::BTreeMap<i64, MultiVerse> = Default::default();
    for (k, verses) in chapters.into_iter().enumerate() {
        for v in verses {
            let entry = by_num
                .entry(v.num)
                .or_insert_with(|| MultiVerse { id: v.id.clone(), num: v.num, texts: vec![String::new(); n] });
            entry.texts[k] = v.text;
        }
    }
    by_num.into_values().collect()
}

#[derive(Serialize, Debug)]
pub struct PassageVerse {
    pub id: String,
    pub num: i64,
    /// Verse text per requested translation (empty if that translation lacks the verse).
    pub texts: Vec<String>,
    /// Display reference per translation, e.g. "John 3:16" / "യോഹന്നാൻ 3:16".
    pub refs: Vec<String>,
}

/// Verses `from..=to` of one chapter (the whole chapter when `from` is None), merged across translations.
/// `translations` is (connection, use Malayalam book names). `names` is the book names choice for the references.
pub fn passage(translations: &[(&Connection, bool)], book: &str, chapter: i64, from: Option<i64>, to: Option<i64>, names: &str) -> rusqlite::Result<Vec<PassageVerse>> {
    let mut labels = Vec::new();
    let mut chapters = Vec::new();
    for (conn, ml) in translations {
        labels.push(books(conn, *ml)?.into_iter().find(|b| b.usfm == book).map(|b| b.label(names)).unwrap_or_else(|| book.to_string()));
        chapters.push(self::chapter(conn, book, chapter)?);
    }
    let lo = from.unwrap_or(1);
    let hi = match (from, to) {
        (Some(f), t) => t.unwrap_or(f),
        (None, _) => i64::MAX,
    };
    Ok(merge_chapters(chapters)
        .into_iter()
        .filter(|v| v.num >= lo && v.num <= hi)
        .map(|v| PassageVerse {
            refs: labels.iter().map(|n| format!("{n} {chapter}:{}", v.num)).collect(),
            id: v.id,
            num: v.num,
            texts: v.texts,
        })
        .collect())
}

/// Top cross references for a verse id such as `GEN.1.1`, best-voted first, with the
/// verse text and a display label in the chosen translation. Verses missing from that
/// translation are skipped.
pub fn cross_refs(bible: &Connection, xrefs: &Connection, reference: &str, ml: bool, limit: usize, names: &str) -> rusqlite::Result<Vec<CrossRef>> {
    let mut st = xrefs.prepare_cached(
        "SELECT to_reference, votes FROM cross_references WHERE from_reference=?1 ORDER BY votes DESC LIMIT ?2",
    )?;
    let refs: Vec<(String, i64)> = st
        .query_map(rusqlite::params![reference, limit as i64], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    if refs.is_empty() {
        return Ok(vec![]);
    }
    let labels: HashMap<String, String> = books(bible, ml)?.into_iter().map(|b| (b.usfm.clone(), b.label(names))).collect();
    // One scan for all verses instead of one per reference.
    let marks = vec!["?"; refs.len()].join(",");
    let mut vs = bible.prepare(&format!("SELECT verseid, COALESCE(versetexts, '') FROM verses WHERE verseid IN ({marks})"))?;
    let texts: HashMap<String, String> = vs
        .query_map(rusqlite::params_from_iter(refs.iter().map(|(r, _)| r)), |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    Ok(refs
        .into_iter()
        .filter_map(|(reference, votes)| {
            let text = clean_verse(texts.get(&reference)?);
            let mut p = reference.split('.');
            let (book, chapter, verse) = (p.next()?.to_string(), p.next()?.parse().ok()?, p.next()?.parse().ok()?);
            let label = format!("{} {}:{}", labels.get(&book).unwrap_or(&book), chapter, verse);
            Some(CrossRef { reference, label, book, chapter, verse, text, votes })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{data_dir, open_readonly};

    fn open(name: &str) -> Option<Connection> {
        let p = data_dir(None).join(name);
        p.exists().then(|| open_readonly(&p).unwrap())
    }

    #[test]
    fn malayalam_and_kjv_genesis_1_1() {
        if let Some(c) = open("mal10ro.sqlite") {
            let v = chapter(&c, "GEN", 1).unwrap();
            assert_eq!(v.len(), 31);
            assert_eq!(v[0].num, 1);
            assert!(v[0].text.starts_with("ആദിയിൽ ദൈവം"));
        }
        if let Some(c) = open("engkjv.sqlite") {
            assert!(chapter(&c, "GEN", 1).unwrap()[0].text.starts_with("In the beginning"));
            assert_eq!(books(&c, false).unwrap().len(), 66);
        }
    }

    #[test]
    fn paragraph_marks_are_removed_from_verse_text() {
        assert_eq!(clean_verse("¶ For God  so loved\u{a0}the world "), "For God so loved the world");
        assert_eq!(clean_verse("ആദിയിൽ ദൈവം"), "ആദിയിൽ ദൈവം");
    }

    #[test]
    fn passage_selects_a_verse_range_with_references() {
        let (Some(kjv), Some(mal)) = (open("engkjv.sqlite"), open("mal10ro.sqlite")) else { return };
        let two = [(&mal, true), (&kjv, false)];
        let p = passage(&two, "JHN", 3, Some(16), Some(18), "own").unwrap();
        assert_eq!(p.iter().map(|v| v.num).collect::<Vec<_>>(), vec![16, 17, 18]);
        assert!(p[0].texts[1].starts_with("For God so loved the world"));
        assert!(!p[0].texts[0].is_empty());
        assert_eq!(p[0].refs[1], "John 3:16");
        assert!(p[0].refs[0].ends_with(" 3:16") && p[0].refs[0] != p[0].refs[1]);
        assert_eq!(passage(&two, "JHN", 3, Some(16), None, "own").unwrap().len(), 1);
        assert_eq!(passage(&[(&kjv, false)], "JHN", 3, None, None, "own").unwrap().len(), 36);
    }

    #[test]
    fn merges_two_translations_by_verse_number() {
        let v = |id: &str, num, t: &str| Verse { id: id.into(), num, text: t.into() };
        let m = merge_chapters(vec![
            vec![v("X.1.1", 1, "a1"), v("X.1.3", 3, "a3")],
            vec![v("X.1.1", 1, "b1"), v("X.1.2", 2, "b2")],
        ]);
        let got: Vec<(i64, Vec<&str>)> = m.iter().map(|m| (m.num, m.texts.iter().map(String::as_str).collect())).collect();
        assert_eq!(got, vec![(1, vec!["a1", "b1"]), (2, vec!["", "b2"]), (3, vec!["a3", ""])]);
    }

    #[test]
    fn cross_refs_have_text_and_sorted_votes() {
        let (Some(b), Some(x)) = (open("engkjv.sqlite"), open("crossrefs.sqlite")) else { return };
        let r = cross_refs(&b, &x, "GEN.1.1", false, 10, "own").unwrap();
        assert!(!r.is_empty());
        assert!(r.windows(2).all(|w| w[0].votes >= w[1].votes));
        assert!(r.iter().all(|c| !c.text.is_empty() && c.label.contains(':')));
        // Malayalam is a download, so only check it when it is present.
        let Some(mal) = open("mal10ro.sqlite") else { return };
        let ml = cross_refs(&mal, &x, "GEN.1.1", true, 10, "own").unwrap();
        assert!(ml[0].label.chars().any(|c| ('\u{0d00}'..='\u{0d7f}').contains(&c)));
    }

    fn parse(input: &str) -> Option<Reference> {
        let c = open("engkjv.sqlite")?;
        parse_reference(&c, input).unwrap()
    }

    /// `WB_TEST_BIBLE=/path/to/x.sqlite cargo test -- --ignored verse_lookup --nocapture`.
    #[test]
    #[ignore]
    fn verse_lookup_times_on_a_local_bible() {
        let Ok(path) = std::env::var("WB_TEST_BIBLE") else { return };
        let c = Connection::open(path).unwrap();
        let wanted: Vec<(String, i64, i64)> = (1..=100).map(|n| ("PSA".to_string(), n, 1)).collect();
        let began = std::time::Instant::now();
        for (book, ch, _) in &wanted {
            chapter(&c, book, *ch).unwrap();
        }
        println!("one chapter at a time: {:?}", began.elapsed());
        let began = std::time::Instant::now();
        assert_eq!(verse_texts(&c, &wanted).unwrap().len(), 100);
        println!("all at once: {:?}", began.elapsed());
    }

    #[test]
    fn many_verses_are_read_at_once() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE verses (canon_order TEXT, book TEXT, chapter INTEGER, verseid TEXT, versetexts TEXT);
             INSERT INTO verses VALUES ('1', 'JHN', 3, 'JHN.3.16', '¶ For God so loved'), ('2', 'JHN', 3, 'JHN.3.17', 'For God sent'),
                                       ('3', 'PSA', 23, 'PSA.23.1', 'The LORD is my shepherd');",
        )
        .unwrap();
        let wanted = [("JHN".to_string(), 3, 16), ("PSA".to_string(), 23, 1), ("PSA".to_string(), 23, 9)];
        let found = verse_texts(&c, &wanted).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[&wanted[0]], "For God so loved");
    }

    #[test]
    fn parses_references() {
        if open("engkjv.sqlite").is_none() {
            return;
        }
        let r = |b: &str, c, v, e| Some(Reference { book: b.into(), chapter: c, verse: v, verse_end: e });
        assert_eq!(parse("john 3:16"), r("JHN", 3, Some(16), None));
        assert_eq!(parse("1 cor 13:4-7"), r("1CO", 13, Some(4), Some(7)));
        assert_eq!(parse("1Cor13"), r("1CO", 13, None, None));
        assert_eq!(parse("psalm 23"), r("PSA", 23, None, None));
        assert_eq!(parse("Jn 3.16"), r("JHN", 3, Some(16), None));
        assert_eq!(parse("യോഹന്നാൻ 3:16"), r("JHN", 3, Some(16), None));
        assert_eq!(parse("1 യോഹന്നാൻ 4:8"), r("1JN", 4, Some(8), None));
        assert_eq!(parse("genesis"), r("GEN", 1, None, None));
        assert_eq!(parse("ja 1:3"), r("JAS", 1, Some(3), None)); // a book name may be just its first letters
        assert_eq!(parse("ja 1 3"), r("JAS", 1, Some(3), None)); // a space can stand in for the colon
        assert_eq!(parse("1 co 2 3-5"), r("1CO", 2, Some(3), Some(5)));
        assert_eq!(parse("ja 13"), None); // James has 5 chapters
        assert_eq!(parse("john 99"), None);
        assert_eq!(parse("nonsense 1"), None);
        assert_eq!(parse("12"), None);
    }

    #[test]
    fn book_names_follow_the_choice() {
        let b = Book { usfm: "JHN".into(), name: "യോഹന്നാൻ".into(), english: "John".into(), chapters: 21 };
        assert_eq!(b.label("own"), "യോഹന്നാൻ");
        assert_eq!(b.label("english"), "John");
        assert_eq!(b.label("both"), "John (യോഹന്നാൻ)");
        let e = Book { usfm: "JHN".into(), name: "John".into(), english: "John".into(), chapters: 21 };
        assert_eq!(e.label("both"), "John");
    }

    #[test]
    fn every_book_has_a_malayalam_name() {
        let Some(c) = open("engkjv.sqlite") else { return };
        for b in books(&c, true).unwrap() {
            assert!(ml_name(&b.usfm).is_some(), "{}", b.usfm);
        }
    }
}
