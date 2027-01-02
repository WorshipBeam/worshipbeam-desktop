# Changelog

All notable changes to WorshipBeam are listed here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.0.3] - 2027-01-02

### Fixed

- On macOS 12 with an older Safari, the app opened but nothing responded, not even the tabs.
- On an older Safari, the book grid keeps its group colors.
- The screen preview in the phone remote has its size on phones before iOS 16.

## [1.0.2] - 2027-01-01

### Added

- Download songs: get a whole language of songs (Malayalam first) from the empty song list or Import, Download songs. They work offline and can be edited, and a later update keeps the songs you have changed.
- An empty song list now offers Download songs, New song, Import and Search online.
- Bible search finds well-known stories and passages by name, in English or Malayalam, such as David and Goliath or Prodigal son, and chapters where the words you typed are spread over several verses. English words typed while another Bible is open are looked up in an installed English Bible and shown in the open one.
- The Bible book list shows each book's name in the Bible's own language under the English one. It can be turned off in Settings.
- The Bible books can be shown as a list, or as a grid of short names, with a color for each group of books and the Old and New Testament under their own headings.
- Typing in the Bible search box narrows the book list to the books whose names match, and other words are searched for in the verses without pressing Enter.
- Highlight words of a Bible verse on the screen. While a verse is live, its words are listed under the Live preview: click a word or drag across several to highlight them, with a color behind them or an underline, in one of four colors, and do it again to remove the highlight. It works in the Bible tab and in events, for each version shown, and marks the same words in the transliteration. A verse shown again has its highlight again until the app is closed; Clear all removes every highlight sooner.
- Long Bible verses are shown in parts instead of in text too small to read. It is off until you turn on Split long verses in Settings, Bibles; then the Bible display settings choose how small the words may get first. In the Bible tab the next key, or the arrow buttons under the Live preview, go through the parts before the next verse; in an event each part is a slide of its own. The verse is split at the end of a sentence or clause where it can be, and every version shown is split the same way.
- Show a verse in one Bible version at a time: while a verse is live in two or three Bibles, buttons in the Live pane switch the screens between each version alone (larger text) and all of them side by side. Cmd/Ctrl+L switches too, and the choice is remembered.
- The Author and Tags fields of the song editor suggest what the library already uses.
- Tempo and time signature fields in the song editor. Ones typed into a song's key, such as "F 100 4/4", move to these fields.
- Song tags such as Hope or Funeral: type them in the song editor, filter the song list by them, and they come in with VerseView and WorshipBeam song files. Importing a file again adds its tags to songs you already have that have none.
- Select several songs and delete them together: Shift or Ctrl/Cmd+click, Shift+arrow keys, or Ctrl/Cmd+A for all songs in the list, then the Delete key or the right-click menu.
- Bible book names: the book list, history and search results show English names. A new display setting shows the book on the screen in English or in English with the Bible's own name, such as John (യോഹന്നാൻ) 3:16.
- A warning on themes and designs made with a newer version of WorshipBeam. They are shown as well as possible and cannot be changed until the app is updated. Theme and design files that use new features are refused by 1.0.1 instead of showing wrongly.
- A lyrics layer in a theme can show all the Bible versions in its box, as before, or one version per box, so each version can be placed and styled on its own.
- A QR code layer for themes and designed slides: type a web address, payment link or phone number, and choose the code color, background and margin. Useful for a giving page or a welcome form.
- Live video as a background: choose a camera or capture card in the background picker, for the default background and for events and items.
- Import a picture from a web address into the Media library, with a preview before it is added. The Import button now has a menu: files or a web address.
- Several streams, each sent as a window or as its own web address (its own port), with its own theme, background and content.
- In the theme editor, selecting a layer inside a group outlines where it is on the preview, and pointing at a layer in the Layers list outlines it too.

### Changed

