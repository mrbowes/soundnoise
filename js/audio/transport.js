// The shared musical clock.
//
// Beat i happens at audio time  T0 + i * spb  (i can be negative: count-in).
// Every ~20ms, tick() emits beats that fall inside the look-ahead window, so they can be
// scheduled sample-accurately on the audio clock. The metronome is just one listener;
// a future sequencer subscribes the same way (and can subdivide using beat.time + spb).

export const SIGNATURES = {
  '2/4': { beats: 2, groups: [0] },
  '3/4': { beats: 3, groups: [0] },
  '4/4': { beats: 4, groups: [0] },
  '5/4': { beats: 5, groups: [0, 3] },
  '6/8': { beats: 6, groups: [0, 3] },
  '7/8': { beats: 7, groups: [0, 2, 4] },
  '12/8': { beats: 12, groups: [0, 3, 6, 9] },
};

export class Transport {
  constructor(engine) {
    this.engine = engine;
    this.bpm = 100;
    this.sigName = '4/4';
    this.sig = SIGNATURES['4/4'];
    this.spb = 60 / this.bpm;
    this.locked = false; // tempo is fixed while a loop exists
    this.running = false;
    this.T0 = 0;
    this.next = 0;
    this.lastScheduled = -Infinity;
    this.listeners = new Set();
  }

  onBeat(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get barLen() {
    return this.spb * this.sig.beats;
  }

  setSignature(name) {
    if (this.locked || !SIGNATURES[name]) return;
    this.sigName = name;
    this.sig = SIGNATURES[name];
  }

  setTempo(bpm) {
    if (this.locked) return;
    const newSpb = 60 / bpm;
    if (this.running) {
      // Keep the phase continuous when the tempo changes mid-play.
      const now = this.engine.now;
      const b = (now - this.T0) / this.spb;
      this.T0 = now - b * newSpb;
    }
    this.bpm = bpm;
    this.spb = newSpb;
  }

  /** Fix the beat length to exactly fit a recorded loop. */
  lock(spb) {
    this.locked = true;
    this.spb = spb;
    this.bpm = 60 / spb;
  }

  unlock() {
    this.locked = false;
  }

  start(T0, startIndex = 0) {
    this.T0 = T0;
    this.next = startIndex;
    this.lastScheduled = -Infinity;
    this.running = true;
  }

  /** Re-anchor a running (or stopped) clock without re-emitting beats already scheduled. */
  anchor(T0, spb = this.spb) {
    this.T0 = T0;
    this.spb = spb;
    const from = Math.max(this.engine.now, this.lastScheduled + 0.03);
    this.next = Math.ceil((from - T0) / spb - 1e-9);
    this.running = true;
  }

  stop() {
    this.running = false;
  }

  beatTime(i) {
    return this.T0 + i * this.spb;
  }

  /** Beat position (float) at audio time t. */
  beatAt(t) {
    return (t - this.T0) / this.spb;
  }

  tick(now, lookahead = 0.12) {
    while (this.running && this.beatTime(this.next) < now + lookahead) {
      const i = this.next++;
      const time = this.beatTime(i);
      if (time < now - 0.03) continue; // too late to play
      this.lastScheduled = time;
      const n = this.sig.beats;
      const beatInBar = ((i % n) + n) % n;
      const accent = beatInBar === 0 ? 2 : this.sig.groups.includes(beatInBar) ? 1 : 0;
      const beat = { index: i, time, beatInBar, bar: Math.floor(i / n), countIn: i < 0, accent, spb: this.spb, sig: this.sig };
      for (const fn of this.listeners) fn(beat);
    }
  }
}
