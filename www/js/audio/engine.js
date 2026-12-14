// Playback engine. "Smart" mode routes the stream through Web Audio (time-shift, denoise, analysis tap);
// when a station forbids cross-origin audio access and no relay is available it falls back to
// "basic" mode: plain playback with metadata-only features.

import { bus, settings } from '../core/store.js';
import { relayBase } from '../core/net.js';
import { resolveStream } from '../directory.js';
import { clamp, sleep } from '../core/util.js';
import { parseId3 } from './icy.js';

const HLS_URL = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.mjs';
const START_TIMEOUT = 15000;
const MAX_RETRIES = 6;
const WATCHDOG_MS = 4000;
const STALL_SEC = 12;

const workletOptions = () => ({
  targetSec: settings.bufferSec,
  catchup: settings.catchupPct / 100,
  adMode: settings.adMode,
  adDuck: settings.adDuck,
  bufferStart: settings.bufferStart,
});
const capacitySec = () => Math.max(60, settings.bufferSec * 3);

/** The browser refused to start audio without a tap; retrying cannot help. */
class NeedsGesture extends Error {}

class Engine {
  station = null;
  mode = 'smart'; // 'smart' | 'basic'
  state = 'stopped'; // 'stopped' | 'loading' | 'playing' | 'paused' | 'error'
  sourceUrl = ''; // the station's stream address after playlist resolution
  live = 0; // seconds of stream received
  head = 0; // seconds of stream played
  #ctx; #gainNode; #node; #source; #audio; #hls;
  #session = 0;
  #retries = 0;
  #connecting = null;
  #initializing;
  #pending;
  #parked = false; // paused long enough (or dropped while paused) that the connection was let go
  #parkTimer = 0;
  #watchdog = 0;
  #progress = { mark: 0, at: 0 };
  #routes = new Map(); // stream address → index of the attempt that worked last time

  constructor() {
    bus.on('settings', (key) => {
      if (['bufferSec', 'catchupPct', 'adMode', 'adDuck'].includes(key)) this.#node?.port.postMessage({ type: 'configure', ...workletOptions() });
    });
  }

  get delay() { return Math.max(0, this.live - this.head); }

