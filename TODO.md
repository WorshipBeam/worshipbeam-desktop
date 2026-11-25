# WorshipBeam: feature list

`[x]` means done, `[ ]` means not done yet. Tick an item when it is finished and checked.

## Needed before a wider release
- [ ] Fonts for Telugu, Kannada, Hindi and Bengali (about 300 KB per script)
- [x] Starter songs: not needed. The bundled library is used with the owner's permission, so it stays in the installer
- [ ] Code signing (Apple and Windows) and an update check
- [x] Crash and error log (file in the app data folder, shown in Settings)

## Presenting
- [x] Slide builder (own slides on the canvas editor: announcements, welcome, sermon title). Designs can hold several slides
- [ ] Sermon notes and a scripture queue (several passages, next and previous verse)
- [x] Lyrics display options (lines per slide, long stanzas split automatically, first line only for the next slide on stage screens)
- [x] Countdown to the service start, with a looping media playlist (service timer, and sections that auto-play and repeat)
- [ ] Quick message overlay (a short notice flashed over the output)
- [ ] Stage notes (a private line for the worship leader)

## Songs and Bible
- [x] Transposing chords (per song, remembered)
- [ ] Capo setting
- [ ] Import and export songs (OpenSong, ProPresenter, plain text)
- [x] Online song catalog (search online, add to the local library)
- [x] Bible search by words (not only by reference)
- [ ] Bookmarks and favourites
- [ ] Song tags (free-form, many per song; tags field in the song editor, tag filter next to the language filter, included in import and export). Later: right-click and bulk tagging, rename and delete tags

## Run sheets and workflow
- [x] Duplicate an event
- [x] Templates (save a run sheet as a template, start a new event from one)
- [x] Print or export a run sheet (print or Save as PDF, plain text file, optional lyrics and chords)
- [ ] Undo for run-sheet changes and deleted songs
- [ ] Backup and restore (one file with songs, events, themes and media)

## Output, streaming and control
- [ ] NDI output
- [x] Remote control from a phone (optional, off by default)
- [ ] MIDI or keyboard pedal support
- [ ] Per-screen transitions

## Quality
- [ ] Accessibility pass (screen-reader labels, high-contrast themes)
- [ ] Measure startup time and memory against the budgets
- [ ] Windowed media grid for very large libraries, and a name search in the Media tab
- [ ] Frontend tests

## Decisions taken
- Windows installer stays small (it downloads WebView2 if missing).
- macOS fullscreen behaviour is left as it was.
