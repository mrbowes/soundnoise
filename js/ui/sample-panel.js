// Samples card: import a file or record from the mic, keep a small library, trim each sample
// on its waveform, set its root note and mode, then use it in the synth, on a drum pad,
// or chopped across all eight pads.

import { MAX_SECONDS, MAX_SAMPLES } from '../instruments/samples.js';
import { VOICES } from '../instruments/drum-kits.js';
import { NOTE_NAMES } from '../instruments/synth.js';

const noteName = (m) => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

export class SamplePanel {
  constructor(el, { library, onImport, onRecordStart, onRecordStop, onPreview, onUseInSynth, onAssignPad, onChop }) {
    Object.assign(this, { el, library, onImport, onRecordStart, onRecordStop, onPreview, onUseInSynth, onAssignPad, onChop });
    this.selected = null;
    this.recording = null;

    el.innerHTML = `
      <h2>Samples</h2>
      <p class="hint">Your own sounds, up to ${MAX_SECONDS} s each (${MAX_SAMPLES} max). Play them across the synth keys, put one on a drum pad, or chop one across all the pads. Saved in this browser only.</p>
      <div class="sp-actions">
        <label class="small sp-import">Import file<input type="file" accept="audio/*,.wav,.mp3,.m4a,.aif,.aiff,.ogg,.flac" hidden /></label>
        <button class="small sp-rec">● Record</button>
        <span class="sp-rectime"></span>
      </div>
      <ul class="sp-list"></ul>
      <div class="sp-edit" hidden>
        <canvas class="sp-wave"></canvas>
        <p class="hint sp-wavehint">Drag the white handles to trim. In loop mode, the shaded part repeats while a key is held.</p>
        <div class="ed-row"><label>Name</label><input type="text" class="sp-name" maxlength="32" /></div>
        <div class="ed-row"><label>Root note</label><div class="inline"><select class="sp-root"></select><span class="sp-detected muted"></span></div></div>
        <div class="ed-row"><label>Plays</label><div class="seg sp-mode"><button data-value="oneshot">Once</button><button data-value="loop">Loop while held</button></div></div>
        <div class="sp-uses">
          <button class="small sp-synth">Play it on the synth keys</button>
          <span class="sp-pad"><select class="sp-padsel"></select><button class="small sp-assign">Put on pad</button></span>
          <span class="sp-chop"><select class="sp-chopsel"><option value="hits">at each hit</option><option value="equal">into 8 equal slices</option></select><button class="small sp-chopbtn">Chop to pads</button></span>
        </div>
      </div>`;

    const q = (s) => el.querySelector(s);
    this.$ = {
      file: q('.sp-import input'), rec: q('.sp-rec'), recTime: q('.sp-rectime'), list: q('.sp-list'), edit: q('.sp-edit'), wave: q('.sp-wave'),
      name: q('.sp-name'), root: q('.sp-root'), detected: q('.sp-detected'), mode: q('.sp-mode'), padSel: q('.sp-padsel'), chopSel: q('.sp-chopsel'),
    };
    for (let m = 24; m <= 96; m++) this.$.root.add(new Option(noteName(m), m));
    for (const v of VOICES) this.$.padSel.add(new Option(v.label, v.id));

    this.$.file.onchange = async () => {
      const f = this.$.file.files[0];
      this.$.file.value = '';
      if (f) {
        const r = await this.onImport?.(f);
        if (r?.item) this.select(r.item.id);
      }
    };
    this.$.rec.onclick = () => (this.recording ? this._stopRec() : this._startRec());
    this.$.name.oninput = () => library.update(this.selected, { name: this.$.name.value.trim() || 'Sample' });
    this.$.root.onchange = () => library.update(this.selected, { root: Number(this.$.root.value) });
    this.$.mode.onclick = (e) => {
      const b = e.target.closest('button');
      if (b) library.update(this.selected, { mode: b.dataset.value });
    };
    q('.sp-synth').onclick = () => this.onUseInSynth?.(this.selected);
    q('.sp-assign').onclick = () => this.onAssignPad?.(this.selected, this.$.padSel.value);
    q('.sp-chopbtn').onclick = () => this.onChop?.(this.selected, this.$.chopSel.value);
    this._bindWave();
    new ResizeObserver(() => this._drawWave()).observe(this.$.wave);

    library.addEventListener('change', () => this.render());
  }

  select(id) {
    this.selected = id;
    this.render();
  }

  async _startRec() {
    const ok = await this.onRecordStart?.();
    if (!ok) return;
    const t0 = performance.now();
    this.recording = setInterval(() => {
      const s = (performance.now() - t0) / 1000;
      this.$.recTime.textContent = `${s.toFixed(1)} / ${MAX_SECONDS} s`;
      if (s >= MAX_SECONDS) this._stopRec();
    }, 100);
    this.$.rec.textContent = '■ Stop';
    this.$.rec.classList.add('on');
  }

