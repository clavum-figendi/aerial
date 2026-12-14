import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SR = 48000;
function load() {
  let Processor;
  const src = readFileSync(new URL('../www/js/audio/worklet.js', import.meta.url), 'utf8');
  class AudioWorkletProcessor { constructor() { this.port = { posted: [], postMessage(m) { this.posted.push(m); } }; } }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', src)(AudioWorkletProcessor, (_, P) => (Processor = P), SR);
  return Processor;
}
const Processor = load();
const make = (o = {}) => new Processor({ processorOptions: { capacitySec: 60, targetSec: 0, catchup: 0.03, adMode: 'skip', adDuck: 0, bufferStart: 'instant', ...o } });

/** Push `seconds` of signal through; returns output and the processor. */
function run(p, seconds, signal) {
  const blocks = Math.floor((seconds * SR) / 128);
  const out = new Float32Array(blocks * 128);
  for (let b = 0; b < blocks; b++) {
    const input = new Float32Array(128);
    for (let i = 0; i < 128; i++) input[i] = signal(p.written + i);
    const o = [new Float32Array(128), new Float32Array(128)];
    p.process([[input, input]], [o]);
    out.set(o[0], b * 128);
  }
  return out;
}
const power = (x, a = 0, b = x.length) => x.subarray(a, b).reduce((s, v) => s + v * v, 0) / (b - a);

test('passes audio through unchanged with no buffer', () => {
  const p = make();
  const out = run(p, 1, (n) => Math.sin(n * 0.05));
  for (let i = 0; i < 2000; i++) assert.ok(Math.abs(out[5000 + i] - Math.sin((5000 + i) * 0.05)) < 1e-6);
});

test('emits 16 kHz mono tap chunks with timestamps', () => {
  const p = make();
  run(p, 2.1, (n) => Math.sin((2 * Math.PI * 440 * n) / SR));
  const taps = p.port.posted.filter((m) => m.type === 'tap');
  assert.equal(taps.length, 2);
  assert.equal(taps[0].pcm.length, 16000);
  assert.ok(Math.abs(taps[1].t - 1) < 0.001);
  assert.ok(Math.abs(power(taps[0].pcm) - 0.5) < 0.05);
});

test('builds delay toward the target by slowing slightly', () => {
  const p = make({ targetSec: 1 });
  run(p, 20, () => 0.1);
  const delay = (p.written - p.read) / SR;
  assert.ok(delay > 0.5 && delay <= 1.05, `delay ${delay}`);
});

test('fill mode stays silent until the buffer is full', () => {
  const p = make({ targetSec: 2, bufferStart: 'fill' });
  const out = run(p, 4, () => 0.5);
  assert.equal(power(out, 0, SR), 0);
  assert.ok(power(out, 3 * SR) > 0.2);
  assert.ok(Math.abs((p.written - p.read) / SR - 2) < 0.1);
});

test('skips a closed ad region and shrinks the delay', () => {
  const p = make({ targetSec: 5, bufferStart: 'fill', catchup: 0 });
  // content = 0.5, "ad" between 6 s and 9 s = -0.5
  const sig = (n) => (n >= 6 * SR && n < 9 * SR ? -0.5 : 0.5);
  run(p, 5.5, sig);
  p.setRegions({ regions: [[6, 9]] });
  const out = run(p, 14, sig);
  assert.equal(out.filter((v) => v < -0.01).length, 0, 'no ad samples leak');
  assert.ok(Math.abs((p.written - p.read) / SR - 2) < 0.1, 'delay shrank by the ad length');
});

test('waits silently through an open region, then resumes at its end', () => {
  const p = make({ catchup: 0 });
  run(p, 1, () => 0.5);
  p.setRegions({ regions: [[1.5, null]] });
  const mid = run(p, 3, () => 0.5);
  assert.equal(power(mid, 2 * SR), 0);
  p.setRegions({ regions: [[1.5, 3.9]] });
  const after = run(p, 1, () => 0.5);
  assert.ok(power(after, SR / 2) > 0.2);
  assert.ok((p.written - p.read) / SR < 0.2);
});

test('mute mode keeps time and ducks', () => {
  const p = make({ adMode: 'mute', adDuck: 0.1, catchup: 0 });
  p.setRegions({ regions: [[1, 2]] });
  const out = run(p, 3, () => 0.5);
  assert.ok(Math.abs(Math.sqrt(power(out, 1.2 * SR, 1.8 * SR)) - 0.05) < 0.005);
  assert.ok(power(out, 2.5 * SR) > 0.2);
});

test('hold pauses inside the buffer and resumes without losing audio', () => {
  const p = make({ catchup: 0 });
  run(p, 1, (n) => n / SR);
  p.hold({ on: true });
  assert.equal(power(run(p, 2, (n) => n / SR), SR), 0);
  p.hold({ on: false });
  const out = run(p, 0.5, (n) => n / SR);
  assert.ok(Math.abs(out[out.length - 1] - 1.5) < 0.05, `resumed at ${out[out.length - 1]}`);
});

test('denoiser removes stationary hiss but keeps the tone', () => {
  let seed = 1;
  const noise = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.2;
  const tone = (n) => (Math.floor(n / (SR * 0.4)) % 2 ? Math.sin((2 * Math.PI * 1000 * n) / SR) * 0.5 : 0);
  const sig = (n) => tone(n) + noise();
  const dry = make();
  const dryOut = run(dry, 6, sig);
  seed = 1;
  const wet = make();
  wet.denoise({ on: true, strength: 0.8 });
  const wetOut = run(wet, 6, sig);
  // gap (tone off) around 4.8–5.2 s, tone on 5.2–5.6 s
  const gap = [Math.round(4.9 * SR), Math.round(5.1 * SR)];
  const on = [Math.round(5.3 * SR), Math.round(5.5 * SR)];
  const reduction = 10 * Math.log10(power(dryOut, ...gap) / power(wetOut, ...gap));
  const toneLoss = 10 * Math.log10(power(dryOut, ...on) / power(wetOut, ...on));
  assert.ok(reduction > 10, `noise reduced by ${reduction.toFixed(1)} dB`);
  assert.ok(toneLoss < 1.5, `tone lost ${toneLoss.toFixed(1)} dB`);
});

test('noise filter can switch window sizes during playback', () => {
  const p = make();
  for (const size of [512, 2048, 1024]) {
    p.denoise({ on: true, strength: 0.5, size });
    const output = run(p, 0.2, (i) => 0.1 * Math.sin(i * 0.1));
    assert.equal(p.denoiser.N, size);
    assert.ok(output.every(Number.isFinite));
    assert.ok(power(output) > 0);
  }
});
