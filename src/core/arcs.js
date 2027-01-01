// Arcs de division rythmique (v6).
// Un arc porte une division locale N : il couvre une durée et impose N
// parties égales dans cette durée. Le chiffre ne s'applique donc PAS par
// temps, mais à toute la largeur de l'arc. Les extrémités tombent sur la
// division courante (mesure, ou arc parent pour un arc imbriqué).
//
// Un arc peut enjamber barres et systèmes. Ses segments sont stockés dans le
// schéma : un par système traversé, chacun avec son orientation et sa
// géométrie. Le numéro n'est porté que par le premier ; les suivants portent
// un repère de continuation. parentId permet l'imbrication : deux jeux de
// points sont alors visibles et la division de l'arc le plus profond commande
// le snap des notes.

import {
  GRID, MAX_FLOW_PAGES, COUPLED_SYSTEMS, PIANO_OCTAVES, REGISTER, REGISTER_PIANO,
  systemRedYs, systemTopY, systemBounds, noteY, clampFlowBeat, splitFlow, splitCoupled,
  flowLimit, writeLimit, systemBoundaryBeat, flowBeat, layoutSpec,
  scoreFlowSpec, trackFlowSpec, trackFlowGeometry, octavesForTrack, laForTrack,
  octaveShiftAt, PIANO_SPEC, PIANO_PORTRAIT_SPEC
} from './geometry.js?v=225';

// Un score porte son layout et ses pistes ; les fonctions d'arc acceptent aussi
// une spec explicite. Un arc ancré à sa piste (`flowFrame: 'track'`) est toujours
// découpé dans la spec native de cette piste, indépendamment du nombre de
// pistes ; un arc ancien sans provenance garde la spec globale du score.
function specFor(value, arc = null) {
  if (value?.beatsPerLine && value?.systems) return value;
  if (Array.isArray(value?.tracks)) return arcStorageSpec(value, arc);
  return layoutSpec(value?.layout ?? 'landscape');
}

// Spécification native d'une piste : piano 4 octaves → PIANO_*, sinon base.
export function trackArcSpec(score, trackId = score?.activeTrackId) {
  const tracks = Array.isArray(score?.tracks) ? score.tracks : [];
  const id = Number(trackId ?? tracks[0]?.id ?? 1);
  const track = tracks.find(t => t.id === id) ?? null;
  return trackFlowSpec(track, score?.layout ?? 'landscape');
}

// Spécification dans laquelle les segments de `arc` sont réellement stockés.
export function arcStorageSpec(score, arc = null) {
  if (arc && arc.trackId != null) return trackArcSpec(score, arc.trackId);
  if (arc?.flowFrame === 'track') return trackArcSpec(score, arc.trackId);
  if (arc?.flowSpecId) return layoutSpec(arc.flowSpecId);
  return scoreFlowSpec(score);
}

export const ARC = Object.freeze({
  minDivision: 2,
  maxDivision: 7,
  dotLength: 8 / 3,       // hauteur des marques de subdivision, réduite d'un tiers
  dotStroke: 1.4,         // épaisseur des points, identique pour a–f
  thinStroke: 0.5,        // épaisseur du trait des arcs e/f
  handleSize: 7,          // poignées carrées, visibles seulement à la sélection
  numberGap: 11,          // distance par défaut du chiffre à l'arc
  numberOffsetX: 5,       // décalage horizontal par défaut du chiffre des nouveaux arcs
  numberOffsetY: 7,       // décalage vers l'extérieur par défaut du chiffre
  slope: 3,               // inclinaison initiale des arcs a–d
  bulgeRatio: 0.146,      // flèche / largeur du gabarit de la palette
  bulgeMin: 4,            // flèche minimale, même pour un arc court
  bulgeMax: 14,           // plafond pour les arcs très larges
  legacyBulge: 2,         // ancienne valeur par défaut à migrer
  margin: 8               // distance par défaut hors du système
});

export const ORIENTATIONS = Object.freeze(['a', 'b', 'c', 'd', 'e', 'f']);
const EPS = 1e-6;
let nextArcId = 1;

export function isAbove(orientation) {
  return orientation === 'a' || orientation === 'b' || orientation === 'e';
}

export function isCentered(orientation) {
  return orientation === 'e' || orientation === 'f';
}

export function orientationSide(orientation) {
  if (orientation === 'a' || orientation === 'd') return 'left';
  if (orientation === 'b' || orientation === 'c') return 'right';
  return 'center';
}

// Flèche calquée sur le gabarit palette : ~15 % de la largeur, bornée pour
// rester lisible. Le signe éloigne l'arc de la portée (vers le haut pour
// a/b/e, vers le bas pour c/d/f).
export function bulgeFor(orientation, widthBeats) {
  const magnitude = Math.max(ARC.bulgeMin,
    Math.min(ARC.bulgeMax, ARC.bulgeRatio * Math.max(0, widthBeats) * GRID.beat));
  return (isAbove(orientation) ? -1 : 1) * magnitude;
}

