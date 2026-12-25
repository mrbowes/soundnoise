// Tuner: real-time pitch detection (YIN) on the mic / interface input, tunings and note maths.

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Strings are listed as they sit on the instrument (lowest-pitched side first). */
export const TUNINGS = {
  Guitar: {
    guitar: ['Standard', 'E2 A2 D3 G3 B3 E4'],
    'guitar-dropd': ['Drop D', 'D2 A2 D3 G3 B3 E4'],
    'guitar-half': ['Half step down', 'Eb2 Ab2 Db3 Gb3 Bb3 Eb4'],
    'guitar-dadgad': ['DADGAD', 'D2 A2 D3 G3 A3 D4'],
    'guitar-openg': ['Open G', 'D2 G2 D3 G3 B3 D4'],
    'guitar-opend': ['Open D', 'D2 A2 D3 F#3 A3 D4'],
    'guitar-7': ['7-string', 'B1 E2 A2 D3 G3 B3 E4'],
  },
  Bass: {
    bass: ['4-string', 'E1 A1 D2 G2'],
    'bass-dropd': ['4-string drop D', 'D1 A1 D2 G2'],
    'bass-5': ['5-string', 'B0 E1 A1 D2 G2'],
    'bass-6': ['6-string', 'B0 E1 A1 D2 G2 C3'],
  },
  Ukulele: {
    uke: ['Standard (high G)', 'G4 C4 E4 A4'],
    'uke-lowg': ['Low G', 'G3 C4 E4 A4'],
    'uke-bari': ['Baritone', 'D3 G3 B3 E4'],
  },
  Banjo: {
    banjo: ['5-string open G', 'G4 D3 G3 B3 D4'],
    'banjo-c': ['5-string double C', 'G4 C3 G3 C4 D4'],
    'banjo-tenor': ['Tenor (4-string)', 'C3 G3 D4 A4'],
  },
  'Bowed strings': {
    violin: ['Violin', 'G3 D4 A4 E5'],
    viola: ['Viola', 'C3 G3 D4 A4'],
    cello: ['Cello', 'C2 G2 D3 A3'],
    'double-bass': ['Double bass', 'E1 A1 D2 G2'],
  },
  Mandolin: { mandolin: ['Mandolin', 'G3 D4 A4 E5'] },
};

export function tuningNotes(id, custom) {
  if (id === 'chromatic') return [];
  if (id === 'custom') return parseNotes(custom) || [];
  for (const group of Object.values(TUNINGS)) if (group[id]) return parseNotes(group[id][1]);
  return parseNotes(TUNINGS.Guitar.guitar[1]);
}

/** "E2 A2 Bb3" → MIDI numbers, or null if anything isn't a note between C0 and B7. */
export function parseNotes(text) {
  const words = String(text || '').trim().split(/[\s,]+/).filter(Boolean);
  if (!words.length || words.length > 12) return null;
  const out = [];
  for (const w of words) {
    const m = w.match(/^([A-Ga-g])([#♯b♭]?)([0-7])$/);
    if (!m) return null;
    const step = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase()];
    out.push(12 * (Number(m[3]) + 1) + step + (m[2] === '' ? 0 : '#♯'.includes(m[2]) ? 1 : -1));
  }
  return out;
}

export const noteName = (midi) => NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
export const noteFreq = (midi, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);
export const centsOff = (freq, midi, a4 = 440) => 1200 * Math.log2(freq / noteFreq(midi, a4));

/** YIN pitch estimate. Returns { freq, clarity } or null when there is no clear pitch. */
export function pitchOf(buf, sr, { min = 27, max = 1500 } = {}) {
  const maxLag = Math.ceil(sr / min) + 2;
  const minLag = Math.max(2, Math.floor(sr / max));
  const W = buf.length - maxLag;
  if (W < maxLag * 0.5) return null;
  const d = new Float32Array(maxLag + 1);
  const n = new Float32Array(maxLag + 1);
  let run = 0;
  n[0] = 1;
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let i = 0; i < W; i++) {
      const x = buf[i] - buf[i + tau];
      sum += x * x;
    }
    d[tau] = sum;
    run += sum;
    n[tau] = run ? (sum * tau) / run : 1;
  }
  let best = -1;
  for (let t = minLag; t < maxLag; t++) {
    if (n[t] < 0.12) {
      while (t + 1 < maxLag && n[t + 1] < n[t]) t++;
      best = t;
      break;
    }
  }
  if (best < 0) {
    // Nothing clearly periodic: accept the deepest dip only if it's still fairly good.
    for (let t = minLag; t < maxLag; t++) if (best < 0 || n[t] < n[best]) best = t;
    if (n[best] > 0.25) return null;
  }
  const [a, b, c] = [d[best - 1], d[best], d[best + 1]];
  const curve = a - 2 * b + c;
  const shift = curve > 0 ? (a - c) / (2 * curve) : 0;
  return { freq: sr / (best + Math.max(-1, Math.min(1, shift))), clarity: 1 - n[best] };
}

