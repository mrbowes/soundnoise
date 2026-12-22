// Web MIDI input (Chrome). Any connected device works: a USB keyboard, a MIDI foot controller…
//
// Default: the keyboard's sustain pedal (CC 64) acts as the main looper pedal.
// Every action can be re-assigned with "Learn": press Learn, then press the key/pedal/pad.

export const MIDI_ACTIONS = {
  pedal: 'Main pedal (tap/double/hold)',
  record: 'Rec / Play / Dub',
  stop: 'Stop',
  undo: 'Undo',
  redo: 'Redo',
  clear: 'Clear (hold 1s)',
  metronome: 'Metronome on/off',
  tapTempo: 'Tap tempo',
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function describeBinding(b) {
  if (!b) return '—';
  if (b.type === 'cc') return b.num === 64 ? 'CC 64 (sustain pedal)' : `CC ${b.num}`;
  return `Note ${NOTE_NAMES[b.num % 12]}${Math.floor(b.num / 12) - 1}`;
}

export class Midi {
  constructor(settings, onAction) {
    this.settings = settings;
    this.onAction = onAction; // (action, isDown) => void
    this.access = null;
    this.learning = null;
    this.ccState = new Map();
    this.onChange = null; // UI refresh
    this.onMessage = null; // UI activity indicator
    this.noteHandler = null; // when an instrument is the input, keys play it: (note, velocity, isDown) => void
  }

  get supported() {
    return !!navigator.requestMIDIAccess;
  }

  async init() {
    if (!this.supported || this.access) return !!this.access;
    this.access = await navigator.requestMIDIAccess();
    const attach = () => {
      for (const input of this.access.inputs.values()) input.onmidimessage = (e) => this._onMessage(e.data);
      this.onChange?.();
    };
    this.access.onstatechange = attach;
    attach();
    return true;
  }

  get inputNames() {
    return this.access ? [...this.access.inputs.values()].filter((i) => i.state === 'connected').map((i) => i.name) : [];
  }

  learn(action) {
    this.learning = this.learning === action ? null : action;
    this.onChange?.();
  }

  unbind(action) {
    const map = { ...this.settings.get('midi.map') };
    delete map[action];
    this.settings.set('midi.map', map);
    this.onChange?.();
  }

  _onMessage(data) {
    const [status, d1, d2 = 0] = data;
    const type = status & 0xf0;
    let ev = null;
    if (type === 0x90 && d2 > 0) ev = { type: 'note', num: d1, down: true, vel: d2 / 127 };
    else if (type === 0x80 || (type === 0x90 && d2 === 0)) ev = { type: 'note', num: d1, down: false };
    else if (type === 0xb0) {
      const down = d2 >= 64;
      if (this.ccState.get(d1) === down) return; // only act on transitions (pedals send streams)
      this.ccState.set(d1, down);
      ev = { type: 'cc', num: d1, down };
    }
    if (!ev) return;
    this.onMessage?.(ev);

    if (this.learning && ev.down) {
      const map = { ...this.settings.get('midi.map') };
      for (const k of Object.keys(map)) if (map[k]?.type === ev.type && map[k]?.num === ev.num) delete map[k];
      map[this.learning] = { type: ev.type, num: ev.num };
      this.settings.set('midi.map', map);
      this.learning = null;
      this.onChange?.();
      return;
    }
    // Instrument input: keys play notes instead of triggering looper actions (pedals/CCs still work).
    if (ev.type === 'note' && this.noteHandler) {
      this.noteHandler(ev.num, ev.vel ?? 0, ev.down);
      return;
    }
    const map = this.settings.get('midi.map') || {};
    for (const [action, b] of Object.entries(map)) {
      if (b && b.type === ev.type && b.num === ev.num) this.onAction(action, ev.down);
    }
  }
}
