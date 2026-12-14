// Works out which programme or podcast is on air: station schedule data published on its website
// (schema.org), stream metadata, optionally a language model, then public podcast directories to
// find the show's feed, the matching episode and a download link.

import { settings } from '../core/store.js';
import { getJSON, getJSONP, xfetch, query } from '../core/net.js';
import { bestMatch, safeUrl, similarity, tokens } from '../core/util.js';
import { chat, llmReady } from './llm.js';

const EPISODES = 25;
const BROADCAST_TYPES = /^(BroadcastEvent|RadioEpisode|RadioSeries|PodcastEpisode|PodcastSeries|Episode|RadioBroadcastService)$/;

const strip = (markup) => new DOMParser().parseFromString(markup ?? '', 'text/html').body.textContent.replace(/\s+/g, ' ').trim();

/** Walk JSON-LD looking for the broadcast that is on now (or the only programme described). */
function onAirFromJsonLd(node, now, found = []) {
  if (Array.isArray(node)) node.forEach((child) => onAirFromJsonLd(child, now, found));
  else if (node && typeof node === 'object') {
    const types = [node['@type']].flat();
    if (types.some((t) => BROADCAST_TYPES.test(t)) && node.name) {
      const start = Date.parse(node.startDate ?? node.datePublished ?? '');
      const end = Date.parse(node.endDate ?? '');
      const current = start <= now && (Number.isNaN(end) || now < end);
      const work = node.workPerformed ?? node.broadcastOfEvent ?? node.partOfSeries ?? {};
      found.push({ current, start: start || 0, title: work.name ?? node.name, subtitle: work.name ? node.name : '', description: node.description ?? work.description ?? '', url: node.url ?? work.url, image: [node.image ?? work.image].flat()[0]?.url ?? [node.image ?? work.image].flat()[0] });
    }
    Object.values(node).forEach((child) => onAirFromJsonLd(child, now, found));
  }
  return found;
}

/** Schedule entry currently on air according to the station's own website, if it publishes one. */
async function fromHomepage(station) {
  if (!station.homepage) return null;
  const doc = new DOMParser().parseFromString(await (await xfetch(station.homepage)).text(), 'text/html');
  const found = [...doc.querySelectorAll('script[type="application/ld+json"]')].flatMap((script) => {
    try {
      return onAirFromJsonLd(JSON.parse(script.textContent), Date.now());
    } catch {
      return [];
    }
  });
  const hit = found.filter((f) => f.current && f.start).sort((a, b) => b.start - a.start)[0];
  return hit ? { title: hit.title, subtitle: hit.subtitle, description: strip(hit.description), url: safeUrl(new URL(hit.url ?? '', station.homepage).href), image: safeUrl(hit.image), via: 'station schedule' } : null;
}

async function fromLanguageModel({ station, icyText, transcript }) {
  if (!settings.identifyProgrammes || !llmReady()) return null;
  const answer = await chat(
    'You identify radio programmes. Given a station, the local time, stream metadata and a transcript excerpt, reply with JSON {"show": string, "host": string, "topic": string, "podcast": string}. "podcast" is the best search phrase to find this programme in a podcast directory. Use empty strings when unsure; never guess.',
    JSON.stringify({ station: station.name, country: station.country, homepage: station.homepage, tags: station.tags, localTime: new Date().toString(), metadata: icyText, transcript: transcript.slice(0, 1500) }),
    { json: true },
  );
  return answer.show ? { title: answer.show, subtitle: [answer.host, answer.topic].filter(Boolean).join(', '), search: answer.podcast || answer.show, via: 'language model' } : null;
}

// ---------- podcast directories ----------

const directories = {
  async itunes(term) {
    const { results } = await getJSONP(`https://itunes.apple.com/search?${query({ term, media: 'podcast', limit: 6 })}`);
    return results.map((r) => ({ title: r.collectionName, author: r.artistName, feed: r.feedUrl, image: r.artworkUrl600, page: r.collectionViewUrl, itunesId: r.collectionId, directory: 'Apple Podcasts' }));
  },
  async fyyd(term) {
    const { data } = await getJSON(`https://api.fyyd.de/0.2/search/podcast?${query({ title: term, count: 6 })}`);
    return data.map((r) => ({ title: r.title, author: r.author, feed: r.xmlURL, image: r.imgURL, page: r.url_fyyd ?? r.htmlURL, directory: 'fyyd' }));
  },
  async podcastindex(term) {
    if (!settings.podcastIndexKey) return [];
    const { feeds } = await podcastIndex(`search/byterm?${query({ q: term, max: 6 })}`);
    return feeds.map((r) => ({ title: r.title, author: r.author, feed: r.url, image: r.image, page: `https://podcastindex.org/podcast/${r.id}`, indexId: r.id, directory: 'Podcast Index' }));
  },
};

async function podcastIndex(path) {
  const date = Math.floor(Date.now() / 1000);
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(settings.podcastIndexKey + settings.podcastIndexSecret + date));
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return getJSON(`https://api.podcastindex.org/api/1.0/${path}`, { headers: { 'X-Auth-Key': settings.podcastIndexKey, 'X-Auth-Date': String(date), Authorization: hash } });
}

