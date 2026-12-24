// Synthesized drum kits (no sample files). Each voice: (ctx, out, time, velocity 0..1).
// Kits can also shape their overall sound with a tone filter + saturation ("lo-fi").

export const VOICES = [
  { id: 'kick', label: 'Kick', note: 0 }, // C
  { id: 'snare', label: 'Snare', note: 2 }, // D
  { id: 'clap', label: 'Clap', note: 3 }, // D#
  { id: 'rim', label: 'Rim', note: 1 }, // C#
  { id: 'chh', label: 'Hat', note: 6 }, // F#
  { id: 'ohh', label: 'Open hat', short: 'O.hat', note: 10 }, // A#
  { id: 'ltom', label: 'Low tom', short: 'Lo tom', note: 4 }, // E
  { id: 'htom', label: 'High tom', short: 'Hi tom', note: 7 }, // G
];

// ---------- building blocks ----------
const noiseBufs = new WeakMap();
function noise(ctx) {
  let buf = noiseBufs.get(ctx);
  if (!buf) {
    buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noiseBufs.set(ctx, buf);
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  return src;
}

function env(ctx, t, peak, decay, attack = 0.001) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  return g;
}

function filt(ctx, type, freq, Q = 0.7) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = Q;
  return f;
}

function osc(ctx, out, t, { type = 'sine', f0, f1, sweep = 0.05, peak, decay, attack }) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + sweep);
  const g = env(ctx, t, peak, decay, attack);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + decay + 0.1);
}

function hiss(ctx, out, t, { type = 'highpass', freq, Q = 0.7, peak, decay, attack, delay = 0 }) {
  const n = noise(ctx);
  const g = env(ctx, t + delay, peak, decay, attack);
  n.connect(filt(ctx, type, freq, Q)).connect(g).connect(out);
  n.start(t, Math.random());
  n.stop(t + delay + decay + 0.1);
}

/** Classic 808 hat: six detuned square waves through a high-pass. */
function metalHat(ctx, out, t, peak, decay) {
  const hp = filt(ctx, 'highpass', 7000, 0.8);
  const bp = filt(ctx, 'bandpass', 10000, 0.6);
  const g = env(ctx, t, peak, decay);
  hp.connect(bp).connect(g).connect(out);
  for (const f of [205.3, 304.4, 369.6, 522.7, 540, 800]) {
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = f * 1.7;
    o.connect(hp);
    o.start(t);
    o.stop(t + decay + 0.1);
  }
}

function clapBurst(ctx, out, t, peak, freq) {
  for (const d of [0, 0.011, 0.022]) hiss(ctx, out, t, { type: 'bandpass', freq, Q: 1.2, peak: peak * 0.8, decay: 0.012, delay: d });
  hiss(ctx, out, t, { type: 'bandpass', freq, Q: 1, peak: peak * 0.6, decay: 0.16, delay: 0.03 });
}

// ---------- kits ----------
const K808 = {
  kick: (c, o, t, v) => osc(c, o, t, { f0: 130, f1: 48, sweep: 0.06, peak: v, decay: 0.7 }),
  snare: (c, o, t, v) => {
    osc(c, o, t, { type: 'triangle', f0: 190, f1: 160, peak: v * 0.5, decay: 0.09 });
    osc(c, o, t, { type: 'triangle', f0: 330, peak: v * 0.3, decay: 0.06 });
    hiss(c, o, t, { freq: 1800, peak: v * 0.55, decay: 0.17 });
  },
  clap: (c, o, t, v) => clapBurst(c, o, t, v, 1100),
  rim: (c, o, t, v) => {
    osc(c, o, t, { type: 'triangle', f0: 1700, peak: v * 0.6, decay: 0.02 });
    hiss(c, o, t, { type: 'bandpass', freq: 2500, Q: 6, peak: v * 0.5, decay: 0.02 });
  },
  chh: (c, o, t, v) => metalHat(c, o, t, v * 0.45, 0.05),
  ohh: (c, o, t, v) => metalHat(c, o, t, v * 0.4, 0.35),
  ltom: (c, o, t, v) => osc(c, o, t, { f0: 130, f1: 95, sweep: 0.2, peak: v * 0.9, decay: 0.38 }),
  htom: (c, o, t, v) => osc(c, o, t, { f0: 210, f1: 160, sweep: 0.2, peak: v * 0.85, decay: 0.3 }),
};

