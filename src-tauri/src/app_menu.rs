//! The application menu.

use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
use tauri::AppHandle;

/// The macOS "About" item names the app after the Cargo package; show the product name, the version and the build number, as "Version 1.0.0 (1)".
#[cfg(target_os = "macos")]
fn rename_about(app: &AppHandle, menu: &Menu<tauri::Wry>) -> tauri::Result<()> {
    use tauri::menu::AboutMetadata;
    if let Some(MenuItemKind::Submenu(sub)) = menu.items()?.into_iter().next() {
        let meta = AboutMetadata { name: Some("WorshipBeam".into()), version: Some(app.package_info().version.to_string()), short_version: Some(crate::updates::current_build().to_string()), ..Default::default() };
        let about = PredefinedMenuItem::about(app, Some("About WorshipBeam"), Some(meta))?;
        if let Some(old) = sub.items()?.first() {
            sub.remove(old)?;
        }
        sub.insert(&about, 0)?;
    }
    Ok(())
}

/// Default app menu plus File > New Event and New Song (the webview handles the events).
pub fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    #[cfg(target_os = "macos")]
    rename_about(app, &menu)?;
    let new_event = MenuItem::with_id(app, "new-event", "New Event", true, Some("CmdOrCtrl+Shift+N"))?;
    let new_song = MenuItem::with_id(app, "new-song", "New Song", true, Some("CmdOrCtrl+N"))?;
    for item in menu.items()? {
        if let MenuItemKind::Submenu(sub) = item {
            if sub.text()? == "File" {
                sub.insert(&new_event, 0)?;
                sub.insert(&new_song, 1)?;
                sub.insert(&PredefinedMenuItem::separator(app)?, 2)?;
                return Ok(menu);
            }
        }
    }
    let file = Submenu::with_items(app, "File", true, &[&new_event, &new_song])?;
    menu.insert(&file, 1)?;
    Ok(menu)
}
