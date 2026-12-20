// Synthesized metronome voices: no sample files to load.
// accent: 2 = downbeat of the bar, 1 = group accent (e.g. beat 4 in 6/8), 0 = other beats.

export const SOUNDS = {
  stick: 'Stick',
  click: 'Click',
  woodblock: 'Woodblock',
  rim: 'Rimshot',
  cowbell: 'Cowbell',
  hihat: 'Hi-hat',
  shaker: 'Shaker',
  pulse: 'Pulse (beep)',
  drums: 'Kick + snare + hat',
};

const LEVEL = [0.5, 0.72, 1];

const noiseBufs = new WeakMap(); // one per context (live + offline export renders)
function noise(ctx) {
  let buf = noiseBufs.get(ctx);
  if (!buf) {
    buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noiseBufs.set(ctx, buf);
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  return src;
}

/**
 * Render the metronome for exactly one loop (for export). Sound that rings past the
 * loop end is wrapped back to the start, so the file loops seamlessly.
 */
export async function renderClickTrack({ sound, volume, sig, spb, bars, length, sampleRate }) {
  const tail = sampleRate; // 1 s of ring-out to wrap around
  const off = new OfflineAudioContext(1, length + tail, sampleRate);
  const out = off.createGain();
  out.gain.value = volume;
  out.connect(off.destination);
  const voice = VOICES[sound] || VOICES.stick;
  for (let i = 0; i < bars * sig.beats; i++) {
    const beatInBar = i % sig.beats;
    const accent = beatInBar === 0 ? 2 : sig.groups.includes(beatInBar) ? 1 : 0;
    voice(off, out, i * spb + 0.0005, accent, { beatInBar, sig, spb });
  }
  const rendered = (await off.startRendering()).getChannelData(0);
  const data = rendered.slice(0, length);
  for (let i = 0; i < tail; i++) data[i % length] += rendered[length + i];
  return data;
}

function envGain(ctx, t, peak, decay, attack = 0.001) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  return g;
}

function filter(ctx, type, freq, Q = 1) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = Q;
  return f;
}

function noiseHit(ctx, out, t, { type, freq, Q = 1, peak, decay, attack }) {
  const src = noise(ctx);
  const g = envGain(ctx, t, peak, decay, attack);
  src.connect(filter(ctx, type, freq, Q)).connect(g).connect(out);
  src.start(t, Math.random() * 0.5);
  src.stop(t + decay + 0.05);
}

function tone(ctx, out, t, { type = 'sine', freq, endFreq, peak, decay, attack }) {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t + decay);
  const g = envGain(ctx, t, peak, decay, attack);
  osc.connect(g).connect(out);
  osc.start(t);
  osc.stop(t + decay + 0.05);
}

const kick = (ctx, out, t, v) => tone(ctx, out, t, { freq: 150, endFreq: 45, peak: v, decay: 0.32 });
const snare = (ctx, out, t, v) => {
  noiseHit(ctx, out, t, { type: 'bandpass', freq: 1800, Q: 0.7, peak: v * 0.7, decay: 0.16 });
  tone(ctx, out, t, { type: 'triangle', freq: 190, endFreq: 150, peak: v * 0.5, decay: 0.08 });
};
const hat = (ctx, out, t, v, open = false) =>
  noiseHit(ctx, out, t, { type: 'highpass', freq: 7000, peak: v * 0.5, decay: open ? 0.18 : 0.045 });

