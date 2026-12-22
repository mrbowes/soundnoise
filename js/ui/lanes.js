// Layer lanes: a compact multitrack view of the loop under the pedal.
// One row per layer (waveform on a bar/beat grid) plus a shared playhead.
//
// Tap a lane to select it (opens the layer editor). Drag a waveform sideways to
// move that layer in time; it wraps around the loop and snaps to 16ths unless
// snapping is off.

const COLORS = ['#f2c14e', '#4ecdc4', '#a78bfa', '#f472b6', '#3ddc84', '#ff9f1c', '#6aa9ff', '#e879f9'];
let colorIdx = 0;

/** Length of a 16th note (in x/8 meters the beat is an 8th, so a 16th is half a beat). */
export function sixteenth(transport) {
  return transport.spb * (transport.sigName.endsWith('/8') ? 0.5 : 0.25);
}

/** "+2/16 · +250 ms" or "+37 ms"; offsets past half the loop read as negative. */
export function formatOffset(offset, L, transport) {
  const o = offset > L / 2 ? offset - L : offset;
  if (Math.abs(o) < 0.0005) return '0';
  const n = o / sixteenth(transport);
  const sign = o > 0 ? '+' : '−';
  const ms = `${sign}${Math.round(Math.abs(o) * 1000)} ms`;
  if (Math.abs(n - Math.round(n)) < 0.01) return `${sign}${Math.abs(Math.round(n))}/16 · ${ms}`;
  return ms;
}

export class Lanes {
  constructor(root, { looper, transport, settings, instruments = [], onSelect }) {
    this.root = root;
    this.looper = looper;
    this.transport = transport;
    this.settings = settings;
    this.instruments = instruments; // [{ id, label, color, obj }] — obj: DrumMachine / Synth
    this.instRows = new Map();
    this.onSelect = onSelect;
    this.selected = null;
    this.rows = new Map(); // layer.id -> row
    this.inner = root.querySelector('.lanes-inner');
    this.playhead = root.querySelector('.playhead');
    new ResizeObserver(() => {
      this.rows.forEach((r) => (r.peaksKey = null));
      this.instRows.forEach((r) => (r.drawnKey = null));
    }).observe(this.inner);
  }

  /** Rebuild rows to match the looper's layers (call on structural changes). */
  sync() {
    const layers = this.looper.layers;
    const ids = new Set(layers.map((l) => l.id));
    for (const [id, row] of this.rows) {
      if (!ids.has(id)) {
        row.el.remove();
        this.rows.delete(id);
      }
    }
    if (this.selected && typeof this.selected === 'object' && !ids.has(this.selected.id)) this.select(null);
    for (const layer of layers) {
      layer.color ||= COLORS[colorIdx++ % COLORS.length];
      const row = this.rows.get(layer.id) || this._createRow(layer);
      const recording = this.looper.overdub?.layer === layer;
      row.el.classList.toggle('muted', this.looper.effectiveGain(layer) === 0);
      row.el.classList.toggle('recording', recording);
      row.el.classList.toggle('pending', layer.pending && !recording);
      row.el.classList.toggle('selected', this.selected === layer);
      row.name.textContent = layer.name.replace('Overdub', 'Dub');
      row.badges.textContent = (layer.solo ? 'S' : '') + (layer.reversed ? '⇆' : '');
      row.mute.classList.toggle('on', layer.muted);
      row.peaksKey = null; // grid may have changed (bars / time signature)
      this.inner.insertBefore(row.el, this.playhead); // keeps order; playhead stays last
    }
    this._syncInstruments();
    this.root.hidden = layers.length === 0 && this.instRows.size === 0;
  }

