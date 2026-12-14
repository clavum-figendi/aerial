// First run: three short steps, sensible defaults, nothing to sign up for.

import { PROFILES } from '../core/models.js';
import { settings, recommended, DEFAULTS } from '../core/store.js';
import { html, $, LANGS, langName } from '../core/util.js';

const PRESETS = {
  full: { captions: DEFAULTS.captions, translate: true, classifier: DEFAULTS.classifier, recognizer: DEFAULTS.recognizer, denoise: 'auto', adMode: 'skip' },
  lite: { captions: false, translate: false, classifier: 'off', recognizer: 'off', denoise: 'off', adMode: 'skip' },
};
const CHOICES = [
  ['full', `${PROFILES[recommended].label} · recommended`, recommended === 'saver'
    ? 'No model downloads by default. Uses station titles and a simple audio detector. You can enable captions next.'
    : `Whisper ${DEFAULTS.sttModel.split('-').at(-1)} downloads for local captions${DEFAULTS.diarize ? ', plus a separate speaker model' : ''}. AudD can receive song clips and MyMemory can receive caption text. No key needed.`],
  ['lite', 'Just the essentials', 'Station titles only for recognition. No speech or detection models by default.'],
  ['own', 'Everything, with my own services', 'Same as the first, then opens Settings so you can plug in your own models, keys and endpoints.'],
];
const CHECKS = [
  ['captions', 'Caption speech', 'Talk, news and podcasts written out live. Local models download on first use.'],
  ['translate', 'Translate other languages', 'Shown under the original as it is spoken.'],
  ['skipAds', 'Skip adverts', 'Jumps over what it can and stays quiet for the rest.'],
  ['denoise', 'Clean up noisy reception', 'Only steps in when there is hiss or static.'],
];

// A tuning scale: ticks with a lamp where the needle sits.
const dial = () => html`<svg class="ob-dial" viewBox="0 0 560 54" preserveAspectRatio="none" aria-hidden="true">
  ${Array.from({ length: 57 }, (_, i) => html`<rect x="${i * 10}" y="${i % 5 ? 20 : 10}" width="2" height="${i % 5 ? 14 : 24}" fill="${i === 37 ? '#ffb347' : 'rgb(241 233 216 / 0.28)'}"/>`)}
  <rect x="369" y="0" width="4" height="54" rx="2" fill="#ffb347"/>
</svg>`;

export function runOnboarding({ onDone }) {
  const root = $('#onboarding');
  const draft = { preset: 'full', lang: LANGS.includes(settings.targetLang) ? settings.targetLang : 'en', captions: DEFAULTS.captions, translate: true, skipAds: true, denoise: true };
  let step = 0;

  const steps = [
    () => html`
      ${dial()}
      <h1 class="title">A radio that listens along.</h1>
      <p class="lede">Aerial plays any station and works out what's on. It names the song and finds it everywhere, captions and translates speech, cleans up noisy reception and cuts the adverts.</p>`,
    () => html`
      <h1 class="title">How much should it do?</h1>
      <div class="choices">${CHOICES.map(([id, title, text]) => html`<button class="choice" type="button" data-preset="${id}" aria-pressed="${String(draft.preset === id)}"><b>${title}</b><span>${text}</span></button>`)}</div>`,
    () => html`
      <h1 class="title">Your language</h1>
      <select class="field" name="lang" aria-label="Your language">${LANGS.map((code) => [code, langName(code)]).sort((a, b) => a[1].localeCompare(b[1])).map(([code, name]) => html`<option value="${code}" ${code === draft.lang ? 'selected' : ''}>${name}</option>`)}</select>
      <div class="checks">${CHECKS.map(([key, title, text]) => html`<label><input type="checkbox" name="${key}" ${draft[key] ? 'checked' : ''}><div>${title}<span>${text}</span></div></label>`)}</div>`,
  ];

  const render = () => {
    root.innerHTML = html`<div class="ob">
      ${steps[step]()}
      <div class="ob-row">
        <span class="ob-steps">${step + 1} of ${steps.length}</span>
        <span>${step > 0 && html`<button class="btn" type="button" data-go="-1">Back</button>`} <button class="btn primary" type="button" data-go="1">${step === steps.length - 1 ? 'Start listening' : step === 0 ? 'Get started' : 'Continue'}</button></span>
      </div>
    </div>`;
  };

  const finish = () => {
    Object.assign(settings, PRESETS[draft.preset === 'lite' ? 'lite' : 'full'], {
      targetLang: draft.lang,
      captions: draft.captions,
      translate: draft.translate,
      adMode: draft.skipAds ? 'skip' : 'off',
      denoise: draft.denoise ? 'auto' : 'off',
      onboarded: true,
    });
    root.hidden = true;
    root.onclick = root.onchange = null;
    onDone({ openSettings: draft.preset === 'own' });
  };

  root.onclick = (event) => {
    const preset = event.target.closest('[data-preset]');
    const go = event.target.closest('[data-go]');
    if (preset) {
      draft.preset = preset.dataset.preset;
      const lite = draft.preset === 'lite';
      Object.assign(draft, { captions: !lite && (draft.preset === 'own' || DEFAULTS.captions), translate: !lite, denoise: !lite });
      render();
    } else if (go) {
      step += Number(go.dataset.go);
      step === steps.length ? finish() : render();
    }
  };
  root.onchange = ({ target }) => { draft[target.name] = target.type === 'checkbox' ? target.checked : target.value; };

  root.hidden = false;
  render();
}
