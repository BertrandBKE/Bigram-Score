// Détection des arcs de division sur des attaques MIDI déjà converties en
// beats rationnels. Par défaut la phase reste stricte : une division 2…7 doit
// expliquer exactement toutes les attaques de la fenêtre. L'import MIDI passe
// une tolérance d'au moins un demi-tick, portée à 0,005 beat par le plancher de
// round-trip MIDI, pour absorber l'arrondi des tuplets impairs écrits en ticks
// entiers (85/256) et les décalages PhotoScore → DAW ; les appels directs gardent EPS.
//
// RÈGLE GÉNÉRALE (v222) : si toutes les attaques d'un temps, y compris sur ses
// subdivisions, tombent sur la subdivision de la mesure, aucun arc ne doit
// exister sur ce temps ni sur aucune de ses subdivisions. Les fenêtres candidate
// sont donc ancrées sur la grille de la mesure et rejetées dès que leur intérieur
// traverse un temps « déjà sur subdivision », ce qui interdit les chaînes
// d'arcs décalées (contretemps) sans toucher aux temps qui exigent une division
// plus fine ou un tuplet.

import {
  ARC, validDivision, arcConflict, createArc, syncArcSegments,
  placeArcsNearNotes, arcStorageSpec, applyDefaultNumberOffset
} from '../core/arcs.js?v=225';
import { measureAt, measureStartBeat } from '../core/score.js?v=225';
import {
  layoutInfo, trackFlowGeometry, laForTrack, octaveShiftAt
} from '../core/geometry.js?v=225';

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

// Règle générale : un temps est « sur subdivision » si toutes ses attaques
// (et toutes ses subdivisions) appartiennent déjà à la grille de la mesure.
// Un temps sans attaque est aussi sur subdivision : aucun arc ne doit le
// traverser pour aller chercher une attaque voisine.
export function beatOnGridMap(onsets, sub, min, max) {
  const map = new Map();
  const first = Math.floor(min + EPS);
  const last = Math.ceil(max - EPS);
  for (let k = first; k <= last; k++) map.set(k, true);
  for (const f of onsets) {
    const k = Math.floor(f.num / f.den + EPS);
    if (!map.has(k)) map.set(k, true);
    if (!onGrid(f, sub, 0)) map.set(k, false);
  }
  return map;
}

// Vrai si l'arc peut occuper tous les temps que son intérieur traverse :
// chacun doit contenir au moins une attaque hors grille de mesure.
export function arcObeysBeatRule(start, end, beatOnGrid) {
  for (let k = Math.floor(start + EPS); k < end - EPS; k++) {
    if (beatOnGrid.get(k) !== false) return false;
  }
  return true;
}

// On ne retouche que les arcs déjà retenus, et seulement dans deux cas très
// bornés :
//   1. l'arc déborde sur une mesure dont les attaques sont déjà sur la grille
//      binaire : on le ramène à la barre (la suite n'a pas besoin de l'arc) ;
//   2. l'arc commence au milieu d'un temps sans attaque au début du temps,
//      mais une note y est déjà tenue : on étend au début du temps.
// Dans les deux cas l'arc raccourci/étendu doit rester exact sur la grille de
// sa nouvelle région et respecter la règle générale, sinon on ne change rien.
function noteSpans(notes) {
  const events = [...(notes ?? [])]
    .filter(n => Number.isFinite(Number(n?.beat)))
    .sort((a, b) => (a.tick ?? 0) - (b.tick ?? 0) || (a.order ?? 0) - (b.order ?? 0));
  const active = new Map();
  const spans = [];
  let maxBeat = 0;
  for (const ev of events) {
    const key = `${ev.track ?? ev.trackId ?? 1}:${ev.channel ?? 0}:${ev.midi ?? 0}`;
    if (ev.type === 'on') {
      const stack = active.get(key) ?? [];
      stack.push(ev.beat);
      active.set(key, stack);
    } else if (ev.type === 'off') {
      const stack = active.get(key);
      const start = stack?.pop();
      if (start !== undefined) {
        spans.push([start, ev.beat]);
        maxBeat = Math.max(maxBeat, ev.beat);
      }
    }
  }
  for (const stack of active.values()) {
    for (const start of stack) spans.push([start, maxBeat + 1]);
  }
  return spans;
}

