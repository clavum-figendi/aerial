// Reads in-stream metadata (ICY "StreamTitle", Ogg/Vorbis comments) by sampling the stream briefly
// at intervals instead of holding a second connection open.

import { xfetch, getJSON } from '../core/net.js';

const AD_TITLE = /\b(advert(isement|ising)?s?|commercial( break)?|ad ?break|spot ?block|werbung|werbeblock|publicit[eé]|publicidad|pubblicit[aà]|reclame|sponsor(ed)? message)\b/i;
const MAX_SCAN = 96 * 1024;

const decode = (bytes) => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
};

const indexOf = (haystack, needle, from = 0) => {
  outer: for (let i = from; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if ((haystack[i + j] | 0x20) !== needle[j]) continue outer;
    return i;
  }
  return -1;
};
const ascii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const STREAM_TITLE = ascii("streamtitle='");
const VORBIS = { title: ascii('title='), artist: ascii('artist=') };

/** "Artist - Title" → parts; anything else is kept whole as `title` (often a programme name). */
export function splitTitle(text) {
  const clean = text.replace(/\s+/g, ' ').trim();
  const cut = clean.search(/ [-–—] /);
  return cut > 0 ? { artist: clean.slice(0, cut).trim(), title: clean.slice(cut + 3).trim() } : { artist: '', title: clean };
}

/** Metadata object from plain now-playing text. */
const fromText = (text) => ({ ...splitTitle(text), text: text.trim(), ad: AD_TITLE.test(text) ? { durationSec: 0 } : null });

/** Parse an ICY metadata block such as `StreamTitle='A - B';StreamUrl='';adw_ad='true';durationMilliseconds='30000';`. */
export function parseIcy(block) {
  const fields = {};
  for (const [, key, value] of block.matchAll(/(\w+)='(.*?)';/gs)) fields[key.toLowerCase()] = value;
  const text = (fields.streamtitle ?? '').trim();
  const isAd = fields.adw_ad === 'true' || /^(ad|advert)/i.test(fields.insertiontype ?? '') || AD_TITLE.test(text);
  return {
    ...splitTitle(text),
    text,
    ad: isAd ? { durationSec: Number(fields.durationmilliseconds) / 1000 || 0 } : null,
  };
}

function parseVorbis(bytes) {
  const out = {};
  for (const [key, needle] of Object.entries(VORBIS)) {
    const at = indexOf(bytes, needle);
    if (at < 4) continue;
    const length = new DataView(bytes.buffer, bytes.byteOffset + at - 4, 4).getUint32(0, true) - needle.length;
    if (length > 0 && length < 512 && at + needle.length + length <= bytes.length) {
      out[key] = decode(bytes.subarray(at + needle.length, at + needle.length + length));
    }
  }
  return out.title ? fromText(out.artist ? `${out.artist} - ${out.title}` : out.title) : null;
}

/** Timed ID3 tag from an HLS segment → metadata (TIT2 title, TPE1 artist), or null. */
export function parseId3(bytes) {
  if (bytes.length < 20 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null;
  const syncsafe = (at) => ((bytes[at] & 0x7f) << 21) | ((bytes[at + 1] & 0x7f) << 14) | ((bytes[at + 2] & 0x7f) << 7) | (bytes[at + 3] & 0x7f);
  const plain = (at) => new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0);
  const end = Math.min(bytes.length, 10 + syncsafe(6));
  const frames = {};
  for (let at = 10; at + 10 <= end; ) {
    const id = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const size = bytes[3] >= 4 ? syncsafe(at + 4) : plain(at + 4);
    if (!size || !/^[A-Z0-9]{4}$/.test(id)) break;
    if (id === 'TIT2' || id === 'TPE1') {
      const encoding = ['iso-8859-1', 'utf-16', 'utf-16be', 'utf-8'][bytes[at + 10]] ?? 'utf-8';
      frames[id] = new TextDecoder(encoding).decode(bytes.subarray(at + 11, at + 10 + size)).replace(/\0+$/, '').trim();
    }
    at += 10 + size;
  }
  return frames.TIT2 ? fromText(frames.TPE1 ? `${frames.TPE1} - ${frames.TIT2}` : frames.TIT2) : null;
}

/**
 * Now-playing text from the server's public status page (Icecast JSON, SHOUTcast v2), for streams
 * that carry no in-band metadata or hide it from web pages.
 */
