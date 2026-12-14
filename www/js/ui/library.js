// Library: favourites and recently played, kept on this device.

import { bus, favourites, recents, heard } from '../core/store.js';
import { html, $, normalize, safeUrl } from '../core/util.js';
import { engine } from '../audio/engine.js';
import { SERVICES } from '../smart/enrich.js';
import { art, stationRow, stationEvents } from './parts.js';

let root = null;

const SONG_PAGE = 60;
let shown = SONG_PAGE;
const date = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
const findLink = (song) => `https://www.youtube.com/results?search_query=${encodeURIComponent(`${song.artist} ${song.title}`)}`;

const songRow = (song) => html`<li class="song">
  ${art(song.artwork, song.artist || song.title)}
  <div><h3>${song.title}</h3><p>${[song.artist, song.station, date.format(song.at)].filter(Boolean).join(' / ')}</p></div>
  <div class="links">${song.links.length
    ? song.links.slice(0, 3).map((l) => html`<a href="${safeUrl(l.url)}" target="_blank" rel="noopener noreferrer">${SERVICES[l.id]?.[0] ?? 'Open'}</a>`)
    : html`<a href="${findLink(song)}" target="_blank" rel="noopener noreferrer">Find it</a>`}</div>
</li>`;

function render() {
  if (!root?.isConnected) return;
  const words = normalize($('.library-search', root).value).split(' ').filter(Boolean);
  const matches = (...fields) => {
    if (!words.length) return true;
    const text = normalize(fields.join(' '));
    return words.every((word) => text.includes(word));
  };
  const current = engine.state === 'stopped' ? null : engine.station?.id;
  const section = (title, stations, empty) => {
    const hits = stations.filter((s) => matches(s.name, s.country, s.tags));
    if (words.length && !hits.length) return '';
    return html`
      <h2 class="section-title">${title}</h2>
      ${hits.length ? html`<ul class="stations">${hits.map((s) => stationRow(s, current))}</ul>` : html`<p class="empty">${empty}</p>`}`;
  };
  const songs = heard.all().filter((s) => matches(s.artist, s.title, s.station));
  const lists = $('.lists', root);
  lists.innerHTML = html`
    ${section('Favourites', favourites.all(), 'Tap the heart on any station to keep it here.')}
    ${section('Recently played', recents.all(), 'Stations you play show up here.')}
    ${songs.length || !words.length ? html`
      <h2 class="section-title">Songs you heard ${songs.length && !words.length ? html`<button class="linkbtn" type="button" data-act="clear-songs">Clear history</button>` : ''}</h2>
      ${songs.length ? html`<ul class="stations">${songs.slice(0, shown).map(songRow)}</ul>` : html`<p class="empty">Every song Aerial identifies is kept here, with links to hear it again.</p>`}
      ${songs.length > shown ? html`<button class="btn more" type="button" data-act="more-songs">Show older songs (${songs.length - shown} left)</button>` : ''}
    ` : ''}`;
  if (!lists.childElementCount) lists.innerHTML = '<p class="empty" role="status">No stations or songs match your search.</p>';
}

export function mountLibrary(view) {
  view.innerHTML = html`<h1 class="title">Your library</h1>
    <input class="field library-search" type="search" placeholder="Station, genre, artist or song" aria-label="Search library">
    <div class="lists"></div>`;
  root = view;
  shown = SONG_PAGE;
  const lists = $('.lists', view);
  stationEvents(lists, (id) => favourites.all().find((s) => s.id === id) ?? recents.all().find((s) => s.id === id), (station) => engine.play(station));
  $('.library-search', view).addEventListener('input', () => {
    shown = SONG_PAGE;
    render();
  });
  lists.addEventListener('click', (event) => {
    const action = event.target.closest('[data-act]')?.dataset.act;
    if (action === 'clear-songs' && confirm('Clear all song history on this device?')) heard.clear();
    if (action === 'more-songs') {
      shown += SONG_PAGE;
      render();
    }
  });
  render();
}

bus.on('library', render);
bus.on('engine', ({ state }) => (state === 'loading' || state === 'stopped') && render());
