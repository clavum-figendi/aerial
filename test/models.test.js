import test from 'node:test';
import assert from 'node:assert/strict';
import { CHAT, SPEECH, recommendDevice, resolveService, translationCodes, tuning } from '../www/js/core/models.js';
import { DEFAULTS, settings } from '../www/js/core/store.js';
import { chat, llmReady } from '../www/js/smart/llm.js';
import { Transcriber } from '../www/js/smart/stt.js';
import { translatorInUse } from '../www/js/smart/translate.js';
import { estimateContent } from '../www/js/smart/classifier.js';
import { enrich } from '../www/js/smart/enrich.js';
import { sampleSoma } from '../www/js/audio/icy.js';
import { judgeAd, adScore } from '../www/js/smart/ads.js';

globalThis.window = {};
globalThis.location = { protocol: 'https:' };
test.beforeEach(() => Object.assign(settings, DEFAULTS));

test('device defaults favour data saving, modest hardware and mobile limits', () => {
  const desktop = { hardwareConcurrency: 16, deviceMemory: 8, gpu: {} };
  assert.equal(recommendDevice(desktop), 'quality');
  assert.equal(recommendDevice({ ...desktop, userAgentData: { mobile: true } }), 'balanced');
  assert.equal(recommendDevice({ ...desktop, gpu: null }), 'balanced');
  assert.equal(recommendDevice({ ...desktop, deviceMemory: 4 }), 'fast');
  assert.equal(recommendDevice({}), 'fast');
  assert.equal(recommendDevice({ ...desktop, connection: { saveData: true } }), 'saver');
  assert.equal(recommendDevice({ ...desktop, connection: { effectiveType: '2g' } }), 'saver');
  assert.equal(DEFAULTS.stt, 'local');
  assert.equal(DEFAULTS.chatService, 'off');
  assert.equal(tuning('saver').lookup, 'minimal');
  assert.equal(tuning('fast').diarize, false);
  assert.equal(tuning('quality').diarize, true);
});

test('named models share only the intended provider key', () => {
  Object.assign(settings, { groqKey: 'fixture', llmKey: 'custom', sttKey: 'custom' });
  for (const [catalogue, id] of [[CHAT, 'groqFast'], [SPEECH, 'large']]) {
    assert.equal(resolveService(catalogue, id, settings).token, 'fixture');
  }
  assert.equal(resolveService(CHAT, 'flash', settings).missing, 'Gemini');
  assert.equal(resolveService(CHAT, 'ollamaLarge', settings).token, '');
  assert.equal(resolveService(SPEECH, 'localServer', settings).token, '');
});

test('hosted chat waits for a key, sends the selected model, and honours the ad opt-out', async (t) => {
  settings.chatService = 'groqLarge';
  const calls = t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ message: { content: '{"ad":0.8}' } }] }));
  assert.equal(llmReady(), false);
  await assert.rejects(chat('Task', 'Content'), /Groq/);
  settings.groqKey = 'fixture';
  settings.judgeAds = false;
  assert.equal(await judgeAd('Radio programme'), adScore('Radio programme'));
  assert.equal(calls.mock.callCount(), 0);
  settings.judgeAds = true;
  assert.equal(await judgeAd('Radio programme'), 0.8);
  const [url, init] = calls.mock.calls[0].arguments;
  assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(init.headers.Authorization, 'Bearer fixture');
  assert.equal(JSON.parse(init.body).model, 'openai/gpt-oss-120b');
});

test('named provider failures never send a second request to the station relay', async (t) => {
  Object.assign(settings, { chatService: 'router', routerKey: 'fixture', relay: 'https://relay.example/?url=' });
  const calls = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  await assert.rejects(chat('Task', 'Content'), /offline/);
  assert.equal(calls.mock.callCount(), 1);
});

test('browser text model runs locally and releases its session', async (t) => {
  const destroy = t.mock.fn();
  globalThis.LanguageModel = {
    availability: async () => 'available',
    create: async () => ({ prompt: async () => 'bonjour', destroy }),
  };
  t.after(() => { delete globalThis.LanguageModel; });
  settings.chatService = 'browser';
  assert.equal(await chat('Translate', 'hello'), 'bonjour');
  assert.equal(destroy.mock.callCount(), 1);
});

function transcribe() {
  return new Promise((resolve, reject) => {
    const transcriber = new Transcriber({ onEntry: resolve, onError: reject });
    transcriber.feed(new Float32Array(32000).fill(0.1), 7);
    transcriber.flush();
  });
}

