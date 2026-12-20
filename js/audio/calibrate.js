// Round-trip latency calibration: play clicks out of the speakers, listen for them on the
// input, and measure the delay. Needs speakers (not headphones) and the mic able to hear them.

import { Capture } from './capture.js';
import { sleep } from '../util.js';

export async function calibrate(engine, capture, { count = 6, gap = 0.5 } = {}) {
  const ctx = engine.ctx;
  const sr = ctx.sampleRate;
  const start = ctx.currentTime + 0.4;
  const pre = 0.1;
  const session = capture.begin(start - pre);

  const times = [];
  for (let i = 0; i < count; i++) {
    const t = start + i * gap;
    times.push(t);
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.value = 1000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.8, t + 0.0005);
    g.gain.setValueAtTime(0.8, t + 0.008);
    g.gain.linearRampToValueAtTime(0, t + 0.009);
    osc.connect(g).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.02);
  }
  await sleep((pre + count * gap + 0.6) * 1000 + (start - ctx.currentTime) * 1000);
  capture.end(session);

  const f0 = Math.round((start - pre) * sr);
  const data = Capture.extract(session.chunks, f0, Math.round((pre + count * gap + 0.4) * sr));

  // Noise floor from the silence before the first click.
  let noise = 0;
  for (let i = 0; i < Math.round(pre * 0.8 * sr); i++) noise = Math.max(noise, Math.abs(data[i]));

  const results = [];
  for (const t of times) {
    const w0 = Math.round(t * sr) - f0;
    const w1 = Math.min(data.length, w0 + Math.round(0.3 * sr));
    let max = 0;
    for (let i = w0; i < w1; i++) max = Math.max(max, Math.abs(data[i]));
    if (max < Math.max(noise * 4, 0.005)) continue;
    const thr = Math.max(max * 0.35, noise * 3);
    for (let i = w0; i < w1; i++) {
      if (Math.abs(data[i]) >= thr) {
        results.push((i - w0) / sr);
        break;
      }
    }
  }
  if (results.length < Math.ceil(count / 2)) {
    throw new Error("Couldn't hear the test clicks. Turn your speakers up (not headphones) and try again.");
  }
  results.sort((a, b) => a - b);
  const median = results[Math.floor(results.length / 2)];
  const spread = results.at(-1) - results[0];
  if (spread > 0.012) throw new Error(`Measurements were inconsistent (±${Math.round(spread * 500)} ms). Try again in a quieter room.`);
  return { latency: median, spread, samples: results };
}
