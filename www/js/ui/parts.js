// Shared interface pieces: icons, artwork tiles, station rows, toasts.

import { bus, favourites } from '../core/store.js';
import { html, raw, hue, safeUrl, $ } from '../core/util.js';

const svg = (path) => raw(`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${path}</svg>`);
export const icon = {
  play: svg('<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/>'),
  stop: svg('<rect x="5" y="5" width="14" height="14" rx="2"/>'),
  pause: svg('<rect x="5.5" y="4" width="4.6" height="16" rx="1.2"/><rect x="13.9" y="4" width="4.6" height="16" rx="1.2"/>'),
  heart: svg('<path d="M12 20.5 4.6 13a4.9 4.9 0 0 1 7-6.9l.4.4.4-.4a4.9 4.9 0 0 1 7 6.9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>'),
  heartOn: svg('<path d="M12 20.5 4.6 13a4.9 4.9 0 0 1 7-6.9l.4.4.4-.4a4.9 4.9 0 0 1 7 6.9z"/>'),
  down: svg('<path d="m5 9 7 7 7-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'),
  download: svg('<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
};

/** Square artwork with a coloured initial underneath, so a missing or broken image still looks intended. */
export const art = (src, name, extra = '') => html`<span class="art ${extra}" style="background-color:hsl(${hue(name || '?')} 42% 64%)">${(name || '?').trim().charAt(0).toUpperCase()}${safeUrl(src) && html`<img src="${safeUrl(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">`}</span>`;
// Broken images remove themselves and reveal the initial.
document.addEventListener('error', (event) => event.target instanceof HTMLImageElement && event.target.closest('.art') && event.target.remove(), true);

const describe = (s) => [s.nowPlaying, s.country, s.tags?.slice(0, 3).join(', ')].filter(Boolean).join(' / ');

export const stationRow = (station, currentId) => {
  const saved = favourites.has(station);
  return html`<li class="station ${station.id === currentId ? 'current' : ''}" data-station="${station.id}" tabindex="0" role="button" aria-label="Play ${station.name}">
    ${art(station.favicon, station.name)}
    <div><h3>${station.name}</h3><p>${describe(station)}</p></div>
    <div class="spec">${[station.codec, station.bitrate ? `${station.bitrate}k` : ''].filter(Boolean).join(' ')}
      <button class="round ${saved ? 'on' : ''}" type="button" data-fav aria-label="${saved ? 'Remove from' : 'Add to'} favourites" aria-pressed="${String(saved)}">${saved ? icon.heartOn : icon.heart}</button>
    </div>
  </li>`;
};

/** Wire clicks/keys for every station row inside `root`. */
export function stationEvents(root, lookup, onPlay) {
  const act = (event) => {
    const row = event.target.closest('[data-station]');
    if (!row) return;
    const station = lookup(row.dataset.station);
    if (!station) return;
    const fav = event.target.closest('[data-fav]');
    if (fav) favourites.toggle(station);
    else onPlay(station);
  };
  root.addEventListener('click', act);
  root.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-station]')) {
      event.preventDefault();
      act(event);
    }
  });
}

// The player and results can both show the same favourite.
bus.on('library', (key) => {
  if (key !== 'aerial.favourites') return;
  const saved = new Set(favourites.all().map((s) => s.id));
  for (const fav of document.querySelectorAll('[data-station] [data-fav]')) {
    const on = saved.has(fav.closest('[data-station]').dataset.station);
    if (fav.classList.contains('on') === on) continue;
    fav.classList.toggle('on', on);
    fav.setAttribute('aria-pressed', on);
    fav.setAttribute('aria-label', on ? 'Remove from favourites' : 'Add to favourites');
    fav.innerHTML = on ? icon.heartOn : icon.heart;
  }
});

export function toast(text, ms = 7000) {
  const node = document.createElement('div');
  node.className = 'toast';
  node.textContent = text;
  $('#toasts').append(node);
  setTimeout(() => node.remove(), ms);
}
