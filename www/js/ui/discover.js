// Discover: search any directory, filter, or play a pasted address.

import { bus } from '../core/store.js';
import { RelayNeeded, isNative } from '../core/net.js';
import { html, $, debounce } from '../core/util.js';
import { SOURCES, PAGE_SIZE, customStation } from '../directory.js';
import { engine } from '../audio/engine.js';
import { stationRow, stationEvents, toast } from './parts.js';

// Starts with what is popular where the listener is (from the browser's region), which they can clear.
const region = (() => { try { return new Intl.Locale(navigator.language).region ?? ''; } catch { return ''; } })();
const state = { source: 'rb', q: '', countrycode: region, language: '', tag: '', page: 0, stations: [], more: false, loading: false, error: null, request: 0 };
let root = null;

async function load(reset) {
  if (reset) Object.assign(state, { page: 0, stations: [], more: false });
  const request = ++state.request;
  state.loading = true;
  state.error = null;
  renderList();
  try {
    const found = await SOURCES[state.source].search(state);
    if (request !== state.request) return;
    state.stations.push(...found);
    state.more = found.length === PAGE_SIZE;
  } catch (error) {
    if (request !== state.request) return;
    state.error = error;
  }
  state.loading = false;
  renderList();
}

function renderList() {
  if (!root?.isConnected) return;
  const list = $('.stations', root);
  const note = $('.list-note', root);
  list.innerHTML = html`${state.stations.map((s) => stationRow(s, engine.station?.id))}`;
  $('.more', root).hidden = !state.more || state.loading;
  note.innerHTML =
    state.loading ? html`<p class="empty">Searching…</p>`
    : state.error instanceof RelayNeeded ? html`<p class="empty"><b>This directory can't be read from a web page</b>${SOURCES[state.source].label} doesn't allow browsers to fetch its list directly. Add a relay under Settings, Reaching stations${isNative() ? '' : ', or use the Android app, which has one built in'}.</p>`
    : state.error ? html`<p class="empty"><b>The directory didn't answer</b>${state.error.message}. Check your connection and search again.</p>`
    : state.stations.length ? ''
    : html`<p class="empty"><b>No stations match</b>Try fewer words, clear a filter, or switch directory.</p>`;
}

async function fillFilters() {
  const source = SOURCES[state.source];
  const filters = $('.filters', root);
  filters.hidden = !source.filters;
  if (!source.filters || filters.dataset.ready) return;
  filters.dataset.ready = '1';
  for (const [key, loader, label] of [['countrycode', source.countries, 'Any country'], ['language', source.languages, 'Any language'], ['tag', source.tags, 'Any genre']]) {
    const select = $(`[name="${key}"]`, filters);
    const options = await loader().catch(() => []);
    select.innerHTML = html`<option value="">${label}</option>${options.map((o) => html`<option value="${o.value}">${o.label}</option>`)}`;
    select.value = state[key];
  }
}

export function mountDiscover(view) {
  view.innerHTML = html`
    <h1 class="title">Find a station</h1>
    <p class="lede">Around fifty thousand stations from community directories. Pick one and Aerial starts listening along.</p>
    <div class="search">
      <input class="field" type="search" name="q" placeholder="Station, city or style" value="${state.q}" aria-label="Search stations" autocomplete="off">
      <div class="segmented" role="group" aria-label="Directory">
        ${Object.entries(SOURCES).map(([id, s]) => html`<button type="button" data-source="${id}" aria-pressed="${id === state.source}">${s.label}</button>`)}
      </div>
      <div class="filters">
        <select class="field" name="countrycode" aria-label="Country"><option value="">Any country</option></select>
        <select class="field" name="language" aria-label="Language"><option value="">Any language</option></select>
        <select class="field" name="tag" aria-label="Genre"><option value="">Any genre</option></select>
      </div>
      <details class="address">
        <summary>Play a stream address</summary>
        <form><input class="field" name="url" type="url" inputmode="url" placeholder="https://example.org/stream.mp3" aria-label="Stream address" required><button class="btn primary">Play</button></form>
      </details>
    </div>
    <ul class="stations"></ul>
    <div class="list-note"></div>
    <button class="btn more" type="button" hidden>Show more stations</button>`;
  root = view;
  stationEvents($('.stations', view), (station) => engine.play(station));

  const search = debounce(() => load(true), 350);
  $('[name="q"]', view).addEventListener('input', (event) => { state.q = event.target.value.trim(); search(); });
  $('.filters', view).addEventListener('change', (event) => { state[event.target.name] = event.target.value; load(true); });
  $('.segmented', view).addEventListener('click', (event) => {
    const button = event.target.closest('[data-source]');
    if (!button) return;
    state.source = button.dataset.source;
    for (const b of view.querySelectorAll('[data-source]')) b.setAttribute('aria-pressed', b === button);
    fillFilters();
    load(true);
  });
  $('.address form', view).addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      engine.play(customStation(event.target.url.value));
    } catch (error) {
      toast(error.message);
    }
  });
  $('.more', view).addEventListener('click', () => { state.page++; load(false); });

  fillFilters();
  state.stations.length ? renderList() : load(true);
}

bus.on('engine', ({ state: s }) => (s === 'loading' || s === 'stopped') && renderList());
