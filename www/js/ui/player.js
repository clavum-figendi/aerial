// Now playing: the tape, what's on air, transport, quick switches, and four panes
// (track details, lyrics, live captions, programme/podcast).

import { bus, settings, favourites } from '../core/store.js';
import { isNative } from '../core/net.js';
import { html, $, clock, hue, langName, safeUrl } from '../core/util.js';
import { engine } from '../audio/engine.js';
import { pipeline } from '../smart/pipeline.js';
import { allLinks } from '../smart/enrich.js';
import { inAdBreak } from '../smart/ads.js';
import { art, icon, toast } from './parts.js';
import { mountTape } from './tape.js';

const TABS = [['track', 'Track'], ['lyrics', 'Lyrics'], ['captions', 'Captions'], ['programme', 'Programme']];
const LINK_GROUPS = [['listen', 'Listen'], ['about', 'About the track'], ['lyrics', 'Lyrics'], ['artist', 'The artist'], ['search', 'Search elsewhere']];
const PROGRESS_LABEL = { speech: 'Getting the speech model', speakers: 'Getting the speaker model', translation: 'Getting the translation model' };
const CYCLES = { denoise: ['auto', 'on', 'off'], adMode: ['skip', 'mute', 'off'] };
const SWITCH_TEXT = {
  denoise: { auto: 'Noise reduction when needed', on: 'Noise reduction on', off: 'Noise reduction off' },
  adMode: { skip: 'Skipping adverts', mute: 'Turning adverts down', off: 'Adverts left in' },
};

let root, mini;
let tab = 'track';
let gated = false;
let priming = false;
let reconnecting = false;
let lastError = '';
let stopTape = null;
let tapeShown = false;
let trackRender = 0;
let previewHeldRadio = false;
const SLEEP_MINUTES = [0, 15, 30, 60];
const sleep = { step: 0, until: 0, timer: 0, tick: 0 };
const narrow = matchMedia('(max-width: 979px)');
const downloads = new Map();

const now = () => pipeline.now;
/** The full player (not the empty state) is on screen for the current station. */
const shellReady = () => !!now().station && !!root.querySelector('.p-head');
const playIcon = () => engine.state === 'loading' ? icon.stop : engine.state === 'playing' ? icon.pause : icon.play;
const playLabel = () => engine.state === 'loading' ? 'Cancel tuning' : engine.state === 'playing' ? 'Pause' : 'Play';

/** What to headline: an advert being handled, the song, the programme, or just the station. */
function headline() {
  const { station, track, show, kind, language } = now();
  const plain = { cls: 'other', title: station.name, image: station.favicon, name: station.name };
  if (engine.state === 'stopped') return { ...plain, label: 'Stopped', by: 'Press play to tune in again.' };
  if (engine.state === 'error') return { ...plain, label: "Can't play this station", by: `${lastError}. Press play to try again.` };
  if (reconnecting) return { ...plain, label: 'Reconnecting', by: 'The stream dropped. Trying again.' };
  if (priming && engine.state === 'playing') return { ...plain, label: 'Filling the delay', by: `Starts in a moment, ${settings.bufferSec} s behind live` };
  if (gated) return { ...plain, cls: 'ad', label: settings.adMode === 'skip' ? 'Advert, skipping' : 'Advert, turned down', by: 'Back as soon as the break ends.', action: ['notad', 'Not an advert? Play it'] };
  if (track && kind !== 'talk') return { cls: 'music', label: 'Music', title: track.title, by: [track.artist, track.album, track.year].filter(Boolean).join(', '), image: track.artwork, name: track.artist || track.title };
  if (kind === 'talk') return { cls: 'talk', label: language ? `Talk in ${langName(language)}` : 'Talk', title: show?.title ?? station.name, by: show?.subtitle || show?.podcast?.author || station.tags?.slice(0, 3).join(', ') || '', image: show?.image || station.favicon, name: show?.title ?? station.name };
  const label = { music: 'Music', noise: 'Noise', silence: 'Silence' }[kind] ?? (engine.state === 'loading' ? 'Tuning in' : engine.mode === 'basic' ? 'Live' : 'Listening');
  return { cls: kind === 'music' ? 'music' : 'other', label, title: station.name, by: now().streamInfo?.description || station.tags?.slice(0, 3).join(', ') || station.country || '', image: station.favicon, name: station.name };
}

