// Entry point: routing between the three sections, the player, first-run introduction, notices.

import { bus, settings } from './core/store.js';
import { $ } from './core/util.js';
import { mountDiscover } from './ui/discover.js';
import { mountLibrary } from './ui/library.js';
import { mountSettings } from './ui/settings.js';
import { mountPlayer } from './ui/player.js';
import { runOnboarding } from './ui/onboarding.js';
import { toast } from './ui/parts.js';
import { engine } from './audio/engine.js';

const view = $('#view');
const intro = () => runOnboarding({ onDone: ({ openSettings }) => { location.hash = openSettings ? '#settings' : '#discover'; } });
const ROUTES = {
  discover: mountDiscover,
  library: mountLibrary,
  settings: (node) => mountSettings(node, { onReplayIntro: intro }),
};

function route() {
  const name = Object.hasOwn(ROUTES, location.hash.slice(1)) ? location.hash.slice(1) : 'discover';
  for (const link of document.querySelectorAll('.nav [data-tab]')) {
    link.dataset.tab === name ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current');
  }
  $('#player').classList.remove('open');
  view.scrollTop = 0;
  // Each section owns its listeners and can detect late responses after navigation.
  const section = document.createElement('div');
  view.replaceChildren(section);
  ROUTES[name](section);
}

bus.on('notice', (text) => toast(text));
// Space plays and pauses from anywhere except while typing or on a control that uses it.
window.addEventListener('keydown', (event) => {
  if (event.key !== ' ' || event.target.closest('input, select, textarea, button, a, summary, [role="button"], [role="slider"]')) return;
  event.preventDefault();
  engine.toggle();
});
window.addEventListener('hashchange', route);

mountPlayer();
route();
if (!settings.onboarded) intro();

// Offline shell for the installed web app; the Android app ships its files and needs none.
if ('serviceWorker' in navigator && !window.Capacitor?.isNativePlatform?.() && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
