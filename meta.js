// Reads tags, embedded artwork and duration from audio files without any library.
// Supports MP3 (ID3v2.2/2.3/2.4 + ID3v1), M4A/MP4 atoms, FLAC, Ogg Opus / Ogg Vorbis
// (including METADATA_BLOCK_PICTURE cover art, as written by yt-dlp and similar tools) and WAV.
// Only the parts of the file that hold metadata are read, so very large files use little memory.
// All parsing is bounds-checked: a malformed file yields fewer fields, never an exception.
(function (global) {
  'use strict';

  const MAX_META = 48 * 1024 * 1024; // never read more than this much metadata
  const u32 = (b, p) => ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
  const u32le = (b, p) => b[p] + (b[p + 1] << 8) + (b[p + 2] << 16) + ((b[p + 3] << 24) >>> 0);
  const u16 = (b, p) => (b[p] << 8) + b[p + 1];
  const u16le = (b, p) => b[p] + (b[p + 1] << 8);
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
  function concat(parts) {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function base64Bytes(s) {
    try {
      const bin = atob(String(s).replace(/[^A-Za-z0-9+/=]/g, ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (e) { return null; }
  }
  // Signal that a parser ran past the bytes it was given and needs more of the file.
  const MORE = 'more';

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
  const id3Size = (b) => (b.length >= 10 && str(b, 0, 3) === 'ID3' ? 10 + syncsafe(b, 6) + (b[5] & 0x10 ? 10 : 0) : 0);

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

  function parseId3v1(tail, out) {
    if (tail.length < 128) return false;
    const p = tail.length - 128;
    if (str(tail, p, 3) !== 'TAG') return false;
    const f = (o, n) => clean(decode(tail.subarray(p + o, p + o + n), 'iso-8859-1'));
    out.title = out.title || f(3, 30);
    out.artist = out.artist || f(33, 30);
    out.album = out.album || f(63, 30);
    out.year = out.year || f(93, 4);
    if (!out.track && tail[p + 125] === 0 && tail[p + 126]) out.track = String(tail[p + 126]);
    return true;
  }

  // ---------- MP3 duration ----------
  const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  // b holds the file from offset 0; fileEnd is where audio data ends in the whole file.
  function mp3Duration(b, start, fileEnd) {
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
      return ((fileEnd - p) * 8) / bitrate;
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
  }
  // Reads only the top-level 'moov' box (where tags live), wherever it is in the file.
  async function readMp4(read, size, out) {
    let p = 0;
    const parts = [];
    while (p + 8 <= size) {
      const h = await read(p, 16);
      if (h.length < 8) break;
      let len = u32(h, 0), hdr = 8;
      const type = str(h, 4, 4);
      if (len === 1) { len = u32(h, 8) * 4294967296 + u32(h, 12); hdr = 16; }
      else if (len === 0) len = size - p;
      if (len < hdr) break;
      if (type === 'moov') {
        if (len <= MAX_META) parts.push(await read(p, len));
        break;
      }
      p += len;
    }
    if (parts.length) parseMp4(concat(parts), out);
  }

  // ---------- Vorbis comments (FLAC and Ogg) ----------
  const VC_KEYS = {
    TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist', 'ALBUM ARTIST': 'albumArtist',
    TRACKNUMBER: 'track', DISCNUMBER: 'disc', DATE: 'year', YEAR: 'year', GENRE: 'genre',
  };
  // FLAC PICTURE structure (big-endian); also the payload of METADATA_BLOCK_PICTURE.
  function flacPicture(b, s, e) {
    let q = s + 4;
    if (q + 4 > e) return null;
    const ml = u32(b, q); const mime = str(b, q + 4, ml); q += 4 + ml;
    if (q + 4 > e) return null;
    const dl = u32(b, q); q += 4 + dl + 16;
    if (q + 4 > e) return null;
    const pl = u32(b, q); q += 4;
    if (!pl || q + pl > e) return null;
    return { mime: mime && mime !== '-->' ? mime : 'image/jpeg', data: b.slice(q, q + pl) };
  }
  function vorbisComments(b, s, e, out) {
    if (s + 4 > e) return;
    let q = s + 4 + u32le(b, s);
    if (q + 4 > e) return;
    const n = u32le(b, q); q += 4;
    let coverMime = '';
    for (let i = 0; i < n && q + 4 <= e; i++) {
      const l = u32le(b, q); q += 4;
      if (q + l > e) break;
      const raw = b.subarray(q, q + l); q += l;
      let eq = raw.indexOf(61); // '='
      if (eq < 0) continue;
      const key = decode(raw.subarray(0, eq), 'utf-8').toUpperCase();
      if (key === 'METADATA_BLOCK_PICTURE') {
        if (out.picture) continue;
        const bytes = base64Bytes(decode(raw.subarray(eq + 1), 'utf-8'));
        const pic = bytes && flacPicture(bytes, 0, bytes.length);
        if (pic) out.picture = pic;
      } else if (key === 'COVERART') {
        if (out.picture) continue;
        const bytes = base64Bytes(decode(raw.subarray(eq + 1), 'utf-8'));
        if (bytes && bytes.length) out.picture = { mime: coverMime || 'image/jpeg', data: bytes };
      } else if (key === 'COVERARTMIME') {
        coverMime = decode(raw.subarray(eq + 1), 'utf-8');
        if (out.picture) out.picture.mime = coverMime;
      } else if (VC_KEYS[key] && !out[VC_KEYS[key]]) {
        out[VC_KEYS[key]] = decode(raw.subarray(eq + 1), 'utf-8').trim();
      }
    }
  }

  // ---------- FLAC ----------
  function parseFlac(b, start, out) {
    let p = start + 4;
    while (true) {
      if (p + 4 > b.length) return MORE;
      const last = b[p] & 0x80, type = b[p] & 0x7f, len = (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
      const s = p + 4, e = s + len;
      if (e > b.length) return MORE;
      if (type === 0 && len >= 18) {
        const rate = (b[s + 10] << 12) | (b[s + 11] << 4) | (b[s + 12] >> 4);
        const total = (b[s + 13] & 0x0f) * 4294967296 + u32(b, s + 14);
        if (rate) out.duration = total / rate;
      } else if (type === 4) vorbisComments(b, s, e, out);
      else if (type === 6 && !out.picture) out.picture = flacPicture(b, s, e);
      p = e;
      if (last) return true;
    }
  }

  // ---------- Ogg (Opus, Vorbis) ----------
  // Collects the first `want` packets of the first logical stream. Returns MORE if the bytes run out first.
  function oggPackets(b, want) {
    const packets = [];
    let cur = [], p = 0, serial = null;
    while (packets.length < want) {
      if (p + 27 > b.length) return MORE;
      if (str(b, p, 4) !== 'OggS') return packets;
      const nseg = b[p + 26];
      if (p + 27 + nseg > b.length) return MORE;
      let dataLen = 0;
      for (let i = 0; i < nseg; i++) dataLen += b[p + 27 + i];
      let q = p + 27 + nseg;
      if (q + dataLen > b.length) return MORE;
      const s = u32le(b, p + 14);
      if (serial === null) serial = s;
      if (s === serial) {
        for (let i = 0; i < nseg; i++) {
          const l = b[p + 27 + i];
          cur.push(b.subarray(q, q + l));
          q += l;
          if (l < 255) { packets.push(concat(cur)); cur = []; if (packets.length >= want) break; }
        }
      }
      p += 27 + nseg + dataLen;
    }
    packets.serial = serial;
    return packets;
  }
  function parseOgg(b, out) {
    const packets = oggPackets(b, 2);
    if (packets === MORE) return MORE;
    if (!packets.length) return null;
    const id = packets[0];
    const info = { serial: packets.serial, preSkip: 0, rate: 0 };
    let tags = packets[1], off = 0;
    if (str(id, 0, 8) === 'OpusHead') {
      info.preSkip = u16le(id, 10); info.rate = 48000;
      if (tags && str(tags, 0, 8) === 'OpusTags') off = 8; else tags = null;
    } else if (id[0] === 1 && str(id, 1, 6) === 'vorbis') {
      info.rate = u32le(id, 12);
      if (tags && tags[0] === 3 && str(tags, 1, 6) === 'vorbis') off = 7; else tags = null;
    } else return null;
    if (tags) vorbisComments(tags, off, tags.length, out);
    return info;
  }
  // Duration from the granule position of the last page of the stream.
  function oggDuration(tail, info) {
    if (!info || !info.rate) return 0;
    for (let p = tail.length - 27; p >= 0; p--) {
      if (tail[p] !== 0x4f || str(tail, p, 4) !== 'OggS') continue;
      if (u32le(tail, p + 14) !== info.serial) continue;
      const lo = u32le(tail, p + 6), hi = u32le(tail, p + 10);
      if (lo === 0xffffffff && hi === 0xffffffff) continue;
      const granule = hi * 4294967296 + lo;
      return Math.max(0, (granule - info.preSkip) / info.rate);
    }
    return 0;
  }

  // ---------- WAV ----------
  function parseWav(b, out) {
    let byteRate = 0;
    let p = 12;
    while (p + 8 <= b.length) {
      const id = str(b, p, 4), size = u32le(b, p + 4);
      if (id === 'fmt ') byteRate = u32le(b, p + 16);
      else if (id === 'data') { if (byteRate) out.duration = size / byteRate; break; }
      p += 8 + size + (size & 1);
    }
  }

  function finish(out) {
    out.trackNo = num(out.track);
    out.discNo = num(out.disc);
    out.year = (String(out.year || '').match(/\d{4}/) || [''])[0];
    out.genre = String(out.genre || '').replace(/^\((\d+)\)$/, '');
    for (const k of ['title', 'artist', 'album', 'albumArtist']) if (out[k]) out[k] = String(out[k]).trim();
    return out;
  }

  /**
   * Reads metadata from a File/Blob. Resolves to
   * { title, artist, album, albumArtist, trackNo, discNo, year, genre, duration, picture: { mime, data } }
   * (fields optional). Never rejects.
   */
  async function readTagsFromBlob(blob) {
    const size = blob.size;
    const read = async (at, n) => new Uint8Array(await blob.slice(at, Math.min(size, at + n)).arrayBuffer());
    // Re-reads a growing prefix of the file until the parser has everything it needs.
    async function grow(first, parse) {
      let n = first, head = await read(0, n), r;
      for (;;) {
        const tmp = {};
        r = parse(head, tmp);
        if (r !== MORE || n >= size || n >= MAX_META) return { r, tags: tmp, head };
        n = Math.min(size, MAX_META, n * 4);
        head = await read(0, n);
      }
    }
    let out = {};
    try {
      const head = await read(0, 64 * 1024);
      if (str(head, 4, 4) === 'ftyp') {
        await readMp4(read, size, out);
      } else if (str(head, 0, 4) === 'RIFF' && str(head, 8, 4) === 'WAVE') {
        parseWav(head, out);
      } else if (str(head, 0, 4) === 'OggS') {
        const g = await grow(256 * 1024, parseOgg);
        out = g.tags;
        if (g.r && g.r !== MORE) out.duration = oggDuration(await read(Math.max(0, size - 128 * 1024), 128 * 1024), g.r);
      } else {
        const tagLen = id3Size(head);
        const first = Math.max(256 * 1024, tagLen + 128 * 1024);
        const g = await grow(first, (b, o) => {
          const after = parseId3(b, o);
          if (tagLen && b.length < Math.min(size, tagLen + 4096)) return MORE;
          if (str(b, after, 4) === 'fLaC') return parseFlac(b, after, o) === MORE ? MORE : 'flac';
          o.__start = after;
          return 'mp3';
        });
        out = g.tags;
        if (g.r === 'mp3') {
          const start = out.__start;
          const tail = await read(Math.max(0, size - 128), 128);
          const hasV1 = parseId3v1(tail, out);
          out.duration = mp3Duration(g.head, start, size - (hasV1 ? 128 : 0));
        }
        delete out.__start;
      }
    } catch (e) { /* malformed metadata: keep what we have */ }
    return finish(out);
  }

  global.AudioTags = { readTagsFromBlob };
})(self);