const VOICES = {
  click(ctx, out, t, a) {
    noiseHit(ctx, out, t, { type: 'bandpass', freq: a === 2 ? 4200 : 3000, Q: 1.5, peak: LEVEL[a], decay: 0.012 });
  },
  stick(ctx, out, t, a) {
    const v = LEVEL[a];
    noiseHit(ctx, out, t, { type: 'bandpass', freq: a === 2 ? 3200 : 2500, Q: 3, peak: v, decay: 0.035 });
    tone(ctx, out, t, { freq: a === 2 ? 2200 : 1800, peak: v * 0.4, decay: 0.02 });
  },
  woodblock(ctx, out, t, a) {
    const f = a === 2 ? 1050 : a === 1 ? 900 : 800;
    tone(ctx, out, t, { freq: f, peak: LEVEL[a], decay: 0.07 });
    noiseHit(ctx, out, t, { type: 'bandpass', freq: f * 2, Q: 6, peak: LEVEL[a] * 0.3, decay: 0.01 });
  },
  rim(ctx, out, t, a) {
    const v = LEVEL[a];
    noiseHit(ctx, out, t, { type: 'bandpass', freq: 1700, Q: 8, peak: v, decay: 0.03 });
    tone(ctx, out, t, { type: 'triangle', freq: a === 2 ? 520 : 420, peak: v * 0.6, decay: 0.015 });
  },
  cowbell(ctx, out, t, a) {
    const v = LEVEL[a] * 0.5;
    const bp = filter(ctx, 'bandpass', 2640, 1.2);
    const g = envGain(ctx, t, v, a === 2 ? 0.3 : 0.18);
    bp.connect(g).connect(out);
    for (const f of [540, 800]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(bp);
      o.start(t);
      o.stop(t + 0.4);
    }
  },
  hihat(ctx, out, t, a) {
    hat(ctx, out, t, LEVEL[a] * 1.4, a === 2);
  },
  shaker(ctx, out, t, a) {
    noiseHit(ctx, out, t, { type: 'bandpass', freq: 6000, Q: 1, peak: LEVEL[a] * 0.6, decay: 0.07, attack: 0.012 });
  },
  pulse(ctx, out, t, a) {
    tone(ctx, out, t, { freq: a === 2 ? 1500 : a === 1 ? 1200 : 1000, peak: LEVEL[a] * 0.6, decay: 0.06, attack: 0.002 });
  },
  drums(ctx, out, t, a, beat) {
    const { beatInBar, sig } = beat;
    const even = sig.beats === 2 || sig.beats === 4;
    if (even) {
      if (beatInBar % 2 === 0) kick(ctx, out, t, 1);
      else snare(ctx, out, t, 0.9);
    } else if (sig.groups.includes(beatInBar)) {
      kick(ctx, out, t, 1);
    }
    hat(ctx, out, t, 0.7);
    // Off-beat hat in simple meters for a bit of groove.
    if (even) hat(ctx, out, t + beat.spb / 2, 0.4);
  },
};

export class Metronome {
  constructor(engine, transport, settings) {
    this.engine = engine;
    this.settings = settings;
    this.isLoopPlaying = () => false;
    this.out = null;
    transport.onBeat((beat) => this._onBeat(beat));
  }

  init() {
    this.out = this.engine.ctx.createGain();
    this.out.gain.value = this.settings.get('metronome.volume');
    this.out.connect(this.engine.clickBus);
  }

  setVolume(v) {
    if (this.out) this.out.gain.setTargetAtTime(v, this.engine.now, 0.01);
  }

  _onBeat(beat) {
    if (!this.out) return;
    const m = this.settings.get('metronome');
    // Count-in always clicks, even with the metronome off: that's its whole job.
    const audible = beat.countIn || (m.enabled && (m.duringPlayback || !this.isLoopPlaying()));
    if (!audible) return;
    const sound = beat.countIn && m.sound === 'drums' ? 'stick' : m.sound;
    (VOICES[sound] || VOICES.stick)(this.engine.ctx, this.out, beat.time, beat.accent, beat);
  }

  preview(sound) {
    if (!this.out) return;
    const t = this.engine.now + 0.03;
    const sig = { beats: 4, groups: [0] };
    for (let i = 0; i < 4; i++) {
      VOICES[sound](this.engine.ctx, this.out, t + i * 0.3, i === 0 ? 2 : 0, { beatInBar: i, sig, spb: 0.3 });
    }
  }
}
