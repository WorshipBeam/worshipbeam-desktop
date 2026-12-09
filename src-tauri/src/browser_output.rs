//! The OBS browser source: a tiny read-only web server, for this computer only (127.0.0.1) or for the network.
//! It serves the output page, the files of the media folder, and pushes the live state to the page
//! as server-sent events. It runs only while the user has switched it on. Each stream that is sent as a web
//! address has its own server (its own port), so each can show a different screen.

use crate::err;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

const CSP: &str = "default-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
/// Most connections served at once; a page and its few files need far fewer.
const MAX_CONNECTIONS: usize = 48;
const PAGE_FOLDERS: [&str; 3] = ["css/", "js/", "fonts/"];

#[derive(Default)]
struct Inner {
    /// Bumped on every start and stop; a server thread whose generation is old shuts down.
    generation: u64,
    port: Option<u16>,
    lan: bool,
    latest: Option<String>,
    /// The lines drawn on the slide being shown, for a page that connects later.
    ink: Option<String>,
    clients: Vec<Sender<String>>,
}

#[derive(Default, Clone)]
pub struct BrowserOutput(Arc<Mutex<Inner>>);

impl BrowserOutput {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn stop(&self) {
        let port = {
            let mut g = self.lock();
            g.generation += 1;
            g.clients.clear(); // the event threads see the closed channel and end
            g.latest = None;
            g.ink = None;
            g.port.take()
        };
        if let Some(port) = port {
            let _ = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))); // wakes the accept loop so it can end
        }
    }
}

/// The running servers, by stream id.
#[derive(Default)]
pub struct BrowserOutputs(Mutex<HashMap<String, BrowserOutput>>);

impl BrowserOutputs {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, BrowserOutput>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The server for a stream, made when first asked for.
    fn get(&self, id: &str) -> BrowserOutput {
        self.lock().entry(id.to_string()).or_default().clone()
    }

    /// The server for a stream, only if there is one.
    fn find(&self, id: &str) -> Option<BrowserOutput> {
        self.lock().get(id).cloned()
    }

    pub fn stop(&self) {
        let all: Vec<BrowserOutput> = self.lock().drain().map(|(_, s)| s).collect();
        for server in all {
            server.stop();
        }
    }
}

/// A stream id is the short name the screen manager gives a stream ("stream", "stream-2"...).
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 24 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

pub(crate) fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn mime_of(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "js" => "text/javascript",
        "css" => "text/css",
        "woff2" => "font/woff2",
        "html" => "text/html; charset=utf-8",
        _ => "application/octet-stream",
    }
}

pub(crate) fn reply(out: &mut TcpStream, status: &str, ctype: &str, extra: &str, body: &[u8]) -> std::io::Result<()> {
    write!(out, "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nContent-Security-Policy: {CSP}\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n{extra}\r\n", body.len())?;
    out.write_all(body)
}

struct Request {
    path: String,
    query: String,
    host: String,
    range: Option<String>,
}

fn read_request(stream: &TcpStream) -> Option<Request> {
    let mut reader = BufReader::new(stream.take(16 * 1024));
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?.to_string();
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let (mut host, mut range) = (String::new(), None);
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h).ok()? == 0 || h.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = h.split_once(':') {
            match name.trim().to_ascii_lowercase().as_str() {
                "host" => host = value.trim().to_ascii_lowercase(),
                "range" => range = Some(value.trim().to_string()),
                _ => {}
            }
        }
    }
    Some(Request { path: path.to_string(), query: query.to_string(), host, range })
}

/// Only an address (not an arbitrary web name) is accepted as the page's host, so a web page in another browser tab
/// cannot reach the server through a DNS rebinding trick. On the network, the computer's own IP address and
/// its `.local` name are accepted as well.
pub(crate) fn host_ok(host: &str, port: u16, lan: bool) -> bool {
    if host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}") {
        return true;
    }
    let Some(name) = lan.then(|| host.strip_suffix(&format!(":{port}"))).flatten() else { return false };
    name.parse::<Ipv4Addr>().is_ok() || name.strip_suffix(".local").is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
}

