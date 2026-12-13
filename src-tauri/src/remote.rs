//! The remote control: a small web server (for this computer, or for the local network) that serves a control page
//! for a phone or an OBS dock. The page shows the live event and sends commands back; the control window does the
//! work. Nothing is served until the user switches it on, and every request needs the PIN's session token.

use crate::browser_output::{host_ok, lan_ip, percent_decode, reply, serve_file};
use crate::err;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const MAX_CONNECTIONS: usize = 32;
const MAX_TOKENS: usize = 40;
const MAX_BODY: usize = 2048;
/// Most points one drawing message carries (it has to fit in `MAX_BODY`).
const INK_POINTS: usize = 80;
const MAX_WRONG_PINS: u32 = 5;
const LOCK_FOR: Duration = Duration::from_secs(30);
const PAGE_FOLDERS: [&str; 3] = ["css/", "js/", "fonts/"];

#[derive(Default)]
struct Inner {
    /// Bumped on every start and stop; a server thread whose generation is old shuts down.
    generation: u64,
    port: Option<u16>,
    lan: bool,
    pin: String,
    latest: Option<String>,
    /// The audience preview, sent apart from the rest and kept for pages that connect later.
    audience: Option<String>,
    clients: Vec<Sender<String>>,
    /// Pages with an open event stream: the phones and docks that are connected right now.
    connected: Vec<(u64, String)>,
    next_device: u64,
    /// Sessions that gave the right PIN.
    tokens: Vec<String>,
    /// Wrong PINs in a row and the end of the lock, for each address that tried.
    attempts: HashMap<IpAddr, (u32, Option<Instant>)>,
}

#[derive(Default, Clone)]
pub struct Remote(Arc<Mutex<Inner>>);

impl Remote {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn stop(&self) {
        let port = {
            let mut g = self.lock();
            g.generation += 1;
            g.connected.clear();
            g.clients.clear(); // the event threads see the closed channel and end
            g.tokens.clear();
            g.latest = None;
            g.audience = None;
            g.pin.clear();
            g.port.take()
        };
        if let Some(port) = port {
            let _ = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))); // wakes the accept loop so it can end
        }
    }
}

/// Compares without stopping at the first difference, so the time taken does not give the PIN away.
fn same_text(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// A random session token of 128 bits. The system's random source where there is one (macOS and Linux); otherwise each
/// half comes from a thread of its own, because every thread's hasher keys are drawn from the system separately.
fn new_token() -> String {
    let mut bytes = [0u8; 16];
    if std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut bytes)).is_ok() {
        return bytes.iter().map(|b| format!("{b:02x}")).collect();
    }
    (0..2)
        .map(|i| {
            std::thread::spawn(move || {
                use std::hash::{BuildHasher, Hasher};
                let mut h = std::collections::hash_map::RandomState::new().build_hasher();
                h.write_u64(i);
                h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos()));
                format!("{:016x}", h.finish())
            })
            .join()
            .unwrap_or_default()
        })
        .collect()
}

