// Détection des arcs de division sur des attaques MIDI déjà converties en
// beats rationnels. Par défaut la phase reste stricte : une division 2…7 doit
// expliquer exactement toutes les attaques de la fenêtre. L'import MIDI passe
// une tolérance d'un demi-tick pour absorber l'arrondi des tuplets impairs
// écrits en ticks entiers (85/256 au lieu de 1/3) ; les appels directs gardent EPS.

import { ARC, validDivision, arcConflict, createArc, syncArcSegments } from '../core/arcs.js?v=201';
import { measureAt } from '../core/score.js?v=201';

const EPS = 1e-9;
const MAX_WIDTH = 8; // fenêtre maximale, en temps Bigram
// Seules les divisions impaires non binaires sont arrondies à un tick entier
// dans les SMF : 3, 5, 7. La division 6 reste stricte (deux triolets la
// couvrent déjà, et un triolet à borne manquante y serait lu comme un 6).
const ROUNDED_DIVISIONS = new Set([3, 5, 7]);

function fractionOf(note) {
  if (Number.isFinite(note?.num) && Number.isFinite(note?.den) && note.den > 0) {
    return { num: note.num, den: note.den };
  }
  const beat = Math.round((Number(note?.beat) || 0) * 1e6);
  return { num: beat, den: 1e6 };
}

function onGrid(f, sub, tolerance = 0) {
  const scaled = f.num * sub / f.den;
  return Math.abs(scaled - Math.round(scaled)) < EPS + tolerance * sub;
}

// Un point de division d'un arc [i/S, j/S] avec N partages :
//   (i*N + k*(j-i)) / (S*N)
function hitsArc(f, i, j, n, sub, tolerance = 0) {
  const den = sub * n;
  const eps = (EPS + tolerance) * den * f.den;
  for (let k = 0; k <= n; k++) {
    const num = i * n + k * (j - i);
    if (Math.abs(f.num * den - num * f.den) <= eps) return k;
  }
  return -1;
}

function overlaps(a, b) {
  return a.endBeat > b.startBeat + EPS && b.endBeat > a.startBeat + EPS;
}

function dominantTrack(notes) {
  const counts = new Map();
  for (const note of notes) {
    const id = note.trackId ?? 1;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 1;
}

export function detectArcs(notes, score, options = {}) {
  // Tolérance en beats : 0 par défaut, donc tous les appels existants restent
  // exacts. Seul l'import MIDI la fixe à un demi-tick (voir smf.js).
  const tolerance = Math.max(0, Number(options.tolerance) || 0);
  const seekEps = EPS + tolerance;
  const onsets = (notes ?? [])
    .filter(n => n?.type !== 'off' && Number.isFinite(Number(n?.beat)))
    .map(n => ({ ...fractionOf(n), note: n }));
  if (onsets.length < 2) return [];

  const beats = onsets.map(f => f.num / f.den);
  const min = Math.min(...beats);
  const max = Math.max(...beats);
  const sub = Math.max(1, Math.round(
    options.subdivision ?? measureAt(score, min).subdivision ?? 2));
  const last = Math.ceil(max * sub);
  const maxWidth = (options.maxWidth ?? MAX_WIDTH) * sub;

  // Seules les cases réellement occupées peuvent ouvrir un arc. Balayer toute
  // la grille filtrait ensuite les notes à chaque fenêtre : O(beats × notes),
  // soit 2,6 s sur 1 256 notes. L'index binaire sur les attaques triées rend
  // la recherche proportionnelle au nombre de fenêtres utiles.
  const starts = [...new Set(onsets.map(f => Math.round(f.num * sub / f.den)))]
    .filter(i => i >= Math.floor(min * sub) && i < last)
    .sort((a, b) => a - b);
  const ordered = onsets.map((f, i) => ({ ...f, beat: beats[i] }))
    .sort((a, b) => a.beat - b.beat);
  const orderedBeats = ordered.map(f => f.beat);
  const lower = value => {
    let lo = 0;
    let hi = orderedBeats.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (orderedBeats[mid] < value - seekEps) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  const upper = value => {
    let lo = 0;
    let hi = orderedBeats.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (orderedBeats[mid] <= value + seekEps) lo = mid + 1; else hi = mid;
    }
    return lo;
  };

  const candidates = [];
  for (const i of starts) {
    for (let j = i + 1; j <= last && j - i <= maxWidth + EPS; j++) {
      const A = i / sub;
      const B = j / sub;
      const inside = ordered.slice(lower(A), upper(B));
      if (inside.length < 2) continue;
      // Les bornes de l'arc doivent être des attaques réelles : sinon on
      // fabrique des arcs courts qui découpent un même triolet en morceaux.
      const atI = f => Math.abs(f.num * sub - i * f.den) <= (EPS + tolerance * sub) * f.den;
      const atJ = f => Math.abs(f.num * sub - j * f.den) <= (EPS + tolerance * sub) * f.den;
      if (!inside.some(atI) || !inside.some(atJ)) continue;
      if (!inside.some(f => !onGrid(f, sub, tolerance))) continue;
      for (let n = ARC.minDivision; n <= ARC.maxDivision; n++) {
        if (!validDivision(n) || n === sub) continue;
        // Tolérance uniquement sur 3/5/7 : les autres divisions restent
        // strictes, pour ne pas inventer d'arcs sur des attaques déjà exactes
        // (Beethoven garde ses 13 arcs /4).
        const hitTolerance = ROUNDED_DIVISIONS.has(n) ? tolerance : 0;
        const points = new Set();
        let exact = true;
        for (const f of inside) {
          const hit = hitsArc(f, i, j, n, sub, hitTolerance);
          if (hit < 0) { exact = false; break; }
          points.add(hit);
        }
        if (!exact || points.size < 2) continue;
        candidates.push({
          startBeat: A, endBeat: B, division: n, orientation: 'e',
          trackId: dominantTrack(inside.map(f => f.note)),
          // À division égale, la fenêtre la PLUS LARGE qui explique toutes les
          // attaques gagne : sinon quatre notes sur un temps donnent deux arcs
          // de 4 adjacents au lieu d'un seul couvrant le temps entier.
          _rank: [n, -(B - A), A]
        });
      }
    }
  }

  candidates.sort((a, b) => a._rank[0] - b._rank[0]
    || a._rank[1] - b._rank[1] || a._rank[2] - b._rank[2]);
  const accepted = [];
  const maxArcs = Math.max(0, Math.round(options.maxArcs ?? 128));
  for (const candidate of candidates) {
    if (accepted.length >= maxArcs) break;
    if (accepted.some(a => overlaps(a, candidate))) continue;
    accepted.push(candidate);
  }
  return accepted.map(({ _rank, ...spec }) => spec);
}

export function applyArcs(score, notes, options = {}) {
  const made = [];
  for (const spec of detectArcs(notes, score, options)) {
    if (arcConflict(score, spec)) continue;
    const arc = createArc(score, spec);
    if (arc.trackId !== spec.trackId) {
      arc.trackId = spec.trackId;
      syncArcSegments(arc, score);
    }
    made.push(arc);
  }
  return made;
}
