// Sample library: up to 12 short clips (≤10 s, mono), imported from files or recorded
// from the mic. Each sample keeps its original audio plus non-destructive settings:
// trim (start/end), root note, one-shot vs loop-while-held, and the loop region.
//
// Also: pitch detection (to suggest a root note) and hit detection (for chopping).

import * as storage from '../storage.js';

export const MAX_SECONDS = 10;
export const MAX_SAMPLES = 12;

let nextId = Date.now();

export class SampleLibrary extends EventTarget {
  constructor({ engine, persist }) {
    super();
    this.engine = engine;
    this.persist = persist;
    this.items = [];
    this.buffers = new WeakMap(); // ctx -> Map(id -> AudioBuffer)
  }

  async load() {
    if (!this.persist) return;
    const all = await storage.loadSamples();
    this.items = (all || []).sort((a, b) => a.created - b.created);
    this._changed();
  }

  get(id) {
    return this.items.find((s) => s.id === id) || null;
  }

  _changed(item) {
    this.dispatchEvent(new CustomEvent('change', { detail: item }));
  }

  _save(item) {
    if (this.persist) storage.saveSample(item).catch((e) => console.warn('sample save failed', e));
  }

  /** Decode an audio file (WAV, MP3, M4A, AIFF… whatever the browser can read). */
  async importFile(file) {
    if (this.items.length >= MAX_SAMPLES) throw new Error(`The library holds ${MAX_SAMPLES} samples. Delete one first.`);
    const bytes = await file.arrayBuffer();
    let decoded;
    try {
      decoded = await this.engine.ctx.decodeAudioData(bytes);
    } catch {
      throw new Error(`Couldn't read “${file.name}”. Try a WAV, MP3 or M4A file.`);
    }
    const mono = toMono(decoded);
    return this._add(mono, decoded.sampleRate, file.name.replace(/\.[^.]+$/, '') || 'Sample');
  }

  addRecording(data, sampleRate) {
    if (this.items.length >= MAX_SAMPLES) throw new Error(`The library holds ${MAX_SAMPLES} samples. Delete one first.`);
    const n = this.items.filter((s) => s.name.startsWith('Recording')).length + 1;
    return this._add(data, sampleRate, `Recording ${n}`);
  }

  _add(data, sampleRate, name) {
    const maxLen = Math.round(MAX_SECONDS * sampleRate);
    const truncated = data.length > maxLen;
    if (truncated) data = data.slice(0, maxLen);
    // Normalise so every sample arrives at a similar level.
    let peak = 0;
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
    if (peak < 1e-4) throw new Error('That sample is silent.');
    const k = 0.9 / peak;
    data = data.map((x) => x * k);
    const { start, end } = autoTrim(data, sampleRate);
    const root = detectPitch(data, sampleRate, start);
    const dur = end - start;
    const item = {
      id: `s${nextId++}`,
      name,
      created: Date.now(),
      sampleRate,
      data,
      start,
      end,
      root: root?.midi ?? 60,
      detected: root ? root.midi : null,
      mode: dur > 1.2 ? 'loop' : 'oneshot',
      loopStart: start + dur * 0.3,
      loopEnd: start + dur * 0.8,
    };
    this.items.push(item);
    this._save(item);
    this._changed(item);
    return { item, truncated };
  }

  update(id, patch) {
    const item = this.get(id);
    if (!item) return;
    Object.assign(item, patch);
    const len = item.data.length / item.sampleRate;
    item.start = Math.max(0, Math.min(item.start, len - 0.01));
    item.end = Math.max(item.start + 0.01, Math.min(item.end, len));
    item.loopStart = Math.max(item.start, Math.min(item.loopStart, item.end - 0.01));
    item.loopEnd = Math.max(item.loopStart + 0.01, Math.min(item.loopEnd, item.end));
    clearTimeout(item._t);
    item._t = setTimeout(() => this._save(stripPrivate(item)), 300);
    this._changed(item);
  }

  remove(id) {
    this.items = this.items.filter((s) => s.id !== id);
    if (this.persist) storage.deleteSample(id);
    this._changed();
  }

  /** The sample as an AudioBuffer for this context (live or offline), plus its settings. */
  resolve(ctx, id) {
    const item = this.get(id);
    if (!item) return null;
    let map = this.buffers.get(ctx);
    if (!map) this.buffers.set(ctx, (map = new Map()));
    let buf = map.get(id);
    if (!buf || buf._src !== item.data) {
      buf = ctx.createBuffer(1, item.data.length, item.sampleRate);
      buf.copyToChannel(item.data, 0);
      buf._src = item.data;
      map.set(id, buf);
    }
    return { buffer: buf, item };
  }

