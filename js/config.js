// Edition / feature flags.
//
// "base" = the simple free version: default mic only, no saving between visits.
// "full" = everything: input selection, monitoring, channel select, saving, export.
//
// The default is "full" for now. Preview the base edition with ?edition=base in the URL.
// Future expansion points (multi-track, sequencer) get a flag here first.

const EDITIONS = {
  base: {
    inputSelection: false, // choose input device + channel (interfaces)
    monitoring: false,     // hear your input through the app
    persistence: false,    // keep the loop between visits (IndexedDB)
    exportWav: false,      // download the mix as a WAV
    multiTrack: false,     // future: several independent loop tracks
    drums: true,           // drum machine (step sequencer + live pads)
    synth: true,           // synth sequencer (chords) + live keys
    sampling: false,       // sample library (full edition): your own sounds on synth keys and drum pads
    arranger: false,       // songs: several named loops (parts) arranged into a song
  },
  full: {
    inputSelection: true,
    monitoring: true,
    persistence: true,
    exportWav: true,
    multiTrack: false,
    drums: true,
    synth: true,
    sampling: true,
    arranger: true,
  },
};

const requested = new URLSearchParams(location.search).get('edition');
export const EDITION = EDITIONS[requested] ? requested : 'full';
export const FEATURES = EDITIONS[EDITION];

// App version, shown in the header. Bump with each release:
// patch (0.5.1) for fixes, minor (0.6.0) for new features.
export const VERSION = '0.11.2';
