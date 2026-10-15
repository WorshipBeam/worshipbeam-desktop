use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

/// Normalize to NFC. Apply to all text before saving and before querying.
pub fn nfc(s: &str) -> String {
    s.nfc().collect()
}

/// Opens a data file that ships with the app or comes from the Bible catalog: read-only, and with SQLite's
/// defensive settings on (no triggers, views or schema-defined functions), because the file is not ours to trust.
pub fn open_readonly(path: &Path) -> rusqlite::Result<Connection> {
    use rusqlite::config::DbConfig;
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    for (setting, on) in [
        (DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true),
        (DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, false),
        (DbConfig::SQLITE_DBCONFIG_ENABLE_VIEW, false),
        (DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false),
    ] {
        conn.set_db_config(setting, on)?;
    }
    Ok(conn)
}

/// Where the bundled .db/.sqlite files live. In debug builds that is `<repo>/data`.
pub fn data_dir(resource_dir: Option<PathBuf>) -> PathBuf {
    if cfg!(debug_assertions) {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../data")
    } else {
        resource_dir.unwrap_or_default().join("data")
    }
}