// ---------- panes ----------

const panes = {
  track() {
    const { track } = now();
    if (!track) return html`<p class="empty"><b>No song identified yet</b>${engine.mode === 'basic' ? 'This station only shares what it announces itself.' : 'When music plays, Aerial names it and gathers everything about it here.'}</p>`;
    const links = allLinks(track);
    const facts = [['Album', track.album], ['Released', track.year], ['Label', track.label], ['Length', track.durationSec && clock(track.durationSec)], ['Tempo', track.bpm && `${Math.round(track.bpm)} bpm`], ['ISRC', track.isrc], ['Listeners', track.stats?.listeners?.toLocaleString()]].filter(([, v]) => v);
    return html`
      ${facts.length ? html`<div class="facts">${facts.map(([k, v]) => html`<span>${k} <b>${v}</b></span>`)}</div>` : ''}
      ${track.tags.length ? html`<div class="tags">${track.tags.map((t) => html`<span>${t}</span>`)}</div>` : ''}
      ${safeUrl(track.preview) && html`<audio class="preview" controls preload="none" src="${safeUrl(track.preview)}" aria-label="30-second preview"></audio>`}
      ${LINK_GROUPS.map(([group, title]) => {
        const items = links.filter((l) => l.group === group);
        return items.length ? html`<h3>${title}</h3><div class="links ${group}">${items.map((l) => html`<a href="${l.url}" target="_blank" rel="noopener noreferrer">${l.label}</a>`)}</div>` : '';
      })}
      ${track.mixes?.length ? html`<h3>Heard in these mixes</h3><div class="links">${track.mixes.map((m) => html`<a href="${m.url}" target="_blank" rel="noopener noreferrer">${m.name}${m.by ? ` by ${m.by}` : ''}</a>`)}</div>` : ''}
      ${track.about ? html`<h3>About this song</h3><p class="bio">${track.about}</p>` : ''}
      ${track.bio ? html`<h3>${track.artist}</h3><p class="bio">${track.bio}</p>` : ''}
      ${track.similar?.length ? html`<h3>Similar artists</h3><div class="tags">${track.similar.map((s) => html`<span>${s}</span>`)}</div>` : ''}
      ${track.sources.length ? html`<p class="credit">Details from ${track.sources.join(', ')}.</p>` : ''}`;
  },

  lyrics() {
    const { track } = now();
    const lyrics = track?.lyrics;
    if (!track) return html`<p class="empty"><b>No song identified yet</b>Lyrics appear once Aerial knows what's playing.</p>`;
    if (!lyrics) return html`<p class="empty"><b>No lyrics found for this one</b>The Track pane has search links for Genius and Musixmatch.</p>`;
    if (lyrics.instrumental) return html`<p class="empty"><b>Instrumental</b>Nothing to sing along to.</p>`;
    const lines = lyrics.synced ?? lyrics.plain.split('\n').map((text) => ({ text }));
    return html`
      <div class="lyrics ${lyrics.synced ? 'synced' : ''}">${lines.map((line) => html`<p ${line.t != null ? html`data-t="${line.t}"` : ''}>${line.text || ' '}</p>`)}</div>
      <p class="credit">Lyrics from ${lyrics.source}.${lyrics.synced ? ' Tap the line being sung to bring the highlight in step.' : ''}</p>`;
  },

  captions() {
    const { entries, regions } = now();
    if (!entries.length) {
      return html`<p class="empty">${
        engine.mode === 'basic' ? html`<b>Captions need access to the audio</b>This station blocks web pages from analysing its stream. ${isNative() ? '' : 'A relay (Settings, Reaching stations) or the Android app gets around that.'}`
        : !settings.captions ? html`<b>Captions are off</b>Switch them on below the play button.`
        : html`<b>Nothing said yet</b>When someone speaks, their words appear here, in step with the voice.`}</p>`;
    }
    return html`<div class="pane-tools"><button class="linkbtn" type="button" data-act="save-captions">Save transcript</button><button class="linkbtn" type="button" data-act="copy-captions">Copy</button></div>
      <div class="captions">${entries.map((entry) => html`<div class="entry ${settings.adMode !== 'off' && inAdBreak(regions, entry.t0) ? 'in-ad' : ''}" data-t0="${entry.t0}" data-t1="${entry.t1}">
      <p dir="auto">${entry.lines.map((line, i) => html`${line.speaker != null && line.speaker !== entry.lines[i - 1]?.speaker ? html`<span class="who" style="--h:${hue(`voice${line.speaker * 7}`)}">Speaker ${line.speaker + 1}</span>` : ''}${line.text} `)}</p>
      ${entry.translation && html`<p class="tr" lang="${settings.targetLang}">${entry.translation}</p>`}
    </div>`)}</div>`;
  },

  programme() {
    const { show, station } = now();
    if (!show) return html`<p class="empty"><b>No programme identified yet</b>During talk, Aerial checks ${station.name}'s published schedule and public podcast directories, and lists episodes you can download.</p>`;
    const { podcast } = show;
    const episode = (e, playing) => html`<div class="episode ${playing ? 'playing' : ''}">
      <b>${e.title}</b><small>${[playing && 'Probably this episode', e.date && new Date(e.date).toLocaleDateString()].filter(Boolean).join(', ')}</small>
      ${e.audio ? html`<a class="round get" href="${e.audio}" download target="_blank" rel="noopener noreferrer" aria-label="Download ${e.title}">${icon.download}</a>` : html`<a class="get" href="${e.page}" target="_blank" rel="noopener noreferrer">Open</a>`}
    </div>`;
    return html`
      <div class="facts"><span>On air <b>${show.title}</b></span><span>Found through <b>${show.via}</b></span></div>
      ${show.description ? html`<p class="bio" style="margin-top:10px">${show.description}</p>` : ''}
      ${show.url ? html`<div class="links" style="margin-top:12px"><a href="${show.url}" target="_blank" rel="noopener noreferrer">Programme page</a></div>` : ''}
      ${podcast ? html`
        <h3>As a podcast: ${podcast.title}${podcast.author ? ` by ${podcast.author}` : ''}</h3>
        <div class="links">${podcast.pages.map((p) => html`<a href="${p.url}" target="_blank" rel="noopener noreferrer">${p.label}</a>`)}${podcast.feed && html`<a href="${podcast.feed}" target="_blank" rel="noopener noreferrer">RSS feed</a>`}</div>
        ${podcast.episodes.length ? html`<h3>Episodes</h3>${podcast.playing ? episode(podcast.playing, true) : ''}${podcast.episodes.filter((e) => e !== podcast.playing).slice(0, 12).map((e) => episode(e, false))}` : ''}` : ''}`;
  },
};