// V219 : position du chiffre des nouveaux arcs, ~5 unités à droite et ~7 vers
// l'extérieur du système (vers le haut au-dessus, vers le bas en dessous).
// Stockée dans numberOffset du premier segment : les arcs déjà sauvegardés sans
// offset gardent exactement leur placement d'origine.
export function defaultNumberOffset(orientation) {
  return {
    x: ARC.numberOffsetX,
    y: (isAbove(orientation) ? -1 : 1) * ARC.numberOffsetY
  };
}

function isDefaultNumberOffset(offset, orientation) {
  if (!offset) return false;
  const d = defaultNumberOffset(orientation);
  return Math.abs(Number(offset.x) - d.x) < EPS
    && Math.abs(Number(offset.y) - d.y) < EPS;
}

export function applyDefaultNumberOffset(arc) {
  const first = arc?.segments?.find(s => s.first) ?? arc?.segments?.[0];
  if (first && !first.numberOffset) {
    first.numberOffset = defaultNumberOffset(first.orientation);
  }
  return arc;
}

// Les anciennes valeurs par défaut (0 pour a–d, ±2 pour e/f) sont remplacées
// par la nouvelle flèche ; une valeur réellement différente est conservée.
function isLegacyBulge(orientation, bulge) {
  return isAbove(orientation)
    ? Math.abs(bulge) === ARC.legacyBulge
    : bulge === 0;
}

export function validDivision(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= ARC.minDivision && n <= ARC.maxDivision
    ? n : null;
}

export function validOrientation(value) {
  return ORIENTATIONS.includes(value) ? value : null;
}

// Mesure active à un beat : même règle que score.js, sans import circulaire.
function measureFor(score, beat) {
  const list = score.measures?.length ? score.measures : [{ beat: 0, beats: 4, subdivision: 2 }];
  let current = list[0];
  for (const m of list) {
    if (m.beat <= beat) current = m;
    else break;
  }
  return current;
}

// Même dérivation que score.js, sans import circulaire. Le beat visé compte :
// c'est lui qui crée la page quand on écrit pour la première fois dedans.
// writeLimit() ajoute la frontière : la colonne 32 ouvre la page suivante.
function flowLimitFor(score, atBeat = 0) {
  const cache = score?.__noteCache;
  let max = Math.max(0, Number(atBeat) || 0, Number(cache?.maxBeat) || 0);
  if (!cache) {
    for (const n of score?.notes ?? []) max = Math.max(max, n.beat || 0, n.endBeat || 0);
  }
  for (const a of score?.arcs ?? []) max = Math.max(max, a.startBeat || 0, a.endBeat || 0);
  for (const c of score?.chords ?? []) max = Math.max(max, c.beat || 0);
  return writeLimit(max, specFor(score));
}

// Système contenant une ordonnée, même hors de la portée, pour poser un arc
// dans la bonne ligne.
export function systemAtY(y, systems = GRID.systems, spec = null) {
  const chosen = specFor(spec);
  const max = Math.max(chosen.systems, COUPLED_SYSTEMS);
  const count = Math.max(1, Math.min(max, Math.floor(Number(systems) || GRID.systems)));
  const ys = systemRedYs(count, chosen, spec);
  for (let i = 0; i < count - 1; i++) {
    if (y < ys[i + 1]) return i;
  }
  return count - 1;
}

export function arcContains(arc, beat) {
  return Number.isFinite(arc?.startBeat) && Number.isFinite(arc?.endBeat)
    && beat >= arc.startBeat - EPS && beat <= arc.endBeat + EPS;
}

// Arc le plus profond couvrant un beat (largeur minimale ; à largeur égale,
// la chaîne de parenté la plus longue gagne).
export function innermostArc(score, beat) {
  const hits = (score.arcs ?? []).filter(arc => arcContains(arc, beat));
  if (!hits.length) return null;
  const depth = arc => {
    let d = 0;
    let cur = arc;
    while (cur?.parentId != null) {
      const parent = (score.arcs ?? []).find(a => a.id === cur.parentId);
      if (!parent || parent === cur) break;
      d++;
      cur = parent;
    }
    return d;
  };
  return hits.slice().sort((a, b) =>
    (a.endBeat - a.startBeat) - (b.endBeat - b.startBeat) || depth(b) - depth(a))[0];
}

// Division commandant le snap à un beat : arc le plus profond, sinon mesure.
export function activeDivisionAt(score, beat) {
  return innermostArc(score, beat)?.division
    ?? measureFor(score, beat).subdivision;
}

// Points de division d'un arc, début et fin compris (k = 0…N).
export function arcDivisionPoints(arc) {
  const n = validDivision(arc.division) ?? 2;
  const width = arc.endBeat - arc.startBeat;
  if (!(width > 0)) return [arc.startBeat];
  const step = width / n;
  return Array.from({ length: n + 1 }, (_, k) => arc.startBeat + k * step);
}

export function snapToArc(arc, beat, limit = flowLimit(beat), spec = null) {
  const points = arcDivisionPoints(arc);
  let best = points[0];
  let distance = Infinity;
  for (const point of points) {
    const d = Math.abs(point - beat);
    if (d < distance) { distance = d; best = point; }
  }
  return clampFlowBeat(best, limit);
}

