// Songs, parts and arrangements.
//
// A song has one tempo + time signature, an ordered list of parts, and an arrangement:
// a list of blocks { id, partId, repeats, off: [layer uids / 'drums' / 'synth'] }.
// A part is a captured loop: its recorded layers (session audio), its drum and synth
// patterns, and its length in bars. Blocks reference parts, so editing a part updates
// every place it is used in the song. A block with rest: true is silence (repeats = bars),
// created when a block is pasted past the end of the song.

import * as storage from '../storage.js';

export const PART_COLORS = ['#f2c14e', '#4ecdc4', '#a78bfa', '#f472b6', '#3ddc84', '#ff9f1c', '#6aa9ff', '#e879f9', '#ff7a45', '#9be15d'];
export const MAX_REPEATS = 64;
/** Stand-in "part" for silence blocks: one empty bar, repeated as many times as the gap is long. */
export const REST = { id: 'rest', name: 'Silence', color: '#7d828a', bars: 1, session: null, drums: null, synth: null, version: 1 };
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export class SongStore extends EventTarget {
  constructor({ persist }) {
    super();
    this.persist = persist;
    this.songs = [];
    this.song = null;
    this.parts = []; // parts of the current song, in song.partOrder order
    this._timers = new Map();
  }

  _changed(what = 'song') {
    this.dispatchEvent(new CustomEvent('change', { detail: what }));
  }

  _later(key, fn, ms = 500) {
    clearTimeout(this._timers.get(key));
    this._timers.set(
      key,
      setTimeout(() => {
        this._timers.delete(key);
        fn();
      }, ms),
    );
  }

  /** Write everything still waiting to be saved (before switching parts or songs). */
  async flush() {
    const pending = [...this._timers.entries()];
    for (const [key] of pending) clearTimeout(this._timers.get(key));
    this._timers.clear();
    if (!this.persist) return;
    await Promise.all(
      pending.map(([key]) => {
        if (key === 'song' && this.song) return storage.saveSong(this.song);
        if (key.startsWith('part:')) {
          const p = this.part(key.slice(5));
          return p ? storage.savePart(meta(p)) : null;
        }
        if (key.startsWith('audio:')) {
          const p = this.part(key.slice(6));
          return p ? storage.savePartAudio(p.id, p.session) : null;
        }
        return null;
      }),
    );
  }

  _saveSong() {
    if (this.persist && this.song) this._later('song', () => storage.saveSong(this.song));
  }

  async load() {
    if (this.persist) this.songs = (await storage.loadSongs()).sort((a, b) => a.created - b.created);
  }

  // ---------- songs ----------
  async createSong(name, { firstPart = {} } = {}) {
    const song = { id: uid('song'), name, created: Date.now(), bpm: null, sig: null, partOrder: [], arrangement: [], currentPartId: null };
    this.songs.push(song);
    await this._openSong(song);
    const part = this.createPart({ name: 'Part 1', ...firstPart });
    song.currentPartId = part.id;
    if (this.persist) await storage.saveSong(song);
    this._changed('songs');
    return song;
  }

  async selectSong(id) {
    await this.flush();
    const song = this.songs.find((s) => s.id === id);
    if (song) await this._openSong(song);
    this._changed('songs');
    return song;
  }

  async _openSong(song) {
    this.song = song;
    this.parts = [];
    if (!this.persist) return;
    const parts = await storage.loadParts(song.id);
    for (const p of parts) p.session = (await storage.loadPartAudio(p.id)) || null;
    const order = song.partOrder;
    this.parts = parts.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }

  renameSong(name) {
    this.song.name = name;
    this._saveSong();
    this._changed('songs');
  }

  async deleteSong(id) {
    const song = this.songs.find((s) => s.id === id);
    if (!song) return;
    if (this.persist) {
      const parts = await storage.loadParts(id);
      await Promise.all(parts.map((p) => Promise.all([storage.deletePart(p.id), storage.deletePartAudio(p.id)])));
      await storage.deleteSong(id);
    }
    this.songs = this.songs.filter((s) => s !== song);
    this._changed('songs');
  }

  /** True once any part of this song has recorded audio: tempo and time signature are then fixed. */
  get tempoLocked() {
    return !!(this.song && this.song.bpm != null && this.parts.some((p) => p.session));
  }

  setSongTempo(bpm, sig) {
    this.song.bpm = bpm;
    this.song.sig = sig;
    this._saveSong();
  }

  // ---------- parts ----------
  part(id) {
    return this.parts.find((p) => p.id === id) || null;
  }

  get currentPart() {
    return this.part(this.song?.currentPartId);
  }

  createPart({ name, session = null, drums = null, synth = null, bars = 4 } = {}) {
    const used = new Set(this.parts.map((p) => p.color));
    const color = PART_COLORS.find((c) => !used.has(c)) || PART_COLORS[this.parts.length % PART_COLORS.length];
    const part = { id: uid('part'), songId: this.song.id, name: name || `Part ${this.parts.length + 1}`, color, created: Date.now(), bars, drums, synth, session, version: 1 };
    this.parts.push(part);
    this.song.partOrder = this.parts.map((p) => p.id);
    if (this.persist) {
      storage.savePart(meta(part));
      if (session) storage.savePartAudio(part.id, session);
    }
    this._saveSong();
    this._changed('parts');
    return part;
  }

  setCurrentPart(id) {
    this.song.currentPartId = id;
    this._saveSong();
    this._changed('parts');
  }

  /** Save the loop station's state into a part. `audio` is only rewritten when it changed. */
  updatePart(id, { session, drums, synth, bars }, { audio = false } = {}) {
    const p = this.part(id);
    if (!p) return;
    if (drums !== undefined) p.drums = drums;
    if (synth !== undefined) p.synth = synth;
    if (bars !== undefined) p.bars = bars;
    if (audio) {
      p.session = session || null;
      if (this.persist) this._later(`audio:${id}`, () => storage.savePartAudio(id, p.session), 600);
    }
    p.version++;
    if (this.persist) this._later(`part:${id}`, () => storage.savePart(meta(p)), 400);
    this._changed('part-data');
  }

  renamePart(id, name) {
    const p = this.part(id);
    if (!p) return;
    p.name = name;
    if (this.persist) storage.savePart(meta(p));
    this._changed('parts');
  }

  /** A free name for a copy: "Verse" → "Verse 2", "Part 3" → "Part 4". */
  copyName(name) {
    const m = name.match(/^(.*?)\s*(\d+)$/);
    const base = m ? m[1] : name;
    let n = m ? Number(m[2]) + 1 : 2;
    const title = () => (base ? `${base} ${n}` : String(n));
    while (this.parts.some((p) => p.name === title())) n++;
    return title();
  }

  duplicatePart(id, name) {
    const p = this.part(id);
    if (!p) return null;
    const copy = this.createPart({
      name: name || this.copyName(p.name),
      session: p.session ? structuredClone(p.session) : null,
      drums: p.drums ? structuredClone(p.drums) : null,
      synth: p.synth ? structuredClone(p.synth) : null,
      bars: p.bars,
    });
    // Layer ids must be unique per part, so song blocks can tell them apart.
    if (copy.session) for (const l of copy.session.layers) l.uid = 'L' + Math.random().toString(36).slice(2, 10);
    return copy;
  }

  deletePart(id) {
    this.parts = this.parts.filter((p) => p.id !== id);
    this.song.partOrder = this.parts.map((p) => p.id);
    this.song.arrangement = this.song.arrangement.filter((b) => b.partId !== id);
    if (this.persist) {
      storage.deletePart(id);
      storage.deletePartAudio(id);
    }
    this._arranged(); // tidies silence left at the end
    this._changed('parts');
  }

  /** Part length in bars (its recorded loop's bars, or the bars it was set to). */
  partBars(p) {
    return p.session ? p.session.bars : p.bars || 4;
  }

  // ---------- arrangement ----------
  addBlock(partId, at = this.song.arrangement.length) {
    const block = { id: uid('blk'), partId, repeats: 1, off: [] };
    this.song.arrangement.splice(at, 0, block);
    this._saveSong();
    this._changed('arrangement');
    return block;
  }

  updateBlock(id, patch) {
    const b = this.song.arrangement.find((x) => x.id === id);
    if (!b) return;
    Object.assign(b, patch);
    this._saveSong();
    this._changed('arrangement');
  }

  toggleInBlock(id, key) {
    const b = this.song.arrangement.find((x) => x.id === id);
    if (!b) return;
    b.off = b.off.includes(key) ? b.off.filter((k) => k !== key) : [...b.off, key];
    this._saveSong();
    this._changed('arrangement');
  }

  moveBlock(from, to) {
    const arr = this.song.arrangement;
    if (from === to || from < 0 || from >= arr.length) return;
    const [b] = arr.splice(from, 1);
    arr.splice(Math.max(0, Math.min(arr.length, to)), 0, b);
    this._arranged();
  }

  duplicateBlock(id) {
    const arr = this.song.arrangement;
    const i = arr.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const copy = { ...structuredClone(arr[i]), id: uid('blk') };
    this._insert(i + 1, copy);
    this._arranged();
    return copy;
  }

  removeBlock(id) {
    this.song.arrangement = this.song.arrangement.filter((x) => x.id !== id);
    this._arranged();
  }

  _blockBars(b) {
    return b.rest ? 1 : this.partBars(this.part(b.partId));
  }

  /** Insert a block; if silence follows, the block fills it instead of pushing the song later. */
  _insert(i, block) {
    this._takeSilence(i, this._blockBars(block) * block.repeats);
    this.song.arrangement.splice(i, 0, block);
  }

  /** Use up to `bars` of the silence block at index i, if there is one there. */
  _takeSilence(i, bars) {
    const r = this.song.arrangement[i];
    if (!r?.rest) return;
    r.repeats -= bars;
    if (r.repeats <= 0) this.song.arrangement.splice(i, 1);
  }

  /** Join neighbouring silences, drop silence at the very end, then save. */
  _arranged() {
    const out = [];
    for (const b of this.song.arrangement) {
      if (b.rest && out.at(-1)?.rest) out.at(-1).repeats += b.repeats;
      else out.push(b);
    }
    while (out.at(-1)?.rest) out.pop();
    this.song.arrangement = out;
    this._saveSong();
    this._changed('arrangement');
  }

  /**
   * Paste a copied block so it starts at `bar`. Past the end, silence fills the gap. Inside
   * silence, it replaces that much of it. Inside another block, it goes to the nearest edge
   * between that block's repeats (splitting it if needed). Returns { block, bar } or null.
   */
  pasteBlock(source, bar) {
    if (!this.part(source.partId)) return null;
    const arr = this.song.arrangement;
    const block = { ...structuredClone(source), id: uid('blk') };
    const layout = this.layout();
    const total = layout.reduce((n, it) => n + it.totalBars, 0);
    const it = layout.find((x) => bar >= x.startBar && bar < x.startBar + x.totalBars);
    if (!it) {
      if (bar > total) arr.push({ id: uid('blk'), partId: null, rest: true, repeats: bar - total, off: [] });
      arr.push(block);
    } else {
      const i = arr.indexOf(it.block);
      const k = Math.round((bar - it.startBar) / it.bars); // whole repeats that stay in front
      if (k === 0) this._insert(i, block);
      else if (k === it.block.repeats) this._insert(i + 1, block);
      else {
        const tail = { ...structuredClone(it.block), id: uid('blk'), repeats: it.block.repeats - k };
        it.block.repeats = k;
        arr.splice(i + 1, 0, tail);
        this._insert(i + 1, block);
      }
    }
    this._arranged();
    return { block, bar: this.layout().find((x) => x.block === block).startBar };
  }

  /**
   * Set a block's repeats. Silence touching the stretched side ('left' | 'right') absorbs the
   * change, so the rest of the song stays put; otherwise later blocks move along.
   */
  resizeBlock(id, repeats, side = 'right') {
    const arr = this.song.arrangement;
    const i = arr.findIndex((x) => x.id === id);
    if (i < 0) return;
    const b = arr[i];
    repeats = Math.max(1, Math.min(MAX_REPEATS, repeats));
    if (repeats === b.repeats) return;
    if (!b.rest) this._takeSilence(side === 'left' ? i - 1 : i + 1, (repeats - b.repeats) * this._blockBars(b));
    b.repeats = repeats;
    this._arranged();
  }

  /** Blocks with their start bar and length, for the timeline and the renderer. */
  layout() {
    let bar = 0;
    return this.song.arrangement
      .map((b) => {
        const part = b.rest ? REST : this.part(b.partId);
        if (!part) return null;
        const bars = this.partBars(part);
        const item = { block: b, part, startBar: bar, bars, totalBars: bars * b.repeats };
        bar += item.totalBars;
        return item;
      })
      .filter(Boolean);
  }
}

/** Part record without the (large) audio, which lives in its own store. */
function meta(p) {
  const { session, ...rest } = p;
  return { ...rest, hasAudio: !!session };
}