// ---------- rendering ----------

function renderPane() {
  if (!shellReady()) return;
  const pane = $('.pane', root);
  const follow = tab === 'captions' && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80;
  const previewing = [...pane.querySelectorAll('.preview')].find((audio) => !audio.paused); // keep a playing preview alive
  pane.innerHTML = panes[tab]();
  if (previewing) $('.preview', pane)?.replaceWith(previewing);
  markPosition();
  if (follow) pane.scrollTop = pane.scrollHeight; // keep up with new captions unless the reader scrolled back
}

function selectTab(next) {
  tab = next;
  $('.pane', root).scrollTop = 0;
  for (const button of root.querySelectorAll('[data-tab]')) button.setAttribute('aria-selected', button.dataset.tab === tab);
  renderPane();
}

/** Highlight the caption and lyric line under the playhead. */
function markPosition() {
  const head = engine.head;
  if (tab === 'captions') {
    for (const node of root.querySelectorAll('.entry')) {
      node.classList.toggle('ahead', Number(node.dataset.t0) > head);
      node.classList.toggle('now', Number(node.dataset.t0) <= head && head < Number(node.dataset.t1));
    }
  } else if (tab === 'lyrics') {
    const start = now().track?.startedAt;
    if (start == null) return;
    const lines = [...root.querySelectorAll('.lyrics.synced p')];
    const at = head - start;
    const current = lines.findLastIndex((p) => Number(p.dataset.t) <= at);
    lines.forEach((p, i) => { p.classList.toggle('sung', i < current); p.classList.toggle('now', i === current); });
  }
}

