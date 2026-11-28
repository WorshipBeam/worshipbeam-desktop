//! Imports a Bible from an OSIS XML file (`<osis>`), a Zefania XML file (`<XMLBIBLE>`) or a plain `<bible><book><chapter><verse>` XML file into the same `<id>.sqlite` format the downloaded Bibles use.
//! Imported Bibles have ids that start with `my_`, so they never clash with the online ones.

use crate::db::nfc;
use crate::{err, Dbs};
use rusqlite::{params, Connection};
use std::collections::BTreeMap;
use tauri::State;

/// A Bible file is a few MB; anything bigger than this is not one.
const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;

/// The 66 books in Zefania's order (`bnumber` 1 to 66): USFM code, short name, long name.
const BOOKS: [(&str, &str, &str); 66] = [
    ("GEN", "Genesis", "The First Book of Moses Called Genesis"),
    ("EXO", "Exodus", "The Second Book of Moses Called Exodus"),
    ("LEV", "Leviticus", "The Third Book of Moses Called Leviticus"),
    ("NUM", "Numbers", "The Fourth Book of Moses Called Numbers"),
    ("DEU", "Deuteronomy", "The Fifth Book of Moses Called Deuteronomy"),
    ("JOS", "Joshua", "The Book of Joshua"),
    ("JDG", "Judges", "The Book of Judges"),
    ("RUT", "Ruth", "The Book of Ruth"),
    ("1SA", "1 Samuel", "The First Book of Samuel"),
    ("2SA", "2 Samuel", "The Second Book of Samuel"),
    ("1KI", "1 Kings", "The First Book of the Kings"),
    ("2KI", "2 Kings", "The Second Book of the Kings"),
    ("1CH", "1 Chronicles", "The First Book of the Chronicles"),
    ("2CH", "2 Chronicles", "The Second Book of the Chronicles"),
    ("EZR", "Ezra", "The Book of Ezra"),
    ("NEH", "Nehemiah", "The Book of Nehemiah"),
    ("EST", "Esther", "The Book of Esther"),
    ("JOB", "Job", "The Book of Job"),
    ("PSA", "Psalms", "The Book of Psalms"),
    ("PRO", "Proverbs", "The Proverbs"),
    ("ECC", "Ecclesiastes", "Ecclesiastes or, The Preacher"),
    ("SNG", "Song of Solomon", "The Song of Solomon"),
    ("ISA", "Isaiah", "The Book of the Prophet Isaiah"),
    ("JER", "Jeremiah", "The Book of the Prophet Jeremiah"),
    ("LAM", "Lamentations", "The Lamentations of Jeremiah"),
    ("EZK", "Ezekiel", "The Book of the Prophet Ezekiel"),
    ("DAN", "Daniel", "The Book of Daniel"),
    ("HOS", "Hosea", "The Book of Hosea"),
    ("JOL", "Joel", "The Book of Joel"),
    ("AMO", "Amos", "The Book of Amos"),
    ("OBA", "Obadiah", "The Book of Obadiah"),
    ("JON", "Jonah", "The Book of Jonah"),
    ("MIC", "Micah", "The Book of Micah"),
    ("NAM", "Nahum", "The Book of Nahum"),
    ("HAB", "Habakkuk", "The Book of Habakkuk"),
    ("ZEP", "Zephaniah", "The Book of Zephaniah"),
    ("HAG", "Haggai", "The Book of Haggai"),
    ("ZEC", "Zechariah", "The Book of Zechariah"),
    ("MAL", "Malachi", "The Book of Malachi"),
    ("MAT", "Matthew", "The Gospel According to Matthew"),
    ("MRK", "Mark", "The Gospel According to Mark"),
    ("LUK", "Luke", "The Gospel According to Luke"),
    ("JHN", "John", "The Gospel According to John"),
    ("ACT", "Acts", "The Acts of the Apostles"),
    ("ROM", "Romans", "The Epistle of Paul the Apostle to the Romans"),
    ("1CO", "1 Corinthians", "The First Epistle of Paul the Apostle to the Corinthians"),
    ("2CO", "2 Corinthians", "The Second Epistle of Paul the Apostle to the Corinthians"),
    ("GAL", "Galatians", "The Epistle of Paul the Apostle to the Galatians"),
    ("EPH", "Ephesians", "The Epistle of Paul the Apostle to the Ephesians"),
    ("PHP", "Philippians", "The Epistle of Paul the Apostle to the Philippians"),
    ("COL", "Colossians", "The Epistle of Paul the Apostle to the Colossians"),
    ("1TH", "1 Thessalonians", "The First Epistle of Paul the Apostle to the Thessalonians"),
    ("2TH", "2 Thessalonians", "The Second Epistle of Paul the Apostle to the Thessalonians"),
    ("1TI", "1 Timothy", "The First Epistle of Paul the Apostle to Timothy"),
    ("2TI", "2 Timothy", "The Second Epistle of Paul the Apostle to Timothy"),
    ("TIT", "Titus", "The Epistle of Paul the Apostle to Titus"),
    ("PHM", "Philemon", "The Epistle of Paul the Apostle to Philemon"),
    ("HEB", "Hebrews", "The Epistle of Paul the Apostle to the Hebrews"),
    ("JAS", "James", "The General Epistle of James"),
    ("1PE", "1 Peter", "The First Epistle General of Peter"),
    ("2PE", "2 Peter", "The Second Epistle General of Peter"),
    ("1JN", "1 John", "The First Epistle General of John"),
    ("2JN", "2 John", "The Second Epistle of John"),
    ("3JN", "3 John", "The Third Epistle of John"),
    ("JUD", "Jude", "The General Epistle of Jude"),
    ("REV", "Revelation", "The Revelation of Jesus Christ to John"),
];

/// Highest book number accepted (verse ordering keys hold two digits for the book).
const MAX_BOOK: usize = 99;

