// Runs on the audio thread. Streams the input to the main thread in chunks,
// each stamped with the audio-clock frame of its first sample, so the main
// thread can place every sample exactly on the loop timeline.

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mode = 'mix'; // 'mix' | 'left' | 'right'
    this.size = 1024;
    this.buf = new Float32Array(this.size);
    this.n = 0;
    this.startFrame = 0;
    this.peak = 0;
    this.blocks = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.type === 'mode') this.mode = e.data.value;
    };
  }

  process(inputs) {
    const input = inputs[0] || [];
    const L = input[0];
    const R = input[1];
    const frames = L ? L.length : 128;
    for (let i = 0; i < frames; i++) {
      if (this.n === 0) this.startFrame = currentFrame + i;
      let s = 0;
      if (L) {
        if (!R || this.mode === 'left') s = L[i];
        else if (this.mode === 'right') s = R[i];
        else s = (L[i] + R[i]) * 0.5;
      }
      this.buf[this.n++] = s;
      const a = s < 0 ? -s : s;
      if (a > this.peak) this.peak = a;
      if (this.n === this.size) {
        this.port.postMessage({ type: 'chunk', frame: this.startFrame, data: this.buf }, [this.buf.buffer]);
        this.buf = new Float32Array(this.size);
        this.n = 0;
      }
    }
    if (++this.blocks >= 8) {
      this.port.postMessage({ type: 'level', peak: this.peak });
      this.peak = 0;
      this.blocks = 0;
    }
    return true;
  }
}

registerProcessor('capture', CaptureProcessor);
