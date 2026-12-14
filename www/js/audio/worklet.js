// Audio-thread processor: time-shift ring buffer (pause, ad skip/mute, drift control),
// spectral noise reduction, and a 16 kHz mono tap for analysis on the main thread.

const TAP_RATE = 16000;
const POS_INTERVAL = 0.2;
const FADE = 0.25; // per-block gain smoothing
const LOOKAHEAD_BLOCKS = 4;

class FFT {
  constructor(n) {
    this.n = n;
    this.rev = new Uint32Array(n);
    for (let i = 0, bits = Math.log2(n); i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
  }

  /** In-place complex FFT; `inverse` includes the 1/n scale. */
  transform(re, im, inverse) {
    const { n, rev, cos, sin } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sign = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const wr = cos[t];
          const wi = sign * sin[t];
          const a = start + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
}

/**
 * Stereo-linked Wiener filter. Noise floor per bin is followed with continuous minimum tracking
 * (Doblinger), flattened across frequency so sustained musical tones are not mistaken for noise,
 * and gains use decision-directed a-priori SNR to avoid musical noise.
 */
class Denoiser {
  constructor(size) {
    const N = (this.N = size);
    const H = (this.H = N / 4);
    const bins = (this.bins = N / 2 + 1);
    this.fft = new FFT(N);
    this.window = Float32Array.from({ length: N }, (_, i) => Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)));
    this.input = [new Float32Array(N), new Float32Array(N)];
    this.overlap = [new Float32Array(N), new Float32Array(N)];
    this.ready = [new Float32Array(H), new Float32Array(H)];
    this.re = [new Float32Array(N), new Float32Array(N)];
    this.im = [new Float32Array(N), new Float32Array(N)];
    this.psd = new Float32Array(bins);
    this.psdPrev = new Float32Array(bins);
    this.floor = new Float32Array(bins);
    this.prefix = new Float64Array(bins + 1);
    this.gain = new Float32Array(bins).fill(1);
    this.postPrev = new Float32Array(bins).fill(1);
    this.fill = 0;
    this.primed = false;
    this.setStrength(0.6);
  }

  setStrength(s) {
    this.gainFloor = 10 ** (-(6 + 18 * s) / 20);
    this.over = 1 + 1.5 * s;
  }

  /** Processes `n` frames of both channels in place (adds N-H samples of latency). */
  process(left, right, n) {
    const { N, H, input, ready } = this;
    for (let i = 0; i < n; i++) {
      const at = N - H + this.fill;
      input[0][at] = left[i];
      input[1][at] = right[i];
      left[i] = ready[0][this.fill];
      right[i] = ready[1][this.fill];
      if (++this.fill === H) {
        this.frame();
        this.fill = 0;
      }
    }
  }

