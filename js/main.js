// Wires the UI, controls (pointer / keyboard / MIDI) and the audio engine together.

import { FEATURES, EDITION, VERSION } from './config.js';
import { Settings } from './settings.js';
import { Engine } from './audio/engine.js';
import { Capture } from './audio/capture.js';
import { Input } from './audio/input.js';
import { Transport, SIGNATURES } from './audio/transport.js';
import { Metronome, SOUNDS, renderClickTrack } from './audio/metronome.js';
import { calibrate } from './audio/calibrate.js';
import { mixLayers, encodeWav } from './audio/wav.js';
import { Looper } from './looper.js';
import { PedalGesture, HoldGesture, bindPointer } from './controls/gestures.js';
import { Midi, MIDI_ACTIONS, describeBinding } from './controls/midi.js';
import * as storage from './storage.js';
import { startTicker } from './ticker.js';
import { Lanes } from './ui/lanes.js';
import { LayerEditor } from './ui/layer-editor.js';
import { DrumEditor } from './ui/drum-editor.js';
import { DrumMachine, setDrumSampleResolver } from './instruments/drums.js';
import { SampleLibrary } from './instruments/samples.js';
import { setSampleResolver } from './instruments/synth-engine.js';
import { SamplePanel } from './ui/sample-panel.js';
import { Tuner } from './audio/tuner.js';
import { TunerPanel } from './ui/tuner-panel.js';
import { SongStore } from './song/store.js';
import { renderSong, normalize } from './song/render.js';
import { SongPlayer } from './song/player.js';
import { Arranger, fmtBpm } from './ui/arranger.js';
import { Synth } from './instruments/synth.js';
import { SynthEditor } from './ui/synth-editor.js';
import { clamp, mod } from './util.js';

const $ = (sel) => document.querySelector(sel);

// ---------------------------------------------------------------- core objects
const settings = new Settings();
const engine = new Engine();
const capture = new Capture(engine);
const input = new Input(engine, capture);
const transport = new Transport(engine);
const metronome = new Metronome(engine, transport, settings);
const looper = new Looper({ engine, transport, capture, settings });
metronome.isLoopPlaying = () => looper.isPlaying;
const instOpts = {
  engine,
  transport,
  getBars: () => (looper.hasLoop ? looper.bars : settings.get('bars')),
  // With a loop, patterns play while the loop plays; before that, only while previewing.
  shouldPlay: (previewing) => (looper.hasLoop ? looper.isPlaying : previewing),
};
const drums = new DrumMachine(instOpts);
const synth = new Synth(instOpts);
/** Instruments share one shape: enabled, playing, s.muted, patternBars, render(), drawLane(), liveOut… */
const INSTRUMENTS = {
  drums: { id: 'drums', label: 'Drums', color: '#ff7a45', obj: drums, layerName: 'Drum layer' },
  synth: { id: 'synth', label: 'Synth', color: '#5ec8ff', obj: synth, layerName: 'Synth layer' },
};
const instList = Object.values(INSTRUMENTS);

// Sample library (full edition). Instruments look samples up through these resolvers.
const library = new SampleLibrary({ engine, persist: FEATURES.persistence && FEATURES.sampling });
setSampleResolver((ctx, id) => library.resolve(ctx, id));
setDrumSampleResolver((ctx, id) => library.resolve(ctx, id));

// Songs (full edition): the loop station edits the current part of the current song.
const songs = FEATURES.arranger ? new SongStore({ persist: FEATURES.persistence }) : null;
const player = new SongPlayer(engine);
let switching = false; // true while a part is being loaded, so the empty station isn't saved over it
const editor = new LayerEditor(document.querySelector('#editor'), {
  looper,
  transport,
  settings,
  onClose: () => lanes.select(null),
  onDelete: (layer) => deleteLayerUI(layer),
});
const drumEditor = new DrumEditor(document.querySelector('#drumEditor'), {
  drums,
  looper,
  transport,
  onClose: () => lanes.select(null),
  onBounce: () => guarded(() => bounceInstrument('drums')),
  onRemove: () => removeInstrument('drums'),
  onPlayToggle: () => guarded(() => togglePreview('drums')),
});
const synthEditor = new SynthEditor(document.querySelector('#synthEditor'), {
  synth,
  looper,
  transport,
  ensureAudio: () => ensureAudio(),
  onClose: () => lanes.select(null),
  onBounce: () => guarded(() => bounceInstrument('synth')),
  onRemove: () => removeInstrument('synth'),
  onPlayToggle: () => guarded(() => togglePreview('synth')),
});
const lanes = new Lanes(document.querySelector('#lanes'), {
  looper,
  transport,
  settings,
  instruments: instList,
  onSelect: (sel) => {
    if (sel) lastFocus = 'loop';
    editor.open(sel && typeof sel === 'object' ? sel : null);
    drumEditor.open(sel === 'drums');
    synthEditor.open(sel === 'synth');
    document.querySelector('#lanesTip').hidden = !(looper.layers.length || instList.some((i) => i.obj.enabled)) || !!sel;
  },
});

transport.setSignature(settings.get('sig'));
transport.setTempo(settings.get('bpm'));

// Exposed for debugging in the console.
window.soundnoise = { settings, engine, capture, input, transport, metronome, looper, drums, synth, library, songs, player };

let audioReady = false;
let savedSession = null;

async function ensureAudio() {
  if (audioReady) {
    if (engine.ctx.state !== 'running') await engine.ctx.resume();
    return;
  }
  await engine.init();
  capture.init();
  metronome.init();
  drums.init();
  synth.init();
  engine.loopVol.gain.value = settings.get('loopVolume');
  startTicker(() => {
    const now = engine.now;
    transport.tick(now);
    looper.tick(now);
  });
  audioReady = true;
  applySource();
  renderLatencyReadout();
  if (savedSession) {
    await looper.restore(savedSession);
    savedSession = null;
  }
  syncTransport();
  render();
}

async function enableInput() {
  await ensureAudio();
  try {
    await input.enable(FEATURES.inputSelection ? settings.get('input.deviceId') : '');
  } catch (err) {
    if (err.name === 'NotAllowedError') {
      throw new Error('Microphone access was blocked. Allow it from the icon in the address bar, then try again.');
    }
    throw err;
  }
  capture.setChannelMode(FEATURES.inputSelection ? settings.get('input.channel') : 'mix');
  input.setGain(settings.get('input.gain'));
  input.setMonitor(FEATURES.monitoring && settings.get('input.monitor'));
  updateLatency();
  await refreshDevices();
  renderInput();
}
input.onEnded = () => {
  showStatus('Input device disconnected.', true);
  renderInput();
};

function updateLatency() {
  const manual = settings.get('latencyMs');
  const auto = engine.outputLatency + (input.inputLatency || 0);
  // Live drum pads are made inside the app: only the speaker delay applies, never the mic's.
  looper.latency = activeInstrument() ? engine.outputLatency : manual != null ? manual / 1000 : auto;
  const el = $('#latencyInput');
  if (document.activeElement !== el) el.value = Math.round(looper.latency * 1000);
  $('#latencyHint').textContent =
    manual != null
      ? 'Using your calibrated/manual value. If overdubs land late, increase it; early, decrease it.'
      : `Automatic estimate from the browser${audioReady ? '' : ' (updates when audio starts)'}. Calibrate for tighter overdubs.`;
}

