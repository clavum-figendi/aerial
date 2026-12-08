// Library: favourites and recently played, kept on this device.

import { bus, favourites, recents } from '../core/store.js';
import { html, $ } from '../core/util.js';
import { engine } from '../audio/engine.js';
import { stationRow, stationEvents } from './parts.js';

let root = null;

function render() {
  if (!root?.isConnected) return;
  const section = (title, stations, empty) => html`
    <h2 class="section-title">${title}</h2>
    ${stations.length ? html`<ul class="stations">${stations.map((s) => stationRow(s, engine.station?.id))}</ul>` : html`<p class="empty">${empty}</p>`}`;
  $('.lists', root).innerHTML = html`
    ${section('Favourites', favourites.all(), 'Tap the heart on any station to keep it here.')}
    ${section('Recently played', recents.all(), 'Stations you play show up here.')}`;
}

export function mountLibrary(view) {
  view.innerHTML = html`<h1 class="title">Your stations</h1><div class="lists"></div>`;
  root = view;
  stationEvents($('.lists', view), (station) => engine.play(station));
  render();
}

bus.on('library', render);
bus.on('engine', ({ state }) => (state === 'loading' || state === 'stopped') && render());
