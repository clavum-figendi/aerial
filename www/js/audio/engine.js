// Playback engine. "Smart" mode routes the stream through Web Audio (time-shift, denoise, analysis tap);
// when a station forbids cross-origin audio access and no relay is available it falls back to
// "basic" mode: plain playback with metadata-only features.

import { bus, settings } from '../core/store.js';
import { viaRelay } from '../core/net.js';
import { resolveStream } from '../directory.js';
import { clamp, sleep } from '../core/util.js';

const HLS_URL = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.light.min.mjs';
const LOAD_TIMEOUT = 15000;
const MAX_RETRIES = 6;

const workletOptions = () => ({
  targetSec: settings.bufferSec,
  catchup: settings.catchupPct / 100,
  adMode: settings.adMode,
  adDuck: settings.adDuck,
  bufferStart: settings.bufferStart,
});

class Engine {
  station = null;
  mode = 'smart'; // 'smart' | 'basic'
  state = 'stopped'; // 'stopped' | 'loading' | 'playing' | 'paused' | 'error'
  sourceUrl = ''; // the station's stream address after playlist resolution
  live = 0; // seconds of stream received
  head = 0; // seconds of stream played
  #ctx; #gainNode; #analyser; #node; #source; #audio; #hls; #session = 0; #retries = 0; #volume = 1;

  constructor() {
    bus.on('settings', (key) => {
      if (['bufferSec', 'catchupPct', 'adMode', 'adDuck'].includes(key)) this.#node?.port.postMessage({ type: 'configure', ...workletOptions() });
    });
  }

  get analyser() { return this.mode === 'smart' ? this.#analyser : null; }
  get delay() { return Math.max(0, this.live - this.head); }

  #set(state, detail = {}) {
    this.state = state;
    bus.emit('engine', { state, mode: this.mode, station: this.station, ...detail });
  }

