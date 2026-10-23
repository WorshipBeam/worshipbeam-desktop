# Changelog

All notable changes to WorshipBeam are listed here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- The Bible versions you choose are remembered the next time you open the app.

## [0.1.4] - 2026-10-22

### Added

- Search online in the Songs tab finds a song in the WorshipBeam catalog and adds a copy to your library. The copy works offline and can be edited like any other song.
- Each event has a Notes box under its run sheet, for things you need to remember. Only you see it; it never goes on a screen. It is saved as you type, copied when you duplicate the event, and included when you export the run sheet as text.
- Each screen can have a label of your own, such as Audience, Choir or Lobby. It shows on the Screens tab, on the Send to buttons and in the Live preview.
- The Live preview can mirror any screen that is switched on, with that screen's own theme and background. A screen that is set to keep what it shows previews what it is really showing.
- Select several files in the Media tab with Shift or Ctrl/Cmd+click and delete them together.
- A progress popup while media is being imported.
- A New button in the Songs tab.

### Changed

- Every error now shows in a popup instead of a small line that is easy to miss.
- Importing a picture or video that is already in the library no longer adds a copy. Importing a theme that is already in your list is refused, and its pictures are reused instead of added again.
- Resizing the left panes no longer changes the width of the Live pane. The slides pane takes up the difference, and the Live pane's width has its own splitter. Its saved width starts again at the default.
- Importing and exporting songs is removed from Settings while it is being reworked.

### Fixed

- The pictures of an imported theme now show right away.

## [0.1.3] - 2026-10-20

### Added

- Songs can be found by typing them in English letters, as well as in their own script.
- A one-time song library update. The first time you open this version, WorshipBeam offers a corrected song library. It replaces your library, so songs you added or changed are removed, and songs you added stay in your events as text slides.

### Changed

- The song library has tidier titles, and the Chorus, Pre-Chorus, Bridge and Verse labels in the lyrics are now real tags, so slides show them as tags.
- The layers list in the theme designer lines up its icons, including groups.

### Fixed

- Opening Settings with the keyboard shortcut no longer shows a blank page.

## [0.1.2] - 2026-10-19

### Added

- Transliteration can be set separately for songs and for the Bible. An existing choice is kept for the Bible too.
- The Live pane in the control window now plays the slide transition. Turn it off in Settings, under Output, if the computer is slow.

### Changed

- The Settings pages have clearer section titles and more room between settings.

### Fixed

- Print or save as PDF now opens the print dialog on macOS.
- When a slide changes, only the text animates. The box behind it stays still.

## [0.1.1] - 2026-10-16

### Added

- Show the stream through a web address, so OBS or a browser can pick it up.
- Add a live camera or capture card to a service as an item.
- A history of the Bible verses you have shown.
- Send slides to chosen screens only.
- Select several layers at once in the theme designer: Shift or Ctrl/Cmd-click, or drag a box around them, then move, duplicate or delete them together.
- Select several themes in the list and delete them in one go.
- Double-click a `.wbtheme` file to add the theme. Theme and song files now show as WorshipBeam files.

### Changed

- Themes have a Save button, so changes go live when you choose.
- Bible downloads wait in line.
- Songs can be exported and imported in Settings.
- A Blank button hides just the text and keeps the background.
- The media library opens as a grid, with a smaller preview beside it.

### Fixed

- The media preview now shows the image you select.
- Closing the main window now closes the whole app.

## [0.1.0] - 2026-10-15

First public beta.

- Songs and Bible verses on a projector or stream, with support for Indian languages.
- Events and run sheets, themes, and a separate output window for any screen.