/** When nothing is recorded, the clock only runs if the metronome is on or the drum pattern is playing. */
function syncTransport() {
  if (!audioReady || looper.state !== 'empty') return;
  const want = !player.playing && (settings.get('metronome.enabled') || instList.some((i) => i.obj.enabled && i.obj.playing));
  if (want && !transport.running) transport.start(engine.now + 0.05, 0);
  else if (!want && transport.running) transport.stop();
}

// ---------------------------------------------------------------- input source (Mic / Drums / Synth)
/** The instrument that is the recording input right now, or null for the mic. */
function activeInstrument() {
  const inst = INSTRUMENTS[settings.get('input.source')];
  return inst && inst.obj.enabled ? inst : null;
}

/** Route the chosen source into the recorder and point MIDI keys at it. */
function applySource() {
  const inst = activeInstrument();
  if (audioReady) {
    input.setCaptureEnabled(!inst);
    for (const i of instList) {
      try {
        i.obj.liveOut.disconnect(capture.node);
      } catch {}
    }
    if (inst) inst.obj.liveOut.connect(capture.node);
  }
  if (typeof midi !== 'undefined') {
    // Instrument input: the keyboard's keys play it; the computer keyboard runs the looper.
    if (inst?.id === 'drums') midi.noteHandler = (note, vel, down) => down && drums.triggerNote(note, Math.max(0.35, vel));
    else if (inst?.id === 'synth') midi.noteHandler = (note, vel, down) => (down ? synth.noteOn(note, Math.max(0.3, vel)) : synth.noteOff(note));
    else midi.noteHandler = null;
  }
  if (inst?.id !== 'synth') synth.allNotesOff?.();
  updateLatency();
  renderSource();
}

async function setSource(src) {
  settings.set('input.source', src);
  const inst = INSTRUMENTS[src];
  if (inst) {
    await ensureAudio();
    if (!inst.obj.enabled) inst.obj.set('enabled', true);
    lanes.sync();
    lanes.select(src);
  }
  applySource();
  render();
}

/** Source buttons: lit when that track exists (Mic: when it's the input); red ● = what REC records. */
function renderSource() {
  const inst = activeInstrument();
  const src = inst ? inst.id : 'mic';
  for (const b of $('#sourceSeg').children) {
    const v = b.dataset.value;
    const hasTrack = v !== 'mic' && INSTRUMENTS[v].obj.enabled;
    b.classList.toggle('active', v === src || hasTrack);
    b.classList.toggle('recsrc', v === src);
    b.setAttribute('aria-pressed', String(v === src));
  }
}

async function togglePreview(id) {
  await ensureAudio();
  if (player.playing) player.stop();
  const obj = INSTRUMENTS[id].obj;
  obj.setPlaying(!obj.playing);
  syncTransport();
}

async function bounceInstrument(id) {
  await ensureAudio();
  const inst = INSTRUMENTS[id];
  const obj = inst.obj;
  const sr = engine.sampleRate;
  if (looper.state === 'armed' || looper.state === 'recording') throw new Error('Finish recording before bouncing.');
  if (looper.hasLoop) {
    const data = await obj.render({ bars: looper.bars, spb: transport.spb, length: looper.LF, sampleRate: sr });
    looper.addRenderedLayer(inst.layerName, data);
    obj.set('muted', true);
    showStatus(`${inst.label} bounced to a new layer. The pattern is muted so you don’t hear it twice.`);
  } else {
    const bars = obj.s.perBar ? obj.patternBars : settings.get('bars');
    const length = Math.round(bars * transport.sig.beats * transport.spb * sr);
    const data = await obj.render({ bars, spb: transport.spb, length, sampleRate: sr });
    obj.setPlaying(false);
    looper.createLoopFromData(inst.layerName, data, bars);
    obj.set('muted', true);
    showStatus(`New ${bars}-bar loop from your ${inst.label.toLowerCase()} part. Tap the pedal to play, then tap again to overdub.`);
  }
}

function removeInstrument(id) {
  INSTRUMENTS[id].obj.set('enabled', false);
  if (settings.get('input.source') === id) settings.set('input.source', 'mic');
  lanes.select(null);
  applySource();
  syncTransport();
  render();
}

// ---------------------------------------------------------------- samples
let sampleRec = null;
const samplePanel = new SamplePanel(document.querySelector('#samplesCard'), {
  library,
  onImport: async (file) => {
    try {
      await ensureAudio();
      const r = await library.importFile(file);
      showStatus(r.truncated ? `Imported “${r.item.name}” (cut to the first 10 seconds).` : `Imported “${r.item.name}”.`);
      return r;
    } catch (err) {
      showStatus(err.message, true);
    }
  },
  onRecordStart: async () => {
    try {
      await ensureAudio();
      if (!input.active) await enableInput();
      // Record the mic only, even if an instrument is the loop's input.
      input.setCaptureEnabled(true);
      for (const i of instList) {
        try {
          i.obj.liveOut.disconnect(capture.node);
        } catch {}
      }
      const start = engine.now;
      sampleRec = { session: capture.begin(start), frame: Math.round(start * engine.sampleRate) };
      showStatus('Recording a sample… press Stop when done (10 s max).');
      return true;
    } catch (err) {
      showStatus(err.message, true);
      return false;
    }
  },
  onRecordStop: async () => {
    if (!sampleRec) return null;
    await new Promise((r) => setTimeout(r, 120)); // let the last audio chunk arrive
    const { session, frame } = sampleRec;
    sampleRec = null;
    const len = Math.round(engine.now * engine.sampleRate) - frame;
    capture.end(session);
    applySource();
    try {
      const r = library.addRecording(Capture.extract(session.chunks, frame, len), engine.sampleRate);
      showStatus(`Saved “${r.item.name}”. Trim it on the waveform, then use it on the synth or the pads.`);
      return r;
    } catch (err) {
      showStatus(err.message, true);
      return null;
    }
  },
  onPreview: (id) =>
    guarded(async () => {
      await ensureAudio();
      const r = library.resolve(engine.ctx, id);
      if (!r) return;
      const src = engine.ctx.createBufferSource();
      src.buffer = r.buffer;
      src.connect(engine.master);
      src.start(engine.now, r.item.start, r.item.end - r.item.start);
    }),
  onUseInSynth: (id) =>
    guarded(async () => {
      await ensureAudio();
      if (!synth.enabled) synth.set('enabled', true);
      synth.useSample(id);
      lanes.sync();
      lanes.select('synth');
      showStatus(`“${library.get(id).name}” is now the synth sound. Play the keys, or write notes and chords in the grid.`);
    }),
  onAssignPad: (id, pad) =>
    guarded(async () => {
      await ensureAudio();
      const item = library.get(id);
      if (!drums.enabled) drums.set('enabled', true);
      drums.assignSample(pad, id, item.start, item.end, item.name);
      lanes.sync();
      lanes.select('drums');
      drums.trigger(pad);
    }),
  onChop: (id, how) =>
    guarded(async () => {
      await ensureAudio();
      const item = library.get(id);
      if (!drums.enabled) drums.set('enabled', true);
      drums.chop(id, library.slices(id, how === 'hits' ? 'hits' : 'equal'), item.name);
      lanes.sync();
      lanes.select('drums');
      showStatus(`“${item.name}” chopped onto the 8 pads. Tap the pad names to hear each slice.`);
    }),
});
library.addEventListener('change', () => {
  synthEditor.setSamples(library.items);
  // A deleted sample: pads and the synth go back to their built-in sounds.
  const ids = new Set(library.items.map((s) => s.id));
  for (const v of Object.values(drums.s.voices)) if (v.sample && !ids.has(v.sample.sampleId)) drums.clearSamples(v.sample.sampleId);
  if (synth.sampleId && !ids.has(synth.sampleId)) synth.applyPreset('keys');
});