  /** Instrument lanes (drums, synth): always first, shown while the instrument is on. */
  _syncInstruments() {
    let before = this.inner.firstChild;
    for (const inst of this.instruments) {
      const d = inst.obj;
      let row = this.instRows.get(inst.id);
      if (!d.enabled) {
        if (row) {
          row.el.remove();
          this.instRows.delete(inst.id);
          if (this.selected === inst.id) this.select(null);
        }
        continue;
      }
      if (!row) {
        const el = document.createElement('div');
        el.className = `lane inst-lane ${inst.id}-lane`;
        el.style.setProperty('--c', inst.color);
        el.innerHTML =
          `<div class="lane-head"><span class="lane-dot"></span><span class="lane-name">${inst.label}</span><span class="lane-badges"></span><button class="lane-mute" title="Mute">M</button></div>` +
          '<div class="lane-wave"><canvas></canvas></div>';
        row = { el, inst, canvas: el.querySelector('canvas'), mute: el.querySelector('.lane-mute'), badges: el.querySelector('.lane-badges'), drawnKey: null };
        row.mute.addEventListener('click', (e) => {
          e.stopPropagation();
          d.set('muted', !d.s.muted);
        });
        el.addEventListener('click', () => this.select(this.selected === inst.id ? null : inst.id));
        this.instRows.set(inst.id, row);
      }
      row.el.classList.toggle('muted', d.s.muted);
      row.el.classList.toggle('selected', this.selected === inst.id);
      row.mute.classList.toggle('on', d.s.muted);
      row.badges.textContent = !this.looper.hasLoop && d.playing ? '▶' : '';
      row.drawnKey = null;
      if (row.el !== before) this.inner.insertBefore(row.el, before);
      before = row.el.nextSibling;
    }
  }

  /** Select a layer, an instrument id ('drums' / 'synth'), or null. */
  select(layer) {
    if (layer && typeof layer === 'object' && layer.pending) return; // can't edit a layer that's still recording
    this.selected = layer;
    for (const r of this.rows.values()) r.el.classList.toggle('selected', r.layer === layer);
    for (const [id, r] of this.instRows) r.el.classList.toggle('selected', layer === id);
    this.onSelect?.(layer);
  }

  _createRow(layer) {
    const el = document.createElement('div');
    el.className = 'lane';
    el.style.setProperty('--c', layer.color);
    el.innerHTML =
      '<div class="lane-head"><span class="lane-dot"></span><span class="lane-name"></span><span class="lane-badges"></span><button class="lane-mute" title="Mute">M</button></div>' +
      '<div class="lane-wave"><canvas></canvas><span class="lane-offset"></span></div>';
    const row = {
      el,
      layer,
      name: el.querySelector('.lane-name'),
      badges: el.querySelector('.lane-badges'),
      mute: el.querySelector('.lane-mute'),
      canvas: el.querySelector('canvas'),
      offsetLabel: el.querySelector('.lane-offset'),
      peaksKey: null,
      drawnKey: null,
      previewOffset: null,
    };
    row.mute.addEventListener('click', (e) => {
      e.stopPropagation();
      this.looper.setLayerMuted(layer, !layer.muted);
    });
    el.querySelector('.lane-head').addEventListener('click', () => this.select(this.selected === layer ? null : layer));
    this._bindDrag(row);
    this.rows.set(layer.id, row);
    return row;
  }

