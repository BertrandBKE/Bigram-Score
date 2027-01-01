import {
  MEASURE, clampMidi, lastPlayableTime,
  flowLimit, writeLimit, pageOfBeat, clampFlowBeat, flowBeat,
  coupledFlowLimit, coupledWriteLimit, coupledPageOfBeat,
  LAYOUTS, layoutSpec, layoutInfo, flowCap, REGISTER, REGISTER_PIANO,
  PIANO_OCTAVES, PIANO_SPEC, PIANO_PORTRAIT_SPEC, scoreFlowSpec,
  trackFlowSpec, trackFlowGeometry, spanOwner, systemTopY,
  registerForTrack, laForTrack, octavesForTrack,
  octaveShiftAt, octaveShiftOf, splitFlow, systemBoundaryBeat,
  musicalCount
} from './geometry.js?v=226';
import {
  snapBeat, resolveArcBeat, setArcDivision, resizeArc, parseArcs, cloneArcs,
  syncArcSegments, placeArcsNearNotes, arcContains,
  arcStorageSpec, trackArcSpec, migrateArcFrames
} from './arcs.js?v=226';
import { parseChords, cloneChords, syncChordIds } from './chords.js?v=226';
import {
  cleanText, parseComments, cloneComments, syncCommentIds,
  convertCommentPosition, scoreTextPages, TEXT_LIMITS
} from './texts.js?v=226';

let nextId = 1;

function defaultMeasures() {
  return [{ beat: 0, beats: MEASURE.defaultBeats, subdivision: MEASURE.defaultSubdivision }];
}

function defaultTempos(bpm = 120) {
  return [{ beat: 0, bpm: clampTempo(bpm) }];
}

function readMarkOffset(raw) {
  const dx = Number(raw?.dx);
  const dy = Number(raw?.dy);
  const out = {};
  // Bornage large (une page fait ~841 unités) ; le renderer reborné finement.
  if (Number.isFinite(dx) && dx !== 0) out.dx = Math.max(-5000, Math.min(5000, Math.round(dx * 2) / 2));
  if (Number.isFinite(dy) && dy !== 0) out.dy = Math.max(-5000, Math.min(5000, Math.round(dy * 2) / 2));
  return out;
}

function defaultTracks() {
  // Noir par défaut : avec une seule piste, le rendu reste identique à la v7.
  // Le système à 4 octaves est activé par l'import MIDI, pas par le piano
  // historique : les scores v111 gardent leurs 5 systèmes de 3 octaves.
  return [{ id: 1, name: 'Piano', sound: 'piano', color: '#000000',
    muted: false, solo: false, autoName: true, octaves: 3, volume: 1 }];
}

// La page de garde démarre sur la guitare, donc sur le modèle historique
// 5 systèmes × 3 octaves. Les imports et les scores anciens gardent le piano
// par défaut : `initialSound` ne change que les scores créés à l'ouverture.
function initialTracks(sound = 'piano') {
  const base = defaultTracks();
  if (sound !== 'guitar') return base;
  return [{ ...base[0], name: 'Guitare', sound: 'guitar' }];
}

// Les signatures courtes (/16, /32) imposent un BPM par temps Bigram plus
// élevé que la plage historique de l'éditeur. La lecture reste la même, mais
// l'import MIDI ne doit pas être écrêté à 300.
export const TEMPO = Object.freeze({ min: 30, max: 2000 });

// Le BPM a une définition maximale au centième : ni plus de deux décimales
// dans le score, ni dans ce qui est affiché ou réimporté.
export function clampTempo(value) {
  const bpm = Math.round((Number(value) || 120) * 100) / 100;
  return Math.max(TEMPO.min, Math.min(TEMPO.max, bpm));
}

// Zéros inutiles retirés : 120 → « 120 », 96,5 → « 96.5 », 226,006 → « 226.01 ».
export function formatBpm(value) {
  return String(clampTempo(value));
}

// Vélocité (v212) : les notes ont une vélocité MIDI 1…127, 100 par défaut.
// Elle est optionnelle dans le JSON (omise quand elle vaut 100), donc le
// schéma reste v10 et les scores historiques gardent exactement leur JSON.
export const DEFAULT_VELOCITY = 100;
export function clampVelocity(value) {
  const vel = Number(value);
  if (!Number.isFinite(vel)) return DEFAULT_VELOCITY;
  return Math.max(1, Math.min(127, Math.round(vel)));
}

// Swing (v208) : réglage GLOBAL, non destructif. Il ne déplace aucune note
// écrite : la grille, les arcs, les SOE et la sélection gardent leurs beats.
// Seuls le séquenceur et l'export MIDI appliquent ce retard.
export const SWING = Object.freeze({ min: 0, max: 100 });
export function clampSwing(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(SWING.min, Math.min(SWING.max, n)) : 0;
}

const SWING_EPS = 1e-6;

// Une note couverte par un arc de SA piste garde exactement son beat, bornes
// comprises. Son chevron est lui aussi verrouillé : appelé avec la même valeur
// pour l'attaque et la fin, ce garde-fou évite de décaler uniquement la fin.
export function swingLocked(score, beat, trackId = null) {
  if (!clampSwing(score?.swing) || !Number.isFinite(beat)) return false;
  const track = trackId ?? score.activeTrackId ?? 1;
  return (score.arcs ?? []).some(a =>
    (a.trackId ?? 1) === track && arcContains(a, beat));
}

// Retard d'une subdivision paire dans une mesure X/2 ou X/4. Les subdivisions
// impaires (1re, 3e…) et les positions qui ne tombent pas sur la grille restent
// intactes. À 100 %, le retard vaut un tiers de pas (cible triolet, rapport 2:1) :
// 0,5 → 2/3 en /2, 0,25 → 1/3 et 0,75 → 5/6 en /4.
export function swingDelay(score, beat, trackId = null, locked = false) {
  const percent = clampSwing(score?.swing);
  if (!percent || locked || !Number.isFinite(beat)
      || swingLocked(score, beat, trackId)) return 0;
  const mark = measureAt(score, beat);
  const sub = Math.round(mark.subdivision);
  if (sub !== 2 && sub !== 4) return 0;
  const step = 1 / sub;
  const raw = beat - mark.beat;
  const index = Math.round(raw / step);
  if (index % 2 === 0 || Math.abs(raw - index * step) > SWING_EPS) return 0;
  return percent / 100 * step / 3;
}

export function swingBeat(score, beat, trackId = null, locked = false) {
  const delay = swingDelay(score, beat, trackId, locked);
  return delay ? beat + delay : beat;
}

export function createScore(laMidi = 69, bpm = 120, initialSound = 'piano') {
  return {
    version: 10, layout: 'landscape', laMidi, measures: defaultMeasures(),
    tempos: defaultTempos(bpm), tracks: initialTracks(initialSound).map(t =>
      ({ ...t, laMidi })),
    notes: [], arcs: [], chords: [], octaveSpans: [], activeTrackId: 1, swing: 0,
    // v225 : champs texte additifs et optionnels.
    title: '', author: '', comments: []
  };
}

// Spécification de page d'un score. Le layout n'est pas un état de vue : il
// définit le nombre de colonnes, donc la numérotation absolue des beats.
export function scoreSpec(score) {
  return scoreFlowSpec(score);
}

const roundBeat = value => Math.round((Number(value) || 0) * 1e6) / 1e6;

// Conversion d'un beat absolu d'une page vers l'autre. Depuis la v193, le beat
// est un temps musical continu : la barre de fin de ligne est uniquement
// visuelle et ne consomme aucun temps. Changer de format conserve donc le beat
// tel quel ; seule la borne des 30 pages du format cible peut le réduire.
export function convertLayoutBeat(beat, fromLayout, toLayout) {
  const from = typeof fromLayout === 'string' ? layoutSpec(fromLayout) : fromLayout;
  const to = typeof toLayout === 'string' ? layoutSpec(toLayout) : toLayout;
  if (from.id === to.id) return roundBeat(beat);
  return roundBeat(clampFlowBeat(beat, flowCap(to)));
}