  frame() {
    const { N, H, bins, fft, window, input, overlap, ready, re, im, psd, psdPrev, floor, prefix, gain, postPrev } = this;
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < N; i++) { re[c][i] = input[c][i] * window[i]; im[c][i] = 0; }
      fft.transform(re[c], im[c], false);
      input[c].copyWithin(0, H);
    }

    const GAMMA = 0.998, BETA = 0.96, SMOOTH = 0.7, DD = 0.98, SPAN = 12;
    for (let k = 0; k < bins; k++) {
      const power = re[0][k] ** 2 + im[0][k] ** 2 + re[1][k] ** 2 + im[1][k] ** 2;
      const p = this.primed ? SMOOTH * psd[k] + (1 - SMOOTH) * power : power;
      floor[k] = this.primed && floor[k] < p
        ? Math.min(p, Math.max(0, GAMMA * floor[k] + ((1 - GAMMA) / (1 - BETA)) * (p - BETA * psdPrev[k])))
        : p;
      psdPrev[k] = psd[k] = p;
      prefix[k + 1] = prefix[k] + floor[k];
    }
    this.primed = true;

    for (let k = 0; k < bins; k++) {
      const lo = Math.max(0, k - SPAN);
      const hi = Math.min(bins, k + SPAN + 1);
      const noise = this.over * Math.min(floor[k], (prefix[hi] - prefix[lo]) / (hi - lo)) + 1e-12;
      const power = re[0][k] ** 2 + im[0][k] ** 2 + re[1][k] ** 2 + im[1][k] ** 2;
      const post = power / noise;
      const prio = DD * gain[k] ** 2 * postPrev[k] + (1 - DD) * Math.max(post - 1, 0);
      const g = Math.max(prio / (1 + prio), this.gainFloor);
      gain[k] = g;
      postPrev[k] = post;
      for (let c = 0; c < 2; c++) {
        re[c][k] *= g; im[c][k] *= g;
        if (k > 0 && k < bins - 1) { re[c][N - k] *= g; im[c][N - k] *= g; }
      }
    }

    const SCALE = 1 / 1.5; // sum of squared sqrt-Hann windows at 75% overlap
    for (let c = 0; c < 2; c++) {
      fft.transform(re[c], im[c], true);
      const acc = overlap[c];
      for (let i = 0; i < N; i++) acc[i] += re[c][i] * window[i] * SCALE;
      ready[c].set(acc.subarray(0, H));
      acc.copyWithin(0, H);
      acc.fill(0, N - H);
    }
  }
}

class RadioProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: o }) {
    super();
    this.capacity = Math.ceil(sampleRate * o.capacitySec);
    this.ring = [new Float32Array(this.capacity), new Float32Array(this.capacity)];
    this.written = 0; // absolute frames received (the live edge)
    this.read = 0; // absolute, fractional playhead
    this.rate = 1;
    this.gain = 1;
    this.held = false;
    this.regions = []; // [startFrame, endFrame] to skip or mute; end is Infinity while open
    this.configure(o);
    this.priming = o.bufferStart === 'fill' && this.target > 0;

    this.tap = new Float32Array(TAP_RATE);
    this.tapFill = 0;
    this.tapStart = 0;
    this.tapPhase = 0;
    this.tapSum = 0;
    this.tapCount = 0;
    this.tapStep = sampleRate / TAP_RATE;

    this.denoiser = null;
    this.scratch = [new Float32Array(128), new Float32Array(128)];
    this.sincePos = 0;

