// Plays a rendered song: start from any point, stop, or loop one block.

export class SongPlayer extends EventTarget {
  constructor(engine) {
    super();
    this.engine = engine;
    this.render = null; // { L, R, sampleRate, frames, blocks }
    this.buffer = null;
    this.src = null;
    this.startedAt = 0;
    this.offset = 0;
    this.loop = null; // { start, end } in seconds
  }

  get playing() {
    return !!this.src;
  }
  get duration() {
    return this.render ? this.render.frames / this.render.sampleRate : 0;
  }

  setRender(r) {
    const wasPlaying = this.playing;
    const pos = this.position;
    this.stop();
    this.render = r;
    const ctx = this.engine.ctx;
    this.buffer = ctx.createBuffer(2, r.frames, r.sampleRate);
    this.buffer.copyToChannel(r.L, 0);
    this.buffer.copyToChannel(r.R, 1);
    if (wasPlaying) this.play(Math.min(pos, this.duration - 0.01));
  }

  /** Current position in seconds (what you hear). */
  get position() {
    if (!this.src) return this.offset;
    const t = this.engine.now - this.engine.outputLatency - this.startedAt;
    if (this.loop) {
      const { start, end } = this.loop;
      const p = this.offset + Math.max(0, t);
      return p < end ? p : start + ((p - start) % (end - start));
    }
    return Math.min(this.duration, this.offset + Math.max(0, t));
  }

  play(from = 0, loop = null) {
    if (!this.buffer) return;
    this.stop(false);
    const ctx = this.engine.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    this.loop = loop;
    if (loop) {
      src.loop = true;
      src.loopStart = loop.start;
      src.loopEnd = loop.end;
      if (from < loop.start || from >= loop.end) from = loop.start;
    }
    src.connect(this.engine.master);
    const when = ctx.currentTime + 0.05;
    src.start(when, from);
    src.onended = () => {
      if (this.src === src) {
        this.src = null;
        this.offset = 0;
        this.dispatchEvent(new Event('change'));
      }
    };
    this.src = src;
    this.startedAt = when;
    this.offset = from;
    this.dispatchEvent(new Event('change'));
  }

  stop(notify = true) {
    if (this.src) {
      const pos = this.position;
      const s = this.src;
      this.src = null;
      try {
        s.stop();
      } catch {}
      this.offset = pos;
    }
    if (notify) this.dispatchEvent(new Event('change'));
  }

  seek(sec) {
    if (this.playing) this.play(sec, this.loop);
    else this.offset = sec;
    this.dispatchEvent(new Event('change'));
  }
}
