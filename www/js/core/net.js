// Network access that works on a static site: direct fetch where CORS allows, otherwise the relay
// (the Android app's built-in loopback relay, or a user-supplied one on the web), otherwise JSONP.

import { settings } from './store.js';

export const isNative = () => !!window.Capacitor?.isNativePlatform?.();
export const native = (method, options = {}) => window.Capacitor.nativePromise('Aerial', method, options);

export class RelayNeeded extends Error {
  constructor(url) {
    super(`Needs a relay: ${new URL(url).host} does not allow direct access from a web page`);
    this.name = 'RelayNeeded';
  }
}

let nativeRelay;
/** Relay URL prefix (target URL is appended, encoded), or '' when none is available. */
export const relayBase = async () =>
  isNative() ? (nativeRelay ??= native('relay').then((r) => r.base)) : settings.relay.trim();

export const viaRelay = async (url) => {
  const base = await relayBase();
  return base ? base + encodeURIComponent(url) : '';
};

const blockedOrigins = new Map(); // origin → time it last refused a direct request
const BLOCK_MEMORY_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT = 15000;

/** fetch() that falls back to the relay when the direct request is blocked. `cors:false` skips the direct try. */
export async function xfetch(url, { cors = true, directOnly = false, timeout = DEFAULT_TIMEOUT, ...init } = {}) {
  const deadline = AbortSignal.timeout(timeout);
  init.signal = init.signal && AbortSignal.any ? AbortSignal.any([init.signal, deadline]) : init.signal ?? deadline;
  // Named providers and localhost must never be forwarded through the station relay.
  if (directOnly) return fetch(url, init);
  const origin = new URL(url).origin;
  const mixed = location.protocol === 'https:' && url.startsWith('http:');
  if (cors && !mixed && !(Date.now() - blockedOrigins.get(origin) < BLOCK_MEMORY_MS)) {
    try {
      return await fetch(url, init);
    } catch (error) {
      if (init.signal.aborted) throw error;
      // A failed fetch is either CORS or the network; only remember it as CORS while online, and not forever.
      if (navigator.onLine !== false) blockedOrigins.set(origin, Date.now());
    }
  }
  const relayed = await viaRelay(url);
  if (!relayed) throw new RelayNeeded(url);
  return fetch(relayed, init);
}

export async function getJSON(url, init) {
  const response = await xfetch(url, init);
  if (!response.ok) throw new Error(`${response.status} from ${new URL(url).host}`);
  return response.json();
}

export const postJSON = (url, body, { headers, ...init } = {}) =>
  getJSON(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers }, ...init });

let jsonpSeq = 0;
function jsonp(url, param, timeout) {
  return new Promise((resolve, reject) => {
    const name = `__aerial_jsonp_${jsonpSeq++}`;
    const script = document.createElement('script');
    const finish = (settle, value) => {
      clearTimeout(timer);
      delete window[name];
      script.remove();
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, new Error(`Timed out: ${new URL(url).host}`)), timeout);
    window[name] = (data) => finish(resolve, data);
    script.onerror = () => finish(reject, new Error(`Failed to load ${new URL(url).host}`));
    script.src = `${url}${url.includes('?') ? '&' : '?'}${param}=${name}`;
    document.head.append(script);
  });
}

/** JSON from an API without CORS headers: through the relay when there is one, JSONP otherwise. */
export async function getJSONP(url, { param = 'callback', timeout = DEFAULT_TIMEOUT } = {}) {
  return (await relayBase()) ? getJSON(url, { cors: false, timeout }) : jsonp(url, param, timeout);
}

export const query = (params) =>
  new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString();