// Snap universel : arc le plus profond d'abord, mesure sinon. Les beats sont
// des temps jouables (la barre de fin de ligne n'est plus une position).
export function snapBeat(score, beat) {
  const spec = specFor(score);
  const limit = flowLimitFor(score, beat);
  const arc = innermostArc(score, beat);
  if (arc) return snapToArc(arc, beat, limit, spec);
  const sub = measureFor(score, beat).subdivision;
  const raw = Math.round(beat * sub) / sub;
  return clampFlowBeat(raw, limit);
}

// Glisser / flèches : même règle, en conservant le système d'origine hors arc.
export function resolveArcBeat(score, beat, origin = beat) {
  const limit = flowLimitFor(score, Math.max(Number(beat) || 0, Number(origin) || 0));
  const arc = innermostArc(score, origin) ?? innermostArc(score, beat);
  if (arc) {
    const snapped = snapToArc(arc, beat, limit, arcStorageSpec(score, arc));
    return Math.max(arc.startBeat, Math.min(arc.endBeat, snapped));
  }
  const sub = measureFor(score, origin).subdivision;
  const rounded = Math.round(beat * sub) / sub;
  return clampFlowBeat(rounded, limit);
}

function slopeOf(orientation) {
  if (orientation === 'a' || orientation === 'c') return ARC.slope;
  if (orientation === 'b' || orientation === 'd') return -ARC.slope;
  return 0;
}

function geometryFor(orientation, system, widthBeats, originY, spec = null) {
  const chosen = specFor(spec);
  const bounds = systemBounds(system, chosen.systems, chosen);
  // `originY` est le point de création : l'arc reste là où l'utilisateur a
  // cliqué. Sans lui, on retombe à la distance fixe hors de la portée.
  const y = Number.isFinite(originY)
    ? originY
    : isAbove(orientation) ? bounds.top - ARC.margin : bounds.bottom + ARC.margin;
  const slope = slopeOf(orientation);
  return {
    yLeft: y + slope,
    yRight: y - slope,
    bulge: bulgeFor(orientation, widthBeats)
  };
}

export function defaultArcGeometry(startBeat, endBeat, orientation,
                                   parentId = null, originY, spec = null) {
  const chosen = specFor(spec);
  const system = splitFlow(startBeat, chosen).system;
  return {
    ...geometryFor(orientation, system, endBeat - startBeat, originY, chosen),
    originY: Number.isFinite(originY) ? originY : null,
    parentId
  };
}

// V219 : géométrie d'un arc incliné tracé à la main. Les ordonnées des deux
// extrémités viennent du geste (clic à gauche, curseur à droite) au lieu de la
// pente fixe ±ARC.slope : un glisser horizontal donne yLeft === yRight.
export function endpointArcGeometry(startBeat, endBeat, orientation,
                                    parentId = null, yLeft, yRight, spec = null) {
  return {
    yLeft,
    yRight,
    bulge: bulgeFor(orientation, endBeat - startBeat),
    originY: (Number(yLeft) + Number(yRight)) / 2,
    parentId
  };
}

// Un arc ne reste dans un seul système que si sa fin tombe avant la frontière
// (une fin exactement sur la frontière appartient encore au système courant).
export function sameArcSystem(startBeat, endBeat, spec = null) {
  const chosen = specFor(spec);
  const a = splitFlow(startBeat, chosen);
  const b = splitFlow(endBeat, chosen);
  if (a.page === b.page && a.system === b.system) return true;
  return Math.abs(endBeat - systemBoundaryBeat(a.page, a.system, chosen)) < EPS;
}

