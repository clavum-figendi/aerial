// Settings, generated from one schema. The first group covers everyday choices; the rest lets
// power users swap any engine for their own model, key or endpoint.

import { bus, settings, DEFAULTS } from '../core/store.js';
import { isNative } from '../core/net.js';
import { html, $, LANGS, langName } from '../core/util.js';

const languages = () => LANGS.map((code) => [code, langName(code)]).sort((a, b) => a[1].localeCompare(b[1]));
const is = (key, ...values) => () => values.includes(settings[key]);

/** [key, label, type, { options, help, min, max, step, unit, show, placeholder, suggest }] */
const SCHEMA = [
  ['Listening', 'What Aerial does while you listen', true, [
    ['targetLang', 'Your language', 'select', { options: languages, help: 'Speech in any other language is translated into this one.' }],
    ['captions', 'Caption speech', 'toggle', { help: 'Writes out talk, news and podcasts as they are spoken, with speakers told apart. Also lets Aerial recognise adverts by what is said.' }],
    ['translate', 'Translate captions', 'toggle', {}],
    ['adMode', 'Adverts', 'select', { options: [['skip', 'Skip them'], ['mute', 'Turn them down'], ['off', 'Leave them in']], help: 'Skipping jumps over as much of a break as the delay allows and stays silent for the rest.' }],
    ['denoise', 'Noise reduction', 'select', { options: [['auto', 'When reception is noisy'], ['on', 'Always'], ['off', 'Never']] }],
    ['bufferSec', 'Delay behind live', 'range', { min: 0, max: 60, step: 5, unit: 's', help: 'Aerial plays a little behind the live signal so it can cut an advert before you hear it and show captions in step with the voice. It also lets you pause and rewind. 0 plays live.' }],
    ['bufferStart', 'When tuning in', 'select', { options: [['instant', 'Play at once, fall behind gradually'], ['fill', 'Wait until the delay is filled']], show: () => settings.bufferSec > 0 }],
  ]],
  ['Reaching stations', 'Relay for stations that block web pages', false, [
    ['relay', 'Relay address', 'text', { placeholder: 'https://your-relay.workers.dev/?url=', show: () => !isNative(), help: 'Some stations and directories refuse to be read by a web page, and plain-http streams cannot play on a secure page. A relay fetches them for you. The proxy folder of this project holds one you can run free on Cloudflare Workers; paste its address ending in ?url=. The Android app has a relay built in and needs nothing here.' }],
  ]],
  ['Song recognition', 'Who names the track when the station does not', false, [
    ['recognizer', 'Listen-and-match service', 'select', { options: [['audd', 'AudD'], ['acrcloud', 'ACRCloud'], ['custom', 'Your own service'], ['off', 'Off']], help: 'Used only when a station does not announce its tracks. Station-announced titles need no service.' }],
    ['auddToken', 'AudD token', 'secret', { show: is('recognizer', 'audd'), help: 'Works without a token for a handful of songs a day. A free token from audd.io lifts that.' }],
    ['acrHost', 'ACRCloud host', 'text', { show: is('recognizer', 'acrcloud'), placeholder: 'identify-eu-west-1.acrcloud.com' }],
    ['acrKey', 'ACRCloud access key', 'secret', { show: is('recognizer', 'acrcloud') }],
    ['acrSecret', 'ACRCloud access secret', 'secret', { show: is('recognizer', 'acrcloud') }],
    ['recognizerUrl', 'Service address', 'text', { show: is('recognizer', 'custom'), help: 'Receives a POST with a 10-second WAV as form field "file". Reply with JSON { artist, title, album, year, isrc, offsetSec }.' }],
    ['recognizeEverySec', 'Check again every', 'range', { min: 20, max: 180, step: 5, unit: 's', show: () => settings.recognizer !== 'off' }],
    ['lastfmKey', 'Last.fm API key', 'secret', { help: 'Adds listener counts, tags, similar artists and background.' }],
    ['discogsToken', 'Discogs token', 'secret', { help: 'Adds label, pressing and style details.' }],
    ['geniusToken', 'Genius token', 'secret', { help: 'Adds a direct link to annotated lyrics.' }],
  ]],
  ['Captions and speakers', 'Speech engine and speaker recognition', false, [
    ['stt', 'Speech engine', 'select', { options: [['local', 'On this device (Whisper)'], ['openai', 'OpenAI-compatible service'], ['custom', 'Your own service']], help: 'On-device needs no account and keeps audio private. A service is faster on modest hardware.' }],
    ['sttModel', 'Whisper model', 'text', { show: is('stt', 'local'), suggest: ['onnx-community/whisper-tiny', 'onnx-community/whisper-base', 'onnx-community/whisper-small', 'onnx-community/whisper-large-v3-turbo'], help: 'Any Whisper model published for Transformers.js. Tiny is fastest, base is the balanced default, small and larger want a recent graphics chip.' }],
    ['sttDevice', 'Run on', 'select', { show: is('stt', 'local'), options: [['auto', 'Graphics chip when available'], ['webgpu', 'Graphics chip (WebGPU)'], ['wasm', 'Processor (WebAssembly)']] }],
    ['sttUrl', 'Service address', 'text', { show: is('stt', 'openai', 'custom'), help: 'OpenAI-compatible: the base address, such as https://api.groq.com/openai/v1 or http://localhost:8000/v1. Your own: the full address; it receives the same form and should reply { language, segments: [{ start, end, text, speaker }] }.' }],
    ['sttKey', 'Service key', 'secret', { show: is('stt', 'openai', 'custom') }],
    ['sttRemoteModel', 'Service model', 'text', { show: is('stt', 'openai', 'custom') }],
    ['sttLang', 'Spoken language', 'select', { options: () => [['auto', 'Detect automatically'], ...languages()] }],
    ['diarize', 'Tell speakers apart', 'toggle', {}],
    ['diarizeModel', 'Speaker model', 'text', { show: () => settings.diarize, help: 'A speaker-embedding model for Transformers.js. Voices are grouped by how similar their embeddings are.' }],
    ['diarizeThreshold', 'Same-speaker similarity', 'range', { min: 0.5, max: 0.95, step: 0.01, show: () => settings.diarize, help: 'Higher splits voices more readily; lower merges them.' }],
  ]],
  ['Translation', 'Which translator turns captions into your language', false, [
    ['translator', 'Translator', 'select', { options: [['auto', 'Automatic'], ['whisper', 'Whisper (into English only)'], ['browser', "This browser's built-in translator"], ['mymemory', 'MyMemory'], ['libre', 'LibreTranslate'], ['llm', 'Language model'], ['local', 'On this device'], ['custom', 'Your own service']], help: "Automatic uses Whisper itself when your language is English and speech runs on this device. Otherwise it tries the browser's built-in translator, then MyMemory (free, small daily allowance), then a model downloaded to this device." }],
    ['myMemoryEmail', 'MyMemory email', 'text', { show: is('translator', 'auto', 'mymemory'), help: 'Optional. Raises the free daily allowance from about 5,000 to 50,000 characters.' }],
    ['libreUrl', 'LibreTranslate address', 'text', { show: is('translator', 'libre'), placeholder: 'https://libretranslate.com' }],
    ['libreKey', 'LibreTranslate key', 'secret', { show: is('translator', 'libre') }],
    ['translateModel', 'Translation model', 'text', { show: is('translator', 'local', 'auto'), help: 'auto picks a small model for the language pair (about 80 MB) and falls back to one multilingual model (roughly 400 MB). Or name any Transformers.js translation model that takes two-letter language codes.' }],
    ['translatorUrl', 'Service address', 'text', { show: is('translator', 'custom'), help: 'Receives POST JSON { text, source, target }. Reply with { translation }.' }],
  ]],
  ['Detection', 'How content and adverts are recognised', false, [
    ['classifier', 'Content detector', 'select', { options: [['yamnet', 'On this device (YAMNet)'], ['custom', 'Your own service'], ['off', 'Off']], help: 'Tells music from talk from noise once a second. With it off, Aerial relies on what the station announces.' }],
    ['classifierUrl', 'Service address', 'text', { show: is('classifier', 'custom'), help: 'Receives a POST with one second of 16 kHz WAV. Reply with JSON { music, speech, noise } between 0 and 1.' }],
    ['adSensitivity', 'Advert sensitivity', 'range', { min: 0, max: 1, step: 0.05, help: 'Higher catches more adverts and occasionally a sales-like bit of talk.' }],
    ['adDuck', 'Advert volume when turned down', 'range', { min: 0, max: 0.5, step: 0.05, show: is('adMode', 'mute') }],
    ['denoiseStrength', 'Noise reduction strength', 'range', { min: 0.1, max: 1, step: 0.05 }],
    ['catchupPct', 'Speed change to reach the delay', 'range', { min: 0, max: 6, step: 0.5, unit: '%', help: 'How much slower or faster Aerial may play to drift back to the chosen delay. 0 never changes speed.' }],
  ]],
  ['Language model', 'Optional: sharper advert and programme recognition', false, [
    ['llmUrl', 'Address', 'text', { placeholder: 'https://api.openai.com/v1', help: 'Any OpenAI-compatible chat endpoint, hosted or local (Ollama, LM Studio, llama.cpp). When set, it judges whether speech is an advert, names the programme on air, and can translate.' }],
    ['llmKey', 'Key', 'secret', {}],
    ['llmModel', 'Model', 'text', {}],
  ]],
  ['Podcasts', 'Extra directory for finding episodes', false, [
    ['podcastIndexKey', 'Podcast Index key', 'secret', { help: 'Apple Podcasts and fyyd are searched without a key. Podcast Index adds an open directory with free keys from podcastindex.org.' }],
    ['podcastIndexSecret', 'Podcast Index secret', 'secret', {}],
  ]],
];