// Change la page d'un score en une seule opération. Les identifiants restent
// les mêmes : arcs et chevrons continuent de désigner les mêmes objets.
export function convertScoreLayout(score, targetLayout) {
  const target = layoutSpec(targetLayout).id;
  const fromSpec = scoreSpec(score);
  const from = fromSpec.id;
  if (from === target) return false;
  const EPS = 1e-6;
  // Chaque arc est stocké dans la référence native de SA piste, indépendante
  // des autres pistes : la conversion doit donc partir de cette référence-là.
  const oldFrames = new Map((score.arcs ?? []).map(arc => {
    const oldSpec = arcStorageSpec(score, arc);
    const segs = Array.isArray(arc.segments) && arc.segments.length
      ? arc.segments
      : syncArcSegments(arc, oldSpec);
    return [arc.id, {
      spec: oldSpec,
      segs: segs.map(s => ({ ...s, numberOffset: s.numberOffset ? { ...s.numberOffset } : null }))
    }];
  }));
  const findSourceSeg = (oldSegs, seg, fromArcSpec, toArcSpec) => {
    if (!oldSegs.length) return null;
    const probe = convertLayoutBeat(seg.startBeat, toArcSpec, fromArcSpec);
    return oldSegs.find(s => probe >= s.startBeat - EPS && probe < s.endBeat - EPS)
      ?? oldSegs.find(s => probe >= s.startBeat - EPS && probe <= s.endBeat + EPS)
      ?? oldSegs.reduce((best, s) => {
        const d = Math.abs(probe - (s.startBeat + s.endBeat) / 2);
        return !best || d < best.d ? { s, d } : best;
      }, null)?.s ?? null;
  };

  score.version = 10;
  score.layout = target;
  const toSpec = scoreFlowSpec(score);
  for (const mark of score.measures ?? []) {
    mark.beat = convertLayoutBeat(mark.beat, fromSpec, toSpec);
  }
  for (const mark of score.tempos ?? []) {
    mark.beat = convertLayoutBeat(mark.beat, fromSpec, toSpec);
  }
  for (const note of score.notes ?? []) {
    note.beat = convertLayoutBeat(note.beat, fromSpec, toSpec);
    if (Number.isFinite(note.endBeat)) {
      note.endBeat = convertLayoutBeat(note.endBeat, fromSpec, toSpec);
    }
  }
  for (const chord of score.chords ?? []) {
    chord.beat = convertLayoutBeat(chord.beat, fromSpec, toSpec);
  }
  for (const span of score.octaveSpans ?? []) {
    span.startBeat = convertLayoutBeat(span.startBeat, fromSpec, toSpec);
    span.endBeat = convertLayoutBeat(span.endBeat, fromSpec, toSpec);
  }
  // v225 : les commentaires restent sur leur page relative et s'adaptent
  // proportionnellement aux dimensions de la nouvelle page.
  for (const comment of score.comments ?? []) {
    Object.assign(comment, convertCommentPosition(comment, from, target));
  }

  // Conserver la position relative des arcs : on translate chaque segment de
  // l'écart de ligne rouge entre la référence source et la référence native
  // cible de sa piste. Le repositionnement près des notes reste réservé à
  // l'import MIDI et au reflow.
  const trackIds = (score.tracks ?? []).map(t => t.id);
  const geom = layoutInfo({ layoutId: target, visibleTracks: trackIds, mode: 'score' }, score);
  for (const arc of score.arcs ?? []) {
    const frame = oldFrames.get(arc.id) ?? { spec: fromSpec, segs: [] };
    const fromArcSpec = frame.spec;
    const toArcSpec = arcStorageSpec(score, arc);
    arc.startBeat = convertLayoutBeat(arc.startBeat, fromArcSpec, toArcSpec);
    arc.endBeat = convertLayoutBeat(arc.endBeat, fromArcSpec, toArcSpec);
    const oldSegs = frame.segs;
    arc.segments = null;
    // Une piste seule partage la spec de la vue ; dès qu'il y en a plusieurs,
    // chaque arc reste ancré dans sa propre référence native.
    if (toArcSpec === geom.spec) syncArcSegments(arc, geom.spec);
    else syncArcSegments(arc, toArcSpec);
    for (const seg of arc.segments ?? []) {
      const src = findSourceSeg(oldSegs, seg, fromArcSpec, toArcSpec);
      if (!src) continue;
      const dy = systemTopY(seg.system, toArcSpec, null)
        - systemTopY(src.system, fromArcSpec, null);
      if (Number.isFinite(src.yLeft)) seg.yLeft = src.yLeft + dy;
      if (Number.isFinite(src.yRight)) seg.yRight = src.yRight + dy;
      seg.originY = Number.isFinite(src.originY)
        ? src.originY + dy
        : (Number.isFinite(seg.yLeft) && Number.isFinite(seg.yRight)
          ? (seg.yLeft + seg.yRight) / 2 : seg.originY);
      if (src.orientation) seg.orientation = src.orientation;
      if (Number.isFinite(src.bulge)) seg.bulge = src.bulge;
      if (src.numberOffset) seg.numberOffset = { ...src.numberOffset };
    }
    const first = (arc.segments ?? [])[0];
    if (first) {
      if (first.orientation) arc.orientation = first.orientation;
      if (Number.isFinite(first.yLeft)) arc.yLeft = first.yLeft;
      if (Number.isFinite(first.yRight)) arc.yRight = first.yRight;
      if (Number.isFinite(first.bulge)) arc.bulge = first.bulge;
      arc.originY = Number.isFinite(first.originY)
        ? first.originY
        : (Number.isFinite(first.yLeft) && Number.isFinite(first.yRight)
          ? (first.yLeft + first.yRight) / 2 : arc.originY);
    }
  }
  return true;
}

export function trackById(score, id) {
  const list = score.tracks?.length ? score.tracks : defaultTracks();
  return list.find(t => t.id === Number(id)) ?? list[0];
}

export function validTrackId(score, id) {
  return trackById(score, id).id;
}

// Index de notes temporaire. L'import MIDI et buildEvents le construisent une
// seule fois : sans lui, chaque addNote/setEndBeat refiltrait tout le flux et
// un fichier de 20 000 notes passait plusieurs secondes par phase. Le cache
// n'est jamais sérialisé et est déposé en fin d'opération.
function liveCache(score) {
  const cache = score?.__noteCache;
  return cache && cache.source === score.notes ? cache : null;
}

export function beginNoteCache(score) {
  const existing = liveCache(score);
  if (existing) return existing;
  const byTrack = new Map();
  const byId = new Map();
  let maxBeat = 0;
  for (const note of score.notes ?? []) {
    const id = note.trackId ?? 1;
    let entry = byTrack.get(id);
    if (!entry) byTrack.set(id, entry = { notes: [], byId: new Map() });
    entry.notes.push(note);
    entry.byId.set(note.id, note);
    byId.set(note.id, note);
    maxBeat = Math.max(maxBeat, Number(note.beat) || 0, Number(note.endBeat) || 0);
  }
  for (const entry of byTrack.values()) entry.notes.sort((a, b) => a.beat - b.beat);
  score.__noteCache = { source: score.notes, byTrack, byId, maxBeat };
  return score.__noteCache;
}

export function addNoteToCache(score, note) {
  const cache = liveCache(score);
  if (!cache) return;
  const id = note.trackId ?? 1;
  let entry = cache.byTrack.get(id);
  if (!entry) cache.byTrack.set(id, entry = { notes: [], byId: new Map() });
  // L'import insère les notes par beat croissant : l'ajout reste O(1) et le
  // tableau trié reste valide pour defaultEnd().
  const last = entry.notes[entry.notes.length - 1];
  entry.notes.push(note);
  if (last && note.beat < last.beat) entry.notes.sort((a, b) => a.beat - b.beat);
  entry.byId.set(note.id, note);
  cache.byId.set(note.id, note);
  cache.maxBeat = Math.max(cache.maxBeat, Number(note.beat) || 0,
    Number(note.endBeat) || 0);
}

export function noteCacheTouch(score, note) {
  const cache = liveCache(score);
  if (!cache) return;
  cache.maxBeat = Math.max(cache.maxBeat, Number(note.beat) || 0,
    Number(note.endBeat) || 0);
}

export function endNoteCache(score) {
  score.__noteCache = null;
}

export function noteById(score, id) {
  return liveCache(score)?.byId.get(id);
}

// Vue en lecture seule limitée à une piste. Les fonctions de calcul (snap,
// division, fin naturelle) doivent ignorer les arcs et les notes des autres
// pistes, sans jamais remplacer les tableaux possédés par le score.
export function trackView(score, id) {
  if (id == null) return score;
  const trackId = validTrackId(score, id);
  const cached = liveCache(score)?.byTrack.get(trackId);
  return {
    ...score,
    notes: cached ? cached.notes
      : (score.notes ?? []).filter(n => (n.trackId ?? 1) === trackId),
    arcs: (score.arcs ?? []).filter(a => (a.trackId ?? 1) === trackId),
    chords: (score.chords ?? []).filter(c => (c.trackId ?? 1) === trackId)
  };
}

export function trackSound(score, id) {
  const sound = trackById(score, id).sound;
  return typeof sound === 'string' && sound ? sound : 'piano';
}

// Le La, le registre et le nombre d'octaves appartiennent à la piste. Le La
// du score reste le défaut des pistes qui n'en ont pas (scores historiques).
export function trackLaMidi(score, id) {
  return laForTrack(trackById(score, id), score?.laMidi ?? 69);
}

export function trackOctaves(score, id) {
  const track = trackById(score, id);
  return octavesForTrack(track);
}

export function trackRegister(score, id) {
  return registerForTrack(trackById(score, id));
}

// Pistes réellement entendues : Solo écrase Muet, comme sur une console.
export function audibleTrackIds(score) {
  const list = score.tracks?.length ? score.tracks : defaultTracks();
  const solos = list.filter(t => t.solo);
  if (solos.length) return solos.map(t => t.id);
  return list.filter(t => !t.muted).map(t => t.id);
}

const TRACK_COLORS = ['#000000', '#1e66cc', '#c2410c', '#15803d', '#7e22ce', '#b91c1c', '#0f766e'];

function trackName(name, sound, id) {
  if (typeof name === 'string' && name) return name;
  if (sound === 'piano') return `Piano ${id}`;
  if (sound === 'guitar') return 'Guitare';
  return sound;
}

