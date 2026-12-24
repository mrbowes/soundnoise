// Synth editor: preset, key & scale, sound controls, a scale-locked note grid
// (tap = note or chord; drag right = longer; tap a note = delete), and an on-screen keyboard.

import { SYNTH_PRESETS, WAVES } from '../instruments/synth-engine.js';
import { NOTE_NAMES, SCALES } from '../instruments/synth.js';
import { clamp, mod } from '../util.js';

const cutoffToSlider = (hz) => Math.log(hz / 80) / Math.log(15000 / 80);
const sliderToCutoff = (v) => Math.round(80 * Math.pow(15000 / 80, v));

export class SynthEditor {
  constructor(el, { synth, looper, transport, onClose, onBounce, onRemove, onPlayToggle, ensureAudio }) {
    Object.assign(this, { el, synth, looper, transport, onClose, onBounce, onRemove, onPlayToggle, ensureAudio });
    this.viewBar = 0;
    this.tool = 'note';
    this.len = 2;
    this.open_ = false;
    this.gridKey = null;
    this.playStep = -1;

    el.innerHTML = `
      <div class="ed-head">
        <span class="lane-dot" style="background:var(--synth)"></span><b>Synth</b>
        <span class="ed-hint">Tap to add · drag right for longer notes · tap a note to delete</span>
        <button class="ed-close" title="Close">✕</button>
      </div>
      <div class="dm-top">
        <label class="dm-field">Sound <select class="sy-preset"><option value="">Custom</option></select></label>
        <button class="small sy-play" title="Play the pattern">▶ Play</button>
        <span class="dm-field">Octave <button class="small sy-oct" data-d="-1">−</button><b class="sy-octval"></b><button class="small sy-oct" data-d="1">+</button></span>
      </div>
      <div class="dm-top">
        <label class="dm-field">Key <select class="sy-root"></select></label>
        <label class="dm-field">Scale <select class="sy-scale"></select></label>
      </div>
      <details class="sy-sound">
        <summary>Sound controls</summary>
        <div class="ed-row"><label>Voices</label><div class="seg sy-mode"><button data-value="poly">Chords (poly)</button><button data-value="mono">Lead (mono)</button></div></div>
        <div class="ed-row"><label>Wave</label><div class="seg sy-wave"></div></div>
        <div class="ed-row"><label>Cutoff</label><input type="range" class="sy-p" data-p="cutoff" min="0" max="1" step="0.001" /><span class="ed-val" data-v="cutoff"></span></div>
        <div class="ed-row"><label>Resonance</label><input type="range" class="sy-p" data-p="res" min="0.3" max="15" step="0.1" /><span class="ed-val" data-v="res"></span></div>
        <div class="ed-row"><label>Attack</label><input type="range" class="sy-p" data-p="attack" min="0.001" max="1.5" step="0.001" /><span class="ed-val" data-v="attack"></span></div>
        <div class="ed-row"><label>Release</label><input type="range" class="sy-p" data-p="release" min="0.02" max="2" step="0.01" /><span class="ed-val" data-v="release"></span></div>
        <div class="ed-row sy-glide-row"><label>Glide</label><input type="range" class="sy-p" data-p="glide" min="0" max="0.4" step="0.005" /><span class="ed-val" data-v="glide"></span></div>
        <div class="ed-row"><label>Volume</label><input type="range" class="sy-vol" min="0" max="1.5" step="0.01" /><span class="ed-val sy-volval"></span></div>
      </details>
      <div class="ed-row">
        <label>Place</label>
        <div class="seg sy-tool"><button data-value="note">Note</button><button data-value="triad">Chord</button><button data-value="seventh" title="Chord with a 7th">7th</button></div>
      </div>
      <div class="ed-row">
        <label>Length</label>
        <div class="seg sy-len"><button data-value="1">1/16</button><button data-value="2">1/8</button><button data-value="4">1/4</button><button data-value="8">1/2</button><button data-value="16">Bar</button></div>
      </div>
      <div class="ed-row">
        <label>Pattern</label>
        <div class="seg sy-plen"><button data-value="1" title="One bar, repeated">1 bar</button><button data-value="per" title="A different pattern for each bar">Each bar</button></div>
      </div>
      <div class="dm-pager sy-pager" hidden>
        <button class="small sy-prev">◀</button><span class="dm-barlabel sy-barlabel"></span><button class="small sy-next">▶</button>
        <button class="small dm-copy sy-copy">Copy to all bars</button>
      </div>
      <div class="sy-grid"></div>
      <div class="sy-keys" aria-label="Keyboard"></div>
      <div class="ed-toggles">
        <button class="small sy-bounce">Bounce to layer</button>
        <button class="small sy-clear">Clear notes</button>
        <button class="small sy-remove">Remove synth</button>
      </div>
      <p class="hint dm-note sy-note"></p>`;

    const q = (s) => el.querySelector(s);
    this.$ = {
      preset: q('.sy-preset'), play: q('.sy-play'), octVal: q('.sy-octval'), root: q('.sy-root'), scale: q('.sy-scale'),
      mode: q('.sy-mode'), wave: q('.sy-wave'), vol: q('.sy-vol'), volVal: q('.sy-volval'), tool: q('.sy-tool'), len: q('.sy-len'),
      plen: q('.sy-plen'), pager: q('.sy-pager'), barLabel: q('.sy-barlabel'), grid: q('.sy-grid'), keys: q('.sy-keys'),
      bounce: q('.sy-bounce'), note: q('.sy-note'), glideRow: q('.sy-glide-row'),
    };
    for (const [k, v] of Object.entries(SYNTH_PRESETS)) if (!v.hidden) this.$.preset.add(new Option(v.name, k));
    this.$.samplesGroup = document.createElement('optgroup');
    this.$.samplesGroup.label = 'Your samples';
    NOTE_NAMES.forEach((n, i) => this.$.root.add(new Option(n, i)));
    for (const [k, v] of Object.entries(SCALES)) this.$.scale.add(new Option(v.name, k));
    for (const [k, v] of Object.entries(WAVES)) {
      const b = document.createElement('button');
      b.dataset.value = k;
      b.textContent = v;
      this.$.wave.append(b);
    }

    q('.ed-close').onclick = () => this.onClose?.();
    this.$.preset.onchange = () => this.$.preset.value && synth.applyPreset(this.$.preset.value);
    this.$.play.onclick = () => this.onPlayToggle?.();
    el.querySelectorAll('.sy-oct').forEach((b) => (b.onclick = () => synth.set('octave', clamp(synth.s.octave + Number(b.dataset.d), -2, 2))));
    this.$.root.onchange = () => synth.set('root', Number(this.$.root.value));
    this.$.scale.onchange = () => synth.set('scale', this.$.scale.value);
    const seg = (node, fn) =>
      node.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (b) fn(b.dataset.value);
      });
    seg(this.$.mode, (v) => synth.setParam('mode', v));
    seg(this.$.wave, (v) => synth.setParam('wave', v));
    seg(this.$.tool, (v) => {
      this.tool = v;
      this.render();
    });
    seg(this.$.len, (v) => {
      this.len = Number(v);
      this.render();
    });
    seg(this.$.plen, (v) => {
      synth.set('perBar', v === 'per');
      this.viewBar = 0;
    });
    el.querySelectorAll('.sy-p').forEach((inp) => {
      inp.oninput = () => {
        const k = inp.dataset.p;
        synth.setParam(k, k === 'cutoff' ? sliderToCutoff(Number(inp.value)) : Number(inp.value));
      };
    });
    this.$.vol.oninput = () => synth.set('volume', Number(this.$.vol.value));
    q('.sy-prev').onclick = () => this._page(-1);
    q('.sy-next').onclick = () => this._page(1);
    q('.sy-copy').onclick = () => synth.copyBarToAll(this.viewBar);
    this.$.bounce.onclick = () => this.onBounce?.();
    q('.sy-clear').onclick = () => synth.clear();
    q('.sy-remove').onclick = () => this.onRemove?.();
    this._bindGrid();

    synth.addEventListener('change', () => this.open_ && this.render());
    synth.addEventListener('key', (e) => this._lightKey(e.detail.midi, e.detail.down));
  }

  /** Refresh the "Your samples" entries in the Sound menu. */
  setSamples(items) {
    const g = this.$.samplesGroup;
    g.innerHTML = '';
    for (const it of items) g.append(new Option(`Sample: ${it.name}`, `sample:${it.id}`));
    if (items.length && !g.parentNode) this.$.preset.append(g);
    if (!items.length) g.remove();
    if (this.open_) this.render();
  }

  open(on) {
    this.open_ = on;
    this.el.hidden = !on;
    if (on) this.render();
  }

  _page(d) {
    const n = this.synth.patternBars;
    this.viewBar = (this.viewBar + d + n) % n;
    this.render();
  }

  render() {
    const sy = this.synth;
    const p = sy.s.params;
    const $ = this.$;
    $.preset.value = [...$.preset.options].some((o) => o.value === sy.s.preset) ? sy.s.preset : '';
    $.octVal.textContent = sy.s.octave > 0 ? `+${sy.s.octave}` : String(sy.s.octave);
    $.root.value = sy.s.root;
    $.scale.value = sy.s.scale;
    const act = (node, v) => [...node.children].forEach((b) => b.classList.toggle('active', b.dataset.value === String(v)));
    act($.mode, p.mode);
    act($.wave, p.wave);
    act($.tool, this.tool);
    act($.len, this.len);
    act($.plen, sy.s.perBar ? 'per' : '1');
    this.el.querySelectorAll('.sy-p').forEach((inp) => {
      const k = inp.dataset.p;
      if (document.activeElement !== inp) inp.value = k === 'cutoff' ? cutoffToSlider(p[k]) : p[k];
      const v = this.el.querySelector(`[data-v="${k}"]`);
      v.textContent = k === 'cutoff' ? (p[k] >= 1000 ? `${(p[k] / 1000).toFixed(1)}k` : p[k]) : k === 'res' ? p[k].toFixed(1) : `${Math.round(p[k] * 1000)}ms`;
    });
    $.glideRow.hidden = p.mode !== 'mono';
    if (document.activeElement !== $.vol) $.vol.value = sy.s.volume;
    $.volVal.textContent = `${Math.round(sy.s.volume * 100)}%`;
    // Chords need a 7-note scale
    for (const b of $.tool.children) b.disabled = b.dataset.value !== 'note' && !sy.chordsAllowed;
    if (!sy.chordsAllowed && this.tool !== 'note') this.tool = 'note';
    const n = sy.patternBars;
    if (this.viewBar >= n) this.viewBar = 0;
    $.pager.hidden = !sy.s.perBar || n < 2;
    $.barLabel.textContent = `Bar ${this.viewBar + 1} / ${n}`;
    const hasLoop = this.looper.hasLoop;
    $.play.hidden = hasLoop;
    $.play.textContent = sy.playing ? '■ Stop' : '▶ Play';
    $.play.classList.toggle('on', sy.playing);
    $.bounce.textContent = hasLoop ? 'Bounce to layer' : 'Start a loop from this part';
    $.note.textContent =
      (sy.chordsAllowed ? '' : 'Chords need a 7-note scale (Major, Minor, Dorian, Mixolydian); you can still stack notes by hand. ') +
      (p.mode === 'mono' ? 'Lead (mono) plays one note at a time, the highest, and slides between notes. ' : '') +
      (hasLoop ? 'Bounce turns the part into an audio layer (and mutes the pattern).' : 'Press Play to hear it with the drums and metronome.');
    this._renderGrid();
    this._renderKeys();
  }

  // ---------- note grid ----------
  _renderGrid() {
    const sy = this.synth;
    const sp = sy.spBar;
    const rows = sy.rows.slice().reverse(); // high notes at the top
    const perBeat = sp / this.transport.sig.beats;
    const key = `${sp}|${rows.join(',')}|${sy.s.root}|${sy.s.octave}`;
    const g = this.$.grid;
    if (this.gridKey !== key) {
      this.gridKey = key;
      g.innerHTML = '';
      g.style.setProperty('--steps', sp);
      for (const off of rows) {
        const label = document.createElement('div');
        label.className = 'sy-label' + (off % 12 === 0 ? ' root' : '');
        label.textContent = sy.noteName(off);
        g.append(label);
        for (let i = 0; i < sp; i++) {
          const c = document.createElement('div');
          c.className = 'sy-cell' + (off % 12 === 0 ? ' root' : '');
          c.dataset.off = off;
          c.dataset.i = i;
          c.dataset.shade = Math.floor(i / perBeat) % 2;
          g.append(c);
        }
      }
    }
    const covered = new Map();
    for (const n of sy.notesInBar(this.viewBar)) {
      const i0 = n.step % sp;
      for (let k = 0; k < n.len; k++) covered.set(`${n.off}:${i0 + k}`, k === 0 ? (n.len === 1 ? 'one' : 'start') : k === n.len - 1 ? 'end' : 'mid');
    }
    for (const c of g.querySelectorAll('.sy-cell')) {
      const v = covered.get(`${c.dataset.off}:${c.dataset.i}`);
      c.className = c.className.replace(/ (on|one|start|mid|end)\b/g, '');
      if (v) c.classList.add('on', v);
    }
  }

  _cellAt(x, y) {
    const el = document.elementFromPoint(x, y);
    return el && el.classList.contains('sy-cell') ? el : null;
  }

  _bindGrid() {
    const g = this.$.grid;
    let drag = null;
    g.addEventListener('pointerdown', async (e) => {
      const c = e.target.closest('.sy-cell');
      if (!c || e.button !== 0) return;
      e.preventDefault();
      await this.ensureAudio?.();
      const sy = this.synth;
      const off = Number(c.dataset.off);
      const i = Number(c.dataset.i);
      const existing = sy.noteAt(this.viewBar, i, off);
      if (existing) {
        sy.removeNote(existing);
        return;
      }
      const offs = sy.chordOffsets(off, this.tool);
      const added = sy.addNotes(this.viewBar, i, offs, this.len);
      if (!added.length) return;
      sy.audition(added.map((n) => n.off));
      drag = { added, i, row: c, id: e.pointerId, len: this.len };
      g.setPointerCapture(e.pointerId);
    });
    g.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      // Column under the pointer, measured on the row where the drag started
      const r = drag.row.getBoundingClientRect();
      const col = drag.i + Math.floor((e.clientX - r.left) / r.width);
      const len = Math.max(1, col - drag.i + 1);
      if (len !== drag.len) {
        drag.len = len;
        this.synth.setLength(drag.added, len);
      }
    });
    const end = (e) => {
      if (drag && e.pointerId === drag.id) drag = null;
    };
    g.addEventListener('pointerup', end);
    g.addEventListener('pointercancel', end);
  }

  setPlayhead(bar, step) {
    const s = this.open_ && bar === this.viewBar ? step : -1;
    if (s === this.playStep) return;
    this.playStep = s;
    this.$.grid.querySelectorAll('.sy-cell.now').forEach((c) => c.classList.remove('now'));
    if (s >= 0) this.$.grid.querySelectorAll(`.sy-cell[data-i="${s}"]`).forEach((c) => c.classList.add('now'));
  }

  // ---------- on-screen keyboard (two octaves from C) ----------
  _renderKeys() {
    const sy = this.synth;
    const startMidi = 48 + sy.s.octave * 12; // C3 (shifted by Octave)
    const key = `${startMidi}|${sy.s.root}|${sy.s.scale}`;
    if (this.keysKey === key) return;
    this.keysKey = key;
    const box = this.$.keys;
    box.innerHTML = '';
    const scale = sy.scaleNotes;
    let white = 0;
    for (let m = startMidi; m <= startMidi + 24; m++) {
      const pc = mod(m, 12);
      const black = [1, 3, 6, 8, 10].includes(pc);
      const k = document.createElement('button');
      k.className = 'sy-key ' + (black ? 'black' : 'white');
      k.dataset.midi = m;
      if (scale.includes(mod(pc - sy.s.root, 12))) k.classList.add('inscale');
      if (pc === sy.s.root) k.classList.add('root');
      if (black) k.style.left = `calc(${white} * var(--kw) - var(--bw) / 2)`;
      else {
        k.style.left = `calc(${white} * var(--kw))`;
        white++;
      }
      if (pc === 0) k.textContent = `C${Math.floor(m / 12) - 1}`;
      k.addEventListener('pointerdown', async (e) => {
        e.preventDefault();
        k.setPointerCapture(e.pointerId);
        await this.ensureAudio?.();
        sy.noteOn(m, 0.8);
      });
      const up = () => sy.live.has(m) && sy.noteOff(m);
      k.addEventListener('pointerup', up);
      k.addEventListener('pointercancel', up);
      box.append(k);
    }
    box.style.setProperty('--whites', white);
  }

  _lightKey(midi, down) {
    this.$.keys.querySelector(`.sy-key[data-midi="${midi}"]`)?.classList.toggle('down', down);
  }
}
