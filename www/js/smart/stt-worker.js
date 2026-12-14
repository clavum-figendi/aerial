// Speech worker: Whisper transcription with language detection, speaker embeddings for diarization,
// and optional on-device text translation. Models download once and are cached by the browser.

import { translationCodes } from '../core/models.js';
import { pipeline, AutoProcessor, AutoModel, Tensor } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

const RATE = 16000;
const MAX_SPEAKERS = 8;
const MIN_EMBED_SEC = 0.8;
const NON_SPEECH = /^[\s[(♪*].*[\])♪*]$|^[\s.…♪-]*$/u;

const loaded = new Map();
/** Load-once cache; a failed load can be retried. */
const once = (key, load) => {
  if (!loaded.has(key)) loaded.set(key, load().catch((error) => { loaded.delete(key); throw error; }));
  return loaded.get(key);
};

const progress = (what) => {
  const files = new Map();
  return (event) => {
    if (event.status === 'progress_total') return postMessage({ type: 'progress', what, pct: event.progress });
    if (event.status !== 'progress' || !event.total) return;
    files.set(event.file, [event.loaded, event.total]);
    let have = 0, total = 0;
    for (const [l, t] of files.values()) { have += l; total += t; }
    postMessage({ type: 'progress', what, pct: (100 * have) / total });
  };
};
const finished = (what) => postMessage({ type: 'progress', what, pct: 100 });

let gpu;
const pickDevice = async (wanted) =>
  wanted !== 'auto' ? wanted : (gpu ??= (async () => ((await navigator.gpu?.requestAdapter().catch(() => null)) ? 'webgpu' : 'wasm'))());

const whisper = (model, device) =>
  once(`asr:${model}:${device}`, async () => {
    const asr = await pipeline('automatic-speech-recognition', model, {
      device,
      dtype: device === 'webgpu' ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8',
      progress_callback: progress('speech'),
    });
    finished('speech');
    return asr;
  });

const speakerModel = (model, device) =>
  once(`sv:${model}:${device}`, async () => {
    const options = { device, dtype: device === 'webgpu' ? 'fp32' : 'q8', progress_callback: progress('speakers') };
    const loadedModel = { processor: await AutoProcessor.from_pretrained(model), model: await AutoModel.from_pretrained(model, options) };
    finished('speakers');
    return loadedModel;
  });

const translator = (model) =>
  once(`mt:${model}`, async () => {
    const mt = await pipeline('translation', model, { device: 'wasm', dtype: 'q8', progress_callback: progress('translation') });
    finished('translation');
    return mt;
  });

const MULTILINGUAL = 'Xenova/m2m100_418M';
const noPairModel = new Set();
/**
 * "auto" prefers a small single-pair model (Opus-MT, about 80 MB) and falls back to one multilingual
 * model for pairs that have none. Resolves [translate function, options for the call].
 */
async function translatorFor(model, from, to) {
  const pair = `${from}-${to}`;
  if (model === 'pair') return [await translator(`Xenova/opus-mt-${pair}`), {}];
  if (model === 'auto' && !noPairModel.has(pair)) {
    try {
      return [await translator(`Xenova/opus-mt-${pair}`), {}];
    } catch {
      noPairModel.add(pair);
    }
  }
  const options = translationCodes(model, from, to);
  return [await translator(model === 'auto' ? MULTILINGUAL : model), options];
}

/** Whisper's own language ID: one decoder step after <|startoftranscript|>, best language token wins. */
async function detectLanguage(asr, audio) {
  const { input_features } = await asr.processor(audio);
  const config = asr.model.generation_config;
  const { logits } = await asr.model({
    input_features,
    decoder_input_ids: new Tensor('int64', BigInt64Array.of(BigInt(config.decoder_start_token_id)), [1, 1]),
  });
  const scores = logits.data;
  let best = 'en';
  let bestScore = -Infinity;
  for (const [token, id] of Object.entries(config.lang_to_id)) {
    if (scores[id] > bestScore) [best, bestScore] = [token.slice(2, -2), scores[id]];
  }
  return best;
}

