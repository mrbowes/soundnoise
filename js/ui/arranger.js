// Song view: song list, parts, the arrangement timeline, the selected block's settings,
// and song playback / download.
//
// The red marker is both the playhead and the paste position. While stopped it sits on a bar
// line and can be placed anywhere, including past the end of the song.

import { MAX_REPEATS } from '../song/store.js';

export class Arranger {
  constructor(el, { store, player, onSelectBlock, onNewSong, onSelectSong, onDeleteSong, onEditPart, onNewPart, onCopyPart, onDeletePart, onPlay, onDownload, onStatus, secPerBar }) {
    Object.assign(this, { el, store, player, onSelectBlock, onNewSong, onSelectSong, onDeleteSong, onEditPart, onNewPart, onCopyPart, onDeletePart, onPlay, onDownload, onStatus, secPerBar });
    this.selPart = null;
    this.selBlock = null;
    this.loopBlock = false;
    this.preparing = false;
    this.clip = null; // copied block: { songId, block }
    this._dragging = false;

    el.innerHTML = `
      <div class="ar-section">
        <div class="ar-head ar-top">
          <label class="dm-field">Song <select class="ar-song"></select></label>
          <span class="ar-pos muted"></span>
          <span class="ar-tempo muted"></span>
        </div>
        <div class="ar-transport">
          <button class="small ar-play">▶ Play song</button>
          <button class="small ar-loopblk" title="Repeat the selected block while you work on it">⟲ Loop selected block</button>
          <button class="small ar-paste" title="Paste the copied block at the red marker (Ctrl/⌘+V)">Paste at marker</button>
          <button class="small ar-download">↓ Download song (.wav)</button>
        </div>
        <div class="ar-timeline"><div class="ar-ruler"></div><div class="ar-track"></div><div class="ar-playhead" hidden></div></div>
        <p class="hint ar-empty">Select a part below and press <b>Add to song</b>. Drag blocks to reorder them.</p>
        <p class="hint ar-keys">Click the ruler to place the red marker. With a block selected: drag its edges to repeat it, <kbd>${MOD}C</kbd> to copy, <kbd>${MOD}V</kbd> to paste at the marker, <kbd>Delete</kbd> to remove.</p>
        <div class="ar-block" hidden>
          <div class="ar-head"><span class="lane-dot ar-bdot"></span><b class="ar-bname"></b><span class="muted ar-binfo"></span></div>
          <div class="ar-brow">
            <span class="dm-field"><span class="ar-replabel">Repeats</span> <button class="small ar-rep" data-d="-1">−</button><b class="ar-repval"></b><button class="small ar-rep" data-d="1">+</button></span>
            <button class="small ar-move" data-d="-1" title="Move earlier">◀ Move</button>
            <button class="small ar-move" data-d="1" title="Move later">Move ▶</button>
            <button class="small ar-copyblk" title="Copy this block (Ctrl/⌘+C)">Copy</button>
            <button class="small ar-dupblk">Duplicate</button>
            <button class="small ar-delblk">Remove</button>
          </div>
          <div class="ar-head ar-swhead"><b>Playing in this block</b><span class="muted">Switch layers off just here, e.g. no drums in the first verse.</span></div>
          <div class="ar-switches"></div>
        </div>
      </div>

      <div class="ar-section">
        <div class="ar-head"><b>Parts</b><span class="muted">Your captured loops. Edit one in the loop station; changes show up everywhere it's used.</span></div>
        <div class="ar-parts"></div>
        <div class="ar-partactions">
          <button class="small ar-addpart">Add to song</button>
          <button class="small ar-editpart">Edit in loop station</button>
          <button class="small ar-renamepart">Rename</button>
          <button class="small ar-duppart" title="Make a new part that starts as a copy of the selected one">Copy to new part</button>
          <button class="small ar-delpart">Delete</button>
          <button class="small ar-newpart">+ New part</button>
        </div>
      </div>

      <div class="ar-bar ar-songmgmt">
        <span class="muted">Songs</span>
        <button class="small ar-newsong">+ New song</button>
        <button class="small ar-renamesong">Rename song</button>
        <button class="small ar-delsong">Delete song</button>
      </div>`;

    const q = (s) => el.querySelector(s);
    this.$ = {
      song: q('.ar-song'), tempo: q('.ar-tempo'), parts: q('.ar-parts'), pos: q('.ar-pos'), play: q('.ar-play'), loopBlk: q('.ar-loopblk'),
      timeline: q('.ar-timeline'), ruler: q('.ar-ruler'), track: q('.ar-track'), playhead: q('.ar-playhead'), empty: q('.ar-empty'),
      block: q('.ar-block'), bdot: q('.ar-bdot'), bname: q('.ar-bname'), binfo: q('.ar-binfo'), repVal: q('.ar-repval'), switches: q('.ar-switches'),
      partActions: q('.ar-partactions'), download: q('.ar-download'),
    };

    this.$.song.onchange = () => this.onSelectSong?.(this.$.song.value);
    q('.ar-newsong').onclick = () => {
      const name = prompt('Name for the new song:', `Song ${store.songs.length + 1}`);
      if (name) this.onNewSong?.(name.trim());
    };
    q('.ar-renamesong').onclick = () => {
      const name = prompt('Rename song:', store.song.name);
      if (name) store.renameSong(name.trim());
    };
    q('.ar-delsong').onclick = () => {
      if (confirm(`Delete “${store.song.name}” and all its parts? This can't be undone.`)) this.onDeleteSong?.(store.song.id);
    };
    q('.ar-addpart').onclick = () => {
      if (!this.selPart) return;
      const b = store.addBlock(this.selPart);
      this.selBlock = b.id;
      this.render();
    };
    q('.ar-editpart').onclick = () => this.selPart && this.onEditPart?.(this.selPart);
    q('.ar-renamepart').onclick = () => {
      const p = store.part(this.selPart);
      const name = p && prompt('Rename part:', p.name);
      if (name) store.renamePart(p.id, name.trim());
    };
    q('.ar-duppart').onclick = () => this.selPart && this.onCopyPart?.(this.selPart);
    q('.ar-copyblk').onclick = () => this.copyBlock();
    q('.ar-paste').onclick = () => this.pasteBlock();
    q('.ar-delpart').onclick = () => {
      const p = store.part(this.selPart);
      if (!p) return;
      const uses = store.song.arrangement.filter((b) => b.partId === p.id).length;
      if (confirm(`Delete part “${p.name}”${uses ? ` and its ${uses} block${uses > 1 ? 's' : ''} in the song` : ''}?`)) {
        this.onDeletePart?.(p.id);
        this.selPart = null;
      }
    };
    q('.ar-newpart').onclick = () => this.onNewPart?.();
    this.$.play.onclick = () => this.onPlay?.();
    this.$.loopBlk.onclick = () => {
      this.loopBlock = !this.loopBlock;
      this.render();
      if (this.player.playing) this.onPlay?.({ restart: true });
    };
    this.$.download.onclick = () => this.onDownload?.();
    el.querySelectorAll('.ar-rep').forEach((b) =>
      b.addEventListener('click', () => {
        const blk = this._block();
        if (blk) store.resizeBlock(blk.id, blk.repeats + Number(b.dataset.d));
      }),
    );
    el.querySelectorAll('.ar-move').forEach((b) =>
      b.addEventListener('click', () => {
        const i = store.song.arrangement.findIndex((x) => x.id === this.selBlock);
        if (i >= 0) store.moveBlock(i, i + Number(b.dataset.d));
      }),
    );
    q('.ar-dupblk').onclick = () => {
      const c = this.selBlock && store.duplicateBlock(this.selBlock);
      if (c) this.selBlock = c.id;
      this.render();
    };
    q('.ar-delblk').onclick = () => this.deleteSelectedBlock();
    this._bindTimeline();
    new ResizeObserver(() => this.render()).observe(this.$.timeline);
    store.addEventListener('change', () => this.render());
    player.addEventListener('change', () => this.render());
  }

