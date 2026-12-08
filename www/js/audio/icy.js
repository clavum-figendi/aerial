// Reads in-stream metadata (ICY "StreamTitle", Ogg/Vorbis comments) by sampling the stream briefly
// at intervals instead of holding a second connection open.

import { xfetch } from '../core/net.js';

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
  const cut = clean.indexOf(' - ');
  return cut > 0 ? { artist: clean.slice(0, cut).trim(), title: clean.slice(cut + 3).trim() } : { artist: '', title: clean };
}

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
  if (!out.title) return null;
  const text = out.artist ? `${out.artist} - ${out.title}` : out.title;
  return { artist: out.artist ?? '', title: out.title, text, ad: AD_TITLE.test(text) ? { durationSec: 0 } : null };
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

/** Polls a stream for metadata; calls onMeta only when the text changes, onHeaders once. */
export class MetadataWatcher {
  constructor(url, { onMeta, onHeaders, onUnavailable, intervalMs = 12000 }) {
    Object.assign(this, { url, onMeta, onHeaders, onUnavailable, intervalMs });
    this.abort = new AbortController();
    this.last = null;
    this.run();
  }

  async run() {
    let failures = 0;
    let sentHeaders = false;
    while (!this.abort.signal.aborted) {
      try {
        const { meta, headers } = await sampleMetadata(this.url, AbortSignal.any([this.abort.signal, AbortSignal.timeout(10000)]));
        failures = 0;
        if (!sentHeaders) { sentHeaders = true; this.onHeaders?.(headers); }
        if (meta && meta.text !== this.last) { this.last = meta.text; this.onMeta(meta); }
      } catch {
        if (this.abort.signal.aborted) return;
        if (++failures >= 3) return this.onUnavailable?.();
      }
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