// ---------------------------------------------------------------- tuner
const tuner = new Tuner(engine, input);
const tunerPanel = new TunerPanel($('#tunerCard'), {
  tuner,
  settings,
  guarded,
  onStart: async ({ mic }) => {
    await ensureAudio();
    if (mic && !input.active) await enableInput();
  },
  isPlaying: () => transport.running || player.playing,
});

// ---------------------------------------------------------------- settings tabs
function showTab(id) {
  const tabs = [...document.querySelectorAll('#tabs button')].filter((b) => !b.hidden);
  if (!tabs.some((b) => b.dataset.tab === id)) id = tabs[0]?.dataset.tab;
  settings.set('ui.tab', id);
  for (const b of tabs) {
    b.classList.toggle('active', b.dataset.tab === id);
    b.setAttribute('aria-selected', String(b.dataset.tab === id));
  }
  document.querySelectorAll('.panels .card[data-tab]').forEach((c) => c.classList.toggle('active', c.dataset.tab === id));
  if (id !== 'tuner') tunerPanel.stop(); // only listens while its tab is open
}
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) showTab(b.dataset.tab);
});

// ---------------------------------------------------------------- latency readout
/** The delays the browser reports, so you can tell whether live playing will feel instant. */
function renderLatencyReadout() {
  const el = $('#latReadout');
  if (!audioReady) return;
  const ctx = engine.ctx;
  const reported = typeof ctx.outputLatency === 'number';
  const live = Math.round(engine.outputLatency * 1000);
  const manual = settings.get('latencyMs');
  const trip = manual != null ? manual : Math.round((engine.outputLatency + (input.inputLatency || 0)) * 1000);
  const usingMic = !activeInstrument();
  $('#latText').textContent =
    `Keys & pads ${live} ms` + (usingMic || input.active ? ` · Mic ${trip} ms${manual != null ? ' (calibrated)' : ''}` : '');
  const worst = usingMic && input.active ? Math.max(live, trip) : live;
  const level = worst <= 20 ? 'good' : worst <= 35 ? 'ok' : 'high';
  el.dataset.level = level;
  const breakdown = `buffer ${Math.round((ctx.baseLatency || 0) * 1000)} ms + output ${Math.round((ctx.outputLatency || 0) * 1000)} ms at ${ctx.sampleRate} Hz`;
  el.title =
    `Delay from pressing a key to hearing it (${breakdown}). ` +
    (level === 'good'
      ? 'Feels instant.'
      : level === 'ok'
        ? 'Fine for looping. Live playing may feel very slightly soft.'
        : 'You may feel this when playing keys live or monitoring. Use your audio interface’s direct monitoring for your voice or guitar; recordings still land on the beat.') +
    (reported ? '' : ' This browser only reports part of the delay; Calibrate measures the real round trip.');
}
setInterval(renderLatencyReadout, 1000);

// iPhone/iPad: audio may only start inside a tap, so wake it up on the very first touch/click/key.
const unlockAudio = () => {
  engine.unlock();
  if (engine.ctx?.state === 'running') for (const t of ['pointerdown', 'touchend', 'click', 'keydown']) document.removeEventListener(t, unlockAudio, true);
};
for (const t of ['pointerdown', 'touchend', 'click', 'keydown']) document.addEventListener(t, unlockAudio, true);

// ---------------------------------------------------------------- actions
let statusTimer = null;
function showStatus(msg, isError = false) {
  const el = $('#status');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  clearTimeout(statusTimer);
  if (msg) statusTimer = setTimeout(() => (el.textContent = ''), isError ? 8000 : 4000);
}

async function guarded(fn) {
  try {
    await fn();
  } catch (err) {
    console.error(err);
    showStatus(err.message || String(err), true);
  }
}

const doTap = () =>
  guarded(async () => {
    await ensureAudio();
    if (player.playing) player.stop();
    if (!activeInstrument() && (looper.state === 'empty' || looper.state === 'playing') && !input.active) await enableInput();
    looper.tap();
  });

const doStop = () => guarded(async () => looper.stop());
const doUndo = () => {
  if (!looper.undo()) showStatus('Nothing to undo. The base loop is removed with Clear.');
};
const doRedo = () => {
  if (!looper.redo()) showStatus('Nothing to redo.');
};
function doClear() {
  if (looper.state === 'empty') return;
  looper.clear();
  showStatus('Loop cleared.');
}

/** Undo what the first press of a double-tap / hold did (taps fire on press, like a pedal). */
function revertTap(prev) {
  const s = looper.state;
  if (prev === 'playing' && s === 'overdubbing') looper.cancelOverdub();
  else if (prev === 'empty' && (s === 'armed' || s === 'recording')) looper.cancelRecording();
  else if (prev === 'stopped' && s === 'playing') looper.stop();
}

let pedalPrev = null;
const pedal = new PedalGesture({
  onTap: () => {
    pedalPrev = looper.state;
    doTap();
  },
  onDoubleTap: () => {
    revertTap(pedalPrev);
    doStop();
  },
  onHold: () => {
    revertTap(pedalPrev);
    looper.undoRedoToggle();
    showStatus(looper.lastHold === 'redo' ? 'Redo: layer restored.' : looper.lastHold === 'undo' ? 'Undo: last layer removed.' : 'Nothing to undo.');
  },
  onDoubleHold: doClear,
  onProgress: (kind, p) => setHoldRing(kind, p),
});

const clearHold = new HoldGesture({
  ms: 1000,
  onFire: doClear,
  onProgress: (p) => ($('#clearFill').style.transform = `scaleX(${p})`),
});

function setHoldRing(kind, p) {
  const ring = $('#holdRing');
  const show = kind && p > 0.12; // don't flash on normal taps
  ring.style.strokeDashoffset = 540.4 * (1 - (show ? p : 0));
  ring.style.stroke = kind === 'clear' ? 'var(--rec)' : 'var(--text)';
}

function setBpm(v) {
  if (transport.locked || songs?.tempoLocked) return;
  v = clamp(Math.round(v), 40, 240);
  settings.set('bpm', v);
  transport.setTempo(v);
  render();
}

let taps = [];
function tapTempo() {
  if (transport.locked) return;
  const t = performance.now();
  taps = taps.filter((x) => t - x < 2500).slice(-4);
  taps.push(t);
  if (taps.length >= 2) setBpm(60000 / ((taps.at(-1) - taps[0]) / (taps.length - 1)));
}

