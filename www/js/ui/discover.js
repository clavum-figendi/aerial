// Discover: search any directory, filter, or play a pasted address.

import { bus } from '../core/store.js';
import { RelayNeeded, isNative } from '../core/net.js';
import { html, $ } from '../core/util.js';
import { SOURCES, PAGE_SIZE, customStation } from '../directory.js';
import { engine } from '../audio/engine.js';
import { stationRow, stationEvents, toast } from './parts.js';

// Starts with what is popular where the listener is (from the browser's region), which they can clear.
const region = (() => { try { return new Intl.Locale(navigator.language).region ?? ''; } catch { return ''; } })();
const state = { source: 'rb', q: '', countrycode: region, language: '', tag: '', page: 0, stations: [], more: false, loading: false, error: null };
let root = null;

let pending;
let timer;

function hasFilters() {
  return state.q || (SOURCES[state.source].filters && (state.countrycode || state.language || state.tag));
}

async function load(reset, delay = 0) {
  clearTimeout(timer);
  pending?.abort();
  pending = new AbortController();
  const { signal } = pending;
  if (reset) Object.assign(state, { page: 0, stations: [], more: false });
  state.loading = true;
  state.error = null;
  renderList();
  if (delay) {
    timer = setTimeout(() => load(true), delay);
    return;
  }
  try {
    const found = await SOURCES[state.source].search({ ...state, signal });
    if (signal.aborted) return;
    state.stations.push(...found);
    state.page++;
    state.more = found.length === PAGE_SIZE;
  } catch (error) {
    if (signal.aborted) return;
    state.error = error;
  }
  state.loading = false;
  renderList();
}

function renderList() {
  if (!root?.isConnected) return;
  const list = $('.stations', root);
  const note = $('.list-note', root);
  if (!state.stations.length) list.replaceChildren();
  const added = state.stations.slice(list.childElementCount);
  if (added.length) list.insertAdjacentHTML('beforeend', html`${added.map((s) => stationRow(s, engine.state === 'stopped' ? null : engine.station?.id))}`);
  $('.reset-search', root).hidden = !hasFilters();
  $('.more:not(.retry)', root).hidden = !state.more || state.loading || !!state.error;
  $('.retry', root).hidden = !state.error;
  list.setAttribute('aria-busy', state.loading);
  note.innerHTML =
    state.loading ? html`<p class="empty">Searching…</p>`
    : state.error instanceof RelayNeeded ? html`<p class="empty"><b>This directory can't be read from a web page</b>${SOURCES[state.source].label} doesn't allow browsers to fetch its list directly. Add a relay under Settings, Reaching stations${isNative() ? '' : ', or use the Android app, which has one built in'}.</p>`
    : state.error ? html`<p class="empty"><b>The directory didn't answer</b>${state.error.message}. Check your connection and search again.</p>`
    : state.stations.length ? ''
    : html`<p class="empty"><b>No stations match</b>Try fewer words, clear a filter, or switch directory.</p>`;
}

function fillFilters() {
  const source = SOURCES[state.source];
  const filters = $('.filters', root);
  filters.hidden = !source.filters;
  if (!source.filters || filters.dataset.ready) return;
  filters.dataset.ready = '1';
  const fields = [['countrycode', source.countries, 'Any country'], ['language', source.languages, 'Any language'], ['tag', source.tags, 'Any genre']];
  for (const [key, loader, label] of fields) {
    const select = $(`[name="${key}"]`, filters);
    const populate = (options) => {
      const value = state[key];
      if (value && !options.some((o) => o.value === value)) options = [{ value, label: value }, ...options];
      select.innerHTML = html`<option value="">${label}</option>${options.map((o) => html`<option value="${o.value}">${o.label}</option>`)}`;
      select.value = value;
    };
    populate([]);
    loader().then(populate).catch(() => { delete filters.dataset.ready; });
  }
}

export function mountDiscover(view) {
  view.innerHTML = html`
    <h1 class="title">Find a station</h1>
    <p class="lede">Around fifty thousand stations from community directories. Pick one and Aerial starts listening along.</p>
    <div class="search">
      <input class="field" type="search" name="q" placeholder="Station, city or style" value="${state.q}" aria-label="Search stations" autocomplete="off">
      <div class="segmented" role="group" aria-label="Directory">
        ${Object.entries(SOURCES).map(([id, s]) => html`<button type="button" data-source="${id}" aria-pressed="${String(id === state.source)}">${s.label}</button>`)}
      </div>
      <div class="filters">
        <select class="field" name="countrycode" aria-label="Country"><option value="">Any country</option></select>
        <select class="field" name="language" aria-label="Language"><option value="">Any language</option></select>
        <select class="field" name="tag" aria-label="Genre"><option value="">Any genre</option></select>
      </div>
      <button class="linkbtn reset-search" type="button" hidden>Clear search and filters</button>
      <details class="address">
        <summary>Play a stream address</summary>
        <form><input class="field" name="url" type="url" inputmode="url" placeholder="https://example.org/stream.mp3" aria-label="Stream address" required><button class="btn primary">Play</button></form>
      </details>
    </div>
    <ul class="stations"></ul>
    <div class="list-note" role="status"></div>
    <button class="btn more retry" type="button" hidden>Try again</button>
    <button class="btn more" type="button" hidden>Show more stations</button>`;
  root = view;
  stationEvents($('.stations', view), (id) => state.stations.find((s) => s.id === id), (station) => engine.play(station));

  const search = $('[name="q"]', view);
  search.addEventListener('input', () => {
    state.q = search.value.trim();
    load(true, state.q && state.source === 'rb' ? 220 : 0);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) load(true);
  });
  $('.reset-search', view).addEventListener('click', () => {
    state.q = search.value = '';
    if (SOURCES[state.source].filters) {
      for (const select of view.querySelectorAll('.filters select')) state[select.name] = select.value = '';
    }
    search.focus();
    load(true);
  });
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
  for (const button of view.querySelectorAll('.more')) button.addEventListener('click', () => {
    fillFilters();
    load(false);
  });

  fillFilters();
  state.loading || state.stations.length ? renderList() : load(true);
}

bus.on('engine', ({ state: s }) => {
  if (!root?.isConnected || !['loading', 'stopped'].includes(s)) return;
  for (const row of root.querySelectorAll('[data-station]')) {
    row.classList.toggle('current', s !== 'stopped' && row.dataset.station === engine.station?.id);
  }
});
