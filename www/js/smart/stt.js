// Live transcription: cuts the 16 kHz tap into utterance-sized chunks at pauses, sends them to the
// chosen engine (on-device Whisper, any OpenAI-compatible endpoint, or a custom URL) and reports
// timed, speaker-labelled lines.

import { bus, settings } from '../core/store.js';
import { SPEECH, resolveService } from '../core/models.js';
import { xfetch, postJSON } from '../core/net.js';
import { encodeWav, langCode, rms } from '../core/util.js';

const RATE = 16000;
const MAX_SEC = 18;
const SEARCH_SEC = 2.5;
const FRAME = 480; // 30 ms
const PAUSE_RATIO = 0.1; // a frame this much quieter than the chunk average counts as a pause
const MAX_BACKLOG = 3;
const REDETECT_EVERY = 8;
const SILENCE_RMS = 0.004; // Whisper invents text for near-silence, so such chunks are not sent

let worker;
let seq = 0;
const pending = new Map();
/** Call the speech worker; resolves with its result. */
export function speechWorker(op, payload = {}, transfer = []) {
  if (!worker) {
    worker = new Worker(new URL('./stt-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.type === 'notice') return bus.emit('notice', data.message);
      if (data.type === 'progress') return bus.emit('progress', data);
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      data.error ? reject(new Error(data.error)) : resolve(data.result);
    };
    worker.onerror = (event) => {
      const error = new Error(event.message || 'The speech engine failed to start');
      pending.forEach(({ reject }) => reject(error));
      pending.clear();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    pending.set(++seq, { resolve, reject });
    worker.postMessage({ id: seq, op, ...payload }, transfer);
  });
}

// Changing a model should release the old runtime and its weights, especially on phones.
bus.on('settings', (key) => {
  if (!worker || !['stt', 'sttDevice', 'sttModel', 'diarizeModel', 'translateModel'].includes(key)) return;
  worker.terminate();
  worker = null;
  pending.forEach(({ reject }) => reject(new Error('Model changed')));
  pending.clear();
});

const diarization = () => settings.diarize && { model: settings.diarizeModel, threshold: settings.diarizeThreshold };

// Gemini accepts an inline WAV. Word annotations use seconds with an "s" suffix.
// Keep the original text (and punctuation) when there is just one speaker.
async function geminiSpeech({ audio, language }) {
  const { token, missing, url, model } = resolveService(SPEECH, 'gemini', settings);
  if (missing) throw new Error('Add your Gemini key in Settings');
  const labels = settings.diarize;
  const bytes = new Uint8Array(await encodeWav(audio, RATE).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const response = await postJSON(url, {
    model, store: false,
    input: [{ type: 'audio', mime_type: 'audio/wav', data: btoa(binary) }],
    generation_config: { transcription_config: {
      language_codes: language ? [language] : [],
      mode: { type: 'verbatim', timestamp_granularities: ['word'], ...(labels && { diarization_mode: 'speaker' }) },
    } },
  }, { headers: { 'x-goog-api-key': token }, directOnly: true, timeout: 30000 });
  const segments = [];
  let detected;
  for (const step of response.steps ?? []) {
    if (step.type !== 'model_output') continue;
    for (const part of step.content ?? []) {
      if (!part.text?.trim()) continue;
      const words = (part.annotations ?? []).filter((w) => w.type === 'word_info');
      detected ||= words.find((w) => w.language_code)?.language_code;
      const turns = [];
      for (const word of words) {
        const speaker = labels && word.speaker ? Number(word.speaker.split(':').at(-1)) : null;
        const previous = turns.at(-1);
        if (!previous || previous.speaker !== speaker) {
          turns.push({ start: parseFloat(word.start_offset) || 0, speaker, text: '' });
        }
        const turn = turns.at(-1);
        turn.end = parseFloat(word.end_offset) || audio.length / RATE;
        turn.text += (turn.text ? ' ' : '') + word.text;
      }
      if (!turns.length) turns.push({ start: 0, end: audio.length / RATE });
      if (turns.length === 1) turns[0].text = part.text.trim();
      segments.push(...turns);
    }
  }
  return { language: langCode(detected?.split('-')[0]) || language, segments, english: '' };
}

const engines = {
  gemini: geminiSpeech,
  local: ({ audio, language, alsoEnglish }) =>
    speechWorker('transcribe', { audio, language, alsoEnglish, model: settings.sttModel, device: settings.sttDevice, diarization: diarization() }, [audio.buffer]),

  /**
   * OpenAI-style transcription API. `custom` posts the same multipart form to the URL as given and
   * expects the same verbose_json shape: { language, segments: [{ start, end, text, speaker? }] }.
   */
  async openai({ audio, language }) {
    const preset = resolveService(SPEECH, settings.stt, settings);
    if (preset?.missing) throw new Error(`Add your ${preset.missing} key in Settings`);
    const url = preset?.url ?? settings.sttUrl;
    const token = preset?.token ?? settings.sttKey;
    const endpoint = settings.stt === 'custom' ? url : `${url.replace(/\/+$/, '')}/audio/transcriptions`;
    const form = new FormData();
    form.append('file', encodeWav(audio, RATE), 'audio.wav');
    form.append('model', preset?.model ?? settings.sttRemoteModel);
    form.append('response_format', 'verbose_json');
    if (language) form.append('language', language);
    const response = await xfetch(endpoint, {
      method: 'POST', body: form, timeout: 30000,
      directOnly: !!preset,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new Error(`Transcription service answered ${response.status}`);
    const data = await response.json();
    let segments = (data.segments ?? [{ start: 0, end: audio.length / RATE, text: data.text ?? '' }])
      .map(({ start, end, text, speaker }) => ({ start, end, text: text.trim(), speaker }))
      .filter((s) => s.text);
    if (!settings.diarize) segments.forEach((s) => { s.speaker = null; });
    if (settings.diarize && segments.length && segments.every((s) => s.speaker == null)) {
      try {
        segments = await speechWorker('diarize', { audio, segments, device: settings.sttDevice, diarization: diarization() }, [audio.buffer]);
      } catch {
        // A missing worker runtime must not discard successful remote captions.
      }
    }
    return { language: langCode(data.language) || language, segments, english: '' };
  },
};

export class Transcriber {
  #buffer = new Float32Array((MAX_SEC + 1) * RATE); // one tap chunk of headroom past the forced cut
  #fill = 0;
  #start = 0;
  #jobs = [];
  #busy = false;
  #language = '';
  #sinceDetect = 0;
  #epoch = 0;

  /** onEntry({ t0, t1, language, lines: [{ speaker, text, start, end }], english }), onError(error), onLagging() */
  constructor(handlers) {
    Object.assign(this, handlers);
  }

  feed(pcm, t) {
    if (this.#fill === 0) this.#start = t;
    this.#buffer.set(pcm.subarray(0, this.#buffer.length - this.#fill), this.#fill);
    this.#fill = Math.min(this.#buffer.length, this.#fill + pcm.length);
    const min = Number(settings.captionWindow);
    if (this.#fill >= min * RATE) this.#cut(min, this.#fill >= 2 * min * RATE);
  }

  /** Find the quietest 30 ms in the tail; cut there if it is a real pause (or if forced). */
  #cut(min, force) {
    const data = this.#buffer;
    const end = this.#fill;
    let total = 0;
    for (let i = 0; i < end; i++) total += data[i] * data[i];
    const mean = total / end;
    let quietest = Infinity;
    let at = end;
    for (let from = Math.max(min * RATE - FRAME, end - SEARCH_SEC * RATE); from + FRAME <= end; from += FRAME) {
      let energy = 0;
      for (let i = from; i < from + FRAME; i++) energy += data[i] * data[i];
      if (energy < quietest) [quietest, at] = [energy, from + FRAME / 2];
    }
    if (!force && quietest / FRAME > mean * PAUSE_RATIO) return;
    this.#enqueue(at);
  }

  #enqueue(length) {
    const audio = this.#buffer.slice(0, length);
    const job = { audio, t0: this.#start, t1: this.#start + length / RATE, epoch: this.#epoch };
    this.#buffer.copyWithin(0, length, this.#fill);
    this.#fill -= length;
    this.#start = job.t1;
    if (rms(audio) < SILENCE_RMS) return;
    this.#jobs.push(job);
    if (this.#jobs.length > MAX_BACKLOG) {
      this.#jobs.shift();
      this.onLagging?.();
    }
    this.#drain();
  }

  /** Send whatever is buffered (speech just ended) if it is long enough to be worth it. */
  flush() {
    if (this.#fill >= 1.5 * RATE) this.#enqueue(this.#fill);
    else this.#fill = 0;
  }

  /** New station: forget buffered audio, language and speakers. */
  reset() {
    this.#epoch++;
    this.#fill = 0;
    this.#jobs = [];
    this.#language = '';
    this.#sinceDetect = 0;
    if (worker) speechWorker('reset').catch(() => {});
  }

  async #drain() {
    if (this.#busy) return;
    this.#busy = true;
    for (let job; (job = this.#jobs.shift()); ) {
      try {
        const fixed = settings.sttLang === 'auto' ? '' : settings.sttLang;
        if (++this.#sinceDetect > REDETECT_EVERY) { this.#language = ''; this.#sinceDetect = 0; }
        const result = await (engines[settings.stt] ?? engines.openai)({
          audio: job.audio,
          language: fixed || this.#language,
          alsoEnglish: this.wantEnglish?.() ?? false,
        });
        if (job.epoch !== this.#epoch) continue;
        this.#language = result.language || this.#language;
        if (result.segments.length) {
          this.onEntry({
            t0: job.t0, t1: job.t1, language: this.#language, english: result.english,
            lines: result.segments.map((s) => ({ speaker: s.speaker ?? null, text: s.text, start: job.t0 + s.start, end: job.t0 + s.end })),
          });
        }
      } catch (error) {
        if (job.epoch === this.#epoch) this.onError?.(error);
      }
    }
    this.#busy = false;
  }
}
