// Station directories. Every source returns the same station shape:
// { id, source, name, url, homepage, favicon, tags[], country, countrycode, language, codec, bitrate, hls, nowPlaying }

import { getJSON, xfetch, query, relayBase } from './core/net.js';
import { normalize } from './core/util.js';

const PAGE = 40;

// ---------- Radio Browser (community directory, ~50k stations) ----------

const RB_FALLBACK = ['de1.api.radio-browser.info', 'de2.api.radio-browser.info', 'fi1.api.radio-browser.info', 'nl1.api.radio-browser.info'];
let rbHosts;

async function radioBrowser(path, params = {}, signal) {
  rbHosts ??= getJSON('https://all.api.radio-browser.info/json/servers', { timeout: 6000 })
    .then((servers) => [...new Set(servers.map((s) => s.name))].sort(() => Math.random() - 0.5))
    .catch(() => RB_FALLBACK);
  const discovered = await rbHosts;
  const hosts = discovered.length ? discovered : RB_FALLBACK;
  let lastError;
  for (const host of hosts) {
    signal?.throwIfAborted();
    try {
      const data = await getJSON(`https://${host}/json/${path}?${query(params)}`, { signal, timeout: 6000 });
      if (host !== hosts[0]) rbHosts = Promise.resolve([host, ...hosts.filter((h) => h !== host)]);
      return data;
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
    }
  }
  throw lastError;
}

const fromRadioBrowser = (s) => ({
  id: `rb:${s.stationuuid}`,
  source: 'rb',
  name: s.name.trim(),
  url: s.url_resolved || s.url,
  homepage: s.homepage,
  favicon: s.favicon,
  tags: s.tags ? s.tags.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 6) : [],
  country: s.country,
  countrycode: s.countrycode,
  language: s.language,
  codec: s.codec,
  bitrate: s.bitrate,
  hls: !!s.hls,
});

const facet = (path, map) => {
  let cache;
  return () => (cache ??= radioBrowser(path, { order: 'stationcount', reverse: true, hidebroken: true, limit: 150 }).then((rows) => rows.map(map))
    .catch((error) => {
      cache = null;
      throw error;
    }));
};

// ---------- Icecast directory (dir.xiph.org) ----------

let icecastEntries;
const loadIcecast = () =>
  (icecastEntries ??= xfetch('https://dir.xiph.org/yp.xml', { timeout: 30000 })
    .then((response) => response.text())
    .then((xml) => {
      const text = (entry, tag) => entry.getElementsByTagName(tag)[0]?.textContent.trim() ?? '';
      return [...new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('entry')].map((entry) => {
        const url = text(entry, 'listen_url');
        if (!URL.canParse(url)) return null;
        const genre = text(entry, 'genre');
        return {
          id: `icecast:${url}`,
          source: 'icecast',
          name: text(entry, 'server_name') || new URL(url).host,
          url,
          tags: genre.split(/[\s,;]+/).filter(Boolean).slice(0, 6),
          codec: text(entry, 'server_type').replace(/^(audio|application)\//, ''),
          bitrate: Number(text(entry, 'bitrate')) || 0,
          nowPlaying: text(entry, 'current_song'),
          haystack: normalize(`${text(entry, 'server_name')} ${genre}`),
        };
      }).filter(Boolean);
    })
    .catch((error) => {
      icecastEntries = null;
      throw error;
    }));

// ---------- SomaFM (curated, listener-supported) ----------

let somaChannels;
const loadSoma = () =>
  (somaChannels ??= getJSON('https://somafm.com/channels.json')
    .then(({ channels }) =>
      channels.map((c) => ({
        id: `soma:${c.id}`,
        source: 'soma',
        name: `SomaFM ${c.title}`,
        url: `https://ice1.somafm.com/${c.id}-128-mp3`,
        homepage: `https://somafm.com/${c.id}/`,
        favicon: c.largeimage || c.image,
        tags: c.genre.split('|'),
        country: 'United States',
        countrycode: 'US',
        language: 'english',
        codec: 'MP3',
        bitrate: 128,
        nowPlaying: c.lastPlaying,
        listeners: Number(c.listeners) || 0,
        haystack: normalize(`${c.title} ${c.genre} ${c.description}`),
      })).sort((a, b) => b.listeners - a.listeners),
    )
    .catch((error) => {
      somaChannels = null;
      throw error;
    }));

const filterLocal = (stations, q, page) => {
  const words = normalize(q).split(' ').filter(Boolean);
  const hits = words.length ? stations.filter((s) => words.every((w) => s.haystack.includes(w))) : stations;
  return hits.slice(page * PAGE, (page + 1) * PAGE);
};

export const SOURCES = {
  rb: {
    label: 'Radio Browser',
    filters: true,
    async search({ q, countrycode, language, tag, page = 0, signal }) {
      const rows = await radioBrowser('stations/search', {
        name: q, countrycode, language, tag,
        order: 'clickcount', reverse: true, hidebroken: true,
        // Plain-http streams cannot play on an https page unless a relay carries them.
        is_https: location.protocol === 'https:' && !(await relayBase()) ? true : '',
        limit: PAGE, offset: page * PAGE,
      }, signal);
      return rows.map(fromRadioBrowser);
    },
    countries: facet('countries', (c) => ({ value: c.iso_3166_1, label: c.name })),
    languages: facet('languages', (l) => ({ value: l.name, label: l.name })),
    tags: facet('tags', (t) => ({ value: t.name, label: t.name })),
    /** Radio Browser asks clients to report plays; it feeds their popularity ranking. */
    reportPlay: (station) => radioBrowser(`url/${station.id.slice(3)}`).catch(() => {}),
  },
  icecast: {
    label: 'Icecast',
    search: async ({ q, page = 0 }) => filterLocal(await loadIcecast(), q, page),
  },
  soma: {
    label: 'SomaFM',
    search: async ({ q, page = 0 }) => filterLocal(await loadSoma(), q, page),
  },
};
export const PAGE_SIZE = PAGE;

/** A station from a pasted stream or playlist address. */
export function customStation(input) {
  const url = new URL(input.trim());
  if (!/^https?:$/.test(url.protocol)) throw new Error('Enter an http or https address');
  return { id: `custom:${url.href}`, source: 'custom', name: url.host + (url.pathname.length > 1 ? url.pathname : ''), url: url.href, tags: [], hls: /\.m3u8($|\?)/i.test(url.href) };
}

/** Follow .pls/.m3u playlists to the first stream address they list. */
export async function resolveStream(url, signal) {
  if (!/\.(pls|m3u)($|\?)/i.test(url)) return url;
  try {
    const body = await (await xfetch(url, { signal })).text();
    return body.match(/^(?:File\d+=)?(https?:\/\/\S+)/im)?.[1] ?? url;
  } catch {
    return url;
  }
}