function regionSubdivision(score, beat, fallback) {
  return Math.max(1, Math.round(
    measureAt(score, beat).subdivision ?? fallback));
}

function arcStillExact(onsets, start, end, division, sub, tolerance) {
  const hitTolerance = ROUNDED_DIVISIONS.has(division) ? tolerance : 0;
  const i = Math.round(start * sub);
  const j = Math.round(end * sub);
  if (Math.abs(i / sub - start) > EPS || Math.abs(j / sub - end) > EPS) return false;
  const inside = onsets.filter(f => f.beat >= start - EPS && f.beat <= end + EPS);
  if (inside.length < 2) return false;
  const points = new Set();
  for (const f of inside) {
    const hit = hitsArc(f, i, j, division, sub, hitTolerance);
    if (hit < 0) return false;
    points.add(hit);
  }
  return points.size >= 2;
}

export function refineBarArcs(arcs, notes, score, options = {}) {
  if (!arcs?.length || !notes?.length) return arcs;
  const tolerance = Math.max(0, Number(options.tolerance) || 0);
  const fallback = Math.max(1, Math.round(
    options.subdivision ?? measureAt(score, 0).subdivision ?? 2));
  const onsets = notes
    .filter(n => n?.type !== 'off' && Number.isFinite(Number(n?.beat)))
    .map(n => ({ ...fractionOf(n), beat: Number(n.beat) }));
  const spans = noteSpans(notes);
  const beatOnGrid = onsets.length
    ? beatOnGridMap(onsets, fallback, Math.min(...onsets.map(f => f.beat)),
      Math.max(...onsets.map(f => f.beat)))
    : new Map();
  return arcs.map(arc => {
    const spec = { ...arc };
    let { startBeat: start, endBeat: end } = spec;
    const division = Math.max(1, Math.round(spec.division));

    // 1) Ramener à la dernière barre intérieure si la mesure traversée est
    //    déjà entièrement sur sa subdivision binaire.
    let bar = measureStartBeat(score, end - EPS);
    let guard = 0;
    while (bar > start + EPS && bar < end - EPS && guard++ < 8) {
      const sub = regionSubdivision(score, bar, fallback);
      const tail = onsets.filter(f => f.beat >= bar - EPS && f.beat <= end + EPS);
      const onGridTail = tail.every(f => onGrid(f, sub, 0));
      if (!onGridTail || !arcStillExact(onsets, start, bar, division, sub, tolerance)) break;
      end = bar;
      bar = measureStartBeat(score, end - EPS);
    }

    // 2) Étendre au début du temps si rien n'y attaque mais qu'une note y
    //    sonne déjà, et que l'extension garde l'arc exact.
    const beatStart = Math.floor(start + EPS);
    const hasAttack = onsets.some(f => Math.abs(f.beat - beatStart) <= EPS);
    const sustained = spans.some(([a, b]) => a < beatStart - EPS && b > beatStart + EPS);
    if (start > beatStart + EPS && !hasAttack && sustained) {
      const sub = regionSubdivision(score, beatStart, fallback);
      if (arcStillExact(onsets, beatStart, end, division, sub, tolerance)) {
        start = beatStart;
      }
    }

    spec.startBeat = start;
    spec.endBeat = end;
    return spec;
  }).filter(spec => arcObeysBeatRule(spec.startBeat, spec.endBeat, beatOnGrid));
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
  // exacts. Seul l'import MIDI la fixe (demi-tick ou plancher 0,005, voir smf.js).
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
  const maxWidth = (options.maxWidth ?? MAX_WIDTH) * sub;
  const firstCell = Math.max(0, (Math.floor(min) - 1) * sub);
  const lastCell = (Math.ceil(max) + 1) * sub;
  const beatOnGrid = beatOnGridMap(onsets, sub, min, max);

  // Règle générale : les fenêtres sont ancrées sur la grille de la mesure et
  // ne peuvent couvrir que des temps qui exigent une subdivision ou un tuplet.
  // Une fenêtre valide contenant une attaque hors grille du temps k, son début
  // tombe forcément dans k et sa fin dans k ou sur la barre suivante : on ne
  // balaie donc que ces cases-là. L'index binaire sur les attaques triées évite
  // de rescaniner toutes les notes à chaque fenêtre.
  const starts = [];
  const ends = [];
  for (let i = firstCell; i <= lastCell; i++) {
    if (i < lastCell && beatOnGrid.get(Math.floor(i / sub)) === false) starts.push(i);
    if (beatOnGrid.get(Math.floor((i - 1) / sub)) === false) ends.push(i);
  }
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
    for (const j of ends) {
      if (j <= i || j - i > maxWidth + EPS) continue;
      const A = i / sub;
      const B = j / sub;
      if (!arcObeysBeatRule(A, B, beatOnGrid)) continue;
      const inside = ordered.slice(lower(A), upper(B));
      if (!inside.length) continue;
      // Une borne sans attaque est acceptable (accroche sur le temps), à
      // condition que l'autre borne soit réellement attaquée : cela permet
      // [41,42]/4 ou [7,8]/3 sans fabriquer d'arcs sur des zones vides.
      const atI = f => Math.abs(f.num * sub - i * f.den) <= (EPS + tolerance * sub) * f.den;
      const atJ = f => Math.abs(f.num * sub - j * f.den) <= (EPS + tolerance * sub) * f.den;
      const boundaryAttack = inside.some(atI) || inside.some(atJ);
      const offGrid = inside.filter(f => !onGrid(f, sub, 0));
      if (!offGrid.length) continue;
      const coverage = new Set(offGrid.map(f => `${f.num}/${f.den}`)).size;
      const anchor = (i % sub === 0 ? 1 : 0) + (j % sub === 0 ? 1 : 0);
      for (let n = ARC.minDivision; n <= ARC.maxDivision; n++) {
        if (!validDivision(n) || n === sub) continue;
        // Tolérance uniquement sur 3/5/7 : les autres divisions restent
        // strictes, pour ne pas inventer d'arcs sur des attaques déjà exactes.
        const hitTolerance = ROUNDED_DIVISIONS.has(n) ? tolerance : 0;
        const points = new Set();
        let exact = true;
        for (const f of inside) {
          const hit = hitsArc(f, i, j, n, sub, hitTolerance);
          if (hit < 0) { exact = false; break; }
          points.add(hit);
        }
        // Deux points au minimum ; une seule attaque de tuplet isolée peut
        // encore être ancrée sur un demi-temps d'un temps hors grille, à
        // condition qu'aucune borne ne soit attaquée ailleurs.
        const isolated = ROUNDED_DIVISIONS.has(n) && !boundaryAttack
          && anchor === 1 && offGrid.length === 1;
        if (!exact || points.size < (isolated ? 1 : 2)) continue;
        if (!boundaryAttack && !isolated && !(points.size >= 2 && coverage >= 2)) continue;
        candidates.push({
          startBeat: A, endBeat: B, division: n, orientation: 'e',
          trackId: dominantTrack(inside.map(f => f.note)),
          // Division la plus basse, puis bornes ancrées sur des temps entiers,
          // puis couverture des attaques hors grille : un temps de
          // doubles-croches donne un seul /4 ancré, jamais une chaîne décalée
          // à .5 qui couvrirait deux temps à cheval.
          _rank: [n, -anchor, -coverage, -(B - A), A]
        });
      }
    }
  }

  candidates.sort((a, b) => a._rank[0] - b._rank[0]
    || a._rank[1] - b._rank[1] || a._rank[2] - b._rank[2]
    || a._rank[3] - b._rank[3] || a._rank[4] - b._rank[4]);
  const accepted = [];
  const maxArcs = Math.max(0, Math.round(options.maxArcs ?? 128));
  for (const candidate of candidates) {
    if (accepted.length >= maxArcs) break;
    if (accepted.some(a => overlaps(a, candidate))) continue;
    accepted.push(candidate);
  }
  const specs = accepted.map(({ _rank, ...spec }) => spec);
  return refineBarArcs(specs, notes, score, { tolerance, subdivision: sub });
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

