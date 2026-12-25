// Song view: song list, parts, the arrangement timeline, the selected block's settings,
// and song playback / download.

export class Arranger {
  constructor(el, { store, player, onSelectBlock, onNewSong, onSelectSong, onDeleteSong, onEditPart, onNewPart, onDeletePart, onPlay, onDownload }) {
    Object.assign(this, { el, store, player, onSelectBlock, onNewSong, onSelectSong, onDeleteSong, onEditPart, onNewPart, onDeletePart, onPlay, onDownload });
    this.selPart = null;
    this.selBlock = null;
    this.loopBlock = false;
    this.preparing = false;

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
          <button class="small ar-download">↓ Download song (.wav)</button>
        </div>
        <div class="ar-timeline"><div class="ar-ruler"></div><div class="ar-track"></div><div class="ar-playhead" hidden></div></div>
        <p class="hint ar-empty">Select a part below and press <b>Add to song</b>. Drag blocks to reorder them.</p>
        <p class="hint ar-keys">Tip: select a block and press <kbd>Delete</kbd> to remove it.</p>
        <div class="ar-block" hidden>
          <div class="ar-head"><span class="lane-dot ar-bdot"></span><b class="ar-bname"></b><span class="muted ar-binfo"></span></div>
          <div class="ar-brow">
            <span class="dm-field">Repeats <button class="small ar-rep" data-d="-1">−</button><b class="ar-repval"></b><button class="small ar-rep" data-d="1">+</button></span>
            <button class="small ar-move" data-d="-1" title="Move earlier">◀ Move</button>
            <button class="small ar-move" data-d="1" title="Move later">Move ▶</button>
            <button class="small ar-dupblk">Duplicate</button>
            <button class="small ar-delblk">Remove</button>
          </div>
          <div class="ar-head"><b>Playing in this block</b><span class="muted">Switch layers off just here, e.g. no drums in the first verse.</span></div>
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
          <button class="small ar-duppart">Duplicate</button>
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
    q('.ar-duppart').onclick = () => {
      const c = this.selPart && store.duplicatePart(this.selPart);
      if (c) this.selPart = c.id;
      this.render();
    };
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
        if (blk) store.updateBlock(blk.id, { repeats: Math.max(1, Math.min(16, blk.repeats + Number(b.dataset.d))) });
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
    if (!st.song) return;
    const $ = this.$;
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
    const w = $.timeline.clientWidth || 600;
    // Fit the song to the width, but never squeeze bars so narrow that short blocks become slivers
    // (on phones the timeline scrolls sideways instead).
    const minPpb = w < 600 ? 22 : 12;
    this.ppb = Math.max(minPpb, Math.min(48, (w - 8) / Math.max(16, totalBars)));
    const inner = Math.max(w - 2, totalBars * this.ppb + 8);
    $.track.style.width = $.ruler.style.width = `${inner}px`;
    $.ruler.innerHTML = '';
    const every = this.ppb < 16 ? 8 : this.ppb < 26 ? 4 : 2;
    for (let b = 0; b <= Math.max(totalBars, 16); b += every) {
      const m = document.createElement('span');
      m.style.left = `${b * this.ppb}px`;
      m.textContent = b + 1;
      $.ruler.append(m);
    }
    $.track.innerHTML = '';
    for (const it of layout) {
      const d = document.createElement('div');
      d.className = 'ar-blk' + (it.block.id === this.selBlock ? ' selected' : '');
      d.dataset.id = it.block.id;
      d.style.setProperty('--c', it.part.color);
      d.style.left = `${it.startBar * this.ppb}px`;
      d.style.width = `${it.totalBars * this.ppb - 2}px`;
      d.style.setProperty('--rep', `${it.bars * this.ppb}px`);
      d.innerHTML = `<span class="ar-bl"></span>${it.block.off.length ? '<span class="ar-boff" title="Some layers switched off here">◐</span>' : ''}`;
      d.querySelector('.ar-bl').textContent = it.part.name + (it.block.repeats > 1 ? ` ×${it.block.repeats}` : '');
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
    // selected block
    const it = layout.find((x) => x.block.id === this.selBlock);
    $.block.hidden = !it;
    if (it) {
      $.bdot.style.background = it.part.color;
      $.bname.textContent = it.part.name;
      const idx = layout.indexOf(it) + 1;
      $.binfo.textContent = `block ${idx} of ${layout.length} · bars ${it.startBar + 1}–${it.startBar + it.totalBars}`;
      $.repVal.textContent = it.block.repeats;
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
    const r = this.player.render;
    const show = !!r && (this.player.playing || this.player.offset > 0);
    this.$.playhead.hidden = !show;
    const st = this.store;
    if (!r) {
      this.$.pos.textContent = '';
      return;
    }
    const pos = this.player.position;
    const spb = r.frames / r.sampleRate / Math.max(1, st.layout().reduce((n, it) => n + it.totalBars, 0));
    const bar = pos / spb;
    if (show) this.$.playhead.style.left = `${bar * this.ppb}px`;
    const cur = r.blocks.find((b) => pos * r.sampleRate >= b.start && pos * r.sampleRate < b.end);
    this.$.pos.textContent = `${fmtTime(pos)} / ${fmtTime(this.player.duration)}${cur ? ` · ${cur.item.part.name}` : ''} · bar ${Math.floor(bar) + 1}`;
  }

  _bindTimeline() {
    const tl = this.$.timeline;
    let drag = null;
    tl.addEventListener('pointerdown', (e) => {
      const blk = e.target.closest('.ar-blk');
      const rect = this.$.track.getBoundingClientRect();
      if (!blk) {
        // Click on empty timeline / ruler: move the playhead there.
        const bar = (e.clientX - rect.left) / this.ppb;
        if (this.player.render) {
          const total = this.store.layout().reduce((n, it) => n + it.totalBars, 0);
          this.player.seek(Math.max(0, Math.min(this.player.duration - 0.01, (bar / Math.max(1, total)) * this.player.duration)));
        }
        return;
      }
      drag = { id: blk.dataset.id, el: blk, x: e.clientX, moved: false, pid: e.pointerId };
      tl.setPointerCapture(e.pointerId);
    });
    tl.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pid) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 6) return;
      drag.moved = true;
      drag.el.style.transform = `translateX(${dx}px)`;
      drag.el.classList.add('dragging');
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.pid) return;
      const d = drag;
      drag = null;
      if (!d.moved) {
        this.selBlock = this.selBlock === d.id ? null : d.id;
        const b = this._block();
        if (b) this.selPart = b.partId;
        if (b) this.onSelectBlock?.(b);
        this.render();
        return;
      }
      // Drop: the block lands after every other block whose centre is left of its own centre.
      const layout = this.store.layout();
      const from = layout.findIndex((it) => it.block.id === d.id);
      const r = d.el.getBoundingClientRect();
      const centre = r.left + r.width / 2;
      const track = this.$.track.getBoundingClientRect();
      const to = layout.filter((it, i) => i !== from && track.left + (it.startBar + it.totalBars / 2) * this.ppb < centre).length;
      this.store.moveBlock(from, to);
    };
    tl.addEventListener('pointerup', end);
    tl.addEventListener('pointercancel', end);
  }
}

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const fmtBpm = (b) => (Math.abs(b - Math.round(b)) < 0.05 ? String(Math.round(b)) : b.toFixed(1));
