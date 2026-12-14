// Track enrichment: given "artist – title", gather everything public about it from many sources at
// once and merge the answers as they arrive. Every source is independent and optional.

import { settings } from '../core/store.js';
import { getJSON, getJSONP, postJSON, query, relayBase } from '../core/net.js';
import { bestMatch, normalize, safeUrl, similarity, sleep } from '../core/util.js';

const enc = encodeURIComponent;

/** id → [label, group, search-URL builder]. Search links are only shown when no exact link was found. */
export const SERVICES = {
  songlink: ['All platforms', 'listen'],
  spotify: ['Spotify', 'listen', (q) => `https://open.spotify.com/search/${q}`],
  appleMusic: ['Apple Music', 'listen', (q) => `https://music.apple.com/search?term=${q}`],
  youtube: ['YouTube', 'listen', (q) => `https://www.youtube.com/results?search_query=${q}`],
  youtubeMusic: ['YouTube Music', 'listen', (q) => `https://music.youtube.com/search?q=${q}`],
  bandcamp: ['Bandcamp', 'listen', (q) => `https://bandcamp.com/search?q=${q}`],
  soundcloud: ['SoundCloud', 'listen', (q) => `https://soundcloud.com/search?q=${q}`],
  mixcloud: ['Mixcloud', 'listen', (q) => `https://www.mixcloud.com/search/?q=${q}`],
  deezer: ['Deezer', 'listen', (q) => `https://www.deezer.com/search/${q}`],
  tidal: ['Tidal', 'listen', (q) => `https://tidal.com/search?q=${q}`],
  amazonMusic: ['Amazon Music', 'listen'],
  pandora: ['Pandora', 'listen'],
  audiomack: ['Audiomack', 'listen'],
  audius: ['Audius', 'listen'],
  anghami: ['Anghami', 'listen'],
  boomplay: ['Boomplay', 'listen'],
  napster: ['Napster', 'listen'],
  yandex: ['Yandex Music', 'listen'],
  lastfm: ['Last.fm', 'about', (q, t) => `https://www.last.fm/music/${enc(t.artist)}/_/${enc(t.title)}`],
  musicbrainz: ['MusicBrainz', 'about', (q) => `https://musicbrainz.org/search?query=${q}&type=recording`],
  discogs: ['Discogs', 'about', (q) => `https://www.discogs.com/search/?q=${q}&type=release`],
  wikipedia: ['Wikipedia', 'about'],
  wikidata: ['Wikidata', 'about'],
  allmusic: ['AllMusic', 'about'],
  rateyourmusic: ['Rate Your Music', 'about'],
  genius: ['Genius', 'lyrics', (q) => `https://genius.com/search?q=${q}`],
  musixmatch: ['Musixmatch', 'lyrics', (q) => `https://www.musixmatch.com/search/${q}`],
  lrclib: ['LRCLIB', 'lyrics'],
  homepage: ['Official site', 'artist'],
  instagram: ['Instagram', 'artist'],
  facebook: ['Facebook', 'artist'],
  x: ['X', 'artist'],
  tiktok: ['TikTok', 'artist'],
  songkick: ['Songkick', 'artist'],
  bandsintown: ['Bandsintown', 'artist'],
};

const HOSTS = [
  [/bandcamp\.com/, 'bandcamp'], [/soundcloud\.com/, 'soundcloud'], [/mixcloud\.com/, 'mixcloud'],
  [/open\.spotify\.com/, 'spotify'], [/music\.apple\.com|itunes\.apple\.com/, 'appleMusic'], [/music\.youtube\.com/, 'youtubeMusic'],
  [/youtube\.com|youtu\.be/, 'youtube'], [/deezer\.com/, 'deezer'], [/tidal\.com/, 'tidal'], [/music\.amazon\./, 'amazonMusic'],
  [/last\.fm/, 'lastfm'], [/discogs\.com/, 'discogs'], [/wikidata\.org/, 'wikidata'], [/wikipedia\.org/, 'wikipedia'],
  [/allmusic\.com/, 'allmusic'], [/rateyourmusic\.com/, 'rateyourmusic'], [/genius\.com/, 'genius'], [/musixmatch\.com/, 'musixmatch'],
  [/instagram\.com/, 'instagram'], [/facebook\.com/, 'facebook'], [/twitter\.com|\/\/x\.com/, 'x'], [/tiktok\.com/, 'tiktok'],
  [/songkick\.com/, 'songkick'], [/bandsintown\.com/, 'bandsintown'],
];
const serviceOf = (url) => HOSTS.find(([pattern]) => pattern.test(url))?.[1];
const link = (id, url, scope = 'track') => safeUrl(url) && { id, url, scope };