/// Books beyond the 66 that Bibles carry, matched by the name the file gives them: USFM code, English name, and
/// the spellings (lower case, letters and digits only) that name them.
const EXTRA_BOOKS: &[(&str, &str, &[&str])] = &[
    ("TOB", "Tobit", &["tobit", "tobias"]),
    ("JDT", "Judith", &["judith"]),
    ("ESG", "Esther (Greek)", &["esthergreek", "estherapocrypha", "additionstoesther", "restofesther", "estheratgreek"]),
    ("WIS", "Wisdom of Solomon", &["wisdom", "wisdomofsolomon"]),
    ("SIR", "Sirach", &["sirach", "ecclesiasticus", "wisdomofsirach", "wisdomofjesusthesonofsirach", "wisdomofjesussonofsirach"]),
    ("BAR", "Baruch", &["baruch"]),
    ("LJE", "Letter of Jeremiah", &["letterofjeremiah", "epistleofjeremiah", "epistlejeremiah"]),
    ("S3Y", "Song of the Three Young Men", &["songofthreechildren", "songofthethreeholychildren", "songofthethreeyoungmen", "songofthreeyoungmen", "prayerofazariah", "songofthreejews"]),
    ("SUS", "Susanna", &["susanna"]),
    ("BEL", "Bel and the Dragon", &["belandthedragon", "bel"]),
    ("1MA", "1 Maccabees", &["1maccabees", "imaccabees", "firstmaccabees", "1macc"]),
    ("2MA", "2 Maccabees", &["2maccabees", "iimaccabees", "secondmaccabees", "2macc"]),
    ("3MA", "3 Maccabees", &["3maccabees", "iiimaccabees", "thirdmaccabees", "3macc"]),
    ("4MA", "4 Maccabees", &["4maccabees", "ivmaccabees", "fourthmaccabees", "4macc"]),
    ("MAN", "Prayer of Manasseh", &["prayerofmanasseh", "prayerofmanasses", "manasseh"]),
    ("1ES", "1 Esdras", &["1esdras", "iesdras", "firstesdras"]),
    ("2ES", "2 Esdras", &["2esdras", "iiesdras", "secondesdras"]),
    ("PS2", "Psalm 151", &["psalm151", "psalms151"]),
    ("LAO", "Laodiceans", &["laodiceans", "epistletothelaodiceans"]),
];

/// USFM code, short name and long name of every book in a file. Books 1 to 66 are the standard ones; the others are
/// named by what the file calls them (the standard code when the name is a known one, otherwise `X` and the number).
fn book_names(books: &BTreeMap<usize, (String, i64)>) -> BTreeMap<usize, (String, String, String)> {
    let mut out: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
    let mut used: std::collections::HashSet<String> = BOOKS.iter().map(|b| b.0.to_string()).collect();
    for (&n, (given, _)) in books {
        if n <= BOOKS.len() {
            let (usfm, short, long) = BOOKS[n - 1];
            out.insert(n, (usfm.into(), short.into(), long.into()));
            continue;
        }
        let key: String = given.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
        let known = EXTRA_BOOKS.iter().find(|(_, _, keys)| keys.contains(&key.as_str())).filter(|(code, _, _)| !used.contains(*code));
        let usfm = known.map_or_else(|| format!("X{n:02}"), |(code, _, _)| code.to_string());
        used.insert(usfm.clone());
        let english = known.map_or_else(|| if given.is_empty() { format!("Book {n}") } else { given.clone() }, |(_, name, _)| name.to_string());
        let shown = if given.is_empty() { english.clone() } else { given.clone() };
        out.insert(n, (usfm, shown, english));
    }
    out
}

/// Languages the app recognizes: two-letter code, English name, three-letter codes and other names used in Bible files.
const LANGUAGES: &[(&str, &str, &[&str])] = &[
    ("ml", "Malayalam", &["mal"]), ("ta", "Tamil", &["tam"]), ("te", "Telugu", &["tel"]), ("kn", "Kannada", &["kan"]),
    ("hi", "Hindi", &["hin"]), ("bn", "Bengali", &["ben", "bangla"]), ("en", "English", &["eng"]), ("gu", "Gujarati", &["guj"]),
    ("pa", "Punjabi", &["pan"]), ("mr", "Marathi", &["mar"]), ("ur", "Urdu", &["urd"]), ("or", "Odia", &["ori", "oriya"]),
    ("as", "Assamese", &["asm"]), ("ne", "Nepali", &["nep"]), ("si", "Sinhala", &["sin", "sinhalese"]), ("sa", "Sanskrit", &["san"]),
    ("ar", "Arabic", &["ara"]), ("he", "Hebrew", &["heb"]), ("fa", "Persian", &["fas", "per", "farsi"]), ("es", "Spanish", &["spa"]),
    ("fr", "French", &["fra", "fre"]), ("de", "German", &["deu", "ger"]), ("it", "Italian", &["ita"]), ("pt", "Portuguese", &["por"]),
    ("ru", "Russian", &["rus"]), ("uk", "Ukrainian", &["ukr"]), ("pl", "Polish", &["pol"]), ("nl", "Dutch", &["nld", "dut"]),
    ("sv", "Swedish", &["swe"]), ("da", "Danish", &["dan"]), ("fi", "Finnish", &["fin"]), ("el", "Greek", &["ell", "gre"]),
    ("tr", "Turkish", &["tur"]), ("zh", "Chinese", &["zho", "chi"]), ("ja", "Japanese", &["jpn"]), ("ko", "Korean", &["kor"]),
    ("th", "Thai", &["tha"]), ("vi", "Vietnamese", &["vie"]), ("id", "Indonesian", &["ind"]), ("ms", "Malay", &["msa", "may"]),
    ("tl", "Tagalog", &["tgl", "filipino"]), ("sw", "Swahili", &["swa"]), ("am", "Amharic", &["amh"]), ("af", "Afrikaans", &["afr"]),
    ("zu", "Zulu", &["zul"]), ("yo", "Yoruba", &["yor"]), ("ha", "Hausa", &["hau"]),
];

/// The two-letter code for a language written as its code, its English name or another common name ("Persian", "fas", "fa"); empty when unknown.
pub(crate) fn language_code(text: &str) -> &'static str {
    let t = text.trim().to_lowercase();
    LANGUAGES.iter().find(|(c, name, others)| t == *c || t == name.to_lowercase() || others.contains(&t.as_str())).map_or("", |l| l.0)
}

#[derive(Default, Debug)]
struct Info {
    title: String,
    identifier: String,
    language: String,
    publisher: String,
    rights: String,
    biblename: String,
}

struct Parsed {
    info: Info,
    /// bnumber, book name in the file, chapters
    books: BTreeMap<usize, (String, i64)>,
    /// bnumber, chapter, verse, text
    verses: Vec<(usize, i64, i64, String)>,
}