function toggleMetronome(on = !settings.get('metronome.enabled')) {
  settings.set('metronome.enabled', on);
  guarded(async () => {
    await ensureAudio();
    syncTransport();
  });
  render();
}

// ---------------------------------------------------------------- controls: pointer
bindPointer($('#pedal'), pedal);
bindPointer($('#clearBtn'), clearHold);
$('#recBtn').addEventListener('click', doTap);
$('#stopBtn').addEventListener('click', doStop);
$('#undoBtn').addEventListener('click', doUndo);
$('#redoBtn').addEventListener('click', doRedo);
$('#helpBtn').addEventListener('click', () => $('#help').showModal());
function applyTheme() {
  const studio = settings.get('theme') === 'studio';
  if (studio) document.documentElement.dataset.theme = 'studio';
  else delete document.documentElement.dataset.theme;
  $('#themeBtn').setAttribute('aria-pressed', String(studio));
  $('#themeBtn').title = studio ? 'Switch back to the modern look' : 'Switch to the vintage studio look';
}
$('#themeBtn').addEventListener('click', () => {
  settings.set('theme', settings.get('theme') === 'studio' ? 'modern' : 'studio');
  applyTheme();
});
applyTheme();
$('#guideBtn').addEventListener('click', () => $('#guide').showModal());
// Table-of-contents links scroll inside the dialog instead of changing the URL.
$('#guide .guide-toc').addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  e.preventDefault();
  $(a.getAttribute('href'))?.scrollIntoView({ block: 'start' });
});
// Keyboard shortcuts stay off while a dialog is open.
const dialogOpen = () => !!document.querySelector('dialog[open]');

// ---------------------------------------------------------------- controls: keyboard
const isTyping = (e) => e.target.closest?.('input, select, textarea');
window.addEventListener('keydown', (e) => {
  // Song timeline: Ctrl/⌘+C copies the selected block, Ctrl/⌘+V pastes it at the red marker.
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && songs && getViews().song && !isTyping(e) && !dialogOpen()) {
    const key = e.key.toLowerCase();
    const copying = key === 'c' && getSelection().isCollapsed; // leave copying selected text alone
    if ((copying && arranger.copyBlock()) || (key === 'v' && arranger.pasteBlock())) e.preventDefault();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e) || dialogOpen()) return;
  const k = e.key.toLowerCase();
  if (e.key === ' ') e.preventDefault();
  if (e.repeat) return;
  switch (k) {
    case ' ':
      pedal.down();
      break;
    case 'r':
      doTap();
      break;
    case 's':
      doStop();
      break;
    case 'z':
      e.shiftKey ? doRedo() : doUndo();
      break;
    case 'y':
      doRedo();
      break;
    case 'c':
      clearHold.down();
      break;
    case 'm':
      toggleMetronome();
      break;
    case 't':
      tapTempo();
      break;
    case 'arrowup':
      e.preventDefault();
      setBpm(settings.get('bpm') + 1);
      break;
    case 'arrowdown':
      e.preventDefault();
      setBpm(settings.get('bpm') - 1);
      break;
    case '?':
      $('#help').showModal();
      break;
    case 'delete':
    case 'backspace':
      // Song view: remove the selected block from the arrangement.
      if (deleteSelection()) e.preventDefault();
      break;
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key === ' ') {
    e.preventDefault();
    pedal.up();
  }
  if (e.key.toLowerCase() === 'c') clearHold.up();
});
window.addEventListener('blur', () => {
  pedal.up();
  clearHold.up();
});

// ---------------------------------------------------------------- controls: MIDI
const midi = new Midi(settings, (action, down) => {
  switch (action) {
    case 'pedal':
      down ? pedal.down() : pedal.up();
      break;
    case 'clear':
      down ? clearHold.down() : clearHold.up();
      break;
    default:
      if (!down) return;
      ({ record: doTap, stop: doStop, undo: doUndo, redo: doRedo, metronome: () => toggleMetronome(), tapTempo })[action]?.();
  }
});
window.soundnoise.midi = midi;
midi.onChange = renderMidi;
let midiDotTimer = null;
midi.onMessage = () => {
  const dot = $('#midiDot');
  dot.classList.add('on');
  clearTimeout(midiDotTimer);
  midiDotTimer = setTimeout(() => dot.classList.remove('on'), 80);
};
$('#midiConnect').addEventListener('click', () =>
  guarded(async () => {
    if (!midi.supported) throw new Error('This browser has no Web MIDI support. Use Chrome or Edge.');
    await midi.init();
    renderMidi();
  }),
);

function renderMidi() {
  const status = $('#midiStatus');
  if (!midi.supported) status.textContent = 'Web MIDI is not available in this browser (use Chrome).';
  else if (!midi.access) status.textContent = 'Connect to use a MIDI keyboard or foot controller. A sustain pedal on your keyboard works as the looper pedal.';
  else {
    const names = midi.inputNames;
    status.textContent = names.length ? `Connected: ${names.join(', ')}` : 'No MIDI devices found. Plug one in; it will appear automatically.';
  }
  $('#midiConnect').hidden = !!midi.access;
  const map = settings.get('midi.map') || {};
  const table = $('#midiMap');
  table.innerHTML = '';
  for (const [action, label] of Object.entries(MIDI_ACTIONS)) {
    const tr = document.createElement('tr');
    const learning = midi.learning === action;
    tr.innerHTML = `<td>${label}</td><td>${learning ? 'press a key or pedal…' : describeBinding(map[action])}</td><td></td>`;
    const learn = document.createElement('button');
    learn.className = 'small' + (learning ? ' learning' : '');
    learn.textContent = learning ? 'Cancel' : 'Learn';
    learn.disabled = !midi.access;
    learn.onclick = () => midi.learn(action);
    tr.lastChild.append(learn);
    if (map[action]) {
      const x = document.createElement('button');
      x.className = 'small';
      x.textContent = '×';
      x.title = 'Remove';
      x.style.marginLeft = '4px';
      x.onclick = () => midi.unbind(action);
      tr.lastChild.append(x);
    }
    table.append(tr);
  }
}

// ---------------------------------------------------------------- settings UI
function bindSeg(el, path, cast = String) {
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    settings.set(path, cast(b.dataset.value));
    render();
  });
}
bindSeg($('#modeSeg'), 'mode');
bindSeg($('#barsSeg'), 'bars', Number);

const sigSelect = $('#sigSelect');
for (const name of Object.keys(SIGNATURES)) sigSelect.add(new Option(name, name));
sigSelect.addEventListener('change', () => {
  settings.set('sig', sigSelect.value);
  transport.setSignature(sigSelect.value);
  render();
});

$('#bpmInput').addEventListener('change', (e) => setBpm(Number(e.target.value) || 100));
$('#bpmDown').addEventListener('click', () => setBpm(settings.get('bpm') - 1));
$('#bpmUp').addEventListener('click', () => setBpm(settings.get('bpm') + 1));
$('#tapBtn').addEventListener('click', tapTempo);
$('#countInSelect').addEventListener('change', (e) => settings.set('countIn', Number(e.target.value)));