/// Checks a PIN. After a few wrong ones in a row from the same address that address is locked out for a while, so the
/// PIN cannot be guessed, and a stranger's guesses do not lock the operator out.
fn try_pin(g: &mut Inner, from: IpAddr, attempt: &str, now: Instant) -> Result<String, &'static str> {
    if g.attempts.len() > 256 {
        g.attempts.retain(|_, (_, until)| until.is_some_and(|t| now < t)); // forget addresses that are no longer locked
    }
    let entry = g.attempts.entry(from).or_insert((0, None));
    if entry.1.is_some_and(|t| now < t) {
        return Err("Too many wrong PINs. Wait a little and try again.");
    }
    if entry.1.take().is_some() {
        entry.0 = 0;
    }
    if g.pin.is_empty() || !same_text(attempt, &g.pin) {
        entry.0 += 1;
        if entry.0 >= MAX_WRONG_PINS {
            entry.1 = Some(now + LOCK_FOR);
        }
        return Err("That PIN is not right.");
    }
    g.attempts.remove(&from);
    let token = new_token();
    if g.tokens.len() >= MAX_TOKENS {
        g.tokens.remove(0);
    }
    g.tokens.push(token.clone());
    Ok(token)
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Default)]
struct Command {
    action: String,
    /// Where next and previous step: the `events` run sheet, the `songs` slides or the `bible` verses.
    scope: Option<String>,
    item: Option<i64>,
    slide: Option<i64>,
    /// A song's id.
    id: Option<i64>,
    /// A book's USFM code, with a chapter and a verse.
    book: Option<String>,
    chapter: Option<i64>,
    verse: Option<i64>,
    /// The Bible versions to show (their ids), for `versions`.
    ids: Option<Vec<String>>,
    /// For `key`: how many semitones from the song's own key, -5 to 6.
    semitones: Option<i64>,
    /// For `ink`: what to do (`laser`, `laser_off`, `draw`, `undo`, `clear`).
    op: Option<String>,
    /// Which line is being drawn, its color, and the points as fractions of the screen's width and height.
    stroke: Option<i64>,
    color: Option<String>,
    /// A wide, see-through line (the highlighter) instead of a pen line.
    highlight: Option<bool>,
    points: Option<Vec<(f64, f64)>>,
    /// The slide the phone was showing when this was made; the app ignores it once that slide has left.
    slide_key: Option<i64>,
}

fn valid_ink(c: &Command) -> bool {
    let points = |max: usize| c.points.as_ref().is_some_and(|p| (1..=max).contains(&p.len()) && p.iter().all(|(x, y)| (0.0..=1.0).contains(x) && (0.0..=1.0).contains(y)));
    let on_a_slide = c.slide_key.is_some_and(|n| n >= 0);
    match c.op.as_deref() {
        Some("laser_off") => true,
        _ if !on_a_slide => false,
        Some("undo" | "clear") => true,
        Some("laser") => points(1),
        Some("draw") => points(INK_POINTS) && c.stroke.is_some_and(|n| n >= 0) && matches!(c.color.as_deref(), Some("red" | "yellow" | "green" | "blue" | "white")),
        _ => false,
    }
}