// Crée une piste d'un id donné, sans écraser une piste existante. L'import MIDI
// s'en sert pour reproduire les pistes du fichier : les bankes audio connues
// (piano, guitare, contrabajo…) restent des simples chaînes, sans dépendance
// du cœur du score envers le moteur audio.
export function ensureTrack(score, id, name = null, sound = 'piano', options = {}) {
  if (!Array.isArray(score.tracks) || !score.tracks.length) score.tracks = defaultTracks();
  const trackId = Math.max(1, Math.round(Number(id) || 1));
  const found = score.tracks.find(t => t.id === trackId);
  if (found) return found;
  const chosen = typeof sound === 'string' && sound ? sound : 'piano';
  // Une piste créée comme piano reçoit son système large ; la piste historique
  // n°1 reste à 3 octaves tant qu'elle n'est pas réellement importée/choisie.
  const octaves = Number(options.octaves) === 4 ? 4
    : Number(options.octaves) === 3 ? 3
      : (chosen === 'piano' && trackId > 1 ? 4 : 3);
  const track = {
    id: trackId,
    name: trackName(name, chosen, trackId),
    sound: chosen,
    color: TRACK_COLORS[(trackId - 1) % TRACK_COLORS.length],
    muted: false, solo: false, volume: 1,
    autoName: options.autoName !== false,
    octaves
  };
  if (Number.isFinite(Number(options.laMidi))) {
    track.laMidi = Math.round(Number(options.laMidi));
  }
  score.tracks.push(track);
  score.tracks.sort((a, b) => a.id - b.id);
  return track;
}

export function addTrack(score, name = null, sound = 'guitar', options = {}) {
  const id = Math.max(0, ...(score.tracks ?? []).map(t => Number(t.id) || 0)) + 1;
  return ensureTrack(score, id, name, sound, options);
}

// Tempo actif à un beat : même règle que measureAt, mais en battements/minute.
// Le séquenceur reste propriétaire de la lecture ; le score possède les repères.
export function tempoAt(score, beat = 0) {
  const list = score.tempos?.length ? score.tempos : defaultTempos();
  let current = list[0].bpm;
  for (const mark of list) {
    if (mark.beat <= beat) current = mark.bpm;
    else break;
  }
  return clampTempo(current);
}

// beat est un temps absolu, comme pour un changement de mesure.
export function setTempoMark(score, beat, bpm) {
  if (!Array.isArray(score.tempos) || !score.tempos.length) score.tempos = defaultTempos();
  const at = roundBeat6(Math.max(0, Number(beat) || 0));
  const found = score.tempos.find(m => Math.abs(m.beat - at) < MARK_EPS);
  const target = found ?? { beat: at };
  target.beat = at;
  target.bpm = clampTempo(bpm);
  if (!found) {
    score.tempos.push(target);
    score.tempos.sort((a, b) => a.beat - b.beat);
  }
  return target;
}

export function removeTempoMark(score, beat) {
  if (!Array.isArray(score.tempos)) score.tempos = [];
  const at = roundBeat6(Math.max(0, Number(beat) || 0));
  const before = score.tempos.length;
  score.tempos = score.tempos.filter(m => Math.abs(m.beat - at) >= MARK_EPS);
  score.tempos.sort((a, b) => a.beat - b.beat);
  return score.tempos.length < before;
}

// Le nombre de pages n'est PAS stocké : il est déduit du beat maximal utilisé.
// `atBeat` permet d'écrire dans une page qui n'existe pas encore : c'est
// l'insertion elle-même qui la crée, comme un retour à la ligne dans un texte.
export function scoreMaxBeat(score, atBeat = 0) {
  let max = Math.max(0, Number(atBeat) || 0);
  for (const n of score.notes ?? []) max = Math.max(max, n.beat || 0, n.endBeat || 0);
  for (const a of score.arcs ?? []) max = Math.max(max, a.startBeat || 0, a.endBeat || 0);
  for (const c of score.chords ?? []) max = Math.max(max, c.beat || 0);
  for (const s of score.octaveSpans ?? []) max = Math.max(max, s.startBeat || 0, s.endBeat || 0);
  return max;
}

export function scoreLimit(score, atBeat = 0, geom = null) {
  const max = scoreMaxBeat(score, atBeat);
  const spec = geom?.spec ?? scoreSpec(score);
  return geom?.layout === 'coupled'
    ? coupledFlowLimit(max, { ...geom, ...spec, beatsPerLine: spec.beatsPerLine })
    : flowLimit(max, spec);
}

// Même bornage, mais sensible à la frontière de page : un beat tombant sur la
// colonne 32 ouvre la page suivante. Utilisé par les gestes d'écriture, jamais
// par le comptage des pages ni par la lecture.
export function scoreWriteLimit(score, atBeat = 0, geom = null) {
  const max = scoreMaxBeat(score, atBeat);
  const spec = geom?.spec ?? scoreSpec(score);
  return geom?.layout === 'coupled'
    ? coupledWriteLimit(max, { ...geom, ...spec, beatsPerLine: spec.beatsPerLine })
    : writeLimit(max, spec);
}

export function scorePageCount(score, atBeat = 0, geom = null) {
  const max = scoreMaxBeat(score, atBeat);
  const spec = geom?.spec ?? scoreSpec(score);
  const pages = geom?.layout === 'coupled'
    ? coupledPageOfBeat(max, { ...geom, ...spec, beatsPerLine: spec.beatsPerLine }) + 1
    : pageOfBeat(max, spec) + 1;
  return scoreTextPages(score, pages);
}

// Mesure active à un beat donné. Le flux peut en contenir plusieurs ; pour
// l'instant on n'édite que celle du début, mais l'architecture les accepte.
export function measureAt(score, beat = 0) {
  const list = score.measures?.length ? score.measures : defaultMeasures();
  let current = list[0];
  for (const m of list) {
    if (m.beat <= beat) current = m;
    else break;
  }
  return current;
}

const MARK_EPS = 1e-6;
const roundBeat6 = value => Math.round((Number(value) || 0) * 1e6) / 1e6;

function sortedMeasures(score) {
  const list = Array.isArray(score?.measures) && score.measures.length
    ? [...score.measures].sort((a, b) => a.beat - b.beat)
    : defaultMeasures();
  if (!list.length || list[0].beat > MARK_EPS) {
    list.unshift({ beat: 0, beats: MEASURE.defaultBeats,
      subdivision: MEASURE.defaultSubdivision });
  }
  return list;
}

// Début réel de la mesure contenant `beat`, selon les barres effectivement
// dessinées. Un repère explicite force une barre à son beat exact ; sinon les
// barres suivent le compte musical continu et repartent à zéro au repère.
export function measureStartBeat(score, beat = 0, spec = scoreSpec(score)) {
  const b = Math.max(0, Number(beat) || 0);
  const marks = sortedMeasures(score);
  let start = 0;
  for (let i = 0; i < marks.length; i++) {
    const mark = marks[i];
    const from = Math.max(0, Number(mark.beat) || 0);
    if (from > b + MARK_EPS) break;
    const next = marks[i + 1];
    const to = next ? Math.min(b, Math.max(from, Number(next.beat) || 0)) : b;
    const beats = Math.max(1, Math.round(Number(mark.beats) || MEASURE.defaultBeats));
    // Ancre = début de la mesure active. On prolonge sa grille (modulo la
    // longueur de mesure) pour ne pas la recalculer sur le multiple absolu au
    // saut de ligne (32 temps jouables par ligne). Même règle que le renderer.
    const anchor = musicalCount(mark.beat, spec);
    const fromCount = musicalCount(from, spec);
    const toCount = musicalCount(to, spec);
    const first = anchor
      + Math.ceil((fromCount - anchor - MARK_EPS) / beats) * beats;
    let bar = first;
    while (bar <= toCount + MARK_EPS) {
      const barBeat = barBeatFromMusicalCount(bar, spec);
      if (barBeat <= b + MARK_EPS) start = Math.max(start, barBeat);
      bar += beats;
    }
    // Le repère exact lui-même est un début de mesure, même si le comptage
    // continu n'y tombait pas.
    if (Math.abs(from - mark.beat) <= MARK_EPS && from <= b + MARK_EPS) {
      start = Math.max(start, from);
    }
  }
  return roundBeat6(start);
}

function barBeatFromMusicalCount(count, spec) {
  const perRow = spec.playablePerLine;
  const rowsPerPage = spec.systems;
  const perPage = rowsPerPage * perRow;
  const c = Math.max(0, Number(count) || 0);
  const page = Math.floor(c / perPage);
  let rest = c - page * perPage;
  const row = Math.floor(rest / perRow);
  rest -= row * perRow;
  // Les beats stockés sont des temps musicaux (32/ligne) : pas de colonne barre.
  return roundBeat6(page * spec.pageBeats + row * perRow + rest);
}

// Contraint un beat à la division active : arc le plus profond, sinon mesure.
// Toute position plus fine (import d'une ancienne partition, par exemple) est
// rabattue ici. À l'intérieur d'un arc, une barre reste jouable.
export function snapToSubdivision(score, beat, trackId = null) {
  return snapBeat(trackView(score, trackId), beat);
}

export { snapBeat, resolveArcBeat };

