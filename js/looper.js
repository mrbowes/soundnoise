// The looper: one loop track with stacked overdub layers.
//
// States:  empty → armed → recording → playing ⇄ overdubbing
//                                         ↓ ↑
//                                       stopped
//
// Timing model
// ------------
// S  = audio time of loop position 0 (the loop's "beat one")
// L  = loop length in seconds (exactly LF frames)
// A sound the player makes in time with what they hear at audio time t arrives at the
// capture worklet at t + latency. So a captured frame f belongs to loop position
// (f - latency·sr - S·sr) mod LF. Every take keeps its raw chunks and is rendered
// into a loop-length buffer with that mapping.
//
// Layers are played by looping AudioBufferSourceNodes started at sample-accurate
// times. While a layer is still being captured, its source is swapped for an
// updated buffer every half loop (old.stop(T) / new.start(T) → seamless).

import { mod } from './util.js';

let nextId = 1;
const newUid = () => 'L' + Math.random().toString(36).slice(2, 10);

const defaultEdits = () => ({ volume: 1, muted: false, solo: false, pan: 0, offset: 0, reversed: false });

export class Looper extends EventTarget {
  constructor({ engine, transport, capture, settings }) {
    super();
    this.engine = engine;
    this.transport = transport;
    this.capture = capture;
    this.settings = settings;
    this.state = 'empty';
    this.layers = [];
    this.redoStack = [];
    this.S = 0;
    this.L = 0;
    this.LF = 0;
    this.bars = 0;
    this.take = null; // base recording in progress
    this.overdub = null; // overdub in progress
    this.events = [];
    this.latency = 0.02;
    this.lastHold = null; // 'undo' | 'redo' (pedal hold toggles)
    this.songTempoLocked = false; // set by the app when the current song's tempo is fixed
  }

  // ---------- helpers ----------
  get ctx() {
    return this.engine.ctx;
  }
  get now() {
    return this.engine.now;
  }
  get sr() {
    return this.engine.sampleRate;
  }
  get hasLoop() {
    return this.LF > 0;
  }
  get isPlaying() {
    return this.state === 'playing' || this.state === 'overdubbing';
  }

  _emit(type = 'change', detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    this._emit();
  }
  _at(time, fn, { lead = 0, tag = null } = {}) {
    this.events.push({ time, fn, lead, tag });
  }
  _cancel(tag) {
    this.events = this.events.filter((e) => e.tag !== tag);
  }

  tick(now) {
    if (this.events.length) {
      const due = this.events.filter((e) => now >= e.time - e.lead);
      if (due.length) {
        this.events = this.events.filter((e) => !due.includes(e));
        due.sort((a, b) => a.time - b.time).forEach((e) => e.fn());
      }
    }
    const od = this.overdub;
    if (od && now - od.lastRefresh >= Math.max(this.L / 2, 0.4)) {
      od.lastRefresh = now;
      this._rebuild(od.layer, od.start, now);
      this._startSource(od.layer, now + 0.05);
    }
  }

  // ---------- pedal-style entry point ----------
  tap() {
    switch (this.state) {
      case 'empty':
        return this.startRecording();
      case 'armed':
        return this.cancelRecording();
      case 'recording':
        return this.closeLoop();
      case 'playing':
        return this.startOverdub();
      case 'overdubbing':
        return this.endOverdub();
      case 'stopped':
        return this.play();
    }
  }

  // ---------- base recording ----------
  startRecording() {
    if (this.state !== 'empty') return;
    const now = this.now;
    const t = this.transport;
    if (this.settings.get('mode') === 'free') {
      this._beginBase(now, null);
      return;
    }
    let S;
    const c = this.settings.get('countIn');
    if (t.running && c === 0) {
      // No count-in wanted: start on the next downbeat, or the one that just passed if you were a touch late.
      const b = (now - t.T0) / t.barLen;
      const lastBarT = t.T0 + Math.floor(b) * t.barLen;
      S = now - lastBarT < 0.15 ? lastBarT : t.T0 + Math.ceil(b) * t.barLen;
    } else {
      // Count-in always restarts from the tap, even if the metronome was already running.
      // Start after any click already scheduled, so the old beat never doubles up with the count.
      const first = Math.max(now + 0.12, t.running ? t.lastScheduled + 0.1 : 0);
      S = first + c * t.barLen;
      t.start(S, -c * t.sig.beats);
    }
    const bars = this.settings.get('bars');
    this._beginBase(S, S + bars * t.barLen, bars);
  }