function renderOnAir() {
  if (!shellReady()) return;
  const h = headline();
  $('.onair', root).innerHTML = html`${art(h.image, h.name)}<div><span class="kind ${h.cls}">${h.label}</span><h1>${h.title}</h1><p class="by">${h.by} ${h.action && html`<button class="linkbtn" type="button" data-act="${h.action[0]}">${h.action[1]}</button>`}</p></div>`;
  mini.innerHTML = html`${art(h.image, h.name)}<span><b>${h.title}</b><small>${h.cls === 'music' || h.cls === 'talk' ? h.by || now().station.name : h.label}</small></span><span class="round" data-toggle role="button" aria-label="${playLabel()}">${playIcon()}</span>`;
}

function renderTransport() {
  if (!shellReady()) return;
  const button = $('.playbtn', root);
  button.innerHTML = playIcon();
  button.classList.toggle('busy', engine.state === 'loading');
  button.setAttribute('aria-label', playLabel());
  const miniToggle = $('[data-toggle]', mini);
  if (miniToggle) miniToggle.innerHTML = playIcon();
  renderDelay();
}

function renderDelay() {
  const live = $('.golive', root);
  if (!live) return;
  const behind = Math.round(engine.delay);
  live.hidden = engine.mode === 'basic';
  live.classList.toggle('behind', behind >= 2);
  live.textContent = behind >= 2 ? `${behind} s behind, go live` : 'Live';
  $('.tape', root)?.setAttribute('aria-valuetext', behind >= 2 ? `${behind} seconds behind live` : 'Live');
}

/** Captions as plain text: clock time, speaker, words, translation. */
function transcriptText() {
  const { station, entries } = now();
  const body = entries.map((entry) => {
    const time = new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const said = entry.lines.map((line, i) => `${line.speaker != null && line.speaker !== entry.lines[i - 1]?.speaker ? `${i ? '\n' : ''}Speaker ${line.speaker + 1}: ` : ''}${line.text}`).join(' ');
    return `[${time}] ${said}${entry.translation ? `\n    ${entry.translation}` : ''}`;
  });
  return `${station.name}, ${new Date(entries[0].at).toLocaleDateString()}\n\n${body.join('\n\n')}\n`;
}