// Fin « naturelle » d'une note : beat de la prochaine note, toute hauteur
// confondue. Notes simultanées exclues (accord). En fin de flux, on borne à
// la fin de la page.
export function defaultEnd(score, note) {
  // La note tient jusqu'à la prochaine attaque DE SA PISTE, même si elle est
  // sur une page ultérieure. Sans note suivante, elle tient jusqu'à la fin de
  // sa page. Les autres instruments ne raccourcissent pas sa durée.
  let end = Infinity;
  for (const other of trackView(score, note.trackId ?? 1).notes) {
    if (other.beat > note.beat && other.beat < end) end = other.beat;
  }
  const spec = scoreSpec(score);
  if (Number.isFinite(end)) return end;
  const page = pageOfBeat(note.beat, spec);
  return (page + 1) * spec.pageBeats;
}

// Fin effective : le chevron > est la fin réelle de la note, même si une
// autre attaque survient avant (polyphonie). Sans chevron, la fin naturelle
// reste la prochaine attaque de la piste.
export function noteEnd(score, note) {
  return Number.isFinite(note.endBeat) && note.endBeat > note.beat
    ? note.endBeat
    : defaultEnd(score, note);
}

// Dernière subdivision jouable avant la limite de flux. Sert de garde-fou
// pour un chevron hérité d'une ancienne partition ; la prochaine attaque ne
// limite plus la fin (v157).
export function lastValidEndBeat(score, note) {
  const limit = scoreWriteLimit(score, note.endBeat);
  const sub = measureAt(score, limit).subdivision;
  const last = Math.floor((limit - 1e-6) * sub) / sub;
  return last > note.beat ? last : null;
}

// Validation après un geste : on ne retire qu'un chevron réellement hors du
// flux (ou collé sur sa propre tête). Une fin au-delà de la prochaine attaque
// est désormais valide et conservée telle quelle.
export function clampEndBeats(score, exceptIds = null) {
  let changed = 0;
  for (const note of score.notes ?? []) {
    if (!Number.isFinite(note.endBeat)) continue;
    const limit = scoreWriteLimit(score, note.endBeat);
    if (note.endBeat > note.beat + 1e-9 && note.endBeat <= limit + 1e-9) continue;
    delete note.endBeat;
    changed++;
  }
  return changed;
}

// Note active sur une ligne à un beat donné, pour poser un chevron.
export function activeNoteAt(score, beat, midi, trackId = null) {
  return trackView(score, trackId).notes
    .filter(n => n.midi === midi && n.beat <= beat && noteEnd(score, n) > beat)
    .sort((a, b) => b.beat - a.beat)[0] ?? null;
}

// Dernière note de la même ligne commencée avant un beat : permet de poser
// un chevron au-delà de la prochaine attaque, là où activeNoteAt ne trouve
// plus rien (la fin naturelle s'arrête à l'attaque suivante).
export function lastNoteOnLineBefore(score, beat, midi, trackId = null) {
  return trackView(score, trackId).notes
    .filter(n => n.midi === midi && n.beat < beat - 1e-9)
    .sort((a, b) => b.beat - a.beat)[0] ?? null;
}

// endBeat = null retire le chevron. Une fin doit tomber après la note, à la
// subdivision de la mesure courante. Depuis v157 elle peut dépasser la
// prochaine attaque : c'est le > qui fixe la durée jouée.
export function setEndBeat(score, id, endBeat) {
  const note = noteById(score, id) ?? score.notes.find(n => n.id === id);
  if (!note) return false;
  if (endBeat == null || !Number.isFinite(Number(endBeat))) {
    delete note.endBeat;
    return true;
  }
  const track = note.trackId ?? 1;
  const next = snapToSubdivision(score, endBeat, track);
  if (next <= note.beat) return false;
  note.endBeat = next;
  return true;
}

export function setMeasure(score, beat, beats, subdivision) {
  if (!Array.isArray(score.measures) || !score.measures.length) score.measures = defaultMeasures();
  const at = roundBeat6(Math.max(0, Number(beat) || 0));
  const found = score.measures.find(m => Math.abs(m.beat - at) < MARK_EPS);
  const target = found ?? { beat: at };
  target.beat = at;
  target.beats = Math.max(1, Math.min(MEASURE.maxBeats, Math.round(Number(beats) || MEASURE.defaultBeats)));
  target.subdivision = Math.max(1, Math.min(MEASURE.maxSubdivision, Math.round(Number(subdivision) || MEASURE.defaultSubdivision)));
  if (!found) {
    score.measures.push(target);
    score.measures.sort((a, b) => a.beat - b.beat);
  }
  return target;
}

export function removeMeasure(score, beat) {
  if (!Array.isArray(score.measures)) score.measures = [];
  const at = roundBeat6(Math.max(0, Number(beat) || 0));
  const before = score.measures.length;
  score.measures = score.measures.filter(m => Math.abs(m.beat - at) >= MARK_EPS);
  score.measures.sort((a, b) => a.beat - b.beat);
  return score.measures.length < before;
}

// Change la division d'un arc sélectionné. Les notes internes sont re-snappées
// au point le plus proche (avertissement à l'interface).
export function changeArcDivision(score, id, division) {
  const arc = (score.arcs ?? []).find(a => a.id === id);
  const view = trackView(score, arc?.trackId ?? null);
  return setArcDivision(score, id, division, {
    snapBeat: beat => snapBeat(view, beat)
  });
}

// Même convention que changeArcDivision : l'arc est déjà modifié quand on
// resnappe les chevrons, donc ils suivent la division nouvellement active.
export function resizeArcBeats(score, id, startBeat, endBeat, options = {}) {
  const arc = (score.arcs ?? []).find(a => a.id === id);
  const view = trackView(score, arc?.trackId ?? null);
  return resizeArc(score, id, startBeat, endBeat, {
    snapBeat: beat => snapBeat(view, beat),
    ...options
  });
}

let nextSpanId = 1;
const roundSpanBeat = value => Math.round((Number(value) || 0) * 1e6) / 1e6;

// Les frontières rouges tombent sur des Ko : la ligne centrale ne peut donc
// être qu'un La. On choisit celui qui garde le plus de notes dans le système.
export const LA_CANDIDATES = Object.freeze([21, 33, 45, 57, 69, 81, 93]);

function registerBoundsFor(track) {
  return octavesForTrack(track) === PIANO_OCTAVES ? REGISTER_PIANO : REGISTER;
}

function centralLaFor(notes, previous, bounds) {
  let best = previous;
  let bestCount = -1;
  let bestDistance = Infinity;
  for (const la of LA_CANDIDATES) {
    const count = notes.filter(n => {
      const midi = Number(n?.midi);
      return Number.isFinite(midi)
        && midi >= la + bounds.minOffset && midi <= la + bounds.maxOffset;
    }).length;
    const distance = Math.abs(la - previous);
    if (count > bestCount || (count === bestCount && distance < bestDistance)) {
      best = la;
      bestCount = count;
      bestDistance = distance;
    }
  }
  return best;
}