/** Listens to the input (without touching recording) and smooths the readings. */
export class Tuner {
  constructor(engine, input) {
    this.engine = engine;
    this.input = input;
    this.tap = null;
    this.recent = [];
    this.lastAt = 0;
    this.mutedUntil = 0;
  }

  start() {
    if (this.tap) return;
    const ctx = this.engine.ctx;
    // After the Gain control; both channels, so the Input tab's channel choice still applies.
    const tap = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
    const split = ctx.createChannelSplitter(2);
    const sink = new GainNode(ctx, { gain: 0 });
    // Long enough for a low B: one period of lag plus a window.
    this.decimate = ctx.sampleRate > 50000 ? 2 : 1;
    const size = 2 ** Math.ceil(Math.log2(ctx.sampleRate * 0.085));
    this.size = Math.round(ctx.sampleRate * 0.085);
    this.analysers = [0, 1].map((ch) => {
      const a = new AnalyserNode(ctx, { fftSize: size });
      split.connect(a, ch);
      a.connect(sink);
      return a;
    });
    tap.connect(split);
    sink.connect(ctx.destination); // keeps every browser processing the tap; it's silent
    this.input.gainNode.connect(tap);
    this.bufs = [new Float32Array(size), new Float32Array(size)];
    this.tap = tap;
    this.sink = sink;
    this.recent = [];
  }

  stop() {
    if (!this.tap) return;
    this.input.gainNode.disconnect(this.tap);
    this.sink.disconnect();
    this.tap = null;
  }

  get running() {
    return !!this.tap;
  }

  /** Smoothed frequency in Hz, or null when nothing clear is sounding. */
  read(channel = 'mix') {
    if (!this.tap || performance.now() < this.mutedUntil) return null;
    this.analysers.forEach((a, i) => a.getFloatTimeDomainData(this.bufs[i]));
    const [L, R] = this.bufs;
    const k = this.decimate;
    const len = Math.floor(this.size / k);
    const from = L.length - len * k; // newest samples
    const buf = new Float32Array(len);
    let energy = 0;
    for (let i = 0; i < len; i++) {
      let v = 0;
      for (let j = 0; j < k; j++) {
        const x = from + i * k + j;
        v += channel === 'left' ? L[x] : channel === 'right' ? R[x] : (L[x] + R[x]) / 2;
      }
      buf[i] = v / k;
      energy += buf[i] * buf[i];
    }
    if (Math.sqrt(energy / len) < 0.0015) return this._drop();
    const p = pitchOf(buf, this.engine.sampleRate / k);
    if (!p) return this._drop();
    const mid = median(this.recent);
    if (mid && Math.abs(1200 * Math.log2(p.freq / mid)) > 80) {
      // A different note, or a one-off misread: switch only once it repeats.
      this.odd = (this.odd || 0) + 1;
      if (this.odd < 2) return mid;
      this.recent = [];
    }
    this.odd = 0;
    this.recent.push(p.freq);
    if (this.recent.length > 5) this.recent.shift();
    return median(this.recent);
  }

  _drop() {
    this.misses = (this.misses || 0) + 1;
    if (this.misses > 3) {
      this.recent = [];
      this.misses = 0;
    }
    return null;
  }

  /** Play a reference tone (rich enough in harmonics that bass notes are audible on small speakers). */
  playTone(freq, seconds = 2.2) {
    const ctx = this.engine.ctx;
    const t = ctx.currentTime + 0.02;
    const osc = new OscillatorNode(ctx, { type: 'sawtooth', frequency: freq });
    const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: Math.max(900, freq * 3) });
    const g = new GainNode(ctx, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.25, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + seconds);
    osc.connect(lp).connect(g).connect(this.engine.master);
    osc.start(t);
    osc.stop(t + seconds + 0.05);
    // Don't "hear" our own tone and call the string in tune.
    this.mutedUntil = performance.now() + seconds * 1000 + 250;
    this.recent = [];
  }
}

function median(a) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
}