    this.port.onmessage = ({ data }) => this[data.type](data);
  }

  // ----- messages from the main thread (times in seconds of stream time) -----
  configure({ targetSec, catchup, adMode, adDuck }) {
    this.target = Math.min(targetSec * sampleRate, this.capacity - sampleRate);
    this.catchup = catchup;
    this.adMode = adMode;
    this.adDuck = adDuck;
  }
  setRegions({ regions }) {
    this.regions = regions.map(([a, b]) => [a * sampleRate, b == null ? Infinity : b * sampleRate]);
  }
  hold({ on }) { this.held = on; }
  live() { this.read = Math.max(0, this.written - 128); this.priming = false; }
  seek({ t }) { this.read = Math.min(Math.max(t * sampleRate, this.written - this.capacity + 128, 0), Math.max(0, this.written - 128)); this.priming = false; }
  denoise({ on, strength, size }) {
    if (!on) { this.denoiser = null; return; }
    const n = [512, 2048].includes(size) ? size : 1024;
    if (this.denoiser?.N !== n) this.denoiser = new Denoiser(n);
    this.denoiser.setStrength(strength);
  }

  writeInput(left, right, n) {
    const { ring, capacity } = this;
    const at = this.written % capacity;
    const first = Math.min(n, capacity - at);
    ring[0].set(first === n ? left : left.subarray(0, first), at);
    ring[1].set(first === n ? right : right.subarray(0, first), at);
    if (first < n) {
      ring[0].set(left.subarray(first), 0);
      ring[1].set(right.subarray(first), 0);
    }

    for (let i = 0; i < n; i++) {
      this.tapSum += left[i] + right[i];
      this.tapCount += 2;
      if (++this.tapPhase >= this.tapStep) {
        this.tapPhase -= this.tapStep;
        if (this.tapFill === 0) this.tapStart = (this.written + i) / sampleRate;
        this.tap[this.tapFill++] = this.tapSum / this.tapCount;
        this.tapSum = this.tapCount = 0;
        if (this.tapFill === TAP_RATE) {
          this.port.postMessage({ type: 'tap', pcm: this.tap, t: this.tapStart }, [this.tap.buffer]);
          this.tap = new Float32Array(TAP_RATE);
          this.tapFill = 0;
        }
      }
    }
    this.written += n;
  }

  /** Region (if any) that the playhead is in or about to enter. */
  regionNear(from, to) {
    for (const region of this.regions) if (region[0] < to && region[1] > from) return region;
    return null;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    const outL = output[0];
    const outR = output[1] ?? outL;
    const n = outL.length;
    if (input[0]) this.writeInput(input[0], input[1] ?? input[0], n);

    const { ring, capacity, written } = this;
    if (this.read < written - capacity + n) this.read = written - capacity + n; // fell off the buffer
    if (this.priming && written - this.read >= this.target) this.priming = false;

    // Decide what this block does: play, mute through an ad, wait at an ad, or jump past it.
    let advance = !this.held && !this.priming;
    let gainTarget = advance ? 1 : 0;
    const region = this.adMode === 'off' ? null : this.regionNear(this.read, this.read + n * LOOKAHEAD_BLOCKS);
    if (region && advance) {
      if (this.adMode === 'mute') gainTarget = this.adDuck;
      else {
        gainTarget = 0;
        if (this.read >= region[0]) {
          if (region[1] <= written) { this.read = region[1]; this.gain = 0; gainTarget = 1; }
          else advance = false;
        }
      }
    }

    // Drift control: ease the delay toward its target with a small speed change.
    const delay = written - this.read;
    if (advance && !region && this.catchup > 0) {
      const error = delay - this.target;
      if (Math.abs(error) > sampleRate * 0.5) this.rate = 1 + Math.sign(error) * this.catchup;
      else if ((this.rate - 1) * error <= 0) this.rate = 1;
    } else this.rate = 1;
    if (delay < n) advance = false; // underrun: wait for input (rate > 1 only occurs with ≥ 0.5 s in hand)

    if (this.scratch[0].length !== n) this.scratch = [new Float32Array(n), new Float32Array(n)];
    const [L, R] = this.scratch;
    if (advance) {
      let pos = this.read;
      const rate = this.rate;
      for (let i = 0; i < n; i++, pos += rate) {
        const whole = Math.floor(pos);
        const frac = pos - whole;
        const a = whole % capacity;
        const b = a + 1 === capacity ? 0 : a + 1;
        L[i] = ring[0][a] + (ring[0][b] - ring[0][a]) * frac;
        R[i] = ring[1][a] + (ring[1][b] - ring[1][a]) * frac;
      }
      this.read = pos;
    } else {
      L.fill(0);
      R.fill(0);
    }

    this.denoiser?.process(L, R, n);

    const g0 = this.gain;
    const g1 = g0 + (gainTarget - g0) * FADE;
    for (let i = 0; i < n; i++) {
      const g = g0 + ((g1 - g0) * i) / n;
      outL[i] = L[i] * g;
      if (outR !== outL) outR[i] = R[i] * g;
    }
    this.gain = Math.abs(g1 - gainTarget) < 1e-4 ? gainTarget : g1;

    if ((this.sincePos += n / sampleRate) >= POS_INTERVAL) {
      this.sincePos = 0;
      this.port.postMessage({
        type: 'pos',
        live: written / sampleRate,
        head: this.read / sampleRate,
        gated: !!region && gainTarget < 1,
        priming: this.priming,
      });
    }
    return true;
  }
}

registerProcessor('aerial-radio', RadioProcessor);