// Reflow d'une piste quand son instrument (donc son registre) change, et à
// l'import. Les portées créées ici sont marquées `auto` : le SOE ne change que
// l'écriture. La ligne rouge déplacée garde la même fréquence que la rouge du
// système, donc le MIDI de la note reste inchangé (et la lecture aussi).
// `notes` est soit le flux brut de l'import (beats déjà projetés), soit null
// pour travailler sur les notes du score.
export function reflowTrackRegister(score, trackId = score.activeTrackId ?? 1, notes = null) {
  const track = trackById(score, trackId);
  if (!track) return null;
  const id = Number(track.id);
  const list = Array.isArray(notes)
    ? notes.filter(n => n && (n.trackId == null || Number(n.trackId) === id))
    : (score.notes ?? []).filter(n => (n.trackId ?? 1) === id);
  const bounds = registerBoundsFor(track);

  const automatic = (score.octaveSpans ?? []).filter(s =>
    s.auto && Number(s.trackId ?? id) === id);
  // Les notes gardent toujours leur MIDI source : il n'y a rien à restituer.
  if (automatic.length) {
    score.octaveSpans = (score.octaveSpans ?? []).filter(s => !automatic.includes(s));
  }

  const previous = trackLaMidi(score, id);
  const la = centralLaFor(list, previous, bounds);
  track.laMidi = la;
  if ((score.tracks ?? []).length === 1) score.laMidi = la;

  const sorted = list
    .filter(n => Number.isFinite(n.beat) && Number.isFinite(Number(n.midi)))
    // L'import fournit des beats projetés non quantifiés ; addNote() les
    // snappe ensuite. Les SOE doivent suivre la même grille, sinon une note
    // aiguë tombe juste après la borne et n'est ni écrite ni rejouée.
    .map(n => ({ ref: n.ref ?? n,
      beat: snapToSubdivision(score, Number(n.beat), id), midi: Number(n.midi) }))
    .sort((a, b) => a.beat - b.beat || a.midi - b.midi);
  sorted.forEach((n, i) => { n.order = i; });
  // Le registre lisible du SOE est décalé d'un octave : la note doit rester
  // dans [la + shift + minOffset, la + shift + maxOffset]. Son MIDI n'est pas
  // modifié, puisque la rouge du SOE a la même fréquence que la rouge normale.
  const highShift = octaveShiftOf('down');
  const lowShift = octaveShiftOf('up');
  const directions = [
    { direction: 'down',
      shift: highShift,
      need: n => n.midi > la + bounds.maxOffset,
      writable: n => n.midi >= la + highShift + bounds.minOffset
        && n.midi <= la + highShift + bounds.maxOffset },
    { direction: 'up',
      shift: lowShift,
      need: n => n.midi < la + bounds.minOffset,
      writable: n => n.midi >= la + lowShift + bounds.minOffset
        && n.midi <= la + lowShift + bounds.maxOffset }
  ];
  // Les SOE fixés à la main ne sont pas reconstruits : on ne crée un signe
  // automatique que pour les notes que l'utilisateur n'a pas déjà couvertes.
  const coveredManually = (n, direction) => (score.octaveSpans ?? []).some(s =>
    !s.auto && s.direction === direction && spanOwner(s) === id
    && n.beat >= s.startBeat - 1e-6 && n.beat <= s.endBeat + 1e-6);
  let added = 0;
  const minLength = 1 / MEASURE.defaultSubdivision;
  for (const { direction, need, writable } of directions) {
    let group = [];
    const flush = () => {
      if (group.length) {
        // Un SOE (changement d'octave ÉCRIT) ne couvre que des notes
        // successives qui franchissent réellement la ligne rouge. Plusieurs
        // notes de suite partagent un seul signe, pas un signe par note.
        const first = group[0];
        const last = group[group.length - 1];
        // Les notes d'un même accord ont le même beat : elles font partie du
        // SOE, on ne les compte pas comme voisines à exclure.
        const prev = sorted.slice(0, first.order)
          .reverse().find(n => n.beat < first.beat - 1e-6);
        const next = sorted.slice(last.order + 1)
          .find(n => n.beat > last.beat + 1e-6);
        // Même cadrage que les SOE créés à la main : une petite marge visuelle
        // (0,25 temps) avant la première note et après la dernière, bornée pour
        // ne jamais absorber une note voisine qui ne franchit pas la rouge.
        let start = first.beat - SOE_MARGIN;
        let end = last.beat + SOE_MARGIN;
        if (prev && start <= prev.beat + 1e-6) start = prev.beat + 2e-6;
        if (next && end >= next.beat - 1e-6) end = next.beat - 2e-6;
        if (end <= start + 1e-6) end = last.beat + Math.min(SOE_MARGIN, 1e-3);
        const span = addOctaveSpan(score, {
          startBeat: start, endBeat: end, direction, auto: true, trackId: id,
          la, minOffset: bounds.minOffset, maxOffset: bounds.maxOffset
        });
        if (span) added++;
      }
      group = [];
    };
    for (const n of sorted) {
      // Dès qu'une note reste dans le registre, le SOE s'arrête : on ne
      // recouvre jamais une plage sans note au-dessus de la ligne rouge.
      if (need(n) && writable(n) && !coveredManually(n, direction)) group.push(n);
      else flush();
    }
    flush();
  }

  // L'import n'a pas encore de notes dans le score : les arcs y seront posés
  // par prepareImport(). Sinon on les repose tout de suite près des notes
  // réellement dessinées (portée comprise). Les segments d'arc sont stockés en
  // géométrie de flux : on les recalcule dans une géométrie de flux (piste
  // seule), jamais couplée, pour que la reprojection conserve leur système.
  if (!Array.isArray(notes)) {
    // La géométrie de flux de CETTE piste ne dépend ni du nombre de pistes ni
    // de la vue : c'est dans ce repère que ses arcs sont stockés.
    const geom = trackFlowGeometry(track, score.layout, track.laMidi ?? score.laMidi ?? 69);
    for (const arc of (score.arcs ?? []).filter(a => (a.trackId ?? 1) === id)) {
      arc.segments = null;
      arc.flowFrame = 'track';
      syncArcSegments(arc, geom.spec);
    }
    // noteY(midi, shift) === noteY(midi − shift, 0) : placeArcsNearNotes()
    // travaille avec shift = 0, donc on lui donne la hauteur équivalente.
    const shown = (score.notes ?? [])
      .filter(n => (n.trackId ?? 1) === id)
      .map(n => ({ ...n, midi: n.midi - octaveShiftAtBeat(score, n.beat, id) }));
    const trackArcs = (score.arcs ?? []).filter(a => (a.trackId ?? 1) === id);
    placeArcsNearNotes(shown, trackArcs, geom, beat => beat,
      trackLaMidi(score, id), geom.spec);
  }
  return { la, spans: added, restored: automatic.length };
}

// Change le La central d'UNE piste sans bouger une seule note à l'écran :
// laMidi et tous les midi de la piste avancent du même nombre d'octaves.
// `rankOf`, `lineInSystem` et `noteY` ne voient donc que la différence
// (midi − la), identique avant et après. En revanche la lecture et l'export
// MIDI, qui partent de note.midi, montent ou descendent réellement d'un octave.
export function canSetTrackCentralLa(score, trackId, laMidi) {
  const track = (score.tracks ?? []).find(t => t.id === Number(trackId));
  if (!track) return false;
  const from = trackLaMidi(score, track.id);
  const to = Math.round(Number(laMidi));
  if (!Number.isFinite(to) || to < 0 || to > 127) return false;
  if (to === from) return true;
  // Un décalage non multiple de 12 déplacerait les notes sur la portée : on
  // n'accepte que les La de référence, ou le La courant d'un score ancien.
  if (!LA_CANDIDATES.includes(to) || (to - from) % 12 !== 0) return false;
  const delta = to - from;
  const inRange = item => {
    const midi = Number(item.midi);
    return !Number.isFinite(midi) || (midi + delta >= 0 && midi + delta <= 127);
  };
  return (score.notes ?? []).every(n => (n.trackId ?? 1) !== track.id || inRange(n))
    && (score.chords ?? []).every(c => (c.trackId ?? 1) !== track.id || inRange(c));
}

export function setTrackCentralLa(score, trackId, laMidi) {
  const track = (score.tracks ?? []).find(t => t.id === Number(trackId));
  if (!track) return null;
  const from = trackLaMidi(score, track.id);
  const to = Math.round(Number(laMidi));
  if (!canSetTrackCentralLa(score, track.id, to)) return null;
  if (to === from) return { trackId: track.id, from, to, delta: 0, changed: false };
  const delta = to - from;
  track.laMidi = to;
  // Comme pour reflowTrackRegister : avec une seule piste, le La du score
  // reste le défaut visible dans l'en-tête JSON et pour les scores historiques.
  if ((score.tracks ?? []).length === 1) score.laMidi = to;
  for (const n of score.notes ?? []) {
    if ((n.trackId ?? 1) !== track.id) continue;
    const midi = Number(n.midi);
    if (Number.isFinite(midi)) n.midi = midi + delta;
  }
  // Un accord garde exactement la même rangée visuelle que la note qu'il
  // accompagne : son MIDI suit donc le même décalage d'octaves.
  for (const c of score.chords ?? []) {
    if ((c.trackId ?? 1) !== track.id) continue;
    const midi = Number(c.midi);
    if (Number.isFinite(midi)) c.midi = midi + delta;
  }
  for (const span of score.octaveSpans ?? []) {
    if (spanOwner(span) !== track.id || !Number.isFinite(Number(span.la))) continue;
    span.la = Number(span.la) + delta;
  }
  // Les segments d'arc stockent des ordonnées : noteY(midi + delta, la + delta)
  // === noteY(midi, la), donc aucun arc n'est à recalculer ni à déplacer.
  return { trackId: track.id, from, to, delta, changed: true };
}

export function octaveShiftAtBeat(score, beat, trackId = null) {
  return octaveShiftAt(score?.octaveSpans, beat, trackId);
}

// Fin du système qui contient `beat` : les portées naissent du beat de la note
// jusqu'à cette borne, puis l'utilisateur peut les étirer en beat absolu.
export function systemEndBeat(score, beat, trackId = null) {
  const spec = trackId == null ? scoreSpec(score) : trackArcSpec(score, trackId);
  const { page, system } = splitFlow(beat, spec);
  return systemBoundaryBeat(page, system, spec) - 1e-6;
}

function normalizeSpan(score, span) {
  const direction = span.direction === 'up' ? 'up' : 'down';
  const trackId = spanOwner(span, score.activeTrackId ?? 1);
  let start = Math.max(0, roundSpanBeat(span.startBeat));
  // Pas de durée minimale imposée : un SOE cadré entre deux attaques voisines
  // qui ne franchissent pas la rouge peut être très court sans les absorber.
  let end = Math.max(start + 1e-6, roundSpanBeat(span.endBeat));
  for (const other of score.octaveSpans ?? []) {
    if (other.id === span.id || other.direction !== direction
        || spanOwner(other) !== trackId) continue;
    if (start <= other.endBeat + 1e-6 && end >= other.startBeat - 1e-6) {
      start = Math.min(start, other.startBeat);
      end = Math.max(end, other.endBeat);
    }
  }
  return {
    id: span.id ?? nextSpanId++, direction, startBeat: start, endBeat: end,
    trackId,
    ...(span.auto ? { auto: true } : {}),
    ...(Number.isFinite(Number(span.la)) ? { la: Math.round(Number(span.la)) } : {}),
    ...(Number.isFinite(Number(span.minOffset))
      ? { minOffset: Number(span.minOffset) } : {}),
    ...(Number.isFinite(Number(span.maxOffset))
      ? { maxOffset: Number(span.maxOffset) } : {})
  };
}