function saveTranscript() {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([transcriptText()], { type: 'text/plain' }));
  link.download = `${now().station.name.replace(/[^\p{L}\p{N}]+/gu, '-')}-transcript.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

/** Sleep timer: fade out and stop after the chosen time. */
function setSleep(step) {
  clearTimeout(sleep.timer);
  clearInterval(sleep.tick);
  const minutes = SLEEP_MINUTES[step];
  Object.assign(sleep, { step, until: minutes ? Date.now() + minutes * 60000 : 0 });
  if (minutes) {
    sleep.timer = setTimeout(() => { setSleep(0); engine.fadeOut(); }, minutes * 60000);
    sleep.tick = setInterval(renderSwitches, 30000);
  }
  renderSwitches();
}

const openPlayer = () => {
  root.classList.add('open');
  if (narrow.matches && !history.state?.player) history.pushState({ player: true }, ''); // so Back closes the sheet
};
const closePlayer = () => (history.state?.player ? history.back() : root.classList.remove('open'));

function renderSwitches() {
  if (!shellReady()) return;
  const translateLabel = `Translating into ${langName(settings.targetLang)}`;
  const items = [
    ['captions', settings.captions ? 'Captions on' : 'Captions off', settings.captions, false],
    ['translate', settings.translate ? translateLabel : 'Translation off', settings.translate, false],
    ['denoise', SWITCH_TEXT.denoise[settings.denoise], settings.denoise !== 'off', now().denoising],
    ['adMode', SWITCH_TEXT.adMode[settings.adMode], settings.adMode !== 'off', gated],
    ['sleep', sleep.until ? `Stops in ${Math.max(1, Math.ceil((sleep.until - Date.now()) / 60000))} min` : 'Sleep timer off', !!sleep.until, false],
  ];
  $('.switches', root).innerHTML = html`${items.map(([key, label, on, active]) => html`<button class="switch ${active ? 'active' : ''}" type="button" data-switch="${key}" aria-pressed="${on}"><i></i>${label}</button>`)}`;
}

function renderHead() {
  const { station, streamInfo } = now();
  if (!shellReady()) return;
  $('.p-head div', root).innerHTML = html`<h2>${station.name}</h2><p>${[station.country, [station.codec, station.bitrate && `${station.bitrate}k`].filter(Boolean).join(' '), streamInfo?.genre].filter(Boolean).join(' / ')}${safeUrl(station.homepage) && html` / <a href="${safeUrl(station.homepage)}" target="_blank" rel="noopener noreferrer">Website</a>`}</p>`;
  const fav = $('[data-act="fav"]', root);
  const on = favourites.has(station);
  fav.innerHTML = on ? icon.heartOn : icon.heart;
  fav.classList.toggle('on', on);
  fav.setAttribute('aria-pressed', on);
}

function renderTape() {
  stopTape?.();
  stopTape = null;
  const wrap = $('.tape-wrap', root);
  if (engine.mode === 'smart') {
    wrap.innerHTML = html`<canvas class="tape" tabindex="0" role="slider" aria-label="Position in the buffered broadcast. Arrow keys move five seconds."></canvas>`;
    stopTape = mountTape($('.tape', wrap));
  } else {
    wrap.innerHTML = html`<p class="tape-note" style="margin-inline:18px"><b>Playing in basic mode.</b> This station doesn't let web pages analyse its audio, so captions, noise reduction and advert skipping are off here. ${isNative() ? '' : 'Add a relay under Settings, Reaching stations, or use the Android app.'}</p>`;
  }
}

function renderProgress({ what, pct }) {
  const slot = $('.progress-slot', root);
  if (!slot) return;
  if (pct >= 100) downloads.delete(what); else downloads.set(what, pct);
  slot.innerHTML = html`${[...downloads].map(([name, p]) => html`<div class="progress">${PROGRESS_LABEL[name]} (one-time download), ${Math.round(p)}%<div><i style="width:${p}%"></i></div></div>`)}`;
}

function renderShell() {
  const { station } = now();
  mini.hidden = !station;
  if (!station) {
    root.innerHTML = html`<button class="round close" type="button" data-act="close" aria-label="Close">${icon.down}</button><p class="empty"><b>Nothing tuned in</b>Pick a station and Aerial starts listening along: naming songs, captioning talk, skipping adverts.</p>`;
    return;
  }
  root.innerHTML = html`
    <header class="p-head"><div></div>
      <button class="round" type="button" data-act="fav" aria-label="Favourite this station"></button>
      <button class="round close" type="button" data-act="close" aria-label="Close">${icon.down}</button>
    </header>
    <div class="tape-wrap"></div>
    <section class="onair" aria-live="polite"></section>
    <div class="transport">
      <button class="playbtn" type="button" data-act="toggle"></button>
      <input class="volume" type="range" min="0" max="1" step="0.01" value="${engine.volume}" aria-label="Volume">
      <button class="golive" type="button" data-act="live"></button>
    </div>
    <div class="switches" role="group" aria-label="Listening options"></div>
    <div class="progress-slot"></div>
    <div class="segmented tabs" role="tablist">${TABS.map(([id, label]) => html`<button type="button" role="tab" data-tab="${id}" aria-selected="${id === tab}">${label}</button>`)}</div>
    <div class="pane" role="tabpanel"></div>`;
  renderHead(); renderOnAir(); renderTransport(); renderSwitches(); renderPane();
}

