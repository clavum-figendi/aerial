// What is on air right now: music, talk, noise or silence. Default model is YAMNet (AudioSet classes)
// running on-device through MediaPipe; a custom HTTP classifier can be plugged in instead.

import { settings } from '../core/store.js';
import { xfetch } from '../core/net.js';
import { encodeWav } from '../core/util.js';

const MEDIAPIPE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@0.10.14';
const YAMNET = 'https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite';
const GROUPS = {
  music: ['Music'],
  speech: ['Speech', 'Narration, monologue', 'Conversation', 'Male speech, man speaking', 'Female speech, woman speaking'],
  singing: ['Singing'],
  noise: ['Static', 'White noise', 'Pink noise', 'Noise', 'Hiss', 'Hum', 'Mains hum', 'Buzz'],
};
const GROUP_OF = new Map(Object.entries(GROUPS).flatMap(([group, names]) => names.map((name) => [name, group])));

// Download-free estimate for low-data playback. Pauses favour speech, a dense
// signal favours music and rapid sign changes suggest broadband static.
export function estimateContent(pcm) {
  let crossings = 0;
  for (let i = 1; i < pcm.length; i++) if ((pcm[i] < 0) !== (pcm[i - 1] < 0)) crossings++;
  const noise = Math.min(1, Math.max(0, (crossings / pcm.length - 0.28) * 5));
  const speech = Math.min(1, Math.max(0, (dynamicRange(pcm) - 9) / 14));
  return { speech: speech * (1 - noise), music: (1 - speech) * (1 - noise), noise, singing: 0 };
}

const providers = {
  async fast() { return estimateContent; },
  async yamnet() {
    const { AudioClassifier, FilesetResolver } = await import(`${MEDIAPIPE}/audio_bundle.mjs`);
    const model = await AudioClassifier.createFromOptions(await FilesetResolver.forAudioTasks(`${MEDIAPIPE}/wasm`), {
      baseOptions: { modelAssetPath: YAMNET },
      maxResults: -1,
    });
    return async (pcm) => {
      const scores = { music: 0, speech: 0, singing: 0, noise: 0 };
      const results = model.classify(pcm, 16000);
      for (const result of results) {
        const window = { music: 0, speech: 0, singing: 0, noise: 0 };
        for (const { categoryName, score } of result.classifications[0].categories) {
          const group = GROUP_OF.get(categoryName);
          if (group && score > window[group]) window[group] = score;
        }
        for (const group in scores) scores[group] += window[group] / results.length;
      }
      return scores;
    };
  },
  /** POSTs one second of 16 kHz WAV; expects JSON { music, speech, noise, singing? } with values 0..1. */
  async custom() {
    return async (pcm) => {
      const response = await xfetch(settings.classifierUrl, { method: 'POST', body: encodeWav(pcm, 16000) });
      if (!response.ok) throw new Error(`Classifier answered ${response.status}`);
      return { singing: 0, ...(await response.json()) };
    };
  },
};

let cached = { key: '', classify: null };
/** Resolves a `classify(pcm16k) → scores` function (loaded once per configuration), or null when switched off. */
export function createClassifier() {
  if (settings.classifier === 'off') return null;
  const key = `${settings.classifier}|${settings.classifierUrl}`;
  if (cached.key !== key) cached = { key, classify: providers[settings.classifier]().catch((error) => { cached = { key: '', classify: null }; throw error; }) };
  return cached.classify;
}

/** Spread between loud and quiet 20 ms frames, in dB. Clean speech has deep pauses; noisy reception does not. */
export function dynamicRange(pcm) {
  const FRAME = 320;
  const energies = [];
  for (let at = 0; at + FRAME <= pcm.length; at += FRAME) {
    let sum = 0;
    for (let i = at; i < at + FRAME; i++) sum += pcm[i] * pcm[i];
    energies.push(sum / FRAME);
  }
  energies.sort((a, b) => a - b);
  const quiet = energies[Math.floor(energies.length * 0.1)] + 1e-10;
  const loud = energies[Math.floor(energies.length * 0.9)] + 1e-10;
  return 10 * Math.log10(loud / quiet);
}

const SMOOTHING = 0.4;
const CONFIRM_TICKS = 3;
const SILENCE_LEVEL = 0.003;

/** Turns per-second scores into a stable content kind with hysteresis. */
export class ContentTracker {
  kind = 'unknown';
  since = 0;
  bed = false; // speech with music underneath (typical of adverts and trails)
  ema = { music: 0, speech: 0, singing: 0, noise: 0, range: 30 };
  #candidate = 'unknown';
  #candidateSince = 0;
  #streak = 0;

  /** Feed one second of evidence; returns true when `kind` changed. */
  update(scores, level, range, t) {
    for (const key in scores) this.ema[key] += SMOOTHING * (scores[key] - this.ema[key]);
    this.ema.range += SMOOTHING * (range - this.ema.range);
    const { music, speech, singing, noise } = this.ema;
    const next =
      level < SILENCE_LEVEL ? 'silence'
      : noise > 0.45 && noise > music && noise > speech ? 'noise'
      : speech >= 0.6 && singing < 0.3 ? 'talk'
      : music >= 0.4 ? 'music'
      : speech >= 0.4 ? 'talk'
      : this.kind;
    this.bed = next === 'talk' && music >= 0.3;
    if (next !== this.#candidate) {
      this.#candidate = next;
      this.#candidateSince = t;
      this.#streak = 1;
    } else this.#streak++;
    if (this.#candidate === this.kind || this.#streak < CONFIRM_TICKS) return false;
    this.kind = this.#candidate;
    this.since = this.#candidateSince;
    return true;
  }

  /** Hiss/static on air, or speech whose pauses never get quiet. */
  get noisy() {
    return this.ema.noise > 0.25 || (this.kind === 'talk' && this.ema.music < 0.2 && this.ema.range < 14);
  }
}
