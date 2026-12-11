import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { protocol: 'https:' };
const { parseIcy, splitTitle } = await import('../www/js/audio/icy.js');
const { adScore, AdTracker, inAdBreak } = await import('../www/js/smart/ads.js');
const { ContentTracker, dynamicRange } = await import('../www/js/smart/classifier.js');
const { similarity, normalize, encodeWav, langCode } = await import('../www/js/core/util.js');

test('ICY: artist/title, programme names and ad markers', () => {
  assert.deepEqual(splitTitle('Daft Punk - Around the World'), { artist: 'Daft Punk', title: 'Around the World' });
  assert.equal(parseIcy("StreamTitle='Echo der Zeit';").artist, '');
  assert.equal(parseIcy("StreamTitle='It's Alright - Live';StreamUrl='';").title, 'Live');
  const ad = parseIcy("StreamTitle='';StreamUrl='';adw_ad='true';durationMilliseconds='30000';insertionType='midroll';");
  assert.equal(ad.ad.durationSec, 30);
  assert.ok(parseIcy("StreamTitle='Werbung';").ad);
  assert.equal(parseIcy("StreamTitle='Radiohead - Creep';").ad, null);
});

test('advert wording scores high, news scores low', () => {
  assert.ok(adScore('Call now on 0800 123 4567 and save up to fifty percent off. Limited time offer, terms and conditions apply. Visit carpetworld dot com today.') > 0.8);
  assert.ok(adScore('Jetzt bestellen unter www.beispiel.de, nur für kurze Zeit zwanzig Prozent Rabatt! Rufen Sie an: 0800 123 4567.', 'de') > 0.8);
  assert.ok(adScore('The prime minister met with regional leaders this morning to discuss the flooding in the north of the country, where thousands remain without power.') < 0.2);
  assert.ok(adScore('Im Bundeshaus wurde heute über das neue Budget debattiert, die Abstimmung folgt morgen früh im Nationalrat.', 'de') < 0.2);
});

test('AdTracker opens on confirmed speech and closes after two clean excerpts', () => {
  let regions = [];
  const ads = new AdTracker((r) => (regions = r));
  ads.speech(0, 8, 0.05);
  ads.speech(8, 16, 0.4); // maybe: remembered as a possible start
  ads.speech(16, 24, 0.9);
  assert.deepEqual(regions, [[8, null]]);
  ads.speech(24, 32, 0.1);
  assert.equal(regions[0][1], null);
  ads.speech(32, 40, 0.1);
  assert.deepEqual(regions, [[8, 24]]);
  assert.ok(inAdBreak(regions, 12) && !inAdBreak(regions, 30));
});

test('AdTracker follows metadata markers, with and without a stated length', () => {
  let regions = [];
  const ads = new AdTracker((r) => (regions = r));
  ads.metadata({ ad: { durationSec: 30 } }, 100);
  assert.deepEqual(regions, [[98, 128]]);
  ads.metadata({ ad: { durationSec: 0 } }, 300);
  ads.metadata({ ad: null }, 345);
  assert.deepEqual(regions.at(-1), [298, 343]);
  ads.speech(400, 408, 0.9);
  ads.music(420);
  assert.deepEqual(regions.at(-1), [400, 420]);
});

test('ContentTracker needs sustained evidence before switching', () => {
  const tracker = new ContentTracker();
  const music = { music: 0.95, speech: 0.05, singing: 0.3, noise: 0 };
  const talk = { music: 0.05, speech: 0.95, singing: 0, noise: 0 };
  let changes = 0;
  for (let t = 0; t < 6; t++) changes += tracker.update(music, 0.1, 30, t);
  assert.equal(tracker.kind, 'music');
  tracker.update(talk, 0.1, 30, 6); // a single second of speech is not a switch
  assert.equal(tracker.kind, 'music');
  for (let t = 7; t < 14; t++) changes += tracker.update(talk, 0.1, 30, t);
  assert.equal(tracker.kind, 'talk');
  assert.equal(changes, 2);
  for (let t = 14; t < 22; t++) tracker.update(talk, 0.1, 8, t);
  assert.ok(tracker.noisy, 'speech with no quiet pauses counts as noisy');
});

test('dynamic range separates clean pauses from a constant floor', () => {
  const clean = Float32Array.from({ length: 16000 }, (_, i) => (Math.floor(i / 1600) % 2 ? Math.sin(i) * 0.5 : Math.sin(i) * 0.0005));
  const noisy = Float32Array.from({ length: 16000 }, (_, i) => (Math.floor(i / 1600) % 2 ? Math.sin(i) * 0.5 : Math.sin(i * 7) * 0.2));
  assert.ok(dynamicRange(clean) > 40);
  assert.ok(dynamicRange(noisy) < 12);
});

test('text helpers', async () => {
  assert.equal(normalize('Beyoncé – Halo (Radio Edit) [Remastered 2011]'), 'beyonce halo');
  assert.ok(similarity('Daft Punk Around the World', 'around the world - daft punk') > 0.99);
  assert.equal(langCode('German'), 'de');
  const wav = encodeWav(new Float32Array(160), 16000);
  assert.equal(wav.size, 44 + 320);
});

test('metadata: dash variants, HLS ID3 tags', async () => {
  const { parseId3 } = await import('../www/js/audio/icy.js');
  assert.deepEqual(splitTitle('Björk – Jóga'), { artist: 'Björk', title: 'Jóga' });
  const frame = (id, text) => { const body = [3, ...new TextEncoder().encode(text)]; return [...id].map((c) => c.charCodeAt(0)).concat([0, 0, 0, body.length, 0, 0], body); };
  const frames = [...frame('TPE1', 'Nina Simone'), ...frame('TIT2', 'Sinnerman')];
  const tag = Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, frames.length, ...frames]);
  const meta = parseId3(tag);
  assert.equal(meta.artist, 'Nina Simone');
  assert.equal(meta.title, 'Sinnerman');
  assert.equal(parseId3(new Uint8Array(40)), null);
});

test('a dismissed advert is removed and wording is ignored for a while', () => {
  let regions = [];
  const ads = new AdTracker((r) => (regions = r));
  ads.speech(100, 108, 0.9);
  assert.equal(regions.length, 1);
  ads.dismiss(104);
  assert.deepEqual(regions, []);
  ads.speech(108, 116, 0.95);
  assert.deepEqual(regions, []);
  ads.speech(400, 408, 0.95);
  assert.equal(regions.length, 1);
});

test('catalogue search terms drop edition notes and guests, keep remixes', async () => {
  globalThis.window ??= globalThis;
  const { searchTerms } = await import('../www/js/smart/enrich.js');
  assert.deepEqual(searchTerms({ artist: 'Dua Lipa feat. DaBaby', title: 'Levitating (Radio Edit) [Remastered 2021]' }), { artist: 'Dua Lipa', title: 'Levitating' });
  assert.equal(searchTerms({ artist: 'Simon & Garfunkel', title: 'Cecilia (Paul Kalkbrenner Remix)' }).title, 'Cecilia (Paul Kalkbrenner Remix)');
});