/// Only the commands the control window understands, with plain values.
fn valid(c: &Command) -> bool {
    let ok = |n: Option<i64>, max: i64| n.is_some_and(|n| (0..max).contains(&n));
    let pos = |n: Option<i64>| n.is_some_and(|n| (1..1_000).contains(&n)); // chapters and verses start at 1
    let book = c.book.as_deref().is_some_and(|b| (2..=4).contains(&b.len()) && b.bytes().all(|x| x.is_ascii_alphanumeric()));
    match c.action.as_str() {
        "next" | "prev" => c.scope.as_deref().is_none_or(|s| matches!(s, "events" | "songs" | "bible")),
        "black" | "blank" | "clear" => true,
        "open" => ok(c.item, 10_000),
        "live" => ok(c.item, 10_000) && ok(c.slide, 10_000),
        "event_open" | "song_open" => ok(c.id, i64::MAX),
        "song_live" => ok(c.id, i64::MAX) && ok(c.slide, 10_000),
        "versions" => c.ids.as_ref().is_some_and(|v| (1..=3).contains(&v.len()) && v.iter().all(|s| !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'))),
        // A song's key: `scope` says which song (the one open in the Songs tab, or the one in the run sheet).
        // `id` is the song the phone is showing, so a tap that arrives after another song was opened changes nothing.
        "key" => matches!(c.scope.as_deref(), Some("songs" | "events")) && ok(c.id, i64::MAX) && c.semitones.is_some_and(|n| (-5..=6).contains(&n)),
        "ink" => valid_ink(c),
        "chapter_open" => book && pos(c.chapter),
        "verse_live" => book && pos(c.chapter) && pos(c.verse),
        _ => false,
    }
}

/// What the remote's Bible search finds, as the app's own search box does: a reference ("john 3:16") opens that place,
/// anything else is looked for as words in the verses. Answers `{"reference": {...}}` or `{"hits": [...]}`.
fn bible_find(app: &AppHandle, translation: &str, query: &str) -> Result<String, String> {
    let s = app.state::<crate::Dbs>();
    let handle = crate::bible(&s, translation)?;
    let reference = {
        let c = handle.lock().map_err(err)?;
        crate::bible::parse_reference(&c, query).map_err(err)?
    };
    if let Some(r) = reference {
        return serde_json::to_string(&serde_json::json!({ "reference": r })).map_err(err);
    }
    let hits = crate::find_in_bible(app, translation, query, 50, "english")?;
    serde_json::to_string(&serde_json::json!({ "hits": hits })).map_err(err)
}

/// The songs matching a search (all of them by title when it is empty), for the remote's song list.
fn song_list(app: &AppHandle, query: &str) -> Result<String, String> {
    let s = app.state::<crate::Dbs>();
    let c = s.songs.lock().map_err(err)?;
    let hits = crate::songs::search(&c, query, None, 60).map_err(err)?;
    serde_json::to_string(&hits).map_err(err)
}

struct Request {
    method: String,
    path: String,
    query: String,
    host: String,
    origin: Option<String>,
    token: Option<String>,
    range: Option<String>,
    agent: String,
    body: Vec<u8>,
}

fn read_request(stream: &TcpStream) -> Option<Request> {
    let mut reader = BufReader::new(stream.take(16 * 1024 + MAX_BODY as u64));
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let (mut host, mut origin, mut token, mut length) = (String::new(), None, None, 0usize);
    let mut range = None;
    let mut agent = String::new();
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h).ok()? == 0 || h.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = h.split_once(':') {
            let value = value.trim();
            match name.trim().to_ascii_lowercase().as_str() {
                "host" => host = value.to_ascii_lowercase(),
                "origin" => origin = Some(value.to_ascii_lowercase()),
                "x-token" => token = Some(value.to_string()),
                "range" => range = Some(value.to_string()),
                "user-agent" => agent = value.to_string(),
                "content-length" => length = value.parse().ok()?,
                _ => {}
            }
        }
    }
    if length > MAX_BODY {
        return None;
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    Some(Request { method, path: path.to_string(), query: query.to_string(), host, origin, token, range, agent, body })
}

fn json(out: &mut TcpStream, status: &str, body: &str) -> std::io::Result<()> {
    reply(out, status, "application/json", "Cache-Control: no-store\r\n", body.as_bytes())
}

fn authorized(shared: &Remote, token: Option<&str>) -> bool {
    token.is_some_and(|t| shared.lock().tokens.iter().any(|k| same_text(k, t)))
}

/// A short name for the device behind a browser, from its User-Agent header (for the list in Settings).
fn device_name(agent: &str) -> &'static str {
    let a = agent.to_ascii_lowercase();
    if a.contains("obs/") { "OBS dock" }
    else if a.contains("iphone") { "iPhone" }
    else if a.contains("ipad") { "iPad" }
    else if a.contains("android") { "Android" }
    else if a.contains("mac os") || a.contains("macintosh") { "Mac or iPad" } // an iPad asks for the desktop page and says it is a Mac
    else if a.contains("windows") { "Windows PC" }
    else if a.contains("linux") { "Linux PC" }
    else { "Device" }
}

/// Lists a page as connected while its event stream is open, and tells the control window when that changes.
struct Connected<'a> {
    shared: &'a Remote,
    app: &'a AppHandle,
    id: u64,
}

impl<'a> Connected<'a> {
    fn new(shared: &'a Remote, app: &'a AppHandle, label: String) -> Self {
        let id = {
            let mut g = shared.lock();
            g.next_device += 1;
            let id = g.next_device;
            g.connected.push((id, label));
            id
        };
        let me = Self { shared, app, id };
        me.announce();
        me
    }

    fn announce(&self) {
        let list: Vec<String> = self.shared.lock().connected.iter().map(|(_, l)| l.clone()).collect();
        let _ = self.app.emit_to("main", "remote:clients", list);
    }
}

impl Drop for Connected<'_> {
    fn drop(&mut self) {
        self.shared.lock().connected.retain(|(id, _)| *id != self.id);
        self.announce();
    }
}

