// Reads tags, embedded artwork and duration from audio files without any library.
// Supports ID3v2.2/2.3/2.4 + ID3v1 (MP3), MP4/M4A atoms, FLAC Vorbis comments + PICTURE, and WAV.
// All parsing is bounds-checked: a malformed file yields fewer fields, never an exception.
(function (global) {
  'use strict';

  const u32 = (b, p) => ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
  const u32le = (b, p) => b[p] + (b[p + 1] << 8) + (b[p + 2] << 16) + ((b[p + 3] << 24) >>> 0);
  const u16 = (b, p) => (b[p] << 8) + b[p + 1];
  const syncsafe = (b, p) => ((b[p] & 127) << 21) | ((b[p + 1] & 127) << 14) | ((b[p + 2] & 127) << 7) | (b[p + 3] & 127);
  const str = (b, p, n) => { let s = ''; for (let i = 0; i < n && p + i < b.length; i++) s += String.fromCharCode(b[p + i]); return s; };

  const decoders = {};
  function decode(bytes, label) {
    try {
      decoders[label] = decoders[label] || new TextDecoder(label);
      return decoders[label].decode(bytes);
    } catch (e) { return ''; }
  }
  const clean = (s) => (s || '').replace(/\u0000+$/g, '').split('\u0000').filter(Boolean).join(' / ').trim();
  const num = (s) => { const n = parseInt(String(s || '').split('/')[0], 10); return Number.isFinite(n) && n > 0 ? n : 0; };

  // ---------- ID3v2 ----------
  function textEnc(enc) { return enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : enc === 3 ? 'utf-8' : 'iso-8859-1'; }
  function decodeId3Text(data, enc) {
    if (enc === 1 && data.length >= 2) {
      const le = data[0] === 0xff && data[1] === 0xfe, be = data[0] === 0xfe && data[1] === 0xff;
      if (le || be) return clean(decode(data.subarray(2), le ? 'utf-16le' : 'utf-16be'));
      return clean(decode(data, 'utf-16le'));
    }
    return clean(decode(data, textEnc(enc)));
  }
  // Finds the end of a null-terminated string in the given encoding; returns index after terminator.
  function skipTerminated(b, p, enc) {
    if (enc === 1 || enc === 2) {
      for (let i = p; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return i + 2;
      return b.length;
    }
    for (let i = p; i < b.length; i++) if (b[i] === 0) return i + 1;
    return b.length;
  }
  function unsync(b) {
    const out = new Uint8Array(b.length); let j = 0;
    for (let i = 0; i < b.length; i++) { out[j++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0x00) i++; }
    return out.subarray(0, j);
  }

  function parseId3(b, out) {
    if (b.length < 10 || str(b, 0, 3) !== 'ID3') return 0;
    const ver = b[3], flags = b[5], size = syncsafe(b, 6);
    const tagEnd = Math.min(10 + size, b.length);
    let body = b.subarray(10, tagEnd);
    if (ver < 4 && (flags & 0x80)) body = unsync(body);
    let p = 0;
    if (flags & 0x40) p += ver === 4 ? syncsafe(body, 0) : u32(body, 0) + 4;
    const v2 = ver === 2, idLen = v2 ? 3 : 4, hdrLen = v2 ? 6 : 10;
    const map = v2
      ? { TT2: 'title', TP1: 'artist', TAL: 'album', TP2: 'albumArtist', TRK: 'track', TPA: 'disc', TYE: 'year', TCO: 'genre' }
      : { TIT2: 'title', TPE1: 'artist', TALB: 'album', TPE2: 'albumArtist', TRCK: 'track', TPOS: 'disc', TYER: 'year', TDRC: 'year', TCON: 'genre' };
    while (p + hdrLen <= body.length) {
      const id = str(body, p, idLen);
      if (!/^[A-Z0-9]+$/.test(id)) break;
      const fsize = v2 ? (body[p + 3] << 16) + (body[p + 4] << 8) + body[p + 5]
        : ver === 4 ? syncsafe(body, p + 4) : u32(body, p + 4);
      const fflags = v2 ? 0 : body[p + 9];
      p += hdrLen;
      if (fsize <= 0 || p + fsize > body.length) break;
      let data = body.subarray(p, p + fsize);
      p += fsize;
      if (ver === 4) {
        if (fflags & 0x0c) continue; // compressed or encrypted
        if (fflags & 0x01) data = data.subarray(4); // data-length indicator precedes the frame data
        if (fflags & 0x02) data = unsync(data);
      }
      if (!data.length) continue;
      if (map[id]) {
        const v = decodeId3Text(data.subarray(1), data[0]);
        if (v && !out[map[id]]) out[map[id]] = v;
      } else if ((id === 'APIC' || id === 'PIC') && !out.picture) {
        const enc = data[0];
        let q, mime;
        if (v2) { mime = 'image/' + str(data, 1, 3).toLowerCase().replace('jpg', 'jpeg'); q = 4; }
        else { const e = skipTerminated(data, 1, 0); mime = str(data, 1, e - 2) || 'image/jpeg'; q = e; }
        q = skipTerminated(data, q + 1, enc); // picture type byte, then description
        if (q < data.length) out.picture = { mime: mime.includes('/') ? mime : 'image/' + mime, data: data.slice(q) };
      }
    }
    return tagEnd;
  }

  function parseId3v1(b, out) {
    if (b.length < 128) return;
    const p = b.length - 128;
    if (str(b, p, 3) !== 'TAG') return;
    const f = (o, n) => clean(decode(b.subarray(p + o, p + o + n), 'iso-8859-1'));
    out.title = out.title || f(3, 30);
    out.artist = out.artist || f(33, 30);
    out.album = out.album || f(63, 30);
    out.year = out.year || f(93, 4);
    if (!out.track && b[p + 125] === 0 && b[p + 126]) out.track = String(b[p + 126]);
  }

  // ---------- MP3 duration ----------
  const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  function mp3Duration(b, start) {
    const limit = Math.min(b.length - 4, start + 65536);
    for (let p = start; p < limit; p++) {
      if (b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) continue;
      const ver = (b[p + 1] >> 3) & 3, layer = (b[p + 1] >> 1) & 3;
      const bri = b[p + 2] >> 4, sri = (b[p + 2] >> 2) & 3, mono = (b[p + 3] >> 6) === 3;
      if (ver === 1 || layer !== 1 || bri === 0 || bri === 15 || sri === 3) continue;
      const sr = SR[ver][sri], spf = ver === 3 ? 1152 : 576;
      const bitrate = (ver === 3 ? BR1 : BR2)[bri] * 1000;
      const side = ver === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
      // Require the next frame header right where this frame ends, so random bytes are not taken for audio.
      const frameLen = Math.floor(((ver === 3 ? 144 : 72) * bitrate) / sr) + ((b[p + 2] >> 1) & 1);
      const q = p + frameLen;
      if (q + 1 < b.length && (b[q] !== 0xff || (b[q + 1] & 0xe0) !== 0xe0)) continue;
      const x = p + 4 + side, tag = str(b, x, 4);
      if ((tag === 'Xing' || tag === 'Info') && (u32(b, x + 4) & 1)) return (u32(b, x + 8) * spf) / sr;
      if (str(b, p + 36, 4) === 'VBRI') return (u32(b, p + 36 + 14) * spf) / sr;
      let end = b.length;
      if (str(b, b.length - 128, 3) === 'TAG') end -= 128;
      return ((end - p) * 8) / bitrate;
    }
    return 0;
  }

  // ---------- MP4 / M4A ----------
  function boxes(b, start, end, cb) {
    let p = start;
    while (p + 8 <= end) {
      let size = u32(b, p), hdr = 8;
      const type = str(b, p + 4, 4);
      if (size === 1) { size = u32(b, p + 8) * 4294967296 + u32(b, p + 12); hdr = 16; }
      else if (size === 0) size = end - p;
      if (size < hdr || p + size > end) break;
      if (cb(type, p + hdr, p + size) === false) break;
      p += size;
    }
  }
  function parseMp4(b, out) {
    if (str(b, 4, 4) !== 'ftyp') return false;
    const items = {
      '\xa9nam': 'title', '\xa9ART': 'artist', '\xa9alb': 'album', 'aART': 'albumArtist',
      '\xa9day': 'year', '\xa9gen': 'genre',
    };
    const ilst = (s, e) => boxes(b, s, e, (type, is, ie) => {
      boxes(b, is, ie, (dt, ds, de) => {
        if (dt !== 'data' || de - ds < 8) return;
        const kind = u32(b, ds) & 0xffffff, v = b.subarray(ds + 8, de);
        if (items[type] && !out[items[type]]) out[items[type]] = clean(decode(v, 'utf-8'));
        else if (type === 'trkn' && v.length >= 4) out.track = String(u16(v, 2));
        else if (type === 'disk' && v.length >= 4) out.disc = String(u16(v, 2));
        else if (type === 'covr' && !out.picture) out.picture = { mime: kind === 14 ? 'image/png' : 'image/jpeg', data: v.slice() };
        return false;
      });
    });
    const meta = (s, e) => boxes(b, s + 4, e, (t, cs, ce) => { if (t === 'ilst') ilst(cs, ce); });
    boxes(b, 0, b.length, (t, s, e) => {
      if (t !== 'moov') return;
      boxes(b, s, e, (t2, s2, e2) => {
        if (t2 === 'mvhd') {
          const v1 = b[s2] === 1;
          const scale = u32(b, s2 + (v1 ? 20 : 12));
          const dur = v1 ? u32(b, s2 + 24) * 4294967296 + u32(b, s2 + 28) : u32(b, s2 + 16);
          if (scale) out.duration = dur / scale;
        } else if (t2 === 'udta') boxes(b, s2, e2, (t3, s3, e3) => { if (t3 === 'meta') meta(s3, e3); });
        else if (t2 === 'meta') meta(s2, e2);
      });
      return false;
    });
    return true;
  }

  // ---------- FLAC ----------
  function parseFlac(b, start, out) {
    if (str(b, start, 4) !== 'fLaC') return false;
    let p = start + 4;
    const keys = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist', 'ALBUM ARTIST': 'albumArtist', TRACKNUMBER: 'track', DISCNUMBER: 'disc', DATE: 'year', GENRE: 'genre' };
    while (p + 4 <= b.length) {
      const last = b[p] & 0x80, type = b[p] & 0x7f, len = (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
      const s = p + 4, e = s + len;
      if (e > b.length) break;
      if (type === 0 && len >= 18) {
        const rate = (b[s + 10] << 12) | (b[s + 11] << 4) | (b[s + 12] >> 4);
        const total = (b[s + 13] & 0x0f) * 4294967296 + u32(b, s + 14);
        if (rate) out.duration = total / rate;
      } else if (type === 4) {
        let q = s + 4 + u32le(b, s);
        const n = u32le(b, q); q += 4;
        for (let i = 0; i < n && q + 4 <= e; i++) {
          const l = u32le(b, q); q += 4;
          const kv = decode(b.subarray(q, Math.min(q + l, e)), 'utf-8'); q += l;
          const eq = kv.indexOf('=');
          const k = keys[kv.slice(0, eq).toUpperCase()];
          if (k && !out[k]) out[k] = kv.slice(eq + 1).trim();
        }
      } else if (type === 6 && !out.picture) {
        let q = s + 4;
        const ml = u32(b, q); const mime = str(b, q + 4, ml); q += 4 + ml;
        const dl = u32(b, q); q += 4 + dl + 16;
        const pl = u32(b, q); q += 4;
        if (q + pl <= e) out.picture = { mime: mime || 'image/jpeg', data: b.slice(q, q + pl) };
      }
      p = e;
      if (last) break;
    }
    return true;
  }

  // ---------- WAV ----------
  function parseWav(b, out) {
    if (str(b, 0, 4) !== 'RIFF' || str(b, 8, 4) !== 'WAVE') return false;
    let byteRate = 0;
    boxesLE(b, 12, (id, s, size) => {
      if (id === 'fmt ') byteRate = u32le(b, s + 8);
      else if (id === 'data' && byteRate) out.duration = size / byteRate;
    });
    return true;
  }
  function boxesLE(b, p, cb) {
    while (p + 8 <= b.length) {
      const id = str(b, p, 4), size = u32le(b, p + 4);
      cb(id, p + 8, Math.min(size, b.length - p - 8));
      p += 8 + size + (size & 1);
    }
  }

  /** Returns { title, artist, album, albumArtist, track, disc, year, genre, duration, picture } (fields optional). */
  function readTags(buffer) {
    const b = new Uint8Array(buffer);
    const out = {};
    try {
      if (parseMp4(b, out) || parseWav(b, out)) { /* done */ }
      else {
        const after = parseId3(b, out);
        if (!parseFlac(b, after, out)) {
          parseId3v1(b, out);
          out.duration = mp3Duration(b, after);
        }
      }
    } catch (e) { /* malformed metadata: keep what we have */ }
    out.trackNo = num(out.track);
    out.discNo = num(out.disc);
    out.year = (String(out.year || '').match(/\d{4}/) || [''])[0];
    out.genre = String(out.genre || '').replace(/^\((\d+)\)$/, '');
    return out;
  }

  global.AudioTags = { readTags };
})(self);
