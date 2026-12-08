//! Tells the user when a newer version of the app has been published. It reads one small file from worshipbeam.com.
//! Nothing is installed unless the user asks: they either use "Update and restart" (the signed update file named in
//! `platforms`, installed by the updater plugin, see `install_update` in lib.rs) or download the installer from the link.
//!
//! The file (`https://worshipbeam.com/updates/latest.json`):
//! `{ "version": "1.1.0", "released": "2026-11-01", "notes": "What is new.", "page": "https://worshipbeam.com/download",
//!    "downloads": { "macos": "https://worshipbeam.com/downloads/...dmg", "windows": "https://worshipbeam.com/downloads/...exe" } }`
//! The same file also carries the updater plugin's `"platforms": { "darwin-aarch64": { "signature", "url" }, "darwin-x86_64": {...}, "windows-x86_64": {...} }`.
//! Every link must be on worshipbeam.com over HTTPS; anything else is ignored.
//!
//! Build number: the file may also carry `"build": 7`. The same version with a higher build counts as newer, so a beta and
//! the stable release of one version can be told apart. A file without it counts as build 0.
//!
//! Beta channel: a user who opts in also reads `https://worshipbeam.com/updates/beta.json` (same format) and is offered
//! the higher of the two versions, so a stable release reaches them without touching the beta file. A beta is the next
//! plain number; promoting it to stable means pointing `latest.json` at the same installer.

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::time::Duration;

pub const LATEST_URL: &str = "https://worshipbeam.com/updates/latest.json";
pub const BETA_URL: &str = "https://worshipbeam.com/updates/beta.json";
const HOSTS: [&str; 2] = ["worshipbeam.com", "www.worshipbeam.com"];
/// The file is a few hundred bytes; anything much bigger is not ours.
const MAX_BYTES: u64 = 64 * 1024;

#[derive(Deserialize, Default)]
#[serde(default)]
struct Downloads {
    macos: String,
    windows: String,
    linux: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Latest {
    version: String,
    /// A number; anything else (text, a negative number) counts as build 0 instead of spoiling the whole file.
    build: serde_json::Value,
    released: String,
    notes: String,
    page: String,
    downloads: Downloads,
    /// The part for the in-app updater (signed files per system). Only its presence for this system is read here.
    platforms: serde_json::Map<String, serde_json::Value>,
}

/// What the app shows. `download` is the link for this computer's system, if the file has one.
#[derive(Serialize, Debug, PartialEq)]
pub struct Status {
    pub current: String,
    pub newer: bool,
    pub version: String,
    pub released: String,
    pub notes: String,
    pub download: Option<String>,
    pub page: Option<String>,
    /// The file has a signed update for this system, so the app can install it by itself.
    pub installable: bool,
    /// The build number of the offered version, and of the running app.
    pub build: u64,
    pub current_build: u64,
    /// Which file this came from: "stable" or "beta". The in-app install reads the same file.
    pub channel: &'static str,
}

/// An HTTPS link on one of our own hosts, with nothing in it that a program launcher could misread.
pub fn trusted_link(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    HOSTS.contains(&host) && url.len() <= 500 && url.chars().all(|c| c.is_ascii_graphic()) && !url.contains('@')
}

/// "1.10.0" -> (1, 10, 0, true); "1.2.0-beta" -> (1, 2, 0, false). A pre-release is older than its release.
fn parse_version(v: &str) -> Option<(u64, u64, u64, bool)> {
    let v = v.trim().trim_start_matches('v');
    let (core, pre) = match v.split_once(['-', '+']) {
        Some((c, _)) => (c, false),
        None => (v, true),
    };
    let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
    let (a, b, c) = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some((a, b, c, pre))
}

/// The build number of this app (the commit count, see build.rs).
pub fn current_build() -> u64 {
    env!("WB_BUILD").parse().unwrap_or(0)
}

fn same_version(a: &str, b: &str) -> bool {
    matches!((parse_version(a), parse_version(b)), (Some(a), Some(b)) if a == b)
}

/// `a` is ahead of `b`: a higher version, or the same version with a higher build.
fn ahead(a: &Status, b: &Status) -> bool {
    is_newer(&a.version, &b.version) || (same_version(&a.version, &b.version) && a.build > b.build)
}

pub fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

/// The updater plugin looks for `<os>-<arch>` (a universal Mac build is listed under both `darwin-aarch64` and
/// `darwin-x86_64`), so the app offers the in-app update only when the file has exactly that key for this computer.
fn installable_here(platforms: &serde_json::Map<String, serde_json::Value>) -> bool {
    let os = if cfg!(target_os = "macos") { "darwin" } else if cfg!(windows) { "windows" } else { "linux" };
    let arch = if cfg!(target_arch = "aarch64") { "aarch64" } else if cfg!(target_arch = "x86_64") { "x86_64" } else { return false };
    let key = format!("{os}-{arch}");
    platforms.contains_key(&key) || platforms.keys().any(|k| k.strip_prefix(&key).is_some_and(|rest| rest.starts_with('-')))
}

fn clean(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control() || *c == '\n').take(max).collect::<String>().trim().to_string()
}