fn serve_events(out: &mut TcpStream, shared: &Remote, app: &AppHandle, label: String) -> std::io::Result<()> {
        let (tx, rx) = channel::<String>();
    {
        let mut g = shared.lock();
        for kept in [&g.latest, &g.audience].into_iter().flatten() {
            let _ = tx.send(kept.clone());
        }
        g.clients.push(tx);
    }
    write!(out, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'self'\r\nConnection: close\r\n\r\n: open\n\n")?;
    out.flush()?;
    // Listed only once the page has taken the first bytes.
    let _connected = Connected::new(shared, app, label);
    loop {
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(state) => write!(out, "data: {state}\n\n")?,
            Err(RecvTimeoutError::Timeout) => write!(out, ": keep-alive\n\n")?,
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
        }
        out.flush()?;
    }
}

fn handle(mut stream: TcpStream, app: &AppHandle, shared: &Remote, port: u16, lan: bool) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let Some(req) = read_request(&stream) else { return reply(&mut stream, "400 Bad Request", "text/plain", "", b"Bad request") };
    if !host_ok(&req.host, port, lan) {
        return reply(&mut stream, "403 Forbidden", "text/plain", "", b"Forbidden");
    }
    // A page from another site must not be able to send commands: when the browser says where the request came from, it has to be this page.
    if req.method == "POST" && req.origin.as_deref().is_some_and(|o| o != format!("http://{}", req.host)) {
        return reply(&mut stream, "403 Forbidden", "text/plain", "", b"Forbidden");
    }
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/events") => {
            let token = req.query.split('&').find_map(|kv| kv.strip_prefix("t="));
            if !authorized(shared, token) {
                return reply(&mut stream, "403 Forbidden", "text/plain", "", b"Forbidden");
            }
            stream.set_read_timeout(None)?;
            stream.set_write_timeout(Some(Duration::from_secs(15)))?; // a phone that went to sleep must not hold a connection slot for ever
            let label = match stream.peer_addr() {
                Ok(addr) => format!("{} ({})", device_name(&req.agent), addr.ip()),
                Err(_) => device_name(&req.agent).to_string(),
            };
            serve_events(&mut stream, shared, app, label)
        }
        // The pictures of the audience preview, from the media folder. An <img> cannot send a header, so the token is in the address.
        ("GET", "/file") => {
            let token = req.query.split('&').find_map(|kv| kv.strip_prefix("t="));
            if !authorized(shared, token) {
                return reply(&mut stream, "403 Forbidden", "text/plain", "", b"Forbidden");
            }
            stream.set_write_timeout(Some(Duration::from_secs(15)))?;
            serve_file(&mut stream, &app.state::<crate::Dbs>().media_dir, &req.query, req.range.as_deref())
        }
        ("GET", "/api/songs") => {
            if !authorized(shared, req.token.as_deref()) {
                return reply(&mut stream, "403 Forbidden", "text/plain", "", b"Forbidden");
            }
            let q = req.query.split('&').find_map(|kv| kv.strip_prefix("q=")).and_then(percent_decode).unwrap_or_default();
            if q.chars().count() > 200 {
                return reply(&mut stream, "400 Bad Request", "text/plain", "", b"Bad request");
            }
            match song_list(app, &q) {
                Ok(body) => json(&mut stream, "200 OK", &body),
                Err(_) => reply(&mut stream, "500 Internal Server Error", "text/plain", "", b"Error"),
            }
        }
        ("GET", "/api/bible") => {
            if !authorized(shared, req.token.as_deref()) {
                return reply(&mut stream, "403 Forbidden", "text/plain", "", b"Forbidden");
            }
            let param = |name: &str| req.query.split('&').find_map(|kv| kv.strip_prefix(name)).and_then(percent_decode).unwrap_or_default();
            let (q, t) = (param("q="), param("t="));
            if q.trim().is_empty() || q.chars().count() > 200 || t.len() > 64 {
                return reply(&mut stream, "400 Bad Request", "text/plain", "", b"Bad request");
            }
            match bible_find(app, &t, &q) {
                Ok(body) => json(&mut stream, "200 OK", &body),
                Err(_) => reply(&mut stream, "404 Not Found", "text/plain", "", b"Not found"),
            }
        }
        ("POST", "/auth") => {
            let pin = serde_json::from_slice::<serde_json::Value>(&req.body).ok().and_then(|v| v.get("pin")?.as_str().map(str::to_string)).unwrap_or_default();
            let from = stream.peer_addr().map_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED), |a| a.ip());
            let result = try_pin(&mut shared.lock(), from, pin.trim(), Instant::now());
            match result {
                Ok(token) => json(&mut stream, "200 OK", &serde_json::json!({ "token": token }).to_string()),
                Err(message) => json(&mut stream, "403 Forbidden", &serde_json::json!({ "error": message }).to_string()),
            }
        }
        ("POST", "/cmd") => {
            if !authorized(shared, req.token.as_deref()) {
                return reply(&mut stream, "403 Forbidden", "text/plain", "", b"Forbidden");
            }
            match serde_json::from_slice::<Command>(&req.body) {
                Ok(c) if valid(&c) => {
                    let _ = app.emit_to("main", "remote:command", c);
                    reply(&mut stream, "204 No Content", "text/plain", "", b"")
                }
                _ => reply(&mut stream, "400 Bad Request", "text/plain", "", b"Bad request"),
            }
        }
        ("GET", path) => {
            let rel = if path == "/" { "remote.html" } else { path.trim_start_matches('/') };
            let allowed = rel == "remote.html" || (PAGE_FOLDERS.iter().any(|f| rel.starts_with(f)) && !rel.contains(".."));
            match app.asset_resolver().get(rel.to_string()).filter(|_| allowed) {
                Some(asset) => reply(&mut stream, "200 OK", &asset.mime_type, "Cache-Control: no-store\r\n", &asset.bytes),
                None => reply(&mut stream, "404 Not Found", "text/plain", "", b"Not found"),
            }
        }
        _ => reply(&mut stream, "404 Not Found", "text/plain", "", b"Not found"),
    }
}

