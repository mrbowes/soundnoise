# soundnoise

A browser looper: record a phrase, loop it forever, stack overdubs on top. It works like a looper pedal, driven by mouse, keyboard or a MIDI keyboard/foot controller.

Plain HTML + JavaScript (ES modules), no build step. Built for desktop Chrome.

## Run it

Any static server works (the mic and AudioWorklet need `http://localhost` or `https://`, not `file://`):

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Or enable GitHub Pages for this repo (Settings → Pages → Deploy from branch → `main` / root).

`?edition=base` previews the base edition (default mic only, no saving).

## Controls

| Pedal (click, **Space**, or MIDI pedal) | Action |
| --- | --- |
| Tap | Record → close loop → overdub on/off · Play when stopped |
| Double-tap | Stop |
| Hold 1.5 s | Undo last overdub (hold again to redo) |
| Double-tap + hold 2 s | Clear |

Keyboard: **R** rec/play/dub · **S** stop · **Z** / **Shift+Z** undo/redo · hold **C** clear · **M** metronome · **T** tap tempo · **↑/↓** tempo.

MIDI: by default the **sustain pedal (CC 64)** on a connected keyboard is the main pedal. Every action can be mapped with *Learn*.

## Layer lanes & editing

Under the pedal, every layer has a lane with its waveform on a bar/beat grid. Tap a lane to open its editor:

- **Move in time:** drag the waveform sideways, or use the −1/16 · −5 ms · +5 ms · +1/16 buttons. Moves wrap around the loop and snap to 16th notes unless **Snap** is off.
- **Volume, pan, solo, mute, reverse,** **Reset edits**, and **Delete layer** (any layer, not only the last; the Delete key works too, and Redo brings it back to the same row).

Edits are non-destructive: the original recording is kept and the edits are applied at playback, saved with the loop, and included in the (stereo) WAV download.

## Layout

Desktop: the pedal and transport sit beside a tabbed settings panel (Loop · Metronome · Tuner · Input · Layers · Samples · MIDI; the last tab is remembered), with the layer lanes and the drum/synth editors full width underneath. Phones stack pedal → lanes/editors → settings. A soft limiter on the master output keeps the combined mix from clipping.

## Drum machine

Set **Record from → Drums** in the Input panel. An 8-voice step sequencer (kick, snare, clap, rim, hat, open hat, low/high tom) with **808, 909, Lo-fi and Dance** kits (all synthesized, level-matched), presets, swing, accents, per-voice mute, and either one repeated bar or a different pattern per bar.