  _bindDrag(row) {
    const wave = row.el.querySelector('.lane-wave');
    let drag = null;
    wave.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || row.layer.pending) return;
      drag = { x: e.clientX, start: row.layer.offset, moved: false, id: e.pointerId, lastApply: 0, applied: null, target: null };
    });
    wave.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved) {
        if (Math.abs(dx) < 5) return;
        drag.moved = true;
        wave.setPointerCapture(e.pointerId);
        if (this.selected !== row.layer) this.select(row.layer);
        row.el.classList.add('dragging');
      }
      const L = this.looper.L;
      let t = drag.start + (dx / wave.clientWidth) * L;
      if (this.settings.get('edit.snap') === '16') {
        const g = sixteenth(this.transport);
        t = Math.round(t / g) * g;
      }
      drag.target = t;
      row.previewOffset = ((t % L) + L) % L; // the picture follows every frame
      // Audio follows too, but without restarting playback on every pixel.
      const now = performance.now();
      if (t !== drag.applied && now - drag.lastApply > 90) {
        drag.applied = t;
        drag.lastApply = now;
        this.looper.setLayerOffset(row.layer, t);
      }
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.moved) {
        if (drag.target != null && drag.target !== drag.applied) this.looper.setLayerOffset(row.layer, drag.target);
        row.el.classList.remove('dragging');
      } else if (e.type === 'pointerup') {
        this.select(this.selected === row.layer ? null : row.layer);
      }
      row.previewOffset = null;
      drag = null;
    };
    wave.addEventListener('pointerup', end);
    wave.addEventListener('pointercancel', end);
  }

  /** Per animation frame. `pos` = loop position 0..1, or null to hide the playhead. */
  draw(pos) {
    for (const row of this.rows.values()) this._render(row);
    for (const r of this.instRows.values()) this._renderInst(r);
    this.playhead.hidden = pos == null;
    if (pos != null) this.inner.style.setProperty('--p', pos);
  }

  _renderInst(row) {
    const { canvas } = row;
    const obj = row.inst.obj;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const bars = this.looper.hasLoop ? this.looper.bars : obj.patternBars;
    const key = `${w}|${h}|${obj.version}|${bars}|${this.transport.sigName}`;
    if (row.drawnKey === key) return;
    row.drawnKey = key;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const beats = this.transport.sig.beats;
    const total = bars * beats;
    for (let i = 1; i < total; i++) {
      g.fillStyle = i % beats === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
      g.fillRect(Math.round((i / total) * w), 0, 1, h);
    }
    obj.drawLane(g, w, h, bars, row.inst.color);
  }

  _peaks(row, w) {
    const { layer } = row;
    const key = `${w}|${layer.reversed}`;
    if (row.peaksKey === key && row.peaksData === layer.data) return;
    row.peaksKey = key;
    row.peaksData = layer.data;
    row.drawnKey = null;
    const lo = new Float32Array(w);
    const hi = new Float32Array(w);
    const data = layer.data;
    if (data && data.length) {
      const n = data.length;
      for (let x = 0; x < w; x++) {
        const s0 = Math.floor((x * n) / w);
        const s1 = Math.max(s0 + 1, Math.floor(((x + 1) * n) / w));
        let a = 0;
        let b = 0;
        for (let i = s0; i < s1; i++) {
          const v = data[i];
          if (v < a) a = v;
          else if (v > b) b = v;
        }
        const col = layer.reversed ? w - 1 - x : x; // reversed layers draw mirrored
        lo[col] = a;
        hi[col] = b;
      }
    }
    row.lo = lo;
    row.hi = hi;
  }

  _render(row) {
    const { canvas, layer } = row;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    this._peaks(row, w);
    const L = this.looper.L || 1;
    const offset = row.previewOffset ?? layer.offset ?? 0;
    const shift = Math.round((offset / L) * w) % w;
    const key = `${row.peaksKey}|${shift}|${this.looper.bars}|${this.transport.sigName}`;
    if (row.drawnKey === key) return;
    row.drawnKey = key;

    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    // Bar / beat grid
    const beats = this.transport.sig.beats;
    const total = (this.looper.bars || 1) * beats;
    for (let i = 1; i < total; i++) {
      const x = Math.round((i / total) * w);
      g.fillStyle = i % beats === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
      g.fillRect(x, 0, 1, h);
    }

    // Waveform, shifted by the layer's offset (wrapping around the loop)
    const mid = h / 2;
    const scale = (h / 2) * 0.92;
    g.fillStyle = layer.color;
    for (let x = 0; x < w; x++) {
      const src = (((x - shift) % w) + w) % w;
      const top = mid - Math.min(1, row.hi[src]) * scale;
      const bot = mid - Math.max(-1, row.lo[src]) * scale;
      g.fillRect(x, top, 1, Math.max(1, bot - top));
    }
    // Marker where the layer's own start now sits
    if (shift) {
      g.globalAlpha = 0.7;
      g.fillRect(shift, 0, 2, h);
      g.globalAlpha = 1;
    }
    row.offsetLabel.textContent = offset ? formatOffset(offset, this.looper.L, this.transport) : '';
  }
}
