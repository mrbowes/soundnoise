// Drum machine editor: kit, play/stop (before a loop exists), swing, volume, pattern length,
// presets, the step grid (tap: on → accent → off), live pads (tap a voice name), bounce.

import { VOICES, KITS } from '../instruments/drum-kits.js';
import { PRESETS } from '../instruments/drums.js';

export class DrumEditor {
  constructor(el, { drums, looper, transport, onClose, onBounce, onRemove, onPlayToggle }) {
    Object.assign(this, { el, drums, looper, transport, onClose, onBounce, onRemove, onPlayToggle });
    this.viewBar = 0;
    this.open_ = false;
    this.gridKey = null;
    this.playStep = -1;

    el.innerHTML = `
      <div class="ed-head">
        <span class="lane-dot" style="background:#ff7a45"></span><b>Drums</b>
        <span class="ed-hint">Tap steps: on → accent → off · tap a name to play it</span>
        <button class="ed-close" title="Close">✕</button>
      </div>
      <div class="dm-top">
        <label class="dm-field">Kit <select class="dm-kit"></select></label>
        <button class="small dm-play" title="Play the pattern">▶ Play</button>
        <label class="dm-field">Preset <select class="dm-preset"><option value="">Choose…</option></select></label>
      </div>
      <div class="ed-row">
        <label>Swing</label>
        <input type="range" class="dm-swing" min="0" max="0.6" step="0.01" />
        <span class="ed-val dm-swing-val"></span>
      </div>
      <div class="ed-row">
        <label>Volume</label>
        <input type="range" class="dm-vol" min="0" max="1.5" step="0.01" />
        <span class="ed-val dm-vol-val"></span>
      </div>
      <div class="ed-row">
        <label>Pattern</label>
        <div class="seg dm-len"><button data-value="1" title="One bar, repeated through the loop">1 bar</button><button data-value="per" title="A different pattern for each bar">Each bar</button></div>
      </div>
      <div class="dm-pager" hidden>
        <button class="small dm-prev" title="Previous bar">◀</button>
        <span class="dm-barlabel"></span>
        <button class="small dm-next" title="Next bar">▶</button>
        <button class="small dm-copy" title="Copy this bar to every bar">Copy to all bars</button>
      </div>
      <div class="dm-grid"></div>
      <div class="ed-toggles">
        <button class="small dm-bounce">Bounce to layer</button>
        <button class="small dm-clear">Clear pattern</button>
        <button class="small dm-kitreset" hidden title="Remove samples from the pads">Back to kit sounds</button>
        <button class="small dm-remove">Remove drums</button>
      </div>
      <p class="hint dm-note"></p>`;

    const q = (s) => el.querySelector(s);
    this.$ = {
      kit: q('.dm-kit'), play: q('.dm-play'), preset: q('.dm-preset'), swing: q('.dm-swing'), swingVal: q('.dm-swing-val'),
      vol: q('.dm-vol'), volVal: q('.dm-vol-val'), len: q('.dm-len'), pager: q('.dm-pager'), barLabel: q('.dm-barlabel'),
      grid: q('.dm-grid'), bounce: q('.dm-bounce'), note: q('.dm-note'),
    };
    for (const [k, v] of Object.entries(KITS)) this.$.kit.add(new Option(v.name, k));
    for (const [k, v] of Object.entries(PRESETS)) this.$.preset.add(new Option(v, k));

    q('.ed-close').onclick = () => this.onClose?.();
    this.$.kit.onchange = () => {
      drums.set('kit', this.$.kit.value);
      drums.trigger('kick');
    };
    this.$.play.onclick = () => this.onPlayToggle?.();
    this.$.preset.onchange = () => {
      if (this.$.preset.value) drums.applyPreset(this.$.preset.value);
      this.$.preset.value = '';
    };
    this.$.swing.oninput = () => drums.set('swing', Number(this.$.swing.value));
    this.$.vol.oninput = () => drums.set('volume', Number(this.$.vol.value));
    this.$.len.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      drums.set('perBar', b.dataset.value === 'per');
      this.viewBar = 0;
    };
    q('.dm-prev').onclick = () => this._page(-1);
    q('.dm-next').onclick = () => this._page(1);
    q('.dm-copy').onclick = () => drums.copyBarToAll(this.viewBar);
    this.$.bounce.onclick = () => this.onBounce?.();
    q('.dm-clear').onclick = () => drums.clear();
    q('.dm-kitreset').onclick = () => drums.clearSamples();
    q('.dm-remove').onclick = () => this.onRemove?.();

