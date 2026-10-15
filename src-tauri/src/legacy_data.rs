//! Moves data from the folder of an earlier app name into the current one.

/// Copies a folder tree (used only when a plain rename across drives is not possible).
fn copy_dir(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// The app was once called "app.hymns.presenter". The first time the renamed app starts it moves that
/// folder's events, themes and media into its own data folder, so nothing is lost. Never overwrites.
pub fn migrate_legacy_data(new_dir: &std::path::Path, old_name: &str) {
    let Some(parent) = new_dir.parent() else { return };
    let old = parent.join(old_name);
    if !old.join("events.db").exists() || new_dir.join("events.db").exists() {
        return;
    }
    if std::fs::create_dir_all(new_dir).is_err() {
        return;
    }
    for name in ["events.db", "media"] {
        let (from, to) = (old.join(name), new_dir.join(name));
        if !from.exists() || to.exists() || std::fs::rename(&from, &to).is_ok() {
            continue;
        }
        // Different drive: copy, and only then remove the original.
        let copied = if from.is_dir() { copy_dir(&from, &to).is_ok() } else { std::fs::copy(&from, &to).is_ok() };
        if copied {
            let _ = if from.is_dir() { std::fs::remove_dir_all(&from) } else { std::fs::remove_file(&from) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::migrate_legacy_data;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static N: AtomicUsize = AtomicUsize::new(0);

    fn base() -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("wb-migrate-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    fn old_data(base: &std::path::Path) -> std::path::PathBuf {
        let old = base.join("old.app");
        std::fs::create_dir_all(old.join("media")).unwrap();
        std::fs::write(old.join("events.db"), b"events").unwrap();
        std::fs::write(old.join("media").join("1.png"), b"image").unwrap();
        old
    }

    #[test]
    fn old_data_moves_to_the_new_folder_once() {
        let base = base();
        let old = old_data(&base);
        let new = base.join("new.app");
        migrate_legacy_data(&new, "old.app");
        assert_eq!(std::fs::read(new.join("events.db")).unwrap(), b"events");
        assert_eq!(std::fs::read(new.join("media").join("1.png")).unwrap(), b"image");
        assert!(!old.join("events.db").exists() && !old.join("media").exists());
        migrate_legacy_data(&new, "old.app"); // running again changes nothing
        assert_eq!(std::fs::read(new.join("events.db")).unwrap(), b"events");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn existing_new_data_is_never_overwritten() {
        let base = base();
        let old = old_data(&base);
        let new = base.join("new.app");
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(new.join("events.db"), b"current").unwrap();
        migrate_legacy_data(&new, "old.app");
        assert_eq!(std::fs::read(new.join("events.db")).unwrap(), b"current");
        assert_eq!(std::fs::read(old.join("events.db")).unwrap(), b"events"); // the old copy is left alone
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn nothing_happens_when_there_is_no_old_data() {
        let base = base();
        let new = base.join("new.app");
        migrate_legacy_data(&new, "old.app");
        assert!(!new.exists());
        let _ = std::fs::remove_dir_all(base);
    }
}