  _beginBase(S, E, bars = null) {
    // Latency is fixed per take: the mic and the live drum pads have very different delays.
    const take = { session: this.capture.begin(S + this.latency), S, E, bars, latency: this.latency };
    this.take = take;
    this.S = S;
    if (S > this.now) {
      this._setState('armed');
      this._at(S, () => this.state === 'armed' && this._setState('recording'), { tag: take });
    } else {
      this._setState('recording');
    }
    if (E != null) this._at(E, () => this._closeBase(E, bars), { lead: 0.15, tag: take });
  }

  cancelRecording() {
    const take = this.take;
    if (!take) return;
    this._cancel(take);
    this.capture.end(take.session);
    this.take = null;
    this._setState('empty');
  }

  /** Second tap while recording: close the loop. */
  closeLoop({ fromStop = false } = {}) {
    const take = this.take;
    if (!take || this.state !== 'recording') return;
    const now = this.now;
    const t = this.transport;
    if (this.settings.get('mode') === 'free' && this.songTempoLocked) {
      // The song's tempo is fixed: close on the nearest bar line at that tempo instead.
      const bars = Math.max(1, Math.round((now - take.S) / t.barLen));
      if (now - take.S < 0.25) return this.cancelRecording();
      this._closeBase(take.S + bars * t.barLen, bars);
    } else if (this.settings.get('mode') === 'free') {
      // Exact length as tapped; tempo adjusts so the loop is a whole number of bars.
      const L = now - take.S;
      if (L < 0.25) return this.cancelRecording();
      const bars = Math.max(1, Math.round(L / t.barLen));
      this._closeBase(now, bars);
    } else {
      // Bar mode: close on the nearest bar line (at least one bar).
      const bars = Math.max(1, Math.round((now - take.S) / t.barLen));
      const E = take.S + bars * t.barLen;
      if (take.E != null && E >= take.E) {
        if (fromStop) this._closeBase(take.E, take.bars);
        return; // otherwise the scheduled auto-close handles it
      }
      this._closeBase(E, bars);
    }
  }

  _closeBase(E, bars) {
    const take = this.take;
    if (!take) return;
    this._cancel(take);
    this.take = null;
    const t = this.transport;
    this.S = take.S;
    this.LF = Math.max(1, Math.round((E - take.S) * this.sr));
    this.L = this.LF / this.sr;
    this.bars = bars;
    // Lock the clock to the loop so metronome (and a future sequencer) stay sample-locked.
    t.lock(this.L / (bars * t.sig.beats));
    t.anchor(this.S);

    const layer = this._newLayer('Base');
    layer.session = take.session;
    layer.latency = take.latency;
    layer.window = [take.S, E];
    this._rebuild(layer, take.S, E);
    this.layers.push(layer);
    this.redoStack = [];
    this._startSource(layer, Math.max(E, this.now + 0.03));

    const toPlaying = () => (this.state === 'recording' || this.state === 'armed') && this._setState('playing');
    if (E <= this.now + 0.01) toPlaying();
    else this._at(E, toPlaying);
    this._at(E + take.latency + 0.12, () => this._finalize(layer));
    this._emit('layers');
  }

  // ---------- overdub ----------
  startOverdub() {
    if (this.state !== 'playing') return;
    const now = this.now;
    const layer = this._newLayer(`Overdub ${this.layers.length}`);
    layer.latency = this.latency;
    layer.session = this.capture.begin(now + layer.latency);
    layer.window = [now, Infinity];
    layer.pending = true;
    layer.data = new Float32Array(this.LF);
    this.layers.push(layer);
    this.overdub = { layer, start: now, lastRefresh: now };
    this._setState('overdubbing');
    this._emit('layers');
  }

  endOverdub({ discard = false } = {}) {
    const od = this.overdub;
    if (!od) return;
    this.overdub = null;
    const now = this.now;
    const layer = od.layer;
    if (discard || now - od.start < 0.35) {
      this._discardLayer(layer);
    } else {
      layer.window = [od.start, now];
      this.redoStack = [];
      this.lastHold = null;
      this._at(now + layer.latency + 0.12, () => this._finalize(layer));
    }
    if (this.state === 'overdubbing') this._setState('playing');
    this._emit('layers');
  }