  async _stopRec() {
    clearInterval(this.recording);
    this.recording = null;
    this.$.rec.textContent = '● Record';
    this.$.rec.classList.remove('on');
    this.$.recTime.textContent = '';
    const r = await this.onRecordStop?.();
    if (r?.item) this.select(r.item.id);
  }

  render() {
    const lib = this.library;
    if (this.selected && !lib.get(this.selected)) this.selected = null;
    const ul = this.$.list;
    ul.innerHTML = '';
    if (!lib.items.length) ul.innerHTML = '<li class="empty">No samples yet.</li>';
    for (const s of lib.items) {
      const li = document.createElement('li');
      li.className = s.id === this.selected ? 'selected' : '';
      const len = ((s.end - s.start) || 0).toFixed(1);
      li.innerHTML = `<button class="sp-play" title="Preview">▶</button><span class="sp-n"></span><span class="sp-len">${len}s · ${noteName(s.root)}</span><button class="sp-del" title="Delete">✕</button>`;
      li.querySelector('.sp-n').textContent = s.name;
      li.querySelector('.sp-play').onclick = (e) => {
        e.stopPropagation();
        this.onPreview?.(s.id);
      };
      li.querySelector('.sp-del').onclick = (e) => {
        e.stopPropagation();
        if (confirm(`Delete “${s.name}”? Pads and synth sounds using it go back to their built-in sounds.`)) lib.remove(s.id);
      };
      li.onclick = () => this.select(this.selected === s.id ? null : s.id);
      ul.append(li);
    }
    this.el.querySelector('.sp-import').classList.toggle('disabled', lib.items.length >= MAX_SAMPLES);
    const item = lib.get(this.selected);
    this.$.edit.hidden = !item;
    if (!item) return;
    if (document.activeElement !== this.$.name) this.$.name.value = item.name;
    this.$.root.value = item.root;
    this.$.detected.textContent = item.detected != null ? `detected ${noteName(item.detected)}` : 'no clear pitch';
    for (const b of this.$.mode.children) b.classList.toggle('active', b.dataset.value === item.mode);
    this._drawWave();
  }

  // ---------- waveform with trim / loop handles ----------
  _x(t, w, len) {
    return (t / len) * w;
  }

  _drawWave() {
    const item = this.library.get(this.selected);
    const c = this.$.wave;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (!item || !w) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const d = item.data;
    const len = d.length / item.sampleRate;
    const xs = this._x(item.start, w, len);
    const xe = this._x(item.end, w, len);
    if (item.mode === 'loop') {
      g.fillStyle = 'rgba(94,200,255,0.18)';
      g.fillRect(this._x(item.loopStart, w, len), 0, this._x(item.loopEnd - item.loopStart, w, len), h);
    }
    const mid = h / 2;
    for (let x = 0; x < w; x++) {
      const s0 = Math.floor((x / w) * d.length);
      const s1 = Math.max(s0 + 1, Math.floor(((x + 1) / w) * d.length));
      let lo = 0;
      let hi = 0;
      for (let i = s0; i < s1; i++) {
        if (d[i] < lo) lo = d[i];
        else if (d[i] > hi) hi = d[i];
      }
      g.fillStyle = x < xs || x > xe ? 'rgba(160,160,160,0.35)' : '#5ec8ff';
      g.fillRect(x, mid - hi * mid * 0.95, 1, Math.max(1, (hi - lo) * mid * 0.95));
    }
    const handle = (x, color, label) => {
      g.fillStyle = color;
      g.fillRect(Math.round(x) - 1, 0, 2, h);
      g.fillRect(Math.round(x) - 5, 0, 10, 8);
      if (label) {
        g.font = '9px ui-monospace, monospace';
        g.fillText(label, Math.round(x) + 4, h - 4);
      }
    };
    handle(xs, '#fff', '');
    handle(xe, '#fff', '');
    if (item.mode === 'loop') {
      handle(this._x(item.loopStart, w, len), '#5ec8ff', 'loop');
      handle(this._x(item.loopEnd, w, len), '#5ec8ff', '');
    }
  }

  _bindWave() {
    const c = this.$.wave;
    let drag = null;
    const keyAt = (x) => {
      const item = this.library.get(this.selected);
      const w = c.clientWidth;
      const len = item.data.length / item.sampleRate;
      const keys = ['start', 'end', ...(item.mode === 'loop' ? ['loopStart', 'loopEnd'] : [])];
      let best = null;
      let bd = 14;
      for (const k of keys) {
        const d = Math.abs(this._x(item[k], w, len) - x);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
      return best;
    };
    c.addEventListener('pointerdown', (e) => {
      if (!this.selected) return;
      const r = c.getBoundingClientRect();
      const k = keyAt(e.clientX - r.left);
      if (!k) return;
      drag = { k, id: e.pointerId };
      c.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const item = this.library.get(this.selected);
      const r = c.getBoundingClientRect();
      const len = item.data.length / item.sampleRate;
      const t = Math.max(0, Math.min(len, ((e.clientX - r.left) / r.width) * len));
      this.library.update(this.selected, { [drag.k]: t });
    });
    const end = (e) => {
      if (drag && e.pointerId === drag.id) drag = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }
}
