# Contributing

Thanks for helping improve Offline Music. Small, focused pull requests are the easiest to review.

## Run it locally

The app is plain HTML, CSS and JavaScript, with no build step and no dependencies.

```bash
python3 -m http.server 8000
```

Run that in the project folder, then open `http://localhost:8000`. Service workers only run on `localhost` or HTTPS, so opening `index.html` directly from disk does not give offline support.

To try it on your phone while developing, serve it over HTTPS (for example with GitHub Pages or Netlify), because phones treat a computer's local IP address as insecure.

## Guidelines

- Keep it local-first: no accounts, tracking, analytics, or uploading of user data.
- Keep it dependency-free unless a library clearly pays for itself.
- **Bump `VERSION` in `sw.js`** whenever you change any app file, or installed copies keep the old version.
- Treat tag data as untrusted: insert text with `esc()` and keep `meta.js` bounds-checked.
- Keep stored data compatible. If you change the shape of tracks or playlists in IndexedDB, convert old records when loading.
- Test on a real iPhone (Safari, installed to the Home Screen) and an Android phone (Chrome) when you touch playback, import, install or layout. Background audio, Lock Screen controls and file pickers behave differently from desktop browsers.

## Pull requests

- One topic per pull request, with a clear title.
- Say what changed, why, and how you tested it (device, OS, browser).
- Update the README and CHANGELOG when behaviour or limitations change.
- Never commit music files or secrets.