  cancelOverdub() {
    this.endOverdub({ discard: true });
  }

  // ---------- transport ----------
  play() {
    if (this.state !== 'stopped' || !this.hasLoop) return;
    const S = this.now + 0.08;
    this.S = S;
    this.transport.start(S, 0);
    this.engine.loopBus.gain.cancelScheduledValues(this.now);
    this.engine.loopBus.gain.setValueAtTime(1, this.now);
    for (const layer of this.layers) this._startSource(layer, S);
    this._setState('playing');
  }

  stop() {
    switch (this.state) {
      case 'armed':
        this.cancelRecording();
        return;
      case 'recording':
        this.closeLoop({ fromStop: true });
        if (this.take) this.cancelRecording(); // nothing usable recorded
        break;
      case 'overdubbing':
        this.endOverdub();
        break;
      case 'playing':
        break;
      default:
        return;
    }
    if (!this.hasLoop) return;
    const now = this.now;
    const g = this.engine.loopBus.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(0, now, 0.006);
    for (const layer of this.layers) {
      try {
        layer.source?.stop(now + 0.04);
      } catch {}
      layer.source = null;
    }
    g.setValueAtTime(1, now + 0.05);
    this.transport.stop();
    this._setState('stopped');
  }

  clear() {
    for (const e of this.events) if (e.tag) this.capture.end(e.tag.session);
    this.events = [];
    if (this.take) this.capture.end(this.take.session);
    this.take = null;
    this.overdub = null;
    for (const layer of [...this.layers, ...this.redoStack]) {
      try {
        layer.source?.stop();
      } catch {}
      this.capture.end(layer.session);
      layer.gain.disconnect();
    }
    this.layers = [];
    this.redoStack = [];
    this.LF = 0;
    this.L = 0;
    this.bars = 0;
    this.lastHold = null;
    this.transport.unlock();
    this.transport.stop();
    this._setState('empty');
    this._emit('layers');
    this._emit('saved-state-changed');
  }

  // ---------- undo / redo ----------
  undo() {
    if (this.overdub) {
      this.cancelOverdub();
      return true;
    }
    if (this.layers.length <= 1) return false; // the base layer is removed with Clear
    const layer = this.layers.pop();
    try {
      layer.source?.stop();
    } catch {}
    layer.source = null;
    layer.restoreAt = this.layers.length;
    this.redoStack.push(layer);
    this._applyGains();
    this._emit('layers');
    this._emit('saved-state-changed');
    return true;
  }

  redo() {
    const layer = this.redoStack.pop();
    if (!layer) return false;
    // Put it back where it was (a deleted dub returns to its old row).
    this.layers.splice(Math.min(layer.restoreAt ?? this.layers.length, this.layers.length), 0, layer);
    this._applyGains();
    if (this.isPlaying) this._startSource(layer, this.now + 0.03);
    this._emit('layers');
    this._emit('saved-state-changed');
    return true;
  }

  /** Delete any layer (not only the last). Undoable: Redo brings it back to the same row. */
  deleteLayer(layer) {
    const i = this.layers.indexOf(layer);
    if (i < 0 || layer.pending) return false;
    if (this.layers.length <= 1) return false; // the only layer is removed with Clear
    try {
      layer.source?.stop();
    } catch {}
    layer.source = null;
    this.layers.splice(i, 1);
    layer.restoreAt = i;
    this.redoStack.push(layer);
    this._applyGains();
    this._emit('layers');
    this._emit('saved-state-changed');
    return true;
  }

  /** Pedal hold: undo the last overdub; hold again to bring it back. */
  undoRedoToggle() {
    if (this.lastHold === 'undo' && this.redoStack.length) {
      this.redo();
      this.lastHold = 'redo';
    } else if (this.undo()) {
      this.lastHold = 'undo';
    } else if (this.redo()) {
      this.lastHold = 'redo';
    }
  }

  // ---------- layers ----------
  _newLayer(name) {
    const gain = this.ctx.createGain();
    const panner = this.ctx.createStereoPanner();
    gain.connect(panner).connect(this.engine.loopBus);
    return {
      id: nextId++,
      uid: newUid(), // lasting id (saved), so song blocks can switch this layer off
      name,
      gain,
      panner,
      source: null,
      buffer: null,
      data: null, // the original recording, never modified by edits
      session: null,
      window: null,
      pending: true,
      // Non-destructive edits, applied at playback and export:
      ...defaultEdits(),
    };
  }

