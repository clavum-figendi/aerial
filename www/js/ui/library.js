// Library: favourites and recently played, kept on this device.

import { bus, favourites, recents, heard } from '../core/store.js';
import { html, $, safeUrl } from '../core/util.js';
import { engine } from '../audio/engine.js';
import { SERVICES } from '../smart/enrich.js';
import { art, stationRow, stationEvents } from './parts.js';

let root = null;

const SHOWN_SONGS = 60;
const when = (at) => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const findLink = (song) => `https://www.youtube.com/results?search_query=${encodeURIComponent(`${song.artist} ${song.title}`)}`;

const songRow = (song) => html`<li class="song">
  ${art(song.artwork, song.artist || song.title)}
  <div><h3>${song.title}</h3><p>${[song.artist, song.station, when(song.at)].filter(Boolean).join(' / ')}</p></div>
  <div class="links">${song.links.length
    ? song.links.slice(0, 3).map((l) => html`<a href="${safeUrl(l.url)}" target="_blank" rel="noopener noreferrer">${SERVICES[l.id]?.[0] ?? 'Open'}</a>`)
    : html`<a href="${findLink(song)}" target="_blank" rel="noopener noreferrer">Find it</a>`}</div>
</li>`;

function render() {
  if (!root?.isConnected) return;
  const section = (title, stations, empty) => html`
    <h2 class="section-title">${title}</h2>
    ${stations.length ? html`<ul class="stations">${stations.map((s) => stationRow(s, engine.station?.id))}</ul>` : html`<p class="empty">${empty}</p>`}`;
  const songs = heard.all();
  $('.lists', root).innerHTML = html`
    ${section('Favourites', favourites.all(), 'Tap the heart on any station to keep it here.')}
    ${section('Recently played', recents.all(), 'Stations you play show up here.')}
    <h2 class="section-title">Songs you heard ${songs.length ? html`<button class="linkbtn" type="button" data-act="clear-songs">Clear</button>` : ''}</h2>
    ${songs.length ? html`<ul class="stations">${songs.slice(0, SHOWN_SONGS).map(songRow)}</ul>` : html`<p class="empty">Every song Aerial identifies is kept here, with links to hear it again.</p>`}`;
}

export function mountLibrary(view) {
  view.innerHTML = html`<h1 class="title">Your library</h1><div class="lists"></div>`;
  root = view;
  stationEvents($('.lists', view), (station) => engine.play(station));
  $('.lists', view).addEventListener('click', (event) => event.target.closest('[data-act="clear-songs"]') && heard.clear());
  render();
}

bus.on('library', render);
bus.on('engine', ({ state }) => (state === 'loading' || state === 'stopped') && render());
