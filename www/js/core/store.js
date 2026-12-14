// Persistent settings, library (favourites/recents) and a tiny event bus.

import { recommendDevice, tuning } from './models.js';

export const recommended = recommendDevice(navigator);
const listeners = new Map();
export const bus = {
  on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    return () => listeners.get(type).delete(fn);
  },
  emit(type, detail) {
    listeners.get(type)?.forEach((fn) => fn(detail));
  },
};

const read = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const write = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be unavailable (private mode, quota); the app keeps working from memory.
  }
};

export const DEFAULTS = Object.freeze({
  onboarded: false,
  targetLang: { nb: 'no', fil: 'tl', jv: 'jw' }[(navigator.language || 'en').split('-')[0].toLowerCase()] ?? (navigator.language || 'en').split('-')[0].toLowerCase(),
  volume: 1,
  relay: '',
  // Time-shift buffer
  bufferSec: 15,
  bufferStart: 'instant',
  catchupPct: 3,
  // Adverts
  adMode: 'skip',
  adSensitivity: 0.5,
  adDuck: 0,
  // Noise
  denoise: 'auto',
  denoiseStrength: 0.6,
  // Content classification
  classifier: recommended === 'saver' ? 'fast' : 'yamnet',
  classifierUrl: '',
  // Music recognition
  recognizer: recommended === 'saver' ? 'off' : 'audd',
  auddToken: '',
  acrHost: '',
  acrKey: '',
  acrSecret: '',
  recognizerUrl: '',
  recognizeEverySec: 45,
  lastfmKey: '',
  discogsToken: '',
  geniusToken: '',
  podcastIndexKey: '',
  podcastIndexSecret: '',
  // Speech
  captions: recommended !== 'saver',
  stt: 'local',
  ...tuning(recommended),
  sttDevice: 'auto',
  sttUrl: 'https://api.groq.com/openai/v1',
  sttKey: '',
  sttRemoteModel: 'whisper-large-v3-turbo',
  sttLang: 'auto',
  captionWindow: '6',
  diarizeModel: 'Xenova/wavlm-base-plus-sv',
  diarizeThreshold: 0.8,
  // Translation
  translate: true,
  translator: 'auto',
  myMemoryEmail: '',
  libreUrl: '',
  libreKey: '',
  translatorUrl: '',
  // Optional language model (any OpenAI-compatible endpoint)
  chatService: 'off',
  judgeAds: true,
  identifyProgrammes: true,
  podcastSearch: 'all',
  groqKey: '',
  routerKey: '',
  geminiKey: '',
  openaiKey: '',
  llmUrl: '',
  llmKey: '',
  llmModel: '',
});

const saved = read('aerial.settings', {});
// Older versions stored an endpoint and model without a provider selector.
if (!saved.chatService && saved.llmUrl && saved.llmModel) saved.chatService = 'custom';
/** Live settings object; assignments persist and broadcast `settings` with the changed key. */
export const settings = new Proxy(
  { ...DEFAULTS, ...saved },
  {
    set(target, key, value) {
      if (target[key] === value) return true;
      target[key] = value;
      write('aerial.settings', target);
      bus.emit('settings', key);
      return true;
    },
  },
);

const sameStation = (a, b) => a.id === b.id;
function list(key, limit) {
  let items = read(key, []);
  const save = () => { write(key, items); bus.emit('library', key); };
  return {
    all: () => items,
    has: (station) => items.some((s) => sameStation(s, station)),
    add(station) {
      items = [station, ...items.filter((s) => !sameStation(s, station))].slice(0, limit);
      save();
    },
    remove(station) {
      items = items.filter((s) => !sameStation(s, station));
      save();
    },
    toggle(station) {
      this.has(station) ? this.remove(station) : this.add(station);
    },
    /** Replace a stored item in place (same id), keeping its position. */
    update(item) {
      const at = items.findIndex((s) => sameStation(s, item));
      if (at < 0) return;
      items = items.with(at, item);
      save();
    },
    clear() {
      items = [];
      save();
    },
  };
}
export const favourites = list('aerial.favourites', 500);
export const recents = list('aerial.recents', 30);
/** Songs identified while listening: { id, artist, title, artwork, station, at, links[] }. */
export const heard = list('aerial.heard', 300);