pub(crate) fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let decoded = rest.find(';').filter(|&end| end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let ch = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ => name
                    .strip_prefix('#')
                    .and_then(|n| n.strip_prefix(['x', 'X']).map(|h| u32::from_str_radix(h, 16)).unwrap_or_else(|| n.parse()).ok())
                    .and_then(char::from_u32),
            };
            ch.map(|c| (c, end))
        });
        match decoded {
            Some((c, end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The value of attribute `name` in the text of a start tag (`VERS vnumber="1"`).
pub(crate) fn attr(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find(name) {
        let start = from + at;
        from = start + name.len();
        let before_ok = start == 0 || lower.as_bytes()[start - 1].is_ascii_whitespace();
        let after = tag[from..].trim_start();
        let Some(after) = after.strip_prefix('=').filter(|_| before_ok) else { continue };
        let after = after.trim_start();
        let Some(quote) = after.chars().next().filter(|c| *c == '"' || *c == '\'') else { continue };
        let value = &after[1..];
        return value.find(quote).map(|end| decode_entities(&value[..end]));
    }
    None
}

fn clean(text: &str) -> String {
    nfc(&text.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// Ends the open verse: keeps it when it has a place and some text.
fn flush_verse(verse: &mut Option<i64>, book: usize, chapter: i64, text: &mut String, verses: &mut Vec<(usize, i64, i64, String)>) {
    if let (Some(v), true) = (verse.take(), book != 0 && chapter > 0) {
        let t = clean(text);
        if !t.is_empty() {
            verses.push((book, chapter, v, t));
        }
    }
    text.clear();
}

/// Reads the Bible out of Zefania XML. Tags inside a verse (notes, Strong's numbers, line breaks) are dropped, keeping the words.
fn parse(xml: &str) -> Result<Parsed, String> {
    let mut info = Info::default();
    let mut books: BTreeMap<usize, (String, i64)> = BTreeMap::new();
    let mut verses = Vec::new();
    let (mut book, mut chapter, mut verse) = (0usize, 0i64, None::<i64>);
    let mut text = String::new();
    let mut note_depth = 0u32;
    let mut in_info = false;
    let mut info_field: Option<String> = None;
    let mut seen_root = false;

    let mut rest = xml;
    while !rest.is_empty() {
        let Some(lt) = rest.find('<') else {
            if verse.is_some() && note_depth == 0 {
                text.push_str(&decode_entities(rest));
            }
            break;
        };
        let chunk = &rest[..lt];
        if note_depth == 0 && (verse.is_some() || info_field.is_some()) {
            text.push_str(&decode_entities(chunk));
        }
        rest = &rest[lt..];
        if let Some(body) = rest.strip_prefix("<!--") {
            rest = body.find("-->").map_or("", |e| &body[e + 3..]);
            continue;
        }
        if let Some(body) = rest.strip_prefix("<![CDATA[") {
            let end = body.find("]]>").unwrap_or(body.len());
            if verse.is_some() && note_depth == 0 {
                text.push_str(&body[..end]);
            }
            rest = body.get(end + 3..).unwrap_or("");
            continue;
        }
        // The end of the tag: a '>' that is not inside a quoted attribute value.
        let mut quote = None;
        let mut end = None;
        for (i, c) in rest.char_indices().skip(1) {
            match (quote, c) {
                (Some(q), c) if c == q => quote = None,
                (None, '"' | '\'') => quote = Some(c),
                (None, '>') => {
                    end = Some(i);
                    break;
                }
                _ => {}
            }
        }
        let end = end.ok_or("The file ends in the middle of a tag.")?;
        let tag = &rest[1..end];
        rest = &rest[end + 1..];
        if tag.starts_with('?') || tag.starts_with('!') {
            continue;
        }
        let closing = tag.starts_with('/');
        let self_closing = tag.ends_with('/');
        let body = tag.trim_start_matches('/').trim_end_matches('/');
        let name = body.split_whitespace().next().unwrap_or("").to_ascii_lowercase();

        if verse.is_some() {
            // Inside a verse: only notes (their text is not scripture) and the verse end matter.
            match (name.as_str(), closing) {
                ("note", false) if !self_closing => note_depth += 1,
                ("note", true) => note_depth = note_depth.saturating_sub(1),
                ("br", _) => text.push(' '),
                ("vers" | "verse", true) => {
                    flush_verse(&mut verse, book, chapter, &mut text, &mut verses);
                    note_depth = 0;
                }
                // A verse that was never closed ends where the next one starts, so the verses after it are not swallowed.
                ("vers" | "verse", false) if !self_closing => {
                    flush_verse(&mut verse, book, chapter, &mut text, &mut verses);
                    note_depth = 0;
                }
                _ => {}
            }
            if verse.is_some() {
                continue;
            }
            if closing {
                continue;
            }
        }
        match (name.as_str(), closing) {
            ("xmlbible" | "bible", false) => {
                seen_root = true;
                info.biblename = attr(body, "biblename").or_else(|| attr(body, "translation")).unwrap_or_default();
            }
            ("information", false) => in_info = true,
            ("information", true) => in_info = false,
            ("title" | "identifier" | "language" | "publisher" | "rights", false) if in_info && !self_closing => {
                info_field = Some(name);
                text.clear();
            }
            (n, true) if info_field.as_deref() == Some(n) => {
                let value = clean(&text);
                match n {
                    "title" => info.title = value,
                    "identifier" => info.identifier = value,
                    "language" => info.language = value,
                    "publisher" => info.publisher = value,
                    _ => info.rights = value,
                }
                info_field = None;
                text.clear();
            }
            ("biblebook" | "book", false) => {
                chapter = 0;
                book = attr(body, "bnumber").or_else(|| attr(body, "number")).and_then(|n| n.trim().parse().ok()).filter(|n| (1..=MAX_BOOK).contains(n)).unwrap_or(0);
                if book != 0 {
                    let given = attr(body, "bname").map(|n| clean(&n)).unwrap_or_default();
                    books.entry(book).or_insert((given, 0));
                }
            }
            ("chapter", false) => {
                chapter = attr(body, "cnumber").or_else(|| attr(body, "number")).and_then(|n| n.trim().parse().ok()).filter(|n| (1..=999).contains(n)).unwrap_or(0);
                if let (Some(b), true) = (books.get_mut(&book), chapter > 0) {
                    b.1 = b.1.max(chapter);
                }
            }
            ("vers" | "verse", false) if !self_closing => {
                // A verse without a usable number gets 0: it is dropped later, but its end tag is still found.
                verse = Some(attr(body, "vnumber").or_else(|| attr(body, "number")).and_then(|n| n.trim().parse().ok()).filter(|n| (1..=999).contains(n)).unwrap_or(0));
                text.clear();
            }
            _ => {}
        }
    }
    if !seen_root {
        return Err("This is not a Bible XML file (there is no XMLBIBLE or bible tag).".into());
    }
    finish(info, books, verses)
}

/// Drops unusable verses and books, and sets each book's chapter count to its last chapter that has verses.
fn finish(info: Info, mut books: BTreeMap<usize, (String, i64)>, mut verses: Vec<(usize, i64, i64, String)>) -> Result<Parsed, String> {
    verses.retain(|v| v.2 > 0);
    let mut last_chapter: BTreeMap<usize, i64> = BTreeMap::new();
    for v in &verses {
        let c = last_chapter.entry(v.0).or_insert(0);
        *c = (*c).max(v.1);
    }
    books.retain(|n, _| last_chapter.contains_key(n));
    for (n, b) in books.iter_mut() {
        b.1 = last_chapter[n];
    }
    if verses.is_empty() {
        return Err("No verses were found in this file.".into());
    }
    Ok(Parsed { info, books, verses })
}

/// OSIS book ids in the same order as `BOOKS`.
const OSIS_BOOKS: [&str; 66] = [
    "Gen", "Exod", "Lev", "Num", "Deut", "Josh", "Judg", "Ruth", "1Sam", "2Sam", "1Kgs", "2Kgs", "1Chr", "2Chr", "Ezra", "Neh", "Esth", "Job", "Ps", "Prov", "Eccl", "Song",
    "Isa", "Jer", "Lam", "Ezek", "Dan", "Hos", "Joel", "Amos", "Obad", "Jonah", "Mic", "Nah", "Hab", "Zeph", "Hag", "Zech", "Mal", "Matt", "Mark", "Luke", "John", "Acts", "Rom",
    "1Cor", "2Cor", "Gal", "Eph", "Phil", "Col", "1Thess", "2Thess", "1Tim", "2Tim", "Titus", "Phlm", "Heb", "Jas", "1Pet", "2Pet", "1John", "2John", "3John", "Jude", "Rev",
];

/// OSIS ids of the other books Bibles carry, with the name `EXTRA_BOOKS` knows them by. They become books 67 and up in this order.
const OSIS_EXTRA: [(&str, &str); 18] = [
    ("Tob", "Tobit"), ("Jdt", "Judith"), ("AddEsth", "Esther Greek"), ("Wis", "Wisdom of Solomon"), ("Sir", "Sirach"), ("Bar", "Baruch"), ("EpJer", "Letter of Jeremiah"),
    ("PrAzar", "Song of the Three Young Men"), ("Sus", "Susanna"), ("Bel", "Bel and the Dragon"), ("1Macc", "1 Maccabees"), ("2Macc", "2 Maccabees"), ("3Macc", "3 Maccabees"),
    ("4Macc", "4 Maccabees"), ("PrMan", "Prayer of Manasseh"), ("1Esd", "1 Esdras"), ("2Esd", "2 Esdras"), ("AddPs", "Psalm 151"),
];

/// The book number (as in `BOOKS`, extras after) and the name to remember for an OSIS book id; 0 when there is no room for another book.
/// Ids this app does not know are numbered after the known extras, in the order they appear.
fn osis_book(id: &str, unknown: &mut Vec<String>) -> (usize, String) {
    let id = id.trim();
    if let Some(i) = OSIS_BOOKS.iter().position(|b| b.eq_ignore_ascii_case(id)) {
        return (i + 1, String::new());
    }
    // Some files use the older ids WisSol and EsthGr.
    let id = match id.to_ascii_lowercase().as_str() {
        "wissol" => "Wis",
        "esthgr" => "AddEsth",
        _ => id,
    };
    if let Some(i) = OSIS_EXTRA.iter().position(|b| b.0.eq_ignore_ascii_case(id)) {
        return (BOOKS.len() + 1 + i, OSIS_EXTRA[i].1.into());
    }
    if id.is_empty() {
        return (0, String::new());
    }
    let at = unknown.iter().position(|u| u == id).unwrap_or_else(|| {
        unknown.push(id.into());
        unknown.len() - 1
    });
    let n = BOOKS.len() + OSIS_EXTRA.len() + 1 + at;
    if n > MAX_BOOK { (0, String::new()) } else { (n, id.into()) }
}

/// Book id, chapter and verse of an OSIS reference ("Gen.1.1"). A work prefix ("KJV:"), a verse range or list (only the first verse is kept) and a part mark ("!b") are accepted.
fn osis_ref(id: &str) -> Option<(&str, i64, i64)> {
    let first = id.split_whitespace().next()?.split('-').next()?.split('!').next()?;
    let mut parts = first.rsplit(':').next()?.split('.');
    let (book, chapter, verse) = (parts.next()?, parts.next()?, parts.next()?);
    Some((book, chapter.parse().ok().filter(|c| (1..=999).contains(c))?, verse.parse().ok().filter(|v| (1..=999).contains(v))?))
}

/// The end of the tag at the start of `rest` (a `>` that is not inside a quoted value): the tag's inside and what follows it.
fn split_tag(rest: &str) -> Result<(&str, &str), String> {
    let mut quote = None;
    for (i, c) in rest.char_indices().skip(1) {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (None, '"' | '\'') => quote = Some(c),
            (None, '>') => return Ok((&rest[1..i], &rest[i + 1..])),
            _ => {}
        }
    }
    Err("The file ends in the middle of a tag.".into())
}

/// True when the file's root element is `<osis>` (OSIS XML) rather than Zefania. The prolog, comments and a DOCTYPE before the root are skipped.
fn is_osis(xml: &str) -> bool {
    let mut rest = xml;
    while let Some(lt) = rest.find('<') {
        rest = &rest[lt..];
        let skip_to = if rest.starts_with("<!--") {
            rest.find("-->").map(|e| e + 3)
        } else if rest.starts_with("<?") {
            rest.find("?>").map(|e| e + 2)
        } else if rest.starts_with("<!") {
            // A DOCTYPE may hold an internal subset in [ ].
            match (rest.find('['), rest.find('>')) {
                (Some(o), Some(c)) if o < c => rest.find("]>").map(|e| e + 2),
                (_, Some(c)) => Some(c + 1),
                _ => None,
            }
        } else {
            let name: String = rest[1..].chars().take_while(|c| !c.is_whitespace() && *c != '>' && *c != '/').collect();
            return name.rsplit(':').next().is_some_and(|n| n.eq_ignore_ascii_case("osis"));
        };
        match skip_to {
            Some(n) => rest = &rest[n..],
            None => return false,
        }
    }
    false
}

/// Reads the Bible out of OSIS XML. Verses are either `<verse osisID="Gen.1.1">text</verse>` or milestones
/// (`<verse sID=".."/>text<verse eID=".."/>`). Notes and headings are dropped, keeping the words; Strong's and other markup are ignored.
fn parse_osis(xml: &str) -> Result<Parsed, String> {
    let mut info = Info::default();
    let mut books: BTreeMap<usize, (String, i64)> = BTreeMap::new();
    let mut unknown: Vec<String> = Vec::new();
    let mut too_many_books = false;
    let mut verses = Vec::new();
    let (mut book, mut chapter, mut verse) = (0usize, 0i64, None::<i64>);
    let mut text = String::new();
    let mut skip = 0u32;
    let mut titles: Vec<bool> = Vec::new();
    let (mut in_header, mut seen_root) = (false, false);
    let mut info_field: Option<String> = None;

    let mut rest = xml;
    while let Some(lt) = rest.find('<') {
        if skip == 0 && (verse.is_some() || info_field.is_some()) {
            text.push_str(&decode_entities(&rest[..lt]));
        }
        rest = &rest[lt..];
        if let Some(body) = rest.strip_prefix("<!--") {
            rest = body.find("-->").map_or("", |e| &body[e + 3..]);
            continue;
        }
        if let Some(body) = rest.strip_prefix("<![CDATA[") {
            let end = body.find("]]>").unwrap_or(body.len());
            if skip == 0 && (verse.is_some() || info_field.is_some()) {
                text.push_str(&body[..end]);
            }
            rest = body.get(end + 3..).unwrap_or("");
            continue;
        }
        let (tag, after) = split_tag(rest)?;
        rest = after;
        if tag.starts_with('?') || tag.starts_with('!') {
            continue;
        }
        let closing = tag.starts_with('/');
        let self_closing = tag.ends_with('/');
        let body = tag.trim_start_matches('/').trim_end_matches('/');
        let full = body.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
        let name = full.rsplit(':').next().unwrap_or("");

        if in_header || name == "header" {
            match (name, closing) {
                ("header", c) => in_header = !c && !self_closing,
                ("title" | "identifier" | "language" | "publisher" | "rights", false) if !self_closing => {
                    info_field = Some(name.to_string());
                    text.clear();
                }
                (n, true) if info_field.as_deref() == Some(n) => {
                    let value = clean(&text);
                    let slot = match n {
                        "title" => &mut info.title,
                        "identifier" => &mut info.identifier,
                        "language" => &mut info.language,
                        "publisher" => &mut info.publisher,
                        _ => &mut info.rights,
                    };
                    if slot.is_empty() {
                        *slot = value;
                    }
                    info_field = None;
                    text.clear();
                }
                _ => {}
            }
            continue;
        }

        match (name, closing) {
            ("osis", false) => seen_root = true,
            ("osistext", false) => {
                seen_root = true;
                info.biblename = attr(body, "osisidwork").unwrap_or_default();
                info.language = attr(body, "xml:lang").unwrap_or_default();
            }
            ("div", false) if attr(body, "type").is_some_and(|t| t.eq_ignore_ascii_case("book")) => {
                flush_verse(&mut verse, book, chapter, &mut text, &mut verses);
                skip = 0;
                titles.clear();
                chapter = 0;
                let (n, given) = osis_book(&attr(body, "osisid").unwrap_or_default(), &mut unknown);
                book = n;
                if n != 0 {
                    books.entry(n).or_insert((given, 0));
                } else {
                    too_many_books = true;
                }
            }
            ("chapter", c) => {
                flush_verse(&mut verse, book, chapter, &mut text, &mut verses);
                skip = 0;
                titles.clear();
                if !c && attr(body, "eid").is_none() {
                    chapter = attr(body, "osisid").and_then(|id| id.split('.').nth(1).and_then(|n| n.parse().ok())).filter(|n| (1..=999).contains(n)).unwrap_or(0);
                }
            }
            ("verse", true) | ("verse", false) if closing || attr(body, "eid").is_some() => {
                flush_verse(&mut verse, book, chapter, &mut text, &mut verses);
                skip = 0;
                titles.clear();
            }
            ("verse", false) => {
                flush_verse(&mut verse, book, chapter, &mut text, &mut verses);
                skip = 0;
                titles.clear();
                // A verse without a usable reference gets 0: it is dropped later, but its text is not added to the verse before it.
                verse = Some(0);
                let id = attr(body, "osisid").or_else(|| attr(body, "sid"));
                if let Some((b, c, v)) = id.as_deref().and_then(osis_ref) {
                    let (n, given) = osis_book(b, &mut unknown);
                    if n != 0 {
                        books.entry(n).or_insert((given, 0));
                        (book, chapter, verse) = (n, c, Some(v));
                    } else {
                        too_many_books = true;
                    }
                } else if let Some(v) = attr(body, "n").and_then(|n| n.trim().parse::<i64>().ok()).filter(|v| (1..=999).contains(v)) {
                    verse = Some(v);
                }
            }
            ("note", false) if !self_closing => skip += 1,
            ("note", true) => skip = skip.saturating_sub(1),
            ("title", false) if !self_closing => {
                // A heading is not scripture, unless the file marks it as part of the text (a psalm's title line).
                let drop = !attr(body, "canonical").is_some_and(|c| c.eq_ignore_ascii_case("true"));
                titles.push(drop);
                skip += u32::from(drop);
            }
            ("title", true) => skip = skip.saturating_sub(u32::from(titles.pop().unwrap_or(false))),
            ("lb" | "l" | "lg" | "p" | "br", _) if verse.is_some() => text.push(' '),
            _ => {}
        }
    }
    flush_verse(&mut verse, book, chapter, &mut text, &mut verses);
    if !seen_root {
        return Err("This is not an OSIS Bible file (there is no osis tag).".into());
    }
    if too_many_books {
        return Err("This file has more books than a Bible; it cannot be added.".into());
    }
    // The parts of one verse (Gen.1.5!a, Gen.1.5!b) or a verse split in two places are joined into one verse.
    let mut joined: Vec<(usize, i64, i64, String)> = Vec::with_capacity(verses.len());
    for v in verses {
        match joined.last_mut() {
            Some(last) if (last.0, last.1, last.2) == (v.0, v.1, v.2) => {
                last.3.push(' ');
                last.3.push_str(&v.3);
            }
            _ => joined.push(v),
        }
    }
    finish(info, books, joined)
}

/// The language code found from the file's language field (a code or a name), then from names in the Bible name, title or
/// file name. Empty when unknown.
fn detect_language(field: &str, texts: &[&str]) -> &'static str {
    let from_field = language_code(field.split(['-', '_']).next().unwrap_or(""));
    if !from_field.is_empty() {
        return from_field;
    }
    for t in texts {
        let lower = t.to_lowercase();
        let words: Vec<&str> = lower.split(|c: char| !c.is_alphabetic()).collect();
        if let Some(l) = LANGUAGES.iter().find(|(_, name, others)| words.contains(&name.to_lowercase().as_str()) || others.iter().any(|o| o.len() > 3 && words.contains(o))) {
            return l.0;
        }
    }
    ""
}

/// `my_` plus the letters and digits of the name that are plain ASCII.
fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('_') {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() { "bible".into() } else { trimmed.chars().take(40).collect() }
}

/// Reports how far an import is: the stage (`reading`, `saving`, `finishing`) and, while saving, verses done of total.
type Progress<'a> = &'a dyn Fn(&str, u64, u64);

#[allow(clippy::too_many_arguments)]
fn write_database(path: &std::path::Path, p: &Parsed, id: &str, title: &str, abbr: &str, language: &str, stamp: &str, progress: Progress) -> rusqlite::Result<()> {
    let mut conn = Connection::open(path)?;
    conn.execute_batch(
        "CREATE TABLE meta (tablename TEXT PRIMARY KEY, title TEXT, alt_title TEXT, abbreviation TEXT, revision INTEGER, language TEXT, publisher TEXT, copyright TEXT, copyright_html TEXT, downloadable INTEGER NOT NULL DEFAULT 0, exported_at TEXT NOT NULL);
         CREATE TABLE books (book_id INTEGER PRIMARY KEY, usfm TEXT NOT NULL UNIQUE, short_name TEXT NOT NULL, long_name TEXT, canon TEXT NOT NULL, chapters INTEGER NOT NULL);
         CREATE TABLE verses (canon_order VARCHAR(16) PRIMARY KEY, book VARCHAR(4) NOT NULL, chapter INTEGER NOT NULL, verseid VARCHAR(64) NOT NULL, versetexts TEXT);",
    )?;
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO meta VALUES (?1, ?2, ?2, ?3, 1, ?4, ?5, ?6, NULL, 0, ?7)",
        params![id, title, abbr, language, nfc(&p.info.publisher), nfc(&p.info.rights), stamp],
    )?;
    let names = book_names(&p.books);
    for (n, (given, chapters)) in &p.books {
        let (usfm, short, long) = &names[n];
        // A book name in the file's own script is what the people using this Bible expect to see; the English names still work for typing.
        let native = *n <= BOOKS.len() && !given.is_empty() && !given.is_ascii();
        let (short_name, long_name) = if native { (given.as_str(), short.as_str()) } else { (short.as_str(), long.as_str()) };
        let canon = match *n { 1..=39 => "ot", 40..=66 => "nt", _ => "dc" };
        tx.execute("INSERT INTO books VALUES (?1, ?2, ?3, ?4, ?5, ?6)", params![*n as i64, usfm, short_name, long_name, canon, chapters])?;
    }
    {
        let mut put = tx.prepare("INSERT OR IGNORE INTO verses VALUES (?1, ?2, ?3, ?4, ?5)")?;
        let total = p.verses.len() as u64;
        for (i, (n, chapter, verse, text)) in p.verses.iter().enumerate() {
            if i % 2000 == 0 {
                progress("saving", i as u64, total);
            }
            let usfm = names[n].0.as_str();
            put.execute(params![format!("{n:02}{chapter:03}{verse:03}"), usfm, chapter, format!("{usfm}.{chapter}.{verse}"), text])?;
        }
    }
    tx.commit()
}

/// A file read and given its default name, abbreviation and language.
struct Loaded {
    parsed: Parsed,
    title: String,
    abbr: String,
    language: &'static str, // two-letter code
}

fn load(source: &std::path::Path) -> Result<Loaded, String> {
    if !matches!(source.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref(), Some("xml" | "osis")) || !source.is_absolute() {
        return Err("Choose a Zefania or OSIS XML Bible file (.xml).".into());
    }
    if std::fs::metadata(source).map_err(|_| "Could not read that file.".to_string())?.len() > MAX_FILE_BYTES {
        return Err("That file is larger than a Bible should be.".into());
    }
    let bytes = std::fs::read(source).map_err(|_| "Could not read that file.".to_string())?;
    let xml = std::str::from_utf8(&bytes).map_err(|_| "The file is not UTF-8 text, so it cannot be read.".to_string())?;
    let xml = xml.trim_start_matches('\u{feff}');
    let parsed = if is_osis(xml) { parse_osis(xml)? } else { parse(xml)? };
    let stem = source.file_stem().and_then(|n| n.to_str()).unwrap_or("").to_string();
    let info = &parsed.info;
    let title = [&info.title, &info.biblename, &stem].into_iter().find(|t| !t.is_empty()).cloned().unwrap_or_else(|| "Imported Bible".into());
    let abbr = [&info.identifier, &info.biblename, &info.title, &stem].into_iter().find(|t| t.chars().count() <= 12 && t.chars().count() >= 2 && t.chars().any(char::is_alphabetic)).cloned().unwrap_or_else(|| slug(&title).to_uppercase().chars().take(8).collect());
    let language = detect_language(&info.language, &[&info.biblename, &info.title, &stem]);
    Ok(Loaded { parsed, title, abbr, language })
}

/// What the user can change before a file is added.
#[derive(serde::Deserialize, Default)]
pub struct Choices {
    title: Option<String>,
    abbr: Option<String>,
    language: Option<String>,
}

fn choice(value: &Option<String>, max_chars: usize) -> Option<String> {
    let v = clean(value.as_deref()?);
    (!v.is_empty()).then(|| v.chars().take(max_chars).collect())
}

fn import(s: &Dbs, source: &std::path::Path, choices: &Choices, progress: Progress) -> Result<(), String> {
    progress("reading", 0, 0);
    let Loaded { parsed, title, abbr, language } = load(source)?;
    let title = choice(&choices.title, 120).unwrap_or(title);
    let abbr = choice(&choices.abbr, 12).unwrap_or(abbr);
    let language = match choices.language.as_deref() {
        Some(l) => language_code(l),
        None => language,
    };

    // An imported Bible never replaces one that is already there: a taken id gets a number.
    std::fs::create_dir_all(&s.bible_dir).map_err(err)?;
    let base = format!("my_{}", slug([&abbr, &title].into_iter().find(|n| n.is_ascii()).unwrap_or(&title)));
    let mut id = base.clone();
    let mut n = 2;
    while s.bible_dir.join(format!("{id}.sqlite")).exists() || s.bibles.read().map_err(err)?.contains_key(&id) {
        id = format!("{base}_{n}");
        n += 1;
    }
    let part = s.bible_dir.join(format!("{id}.sqlite.part"));
    let _ = std::fs::remove_file(&part);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs()).to_string();
    let built = write_database(&part, &parsed, &id, &title, &abbr, language, &stamp, progress)
        .map_err(err)
        .and_then(|()| {
            progress("finishing", 0, 0);
            crate::bible_store::check_bible_file(&part)
        });
    let result = built.and_then(|()| crate::bible_store::install(s, &id, &part));
    let _ = std::fs::remove_file(&part);
    result
}

#[derive(serde::Serialize, Clone)]
struct ImportProgress {
    stage: String,
    done: u64,
    total: u64,
}

/// Adds the Bible in a Zefania or OSIS XML file to the app, with the name, abbreviation and language the user confirmed.
#[tauri::command]
pub async fn import_bible(app: tauri::AppHandle, path: String, choices: Option<Choices>) -> Result<(), String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Emitter;
        let s: State<'_, Dbs> = app.state();
        let report = |stage: &str, done: u64, total: u64| {
            let _ = app.emit_to("main", "bible:import-progress", ImportProgress { stage: stage.into(), done, total });
        };
        import(&s, std::path::Path::new(&path), &choices.unwrap_or_default(), &report)
    })
    .await
    .map_err(err)?
}

