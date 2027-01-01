// Every command the app registers is listed here, so each window can be given exactly the ones it needs
// (see capabilities/). A test in lib.rs checks this list, the handler list and the main window's permissions agree.
const COMMANDS: &[&str] = &[
    "add_event_item",
    "bible_books",
    "bible_chapter",
    "bible_passage",
    "bible_versions",
    "browser_output_publish",
    "browser_output_ink",
    "browser_output_start",
    "browser_output_stop",
    "qr_squares_for",
    "close_all_screens",
    "close_screen",
    "compose_body",
    "copy_event",
    "create_event",
    "create_song",
    "create_theme",
    "create_design",
    "export_design",
    "import_design",
    "check_for_updates",
    "install_update",
    "search_online_songs",
    "online_song",
    "add_online_song",
    "song_libraries",
    "download_song_library",
    "cross_refs",
    "delete_event",
    "delete_media",
    "list_media_folders",
    "create_media_folder",
    "rename_media_folder",
    "delete_media_folder",
    "media_folder_usage",
    "link_media_folder",
    "scan_media_folders",
    "move_media",
    "theme_assets_folder",
    "delete_song",
    "delete_songs",
    "song_tags",
    "song_authors",
    "library_update_available",
    "apply_library_update",
    "delete_theme",
    "delete_design",
    "download_bible",
    "export_run_sheet_text",
    "export_songs",
    "list_export_songs",
    "export_theme",
    "get_app_version",
    "get_app_build",
    "get_song",
    "identify_screens",
    "import_bible",
    "preview_bible_files",
    "import_media_paths",
    "import_media_url",
    "preview_media_url",
    "discard_media_preview",
    "preview_song_import",
    "import_song_files",
    "import_theme",
    "list_event_items",
    "list_designs",
    "list_events",
    "list_media",
    "list_monitors",
    "list_system_fonts",
    "list_themes",
    "log_frontend_error",
    "media_usage",
    "move_event_item",
    "move_event_item_to",
    "open_download",
    "open_log_folder",
    "open_screen",
    "open_stream_window",
    "parse_reference",
    "preview_slides",
    "convert_chords",
    "print_page",
    "read_log",
    "remote_bibles",
    "remove_bible",
    "remove_event_item",
    "rename_media",
    "reset_themes",
    "save_media_thumb",
    "save_text_file",
    "search_bible",
    "search_songs",
    "set_event_background",
    "set_event_notes",
    "set_event_theme",
    "set_item_background",
    "set_item_theme",
    "set_item_display",
    "set_event_display",
    "set_item_transition",
    "song_languages",
    "take_opened_files",
    "touch_media",
    "update_event",
    "update_event_item",
    "update_song",
    "update_theme",
    "update_design",
    "open_web_browser",
    "remote_start",
    "remote_stop",
    "remote_publish",
];

fn main() {
    println!("cargo:rustc-env=WB_BUILD={}", build_number());
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("failed to run tauri-build");
}

/// The build number tells two builds of the same version apart: the number of commits on HEAD, so every commit raises it.
/// WB_BUILD overrides it; without git (a source archive) it is 0.
fn build_number() -> u64 {
    println!("cargo:rerun-if-env-changed=WB_BUILD");
    if let Some(n) = std::env::var("WB_BUILD").ok().and_then(|v| v.trim().parse().ok()) {
        return n;
    }
    let git = |args: &[&str]| {
        std::process::Command::new("git").args(args).output().ok()
            .filter(|o| o.status.success())
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .map(|s| s.trim().to_owned())
    };
    // Run again after a commit, checkout or reset, all of which move HEAD and write its reflog.
    if let Some(dir) = git(&["rev-parse", "--absolute-git-dir"]) {
        println!("cargo:rerun-if-changed={dir}/HEAD");
        println!("cargo:rerun-if-changed={dir}/logs/HEAD");
    }
    match git(&["rev-list", "--count", "HEAD"]).and_then(|n| n.parse().ok()) {
        Some(n) => n,
        None => {
            println!("cargo:warning=No git history found, so the build number is 0. Set WB_BUILD to choose one.");
            0
        }
    }
}
