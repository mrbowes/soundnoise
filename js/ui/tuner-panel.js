// Tuner tab: instrument and tuning, needle, string buttons, reference tones.

import { TUNINGS, tuningNotes, parseNotes, noteName, noteFreq, centsOff } from '../audio/tuner.js';

const IN_TUNE = 4; // cents

export class TunerPanel {
  constructor(el, { tuner, settings, onStart, isPlaying, guarded }) {
    Object.assign(this, { el, tuner, settings, onStart, isPlaying, guarded });
    this.target = null; // locked string index, or null = automatic
    this.heardAt = 0;
    const ticks = [];
    for (let c = -50; c <= 50; c += 10) {
      const a = ((c * 0.9 - 90) * Math.PI) / 180;
      const r = c % 50 === 0 ? 74 : 79;
      ticks.push(`<line x1="${100 + r * Math.cos(a)}" y1="${98 + r * Math.sin(a)}" x2="${100 + 86 * Math.cos(a)}" y2="${98 + 86 * Math.sin(a)}" class="${c === 0 ? 'mid' : ''}"/>`);
    }
    el.innerHTML = `
      <h2>Tuner</h2>
      <div class="row"><label for="tuInst">Instrument</label><select id="tuInst"></select></div>
      <div class="row tu-custom" hidden><label for="tuCustom">Notes</label><input type="text" id="tuCustom" spellcheck="false" autocomplete="off" placeholder="E2 A2 D3 G3 B3 E4" /></div>
      <p class="hint tu-err" hidden>Type notes with their octave, lowest string first, e.g. <b>D2 A2 D3 F#3 A3 D4</b>.</p>
      <div class="tu-face" data-state="idle">
        <svg viewBox="0 0 200 104" aria-hidden="true">${ticks.join('')}<g class="tu-needle"><line x1="100" y1="98" x2="100" y2="20"/></g><circle cx="100" cy="98" r="5"/></svg>
        <div class="tu-note">–</div>
        <div class="tu-msg" role="status">Press Start, then play a string</div>
        <div class="tu-sub"></div>
      </div>
      <div class="tu-strings"></div>
      <div class="tu-actions">
        <button class="small tu-start">Start tuner</button>
        <button class="small tu-tone" title="Play the selected string's note">♪ Hear note</button>
        <label class="dm-field">A4 = <input type="number" id="tuA4" min="400" max="480" step="1" /> Hz</label>
      </div>
      <p class="hint tu-tip"></p>`;
    const q = (s) => el.querySelector(s);
    this.$ = {
      inst: q('#tuInst'), customRow: q('.tu-custom'), custom: q('#tuCustom'), err: q('.tu-err'), face: q('.tu-face'), needle: q('.tu-needle'),
      note: q('.tu-note'), msg: q('.tu-msg'), sub: q('.tu-sub'), strings: q('.tu-strings'), start: q('.tu-start'), tone: q('.tu-tone'), a4: q('#tuA4'), tip: q('.tu-tip'),
    };
    this.$.inst.add(new Option('Chromatic (any note)', 'chromatic'));
    for (const [group, list] of Object.entries(TUNINGS)) {
      const g = document.createElement('optgroup');
      g.label = group;
      for (const [id, [name]] of Object.entries(list)) g.append(new Option(group === 'Bowed strings' || group === name ? name : `${group}: ${name}`, id));
      this.$.inst.append(g);
    }
    this.$.inst.add(new Option('Custom tuning…', 'custom'));
    this.$.inst.onchange = () => {
      settings.set('tuner.tuning', this.$.inst.value);
      this.target = null;
      this.render();
      if (this.$.inst.value === 'custom') this.$.custom.focus();
    };
    this.$.custom.oninput = () => {
      settings.set('tuner.custom', this.$.custom.value);
      this.target = null;
      this.render();
    };
    this.$.a4.onchange = () => {
      const v = Number(this.$.a4.value);
      settings.set('tuner.a4', v >= 400 && v <= 480 ? v : 440);
      this.render();
    };
    this.$.start.onclick = () => (tuner.running ? this.stop() : this.start());
    this.$.tone.onclick = () =>
      guarded(async () => {
        await this.onStart({ mic: false });
        tuner.playTone(noteFreq(this.toneNote(), this.a4));
      });
    this.render();
  }

  get a4() {
    return this.settings.get('tuner.a4');
  }
  get notes() {
    return tuningNotes(this.settings.get('tuner.tuning'), this.settings.get('tuner.custom'));
  }
  toneNote() {
    const notes = this.notes;
    return notes[this.target ?? this.near ?? 0] ?? this.lastMidi ?? 69;
  }

  start() {
    return this.guarded(async () => {
      await this.onStart({ mic: true });
      if (this.el.classList.contains('active')) this.tuner.start(); // the tab may have changed during the mic prompt
      this.near = null;
      this.show(null);
      this.render();
    });
  }