fn link(text: &str) -> Option<String> {
    trusted_link(text.trim()).then(|| text.trim().to_string())
}

/// Turns the downloaded file into what the app shows. Errors mean the file is not a usable update note.
pub fn parse(body: &str, current: &str) -> Result<Status, String> {
    parse_build(body, current, current_build())
}

fn parse_build(body: &str, current: &str, current_build: u64) -> Result<Status, String> {
    let latest: Latest = serde_json::from_str(body).map_err(|_| "The update file is not valid.".to_string())?;
    let version = latest.version.trim().trim_start_matches('v').to_string();
    if parse_version(&version).is_none() {
        return Err("The update file has no valid version.".into());
    }
    let for_this_system = if cfg!(target_os = "macos") {
        &latest.downloads.macos
    } else if cfg!(windows) {
        &latest.downloads.windows
    } else {
        &latest.downloads.linux
    };
    let installable = installable_here(&latest.platforms);
    let build = latest.build.as_u64().unwrap_or(0);
    Ok(Status {
        installable,
        channel: "stable",
        build,
        current_build,
        current: current.to_string(),
        newer: is_newer(&version, current) || (same_version(&version, current) && build > current_build),
        version,
        released: clean(&latest.released, 20),
        notes: clean(&latest.notes, 600),
        download: link(for_this_system),
        page: link(&latest.page),
    })
}

fn agent() -> ureq::Agent {
    // Redirects are followed by hand, so they can only go to our own hosts.
    ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(5)).timeout_read(Duration::from_secs(10)).build()
}

/// Reads the update file. `Ok(None)` means the site answered but has no update file (yet); an error means it could not
/// be reached.
pub fn fetch(current: &str, beta: bool) -> Result<Option<Status>, String> {
    let stable = fetch_file(LATEST_URL, current);
    if !beta {
        return stable;
    }
    let beta = fetch_file(BETA_URL, current).map(|found| found.map(|s| Status { channel: "beta", ..s }));
    pick(stable, beta)
}

/// The higher version of the stable and beta files. A file that is missing or cannot be read does not hide the other.
fn pick(stable: Result<Option<Status>, String>, beta: Result<Option<Status>, String>) -> Result<Option<Status>, String> {
    match (stable, beta) {
        (Ok(Some(s)), Ok(Some(b))) => Ok(Some(if ahead(&b, &s) { b } else { s })),
        (Ok(s), Ok(b)) => Ok(s.or(b)),
        (Ok(Some(s)), Err(_)) => Ok(Some(s)),
        (Err(_), Ok(Some(b))) => Ok(Some(b)),
        (Err(e), _) | (_, Err(e)) => Err(e),
    }
}