  async #graph() {
    if (!this.#ctx) {
      this.#ctx = new AudioContext({ latencyHint: 'playback' });
      await this.#ctx.audioWorklet.addModule(new URL('./worklet.js', import.meta.url));
      this.#gainNode = this.#ctx.createGain();
      this.#gainNode.gain.value = this.#volume;
      this.#analyser = this.#ctx.createAnalyser();
      this.#analyser.fftSize = 256;
      this.#analyser.smoothingTimeConstant = 0.75;
      this.#gainNode.connect(this.#analyser).connect(this.#ctx.destination);
    }
    await this.#ctx.resume();
    return this.#ctx;
  }

  /** Wait until the element can play or fails. */
  #loaded(audio) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out connecting to the stream')), LOAD_TIMEOUT);
      const done = (fn, value) => { clearTimeout(timer); fn(value); };
      audio.addEventListener('canplay', () => done(resolve), { once: true });
      audio.addEventListener('error', () => done(reject, new Error(audio.error?.message || 'The stream could not be loaded')), { once: true });
    });
  }

  async #open(url, { cors, hls }) {
    const audio = new Audio();
    audio.preload = 'auto';
    if (cors) audio.crossOrigin = 'anonymous';
    let player = null;
    try {
      const ready = this.#loaded(audio);
      if (hls && !audio.canPlayType('application/vnd.apple.mpegurl')) {
        const { default: Hls } = await import(HLS_URL);
        player = new Hls({ lowLatencyMode: false });
        player.on(Hls.Events.ERROR, (_, data) => data.fatal && audio.dispatchEvent(new Event('error')));
        player.loadSource(url);
        player.attachMedia(audio);
      } else {
        audio.src = url;
        audio.load();
      }
      await ready;
      return { audio, player };
    } catch (error) {
      player?.destroy();
      audio.removeAttribute('src');
      audio.load();
      throw error;
    }
  }

  async play(station) {
    const session = ++this.#session;
    this.#teardown();
    this.station = station;
    this.mode = 'smart';
    this.#retries = 0;
    this.#set('loading');
    // The context must be created/resumed inside the user gesture that started playback.
    const ctx = await this.#graph().catch(() => null);
    await this.#connect(session, ctx);
  }

  async #connect(session, ctx) {
    const station = this.station;
    const url = await resolveStream(station.url);
    this.sourceUrl = url;
    const relayed = await viaRelay(url);
    const mixed = location.protocol === 'https:' && url.startsWith('http:');
    const attempts = [
      !mixed && ctx && { url, cors: true },
      relayed && ctx && { url: relayed, cors: true },
      !mixed && { url, cors: false },
    ].filter(Boolean);

    let failure = new Error(mixed ? 'This station only streams over plain http, which an https page cannot play without a relay' : 'No way to reach this stream');
    for (const attempt of attempts) {
      try {
        const opened = await this.#open(attempt.url, { ...attempt, hls: station.hls });
        if (session !== this.#session) {
          opened.player?.destroy();
          opened.audio.removeAttribute('src');
          return;
        }
        this.#attach(session, opened, attempt, ctx);
        return;
      } catch (error) {
        failure = error;
        if (session !== this.#session) return;
      }
    }
    this.#retry(session, ctx, failure);
  }

  #attach(session, { audio, player }, { cors }, ctx) {
    this.#audio = audio;
    this.#hls = player;
    this.mode = cors ? 'smart' : 'basic';

    if (cors) {
      // A reconnect reuses the node so buffered audio keeps playing and stream time stays continuous.
      this.#node ??= new AudioWorkletNode(ctx, 'aerial-radio', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
        processorOptions: { ...workletOptions(), capacitySec: Math.max(60, settings.bufferSec * 3) },
      });
      this.#node.port.onmessage = ({ data }) => {
        if (session !== this.#session) return;
        if (data.type === 'tap') bus.emit('tap', data);
        else {
          this.live = data.live;
          this.head = data.head;
          bus.emit('position', data);
        }
      };
      this.#source = ctx.createMediaElementSource(audio);
      this.#source.connect(this.#node).connect(this.#gainNode);
    } else {
      audio.volume = this.#volume;
    }

    const lost = () => session === this.#session && this.state !== 'paused' && this.#retry(session, ctx, new Error('The stream dropped'));
    audio.addEventListener('error', lost);
    audio.addEventListener('ended', lost);
    audio.play().then(
      () => { if (session === this.#session) { this.#retries = 0; this.#set('playing'); } },
      (error) => session === this.#session && this.#set('error', { message: error.message }),
    );
  }

  async #retry(session, ctx, error) {
    if (++this.#retries > MAX_RETRIES) return this.#set('error', { message: error.message });
    this.#set('loading', { retrying: true });
    await sleep(Math.min(1000 * 2 ** (this.#retries - 1), 15000));
    if (session !== this.#session) return;
    this.#releaseElement(); // the worklet node stays, playing out what is already buffered
    await this.#connect(session, ctx);
  }

  #releaseElement() {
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
    this.#releaseElement();
    this.#node?.disconnect();
    this.#node = null;
    this.live = this.head = 0;
  }

  /** Smart mode pauses inside the buffer (the stream keeps arriving); basic mode pauses the element. */
  pause() {
    if (this.state !== 'playing') return;
    if (this.mode === 'smart') this.#node.port.postMessage({ type: 'hold', on: true });
    else this.#audio.pause();
    this.#set('paused');
  }

  resume() {
    if (this.state !== 'paused') return;
    if (this.mode === 'smart') {
      this.#ctx.resume();
      this.#node.port.postMessage({ type: 'hold', on: false });
      this.#set('playing');
    } else {
      this.play(this.station); // rejoin at the live edge
    }
  }

  toggle() {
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
  setDenoise(on) { this.#node?.port.postMessage({ type: 'denoise', on, strength: settings.denoiseStrength }); }

  set volume(v) {
    this.#volume = clamp(v, 0, 1);
    if (this.#gainNode) this.#gainNode.gain.value = this.#volume;
    if (this.#audio && this.mode === 'basic') this.#audio.volume = this.#volume;
  }
  get volume() { return this.#volume; }
}

export const engine = new Engine();