  // ---------- layer edits (non-destructive) ----------
  _edited(layer, structural = false) {
    this._emit('layer-edit', layer);
    if (structural) this._emit('layers');
    this._emit('saved-state-changed');
  }
  setLayerVolume(layer, v) {
    layer.volume = v;
    this._applyGains();
    this._edited(layer);
  }
  setLayerMuted(layer, muted) {
    layer.muted = muted;
    this._applyGains();
    this._edited(layer, true);
  }
  setLayerSolo(layer, solo) {
    layer.solo = solo;
    this._applyGains();
    this._edited(layer, true);
  }
  setLayerPan(layer, pan) {
    layer.pan = Math.max(-1, Math.min(1, pan));
    layer.panner.pan.setTargetAtTime(layer.pan, this.now, 0.01);
    this._edited(layer);
  }
  /** Move a layer in time. Wraps around the loop. */
  setLayerOffset(layer, seconds) {
    layer.offset = this.L ? mod(seconds, this.L) : 0;
    if (layer.offset > this.L - 1e-6) layer.offset = 0;
    this._restartIfPlaying(layer);
    this._edited(layer);
  }
  setLayerReversed(layer, reversed) {
    layer.reversed = reversed;
    this._updateBuffer(layer);
    this._restartIfPlaying(layer);
    this._edited(layer, true);
  }
  resetLayerEdits(layer) {
    const wasReversed = layer.reversed;
    Object.assign(layer, defaultEdits());
    layer.panner.pan.setTargetAtTime(0, this.now, 0.01);
    this._applyGains();
    if (wasReversed) this._updateBuffer(layer);
    this._restartIfPlaying(layer);
    this._edited(layer, true);
  }
  get anySolo() {
    return this.layers.some((l) => l.solo);
  }
  /** Gain actually heard for a layer (volume, mute and solo combined). */
  effectiveGain(layer) {
    if (layer.muted) return 0;
    if (this.anySolo && !layer.solo) return 0;
    return layer.volume;
  }
  _applyGains() {
    for (const l of [...this.layers, ...this.redoStack]) l.gain.gain.setTargetAtTime(this.effectiveGain(l), this.now, 0.01);
  }
  _restartIfPlaying(layer) {
    if (this.isPlaying && this.layers.includes(layer) && layer.buffer) this._startSource(layer, this.now + 0.03);
  }
  _updateBuffer(layer) {
    if (!layer.data) return;
    layer.buffer = this._makeBuffer(layer.reversed ? layer.data.slice().reverse() : layer.data);
  }

  _discardLayer(layer) {
    layer.discarded = true;
    try {
      layer.source?.stop();
    } catch {}
    this.capture.end(layer.session);
    layer.gain.disconnect();
    this.layers = this.layers.filter((l) => l !== layer);
  }

  _renderInto(data, chunks, from, to, latency = this.latency) {
    const sr = this.sr;
    const latF = latency * sr;
    const SF = this.S * sr;
    const LF = this.LF;
    const fromF = from * sr;
    const toF = to * sr;
    for (const c of chunks) {
      const base = c.frame - latF; // performance-time frame of this chunk's first sample
      const n = c.data.length;
      if (base + n <= fromF || base >= toF) continue;
      const i0 = Math.max(0, Math.ceil(fromF - base));
      const i1 = Math.min(n, Math.ceil(toF - base));
      let pos = mod(Math.round(base + i0 - SF), LF);
      const d = c.data;
      for (let i = i0; i < i1; i++) {
        data[pos] += d[i];
        if (++pos === LF) pos = 0;
      }
    }
  }

  _rebuild(layer, from, to) {
    const data = new Float32Array(this.LF);
    this._renderInto(data, layer.session ? layer.session.chunks : [], from, to, layer.latency ?? this.latency);
    layer.data = data;
    this._updateBuffer(layer);
  }

  _makeBuffer(data) {
    const buf = this.ctx.createBuffer(1, this.LF, this.sr);
    buf.copyToChannel(data, 0);
    return buf;
  }