  stop() {
    if (!this.tuner.running) return;
    this.tuner.stop();
    this.show(null);
    this.render();
  }

  render() {
    const $ = this.$;
    const id = this.settings.get('tuner.tuning');
    $.inst.value = id;
    if ($.inst.selectedIndex < 0) $.inst.value = 'guitar';
    $.customRow.hidden = id !== 'custom';
    if (document.activeElement !== $.custom) $.custom.value = this.settings.get('tuner.custom');
    $.err.hidden = id !== 'custom' || !!parseNotes(this.settings.get('tuner.custom'));
    $.a4.value = this.a4;
    $.start.textContent = this.tuner.running ? '■ Stop tuner' : 'Start tuner';
    $.start.classList.toggle('on', this.tuner.running);
    $.strings.innerHTML = '';
    const notes = this.notes;
    if (notes.length) {
      const add = (label, i, title) => {
        const b = document.createElement('button');
        b.className = 'small tu-str' + (this.target === i ? ' on' : '');
        b.dataset.i = i ?? 'auto';
        b.textContent = label;
        b.title = title;
        b.setAttribute('aria-pressed', String(this.target === i));
        b.onclick = () => {
          this.target = i;
          this.render();
        };
        $.strings.append(b);
      };
      add('Auto', null, 'Work out which string you are playing');
      notes.forEach((m, i) => add(noteName(m), i, `Tune only this string (${noteFreq(m, this.a4).toFixed(1)} Hz)`));
    }
    $.tip.textContent = notes.length
      ? 'Auto picks the nearest string. If a string is far out of tune, select it so the tuner aims for the right note.'
      : 'Shows the nearest note to whatever you play or sing.';
    if (!this.tuner.running) this.show(null);
  }

  /** Called every animation frame; reads the pitch about 16 times a second. */
  tick() {
    if (!this.tuner.running) return;
    const now = performance.now();
    if (now - (this.readAt || 0) < 60) return;
    this.readAt = now;
    if (now < this.tuner.mutedUntil) return this.show(null); // our own reference note is sounding
    const f = this.tuner.read(this.settings.get('input.channel'));
    if (f) {
      this.heardAt = now;
      this.show(f);
    } else if (now - this.heardAt > 1500) this.show(null);
  }

  show(freq) {
    const $ = this.$;
    if (!freq) {
      $.face.dataset.state = 'idle';
      $.needle.style.transform = 'rotate(-45deg)';
      $.note.textContent = this.target != null && this.notes[this.target] != null ? noteName(this.notes[this.target]) : '–';
      const text = !this.tuner.running ? 'Press Start, then play a string' : performance.now() < this.tuner.mutedUntil ? '♪ Playing the reference note…' : this.isPlaying() ? 'Stop the loop and metronome for a clean reading' : 'Listening… play one string';
      if ($.msg.textContent !== text) $.msg.textContent = text;
      $.sub.textContent = '';
      this._mark(null);
      return;
    }
    const notes = this.notes;
    const heard = Math.round(69 + 12 * Math.log2(freq / this.a4));
    this.lastMidi = heard;
    let i = this.target;
    if (i == null && notes.length) i = notes.reduce((b, m, k) => (Math.abs(centsOff(freq, m, this.a4)) < Math.abs(centsOff(freq, notes[b], this.a4)) ? k : b), 0);
    this.near = notes.length ? i : null;
    const midi = notes.length ? notes[i] : heard;
    const cents = centsOff(freq, midi, this.a4);
    const ok = Math.abs(cents) <= IN_TUNE;
    $.face.dataset.state = ok ? 'ok' : cents < 0 ? 'flat' : 'sharp';
    $.needle.style.transform = `rotate(${Math.max(-50, Math.min(50, cents)) * 0.9}deg)`;
    $.note.textContent = noteName(midi);
    const off = Math.abs(cents) >= 100 ? `${(Math.abs(cents) / 100).toFixed(1)} semitones` : `${Math.round(Math.abs(cents))} cents`;
    const text = ok ? '✓ In tune' : cents < 0 ? `♭ ${off} flat: tighten` : `♯ ${off} sharp: loosen`;
    if ($.msg.textContent !== text) $.msg.textContent = text;
    $.sub.textContent = `${freq.toFixed(1)} Hz${heard !== midi ? ` · hearing ${noteName(heard)}` : ''}`;
    this._mark(this.near, ok);
  }

  /** Highlight the string being heard. */
  _mark(i, ok = false) {
    for (const b of this.$.strings.children) {
      const hit = i != null && b.dataset.i === String(i);
      b.classList.toggle('near', hit);
      b.classList.toggle('ok', hit && ok);
    }
  }
}
