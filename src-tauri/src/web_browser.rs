//! The web search window used by "Search online" when a song is not in the catalog: a DuckDuckGo page with two small
//! buttons laid over it (Back, Send selection). The page gets no access to the app. The buttons tell Rust by changing
//! the page title to a message that carries a secret token (see web_overlay.js), and Rust reads the selected text
//! from the page itself.

use crate::{err, lyrics};
use serde::Serialize;
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use tauri::webview::{NewWindowResponse, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder};

const WINDOW: &str = "web";
/// The most text one selection may carry; a whole book copied by mistake is not a song.
const MAX_SELECTION: usize = 200_000;
const OVERLAY: &str = include_str!("web_overlay.js");

/// The DuckDuckGo search for a song: it does not track searches. The added word finds lyrics pages rather than videos.
fn search_url(query: &str) -> Option<Url> {
    let q = format!("{} lyrics", query.trim());
    Url::parse_with_params("https://duckduckgo.com/", [("q", q.trim())]).ok()
}

#[derive(Serialize, Clone)]
struct Selection {
    text: String,
}

/// An unguessable word for this window, so only our own script can send it a message.
fn random_token() -> String {
    let (a, b) = (RandomState::new().build_hasher().finish(), RandomState::new().build_hasher().finish());
    format!("wb{a:016x}{b:016x}")
}

/// Reads the text selected in the page and hands it to the control window; says so in the page when there is none.
fn send_selection(app: &AppHandle) {
    let Some(page) = app.get_webview_window(WINDOW) else { return };
    let handle = app.clone();
    let _ = page.eval_with_callback("window.__wbSelection ? window.__wbSelection() : ''", move |json| {
        let text = serde_json::from_str::<String>(&json).unwrap_or_default().replace("\r\n", "\n");
        let text = text.trim();
        let tell = |message: &str| {
            if let (Some(page), Ok(js)) = (handle.get_webview_window(WINDOW), serde_json::to_string(message)) {
                let _ = page.eval(format!("window.__wbSay && window.__wbSay({js})"));
            }
        };
        if text.is_empty() {
            tell("Select the lyrics on the page first.");
        } else if text.chars().count() > MAX_SELECTION {
            tell("That is too much text. Select just the song.");
        } else {
            let _ = handle.emit_to("main", "web:selection", Selection { text: lyrics::tidy_pasted(text) });
            // The lyrics are in the song editor now; the window has done its job.
            // Closed from a thread of its own: a window is not closed from inside its own page callback.
            let closing = handle.clone();
            std::thread::spawn(move || {
                if let Some(web) = closing.get_webview_window(WINDOW) {
                    let _ = web.close();
                }
            });
            if let Some(main) = handle.get_webview_window("main") {
                let _ = main.unminimize();
                let _ = main.set_focus();
            }
        }
    });
}

fn build(app: &AppHandle, url: Url) -> Result<(), String> {
    let token = random_token();
    let opener = app.clone();
    let listener = app.clone();
    let prefix = format!("{token}:");
    WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::External(url))
        .title("Search the web")
        .inner_size(1000.0, 700.0)
        .min_inner_size(640.0, 420.0)
        // Nothing is kept after the window closes: no cookies, no history, no logins.
        .incognito(true)
        .initialization_script(OVERLAY.replace("__TOKEN__", &token))
        .on_document_title_changed(move |_, title| {
            match title.strip_prefix(&prefix).and_then(|rest| rest.split(':').next()) {
                Some("send") => send_selection(&listener),
                Some("back") => {
                    if let Some(page) = listener.get_webview_window(WINDOW) {
                        let _ = page.eval("history.back()");
                    }
                }
                _ => {}
            }
        })
        .on_navigation(|url| matches!(url.scheme(), "http" | "https"))
        // A link that wants a new window opens in this one.
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "http" | "https") {
                let app = opener.clone();
                std::thread::spawn(move || {
                    if let Some(page) = app.get_webview_window(WINDOW) {
                        let _ = page.navigate(url);
                    }
                });
            }
            NewWindowResponse::Deny
        })
        // This is a place to read lyrics, not to download files or hand out the camera.
        .on_download(|_, _| false)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .build()
        .map(|_| ())
        .map_err(err)
}

/// Opens the web window on a search for `query`, or searches again in the one that is open.
#[tauri::command]
pub async fn open_web_browser(app: AppHandle, query: String) -> Result<(), String> {
    let url = search_url(&query).ok_or("Could not make the search address.")?;
    match app.get_webview_window(WINDOW) {
        Some(w) => {
            // Each step is tried even if another fails, so the window always comes to the front.
            let moved = w.navigate(url).map_err(err);
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            moved
        }
        None => build(&app, url),
    }
}

#[cfg(test)]
mod tests {
    use super::{random_token, search_url};

    #[test]
    fn the_search_address_holds_the_query() {
        let url = search_url("ஆராதனை & more").unwrap();
        assert_eq!(url.host_str(), Some("duckduckgo.com"));
        let q = url.query_pairs().find(|(k, _)| k == "q").unwrap().1.to_string();
        assert_eq!(q, "ஆராதனை & more lyrics");
    }

    #[test]
    fn each_window_gets_its_own_token() {
        assert_ne!(random_token(), random_token());
    }
}