- The pattern is a live **instrument lane**: it plays in sync with the loop and stays editable.
- **Bounce to layer** renders it offline (sample-accurate) into a normal audio layer and mutes the pattern. With no loop yet, **Start a loop from this beat** makes it the first layer.
- **Live pads:** with Drums as the input, tapping pad names or MIDI keys (by pitch class: C kick, C# rim, D snare, D# clap, E low tom, F# hat, G high tom, A# open hat) plays the kit, and the pedal records it. Pads skip the mic's latency compensation, since only the speaker delay applies. MIDI note bindings for looper actions are suspended while an instrument is the input; pedal (CC) bindings still work.

Code: `js/instruments/drum-kits.js` (voices), `js/instruments/drums.js` (sequencer, scheduling on `transport.onBeat`, offline render), `js/ui/drum-editor.js`.

## Synth

Set **Record from → Synth**. A subtractive synth (2 oscillators → resonant low-pass with envelope → ADSR) with presets **Lead, Bass, Pluck, Keys, Pad, Soft**.

- **Chords (poly):** up to 8 voices (oldest note is stolen past that). **Lead (mono):** one note at a time with glide.
- **Scale-locked note grid:** pick key and scale (major, minor, dorian, mixolydian, pentatonics, blues, chromatic); rows only show notes in the key. Notes are stored relative to the root, so changing the key transposes the part and changing the scale snaps notes into it.
- **Place** single notes, diatonic **chords** (root–3rd–5th) or **7th chords** (7-note scales only). Tap to add, drag right to lengthen, tap a note to delete. 1-bar or per-bar patterns.
- **Live:** on-screen two-octave keyboard (multi-touch) or MIDI keys; with Synth as the input the pedal records it (output-latency compensation only).
- Same lane / preview / **Bounce** / export behaviour as the drums. Code: `js/instruments/synth-engine.js`, `js/instruments/synth.js`, `js/ui/synth-editor.js`.

## Samples (full edition)

A small **sample library** (12 clips, ≤10 s each, mono, normalised), imported from files or recorded from the mic, stored in IndexedDB.

- Non-destructive **trim** (drag handles on the waveform), **root note** (auto-detected with YIN pitch detection), **one-shot** or **loop while held** (adjustable loop region).
- **On the synth:** pitched across the keys by playback rate, through the synth's filter and envelope; works for chords, mono glide, the note grid, live keys, bounce and export.
- **On drum pads:** put a sample on any pad, or **chop** it onto all 8 pads, at detected hits (spectral-flux onsets) or in equal slices.
- Deleting a sample returns pads and the synth to their built-in sounds.

Code: `js/instruments/samples.js` (library, analysis), `js/ui/sample-panel.js`; playback in `synth-engine.js` (`startSampleVoice`) and `drums.js` (`playSlice`).

## Songs & arranger (full edition)

- **Song list:** several named songs, each with one tempo + time signature (set by its first recording), its parts and an arrangement.
- **Parts:** the loop station always edits the song's *current part* (Part menu above the lanes) and saves into it automatically: recorded layers with their edits, plus that part's drum and synth patterns. New / rename / duplicate / delete parts; parts can differ in length.
- **Views:** *Loop station* and *Song* are independent toggles above the lanes; show either or both.
- **Arranger (Song view):** a bar timeline of blocks (part × repeats). Drag to reorder, set repeats, and switch individual layers or instrument patterns off per block. Blocks are linked to their part, so editing a part updates every block.
- **Timeline editing:** drag a block's edges to change its repeats; Ctrl/⌘+C and Ctrl/⌘+V copy a block and paste it at the red marker, which is placed by clicking the ruler (also past the end). Gaps are held by *silence* blocks (`rest: true`, repeats = bars). Pasting or stretching into silence uses it up; elsewhere later blocks move along. A paste never cuts a part mid-loop.
- **Copy to new part:** a new, unlinked part that starts with the same layers, edits and patterns.
- **Playback & export:** the arrangement is rendered offline (each part's components cached until it changes) and played as one buffer, with seeking and loop-a-block; edits made while it plays re-render in place. **Download song** gives a stereo WAV.
- Storage (IndexedDB v3): `songs`, `parts` (settings + patterns), `partAudio` (loop audio). A loop saved before songs existed is migrated into Song 1 / Part 1.

Code: `js/song/store.js`, `js/song/render.js`, `js/song/player.js`, `js/ui/arranger.js`.

## Tuner

YIN pitch detection on the mic / interface input, tapped separately from recording. Presets for guitar, bass, ukulele, banjo, bowed strings and mandolin, plus chromatic and custom tunings, adjustable A4, automatic or fixed string, and reference tones. Code: `js/audio/tuner.js` (tunings live in `TUNINGS`), `js/ui/tuner-panel.js`.

## Studio look

The **Studio** link in the footer switches to a vintage recording-studio skin: brushed-aluminium and navy rack units with screws, an amber VU-meter pedal, illuminated pushbuttons, knob-cap sliders and LEDs. The choice is remembered. Styles live in `css/studio.css`, scoped to `html[data-theme="studio"]`.

## Modes

- **Bar mode:** pick 1/2/4/8/16 bars. Recording starts on beat one after the count-in, which always restarts from your tap, even if the metronome is already running (with count-in set to None, it starts on the next bar). Then it auto-closes. Tap early to close on the nearest bar line.
- **Free mode:** recording starts the instant you tap and ends when you tap again. The loop keeps its exact length, and the tempo is adjusted so it is a whole number of bars (so the metronome, and later a sequencer, line up with it).

## Latency

Recorded audio arrives late (speaker output + input path). Each take is shifted back by the latency value so overdubs land on the beat. Use **Calibrate** (speakers, not headphones, quiet room) or set it by hand: if overdubs sound late, increase it.

## Code map

```
js/
  config.js            edition feature flags (base / full)
  main.js              UI + wiring
  looper.js            state machine, layers, undo/redo, timing math
  settings.js          localStorage settings
  storage.js           IndexedDB loop persistence
  ticker.js            worker-driven 20 ms tick (keeps going in background tabs)
  util.js
  audio/
    engine.js          AudioContext + buses (loop, click, master)
    transport.js       shared musical clock with look-ahead scheduling (+ time signatures)
    metronome.js       synthesized click voices
    capture-worklet.js audio-thread input capture, frame-stamped chunks
    capture.js         rolling input history + capture sessions
    input.js           mic / interface input, monitoring
    calibrate.js       round-trip latency measurement
    wav.js             mixdown + WAV export
  ui/
    lanes.js           layer lanes: waveforms, playhead, select, drag-to-slide
    layer-editor.js    edit panel for the selected layer
  controls/
    gestures.js        tap / double-tap / hold detection
    midi.js            Web MIDI input + learn
```

### Timing model

`S` is the audio-clock time of loop position 0 and `L` the loop length. A captured frame `f` belongs to loop position `(f − latency·sr − S·sr) mod LF`. Takes keep their raw input chunks and are rendered into loop-length buffers with that mapping. Layers play as looping `AudioBufferSourceNode`s started at sample-accurate times. While an overdub is in progress, its buffer is swapped seamlessly every half loop, so you hear earlier passes of it on later passes.

## Roadmap

- **Multi-track:** several `Looper` instances sharing one transport. Gated by `FEATURES.multiTrack`.
- **Safari / iOS:** test AudioWorklet + getUserMedia quirks, and the lack of Web MIDI.
