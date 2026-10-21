//! The online song catalog: look a song up on worshipbeam, then copy it into the user's own library.
//! Nothing here runs by itself. Every request starts from the user searching or adding, and an added song is
//! an ordinary local song afterwards.
//!
//! The service (worshipbeam-api): `GET /v1/songs/search?q=..&lang=..` -> `{"songs":[{id,title,lang,author,key,..}]}`
//! and `GET /v1/songs/:id` -> `{"song":{id,title,lang,body,author,key,..}}`.

use crate::db::nfc;
use crate::lyrics::{self, Slide};
use crate::songs::{self, SongInput};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::time::Duration;

const BASE: &str = "https://api.worshipbeam.com";
/// A page of results or one song is far smaller than this; anything bigger is not from the catalog.
const MAX_BYTES: u64 = 1024 * 1024;
const MAX_TITLE: usize = 200;
const MAX_BODY: usize = 200_000;

#[derive(Deserialize, Default)]
#[serde(default)]
struct Remote {
    id: i64,
    title: String,
    lang: String,
    body: String,
    author: Option<String>,
    key: Option<String>,
}

#[derive(Deserialize)]
struct SearchReply {
    songs: Vec<Remote>,
}

#[derive(Deserialize)]
struct SongReply {
    song: Remote,
}

/// One search result. `local_id` is the song's id in the user's library when it is already there.
#[derive(Serialize, Debug, PartialEq)]
pub struct OnlineHit {
    pub id: i64,
    pub title: String,
    pub lang: String,
    pub author: Option<String>,
    pub local_id: Option<i64>,
}

/// A catalog song as the preview shows it.
#[derive(Serialize, Debug)]
pub struct OnlineSong {
    pub id: i64,
    pub title: String,
    pub lang: String,
    pub body: String,
    pub author: Option<String>,
    pub key: Option<String>,
    pub slides: Vec<Slide>,
    pub local_id: Option<i64>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Added {
    pub id: i64,
    /// False when the song was already in the library, so nothing was added.
    pub added: bool,
}

/// Text from the network without control characters (line breaks and tabs stay when `keep_newlines`).
fn tidy(text: &str, keep_newlines: bool) -> String {
    nfc(&text.replace("\r\n", "\n").chars().filter(|c| !c.is_control() || (keep_newlines && matches!(c, '\n' | '\t'))).collect::<String>())
}

fn optional(text: Option<String>) -> Option<String> {
    text.map(|t| tidy(&t, false).trim().to_string()).filter(|t| !t.is_empty())
}

/// A remote song that is safe to show and save, or `None` when it is not usable.
fn accept(r: Remote) -> Option<Remote> {
    let lang = r.lang.trim().to_ascii_lowercase();
    let usable = r.id > 0 && (2..=8).contains(&lang.len()) && lang.chars().all(|c| c.is_ascii_alphabetic() || c == '-');
    // Too long means it is not a song, so it is dropped rather than cut (cutting could split a letter).
    let sized = r.title.len() <= MAX_TITLE * 4 && r.body.len() <= MAX_BODY * 4 && r.author.as_deref().map_or(0, str::len) <= MAX_TITLE * 4;
    let title = tidy(&r.title, false).trim().to_string();
    (usable && sized && !title.is_empty()).then_some(())?;
    Some(Remote { id: r.id, title, lang, body: tidy(&r.body, true).trim().to_string(), author: optional(r.author), key: optional(r.key).filter(|k| k.chars().count() <= 12) })
}

fn parse_hits(body: &str) -> Result<Vec<Remote>, String> {
    let reply: SearchReply = serde_json::from_str(body).map_err(|_| "The online catalog sent an answer we could not read.".to_string())?;
    Ok(reply.songs.into_iter().filter_map(accept).collect())
}

fn parse_song(body: &str) -> Result<Remote, String> {
    let reply: SongReply = serde_json::from_str(body).map_err(|_| "The online catalog sent an answer we could not read.".to_string())?;
    accept(reply.song).filter(|s| !s.body.is_empty()).ok_or_else(|| "The online catalog sent a song we cannot use.".to_string())
}

fn agent() -> ureq::Agent {
    // The catalog never redirects; if it does, something is wrong, so nothing is followed.
    ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(5)).timeout_read(Duration::from_secs(10)).build()
}

fn get(path: &str, query: &[(&str, &str)], version: &str) -> Result<String, String> {
    let mut request = agent().get(&format!("{BASE}{path}")).set("Accept", "application/json").set("User-Agent", &format!("WorshipBeam/{version}"));
    for (k, v) in query {
        request = request.query(k, v);
    }
    match request.call() {
        Ok(resp) if resp.status() == 200 => {
            let mut body = String::new();
            resp.into_reader().take(MAX_BYTES).read_to_string(&mut body).map_err(|_| "The online catalog's answer could not be read.".to_string())?;
            Ok(body)
        }
        Ok(_) => Err("The online catalog sent an unexpected answer.".into()),
        Err(ureq::Error::Status(404, _)) => Err("That song is no longer in the online catalog.".into()),
        Err(ureq::Error::Status(429, _)) => Err("Too many searches just now. Wait a moment and try again.".into()),
        Err(ureq::Error::Status(code, _)) => Err(format!("The online catalog had a problem ({code}). Try again later.")),
        Err(_) => Err("Could not reach the online catalog. Check your internet connection.".into()),
    }
}