// Les notes d'un score sont stockées en flottants (7,333333333333333), pas en
// fractions rationnelles comme les événements MIDI. La conversion naïve en
// num/den à 1e-6 introduirait une erreur de ~2e-6 beat qui ferait croire à une
// attaque hors grille /6. On retrouve donc la plus petite fraction rationnelle
// compatible avec la tolérance (par exemple 22/3 pour un triolet).
function rationalFromBeat(beat, eps) {
  const value = Number(beat) || 0;
  for (let den = 1; den <= 64; den++) {
    const num = Math.round(value * den);
    if (Math.abs(num / den - value) <= eps) return { num, den };
  }
  return { num: Math.round(value * 1e6), den: 1e6 };
}

// V223 : régénérer les arcs d'une région après une édition manuelle de sa
// subdivision (par exemple passer une mesure importée en 4/6 à 4/2). Les notes
// du score sont déjà snapées ; on les relit avec une tolérance serrée (1e-5 beat,
// adaptée aux positions stockées à 1e-6) et on n'ajoute que des arcs sans
// conflit : aucun arc existant — notamment tracé à la main — n'est supprimé ni
// modifié, et les notes ne bougent pas.
export function regenerateRegionArcs(score, fromBeat, toBeat = Infinity, options = {}) {
  const from = Math.max(0, Number(fromBeat) || 0);
  const to = Number.isFinite(Number(toBeat)) ? Number(toBeat) : Infinity;
  const notes = (score?.notes ?? []).filter(n =>
    Number.isFinite(Number(n?.beat)) && n.beat >= from - EPS && n.beat < to - EPS);
  if (notes.length < 2) return [];
  const requested = options.tolerance == null ? 1e-5 : Number(options.tolerance);
  const tolerance = Number.isFinite(requested) ? Math.max(0, requested) : 1e-5;
  const onsets = notes.map(n => ({ ...n, ...rationalFromBeat(n.beat, tolerance) }));
  const specs = detectArcs(onsets, score, {
    maxArcs: options.maxArcs ?? 128, tolerance
  });
  const made = [];
  for (const spec of specs) {
    if (arcConflict(score, spec)) continue;
    const arc = createArc(score, spec);
    if (arc.trackId !== spec.trackId) {
      arc.trackId = spec.trackId;
      syncArcSegments(arc, score);
    }
    made.push(arc);
  }
  if (made.length) {
    // Même placement vertical que lors de l'import : les arcs se calent au
    // plus près des têtes réellement dessinées (SOE compris).
    const geom = layoutInfo({
      layoutId: score.layout,
      visibleTracks: score.tracks.map(t => t.id),
      mode: 'score'
    }, score);
    const shownNotes = notes.map(n => ({
      ...n, midi: n.midi - octaveShiftAt(score.octaveSpans, n.beat, n.trackId ?? 1)
    }));
    for (const arc of made) {
      const owner = arc.trackId ?? 1;
      const track = score.tracks.find(t => t.id === owner);
      const arcGeom = trackFlowGeometry(track ?? score.tracks[0], score.layout,
        laForTrack(track ?? score.tracks[0], score.laMidi));
      const arcSpec = arcStorageSpec(score, arc);
      placeArcsNearNotes(shownNotes.filter(n => (n.trackId ?? 1) === owner),
        [arc], arcGeom, beat => beat, arcGeom.laMidis[0], arcSpec);
      applyDefaultNumberOffset(arc);
    }
  }
  return made;
}