  /** Remove the selected block and select the one that takes its place (Delete key / Remove). */
  deleteSelectedBlock() {
    const arr = this.store.song?.arrangement || [];
    const i = arr.findIndex((b) => b.id === this.selBlock);
    if (i < 0) return false;
    this.store.removeBlock(this.selBlock);
    const next = this.store.song.arrangement[Math.min(i, this.store.song.arrangement.length - 1)];
    this.selBlock = next ? next.id : null;
    this.render();
    return true;
  }

  /** Copy the selected block (its part, repeats and layer switches). */
  copyBlock() {
    const b = this._block();
    if (!b || b.rest) return false;
    this.clip = { songId: this.store.song.id, block: structuredClone(b) };
    this.render();
    this.onStatus?.(`Copied “${this._label(b)}”. Click the ruler to place the red marker, then paste (${MOD}V).`);
    return true;
  }

  /** Paste at the marker, select the new block and move the marker to its end, ready to paste again. */
  pasteBlock() {
    if (!this.clip) return false;
    const st = this.store;
    if (this.clip.songId !== st.song.id || !st.part(this.clip.block.partId)) {
      this.onStatus?.('That part isn’t in this song, so it can’t be pasted here.');
      return true;
    }
    const want = Math.round(this.markerBar);
    const r = st.pasteBlock(this.clip.block, want);
    this.selBlock = r.block.id;
    this.selPart = r.block.partId;
    this.onSelectBlock?.(r.block);
    const it = st.layout().find((x) => x.block.id === r.block.id);
    if (!this.player.playing) this.player.seek((it.startBar + it.totalBars) * this.secPerBar());
    this.render();
    this._reveal(it.startBar + it.totalBars);
    this.onStatus?.(
      `Pasted “${this._label(r.block)}” at bar ${r.bar + 1}` + (r.bar === want ? '.' : ` (the nearest gap to bar ${want + 1}, so no part gets cut in the middle).`),
    );
    return true;
  }