// Recalcule les segments d'un arc. Les géométries déjà stockées sont
// conservées (édition après coup) ; seules les coupures et les étiquettes sont
// reconstruites. `localStart/localEnd` sont les colonnes 0…32 à utiliser pour
// le dessin : le passage d'un système se fait de la colonne 32 à la colonne 0.
function buildSegments(arc, spec = null, endpoints = null) {
  if (!(arc.endBeat > arc.startBeat)) return [];
  const chosen = specFor(spec, arc);
  const freeEnds = endpoints
    && Number.isFinite(endpoints.yLeft) && Number.isFinite(endpoints.yRight)
    && sameArcSystem(arc.startBeat, arc.endBeat, chosen)
    ? endpoints : null;
  const out = [];
  let start = arc.startBeat;
  while (start < arc.endBeat - EPS && out.length <= MAX_FLOW_PAGES * chosen.systems) {
    const { page, system } = splitFlow(start, chosen);
    const boundary = systemBoundaryBeat(page, system, chosen);
    const end = Math.min(arc.endBeat, boundary);
    const first = out.length === 0;
    const atBoundary = boundary - end < EPS;
    // Après un redimensionnement, les bornes ont changé : on retrouve tout de
    // même la géométrie éditée par système pour ne pas perdre hauteur,
    // inclinaison, flèche et offset du chiffre.
    const samePlace = s => s.system === system && (s.page ?? 0) === page;
    const prior = (arc.segments ?? []).find(s =>
      samePlace(s) && Math.abs(s.startBeat - start) < EPS
      && Math.abs(s.endBeat - end) < EPS)
      ?? (arc.segments ?? []).find(samePlace);
    const orientation = validOrientation(prior?.orientation) ?? arc.orientation ?? 'e';
    let originY = Number.isFinite(prior?.originY) ? prior.originY
      : first && Number.isFinite(arc.originY) ? arc.originY : undefined;
    if (!Number.isFinite(originY) && !first) {
      const ref = (arc.segments ?? []).find(s => s.first) ?? (arc.segments ?? [])[0] ?? null;
      const refOriginY = Number.isFinite(ref?.originY) ? ref.originY
        : (Number.isFinite(arc.originY) ? arc.originY : null);
      const refSystem = ref?.system ?? splitFlow(arc.startBeat, chosen).system;
      if (Number.isFinite(refOriginY)) {
        const refBounds = systemBounds(refSystem, chosen.systems, chosen);
        const curBounds = systemBounds(system, chosen.systems, chosen);
        const refDefault = isAbove(orientation) ? refBounds.top - ARC.margin : refBounds.bottom + ARC.margin;
        const curDefault = isAbove(orientation) ? curBounds.top - ARC.margin : curBounds.bottom + ARC.margin;
        originY = refOriginY - refDefault + curDefault;
      }
    }
    const free = first && freeEnds;
    const segOriginY = free ? (freeEnds.yLeft + freeEnds.yRight) / 2 : originY;
    const geometry = geometryFor(orientation, system, end - start, segOriginY, chosen);
    out.push({
      page,
      system,
      startBeat: start,
      endBeat: end,
      localStart: first ? splitFlow(start, chosen).time : 0,
      // Le temps est musical (32 temps/ligne). Le dessin prolonge jusqu'à la
      // colonne de barre visuelle (beatsPerLine - 1) quand l'arc traverse.
      localEnd: atBoundary ? chosen.beatsPerLine - 1 : splitFlow(end, chosen).time,
      first,
      last: arc.endBeat - end < EPS,
      orientation,
      yLeft: free ? freeEnds.yLeft
        : Number.isFinite(prior?.yLeft) ? prior.yLeft : geometry.yLeft,
      yRight: free ? freeEnds.yRight
        : Number.isFinite(prior?.yRight) ? prior.yRight : geometry.yRight,
      bulge: !free && Number.isFinite(prior?.bulge) && !isLegacyBulge(orientation, prior.bulge)
        ? prior.bulge : geometry.bulge,
      originY: Number.isFinite(segOriginY) ? segOriginY : null,
      number: first ? arc.division : null,
      // Le passage à un autre système n'ajoute aucun symbole au tracé.
      continuation: null,
      numberOffset: prior?.numberOffset ? { ...prior.numberOffset } : null
    });
    start = end;
  }
  return out;
}

export function syncArcSegments(arc, spec = null, endpoints = null) {
  arc.segments = buildSegments(arc, spec, endpoints);
  const first = arc.segments[0];
  if (first) {
    arc.yLeft = first.yLeft;
    arc.yRight = first.yRight;
    arc.bulge = first.bulge;
    arc.orientation = first.orientation;
    // La hauteur éditée devient la nouvelle origine : changer d'orientation
    // ensuite ne doit pas renvoyer l'arc à sa position de création.
    arc.originY = (first.yLeft + first.yRight) / 2;
    first.originY = arc.originY;
  }
  return arc.segments;
}