/// This computer's address on the local network, found by asking the system which interface it would use
/// to reach the outside (nothing is sent).
pub(crate) fn lan_ip() -> Option<Ipv4Addr> {
    let socket = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

#[derive(serde::Serialize)]
pub struct Started {
    port: u16,
    /// The address other computers use; empty when the server is for this computer only or no network was found.
    ip: String,
}

pub(crate) fn serve_file(out: &mut TcpStream, media_dir: &Path, query: &str, range: Option<&str>) -> std::io::Result<()> {
    let wanted = query.split('&').find_map(|kv| kv.strip_prefix("p=")).and_then(percent_decode);
    let root = media_dir.canonicalize();
    let path = wanted.and_then(|p| PathBuf::from(p).canonicalize().ok());
    let (Ok(root), Some(path)) = (root, path) else { return reply(out, "404 Not Found", "text/plain", "", b"Not found") };
    if !path.starts_with(&root) || !path.is_file() {
        return reply(out, "404 Not Found", "text/plain", "", b"Not found");
    }
    let mut file = std::fs::File::open(&path)?;
    let total = file.metadata()?.len();
    let (start, end, partial) = match range.and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.split_once('-')) {
        Some((a, b)) => {
            let start = a.parse::<u64>().unwrap_or(0).min(total.saturating_sub(1));
            let end = b.parse::<u64>().map_or(total.saturating_sub(1), |e| e.min(total.saturating_sub(1)));
            (start, end.max(start), true)
        }
        None => (0, total.saturating_sub(1), false),
    };
    let len = if total == 0 { 0 } else { end - start + 1 };
    let status = if partial { "206 Partial Content" } else { "200 OK" };
    write!(
        out,
        "HTTP/1.1 {status}\r\nContent-Type: {}\r\nContent-Length: {len}\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {start}-{end}/{total}\r\nContent-Security-Policy: {CSP}\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        mime_of(&path.to_string_lossy())
    )?;
    file.seek(SeekFrom::Start(start))?;
    std::io::copy(&mut file.take(len), out)?;
    Ok(())
}

fn serve_events(out: &mut TcpStream, shared: &BrowserOutput) -> std::io::Result<()> {
    let (tx, rx) = channel::<String>();
    {
        let mut g = shared.lock();
        for kept in [&g.latest, &g.ink].into_iter().flatten() {
            let _ = tx.send(kept.clone());
        }
        g.clients.push(tx);
    }
    write!(out, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nContent-Security-Policy: {CSP}\r\nConnection: close\r\n\r\n")?;
    out.flush()?;
    loop {
        match rx.recv_timeout(Duration::from_secs(15)) {
            Ok(state) => write!(out, "data: {state}\n\n")?,
            Err(RecvTimeoutError::Timeout) => write!(out, ": keep-alive\n\n")?, // also notices a closed connection
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
        }
        out.flush()?;
    }
}

fn handle(mut stream: TcpStream, app: &AppHandle, shared: &BrowserOutput, port: u16, lan: bool, media_dir: &Path) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let Some(req) = read_request(&stream) else { return reply(&mut stream, "400 Bad Request", "text/plain", "", b"Bad request") };
    if !host_ok(&req.host, port, lan) {
        return reply(&mut stream, "403 Forbidden", "text/plain", "", b"Forbidden");
    }
    stream.set_read_timeout(None)?;
    match req.path.as_str() {
        "/events" => serve_events(&mut stream, shared),
        "/file" => serve_file(&mut stream, media_dir, &req.query, req.range.as_deref()),
        path => {
            let rel = if path == "/" { "output.html" } else { path.trim_start_matches('/') };
            let allowed = rel == "output.html" || (PAGE_FOLDERS.iter().any(|f| rel.starts_with(f)) && !rel.contains(".."));
            match app.asset_resolver().get(rel.to_string()).filter(|_| allowed) {
                Some(asset) => reply(&mut stream, "200 OK", &asset.mime_type, "Cache-Control: no-store\r\n", &asset.bytes),
                None => reply(&mut stream, "404 Not Found", "text/plain", "", b"Not found"),
            }
        }
    }
}