#[derive(Serialize)]
pub struct Started {
    port: u16,
    /// The address other devices use; empty when the remote is for this computer only or no network was found.
    ip: String,
}

/// Starts (or restarts) the remote with this PIN. Tries the wanted port first and falls back to a free one.
#[tauri::command]
pub async fn remote_start(app: AppHandle, state: State<'_, Remote>, port: u16, lan: bool, pin: String) -> Result<Started, String> {
    if pin.len() < 4 || pin.len() > 12 || !pin.bytes().all(|b| b.is_ascii_digit()) {
        return Err("The PIN must be 4 to 12 digits.".into());
    }
    let shared = state.inner().clone();
    shared.stop();
    let bind = if lan { Ipv4Addr::UNSPECIFIED } else { Ipv4Addr::LOCALHOST };
    // The old server may still be letting go of the port for a moment, so ask a few times before settling for another one.
    // The waiting happens on a worker thread, not on the async runtime.
    let listener = tauri::async_runtime::spawn_blocking(move || -> Result<TcpListener, String> {
        for attempt in 0..10 {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(30));
            }
            if let Ok(l) = TcpListener::bind(SocketAddr::from((bind, port))) {
                return Ok(l);
            }
        }
        TcpListener::bind(SocketAddr::from((bind, 0))).map_err(err)
    })
    .await
    .map_err(err)??;
    let port = listener.local_addr().map_err(err)?.port();
    let generation = {
        let mut g = shared.lock();
        g.port = Some(port);
        g.lan = lan;
        g.pin = pin;
        g.attempts.clear();
        g.generation
    };
    let active = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if shared.lock().generation != generation {
                return;
            }
            let Ok(stream) = stream else { continue };
            if active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                active.fetch_sub(1, Ordering::SeqCst);
                continue;
            }
            let (app, shared, active) = (app.clone(), shared.clone(), active.clone());
            std::thread::spawn(move || {
                let _ = handle(stream, &app, &shared, port, lan);
                active.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    Ok(Started { port, ip: if lan { lan_ip().map(|i| i.to_string()).unwrap_or_default() } else { String::new() } })
}

#[tauri::command]
pub async fn remote_stop(state: State<'_, Remote>) -> Result<(), String> {
    state.stop();
    Ok(())
}

/// What the remote pages show (the event, its items and slides, what is live), as JSON text. Sent to every connected
/// page and kept for pages that connect later. With `audience`, it is the audience preview, which is kept separately.
#[tauri::command]
pub async fn remote_publish(state: State<'_, Remote>, json: String, audience: Option<bool>) -> Result<(), String> {
    if json.len() > 512 * 1024 {
        return Err("The remote's state is too large.".into());
    }
    let mut g = state.lock();
    if g.port.is_none() {
        return Ok(());
    }
    g.clients.retain(|c| c.send(json.clone()).is_ok());
    if audience == Some(true) {
        g.audience = Some(json);
    } else {
        g.latest = Some(json);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inner(pin: &str) -> Inner {
        Inner { pin: pin.into(), ..Default::default() }
    }

    const ME: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 0, 10));
    const STRANGER: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 0, 99));

    #[test]
    fn the_right_pin_gives_a_token_and_a_wrong_one_does_not() {
        let mut g = inner("123456");
        let now = Instant::now();
        assert!(try_pin(&mut g, ME, "000000", now).is_err());
        let token = try_pin(&mut g, ME, "123456", now).unwrap();
        assert_eq!(token.len(), 32);
        assert!(g.tokens.contains(&token));
        assert_ne!(new_token(), new_token());
    }

    #[test]
    fn five_wrong_pins_lock_that_address_only_and_for_a_while() {
        let mut g = inner("123456");
        let now = Instant::now();
        for _ in 0..MAX_WRONG_PINS {
            assert!(try_pin(&mut g, STRANGER, "1", now).is_err());
        }
        assert!(try_pin(&mut g, STRANGER, "123456", now).is_err()); // locked, even with the right PIN
        assert!(try_pin(&mut g, ME, "123456", now).is_ok()); // somebody else is not
        assert!(try_pin(&mut g, STRANGER, "123456", now + LOCK_FOR + Duration::from_secs(1)).is_ok());
    }

    #[test]
    fn no_pin_set_never_lets_anyone_in_and_old_tokens_are_dropped() {
        let mut g = inner("");
        assert!(try_pin(&mut g, ME, "", Instant::now()).is_err());
        let mut g = inner("1234");
        for _ in 0..MAX_TOKENS + 5 {
            try_pin(&mut g, ME, "1234", Instant::now()).unwrap();
        }
        assert_eq!(g.tokens.len(), MAX_TOKENS);
    }

    #[test]
    fn only_known_commands_with_small_numbers_are_accepted() {
        let c = |action: &str, item, slide| Command { action: action.into(), item, slide, ..Default::default() };
        assert!(valid(&c("next", None, None)) && valid(&c("black", None, None)));
        assert!(!valid(&Command { action: "next".into(), scope: Some("x".into()), ..Default::default() }));
        assert!(valid(&c("open", Some(3), None)) && valid(&c("live", Some(0), Some(12))));
        assert!(!valid(&c("open", None, None)) && !valid(&c("live", Some(1), None)));
        assert!(!valid(&c("live", Some(-1), Some(0))) && !valid(&c("live", Some(0), Some(99_999))));
        assert!(!valid(&c("quit", None, None)) && !valid(&c("", None, None)));
        let song_open = Command { action: "song_open".into(), id: Some(7), ..Default::default() };
        assert!(valid(&song_open) && !valid(&Command { id: Some(-1), ..song_open }));
        assert!(valid(&Command { action: "event_open".into(), id: Some(3), ..Default::default() }) && !valid(&Command { action: "event_open".into(), ..Default::default() }));
        let versions = |ids: &[&str]| Command { action: "versions".into(), ids: Some(ids.iter().map(|s| s.to_string()).collect()), ..Default::default() };
        assert!(valid(&versions(&["bsb"])) && valid(&versions(&["a", "b_1", "my_x"])) && !valid(&versions(&[])) && !valid(&versions(&["a", "b", "c", "d"])) && !valid(&versions(&["../x"])) && !valid(&versions(&["Upper"])));
        assert!(!valid(&Command { action: "translit".into(), ..Default::default() }));
        let key = |scope: &str, n: i64| Command { action: "key".into(), scope: Some(scope.into()), id: Some(7), semitones: Some(n), ..Default::default() };
        assert!(valid(&key("songs", 0)) && valid(&key("events", -5)) && valid(&key("events", 6)));
        assert!(!valid(&Command { id: None, ..key("songs", 1) }));
        assert!(!valid(&key("bible", 1)) && !valid(&key("songs", 7)) && !valid(&key("songs", -6)));
        let verse = Command { action: "verse_live".into(), book: Some("GEN".into()), chapter: Some(1), verse: Some(3), ..Default::default() };
        assert!(!valid(&Command { chapter: Some(0), ..verse.clone() }) && !valid(&Command { verse: Some(0), ..verse.clone() }));
        assert!(valid(&verse) && !valid(&Command { book: Some("G E".into()), ..verse.clone() }) && !valid(&Command { verse: None, ..verse.clone() }));
        assert!(!valid(&Command { book: Some("../..".into()), ..verse }));
    }

    #[test]
    fn pointer_and_drawing_commands_stay_on_the_screen_and_small() {
        let ink = |json: &str| serde_json::from_str::<Command>(json).is_ok_and(|c| valid(&c));
        assert!(ink(r#"{"action":"ink","slide_key":5,"op":"laser","points":[[0.5,1]]}"#));
        assert!(ink(r#"{"action":"ink","slide_key":5,"op":"draw","stroke":7,"color":"red","points":[[0,0],[0.25,0.75]]}"#));
        assert!(ink(r#"{"action":"ink","slide_key":5,"op":"clear"}"#) && ink(r#"{"action":"ink","slide_key":5,"op":"undo"}"#) && ink(r#"{"action":"ink","slide_key":5,"op":"laser_off"}"#));
        assert!(!ink(r#"{"action":"ink"}"#) && !ink(r#"{"action":"ink","slide_key":5,"op":"erase"}"#));
        assert!(!ink(r#"{"action":"ink","slide_key":5,"op":"laser","points":[[1.5,0]]}"#) && !ink(r#"{"action":"ink","slide_key":5,"op":"laser","points":[]}"#));
        assert!(ink(r#"{"action":"ink","slide_key":5,"op":"draw","stroke":7,"color":"yellow","highlight":true,"points":[[0,0]]}"#));
        assert!(!ink(r#"{"action":"ink","slide_key":5,"op":"draw","stroke":7,"color":"pink","points":[[0,0]]}"#));
        assert!(!ink(r#"{"action":"ink","slide_key":5,"op":"draw","color":"red","points":[[0,0]]}"#));
        assert!(ink(r#"{"action":"ink","op":"laser_off"}"#));
        assert!(!ink(r#"{"action":"ink","op":"clear"}"#) && !ink(r#"{"action":"ink","op":"laser","slide_key":-1,"points":[[0,0]]}"#));
        let many = vec!["[0.1234,0.5678]"; INK_POINTS + 1].join(",");
        assert!(!ink(&format!(r#"{{"action":"ink","slide_key":5,"op":"draw","stroke":1,"color":"red","points":[{many}]}}"#)));
    }

    #[test]
    fn a_post_with_a_body_is_read_whole() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let client = std::thread::spawn(move || {
            let mut c = TcpStream::connect(addr).unwrap();
            let body = r#"{"pin":"424242"}"#;
            write!(c, "POST /auth?x=1 HTTP/1.1\r\nHost: 127.0.0.1:1\r\nContent-Type: application/json\r\nX-Token: abc\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
            c.flush().unwrap();
            std::thread::sleep(Duration::from_millis(300));
        });
        let (stream, _) = listener.accept().unwrap();
        let req = read_request(&stream).unwrap();
        assert_eq!((req.method.as_str(), req.path.as_str(), req.query.as_str()), ("POST", "/auth", "x=1"));
        assert_eq!(req.token.as_deref(), Some("abc"));
        assert_eq!(std::str::from_utf8(&req.body).unwrap(), r#"{"pin":"424242"}"#);
        client.join().unwrap();
    }

    #[test]
    fn text_comparison_needs_the_same_length_and_bytes() {
        assert!(same_text("abc", "abc") && !same_text("abc", "abd") && !same_text("abc", "ab"));
    }
}