// Place les arcs détectés à côté des notes qu'ils divisent. Partagé par
// l'import MIDI (notes en beats rationnels, à projeter) et par le changement
// de page (notes déjà converties) : la même règle vaut en paysage et portrait.
// `geom` doit être celle du rendu, sinon les arcs retombent dans le mauvais
// système. Le côté est choisi selon la place disponible, à ~19 unités du
// groupe de notes, toujours borné dans le système.
export function placeArcsNearNotes(notes, arcs, geom,
                                   projectBeat = beat => beat, fallbackLa = 69,
                                   segmentSpec = null) {
  const spec = segmentSpec ?? geom?.spec ?? specFor(null);
  const systems = geom?.systems ?? (geom?.spec ?? spec).systems;
  const gap = ARC.numberGap + ARC.margin;
  const list = Array.isArray(notes) ? notes : [];
  for (const arc of arcs ?? []) {
    if (!arc || !(arc.endBeat > arc.startBeat)) continue;
    const segments = Array.isArray(arc.segments) && arc.segments.length
      ? arc.segments : syncArcSegments(arc, spec);
    const placed = [];
    const owner = arc.trackId ?? 1;
    const isCoupled = geom?.layout === 'coupled';
    for (const seg of segments) {
      const segBeat = Number.isFinite(seg.startBeat) ? seg.startBeat : arc.startBeat;
      const segAt = isCoupled
        ? splitCoupled(segBeat, owner, geom) : splitFlow(segBeat, spec);
      const targetSystem = isCoupled ? segAt.system : seg.system;
      const targetPage = isCoupled ? segAt.page : (seg.page ?? 0);
      const inside = list.filter(n => {
        if (!n || n.type === 'off') return false;
        if ((n.trackId ?? 1) !== owner) return false;
        const beat = projectBeat(n.beat);
        if (!Number.isFinite(beat)
          || beat < arc.startBeat - EPS || beat > arc.endBeat + EPS) return false;
        const at = isCoupled
          ? splitCoupled(beat, n.trackId, geom) : splitFlow(beat, spec);
        return at.page === targetPage && at.system === targetSystem;
      });
      if (!inside.length) { placed.push(seg); continue; }
      const ys = inside.map(n => noteY(n.midi, targetSystem,
        geom?.laMidis?.[targetSystem] ?? fallbackLa, systems, 0, geom));
      const lo = Math.min(...ys);
      const hi = Math.max(...ys);
      const bounds = !isCoupled && segmentSpec && segmentSpec !== geom?.spec
        ? systemBounds(targetSystem, segmentSpec.systems, segmentSpec)
        : systemBounds(targetSystem, systems, geom?.spec ?? spec, geom);
      const above = lo - bounds.top >= bounds.bottom - hi;
      const y = above
        ? Math.max(bounds.top + gap, lo - gap)
        : Math.min(bounds.bottom - gap, hi + gap);
      const orientation = above ? 'e' : 'f';
      const numberOffset = isDefaultNumberOffset(seg.numberOffset, seg.orientation)
        ? defaultNumberOffset(orientation)
        : seg.numberOffset ? { ...seg.numberOffset } : null;
      placed.push({
        ...seg, orientation, yLeft: y, yRight: y, originY: y,
        bulge: bulgeFor(orientation, seg.endBeat - seg.startBeat),
        numberOffset
      });
    }
    arc.segments = placed;
    const first = placed[0];
    if (!first) continue;
    arc.orientation = first.orientation;
    arc.originY = first.originY;
    arc.yLeft = first.yLeft;
    arc.yRight = first.yRight;
    arc.bulge = first.bulge;
  }
  return arcs;
}

// Migration des arcs enregistrés avant l'ancrage par piste : les segments
// portaient les coupures de la géométrie globale du score au moment de leur
// création (piano seul ou grille commune). On retrouve cette référence en
// comparant les découpes de beats et l'ajustement vertical aux notes de la
// piste propriétaire, puis on ramène les ordonnées dans la référence native de
// cette piste, indépendante du nombre de pistes. Une origine ambiguë est figée
// par son identifiant de spec plutôt que recalculée.
export function migrateArcFrames(score) {
  if (!score || !Array.isArray(score.arcs) || !score.arcs.length) return score;
  const layoutId = score.layout ?? 'landscape';
  const tracks = Array.isArray(score.tracks) ? score.tracks : [];
  const notesByTrack = new Map();
  const notesFor = trackId => {
    if (!notesByTrack.has(trackId)) {
      notesByTrack.set(trackId, (score.notes ?? []).filter(n =>
        (n.trackId ?? 1) === trackId && n.type !== 'off'
        && Number.isFinite(Number(n.beat)) && Number.isFinite(Number(n.midi)))
        .map(n => ({
          beat: Number(n.beat),
          midi: Number(n.midi) - octaveShiftAt(score.octaveSpans, Number(n.beat), trackId)
        })));
    }
    return notesByTrack.get(trackId);
  };

  for (const arc of score.arcs) {
    if (arc.flowFrame || arc.flowSpecId
        || !Array.isArray(arc.segments) || !arc.segments.length) continue;
    const trackId = Number(arc.trackId) || 1;
    const track = tracks.find(t => t.id === trackId) ?? null;
    const native = trackArcSpec(score, trackId);
    const notes = notesFor(trackId);
    const flow = trackFlowGeometry(track, layoutId, score.laMidi ?? 69);
    const candidates = [native, PIANO_SPEC, PIANO_PORTRAIT_SPEC,
      layoutSpec('landscape'), layoutSpec('portrait')]
      .filter((s, i, list) => list.findIndex(x => x.id === s.id) === i);

    const evaluate = spec => {
      const geom = {
        ...flow, spec, redYs: spec.redYs, systems: spec.systems,
        layoutId: spec.id, beatsPerLine: spec.beatsPerLine,
        playablePerLine: spec.playablePerLine, pageHeight: spec.pageHeight,
        beatsPerPage: spec.pageBeats
      };
      let cut = 0, vertical = 0, judged = 0;
      for (const seg of arc.segments) {
        const at = splitFlow(seg.startBeat, spec);
        if ((seg.page ?? 0) !== at.page || seg.system !== at.system) cut += 100;
        if (Number.isFinite(seg.localStart)
          && Math.abs(seg.localStart - at.time) > 0.01) cut += 10;
        const boundary = systemBoundaryBeat(at.page, at.system, spec);
        const expectedEnd = Math.abs(arc.endBeat - boundary) < EPS
          ? spec.beatsPerLine - 1 : splitFlow(seg.endBeat, spec).time;
        if (Number.isFinite(seg.localEnd)
          && Math.abs(seg.localEnd - expectedEnd) > 0.01) cut += 10;
        const inside = notes.filter(n =>
          n.beat >= seg.startBeat - EPS && n.beat <= seg.endBeat + EPS);
        if (inside.length) {
          const ys = inside.map(n => noteY(n.midi, at.system,
            geom.laMidis?.[at.system] ?? score.laMidi ?? 69, spec.systems, 0, geom));
          const lo = Math.min(...ys);
          const hi = Math.max(...ys);
          const y = (Number(seg.yLeft) + Number(seg.yRight)) / 2;
          vertical += y < lo ? lo - y : y > hi ? y - hi : 0;
          judged++;
        } else vertical += 60;
      }
      const expected = buildSegments({ ...arc, segments: [] }, spec).length;
      if (expected !== arc.segments.length) cut += 50 * Math.abs(expected - arc.segments.length);
      return { spec, score: cut * 1000 + (judged ? vertical / judged : vertical / arc.segments.length) };
    };

    const ranked = candidates.map(evaluate)
      .sort((a, b) => a.score - b.score);
    const best = ranked[0];
    const second = ranked[1];
    if (!best) continue;
    if (second && second.spec !== native && best.spec !== native
        && second.score - best.score < 4) {
      arc.flowSpecId = best.spec.id;
      continue;
    }
    if (best.spec !== native) {
      // Conversion des ordonnées de la référence détectée vers la référence
      // native : seul le décalage de ligne rouge est appliqué, l'écart aux
      // notes et les pentes sont préservés.
      for (const seg of arc.segments) {
        const atOld = splitFlow(seg.startBeat, best.spec);
        const atNew = splitFlow(seg.startBeat, native);
        const dy = systemTopY(atNew.system, native, null)
          - systemTopY(atOld.system, best.spec, null);
        seg.page = atNew.page;
        seg.system = atNew.system;
        if (Number.isFinite(seg.yLeft)) seg.yLeft += dy;
        if (Number.isFinite(seg.yRight)) seg.yRight += dy;
        if (Number.isFinite(seg.originY)) seg.originY += dy;
      }
      if (Number.isFinite(arc.yLeft)) {
        const atOld = splitFlow(arc.startBeat, best.spec);
        const atNew = splitFlow(arc.startBeat, native);
        const dy = systemTopY(atNew.system, native, null)
          - systemTopY(atOld.system, best.spec, null);
        arc.yLeft += dy;
        arc.yRight += dy;
        if (Number.isFinite(arc.originY)) arc.originY += dy;
      }
    }
    arc.flowFrame = 'track';
    syncArcSegments(arc, native);
  }
  return score;
}

