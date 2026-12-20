// Layer lanes: a compact multitrack view of the loop under the pedal.
// One row per layer (waveform on a bar/beat grid) plus a shared playhead.
// Built so each lane can later open an editor (offset, filters, EQ…).

const COLORS = ['#f2c14e', '#4ecdc4', '#a78bfa', '#f472b6', '#3ddc84', '#ff9f1c', '#6aa9ff', '#e879f9'];
let colorIdx = 0;

export class Lanes {
  constructor(root, looper, transport) {
    this.root = root;
    this.looper = looper;
    this.transport = transport;
    this.rows = new Map(); // layer.id -> row
    this.inner = root.querySelector('.lanes-inner');
    this.playhead = root.querySelector('.playhead');
    new ResizeObserver(() => this.rows.forEach((r) => (r.dirty = true))).observe(this.inner);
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
    for (const layer of layers) {
      layer.color ||= COLORS[colorIdx++ % COLORS.length];
      let row = this.rows.get(layer.id);
      if (!row) row = this._createRow(layer);
      row.dirty = true;
      row.el.classList.toggle('muted', layer.muted);
      row.el.classList.toggle('recording', this.looper.overdub?.layer === layer);
      row.el.classList.toggle('pending', layer.pending && this.looper.overdub?.layer !== layer);
      row.name.textContent = layer.name.replace('Overdub', 'Dub');
      row.mute.textContent = 'M';
      row.mute.classList.toggle('on', layer.muted);
      this.inner.insertBefore(row.el, this.playhead); // keeps order, playhead stays last
    }
    this.root.hidden = layers.length === 0;
  }

  _createRow(layer) {
    const el = document.createElement('div');
    el.className = 'lane';
    el.style.setProperty('--c', layer.color);
    el.innerHTML = '<div class="lane-head"><span class="lane-dot"></span><span class="lane-name"></span><button class="lane-mute" title="Mute"></button></div><div class="lane-wave"><canvas></canvas></div>';
    const row = {
      el,
      layer,
      name: el.querySelector('.lane-name'),
      mute: el.querySelector('.lane-mute'),
      canvas: el.querySelector('canvas'),
      dataRef: null,
      dirty: true,
    };
    row.mute.addEventListener('click', () => this.looper.setLayerMuted(layer, !layer.muted));
    this.rows.set(layer.id, row);
    return row;
  }

  /** Per animation frame. `pos` = loop position 0..1, or null to hide the playhead. */
  draw(pos) {
    for (const row of this.rows.values()) {
      if (row.dirty || row.dataRef !== row.layer.data) this._render(row);
    }
    this.playhead.hidden = pos == null;
    if (pos != null) this.inner.style.setProperty('--p', pos);
  }

  _render(row) {
    const { canvas, layer } = row;
    row.dirty = false;
    row.dataRef = layer.data;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);

    // Bar / beat grid
    const bars = this.looper.bars || 1;
    const beats = this.transport.sig.beats;
    const total = bars * beats;
    for (let i = 1; i < total; i++) {
      const x = Math.round((i / total) * w) + 0.5;
      g.fillStyle = i % beats === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
      g.fillRect(x, 0, 1, h);
    }

    // Waveform (min/max per pixel column)
    const data = layer.data;
    if (!data || !data.length) return;
    const n = data.length;
    const mid = h / 2;
    const scale = (h / 2) * 0.92;
    g.fillStyle = layer.color;
    for (let x = 0; x < w; x++) {
      const s0 = Math.floor((x * n) / w);
      const s1 = Math.max(s0 + 1, Math.floor(((x + 1) * n) / w));
      let lo = 0;
      let hi = 0;
      for (let i = s0; i < s1; i++) {
        const v = data[i];
        if (v < lo) lo = v;
        else if (v > hi) hi = v;
      }
      const top = mid - Math.min(1, hi) * scale;
      const bot = mid - Math.max(-1, lo) * scale;
      g.fillRect(x, top, 1, Math.max(1, bot - top));
    }
  }
}
