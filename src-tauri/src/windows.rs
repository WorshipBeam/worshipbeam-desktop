//! The output screens: one borderless full-screen window per chosen monitor, the stream window for OBS,
//! and the numbered "which screen is which" flash.

use crate::err;
use serde::Serialize;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

#[derive(Serialize)]
pub struct Monitor {
    index: usize,
    name: String,
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    primary: bool,
}

#[tauri::command]
pub async fn list_monitors(app: AppHandle) -> Result<Vec<Monitor>, String> {
    let primary = app.primary_monitor().map_err(err)?.map(|m| *m.position());
    let list = app.available_monitors().map_err(err)?;
    Ok(list
        .iter()
        .enumerate()
        .map(|(index, m)| Monitor {
            index,
            name: m.name().cloned().unwrap_or_else(|| format!("Display {}", index + 1)),
            width: m.size().width,
            height: m.size().height,
            x: m.position().x,
            y: m.position().y,
            primary: Some(*m.position()) == primary,
        })
        .collect())
}

/// Every output screen has a window labeled `out-<n>`, plus a stream window `out-stream` for the first stream
/// and `out-stream-<n>` for the others (the screen manager decides which of them present).
const STREAM_LABEL: &str = "out-stream";

fn all_digits(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_digit())
}

pub fn is_screen_label(label: &str) -> bool {
    label == STREAM_LABEL || label.strip_prefix("out-stream-").is_some_and(all_digits) || label.strip_prefix("out-").is_some_and(all_digits)
}

/// Windows' web view blocks videos with sound until the page has been clicked, and an output window never is.
/// Same switches Tauri uses by default, plus the one that allows sound.
#[cfg(windows)]
const OUTPUT_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// The window for an output screen: output.html, hidden until it is placed.
fn output_window<'a>(app: &'a AppHandle, label: &str, title: &str) -> tauri::Result<WebviewWindowBuilder<'a, tauri::Wry, AppHandle>> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("output.html".into())).title(title).visible(false);
    #[cfg(windows)]
    let builder = builder.additional_browser_args(OUTPUT_BROWSER_ARGS);
    Ok(builder)
}

/// Opens (or moves) the borderless full-screen output window `label` on the monitor whose top-left corner is (x, y).
/// The monitor is found by position, not by list number, so a display being plugged in or out cannot change the target.
#[tauri::command]
pub async fn open_screen(app: AppHandle, label: String, x: i32, y: i32) -> Result<(), String> {
    if !is_screen_label(&label) {
        return Err("Invalid screen name.".into());
    }
    let monitors = app.available_monitors().map_err(err)?;
    let m = monitors.iter().find(|m| m.position().x == x && m.position().y == y).ok_or("That screen is not connected any more. Refresh the list.")?;
    let win = match app.get_webview_window(&label) {
        Some(w) => w,
        None => output_window(&app, &label, "WorshipBeam Output").map_err(err)?.decorations(false).build().map_err(err)?,
    };
    win.set_fullscreen(false).map_err(err)?;
    win.set_position(PhysicalPosition::new(m.position().x, m.position().y)).map_err(err)?;
    win.set_fullscreen(true).map_err(err)?;
    win.show().map_err(err)?;
    win.set_focus().map_err(err)
}

/// "WorshipBeam Stream" for the first stream and "WorshipBeam Stream 2" and so on for the others, so a capture program can tell the windows apart.
fn stream_title(label: &str) -> String {
    match label.strip_prefix("out-stream-") {
        Some(n) => format!("WorshipBeam Stream {n}"),
        None => "WorshipBeam Stream".to_string(),
    }
}

/// A normal, resizable 1920x1080 window with a border that is not tied to any monitor, for OBS Window Capture.
/// The size is in physical pixels, so what OBS captures is exactly 1920x1080 on any display scaling.
#[tauri::command]
pub async fn open_stream_window(app: AppHandle, label: String) -> Result<(), String> {
    if !is_screen_label(&label) || !label.starts_with(STREAM_LABEL) {
        return Err("Invalid stream name.".into());
    }
    let win = match app.get_webview_window(&label) {
        Some(w) => w,
        None => output_window(&app, &label, &stream_title(&label)).map_err(err)?.inner_size(960.0, 540.0).resizable(true).build().map_err(err)?,
    };
    win.set_size(PhysicalSize::new(1920, 1080)).map_err(err)?;
    win.center().map_err(err)?;
    win.show().map_err(err)
}

#[tauri::command]
pub async fn close_screen(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(&label).filter(|_| is_screen_label(&label)) {
        w.close().map_err(err)?;
    }
    Ok(())
}

/// Ends the presentation: closes every output window (Esc on any screen does this).
#[tauri::command]
pub async fn close_all_screens(app: AppHandle) -> Result<(), String> {
    for (label, w) in app.webview_windows() {
        if is_screen_label(&label) {
            let _ = w.close();
        }
    }
    Ok(())
}

/// Flashes a large number on every screen for a couple of seconds, so you can tell which is which.
#[tauri::command]
pub async fn identify_screens(app: AppHandle) -> Result<(), String> {
    let monitors = app.available_monitors().map_err(err)?;
    let mut labels = Vec::new();
    for (i, m) in monitors.iter().enumerate() {
        let label = format!("id-{i}");
        if app.get_webview_window(&label).is_some() {
            continue; // still showing from a moment ago
        }
        let (w, h) = (m.size().width / 3, m.size().height / 3);
        let win = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("identify.html".into()))
            .decorations(false)
            .always_on_top(true)
            .focused(false)
            .visible(false)
            .build()
            .map_err(err)?;
        win.set_size(PhysicalSize::new(w, h)).map_err(err)?;
        win.set_position(PhysicalPosition::new(m.position().x + ((m.size().width - w) / 2) as i32, m.position().y + ((m.size().height - h) / 2) as i32)).map_err(err)?;
        win.show().map_err(err)?;
        labels.push(label);
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(2500));
        for label in labels {
            if let Some(w) = handle.get_webview_window(&label) {
                let _ = w.close();
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_windows_have_their_own_titles() {
        assert_eq!(stream_title("out-stream"), "WorshipBeam Stream");
        assert_eq!(stream_title("out-stream-3"), "WorshipBeam Stream 3");
    }

    #[test]
    fn screen_labels() {
        for ok in ["out-0", "out-12", "out-stream", "out-stream-2"] {
            assert!(is_screen_label(ok), "{ok}");
        }
        for bad in ["out-", "out-x", "out-stream-", "out-stream-a", "main", "id-0", "out-stream2"] {
            assert!(!is_screen_label(bad), "{bad}");
        }
    }
}
