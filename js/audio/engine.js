// Owns the AudioContext and the main mix buses.
//
//   loopBus  ─┐
//   clickBus ─┼─> master ─> speakers
//   monitor  ─┘
//
// A future sequencer gets its own bus here.

export class Engine {
  constructor() {
    this.ctx = null;
    this._init = null;
  }

  async init() {
    if (!this._init) this._init = this._create();
    await this._init;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    return this;
  }

  async _create() {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    // loopBus is used by the looper for click-free stop fades; loopVol is the user's loop volume.
    this.loopVol = ctx.createGain();
    this.loopVol.connect(this.master);
    this.loopBus = ctx.createGain();
    this.loopBus.connect(this.loopVol);
    this.clickBus = ctx.createGain();
    this.clickBus.connect(this.master);
  }

  get ready() {
    return !!this.ctx && this.ctx.state === 'running';
  }
  get now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }
  get sampleRate() {
    return this.ctx.sampleRate;
  }
  /** Seconds between "scheduled at time t" and "comes out of the speakers". */
  get outputLatency() {
    if (!this.ctx) return 0;
    return (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
  }
}