// Deux portées de sens opposé ne peuvent pas se chevaucher : au mieux elles se
// touchent à un beat, et uniquement sur la même piste. Une portée de même sens
// qui se recouvre est fusionnée, sans jamais franchir la frontière des pistes.
export function addOctaveSpan(score, span) {
  if (!Array.isArray(score.octaveSpans)) score.octaveSpans = [];
  const candidate = normalizeSpan(score, {
    ...span,
    id: span.id ?? nextSpanId++
  });
  const conflict = score.octaveSpans.some(other =>
    spanOwner(other) === candidate.trackId
    && other.direction !== candidate.direction
    && candidate.startBeat < other.endBeat - 1e-6
    && candidate.endBeat > other.startBeat + 1e-6);
  if (conflict) return null;
  score.octaveSpans = score.octaveSpans.filter(other =>
    spanOwner(other) !== candidate.trackId
    || other.direction !== candidate.direction
    || other.endBeat < candidate.startBeat - 1e-6
    || other.startBeat > candidate.endBeat + 1e-6);
  score.octaveSpans.push(candidate);
  score.octaveSpans.sort((a, b) => a.startBeat - b.startBeat);
  nextSpanId = Math.max(nextSpanId, ...score.octaveSpans.map(s => s.id + 1), 1);
  return candidate;
}

export function removeOctaveSpan(score, id) {
  if (!Array.isArray(score.octaveSpans)) return false;
  const i = score.octaveSpans.findIndex(s => s.id === id);
  if (i < 0) return false;
  score.octaveSpans.splice(i, 1);
  return true;
}

export function resizeOctaveSpan(score, id, startBeat, endBeat) {
  const span = (score.octaveSpans ?? []).find(s => s.id === id);
  if (!span) return null;
  const range = resizeSpanRange(score, { ...span, startBeat, endBeat },
    spanOwner(span));
  if (!range) {
    // Plus aucune note ne justifie le signe sur la nouvelle plage : il
    // disparaît, comme au nettoyage automatique.
    removeOctaveSpan(score, id);
    return null;
  }
  // Une durée fixée à la main sort du régime `auto` : elle survivra aux
  // changements d'instrument et aux reflows.
  const manual = { ...range };
  delete manual.auto;
  delete manual.la;
  delete manual.minOffset;
  delete manual.maxOffset;
  const next = addOctaveSpan(score, manual);
  if (next) {
    // addOctaveSpan peut fusionner : on rend la portée réellement conservée.
    return score.octaveSpans.find(s => s.id === next.id) ?? next;
  }
  return null;
}

// Une portée n'existe que si elle couvre encore au moins une note qui franchit
// sa ligne rouge. La ligne du SOE garde la même fréquence que la rouge normale,
// donc le MIDI source suffit, pour les signes auto comme pour les signes posés
// à la main.
export function syncOctaveSpans(score) {
  if (!Array.isArray(score.octaveSpans)) return;
  score.octaveSpans = score.octaveSpans.filter(span => {
    const shift = octaveShiftOf(span.direction);
    const octave = Math.abs(shift);
    const owner = spanOwner(span);
    const inSpan = (score.notes ?? []).filter(n =>
      (n.trackId ?? 1) === owner
      && n.beat >= span.startBeat - 1e-6 && n.beat <= span.endBeat + 1e-6);
    return inSpan.some(n => {
      const reg = trackRegister(score, owner);
      const lineMidi = trackLaMidi(score, owner) + shift
        + (shift > 0 ? reg.maxOffset - octave : reg.minOffset + octave);
      // Une note posée sur la rouge normale n'implique pas le SOE : il faut
      // franchir la rouge, strictement au-dessus en aigu, en dessous au grave.
      return shift > 0 ? n.midi > lineMidi : n.midi < lineMidi;
    });
  });
}

const SOE_MARGIN = 1 / (MEASURE.defaultSubdivision * 2); // 0,25 temps

function spanNoteCrosses(score, note, direction) {
  const reg = trackRegister(score, note.trackId ?? 1);
  const la = trackLaMidi(score, note.trackId ?? 1);
  const midi = Number(note.midi);
  const shift = octaveShiftOf(direction);
  return shift > 0 ? midi > la + reg.maxOffset : midi < la + reg.minOffset;
}

function spanAttackCrosses(score, notesAtBeat, direction) {
  return notesAtBeat.some(n => spanNoteCrosses(score, n, direction));
}

function sortedSpanAttacks(score, startBeat = -Infinity, endBeat = Infinity,
                           trackId = null) {
  const byBeat = new Map();
  for (const n of score.notes ?? []) {
    if (trackId != null && (n.trackId ?? 1) !== Number(trackId)) continue;
    const beat = Number(n.beat);
    if (!Number.isFinite(beat) || beat < startBeat - 1e-6 || beat > endBeat + 1e-6) continue;
    if (!byBeat.has(beat)) byBeat.set(beat, []);
    byBeat.get(beat).push(n);
  }
  return [...byBeat.entries()]
    .map(([beat, notes]) => ({ beat, notes }))
    .sort((a, b) => a.beat - b.beat);
}

function frameSpanRun(score, direction, attacks, firstIndex, lastIndex) {
  const first = attacks[firstIndex];
  const last = attacks[lastIndex];
  if (!first || !last) return null;
  let start = first.beat - SOE_MARGIN;
  let end = last.beat + SOE_MARGIN;
  // Ne jamais absorber une attaque voisine qui ne franchit pas la ligne rouge.
  for (let i = firstIndex - 1; i >= 0; i--) {
    const prev = attacks[i];
    if (prev.beat < first.beat - 1e-6) {
      if (!spanAttackCrosses(score, prev.notes, direction) && start <= prev.beat + 1e-6) {
        start = prev.beat + 2e-6;
      }
      break;
    }
  }
  for (let i = lastIndex + 1; i < attacks.length; i++) {
    const next = attacks[i];
    if (next.beat > last.beat + 1e-6) {
      if (!spanAttackCrosses(score, next.notes, direction) && end >= next.beat - 1e-6) {
        end = next.beat - 2e-6;
      }
      break;
    }
  }
  if (end <= start + 1e-6) end = last.beat + Math.min(SOE_MARGIN, 1e-3);
  return { startBeat: start, endBeat: end };
}

// Limites du système qui contient `beat` : un SOE créé à la main ne franchit
// pas la ligne rouge de fin de système, même si les notes suivantes franchissent
// aussi la rouge sur le système d'après. Les bornes suivent la référence native
// de la piste propriétaire.
function spanSystemBounds(score, beat, trackId = null) {
  const spec = trackId == null ? scoreSpec(score) : trackArcSpec(score, trackId);
  const { page, system } = splitFlow(beat, spec);
  const playable = spec.playablePerLine ?? Math.max(1, spec.beatsPerLine - 1);
  return {
    start: page * spec.pageBeats + system * playable,
    end: systemBoundaryBeat(page, system, spec) - 1e-6
  };
}

function framedSpanForBeat(score, beat, direction, trackId) {
  const { start, end } = spanSystemBounds(score, beat, trackId);
  const attacks = sortedSpanAttacks(score, start, end, trackId);
  const idx = attacks.findIndex(a => Math.abs(a.beat - beat) < 1e-6);
  if (idx < 0 || !spanAttackCrosses(score, attacks[idx].notes, direction)) return null;
  let first = idx;
  let last = idx;
  while (first > 0 && spanAttackCrosses(score, attacks[first - 1].notes, direction)) first--;
  while (last + 1 < attacks.length && spanAttackCrosses(score, attacks[last + 1].notes, direction)) last++;
  return frameSpanRun(score, direction, attacks, first, last);
}

// Beats d'un SOE manuel qui franchissent réellement la rouge normale. Un
// accord entier suit le signe dès que l'une de ses notes le justifie.
function eligibleSpanBeats(score, span, startBeat, endBeat, trackId) {
  const attacks = sortedSpanAttacks(score, startBeat, endBeat, trackId);
  return attacks.map(({ beat, notes }) => ({
    beat,
    ok: spanAttackCrosses(score, notes, span.direction)
  }));
}

// Recale un SOE NOUVEAU sur la suite continue de notes qui dépassent la rouge.
// La marge visuelle (0,25 temps) place le signe juste avant la première note et
// juste après la dernière, sans jamais absorber une note voisine non concernée.
function clampManualSpan(score, span, trackId) {
  const sys = spanSystemBounds(score, span.startBeat, trackId);
  const attacks = sortedSpanAttacks(score,
    Math.max(span.startBeat, sys.start), Math.min(span.endBeat, sys.end), trackId);
  if (!attacks.length) return { ...span };
  const first = attacks.findIndex(item => spanAttackCrosses(score, item.notes, span.direction));
  if (first < 0) return null;
  let last = first;
  while (last + 1 < attacks.length && spanAttackCrosses(score, attacks[last + 1].notes, span.direction)) last++;
  const range = frameSpanRun(score, span.direction, attacks, first, last);
  return range ? { ...span, ...range } : null;
}

// Un SOE déjà posé peut être étiré par ses poignées sur des notes plus graves
// que la rouge : c'est souvent nécessaire pour joindre deux signes voisins et
// n'en garder qu'un. On conserve alors exactement les beats visés ; il suffit
// qu'une note franchissant la rouge reste dans la plage. Une plage sans aucune
// note reste libre, comme dans clampManualSpan().
function resizeSpanRange(score, span, trackId) {
  const beats = eligibleSpanBeats(score, span, span.startBeat, span.endBeat, trackId);
  if (!beats.length || beats.some(item => item.ok)) return { ...span };
  return null;
}

