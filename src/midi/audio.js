// Moteur audio : piano échantillonné de la spirale exponentielle, avec la
// synthèse de la spirale comme repli tant que les échantillons décodent.

const SAMPLE_MIDIS = {
  C1: 36, E1: 40, 'G#1': 44,
  C2: 48, E2: 52, 'G#2': 56,
  C3: 60, E3: 64, 'G#3': 68,
  C4: 72, E4: 76, 'G#4': 80,
  C5: 84, E5: 88, 'G#5': 92,
  C6: 96
};

const SAMPLE_ORDER = Object.keys(SAMPLE_MIDIS)
  .map(key => SAMPLE_MIDIS[key]).sort((a, b) => a - b);
const MAX_VOICES = 16;
const RELEASE = 0.35;

// La partition écrit La3 = MIDI 69 et sonne La3 = 220 Hz ; le Mi juste
// au-dessus de Ko2 (MIDI 52) est écrit Mi2 et sonne le Mi grave de la guitare
// (MIDI 40 = 82,4 Hz). Le piano et la guitare transposent donc d'un octave vers
// le bas. Le violon et la contrebasse sont écrits à leur vraie tessiture : aucun
// décalage, le Sol grave du violon (MIDI 55) sonne 196 Hz. Le Mi grave de la
// contrebasse (MIDI 28) sonne E1 = 41,2 Hz (l'ancien −12 donnait 20,6 Hz, trop bas ;
// le réglage intermédiaire +12 donnait 82,4 Hz, trop haut). L'échantillon E1 de
// la banque est à MIDI 40 : nearestSample transpose donc vers le bas (rate ~0,63
// depuis l'ancre C1 = 36). On transpose ici, à la frontière audio seulement :
// le score, les beats et les touches de noteOff gardent le MIDI d'origine.
export const PLAY_OCTAVE_SHIFTS = Object.freeze({
  piano: -12,
  guitar: -12,
  violin: 0,
  contrabajo: 0
});
export const PLAY_OCTAVE_SHIFT = PLAY_OCTAVE_SHIFTS.piano;
export function playedMidi(midi, sound = 'piano') {
  return Number(midi) + (PLAY_OCTAVE_SHIFTS[sound] ?? PLAY_OCTAVE_SHIFT);
}

// Quatre bibliothèques, mêmes repères de hauteur. Le piano reste un JSON
// base64 (historique) ; la guitare, le violon et le contrabajo sont chargés
// depuis leurs fichiers MP3. La liste explicite évite les fichiers absents.
const LIBRARIES = {
  piano: { label: 'Piano', kind: 'json',
    url: new URL('../../assets/piano-samples.json', import.meta.url) },
  guitar: { label: 'Guitare', kind: 'mp3',
    url: new URL('../../assets/guitar/', import.meta.url),
    // La guitare s'arrête à C5 : au-delà, nearestSample retombe sur C5.
    names: ['C1', 'E1', 'G#1', 'C2', 'E2', 'G#2', 'C3', 'E3', 'G#3',
      'C4', 'E4', 'G#4', 'C5'] },
  violin: { label: 'Violon', kind: 'mp3',
    url: new URL('../../assets/violin/', import.meta.url),
    // Banque VL : G#2 … C6. Le Sol grave du violon (MIDI 55 = 196 Hz) est
    // joué depuis G#3, à un demi-ton près. Aucune transposition d'octave :
    // contrairement au piano, le MIDI écrit est la hauteur réellement jouée.
    names: ['G#2', 'C3', 'E3', 'G#3', 'C4', 'E4', 'G#4',
      'C5', 'E5', 'G#5', 'C6'] },
  contrabajo: { label: 'Contrabajo', kind: 'mp3',
    url: new URL('../../assets/contrabajo/', import.meta.url),
    // La banque s'arrête à E4 ; au-delà, nearestSample retombe dessus.
    names: ['C1', 'E1', 'G#1', 'C2', 'E2', 'G#2', 'C3', 'E3', 'G#3',
      'C4', 'E4'] }
};

export const SOUND_NAMES = Object.keys(LIBRARIES);
export function soundLabel(sound) {
  return (LIBRARIES[sound] ?? LIBRARIES.piano).label;
}

function arrayBufferFromBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export function createAudioEngine() {
  let ctx = null;
  let master = null;
  let order = 0;
  const libraries = Object.fromEntries(Object.entries(LIBRARIES).map(([name, config]) =>
    [name, { name, config, samples: new Map(), loading: null }]));
  const voices = new Map(); // midi -> Set<voice>
  const active = new Set();
  const trackVolumes = new Map(); // id -> 0..1, mémorisé avant même le contexte
  const trackNodes = new Map();   // id -> GainNode

  function decode(buffer) {
    return new Promise((resolve, reject) => {
      const result = ctx.decodeAudioData(buffer, resolve, reject);
      if (result && typeof result.then === 'function') result.then(resolve, reject);
    });
  }

  function loadSamples(sound = 'piano') {
    const lib = libraries[sound] ?? libraries.piano;
    if (lib.loading) return lib.loading;
    const names = SAMPLE_ORDER
      .map(midi => ({
        midi,
        name: Object.keys(SAMPLE_MIDIS).find(k => SAMPLE_MIDIS[k] === midi)
      }))
      .filter(item => !lib.config.names || lib.config.names.includes(item.name));
    lib.loading = (async () => {
      if (lib.config.kind === 'json') {
        const response = await fetch(lib.config.url);
        if (!response.ok) throw new Error(`${lib.config.url}: ${response.status}`);
        const data = await response.json();
        await Promise.all(names.map(({ midi, name }) => {
          const base64 = data[name];
          if (!base64) return null;
          return decode(arrayBufferFromBase64(base64))
            .then(buffer => { lib.samples.set(midi, buffer); })
            .catch(() => null);
        }));
        return;
      }
      await Promise.all(names.map(async ({ midi, name }) => {
        // '#' doit être échappé : sinon il serait lu comme une ancre d'URL.
        const url = new URL(`${encodeURIComponent(name)}.mp3`, lib.config.url);
        const response = await fetch(url);
        if (!response.ok) return;
        const buffer = await decode(await response.arrayBuffer());
        lib.samples.set(midi, buffer);
      }));
    })().catch(() => null);
    return lib.loading;
  }

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('Web Audio indisponible');
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 18;
      comp.ratio.value = 3;
      comp.attack.value = 0.006;
      comp.release.value = 0.25;
      master = ctx.createGain();
      master.gain.value = 0.5;
      master.connect(comp);
      comp.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  // Charge une banque à la demande (idempotent). La création du contexte reste
  // séparée pour ne pas télécharger d'audio avant le premier geste/lecture.
  function preload(sound = 'piano') {
    ensure();
    return loadSamples(sound);
  }

  // Chaque piste a son propre bus : bouger un fader agit immédiatement sur les
  // notes déjà attaquées, pas seulement sur les suivantes.
  function trackGain(id) {
    const key = Number(id) || 1;
    if (!ctx) return null;
    let node = trackNodes.get(key);
    if (!node) {
      node = ctx.createGain();
      node.gain.value = trackVolumes.has(key) ? trackVolumes.get(key) : 1;
      node.connect(master);
      trackNodes.set(key, node);
    }
    return node;
  }

  function setTrackVolume(id, volume) {
    const key = Number(id) || 1;
    const n = Number(volume);
    const value = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
    trackVolumes.set(key, value);
    const node = trackNodes.get(key);
    if (node && ctx) node.gain.setTargetAtTime(value, ctx.currentTime, 0.01);
    return value;
  }

  function trackVolume(id) {
    const key = Number(id) || 1;
    return trackVolumes.has(key) ? trackVolumes.get(key) : 1;
  }

  function nearestSample(lib, midi) {
    let best = null;
    let bestDistance = Infinity;
    for (const m of SAMPLE_ORDER) {
      if (!lib.samples.has(m)) continue;
      const d = Math.abs(m - midi);
      if (d < bestDistance) { bestDistance = d; best = m; }
    }
    return best;
  }

  function attach(midi, voice) {
    if (!voices.has(midi)) voices.set(midi, new Set());
    voices.get(midi).add(voice);
    active.add(voice);
    voice.order = order++;

    if (active.size > MAX_VOICES) {
      let oldest = null;
      for (const v of active) if (!oldest || v.order < oldest.order) oldest = v;
      if (oldest) fadeOut(oldest, ctx.currentTime, 0.09);
    }
  }

  function fadeOut(voice, when, seconds = RELEASE) {
    if (!ctx || voice.stopping) return;
    voice.stopping = true;
    const t = Math.max(ctx.currentTime, when ?? ctx.currentTime);
    const param = voice.gain.gain;
    // Éviter cancelAndHoldAtTime : selon les navigateurs, il peut réévaluer un
    // ramp futur et produire une seconde attaque. Écrire param.value ici
    // figerait la valeur d'aujourd'hui (souvent 0 pour une note programmée)
    // au lieu de celle au moment t : setTargetAtTime part au contraire de la
    // valeur réelle de l'enveloppe à t, immédiat ou différé.
    param.cancelScheduledValues(t);
    param.setTargetAtTime(0, t, seconds / 3);
    for (const src of voice.sources) {
      try { src.stop(t + seconds + 0.02); } catch (_) { /* déjà arrêté */ }
    }
    active.delete(voice);
    voices.get(voice.midi)?.delete(voice);
    if (voices.get(voice.midi)?.size === 0) voices.delete(voice.midi);
  }

  function noteOn(midi, when, velocity = 100, sound = 'piano', trackId = 1) {
    const c = ensure();
    const lib = libraries[sound] ?? libraries.piano;
    // Chargement à la demande : la première note d'une banque sonne en synthèse
    // de repli le temps que les échantillons décodent, puis la banque est prête.
    if (!lib.loading) loadSamples(sound);
    const t = Math.max(c.currentTime, when ?? c.currentTime);
    const pitch = playedMidi(midi, sound);
    const freq = 440 * Math.pow(2, (pitch - 69) / 12);
    const vel = 0.7 + 0.3 * (Math.max(0, Math.min(127, velocity)) / 127);
    const gain = c.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.connect(trackGain(trackId));

    const sampleMidi = nearestSample(lib, pitch);
    let voice;

    if (sampleMidi != null) {
      const src = c.createBufferSource();
      src.buffer = lib.samples.get(sampleMidi);
      src.playbackRate.value = Math.pow(2, (pitch - sampleMidi) / 12);
      const amp = 0.62 * Math.min(1.1, Math.pow(440 / freq, 0.05)) * vel;
      gain.gain.linearRampToValueAtTime(amp, t + 0.006);
      gain.gain.setTargetAtTime(amp * 0.78, t + 0.2, 0.8);
      src.connect(gain);
      src.start(t);
      voice = { midi, sound: lib.name, trackId: Number(trackId) || 1,
        gain, sources: [src], stopping: false };
      src.onended = () => { if (!voice.stopping) fadeOut(voice, c.currentTime, 0.01); };
    } else {
      // Repli : même synthèse que la spirale, avec trois partiels filtrés.
      const amp = 0.22 * Math.min(1.15, Math.pow(440 / freq, 0.12)) * vel;
      gain.gain.linearRampToValueAtTime(amp, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(amp * 0.42, t + 0.7);
      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 0.6;
      filter.frequency.setValueAtTime(Math.min(7000, Math.max(1400, freq * 9)), t);
      filter.frequency.exponentialRampToValueAtTime(Math.max(700, freq * 2.5), t + 1.1);
      const sources = [];
      for (const p of [{ r: 1, l: 1, d: 0.7 }, { r: 2, l: 0.35, d: 0.35 }, { r: 3, l: 0.12, d: 0.18 }]) {
        const osc = c.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = freq * p.r;
        const partial = c.createGain();
        partial.gain.setValueAtTime(p.l, t);
        partial.gain.exponentialRampToValueAtTime(p.l * 0.25, t + p.d);
        osc.connect(partial);
        partial.connect(filter);
        osc.start(t);
        sources.push(osc);
      }
      filter.connect(gain);
      voice = { midi, sound: lib.name, trackId: Number(trackId) || 1,
        gain, sources, stopping: false };
    }

    attach(midi, voice);
    return voice;
  }

  function noteOff(midi, when, voice) {
    if (!ctx) return;
    const t = Math.max(ctx.currentTime, when ?? ctx.currentTime);
    const set = voices.get(midi);
    if (!set) return;
    const list = voice && set.has(voice) ? [voice] : [...set];
    for (const v of list) fadeOut(v, t);
  }

  function allOff(fast = false) {
    if (!ctx) return;
    for (const voice of [...active]) fadeOut(voice, ctx.currentTime, fast ? 0.015 : RELEASE);
  }

  // Latence estimée, utilisée seulement en repli si getOutputTimestamp()
  // n'est pas disponible.
  function latency() {
    return ctx ? (ctx.baseLatency || 0) + (ctx.outputLatency || 0) : 0;
  }

  // Heure du contexte en train d'être réellement entendue à la sortie. Elle
  // vient de getOutputTimestamp() quand le navigateur le fournit : contrairement
  // à baseLatency + outputLatency, elle suit la vraie latence du périphérique,
  // y compris quand elle varie en cours de lecture.
  function outputTime() {
    if (!ctx) return 0;
    if (typeof ctx.getOutputTimestamp === 'function') {
      const ts = ctx.getOutputTimestamp();
      if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
        return ts.contextTime + Math.max(0, performance.now() - ts.performanceTime) / 1000;
      }
    }
    return ctx.currentTime - latency();
  }

  return {
    ensure,
    preload,
    noteOn,
    noteOff,
    allOff,
    setTrackVolume,
    trackVolume,
    currentTime: () => (ctx ? ctx.currentTime : 0),
    outputTime,
    latency,
    get state() { return ctx?.state ?? 'closed'; },
    get sampleCount() {
      return Object.values(libraries).reduce((sum, lib) => sum + lib.samples.size, 0);
    },
    sampleCountFor(sound) { return (libraries[sound] ?? libraries.piano).samples.size; },
    get loadingSamples() {
      return Object.values(libraries).some(lib => lib.loading !== null && lib.samples.size === 0);
    },
    ready(sound) {
      const lib = libraries[sound] ?? libraries.piano;
      if (lib.loading) return lib.loading;
      return Promise.resolve();
    }
  };
}
