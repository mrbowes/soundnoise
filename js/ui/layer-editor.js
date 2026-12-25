// Edit panel for the selected lane: time offset, snap, volume, pan, solo/mute/reverse, reset.
// Every control is non-destructive: it changes how the original recording is played.

import { sixteenth, formatOffset } from './lanes.js';

export class LayerEditor {
  constructor(el, { looper, transport, settings, onClose, onDelete }) {
    Object.assign(this, { el, looper, transport, settings, onClose, onDelete });
    this.layer = null;
    el.innerHTML = `
      <div class="ed-head">
        <span class="lane-dot"></span><b class="ed-name"></b>
        <span class="ed-hint">Drag the waveform to move it in time</span>
        <button class="ed-close" title="Close">✕</button>
      </div>
      <div class="ed-row">
        <label>Time</label>
        <div class="ed-time">
          <button class="small" data-sixteenths="-1" title="Earlier by a 16th">−1/16</button>
          <button class="small" data-ms="-5" title="Earlier by 5 ms">−5ms</button>
          <span class="ed-offset"></span>
          <button class="small" data-ms="5" title="Later by 5 ms">+5ms</button>
          <button class="small" data-sixteenths="1" title="Later by a 16th">+1/16</button>
        </div>
      </div>
      <div class="ed-row">
        <label>Snap</label>
        <div class="seg ed-snap"><button data-value="16">16ths</button><button data-value="off">Off</button></div>
      </div>
      <div class="ed-row">
        <label>Volume</label>
        <input type="range" class="ed-vol" min="0" max="1.5" step="0.01" />
        <span class="ed-val ed-vol-val"></span>
      </div>
      <div class="ed-row">
        <label>Pan</label>
        <input type="range" class="ed-pan" min="-1" max="1" step="0.01" title="Double-click to center" />
        <span class="ed-val ed-pan-val"></span>
      </div>
      <div class="ed-toggles">
        <button class="small ed-solo">Solo</button>
        <button class="small ed-mute">Mute</button>
        <button class="small ed-rev">Reverse</button>
        <button class="small ed-reset">Reset edits</button>
        <button class="small ed-delete danger-text" title="Remove this layer (Redo brings it back)">Delete layer</button>
      </div>`;

    const q = (s) => el.querySelector(s);
    this.$ = { name: q('.ed-name'), dot: q('.lane-dot'), offset: q('.ed-offset'), vol: q('.ed-vol'), volVal: q('.ed-vol-val'), pan: q('.ed-pan'), panVal: q('.ed-pan-val'), solo: q('.ed-solo'), mute: q('.ed-mute'), rev: q('.ed-rev'), snap: q('.ed-snap') };

    q('.ed-close').onclick = () => this.onClose?.();
    el.querySelectorAll('[data-sixteenths]').forEach((b) =>
      b.addEventListener('click', () => {
        const g = sixteenth(this.transport);
        let t = this.layer.offset + Number(b.dataset.sixteenths) * g;
        if (this.settings.get('edit.snap') === '16') t = Math.round(t / g) * g;
        this.looper.setLayerOffset(this.layer, t);
      }),
    );
    el.querySelectorAll('[data-ms]').forEach((b) =>
      b.addEventListener('click', () => this.looper.setLayerOffset(this.layer, this.layer.offset + Number(b.dataset.ms) / 1000)),
    );
    this.$.snap.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      this.settings.set('edit.snap', b.dataset.value);
      this.render();
    });
    this.$.vol.addEventListener('input', () => this.looper.setLayerVolume(this.layer, Number(this.$.vol.value)));
    this.$.pan.addEventListener('input', () => {
      let p = Number(this.$.pan.value);
      if (Math.abs(p) < 0.05) p = 0; // gentle detent at center
      this.looper.setLayerPan(this.layer, p);
    });
    this.$.pan.addEventListener('dblclick', () => this.looper.setLayerPan(this.layer, 0));
    this.$.solo.onclick = () => this.looper.setLayerSolo(this.layer, !this.layer.solo);
    this.$.mute.onclick = () => this.looper.setLayerMuted(this.layer, !this.layer.muted);
    this.$.rev.onclick = () => this.looper.setLayerReversed(this.layer, !this.layer.reversed);
    q('.ed-reset').onclick = () => this.looper.resetLayerEdits(this.layer);
    q('.ed-delete').onclick = () => this.onDelete?.(this.layer);

    looper.addEventListener('layer-edit', (e) => e.detail === this.layer && this.render());
  }

  open(layer) {
    this.layer = layer;
    this.el.hidden = !layer;
    if (layer) this.render();
  }

  render() {
    const l = this.layer;
    if (!l) return;
    const $ = this.$;
    $.dot.style.background = l.color;
    $.name.textContent = l.name.replace('Overdub', 'Dub');
    $.offset.textContent = formatOffset(l.offset, this.looper.L, this.transport);
    if (document.activeElement !== $.vol) $.vol.value = l.volume;
    $.volVal.textContent = `${Math.round(l.volume * 100)}%`;
    if (document.activeElement !== $.pan) $.pan.value = l.pan;
    $.panVal.textContent = Math.abs(l.pan) < 0.005 ? 'C' : `${Math.round(Math.abs(l.pan) * 100)}${l.pan < 0 ? 'L' : 'R'}`;
    $.solo.classList.toggle('on', l.solo);
    $.mute.classList.toggle('on', l.muted);
    $.rev.classList.toggle('on', l.reversed);
    this.el.querySelector('.ed-delete').disabled = this.looper.layers.length <= 1;
    const snap = this.settings.get('edit.snap');
    for (const b of $.snap.children) b.classList.toggle('active', b.dataset.value === snap);
  }
}
