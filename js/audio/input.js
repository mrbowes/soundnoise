// Microphone / audio-interface input.
//
//   mic ─> inputGain ─┬─> capture worklet (recording)
//                     └─> monitorGain ─> master (hear yourself; off by default)
//
// Browser voice processing (echo cancellation, noise suppression, auto gain) is turned
// off: it is designed for calls and wrecks instruments and timing.

export class Input {
  constructor(engine, capture) {
    this.engine = engine;
    this.capture = capture;
    this.stream = null;
    this.source = null;
    this.gainNode = null;
    this.monitorGain = null;
    this.deviceId = '';
    this.label = '';
    this.channelCount = 1;
    this.inputLatency = 0;
    this.onEnded = null;
  }

  get active() {
    return !!this.stream;
  }

  _ensureNodes() {
    if (this.gainNode) return;
    const ctx = this.engine.ctx;
    this.gainNode = ctx.createGain();
    if (this.captureOn !== false) this.gainNode.connect(this.capture.node);
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = 0;
    this.gainNode.connect(this.monitorGain).connect(this.engine.master);
  }

  async enable(deviceId = '') {
    this._ensureNodes();
    const audio = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
      latency: { ideal: 0 },
    };
    // iPhone: recording needs the play-and-record audio session (it still ignores the silent switch).
    if (navigator.audioSession) {
      try {
        navigator.audioSession.type = 'play-and-record';
      } catch {}
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...audio, deviceId: { exact: deviceId } } : audio });
    } catch (err) {
      if (!deviceId || err.name === 'NotAllowedError') throw err;
      // Saved device no longer present: fall back to the default input.
      stream = await navigator.mediaDevices.getUserMedia({ audio });
    }
    this.disable();
    const ctx = this.engine.ctx;
    this.stream = stream;
    this.source = ctx.createMediaStreamSource(stream);
    this.source.connect(this.gainNode);
    const track = stream.getAudioTracks()[0];
    const s = track.getSettings();
    this.deviceId = s.deviceId || deviceId;
    this.channelCount = s.channelCount || 1;
    this.inputLatency = typeof s.latency === 'number' ? s.latency : 0;
    this.label = track.label;
    track.onended = () => {
      this.disable();
      this.onEnded?.();
    };
  }

  disable() {
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  async listDevices() {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput');
  }

  /** Whether the mic feeds the recorder (off while an instrument is the input). */
  setCaptureEnabled(on) {
    if (this.captureOn === on) return;
    this.captureOn = on;
    if (!this.gainNode) return;
    if (on) this.gainNode.connect(this.capture.node);
    else this.gainNode.disconnect(this.capture.node);
  }

  setGain(v) {
    if (this.gainNode) this.gainNode.gain.setTargetAtTime(v, this.engine.now, 0.01);
  }

  setMonitor(on) {
    if (this.monitorGain) this.monitorGain.gain.setTargetAtTime(on ? 1 : 0, this.engine.now, 0.01);
  }
}