const episodeSources = [
  async (podcast) => {
    if (!podcast.feed) return null;
    const xml = new DOMParser().parseFromString(await (await xfetch(podcast.feed)).text(), 'text/xml');
    const text = (item, tag) => item.getElementsByTagName(tag)[0]?.textContent.trim() ?? '';
    return [...xml.getElementsByTagName('item')].slice(0, EPISODES).map((item) => ({
      title: text(item, 'title'), description: strip(text(item, 'description')).slice(0, 600), date: text(item, 'pubDate'),
      audio: item.getElementsByTagName('enclosure')[0]?.getAttribute('url'), page: text(item, 'link'),
    }));
  },
  async (podcast) => {
    if (!podcast.itunesId) return null;
    const { results } = await getJSONP(`https://itunes.apple.com/lookup?${query({ id: podcast.itunesId, entity: 'podcastEpisode', limit: EPISODES })}`);
    return results.filter((r) => r.wrapperType === 'podcastEpisode').map((r) => ({ title: r.trackName, description: (r.description ?? '').slice(0, 600), date: r.releaseDate, audio: r.episodeUrl, page: r.trackViewUrl }));
  },
  async (podcast) => {
    if (!podcast.indexId) return null;
    const { items } = await podcastIndex(`episodes/byfeedid?${query({ id: podcast.indexId, max: EPISODES })}`);
    return items.map((r) => ({ title: r.title, description: strip(r.description).slice(0, 600), date: new Date(r.datePublished * 1000).toISOString(), audio: r.enclosureUrl, page: r.link }));
  },
];

async function episodesOf(podcast) {
  for (const source of episodeSources) {
    const episodes = await source(podcast).catch(() => null);
    if (episodes?.length) return episodes.map((e) => ({ ...e, audio: safeUrl(e.audio), page: safeUrl(e.page) })).filter((e) => e.audio || e.page);
  }
  return [];
}

/** Episode whose title/description shares the most distinctive words with what is being said. */
function matchEpisode(episodes, heard) {
  const words = new Set(tokens(heard).filter((w) => w.length >= 5));
  if (words.size < 8) return null;
  let best = null;
  let bestScore = 0;
  for (const episode of episodes) {
    const own = new Set(tokens(`${episode.title} ${episode.description}`).filter((w) => w.length >= 5));
    let shared = 0;
    for (const w of own) if (words.has(w)) shared++;
    const score = shared / Math.sqrt(own.size || 1);
    if (shared >= 4 && score > bestScore) [best, bestScore] = [episode, score];
  }
  return best;
}

async function findPodcast(term, minMatch) {
  if (settings.podcastSearch === 'off') return null;
  const sources = settings.podcastSearch === 'all' ? Object.values(directories) : [directories[settings.podcastSearch]];
  const lists = await Promise.allSettled(sources.map((search) => search(term)));
  const candidates = lists.flatMap((l) => (l.status === 'fulfilled' ? l.value : [])).filter((c) => c.title);
  const podcast = bestMatch(candidates, [term], [(c) => c.title], minMatch);
  if (!podcast) return null;
  // The same show found in several directories: keep every identifier so any episode source works.
  const same = candidates.filter((c) => similarity(c.title, podcast.title) > 0.9);
  return Object.assign({}, ...same.toReversed(), podcast, { pages: same.map((c) => ({ label: c.directory, url: safeUrl(c.page) })).filter((p) => p.url), feed: safeUrl(same.find((c) => c.feed)?.feed), image: safeUrl(same.find((c) => c.image)?.image) });
}

/**
 * Identify what is on. `icyText` is non-track stream metadata (often the programme name),
 * `transcript` whatever has been heard so far. Resolves
 * { title, subtitle, description, url, image, via, podcast: { title, author, feed, pages[], episodes[], playing } } or null.
 */
export async function identifyShow({ station, icyText, transcript }) {
  const [scheduled, guessed] = await Promise.all([
    fromHomepage(station).catch(() => null),
    fromLanguageModel({ station, icyText, transcript }).catch(() => null),
  ]);
  const fromStream = icyText && similarity(icyText, station.name) < 0.6 ? { title: icyText, via: 'stream metadata' } : null;
  const show = scheduled ?? guessed ?? fromStream;
  const term = show?.search ?? show?.title ?? station.name;
  // With only the station's name to go on, demand a near-exact title so an unrelated podcast is not shown.
  const podcast = await findPodcast(term, show ? 0.5 : 0.8).catch(() => null);
  if (!show && !podcast) return null;
  if (podcast) {
    podcast.episodes = await episodesOf(podcast);
    podcast.playing = matchEpisode(podcast.episodes, `${icyText} ${transcript}`);
  }
  return { title: show?.title ?? podcast.title, subtitle: show?.subtitle ?? '', description: show?.description ?? '', url: show?.url ?? '', image: show?.image || podcast?.image || '', via: show?.via ?? 'podcast directory', podcast };
}
