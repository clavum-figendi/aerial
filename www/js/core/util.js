// Small shared helpers: safe HTML templating, text matching, audio encoding, language names.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
class Raw {
  constructor(value) { this.value = value; }
  toString() { return this.value; }
}
const render = (v) =>
  v instanceof Raw ? v.value
  : Array.isArray(v) ? v.map(render).join('')
  : v == null || v === false ? ''
  : String(v).replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** Tagged template that escapes every interpolation unless it is itself `html`/`raw` output. */
export const html = (strings, ...values) =>
  new Raw(strings.reduce((out, s, i) => out + s + (i < values.length ? render(values[i]) : ''), ''));
export const raw = (value) => new Raw(value);
export const $ = (selector, root = document) => root.querySelector(selector);

/** Only http(s) links from third-party data are ever placed in href/src. */
export const safeUrl = (url) => (/^https?:\/\//i.test(url ?? '') ? url : '');

export const debounce = (fn, ms) => {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(fn, ms, ...args); };
};
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Lowercase, strip diacritics, punctuation and "(feat. …)/[Remastered]" decorations. */
export const normalize = (text) =>
  String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[([](feat|ft|with|remaster|radio edit|live|explicit|clean)[^)\]]*[)\]]/g, ' ')
    .replace(/\b(feat|ft)\.? .*$/, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export const tokens = (text) => normalize(text).split(' ').filter(Boolean);

/** Sørensen–Dice overlap of word sets, 0..1. */
export function similarity(a, b) {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return (2 * shared) / (ta.size + tb.size);
}

/** Pick the candidate whose fields best match the wanted strings; null below `min`. */
export function bestMatch(candidates, wanted, fields, min = 0.55) {
  let best = null;
  let bestScore = min;
  for (const candidate of candidates ?? []) {
    const score = wanted.reduce((sum, want, i) => sum + similarity(want, fields[i](candidate)), 0) / wanted.length;
    if (score > bestScore) [best, bestScore] = [candidate, score];
  }
  return best;
}

/** Stable hue (0..359) from a string, for artwork fallbacks and speaker colours. */
export function hue(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h % 360;
}

/** 16-bit PCM mono WAV blob from float samples. */
export function encodeWav(samples, sampleRate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, clamp(samples[i], -1, 1) * 0x7fff, true);
  return new Blob([view], { type: 'audio/wav' });
}

export const rms = (samples) => {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (samples.length || 1));
};

/** Languages Whisper understands (ISO 639-1 where one exists). */
export const LANGS = 'en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue'.split(' ');

const displayNames = new Map();
export function langName(code, locale = navigator.language) {
  if (!code) return '';
  try {
    if (!displayNames.has(locale)) displayNames.set(locale, new Intl.DisplayNames([locale], { type: 'language' }));
    return displayNames.get(locale).of(code === 'jw' ? 'jv' : code) ?? code;
  } catch {
    return code;
  }
}

let englishNames;
/** Map an English language name ("german") or code to a code; remote Whisper APIs return names. */
export function langCode(nameOrCode) {
  const key = String(nameOrCode ?? '').toLowerCase();
  if (LANGS.includes(key)) return key;
  englishNames ??= new Map(LANGS.map((code) => [langName(code, 'en').toLowerCase(), code]));
  return englishNames.get(key) ?? '';
}

export const clock = (seconds) => {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