export function arcSegments(arc, spec = null) {
  if (!arc || !(arc.endBeat > arc.startBeat)) return [];
  const stored = arc.segments;
  if (Array.isArray(stored) && stored.length
    && Math.abs(stored[0].startBeat - arc.startBeat) < EPS
    && Math.abs(stored[stored.length - 1].endBeat - arc.endBeat) < EPS) {
    return stored;
  }
  return syncArcSegments(arc, spec);
}

// Applique une orientation à tous les segments : la géométrie par défaut est
// recalculée système par système, puis stockée dans chaque segment.
export function setArcOrientation(arc, orientation, spec = null) {
  const o = validOrientation(orientation);
  if (!arc || !o) return false;
  const chosen = specFor(spec, arc);
  arc.orientation = o;
  const prior = arcSegments(arc, chosen);
  arc.segments = prior.map(seg => {
    const keepDefault = isDefaultNumberOffset(seg.numberOffset, seg.orientation);
    return {
      ...seg,
      orientation: o,
      ...geometryFor(o, seg.system, seg.endBeat - seg.startBeat, seg.originY, chosen),
      number: seg.first ? arc.division : null,
      continuation: null,
      numberOffset: keepDefault ? defaultNumberOffset(o)
        : seg.numberOffset ? { ...seg.numberOffset } : null
    };
  });
  syncArcSegments(arc, chosen);
  return true;
}

export function createArc(score, spec) {
  const division = validDivision(spec.division) ?? 3;
  const orientation = validOrientation(spec.orientation) ?? 'e';
  const limit = flowLimitFor(score, Math.max(Number(spec.startBeat) || 0,
    Number(spec.endBeat) || 0));
  const arcStart = clampFlowBeat(spec.startBeat, limit);
  const arcEnd = clampFlowBeat(spec.endBeat, limit);
  const trackId = (score.tracks ?? []).some(t => t.id === Number(spec.trackId))
    ? Number(spec.trackId)
    : ((score.tracks ?? []).some(t => t.id === score.activeTrackId)
      ? score.activeTrackId : (score.tracks?.[0]?.id ?? 1));
  const storage = trackArcSpec(score, trackId);
  const freeEnds = Number.isFinite(spec.leftY) && Number.isFinite(spec.rightY)
    ? { yLeft: spec.leftY, yRight: spec.rightY } : null;
  const geometry = freeEnds
    ? endpointArcGeometry(arcStart, arcEnd, orientation,
      spec.parentId ?? null, freeEnds.yLeft, freeEnds.yRight, storage)
    : defaultArcGeometry(arcStart, arcEnd, orientation,
      spec.parentId ?? null, spec.originY, storage);
  const arc = {
    id: nextArcId++,
    trackId,
    flowFrame: 'track',
    startBeat: arcStart,
    endBeat: arcEnd,
    division,
    orientation,
    ...geometry,
    segments: []
  };
  if (!(arc.endBeat > arc.startBeat)) {
    arc.endBeat = Math.min(limit, arc.startBeat + 1 / division);
  }
  syncArcSegments(arc, storage, freeEnds);
  applyDefaultNumberOffset(arc);
  (score.arcs ??= []).push(arc);
  return arc;
}

