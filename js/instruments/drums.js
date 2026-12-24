// Drum machine: an 8-voice step sequencer that plays in sync with the shared transport.
//
// The pattern is a live, editable "instrument lane": it is not recorded audio. It can be
// bounced (rendered offline, sample-accurate) into a normal audio layer at any time.
//
// Grid: steps per bar = beats × 4 in x/4 meters (16ths), beats × 2 in x/8 meters.
// Pattern is 1 bar repeated, or (per-bar mode) a different bar for each bar of the loop.

import { KITS, VOICES, driveCurve } from './drum-kits.js';
import { mod } from '../util.js';

const KEY = 'soundnoise.drums.v1';

/** Set by the app: (ctx, sampleId) => { buffer, item } | null. */
let resolveSample = () => null;
export function setDrumSampleResolver(fn) {
  resolveSample = fn;
}

/** Play [start, end) of a sample as a drum hit, with a tiny fade-out so slices never click. */
function playSlice(ctx, out, t, vel, buffer, start, end) {
  const dur = Math.max(0.005, end - start);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vel, t);
  g.gain.setValueAtTime(vel, t + Math.max(0, dur - 0.006));
  g.gain.linearRampToValueAtTime(0, t + dur);
  src.connect(g).connect(out);
  src.start(t, start, dur);
}
export const MAX_BARS = 16;

export function stepsPerBar(transport) {
  return transport.sig.beats * (transport.sigName.endsWith('/8') ? 2 : 4);
}

const emptySteps = (spBar) => Object.fromEntries(VOICES.map((v) => [v.id, new Array(MAX_BARS * spBar).fill(0)]));

function defaults(spBar) {
  return {
    enabled: false,
    kit: '808',
    swing: 0, // 0..0.6 of a step
    volume: 0.8,
    perBar: false,
    muted: false,
    spBar,
    voices: Object.fromEntries(VOICES.map((v) => [v.id, { volume: 1, muted: false }])),
    steps: emptySteps(spBar),
  };
}

// Presets written for a 16-step bar. Other meters get a simple generated groove.
const P16 = {
  rock: { kick: [0, 8, 10], snare: [4, 12], chh: [0, 2, 4, 6, 8, 10, 12, 14] },
  four: { kick: [0, 4, 8, 12], clap: [4, 12], ohh: [2, 6, 10, 14], chh: [0, 4, 8, 12] },
  hiphop: { kick: [0, 7, 10], snare: [4, 12], chh: [0, 2, 4, 6, 8, 10, 12, 14], ohh: [] },
  halftime: { kick: [0, 3, 10], snare: [8], chh: [0, 2, 4, 6, 8, 10, 12, 14] },
  breakbeat: { kick: [0, 2, 10, 11], snare: [4, 7, 9, 12, 15], chh: [0, 2, 4, 6, 8, 10, 12, 14] },
  bossa: { kick: [0, 3, 4, 7, 8, 11, 12, 15], rim: [0, 3, 6, 10, 13], chh: [0, 2, 4, 6, 8, 10, 12, 14] },
  house: { kick: [0, 4, 8, 12], clap: [4, 12], ohh: [2, 6, 10, 14], chh: [1, 3, 5, 7, 9, 11, 13, 15], rim: [7, 14] },
  techno: { kick: [0, 4, 8, 12], chh: [2, 6, 10, 14], ohh: [], rim: [3, 6, 11, 13], htom: [15], snare: [12] },
};
export const PRESETS = {
  rock: 'Rock',
  four: 'Four on the floor',
  house: 'House',
  techno: 'Techno',
  hiphop: 'Hip-hop',
  halftime: 'Half-time',
  breakbeat: 'Breakbeat',
  bossa: 'Bossa',
};
const ACCENTS = { kick: [0], snare: [4, 12], clap: [4, 12] };