  /** Slice points for chopping: 8 equal pieces, or at the strongest hits. */
  slices(id, how, n = 8) {
    const item = this.get(id);
    if (!item) return [];
    let cuts;
    if (how === 'hits') cuts = detectOnsets(item.data, item.sampleRate, item.start, item.end, n);
    else cuts = [...Array(n).keys()].map((k) => item.start + ((item.end - item.start) * k) / n);
    return cuts.map((s, k) => ({ start: s, end: cuts[k + 1] ?? item.end }));
  }
}

function stripPrivate(item) {
  const { _t, ...rest } = item;
  return rest;
}

function toMono(buf) {
  const n = buf.length;
  const out = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += d[i] / buf.numberOfChannels;
  }
  return out;
}

/** Skip silence at the start and end (threshold relative to the peak). */
export function autoTrim(data, sr) {
  const thr = 0.02;
  let a = 0;
  while (a < data.length && Math.abs(data[a]) < thr) a++;
  let b = data.length - 1;
  while (b > a && Math.abs(data[b]) < thr * 0.5) b--;
  const pad = Math.round(0.004 * sr);
  return { start: Math.max(0, a - pad) / sr, end: Math.min(data.length, b + pad * 4) / sr };
}

/** YIN pitch estimate shortly after the start; returns { midi, freq, confidence } or null. */
export function detectPitch(data, sr, startSec = 0) {
  const W = 2048;
  const maxLag = Math.floor(sr / 50);
  const minLag = Math.floor(sr / 1500);
  const s0 = Math.floor((startSec + 0.04) * sr);
  if (s0 + W + maxLag >= data.length) return null;
  const d = new Float32Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let i = 0; i < W; i++) {
      const diff = data[s0 + i] - data[s0 + i + tau];
      sum += diff * diff;
    }
    d[tau] = sum;
  }
  // cumulative mean normalised difference
  let run = 0;
  const cmnd = new Float32Array(maxLag + 1);
  cmnd[0] = 1;
  for (let tau = 1; tau <= maxLag; tau++) {
    run += d[tau];
    cmnd[tau] = (d[tau] * tau) / (run || 1);
  }
  let tau = -1;
  for (let t = minLag; t <= maxLag; t++) {
    if (cmnd[t] < 0.15) {
      while (t + 1 <= maxLag && cmnd[t + 1] < cmnd[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return null;
  // parabolic interpolation
  const a = cmnd[tau - 1] ?? cmnd[tau];
  const b = cmnd[tau];
  const c = cmnd[tau + 1] ?? cmnd[tau];
  const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
  const freq = sr / (tau + (Number.isFinite(shift) ? shift : 0));
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  if (midi < 24 || midi > 100) return null;
  return { midi, freq, confidence: 1 - b };
}

/** Times (s) of the n strongest hits between start and end, always including start. */
export function detectOnsets(data, sr, start, end, n) {
  const hop = 256;
  const i0 = Math.floor(start * sr);
  const i1 = Math.floor(end * sr);
  const frames = Math.floor((i1 - i0) / hop);
  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = 0; i < hop; i++) {
      const x = data[i0 + f * hop + i];
      e += x * x;
    }
    energy[f] = Math.log(e / hop + 1e-7);
  }
  const flux = new Float32Array(frames);
  for (let f = 1; f < frames; f++) flux[f] = Math.max(0, energy[f] - Math.max(energy[f - 1], energy[f - 2] ?? -99));
  const minGap = Math.round((0.06 * sr) / hop);
  const peaks = [];
  for (let f = 2; f < frames - 1; f++) if (flux[f] > 0.5 && flux[f] >= flux[f - 1] && flux[f] >= flux[f + 1]) peaks.push({ f, v: flux[f] });
  peaks.sort((a, b) => b.v - a.v);
  const chosen = [0];
  for (const p of peaks) {
    if (chosen.length >= n) break;
    if (chosen.every((c) => Math.abs(c - p.f) >= minGap)) chosen.push(p.f);
  }
  chosen.sort((a, b) => a - b);
  // Not enough distinct hits: fill the gaps with equal divisions.
  const times = chosen.map((f) => start + (f * hop) / sr);
  while (times.length < n) {
    let gi = 0;
    let gl = 0;
    for (let k = 0; k < times.length; k++) {
      const l = (times[k + 1] ?? end) - times[k];
      if (l > gl) {
        gl = l;
        gi = k;
      }
    }
    times.splice(gi + 1, 0, times[gi] + gl / 2);
  }
  return times;
}
