// The conductor: listens to the engine's analysis tap and stream metadata, decides what is on air,
// and drives recognition, enrichment, captions, translation, programme lookup, noise reduction and
// ad handling. Publishes one `now` object and announces changes on the bus as `now:<part>`.

import { bus, settings, recents, heard } from '../core/store.js';
import { isNative, native } from '../core/net.js';
import { rms, similarity, normalize } from '../core/util.js';
import { SOURCES } from '../directory.js';
import { engine } from '../audio/engine.js';
import { MetadataWatcher } from '../audio/icy.js';
import { createClassifier, ContentTracker, dynamicRange, estimateContent } from './classifier.js';
import { AdTracker, judgeAd, inAdBreak } from './ads.js';
import { recognize, recognizerEnabled } from './recognize.js';
import { enrich, sameTrack, SERVICES } from './enrich.js';
import { Transcriber } from './stt.js';
import { translate, translatorInUse } from './translate.js';
import { identifyShow } from './shows.js';

const SAMPLE_SEC = 10; // audio sent for fingerprinting
const MUSIC_SETTLE_SEC = 8;
const MUSIC_ENDS_BREAK_SEC = 20;
const TALK_SETTLE_MS = 20000;
const SHOW_REFRESH_WORDS = 80;
const MAX_ENTRIES = 150;
const TIMELINE_SEC = 240;
export const LEVELS_PER_SEC = 10;
const METADATA_LAG = 2;
const DENOISE_ON_TICKS = 5;
const DENOISE_MAX_TICKS = 10;
const MAX_TRANSLATE_FAILURES = 3;
const MISSES_BEFORE_CLEARING = 2; // unrecognised samples in a row before the last song is taken down
const HEARD_LINKS = 6;

const blank = (station = null) => ({
  station,
  kind: 'unknown', // 'music' | 'talk' | 'noise' | 'silence' | 'unknown'
  track: null,
  show: null,
  entries: [], // captions
  regions: [], // ad breaks, stream seconds
  timeline: [], // one item per second received: { t, kind, levels }
  language: '',
  denoising: false,
  streamInfo: null, // icy-name/genre/description
});

class Pipeline {
  now = blank();
  #session = 0;
  #watcher = null;
  #tuned = false;
  #misses = 0;
  #classifierVersion = 0;
  #classify = null;
  #judgements = Promise.resolve();
  #classifying = false;
  #tracker = new ContentTracker();
  #ring = [];
  #streamAnnouncesTracks = false;
  #programme = ''; // non-track stream metadata
  #recognizing = false;
  #recognizerDown = false;
  #lastRecognized = -Infinity;
  #words = 0;
  #showKey = null;
  #talkTimer = 0;
  #noisyTicks = 0;
  #translateFailures = 0;