const pick = (rows, q, artistOf, titleOf) => bestMatch(rows, [q.artist, q.title], [artistOf, titleOf]);
/** Like pick, but also recognises a station that sends "Title - Artist"; then `swapped` is set. */
function pickEitherWay(rows, q, artistOf, titleOf) {
  const hit = pick(rows, q, artistOf, titleOf);
  if (hit) return { hit, swapped: false };
  const reversed = bestMatch(rows, [q.title, q.artist], [artistOf, titleOf], 0.8);
  return reversed ? { hit: reversed, swapped: true } : null;
}

const EDITION = /\s*[([][^)\]]*\b(remaster(ed)?|radio edit|single version|album version|original version|explicit|clean|mono|stereo|bonus track)\b[^)\]]*[)\]]/gi;
const GUESTS = /\s+[([]?\b(feat|ft|featuring)\b\.?\s.*$/i;
/** What to search for: the song without edition notes or guest credits, which trip up catalogues. */
export const searchTerms = ({ artist, title }) => ({
  artist: artist.replace(GUESTS, '').trim() || artist,
  title: title.replace(EDITION, '').replace(GUESTS, '').trim() || title,
});
const lucene = (text) => text.replace(/["\\]/g, '\\$&');

// MusicBrainz allows one request per second per client.
let mbQueue = Promise.resolve();
const musicbrainz = (path) => {
  const run = mbQueue.then(() => getJSON(`https://musicbrainz.org/ws/2/${path}${path.includes('?') ? '&' : '?'}fmt=json`));
  mbQueue = run.catch(() => {}).then(() => sleep(1100));
  return run;
};

/** "[mm:ss.xx] line" → [{ t, text }] */
const parseSynced = (lrc) =>
  [...lrc.matchAll(/^\[(\d+):(\d+(?:\.\d+)?)\]\s?(.*)$/gm)].map(([, m, s, text]) => ({ t: Number(m) * 60 + Number(s), text }));

const SOURCES = {
  async musicbrainz(q, update) {
    const { recordings } = await musicbrainz(`recording?query=${enc(`recording:"${lucene(q.title)}" AND artist:"${lucene(q.artist)}"`)}&limit=5`);
    const rec = pick(recordings.filter((r) => r.score >= 80), q, (r) => r['artist-credit']?.map((c) => c.name).join(' '), (r) => r.title);
    if (!rec) return;
    const release = rec.releases?.find((r) => r['release-group']?.['primary-type'] === 'Album') ?? rec.releases?.[0];
    const group = release?.['release-group']?.id;
    update({
      mbid: rec.id,
      album: release?.title,
      year: rec['first-release-date']?.slice(0, 4),
      durationSec: rec.length / 1000 || undefined,
      isrc: rec.isrcs?.[0],
      tags: rec.tags?.toSorted((a, b) => b.count - a.count).map((t) => t.name),
      artwork: group && `https://coverartarchive.org/release-group/${group}/front-500`,
      links: [link('musicbrainz', `https://musicbrainz.org/recording/${rec.id}`)],
    });

    const artistId = rec['artist-credit']?.[0]?.artist?.id;
    if (!artistId) return;
    const artist = await musicbrainz(`artist/${artistId}?inc=url-rels+genres`);
    const links = artist.relations.map((r) => {
      const url = r.url?.resource ?? '';
      const id = r.type === 'official homepage' ? 'homepage' : serviceOf(url);
      return id && !r.ended && link(id, url, 'artist');
    }).filter(Boolean);
    update({
      artistInfo: { country: artist.country, type: artist.type, begin: artist['life-span']?.begin?.slice(0, 4), note: artist.disambiguation },
      tags: artist.genres?.toSorted((a, b) => b.count - a.count).map((g) => g.name),
      links,
    });

    const wikidata = links.find((l) => l.id === 'wikidata')?.url.split('/').pop();
    if (!wikidata) return;
    const lang = settings.targetLang;
    const sites = (await getJSON(`https://www.wikidata.org/w/api.php?${query({ action: 'wbgetentities', ids: wikidata, props: 'sitelinks', sitefilter: `${lang}wiki|enwiki`, format: 'json', origin: '*' })}`)).entities[wikidata].sitelinks;
    const site = sites[`${lang}wiki`] ? lang : 'en';
    const page = sites[`${site}wiki`]?.title;
    if (!page) return;
    const summary = await getJSON(`https://${site}.wikipedia.org/api/rest_v1/page/summary/${enc(page.replace(/ /g, '_'))}`);
    update({ bio: summary.extract, artistImage: summary.thumbnail?.source, links: [link('wikipedia', summary.content_urls?.desktop?.page, 'artist')] });
  },

  async itunes(q, update) {
    const { results } = await getJSONP(`https://itunes.apple.com/search?${query({ term: `${q.artist} ${q.title}`, entity: 'song', limit: 8 })}`);
    const { hit, swapped } = pickEitherWay(results, q, (r) => r.artistName, (r) => r.trackName) ?? {};
    if (!hit) return;
    update({
      album: hit.collectionName,
      year: hit.releaseDate?.slice(0, 4),
      durationSec: hit.trackTimeMillis / 1000 || undefined,
      artwork: hit.artworkUrl100?.replace('100x100', '600x600'),
      preview: hit.previewUrl,
      tags: [hit.primaryGenreName],
      links: [link('appleMusic', hit.trackViewUrl)],
    });
    return { url: hit.trackViewUrl, swapped, artist: hit.artistName, title: hit.trackName };
  },

  async deezer(q, update) {
    const { data } = await getJSONP(`https://api.deezer.com/search?${query({ q: `artist:"${q.artist}" track:"${q.title}"`, limit: 8, output: (await relayBase()) ? '' : 'jsonp' })}`);
    const { hit, swapped } = pickEitherWay(data, q, (r) => r.artist.name, (r) => r.title) ?? {};
    if (!hit) return;
    update({ album: hit.album?.title, durationSec: hit.duration, artwork: hit.album?.cover_xl, preview: hit.preview, artistImage: hit.artist.picture_big, links: [link('deezer', hit.link)] });
    const full = await getJSONP(`https://api.deezer.com/track/${hit.id}${(await relayBase()) ? '' : '?output=jsonp'}`);
    update({ bpm: full.bpm || undefined, isrc: full.isrc, year: full.release_date?.slice(0, 4), explicit: full.explicit_lyrics || undefined });
    return { url: hit.link, swapped, artist: hit.artist.name, title: hit.title };
  },

  async lrclib(q, update) {
    const params = query({ artist_name: q.artist, track_name: q.title });
    const hit =
      (await getJSON(`https://lrclib.net/api/get?${params}`).catch(() => null)) ??
      pick(await getJSON(`https://lrclib.net/api/search?${params}`), q, (r) => r.artistName, (r) => r.trackName);
    if (!hit || !(hit.instrumental || hit.plainLyrics || hit.syncedLyrics)) return;
    update({
      durationSec: hit.duration || undefined,
      lyrics: hit.instrumental
        ? { instrumental: true, source: 'LRCLIB' }
        : { plain: hit.plainLyrics, synced: hit.syncedLyrics ? parseSynced(hit.syncedLyrics) : null, source: 'LRCLIB' },
    });
  },

  async lastfm(q, update) {
    if (!settings.lastfmKey) return;
    const call = (method, extra) => getJSON(`https://ws.audioscrobbler.com/2.0/?${query({ method, api_key: settings.lastfmKey, artist: q.artist, autocorrect: 1, format: 'json', ...extra })}`);
    const [{ track }, { artist }] = await Promise.all([call('track.getInfo', { track: q.title }), call('artist.getInfo')]);
    const strip = (text) => text?.replace(/<a [^>]*>.*?<\/a>\.?/g, '').trim();
    update({
      tags: [...(track?.toptags?.tag ?? []), ...(artist?.tags?.tag ?? [])].map((t) => t.name.toLowerCase()),
      stats: track && { listeners: Number(track.listeners), plays: Number(track.playcount) },
      about: strip(track?.wiki?.summary),
      bio: strip(artist?.bio?.summary),
      similar: artist?.similar?.artist?.map((a) => a.name),
      links: [link('lastfm', track?.url)],
    });
  },

  async discogs(q, update) {
    if (!settings.discogsToken) return;
    const { results } = await getJSON(`https://api.discogs.com/database/search?${query({ artist: q.artist, track: q.title, type: 'release', per_page: 5, token: settings.discogsToken })}`);
    const hit = results?.[0];
    if (!hit) return;
    update({ label: hit.label?.[0], year: hit.year, tags: [...(hit.genre ?? []), ...(hit.style ?? [])].map((t) => t.toLowerCase()), artwork: hit.cover_image, links: [link('discogs', `https://www.discogs.com${hit.uri}`)] });
  },

  async genius(q, update) {
    if (!settings.geniusToken) return;
    const { response } = await getJSON(`https://api.genius.com/search?${query({ q: `${q.artist} ${q.title}`, access_token: settings.geniusToken })}`);
    const hit = pick(response.hits.map((h) => h.result), q, (r) => r.primary_artist.name, (r) => r.title);
    if (hit) update({ artwork: hit.song_art_image_url, links: [link('genius', hit.url)] });
  },

  async mixcloud(q, update) {
    const { data } = await getJSON(`https://api.mixcloud.com/search/?${query({ q: `${q.artist} ${q.title}`, type: 'cloudcast', limit: 4 })}`);
    update({ mixes: data?.map((m) => ({ name: m.name, by: m.user?.name, url: safeUrl(m.url) })).filter((m) => m.url) });
  },

  /** Bandcamp has no open API; its site search endpoint is only reachable through a relay. */
  async bandcamp(q, update) {
    if (!(await relayBase())) return;
    const { auto } = await postJSON('https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic', { search_text: `${q.artist} ${q.title}`, search_filter: 't', full_page: false, fan_id: null }, { cors: false });
    const hit = pick(auto?.results?.filter((r) => r.type === 't'), q, (r) => r.band_name, (r) => r.name);
    if (hit) update({ links: [link('bandcamp', hit.item_url_path)] });
  },
};

async function lyricsOvh(q, update) {
  const { lyrics } = await getJSON(`https://api.lyrics.ovh/v1/${enc(q.artist)}/${enc(q.title)}`);
  if (lyrics) update({ lyrics: { plain: lyrics.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n'), synced: null, source: 'lyrics.ovh' } });
}

/** Odesli turns one platform link into links for every other platform. */
async function odesli(url, update) {
  const { linksByPlatform, pageUrl } = await getJSON(`https://api.song.link/v1-alpha.1/links?${query({ url, userCountry: (navigator.language.split('-')[1] ?? 'US').toUpperCase() })}`);
  update({
    links: [link('songlink', pageUrl), ...Object.entries(linksByPlatform).map(([platform, { url: href }]) => SERVICES[platform] && link(platform, href)).filter(Boolean)],
  });
}

const SCALAR = ['mbid', 'album', 'year', 'durationSec', 'isrc', 'label', 'bpm', 'explicit', 'preview', 'bio', 'about', 'artistImage', 'artistInfo', 'stats', 'similar', 'mixes'];

function merge(track, patch) {
  for (const key of SCALAR) if (patch[key] != null && patch[key] !== '' && track[key] == null) track[key] = patch[key];
  // Cover Art Archive images can 404; anything else found replaces them.
  if (patch.artwork && (!track.artwork || track.artwork.includes('coverartarchive.org'))) track.artwork = patch.artwork;
  if (patch.tags) track.tags = [...new Set([...track.tags, ...patch.tags.filter(Boolean).map((t) => t.toLowerCase())])].slice(0, 14);
  if (patch.lyrics && !track.lyrics?.synced && !track.lyrics?.instrumental) track.lyrics = patch.lyrics;
  for (const item of patch.links ?? []) {
    if (item && !track.links.some((l) => l.id === item.id && l.scope === item.scope)) track.links.push(item);
  }
}

/** Links to show, exact ones first, then search links for services nothing exact was found for. */
export function allLinks(track) {
  const q = enc(`${track.artist} ${track.title}`);
  const found = new Set(track.links.map((l) => l.id));
  const searches = Object.entries(SERVICES)
    .filter(([id, [, , search]]) => search && !found.has(id))
    .map(([id, [, , search]]) => ({ id, url: search(q, track), scope: 'search' }));
  return [...track.links, ...searches].map((l) => ({ ...l, label: SERVICES[l.id][0], group: l.scope === 'track' ? SERVICES[l.id][1] : l.scope }));
}

const cache = new Map();
const CACHE_LIMIT = 60;
const CATALOGUES = ['itunes', 'deezer']; // fast, and able to tell which way round artist and title are
const CATALOGUE_WAIT_MS = 2500;

/**
 * Starts (or reuses) enrichment for a track. `onUpdate(track)` fires after every source that adds
 * something. `seed` carries anything already known (e.g. links from fingerprint recognition).
 */
export function enrich(seed, onUpdate) {
  const mode = settings.lookup;
  const key = mode + ':' + normalize(`${seed.artist} ${seed.title}`);
  let entry = cache.get(key);
  if (!entry) {
    const track = { ...seed, tags: [], sources: [], links: (seed.links ?? []).map((l) => link(l.id, l.url)).filter(Boolean) };
    if (mode === 'minimal') {
      onUpdate(track);
      return track;
    }
    entry = { track, listeners: new Set(), finished: false };
    cache.set(key, entry);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    const notify = () => entry.listeners.forEach((fn) => fn(track));
    const run = (name, job) =>
      job((patch) => {
        merge(track, patch);
        if (!track.sources.includes(name)) track.sources.push(name);
        notify();
      }).catch(() => undefined);

    (async () => {
      let q = searchTerms(seed);
      const catalogues = CATALOGUES.map((name) => run(name, (update) => SOURCES[name](q, update)));
      // Give the catalogues a moment: if the station sends "Title - Artist", they reveal it and
      // every other source is asked the right way round.
      const early = await Promise.race([Promise.all(catalogues), sleep(CATALOGUE_WAIT_MS).then(() => [])]);
      const reversed = early.find((found) => found?.swapped);
      if (reversed) {
        Object.assign(track, { artist: reversed.artist, title: reversed.title });
        q = searchTerms(track);
        notify();
      }
      const sources = mode === 'quick' ? ['lrclib'] : Object.keys(SOURCES);
      const rest = sources.filter((name) => !CATALOGUES.includes(name)).map((name) => [name, run(name, (update) => SOURCES[name](q, update))]);
      const lyrics = Object.fromEntries(rest).lrclib.then(() => track.lyrics || run('lyricsOvh', (update) => lyricsOvh(q, update)));
      const [apple, deezer] = await Promise.all(catalogues);
      const platform = mode === 'full' && (apple ?? deezer)?.url;
      await Promise.all([lyrics, platform && run('odesli', (update) => odesli(platform, update)), ...rest.map(([, job]) => job)]);
      entry.finished = true;
      notify();
      entry.listeners.clear();
    })();
  }
  if (!entry.finished) entry.listeners.add(onUpdate);
  onUpdate(entry.track);
  return entry.track;
}

/** True when the two "artist – title" pairs are the same song. */
export const sameTrack = (a, b) => !!a && !!b && similarity(`${a.artist} ${a.title}`, `${b.artist} ${b.title}`) > 0.85;
