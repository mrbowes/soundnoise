// Owns the AudioContext and the main mix buses.
//
//   loopBus  ─┐
//   clickBus ─┼─> master ─> speakers
//   monitor  ─┘
//
// A future sequencer gets its own bus here.

export const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export class Engine {
  constructor() {
    this.ctx = null;
    this._init = null;
    this._primed = false;
  }

  _context() {
    if (!this.ctx) this.ctx = new AudioContext({ latencyHint: 'interactive' });
    return this.ctx;
  }

  /**
   * Must run synchronously inside a tap/click/keypress. iPhone (every browser there uses
   * Safari's engine) only lets audio start during the gesture itself, not after an await.
   */
  unlock() {
    const ctx = this._context();
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    if (!this._primed) {
      // A one-sample silent sound started inside the gesture fully wakes up iOS audio.
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      src.connect(ctx.destination);
      src.start(0);
      this._primed = true;
      this.setSession('playback');
    }
  }

  /**
   * iPhone mutes web audio when the ring/silent switch is on, unless the page says it is
   * a "playback" app. Safari 17+ has an API for that; older iOS gets a silent looping
   * <audio> element, a long-standing workaround with the same effect.
   */
  setSession(type) {
    if (navigator.audioSession) {
      try {
        navigator.audioSession.type = type;
      } catch {}
      return;
    }
    if (IS_IOS && type === 'playback' && !this._silentEl) {
      const el = document.createElement('audio');
      el.setAttribute('x-webkit-airplay', 'deny');
      el.loop = true;
      el.src = SILENT_WAV;
      el.play().catch(() => {});
      this._silentEl = el;
    }
  }

  async init() {
    if (!this._init) this._init = this._create();
    await this._init;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    return this;
  }

  async _create() {
    const ctx = this._context();
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
    this.master = ctx.createGain();
    // Safety limiter: only acts on peaks near full scale, so loop + drums + synth never clip harshly.
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2;
    this.limiter.knee.value = 2;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.12;
    this.master.connect(this.limiter).connect(ctx.destination);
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

// 0.1 s of silence as a WAV data URL (8 kHz, 8-bit mono) for the iOS silent-switch workaround.
const SILENT_WAV = (() => {
  const n = 800;
  const b = new Uint8Array(44 + n);
  const v = new DataView(b.buffer);
  const str = (o, t) => [...t].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n, true);
  str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  str(36, 'data');
  v.setUint32(40, n, true);
  b.fill(128, 44);
  let bin = '';
  b.forEach((x) => (bin += String.fromCharCode(x)));
  return 'data:audio/wav;base64,' + btoa(bin);
})();