const control = (key, type, o) => {
  const value = settings[key];
  const id = `set-${key}`;
  switch (type) {
    case 'toggle':
      return html`<input id="${id}" type="checkbox" data-key="${key}" ${value ? 'checked' : ''}>`;
    case 'select':
      return html`<select id="${id}" class="field" data-key="${key}">${(typeof o.options === 'function' ? o.options() : o.options).map(([v, label]) => html`<option value="${v}" ${v === value ? 'selected' : ''}>${label}</option>`)}</select>`;
    case 'range':
      return html`<div class="range"><input id="${id}" type="range" data-key="${key}" min="${o.min}" max="${o.max}" step="${o.step}" value="${value}"><output for="${id}">${value}${o.unit ? ` ${o.unit}` : ''}</output></div>`;
    default:
      return html`<input id="${id}" class="field" data-key="${key}" type="${type === 'secret' ? 'password' : 'text'}" value="${value}" placeholder="${o.placeholder ?? ''}" autocomplete="off" spellcheck="false" ${o.suggest ? html`list="${id}-list"` : ''}>${o.suggest && html`<datalist id="${id}-list">${o.suggest.map((s) => html`<option value="${s}">`)}</datalist>`}`;
  }
};

const FIELDS = new Map(SCHEMA.flatMap(([, , , fields]) => fields.map(([key, , type, o]) => [key, { type, o }])));

