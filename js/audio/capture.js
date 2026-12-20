// Main-thread side of the capture worklet.
//
// Keeps a rolling few seconds of input history at all times, so a take can start
// slightly in the past (e.g. you hit Record a hair after beat one).
// A "session" collects every chunk from a given capture time until it is ended.

export class Capture {
  constructor(engine) {
    this.engine = engine;
    this.node = null;
    this.history = [];
    this.historySec = 3;
    this.sessions = new Set();
    this.level = 0;
  }

  init() {
    if (this.node) return;
    const ctx = this.engine.ctx;
    this.node = new AudioWorkletNode(ctx, 'capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers', // mono sources are copied to both L and R
    });
    // Keep the node pulled by the graph, silently.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    this.node.connect(sink).connect(ctx.destination);
    this.node.port.onmessage = (e) => this._onMessage(e.data);
  }

  setChannelMode(mode) {
    this.node?.port.postMessage({ type: 'mode', value: mode });
  }

  _onMessage(msg) {
    if (msg.type === 'level') {
      this.level = Math.max(msg.peak, this.level * 0.85);
      return;
    }
    const chunk = { frame: msg.frame, data: msg.data };
    this.history.push(chunk);
    const keepFrom = chunk.frame - this.historySec * this.engine.sampleRate;
    while (this.history.length && this.history[0].frame + this.history[0].data.length < keepFrom) this.history.shift();
    for (const s of this.sessions) s.chunks.push(chunk);
  }

  /** Start collecting from capture-clock time `fromTime` (seconds; may be slightly in the past). */
  begin(fromTime) {
    const fromFrame = fromTime * this.engine.sampleRate;
    const session = { chunks: this.history.filter((c) => c.frame + c.data.length > fromFrame) };
    this.sessions.add(session);
    return session;
  }

  end(session) {
    if (session) this.sessions.delete(session);
  }

  /** Copy captured audio for [fromFrame, fromFrame+length) into a new array (missing parts stay silent). */
  static extract(chunks, fromFrame, length) {
    const out = new Float32Array(length);
    for (const c of chunks) {
      const start = c.frame - fromFrame;
      const n = c.data.length;
      if (start + n <= 0 || start >= length) continue;
      const i0 = Math.max(0, -start);
      const i1 = Math.min(n, length - start);
      out.set(c.data.subarray(i0, i1), start + i0);
    }
    return out;
  }
}
