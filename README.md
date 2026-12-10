<p align="center"><img src="src-tauri/icons/icon.png" alt="WorshipBeam logo" width="128" height="128"></p>

<h1 align="center">WorshipBeam</h1>

WorshipBeam is a free, lightweight presentation app for churches. It shows song lyrics, Bible verses, pictures, videos and your own slides on a projector, a TV or a live stream.

It is made for Indian languages first (Malayalam, Tamil, Telugu, Kannada, Hindi, Bengali and more), and works with any other language too. It runs well next to OBS or Zoom on modest computers. Once your songs and Bibles are in, it works fully offline: it goes online only for the features that need it (the online song search, Bible downloads, web search and the daily update check, which can be turned off), and it sends no analytics.

<p align="center"><img src="docs/screenshots/events.webp" alt="WorshipBeam: the run sheet of a Sunday service with the live preview" width="900"></p>

Download it from [worshipbeam.com](https://worshipbeam.com). WorshipBeam runs on macOS and Windows. It may build on Linux, but Linux is not tested or released yet.

## Features

- **Songs:** a song library with fast search in every script, a song editor with stanza labels, transliteration shown beside the original, and chords. Paste a chord sheet or ChordPro and the chords move into the words; change the key of a song while it is on screen.
- **Bible:** several versions side by side, quick references (John 3:16), cross references, and Bibles to download or import from Zefania and OSIS XML files.
- **Events:** a run sheet for each service with sections, notes, a timer, and settings for each item.
- **Themes and designs:** design how lyrics and verses look, with text, picture, video, clock and timer layers, transitions and backgrounds. Make your own slides for welcomes and announcements.
- **Media:** pictures, videos and audio in folders, including folders linked from your computer.
- **Screens:** send the output to several screens at once, each with its own theme, and show chords to the band on a separate screen.
- **Streaming:** a browser source for OBS, and a see-through or plain-color mode for overlays.
- **Remote control:** run the service from a phone or an OBS dock, protected by a PIN. Point with a laser or draw on the screen from the phone.
- **Import:** songs from OpenLP, OpenSong, VerseView, plain text, chord files and WorshipBeam song files.
- **Keyboard first:** everything common works without a mouse.
- **Updates:** signed updates from inside the app.

## Building from source

You need:

- [Rust](https://www.rust-lang.org/tools/install), the stable toolchain.
- The system packages Tauri needs on your platform, as listed in the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/):
  - **macOS:** the Xcode Command Line Tools (`xcode-select --install`).
  - **Windows:** the Microsoft C++ Build Tools and WebView2 (WebView2 is already part of Windows 10 and 11).

Then build and run the app:

```sh
git clone https://github.com/WorshipBeam/worshipbeam-desktop.git
cd worshipbeam-desktop/src-tauri
cargo run
```

The frontend is plain HTML, CSS and JavaScript in `src/`, loaded directly as ES modules. There is no npm install, bundler or build step. After you change a file in `src/`, reload the window or restart the app.

A development build does not need any signing keys. Signing is only used for official releases.

Run the tests and the lints:

```sh
cd src-tauri
cargo test
cargo clippy --all-targets -- -D warnings
```

### Where your data is kept

The app keeps your songs, events, Bibles, media and logs in its data folder:

- **macOS:** `~/Library/Application Support/com.worshipbeam.presenter`
- **Windows:** `%APPDATA%\com.worshipbeam.presenter`

A development build uses the same folder as the installed app, so it works on your real library. Back the folder up first if you are trying something risky.

A new install starts with no songs and no Bibles. Download Bibles in Manage Bibles, or import them from files. Add songs yourself, import them, or find them with the online song search.

## Project layout

```
src/                 The frontend: plain HTML, CSS and JavaScript modules
  index.html         The control window
  output.html        The projector and stream output (kept minimal)
  remote.html        The phone remote
  css/               Design tokens, base styles and components
  js/                App modules; js/components/ holds reusable UI parts
  fonts/             Bundled WOFF2 fonts (Inter for Latin, Noto Sans Malayalam and Tamil)
src-tauri/           The Rust backend (Tauri 2)
  src/               Commands and modules: songs, bible, events, themes, media, import, search…
  capabilities/      The minimal permissions each window gets
  tauri.conf.json    App and bundle settings, including the content security policy
data/                Data that ships with the app (Bible cross references)
tools/               Maintainer scripts
```

## Contributing

Contributions are welcome, especially help with Indian languages and scripts. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start: it explains the rules the app follows and how to send a change.

To report a security problem, follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## License

WorshipBeam is licensed under the [GNU General Public License, version 3](LICENSE).

Copyright (C) 2026 WorshipBeam

The "WorshipBeam" name and logo are not covered by the license.

### Third-party parts

- [Lucide](https://lucide.dev) icons, ISC License (`src/js/vendor/lucide/LICENSE`)
- [TransliterationKit](https://github.com/kevinissac/TransliterationKit), MIT License (`src/js/vendor/transliterationkit/LICENSE`)
- [Inter](https://rsms.me/inter/), [Noto Sans Malayalam](https://github.com/notofonts/malayalam) and [Noto Sans Tamil](https://github.com/notofonts/tamil) fonts, SIL Open Font License 1.1 (`src/fonts/OFL-*.txt`)
- Bible cross references: copyright [OpenBible.info](https://www.openbible.info/labs/cross-references/), Creative Commons Attribution License, customized for WorshipBeam
- [Tauri](https://tauri.app) and the Rust crates listed in `src-tauri/Cargo.toml`, under their own licenses