export async function sampleStatus(url, signal) {
  const { origin, pathname, searchParams } = new URL(url);
  const icecast = await getJSON(`${origin}/status-json.xsl`, { signal }).catch(() => null);
  const mounts = [icecast?.icestats?.source].flat().filter(Boolean);
  const mount = mounts.find((m) => m.listenurl?.endsWith(pathname)) ?? (mounts.length === 1 ? mounts[0] : null);
  if (mount) {
    const text = mount.artist && mount.title ? `${mount.artist} - ${mount.title}` : mount.title ?? mount.yp_currently_playing ?? '';
    return { meta: text ? fromText(text) : null, headers: { name: mount.server_name ?? '', genre: mount.genre ?? '', description: mount.server_description ?? '', url: mount.server_url ?? '' } };
  }
  const sid = searchParams.get('sid') ?? pathname.match(/\/stream\/(\d+)/)?.[1] ?? 1;
  const stats = await getJSON(`${origin}/stats?json=1&sid=${sid}`, { signal });
  return { meta: stats.songtitle ? fromText(stats.songtitle) : null, headers: { name: stats.servertitle ?? '', genre: stats.servergenre ?? '', description: '', url: stats.serverurl ?? '' } };
}

// SomaFM publishes the latest artist and song, avoiding a second audio connection.
export async function sampleSoma(channel, signal) {
  const { songs } = await getJSON(`https://somafm.com/songs/${encodeURIComponent(channel)}.json`, { signal });
  const song = songs?.[0];
  if (!song?.title || !song.artist) return null;
  return { headers: {}, meta: { artist: song.artist, title: song.title, text: `${song.artist} - ${song.title}` } };
}

/** One sampling pass. Resolves { meta, headers } (meta is null if the stream carries none). */
export async function sampleMetadata(url, signal) {
  const response = await xfetch(url, { headers: { 'Icy-MetaData': '1' }, cache: 'no-store', signal });
  if (!response.ok || !response.body) throw new Error(`Stream answered ${response.status}`);
  const header = (name) => response.headers.get(name) ?? '';
  const headers = { name: header('icy-name'), genre: header('icy-genre'), description: header('icy-description'), url: header('icy-url') };
  const metaint = Number(header('icy-metaint'));
  const ogg = /ogg|opus/i.test(header('content-type'));
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      const need = metaint ? metaint + 1 : MAX_SCAN;
      if (size < need && !(ogg && size > 8192)) continue;
      const bytes = new Uint8Array(size);
      for (let i = 0, at = 0; i < chunks.length; at += chunks[i++].length) bytes.set(chunks[i], at);
      if (metaint) {
        const length = bytes[metaint] * 16;
        if (size < metaint + 1 + length) continue;
        return { headers, meta: length ? parseIcy(decode(bytes.subarray(metaint + 1, metaint + 1 + length)).replace(/\0+$/, '')) : null };
      }
      if (ogg) return { headers, meta: parseVorbis(bytes) };
      // Server honoured Icy-MetaData but hid the interval header (CORS): find the block by signature.
      const at = indexOf(bytes, STREAM_TITLE);
      const end = at < 0 ? -1 : bytes.indexOf(0, at);
      return { headers, meta: at >= 0 ? parseIcy(decode(bytes.subarray(at, end < 0 ? Math.min(size, at + 4080) : end))) : null };
    }
    return { headers, meta: null };
  } finally {
    reader.cancel().catch(() => {});
  }
}

const SWITCH_AFTER = 2; // empty or failed samples before trying the status page instead
const GIVE_UP_AFTER = 4;

/**
 * Polls for now-playing metadata: in-band first, the server's status page when the stream carries
 * none. Calls onMeta only when the text changes, onHeaders once.
 */
export class MetadataWatcher {
  constructor(url, { onMeta, onHeaders, onUnavailable, somaChannel, intervalMs = 12000 }) {
    Object.assign(this, { url, onMeta, onHeaders, onUnavailable, somaChannel, intervalMs });
    this.abort = new AbortController();
    this.last = null;
    this.run();
  }

  async run() {
    let sample = this.somaChannel ? (_, signal) => sampleSoma(this.somaChannel, signal) : sampleMetadata;
    let misses = 0;
    let sentHeaders = false;
    while (!this.abort.signal.aborted) {
      const result = await sample(this.url, AbortSignal.any([this.abort.signal, AbortSignal.timeout(10000)])).catch(() => null);
      if (this.abort.signal.aborted) return;
      if (result && !sentHeaders && Object.values(result.headers).some(Boolean)) { sentHeaders = true; this.onHeaders?.(result.headers); }
      if (result?.meta) {
        misses = 0;
        if (result.meta.text !== this.last) { this.last = result.meta.text; this.onMeta(result.meta); }
      } else if (++misses >= SWITCH_AFTER && sample !== sampleStatus) {
        sample = sample === sampleMetadata ? sampleStatus : sampleMetadata;
        misses = 0;
        continue;
      } else if (misses >= GIVE_UP_AFTER) return this.onUnavailable?.();
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, this.intervalMs);
        this.abort.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }
  }

  stop() {
    this.abort.abort();
  }
}