  #set(state, detail = {}) {
    this.state = state;
    bus.emit('engine', { state, mode: this.mode, station: this.station, ...detail });
  }

  async #graph() {
    if (!this.#initializing) {
      const ctx = new AudioContext({ latencyHint: 'playback' });
      this.#ctx = ctx;
      this.#initializing = ctx.audioWorklet.addModule(new URL('./worklet.js', import.meta.url)).then(() => {
        this.#gainNode = ctx.createGain();
        this.#gainNode.gain.value = settings.volume;
        this.#gainNode.connect(ctx.destination);
      }).catch((error) => {
        this.#initializing = null;
        ctx.close().catch(() => {});
        throw error;
      });
    }
    await Promise.all([this.#initializing, this.#ctx.resume()]);
    return this.#ctx;
  }

  /** One worklet per station session; reconnects reuse it so buffered audio and stream time carry on. */
  #processor(ctx, session) {
    if (this.#node) return this.#node;
    this.#node = new AudioWorkletNode(ctx, 'aerial-radio', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: { ...workletOptions(), capacitySec: capacitySec() },
    });
    this.#node.port.onmessage = ({ data }) => {
      if (session !== this.#session) return;
      if (data.type === 'tap') return bus.emit('tap', data);
      this.live = data.live;
      this.head = data.head;
      bus.emit('position', data);
    };
    this.#node.connect(this.#gainNode);
    return this.#node;
  }

  /**
   * Start one playback attempt and resolve once sound is actually flowing. Analysable attempts are
   * wired into the graph before they start, so nothing is ever heard outside it.
   */
  async #open(session, ctx, { url, cors, relay }) {
    const audio = new Audio();
    audio.preload = 'auto';
    let source = null;
    let player = null;
    const signal = this.#pending.signal;
    let timer;
    let cancel;
    try {
      if (cors) {
        audio.crossOrigin = 'anonymous';
        source = ctx.createMediaElementSource(audio);
        source.connect(this.#processor(ctx, session));
      } else {
        audio.volume = settings.volume;
      }
      const started = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out connecting to the stream')), START_TIMEOUT);
        cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        const done = (settle, value) => { clearTimeout(timer); settle(value); };
        audio.addEventListener('playing', () => done(resolve), { once: true });
        audio.addEventListener('error', () => done(reject, new Error(audio.error?.message || 'The stream could not be loaded')), { once: true });
      });
      started.catch(() => {}); // also awaited below; this keeps an early exit from leaving it unhandled

      // Safari plays HLS natively but cannot hand it to Web Audio, so hls.js is used wherever it runs.
      const useHls = this.station.hls && (cors || !audio.canPlayType('application/vnd.apple.mpegurl'));
      const Hls = useHls ? (await Promise.race([import(HLS_URL).catch(() => null), started]))?.default : null;
      signal.throwIfAborted();
      if (Hls?.isSupported()) {
        player = new Hls(relay ? { xhrSetup: (xhr, target) => xhr.open('GET', relay + encodeURIComponent(target), true) } : {});
        player.on(Hls.Events.ERROR, (_, data) => data.fatal && audio.dispatchEvent(new Event('error')));
        player.on(Hls.Events.FRAG_PARSING_METADATA, (_, { samples }) => {
          for (const sample of samples) {
            const meta = parseId3(sample.data);
            if (meta && session === this.#session) bus.emit('streammeta', meta);
          }
        });
        player.loadSource(url);
        player.attachMedia(audio);
      } else if (this.station.hls && cors) {
        throw new Error('This browser cannot analyse HLS streams');
      } else {
        audio.src = relay && !this.station.hls ? relay + encodeURIComponent(url) : url;
      }

      await Promise.all([
        started,
        audio.play().catch((error) => { if (error.name === 'NotAllowedError') throw new NeedsGesture('Tap play to start listening'); }),
      ]);
      return { audio, source, player };
    } catch (error) {
      player?.destroy();
      source?.disconnect();
      audio.removeAttribute('src');
      audio.load();
      throw error;
    } finally {
      clearTimeout(timer);
      if (cancel) signal.removeEventListener('abort', cancel);
    }
  }

  async play(station) {
    const session = ++this.#session;
    this.#teardown();
    this.#pending = new AbortController();
    this.station = station;
    this.mode = 'smart';
    this.#retries = 0;
    this.#set('loading');
    // The context must be created/resumed inside the user gesture that started playback.
    await this.#connect(session, this.#graph().catch(() => null));
  }

  async #connect(session, context) {
    if (session !== this.#session || this.#connecting === session) return;
    this.#connecting = session;
    try {
      const [ctx, url, relay] = await Promise.all([
        context,
        resolveStream(this.station.url, this.#pending.signal), relayBase().catch(() => ''),
      ]);
      if (session !== this.#session) return;
      this.sourceUrl = url;
      const mixed = location.protocol === 'https:' && url.startsWith('http:');
      const attempts = [
        !mixed && ctx && { url, cors: true },
        relay && ctx && { url, cors: true, relay },
        !mixed && { url, cors: false },
      ];
      // Start with whatever worked for this address before, so a tap is not spent on known dead ends.
      const first = this.#routes.get(url) ?? 0;
      const order = [...attempts.keys()].sort((a, b) => (a === first ? -1 : b === first ? 1 : a - b)).filter((i) => attempts[i]);

      let failure = new Error(mixed ? 'This station only streams over plain http, which a secure page cannot play without a relay' : 'No way to reach this stream');
      for (const index of order) {
        try {
          const opened = await this.#open(session, ctx, attempts[index]);
          if (session !== this.#session) {
            opened.player?.destroy();
            opened.source?.disconnect();
            opened.audio.removeAttribute('src');
            opened.audio.load();
            return;
          }
          this.#routes.set(url, index);
          return this.#attach(session, ctx, opened, attempts[index].cors);
        } catch (error) {
          if (session !== this.#session) return;
          failure = error;
          if (error instanceof NeedsGesture) return this.#set('error', { message: error.message });
        }
      }
      this.#retry(session, ctx, failure);
    } finally {
      if (this.#connecting === session) this.#connecting = null;
    }
  }

  #attach(session, ctx, { audio, source, player }, cors) {
    this.#audio = audio;
    this.#source = source;
    this.#hls = player;
    this.#parked = false;
    this.mode = cors ? 'smart' : 'basic';
    if (!cors) { this.#node?.disconnect(); this.#node = null; }

    let reported = false;
    const lost = () => {
      if (reported || session !== this.#session) return;
      reported = true;
      if (this.state === 'paused') this.#park(); // nobody is listening: reconnect on resume instead
      else this.#retry(session, ctx, new Error('The stream dropped'));
    };
    audio.addEventListener('error', lost);
    audio.addEventListener('ended', lost);

    // Some streams go quiet without closing; notice when nothing new has arrived for a while.
    clearInterval(this.#watchdog);
    this.#progress = { mark: -1, at: performance.now() };
    this.#watchdog = setInterval(() => {
      const mark = cors ? this.live : audio.currentTime;
      const now = performance.now();
      if (mark !== this.#progress.mark || audio.paused) this.#progress = { mark, at: now };
      else if (now - this.#progress.at > STALL_SEC * 1000) lost();
    }, WATCHDOG_MS);

    this.#retries = 0;
    if (this.state === 'paused') return; // reconnected in the background; stay paused
    this.#set('playing');
  }

  async #retry(session, ctx, error) {
    if (++this.#retries > MAX_RETRIES) return this.#set('error', { message: error.message });
    this.#set('loading', { retrying: true });
    this.#releaseElement(); // the worklet stays, playing out what is already buffered
    await sleep(Math.min(1000 * 2 ** (this.#retries - 1), 15000));
    if (session === this.#session) await this.#connect(session, ctx);
  }

  #releaseElement() {
    clearInterval(this.#watchdog);
    this.#hls?.destroy();
    this.#source?.disconnect();
    if (this.#audio) {
      this.#audio.pause();
      this.#audio.removeAttribute('src');
      this.#audio.load();
    }
    this.#hls = this.#source = this.#audio = null;
  }

  #teardown() {
    this.#pending?.abort();
    if (this.#gainNode) {
      this.#gainNode.gain.cancelScheduledValues(0);
      this.#gainNode.gain.value = settings.volume;
    }
    clearTimeout(this.#parkTimer);
    this.#releaseElement();
    this.#node?.disconnect();
    this.#node = null;
    this.#parked = false;
    this.live = this.head = 0;
  }

  /** Let the connection go while paused; what is buffered stays available. */
  #park() {
    this.#releaseElement();
    this.#parked = true;
  }

  /**
   * Smart mode pauses inside the buffer while the stream keeps arriving. Once the buffer is full
   * there is nothing more to gain, so the connection is dropped to save data.
   */
  pause() {
    if (this.state !== 'playing') return;
    if (this.mode === 'smart') {
      this.#node.port.postMessage({ type: 'hold', on: true });
      this.#parkTimer = setTimeout(() => this.#park(), Math.max(5, capacitySec() - this.delay - 2) * 1000);
    } else this.#park();
    this.#set('paused');
  }

  resume() {
    if (this.state !== 'paused') return;
    clearTimeout(this.#parkTimer);
    if (this.mode === 'basic') return this.play(this.station); // rejoin at the live edge
    this.#ctx.resume();
    this.#node.port.postMessage({ type: 'hold', on: false });
    this.#set('playing');
    if (this.#parked) this.#connect(this.#session, this.#ctx); // buffered audio plays while it reconnects
  }

  toggle() {
    if (this.state === 'loading') return this.stop();
    this.state === 'playing' ? this.pause() : this.state === 'paused' ? this.resume() : this.station && this.play(this.station);
  }

  stop() {
    this.#session++;
    this.#teardown();
    this.#set('stopped');
  }

  goLive() { this.#node?.port.postMessage({ type: 'live' }); }
  /** Jump to a moment still in the buffer (stream seconds). */
  seek(t) { this.#node?.port.postMessage({ type: 'seek', t }); }
  setRegions(regions) { this.#node?.port.postMessage({ type: 'setRegions', regions }); }
  setDenoise(on) { this.#node?.port.postMessage({ type: 'denoise', on, strength: settings.denoiseStrength, size: Number(settings.noiseWindow) }); }

  /** Fade out over `seconds`, then stop (sleep timer). */
  async fadeOut(seconds = 8) {
    const session = this.#session;
    if (this.#gainNode && this.mode === 'smart') this.#gainNode.gain.linearRampToValueAtTime(0, this.#ctx.currentTime + seconds);
    await sleep(seconds * 1000);
    if (session !== this.#session) return;
    this.stop();
    this.volume = settings.volume;
  }

  set volume(v) {
    settings.volume = clamp(v, 0, 1);
    if (this.#gainNode) {
      this.#gainNode.gain.cancelScheduledValues(0);
      this.#gainNode.gain.value = settings.volume;
    }
    if (this.#audio && this.mode === 'basic') this.#audio.volume = settings.volume;
  }
  get volume() { return settings.volume; }
}

export const engine = new Engine();