    drums.addEventListener('change', () => this.open_ && this.render());
    drums.addEventListener('hit', (e) => this._flashPad(e.detail));
  }

  open(on) {
    this.open_ = on;
    this.el.hidden = !on;
    if (on) this.render();
  }

  _page(d) {
    const n = this.drums.patternBars;
    this.viewBar = (this.viewBar + d + n) % n;
    this.render();
  }

  render() {
    const d = this.drums;
    const $ = this.$;
    $.kit.value = d.s.kit;
    if (document.activeElement !== $.swing) $.swing.value = d.s.swing;
    $.swingVal.textContent = `${Math.round(d.s.swing * 100)}%`;
    if (document.activeElement !== $.vol) $.vol.value = d.s.volume;
    $.volVal.textContent = `${Math.round(d.s.volume * 100)}%`;
    for (const b of $.len.children) b.classList.toggle('active', (b.dataset.value === 'per') === d.s.perBar);
    const n = d.patternBars;
    if (this.viewBar >= n) this.viewBar = 0;
    $.pager.hidden = !d.s.perBar || n < 2;
    $.barLabel.textContent = `Bar ${this.viewBar + 1} / ${n}`;
    const hasLoop = this.looper.hasLoop;
    $.play.hidden = hasLoop;
    $.play.textContent = d.playing ? '■ Stop' : '▶ Play';
    $.play.classList.toggle('on', d.playing);
    $.bounce.textContent = hasLoop ? 'Bounce to layer' : 'Start a loop from this beat';
    $.note.textContent = hasLoop
      ? 'The pattern follows the loop. Bounce turns it into an audio layer (and mutes the pattern) so you can move, reverse or download it.'
      : `Press Play to hear the beat, then record over it. Or start a loop from it: ${d.s.perBar ? n : this._loopBars()} bar${(d.s.perBar ? n : this._loopBars()) > 1 ? 's' : ''} at ${Math.round(this.transport.bpm)} BPM.`;
    this._renderGrid();
  }

  _loopBars() {
    return this.drums.getBars();
  }

  _renderGrid() {
    const d = this.drums;
    const sp = d.spBar;
    const perBeat = sp / this.transport.sig.beats;
    const key = `${sp}|${perBeat}`;
    if (this.gridKey !== key) {
      this.gridKey = key;
      const g = this.$.grid;
      g.innerHTML = '';
      g.style.setProperty('--steps', sp);
      for (const v of VOICES) {
        const row = document.createElement('div');
        row.className = 'dm-row';
        row.dataset.voice = v.id;
        const pad = document.createElement('button');
        pad.className = 'dm-pad';
        pad.innerHTML = `<span class="full">${v.label}</span><span class="short">${v.short || v.label}</span><span class="src"></span>`;
        pad.title = `Play ${v.label}`;
        pad.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          d.trigger(v.id);
        });
        const mute = document.createElement('button');
        mute.className = 'dm-vmute';
        mute.textContent = 'M';
        mute.title = `Mute ${v.label}`;
        mute.onclick = () => d.setVoice(v.id, 'muted', !d.s.voices[v.id].muted);
        // Cells grouped by beat, so every step is the same width with a gap between beats.
        const cells = document.createElement('div');
        cells.className = 'dm-cells';
        cells.style.setProperty('--beats', sp / perBeat);
        cells.style.setProperty('--per', perBeat);
        let group = null;
        for (let i = 0; i < sp; i++) {
          if (i % perBeat === 0) {
            group = document.createElement('div');
            group.className = 'dm-beat';
            cells.append(group);
          }
          const c = document.createElement('button');
          c.className = 'dm-cell';
          c.dataset.i = i;
          c.dataset.group = Math.floor(i / perBeat) % 4;
          c.onclick = () => {
            const val = d.cycleStep(v.id, this.viewBar, i);
            if (val) d.trigger(v.id, val === 2 ? 1 : 0.68);
          };
          group.append(c);
        }
        row.append(pad, cells, mute);
        g.append(row);
      }
    }
    this.el.querySelector('.dm-kitreset').hidden = !d.hasSamples;
    for (const row of this.$.grid.children) {
      const id = row.dataset.voice;
      const smp = d.s.voices[id].sample;
      const pad = row.querySelector('.dm-pad');
      pad.classList.toggle('sampled', !!smp);
      pad.querySelector('.src').textContent = smp?.label || '';
      pad.title = smp ? `Sample: ${smp.label || 'custom'} (tap to play)` : `Play ${VOICES.find((v) => v.id === id).label}`;
      row.classList.toggle('vmuted', d.s.voices[id].muted);
      row.querySelector('.dm-vmute').classList.toggle('on', d.s.voices[id].muted);
      row.querySelectorAll('.dm-cell').forEach((c) => {
        const val = d.step(id, this.viewBar, Number(c.dataset.i));
        c.classList.toggle('on', val === 1);
        c.classList.toggle('acc', val === 2);
      });
    }
  }

  /** Highlight the step being played (called every animation frame). */
  setPlayhead(bar, step) {
    const s = this.open_ && bar === this.viewBar ? step : -1;
    if (s === this.playStep) return;
    this.playStep = s;
    this.$.grid.querySelectorAll('.dm-cell.now').forEach((c) => c.classList.remove('now'));
    if (s >= 0) this.$.grid.querySelectorAll(`.dm-cell[data-i="${s}"]`).forEach((c) => c.classList.add('now'));
  }

  _flashPad(id) {
    const pad = this.$.grid.querySelector(`.dm-row[data-voice="${id}"] .dm-pad`);
    if (!pad) return;
    pad.classList.remove('hit');
    void pad.offsetWidth;
    pad.classList.add('hit');
  }
}