function applyVisibility(root) {
  for (const row of root.querySelectorAll('.setting')) row.hidden = FIELDS.get(row.dataset.row).o.show?.() === false;
  for (const group of root.querySelectorAll('.group')) group.hidden = ![...group.querySelectorAll('.setting')].some((row) => !row.hidden);
}

export function mountSettings(view, { onReplayIntro }) {
  view.innerHTML = html`<div class="settings">
    <h1 class="title">Settings</h1>
    <p class="lede">Everything works without an account. Each engine below can be swapped for a model, key or service of your own.</p>
    <div style="height:18px"></div>
    ${SCHEMA.map(([title, summary, open, fields]) => html`<details class="group" ${open ? 'open' : ''}>
      <summary>${title}<small>${summary}</small></summary>
      ${fields.map(([key, label, type, o]) => html`<div class="setting" data-row="${key}">
        <label for="set-${key}">${label}</label>${control(key, type, o)}
        ${o.help && html`<p class="help">${o.help}</p>`}
      </div>`)}
    </details>`)}
    <div class="group" style="padding:18px 0;display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn" type="button" data-act="intro">Show the introduction again</button>
      <button class="btn" type="button" data-act="reset">Restore default settings</button>
    </div>
  </div>`;
  applyVisibility(view);

  const commit = (event) => {
    const input = event.target.closest('[data-key]');
    if (!input) return;
    const { type } = FIELDS.get(input.dataset.key);
    settings[input.dataset.key] = type === 'toggle' ? input.checked : type === 'range' ? Number(input.value) : input.value.trim();
    if (type === 'range') input.nextElementSibling.textContent = `${input.value}${FIELDS.get(input.dataset.key).o.unit ? ` ${FIELDS.get(input.dataset.key).o.unit}` : ''}`;
    applyVisibility(view);
  };
  $('.settings', view).addEventListener('change', commit);
  $('.settings', view).addEventListener('input', (event) => event.target.type === 'range' && commit(event));
  $('[data-act="intro"]', view).addEventListener('click', onReplayIntro);
  $('[data-act="reset"]', view).addEventListener('click', () => {
    for (const key of FIELDS.keys()) settings[key] = DEFAULTS[key];
    mountSettings(view, { onReplayIntro });
  });
}

bus.on('settings', (key) => {
  const input = document.getElementById(`set-${key}`);
  if (!input || input === document.activeElement) return;
  if (input.type === 'checkbox') input.checked = settings[key];
  else input.value = settings[key];
});