#[derive(serde::Serialize)]
pub struct Preview {
    path: String,
    /// The file's name, for the list.
    file: String,
    title: String,
    abbr: String,
    language: String,
    books: usize,
    verses: usize,
    /// Why the file cannot be added; the other fields are empty then.
    error: Option<String>,
}

/// Reads each chosen file (without adding anything) so the dialog can show what is in it.
#[tauri::command]
pub async fn preview_bible_files(paths: Vec<String>) -> Result<Vec<Preview>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .take(30)
            .map(|path| {
                let file = std::path::Path::new(&path).file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
                match load(std::path::Path::new(&path)) {
                    Ok(l) => Preview { path, file, title: l.title, abbr: l.abbr, language: l.language.into(), books: l.parsed.books.len(), verses: l.parsed.verses.len(), error: None },
                    Err(e) => Preview { path, file, title: String::new(), abbr: String::new(), language: String::new(), books: 0, verses: 0, error: Some(e) },
                }
            })
            .collect()
    })
    .await
    .map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "\u{feff}<?xml version=\"1.0\"?><!-- c --><XMLBIBLE biblename='Malayalam'>\
        <INFORMATION><title>Malayalam 1956</title><identifier>MAL1956</identifier><language>MAL</language></INFORMATION>\
        <BIBLEBOOK bnumber=\"1\" bname=\"Genesis\"><CHAPTER cnumber=\"1\">\
        <VERS vnumber=\"1\">ആദിയില്‍ ദൈവം &amp; <NOTE>skip</NOTE>ഭൂമിയും<gr str=\"1\"> സൃഷ്ടിച്ചു</gr>.</VERS>\
        <VERS vnumber=\"2\">   </VERS><VERS vnumber=\"3\">മൂന്ന്<BR/>വരി</VERS></CHAPTER>\
        <CHAPTER cnumber=\"2\"><VERS vnumber=\"1\">രണ്ടു</VERS></CHAPTER></BIBLEBOOK>\
        <BIBLEBOOK bnumber=\"100\" bname=\"X\"><CHAPTER cnumber=\"1\"><VERS vnumber=\"1\">no</VERS></CHAPTER></BIBLEBOOK></XMLBIBLE>";

    #[test]
    fn reads_books_chapters_and_verses_keeping_malayalam_whole() {
        let p = parse(SAMPLE.trim_start_matches('\u{feff}')).unwrap();
        assert_eq!(p.info.title, "Malayalam 1956");
        assert_eq!(p.info.identifier, "MAL1956");
        assert_eq!(p.books.len(), 1);
        assert_eq!(p.books[&1].1, 2);
        let texts: Vec<_> = p.verses.iter().map(|v| (v.1, v.2, v.3.as_str())).collect();
        assert_eq!(texts, vec![(1, 1, "ആദിയില്‍ ദൈവം & ഭൂമിയും സൃഷ്ടിച്ചു."), (1, 3, "മൂന്ന് വരി"), (2, 1, "രണ്ടു")]);
    }

    const OSIS: &str = "<?xml version=\"1.0\"?><osis xmlns=\"http://www.bibletechnologies.net/2003/OSIS/namespace\"><osisText osisIDWork=\"KJV\" xml:lang=\"en\">\
        <header><work osisWork=\"KJV\"><title>King James</title><identifier type=\"OSIS\">Bible.KJV</identifier><rights>Public domain</rights></work></header>\
        <div type=\"book\" osisID=\"Gen\"><chapter osisID=\"Gen.1\"><title>Heading</title>\
        <verse osisID=\"Gen.1.1\">In the <w lemma=\"x\">beginning</w> God<note>skip me</note> created.</verse>\
        <verse osisID=\"Gen.1.2 Gen.1.3\"><l>line one</l><l>line two</l></verse></chapter>\
        <chapter sID=\"Gen.2\" osisID=\"Gen.2\"/><verse sID=\"Gen.2.1\" osisID=\"Gen.2.1\"/>\u{0d25}\u{0d4d}<p>x</p> milestone<verse eID=\"Gen.2.1\"/><chapter eID=\"Gen.2\"/></div>\
        <div type=\"book\" osisID=\"Tob\"><chapter osisID=\"Tob.1\"><verse osisID=\"Tob.1.1\">tobit one</verse></chapter></div>\
        <div type=\"book\" osisID=\"Ps\"><chapter osisID=\"Ps.3\"><verse osisID=\"Ps.3.1\"><title type=\"psalm\" canonical=\"true\">A psalm.</title> Lord!</verse></chapter></div></osisText></osis>";

    #[test]
    fn osis_container_and_milestone_verses_are_read() {
        assert!(is_osis(OSIS));
        assert!(!is_osis(SAMPLE));
        let p = parse_osis(OSIS).unwrap();
        assert_eq!((p.info.title.as_str(), p.info.identifier.as_str(), p.info.biblename.as_str(), p.info.language.as_str()), ("King James", "Bible.KJV", "KJV", "en"));
        let v: Vec<_> = p.verses.iter().map(|v| (v.0, v.1, v.2, v.3.as_str())).collect();
        assert_eq!(v[0], (1, 1, 1, "In the beginning God created."));
        assert_eq!(v[1], (1, 1, 2, "line one line two"));
        assert_eq!(v[2], (1, 2, 1, "\u{0d25}\u{0d4d} x milestone"));
        assert_eq!(v[3], (67, 1, 1, "tobit one"));
        assert_eq!(v[4], (19, 3, 1, "A psalm. Lord!"));
        assert_eq!(book_names(&p.books)[&67].0, "TOB");
        assert_eq!(p.books[&1].1, 2);
    }

    #[test]
    fn osis_review_fixes() {
        // Wis / AddEsth ids, and the older WisSol
        let mut u = Vec::new();
        assert_eq!(osis_book("Wis", &mut u).1, "Wisdom of Solomon");
        assert_eq!(osis_book("WisSol", &mut u).0, osis_book("Wis", &mut u).0);
        assert_eq!(osis_book("AddEsth", &mut u).1, "Esther Greek");
        // a self-closing header does not swallow the file
        let p = parse_osis("<osis><osisText><header/><div type=\"book\" osisID=\"Gen\"><chapter osisID=\"Gen.1\"><verse osisID=\"Gen.1.1\">a</verse></chapter></div></osisText></osis>").unwrap();
        assert_eq!(p.verses.len(), 1);
        // detection skips a long comment and a DOCTYPE
        let long = format!("<?xml version=\"1.0\"?><!-- {} <osis> --><!DOCTYPE x [ <!ENTITY a \"b\"> ]><osis/>", "x".repeat(9000));
        assert!(is_osis(&long));
        assert!(!is_osis("<!-- <osis> --><XMLBIBLE/>"));
        // parts of one verse are joined; an open note does not hide the next chapter
        let p = parse_osis("<osis><div type=\"book\" osisID=\"Gen\"><chapter osisID=\"Gen.1\"><verse osisID=\"Gen.1.5!a\">one <note>open</verse><verse osisID=\"Gen.1.5!b\">two</verse></chapter><chapter osisID=\"Gen.2\"><verse osisID=\"Gen.2.1\">three</verse></chapter></div></osis>").unwrap();
        let v: Vec<_> = p.verses.iter().map(|v| (v.1, v.2, v.3.as_str())).collect();
        assert_eq!(v, vec![(1, 5, "one two"), (2, 1, "three")]);
        // too many unknown books is an error, not a partial import
        let mut xml = String::from("<osis>");
        for i in 0..40 {
            xml.push_str(&format!("<div type=\"book\" osisID=\"Zz{i}\"><chapter osisID=\"Zz{i}.1\"><verse osisID=\"Zz{i}.1.1\">t</verse></chapter></div>"));
        }
        assert!(parse_osis(&(xml + "</osis>")).is_err());
    }

    #[test]
    fn osis_references_are_split() {
        assert_eq!(osis_ref("Gen.1.1"), Some(("Gen", 1, 1)));
        assert_eq!(osis_ref("KJV:Gen.1.2-Gen.1.4"), Some(("Gen", 1, 2)));
        assert_eq!(osis_ref("Gen.1.5!b"), Some(("Gen", 1, 5)));
        assert_eq!(osis_ref("Gen.1"), None);
        assert!(parse_osis("<html></html>").is_err());
    }

    #[test]
    fn the_book_chapter_verse_layout_is_read_too() {
        let xml = "<bible translation=\"Persian Bible\"><testament name=\"Old\"><book number=\"1\"><chapter number=\"1\"><verse number=\"1\">در ابتدا</verse><verse number=\"2\">دو</verse></chapter></book></testament></bible>";
        let p = parse(xml).unwrap();
        assert_eq!(p.info.biblename, "Persian Bible");
        assert_eq!(p.verses.len(), 2);
        assert_eq!(detect_language("", &["Persian Bible"]), "fa");
    }

    #[test]
    fn books_after_the_66_are_kept_and_named() {
        let xml = "<XMLBIBLE><BIBLEBOOK bnumber=\"1\" bname=\"Genesis\"><CHAPTER cnumber=\"1\"><VERS vnumber=\"1\">a</VERS></CHAPTER></BIBLEBOOK>\
            <BIBLEBOOK bnumber=\"67\" bname=\"Tobit\"><CHAPTER cnumber=\"1\"><VERS vnumber=\"1\">tobit one</VERS></CHAPTER></BIBLEBOOK>\
            <BIBLEBOOK bnumber=\"68\" bname=\"Mystery Book\"><CHAPTER cnumber=\"2\"><VERS vnumber=\"1\">x</VERS></CHAPTER></BIBLEBOOK></XMLBIBLE>";
        let p = parse(xml).unwrap();
        let names = book_names(&p.books);
        assert_eq!(names[&67].0, "TOB");
        assert_eq!(names[&68].0, "X68");
        let dir = std::env::temp_dir().join(format!("wb-import-dc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("my_dc.sqlite");
        let _ = std::fs::remove_file(&path);
        write_database(&path, &p, "my_dc", "T", "T", "en", "0", &|_, _, _| {}).unwrap();
        let (_, conn) = crate::open_bible(&path, true).unwrap();
        let c = conn.lock().unwrap();
        assert_eq!(crate::bible::books(&c, false).unwrap().len(), 3);
        assert_eq!(crate::bible::chapter(&c, "TOB", 1).unwrap()[0].text, "tobit one");
        assert_eq!(crate::bible::parse_reference(&c, "tobit 1:1").unwrap().unwrap().book, "TOB");
        assert_eq!(crate::bible::parse_reference(&c, "mystery book 2").unwrap().unwrap().book, "X68");
        drop(c);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unclosed_verse_does_not_swallow_the_next_ones_and_empty_books_are_dropped() {
        let xml = "<XMLBIBLE><BIBLEBOOK bnumber=\"1\"><CHAPTER cnumber=\"1\"><VERS vnumber=\"1\">one<VERS vnumber=\"2\">two</VERS></CHAPTER></BIBLEBOOK>\
            <BIBLEBOOK bnumber=\"2\"><CHAPTER cnumber=\"5\"><VERS vnumber=\"1\"> </VERS></CHAPTER></BIBLEBOOK></XMLBIBLE>";
        let p = parse(xml).unwrap();
        let v: Vec<_> = p.verses.iter().map(|v| (v.2, v.3.as_str())).collect();
        assert_eq!(v, vec![(1, "one"), (2, "two")]);
        assert_eq!(p.books.len(), 1);
        assert_eq!(attr("C cnumber=1 number=\"7\"", "number").as_deref(), Some("7"));
    }

    #[test]
    fn a_file_without_the_bible_tag_or_verses_is_refused() {
        assert!(parse("<html></html>").is_err());
        assert!(parse("<XMLBIBLE></XMLBIBLE>").is_err());
    }

    #[test]
    fn entities_and_attributes_are_decoded() {
        assert_eq!(decode_entities("a &amp; b &#65;&#x42; &bogus; &"), "a & b AB &bogus; &");
        assert_eq!(attr("VERS vnumber=\"7\"", "vnumber").as_deref(), Some("7"));
        assert_eq!(attr("BIBLEBOOK bname='A&amp;B' bnumber='2'", "bnumber").as_deref(), Some("2"));
        assert_eq!(attr("X mybnumber=\"1\"", "bnumber"), None);
    }

    #[test]
    fn languages_are_found_from_codes_and_names() {
        assert_eq!(detect_language("MAL", &[]), "ml");
        assert_eq!(detect_language("fa-IR", &[]), "fa");
        assert_eq!(detect_language("", &["Tamil"]), "ta");
        assert_eq!(detect_language("", &["Telugu Bible (BSI)"]), "te");
        assert_eq!(detect_language("", &["Persian Bible == POV"]), "fa");
        assert_eq!(detect_language("xx", &["Geneva", "He said it is"]), "");
        assert_eq!(language_code("Gujarati"), "gu");
        assert_eq!(language_code("farsi"), "fa");
        assert_eq!(slug("MAL 1956!"), "mal_1956");
        assert_eq!(slug("മലയാളം"), "bible");
    }

    #[test]
    fn a_built_database_is_a_whole_bible_the_app_can_open() {
        let dir = std::env::temp_dir().join(format!("wb-import-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("my_test.sqlite.part");
        let _ = std::fs::remove_file(&path);
        let p = parse(SAMPLE.trim_start_matches('\u{feff}')).unwrap();
        write_database(&path, &p, "my_test", "Malayalam 1956", "MAL1956", "ml", "0", &|_, _, _| {}).unwrap();
        assert!(!crate::bible_store::slim(&path).unwrap()); // already slim
        crate::bible_store::check_bible_file(&path).unwrap();
        let (v, conn) = crate::open_bible(&path, true).unwrap();
        assert_eq!((v.abbr.as_str(), v.lang.as_str()), ("MAL1956", "ml"));
        let c = conn.lock().unwrap();
        assert_eq!(crate::bible::chapter(&c, "GEN", 1).unwrap().len(), 2);
        assert_eq!(crate::bible::parse_reference(&c, "genesis 2:1").unwrap().unwrap().chapter, 2);
        drop(c);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_real_persian_file_imports() {
        let Ok(xml) = std::fs::read_to_string("/Users/kevinissac/Downloads/PersianBible.xml") else { return };
        let p = parse(xml.trim_start_matches('\u{feff}')).unwrap();
        assert_eq!(p.books.len(), 66);
        assert!(p.verses.len() > 30000);
    }

    #[test]
    fn the_real_malayalam_file_imports() {
        let Ok(xml) = std::fs::read_to_string("/Users/kevinissac/Downloads/SF_2025-06-01_MAL_MAL1956_(MALAYALAM 1956).xml") else { return };
        let p = parse(xml.trim_start_matches('\u{feff}')).unwrap();
        assert_eq!(p.books.len(), 66);
        assert!(p.verses.len() > 30000);
        assert_eq!(p.info.title, "Malayalam 1956");
    }
}
