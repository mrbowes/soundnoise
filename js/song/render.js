// Render a song's arrangement to stereo audio (for playback and the WAV download).
//
// Each part is broken into components (every recorded layer, plus its drum and synth
// patterns), rendered once to a stereo loop and cached until the part changes. Each block
// then adds the components it doesn't switch off, once per repeat, at its start bar.

const cache = new Map(); // `${partId}:${version}:${sr}` -> components

function resample(data, from, to, length) {
  if (from === to && data.length === length) return data;
  const out = new Float32Array(length);
  const ratio = from / to;
  for (let i = 0; i < length; i++) {
    const x = i * ratio;
    const j = Math.floor(x);
    const f = x - j;
    out[i] = (data[j] || 0) * (1 - f) + (data[j + 1] || 0) * f;
  }
  return out;
}

/** One recorded layer with its edits (offset, reverse, pan, volume) as a stereo loop. */
function layerStereo(l, length, sr, gain) {
  const L = new Float32Array(length);
  const R = new Float32Array(length);
  if (!gain) return [L, R];
  const x = (((l.pan || 0) + 1) * Math.PI) / 4; // same equal-power law as live playback
  const gl = gain * Math.cos(x);
  const gr = gain * Math.sin(x);
  const src = l.reversed ? l.data.slice().reverse() : l.data;
  const off = Math.round((l.offsetFrac || 0) * length);
  for (let i = 0; i < length; i++) {
    let j = (i - off) % length;
    if (j < 0) j += length;
    const v = src[j];
    L[i] = v * gl;
    R[i] = v * gr;
  }
  return [L, R];
}

/** Frames per bar at the song's tempo. */
const barFrames = (spb, beats, sr) => spb * beats * sr;

/**
 * Components of one part: [{ key, label, L, R }], each exactly one part-loop long.
 * `instruments` = { drums, synth } (their renderWith(state, opts) is used).
 */
export async function partComponents(part, { sr, spb, beats, instruments, bars }) {
  const key = `${part.id}:${part.version}:${sr}:${spb.toFixed(6)}`;
  if (cache.has(key)) return cache.get(key);
  const length = Math.round(bars * barFrames(spb, beats, sr));
  const comps = [];
  const sess = part.session;
  if (sess) {
    const anySolo = sess.layers.some((l) => l.solo);
    for (const l of sess.layers) {
      const gain = l.muted || (anySolo && !l.solo) ? 0 : l.volume ?? 1;
      const data = resample(l.data, sess.sampleRate, sr, length);
      const [L, R] = layerStereo({ ...l, data }, length, sr, gain);
      comps.push({ key: l.uid || l.name, label: l.name, L, R });
    }
  }
  for (const id of ['drums', 'synth']) {
    const st = part[id];
    if (!st || !st.enabled || st.muted) continue;
    const mono = await instruments[id].renderWith(st, { bars, spb, length, sampleRate: sr });
    comps.push({ key: id, label: id === 'drums' ? 'Drums' : 'Synth', L: mono, R: mono });
  }
  for (const k of cache.keys()) if (k.startsWith(`${part.id}:`)) cache.delete(k);
  cache.set(key, comps);
  return comps;
}

/**
 * Render the arrangement. Returns { L, R, sampleRate, frames, blocks: [{ start, end, item }] }.
 * `layout` comes from SongStore.layout(); times in the result are in frames.
 */
export async function renderSong(layout, { sr, spb, beats, instruments, partBars, onProgress }) {
  const bf = barFrames(spb, beats, sr);
  const totalBars = layout.reduce((n, it) => n + it.totalBars, 0);
  const frames = Math.max(1, Math.round(totalBars * bf));
  const L = new Float32Array(frames + Math.round(sr * 0.5));
  const R = new Float32Array(L.length);
  const blocks = [];
  let k = 0;
  for (const it of layout) {
    const comps = await partComponents(it.part, { sr, spb, beats, instruments, bars: partBars(it.part) });
    const len = Math.round(it.bars * bf);
    const start = Math.round(it.startBar * bf);
    for (let r = 0; r < it.block.repeats; r++) {
      const o = start + r * len;
      for (const c of comps) {
        if (it.block.off.includes(c.key)) continue;
        for (let i = 0; i < len && o + i < L.length; i++) {
          L[o + i] += c.L[i];
          R[o + i] += c.R[i];
        }
      }
    }
    blocks.push({ start, end: start + it.block.repeats * len, item: it });
    onProgress?.(++k / layout.length);
  }
  return { L: L.subarray(0, frames), R: R.subarray(0, frames), sampleRate: sr, frames, blocks };
}

/** Scale down if the mix would clip (for the WAV download). */
export function normalize([L, R]) {
  let peak = 0;
  for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  if (peak <= 0.99) return [L, R];
  const g = 0.99 / peak;
  return [L.map((x) => x * g), R.map((x) => x * g)];
}