// ---------- wiring ----------

export function mountPlayer() {
  root = $('#player');
  mini = $('#mini');

  root.addEventListener('click', (event) => {
    const target = event.target.closest('[data-act], [data-tab], [data-switch], .lyrics.synced p[data-t]');
    if (!target) return;
    const { act, switch: key } = target.dataset;
    if (target.dataset.tab) selectTab(target.dataset.tab);
    else if (act === 'toggle') engine.toggle();
    else if (act === 'live') engine.goLive();
    else if (act === 'close') closePlayer();
    else if (act === 'notad') pipeline.dismissAd();
    else if (act === 'save-captions') saveTranscript();
    else if (act === 'copy-captions') navigator.clipboard.writeText(transcriptText()).then(() => toast('Transcript copied'), () => toast('Copying was blocked by the browser'));
    else if (key === 'sleep') setSleep((sleep.step + 1) % SLEEP_MINUTES.length);
    else if (act === 'fav') { favourites.toggle(now().station); renderHead(); }
    else if (key) settings[key] = CYCLES[key] ? CYCLES[key][(CYCLES[key].indexOf(settings[key]) + 1) % CYCLES[key].length] : !settings[key];
    else if (now().track) { now().track.startedAt = engine.head - Number(target.dataset.t); markPosition(); }
  });
  root.addEventListener('input', (event) => event.target.matches('.volume') && (engine.volume = Number(event.target.value)));
  mini.addEventListener('click', (event) => (event.target.closest('[data-toggle]') ? engine.toggle() : openPlayer()));
  window.addEventListener('popstate', () => root.classList.remove('open'));

  // A 30-second preview takes the radio's place while it plays (the radio waits in its buffer).
  root.addEventListener('play', (event) => {
    if (!event.target.matches('.preview') || engine.state !== 'playing') return;
    previewHeldRadio = true;
    engine.pause();
  }, true);
  for (const type of ['pause', 'ended']) {
    root.addEventListener(type, (event) => {
      if (!event.target.matches('.preview') || !previewHeldRadio) return;
      previewHeldRadio = false;
      engine.resume();
    }, true);
  }

  bus.on('engine', ({ state, message, retrying }) => {
    reconnecting = !!retrying;
    if (state === 'error') lastError = message;
    if (state === 'stopped') setSleep(0);
    if (state === 'playing' && !tapeShown) { tapeShown = true; renderTape(); }
    renderTransport();
    renderOnAir();
  });
  bus.on('now:station', () => {
    stopTape?.();
    stopTape = null;
    tapeShown = gated = priming = reconnecting = false;
    downloads.clear();
    renderShell();
    openPlayer();
  });
  bus.on('now:info', renderHead);
  bus.on('now:kind', () => {
    renderOnAir();
    // Follow the broadcast between song details and captions unless the user is reading something else.
    if (now().kind === 'music' && tab === 'captions') selectTab('track');
    else if (now().kind === 'talk' && tab === 'track' && settings.captions) selectTab('captions');
  });
  bus.on('now:track', () => {
    renderOnAir();
    clearTimeout(trackRender); // sources answer in bursts; redraw once they settle
    if (tab === 'track' || tab === 'lyrics') trackRender = setTimeout(renderPane, 150);
  });
  bus.on('now:show', () => { renderOnAir(); if (tab === 'programme') renderPane(); });
  bus.on('now:captions', () => { renderOnAir(); if (tab === 'captions') renderPane(); });
  bus.on('now:denoise', renderSwitches);
  bus.on('now:ads', () => tab === 'captions' && renderPane());
  bus.on('position', (position) => {
    if (position.gated !== gated || position.priming !== priming) { ({ gated, priming } = position); renderOnAir(); renderSwitches(); }
    renderDelay();
    markPosition();
  });
  bus.on('progress', renderProgress);
  bus.on('settings', (key) => {
    if (['captions', 'translate', 'denoise', 'adMode', 'targetLang'].includes(key)) { renderSwitches(); if (tab === 'captions') renderPane(); }
  });
  bus.on('library', renderHead);

  renderShell();
}