const soundSelect = $('#soundSelect');
for (const [k, v] of Object.entries(SOUNDS)) soundSelect.add(new Option(v, k));
/** True while the metronome is actually clicking (so a preview would clash with it). */
const metronomeAudible = () =>
  audioReady && transport.running && settings.get('metronome.enabled') && (settings.get('metronome.duringPlayback') || !looper.isPlaying);

function previewSound(fromButton) {
  guarded(async () => {
    await ensureAudio();
    // Already clicking: the new sound takes over on the next beat; a preview on top would be off the beat.
    if (metronomeAudible()) {
      if (fromButton) showStatus("The metronome is playing, so you're already hearing this sound on the beat.");
      return;
    }
    metronome.preview(soundSelect.value);
  });
}
soundSelect.addEventListener('change', () => {
  settings.set('metronome.sound', soundSelect.value);
  previewSound(false);
});
$('#previewBtn').addEventListener('click', () => previewSound(true));
$('#metroToggle').addEventListener('change', (e) => toggleMetronome(e.target.checked));
$('#metroVol').addEventListener('input', (e) => {
  settings.set('metronome.volume', Number(e.target.value));
  metronome.setVolume(Number(e.target.value));
});
$('#duringPlay').addEventListener('change', (e) => settings.set('metronome.duringPlayback', e.target.checked));

// Input
$('#inputEnable').addEventListener('click', () => guarded(enableInput));
$('#deviceSelect').addEventListener('change', (e) => {
  settings.set('input.deviceId', e.target.value);
  if (input.active) guarded(enableInput);
});
$('#channelSelect').addEventListener('change', (e) => {
  settings.set('input.channel', e.target.value);
  capture.setChannelMode(e.target.value);
});
$('#inputGain').addEventListener('input', (e) => {
  settings.set('input.gain', Number(e.target.value));
  input.setGain(Number(e.target.value));
});
$('#monitorToggle').addEventListener('change', (e) => {
  settings.set('input.monitor', e.target.checked);
  input.setMonitor(e.target.checked);
});
$('#latencyInput').addEventListener('change', (e) => {
  const v = Number(e.target.value);
  settings.set('latencyMs', Number.isFinite(v) ? clamp(v, 0, 500) : null);
  updateLatency();
});
$('#latencyAuto').addEventListener('click', () => {
  settings.set('latencyMs', null);
  updateLatency();
});
$('#calibrateBtn').addEventListener('click', () =>
  guarded(async () => {
    if (looper.isPlaying || looper.state === 'recording') throw new Error('Stop the loop before calibrating.');
    if (!input.active) await enableInput();
    const btn = $('#calibrateBtn');
    btn.disabled = true;
    btn.textContent = 'Listening…';
    const wasMonitoring = FEATURES.monitoring && settings.get('input.monitor');
    input.setMonitor(false);
    try {
      showStatus('Calibrating: keep quiet for a few seconds while the app plays test clicks.');
      const r = await calibrate(engine, capture);
      settings.set('latencyMs', Math.round(r.latency * 1000));
      updateLatency();
      showStatus(`Calibrated: ${Math.round(r.latency * 1000)} ms round-trip latency.`);
    } finally {
      input.setMonitor(wasMonitoring);
      btn.disabled = false;
      btn.textContent = 'Calibrate';
    }
  }),
);

async function refreshDevices() {
  if (!FEATURES.inputSelection) return;
  const sel = $('#deviceSelect');
  const devices = await input.listDevices();
  const current = input.deviceId || settings.get('input.deviceId');
  sel.innerHTML = '';
  sel.add(new Option('Default input', ''));
  devices
    .filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .forEach((d, i) => sel.add(new Option(d.label || `Input ${i + 1}`, d.deviceId)));
  sel.value = [...sel.options].some((o) => o.value === current) ? current : '';
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => input.active && refreshDevices());

function renderInput() {
  $('#inputStatus').textContent = input.active ? input.label || 'Microphone' : 'Not enabled';
  $('#inputEnable').hidden = input.active;
  $('#channelSelect').disabled = input.active && input.channelCount < 2;
}