export function removeArc(score, id) {
  const arcs = score.arcs ?? [];
  const i = arcs.findIndex(a => a.id === id);
  if (i < 0) return false;
  arcs.splice(i, 1);
  // Un arc imbriqué dont le parent disparaît redevient autonome.
  for (const arc of arcs) if (arc.parentId === id) arc.parentId = null;
  return true;
}

export function arcsOverlap(a, b) {
  return a.endBeat > b.startBeat + EPS && b.endBeat > a.startBeat + EPS;
}

function sameTrack(a, b) {
  return (a?.trackId ?? 1) === (b?.trackId ?? 1);
}

// Création refusée si l'arc rencontre un arc non imbriqué DE LA MÊME PISTE.
// Deux pistes peuvent porter des arcs aux mêmes temps sans conflit.
export function arcConflict(score, candidate, ignoreIds = null) {
  return (score.arcs ?? []).some(other =>
    (ignoreIds == null || !ignoreIds.has(other.id))
    && other.id !== candidate.id && sameTrack(other, candidate)
    && arcsOverlap(other, candidate)
    && other.parentId !== candidate.id && candidate.parentId !== other.id);
}

// Changement de division : les notes internes sont re-snappées au point le
// plus proche, et leurs chevrons suivent le même décalage. Aucun re-snap pour
// les notes hors arc. Renvoie le nombre de notes déplacées.
export function setArcDivision(score, id, division, helpers) {
  const arc = (score.arcs ?? []).find(a => a.id === id);
  const n = validDivision(division);
  if (!arc || !n || n === arc.division) return 0;
  const updated = { ...arc, division: n };
  // La nouvelle division est active immédiatement : les chevrons décalés sont
  // snapped sur le nouveau pas, pas sur l'ancien.
  arc.division = n;
  syncArcSegments(arc, arcStorageSpec(score, arc));
  let moved = 0;
  for (const note of score.notes) {
    if (!arcContains(arc, note.beat)) continue;
    const next = snapToArc(updated, note.beat);
    const delta = next - note.beat;
    // Le chevron suit la nouvelle division même si la tête ne bouge pas.
    if (Number.isFinite(note.endBeat)) {
      const end = helpers.snapBeat(note.endBeat + delta);
      if (end > next) note.endBeat = end;
      else delete note.endBeat;
    }
    if (Math.abs(delta) < 1e-6) continue;
    note.beat = next;
    moved++;
  }
  return moved;
}

// Index du point de division le plus proche d'un beat. Les notes déjà posées
// dans un arc sont sur l'un de ces points : on conserve cet INDEX lors d'un
// redimensionnement, plutôt que de chercher le point le plus proche du nouveau
// cadre (qui pourrait faire glisser une note d'un point sur le voisin).
function divisionIndexAt(arc, beat) {
  const points = arcDivisionPoints(arc);
  let best = 0;
  let distance = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d = Math.abs(points[i] - beat);
    if (d < distance) { distance = d; best = i; }
  }
  return best;
}

