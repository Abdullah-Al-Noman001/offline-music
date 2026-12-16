# Security

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private reporting instead: open the repository's **Security** tab and choose **Report a vulnerability** (the maintainer enables it under **Settings → Code security → Private vulnerability reporting**). Include your device, OS, browser, steps to reproduce and, if a file triggers it, a description of that file.

## How the app handles your data

- **Nothing leaves the device.** There are no accounts, analytics, ads or network requests other than loading the app's own files. Songs, artwork and playlists are stored in the browser's IndexedDB on the device.
- **Imported files are untrusted.** Tags are read by a bounds-checked parser (`meta.js`) that only reads inside the file's bytes and gives up on malformed data. Audio is decoded by the browser. Files the browser cannot load are rejected at import. Files over 300 MB are refused.
- **Text from tags is escaped** before it is put into the page, so a song title cannot inject HTML or script.
- **The service worker** (`sw.js`) only answers same-origin requests: it serves the cached app and stored artwork at `art/<id>`.
- **No third-party code.** The app loads no external scripts, fonts or libraries.

## Known risks

- Anyone with access to the unlocked device or the browser profile can play or delete the imported songs. Data is not encrypted beyond what the device provides.
- Browser media decoders parse the files; bugs in them are outside this project's control. Keep the phone's OS and browser up to date.
- If the browser clears site data (for example "Clear browsing data" or low storage on a site that is not installed), imported songs are lost. Installing the app to the Home Screen and tapping **Protect My Music** in settings reduces this risk.
