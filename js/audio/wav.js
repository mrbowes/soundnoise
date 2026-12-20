// Mix layers (with their edits) and encode a 16-bit stereo WAV.

/**
 * @param layers  looper layers (data = original recording; edits applied here)
 * @param length  loop length in frames
 * @param opts    { sampleRate, gainOf(layer), click: Float32Array|null }
 * @returns {[Float32Array, Float32Array]} left, right
 */
export function mixLayers(layers, length, { sampleRate, gainOf, click = null }) {
  const L = new Float32Array(length);
  const R = new Float32Array(length);
  if (click) {
    L.set(click);
    R.set(click);
  }
  for (const l of layers) {
    const g = gainOf(l);
    if (!g || !l.data) continue;
    // Same equal-power law as the StereoPanner used for live playback (mono input).
    const x = ((l.pan + 1) * Math.PI) / 4;
    const gl = g * Math.cos(x);
    const gr = g * Math.sin(x);
    const src = l.reversed ? l.data.slice().reverse() : l.data;
    const off = Math.round((l.offset || 0) * sampleRate);
    for (let i = 0; i < length; i++) {
      let j = (i - off) % length;
      if (j < 0) j += length;
      const s = src[j];
      L[i] += s * gl;
      R[i] += s * gr;
    }
  }
  let peak = 0;
  for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  if (peak > 0.99) {
    const k = 0.99 / peak;
    for (let i = 0; i < length; i++) {
      L[i] *= k;
      R[i] *= k;
    }
  }
  return [L, R];
}

export function encodeWav([left, right], sampleRate) {
  const n = left.length;
  const buf = new ArrayBuffer(44 + n * 4);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 4, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 2, true); // stereo
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 4, true);
  v.setUint16(32, 4, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 4, true);
  const pcm = (x) => {
    x = Math.max(-1, Math.min(1, x));
    return x < 0 ? x * 0x8000 : x * 0x7fff;
  };
  for (let i = 0; i < n; i++) {
    v.setInt16(44 + i * 4, pcm(left[i]), true);
    v.setInt16(46 + i * 4, pcm(right[i]), true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}
