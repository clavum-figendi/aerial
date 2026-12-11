// The tape: the last stretch of the broadcast drawn as a tuning scale. Bars are loudness, coloured by
// what Aerial heard (amber music, sea-glass talk, pink adverts). The lamp needle is where you are
// listening; everything to its right is already received and waiting. Drag to move through it.

import { bus, settings } from '../core/store.js';
import { clamp } from '../core/util.js';
import { engine } from '../audio/engine.js';
import { pipeline, LEVELS_PER_SEC } from '../smart/pipeline.js';
import { inAdBreak } from '../smart/ads.js';

const COLORS = { music: '#ffb347', talk: '#7fd1c2', ad: '#ef6f8a', other: '#5f7a80', paper: '#f1e9d8', scale: 'rgba(241,233,216,0.3)', label: '#9db0b3' };
const PAD_RIGHT = 30;
const BASELINE = 72;
const BAR_MAX = 58;

export function mountTape(canvas) {
  const ctx = canvas.getContext('2d');
  let width = 0, height = 0, frame = 0;
  let anchor = { live: 0, head: 0, at: 0, gated: false };
  const offPosition = bus.on('position', (p) => { anchor = { ...p, at: performance.now() }; });

  const resize = () => {
    const ratio = window.devicePixelRatio || 1;
    ({ width, height } = canvas.getBoundingClientRect());
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  const span = () => clamp(settings.bufferSec * 2 + 20, 40, 120);
  const scale = () => (width - PAD_RIGHT) / span();

  const draw = () => {
    frame = requestAnimationFrame(draw);
    if (!width || document.hidden || canvas.checkVisibility?.({ visibilityProperty: true }) === false) return;
    const playing = engine.state === 'playing' || engine.state === 'paused';
    const drift = playing ? (performance.now() - anchor.at) / 1000 : 0;
    const live = anchor.live + Math.min(drift, 0.4);
    const head = Math.min(live, anchor.head + (engine.state === 'playing' && !anchor.gated && !anchor.priming ? Math.min(drift, 0.4) : 0));
    const px = scale();
    const x = (t) => width - PAD_RIGHT - (live - t) * px;
    const { timeline, regions } = pipeline.now;
    const inAd = (t) => settings.adMode !== 'off' && inAdBreak(regions, t);

    ctx.clearRect(0, 0, width, height);

    // advert bands
    ctx.fillStyle = 'rgba(239,111,138,0.13)';
    if (settings.adMode !== 'off') for (const [a, b] of regions) {
      const from = Math.max(0, x(a));
      const to = Math.min(width - PAD_RIGHT, x(b ?? live));
      if (to > from) ctx.fillRect(from, 8, to - from, BASELINE - 8);
    }

    // loudness bars
    const barWidth = Math.max(1, px / LEVELS_PER_SEC - 1);
    for (const item of timeline) {
      if (item.t < live - span() - 1) continue;
      for (let i = 0; i < LEVELS_PER_SEC; i++) {
        const t = item.t + i / LEVELS_PER_SEC;
        const left = x(t);
        if (left < -barWidth || left > width - PAD_RIGHT) continue;
        const tall = 2 + Math.min(1, Math.sqrt(item.levels[i]) * 2.2) * BAR_MAX;
        ctx.globalAlpha = t <= head ? 0.3 : 1;
        ctx.fillStyle = inAd(t) ? COLORS.ad : COLORS[item.kind] ?? COLORS.other;
        ctx.fillRect(left, BASELINE - tall, barWidth, tall);
      }
    }
    ctx.globalAlpha = 1;

    // scale: seconds behind live
    ctx.font = '500 11px "Bricolage Grotesque", system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (let s = 0; s <= span(); s += 5) {
      const at = width - PAD_RIGHT - s * px;
      const major = s % 10 === 0;
      ctx.fillStyle = COLORS.scale;
      ctx.fillRect(at - 0.5, BASELINE + 6, 1, major ? 12 : 6);
      if (major && at > 16) {
        ctx.fillStyle = COLORS.label;
        ctx.fillText(s === 0 ? 'live' : `−${s}`, at, BASELINE + 32);
      }
    }

    // needle
    const needle = clamp(x(head), 2, width - PAD_RIGHT);
    ctx.save();
    ctx.shadowColor = COLORS.music;
    ctx.shadowBlur = 14;
    ctx.fillStyle = COLORS.music;
    ctx.fillRect(needle - 1.25, 4, 2.5, BASELINE + 14);
    ctx.beginPath();
    ctx.arc(needle, 6, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  const seek = (event) => {
    const rect = canvas.getBoundingClientRect();
    engine.seek(anchor.live - (rect.width - PAD_RIGHT - (event.clientX - rect.left)) / scale());
  };
  canvas.addEventListener('pointerdown', (event) => { canvas.setPointerCapture(event.pointerId); seek(event); });
  canvas.addEventListener('pointermove', (event) => canvas.hasPointerCapture(event.pointerId) && seek(event));
  canvas.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -5, ArrowRight: 5 }[event.key];
    if (step) engine.seek(anchor.head + step);
  });

  resize();
  draw();
  return () => { cancelAnimationFrame(frame); observer.disconnect(); offPosition(); };
}