  _finalize(layer) {
    if (layer.discarded) return;
    this._rebuild(layer, layer.window[0], layer.window[1]);
    this.capture.end(layer.session);
    layer.session = null;
    layer.pending = false;
    if (this.isPlaying && this.layers.includes(layer)) this._startSource(layer, this.now + 0.05);
    this._emit('layers');
    this._emit('saved-state-changed');
  }

  _startSource(layer, when) {
    if (!layer.buffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = layer.buffer;
    src.loop = true;
    src.connect(layer.gain);
    src.start(when, mod(when - this.S - (layer.offset || 0), this.L));
    if (layer.source) {
      try {
        layer.source.stop(when);
      } catch {}
    }
    layer.source = src;
  }

  // ---------- rendered layers (bounced instruments) ----------
  /** Add already-rendered loop audio (exactly LF frames) as a new layer. */
  addRenderedLayer(name, data) {
    if (!this.hasLoop || data.length !== this.LF) return null;
    const layer = this._newLayer(name);
    layer.data = data;
    layer.pending = false;
    this._updateBuffer(layer);
    this.layers.push(layer);
    this.redoStack = [];
    this._applyGains();
    if (this.isPlaying) this._startSource(layer, this.now + 0.03);
    this._emit('layers');
    this._emit('saved-state-changed');
    return layer;
  }

  /** Start a brand-new loop from rendered audio (e.g. a drum pattern) instead of a recording. */
  createLoopFromData(name, data, bars) {
    if (this.state !== 'empty') return null;
    const t = this.transport;
    this.LF = data.length;
    this.L = this.LF / this.sr;
    this.bars = bars;
    t.lock(this.L / (bars * t.sig.beats));
    t.stop();
    const layer = this._newLayer(name);
    layer.data = data;
    layer.pending = false;
    this._updateBuffer(layer);
    this.layers.push(layer);
    this._applyGains();
    this._setState('stopped');
    this._emit('layers');
    this._emit('saved-state-changed');
    return layer;
  }

  // ---------- position / persistence ----------
  /** Loop position 0..1 at audio time t (what the listener hears, when t accounts for output latency). */
  positionAt(t) {
    return this.hasLoop ? mod(t - this.S, this.L) / this.L : 0;
  }

  serialize() {
    if (!this.hasLoop) return null;
    return {
      version: 1,
      sampleRate: this.sr,
      frames: this.LF,
      bars: this.bars,
      sig: this.transport.sigName,
      spb: this.transport.spb,
      layers: this.layers
        .filter((l) => !l.pending && l.data)
        .map((l) => ({
          uid: l.uid,
          name: l.name,
          volume: l.volume,
          muted: l.muted,
          solo: l.solo,
          pan: l.pan,
          reversed: l.reversed,
          offsetFrac: this.L ? l.offset / this.L : 0, // survives sample-rate changes
          data: l.data,
        })),
    };
  }

  async restore(saved) {
    if (!saved || !saved.layers?.length || this.state !== 'empty') return false;
    const sr = this.sr;
    const ratio = sr / saved.sampleRate;
    this.LF = Math.round(saved.frames * ratio);
    this.L = this.LF / sr;
    this.bars = saved.bars;
    this.transport.setSignature(saved.sig);
    this.transport.lock(saved.spb);
    for (const s of saved.layers) {
      let data = s.data;
      if (saved.sampleRate !== sr) data = await resample(data, saved.sampleRate, sr, this.LF);
      if (data.length !== this.LF) {
        const fixed = new Float32Array(this.LF);
        fixed.set(data.subarray(0, this.LF));
        data = fixed;
      }
      const layer = this._newLayer(s.name);
      if (s.uid) layer.uid = s.uid;
      layer.data = data;
      layer.volume = s.volume ?? 1;
      layer.muted = !!s.muted;
      layer.solo = !!s.solo;
      layer.pan = s.pan || 0;
      layer.reversed = !!s.reversed;
      layer.offset = (s.offsetFrac || 0) * this.L;
      layer.panner.pan.value = layer.pan;
      layer.pending = false;
      this._updateBuffer(layer);
      this.layers.push(layer);
    }
    this._applyGains();
    this._setState('stopped');
    this._emit('layers');
    return true;
  }
}

async function resample(data, fromRate, toRate, length) {
  const off = new OfflineAudioContext(1, length, toRate);
  const buf = off.createBuffer(1, data.length, fromRate);
  buf.copyToChannel(data, 0);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  const out = await off.startRendering();
  return out.getChannelData(0).slice();
}