// Redimensionnement horizontal d'un arc : les bornes snappent comme à la
// création, les notes déjà présentes gardent leur index de division et leurs
// chevrons suivent le même décalage. `helpers.originalBeats/Ends` figent l'état
// du début de geste, pour éviter toute dérive au fil des pointermove.
export function resizeArc(score, id, startBeat, endBeat, helpers = {}) {
  const arc = (score.arcs ?? []).find(a => a.id === id);
  if (!arc || !(endBeat > startBeat)) return { ok: false, moved: 0 };
  if (Math.abs(arc.startBeat - startBeat) < EPS
    && Math.abs(arc.endBeat - endBeat) < EPS) return { ok: true, moved: 0 };

  // Imbrication et conflits sont locaux à une piste : des arcs de pistes
  // différentes peuvent partager les mêmes temps sans se bloquer.
  const others = (score.arcs ?? []).filter(a => a.id !== id && sameTrack(a, arc));
  const containers = others
    .filter(a => arcContains(a, startBeat) && arcContains(a, endBeat))
    .sort((a, b) => (a.endBeat - a.startBeat) - (b.endBeat - b.startBeat));
  const parentId = containers[0]?.id ?? null;
  const candidate = { ...arc, startBeat, endBeat, parentId };

  // Aucun arc enfant ne doit sortir du nouveau cadre, et aucun arc tiers ne
  // doit être recoupé : le geste est alors refusé en bloc.
  const children = others.filter(a => a.parentId === id);
  if (children.some(ch =>
    !arcContains(candidate, ch.startBeat) || !arcContains(candidate, ch.endBeat))) {
    return { ok: false, moved: 0 };
  }
  if (arcConflict(score, candidate, new Set([id]))) return { ok: false, moved: 0 };

  const noteIds = helpers.noteIds
    ?? score.notes.filter(n => arcContains(arc, n.beat)).map(n => n.id);
  // L'index d'une note est calculé une fois pour toutes depuis l'arc AU DÉBUT
  // du geste. Le recalculer à chaque pointermove depuis l'arc déjà étiré le
  // ferait dériver d'un point sur le voisin (voire fusionner deux notes).
  const reference = helpers.originalArc
    ? { ...arc, ...helpers.originalArc }
    : arc;
  const newPoints = arcDivisionPoints(candidate);
  const targets = [];
  let moved = 0;
  for (const noteId of noteIds) {
    const note = score.notes.find(n => n.id === noteId);
    if (!note) continue;
    const original = helpers.originalBeats?.get(note.id) ?? note.beat;
    const index = divisionIndexAt(reference, original);
    const next = newPoints[Math.min(index, newPoints.length - 1)];
    const delta = next - original;
    targets.push({
      note, next, delta,
      originalEnd: helpers.originalEnds?.get(note.id) ?? note.endBeat
    });
    if (Math.abs(delta) >= 1e-6) moved++;
  }

  // L'arc est modifié AVANT le snap des chevrons : comme pour un changement
  // de division, ils suivent la division nouvellement active.
  const prior = (arc.segments ?? []).map(s => ({ ...s }));
  arc.startBeat = startBeat;
  arc.endBeat = endBeat;
  arc.parentId = parentId;
  arc.segments = prior;
  syncArcSegments(arc, arcStorageSpec(score, arc));
  for (const t of targets) {
    let end = null;
    if (Number.isFinite(t.originalEnd)) {
      const snapped = helpers.snapBeat
        ? helpers.snapBeat(t.originalEnd + t.delta) : t.originalEnd + t.delta;
      if (snapped > t.next) end = snapped;
    }
    t.note.beat = t.next;
    if (end != null) t.note.endBeat = end;
    else delete t.note.endBeat;
  }
  return { ok: true, moved };
}

// Import tolérant : les champs de géométrie manquants sont reconstruits.
export function parseArcs(data, spec = null) {
  if (!Array.isArray(data)) return [];
  return data.filter(a => Number.isFinite(a.startBeat) && Number.isFinite(a.endBeat))
    .map(a => {
      const division = validDivision(a.division) ?? 3;
      const orientation = validOrientation(a.orientation) ?? 'e';
      // La piste fait partie de l'arc au même titre que son tempo ou sa
      // division : sans cette recopie, undo/redo et l'import JSON ramenaient
      // tous les arcs sur la piste 1 (le `?? 1` des consommateurs).
      const rawTrack = Number(a.trackId);
      const trackId = Number.isFinite(rawTrack) ? Math.max(1, Math.round(rawTrack)) : 1;
      const provenance = {
        flowFrame: a.flowFrame,
        flowSpecId: a.flowSpecId,
        trackId
      };
      const storage = specFor(spec, provenance);
      const limit = flowLimit(Math.max(Number(a.startBeat) || 0, Number(a.endBeat) || 0),
        storage);
      const arc = {
        id: Number.isFinite(a.id) ? a.id : nextArcId++,
        trackId,
        startBeat: clampFlowBeat(a.startBeat, limit),
        endBeat: clampFlowBeat(a.endBeat, limit),
        division,
        orientation,
        ...(a.flowFrame ? { flowFrame: a.flowFrame } : {}),
        ...(a.flowSpecId ? { flowSpecId: a.flowSpecId } : {}),
        ...defaultArcGeometry(a.startBeat, a.endBeat, orientation,
          a.parentId ?? null, a.originY, storage),
        segments: []
      };
      if (Array.isArray(a.segments)) {
        arc.segments = a.segments.filter(s =>
          Number.isFinite(s.startBeat) && Number.isFinite(s.endBeat)
          && Number.isFinite(s.system))
          .map(s => ({
            ...s,
            numberOffset: s.numberOffset ? { ...s.numberOffset } : null
          }));
      }
      syncArcSegments(arc, storage);
      nextArcId = Math.max(nextArcId, arc.id + 1);
      return arc;
    })
    .filter(a => a.endBeat > a.startBeat)
    .sort((a, b) => a.startBeat - b.startBeat);
}

export function cloneArcs(arcs) {
  return (arcs ?? []).map(a => ({
    ...a,
    segments: (a.segments ?? []).map(seg => ({
      ...seg,
      numberOffset: seg.numberOffset ? { ...seg.numberOffset } : null
    }))
  }));
}
