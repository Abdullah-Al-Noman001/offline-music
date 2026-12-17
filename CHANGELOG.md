# Changelog

## 1.1.1 - 2026-12-17

- Fixed: tapping **Update** could keep the old version running. New versions now install by themselves (right away when nothing is playing, otherwise with an **Update** button) and never pick up old files from the browser's cache.
- The app checks for a new version each time it comes back to the screen.
- **Library & Storage** (gear icon) shows the app version.

## 1.1.0 - 2026-12-17

- Cover art and song info are now read from Ogg Opus (`.opus`) and Ogg Vorbis (`.ogg`) files, including the `METADATA_BLOCK_PICTURE` and legacy `COVERART` fields used by YouTube downloaders and other tools.
- Songs imported before this update are scanned again automatically, so they get their covers without re-importing. Your own edits to titles and artists are kept.
- New **Refresh Artwork & Info** in Library & Storage (gear icon).
- Songs sorted by **Recent** show size and date added.
- Tags are read from only the start and end of each file, so large files import with less memory.

## 1.0.0 - 2026-12-16

First release of the Offline Music web app.

- Installable on iPhone/iPad (Safari, Add to Home Screen) and Android (Chrome install prompt or Add to Home screen); works in desktop browsers too.
- Import songs from the Files app / file picker or by drag and drop. Reads title, artist, album, album artist, track and disc number, year, genre and cover art from MP3 (ID3v1, ID3v2.2-2.4), M4A/AAC, FLAC and WAV, plus duration. Rejects files the device cannot play, and skips duplicates.
- Songs, artwork and playlists stored on the device in IndexedDB; a service worker keeps the app available offline.
- Library (Playlists, Artists, Albums, Songs, Recently Added), album and artist pages, search.
- Now Playing with artwork-coloured background, seek bar, shuffle, repeat all/one, sleep timer, Up Next queue, AirPlay button (Safari), swipe down to close.
- Lock Screen, Control Center and Android notification controls through the Media Session API, with artwork.
- Playlists and smart playlists (Favourite Songs, Recently Added, Recently Played, Most Played); Play Next, Add to Queue, favourites, edit info and artwork, delete.
- Restores the queue and position on launch. Light and dark mode. Android back button/gesture navigates inside the app.