export function ensureOctaveSpan(score, beat, direction,
                                 trackId = score.activeTrackId ?? 1) {
  const owner = Number(trackId) || 1;
  const framed = framedSpanForBeat(score, beat, direction, owner);
  const fallbackEnd = Math.max(beat + 2e-6, systemEndBeat(score, beat, owner));
  // Le beat visé peut être posé sur la rouge (ou devant) : dans ce cas on
  // recale quand même sur la première note qui franchit réellement la ligne.
  const fallback = clampManualSpan(score, {
    startBeat: beat, endBeat: fallbackEnd, direction
  }, owner) ?? { startBeat: beat, endBeat: fallbackEnd };
  const range = framed ?? fallback;
  const existing = (score.octaveSpans ?? []).find(s =>
    spanOwner(s) === owner && s.direction === direction
    && beat >= s.startBeat - 1e-6 && beat <= s.endBeat + 1e-6);
  if (existing) {
    // Ne pas déformer un SOE existant (surtout s'il a été ajusté à la main) :
    // on l'élargit seulement pour couvrir la suite de notes concernée.
    if (range.startBeat < existing.startBeat - 1e-6) existing.startBeat = range.startBeat;
    if (range.endBeat > existing.endBeat + 1e-6) existing.endBeat = range.endBeat;
    return existing;
  }
  return addOctaveSpan(score, {
    startBeat: range.startBeat, endBeat: range.endBeat, direction, trackId: owner
  });
}

export function clampNoteMidi(score, midi, beat, trackId = null) {
  const track = trackId == null ? (score.activeTrackId ?? 1) : trackId;
  return clampMidi(midi, trackLaMidi(score, track),
    octaveShiftAtBeat(score, beat, track), trackRegister(score, track));
}

export function addNote(score, midi, beat, endBeat = null, trackId = null,
                        velocity = DEFAULT_VELOCITY) {
  const track = trackId == null
    ? validTrackId(score, score.activeTrackId ?? 1) : validTrackId(score, trackId);
  const note = {
    id: nextId++,
    trackId: track,
    midi: clampNoteMidi(score, midi, beat, track),
    // En collage, on préserve les beats relatifs du groupe sans re-snap.
    beat: score.__pasting
      ? clampFlowBeat(beat, scoreLimit(score, beat))
      : snapToSubdivision(score, beat, track),
    velocity: clampVelocity(velocity)
  };
  score.notes.push(note);
  addNoteToCache(score, note);
  if (Number.isFinite(Number(endBeat))) setEndBeat(score, note.id, endBeat);
  return note;
}

export function removeNote(score, id) {
  const i = score.notes.findIndex(n => n.id === id);
  if (i < 0) return false;
  score.notes.splice(i, 1);
  score.__noteCache = null;
  syncOctaveSpans(score);
  return true;
}

export function moveNote(score, id, { midi, beat }) {
  const note = score.notes.find(n => n.id === id);
  if (!note) return false;
  const track = note.trackId ?? 1;
  if (midi != null) note.midi = clampNoteMidi(score, midi, note.beat, track);
  if (beat != null) {
    const next = snapToSubdivision(score, beat, track);
    if (note.endBeat != null) {
      const delta = next - note.beat;
      const end = snapToSubdivision(score, note.endBeat + delta, track);
      if (end > next) note.endBeat = end;
      else delete note.endBeat;
    }
    note.beat = next;
  }
  return true;
}

export function cloneScore(score) {
  return {
    version: score.version,
    layout: score.layout ?? 'landscape',
    laMidi: score.laMidi,
    measures: (score.measures ?? defaultMeasures()).map(m => ({ ...m })),
    tempos: (score.tempos ?? defaultTempos()).map(m => ({ ...m })),
    tracks: (score.tracks ?? defaultTracks()).map(t => ({ ...t })),
    activeTrackId: score.activeTrackId ?? score.tracks?.[0]?.id ?? 1,
    notes: score.notes.map(n => ({ ...n })),
    arcs: cloneArcs(score.arcs),
    chords: cloneChords(score.chords),
    octaveSpans: (score.octaveSpans ?? []).map(s => ({ ...s })),
    swing: clampSwing(score.swing),
    // v225 : textes copiés indépendamment pour l'annulation.
    title: cleanText(score.title, TEXT_LIMITS.title),
    author: cleanText(score.author, TEXT_LIMITS.author),
    comments: cloneComments(score.comments)
  };
}

export function restoreScore(target, source) {
  target.version = source.version;
  target.layout = source.layout ?? 'landscape';
  target.laMidi = source.laMidi;
  target.measures = (source.measures ?? defaultMeasures()).map(m => ({ ...m }));
  target.tempos = (source.tempos ?? defaultTempos()).map(m => ({ ...m }));
  target.tracks = (source.tracks ?? defaultTracks()).map(t => ({ ...t }));
  target.activeTrackId = source.activeTrackId ?? target.tracks[0]?.id ?? 1;
  target.notes = source.notes.map(n => ({ ...n }));
  target.arcs = parseArcs(source.arcs, target);
  target.chords = parseChords(source.chords, target);
  // Comme à l'import : un arc dont la piste n'existe plus retombe sur une
  // piste valide, mais les arcs multi-pistes restent sur la leur après undo.
  for (const arc of target.arcs) arc.trackId = validTrackId(target, arc.trackId);
  target.octaveSpans = (source.octaveSpans ?? []).map(s => ({ ...s }));
  inferLegacySpanTracks(target);
  migrateArcFrames(target);
  target.swing = clampSwing(source.swing);
  target.title = cleanText(source.title, TEXT_LIMITS.title);
  target.author = cleanText(source.author, TEXT_LIMITS.author);
  target.comments = cloneComments(source.comments);
  nextSpanId = Math.max(nextSpanId, ...target.octaveSpans.map(s => s.id + 1), 1);
  nextId = Math.max(nextId, ...source.notes.map(n => n.id + 1), 1);
  syncChordIds(target.chords);
  syncCommentIds(target.comments);
}

// Les scores antérieurs à l'ancrage par piste pouvaient enregistrer un SOE sans
// trackId. Une fois les notes chargées, on attribue la portée à l'unique piste
// dont les notes franchissent sa ligne rouge ; sinon la piste 1 reste la
// propriétaire par défaut. L'identifiant est ensuite toujours explicite.
function inferLegacySpanTracks(score, onlyIds = null) {
  for (const span of score.octaveSpans ?? []) {
    if (onlyIds && !onlyIds.has(span.id)) continue;
    const explicit = Number(span.trackId);
    if (Number.isFinite(explicit) && explicit >= 1) continue;
    const owners = new Set();
    for (const n of score.notes ?? []) {
      if (!Number.isFinite(Number(n.beat))
          || n.beat < span.startBeat - 1e-6 || n.beat > span.endBeat + 1e-6) continue;
      if (spanNoteCrosses(score, n, span.direction)) owners.add(n.trackId ?? 1);
    }
    span.trackId = owners.size === 1 ? [...owners][0] : 1;
  }
}

export function serialize(score) {
  return JSON.stringify({
    version: 10,
    flow: 32,
    layout: score.layout ?? 'landscape',
    laMidi: score.laMidi,
    measures: score.measures ?? defaultMeasures(),
    tempos: score.tempos ?? defaultTempos(),
    tracks: score.tracks ?? defaultTracks(),
    // v212 : la vélocité n'est écrite que si elle diffère du défaut, pour que
    // les scores sans dynamique gardent exactement le même JSON qu'avant.
    notes: (score.notes ?? []).map(({ velocity, ...note }) =>
      Number.isFinite(velocity) && velocity !== DEFAULT_VELOCITY
        ? { ...note, velocity } : note),
    arcs: score.arcs ?? [],
    // v224 : champ additif, omis tant qu'aucun accord n'est posé.
    ...((score.chords ?? []).length ? { chords: cloneChords(score.chords) } : {}),
    octaveSpans: (score.octaveSpans ?? []).map(s => ({ ...s })),
    swing: clampSwing(score.swing),
    // v225 : champs additifs, omis tant qu'aucun texte n'est saisi.
    ...(cleanText(score.title, TEXT_LIMITS.title)
      ? { title: cleanText(score.title, TEXT_LIMITS.title) } : {}),
    ...(cleanText(score.author, TEXT_LIMITS.author)
      ? { author: cleanText(score.author, TEXT_LIMITS.author) } : {}),
    ...((score.comments ?? []).length ? { comments: cloneComments(score.comments) } : {})
  }, null, 2);
}

function migrateFlowBeat(beat, beatsPerLine) {
  const b = Number(beat);
  if (!Number.isFinite(b)) return b;
  const cols = Math.max(2, Math.round(Number(beatsPerLine) || 33));
  return b - Math.floor(b / cols);
}