/// Looks songs up by title, lyrics or their English-letter spelling. At least two characters.
pub fn search(conn: &std::sync::Mutex<Connection>, query: &str, lang: Option<&str>, version: &str) -> Result<Vec<OnlineHit>, String> {
    let query = nfc(query.trim());
    if query.chars().count() < 2 {
        return Ok(Vec::new());
    }
    let lang = lang.map(str::trim).filter(|l| !l.is_empty());
    let mut params = vec![("q", query.as_str()), ("limit", "50")];
    if let Some(l) = lang {
        params.push(("lang", l));
    }
    let hits = parse_hits(&get("/v1/songs/search", &params, version)?)?;
    let ids: Vec<i64> = hits.iter().map(|h| h.id).collect();
    let have = songs::cloud_ids(&*conn.lock().map_err(|e| e.to_string())?, &ids).map_err(|e| e.to_string())?;
    Ok(hits.into_iter().map(|h| OnlineHit { local_id: have.get(&h.id).copied(), id: h.id, title: h.title, lang: h.lang, author: h.author }).collect())
}

fn fetch(id: i64, version: &str) -> Result<Remote, String> {
    if id <= 0 {
        return Err("That is not a song in the online catalog.".into());
    }
    let song = parse_song(&get(&format!("/v1/songs/{id}"), &[], version)?)?;
    // The catalog is asked for one song and must answer with that one.
    if song.id != id { Err("The online catalog sent a different song than asked for.".into()) } else { Ok(song) }
}

fn input(s: &Remote) -> SongInput {
    SongInput { title: s.title.clone(), lang: s.lang.clone(), body: s.body.clone(), stanzas: None, author: s.author.clone(), key: s.key.clone(), search_extra: None }
}

/// One song for the preview, with where it is in the library if it is already there.
pub fn song(conn: &std::sync::Mutex<Connection>, id: i64, version: &str) -> Result<OnlineSong, String> {
    let s = fetch(id, version)?;
    let c = conn.lock().map_err(|e| e.to_string())?;
    let local_id = songs::find_online(&c, id, &input(&s))?;
    Ok(OnlineSong { id, slides: lyrics::slides(&s.body), title: s.title, lang: s.lang, body: s.body, author: s.author, key: s.key, local_id })
}

/// Copies one catalog song into the library. `search_extra` is the English-letter spelling the page made, which only
/// helps search.
pub fn add(conn: &std::sync::Mutex<Connection>, id: i64, search_extra: Option<String>, version: &str) -> Result<Added, String> {
    let s = fetch(id, version)?;
    let c = conn.lock().map_err(|e| e.to_string())?;
    let mut song = input(&s);
    song.search_extra = search_extra;
    let (id, added) = songs::add_online(&c, id, song)?;
    Ok(Added { id, added })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_results_are_read_and_unusable_ones_dropped() {
        let hits = parse_hits(
            r#"{"songs":[{"id":3,"title":"  ദൈവം സ്നേഹം\u0007 ","lang":"ML","author":" ","key":"G"},
                {"id":0,"title":"no id","lang":"ml"},{"id":5,"title":"","lang":"ml"},{"id":6,"title":"bad lang","lang":"m1; drop"}]}"#,
        )
        .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!((hits[0].id, hits[0].title.as_str(), hits[0].lang.as_str(), hits[0].author.as_deref()), (3, "ദൈവം സ്നേഹം", "ml", None));
        assert!(parse_hits("not json").is_err());
        assert!(parse_hits(r#"{"error":"x"}"#).is_err());
    }

    #[test]
    fn a_song_needs_lyrics_and_keeps_its_line_breaks() {
        let s = parse_song(r##"{"song":{"id":2,"title":"Grace","lang":"en","body":"#Verse 1\r\n[C]Amazing\u0000 grace\n\nSecond","key":"C","extra":1}}"##).unwrap();
        assert_eq!(s.body, "#Verse 1\n[C]Amazing grace\n\nSecond");
        assert!(parse_song(r#"{"song":{"id":2,"title":"Grace","lang":"en","body":"  "}}"#).is_err());
        assert!(parse_song(r#"{"error":"Song not found"}"#).is_err());
    }

    #[test]
    fn text_from_the_network_is_normalised_and_oversized_songs_are_dropped() {
        // NFC: the Tamil vowel signs sent separately become the single composed letter.
        assert_eq!(tidy("\u{b95}\u{bc6}\u{bbe}", false), "\u{b95}\u{bca}");
        let huge = format!(r#"{{"songs":[{{"id":1,"title":"{}","lang":"ml"}}]}}"#, "a".repeat(MAX_TITLE * 4 + 1));
        assert!(parse_hits(&huge).unwrap().is_empty());
    }

    #[test]
    #[ignore = "needs the internet and the deployed catalog"]
    fn online_search_and_fetch_work() {
        let hits = parse_hits(&get("/v1/songs/search", &[("q", "ദൈവം")], "test").unwrap()).unwrap();
        assert!(!hits.is_empty());
        assert_eq!(fetch(hits[0].id, "test").unwrap().id, hits[0].id);
    }
}