- Song search lists title matches before songs that only have the words in their lyrics.
- Buttons and selections have a clearer blue. On the dark theme, blue text and icons, such as chords, are brighter and easier to read.
- Settings have a sidebar of sections and a new arrangement: the live preview and background changes are under General, and blank slides before songs and chords are under Songs. The Output section is gone, and settings that are on or off are switches.
- In the song editor, a slide's automatic transliteration is now in the transliteration box, ready to correct. Only what you type is saved; clearing the box goes back to automatic.
- Song import has tabs for all, new, repeated and rejected songs. Songs repeated within the chosen files are now told apart from songs already in the library, the preview names the copy that is kept, and a copy with transliteration is preferred.
- The video and audio players in the grid view of an event have the Repeat button again.
- The background picker chooses the kind of background (color, picture or video, live video) from a dropdown, and its rows line up.
- The Screens tab has a list of screens and a list of streams beside the settings of the chosen one, with a right-click menu and a resizable divider.
- The theme editor's properties panel follows the selection: a layer's properties when one is selected, and the settings of the whole theme (lines per slide and background) when nothing is. The "Selected layer" and "Whole theme" tabs, and the font, text style, animation and "Start from" settings of the whole theme, are gone. Each layer has its own.
- Themes open with nothing selected.
- Text alignment in the theme editor uses icon buttons (left, center, right, justify, and top, middle, bottom). The optional features sit together below the basic style settings.
- Choosing an alignment for a group applies it to everything in the group, and a layer in a group shows its group's alignment.
- The theme editor no longer offers "Same as theme" choices: a layer shows the value it follows, and changing it sets the layer's own.
- Scrolling text can also scroll up or down, repeating its lines.
- Text layers can have a background fill, rounded corners and a border, set with the Fill and Border checkboxes in the Style tab.
- In the theme editor's Style tab, optional features have a checkbox, and their settings show only while it is on: Shadow, Outline, Letter spacing, Text color (solid or gradient), Line bars and Animation for text, and Fill, Border and Shadow for boxes, shapes and pictures.
- The theme editor's preview shows each text layer's name instead of sample text, with no preview content dropdown, and sits on a checkerboard instead of the background chosen in Songs or Settings.

### Fixed

- Reset settings takes effect at once, instead of only after the app is restarted.
- The first verse or song shown in a script such as Malayalam no longer changes size when something else on the slide is drawn again.
- Malayalam transliteration of old-style chillu letters and of words such as അവൻ്റെ.
- Editing a live song, or changing lines per slide, no longer changes what is on the screen. A banner asks you to select a slide when the one on screen has changed.

## [1.0.1] - 2026-12-09

### Added

- A highlighter in the remote's audience preview, and a preview that fits a phone held upright or on its side.
- The remote's toolbar sign in the app is green while a device is connected and red when none is. Hover it for the count, and see the devices in Settings > Remote control.
- A card background switch in the grid view of slides: the slide background, or white or black cards after the first one.
- Import songs from OpenLP, OpenSong, VerseView, plain text and chord files, and WorshipBeam song files, from the Songs tab or Settings > Songs. Check each song before it is added, and choose whether songs already in your library are imported again. VerseView songs typed for old non-Unicode fonts cannot be imported.
- Export songs in Settings > Songs. Search, filter by language and select the songs to save in a WorshipBeam song file.
- An audience preview in the remote. Point with a laser or draw in five colors, and it shows on the screens and the stream. Each slide keeps its drawings while the app is open.
- Import Bibles from OSIS XML files, in addition to Zefania XML. Notes and headings are left out, and extra books such as Tobit are kept.
- Folders in the Media tab. A folder on the left holds your pictures, videos and audio, with a search for folders and one for files, a List and Grid view, and a size slider for the thumbnails. Drag files onto a folder, or use Move to folder in the right-click menu. Select all (Cmd/Ctrl+A) picks everything showing.
- Linked folders. Link a folder on your computer and its pictures, videos and audio show in the Media tab without being copied. The list follows the folder: it is looked at again when the app starts, when you open the Media tab, when you come back to the window and when you open the folder.
- The pictures of a theme or design go to a "Theme assets" folder.
- The folders and their search are in the dialogs that choose a picture, video or audio file too, and you can make or link a folder there.
- One run-sheet item can hold several pictures, videos or audio files, with a slide for each. Each picture or video has its own Fit, Fill or Stretch.
- Picture, video and audio items look like the Media tab in the List and Grid views of the Slides pane, with a small player on the cards.
- A section can play its items one after another. Turn on Auto-play in the section's settings, which are shown where its slides would be, then press Play on the section. Videos and audio play to their end; everything else, lyric slides included, stays for the time you set. At the end it stops, starts again, or starts again in a random order.
- A section can have its own theme and background, and its own background change effect.
- Display settings for one event, in a new Event settings section under the timer, and for one item (transliteration, stanza numbers, repeat marks, lines per slide, Bible version). An item that is left on "Same as the event" follows the event, which follows the defaults.
- A search box for themes and designs, and a small picture of each theme in the list and in every list of themes.

