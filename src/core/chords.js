// Symboles d'accords (v224) : purement visuels, posés sur une rangée de
// hauteur et un beat/subdivision. Le carré racine (blanc ou noir) suit la
// même règle que les têtes de note (`isBlack(midi, la)`) ; la pastille à droite
// porte la qualité choisie dans le menu « Accords ».
//
// Le modèle est additif : `score.chords` est optionnel dans le JSON et vide par
// défaut, donc les partitions antérieures gardent exactement leur sérialisation.
import {
  validTrackId, trackView, snapToSubdivision, clampNoteMidi,
  scoreSpec, scoreLimit, resolveArcBeat
} from './score.js?v=224';
import { flowCap } from './geometry.js?v=224';

export const CHORD_QUALITIES = Object.freeze([
  { id: 'sus', label: 'sus', color: '#a3a3a3' },
  { id: 'dim', label: 'dim', color: '#39b54a' },
  { id: '-', label: '-', color: '#2dbcee' },
  { id: '10', label: '10', color: '#f47920' },
  { id: '11', label: '11', color: '#d53e96' }
]);

export const CHORD_COLORS = Object.freeze(
  Object.fromEntries(CHORD_QUALITIES.map(q => [q.id, q.color])));
export const DEFAULT_CHORD_QUALITY = 'sus';

export function validChordQuality(value) {
  return Object.prototype.hasOwnProperty.call(CHORD_COLORS, value) ? value : null;
}

let nextChordId = 1;

export function cloneChords(chords) {
  return (chords ?? []).map(c => ({ ...c }));
}

// Import / restauration : mêmes garde-fous que pour les notes (piste existante,
// beat borné et rabattu sur la division active, MIDI borné au registre) et
// identifiants uniques et stables pour la sélection et l'annulation.
export function parseChords(data, score) {
  if (!Array.isArray(data)) return [];
  const cap = flowCap(scoreSpec(score));
  const seen = new Set();
  const out = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const beat = Number(raw.beat);
    const midi = Number(raw.midi);
    const quality = validChordQuality(raw.quality);
    if (!Number.isFinite(beat) || !Number.isFinite(midi)
        || beat < 0 || beat > cap + 1e-6 || !quality) continue;
    const track = validTrackId(score, raw.trackId ?? score.activeTrackId ?? 1);
    const rawId = Number(raw.id);
    let id = Number.isFinite(rawId) && rawId >= 1 && !seen.has(Math.round(rawId))
      ? Math.round(rawId) : nextChordId++;
    while (seen.has(id)) id = nextChordId++;
    seen.add(id);
    const snapped = snapToSubdivision(score, beat, track);
    out.push({
      id, trackId: track, beat: snapped,
      midi: clampNoteMidi(score, midi, snapped, track),
      quality
    });
  }
  out.sort((a, b) => a.beat - b.beat || a.id - b.id);
  syncChordIds(out);
  return out;
}

export function syncChordIds(chords) {
  nextChordId = Math.max(nextChordId, ...(chords ?? []).map(c => Number(c.id) + 1), 1);
}

export function createChord(score, { beat = 0, midi = 69, quality = DEFAULT_CHORD_QUALITY,
                                     trackId = null } = {}) {
  const track = validTrackId(score, trackId ?? score.activeTrackId ?? 1);
  const raw = Number(beat);
  const snapped = snapToSubdivision(score, Number.isFinite(raw) ? raw : 0, track);
  const limit = scoreLimit(score, snapped);
  const at = Math.max(0, Math.min(limit, snapped));
  const m = Number(midi);
  const chord = {
    id: nextChordId++,
    trackId: track,
    beat: at,
    midi: clampNoteMidi(score, Number.isFinite(m) ? m : 69, at, track),
    quality: validChordQuality(quality) ?? DEFAULT_CHORD_QUALITY
  };
  if (!Array.isArray(score.chords)) score.chords = [];
  score.chords.push(chord);
  return chord;
}

export function removeChord(score, id) {
  const i = (score.chords ?? []).findIndex(c => c.id === Number(id));
  if (i < 0) return false;
  score.chords.splice(i, 1);
  return true;
}

export function setChordQuality(score, id, quality) {
  const q = validChordQuality(quality);
  const chord = (score.chords ?? []).find(c => c.id === Number(id));
  if (!chord || !q || chord.quality === q) return false;
  chord.quality = q;
  return true;
}

// Déplacement : beat rabattu sur la division active de la piste (arc le plus
// profond sinon mesure), hauteur bornée au registre comme une note. La variante
// blanc/noir est recalculée au rendu depuis le MIDI et le La de la piste.
export function moveChord(score, id, { midi = null, beat = null, trackId = null,
                                       snap = true } = {}) {
  const chord = (score.chords ?? []).find(c => c.id === Number(id));
  if (!chord) return false;
  const track = validTrackId(score, trackId ?? chord.trackId);
  chord.trackId = track;
  if (beat != null) {
    const raw = Number(beat);
    if (Number.isFinite(raw)) {
      chord.beat = snap
        ? resolveArcBeat(trackView(score, track), raw, chord.beat)
        : Math.max(0, raw);
    }
  }
  if (midi != null) {
    const m = Number(midi);
    if (Number.isFinite(m)) chord.midi = clampNoteMidi(score, m, chord.beat, track);
  }
  return true;
}
