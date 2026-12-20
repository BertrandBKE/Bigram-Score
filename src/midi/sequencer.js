// Séquenceur : le score garde un beat ABSOLU de temps musicaux continus
// (32 par ligne en paysage). La colonne de barre est purement visuelle et ne
// consomme aucun temps : lecture et écriture partagent donc le même beat.
// Le tempo ne sert qu'à la conversion en secondes.
//
// Les notes sont programmées à l'avance sur l'horloge Web Audio, avec une
// marge de SCHEDULE_AHEAD secondes. Le requestAnimationFrame ne sert qu'à
// dessiner la tête de lecture : une frame en retard ne décide plus de l'heure
// d'une attaque, donc le rythme reste régulier même si le rendu saccade.
//
// La tête affichée suit l'heure réellement entendue à la sortie audio (via
// getOutputTimestamp quand c'est disponible). Les heures de notes, elles, sont
// calculées depuis l'horloge audio, sans décalage arbitraire : la ligne et le
// son arrivent ensemble même si la latence annoncée par le navigateur change.

import { playBeatFor } from '../core/geometry.js?v=212';
import {
  noteEnd, scoreLimit, scoreSpec, tempoAt, setTempoMark, TEMPO, DEFAULT_VELOCITY,
  audibleTrackIds, trackSound, measureAt, swingBeat, swingDelay, swingLocked,
  beginNoteCache, endNoteCache
} from '../core/score.js?v=212';

const playOf = (score, beat) => playBeatFor(beat, scoreSpec(score).beatsPerLine);
import { beatToSeconds, secondsToBeat } from '../core/tempo.js?v=212';

// Assez pour absorber une frame sautée, sans programmer trop loin (un
// changement de tempo ou de piste pendant la lecture reste réactif).
const SCHEDULE_AHEAD = 0.2;

// Une note tient jusqu'à la prochaine note (toute hauteur), sauf chevron >.
// Seules les pistes audibles sont jouées ; chaque événement porte le son de
// sa piste pour que le moteur choisisse piano ou guitare. Le swing est appliqué
// ici, donc lecture et export MIDI partagent exactement le même timing.
// Plancher historique : 0,25 temps. Avec le swing triolet, le plus petit écart
// swingué est 1/6 temps en /4 (1/3 en /2, donc le plancher 0,25 suffit) : on
// n'abaisse que le cas qui en a besoin.
function swungMinDuration(score, rawStart, rawEnd, track, locked) {
  if (!swingDelay(score, rawStart, track, locked)) return 0.25;
  const sub = Math.round(measureAt(score, rawStart).subdivision);
  if (sub !== 2 && sub !== 4) return 0.25;
  return Math.min(0.25, 2 / (3 * sub));
}

export function buildEvents(score, trackIds = null) {
  beginNoteCache(score);
  try {
    const audible = new Set(trackIds ?? audibleTrackIds(score));
    const notes = (score.notes ?? [])
      .filter(n => audible.has(n.trackId ?? 1))
      .sort((a, b) => a.beat - b.beat || a.midi - b.midi);
    return notes.map(note => {
      const track = note.trackId ?? 1;
      const locked = swingLocked(score, note.beat, track);
      const rawStart = note.beat;
      const rawEnd = noteEnd(score, note);
      // Le beat est déjà un temps jouable : une note au beat 32 est attaquée
      // au début de la ligne suivante, sans décalage de colonne de barre.
      const start = playOf(score, swingBeat(score, rawStart, track, locked));
      const end = playOf(score, swingBeat(score, rawEnd, track, locked));
      const min = swungMinDuration(score, rawStart, rawEnd, track, locked);
      const duration = Math.max(min, end - start);
      return {
        // Le SOE ne décale que l'écriture : sa ligne rouge a la même fréquence
        // que celle du système, donc le MIDI envoyé reste la note elle-même.
        id: note.id, midi: note.midi,
        start, duration,
        end: start + duration, trackId: track,
        velocity: note.velocity ?? DEFAULT_VELOCITY,
        sound: trackSound(score, track)
      };
    });
  } finally {
    endNoteCache(score);
  }
}

