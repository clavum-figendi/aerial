// Settings, generated from one schema. The first group covers everyday choices; the rest lets
// power users swap any engine for their own model, key or endpoint.

import { bus, settings, DEFAULTS, recommended } from '../core/store.js';
import { CHAT, SPEECH, PROFILES, KEYS, WHISPER, SPEAKERS, TRANSLATION, tuning } from '../core/models.js';
import { isNative } from '../core/net.js';
import { html, $, LANGS, langName } from '../core/util.js';

const languages = () => LANGS.map((code) => [code, langName(code)]).sort((a, b) => a[1].localeCompare(b[1]));
const is = (key, ...values) => () => values.includes(settings[key]);

const services = (catalogue) => Object.entries(catalogue).map(([id, { label }]) => [id, label]);
const useKey = (key) => SPEECH[settings.stt]?.key === key || CHAT[settings.chatService]?.key === key;
const customChat = is('chatService', 'custom');

/** [key, label, type, { options, help, min, max, step, unit, show, placeholder, suggest }] */
const SCHEMA = [
  ['Listening', 'What Aerial does while you listen', true, [
    ['targetLang', 'Your language', 'select', { options: languages, help: 'Speech in any other language is translated into this one.' }],
    ['captions', 'Caption speech', 'toggle', { help: 'Writes out talk, news and podcasts as they are spoken. Also lets Aerial recognise adverts by what is said.' }],
    ['translate', 'Translate captions', 'toggle', {}],
    ['adMode', 'Adverts', 'select', { options: [['skip', 'Skip them'], ['mute', 'Turn them down'], ['off', 'Leave them in']], help: 'Skipping jumps over as much of a break as the delay allows and stays silent for the rest.' }],
    ['denoise', 'Noise reduction', 'select', { options: [['auto', 'When reception is noisy'], ['on', 'Always'], ['off', 'Never']] }],
    ['bufferSec', 'Delay behind live', 'range', { min: 0, max: 60, step: 5, unit: 's', help: 'Aerial plays a little behind the live signal so it can cut an advert before you hear it and show captions in step with the voice. It also lets you pause and rewind. 0 plays live.' }],
    ['bufferStart', 'When tuning in', 'select', { options: [['instant', 'Play at once, fall behind gradually'], ['fill', 'Wait until the delay is filled']], show: () => settings.bufferSec > 0 }],
  ]],
  ['Service keys', 'Only selected providers appear here', true, Object.entries(KEYS).map(([key, [name, link]]) =>
    [key, name + ' API key', 'secret', { show: () => useKey(key), link, help: 'Stored in this browser. Shared only between tasks using this provider.' }])],
  ['Reaching stations', 'Relay for stations that block web pages', false, [
    ['relay', 'Relay address', 'text', { placeholder: 'https://your-relay.workers.dev/?url=', show: () => !isNative(), help: 'Some stations and directories refuse to be read by a web page, and plain-http streams cannot play on a secure page. A relay fetches them for you. The proxy folder of this project holds one you can run free on Cloudflare Workers; paste its address ending in ?url=. The Android app has a relay built in and needs nothing here.' }],
  ]],
  ['Song recognition', 'Who names the track when the station does not', false, [
    ['recognizer', 'Listen-and-match service', 'select', { options: [['audd', 'AudD · limited trial'], ['acrcloud', 'ACRCloud · account'], ['custom', 'Your own service'], ['off', 'Station titles only · free']], help: 'Sends a 10-second audio sample to the chosen service. Used only when a station does not announce its tracks. Station-announced titles need no service.' }],
    ['auddToken', 'AudD token', 'secret', { show: is('recognizer', 'audd'), help: 'Keyless requests are limited. Check your AudD plan before adding a token.' }],
    ['acrHost', 'ACRCloud host', 'text', { show: is('recognizer', 'acrcloud'), placeholder: 'identify-eu-west-1.acrcloud.com' }],
    ['acrKey', 'ACRCloud access key', 'secret', { show: is('recognizer', 'acrcloud') }],
    ['acrSecret', 'ACRCloud access secret', 'secret', { show: is('recognizer', 'acrcloud') }],
    ['recognizerUrl', 'Service address', 'text', { show: is('recognizer', 'custom'), help: 'Receives a POST with a 10-second WAV as form field "file". Reply with JSON { artist, title, album, year, isrc, offsetSec }.' }],
    ['recognizeEverySec', 'Check again every', 'range', { min: 20, max: 180, step: 5, unit: 's', show: () => settings.recognizer !== 'off' }],
    ['lookup', 'Song details', 'select', { options: [['minimal', 'Station or match only'], ['quick', 'Quick · catalogues and lyrics'], ['full', 'Full · all sources']], help: 'Quick searches iTunes, Deezer, LRCLIB and lyrics.ovh without keys. Full adds MusicBrainz, platform links, artist background and optional services. Applies to the next track.' }],
    ['lastfmKey', 'Last.fm API key', 'secret', { help: 'Adds listener counts, tags, similar artists and background.' }],
    ['discogsToken', 'Discogs token', 'secret', { help: 'Adds label, pressing and style details.' }],
    ['geniusToken', 'Genius token', 'secret', { help: 'Adds a direct link to annotated lyrics.' }],
  ]],
  ['Captions and speakers', 'Speech engine and speaker recognition', false, [
    ['stt', 'Speech engine', 'select', { options: [['local', 'Whisper · on device'], ...services(SPEECH), ['openai', 'OpenAI-compatible service'], ['custom', 'Your own service']], help: 'Local Whisper needs no account. Remote engines receive speech clips. Hosted presets need a key under Service keys above and may have quotas. Local servers must be running and allow browser requests.' }],
    ['sttModel', 'Whisper model', 'model', { show: is('stt', 'local'), options: WHISPER, help: 'Tiny and Base suit most phones. Small, Medium and Turbo can download hundreds of MB or more. Turbo transcribes only. Custom models must be multilingual Transformers.js Whisper exports.' }],
    ['sttDevice', 'Run on', 'select', { show: is('stt', 'local'), options: [['auto', 'Graphics chip when available'], ['webgpu', 'Graphics chip (WebGPU)'], ['wasm', 'Processor (WebAssembly)']] }],
    ['sttUrl', 'Service address', 'text', { show: is('stt', 'openai', 'custom'), help: 'OpenAI-compatible: the base address, such as https://api.groq.com/openai/v1 or http://localhost:8000/v1. Your own: the full address; it receives the same form and should reply { language, segments: [{ start, end, text, speaker }] }.' }],
    ['sttKey', 'Service key', 'secret', { show: is('stt', 'openai', 'custom') }],
    ['sttRemoteModel', 'Service model', 'text', { show: is('stt', 'openai', 'custom') }],
    ['captionWindow', 'Caption timing', 'select', { options: [['3', 'Responsive · 3–6 s'], ['6', 'Balanced · 6–12 s'], ['9', 'More context · 9–18 s']], help: 'Short clips appear sooner but increase processing and requests. Longer clips can improve context or save quota, but may arrive after playback.' }],
    ['sttLang', 'Spoken language', 'select', { options: () => [['auto', 'Detect automatically'], ...languages()] }],
    ['diarize', 'Tell speakers apart', 'toggle', { help: 'Gemini labels speakers within each clip. Other engines use service labels or a separate local download.' }],
    ['diarizeModel', 'Speaker model', 'model', { options: SPEAKERS, show: () => settings.diarize && settings.stt !== 'gemini', help: 'WavLM groups voices by similarity on this device. Turn off for the fastest captions.' }],
    ['diarizeThreshold', 'Same-speaker similarity', 'range', { min: 0.5, max: 0.95, step: 0.01, show: () => settings.diarize && settings.stt !== 'gemini', help: 'Higher splits voices more readily; lower merges them.' }],
  ]],
  ['Translation', 'Which translator turns captions into your language', false, [
    ['translator', 'Translator', 'select', { options: [['auto', 'Automatic'], ['whisper', 'Whisper to English, else local'], ['browser', "This browser's built-in translator"], ['mymemory', 'MyMemory'], ['libre', 'LibreTranslate'], ['llm', 'Language model · see below'], ['local', 'On this device'], ['custom', 'Your own service']], help: "Automatic uses compatible local Whisper models into English. Otherwise it tries the browser, sends text to MyMemory (free quota), then tries local translation. Choose On this device for local text translation only." }],
    ['myMemoryEmail', 'MyMemory email', 'text', { show: is('translator', 'auto', 'mymemory'), help: 'Optional. Raises the free daily allowance from about 5,000 to 50,000 characters.' }],
    ['libreUrl', 'LibreTranslate address', 'text', { show: is('translator', 'libre'), placeholder: 'https://libretranslate.com' }],
    ['libreKey', 'LibreTranslate key', 'secret', { show: is('translator', 'libre') }],
    ['translateModel', 'Translation model', 'model', { options: TRANSLATION, show: is('translator', 'local', 'auto', 'whisper'), help: 'Opus-MT downloads one language pair at a time. Some pairs are unavailable. M2M100 and NLLB cover many languages but need several hundred MB. Custom models must accept language codes.' }],
    ['translatorUrl', 'Service address', 'text', { show: is('translator', 'custom'), help: 'Receives POST JSON { text, source, target }. Reply with { translation }.' }],
  ]],
  ['Detection', 'How content and adverts are recognised', false, [
    ['classifier', 'Content detector', 'select', { options: [['fast', 'Fast estimate · no download'], ['yamnet', 'YAMNet · on device'], ['custom', 'Your own service'], ['off', 'Off']], help: 'The fast estimate uses pauses and signal changes. YAMNet recognises music, speech and noise more reliably. With it off, Aerial relies on what the station announces.' }],
    ['classifierUrl', 'Service address', 'text', { show: is('classifier', 'custom'), help: 'Receives a POST with one second of 16 kHz WAV. Reply with JSON { music, speech, noise } between 0 and 1.' }],
    ['adSensitivity', 'Advert sensitivity', 'range', { min: 0, max: 1, step: 0.05, help: 'Higher catches more adverts and occasionally a sales-like bit of talk.' }],
    ['adDuck', 'Advert volume when turned down', 'range', { min: 0, max: 0.5, step: 0.05, show: is('adMode', 'mute') }],
    ['noiseWindow', 'Noise filter', 'select', { options: [['512', 'Fast · 512 samples'], ['1024', 'Balanced · 1,024 samples'], ['2048', 'Fine · 2,048 samples']], help: 'Shorter windows reduce delay. Longer windows separate nearby frequencies more precisely.' }],
    ['denoiseStrength', 'Noise reduction strength', 'range', { min: 0.1, max: 1, step: 0.05 }],
    ['catchupPct', 'Speed change to reach the delay', 'range', { min: 0, max: 6, step: 0.5, unit: '%', help: 'How much slower or faster Aerial may play to drift back to the chosen delay. 0 never changes speed.' }],
  ]],
  ['Language model', 'Optional: sharper advert and programme recognition', false, [
    ['chatService', 'Text model', 'select', { options: [['off', 'Built-in rules · no key'], ...(globalThis.LanguageModel || settings.chatService === 'browser' ? [['browser', 'Browser AI · installed model']] : []), ...services(CHAT), ['custom', 'OpenAI-compatible server']], help: 'Browser AI requires an installed Prompt API model. Hosted models receive transcript excerpts for enabled tasks. Free tiers have limits. OpenRouter chooses an available free model. Ollama needs a running local server with the selected model and browser access.' }],
    ['judgeAds', 'Check adverts with this model', 'toggle', { show: () => settings.chatService !== 'off', help: 'Uses one request per caption block. Turn off to use only station markers and wording rules.' }],
    ['identifyProgrammes', 'Identify programmes with this model', 'toggle', { show: () => settings.chatService !== 'off', help: 'Includes station details. Station schedules and metadata work without a model.' }],
    ['llmUrl', 'Address', 'text', { show: customChat, placeholder: 'https://api.openai.com/v1' }],
    ['llmKey', 'Key', 'secret', { show: customChat }],
    ['llmModel', 'Model', 'text', { show: customChat }],
  ]],
  ['Podcasts', 'Programme and episode search', false, [
    ['podcastSearch', 'Directories', 'select', { options: [['off', 'Skip podcast search'], ['itunes', 'Apple Podcasts · free'], ['fyyd', 'fyyd · free'], ['all', 'All available directories']], help: 'Choose one directory for quicker results or combine them for wider coverage.' }],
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
    case 'model': {
      const custom = !o.options.some(([v]) => v === value);
      return html`<div class="model-picker">
        <select id="${id}" class="field" data-picker="${key}">
          ${o.options.map(([v, label]) => html`<option value="${v}" ${v === value ? 'selected' : ''}>${label}</option>`)}
          <option value="" ${custom ? 'selected' : ''}>Custom model…</option>
        </select>
        <input class="field" type="text" aria-label="Custom model identifier" placeholder="owner/model" data-key="${key}" value="${custom ? value : ''}" ${custom ? '' : 'hidden'} spellcheck="false">
      </div>`;
    }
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
  let active = '';
  for (const button of root.querySelectorAll('[data-profile]')) {
    const id = button.dataset.profile;
    const match = Object.entries(tuning(id)).every(([k, value]) => settings[k] === value);
    if (match) active = PROFILES[id].label;
    button.setAttribute('aria-pressed', match);
  }
  const missing = Object.keys(KEYS).filter((key) => useKey(key) && !settings[key]).map((key) => KEYS[key][0]);
  $('.profile-status', root).textContent = missing.length ? `Add a key under Service keys for ${missing.join(', ')}.` : `${active || 'Custom'} settings in use.`;
  for (const jump of root.querySelectorAll('.key-jump')) {
    const key = (jump.dataset.service === 'stt' ? SPEECH[settings.stt] : CHAT[settings.chatService])?.key;
    jump.hidden = !key;
    if (!key) continue;
    jump.textContent = `${settings[key] ? 'Edit' : 'Add'} ${KEYS[key][0]} key`;
    jump.onclick = () => {
      const input = $(`#set-${key}`, root);
      input.closest('details').open = true;
      input.focus();
    };
  }
  for (const row of root.querySelectorAll('.setting')) row.hidden = FIELDS.get(row.dataset.row).o.show?.() === false;
  for (const group of root.querySelectorAll('details.group')) group.hidden = ![...group.querySelectorAll('.setting')].some((row) => !row.hidden);
}

export function mountSettings(view, { onReplayIntro }) {
  const summaries = { saver: 'titles only', fast: 'quick lookup', balanced: 'full lookup', quality: 'speaker labels' };
  view.innerHTML = html`<div class="settings">
    <h1 class="title">Settings</h1>
    <p class="lede">Start without an account. Choose a local setup or select individual services below.</p>
    <section class="performance">
      <h2>Local performance</h2>
      <p>Recommended for this device · <b>${PROFILES[recommended].label}</b></p>
      <div class="profiles">${Object.keys(PROFILES).map((id) => html`<button type="button" data-profile="${id}">
        <b>${PROFILES[id].label}</b><small>Whisper ${PROFILES[id].sttModel.split('-').at(-1)} · ${summaries[id]}</small>
      </button>`)}</div>
      <p class="profile-status" role="status"></p>
      <p>Changes Whisper, speaker labels, local translation, noise filtering and song details. Keeps your services and keys.</p>
    </section>
    <div style="height:18px"></div>
    ${SCHEMA.map(([title, summary, open, fields]) => html`<details class="group" ${open ? 'open' : ''}>
      <summary>${title}<small>${summary}</small></summary>
      ${fields.map(([key, label, type, o]) => html`<div class="setting" data-row="${key}">
        <label for="set-${key}">${label}</label>${control(key, type, o)}
        ${['stt', 'chatService'].includes(key) && html`<button class="linkbtn key-jump" type="button" data-service="${key}" hidden></button>`}
        ${o.help && html`<p class="help">${o.help} ${o.link && html`<a href="${o.link}" target="_blank" rel="noopener noreferrer">Get a key ↗</a>`}</p>`}
      </div>`)}
    </details>`)}
    <div class="group" style="padding:18px 0;display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn" type="button" data-act="intro">Show the introduction again</button>
      <button class="btn" type="button" data-act="reset">Restore default settings</button>
    </div>
  </div>`;
  applyVisibility(view);

  for (const button of view.querySelectorAll('[data-profile]')) button.addEventListener('click', () => {
    const values = tuning(button.dataset.profile);
    Object.assign(settings, values);
    for (const picker of view.querySelectorAll('[data-picker]')) {
      const key = picker.dataset.picker;
      if (!(key in values)) continue;
      picker.value = settings[key];
      picker.nextElementSibling.hidden = true;
    }
    applyVisibility(view);
  });

  const commit = (event) => {
    const picker = event.target.closest('[data-picker]');
    if (picker) {
      const custom = picker.nextElementSibling;
      custom.hidden = !!picker.value;
      if (picker.value) settings[picker.dataset.picker] = picker.value;
      else {
        custom.value = settings[picker.dataset.picker];
        custom.focus();
        custom.select();
      }
      applyVisibility(view);
      return;
    }
    const input = event.target.closest('[data-key]');
    if (!input) return;
    const { type } = FIELDS.get(input.dataset.key);
    if (type === 'model' && !input.value.trim()) input.value = settings[input.dataset.key];
    settings[input.dataset.key] = type === 'toggle' ? input.checked : type === 'range' ? Number(input.value) : input.value.trim();
    if (type === 'range') input.nextElementSibling.textContent = `${input.value}${FIELDS.get(input.dataset.key).o.unit ? ` ${FIELDS.get(input.dataset.key).o.unit}` : ''}`;
    applyVisibility(view);
  };
  $('.settings', view).addEventListener('change', commit);
  $('.settings', view).addEventListener('input', (event) => event.target.type === 'range' && commit(event));
  $('[data-act="intro"]', view).addEventListener('click', onReplayIntro);
  $('[data-act="reset"]', view).addEventListener('click', () => {
    if ([...FIELDS].some(([key, field]) => field.type === 'secret' && settings[key]) &&
        !confirm('Restore defaults and remove all service keys saved on this device?')) return;
    for (const key of FIELDS.keys()) settings[key] = DEFAULTS[key];
    mountSettings(view, { onReplayIntro });
  });
}

bus.on('settings', (key) => {
  const input = document.getElementById(`set-${key}`);
  if (!input || input.dataset.picker || input === document.activeElement) return;
  if (input.type === 'checkbox') input.checked = settings[key];
  else input.value = settings[key];
});