### Changed

- The Events tab's right pane has Item settings, with the item or section that is selected. The defaults are in the Songs and Bible tabs.
- The List and Grid buttons and the card size slider for slides are at the bottom of the Slides pane instead of in Settings.
- Videos no longer have an Auto play setting: a video starts when it goes live.
- A theme's Background choice "Use the event's background" is now "Use the current background".

### Removed

- Item text color in the Events tab. Text colors now come from the theme: to give one item other colors, duplicate the theme and choose the copy under Item theme. Colors set on items before are no longer used.

### Fixed

- The remote's slide list puts the tag above the words, in the section's color, and marks the later parts of a split slide.
- Choosing Original or Latin on the remote changes only that phone. It no longer changes what the output shows.
- A theme's own background covered the one chosen in the app without saying so. The Background button is now turned off then, with a yellow warning that says why.
- The small background squares in the run sheet show a theme's own background instead of the one it covers.
- A screen set to Plain color or See-through shows that, also when the theme has a background of its own.
- The background chooser shows its sample text in the color of the theme in use.
- Sections in the remote's run sheet show as headings instead of items that open.
- Typing in a list to jump to a title works with titles of more than one word.
- Picture, video and audio lists in the Media tab showed their rows squeezed.
- The Live preview stays in place while the sections of the right pane scroll.

## [1.0.0] - 2026-11-09

### Added

- A design can have several slides, each with its own background and layers. In an event, a design shows one card per slide.
- Sections in an event's run sheet. A section is a heading, with an optional color, that groups the items below it (Worship, Sermon, Offering). Sections collapse and expand, and move together with their items. They appear as headings when the run sheet is printed or exported.
- Change song in an event, to put a different song in the same place in the run sheet.
- Beta versions. In Settings > General, turn on Beta versions to get new versions before the general release. Normal releases still reach you. The version shows a build number in brackets, such as 1.0.0 (13), in Settings and in About.
- Live preview in Settings > Output replaces Preview animation. On, the small preview shows what the projector shows, including background videos, scrolling text and live video. Off, it is a still preview that uses less CPU and memory.
- A card size slider for the slide grid, in Settings > General.
- Import several theme or design files at once, or drop them on the window.
- Right-click menus in the lists, with the Menu key and Shift+F10. Rename or duplicate a theme, design or event right in its list.
- Resizable lists in the Themes and Designs tabs.
- In the song editor's Slides view, Enter on an empty line starts a new slide, and Backspace at the start of a slide joins it to the one above.

### Fixed

- The Media tab grid squeezed its pictures instead of scrolling when the library was large.
- A song with a custom slide name (such as Verse 1a) could be saved but then could not be opened in the editor again.
- The window no longer flashes the light theme at start-up when the app is set to dark.

## [0.1.6] - 2026-11-03

### Added