export class DrumMachine extends EventTarget {
  constructor({ engine, transport, getBars, shouldPlay }) {
    super();
    this.engine = engine;
    this.transport = transport;
    this.getBars = getBars; // bars in the loop (or the chosen bar count before a loop exists)
    this.shouldPlayLoop = shouldPlay; // looper says whether the loop is playing
    this.playing = false; // pattern preview before any loop exists
    this.version = 0;
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY));
    } catch {}
    this.s = saved && saved.steps ? saved : defaults(stepsPerBar(transport));
    this.patternIn = null;
    this.liveIn = null;
    this.hushed = false;
    transport.onBeat((b) => this._onBeat(b));
  }

  // ---------- audio graph ----------
  init() {
    if (this.patternIn) return;
    const ctx = this.engine.ctx;
    // Two parallel outputs: the pattern (to speakers only) and live pads (speakers + recorder).
    this.patternBus = ctx.createGain();
    this.patternBus.connect(this.engine.master);
    this.liveOut = ctx.createGain();
    this.liveOut.connect(this.engine.master);
    this.patternIn = this._kitChain(ctx, this.patternBus);
    this.liveIn = this._kitChain(ctx, this.liveOut);
    this._applyKit();
    this._applyVolume();
  }

  _kitChain(ctx, dest) {
    const input = ctx.createGain();
    const tone = filt(ctx);
    const drive = ctx.createWaveShaper();
    input.connect(tone).connect(drive).connect(dest);
    input._tone = tone;
    input._drive = drive;
    return input;
  }

  _applyKit() {
    const kit = KITS[this.s.kit] || KITS['808'];
    for (const n of [this.patternIn, this.liveIn]) {
      if (!n) continue;
      n._tone.frequency.value = kit.tone;
      n._drive.curve = driveCurve(kit.drive);
    }
    this._applyVolume(); // kits are level-matched
  }

  _applyVolume() {
    if (!this.patternIn) return;
    const v = this.s.volume * ((KITS[this.s.kit] || KITS['808']).level ?? 1);
    this.patternIn.gain.setTargetAtTime(v, this.engine.now, 0.01);
    this.liveIn.gain.setTargetAtTime(v, this.engine.now, 0.01);
  }

  // ---------- state ----------
  get enabled() {
    return this.s.enabled;
  }
  get spBar() {
    this._ensureGrid();
    return this.s.spBar;
  }
  /** Bars the pattern spans: the loop's bar count in per-bar mode, otherwise 1. */
  get patternBars() {
    return this.s.perBar ? Math.min(MAX_BARS, Math.max(1, this.getBars())) : 1;
  }

  _ensureGrid() {
    const sp = stepsPerBar(this.transport);
    if (this.s.spBar !== sp) {
      this.s.spBar = sp;
      this.s.steps = emptySteps(sp);
      this._changed();
    }
  }

  _changed() {
    this.version++;
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => {
      try {
        localStorage.setItem(KEY, JSON.stringify(this.s));
      } catch {}
    }, 300);
    this.dispatchEvent(new Event('change'));
  }

  set(key, value) {
    this.s[key] = value;
    if (key === 'kit') this._applyKit();
    if (key === 'volume') this._applyVolume();
    if (key === 'muted' && value) this.hush();
    if (key === 'enabled' && !value) {
      this.playing = false;
      this.hush();
    }
    this._changed();
  }

  setVoice(id, key, value) {
    this.s.voices[id][key] = value;
    this._changed();
  }

  step(id, bar, i) {
    return this.s.steps[id][bar * this.spBar + i] || 0;
  }

  /** Off → on → accent → off. */
  cycleStep(id, bar, i) {
    const k = bar * this.spBar + i;
    this.s.steps[id][k] = (this.s.steps[id][k] + 1) % 3;
    this._changed();
    return this.s.steps[id][k];
  }

  clear() {
    this.s.steps = emptySteps(this.spBar);
    this._changed();
  }

  copyBarToAll(bar) {
    const sp = this.spBar;
    for (const v of VOICES) {
      const arr = this.s.steps[v.id];
      const src = arr.slice(bar * sp, bar * sp + sp);
      for (let b = 0; b < MAX_BARS; b++) if (b !== bar) arr.splice(b * sp, sp, ...src);
    }
    this._changed();
  }

  /** Fill the pattern (every bar, in per-bar mode) with a starting groove. */
  applyPreset(name) {
    const sp = this.spBar;
    const bars = this.s.perBar ? this.patternBars : 1;
    const pattern = sp === 16 ? P16[name] : this._genericPreset(sp);
    if (!pattern) return;
    for (const v of VOICES) {
      const arr = this.s.steps[v.id];
      for (let b = 0; b < bars; b++) {
        for (let i = 0; i < sp; i++) {
          const on = (pattern[v.id] || []).includes(i);
          arr[b * sp + i] = on ? ((ACCENTS[v.id] || []).includes(i) && sp === 16 ? 2 : 1) : 0;
        }
      }
    }
    this._changed();
  }

  _genericPreset(sp) {
    const { beats, groups } = this.transport.sig;
    const per = sp / beats;
    const kick = groups.map((g) => g * per);
    const snare = groups.length > 1 ? groups.slice(1).map((g) => g * per) : [Math.floor(beats / 2) * per];
    const chh = [...Array(sp).keys()].filter((i) => i % 2 === 0);
    return { kick, snare, chh };
  }

  // ---------- playing ----------
  /** Preview the pattern before a loop exists (the transport runs while this is on). */
  setPlaying(on) {
    this.playing = on;
    if (!on) this.hush();
    this._changed();
  }

  get audible() {
    return this.s.enabled && !this.s.muted && this.transport.running && this.shouldPlayLoop(this.playing);
  }

  hush() {
    if (!this.patternBus) return;
    const now = this.engine.now;
    this.patternBus.gain.cancelScheduledValues(now);
    this.patternBus.gain.setTargetAtTime(0, now, 0.008);
    this.hushed = true;
  }

  _onBeat(beat) {
    if (!this.patternIn || !this.audible) return;
    if (beat.index < 0 && !this.playing) return; // count-in: keep grooving only if you were already jamming
    if (this.hushed) {
      this.patternBus.gain.cancelScheduledValues(this.engine.now);
      this.patternBus.gain.setValueAtTime(1, Math.max(this.engine.now, beat.time - 0.004));
      this.hushed = false;
    }
    const sp = this.spBar;
    const perBeat = sp / beat.sig.beats;
    const stepLen = beat.spb / perBeat;
    const bars = this.patternBars;
    const kit = (KITS[this.s.kit] || KITS['808']).voices;
    for (let k = 0; k < perBeat; k++) {
      const g = beat.index * perBeat + k;
      const bar = Math.floor(g / sp);
      const i = g - bar * sp;
      const pb = this.s.perBar ? mod(bar, bars) : 0;
      const t = beat.time + k * stepLen + (i % 2 === 1 ? this.s.swing * stepLen : 0);
      this._playStep(kit, this.engine.ctx, this.patternIn, pb, i, t);
    }
  }

  _playStep(kit, ctx, out, bar, i, t) {
    for (const v of VOICES) {
      const val = this.s.steps[v.id][bar * this.s.spBar + i];
      const vs = this.s.voices[v.id];
      if (!val || vs.muted) continue;
      this._hit(kit, ctx, out, v.id, t, (val === 2 ? 1 : 0.68) * vs.volume);
    }
  }

  /** One pad hit: its sample/slice if it has one, otherwise the kit's synthesized voice. */
  _hit(kit, ctx, out, id, t, vel) {
    const smp = this.s.voices[id].sample;
    const r = smp ? resolveSample(ctx, smp.sampleId) : null;
    if (r) playSlice(ctx, out, t, vel * 1.1, r.buffer, smp.start, smp.end);
    else kit[id](ctx, out, t, vel);
  }

  // ---------- samples on pads ----------
  assignSample(id, sampleId, start, end, label) {
    this.s.voices[id].sample = { sampleId, start, end, label };
    this._changed();
  }

  /** Chop: slices go onto the pads in order (kick, snare, clap, rim, hat, open hat, toms). */
  chop(sampleId, slices, name) {
    VOICES.forEach((v, k) => {
      const sl = slices[k];
      this.s.voices[v.id].sample = sl ? { sampleId, start: sl.start, end: sl.end, label: `${name} ${k + 1}` } : null;
    });
    this._changed();
  }

  clearSamples(sampleId = null) {
    for (const v of VOICES) {
      const smp = this.s.voices[v.id].sample;
      if (smp && (!sampleId || smp.sampleId === sampleId)) this.s.voices[v.id].sample = null;
    }
    this._changed();
  }

  get hasSamples() {
    return VOICES.some((v) => this.s.voices[v.id].sample);
  }

  /** Live pad hit (on-screen pad or MIDI key). Goes to speakers and, if Drums is the input, the recorder. */
  trigger(id, velocity = 0.9) {
    if (!this.liveIn) return;
    const kit = (KITS[this.s.kit] || KITS['808']).voices;
    this._hit(kit, this.engine.ctx, this.liveIn, id, this.engine.now, velocity * (this.s.voices[id]?.volume ?? 1));
    this.dispatchEvent(new CustomEvent('hit', { detail: id }));
  }

  /** MIDI note → voice by pitch class (C kick, D snare, F# hat…), in every octave. */
  triggerNote(note, velocity) {
    const v = VOICES.find((x) => x.note === note % 12);
    if (v) this.trigger(v.id, velocity);
  }

  /** Render `bars` bars of the pattern offline into exactly `length` frames (loops seamlessly). */
  async render({ bars, spb, length, sampleRate }) {
    const tail = sampleRate;
    const off = new OfflineAudioContext(1, length + tail, sampleRate);
    const input = this._kitChain(off, off.destination);
    const kitDef = KITS[this.s.kit] || KITS['808'];
    input._tone.frequency.value = kitDef.tone;
    input._drive.curve = driveCurve(kitDef.drive);
    input.gain.value = this.s.volume * (kitDef.level ?? 1);
    const sp = this.spBar;
    const perBeat = sp / this.transport.sig.beats;
    const stepLen = spb / perBeat;
    const pBars = this.patternBars;
    for (let bar = 0; bar < bars; bar++) {
      for (let i = 0; i < sp; i++) {
        const t = (bar * sp + i) * stepLen + (i % 2 === 1 ? this.s.swing * stepLen : 0) + 0.0005;
        this._playStep(kitDef.voices, off, input, this.s.perBar ? bar % pBars : 0, i, t);
      }
    }
    const out = (await off.startRendering()).getChannelData(0);
    const data = out.slice(0, length);
    for (let i = 0; i < tail; i++) data[i % length] += out[length + i];
    return data;
  }

  // ---------- song parts ----------
  snapshot() {
    return structuredClone(this.s);
  }

  /** Load a part's drum state (or a blank pattern that keeps the current kit and sound). */
  loadState(state) {
    const base = defaults(stepsPerBar(this.transport));
    if (state) this.s = { ...base, ...structuredClone(state) };
    else this.s = { ...base, enabled: this.s.enabled, kit: this.s.kit, volume: this.s.volume, swing: this.s.swing };
    this.playing = false;
    this.hush();
    this._applyKit();
    this._changed();
  }

  /** Render with another part's state, without disturbing the live pattern. */
  renderWith(state, opts) {
    const saved = this.s;
    const savedBars = this.getBars;
    this.s = { ...defaults(stepsPerBar(this.transport)), ...state };
    this.getBars = () => opts.bars;
    try {
      return this.render(opts); // schedules synchronously, then awaits the offline render
    } finally {
      this.s = saved;
      this.getBars = savedBars;
    }
  }

  // ---------- lane picture ----------
  drawLane(g, w, h, bars, color) {
    const sp = this.spBar;
    const rows = VOICES.length;
    const rh = h / rows;
    const total = bars * sp;
    const cw = w / total;
    const pBars = this.patternBars;
    for (let r = 0; r < rows; r++) {
      const v = VOICES[r];
      const vm = this.s.voices[v.id].muted;
      for (let s = 0; s < total; s++) {
        const bar = Math.floor(s / sp);
        const val = this.s.steps[v.id][(this.s.perBar ? bar % pBars : 0) * sp + (s % sp)];
        if (!val) continue;
        g.globalAlpha = vm ? 0.2 : val === 2 ? 1 : 0.6;
        g.fillStyle = color;
        g.fillRect(Math.round(s * cw) + 0.5, Math.round(r * rh) + 0.5, Math.max(1, Math.round(cw) - 1), Math.max(1, Math.round(rh) - 1));
      }
    }
    g.globalAlpha = 1;
  }
}

function filt(ctx) {
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = 20000;
  f.Q.value = 0.5;
  return f;
}