function migrateScoreFlow(data) {
  if (data?.flow === 32) return data;
  const layout = data?.layout === 'portrait' ? 'portrait' : 'landscape';
  // Ancien modèle : 33 colonnes (32 jouables + 1 barre) en paysage/piano,
  // 25 colonnes (24 jouables + 1 barre) en portrait.
  const beatsPerLine = layout === 'portrait' ? 25 : 33;
  const m = v => migrateFlowBeat(v, beatsPerLine);
  const out = { ...data, flow: 32 };
  if (Array.isArray(out.notes)) out.notes = out.notes.map(n => {
    const r = { ...n };
    if (Number.isFinite(Number(r.beat))) r.beat = m(r.beat);
    if (Number.isFinite(Number(r.endBeat))) r.endBeat = m(r.endBeat);
    return r;
  });
  if (Array.isArray(out.arcs)) out.arcs = out.arcs.map(a => {
    const r = { ...a };
    if (Number.isFinite(Number(r.startBeat))) r.startBeat = m(r.startBeat);
    if (Number.isFinite(Number(r.endBeat))) r.endBeat = m(r.endBeat);
    if (Array.isArray(r.segments)) r.segments = r.segments.map(s => {
      const seg = { ...s };
      if (Number.isFinite(Number(seg.startBeat))) seg.startBeat = m(seg.startBeat);
      if (Number.isFinite(Number(seg.endBeat))) seg.endBeat = m(seg.endBeat);
      return seg;
    });
    return r;
  });
  if (Array.isArray(out.chords)) out.chords = out.chords.map(c => {
    const r = { ...c };
    if (Number.isFinite(Number(r.beat))) r.beat = m(r.beat);
    return r;
  });
  if (Array.isArray(out.octaveSpans)) out.octaveSpans = out.octaveSpans.map(s => {
    const r = { ...s };
    if (Number.isFinite(Number(r.startBeat))) r.startBeat = m(r.startBeat);
    if (Number.isFinite(Number(r.endBeat))) r.endBeat = m(r.endBeat);
    return r;
  });
  if (Array.isArray(out.measures)) out.measures = out.measures.map(mm => {
    const r = { ...mm };
    if (Number.isFinite(Number(r.beat))) r.beat = m(r.beat);
    return r;
  });
  if (Array.isArray(out.tempos)) out.tempos = out.tempos.map(t => {
    const r = { ...t };
    if (Number.isFinite(Number(r.beat))) r.beat = m(r.beat);
    return r;
  });
  return out;
}

// Import : v10 garde mesures, fins de note et arcs ; les anciens flux 33/25
// colonnes sont migrés vers des temps jouables réels (32/24 par système).
export function parse(json) {
  const raw = typeof json === 'string' ? JSON.parse(json) : json;
  if (!raw || !Array.isArray(raw.notes)) throw new Error('Partition invalide');
  const data = migrateScoreFlow(raw);
  // v8 et antérieurs : paysage, 33 colonnes par ligne et beats inchangés.
  const score = createScore(data.laMidi ?? 69);
  if (data.layout === 'portrait') score.layout = 'portrait';
  score.version = 10;
  score.swing = clampSwing(data.swing);
  if (Array.isArray(data.measures) && data.measures.length) {
    score.measures = data.measures
      .filter(m => Number.isFinite(m.beats) && Number.isFinite(m.subdivision))
      .map(m => ({
        beat: Math.max(0, roundBeat(Number(m.beat) || 0)),
        beats: Math.max(1, Math.min(MEASURE.maxBeats, Math.round(m.beats))),
        subdivision: Math.max(1, Math.min(MEASURE.maxSubdivision, Math.round(m.subdivision))),
        ...readMarkOffset(m)
      }))
      .sort((a, b) => a.beat - b.beat);
    if (!score.measures.length) score.measures = defaultMeasures();
  }
  if (Array.isArray(data.tempos) && data.tempos.length) {
    score.tempos = data.tempos
      .filter(m => Number.isFinite(m.bpm))
      .map(m => ({
        beat: Math.max(0, roundBeat(Number(m.beat) || 0)),
        bpm: clampTempo(m.bpm),
        ...readMarkOffset(m)
      }))
      .sort((a, b) => a.beat - b.beat);
    if (!score.tempos.length || score.tempos[0].beat !== 0) {
      score.tempos.unshift({ beat: 0, bpm: clampTempo(score.tempos[0]?.bpm ?? 120) });
    }
  }
  if (Array.isArray(data.tracks) && data.tracks.length) {
    score.tracks = data.tracks
      .filter(t => Number.isFinite(Number(t.id)))
      .map(t => ({
        id: Math.max(1, Math.round(Number(t.id))),
        name: String(t.name ?? '').slice(0, 40) || `Instrument ${t.id}`,
        sound: typeof t.sound === 'string' && t.sound
          ? t.sound.slice(0, 32) : 'piano',
        color: /^#[0-9a-f]{6}$/i.test(t.color ?? '') ? t.color : defaultTracks()[0].color,
        muted: Boolean(t.muted), solo: Boolean(t.solo),
        volume: Number.isFinite(Number(t.volume))
          ? Math.max(0, Math.min(1, Number(t.volume))) : 1,
        autoName: t.autoName !== false,
        octaves: Number(t.octaves) === 4 ? 4 : 3,
        ...(Number.isFinite(Number(t.laMidi)) ? { laMidi: Math.round(Number(t.laMidi)) } : {})
      }))
      .sort((a, b) => a.id - b.id);
    if (!score.tracks.length) score.tracks = defaultTracks();
    score.activeTrackId = score.tracks[0].id;
  }
  const cap = flowCap(scoreSpec(score));
  let truncated = false;
  const keepBeat = b => {
    const n = Number(b);
    return !Number.isFinite(n) || n <= cap + 1e-6;
  };
  const clampBeat = b => Math.max(0, Math.min(cap, Number(b) || 0));
  // Les portées d'octave sont lues avant les notes : leur registre élargi doit
  // déjà être connu quand on borne les hauteurs importées.
  const unownedSpans = new Set();
  for (const rawSpan of Array.isArray(data.octaveSpans) ? data.octaveSpans : []) {
    if (!Number.isFinite(rawSpan.startBeat) || !Number.isFinite(rawSpan.endBeat)) continue;
    if (!keepBeat(rawSpan.startBeat)) { truncated = true; continue; }
    const endBeat = keepBeat(rawSpan.endBeat) ? rawSpan.endBeat : (truncated = true, cap);
    const rawTrack = Number(rawSpan.trackId);
    if (!Number.isFinite(rawTrack) || rawTrack < 1) unownedSpans.add(rawSpan.id);
    const span = addOctaveSpan(score, {
      id: Number.isFinite(rawSpan.id) ? Math.round(rawSpan.id) : undefined,
      direction: rawSpan.direction === 'up' ? 'up' : 'down',
      startBeat: rawSpan.startBeat,
      endBeat,
      auto: Boolean(rawSpan.auto),
      trackId: Number.isFinite(rawTrack) ? Math.round(rawTrack) : 1,
      la: Number.isFinite(Number(rawSpan.la)) ? Number(rawSpan.la) : undefined,
      minOffset: Number.isFinite(Number(rawSpan.minOffset)) ? Number(rawSpan.minOffset) : undefined,
      maxOffset: Number.isFinite(Number(rawSpan.maxOffset)) ? Number(rawSpan.maxOffset) : undefined
    });
    if (span && unownedSpans.has(rawSpan.id)) unownedSpans.add(span.id);
  }
  // Les arcs sont lus avant les notes : le snap à l'import doit déjà tenir
  // compte de la division locale la plus profonde.
  score.arcs = parseArcs(data.arcs, score)
    .filter(a => { if (!keepBeat(a.startBeat)) { truncated = true; return false; }
      if (!keepBeat(a.endBeat)) { a.endBeat = clampBeat(a.endBeat); truncated = true; }
      return true; });
  for (const arc of score.arcs) arc.trackId = validTrackId(score, arc.trackId);
  for (const n of data.notes) {
    const beat = Number.isFinite(n.beat) ? n.beat
      : Number.isFinite(n.time) && Number.isFinite(n.system)
        ? flowBeat(n.page ?? 0, n.system, n.time)
        : null;
    if (Number.isFinite(n.midi) && beat != null) {
      if (!keepBeat(beat)) { truncated = true; continue; }
      const track = validTrackId(score, n.trackId ?? score.activeTrackId ?? 1);
      const note = {
        id: nextId++,
        midi: clampNoteMidi(score, n.midi, beat, track),
        beat: snapToSubdivision(score, beat, track),
        trackId: track,
        velocity: clampVelocity(n.velocity)
      };
      score.notes.push(note);
      if (Number.isFinite(n.endBeat)) {
        if (Number(n.endBeat) > cap + 1e-6) truncated = true;
        setEndBeat(score, note.id, Math.min(Number(n.endBeat), cap));
      }
    }
  }
  if (truncated) {
    score.__truncated = true;
    score.measures = (score.measures ?? defaultMeasures()).filter(m => keepBeat(m.beat));
    score.tempos = (score.tempos ?? defaultTempos()).filter(t => keepBeat(t.beat));
    if (!score.tempos.length || score.tempos[0].beat !== 0) {
      score.tempos.unshift({ beat: 0, bpm: clampTempo(score.tempos[0]?.bpm ?? 120) });
    }
    if (!score.measures.length) score.measures = defaultMeasures();
  }
  score.chords = parseChords(data.chords, score)
    .filter(c => { if (!keepBeat(c.beat)) { truncated = true; return false; } return true; });
  // v225 : textes optionnels, absents des JSON antérieurs au v225.
  score.title = cleanText(data.title, TEXT_LIMITS.title);
  score.author = cleanText(data.author, TEXT_LIMITS.author);
  score.comments = parseComments(data.comments, layoutSpec(score.layout), score.layout);
  inferLegacySpanTracks(score, unownedSpans);
  migrateArcFrames(score);
  return score;
}