- Update from inside the app: when a newer version is out, Update and restart downloads it, checks it and installs it. Versions before this one still install by hand once.
- Search the web for a song that is not in your library: in the online song search, choose Search the web. A small window opens where you find the lyrics and send them to the song editor, and the window closes after sending.
- The song editor's text view has Label and Transliteration buttons for the selected lines: mark them as a Verse, Chorus, Bridge and so on, or as a transliteration.
- Scrolling text layers for themes, over your own text or the lyrics on the screen, with the direction you choose. Put one behind the lyrics and lower its opacity for a background effect.
- Gradient fill for text layers and for the bar behind each line, and an opacity setting on theme colors.
- Text transitions that bring the words in a piece at a time: word by word, words fade, words pop, words slide in, words drop, letter by letter, line by line, lines fade and lines slide in. They work with gradient text.
- A Slide down transition. Every slide transition now plays the old text out first and then the new text in, and a repeated slide (such as a chorus) animates again.
- Preview a theme's slide transition right in the theme editor.
- Video backgrounds in themes: a theme background can be a picture or a video from your media library, and the video plays in the editor.
- A lines-per-slide choice in each theme, so a theme can split long song stanzas on its own.
- Justified text for theme layers, and layer copy and paste in the theme and design editors.
- A choice of preview shape in the theme editor, from 16:9 and 4:3 to portrait and wide wall sizes, or a custom size.
- Slides of a song are grouped by stanza, with a color band for each stanza in the list and in the grid.
- Search the fonts installed on this computer in the font menus.
- The WorshipBeam logo in the tab bar.
- Import a Bible from a Zefania XML file, or a plain book, chapter and verse XML file, with Import files in the Bibles dialog or by dropping the files there. A preview lets you change the name, abbreviation and language first, and a progress popup shows the import. Books beyond the 66 are kept, and imported Bibles can be in any language the app knows.
- The Bibles dialog has Installed and Available online tabs, a search box and language filter, Download, Update and Remove buttons on each row, and Update all. Every Bible version list ends with Manage Bibles.
- Direction and alignment for each language on the Fonts page. Arabic, Persian, Hebrew and Urdu text runs right to left by default.
- A remote control for a phone or an OBS dock, turned on in Settings under Remote. It is protected by a PIN, can be opened by scanning a QR code, and shows the run sheet (with an event picker), songs and the Bible with search, plus Previous, Black and Next buttons. It can show transliteration under the text. A small Wi-Fi icon in the toolbar shows while it is on.
- Pasting a chord sheet into the song editor (chords on a line above the words, or ChordPro) moves the chords into the words, and section names such as Verse 1 and Chorus become slide labels. Chords never land in the middle of a Malayalam or Tamil letter.
- The key of a song is chosen from a menu of keys (named from the song's own key, such as G, Ab, A) instead of − and + buttons. Moved chords use flats or sharps to suit the new key.
- A screen can show the lyrics with chords, or only the chords, for the band (Screens, Shows). The projector never shows chords.
- The remote can show the chords of a song, and change its key from the phone.
- Chord size, color and weight in Settings, Output.

### Changed

- Opening an event and editing a theme is faster.
- The installed fonts are scanned when the app starts, and faster, so the font menus open quickly. The plain font is labeled Default.
- Theme layer properties show as soon as a layer is selected, and the fields that do not apply to that layer are hidden.
- Exporting a theme or a designed slide now warns you when it had to leave out a video background (videos are too large to put in the file). Whoever opens the file sees the event's background instead.
- Bible files are smaller: the unused HTML copy of each verse is removed from downloaded and imported Bibles. Bibles already downloaded are slimmed once, the first time the app starts.

### Fixed

- A word wider than its column no longer runs out of the box in side-by-side text (transliteration beside the original); it breaks instead.

## [0.1.5] - 2026-10-27

### Added

- A Designs tab for making your own slides, such as a welcome or an announcement. Place text, pictures, shapes, a clock and a timer on a canvas, the way you design a theme, and give the slide its own background. Add it to an event with Add, then Designed slide. Type {event} or {date} in a text layer to show the event's name or date. Slides can be exported and imported as .wbslide files.
- Double-click a text layer on the canvas to type its text right where it sits.
- Text, clock, timer, picture, shape and group layers can be rotated. Drag the round handle above a selected layer, hold Shift to turn in steps of 15 degrees, or type the angle.
- New text options in the theme designer: letter case (UPPERCASE or lowercase), letter spacing (which can be negative), an outline, and a bar behind each line of lyrics. Line spacing is now a number you type, from 0.5 to 4. Letter spacing leaves scripts whose letters join, such as Malayalam, Tamil and Arabic, alone unless you choose to space them too.
- A song key layer for themes, to show the key of the song on the screen.
- A color picker with a hex field next to the color swatches.
- Theme layers can be moved partly off the canvas.
- Show the slides of a song or item as a grid of small previews. Choose it in Settings, under General, Appearance. The first preview shows the background.
- An option to add a blank slide before each song in an event, under Settings, Output.
- Image and video items have Fit, Fill and Stretch buttons, and video items have an Auto play button, right in the Slides pane, with a preview of how the picture will sit on the screen.
- Drag a run sheet item up or down to rearrange it.
- A small player in the top bar shows audio or video that is playing from any tab, with Pause and Stop. Click it to go to the item that is playing.
- Audio and video items that are playing are marked in the run sheet.

### Changed

- A Bible reference with several versions shows once, with the versions after it, such as John 3:16 (KJV, ASV). The Bible version setting in the right pane turns the names off.
- The Screens tab is now Ctrl/Cmd+7, and Designs is Ctrl/Cmd+6.
- Dropdown menus and the color picker close when you click anywhere outside them, including on the canvas.

### Fixed

- The Bible versions you choose are remembered the next time you open the app.
- On Windows, opening WorshipBeam again no longer starts a second window that is out of step with the first. The window that is already open comes to the front.
- The selected item and slide in the Events tab are kept when you come back from another tab.
- Image and video items are no longer hidden when a theme has its own background.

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
