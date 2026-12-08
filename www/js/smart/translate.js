// Text translation behind one function. Default needs no key; every provider is swappable.

import { settings } from '../core/store.js';
import { getJSON, postJSON, query } from '../core/net.js';
import { langName } from '../core/util.js';
import { chat } from './llm.js';
import { speechWorker } from './stt.js';

/** Provider actually in use. "auto": Whisper itself when the target is English and speech runs on-device, else MyMemory. */
export const translatorInUse = () =>
  settings.translator !== 'auto' ? settings.translator
  : settings.targetLang === 'en' && settings.stt === 'local' ? 'whisper'
  : 'mymemory';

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

const providers = {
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

/** Whisper translates while transcribing; for text that did not come that way, MyMemory stands in. */
export const translate = (text, from, to = settings.targetLang) =>
  providers[translatorInUse() === 'whisper' ? 'mymemory' : translatorInUse()](text, from, to);
