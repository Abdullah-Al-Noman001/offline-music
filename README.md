# Offline Music

**Your own music on your phone, with no internet, no account and no subscription.**

Offline Music is a music player web app that installs on **iPhone, iPad and Android** like a normal app. You import songs you already have, they are stored on the phone, and you play them offline with Lock Screen controls. Nothing is uploaded anywhere.

No App Store, no Play Store, no sideloading, and it never expires.

<p align="center">
  <img src="docs/screenshots/library.png" width="200" alt="Library screen with Playlists, Artists, Albums and Songs, and Recently Added album covers">
  <img src="docs/screenshots/album.png" width="200" alt="Album page with large cover, Play and Shuffle buttons and a numbered track list">
  <img src="docs/screenshots/now-playing.png" width="200" alt="Full-screen Now Playing with artwork, seek bar and playback controls">
  <img src="docs/screenshots/songs-dark.png" width="200" alt="Songs list in dark mode with the current song highlighted">
</p>
<p align="center"><sub>Songs and covers in the screenshots are generated test files.</sub></p>

## Contents

- [Features](#features)
- [1. Put it online](#1-put-it-online)
- [2. Install it on your phone](#2-install-it-on-your-phone)
- [3. Add your music](#3-add-your-music)
- [Supported formats](#supported-formats)
- [Updating the app](#updating-the-app)
- [Project files](#project-files)
- [Run it locally](#run-it-locally)
- [Testing status](#testing-status)
- [Limitations](#limitations)
- [Privacy and security](#privacy-and-security)
- [License](#license)

## Features

- **Import** songs from the Files app, Google Drive, iCloud Drive, Downloads or a USB drive (or drag and drop on a computer).
- **Reads song info and cover art** from the files: title, artist, album, track number, year, genre and embedded artwork.
- **Library** with Playlists, Artists, Albums, Songs and Recently Added; album and artist pages; **search** across everything.
- **Now Playing** screen with big artwork, a background coloured from the cover, seek bar, shuffle, repeat (all or one), **sleep timer**, **Up Next** queue and swipe down to close.
- **Lock Screen and notification controls**: title, artist, artwork, play/pause, previous/next and seeking, on iPhone (Lock Screen and Control Center) and Android (media notification).
- **Playlists** plus smart playlists: Favourite Songs, Recently Added, Recently Played, Most Played.
- Play Next, Add to Queue, favourites, **edit song info and artwork**, delete, duplicate detection and a storage overview with **Refresh Artwork & Info** (re-reads covers and tags from songs already in the library).
- **Recent** sort in Songs shows each song's size and the date it was added.
- **Works fully offline** after the first visit, and remembers what you were playing.
- Light and dark mode, Android back button support, AirPlay button on Apple devices.

## 1. Put it online

A phone can only install a web app from an `https://` address, so the app needs to be hosted once. Both options below are free.

### Option A: GitHub Pages

1. Upload this folder to a new **public** GitHub repository. With **GitHub Desktop**: *File → Add local repository* → choose this folder → *create a repository* → **Publish repository**, and untick *Keep this code private*. GitHub Pages on private repositories needs a paid plan.
2. On github.com, open the repository's **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**, choose your branch (**main** or **master**) and **/ (root)**, and click **Save**.
4. Wait about a minute and refresh the page. Your app's address appears at the top: `https://YOUR-USERNAME.github.io/REPOSITORY-NAME/`.

<details>
<summary>Uploading with the command line instead</summary>

Create an empty repository on github.com first (no README, licence or .gitignore), then run these in this folder:

```bash
git init
```

```bash
git add .
```

```bash
git commit -m "Offline Music web app"
```

```bash
git branch -M main
```

```bash
git remote add origin https://github.com/YOUR-USERNAME/offline-music.git
```

```bash
git push -u origin main
```

</details>

### Option B: Netlify Drop

1. Go to [app.netlify.com/drop](https://app.netlify.com/drop) and create a free account.
2. Drag **this whole folder** onto the page.
3. You get an address like `https://your-name.netlify.app`. You can rename it under *Site configuration → Change site name*.

## 2. Install it on your phone

**iPhone / iPad**

1. Open your app's address in **Safari**.
2. Tap the **Share** button.
3. Tap **Add to Home Screen**, then **Add**.

**Android**

1. Open your app's address in **Chrome**.
2. Tap **Install** on the banner in the app, or open Chrome's **⋮** menu and tap **Install app** (or **Add to Home screen**).
3. Confirm with **Install**.

Then open **Offline Music** from your Home Screen. Always use the installed app: the browser tab and the installed app keep separate libraries.

## 3. Add your music

1. Get your songs onto the phone first. On iPhone, use AirDrop, the Files app or iCloud Drive. On Android, use a USB cable, the Downloads folder or Google Drive.
2. In Offline Music, tap **+** and select one or more songs.
3. They're copied into the app. From then on they play with no internet, even if you delete the originals.

Tap the **gear** icon to see how much space your music uses, and tap **Protect My Music** so the phone doesn't clear it when storage runs low.

## Supported formats

| Format | iPhone / iPad | Android |
| --- | --- | --- |
| MP3 | Yes | Yes |
| M4A / AAC (including iTunes Store purchases) | Yes | Yes |
| FLAC | Yes | Yes |
| WAV | Yes | Yes |
| AIFF | Yes | No |
| OGG / Opus | Only on recent iOS versions | Yes |

Song info and cover art are read from MP3, M4A, FLAC, OGG/Opus (including `.opus` files saved from YouTube and WhatsApp) and WAV files. Songs with no embedded info get their title and artist from the file name ("Artist - Title.opus"). Files the phone can't play are skipped during import with a message. Purchased or streamed songs protected by DRM (for example Apple Music or Spotify downloads) cannot be played by any web app.

## Updating the app

After you change any file, edit `sw.js` and increase the number in `const VERSION = 'om-v4';` (for example to `'om-v5'`), and the version in `APP_VERSION` in `app.js`, then upload or push again. Installed copies download the update by themselves the next time they open and switch to it (if music is playing, they show an **Update** button instead). The version number is shown under the gear icon. Your music and playlists are kept.

## Project files

| File | Purpose |
| --- | --- |
| `index.html` | Page structure, icons, Home Screen and install settings |
| `app.css` | Design, light and dark themes |
| `app.js` | Library, importing, player, Lock Screen controls, all screens |
| `meta.js` | Reads song info, cover art and length from audio files |
| `sw.js` | Service worker: offline support and cover art for the Lock Screen |
| `manifest.webmanifest` | App name, icons and install settings |
| `icons/` | App icons |
| `docs/screenshots/` | Images for this README (also shown in Android's install dialog) |
| `.nojekyll` | Tells GitHub Pages to serve the files as they are |

There is no build step and there are no dependencies. Every file is served exactly as it is.

## Run it locally

```bash
python3 -m http.server 8000
```

Run that in this folder, then open `http://localhost:8000` in a browser. Offline support only works on `localhost` or `https://` addresses, not when opening `index.html` directly from disk.

## Testing status

These were tested in Chromium (the engine behind Chrome on Android), at phone size, including Android device emulation:
- importing and reading tags (MP3 ID3v2.3/2.4, FLAC, M4A, WAV), and rejecting broken or non-audio files and duplicates
- playback, auto-advance, next and previous, shuffle, repeat, seeking and the sleep timer
- favourites, playlists, search, edit info and delete
- Lock Screen metadata and artwork, the Android back button and the install prompt
- offline reload and offline playback, in light and dark mode

**Not yet tested on real phones.** Background playback with the screen locked, the Lock Screen artwork and the file pickers depend on the device. Please [open an issue](../../issues) if something doesn't work on yours, with the device and OS version.

## Limitations

- The phone's operating system decides how long a web app may keep playing in the background. Recent iOS (16.4+) and Android versions keep playing with the screen locked, but older versions may pause.
- Removing the app from the Home Screen deletes the songs imported into it.
- Storage is limited by the phone's free space and the browser's limits for websites.
- No gapless playback, lyrics, equalizer or syncing between devices.

## Privacy and security

Everything stays on your device: no accounts, tracking, analytics or uploads, and no third-party code. See [SECURITY.md](SECURITY.md) for details and for how to report a problem privately.

## Contributing

Suggestions and fixes are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