// La lecture s'arrête au chevron de la dernière note audible s'il existe,
// même s'il est plus long qu'un temps ; sinon un temps après l'attaque.
export function stopBeatFor(score, trackIds = null) {
  const audible = new Set(trackIds ?? audibleTrackIds(score));
  const notes = (score.notes ?? []).filter(n => audible.has(n.trackId ?? 1));
  if (!notes.length) return 0;
  let last = notes[0];
  for (const note of notes) if (note.beat > last.beat) last = note;
  const track = last.trackId ?? 1;
  const locked = swingLocked(score, last.beat, track);
  const hasEnd = Number.isFinite(last.endBeat) && last.endBeat > last.beat;
  const start = playOf(score, swingBeat(score, last.beat, track, locked));
  const end = hasEnd
    ? playOf(score, swingBeat(score, noteEnd(score, last), track, locked))
    : start + 1;
  const spec = scoreSpec(score);
  const cap = playBeatFor(Math.max(spec.pageBeats, scoreLimit(score)), spec.beatsPerLine);
  return Math.max(0, Math.min(cap, end));
}

export function createSequencer({ score, audio, tempo = null,
                                  onPlayhead = () => {}, onState = () => {} }) {
  if (tempo != null) setTempoMark(score, 0, tempo);
  let playing = false;
  let raf = null;
  let startCtx = 0;
  let startBeat = 0;
  let latency = 0;
  let events = [];
  let scheduled = new Set();
  let stopBeat = stopBeatFor(score);

  // La carte de tempo est convertie dans le repère de lecture : les repères
  // du score restent à leur beat, et `playOf` est identitaire dans le modèle
  // de temps continu (la colonne de barre n'ajoute aucun temps).
  function tempoMap() {
    const marks = new Map();
    const list = Array.isArray(score.tempos) && score.tempos.length
      ? [...score.tempos].sort((a, b) => a.beat - b.beat)
      : [{ beat: 0, bpm: tempoAt(score) }];
    for (const mark of list) {
      marks.set(playOf(score, mark.beat),
        Math.max(TEMPO.min, Math.min(TEMPO.max, Number(mark.bpm) || 120)));
    }
    if (!marks.has(0)) marks.set(0, tempoAt(score, 0));
    return { tempos: [...marks].map(([beat, bpm]) => ({ beat, bpm })) };
  }

  function playhead() {
    if (!playing) return null;
    const map = tempoMap();
    // Les notes sont programmées à startCtx + beatToSeconds(...). La tête doit
    // suivre la même heure *telle qu'elle est entendue* : outputTime(), pas
    // currentTime() - latence estimée, qui peut être très différent sur une
    // sortie Bluetooth ou après un changement de périphérique.
    const heard = typeof audio.outputTime === 'function'
      ? audio.outputTime() : audio.currentTime() - latency;
    const elapsed = Math.max(0, heard - startCtx);
    const at = secondsToBeat(map, elapsed + beatToSeconds(map, startBeat));
    return Math.max(0, Math.min(stopBeat, at));
  }

  function activeAt(beat) {
    if (beat == null) return [];
    return events.filter(e => beat >= e.start && beat < e.end).map(e => e.id);
  }

  // Programme les attaques dont le beat est dans la fenêtre d'avance. L'heure
  // vient du beat et de la carte de tempo, jamais de l'instant où cette
  // fonction est appelée : c'est ce qui supprime la gigue du frame.
  function scheduleAhead() {
    if (!playing) return;
    const map = tempoMap();
    const origin = beatToSeconds(map, startBeat);
    const now = audio.currentTime();
    const horizon = secondsToBeat(map,
      Math.max(0, now - startCtx) + origin + SCHEDULE_AHEAD);
    for (const ev of events) {
      if (scheduled.has(ev.id)) continue;
      if (ev.start < startBeat - 1e-6) continue;
      if (ev.start > horizon) break; // événements triés par beat
      scheduled.add(ev.id);
      const when = startCtx + beatToSeconds(map, ev.start) - origin;
      const offWhen = startCtx + beatToSeconds(map, ev.end) - origin;
      const voice = audio.noteOn(ev.midi, when,
        ev.velocity ?? DEFAULT_VELOCITY, ev.sound, ev.trackId);
      audio.noteOff(ev.midi, offWhen, voice);
    }
  }

  function halt(notify = true) {
    playing = false;
    if (raf != null) cancelAnimationFrame(raf);
    raf = null;
    scheduled.clear();
    audio.allOff();
    onPlayhead(null, []);
    if (notify) onState(false);
  }

  function tick() {
    if (!playing) return;
    scheduleAhead();
    const at = playhead();
    if (at >= stopBeat) { onPlayhead(stopBeat, []); halt(); return; }
    onPlayhead(at, activeAt(at));
    raf = requestAnimationFrame(tick);
  }

  // L'API publique reçoit un beat de score (celui de la tête) ; le cœur du
  // séquenceur utilise le même beat, la colonne de barre n'ajoutant rien.
  function begin(fromBeat = 0) {
    beginPlay(playOf(score, fromBeat));
  }

  function beginPlay(fromPlayBeat = 0) {
    audio.ensure();
    // Une préécoute de clic peut encore sonner : on la coupe net avant la
    // première note, sinon on entend deux attaques de la même hauteur.
    audio.allOff?.(true);
    latency = typeof audio.latency === 'function' ? (audio.latency() || 0) : 0;
    // Précharge seulement les banques des pistes audibles ; sans attendre, la
    // synthèse de repli couvre les premiers instants si le décodage n'est pas
    // terminé.
    const audible = typeof score?.audibleTrackIds === 'function'
      ? score.audibleTrackIds()
      : (score?.tracks ?? []).filter(t => !t?.muted).map(t => t.id);
    const tracks = score?.tracks ?? [];
    for (const id of audible) {
      const track = tracks.find(t => t.id === id);
      const sound = track?.sound ?? 'piano';
      try { audio.preload?.(sound); } catch (_) {}
    }
    events = buildEvents(score);
    stopBeat = stopBeatFor(score);
    scheduled = new Set();
    playing = true;
    startBeat = Math.max(0, Math.min(stopBeat, fromPlayBeat));
    startCtx = audio.currentTime();
    tick();
    onState(true);
  }

  return {
    start(fromBeat = 0) { if (!playing) begin(fromBeat); },
    stop() { if (playing) halt(); },
    toggle(fromBeat = 0) { playing ? halt() : begin(fromBeat); },
    // Permet aux tests de faire avancer l'ordonnanceur sans dépendre d'une
    // frame ; la lecture normale l'appelle déjà depuis tick().
    schedule() { if (playing) scheduleAhead(); },
    setTempo(bpm) { return this.setTempoAt(0, bpm); },
    setTempoAt(beat, bpm) {
      const next = Math.max(TEMPO.min, Math.min(TEMPO.max, Number(bpm) || 120));
      if (playing) {
        const at = playhead() ?? 0;
        halt(false);
        setTempoMark(score, beat, next);
        beginPlay(at >= stopBeat ? 0 : at);
      } else {
        setTempoMark(score, beat, next);
        events = buildEvents(score);
        stopBeat = stopBeatFor(score);
      }
      return next;
    },
    // Recalcule les événements après un changement de piste (M/S, son, ajout).
    refresh() {
      if (!playing) {
        events = buildEvents(score);
        stopBeat = stopBeatFor(score);
        return;
      }
      const at = playhead() ?? 0;
      halt(false);
      beginPlay(at >= stopBeat ? 0 : at);
    },
    get playing() { return playing; },
    get tempo() { return tempoAt(score, 0); },
    // Recalculé à la demande : la partition peut changer sans que le
    // séquenceur ait été démarré (c'est le cas au chargement).
    get stopBeat() { return stopBeatFor(score); },
    get playhead() { return playhead(); },
    get activeIds() { return activeAt(playhead()); }
  };
}