// Layers
$('#loopVol').addEventListener('input', (e) => {
  settings.set('loopVolume', Number(e.target.value));
  if (audioReady) engine.loopVol.gain.setTargetAtTime(Number(e.target.value), engine.now, 0.01);
});
async function downloadMix() {
  const layers = looper.layers.filter((l) => !l.pending);
  if (!layers.length) return showStatus('Record a loop first.');
  const withClick = settings.get('export.includeClick');
  let click = null;
  if (withClick) {
    const m = settings.get('metronome');
    click = await renderClickTrack({
      sound: m.sound,
      volume: m.volume,
      sig: transport.sig,
      spb: transport.spb,
      bars: looper.bars,
      length: looper.LF,
      sampleRate: engine.sampleRate,
    });
  }
  // Live instrument patterns are part of what you hear, so they go into the download too.
  for (const { obj } of instList) {
    if (!obj.enabled || obj.s.muted) continue;
    const dd = await obj.render({ bars: looper.bars, spb: transport.spb, length: looper.LF, sampleRate: engine.sampleRate });
    if (click) for (let i = 0; i < dd.length; i++) click[i] += dd[i];
    else click = dd;
  }
  const mix = mixLayers(layers, looper.LF, { sampleRate: engine.sampleRate, gainOf: (l) => looper.effectiveGain(l), click });
  const blob = encodeWav(mix, engine.sampleRate);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `soundnoise-${looper.bars}bars-${Math.round(transport.bpm)}bpm${withClick ? '-click' : ''}.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  showStatus(`Downloaded ${a.download}`);
}
$('#exportBtn').addEventListener('click', () => guarded(downloadMix));
$('#downloadBtn').addEventListener('click', () => guarded(downloadMix));
$('#exportClick').addEventListener('change', (e) => settings.set('export.includeClick', e.target.checked));


// ---------------------------------------------------------------- render
const PEDAL_TEXT = {
  empty: ['REC', 'tap to record'],
  armed: ['READY', 'recording starts on beat one'],
  recording: ['REC', 'tap to close the loop'],
  playing: ['PLAY', 'tap to overdub'],
  overdubbing: ['DUB', 'tap to stop overdubbing'],
  stopped: ['STOP', 'tap to play'],
};
const REC_BTN = { empty: 'Rec', armed: 'Cancel', recording: 'Close loop', playing: 'Overdub', overdubbing: 'Play', stopped: 'Play' };

function render() {
  const s = looper.state;
  const mode = settings.get('mode');
  const pedalEl = $('#pedal');
  pedalEl.dataset.state = savedSession && s === 'empty' ? 'stopped' : s;
  let [label, sub] = PEDAL_TEXT[pedalEl.dataset.state];
  if (s === 'recording' && mode === 'bar') sub = `auto-closes after ${looper.take?.bars ?? settings.get('bars')} bars · tap to close early`;
  if (s === 'recording' && mode === 'free') sub = 'tap at the end of your phrase';
  if (savedSession && s === 'empty') sub = 'saved loop · tap to play';
  $('#pedalLabel').textContent = label;
  $('#pedalSub').textContent = sub;
  $('#recBtnText').textContent = REC_BTN[s];

  $('#stopBtn').disabled = !['armed', 'recording', 'playing', 'overdubbing'].includes(s);
  $('#undoBtn').disabled = !(looper.overdub || looper.layers.length > 1);
  $('#redoBtn').disabled = !looper.redoStack.length;
  $('#clearBtn').disabled = s === 'empty';

  const locked = looper.hasLoop || s === 'armed' || s === 'recording' || !!savedSession;
  const songLock = !!songs?.tempoLocked; // a song keeps one tempo; parts may still differ in length
  for (const el of document.querySelectorAll('#modeSeg button, #barsSeg button, #countInSelect')) el.disabled = locked;
  for (const el of document.querySelectorAll('#sigSelect, #bpmInput, #bpmDown, #bpmUp, #tapBtn')) el.disabled = locked || songLock;
  $('#lockHint').hidden = !(looper.hasLoop || savedSession || songLock);
  $('#lockHint').textContent =
    looper.hasLoop || savedSession
      ? 'Tempo, bars and time signature are locked to the current loop. Clear to change them.'
      : `Tempo and time signature are set by this song (${fmtBpm(songs.song.bpm)} BPM, ${songs.song.sig}). Each part can have its own number of bars.`;
  for (const b of $('#modeSeg').children) b.classList.toggle('active', b.dataset.value === mode);
  const bars = looper.hasLoop ? looper.bars : settings.get('bars');
  for (const b of $('#barsSeg').children) b.classList.toggle('active', Number(b.dataset.value) === bars);
  $('#barsRow').hidden = mode === 'free' && !looper.hasLoop;
  $('#countInRow').hidden = mode === 'free';
  $('#modeHint').textContent =
    mode === 'bar'
      ? 'Recording starts on beat one (after the count-in) and closes itself when the bars are full.'
      : 'Recording starts the instant you tap; tap again to end. The tempo adjusts so the loop is a whole number of bars.';
  sigSelect.value = looper.hasLoop ? transport.sigName : settings.get('sig');
  const bpm = transport.locked ? transport.bpm : settings.get('bpm');
  if (document.activeElement !== $('#bpmInput')) $('#bpmInput').value = fmtBpm(bpm);
  $('#tempoReadout').textContent = `${fmtBpm(bpm)} BPM · ${sigSelect.value}`;
  $('#countInSelect').value = settings.get('countIn');

  const m = settings.get('metronome');
  $('#metroToggle').checked = m.enabled;
  soundSelect.value = m.sound;
  $('#metroVol').value = m.volume;
  $('#duringPlay').checked = m.duringPlayback;

  $('#channelSelect').value = settings.get('input.channel');
  $('#inputGain').value = settings.get('input.gain');
  $('#monitorToggle').checked = settings.get('input.monitor');
  $('#loopVol').value = settings.get('loopVolume');
  $('#exportBtn').disabled = !looper.hasLoop;
  $('#downloadBtn').disabled = !looper.hasLoop;
  $('#exportClick').checked = settings.get('export.includeClick');
}

// ---------------------------------------------------------------- animation frame
let beatsSig = null;
function draw() {
  requestAnimationFrame(draw);
  // What the listener is hearing right now.
  const now = audioReady ? engine.now - engine.outputLatency : 0;
  const s = looper.state;

  // Beat dots
  const sig = transport.sig;
  const beatsEl = $('#beats');
  if (beatsSig !== sig) {
    beatsSig = sig;
    beatsEl.innerHTML = '';
    for (let i = 0; i < sig.beats; i++) {
      const d = document.createElement('span');
      d.className = 'beat' + (sig.groups.includes(i) && i > 0 ? ' group' : '');
      beatsEl.append(d);
    }
  }
  let lit = -1;
  let beatIdx = 0;
  if (audioReady && transport.running && now >= transport.T0 - transport.barLen * 4) {
    beatIdx = Math.floor(transport.beatAt(now));
    if (transport.beatAt(now) - beatIdx < 0.5) lit = mod(beatIdx, sig.beats);
  }
  [...beatsEl.children].forEach((d, i) => {
    d.classList.toggle('on', i === lit);
    d.classList.toggle('down', i === 0);
  });
  beatsEl.classList.toggle('countin', s === 'armed');

  // Progress ring + bar readout
  let p = 0;
  let readout = '—';
  if (audioReady) {
    const take = looper.take;
    if ((s === 'playing' || s === 'overdubbing') && looper.hasLoop) {
      p = looper.positionAt(now);
      readout = `Bar ${Math.min(looper.bars, Math.floor(p * looper.bars) + 1)} / ${looper.bars}`;
    } else if (s === 'recording' && take) {
      const el = now - take.S;
      if (take.E != null) {
        p = clamp(el / (take.E - take.S), 0, 1);
        readout = `Rec bar ${Math.min(take.bars, Math.floor(el / transport.barLen) + 1)} / ${take.bars}`;
      } else {
        p = mod(el / transport.barLen, 1);
        readout = `Rec · ${(el / transport.barLen).toFixed(1)} bars`;
      }
    } else if (s === 'armed' && take) {
      const barsLeft = Math.ceil((take.S - now) / transport.barLen);
      readout = barsLeft > 0 ? `Count-in · ${Math.max(1, Math.ceil(-transport.beatAt(now)))}` : 'Starting…';
    } else if (looper.hasLoop) {
      readout = `${looper.bars} bar${looper.bars > 1 ? 's' : ''} · ${looper.layers.length} layer${looper.layers.length > 1 ? 's' : ''}`;
    }
  } else if (savedSession) {
    readout = `Saved: ${savedSession.bars} bars · ${savedSession.layers.length} layers`;
  }
  $('#progressRing').style.strokeDashoffset = 590.6 * (1 - p);
  // Playhead: the loop's position, or the drum pattern's while previewing a beat before any loop.
  let lanePos = null;
  if (audioReady && looper.isPlaying) lanePos = looper.positionAt(now);
  else if (audioReady && !looper.hasLoop && transport.beatAt(now) >= 0) {
    const audible = instList.filter((i) => i.obj.audible);
    if (audible.length) {
      const span = Math.max(...audible.map((i) => i.obj.patternBars)) * transport.sig.beats;
      lanePos = mod(transport.beatAt(now), span) / span;
    }
  }
  lanes.draw(lanePos);
  for (const [obj, ed] of [
    [drums, drumEditor],
    [synth, synthEditor],
  ]) {
    if (audioReady && obj.audible && transport.beatAt(now) >= 0) {
      const sp = obj.spBar;
      const g = Math.floor(transport.beatAt(now) * (sp / transport.sig.beats));
      const bar = Math.floor(g / sp);
      ed.setPlayhead(obj.s.perBar ? mod(bar, obj.patternBars) : 0, g - bar * sp);
    } else ed.setPlayhead(-1, -1);
  }
  $('#barReadout').textContent = readout;

  if (songs && getViews().song) arranger.drawPlayhead();

  tunerPanel.tick();

  // Input meter
  $('#meterFill').style.width = `${Math.min(100, Math.sqrt(capture.level) * 100)}%`;
  capture.level *= 0.92;
}

// ---------------------------------------------------------------- persistence
let saveTimer = null;
looper.addEventListener('saved-state-changed', () => {
  if (songs) return savePart({ audio: true });
  if (!FEATURES.persistence) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const data = looper.serialize();
    (data ? storage.saveSession(data) : storage.clearSession()).catch((e) => console.warn('save failed', e));
  }, 400);
});

looper.addEventListener('layer-edit', () => lanes.sync());
looper.addEventListener('change', () => {
  syncTransport();
  lanes.sync();
  render();
});
for (const { obj } of instList) {
  obj.addEventListener('change', () => {
    lanes.sync();
    syncTransport();
    renderSource();
    savePart();
  });
}
$('#sourceSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && !b.disabled) guarded(() => setSource(b.dataset.value));
});
looper.addEventListener('layers', () => {
  lanes.sync();
  $('#lanesTip').hidden = !looper.layers.length || !!lanes.selected;
  render();
});

// ---------------------------------------------------------------- delete key
let lastFocus = 'loop'; // 'loop' (a layer lane) or 'song' (a song block): what Delete acts on

function deleteLayerUI(layer) {
  const name = layer.name.replace('Overdub', 'Dub');
  if (!looper.deleteLayer(layer)) {
    showStatus('That’s the only layer left. Use Clear to start over.');
    return false;
  }
  lanes.select(null);
  showStatus(`Deleted “${name}”. Press Redo to bring it back.`);
  return true;
}

function deleteSelection() {
  const v = songs ? getViews() : { loop: true, song: false };
  const layer = v.loop && lanes.selected && typeof lanes.selected === 'object' ? lanes.selected : null;
  if (songs && v.song && (lastFocus === 'song' || !layer) && arranger.deleteSelectedBlock()) return true;
  if (layer) return deleteLayerUI(layer), true;
  return false;
}

// ---------------------------------------------------------------- songs & parts
/** The loop station's state, as saved into the current part. */
function workspaceSnapshot(withAudio) {
  return {
    ...(withAudio ? { session: looper.serialize() } : {}),
    drums: drums.snapshot(),
    synth: synth.snapshot(),
    bars: looper.hasLoop ? looper.bars : settings.get('bars'),
  };
}

/** Save the loop station into the current part (linked: every block using it updates). */
function savePart({ audio = false } = {}) {
  if (!songs || switching || !songs.currentPart) return;
  if (savedSession) audio = false; // the part's loop isn't loaded into the station yet: keep its saved audio
  songs.updatePart(songs.currentPart.id, workspaceSnapshot(audio), { audio });
  // The first recorded loop sets the song's tempo and time signature.
  if (looper.hasLoop && !songs.tempoLocked) songs.setSongTempo(transport.bpm, transport.sigName);
  applySongTempo();
}

/** A song keeps one tempo: apply it to the station whenever no loop is holding the clock. */
function applySongTempo() {
  if (!songs) return;
  looper.songTempoLocked = songs.tempoLocked;
  if (songs.tempoLocked && !transport.locked && songs.song.sig) {
    transport.setSignature(songs.song.sig);
    transport.setTempo(songs.song.bpm);
    if (settings.get('sig') !== songs.song.sig) settings.set('sig', songs.song.sig);
    if (settings.get('bpm') !== songs.song.bpm) settings.set('bpm', songs.song.bpm);
  }
  render();
}

/** Load the current song's current part into the loop station (nothing is saved meanwhile). */
async function loadCurrentPart() {
  player.stop();
  switching = true;
  try {
    if (looper.state !== 'empty') looper.clear();
    savedSession = null;
    let part = songs.currentPart || songs.parts[0];
    if (!part) part = songs.createPart({ bars: settings.get('bars') });
    if (songs.song.currentPartId !== part.id) songs.setCurrentPart(part.id);
    drums.loadState(part.drums);
    synth.loadState(part.synth);
    if (part.session) {
      if (audioReady) await looper.restore(part.session);
      else savedSession = part.session;
    } else if (part.bars) settings.set('bars', part.bars);
    settings.set('song.current', songs.song.id);
  } finally {
    switching = false;
  }
  lanes.select(null);
  lanes.sync();
  applySongTempo();
  syncTransport();
  renderPartBar();
  arranger?.render();
}

/** Save what's in the station, then switch parts. */
async function openPart(id) {
  if (songs.currentPart && !savedSession) songs.updatePart(songs.currentPart.id, workspaceSnapshot(true), { audio: true });
  await songs.flush();
  songs.setCurrentPart(id);
  await loadCurrentPart();
}

async function newPart() {
  const name = prompt('Name for the new part (e.g. Verse, Chorus):', `Part ${songs.parts.length + 1}`);
  if (!name) return;
  const part = songs.createPart({ name: name.trim(), bars: settings.get('bars') });
  await openPart(part.id);
  showView('loop');
  showStatus(`“${part.name}” is ready in the loop station. Record it, or write drums and synth for it.`);
}

/** New part that starts as a full copy of another: layers with their edits, drums, synth and length. */
async function copyPart(id = songs.song.currentPartId) {
  const src = songs.part(id);
  if (!src) return;
  const name = prompt(`Copy “${src.name}” to a new part named:`, songs.copyName(src.name));
  if (!name?.trim()) return;
  // Copy what's in the station right now, not the last save.
  if (songs.currentPart && !savedSession) songs.updatePart(songs.currentPart.id, workspaceSnapshot(true), { audio: true });
  const part = songs.duplicatePart(id, name.trim());
  await openPart(part.id);
  if (arranger) arranger.selPart = part.id;
  arranger?.render();
  showView('loop');
  showStatus(`“${part.name}” is a separate copy of “${src.name}”, open in the loop station. Changes here won’t affect the original.`);
}

async function deletePart(id) {
  const wasCurrent = songs.song.currentPartId === id;
  songs.deletePart(id);
  if (wasCurrent) {
    songs.setCurrentPart((songs.parts[0] || songs.createPart({ bars: settings.get('bars') })).id);
    await loadCurrentPart();
  }
}

async function selectSong(id) {
  if (songs.currentPart && !savedSession) songs.updatePart(songs.currentPart.id, workspaceSnapshot(true), { audio: true });
  await songs.selectSong(id);
  await loadCurrentPart();
}

async function newSong(name) {
  if (songs.currentPart && !savedSession) songs.updatePart(songs.currentPart.id, workspaceSnapshot(true), { audio: true });
  await songs.flush();
  await songs.createSong(name);
  transport.unlock();
  await loadCurrentPart();
  showStatus(`New song “${name}”. Record its first part in the loop station.`);
}

async function deleteSong(id) {
  const wasCurrent = songs.song.id === id;
  await songs.deleteSong(id);
  if (!wasCurrent) return arranger.render();
  if (songs.songs.length) await songs.selectSong(songs.songs[0].id);
  else await songs.createSong('Song 1');
  await loadCurrentPart();
}

function renderPartBar() {
  if (!songs?.song) return;
  const sel = $('#partSelect');
  sel.innerHTML = '';
  for (const p of songs.parts) sel.add(new Option(p.name, p.id));
  sel.value = songs.song.currentPartId;
  $('#songName').textContent = songs.song.name;
}

// Song playback: the arrangement is rendered (parts are cached) and played as one buffer.
let rerenderT = null;
async function renderCurrentSong() {
  const sig = songs.song.sig || transport.sigName;
  const spb = songs.song.bpm ? 60 / songs.song.bpm : transport.spb;
  return renderSong(songs.layout(), {
    sr: engine.sampleRate,
    spb,
    beats: SIGNATURES[sig].beats,
    instruments: { drums, synth },
    partBars: (p) => songs.partBars(p),
  });
}

async function playSong({ restart = false } = {}) {
  if (player.playing && !restart) return player.stop();
  await ensureAudio();
  if (looper.isPlaying || looper.state === 'armed' || looper.state === 'recording') looper.stop();
  for (const { obj } of instList) if (obj.playing) obj.setPlaying(false);
  transport.stop();
  if (songs.currentPart && !savedSession) songs.updatePart(songs.currentPart.id, workspaceSnapshot(true), { audio: true });
  arranger.preparing = true;
  arranger.render();
  try {
    player.setRender(await renderCurrentSong());
  } finally {
    arranger.preparing = false;
  }
  const from = restart ? player.position : player.offset >= player.duration - 0.05 ? 0 : player.offset;
  player.play(from, arranger.loopRange());
}

async function downloadSong() {
  await ensureAudio();
  if (songs.currentPart && !savedSession) songs.updatePart(songs.currentPart.id, workspaceSnapshot(true), { audio: true });
  showStatus('Rendering the song…');
  const r = await renderCurrentSong();
  const blob = encodeWav(normalize([r.L, r.R]), r.sampleRate);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${songs.song.name.replace(/[^\p{L}\p{N} _.-]/gu, '').trim() || 'song'}.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  showStatus(`Downloaded ${a.download} (${Math.round(r.frames / r.sampleRate)} s).`);
}

const arranger = songs
  ? new Arranger(document.querySelector('#arranger'), {
      store: songs,
      player,
      onSelectBlock: () => (lastFocus = 'song'),
      onNewSong: (name) => guarded(() => newSong(name)),
      onSelectSong: (id) => guarded(() => selectSong(id)),
      onDeleteSong: (id) => guarded(() => deleteSong(id)),
      onEditPart: (id) =>
        guarded(async () => {
          await openPart(id);
          showView('loop');
        }),
      onNewPart: () => guarded(newPart),
      onCopyPart: (id) => guarded(() => copyPart(id)),
      onStatus: (msg) => showStatus(msg),
      secPerBar: () => {
        const sig = songs.song.sig || transport.sigName;
        return (songs.song.bpm ? 60 / songs.song.bpm : transport.spb) * SIGNATURES[sig].beats;
      },
      onDeletePart: (id) => guarded(() => deletePart(id)),
      onPlay: (opts) => guarded(() => playSong(opts)),
      onDownload: () => guarded(downloadSong),
    })
  : null;

if (songs) {
  // Editing the song while it plays: re-render and keep playing from the same spot.
  songs.addEventListener('change', (e) => {
    renderPartBar();
    if (e.detail === 'songs' || e.detail === 'parts') render();
    if (!player.playing || !['arrangement', 'part-data', 'parts'].includes(e.detail)) return;
    clearTimeout(rerenderT);
    rerenderT = setTimeout(() => guarded(async () => player.setRender(await renderCurrentSong())), 350);
  });
  player.addEventListener('change', () => syncTransport());
  $('#viewSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (!b) return;
    // Independent toggles: either view on, or both (at least one stays on).
    const v = { ...getViews() };
    v[b.dataset.view] = !v[b.dataset.view];
    if (v.loop || v.song) applyViews(v);
  });
  $('#partSelect').addEventListener('change', (e) => guarded(() => openPart(e.target.value)));
  $('#newPartBtn').addEventListener('click', () => guarded(newPart));
  $('#copyPartBtn').addEventListener('click', () => guarded(() => copyPart()));
  $('#renamePartBtn').addEventListener('click', () => {
    const p = songs.currentPart;
    const name = p && prompt('Rename part:', p.name);
    if (name) songs.renamePart(p.id, name.trim());
  });
}

/** Which views are showing: { loop, song } (older single-view setting is carried over). */
function getViews() {
  const v = settings.get('ui.views');
  if (v) return v;
  const old = settings.get('ui.view');
  return { loop: old !== 'song', song: old === 'song' };
}

function applyViews(v) {
  if (!songs) return;
  if (!v.loop && !v.song) v = { ...v, loop: true };
  settings.set('ui.views', v);
  $('#workspace').classList.toggle('hide-loop', !v.loop);
  $('#arranger').hidden = !v.song;
  for (const b of $('#viewSeg').children) {
    b.classList.toggle('active', !!v[b.dataset.view]);
    b.setAttribute('aria-pressed', String(!!v[b.dataset.view]));
  }
  if (v.song) arranger.render();
  if (!v.loop) lanes.select(null);
}

function showView(name) {
  applyViews({ ...getViews(), [name]: true });
}

// ---------------------------------------------------------------- boot
document.querySelectorAll('[data-feature]').forEach((el) => (el.hidden = !FEATURES[el.dataset.feature]));
$('#edition').textContent = EDITION === 'full' ? 'full' : 'base';
showTab(settings.get('ui.tab') || 'loop');
$('#version').textContent = `v${VERSION}`;

(async () => {
  if (FEATURES.sampling) await library.load();
  if (songs) {
    await songs.load();
    if (!songs.songs.length) {
      // First run with songs: the loop you already had becomes Part 1 of Song 1.
      const legacy = FEATURES.persistence ? await storage.loadSession() : null;
      const session = legacy?.layers?.length ? legacy : null;
      await songs.createSong('Song 1', { firstPart: { name: 'Part 1', session, drums: drums.snapshot(), synth: synth.snapshot(), bars: session?.bars || settings.get('bars') } });
      if (session) songs.setSongTempo(60 / session.spb, session.sig);
    } else {
      const want = settings.get('song.current');
      await songs.selectSong(songs.songs.some((x) => x.id === want) ? want : songs.songs[0].id);
    }
    await loadCurrentPart();
    if (savedSession) showStatus(`“${songs.currentPart.name}” from “${songs.song.name}” is ready. Tap the pedal to play it.`);
    applyViews(getViews());
  } else if (FEATURES.persistence) {
    const s = await storage.loadSession();
    if (s?.layers?.length) {
      savedSession = s;
      showStatus('Your saved loop is ready. Tap the pedal to play it.');
    }
  }
  render();
  renderInput();
  renderMidi();
  applySource();
  lanes.sync();
  updateLatency();
  // Reconnect MIDI silently if permission was granted before.
  if (midi.supported && navigator.permissions) {
    try {
      const perm = await navigator.permissions.query({ name: 'midi' });
      if (perm.state === 'granted') await midi.init();
    } catch {}
  }
  renderMidi();
  requestAnimationFrame(draw);
  // Show the guide automatically on the first visit.
  try {
    if (!localStorage.getItem('soundnoise.guideSeen')) {
      localStorage.setItem('soundnoise.guideSeen', '1');
      $('#guide').showModal();
    }
  } catch {}
})();