  _label(b) {
    return b.rest ? 'Silence' : (this.store.part(b.partId)?.name || '') + (b.repeats > 1 ? ` ×${b.repeats}` : '');
  }

  /** Marker / playhead position in bars. */
  get markerBar() {
    const bar = this.player.position / this.secPerBar();
    return Math.abs(bar - Math.round(bar)) < 1e-4 ? Math.round(bar) : bar;
  }

  /** Put the marker on a bar line. Past the end of the song there is nothing to play, so playback stops. */
  setMarker(bar) {
    const total = this.store.layout().reduce((n, it) => n + it.totalBars, 0);
    if (this.player.playing && bar >= total) this.player.stop();
    this.player.seek(Math.max(0, bar) * this.secPerBar());
  }

  _reveal(bar) {
    const tl = this.$.timeline;
    const x = bar * this.ppb;
    if (x > tl.scrollLeft + tl.clientWidth - 20) tl.scrollLeft = x - tl.clientWidth + 60;
  }

  _block() {
    return this.store.song?.arrangement.find((b) => b.id === this.selBlock) || null;
  }

  /** Loop range (seconds) for "loop selected block", from the last render. */
  loopRange() {
    if (!this.loopBlock || !this.selBlock || !this.player.render) return null;
    const b = this.player.render.blocks.find((x) => x.item.block.id === this.selBlock);
    if (!b) return null;
    const sr = this.player.render.sampleRate;
    return { start: b.start / sr, end: b.end / sr };
  }

