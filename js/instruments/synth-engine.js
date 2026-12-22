// Subtractive synth voice: 2 oscillators → low-pass filter (with envelope) → amp ADSR.
// Works in any AudioContext (live or offline), so bounce/export sound identical to playback.

export const WAVES = { sawtooth: 'Saw', square: 'Square', triangle: 'Tri', sine: 'Sine' };

export const SYNTH_PRESETS = {
  lead: { name: 'Lead', mode: 'mono', wave: 'sawtooth', detune: 8, cutoff: 2600, res: 5, envAmt: 1.6, attack: 0.005, decay: 0.25, sustain: 0.7, release: 0.15, glide: 0.06 },
  bass: { name: 'Bass', mode: 'mono', wave: 'square', detune: 4, cutoff: 650, res: 7, envAmt: 2.4, attack: 0.003, decay: 0.18, sustain: 0.45, release: 0.08, glide: 0.04 },
  pluck: { name: 'Pluck', mode: 'poly', wave: 'sawtooth', detune: 6, cutoff: 900, res: 3, envAmt: 3.5, attack: 0.002, decay: 0.28, sustain: 0, release: 0.25, glide: 0 },
  keys: { name: 'Keys', mode: 'poly', wave: 'triangle', detune: 3, cutoff: 3200, res: 1, envAmt: 1, attack: 0.004, decay: 0.7, sustain: 0.35, release: 0.35, glide: 0 },
  pad: { name: 'Pad', mode: 'poly', wave: 'sawtooth', detune: 14, cutoff: 1400, res: 2, envAmt: 0.6, attack: 0.45, decay: 0.6, sustain: 0.8, release: 0.9, glide: 0 },
  soft: { name: 'Soft', mode: 'poly', wave: 'sine', detune: 0, cutoff: 5000, res: 0.5, envAmt: 0.2, attack: 0.02, decay: 0.4, sustain: 0.6, release: 0.4, glide: 0 },
};

export const MAX_POLY = 8;

export const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);

/**
 * Start a voice at time t. Returns { release(time), stopNow(), glideTo(midi, time) }.
 * `from` (optional MIDI note) makes the pitch slide in from there (mono glide).
 */
export function startVoice(ctx, out, p, midi, t, vel = 0.8, from = null) {
  const f = midiToFreq(midi);
  const peak = 0.28 * vel;
  const o1 = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  o1.type = o2.type = p.wave;
  o2.detune.value = p.detune;
  for (const o of [o1, o2]) {
    if (from != null && p.glide > 0) {
      o.frequency.setValueAtTime(midiToFreq(from), t);
      o.frequency.exponentialRampToValueAtTime(f, t + p.glide);
    } else o.frequency.setValueAtTime(f, t);
  }
  const mix = ctx.createGain();
  mix.gain.value = 0.5;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = p.res;
  const base = Math.min(18000, p.cutoff);
  const top = Math.min(18000, base * (1 + p.envAmt * 3));
  filter.frequency.setValueAtTime(top, t);
  filter.frequency.setTargetAtTime(base, t + p.attack, Math.max(0.01, p.decay / 3));
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, t);
  amp.gain.linearRampToValueAtTime(peak, t + p.attack);
  amp.gain.setTargetAtTime(peak * p.sustain, t + p.attack, Math.max(0.01, p.decay / 3));
  o1.connect(mix);
  o2.connect(mix);
  mix.connect(filter).connect(amp).connect(out);
  o1.start(t);
  o2.start(t);
  let released = false;
  const voice = {
    midi,
    start: t,
    release(time) {
      if (released) return;
      released = true;
      const rt = Math.max(time, t + 0.005);
      if (amp.gain.cancelAndHoldAtTime) amp.gain.cancelAndHoldAtTime(rt);
      else {
        // Older Safari: no cancelAndHold, so restart the release from the sustain level.
        amp.gain.cancelScheduledValues(rt);
        amp.gain.setValueAtTime(rt - t < p.attack ? peak : peak * p.sustain, rt);
      }
      amp.gain.setTargetAtTime(0, rt, Math.max(0.005, p.release / 3));
      const end = rt + p.release * 2 + 0.05;
      o1.stop(end);
      o2.stop(end);
    },
    stopNow() {
      voice.release(ctx.currentTime);
    },
    /** Mono legato: slide this voice to a new pitch without retriggering. */
    glideTo(m, time) {
      voice.midi = m;
      for (const o of [o1, o2]) {
        o.frequency.cancelScheduledValues(time);
        o.frequency.setTargetAtTime(midiToFreq(m), time, Math.max(0.002, p.glide / 3));
      }
    },
  };
  return voice;
}
