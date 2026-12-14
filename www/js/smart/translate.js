// Text translation behind one function. Default needs no key; every provider is swappable.

import { settings } from '../core/store.js';
import { getJSON, postJSON, query } from '../core/net.js';
import { langName } from '../core/util.js';
import { chat } from './llm.js';
import { speechWorker } from './stt.js';

/**
 * Provider in use. "auto" resolves to Whisper's own translation when the target is English and
 * speech runs on-device; otherwise it stays "auto", meaning the free chain in `translate` below.
 */
export function translatorInUse() {
  if (!['auto', 'whisper'].includes(settings.translator)) return settings.translator;
  if (settings.targetLang === 'en' && settings.stt === 'local' && !settings.sttModel.endsWith('-turbo')) return 'whisper';
  return settings.translator === 'whisper' ? 'local' : 'auto';
}

/** Split at sentence ends into pieces no longer than `limit` characters. */
function pieces(text, limit) {
  const out = [];
  let current = '';
  for (const sentence of text.match(/[^.!?。！？]+[.!?。！？]*\s*/g) ?? [text]) {
    for (let rest = sentence; rest; rest = rest.slice(limit)) {
      const part = rest.slice(0, limit);
      if ((current + part).length > limit) { out.push(current); current = ''; }
      current += part;
    }
  }
  if (current.trim()) out.push(current);
  return out;
}

const builtIn = new Map(); // "from>to" → Translator
const providers = {
  /** The browser's own on-device translator (Chrome's Translator API). */
  async browser(text, from, to) {
    if (!('Translator' in globalThis)) throw new Error('This browser has no built-in translator');
    const pair = `${from}>${to}`;
    if (!builtIn.has(pair)) {
      builtIn.set(pair, globalThis.Translator.create({ sourceLanguage: from, targetLanguage: to }).catch((error) => { builtIn.delete(pair); throw error; }));
    }
    return (await builtIn.get(pair)).translate(text);
  },

  /** Free, keyless (about 5,000 characters a day; 50,000 with an email address). 500 bytes per request. */
  async mymemory(text, from, to) {
    const parts = await Promise.all(
      pieces(text, 160).map(async (q) => {
        const data = await getJSON(`https://api.mymemory.translated.net/get?${query({ q, langpair: `${from}|${to}`, de: settings.myMemoryEmail })}`);
        if (data.responseStatus !== 200 && data.responseStatus !== '200') throw new Error(data.responseDetails || 'MyMemory quota reached');
        return data.responseData.translatedText;
      }),
    );
    return parts.join(' ');
  },

  async libre(text, from, to) {
    const { translatedText } = await postJSON(`${settings.libreUrl.replace(/\/+$/, '')}/translate`, { q: text, source: from, target: to, format: 'text', api_key: settings.libreKey || undefined });
    return translatedText;
  },

  llm: (text, from, to) =>
    chat(`Translate live radio captions from ${langName(from, 'en')} into ${langName(to, 'en')}. Reply with the translation only.`, text),

  local: (text, from, to) => speechWorker('translate', { text, from, to, model: settings.translateModel }),

  /** POSTs JSON { text, source, target }; expects { translation }. */
  async custom(text, from, to) {
    return (await postJSON(settings.translatorUrl, { text, source: from, target: to })).translation;
  },
};

// Free chain for "auto": the browser's built-in translator where it exists (on-device, unlimited),
// then MyMemory (keyless, small daily allowance), then a model downloaded to this device.
const AUTO_CHAIN = ['browser', 'mymemory', 'local'];
const RETRY_AFTER_MS = 15 * 60 * 1000;
const failedAt = new Map();

export async function translate(text, from, to = settings.targetLang) {
  // Explicit Whisper selection keeps any text fallback local, including with Turbo.
  if (settings.translator === 'whisper') return providers.local(text, from, to);
  const chosen = translatorInUse();
  if (chosen !== 'auto' && chosen !== 'whisper') return providers[chosen](text, from, to);
  let lastError = new Error('No translator available');
  for (const name of AUTO_CHAIN) {
    const key = `${name}:${from}:${to}:${name === 'local' ? settings.translateModel : ''}`;
    if (Date.now() - failedAt.get(key) < RETRY_AFTER_MS) continue;
    try {
      return await providers[name](text, from, to);
    } catch (error) {
      failedAt.set(key, Date.now());
      lastError = error;
    }
  }
  throw lastError;
}