  render() {
    const st = this.store;
    if (!st.song || this._dragging) return; // don't rebuild blocks under the pointer
    const $ = this.$;
    if (this._songId !== st.song.id) {
      this._songId = st.song.id;
      this.selBlock = this.selPart = null;
      this.player.stop(false);
      this.player.offset = 0;
    }
    // songs
    $.song.innerHTML = '';
    for (const s of st.songs) $.song.add(new Option(s.name, s.id));
    $.song.value = st.song.id;
    this.el.querySelector('.ar-delsong').disabled = false;
    $.tempo.textContent = st.song.bpm != null && st.tempoLocked ? `${fmtBpm(st.song.bpm)} BPM · ${st.song.sig}` : 'Tempo is set by the first part you record';
    // parts
    if (this.selPart && !st.part(this.selPart)) this.selPart = null;
    if (!this.selPart && st.parts.length) this.selPart = st.currentPart?.id || st.parts[0].id;
    $.parts.innerHTML = '';
    for (const p of st.parts) {
      const chip = document.createElement('button');
      chip.className = 'ar-chip' + (p.id === this.selPart ? ' selected' : '');
      chip.style.setProperty('--c', p.color);
      const editing = p.id === st.song.currentPartId;
      chip.innerHTML = `<span class="lane-dot"></span><span class="ar-cname"></span><span class="ar-cbars">${st.partBars(p)} bar${st.partBars(p) > 1 ? 's' : ''}${p.session ? '' : ' · empty'}</span>${editing ? '<span class="ar-editing">in loop station</span>' : ''}`;
      chip.querySelector('.ar-cname').textContent = p.name;
      chip.onclick = () => {
        this.selPart = p.id;
        this.render();
      };
      chip.ondblclick = () => this.onEditPart?.(p.id);
      $.parts.append(chip);
    }
    for (const b of $.partActions.querySelectorAll('button:not(.ar-newpart)')) b.disabled = !this.selPart;
    this.el.querySelector('.ar-editpart').disabled = !this.selPart || this.selPart === st.song.currentPartId;
    // timeline
    const layout = st.layout();
    if (this.selBlock && !layout.some((it) => it.block.id === this.selBlock)) this.selBlock = null;
    const totalBars = layout.reduce((n, it) => n + it.totalBars, 0);
    // Always leave empty bars after the song, so the marker can be placed past the end.
    const span = Math.max(16, totalBars + 8, Math.ceil(this.markerBar) + 1);
    const w = $.timeline.clientWidth || 600;
    // Fit the song to the width, but never squeeze bars so narrow that short blocks become slivers
    // (on phones the timeline scrolls sideways instead).
    const minPpb = w < 600 ? 22 : 12;
    this.ppb = Math.max(minPpb, Math.min(48, (w - 8) / span));
    const inner = Math.max(w - 2, span * this.ppb + 8);
    $.track.style.width = $.ruler.style.width = `${inner}px`;
    $.ruler.innerHTML = '';
    const every = this.ppb < 16 ? 8 : this.ppb < 26 ? 4 : 2;
    for (let b = 0; b < span; b += every) {
      const m = document.createElement('span');
      m.style.left = `${b * this.ppb}px`;
      m.textContent = b + 1;
      $.ruler.append(m);
    }
    $.track.innerHTML = '';
    for (const it of layout) {
      const d = document.createElement('div');
      d.className = 'ar-blk' + (it.block.id === this.selBlock ? ' selected' : '') + (it.block.rest ? ' rest' : '');
      d.dataset.id = it.block.id;
      d.style.setProperty('--c', it.part.color);
      d.style.left = `${it.startBar * this.ppb}px`;
      d.style.width = `${it.totalBars * this.ppb - 2}px`;
      d.style.setProperty('--rep', `${it.bars * this.ppb}px`);
      d.innerHTML = `<span class="ar-bl"></span>${it.block.off.length ? '<span class="ar-boff" title="Some layers switched off here">◐</span>' : ''}<i class="ar-h l" title="Drag to repeat"></i><i class="ar-h r" title="Drag to repeat"></i>`;
      d.querySelector('.ar-bl').textContent = this._label(it.block);
      $.track.append(d);
    }
    $.empty.hidden = layout.length > 0;
    this.el.querySelector('.ar-keys').hidden = !layout.length;
    $.play.disabled = !layout.length;
    $.download.disabled = !layout.length;
    $.play.textContent = this.preparing ? 'Preparing…' : this.player.playing ? '■ Stop' : '▶ Play song';
    $.play.classList.toggle('on', this.player.playing);
    $.loopBlk.classList.toggle('on', this.loopBlock);
    $.loopBlk.disabled = !this.selBlock;
    this.el.querySelector('.ar-paste').disabled = !this.clip;
    // selected block
    const it = layout.find((x) => x.block.id === this.selBlock);
    $.block.hidden = !it;
    if (it) {
      $.bdot.style.background = it.part.color;
      $.bname.textContent = it.part.name;
      const idx = layout.indexOf(it) + 1;
      $.binfo.textContent = `block ${idx} of ${layout.length} · bars ${it.startBar + 1}–${it.startBar + it.totalBars}`;
      $.repVal.textContent = it.block.repeats;
      const rest = !!it.block.rest;
      this.el.querySelector('.ar-replabel').textContent = rest ? 'Bars' : 'Repeats';
      for (const c of ['.ar-copyblk', '.ar-dupblk', '.ar-swhead']) this.el.querySelector(c).hidden = rest;
      $.switches.hidden = rest;
      const items = [];
      for (const l of it.part.session?.layers || []) items.push({ key: l.uid || l.name, label: l.name.replace('Overdub', 'Dub') });
      if (it.part.drums?.enabled) items.push({ key: 'drums', label: 'Drums pattern' });
      if (it.part.synth?.enabled) items.push({ key: 'synth', label: 'Synth pattern' });
      $.switches.innerHTML = items.length ? '' : '<span class="muted">This part has nothing recorded yet.</span>';
      for (const x of items) {
        const b = document.createElement('button');
        const on = !it.block.off.includes(x.key);
        b.className = 'small ar-sw' + (on ? ' on' : '');
        b.textContent = (on ? '● ' : '○ ') + x.label;
        b.onclick = () => this.store.toggleInBlock(it.block.id, x.key);
        $.switches.append(b);
      }
    }
    this.drawPlayhead();
  }