const K909 = {
  kick: (c, o, t, v) => {
    osc(c, o, t, { f0: 180, f1: 52, sweep: 0.035, peak: v, decay: 0.38 });
    hiss(c, o, t, { type: 'lowpass', freq: 3000, peak: v * 0.35, decay: 0.008 });
  },
  snare: (c, o, t, v) => {
    osc(c, o, t, { type: 'triangle', f0: 240, f1: 180, peak: v * 0.45, decay: 0.08 });
    hiss(c, o, t, { type: 'bandpass', freq: 3200, Q: 0.6, peak: v * 0.75, decay: 0.2 });
  },
  clap: (c, o, t, v) => clapBurst(c, o, t, v * 1.1, 1400),
  rim: (c, o, t, v) => {
    osc(c, o, t, { type: 'square', f0: 1900, peak: v * 0.3, decay: 0.015 });
    hiss(c, o, t, { type: 'bandpass', freq: 3000, Q: 8, peak: v * 0.5, decay: 0.025 });
  },
  chh: (c, o, t, v) => hiss(c, o, t, { freq: 8500, peak: v * 0.55, decay: 0.06 }),
  ohh: (c, o, t, v) => hiss(c, o, t, { freq: 7500, peak: v * 0.45, decay: 0.32 }),
  ltom: (c, o, t, v) => {
    osc(c, o, t, { f0: 170, f1: 115, sweep: 0.15, peak: v * 0.9, decay: 0.3 });
    hiss(c, o, t, { type: 'lowpass', freq: 2000, peak: v * 0.2, decay: 0.03 });
  },
  htom: (c, o, t, v) => {
    osc(c, o, t, { f0: 260, f1: 190, sweep: 0.15, peak: v * 0.85, decay: 0.24 });
    hiss(c, o, t, { type: 'lowpass', freq: 2500, peak: v * 0.2, decay: 0.03 });
  },
};

// Electronic / dance: big clicky kick, bright tight hats, roomy clap, zaps for the perc voices.
const KDANCE = {
  kick: (c, o, t, v) => {
    osc(c, o, t, { f0: 165, f1: 43, sweep: 0.07, peak: v * 0.8, decay: 0.5 });
    osc(c, o, t, { type: 'triangle', f0: 90, f1: 45, sweep: 0.05, peak: v * 0.22, decay: 0.25 });
    hiss(c, o, t, { type: 'lowpass', freq: 7000, peak: v * 0.3, decay: 0.005 });
  },
  snare: (c, o, t, v) => {
    osc(c, o, t, { type: 'triangle', f0: 230, f1: 175, peak: v * 0.4, decay: 0.09 });
    hiss(c, o, t, { type: 'bandpass', freq: 2400, Q: 0.7, peak: v * 0.8, decay: 0.24 });
  },
  clap: (c, o, t, v) => {
    clapBurst(c, o, t, v * 1.15, 1500);
    hiss(c, o, t, { type: 'bandpass', freq: 1100, Q: 0.8, peak: v * 0.3, decay: 0.42, delay: 0.035 }); // room tail
  },
  rim: (c, o, t, v) => osc(c, o, t, { type: 'square', f0: 2600, f1: 500, sweep: 0.03, peak: v * 0.3, decay: 0.045 }),
  chh: (c, o, t, v) => hiss(c, o, t, { freq: 9800, peak: v * 0.62, decay: 0.032 }),
  ohh: (c, o, t, v) => {
    hiss(c, o, t, { freq: 8200, peak: v * 0.5, decay: 0.24 });
    metalHat(c, o, t, v * 0.18, 0.24);
  },
  ltom: (c, o, t, v) => osc(c, o, t, { f0: 240, f1: 70, sweep: 0.12, peak: v * 0.85, decay: 0.26 }),
  htom: (c, o, t, v) => osc(c, o, t, { f0: 560, f1: 170, sweep: 0.08, peak: v * 0.7, decay: 0.16 }),
};

export const KITS = {
  808: { name: '808', voices: K808, tone: 20000, drive: 0, level: 0.85 },
  909: { name: '909', voices: K909, tone: 20000, drive: 0, level: 0.95 },
  lofi: { name: 'Lo-fi', voices: K808, tone: 3200, drive: 0.6, level: 0.32 },
  dance: { name: 'Dance', voices: KDANCE, tone: 20000, drive: 0.12, level: 0.7 },
};

/** Saturation curve for the kit's output stage (0 = clean). */
export function driveCurve(amount) {
  if (!amount) return null;
  const n = 1024;
  const curve = new Float32Array(n);
  const k = amount * 8;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * (1 + k)) / Math.tanh(1 + k);
  }
  return curve;
}
