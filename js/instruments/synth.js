// Synth sequencer: a polyphonic (chord-capable) note grid locked to a key and scale,
// playing in sync with the shared transport, plus live playing from MIDI / on-screen keys.
//
// Notes are stored relative to the key's root ({ step, off, len }: off = semitones above
// the root, 0..24), so changing the key transposes the pattern and changing the scale
// snaps notes to the nearest note of the new scale.

import { startVoice, SYNTH_PRESETS, MAX_POLY } from './synth-engine.js';
import { stepsPerBar, MAX_BARS } from './drums.js';
import { mod } from '../util.js';

const KEY = 'soundnoise.synth.v1';
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const SCALES = {
  major: { name: 'Major', notes: [0, 2, 4, 5, 7, 9, 11] },
  minor: { name: 'Minor', notes: [0, 2, 3, 5, 7, 8, 10] },
  dorian: { name: 'Dorian', notes: [0, 2, 3, 5, 7, 9, 10] },
  mixolydian: { name: 'Mixolydian', notes: [0, 2, 4, 5, 7, 9, 10] },
  majpent: { name: 'Major pentatonic', notes: [0, 2, 4, 7, 9] },
  minpent: { name: 'Minor pentatonic', notes: [0, 3, 5, 7, 10] },
  blues: { name: 'Blues', notes: [0, 3, 5, 6, 7, 10] },
  chromatic: { name: 'Chromatic', notes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
};
export const RANGE = 24; // two octaves above the root

function defaults(spBar) {
  return {
    enabled: false,
    muted: false,
    volume: 0.8,
    preset: 'keys',
    params: { ...SYNTH_PRESETS.keys },
    root: 9, // A
    scale: 'minor',
    octave: 0, // −2..+2, shifts playback
    perBar: false,
    spBar,
    notes: [], // { step (absolute within the pattern), off, len }
  };
}

export class Synth extends EventTarget {
  constructor({ engine, transport, getBars, shouldPlay }) {
    super();
    this.engine = engine;
    this.transport = transport;
    this.getBars = getBars;
    this.shouldPlayLoop = shouldPlay;
    this.playing = false;
    this.version = 0;
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY));
    } catch {}
    this.s = saved && saved.notes ? saved : defaults(stepsPerBar(transport));
    this.live = new Map(); // midi -> voice (keys held now)
    this.liveOrder = [];
    this.monoVoice = null; // pattern playback in mono mode
    this.lastSeqMidi = null;
    this.hushed = false;
    this.patternIn = null;
    transport.onBeat((b) => this._onBeat(b));
  }

  init() {
    if (this.patternIn) return;
    const ctx = this.engine.ctx;
    this.patternBus = ctx.createGain();
    this.patternBus.connect(this.engine.master);
    this.liveOut = ctx.createGain();
    this.liveOut.connect(this.engine.master);
    this.patternIn = ctx.createGain();
    this.patternIn.connect(this.patternBus);
    this.liveIn = ctx.createGain();
    this.liveIn.connect(this.liveOut);
    this._applyVolume();
  }

  _applyVolume() {
    if (!this.patternIn) return;
    for (const n of [this.patternIn, this.liveIn]) n.gain.setTargetAtTime(this.s.volume, this.engine.now, 0.01);
  }

  // ---------- state ----------
  get enabled() {
    return this.s.enabled;
  }
  get spBar() {
    const sp = stepsPerBar(this.transport);
    if (this.s.spBar !== sp) {
      this.s.spBar = sp;
      this.s.notes = [];
      this._changed();
    }
    return sp;
  }
  get patternBars() {
    return this.s.perBar ? Math.min(MAX_BARS, Math.max(1, this.getBars())) : 1;
  }
  get scaleNotes() {
    return SCALES[this.s.scale]?.notes || SCALES.minor.notes;
  }
  /** Grid rows (semitone offsets above the root), low to high. */
  get rows() {
    const sc = this.scaleNotes;
    const rows = [];
    for (let o = 0; o <= RANGE; o++) if (sc.includes(o % 12)) rows.push(o);
    return rows;
  }
  /** Chords stack every other scale note, which only works for 7-note scales. */
  get chordsAllowed() {
    return this.scaleNotes.length === 7;
  }
  get baseMidi() {
    return 48 + this.s.root + this.s.octave * 12; // root at octave 3 by default
  }
  noteName(off) {
    const m = this.baseMidi + off;
    return NOTE_NAMES[mod(m, 12)] + (Math.floor(m / 12) - 1);
  }

  _changed() {
    this.version++;
    this._index = null;
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => {
      try {
        localStorage.setItem(KEY, JSON.stringify(this.s));
      } catch {}
    }, 300);
    this.dispatchEvent(new Event('change'));
  }

  set(key, value) {
    if (key === 'scale' || key === 'root') {
      this.s[key] = value;
      if (key === 'scale') this._snapToScale();
    } else this.s[key] = value;
    if (key === 'volume') this._applyVolume();
    if (key === 'muted' && value) this.hush();
    if (key === 'enabled' && !value) {
      this.playing = false;
      this.hush();
      this.allNotesOff();
    }
    this._changed();
  }

  setParam(key, value) {
    this.s.params[key] = value;
    this.s.preset = '';
    this._changed();
  }

  /** Play a library sample across the keys (keeps the current mode if you already set one). */
  useSample(sampleId) {
    this.s.preset = `sample:${sampleId}`;
    this.s.params = { ...SYNTH_PRESETS.sample, sampleId };
    this.allNotesOff();
    this._changed();
  }

  get sampleId() {
    return this.s.params.source === 'sample' ? this.s.params.sampleId : null;
  }

  applyPreset(id) {
    if (id.startsWith('sample:')) return this.useSample(id.slice(7));
    if (!SYNTH_PRESETS[id]) return;
    this.s.preset = id;
    this.s.params = { ...SYNTH_PRESETS[id] };
    this.allNotesOff();
    this._changed();
  }

  _snapToScale() {
    const rows = this.rows;
    const seen = new Set();
    this.s.notes = this.s.notes
      .map((n) => {
        let best = rows[0];
        for (const r of rows) if (Math.abs(r - n.off) < Math.abs(best - n.off) || (Math.abs(r - n.off) === Math.abs(best - n.off) && r < best)) best = r;
        return { ...n, off: best };
      })
      .filter((n) => {
        const k = `${n.step}:${n.off}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
  }

  // ---------- editing ----------
  /** The note covering (bar, step) in row `off`, if any. */
  noteAt(bar, i, off) {
    const abs = bar * this.spBar + i;
    return this.s.notes.find((n) => n.off === off && abs >= n.step && abs < n.step + n.len && Math.floor(n.step / this.spBar) === bar);
  }

  notesInBar(bar) {
    const sp = this.spBar;
    return this.s.notes.filter((n) => Math.floor(n.step / sp) === bar);
  }

  /** Add a note (or chord) at (bar, step). Returns the notes added. */
  addNotes(bar, i, offs, len) {
    const sp = this.spBar;
    const step = bar * sp + i;
    const maxLen = sp - i; // notes stay inside their bar in the editor
    const added = [];
    for (const off of offs) {
      if (this.noteAt(bar, i, off)) continue;
      if (this.s.notes.filter((n) => n.step === step).length >= MAX_POLY) break;
      // Don't overlap another note in the same row
      const next = this.s.notes.filter((n) => n.off === off && n.step > step && Math.floor(n.step / sp) === bar).sort((a, b) => a.step - b.step)[0];
      const l = Math.max(1, Math.min(len, maxLen, next ? next.step - step : maxLen));
      const n = { step, off, len: l };
      this.s.notes.push(n);
      added.push(n);
    }
    this._changed();
    return added;
  }

  setLength(notes, len) {
    const sp = this.spBar;
    for (const n of notes) {
      const i = n.step % sp;
      const next = this.s.notes.filter((m) => m !== n && m.off === n.off && m.step > n.step && Math.floor(m.step / sp) === Math.floor(n.step / sp)).sort((a, b) => a.step - b.step)[0];
      n.len = Math.max(1, Math.min(len, sp - i, next ? next.step - n.step : sp));
    }
    this._changed();
  }

  removeNote(note) {
    this.s.notes = this.s.notes.filter((n) => n !== note);
    this._changed();
  }

  clear() {
    this.s.notes = [];
    this._changed();
  }

  copyBarToAll(bar) {
    const sp = this.spBar;
    const src = this.notesInBar(bar);
    this.s.notes = this.s.notes.filter((n) => Math.floor(n.step / sp) === bar);
    for (let b = 0; b < MAX_BARS; b++) {
      if (b === bar) continue;
      for (const n of src) this.s.notes.push({ ...n, step: n.step - bar * sp + b * sp });
    }
    this._changed();
  }

  /** Diatonic chord shapes from the scale rows: root, 3rd, 5th (+7th). */
  chordOffsets(off, kind) {
    if (kind === 'note' || !this.chordsAllowed) return [off];
    const rows = this.rows;
    const r = rows.indexOf(off);
    const steps = kind === 'seventh' ? [0, 2, 4, 6] : [0, 2, 4];
    return steps.map((s) => rows[r + s]).filter((x) => x != null);
  }

  // ---------- live playing (MIDI keys / on-screen keyboard) ----------
  noteOn(midi, vel = 0.8) {
    if (!this.liveIn) return;
    const p = this.s.params;
    const now = this.engine.now;
    if (p.mode === 'mono') {
      const held = this.liveOrder.at(-1);
      const v = held != null ? this.live.get(held) : null;
      if (v) {
        v.glideTo(midi, now);
        this.live.delete(held);
        this.live.set(midi, v);
      } else this.live.set(midi, startVoice(this.engine.ctx, this.liveIn, p, midi, now, vel));
      this.liveOrder = this.liveOrder.filter((m) => m !== midi);
      this.liveOrder.push(midi);
    } else {
      this.live.get(midi)?.release(now);
      if (this.live.size >= MAX_POLY) {
        const oldest = this.liveOrder.shift();
        this.live.get(oldest)?.release(now);
        this.live.delete(oldest);
      }
      this.live.set(midi, startVoice(this.engine.ctx, this.liveIn, p, midi, now, vel));
      this.liveOrder = this.liveOrder.filter((m) => m !== midi);
      this.liveOrder.push(midi);
    }
    this.dispatchEvent(new CustomEvent('key', { detail: { midi, down: true } }));
  }

  noteOff(midi) {
    const now = this.engine.now;
    const p = this.s.params;
    this.liveOrder = this.liveOrder.filter((m) => m !== midi);
    const v = this.live.get(midi);
    if (v) {
      this.live.delete(midi);
      // Mono: fall back to a key that is still held
      const back = p.mode === 'mono' ? this.liveOrder.at(-1) : null;
      if (back != null && !this.live.has(back)) {
        v.glideTo(back, now);
        this.live.set(back, v);
      } else v.release(now);
    }
    this.dispatchEvent(new CustomEvent('key', { detail: { midi, down: false } }));
  }

  allNotesOff() {
    const now = this.engine.now;
    for (const v of this.live.values()) v.release(now);
    this.live.clear();
    this.liveOrder = [];
    this.monoVoice?.release(now);
    this.monoVoice = null;
  }

  // ---------- pattern playback ----------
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
    this.patternBus.gain.setTargetAtTime(0, now, 0.01);
    this.hushed = true;
    this.monoVoice = null;
    this.lastSeqMidi = null;
  }

  /** Notes grouped by their start step, for quick lookup while scheduling. */
  get index() {
    if (!this._index) {
      this._index = new Map();
      for (const n of this.s.notes) {
        if (!this._index.has(n.step)) this._index.set(n.step, []);
        this._index.get(n.step).push(n);
      }
    }
    return this._index;
  }

  _onBeat(beat) {
    if (!this.patternIn || !this.audible) return;
    if (beat.index < 0 && !this.playing) return;
    if (this.hushed) {
      this.patternBus.gain.cancelScheduledValues(this.engine.now);
      this.patternBus.gain.setValueAtTime(1, Math.max(this.engine.now, beat.time - 0.004));
      this.hushed = false;
    }
    const sp = this.spBar;
    const perBeat = sp / beat.sig.beats;
    const stepLen = beat.spb / perBeat;
    const bars = this.patternBars;
    for (let k = 0; k < perBeat; k++) {
      const g = beat.index * perBeat + k;
      const bar = Math.floor(g / sp);
      const i = g - bar * sp;
      const pb = this.s.perBar ? mod(bar, bars) : 0;
      const notes = this.index.get(pb * sp + i);
      if (notes) this._playNotes(this.engine.ctx, this.patternIn, notes, beat.time + k * stepLen, stepLen, this);
    }
  }

  /** Schedule notes starting at time t. `st` holds mono-glide state (live or offline render). */
  _playNotes(ctx, out, notes, t, stepLen, st) {
    const p = this.s.params;
    if (p.mode === 'mono') {
      const n = notes.reduce((a, b) => (b.off > a.off ? b : a)); // highest note wins in mono
      const midi = this.baseMidi + n.off;
      st.monoVoice?.release(t);
      st.monoVoice = startVoice(ctx, out, p, midi, t, 0.8, st.lastSeqMidi);
      st.monoVoice.release(t + n.len * stepLen * 0.98);
      st.lastSeqMidi = midi;
      return;
    }
    for (const n of notes.slice(0, MAX_POLY)) {
      startVoice(ctx, out, p, this.baseMidi + n.off, t, 0.7).release(t + n.len * stepLen * 0.95);
    }
  }

  /** Short preview when placing notes in the grid. */
  audition(offs) {
    if (!this.liveIn) return;
    const now = this.engine.now;
    for (const off of offs.slice(0, MAX_POLY)) startVoice(this.engine.ctx, this.liveIn, { ...this.s.params, mode: 'poly' }, this.baseMidi + off, now, 0.6).release(now + 0.25);
  }

  /** Render `bars` bars offline into exactly `length` frames (loops seamlessly). */
  async render({ bars, spb, length, sampleRate }) {
    const tail = sampleRate * 2;
    const off = new OfflineAudioContext(1, length + tail, sampleRate);
    const out = off.createGain();
    out.gain.value = this.s.volume;
    out.connect(off.destination);
    const sp = this.spBar;
    const stepLen = spb / (sp / this.transport.sig.beats);
    const pBars = this.patternBars;
    const st = { monoVoice: null, lastSeqMidi: null };
    for (let bar = 0; bar < bars; bar++) {
      for (let i = 0; i < sp; i++) {
        const notes = this.index.get((this.s.perBar ? bar % pBars : 0) * sp + i);
        if (notes) this._playNotes(off, out, notes, (bar * sp + i) * stepLen + 0.0005, stepLen, st);
      }
    }
    const rendered = (await off.startRendering()).getChannelData(0);
    const data = rendered.slice(0, length);
    for (let i = 0; i < tail; i++) data[i % length] += rendered[length + i];
    return data;
  }

  // ---------- song parts ----------
  snapshot() {
    return structuredClone(this.s);
  }

  /** Load a part's synth state (or blank notes that keep the current sound, key and scale). */
  loadState(state) {
    const base = defaults(stepsPerBar(this.transport));
    if (state) this.s = { ...base, ...structuredClone(state) };
    else this.s = { ...base, enabled: this.s.enabled, volume: this.s.volume, preset: this.s.preset, params: { ...this.s.params }, root: this.s.root, scale: this.s.scale, octave: this.s.octave };
    this.playing = false;
    this.hush();
    this.allNotesOff();
    this._index = null;
    this._applyVolume();
    this._changed();
  }

  /** Render with another part's state, without disturbing the live pattern. */
  renderWith(state, opts) {
    const saved = this.s;
    const savedBars = this.getBars;
    this.s = { ...defaults(stepsPerBar(this.transport)), ...state };
    this._index = null;
    this.getBars = () => opts.bars;
    try {
      return this.render(opts); // schedules synchronously, then awaits the offline render
    } finally {
      this.s = saved;
      this._index = null;
      this.getBars = savedBars;
    }
  }

  // ---------- lane picture: a mini piano roll ----------
  drawLane(g, w, h, bars, color) {
    const sp = this.spBar;
    const total = bars * sp;
    const cw = w / total;
    const rh = h / (RANGE + 1);
    const pBars = this.patternBars;
    g.fillStyle = color;
    for (let b = 0; b < bars; b++) {
      const src = this.s.perBar ? b % pBars : 0;
      for (const n of this.notesInBar(src)) {
        const x = (b * sp + (n.step % sp)) * cw;
        const y = h - (n.off + 1) * rh;
        g.globalAlpha = 0.9;
        g.fillRect(Math.round(x) + 0.5, Math.round(y), Math.max(2, Math.round(n.len * cw) - 1), Math.max(2, Math.round(rh)));
      }
    }
    g.globalAlpha = 1;
  }
}
