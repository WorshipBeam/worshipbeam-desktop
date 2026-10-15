//! A small log file in the app data folder, so a problem a church runs into can be looked at afterwards.
//! Panics, internal errors and errors reported by the web view end up here. The file is rotated at 1 MB
//! (the previous one is kept as `worshipbeam.log.old`).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_BYTES: u64 = 1024 * 1024;
const FILE: &str = "worshipbeam.log";

struct Log {
    dir: PathBuf,
    /// One writer at a time, so lines from different threads do not mix.
    guard: Mutex<()>,
}

static LOG: OnceLock<Log> = OnceLock::new();

/// Days since 1970-01-01 -> (year, month, day), in UTC.
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// "2026-10-14 15:02:11Z" (UTC).
pub fn timestamp(secs: u64) -> String {
    let (y, m, d) = civil((secs / 86_400) as i64);
    let rest = secs % 86_400;
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

fn now() -> String {
    timestamp(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0))
}

/// Starts logging into `dir` and records panics. Safe to call once at startup.
pub fn init(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    if LOG.set(Log { dir: dir.to_path_buf(), guard: Mutex::new(()) }).is_err() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write("PANIC", &format!("{info}\n{}", std::backtrace::Backtrace::force_capture()));
        previous(info);
    }));
    write("INFO", &format!("WorshipBeam {} started on {} {}", env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH));
}

pub fn dir() -> Option<&'static Path> {
    LOG.get().map(|l| l.dir.as_path())
}

fn rotate(path: &Path) {
    if std::fs::metadata(path).is_ok_and(|m| m.len() > MAX_BYTES) {
        let _ = std::fs::rename(path, path.with_extension("log.old"));
    }
}

/// Appends one entry. Never fails and never panics: logging must not be a way to break the app.
pub fn write(level: &str, message: &str) {
    let Some(log) = LOG.get() else { return };
    let Ok(_held) = log.guard.lock() else { return };
    let path = log.dir.join(FILE);
    rotate(&path);
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "{} {level} {}", now(), message.trim_end());
    }
}

pub fn error(message: &str) {
    write("ERROR", message);
}

/// The end of the log, newest last, for "Copy log" in Settings.
pub fn tail(max_bytes: usize) -> String {
    let Some(log) = LOG.get() else { return String::new() };
    let bytes = std::fs::read(log.dir.join(FILE)).unwrap_or_default();
    let start = bytes.len().saturating_sub(max_bytes);
    // Start at a whole line, and never inside a multi-byte character.
    let text = String::from_utf8_lossy(&bytes[start..]).into_owned();
    if start > 0 { text.split_once('\n').map(|(_, rest)| rest.to_string()).unwrap_or(text) } else { text }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps_are_utc_dates() {
        assert_eq!(timestamp(0), "1970-01-01 00:00:00Z");
        assert_eq!(timestamp(951_782_400), "2000-02-29 00:00:00Z"); // a leap day
        assert_eq!(timestamp(1_791_987_731), "2026-10-14 14:22:11Z");
        assert_eq!(timestamp(4_102_444_799), "2099-12-31 23:59:59Z");
    }

    #[test]
    fn a_log_is_written_rotated_and_read_back() {
        let dir = std::env::temp_dir().join(format!("wb-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        init(&dir);
        error("first problem");
        write("INFO", "something happened\nover two lines\n");
        let text = tail(10_000);
        assert!(text.contains("ERROR first problem"), "{text}");
        assert!(text.contains("INFO something happened\nover two lines"));
        assert!(text.lines().next().unwrap().starts_with("20"), "every line starts with a date"); // 20xx
        // A big file is moved aside and a new one started.
        let path = dir.join(FILE);
        std::fs::write(&path, vec![b'x'; (MAX_BYTES + 1) as usize]).unwrap();
        error("after rotation");
        assert!(dir.join("worshipbeam.log.old").exists());
        let fresh = tail(10_000);
        assert!(fresh.contains("after rotation") && !fresh.contains("xxxx"));
        // The tail starts on a whole line.
        let long: String = (0..400).map(|i| format!("line {i}\n")).collect();
        std::fs::write(&path, long).unwrap();
        let t = tail(300);
        assert!(t.lines().next().unwrap().starts_with("line "), "{t:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