/// Starts (or restarts) the server. Tries the wanted port first and falls back to a free one; returns the port used.
#[tauri::command]
pub async fn browser_output_start(app: AppHandle, state: State<'_, BrowserOutputs>, id: String, port: u16, lan: bool) -> Result<Started, String> {
    if !valid_id(&id) {
        return Err("Invalid stream name.".into());
    }
    let shared = state.get(&id);
    shared.stop();
    let bind = if lan { Ipv4Addr::UNSPECIFIED } else { Ipv4Addr::LOCALHOST };
    // The old server may still be letting go of the port for a moment after it was stopped, so ask a few times
    // before settling for another port (the address people have pasted should stay the same).
    let mut listener = None;
    for attempt in 0..10 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(30));
        }
        if let Ok(l) = TcpListener::bind(SocketAddr::from((bind, port))) {
            listener = Some(l);
            break;
        }
    }
    let listener = match listener {
        Some(l) => l,
        None => TcpListener::bind(SocketAddr::from((bind, 0))).map_err(err)?,
    };
    let port = listener.local_addr().map_err(err)?.port();
    let generation = {
        let mut g = shared.lock();
        g.port = Some(port);
        g.lan = lan;
        g.generation
    };
    let media_dir = app.state::<crate::Dbs>().media_dir.clone();
    let active = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if shared.lock().generation != generation {
                return; // stopped: the connection that woke us is dropped
            }
            let Ok(stream) = stream else { continue };
            if active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                active.fetch_sub(1, Ordering::SeqCst);
                continue; // dropped: too many open connections
            }
            let (app, shared, media_dir, active) = (app.clone(), shared.clone(), media_dir.clone(), active.clone());
            std::thread::spawn(move || {
                let _ = handle(stream, &app, &shared, port, lan, &media_dir);
                active.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    Ok(Started { port, ip: if lan { lan_ip().map(|i| i.to_string()).unwrap_or_default() } else { String::new() } })
}

#[tauri::command]
pub async fn browser_output_stop(state: State<'_, BrowserOutputs>, id: String) -> Result<(), String> {
    if let Some(server) = state.find(&id) {
        server.stop();
    }
    Ok(())
}

/// The live state for the page, as JSON text. Sent to every connected page and kept for pages that connect later.
#[tauri::command]
pub async fn browser_output_publish(state: State<'_, BrowserOutputs>, id: String, json: String) -> Result<(), String> {
    let Some(server) = state.find(&id) else { return Ok(()) };
    let mut g = server.lock();
    if g.port.is_none() {
        return Ok(());
    }
    g.clients.retain(|c| c.send(json.clone()).is_ok());
    g.latest = Some(json);
    Ok(())
}

/// Sends the remote's pointer or drawing to the pages that are open. With `keep`, the message holds all the lines of
/// the slide: nothing is sent, and it is given to each page that connects later.
#[tauri::command]
pub async fn browser_output_ink(state: State<'_, BrowserOutputs>, id: String, json: String, keep: bool) -> Result<(), String> {
    if json.len() > 512 * 1024 {
        return Err("The drawing message is too large.".into());
    }
    let Some(server) = state.find(&id) else { return Ok(()) };
    let mut g = server.lock();
    if g.port.is_none() {
        return Ok(());
    }
    if keep {
        g.ink = Some(json);
    } else {
        g.clients.retain(|c| c.send(json.clone()).is_ok());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_must_be_this_computer_with_our_port() {
        assert!(host_ok("127.0.0.1:8765", 8765, false) && host_ok("localhost:8765", 8765, false));
        assert!(!host_ok("evil.example:8765", 8765, false) && !host_ok("127.0.0.1:9", 8765, false) && !host_ok("", 8765, false));
        assert!(!host_ok("192.168.1.5:8765", 8765, false));
        assert!(host_ok("192.168.1.5:8765", 8765, true) && host_ok("studio-pc.local:8765", 8765, true));
        assert!(!host_ok("evil.example:8765", 8765, true) && !host_ok("192.168.1.5:9", 8765, true));
    }

    #[test]
    fn stream_ids_are_short_plain_names() {
        assert!(valid_id("stream") && valid_id("stream-2"));
        assert!(!valid_id("") && !valid_id("a b") && !valid_id("../x") && !valid_id(&"a".repeat(25)));
    }

    #[test]
    fn percent_decoding_handles_paths_with_spaces_and_unicode() {
        assert_eq!(percent_decode("%2FUsers%2Fa%20b%2F%E0%B4%AE.jpg").as_deref(), Some("/Users/a b/\u{d2e}.jpg"));
        assert_eq!(percent_decode("%zz"), None);
    }
}
