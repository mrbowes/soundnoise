// User settings, saved in localStorage (small, synchronous). Loop audio lives in IndexedDB (storage.js).

const KEY = 'soundnoise.settings.v1';

const DEFAULTS = {
  bpm: 100,
  sig: '4/4',
  bars: 4,
  mode: 'bar', // 'bar' | 'free'
  countIn: 1, // bars of count-in before recording (bar mode, from silence)
  metronome: {
    enabled: true,
    sound: 'stick',
    volume: 0.7,
    duringPlayback: true, // keep clicking while the loop plays
  },
  input: {
    deviceId: '',
    channel: 'mix', // 'mix' | 'left' | 'right'
    gain: 1,
    monitor: false,
  },
  latencyMs: null, // null = automatic estimate; number = calibrated/manual
  loopVolume: 0.9,
  theme: 'modern', // 'modern' | 'studio'
  edit: {
    snap: '16', // '16' = snap moves to 16th notes, 'off' = free
  },
  tuner: {
    tuning: 'guitar', // preset id, 'chromatic' or 'custom'
    custom: 'E2 A2 D3 G3 B3 E4',
    a4: 440, // reference pitch in Hz
  },
  export: {
    includeClick: false, // mix the metronome / drum groove into downloads
  },
  midi: {
    map: {
      pedal: { type: 'cc', num: 64 }, // sustain pedal plugged into the keyboard = foot pedal
    },
  },
};

function merge(base, over) {
  if (!over || typeof over !== 'object') return structuredClone(base);
  const out = Array.isArray(base) ? [] : {};
  for (const k of new Set([...Object.keys(base), ...Object.keys(over)])) {
    const b = base[k];
    const o = over[k];
    if (b && typeof b === 'object' && !Array.isArray(b) && o && typeof o === 'object') out[k] = merge(b, o);
    else out[k] = o === undefined ? structuredClone(b) : o;
  }
  return out;
}

export class Settings {
  constructor() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY));
    } catch {}
    this.data = merge(DEFAULTS, saved);
    this.listeners = new Set();
  }
  get(path) {
    return path.split('.').reduce((o, k) => (o == null ? o : o[k]), this.data);
  }
  set(path, value) {
    const keys = path.split('.');
    let o = this.data;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)] = value;
    this.save();
    for (const fn of this.listeners) fn(path, value);
  }
  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {}
  }
  onChange(fn) {
    this.listeners.add(fn);
  }
}
