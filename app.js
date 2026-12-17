// Offline Music for the web: an installable, offline music player.
// Songs are stored in IndexedDB on the device; the service worker caches the app itself.
(() => {
  'use strict';

  // ---------------------------------------------------------------- helpers
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (n, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const MAX_BYTES = 300 * 1024 * 1024;
  const UNKNOWN_ARTIST = 'Unknown Artist';
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const sortKey = (s) => String(s || '').replace(/^the\s+/i, '');
  const byText = (f) => (a, b) => collator.compare(sortKey(f(a)), sortKey(f(b)));
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmt = (sec) => {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    sec = Math.floor(sec);
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  };
  const minutes = (sec) => {
    const m = sec > 0 ? Math.max(1, Math.round(sec / 60)) : 0;
    return m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} minute${m === 1 ? '' : 's'}`;
  };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const shortDate = (ms) => {
    if (!ms) return '';
    const d = new Date(ms), now = new Date();
    const o = d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' };
    try { return d.toLocaleDateString(undefined, o); } catch (e) { return d.toDateString(); }
  };
  const bytes = (n) => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e8 ? Math.round(n / 1e6) + ' MB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
  function hash(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  const store = {
    get(k, d) { try { const v = localStorage.getItem('om.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('om.' + k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } },
  };
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const isAndroid = /Android/i.test(navigator.userAgent);
  const framed = (() => { try { return window.top !== window; } catch (e) { return true; } })();
  let installEvent = null; // Chrome/Edge/Samsung Internet on Android offer a native install prompt
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; if (typeof render === 'function') render(true); });
  addEventListener('appinstalled', () => { installEvent = null; prefs.hideInstall = true; savePrefs(); render(true); toast('Installed. Open Offline Music from your Home Screen.', { ms: 4000 }); });

  // ---------------------------------------------------------------- database
  // Stores: tracks (metadata), audio (Blob), art (Blob), playlists. Falls back to memory if IndexedDB is unavailable.
  const DB = (() => {
    const STORES = ['tracks', 'audio', 'art', 'playlists'];
    const mem = Object.fromEntries(STORES.map((s) => [s, new Map()]));
    let db = null;
    const ready = new Promise((resolve) => {
      try {
        const r = indexedDB.open('offline-music', 1);
        r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
        r.onsuccess = () => { db = r.result; db.onversionchange = () => db.close(); resolve(); };
        r.onerror = () => resolve();
        r.onblocked = () => resolve();
      } catch (e) { resolve(); }
    });
    function run(name, mode, idb, memFn) {
      return ready.then(() => {
        if (!db) return memFn(mem[name]);
        return new Promise((resolve, reject) => {
          const tx = db.transaction(name, mode);
          const req = idb(tx.objectStore(name));
          tx.oncomplete = () => resolve(req ? req.result : undefined);
          tx.onerror = tx.onabort = () => reject(tx.error || new Error('Storage error'));
        });
      });
    }
    return {
      ready,
      get durable() { return !!db; },
      get: (s, k) => run(s, 'readonly', (st) => st.get(k), (m) => m.get(k)),
      put: (s, k, v) => run(s, 'readwrite', (st) => st.put(v, k), (m) => { m.set(k, v); }),
      del: (s, k) => run(s, 'readwrite', (st) => st.delete(k), (m) => { m.delete(k); }),
      all: (s) => run(s, 'readonly', (st) => st.getAll(), (m) => [...m.values()]),
      keys: (s) => run(s, 'readonly', (st) => st.getAllKeys(), (m) => [...m.keys()]),
      clear: (s) => run(s, 'readwrite', (st) => st.clear(), (m) => { m.clear(); }),
    };
  })();
  // Older Safari versions cannot store Blobs in IndexedDB; store the bytes instead.
  async function putBlob(storeName, key, blob) {
    try { await DB.put(storeName, key, blob); }
    catch (e) { await DB.put(storeName, key, { buf: await blob.arrayBuffer(), type: blob.type }); }
  }
  const asBlob = (v) => (v instanceof Blob ? v : v && v.buf ? new Blob([v.buf], { type: v.type || '' }) : null);

  // ---------------------------------------------------------------- state
  const S = {
    tracks: new Map(),
    playlists: [],
    tab: 'library',
    stacks: { library: [{ v: 'home' }], playlists: [{ v: 'playlists' }], search: [{ v: 'search' }] },
    lists: {},
    q: '',
    ver: 0,
  };
  const prefs = Object.assign({ sort: 'title', hideInstall: false }, store.get('prefs', {}));
  const savePrefs = () => store.set('prefs', prefs);
  let cache = { ver: -1 };
  const changed = () => { S.ver++; };

  function derived() {
    if (cache.ver === S.ver) return cache;
    const tracks = [...S.tracks.values()];
    const albums = new Map();
    for (const t of tracks) {
      const key = albumKey(t);
      let a = albums.get(key);
      if (!a) {
        a = { key, title: t.album || t.title, artist: t.albumArtist || t.artist || UNKNOWN_ARTIST, single: !t.album, ids: [], artId: '', year: '', genre: '', added: 0, color: '' };
        albums.set(key, a);
      }
      a.ids.push(t.id);
      if (!a.artId && t.artId) { a.artId = t.artId; a.color = t.color; }
      a.year = a.year || t.year; a.genre = a.genre || t.genre;
      a.added = Math.max(a.added, t.addedAt || 0);
    }
    for (const a of albums.values()) {
      a.ids.sort((x, y) => {
        const p = S.tracks.get(x), q = S.tracks.get(y);
        return (p.discNo || 1) - (q.discNo || 1) || (p.trackNo || 999) - (q.trackNo || 999) || collator.compare(p.title, q.title);
      });
    }
    const artists = new Map();
    for (const t of tracks) {
      for (const name of new Set([t.albumArtist || t.artist || UNKNOWN_ARTIST, t.artist || UNKNOWN_ARTIST])) {
        let ar = artists.get(name);
        if (!ar) { ar = { name, ids: [], albums: new Set(), artId: '' }; artists.set(name, ar); }
        ar.ids.push(t.id);
        if ((t.albumArtist || t.artist || UNKNOWN_ARTIST) === name) ar.albums.add(albumKey(t));
        if (!ar.artId && t.artId) ar.artId = t.artId;
      }
    }
    cache = { ver: S.ver, tracks, albums, artists };
    return cache;
  }
  function albumKey(t) { return t.album ? 'al:' + norm(t.albumArtist || t.artist) + '|' + norm(t.album) : 'tr:' + t.id; }

  // ---------------------------------------------------------------- artwork
  const artUrls = new Map();
  function artUrl(id) {
    if (!id) return Promise.resolve(null);
    if (!artUrls.has(id)) {
      artUrls.set(id, DB.get('art', id).then((v) => { const b = asBlob(v); return b ? URL.createObjectURL(b) : null; }).catch(() => null));
    }
    return artUrls.get(id);
  }
  const artIO = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { artIO.unobserve(e.target); fillArt(e.target); }
  }, { rootMargin: '400px' }) : null;
  function fillArt(el) {
    const id = el.dataset.art;
    if (!id || el.querySelector('img')) return;
    artUrl(id).then((url) => {
      if (!url || el.dataset.art !== id) return;
      const img = new Image();
      img.alt = '';
      img.decoding = 'async';
      img.onload = () => img.classList.add('ok');
      img.src = url;
      el.prepend(img);
    });
  }
  function hydrate(root) {
    for (const el of $$('.art[data-art]', root)) {
      if (!el.dataset.art) continue;
      if (artIO) artIO.observe(el); else fillArt(el);
    }
  }
  const EQ = '<span class="eq"><i></i><i></i><i></i><i></i></span>';
  const artHtml = (id, cls = '', extra = '') => `<span class="art ${cls}" data-art="${esc(id || '')}">${icon('note')}${extra}</span>`;
  function mosaicHtml(ids, cls = '') {
    const arts = [...new Set(ids.map((id) => S.tracks.get(id)?.artId).filter(Boolean))];
    if (arts.length < 4) return artHtml(arts[0], cls);
    return `<span class="art mosaic ${cls}">${arts.slice(0, 4).map((a) => artHtml(a)).join('')}</span>`;
  }

  // Decodes, downsizes (max 600px JPEG) and stores artwork. Returns { id, color } or null.
  async function saveArt(blob, id) {
    let bmp;
    try {
      bmp = await loadImage(blob);
    } catch (e) { return null; }
    const size = Math.min(600, Math.max(bmp.width, bmp.height));
    const scale = size / Math.max(bmp.width, bmp.height);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    const g = c.getContext('2d');
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    const s = document.createElement('canvas');
    s.width = s.height = 12;
    const sg = s.getContext('2d');
    sg.drawImage(c, 0, 0, 12, 12);
    let rr = 0, gg = 0, bb = 0;
    const px = sg.getImageData(0, 0, 12, 12).data;
    for (let i = 0; i < px.length; i += 4) { rr += px[i]; gg += px[i + 1]; bb += px[i + 2]; }
    const n = px.length / 4;
    const color = [rr / n, gg / n, bb / n].map(Math.round).join(',');
    if (bmp.close) bmp.close();
    await putBlob('art', id, out || blob);
    const old = artUrls.get(id);
    artUrls.delete(id);
    if (old) old.then((u) => u && URL.revokeObjectURL(u));
    return { id, color };
  }
  function loadImage(blob) {
    if (window.createImageBitmap) return createImageBitmap(blob).catch(() => loadImgEl(blob));
    return loadImgEl(blob);
  }
  function loadImgEl(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
      img.src = url;
    });
  }

  // ---------------------------------------------------------------- persistence of tracks
  const saveTrack = (t) => DB.put('tracks', t.id, t).catch(() => toast('Could not save changes. Storage may be full.'));
  const savePlaylist = (p) => DB.put('playlists', p.id, p).catch(() => toast('Could not save the playlist.'));

  async function deleteTracks(ids) {
    const set = new Set(ids);
    const usedArt = new Set();
    for (const t of S.tracks.values()) if (!set.has(t.id) && t.artId) usedArt.add(t.artId);
    const arts = new Set();
    for (const id of set) {
      const t = S.tracks.get(id);
      if (!t) continue;
      if (t.artId && !usedArt.has(t.artId)) arts.add(t.artId);
      S.tracks.delete(id);
      await DB.del('tracks', id).catch(() => {});
      await DB.del('audio', id).catch(() => {});
    }
    for (const a of arts) { await DB.del('art', a).catch(() => {}); artUrls.delete(a); }
    for (const p of S.playlists) {
      const before = p.ids.length;
      p.ids = p.ids.filter((x) => !set.has(x));
      if (p.ids.length !== before) savePlaylist(p);
    }
    Player.removeIds(set);
    changed();
  }

  // ---------------------------------------------------------------- import
  const EXT_MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', aif: 'audio/aiff', aiff: 'audio/aiff', caf: 'audio/x-caf', ogg: 'audio/ogg', opus: 'audio/ogg; codecs=opus', webm: 'audio/webm' };
  const extOf = (n) => (String(n).match(/\.([a-z0-9]+)$/i) || ['', ''])[1].toLowerCase();

  // Loads the file's metadata in a hidden player. strict: a timeout counts as "cannot play".
  function probe(blob, hint, strict) {
    return new Promise((resolve, reject) => {
      const a = document.createElement('audio');
      const url = URL.createObjectURL(blob);
      let done = false;
      const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); a.removeAttribute('src'); a.load(); URL.revokeObjectURL(url); fn(v); };
      // Some browsers only load media after a tap, so a timeout is not proof the file is broken.
      const timer = setTimeout(() => (strict ? finish(reject, new Error('unsupported')) : finish(resolve, hint || 0)), strict ? 6000 : 2500);
      a.preload = 'metadata';
      a.muted = true;
      a.onloadedmetadata = () => finish(resolve, Number.isFinite(a.duration) && a.duration > 0 ? a.duration : hint || 0);
      a.onerror = () => finish(reject, new Error('unsupported'));
      a.src = url;
    });
  }

  let importing = false;
  async function importFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    if (importing) { toast('Already importing. Please wait.'); return; }
    importing = true;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    const r = { added: 0, dup: 0, bad: 0, big: 0, full: 0 };
    const known = new Set([...S.tracks.values()].map((t) => t.fileName + '|' + t.size));
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        toast(`Importing ${i + 1} of ${files.length}`, { progress: i / files.length, sticky: true, sub: f.name });
        // Trust the file extension first: Android and Windows often report odd or empty MIME types.
        const type = EXT_MIME[extOf(f.name)] || (f.type && f.type !== 'application/octet-stream' ? f.type : '');
        if (!type.startsWith('audio/') && !(type === 'video/mp4' || type === 'video/webm')) { r.bad++; continue; }
        if (f.size > MAX_BYTES) { r.big++; continue; }
        if (known.has(f.name + '|' + f.size)) { r.dup++; continue; }
        try {
          await importOne(f, type);
          known.add(f.name + '|' + f.size);
          r.added++;
        } catch (e) {
          if (e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message))) { r.full++; break; }
          r.bad++;
        }
      }
    } finally {
      importing = false;
      changed();
      render();
    }
    const skipped = [r.dup && `${r.dup} already in library`, r.bad && `${r.bad} not playable`, r.big && `${r.big} too large`, r.full && 'storage is full'].filter(Boolean);
    toast(r.added ? `Added ${plural(r.added, 'song')}` + (skipped.length ? ` · ${skipped.join(', ')}` : '') : skipped.length ? `Nothing added: ${skipped.join(', ')}` : 'Nothing added', { ms: 4200 });
  }

  // Bump when the tag reader learns new formats, so songs imported earlier are read again.
  const META_V = 2;
  const APP_VERSION = '1.2.0';
  // Title and artist from a file name such as "Artist - Title.mp3".
  function nameGuess(fileName) {
    const base = String(fileName || '').replace(/\.[^.]+$/, '');
    const parts = base.split(' - ');
    if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
    return { artist: '', title: base.replace(/_/g, ' ').trim() || 'Untitled' };
  }
  // Gives a track artwork: its own picture, or one already saved for the same album.
  async function attachArt(t, picture) {
    const key = albumKey(t);
    if (picture) {
      const albumArt = key.startsWith('al:') ? 'a' + hash(key) : 't' + t.id;
      const existing = [...S.tracks.values()].find((x) => x.id !== t.id && x.artId === albumArt);
      const saved = existing ? { id: existing.artId, color: existing.color } : await saveArt(new Blob([picture.data], { type: picture.mime }), albumArt);
      if (saved) { t.artId = saved.id; t.color = saved.color; }
    } else if (key.startsWith('al:')) {
      const sib = [...S.tracks.values()].find((x) => x.id !== t.id && x.artId && albumKey(x) === key);
      if (sib) { t.artId = sib.artId; t.color = sib.color; }
    }
  }
  // Reads tags again from songs already in the library (for example .opus files imported before
  // the app could read them). Only fills in what is missing; never overwrites the user's edits.
  async function rescanLibrary({ all = false, quiet = true } = {}) {
    if (!window.AudioTags) return 0;
    const todo = [...S.tracks.values()].filter((t) => all || (t.metaV || 0) < META_V);
    let fixed = 0, noCover = 0, badCover = 0;
    for (const old of todo) {
      try {
        const blob = asBlob(await DB.get('audio', old.id));
        if (!blob || !S.tracks.has(old.id)) continue;
        const tags = await window.AudioTags.readTagsFromBlob(blob);
        const t = { ...S.tracks.get(old.id), metaV: META_V };
        const guess = nameGuess(t.fileName);
        let changedInfo = false;
        const set = (k, v) => { if (v && t[k] !== v) { t[k] = v; changedInfo = true; } };
        if (tags.title && t.title === guess.title) set('title', tags.title);
        if (tags.artist && (!t.artist || t.artist === guess.artist)) set('artist', tags.artist);
        for (const k of ['album', 'albumArtist', 'year', 'genre']) if (!t[k]) set(k, tags[k]);
        if (!t.trackNo) set('trackNo', tags.trackNo);
        if (!t.discNo) set('discNo', tags.discNo);
        if (!t.duration) set('duration', tags.duration);
        if (!t.artId) {
          await attachArt(t, tags.picture);
          if (t.artId) changedInfo = true;
          else if (tags.picture) badCover++;
          else noCover++;
        }
        await DB.put('tracks', t.id, t);
        if (!S.tracks.has(t.id)) continue;
        S.tracks.set(t.id, t);
        if (changedInfo) { fixed++; changed(); render(); if (Player.id === t.id) updateNowPlaying(); }
      } catch (e) { /* leave this song as it is */ }
    }
    if (!quiet) {
      const parts = [fixed ? `Updated ${plural(fixed, 'song')}.` : 'Everything is up to date.'];
      if (noCover) parts.push(`${plural(noCover, 'song')} ${noCover === 1 ? 'has' : 'have'} no cover inside the file.`);
      if (badCover) parts.push(`${plural(badCover, 'cover')} could not be opened on this device.`);
      toast(parts.join(' '), { ms: 6000 });
    }
    return fixed;
  }

  async function importOne(file, type) {
    const tags = window.AudioTags ? await window.AudioTags.readTagsFromBlob(file) : {};
    const blob = new Blob([await file.arrayBuffer()], { type: type.replace(/^video\//, 'audio/') });
    const can = document.createElement('audio').canPlayType(blob.type);
    let duration = tags.duration || 0;
    // Formats the browser does not claim to support must prove they load; others only need a duration.
    if (can === '') duration = await probe(blob, duration, true);
    else if (!duration) duration = await probe(blob, 0, false);
    const guess = nameGuess(file.name);
    let title = tags.title, artist = tags.artist;
    if (!title) { title = guess.title; if (!artist) artist = guess.artist; }
    const t = {
      id: uid(), title, artist: artist || '', album: tags.album || '', albumArtist: tags.albumArtist || '',
      trackNo: tags.trackNo || 0, discNo: tags.discNo || 0, year: tags.year || '', genre: tags.genre || '',
      duration: duration || tags.duration || 0, size: file.size, type: blob.type, fileName: file.name,
      addedAt: Date.now(), playCount: 0, lastPlayed: 0, favorite: false, artId: '', color: '', metaV: META_V,
    };
    await attachArt(t, tags.picture);
    await putBlob('audio', t.id, blob);
    await DB.put('tracks', t.id, t);
    S.tracks.set(t.id, t);
    changed();
  }

  // ---------------------------------------------------------------- player
  const audio = $('#audio');
  // Seeks made by the app or the user, so they are not mistaken for the song looping back to the start.
  let manualSeekAt = 0;
  function setTime(x) { manualSeekAt = Date.now(); audio.currentTime = x; }
  const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  const Player = {
    queue: [], orig: null, i: -1, repeat: 'off', shuffle: false,
    urls: new Map(), loaded: null, counted: false, errors: 0, unlocked: false,
    sleepAt: 0, sleepEnd: false,

    get id() { return this.queue[this.i]; },
    get track() { return S.tracks.get(this.id); },

    // iOS only lets a media element start playing from a tap; playing silence during the first tap
    // unlocks the element so later play() calls (after IndexedDB reads, next track, lock screen) work.
    unlock() {
      if (this.unlocked) return;
      this.unlocked = true;
      this.loaded = null;
      audio.loop = false;
      audio.src = SILENCE;
      const p = audio.play();
      if (p) p.catch(() => {});
    },

    async url(id) {
      if (this.urls.has(id)) return this.urls.get(id);
      const blob = asBlob(await DB.get('audio', id));
      if (!blob) throw new Error('missing');
      const u = URL.createObjectURL(blob);
      this.urls.set(id, u);
      return u;
    },
    trimUrls() {
      const keep = new Set([this.id, this.queue[this.i + 1], this.queue[0]]);
      for (const [id, u] of this.urls) if (!keep.has(id)) { URL.revokeObjectURL(u); this.urls.delete(id); }
    },

    async playList(ids, start = 0, shuffle = false) {
      ids = ids.filter((id) => S.tracks.has(id));
      if (!ids.length) return;
      this.unlock();
      if (shuffle) {
        this.orig = ids.slice();
        const first = start >= 0 && start < ids.length ? ids[start] : null;
        const rest = shuffleArr(ids.filter((x) => x !== first));
        this.queue = first ? [first, ...rest] : rest;
        this.shuffle = true;
      } else {
        this.queue = ids.slice();
        this.orig = null;
        this.shuffle = false;
      }
      this.i = shuffle ? 0 : start;
      await this.load(true);
    },

    async load(autoplay, resumeAt = 0) {
      const id = this.id;
      const t = this.track;
      if (!t) { this.stop(); return; }
      const token = (this.token = (this.token || 0) + 1);
      let url;
      try { url = await this.url(id); }
      catch (e) { toast(`“${t.title}” is missing from storage.`); return this.skipBroken(autoplay); }
      if (token !== this.token) return;
      this.loaded = id;
      this.counted = false;
      lastT = 0;
      // iOS closes the audio session when a song ends with the screen locked, and then does not let
      // the next song start. Looping keeps the session open; the loop back to 0:00 is caught below
      // and treated as the end of the song.
      audio.loop = true;
      audio.src = url;
      if (resumeAt > 0) {
        const seek = () => { try { setTime(resumeAt); } catch (e) { /* not seekable yet */ } };
        audio.addEventListener('loadedmetadata', seek, { once: true });
      }
      updateNowPlaying();
      setMediaSession(t);
      if (autoplay) {
        try { await audio.play(); this.errors = 0; }
        catch (e) {
          if (e && e.name === 'AbortError') return;
          if (e && e.name === 'NotAllowedError') { syncPlayState(); return; }
          toast(`Can't play “${t.title}” on this device.`);
          return this.skipBroken(true);
        }
      }
      this.prefetch();
      this.trimUrls();
      saveState();
    },
    skipBroken(autoplay) {
      if (++this.errors >= Math.min(this.queue.length, 5)) { this.errors = 0; audio.pause(); return; }
      if (this.i + 1 < this.queue.length) { this.i++; return this.load(autoplay); }
    },
    prefetch() {
      const nid = this.queue[this.i + 1] ?? (this.repeat === 'all' ? this.queue[0] : null);
      if (nid) this.url(nid).catch(() => {});
    },
    stop() {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      this.queue = []; this.orig = null; this.i = -1; this.loaded = null;
      if ('mediaSession' in navigator) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = 'none'; }
      updateNowPlaying();
      saveState();
    },
    toggle() {
      if (!this.track) {
        this.unlock();
        const ids = sortedSongs();
        if (ids.length) this.playList(ids, 0, false);
        return;
      }
      if (this.loaded !== this.id) { this.unlock(); this.load(true); return; }
      this.unlocked = true; // a direct play() inside this tap unlocks the element too
      if (audio.paused) audio.play().catch(() => toast('Tap play again to start.'));
      else audio.pause();
    },
    next(auto = false) {
      if (!this.queue.length) return;
      if (auto && this.repeat === 'one') { setTime(0); audio.play().catch(() => {}); return; }
      if (auto && this.sleepEnd) { setSleep(0); audio.pause(); return; }
      if (this.i + 1 < this.queue.length) this.i++;
      else if (this.repeat === 'all' || !auto) this.i = 0;
      else { this.i = 0; this.load(false); return; }
      this.load(true);
    },
    prev() {
      if (!this.queue.length) return;
      if (this.loaded !== this.id) { this.load(true); return; }
      if (audio.currentTime > 3 || this.i === 0) { setTime(0); if (audio.paused) audio.play().catch(() => {}); return; }
      this.i--;
      this.load(true);
    },
    jump(index) {
      if (index < 0 || index >= this.queue.length) return;
      this.unlock();
      this.i = index;
      this.load(true);
    },
    toggleShuffle() {
      if (!this.queue.length) { this.shuffle = !this.shuffle; return; }
      const cur = this.id;
      if (this.shuffle) {
        const base = this.orig && this.orig.length ? this.orig.filter((id) => S.tracks.has(id)) : this.queue.slice();
        for (const id of this.queue) if (!base.includes(id)) base.push(id);
        this.queue = base;
        this.i = Math.max(0, base.indexOf(cur));
        this.orig = null;
        this.shuffle = false;
      } else {
        this.orig = this.queue.slice();
        this.queue = [cur, ...shuffleArr(this.queue.filter((_, k) => k !== this.i))];
        this.i = 0;
        this.shuffle = true;
      }
      this.prefetch();
      saveState();
    },
    cycleRepeat() {
      this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
      this.prefetch();
      saveState();
    },
    playNext(ids) {
      ids = ids.filter((id) => S.tracks.has(id));
      if (!ids.length) return;
      if (!this.queue.length) { this.playList(ids, 0); return; }
      this.queue.splice(this.i + 1, 0, ...ids);
      if (this.orig) this.orig.push(...ids);
      this.prefetch();
      saveState();
    },
    addToQueue(ids) {
      ids = ids.filter((id) => S.tracks.has(id));
      if (!ids.length) return;
      if (!this.queue.length) { this.playList(ids, 0); return; }
      this.queue.push(...ids);
      if (this.orig) this.orig.push(...ids);
      this.prefetch();
      saveState();
    },
    removeAt(index) {
      if (index === this.i || index < 0 || index >= this.queue.length) return;
      this.queue.splice(index, 1);
      if (index < this.i) this.i--;
      saveState();
    },
    removeIds(set) {
      if (!this.queue.length) return;
      const cur = this.id;
      const curGone = set.has(cur);
      let i = this.i;
      const q = [];
      this.queue.forEach((id, k) => { if (!set.has(id)) q.push(id); else if (k < this.i) i--; });
      if (this.orig) this.orig = this.orig.filter((id) => !set.has(id));
      for (const id of set) { const u = this.urls.get(id); if (u) { URL.revokeObjectURL(u); this.urls.delete(id); } }
      if (!q.length) { this.stop(); return; }
      this.queue = q;
      this.i = Math.min(Math.max(0, i), q.length - 1);
      if (curGone) this.load(!audio.paused);
      saveState();
    },
  };
  function shuffleArr(a) {
    a = a.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  function saveState() {
    store.set('state', {
      queue: Player.queue, orig: Player.orig, i: Player.i, shuffle: Player.shuffle, repeat: Player.repeat,
      t: Player.loaded === Player.id ? audio.currentTime || 0 : 0,
    });
  }
  function restoreState() {
    const st = store.get('state', null);
    if (!st) return;
    Player.repeat = ['off', 'all', 'one'].includes(st.repeat) ? st.repeat : 'off';
    const q = (st.queue || []).filter((id) => S.tracks.has(id));
    if (!q.length) return;
    const curId = st.queue[st.i];
    Player.queue = q;
    Player.orig = st.orig ? st.orig.filter((id) => S.tracks.has(id)) : null;
    Player.shuffle = !!st.shuffle;
    Player.i = Math.max(0, q.indexOf(curId));
    Player.load(false, q.indexOf(curId) >= 0 ? st.t || 0 : 0);
  }

  // ---------------------------------------------------------------- media session (lock screen, Control Center, headphones)
  async function artworkFor(t) {
    if (!t.artId) return [{ src: new URL('icons/icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }];
    // With the service worker active, artwork has a real URL (served from IndexedDB) which iOS shows reliably.
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      return [{ src: new URL('art/' + encodeURIComponent(t.artId), location.href).href, sizes: '600x600', type: 'image/jpeg' }];
    }
    const blob = asBlob(await DB.get('art', t.artId).catch(() => null));
    if (!blob) return [];
    const data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.onerror = () => r(null); fr.readAsDataURL(blob); });
    return data ? [{ src: data, sizes: '600x600', type: blob.type || 'image/jpeg' }] : [];
  }
  async function setMediaSession(t) {
    if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
    const base = { title: t.title, artist: t.artist || UNKNOWN_ARTIST, album: t.album || '' };
    try { navigator.mediaSession.metadata = new MediaMetadata(base); } catch (e) { return; }
    const artwork = await artworkFor(t);
    if (Player.track !== t) return;
    try { navigator.mediaSession.metadata = new MediaMetadata({ ...base, artwork }); } catch (e) { /* ignore */ }
  }
  function positionState() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    const d = audio.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: Math.min(audio.currentTime || 0, d) }); } catch (e) { /* ignore */ }
  }
  // iOS ignores handlers registered before the page is the active "Now Playing" app, and then shows
  // ±10 s buttons instead of previous/next (headphone double/triple presses do nothing either).
  // So they are registered again every time playback starts.
  function bindMediaKeys() {
    if (!('mediaSession' in navigator)) return;
    const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch (e) { /* unsupported action */ } };
    set('play', () => { if (Player.loaded !== Player.id) Player.load(true); else audio.play().catch(() => {}); });
    set('pause', () => audio.pause());
    set('stop', () => audio.pause());
    set('previoustrack', () => Player.prev());
    set('nexttrack', () => Player.next());
    set('seekto', (d) => {
      manualSeekAt = Date.now();
      if (d.fastSeek && 'fastSeek' in audio) audio.fastSeek(d.seekTime);
      else setTime(d.seekTime);
      positionState();
    });
    // iOS shows either ±10 s buttons or previous/next, never both: clear the seek actions.
    set('seekforward', null);
    set('seekbackward', null);
  }
  bindMediaKeys();
  audio.addEventListener('playing', () => {
    if (audio.src === SILENCE || !Player.track) return;
    bindMediaKeys();
    positionState();
  });

  // ---------------------------------------------------------------- sleep timer
  let sleepTimer = 0;
  function setSleep(min, endOfTrack = false) {
    clearTimeout(sleepTimer);
    Player.sleepAt = min ? Date.now() + min * 60000 : 0;
    Player.sleepEnd = endOfTrack;
    if (min) sleepTimer = setTimeout(checkSleep, min * 60000 + 50);
    updateNowPlaying();
  }
  function checkSleep() {
    if (Player.sleepAt && Date.now() >= Player.sleepAt) {
      Player.sleepAt = 0;
      audio.pause();
      updateNowPlaying();
    }
  }

  // ---------------------------------------------------------------- audio events
  let lastSave = 0, lastPos = 0;
  audio.addEventListener('timeupdate', () => {
    if (Player.loaded !== Player.id || !Player.track) return;
    const now = Date.now();
    updateProgress();
    if (now - lastPos > 1000) { lastPos = now; positionState(); }
    if (now - lastSave > 5000) { lastSave = now; saveState(); }
    if (Player.sleepAt) checkSleep();
    const t = Player.track;
    if (!Player.counted && audio.duration > 0 && audio.currentTime > Math.min(30, audio.duration / 2)) {
      Player.counted = true;
      t.playCount = (t.playCount || 0) + 1;
      t.lastPlayed = now;
      saveTrack(t);
      changed();
    }
  });
  audio.addEventListener('loadedmetadata', () => {
    const t = Player.track;
    if (t && Player.loaded === t.id && Number.isFinite(audio.duration) && audio.duration > 0 && Math.abs((t.duration || 0) - audio.duration) > 1) {
      t.duration = audio.duration;
      saveTrack(t);
      changed();
    }
    updateProgress();
    positionState();
  });
  audio.addEventListener('ended', () => {
    if (audio.src === SILENCE || Player.loaded !== Player.id) return;
    Player.next(true);
  });
  // Because songs loop (see Player.load), the end of a song shows up as a jump from the end back to
  // the start that nobody asked for. Timers and timeupdate are slowed down with the screen locked,
  // so allow a few seconds of slack.
  let lastT = 0;
  function checkLoop() {
    if (audio.src === SILENCE || Player.loaded !== Player.id || !Player.track) return;
    const d = audio.duration, ct = audio.currentTime;
    if (!(Number.isFinite(d) && d > 0)) return;
    const wrapped = lastT > Math.max(d - 6, d * 0.5) && ct < Math.min(3, d * 0.3) && Date.now() - manualSeekAt > 1500;
    lastT = ct;
    if (!wrapped) return;
    lastT = 0;
    if (Player.repeat === 'one') { Player.counted = false; return; }
    Player.next(true);
  }
  audio.addEventListener('seeking', checkLoop);
  audio.addEventListener('timeupdate', checkLoop);
  audio.addEventListener('error', () => {
    if (!audio.getAttribute('src') || audio.src === SILENCE || !Player.track || Player.loaded !== Player.id) return;
    toast(`Can't play “${Player.track.title}” on this device.`);
    Player.skipBroken(true);
  });
  for (const ev of ['play', 'playing', 'pause', 'emptied']) audio.addEventListener(ev, syncPlayState);
  addEventListener('pagehide', saveState);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveState(); });

  function syncPlayState() {
    const playing = !audio.paused && audio.src !== SILENCE && !!Player.track;
    document.body.classList.toggle('playing', playing);
    $('#np').classList.toggle('playing', playing);
    for (const b of ['#mini-toggle', '#np-toggle']) {
      const el = $(b);
      el.innerHTML = icon(playing ? 'pause' : 'play');
      el.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    }
    if ('mediaSession' in navigator && Player.track) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    positionState();
  }

  // ---------------------------------------------------------------- now playing UI
  let npQueueOpen = false;
  function npBackground(t) {
    const c = (t && t.color ? t.color.split(',').map(Number) : [70, 70, 78]);
    const lum = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
    const k = lum > 0.42 ? 0.42 / lum : 1;
    const top = c.map((v) => Math.round(v * k)).join(',');
    const bottom = c.map((v) => Math.round(v * k * 0.45)).join(',');
    return `linear-gradient(180deg, rgb(${top}) 0%, rgb(${bottom}) 100%)`;
  }
  function updateNowPlaying() {
    const t = Player.track;
    document.body.classList.toggle('has-mini', !!t);
    $('#mini').hidden = !t;
    if (t) {
      $('#mini-title').textContent = t.title;
      $('#mini-sub').textContent = t.artist || UNKNOWN_ARTIST;
      setArt($('#mini-art'), t.artId);
      $('#np-title').textContent = t.title;
      $('#np-artist').textContent = t.artist || UNKNOWN_ARTIST;
      setArt($('#np-art'), t.artId);
      $('#np-bg').style.background = npBackground(t);
      const fav = $('#np-fav');
      fav.classList.toggle('on', !!t.favorite);
      fav.innerHTML = icon(t.favorite ? 'heart-fill' : 'heart');
      fav.setAttribute('aria-pressed', String(!!t.favorite));
    } else if ($('#np').classList.contains('open')) closeNP();
    $('#np-shuffle').classList.toggle('on', Player.shuffle);
    $('#np-shuffle').setAttribute('aria-pressed', String(Player.shuffle));
    const rep = $('#np-repeat');
    rep.classList.toggle('on', Player.repeat !== 'off');
    rep.innerHTML = icon(Player.repeat === 'one' ? 'repeat1' : 'repeat');
    rep.setAttribute('aria-label', 'Repeat: ' + Player.repeat);
    const sl = $('#np-sleep');
    sl.classList.toggle('on', !!(Player.sleepAt || Player.sleepEnd));
    $('#np-sleep-left').textContent = Player.sleepEnd ? 'end' : Player.sleepAt ? Math.max(1, Math.ceil((Player.sleepAt - Date.now()) / 60000)) + 'm' : '';
    $('#np-queue-btn').classList.toggle('on', npQueueOpen);
    if (npQueueOpen) renderQueue();
    syncPlayState();
    updateProgress();
    markCurrent();
  }
  function setArt(el, id) {
    if (el.dataset.art === (id || '') && (el.querySelector('img') || !id)) return;
    el.dataset.art = id || '';
    el.innerHTML = icon('note');
    if (id) fillArt(el);
  }
  let seeking = false;
  function updateProgress() {
    const d = audio.duration, c = audio.currentTime || 0;
    const ok = Number.isFinite(d) && d > 0 && Player.loaded === Player.id;
    const frac = ok ? Math.min(1, c / d) : 0;
    $('#mini-progress').style.width = (frac * 100).toFixed(2) + '%';
    if (!seeking && $('#np').classList.contains('open')) {
      const s = $('#seek');
      s.value = Math.round(frac * 1000);
      s.style.setProperty('--p', (frac * 100).toFixed(2) + '%');
      $('#t-cur').textContent = fmt(c);
      $('#t-left').textContent = '-' + fmt(ok ? d - c : Player.track?.duration || 0);
    }
  }
  function openNP() {
    if (!Player.track) return;
    const np = $('#np');
    np.classList.add('open');
    np.setAttribute('aria-hidden', 'false');
    lock(1);
    updateNowPlaying();
    ensureTrap();
  }
  function closeNP() {
    const np = $('#np');
    if (!np.classList.contains('open')) return;
    np.classList.remove('open');
    np.style.transform = '';
    np.setAttribute('aria-hidden', 'true');
    lock(-1);
  }
  function renderQueue() {
    const box = $('#np-queue');
    const q = Player.queue;
    const up = q.slice(Player.i + 1);
    const cur = Player.track;
    box.innerHTML = `
      <h3>Playing Next</h3><p class="hint">${Player.shuffle ? 'Shuffled' : 'In order'}${Player.repeat !== 'off' ? ' · Repeat ' + (Player.repeat === 'one' ? 'one' : 'all') : ''}</p>
      ${up.length ? `<ul class="list">${up.map((id, k) => {
        const t = S.tracks.get(id);
        return t ? `<li class="row" data-act="q-jump" data-i="${Player.i + 1 + k}">${artHtml(t.artId, 'sm')}<span class="txt"><span class="t">${esc(t.title)}</span><span class="s">${esc(t.artist || UNKNOWN_ARTIST)}</span></span><button class="more" data-act="q-remove" data-i="${Player.i + 1 + k}" aria-label="Remove from Up Next">${icon('trash')}</button></li>` : '';
      }).join('')}</ul>` : `<p class="hint">Nothing up next${cur ? '. Songs you add with “Play Next” or “Add to Queue” show here.' : '.'}</p>`}`;
    hydrate(box);
  }

  // scrubber
  const seek = $('#seek');
  seek.addEventListener('input', () => {
    seeking = true;
    const d = audio.duration || Player.track?.duration || 0;
    const frac = seek.value / 1000;
    seek.style.setProperty('--p', frac * 100 + '%');
    $('#t-cur').textContent = fmt(frac * d);
    $('#t-left').textContent = '-' + fmt(d - frac * d);
  });
  seek.addEventListener('change', () => {
    const d = audio.duration;
    if (Number.isFinite(d) && d > 0) setTime((seek.value / 1000) * d);
    seeking = false;
    positionState();
    saveState();
  });

  // swipe down to dismiss Now Playing
  (() => {
    const np = $('#np');
    let y0 = null, dy = 0, t0 = 0;
    np.addEventListener('touchstart', (e) => {
      if (e.target.closest('.scrub, .np-queue, .np-controls, .np-tools, .np-meta button')) { y0 = null; return; }
      y0 = e.touches[0].clientY; dy = 0; t0 = Date.now();
    }, { passive: true });
    np.addEventListener('touchmove', (e) => {
      if (y0 === null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      if (dy > 4) { np.classList.add('drag'); np.style.transform = `translateY(${dy}px)`; }
    }, { passive: true });
    np.addEventListener('touchend', () => {
      if (y0 === null) return;
      np.classList.remove('drag');
      const fast = dy / Math.max(1, Date.now() - t0) > 0.6;
      if (dy > 140 || (fast && dy > 50)) closeNP(); else np.style.transform = '';
      y0 = null;
    });
  })();

  // ---------------------------------------------------------------- overlays
  let locks = 0;
  function lock(d) { locks = Math.max(0, locks + d); document.body.classList.toggle('locked', locks > 0); }

  let toastTimer = 0;
  function toast(text, o = {}) {
    const el = $('#toast');
    $('#toast-text').innerHTML = esc(text) + (o.action ? `<button id="toast-act">${esc(o.action.label)}</button>` : '');
    if (o.action) $('#toast-act').onclick = () => { hideToast(); o.action.fn(); };
    const bar = $('#toast-bar');
    bar.hidden = o.progress === undefined;
    if (o.progress !== undefined) bar.firstElementChild.style.width = Math.round(o.progress * 100) + '%';
    el.hidden = false;
    clearTimeout(toastTimer);
    if (!o.sticky) toastTimer = setTimeout(hideToast, o.ms || 2600);
  }
  function hideToast() { $('#toast').hidden = true; }

  const sheet = $('#sheet'), panel = $('#sheet-panel');
  let sheetFns = [], sheetResolve = null;
  // Android back button / back gesture: close the top sheet, Now Playing, or go up one screen
  // instead of leaving the app. One history entry is kept while there is something to go back to.
  let trapped = false;
  const canGoBack = () => !$('#sheet').hidden || $('#np').classList.contains('open') || curStack().length > 1;
  function ensureTrap() {
    if (framed || trapped || !canGoBack()) return;
    try { history.pushState({ om: 1 }, ''); trapped = true; } catch (e) { /* history unavailable */ }
  }
  addEventListener('popstate', () => {
    if (framed) return;
    trapped = false;
    if (!$('#sheet').hidden) closeSheet();
    else if ($('#np').classList.contains('open')) closeNP();
    else if (curStack().length > 1) back();
    else { history.back(); return; }
    setTimeout(ensureTrap, 260);
  });

  function openSheet(html, mount) {
    panel.innerHTML = html;
    sheet.classList.remove('closing');
    if (sheet.hidden) lock(1);
    sheet.hidden = false;
    if (mount) mount(panel);
    hydrate(panel);
    ensureTrap();
  }
  function closeSheet(value) {
    return new Promise((resolve) => {
      if (sheet.hidden) { resolve(); return; }
      if (sheetResolve) { const r = sheetResolve; sheetResolve = null; r(value ?? null); }
      sheet.classList.add('closing');
      setTimeout(() => {
        sheet.hidden = true;
        sheet.classList.remove('closing');
        panel.innerHTML = '';
        lock(-1);
        resolve();
      }, 200);
    });
  }
  function actionSheet({ head = '', actions }) {
    sheetFns = actions.filter(Boolean);
    openSheet(`<div class="group">${head}${sheetFns.map((a, k) => `<button class="act${a.danger ? ' danger' : ''}${a.sel ? ' sel' : ''}" data-sa="${k}">${esc(a.label)}${a.icon ? icon(a.icon) : a.check ? icon('check', 'chk') : ''}</button>`).join('')}</div>
      <div class="group"><button class="act center" data-act="sheet-close">Cancel</button></div>`);
  }
  function trackHead(t) {
    return `<div class="sheet-head">${artHtml(t.artId, 'sm')}<div><div class="t">${esc(t.title)}</div><div class="s">${esc(t.artist || UNKNOWN_ARTIST)}${t.album ? ' · ' + esc(t.album) : ''}</div></div></div>`;
  }
  // A small form dialog. Resolves with { fieldId: value } or null if cancelled.
  function ask({ title, message = '', fields = [], ok = 'OK', danger = false, extra = '' }) {
    return new Promise((resolve) => {
      openSheet(`<form class="group dialog" id="dlg">
        <h3>${esc(title)}</h3>${message ? `<p>${esc(message)}</p>` : ''}
        ${fields.map((f) => `<label for="f-${f.id}">${esc(f.label)}</label><input type="text" id="f-${f.id}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off" enterkeyhint="done">`).join('')}
        ${extra}
        <div class="row2"><button type="button" class="btn ghost" data-act="sheet-close">Cancel</button><button type="submit" class="btn" ${danger ? 'style="background:#ff3b30"' : ''}>${esc(ok)}</button></div>
      </form>`, (p) => {
        const form = $('#dlg', p);
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const out = {};
          for (const f of fields) out[f.id] = $('#f-' + f.id, p).value.trim();
          sheetResolve = null;
          closeSheet().then(() => resolve(out));
        });
        const first = $('input', p);
        if (first) setTimeout(() => { first.focus(); first.select(); }, 320);
      });
      sheetResolve = resolve;
    });
  }

  // ---------------------------------------------------------------- menus
  function songMenu(id, ctx) {
    const t = S.tracks.get(id);
    if (!t) return;
    const [kind, plId, plPos] = String(ctx || '').split(':');
    const pl = kind === 'pl' ? S.playlists.find((p) => p.id === plId) : null;
    const plIndex = pl ? +plPos : -1;
    actionSheet({
      head: trackHead(t),
      actions: [
        { label: 'Play Next', icon: 'playnext', fn: () => { Player.playNext([id]); toast('Playing next'); } },
        { label: 'Add to Queue', icon: 'playlast', fn: () => { Player.addToQueue([id]); toast('Added to queue'); } },
        { label: 'Add to a Playlist…', icon: 'addlist', fn: () => addToPlaylistMenu([id]) },
        { label: t.favorite ? 'Remove from Favourites' : 'Favourite', icon: t.favorite ? 'heart-fill' : 'heart', fn: () => toggleFav(t) },
        t.album && { label: 'Go to Album', icon: 'album', fn: () => nav({ v: 'album', key: albumKey(t) }) },
        { label: 'Go to Artist', icon: 'artist', fn: () => nav({ v: 'artist', name: t.artist || UNKNOWN_ARTIST }) },
        { label: 'Edit Info', icon: 'edit', fn: () => editInfo(t) },
        pl && { label: 'Remove from Playlist', icon: 'trash', danger: true, fn: () => { pl.ids.splice(plIndex >= 0 && pl.ids[plIndex] === id ? plIndex : pl.ids.indexOf(id), 1); savePlaylist(pl); render(); } },
        { label: 'Delete from Library', icon: 'trash', danger: true, fn: () => confirmDelete([id], `“${t.title}”`) },
      ],
    });
  }
  async function confirmDelete(ids, what) {
    const ok = await ask({ title: `Delete ${what}?`, message: 'The song file is removed from this device. This cannot be undone.', ok: 'Delete', danger: true });
    if (!ok) return;
    await deleteTracks(ids);
    const top = curStack()[curStack().length - 1];
    if ((top.v === 'album' && !derived().albums.has(top.key)) || (top.v === 'artist' && !derived().artists.has(top.name))) back();
    else render();
    toast(ids.length > 1 ? `Deleted ${plural(ids.length, 'song')}` : 'Deleted');
  }
  function toggleFav(t) {
    t.favorite = !t.favorite;
    saveTrack(t);
    changed();
    updateNowPlaying();
    render(true);
    toast(t.favorite ? 'Added to Favourites' : 'Removed from Favourites', { ms: 1400 });
  }
  function addToPlaylistMenu(ids) {
    actionSheet({
      head: `<div class="sheet-head" style="grid-template-columns:1fr"><div class="t">Add ${ids.length > 1 ? plural(ids.length, 'song') : 'to a Playlist'}</div></div>`,
      actions: [
        { label: 'New Playlist…', icon: 'plus', fn: async () => { const p = await newPlaylist(ids); if (p) toast(`Added to “${p.name}”`); } },
        ...S.playlists.slice().sort(byText((p) => p.name)).map((p) => ({ label: p.name, icon: 'playlists', fn: () => { p.ids.push(...ids); p.updated = Date.now(); savePlaylist(p); toast(`Added to “${p.name}”`); render(true); } })),
      ],
    });
  }
  async function newPlaylist(ids = []) {
    const r = await ask({ title: 'New Playlist', fields: [{ id: 'name', label: 'Name', placeholder: 'My Playlist' }], ok: 'Create' });
    if (!r) return null;
    const p = { id: uid(), name: r.name || 'My Playlist', ids: ids.slice(), created: Date.now(), updated: Date.now() };
    S.playlists.push(p);
    await savePlaylist(p);
    render(true);
    return p;
  }
  async function editInfo(t) {
    let newArt = null;
    const r = await new Promise((resolve) => {
      ask({
        title: 'Edit Info',
        fields: [
          { id: 'title', label: 'Title', value: t.title },
          { id: 'artist', label: 'Artist', value: t.artist },
          { id: 'album', label: 'Album', value: t.album },
          { id: 'albumArtist', label: 'Album Artist', value: t.albumArtist },
        ],
        extra: `<div class="artpick">${artHtml(t.artId, '', '')}<button type="button" class="btn ghost" id="pick-art">${icon('image')}Change Artwork</button></div>`,
        ok: 'Save',
      }).then(resolve);
      const pick = $('#pick-art');
      if (pick) pick.onclick = () => chooseImage().then((blob) => {
        if (!blob) return;
        newArt = blob;
        const el = $('.artpick .art');
        if (el) { el.innerHTML = ''; const img = new Image(); img.className = 'ok'; img.src = URL.createObjectURL(blob); el.appendChild(img); }
      });
    });
    if (!r) return;
    t.title = r.title || t.title;
    t.artist = r.artist;
    t.album = r.album;
    t.albumArtist = r.albumArtist;
    if (newArt) {
      const saved = await saveArt(newArt, 't' + t.id + '-' + Date.now().toString(36));
      if (saved) { t.artId = saved.id; t.color = saved.color; }
      else toast('That image could not be read.');
    }
    await saveTrack(t);
    changed();
    updateNowPlaying();
    if (Player.track === t) setMediaSession(t);
    render(true);
  }
  function chooseImage() {
    return new Promise((resolve) => {
      const input = $('#art-file');
      input.value = '';
      input.onchange = () => resolve(input.files[0] || null);
      input.click();
    });
  }
  async function albumArtwork(a) {
    const blob = await chooseImage();
    if (!blob) return;
    const saved = await saveArt(blob, 'a' + hash(a.key) + '-' + Date.now().toString(36));
    if (!saved) { toast('That image could not be read.'); return; }
    for (const id of a.ids) { const t = S.tracks.get(id); t.artId = saved.id; t.color = saved.color; await saveTrack(t); }
    changed();
    updateNowPlaying();
    render(true);
  }
  function sleepMenu() {
    const opts = [[0, 'Off'], [15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], [-1, 'When current song ends']];
    const cur = Player.sleepEnd ? -1 : Player.sleepAt ? null : 0;
    actionSheet({
      head: `<div class="sheet-head" style="grid-template-columns:1fr"><div class="t">Sleep Timer</div>${Player.sleepAt ? `<div class="s">Stops in ${Math.ceil((Player.sleepAt - Date.now()) / 60000)} min</div>` : ''}</div>`,
      actions: opts.map(([m, label]) => ({ label, check: true, sel: cur === m, fn: () => { m === -1 ? setSleep(0, true) : setSleep(m); if (m) toast(m === -1 ? 'Stops after this song' : `Stops in ${label}`); } })),
    });
  }

  // ---------------------------------------------------------------- settings / install
  async function settingsSheet() {
    let est = null, persisted = null;
    try { est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch (e) { /* ignore */ }
    try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch (e) { /* ignore */ }
    const used = [...S.tracks.values()].reduce((s, t) => s + (t.size || 0), 0);
    const total = [...S.tracks.values()].reduce((s, t) => s + (t.duration || 0), 0);
    const quota = est && est.quota ? est.quota : 0;
    sheetFns = [
      { fn: async () => { const ok = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; toast(ok ? 'Your music is protected from automatic cleanup.' : 'Install the app to your Home Screen so the phone keeps your music.', { ms: 4000 }); } },
      { fn: installApp },
      { fn: async () => { toast('Reading artwork and song info…'); await rescanLibrary({ all: true, quiet: false }); } },
      { fn: async () => {
        const ok = await ask({ title: 'Delete All Music?', message: `This removes ${plural(S.tracks.size, 'song')} and all playlists from this device.`, ok: 'Delete All', danger: true });
        if (!ok) return;
        Player.stop();
        for (const s of ['tracks', 'audio', 'art', 'playlists']) await DB.clear(s).catch(() => {});
        S.tracks.clear(); S.playlists = []; artUrls.clear(); changed();
        S.stacks = { library: [{ v: 'home' }], playlists: [{ v: 'playlists' }], search: [{ v: 'search' }] };
        render();
        toast('All music deleted');
      } },
    ];
    openSheet(`
      <div class="group">
        <div class="sheet-head" style="grid-template-columns:1fr"><div class="t">Library &amp; Storage</div></div>
        <div class="stat"><span>Songs</span><span>${S.tracks.size}</span></div>
        <div class="stat"><span>Playing time</span><span>${minutes(total)}</span></div>
        <div class="stat"><span>Music size</span><span>${bytes(used)}</span></div>
        ${quota ? `<div class="stat"><span>Space available to the app</span><span>${bytes(quota)}</span></div><div class="meter"><i style="width:${Math.min(100, ((est.usage || 0) / quota) * 100).toFixed(1)}%"></i></div>` : ''}
        <div class="stat"><span>Storage</span><span>${!DB.durable ? 'Temporary (this browser blocks storage)' : persisted ? 'Protected' : 'Standard'}</span></div>
        <div class="stat"><span>App version</span><span>${APP_VERSION}</span></div>
        <div class="stat"><span>Offline app</span><span>${navigator.serviceWorker && navigator.serviceWorker.controller ? 'Ready' : 'Not available here'}</span></div>
      </div>
      <div class="group">
        ${persisted ? '' : `<button class="act" data-sa="0">Protect My Music${icon('check')}</button>`}
        ${standalone ? '' : `<button class="act" data-sa="1">Install App${icon('share')}</button>`}
      </div>
      <div class="group"><button class="act" data-sa="2">Refresh Artwork &amp; Info${icon('image')}</button></div>
      <div class="group"><button class="act danger" data-sa="3">Delete All Music${icon('trash')}</button></div>
      <div class="group"><button class="act center" data-act="sheet-close">Done</button></div>`);
  }
  async function installApp() {
    if (installEvent) {
      const ev = installEvent;
      installEvent = null;
      try { ev.prompt(); await ev.userChoice; } catch (e) { howToInstall(); }
      render(true);
      return;
    }
    howToInstall();
  }
  function howToInstall() {
    const ios = `<b>iPhone and iPad (Safari)</b><ol>
        <li>Open this page in <b>Safari</b>.</li>
        <li>Tap the Share button ${icon('share')}.</li>
        <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
      </ol>`;
    const android = `<b>Android (Chrome)</b><ol>
        <li>Open this page in <b>Chrome</b>.</li>
        <li>Tap the menu ${icon('more')} at the top right.</li>
        <li>Tap <b>Install app</b> (or <b>Add to Home screen</b>), then <b>Install</b>.</li>
      </ol>`;
    openSheet(`<div class="group"><div class="howto">
      <b style="font-size:17px">Install Offline Music</b>
      ${framed ? '<p class="muted small" style="margin:6px 0 0">You are viewing a preview. Open the app\'s own web address first.</p>' : ''}
      <div style="margin-top:12px">${isAndroid ? android + ios : ios + android}</div>
      <p class="muted small" style="margin:10px 0 0">Then open <b>Offline Music</b> from your Home Screen and import your songs there. The installed app works with no internet and shows playback controls on the Lock Screen. Songs imported in the browser and in the installed app are stored separately.</p>
    </div></div><div class="group"><button class="act center" data-act="sheet-close">Done</button></div>`);
  }
  function installBanner() {
    if (standalone || prefs.hideInstall) return '';
    if (!isIOS && !isAndroid && !installEvent && !framed) return '';
    const direct = !!installEvent;
    return `<div class="banner"><span class="ico">${icon(direct ? 'plus' : 'share')}</span><button style="text-align:left" data-act="install"><b>${direct ? 'Install Offline Music' : 'Install on your Home Screen'}</b><p>Works offline with Lock Screen controls. ${direct ? 'Tap to install.' : 'Tap to see how.'}</p></button><button class="x" data-act="hide-install" aria-label="Dismiss">${icon('plus')}</button></div>`;
  }

  // ---------------------------------------------------------------- views
  const curStack = () => S.stacks[S.tab];
  function sortedSongs() {
    const t = derived().tracks.slice();
    if (prefs.sort === 'artist') t.sort((a, b) => byText((x) => x.artist || UNKNOWN_ARTIST)(a, b) || byText((x) => x.title)(a, b));
    else if (prefs.sort === 'added') t.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    else t.sort(byText((x) => x.title));
    return t.map((x) => x.id);
  }
  function songRows(ids, list, opts = {}) {
    S.lists[list] = ids;
    return `<ul class="list">${ids.map((id, k) => songRow(S.tracks.get(id), list, k, opts)).join('')}</ul>`;
  }
  function songRow(t, list, k, o) {
    if (!t) return '';
    const cur = Player.id === t.id;
    const lead = o.num ? `<span class="n">${cur ? EQ : t.trackNo || '·'}</span>` : artHtml(t.artId, 'sm', cur ? EQ : '');
    const sub = o.num ? (o.artist && t.artist && t.artist !== o.artist ? esc(t.artist) : '')
      : o.details ? esc(t.artist || UNKNOWN_ARTIST) + ' · ' + bytes(t.size || 0) + ' · ' + shortDate(t.addedAt)
      : esc(t.artist || UNKNOWN_ARTIST) + (o.noAlbum || !t.album ? '' : ' · ' + esc(t.album));
    return `<li class="row${o.num ? ' num' : ''}${cur ? ' cur' : ''}" data-id="${t.id}" data-play="${list}" data-i="${k}">${lead}
      <span class="txt"><span class="t">${esc(t.title)}${t.favorite ? icon('heart-fill', 'fav-dot') : ''}</span>${sub ? `<span class="s">${sub}</span>` : ''}</span>
      <button class="more" data-act="song-more" data-id="${t.id}" data-ctx="${esc(o.ctx ? o.ctx + ':' + k : list)}" aria-label="More options">${icon('more')}</button></li>`;
  }
  function markCurrent() {
    for (const row of $$('#view .row[data-id]')) {
      const cur = row.dataset.id === Player.id;
      if (cur === row.classList.contains('cur')) continue;
      row.classList.toggle('cur', cur);
      const n = row.querySelector('.n');
      if (n) n.innerHTML = cur ? EQ : S.tracks.get(row.dataset.id)?.trackNo || '·';
      else {
        const art = row.querySelector('.art');
        const eq = art && art.querySelector('.eq');
        if (cur && art && !eq) art.insertAdjacentHTML('beforeend', EQ);
        if (!cur && eq) eq.remove();
      }
    }
  }
  const pills = (list) => `<div class="pills"><button class="pill" data-act="play-all" data-list="${list}">${icon('play')}Play</button><button class="pill" data-act="shuffle-all" data-list="${list}">${icon('shuffle')}Shuffle</button></div>`;
  function albumTile(a) {
    return `<button class="tile" data-nav="album" data-key="${esc(a.key)}">${artHtml(a.artId)}<div class="t">${esc(a.title)}</div><div class="s">${esc(a.artist)}</div></button>`;
  }
  const actBtn = (act, ic, label) => `<button class="ib" data-act="${act}" aria-label="${label}">${icon(ic)}</button>`;
  const emptyLibrary = () => `<div class="empty">${icon('note', 'big')}<h3>Add Your Music</h3><p>Import songs from the Files app, iCloud Drive or a USB drive. They're saved on this device, so they play without internet.</p><button class="btn" data-act="import">${icon('plus')}Import Songs</button></div>`;

  const SMART = {
    fav: { name: 'Favourite Songs', ids: () => sortedByTitle(derived().tracks.filter((t) => t.favorite)) },
    added: { name: 'Recently Added', ids: () => derived().tracks.slice().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).slice(0, 50).map((t) => t.id) },
    played: { name: 'Recently Played', ids: () => derived().tracks.filter((t) => t.lastPlayed).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 50).map((t) => t.id) },
    top: { name: 'Most Played', ids: () => derived().tracks.filter((t) => t.playCount).sort((a, b) => b.playCount - a.playCount).slice(0, 25).map((t) => t.id) },
  };
  const sortedByTitle = (arr) => arr.slice().sort(byText((t) => t.title)).map((t) => t.id);

  const V = {
    home() {
      const d = derived();
      const albums = [...d.albums.values()].sort((a, b) => b.added - a.added).slice(0, 12);
      const cat = (v, ic, label) => `<button class="listrow" data-nav="${v}">${icon(ic)}<span>${label}${icon('back', 'chev')}</span></button>`;
      return {
        title: 'Library',
        actions: actBtn('import', 'plus', 'Import songs') + actBtn('settings', 'gear', 'Library and storage'),
        html: `<div class="pad"><h1 class="large">Library</h1>${installBanner()}</div>` + (S.tracks.size
          ? `<div>${cat('playlists', 'playlists', 'Playlists')}${cat('artists', 'artist', 'Artists')}${cat('albums', 'album', 'Albums')}${cat('songs', 'note', 'Songs')}</div>
             <div class="pad"><h2 class="sec">Recently Added</h2><div class="grid">${albums.map(albumTile).join('')}</div></div>`
          : emptyLibrary()),
      };
    },
    songs() {
      const ids = sortedSongs();
      const seg = [['title', 'Title'], ['artist', 'Artist'], ['added', 'Recent']].map(([k, l]) => `<button class="${prefs.sort === k ? 'on' : ''}" data-act="sort" data-sort="${k}" aria-pressed="${prefs.sort === k}">${l}</button>`).join('');
      return {
        title: 'Songs',
        actions: actBtn('import', 'plus', 'Import songs'),
        html: `<div class="pad"><h1 class="large">Songs</h1>${ids.length ? pills('songs') + `<div class="seg" role="group" aria-label="Sort by">${seg}</div>` : ''}</div>`
          + (ids.length ? songRows(ids, 'songs', { details: prefs.sort === 'added' }) + `<div class="foot">${plural(ids.length, 'song')}</div>` : emptyLibrary()),
      };
    },
    albums() {
      const list = [...derived().albums.values()].sort(byText((a) => a.title));
      return {
        title: 'Albums',
        html: `<div class="pad"><h1 class="large">Albums</h1>${list.length ? `<div class="grid">${list.map(albumTile).join('')}</div>` : emptyLibrary()}</div>`,
      };
    },
    album(st) {
      const a = derived().albums.get(st.key);
      if (!a) return V.gone();
      const total = a.ids.reduce((s, id) => s + (S.tracks.get(id).duration || 0), 0);
      return {
        title: a.title,
        actions: actBtn('album-more', 'more-c', 'Album options'),
        html: `<div class="pad hero">${artHtml(a.artId)}<h1>${esc(a.title)}</h1><p class="by"><button data-nav="artist" data-name="${esc(a.artist)}">${esc(a.artist)}</button></p>
          <p class="info">${esc([a.single ? 'Single' : a.genre, a.year].filter(Boolean).join(' · '))}</p>${pills('album')}</div>
          ${songRows(a.ids, 'album', { num: !a.single, artist: a.artist, noAlbum: true })}
          <div class="foot">${plural(a.ids.length, 'song')}, ${minutes(total)}</div>`,
      };
    },
    artists() {
      const list = [...derived().artists.values()].sort(byText((a) => a.name));
      return {
        title: 'Artists',
        html: `<div class="pad"><h1 class="large">Artists</h1></div>` + (list.length ? `<div>${list.map((ar) => `<button class="listrow" data-nav="artist" data-name="${esc(ar.name)}">${artHtml(ar.artId, 'sm round')}<span>${esc(ar.name)}${icon('back', 'chev')}</span></button>`).join('')}</div>` : emptyLibrary()),
      };
    },
    artist(st) {
      const d = derived();
      const ar = d.artists.get(st.name);
      if (!ar) return V.gone();
      const albums = [...ar.albums].map((k) => d.albums.get(k)).filter((a) => a && !a.single).sort((a, b) => (b.year || '').localeCompare(a.year || '') || collator.compare(a.title, b.title));
      const ids = sortedByTitle(ar.ids.map((id) => S.tracks.get(id)));
      return {
        title: ar.name,
        actions: actBtn('artist-more', 'more-c', 'Artist options'),
        html: `<div class="pad"><h1 class="large">${esc(ar.name)}</h1>${pills('artist')}
          ${albums.length ? `<h2 class="sec">Albums</h2><div class="hscroll">${albums.map(albumTile).join('')}</div><h2 class="sec">Songs</h2>` : ''}</div>
          ${songRows(ids, 'artist')}`,
      };
    },
    playlists() {
      const smart = Object.entries(SMART).map(([k, s]) => ({ k, s, ids: s.ids() })).filter((x) => x.k === 'fav' || x.ids.length);
      const mine = S.playlists.slice().sort(byText((p) => p.name));
      const row = (attrs, art, name, sub) => `<button class="listrow" ${attrs}>${art}<span><span style="display:block;min-width:0"><span style="display:block;font-size:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${name}</span><span class="small muted">${sub}</span></span>${icon('back', 'chev')}</span></button>`;
      return {
        title: 'Playlists',
        actions: actBtn('new-playlist', 'plus', 'New playlist'),
        html: `<div class="pad"><h1 class="large">Playlists</h1></div>
          <div>
            <button class="listrow" data-act="new-playlist"><span class="art sm" style="background:var(--fill);color:var(--accent)">${icon('plus')}</span><span style="color:var(--accent);font-size:17px">New Playlist…</span></button>
            ${smart.map((x) => row(`data-nav="smart" data-id="${x.k}"`, `<span class="art sm" style="background:var(--accent);color:#fff">${icon(x.k === 'fav' ? 'heart-fill' : x.k === 'top' ? 'note' : 'playlists')}</span>`, esc(x.s.name), plural(x.ids.length, 'song'))).join('')}
            ${mine.map((p) => row(`data-nav="playlist" data-id="${p.id}"`, mosaicHtml(p.ids, 'sm'), esc(p.name), plural(p.ids.length, 'song'))).join('')}
          </div>`,
      };
    },
    playlist(st) {
      const p = S.playlists.find((x) => x.id === st.id);
      if (!p) return V.gone();
      const total = p.ids.reduce((s, id) => s + (S.tracks.get(id)?.duration || 0), 0);
      return {
        title: p.name,
        actions: actBtn('playlist-more', 'more-c', 'Playlist options'),
        html: `<div class="pad hero">${mosaicHtml(p.ids)}<h1>${esc(p.name)}</h1><p class="info">Playlist · ${plural(p.ids.length, 'song')}</p>
          ${p.ids.length ? pills('playlist') : ''}</div>
          ${p.ids.length ? songRows(p.ids, 'playlist', { ctx: 'pl:' + p.id }) + `<div class="foot">${plural(p.ids.length, 'song')}, ${minutes(total)}</div>`
          : `<div class="empty"><p>This playlist is empty.</p><button class="btn" data-act="pl-add">${icon('plus')}Add Songs</button></div>`}`,
      };
    },
    smart(st) {
      const s = SMART[st.id];
      if (!s) return V.gone();
      const ids = s.ids();
      return {
        title: s.name,
        html: `<div class="pad hero"><span class="art" style="background:var(--accent);color:#fff">${icon(st.id === 'fav' ? 'heart-fill' : 'playlists')}</span><h1>${esc(s.name)}</h1><p class="info">${plural(ids.length, 'song')}</p>${ids.length ? pills('smart') : ''}</div>`
          + (ids.length ? songRows(ids, 'smart') : `<div class="empty"><p>${st.id === 'fav' ? 'Tap the heart on a song to add it here.' : 'Nothing here yet.'}</p></div>`),
      };
    },
    search() {
      return {
        title: 'Search',
        html: `<div class="pad"><h1 class="large">Search</h1><div class="field">${icon('search')}<input type="search" id="q" placeholder="Songs, artists, albums" value="${esc(S.q)}" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="Search your library"><button class="clear" data-act="clear-q" aria-label="Clear search" ${S.q ? '' : 'hidden'}>${icon('plus')}</button></div></div><div id="results">${searchResults()}</div>`,
      };
    },
    gone() { return { title: '', html: '<div class="empty"><p>This item was removed.</p></div>' }; },
  };

  function searchResults() {
    const q = norm(S.q).trim();
    if (!q) {
      return S.tracks.size ? `<div class="empty" style="padding-top:24px">${icon('search', 'big')}<p>Search your ${plural(S.tracks.size, 'song')} by title, artist or album.</p></div>` : emptyLibrary();
    }
    const d = derived();
    const words = q.split(/\s+/);
    const hit = (...f) => { const hay = norm(f.join(' ')); return words.every((w) => hay.includes(w)); };
    const artists = [...d.artists.values()].filter((a) => hit(a.name)).sort(byText((a) => a.name)).slice(0, 6);
    const albums = [...d.albums.values()].filter((a) => !a.single && hit(a.title, a.artist)).sort(byText((a) => a.title)).slice(0, 20);
    const songs = d.tracks.filter((t) => hit(t.title, t.artist, t.album, t.albumArtist)).sort(byText((t) => t.title)).slice(0, 200).map((t) => t.id);
    if (!artists.length && !albums.length && !songs.length) return `<div class="empty"><h3>No Results</h3><p>Nothing in your library matches “${esc(S.q)}”.</p></div>`;
    return (artists.length ? `<div class="pad"><h2 class="sec">Artists</h2></div><div>${artists.map((ar) => `<button class="listrow" data-nav="artist" data-name="${esc(ar.name)}">${artHtml(ar.artId, 'sm round')}<span>${esc(ar.name)}${icon('back', 'chev')}</span></button>`).join('')}</div>` : '')
      + (albums.length ? `<div class="pad"><h2 class="sec">Albums</h2><div class="hscroll">${albums.map(albumTile).join('')}</div></div>` : '')
      + (songs.length ? `<div class="pad"><h2 class="sec">Songs</h2></div>${songRows(songs, 'search')}` : '');
  }

  // ---------------------------------------------------------------- render & navigation
  let renderedKey = '';
  function render(keepScroll = false) {
    const stack = curStack();
    const st = stack[stack.length - 1];
    const view = (V[st.v] || V.gone)(st);
    const main = $('#view');
    const y = window.scrollY;
    main.innerHTML = view.html;
    $('#bar-title').textContent = view.title || '';
    $('#bar-actions').innerHTML = view.actions || '';
    const backBtn = $('#back');
    backBtn.hidden = stack.length < 2;
    if (stack.length > 1) {
      const prev = stack[stack.length - 2];
      const pv = (V[prev.v] || V.gone)(prev);
      backBtn.querySelector('span').textContent = pv.title || 'Back';
    }
    for (const b of $$('#tabs button')) b.classList.toggle('on', b.dataset.tab === S.tab);
    hydrate(main);
    hydrate($('#bar'));
    const key = S.tab + stack.length + st.v + (st.key || st.name || st.id || '');
    if (keepScroll && key === renderedKey) window.scrollTo(0, y);
    else window.scrollTo(0, st.y || 0);
    renderedKey = key;
    onScroll();
    ensureTrap();
    if (st.v === 'search') {
      const q = $('#q');
      q.addEventListener('input', () => {
        S.q = q.value;
        $('[data-act=clear-q]').hidden = !S.q;
        $('#results').innerHTML = searchResults();
        hydrate($('#results'));
      });
    }
  }
  function nav(st) {
    const stack = curStack();
    stack[stack.length - 1].y = window.scrollY;
    stack.push(st);
    render();
  }
  function back() {
    const stack = curStack();
    if (stack.length > 1) stack.pop();
    render();
  }
  function switchTab(tab) {
    if (tab === S.tab) {
      const stack = curStack();
      if (stack.length > 1) S.stacks[tab] = [stack[0]];
      else { window.scrollTo({ top: 0, behavior: 'smooth' }); if (tab === 'search') $('#q')?.focus(); return; }
    } else curStack()[curStack().length - 1].y = window.scrollY;
    S.tab = tab;
    render();
  }
  let ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const bar = $('#bar');
      const title = $('#view .large, #view .hero h1');
      const solid = title ? title.getBoundingClientRect().bottom < bar.offsetHeight : window.scrollY > 4;
      bar.classList.toggle('solid', solid);
    });
  }
  addEventListener('scroll', onScroll, { passive: true });

  // ---------------------------------------------------------------- events
  function listIds(list) { return S.lists[list] || []; }
  function currentEntity() { const s = curStack(); return s[s.length - 1]; }

  document.addEventListener('click', async (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) { switchTab(tab.dataset.tab); return; }
    const sa = e.target.closest('[data-sa]');
    if (sa) {
      const fn = sheetFns[+sa.dataset.sa];
      await closeSheet();
      if (fn) fn.fn();
      return;
    }
    const act = e.target.closest('[data-act]');
    if (act) { handleAct(act.dataset.act, act, e); return; }
    const navEl = e.target.closest('[data-nav]');
    if (navEl) {
      const d = navEl.dataset;
      nav({ v: d.nav, key: d.key, name: d.name, id: d.id });
      return;
    }
    const row = e.target.closest('[data-play]');
    if (row) {
      Player.playList(listIds(row.dataset.play), +row.dataset.i, Player.shuffle);
    }
  });

  function handleAct(a, el) {
    const ent = currentEntity();
    switch (a) {
      case 'import': $('#file').click(); break;
      case 'settings': settingsSheet(); break;
      case 'install': installApp(); break;
      case 'hide-install': prefs.hideInstall = true; savePrefs(); render(true); break;
      case 'toggle': Player.toggle(); break;
      case 'next': if (Player.loaded !== Player.id) Player.unlock(); Player.next(); break;
      case 'prev': if (Player.loaded !== Player.id) Player.unlock(); Player.prev(); break;
      case 'open-np': openNP(); break;
      case 'close-np': closeNP(); break;
      case 'shuffle': Player.toggleShuffle(); updateNowPlaying(); break;
      case 'repeat': Player.cycleRepeat(); updateNowPlaying(); break;
      case 'sleep': sleepMenu(); break;
      case 'airplay': if (audio.webkitShowPlaybackTargetPicker) audio.webkitShowPlaybackTargetPicker(); break;
      case 'queue':
        npQueueOpen = !npQueueOpen;
        $('#np-queue').hidden = !npQueueOpen;
        $('#np-art-wrap').hidden = npQueueOpen;
        updateNowPlaying();
        break;
      case 'q-jump': Player.jump(+el.dataset.i); break;
      case 'q-remove': Player.removeAt(+el.dataset.i); renderQueue(); break;
      case 'np-fav': if (Player.track) toggleFav(Player.track); break;
      case 'np-more': if (Player.track) songMenu(Player.id, ''); break;
      case 'np-artist': if (Player.track) { closeNP(); if (S.tab !== 'library') S.tab = 'library'; nav({ v: 'artist', name: Player.track.artist || UNKNOWN_ARTIST }); } break;
      case 'song-more': songMenu(el.dataset.id, el.dataset.ctx); break;
      case 'play-all': Player.playList(listIds(el.dataset.list), 0, false); break;
      case 'shuffle-all': Player.playList(listIds(el.dataset.list), -1, true); break;
      case 'sort': prefs.sort = el.dataset.sort; savePrefs(); render(true); break;
      case 'new-playlist': newPlaylist().then((p) => { if (p) { if (S.tab !== 'playlists') switchTab('playlists'); nav({ v: 'playlist', id: p.id }); pickSongs(p); } }); break;
      case 'pl-add': { const p = S.playlists.find((x) => x.id === ent.id); if (p) pickSongs(p); break; }
      case 'clear-q': S.q = ''; render(true); $('#q')?.focus(); break;
      case 'sheet-close': closeSheet(); break;
      case 'album-more': {
        const al = derived().albums.get(ent.key);
        if (!al) break;
        actionSheet({
          head: `<div class="sheet-head">${artHtml(al.artId, 'sm')}<div><div class="t">${esc(al.title)}</div><div class="s">${esc(al.artist)}</div></div></div>`,
          actions: [
            { label: 'Play Next', icon: 'playnext', fn: () => { Player.playNext(al.ids); toast('Playing next'); } },
            { label: 'Add to Queue', icon: 'playlast', fn: () => { Player.addToQueue(al.ids); toast('Added to queue'); } },
            { label: 'Add to a Playlist…', icon: 'addlist', fn: () => addToPlaylistMenu(al.ids) },
            { label: 'Change Artwork', icon: 'image', fn: () => albumArtwork(al) },
            { label: 'Delete Album', icon: 'trash', danger: true, fn: () => confirmDelete(al.ids.slice(), `“${al.title}”`) },
          ],
        });
        break;
      }
      case 'artist-more': {
        const ar = derived().artists.get(ent.name);
        if (!ar) break;
        actionSheet({
          head: `<div class="sheet-head" style="grid-template-columns:1fr"><div class="t">${esc(ar.name)}</div><div class="s">${plural(ar.ids.length, 'song')}</div></div>`,
          actions: [
            { label: 'Play Next', icon: 'playnext', fn: () => Player.playNext(listIds('artist')) },
            { label: 'Add to Queue', icon: 'playlast', fn: () => Player.addToQueue(listIds('artist')) },
            { label: 'Add to a Playlist…', icon: 'addlist', fn: () => addToPlaylistMenu(listIds('artist')) },
          ],
        });
        break;
      }
      case 'playlist-more': {
        const p = S.playlists.find((x) => x.id === ent.id);
        if (!p) break;
        actionSheet({
          head: `<div class="sheet-head" style="grid-template-columns:1fr"><div class="t">${esc(p.name)}</div><div class="s">${plural(p.ids.length, 'song')}</div></div>`,
          actions: [
            { label: 'Add Songs', icon: 'plus', fn: () => pickSongs(p) },
            p.ids.length && { label: 'Play Next', icon: 'playnext', fn: () => Player.playNext(p.ids) },
            p.ids.length && { label: 'Add to Queue', icon: 'playlast', fn: () => Player.addToQueue(p.ids) },
            { label: 'Rename', icon: 'edit', fn: async () => { const r = await ask({ title: 'Rename Playlist', fields: [{ id: 'name', label: 'Name', value: p.name }], ok: 'Save' }); if (r && r.name) { p.name = r.name; savePlaylist(p); render(true); } } },
            { label: 'Delete Playlist', icon: 'trash', danger: true, fn: async () => {
              const ok = await ask({ title: `Delete “${p.name}”?`, message: 'The songs stay in your library.', ok: 'Delete', danger: true });
              if (!ok) return;
              S.playlists = S.playlists.filter((x) => x !== p);
              await DB.del('playlists', p.id).catch(() => {});
              back();
            } },
          ],
        });
        break;
      }
      default: break;
    }
  }

  // Multi-select song picker for adding to a playlist.
  function pickSongs(p) {
    const all = sortedByTitle(derived().tracks);
    if (!all.length) { toast('Import some songs first.'); return; }
    const chosen = new Set();
    const rowHtml = (id) => {
      const t = S.tracks.get(id);
      return `<button class="act" data-pick="${id}"><span>${artHtml(t.artId, 'sm')}<span class="tx"><div>${esc(t.title)}</div><div class="s">${esc(t.artist || UNKNOWN_ARTIST)}</div></span></span>${icon('check', 'chk')}</button>`;
    };
    openSheet(`<div class="group">
        <div class="sheet-head" style="grid-template-columns:minmax(0,1fr) auto"><div><div class="t">Add to “${esc(p.name)}”</div><div class="s" id="pick-count">Select songs</div></div><button class="btn" style="height:34px;padding:0 16px" id="pick-done">Add</button></div>
        <div class="dialog" style="padding:8px 12px 4px"><div class="field" style="margin:0">${icon('search')}<input type="search" id="pick-q" placeholder="Search" autocomplete="off"></div></div>
        <div class="pick-list" id="pick-list">${all.map(rowHtml).join('')}</div>
      </div>
      <div class="group"><button class="act center" data-act="sheet-close">Cancel</button></div>`, (panelEl) => {
      $('#pick-list', panelEl).addEventListener('click', (e) => {
        const b = e.target.closest('[data-pick]');
        if (!b) return;
        e.stopPropagation();
        const id = b.dataset.pick;
        if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
        b.classList.toggle('sel', chosen.has(id));
        $('#pick-count').textContent = chosen.size ? plural(chosen.size, 'song') + ' selected' : 'Select songs';
      });
      $('#pick-q', panelEl).addEventListener('input', (e) => {
        const q = norm(e.target.value);
        for (const b of $$('[data-pick]', panelEl)) {
          const t = S.tracks.get(b.dataset.pick);
          b.hidden = !!q && !norm(t.title + ' ' + t.artist + ' ' + t.album).includes(q);
        }
      });
      $('#pick-done', panelEl).addEventListener('click', async () => {
        const ids = all.filter((id) => chosen.has(id));
        await closeSheet();
        if (!ids.length) return;
        p.ids.push(...ids);
        p.updated = Date.now();
        savePlaylist(p);
        render(true);
        toast(`Added ${plural(ids.length, 'song')}`);
      });
    });
  }

  $('#file').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    importFiles(files);
  });
  $('#back').addEventListener('click', back);

  // drag and drop (desktop)
  let dragDepth = 0;
  addEventListener('dragenter', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
  addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    if (e.dataTransfer?.files?.length) importFiles(e.dataTransfer.files);
  });

  // keyboard (desktop / iPad keyboard)
  addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === ' ') { e.preventDefault(); Player.toggle(); }
    else if (e.key === 'ArrowRight' && e.shiftKey) Player.next();
    else if (e.key === 'ArrowLeft' && e.shiftKey) Player.prev();
    else if (e.key === 'ArrowRight' && audio.duration) setTime(Math.min(audio.duration, audio.currentTime + 10));
    else if (e.key === 'ArrowLeft' && audio.duration) setTime(Math.max(0, audio.currentTime - 10));
    else if (e.key === 'Escape') { if (!sheet.hidden) closeSheet(); else closeNP(); }
  });

  // AirPlay button (Safari only)
  if (window.WebKitPlaybackTargetAvailabilityEvent) {
    audio.addEventListener('webkitplaybacktargetavailabilitychanged', (e) => { $('#np-airplay').hidden = e.availability !== 'available'; });
  }

  // ---------------------------------------------------------------- service worker (offline + artwork URLs)
  if ('serviceWorker' in navigator && !framed && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    // A new version takes over as soon as it has downloaded (sw.js calls skipWaiting). Reload right
    // away unless music is playing; then offer a button so playback is not cut off.
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    const reloadNow = () => { if (reloading) return; reloading = true; saveState(); location.reload(); };
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      if (audio.paused) reloadNow();
      else toast('A new version is ready.', { sticky: true, action: { label: 'Update', fn: reloadNow } });
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      // Older versions left a new worker waiting; let it take over.
      if (reg.waiting) reg.waiting.postMessage('skip-waiting');
      // Check for a new version whenever the app comes back to the screen.
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => { /* offline support unavailable */ });
  }

  // ---------------------------------------------------------------- start
  (async () => {
    $('#view').innerHTML = '';
    try {
      const [tracks, playlists] = await Promise.all([DB.all('tracks'), DB.all('playlists')]);
      for (const t of tracks) if (t && t.id) S.tracks.set(t.id, t);
      S.playlists = (playlists || []).filter((p) => p && p.id).map((p) => ({ ...p, ids: (p.ids || []).filter((id) => S.tracks.has(id)) }));
    } catch (e) {
      toast('Could not open your library storage.');
    }
    changed();
    render();
    restoreState();
    updateNowPlaying();
    rescanLibrary();
    if (!DB.durable) toast('This browser is blocking storage, so songs will only last until you close the page.', { ms: 6000 });
  })();

  window.OfflineMusic = { Player, S, DB, importFiles, sleep }; // for debugging from the console
})();