  #ads = new AdTracker((regions) => {
    this.now.regions = regions;
    engine.setRegions(regions);
    bus.emit('now:ads');
  });

  #transcriber = new Transcriber({
    onEntry: (entry) => this.#onEntry(entry),
    onError: (error) => this.#notice(`Captions paused: ${error.message}`, 'captions'),
    onLagging: () => this.#notice('This device is transcribing slower than real time, so some speech is skipped. A smaller speech model in Settings will keep up.', 'lagging'),
    wantEnglish: () => settings.translate && translatorInUse() === 'whisper',
  });

  constructor() {
    bus.on('engine', (event) => this.#onEngine(event));
    bus.on('tap', (tap) => this.#onTap(tap));
    bus.on('streammeta', (meta) => this.#onMeta(meta)); // timed tags inside HLS streams
    bus.on('settings', (key) => {
      if (this.#tuned && engine.mode === 'smart' && ['classifier', 'classifierUrl'].includes(key)) this.#loadClassifier();
      if (['stt', 'sttModel', 'sttDevice', 'sttLang', 'captionWindow', 'captions', 'diarizeModel', 'diarize', 'translateModel'].includes(key)) this.#transcriber.reset();
      if (['translator', 'translateModel', 'targetLang', 'chatService'].includes(key) || key.endsWith('Key')) this.#translateFailures = 0;
      if (key === 'denoise' || key === 'denoiseStrength' || key === 'noiseWindow') this.#updateDenoise(true);
      if (key === 'recognizer') this.#recognizerDown = false;
    });
    if ('mediaSession' in navigator) {
      for (const [action, run] of [['play', () => engine.resume()], ['pause', () => engine.pause()], ['stop', () => engine.stop()]]) {
        navigator.mediaSession.setActionHandler(action, run);
      }
    }
    if (isNative()) window.Capacitor.addListener('Aerial', 'stop', () => engine.stop());
  }

  #notices = new Set();
  /** Tell the user something once per station (keyed), without interrupting. */
  #notice(text, key = text) {
    if (this.#notices.has(key)) return;
    this.#notices.add(key);
    bus.emit('notice', text);
  }

  // ---------- station lifecycle ----------

  #onEngine({ state, station, retrying }) {
    if (state === 'loading' && !retrying) this.#begin(station);
    else if (state === 'playing' && !this.#tuned) this.#tuneIn();
    else if (state === 'stopped' || state === 'error') this.#end();
    if (state === 'playing' || state === 'paused') navigator.mediaSession && (navigator.mediaSession.playbackState = state);
  }

  #begin(station) {
    this.#end();
    this.#session++;
    this.now = blank(station);
    this.#tracker = new ContentTracker();
    this.#ring = [];
    this.#streamAnnouncesTracks = this.#recognizing = this.#recognizerDown = false;
    this.#programme = '';
    this.#lastRecognized = -Infinity;
    this.#words = this.#noisyTicks = this.#translateFailures = this.#misses = 0;
    this.#showKey = null;
    this.#notices.clear();
    this.#transcriber.reset();
    this.#judgements = Promise.resolve();
    this.#ads = new AdTracker(this.#ads.onChange);
    recents.add(station);
    bus.emit('now:station');
  }

  #tuneIn() {
    const { station } = this.now;
    this.#tuned = true;
    if (station.source === 'rb') SOURCES.rb.reportPlay(station);
    // HLS carries its metadata as timed tags, delivered by the engine; everything else is polled.
    if (!station.hls) {
      this.#watcher = new MetadataWatcher(engine.sourceUrl, {
        somaChannel: station.source === 'soma' ? station.id.slice(5) : null,
        onMeta: (meta) => this.#onMeta(meta),
        onHeaders: (headers) => {
          this.now.streamInfo = headers;
          if (station.source === 'custom' && headers.name) { station.name = headers.name; recents.add(station); } // a pasted address gets its real name
          bus.emit('now:info');
        },
      });
    }
    if (engine.mode === 'smart') this.#loadClassifier();
    this.#updateDenoise(true);
    this.#announce();
  }

  #end() {
    this.#classifierVersion++;
    this.#watcher?.stop();
    this.#watcher = null;
    this.#tuned = false;
    clearTimeout(this.#talkTimer);
    if (isNative() && this.now.station) native('stop').catch(() => {});
  }

  async #loadClassifier() {
    const version = ++this.#classifierVersion;
    this.#classify = null;
    try {
      const classify = await createClassifier();
      if (version === this.#classifierVersion) this.#classify = classify;
    } catch (error) {
      if (version !== this.#classifierVersion) return;
      if (settings.classifier === 'yamnet') {
        this.#classify = estimateContent;
        this.#notice('YAMNet could not load. Using the fast audio estimate for this station.', 'classifier');
        return;
      }
      this.#notice(`Content detection is unavailable (${error.message}). Tracks still come from stream metadata.`, 'classifier');
    }
  }

  // ---------- one second of audio ----------

  async #onTap({ pcm, t }) {
    const session = this.#session;
    const tracker = this.#tracker;
    this.#ring.push(pcm);
    if (this.#ring.length > SAMPLE_SEC) this.#ring.shift();
    const { timeline } = this.now;
    timeline.push({ t, kind: tracker.kind, levels: Float32Array.from({ length: LEVELS_PER_SEC }, (_, i) => rms(pcm.subarray((i * pcm.length) / LEVELS_PER_SEC, ((i + 1) * pcm.length) / LEVELS_PER_SEC))) });
    if (timeline.length > TIMELINE_SEC) timeline.shift();

    const talking = tracker.kind === 'talk' || (tracker.kind === 'unknown' && !this.#classify && !this.now.track);
    if (talking && settings.captions) this.#transcriber.feed(pcm, t);
    if (tracker.kind === 'music') {
      if (t - tracker.since >= MUSIC_ENDS_BREAK_SEC) this.#ads.music(tracker.since);
      this.#maybeRecognize(t);
    } else if (tracker.kind === 'unknown' && !this.#classify) this.#maybeRecognize(t); // no detector: just try periodically

    if (!this.#classify || this.#classifying) return;
    const version = this.#classifierVersion;
    this.#classifying = true;
    try {
      const scores = await this.#classify(pcm);
      if (session !== this.#session || version !== this.#classifierVersion) return;
      if (tracker.update(scores, rms(pcm), dynamicRange(pcm), t)) this.#onKind();
      this.#noisyTicks = tracker.noisy ? Math.min(this.#noisyTicks + 1, DENOISE_MAX_TICKS) : Math.max(this.#noisyTicks - 1, 0);
      this.#updateDenoise();
    } catch (error) {
      if (version !== this.#classifierVersion) return;
      this.#classify = null;
      this.#notice(`Content detection stopped (${error.message}).`, 'classifier');
    } finally {
      this.#classifying = false;
    }
  }

  #onKind() {
    const { kind } = this.#tracker;
    const previous = this.now.kind;
    this.now.kind = kind;
    if (previous === 'talk') this.#transcriber.flush();
    clearTimeout(this.#talkTimer);
    if (kind === 'talk') this.#talkTimer = setTimeout(() => this.#identifyShow(), TALK_SETTLE_MS);
    bus.emit('now:kind');
    this.#announce();
  }

  /** Auto mode switches on after sustained noise and off only once it has fully cleared. */
  #updateDenoise(force = false) {
    const want =
      settings.denoise === 'on' ||
      (settings.denoise === 'auto' && (this.now.denoising ? this.#noisyTicks > 0 : this.#noisyTicks >= DENOISE_ON_TICKS));
    if (want === this.now.denoising && !force) return;
    this.now.denoising = want;
    engine.setDenoise(want);
    bus.emit('now:denoise');
  }

  // ---------- music ----------

  #setTrack(seed, startedAt) {
    const session = this.#session;
    const song = { id: `song:${normalize(`${seed.artist} ${seed.title}`)}`, station: this.now.station.name, at: Date.now() };
    const remember = (track, fresh) =>
      heard[fresh ? 'add' : 'update']({
        ...song, artist: track.artist, title: track.title, artwork: track.artwork ?? '',
        links: track.links.filter((l) => l.scope === 'track' && SERVICES[l.id][1] === 'listen').slice(0, HEARD_LINKS).map(({ id, url }) => ({ id, url })),
      });
    this.now.track = enrich(seed, (track) => {
      if (session !== this.#session || this.now.track !== track) return;
      remember(track, false);
      bus.emit('now:track');
    });
    this.now.track.startedAt = startedAt; // stream time of the song's first second, when known
    remember(this.now.track, true);
    bus.emit('now:track');
    this.#announce();
  }

  /** The listener says what is being skipped is not an advert. */
  dismissAd() {
    this.#ads.dismiss(engine.head);
  }

  async #maybeRecognize(t) {
    if (
      this.#recognizing || this.#recognizerDown || this.#streamAnnouncesTracks || !recognizerEnabled() ||
      this.#ring.length < SAMPLE_SEC || t - this.#tracker.since < MUSIC_SETTLE_SEC || t - this.#lastRecognized < settings.recognizeEverySec
    ) return;
    const session = this.#session;
    this.#recognizing = true;
    this.#lastRecognized = t;
    const sample = new Float32Array(this.#ring.reduce((n, chunk) => n + chunk.length, 0));
    this.#ring.reduce((at, chunk) => (sample.set(chunk, at), at + chunk.length), 0);
    const sampleStart = t + 1 - SAMPLE_SEC;
    try {
      const hit = await recognize(sample);
      if (session !== this.#session) return;
      if (hit) {
        this.#misses = 0;
        if (!sameTrack(this.now.track, hit)) this.#setTrack(hit, hit.offsetSec ? sampleStart - hit.offsetSec : null);
      } else if (++this.#misses >= MISSES_BEFORE_CLEARING && this.now.track) {
        this.now.track = null; // a different, unknown song is playing now
        bus.emit('now:track');
        this.#announce();
      }
    } catch (error) {
      this.#recognizerDown = true;
      this.#notice(`Song recognition is off for this station: ${error.message}. Add your own key in Settings to lift limits.`, 'recognizer');
    } finally {
      this.#recognizing = false;
    }
  }

  // ---------- stream metadata ----------

  #onMeta(meta) {
    const { station } = this.now;
    this.#ads.metadata(meta, engine.live);
    if (meta.ad || !meta.text) return;
    const stationIdent = similarity(meta.text, station.name) > 0.5 || normalize(meta.text).includes(normalize(station.name));
    if (stationIdent) return;
    if (meta.artist) {
      const first = !this.#streamAnnouncesTracks;
      this.#streamAnnouncesTracks = true;
      if (!sameTrack(this.now.track, meta)) this.#setTrack({ artist: meta.artist, title: meta.title }, first ? null : engine.live - METADATA_LAG);
    } else if (meta.text !== this.#programme) {
      this.#programme = meta.text;
      if (this.#streamAnnouncesTracks && this.now.track) { this.now.track = null; bus.emit('now:track'); } // the announced song is over
      this.#identifyShow();
    }
  }

  // ---------- speech ----------

  async #onEntry(entry) {
    const session = this.#session;
    const text = entry.lines.map((line) => line.text).join(' ');
    this.now.language = entry.language;
    entry.at = Date.now() - (engine.live - entry.t0) * 1000; // wall-clock time it was said
    // Publish captions immediately, even when a hosted advert judge is slow.
    entry.adScore = 0;
    if (settings.adMode !== 'off') {
      const verdict = judgeAd(text, entry.language);
      this.#judgements = this.#judgements.then(async () => {
        const score = await verdict;
        if (session !== this.#session || settings.adMode === 'off') return;
        entry.adScore = score;
        this.#ads.speech(entry.t0, entry.t1, score);
      });
    }

    const { entries } = this.now;
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries.shift();
    bus.emit('now:captions');

    const before = this.#words;
    this.#words += text.split(/\s+/).length;
    if (before < SHOW_REFRESH_WORDS && this.#words >= SHOW_REFRESH_WORDS) this.#identifyShow();

    if (!settings.translate || !entry.language || entry.language === settings.targetLang || this.#translateFailures >= MAX_TRANSLATE_FAILURES) return;
    try {
      entry.translation = (translatorInUse() === 'whisper' && entry.english) || (await translate(text, entry.language));
      this.#translateFailures = 0;
      if (session === this.#session) bus.emit('now:captions');
    } catch (error) {
      if (++this.#translateFailures >= MAX_TRANSLATE_FAILURES) this.#notice(`Translation paused: ${error.message}`, 'translate');
    }
  }

  async #identifyShow() {
    const session = this.#session;
    const detailed = this.#words >= SHOW_REFRESH_WORDS;
    const key = `${this.#programme}|${detailed}`;
    if (key === this.#showKey) return;
    this.#showKey = key;
    const transcript = this.now.entries.filter((e) => !inAdBreak(this.now.regions, e.t0)).flatMap((e) => e.lines.map((l) => l.text)).join(' ');
    const show = await identifyShow({ station: this.now.station, icyText: this.#programme, transcript }).catch(() => null);
    if (session !== this.#session || !show) return;
    this.now.show = show;
    bus.emit('now:show');
    this.#announce();
  }

  // ---------- lock screen / notification ----------

  #announce() {
    const { station, track, show, kind } = this.now;
    const onAir = kind !== 'talk' && track ? { title: track.title, artist: track.artist, art: track.artwork } : { title: show?.title ?? station.name, artist: station.name, art: show?.image };
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: onAir.title, artist: onAir.artist, album: station.name,
        artwork: [onAir.art, station.favicon].filter(Boolean).map((src) => ({ src })),
      });
    }
    if (isNative()) native('nowPlaying', { title: station.name, text: onAir.title === station.name ? '' : [onAir.artist !== station.name && onAir.artist, onAir.title].filter(Boolean).join(' – ') }).catch(() => {});
  }
}

export const pipeline = new Pipeline();