// ----- online speaker clustering -----
let speakers = []; // { sum: Float32Array } running sum of unit embeddings per voice
let lastSpeaker = -1;

function assignSpeaker(embedding, threshold) {
  let norm = 0;
  for (const v of embedding) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  const unit = Float32Array.from(embedding, (v) => v / norm);

  let best = -1;
  let bestSim = -1;
  speakers.forEach((speaker, index) => {
    let dot = 0, size = 0;
    for (let i = 0; i < unit.length; i++) { dot += unit[i] * speaker.sum[i]; size += speaker.sum[i] ** 2; }
    const sim = dot / (Math.sqrt(size) || 1);
    if (sim > bestSim) [best, bestSim] = [index, sim];
  });
  if (bestSim < threshold && speakers.length < MAX_SPEAKERS) return speakers.push({ sum: unit }) - 1;
  const { sum } = speakers[best];
  for (let i = 0; i < unit.length; i++) sum[i] += unit[i];
  return best;
}

async function diarize(audio, segments, { model, device, threshold }) {
  const sv = await speakerModel(model, device);
  for (const segment of segments) {
    if (segment.end - segment.start >= MIN_EMBED_SEC) {
      const slice = audio.subarray(Math.floor(segment.start * RATE), Math.ceil(segment.end * RATE));
      const { embeddings } = await sv.model(await sv.processor(slice));
      lastSpeaker = assignSpeaker(embeddings.data, threshold);
    } else if (lastSpeaker < 0) continue; // too short to tell and nobody to inherit from
    segment.speaker = lastSpeaker;
  }
  return segments;
}

// Speaker identification is optional. A failed download must not discard a transcript.
let failedSpeaker = '';
async function labelSpeakers(audio, segments, options) {
  const key = options.model + ':' + options.device;
  if (failedSpeaker === key) return segments;
  try {
    return await diarize(audio, segments, options);
  } catch {
    failedSpeaker = key;
    postMessage({ type: 'notice', message: 'Speaker labels unavailable. Captions will continue without them.' });
    return segments;
  }
}

const ops = {
  async transcribe({ audio, model, device, language, alsoEnglish, diarization }) {
    const auto = device === 'auto';
    device = await pickDevice(device);
    let asr, chunks;
    try {
      asr = await whisper(model, device);
      language ||= await detectLanguage(asr, audio);
      ({ chunks } = await asr(audio, { language, task: 'transcribe', return_timestamps: true }));
    } catch (error) {
      if (!auto || device !== 'webgpu') throw error;
      gpu = Promise.resolve('wasm'); // the graphics path failed on this device: use the processor from now on
      return ops.transcribe({ audio, model, device: 'auto', language, alsoEnglish, diarization });
    }
    const duration = audio.length / RATE;
    let segments = chunks
      .map(({ timestamp: [start, end], text }) => ({ start, end: end ?? duration, text: text.trim() }))
      .filter((s) => !NON_SPEECH.test(s.text));
    if (diarization && segments.length) segments = await labelSpeakers(audio, segments, { ...diarization, device });
    let english = '';
    if (alsoEnglish && language !== 'en' && segments.length) {
      const result = await asr(audio, { language, task: 'translate' }).catch(() => null);
      english = result?.text?.trim() ?? '';
    }
    return { language, segments, english };
  },

  async diarize({ audio, segments, device, diarization }) {
    return labelSpeakers(audio, segments, { ...diarization, device: await pickDevice(device) });
  },

  async translate({ text, from, to, model }) {
    const [run, options] = await translatorFor(model, from, to);
    const [{ translation_text }] = await run(text, options);
    return translation_text;
  },

  async reset() {
    failedSpeaker = '';
    speakers = [];
    lastSpeaker = -1;
  },
};

onmessage = async ({ data: { id, op, ...payload } }) => {
  try {
    postMessage({ type: 'result', id, result: await ops[op](payload) });
  } catch (error) {
    postMessage({ type: 'result', id, error: error.message || String(error) });
  }
};
