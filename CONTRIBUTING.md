# Contributing to WorshipBeam

Thank you for helping. WorshipBeam is used in church services, often on modest computers next to OBS or Zoom, and often in Indian languages. Every change has to keep the app fast, light, fully offline, and correct in every script.

This guide explains how to set up the project, the rules the code follows, and how to send a change. Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md). Please read it before you open a pull request: a change that breaks one of the rules below will be asked to change.

## Ways to help

- **Report a bug.** Open an issue with what you did, what you expected, what happened, your operating system, and the WorshipBeam version (Settings shows it, with the build number in brackets). Attach the log if you can: Settings has Copy log and Open log folder buttons.
- **Check your language.** If a song or verse in your script looks wrong (broken conjuncts, wrong glyphs, lines cut badly), open an issue with the text and a screenshot. Help with Telugu, Kannada, Hindi, Bengali and other scripts is especially welcome.
- **Ask a question.** Use [Discussions](https://github.com/WorshipBeam/worshipbeam-desktop/discussions) for questions about using or building WorshipBeam, and to talk through an idea.
- **Suggest a feature.** Open an issue first and describe the problem it solves in a service. Large features are easier to agree on before any code is written.
- **Fix something.** Small bug fixes are a good start. Before you begin, say in the issue that you are working on it, so work is not done twice.

Security problems are the exception: do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Setting up

You need the stable [Rust](https://www.rust-lang.org/tools/install) toolchain and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. Then:

```sh
git clone https://github.com/WorshipBeam/worshipbeam-desktop.git
cd worshipbeam-desktop/src-tauri
cargo run
```

There is no npm install and no frontend build. The files in `src/` are loaded as they are, so after you change one, reload the window or restart the app.

You do not need an Apple account or any signing keys. Development builds are not signed; only the official release builds are, by the maintainers. (`tools/env.signing.example` and `tools/build-mac.sh` are only for those release builds.)

A development build uses the same data folder as the installed app (see the README). If you have a real library in it, back it up before you try something that changes data.

## The tech stack

These are fixed. Please do not propose replacing them.

- **Shell:** Tauri 2 (a Rust backend and the system webview).
- **Frontend:** vanilla JavaScript as native ES modules, HTML, and hand-written CSS.
- **Storage:** SQLite through `rusqlite`, with FTS5 for search.
- **Fonts:** the interface uses bundled WOFF2 fonts: Inter for Latin, and Noto Sans for Malayalam and Tamil. Other scripts use the system's fonts until they are bundled, and users can choose any installed font for themes and slides.

## Rules for the code

### Frontend

- No JavaScript framework or UI library (React, Vue, Svelte, Solid, Angular, Alpine, jQuery, Lit and so on).
- No CSS framework or component kit (Bootstrap, Tailwind, Material and so on). Write CSS with the custom properties (design tokens) in `src/css/tokens.css`.
- No bundler, transpiler or npm build step. Use native ES modules and `window.__TAURI__`.
- No new npm dependencies. If you think one is truly needed, ask in an issue first and explain why the platform cannot do it.
- No browser dialogs: no `alert()`, `confirm()` or `prompt()`. Use the app's modal component.
- Every form control (`button`, `input`, `select`, `textarea`, checkboxes, scrollbars) is fully restyled with `appearance: none`, so it looks the same on every operating system. Keep the semantic element for accessibility.
- Nothing the app needs loads from the network or a CDN: no fonts, scripts, icons or analytics. The app must work fully offline. Online features (the song catalog, Bible downloads, web search, update checks) run only when the user asks for them or leaves them switched on, and the app keeps working without them.
- No system font stacks (`system-ui`, `-apple-system`, `Segoe UI`, `Arial`) as the main font.
- Never put song, Bible or other user text in `innerHTML`. Use `textContent` or DOM APIs.
- No polling with `setInterval` or `setTimeout` loops. React to events. A one-off `setTimeout` is fine for a debounce or a delay, and a clock or timer on screen ticks once a second only while it is shown.
- Large lists (the Bible has about 31,000 verses; song libraries can be large) are virtualized. Never render a whole long list into the DOM.

### Rust backend

- Do not block the main thread with I/O or heavy work. Use async commands or worker threads.
- Business logic belongs in Rust: search, import, parsing and database access. The frontend stays thin.
- Give each window only the permissions it needs (`src-tauri/capabilities/`), and keep the content security policy strict. Every new command must be added to the list in `src-tauri/build.rs`; a test checks that the lists agree.
- Prefer the standard library or a small crate to a heavy one. Watch the size of the app.
- Keep `#[tauri::command]` functions thin, with the logic in its own module (`songs`, `bible`, `events`, `song_import` and so on).

### It must feel like a desktop app, not a website

- UI text (lists, buttons, labels, toolbars) cannot be selected: `user-select: none`. Only text fields and editors allow selection.
- No browser right-click menu. Use the app's own context menu where one is useful; text fields may keep the default menu for copy and paste.
- No page scrolling, overscroll bounce, pinch zoom or Ctrl+scroll zoom. Only the panes meant to scroll do.
- No drag ghost images on UI elements, and no navigation from files dropped on the window (handle drops explicitly).
- Links never navigate the webview. A link that has to open outside the app goes through a Rust command that checks it first.
- Most controls use the normal arrow cursor. The hand cursor is only for real links.
- Never remove focus outlines. Style `:focus-visible` to match the design instead.

## Look and feel

Every interactive element needs all of these states, in the same change that adds it:

- default
- hover (a subtle background change)
- active or pressed
- selected (a clear, lasting highlight)
- focused (a `:focus-visible` ring, for keyboard focus only)
- disabled (dimmed, with no hover)

In lists, a selected row looks different when its list has focus (strong accent) and when it does not (muted gray), as in Finder, Explorer or VS Code.

The layout fills the window with fixed panes and splitters, not a page that flows. Sizes are compact, at desktop scale. Light and dark themes both come from CSS custom properties, so check both.

Transitions are short (100 to 150 ms) and subtle, and animate only `opacity` and `transform`. Avoid `backdrop-filter`, blur and large shadows in parts of the screen that update often.

## Keyboard and focus

Keyboard support is a main feature, not an extra.

- Each list is one tab stop, like a native list box (`role="listbox"` and `role="option"`, with a roving `tabindex` or `aria-activedescendant`).
- Clicking a row selects it and moves focus to its list, so the arrow keys work right away.
- Up and Down move by one row, Home and End go to the first and last row, Page Up and Page Down move by a page, and Enter opens or sends the row. Typing jumps to a matching row, and this must work in Indic scripts.
- The selected row stays scrolled into view.
- App-wide shortcuts live in one place, `src/js/shortcuts.js`, as actions mapped to keys. Do not add `keydown` listeners on the document for them in components. A component handles only the keys of its own element, such as the arrows in a list or Enter in an editor.
- Modifier shortcuts use Cmd on macOS and Ctrl on Windows. Never hard-code one of them.
- Shortcuts do not fire while someone is typing in a field, unless they are meant to work everywhere (Cmd/Ctrl combinations).
- Escape closes a dialog or menu, then clears a search, then returns focus to the previous pane, in that order.
- A dialog moves focus into itself and keeps Tab inside; closing it puts focus back where it was. Focus is never left on an element that was removed.

## Text and languages

Correct Indic text is the most important quality of the app.

- Bundled fonts are WOFF2 files, declared in `src/css/fonts.css` with `@font-face` and a `unicode-range` per script, in regular, medium and bold. `font-synthesis: none` is set, so never depend on fake bold or italic.
- Only Latin, Malayalam and Tamil are bundled so far; other scripts fall back to the system's fonts. To support a script properly, bundle its Noto Sans font in the same three weights with a `unicode-range`, add it to `--font-ui` in `src/css/tokens.css`, and include its license.
- Always set `lang` on elements that hold song or Bible text (`lang="ml"`, `lang="ta"` and so on), so the right glyph forms and line breaks are used.
- Never use `letter-spacing` on Indic text; it breaks conjuncts.
- Never use `text-transform: uppercase` or `lowercase` on text that is not Latin.
- Never cut, slice or reverse text by UTF-16 index or code point. Use `Intl.Segmenter` with grapheme granularity, so conjuncts and combining marks stay whole.
- Give Indic text generous `line-height`: Malayalam, Tamil, Telugu and Kannada need more height than Latin.
- Text is normalized to Unicode NFC in Rust before it is saved and before it is searched.
- Test every change that touches text with **Malayalam and Tamil** at least. They are the hardest scripts.

All UI text, messages, comments and test names use American English (color, center, gray, canceled, labeled).

## Performance

- Memory use when idle should stay as low as possible. Treat any increase as a bug, and mention it in your pull request if a change adds memory.
- Start-up should feel instant, under about one second on an average computer.
- The output window shows only the content. Keep extra code out of it.
- Load or cache the next slide or verse, never a whole library.
- Remove event listeners when a component is torn down, and use event delegation in lists.
- Keep large pictures and videos out of the DOM. Use small versions, and release media when it is hidden.

## Code style

- Components are plain ES modules that export a `create...()` function, which returns a DOM element and a small API. Keep them small, with one job each.
- State uses the small store in `src/js/store.js`. Do not add a state library.
- Prefer small, readable code without dependencies to clever code.
- Keep Windows and macOS in mind in every change: modifier keys, fonts, window behavior and file paths.

## Tests

Before you send a change, run:

```sh
cd src-tauri
cargo test
cargo clippy --all-targets -- -D warnings
```

and check that every script still parses:

```sh
for f in src/js/*.js src/js/components/*.js; do node --check "$f"; done
```

Add Rust tests for new logic, especially search, import and parsing. Search changes need tests with Indic text.

Then run the app and try your change by hand:

- with the keyboard only (list navigation, Enter, Escape and shortcuts)
- in the light and dark themes, checking the hover, selected and focus states
- with Malayalam and Tamil text
- with your network turned off

## Sending a change

1. Fork the repository and make a branch from `main`.
2. Keep each pull request to one change. Small pull requests are reviewed faster.
3. Write commit messages as one line of at most 72 characters, in the imperative mood: "Add a Tamil keyboard shortcut list", not "Added…" or "Adds…". Add a short body only if the change is not obvious.
4. If the change is something users will notice, add a line under `## [Unreleased]` in `CHANGELOG.md`, in plain words.
5. Open the pull request with what it changes, why, and how you tested it. Add screenshots for visual changes, and mention the operating systems you tried.

Before you ask for a review, check that:

- it works with the keyboard alone
- the hover, selected and focus states look right
- Malayalam and Tamil text renders correctly
- it makes no network requests, loads nothing from a CDN, and uses no browser dialogs
- it adds no new dependencies (unless agreed in an issue)
- it does not use noticeably more memory or CPU

The checks (tests and clippy on Windows and macOS, and a script check) run on every pull request. For your first pull request, a maintainer has to approve them before they start, so please run the tests yourself first.

## License

WorshipBeam is licensed under the [GNU General Public License, version 3](LICENSE). By sending a contribution, you agree that it is licensed under the same terms.