test('Groq Whisper uses verbose timestamps and reports absolute stream time', async (t) => {
  Object.assign(settings, { stt: 'turbo', diarize: false, groqKey: 'fixture' });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
    assert.equal(init.body.get('model'), 'whisper-large-v3-turbo');
    assert.equal(init.body.get('response_format'), 'verbose_json');
    assert.equal(init.body.get('file').type, 'audio/wav');
    return Response.json({ language: 'English', segments: [{ start: 0.5, end: 1, text: 'Hello' }] });
  });
  const entry = await transcribe();
  assert.equal(entry.language, 'en');
  assert.equal(entry.lines[0].start, 7.5);
});

test('Gemini Transcribe reads word times, language, and speaker turns', async (t) => {
  Object.assign(settings, { stt: 'gemini', diarize: true, geminiKey: 'fixture' });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
    assert.equal(init.headers['x-goog-api-key'], 'fixture');
    const body = JSON.parse(init.body);
    assert.equal(body.store, false);
    assert.equal(body.generation_config.transcription_config.mode.diarization_mode, 'speaker');
    assert.equal(atob(body.input[0].data).slice(0, 4), 'RIFF');
    const annotations = ['Hello', 'world', 'Hi'].map((text, i) => ({
      type: 'word_info', text, language_code: 'en-US', speaker: i < 2 ? 'spk:0' : 'spk:1',
      start_offset: i * 0.5 + 's', end_offset: (i + 1) * 0.5 + 's',
    }));
    return Response.json({ steps: [{ type: 'model_output', content: [{ text: 'Hello world Hi', annotations }] }] });
  });
  const entry = await transcribe();
  assert.equal(entry.language, 'en');
  assert.deepEqual(entry.lines, [
    { speaker: 0, start: 7, end: 8, text: 'Hello world' },
    { speaker: 1, start: 8, end: 8.5, text: 'Hi' },
  ]);
});

test('translation respects Whisper capabilities and NLLB script codes', () => {
  Object.assign(settings, { targetLang: 'en', sttModel: 'onnx-community/whisper-small' });
  assert.equal(translatorInUse(), 'whisper');
  settings.sttModel = 'onnx-community/whisper-large-v3-turbo';
  assert.equal(translatorInUse(), 'auto');
  assert.deepEqual(translationCodes('Xenova/nllb-200-distilled-600M', 'en', 'zh'), { src_lang: 'eng_Latn', tgt_lang: 'zho_Hans' });
  assert.deepEqual(translationCodes('Xenova/m2m100_418M', 'en', 'fr'), { src_lang: 'en', tgt_lang: 'fr' });
});

test('download-free classifier distinguishes a tone, pauses and broadband noise', () => {
  const tone = Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i * 0.1));
  assert.equal(estimateContent(tone).music, 1);
  tone.fill(0, 0, 6000);
  assert.equal(estimateContent(tone).speech, 1);
  assert.equal(estimateContent(tone.map((_, i) => i % 2 ? 1 : -1)).noise, 1);
});

test('SomaFM titles work without song catalogue requests', async (t) => {
  const calls = t.mock.method(globalThis, 'fetch', async () => Response.json({ songs: [{ artist: 'A', title: 'B' }] }));
  const { meta } = await sampleSoma('groovesalad');
  settings.lookup = 'minimal';
  const song = enrich(meta, () => {});
  assert.equal(song.artist, 'A');
  assert.equal(song.title, 'B');
  assert.equal(calls.mock.callCount(), 1);
});

test('short caption timing submits speech after a three-second pause boundary', async (t) => {
  Object.assign(settings, { stt: 'turbo', groqKey: 'fixture', captionWindow: '3', diarize: false });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ text: 'Hello', language: 'en' }));
  const { promise, resolve, reject } = Promise.withResolvers();
  const transcriber = new Transcriber({ onEntry: resolve, onError: reject });
  const pcm = new Float32Array(48000).fill(0.1);
  pcm.fill(0, 47000);
  transcriber.feed(pcm, 0);
  const entry = await promise;
  assert.ok(entry.t1 > 2.9 && entry.t1 <= 3);
});

test('upgrading preserves an existing model, endpoint and explicit speaker choice', async (t) => {
  const previous = { sttModel: 'user/custom', diarize: true, llmModel: 'own-model', llmUrl: 'https://test.example/v1' };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => key === 'aerial.settings' ? JSON.stringify(previous) : null,
  } });
  t.after(() => { delete globalThis.localStorage; });
  const { settings: upgraded } = await import('../www/js/core/store.js?upgrade');
  assert.equal(upgraded.chatService, 'custom');
  for (const [key, value] of Object.entries(previous)) assert.equal(upgraded[key], value);
});