fn fetch_file(first: &str, current: &str) -> Result<Option<Status>, String> {
    let agent = agent();
    let mut url = first.to_string();
    for _ in 0..4 {
        if !trusted_link(&url) {
            return Err("The update file moved somewhere that is not worshipbeam.com.".into());
        }
        match agent.get(&url).set("Accept", "application/json").set("User-Agent", &format!("WorshipBeam/{current}")).call() {
            Ok(resp) if (300..400).contains(&resp.status()) => {
                url = resp.header("Location").unwrap_or("").to_string();
            }
            Ok(resp) => {
                let mut body = String::new();
                resp.into_reader().take(MAX_BYTES).read_to_string(&mut body).map_err(|_| "The update file could not be read.".to_string())?;
                return parse(&body, current).map(Some);
            }
            Err(ureq::Error::Status(404 | 410, _)) => return Ok(None),
            Err(ureq::Error::Status(code, _)) => return Err(format!("worshipbeam.com answered with an error ({code}).")),
            Err(_) => return Err("Could not reach worshipbeam.com.".into()),
        }
    }
    Err("The update file redirected too many times.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = r#"{"version":"1.1.0","released":"2026-11-01","notes":"New fonts.","page":"https://worshipbeam.com/download",
        "downloads":{"macos":"https://worshipbeam.com/downloads/a.dmg","windows":"https://www.worshipbeam.com/downloads/a.exe","linux":"https://evil.example/a.deb"}}"#;

    #[test]
    fn versions_compare_by_number_not_by_text() {
        assert!(is_newer("1.10.0", "1.9.0"));
        assert!(is_newer("2.0.0", "1.99.99"));
        assert!(is_newer("v1.0.1", "1.0.0"));
        assert!(!is_newer("1.0.0", "1.0.0"));
        assert!(!is_newer("0.9.0", "1.0.0"));
        // A pre-release is older than its release, and newer than the release before it.
        assert!(is_newer("1.1.0", "1.1.0-beta"));
        assert!(!is_newer("1.1.0-beta", "1.1.0"));
        assert!(is_newer("1.1.0-beta", "1.0.0"));
        // Anything that is not a version never counts as newer.
        for bad in ["", "abc", "1.2", "1.2.3.4", "1.x.0"] {
            assert!(!is_newer(bad, "1.0.0"), "{bad}");
        }
    }

    #[test]
    fn the_beta_channel_offers_the_higher_version() {
        let file = |v: &str| parse(&format!(r#"{{"version":"{v}"}}"#), "0.1.7").unwrap();
        let beta = |v: &str| Status { channel: "beta", ..file(v) };
        let pair = |r: Result<Option<Status>, String>| r.unwrap().map(|s| (s.version, s.channel.to_string()));
        let want = |v: &str, c: &str| Some((v.to_string(), c.to_string()));
        // The beta is ahead of stable: the beta is offered. A stable release above the beta wins, and a tie is stable.
        assert_eq!(pair(pick(Ok(Some(file("0.1.7"))), Ok(Some(beta("0.1.8"))))), want("0.1.8", "beta"));
        assert_eq!(pair(pick(Ok(Some(file("1.0.0"))), Ok(Some(beta("0.1.9"))))), want("1.0.0", "stable"));
        assert_eq!(pair(pick(Ok(Some(file("0.1.8"))), Ok(Some(beta("0.1.8"))))), want("0.1.8", "stable"));
        // A missing or unreachable file does not hide the other one.
        assert_eq!(pair(pick(Ok(Some(file("0.1.7"))), Ok(None))), want("0.1.7", "stable"));
        assert_eq!(pair(pick(Ok(Some(file("0.1.7"))), Err("x".into()))), want("0.1.7", "stable"));
        assert_eq!(pair(pick(Err("x".into()), Ok(Some(beta("0.1.8"))))), want("0.1.8", "beta"));
        assert_eq!(pair(pick(Ok(None), Ok(Some(beta("0.1.8"))))), want("0.1.8", "beta"));
        assert!(pick(Err("x".into()), Ok(None)).is_err());
        assert_eq!(pair(pick(Ok(None), Ok(None))), None);
    }

    #[test]
    fn the_same_version_with_a_higher_build_is_newer() {
        let body = |v: &str, b: u64| format!(r#"{{"version":"{v}","build":{b}}}"#);
        // A build that is not a number counts as 0 and does not spoil the file.
        for odd in [r#""7""#, "-3", "2.5", "null"] {
            let s = parse_build(&format!(r#"{{"version":"1.0.1","build":{odd}}}"#), "1.0.0", 1).unwrap();
            assert!(s.newer && s.build == 0, "{odd}");
        }
        assert!(parse_build(&body("1.0.0", 5), "1.0.0", 4).unwrap().newer);
        assert!(!parse_build(&body("1.0.0", 4), "1.0.0", 4).unwrap().newer);
        assert!(!parse_build(&body("1.0.0", 3), "1.0.0", 4).unwrap().newer);
        // A file without a build number counts as build 0; a higher version wins whatever the builds are.
        assert!(!parse_build(r#"{"version":"1.0.0"}"#, "1.0.0", 1).unwrap().newer);
        assert!(parse_build(&body("1.0.1", 0), "1.0.0", 9).unwrap().newer);
        assert!(!parse_build(&body("0.9.0", 99), "1.0.0", 1).unwrap().newer);
        // Beta and stable of one version: the higher build is offered.
        let status = |b: u64, c: &'static str| Status { channel: c, ..parse_build(&body("1.0.0", b), "1.0.0", 1).unwrap() };
        let picked = pick(Ok(Some(status(1, "stable"))), Ok(Some(status(2, "beta")))).unwrap().unwrap();
        assert_eq!((picked.build, picked.channel), (2, "beta"));
        let picked = pick(Ok(Some(status(3, "stable"))), Ok(Some(status(2, "beta")))).unwrap().unwrap();
        assert_eq!((picked.build, picked.channel), (3, "stable"));
    }

    #[test]
    fn only_our_own_https_links_are_trusted() {
        assert!(trusted_link("https://worshipbeam.com/downloads/WorshipBeam_1.1.0.dmg"));
        assert!(trusted_link("https://www.worshipbeam.com/download"));
        for bad in [
            "http://worshipbeam.com/a",
            "https://evil.example/a",
            "https://worshipbeam.com.evil.example/a",
            "https://worshipbeam.com@evil.example/a",
            "https://evil.example/?https://worshipbeam.com/",
            "https://worshipbeam.com/a b",
            "https://worshipbeam.com/a\"; rm -rf",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "",
        ] {
            assert!(!trusted_link(bad), "{bad}");
        }
    }

    #[test]
    fn the_update_file_is_read_and_checked() {
        let s = parse(FILE, "1.0.0").unwrap();
        assert!(s.newer);
        assert_eq!((s.version.as_str(), s.released.as_str(), s.notes.as_str()), ("1.1.0", "2026-11-01", "New fonts."));
        assert_eq!(s.page.as_deref(), Some("https://worshipbeam.com/download"));
        // The link for this system is used only if it is on our host.
        if cfg!(target_os = "macos") {
            assert_eq!(s.download.as_deref(), Some("https://worshipbeam.com/downloads/a.dmg"));
        } else if cfg!(windows) {
            assert_eq!(s.download.as_deref(), Some("https://www.worshipbeam.com/downloads/a.exe"));
        } else {
            assert_eq!(s.download, None); // the Linux link points elsewhere
        }
        assert!(!parse(FILE, "1.1.0").unwrap().newer);
        assert!(!parse(FILE, "1.2.0").unwrap().newer);
        assert!(parse("not json", "1.0.0").is_err());
        assert!(parse(r#"{"version":"soon"}"#, "1.0.0").is_err());
        // The in-app update is offered only when the file has a signed update for this system.
        assert!(!s.installable);
        let with = parse(r#"{"version":"1.1.0","platforms":{"darwin-aarch64":{"signature":"x","url":"u"},"darwin-x86_64":{"signature":"x","url":"u"},"windows-x86_64":{"signature":"x","url":"u"}}}"#, "1.0.0").unwrap();
        assert_eq!(with.installable, cfg!(any(target_os = "macos", windows)));
        // A key that is not for this computer's exact system does not count.
        let wrong = parse(r#"{"version":"1.1.0","platforms":{"darwin-universal":{"signature":"x","url":"u"},"windows-arm":{"signature":"x","url":"u"}}}"#, "1.0.0").unwrap();
        assert!(!wrong.installable);
        // Missing parts are fine: no notes, no links.
        let bare = parse(r#"{"version":"1.1.0"}"#, "1.0.0").unwrap();
        assert!(bare.newer && bare.download.is_none() && bare.page.is_none() && bare.notes.is_empty());
        // Control characters never reach the screen.
        let rough = parse("{\"version\":\"1.1.0\",\"notes\":\"a\\u0007b\\nc\"}", "1.0.0").unwrap();
        assert_eq!(rough.notes, "ab\nc");
    }
}