  /** Called every animation frame while the song view is visible. */
  drawPlayhead() {
    const layout = this.store.layout();
    const total = layout.reduce((n, it) => n + it.totalBars, 0);
    const bar = this.markerBar;
    this.$.playhead.hidden = !this.store.parts.length;
    this.$.playhead.style.left = `${bar * this.ppb}px`;
    const cur = layout.find((it) => bar >= it.startBar && bar < it.startBar + it.totalBars);
    const spb = this.secPerBar();
    const text = `${fmtTime(bar * spb)} / ${fmtTime(total * spb)}${cur ? ` · ${cur.part.name}` : ''} · bar ${Math.floor(bar) + 1}`;
    if (this.$.pos.textContent !== text) this.$.pos.textContent = text;
  }

  _bindTimeline() {
    const tl = this.$.timeline;
    let drag = null;
    const barAt = (e) => Math.max(0, Math.round((e.clientX - this.$.track.getBoundingClientRect().left) / this.ppb));
    tl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || drag) return;
      const el = e.target.closest('.ar-blk');
      if (!el) {
        // Ruler or empty timeline: place the marker (drag to fine-tune).
        const box = tl.getBoundingClientRect();
        if (e.clientY - box.top > tl.clientHeight) return; // the scrollbar
        drag = { kind: 'marker', pid: e.pointerId, bar: barAt(e) };
        this.setMarker(drag.bar);
      } else {
        const handle = e.target.closest('.ar-h');
        const it = this.store.layout().find((x) => x.block.id === el.dataset.id);
        if (!it) return;
        const kind = handle ? (handle.classList.contains('l') ? 'left' : 'right') : 'move';
        drag = { kind, it, el, x: e.clientX, moved: false, pid: e.pointerId, repeats: it.block.repeats };
      }
      tl.setPointerCapture(e.pointerId);
    });
    tl.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pid) return;
      if (drag.kind === 'marker') {
        const bar = barAt(e);
        if (bar !== drag.bar && !this.player.playing) this.setMarker(bar);
        drag.bar = bar;
        return;
      }
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < (drag.kind === 'move' ? 6 : 3)) return;
      drag.moved = this._dragging = true;
      drag.el.classList.add('dragging');
      if (drag.kind === 'move') {
        drag.el.style.transform = `translateX(${dx}px)`;
        return;
      }
      // Stretch: whole repeats only, previewed live and applied on release.
      const { it } = drag;
      const grow = Math.round((drag.kind === 'left' ? -dx : dx) / (it.bars * this.ppb));
      drag.repeats = Math.max(1, Math.min(MAX_REPEATS, it.block.repeats + grow));
      const bars = drag.repeats * it.bars;
      const start = drag.kind === 'left' ? Math.max(0, it.startBar + it.totalBars - bars) : it.startBar;
      drag.el.style.left = `${start * this.ppb}px`;
      drag.el.style.width = `${bars * this.ppb - 2}px`;
      drag.el.querySelector('.ar-bl').textContent = `${it.part.name} ×${drag.repeats} · ${bars} bar${bars > 1 ? 's' : ''}`;
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.pid) return;
      const d = drag;
      drag = null;
      this._dragging = false;
      if (d.kind === 'marker') {
        if (e.type === 'pointerup' && this.player.playing && Math.abs(this.markerBar - d.bar) > 0.5) this.setMarker(d.bar);
        return;
      }
      const { id } = d.it.block;
      if (e.type === 'pointercancel') return this.render();
      if (!d.moved) {
        this.selBlock = this.selBlock === id && d.kind === 'move' ? null : id;
        const b = this._block();
        if (b && !b.rest) this.selPart = b.partId;
        if (b) this.onSelectBlock?.(b);
        return this.render();
      }
      this.selBlock = id;
      this.onSelectBlock?.(d.it.block);
      if (d.kind === 'move') {
        // Drop: the block lands after every other block whose centre is left of its own centre.
        const layout = this.store.layout();
        const from = layout.findIndex((it) => it.block.id === id);
        const r = d.el.getBoundingClientRect();
        const centre = r.left + r.width / 2;
        const track = this.$.track.getBoundingClientRect();
        const to = layout.filter((it, i) => i !== from && track.left + (it.startBar + it.totalBars / 2) * this.ppb < centre).length;
        this.store.moveBlock(from, to);
      } else this.store.resizeBlock(id, d.repeats, d.kind);
      this.render();
    };
    tl.addEventListener('pointerup', end);
    tl.addEventListener('pointercancel', end);
  }
}

export const MOD = /Mac|iP(hone|ad|od)/.test(navigator.platform) ? '⌘' : 'Ctrl+';
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const fmtBpm = (b) => (Math.abs(b - Math.round(b)) < 0.05 ? String(Math.round(b)) : b.toFixed(1));
