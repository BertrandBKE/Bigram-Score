// Constantes et conversions du système Bigram.
// Les unités sont celles des SVG de référence (REF PAGE vide.svg) :
// une octave = 33,675 unités, un temps = 22,4505 unités.

export const NOTE_NAMES = ['Di', 'Na', 'Ré', 'Ko', 'Mi', 'Fa', 'Ye', 'So', 'Pi', 'La', 'We', 'To'];

export const VIEW = Object.freeze({ width: 841.891, height: 595.28 });

// Frontières rouges des 5 systèmes de 3 octaves. Ce sont des lignes de Ko :
// avec La = MIDI 69, la borne haute est Ko5 (MIDI 87), la basse Ko2 (MIDI 51).
// La ligne rouge interne à 84,158 n'est pas une frontière de système.
export const SYSTEM_RED_YS = Object.freeze([
  50.482, 151.509, 252.536, 353.562, 454.590, 555.617
]);

// Frontière basse supplémentaire, utilisée seulement par la vue couplée à
// 6 systèmes. Elle est en coordonnées de flux (avant mise à l'échelle) : les
// bandes gardent exactement la même hauteur et le même rapport x/y.
export const COUPLED_SYSTEM_RED_YS = Object.freeze([
  ...SYSTEM_RED_YS, 656.643
]);

export const GRID = Object.freeze({
  x0: 67.372,          // première colonne fine
  beat: 22.4505,       // 1 temps
  beats: 33,           // 33 colonnes (x = 67.372 … 785.778)
  redY0: 50.482,       // première ligne rouge (= Ko5, MIDI 87)
  systemHeight: 101.026, // écart entre deux lignes rouges = 3 octaves
  systems: 5,
  octavesPerSystem: 3,
  hitRadius: 4.2
});

// Bandes blanches translucides du calque BLANC de "REF PAGE vide.svg".
export const BLANC = Object.freeze({
  centerX: 427.9824,
  width: 89.802 * 8.0781,   // 725,4295
  height: 101.026 * 0.3227, // 32,6011
  opacity: 0.75,
  centers: Object.freeze([50.4912, 151.5186, 252.5459, 353.5732, 454.6006, 555.6279])
});

// Une bande blanche de plus pour le 6e système couplé.
export const BLANC_COUPLED = Object.freeze({
  ...BLANC,
  centers: Object.freeze([...BLANC.centers, 656.6553])
});

// Lignes rouges correspondant au nombre de systèmes demandé.
export function systemRedYs(systems = GRID.systems, spec = null, geom = null) {
  // Une géométrie calculée (piano plus haut) a toujours priorité sur les
  // lignes de référence : elle porte les frontières réellement empilées.
  if (Array.isArray(geom?.redYs) && geom.redYs.length > systems) {
    return geom.redYs.slice(0, systems + 1);
  }
  // La vue couplée paysage ajoute une 6e ligne rouge : c'est la même grille,
  // pas un autre layout de page.
  if (spec?.id === 'landscape' && systems === COUPLED_SYSTEMS) {
    return COUPLED_SYSTEM_RED_YS;
  }
  if (spec?.redYs) return spec.redYs.slice(0, Math.max(1, Math.min(spec.redYs.length, systems + 1)));
  if (systems === COUPLED_SYSTEMS) return COUPLED_SYSTEM_RED_YS;
  if (systems > COUPLED_SYSTEMS) {
    return PORTRAIT_SYSTEM_RED_YS.slice(0, Math.max(1,
      Math.min(PORTRAIT_SYSTEM_RED_YS.length, systems + 1)));
  }
  return SYSTEM_RED_YS;
}

export function blancFor(systems = GRID.systems, spec = null, geom = null) {
  if (Array.isArray(geom?.redYs) && geom.redYs.length > systems) {
    const centers = geom.redYs.slice(0, systems + 1).map(y => y + 0.0092);
    const view = spec?.view ?? geom?.spec?.view;
    const portrait = spec?.id === 'portrait' || spec?.id === 'piano-portrait'
      || view?.width === PORTRAIT_VIEW.width;
    // Les centres suivent la géométrie réelle, mais la largeur vient du format
    // de page : sinon le portrait garderait les 33 colonnes du paysage.
    const base = spec?.blanc ?? geom?.spec?.blanc
      ?? (portrait ? PORTRAIT_BLANC : BLANC);
    return { ...base, centers };
  }
  if (spec?.id === 'landscape' && systems === COUPLED_SYSTEMS) return BLANC_COUPLED;
  if (spec?.blanc) return spec.blanc;
  if (systems === COUPLED_SYSTEMS) return BLANC_COUPLED;
  if (systems > COUPLED_SYSTEMS) return PORTRAIT_BLANC;
  return BLANC;
}

// Ordonnée réelle de la ligne rouge d'un système (index 0-based). Utilise les
// frontières calculées quand elles existent (lignes de hauteurs mixtes, ex.
// piano 4 octaves + guitare 3), sinon retombe sur les lignes de référence.
export function systemTopY(system, spec = null, geom = null) {
  const idx = Math.max(0, Math.floor(Number(system) || 0));
  const ys = systemRedYs(Math.max(idx + 1, GRID.systems), spec, geom);
  return ys[Math.min(idx, ys.length - 1)] ?? (GRID.redY0 + idx * GRID.systemHeight);
}

// Décalage vertical réel entre deux systèmes (possiblement dans deux géométries
// différentes : flux source → vue couplée cible). C'est la seule source de vérité
// pour translater un arc sans le déformer.
export function systemShiftY(fromSystem, toSystem, fromSpec = null, toSpec = null, toGeom = null) {
  return systemTopY(toSystem, toSpec, toGeom) - systemTopY(fromSystem, fromSpec, null);
}

export const OCTAVE = GRID.systemHeight / GRID.octavesPerSystem;
export const STEP = OCTAVE / 12;
export const LAST_LINE = GRID.systems * GRID.octavesPerSystem - 1; // 14

// Le système de référence porte 3 octaves et 3 lignes de La (plus la queue
// grave). Seul le piano en porte 4 : la 4e ligne de La devient interne et le
// registre descend d'un octave de plus. Les deux systèmes gardent le MÊME pas
// vertical : c'est le piano qui occupe plus de place, jamais le contraire.
export const PIANO_OCTAVES = 4;
export const PIANO_SYSTEMS = 4;
export const PIANO_SYSTEM_HEIGHT = PIANO_OCTAVES * OCTAVE; // 134,7
export const REGISTER_PIANO = Object.freeze({ minOffset: -30, maxOffset: 18 });

export function octavesForTrack(track) {
  return Number(track?.octaves) === PIANO_OCTAVES ? PIANO_OCTAVES : GRID.octavesPerSystem;
}

export function registerForTrack(track) {
  return octavesForTrack(track) === PIANO_OCTAVES ? REGISTER_PIANO : REGISTER;
}

export function laForTrack(track, fallback = 69) {
  return Number.isFinite(Number(track?.laMidi)) ? Math.round(Number(track.laMidi)) : fallback;
}

// Le temps est ABSOLU : un flux de 5 × 32 = 160 temps jouables (paysage).
// La 33e colonne reste un repère visuel (barre de fin de ligne) mais ne porte
// jamais de beat stocké : elle est l'alias du temps 0 du système suivant.
export const MAX_SUBDIVISION = 8;
export const PLAYABLE_BEATS = GRID.beats - 1;                     // 32 temps jouables par ligne
export const FLOW_BEATS = GRID.systems * PLAYABLE_BEATS;          // 160
export const MAX_NOTE_BEAT = FLOW_BEATS - 1 / MAX_SUBDIVISION;    // 159.875 (dernière subdivision jouable page 1)
export const PAGE_BEATS = FLOW_BEATS;                             // 160 beats/page

// Compatibilité : les beats stockés sont déjà des temps musicaux réels.
export const REMOVED_BEATS_PER_LINE = 0;
export function playBeatFor(beat = 0, beatsPerLine = GRID.beats) {
  const b = Math.max(0, Number(beat) || 0);
  if (typeof beatsPerLine === 'object' && beatsPerLine) {
    return clampFlowBeat(b, flowCap(beatsPerLine));
  }
  // Ancien appel (beatsPerLine numérique) : identité dans le nouveau modèle.
  return b;
}
export function scoreBeatAtPlay(playBeat = 0, beatsPerLine = GRID.beats) {
  const p = Math.max(0, Number(playBeat) || 0);
  if (typeof beatsPerLine === 'object' && beatsPerLine) {
    return clampFlowBeat(p, flowCap(beatsPerLine));
  }
  return p;
}

// Flux multi-pages : une page est une suite de systèmes, chacun comptant
// `playablePerLine` temps réels. Le beat reste ABSOLU et global ; la page se
// déduit du beat, sans champ supplémentaire dans le schéma v10.
export const PAGE_STEP = VIEW.height;                              // 595,28 unités/page
export const MAX_FLOW_PAGES = 30;                                  // garde-fou : 30 pages par format
export const FLOW_CAP = PAGE_BEATS * MAX_FLOW_PAGES - 1;           // 4799 (paysage)
// Plafond absolu tous formats (portrait = le plus grand : 8×24×30−1 = 5759).
export const FLOW_HARD_CAP = 8 * 24 * MAX_FLOW_PAGES - 1;
export function flowCap(spec = LAYOUTS.landscape) {
  const perPage = spec.pageBeats ?? ((spec.systems ?? 1) * (spec.playablePerLine ?? Math.max(1, (spec.beatsPerLine ?? 2) - 1)));
  return perPage * MAX_FLOW_PAGES - 1;
}

// Vue couplée (Score/Groupe) : les lignes des instruments sont appariées
// deux par deux. Avec deux pistes, une page porte 3 tranches de 33 temps,
// soit 6 systèmes et 99 beats. La vue Partie garde le flux historique.
export const COUPLED_SYSTEMS = 6;
export const COUPLED_MAX_TRACKS = COUPLED_SYSTEMS;

// Mise à l'échelle UNIFORME de la vue couplée : le même facteur en x et en y,
// pour ne jamais modifier le rapport largeur d'un temps / pas vertical du
// bigramme. La 1re ligne rouge reste ancrée ; la largeur réduite est centrée
// horizontalement dans la page, sans laisser un vide à droite.
const coupledScale = GRID.systems / COUPLED_SYSTEMS; // 5/6
const coupledXEnd = GRID.x0 + (GRID.beats - 1) * GRID.beat;
export const COUPLED_VIEW = Object.freeze({
  scale: coupledScale,
  tx: (VIEW.width - coupledScale * (coupledXEnd - GRID.x0)) / 2
    - coupledScale * GRID.x0,
  ty: GRID.redY0 * (1 - coupledScale)
});

// Page verticale (portrait) : 24 temps jouables + 1 barre = 25 colonnes, et
// 8 systèmes. Les unités horizontales restent celles du bigramme ; seul le
// nombre de colonnes change. La page est plus haute, donc on réduit très peu
// tout le dessin d'un facteur uniforme, sans toucher au rapport x/y.
export const PORTRAIT_VIEW = Object.freeze({ width: 595.28, height: 841.891 });
export const PORTRAIT_BEATS = 25;
export const PORTRAIT_PLAYABLE_BEATS = PORTRAIT_BEATS - 1; // 24
export const PORTRAIT_SYSTEMS = 8;
export const PORTRAIT_SYSTEM_RED_YS = Object.freeze(
  Array.from({ length: PORTRAIT_SYSTEMS + 1 }, (_, i) => GRID.redY0 + i * GRID.systemHeight));
// La bande BLANC est dessinée en coordonnées de grille, avant le transform
// portrait. Elle doit donc suivre les 25 colonnes de la page, pas les 33 de la
// référence paysage, tout en gardant les mêmes marges latérales que l'original.
const landscapeGridRight = GRID.x0 + (GRID.beats - 1) * GRID.beat;
const portraitGridRight = GRID.x0 + (PORTRAIT_BEATS - 1) * GRID.beat;
const blancLeft = BLANC.centerX - BLANC.width / 2;
const blancRightOverhang = BLANC.centerX + BLANC.width / 2 - landscapeGridRight;
const portraitBlancRight = portraitGridRight + blancRightOverhang;
export const PORTRAIT_BLANC = Object.freeze({
  ...BLANC,
  centerX: (blancLeft + portraitBlancRight) / 2,
  width: portraitBlancRight - blancLeft,
  centers: Object.freeze(PORTRAIT_SYSTEM_RED_YS.map(y => y + 0.0092))
});
// Marge basse d'impression : la dernière ligne rouge ne doit jamais toucher
// le bord de la page. 12 mm = 34,0157 pt.
export const PORTRAIT_BOTTOM_MARGIN_MM = 12;
export const PORTRAIT_BOTTOM_MARGIN = PORTRAIT_BOTTOM_MARGIN_MM * 72 / 25.4;
const portraitScale = (PORTRAIT_VIEW.height - GRID.redY0 - PORTRAIT_BOTTOM_MARGIN)
  / (PORTRAIT_SYSTEMS * GRID.systemHeight);
const portraitXEnd = GRID.x0 + (PORTRAIT_BEATS - 1) * GRID.beat;
export const PORTRAIT_VIEW_TRANSFORM = Object.freeze({
  scale: portraitScale,
  tx: (PORTRAIT_VIEW.width - portraitScale * (portraitXEnd - GRID.x0)) / 2
    - portraitScale * GRID.x0,
  ty: GRID.redY0 * (1 - portraitScale)
});

// Une seule description de page partagée par le renderer, l'éditeur, le zoom,
// la table et la lecture. `transform: null` signifie aucune mise à l'échelle.
export const LAYOUTS = Object.freeze({
  landscape: Object.freeze({
    id: 'landscape', view: VIEW, beatsPerLine: GRID.beats,
    playablePerLine: PLAYABLE_BEATS, systems: GRID.systems,
    redYs: SYSTEM_RED_YS, blanc: BLANC, transform: null,
    pageBeats: GRID.systems * PLAYABLE_BEATS, pageHeight: VIEW.height
  }),
  portrait: Object.freeze({
    id: 'portrait', view: PORTRAIT_VIEW, beatsPerLine: PORTRAIT_BEATS,
    playablePerLine: PORTRAIT_PLAYABLE_BEATS, systems: PORTRAIT_SYSTEMS,
    redYs: PORTRAIT_SYSTEM_RED_YS, blanc: PORTRAIT_BLANC,
    transform: PORTRAIT_VIEW_TRANSFORM,
    pageBeats: PORTRAIT_SYSTEMS * PORTRAIT_PLAYABLE_BEATS, pageHeight: PORTRAIT_VIEW.height
  })
});

export function layoutSpec(id = 'landscape') {
  return LAYOUTS[id] ?? LAYOUTS.landscape;
}

// Spécification de flux d'UNE piste, indépendante du nombre de pistes, de leur
// visibilité et du mode de vue. C'est la référence native où sont stockés les
// segments d'arc et où s'ancrent les SOE : ajouter ou masquer une autre piste
// ne peut plus changer la géométrie de cette piste.
export function trackFlowSpec(track, layoutId = 'landscape') {
  const base = layoutSpec(layoutId);
  if (octavesForTrack(track) === PIANO_OCTAVES) {
    if (base.id === 'portrait') return PIANO_PORTRAIT_SPEC;
    if (base.id === 'landscape') return PIANO_SPEC;
  }
  return base;
}

// Géométrie de flux d'une piste seule (utile pour recalculer ou poser ses arcs
// sans jamais dépendre des autres pistes ni de la vue couplée).
export function trackFlowGeometry(track, layoutId = 'landscape', fallbackLa = 69) {
  const spec = trackFlowSpec(track, layoutId);
  const octaves = octavesForTrack(track);
  const la = laForTrack(track, fallbackLa);
  const register = octaves === PIANO_OCTAVES ? REGISTER_PIANO : REGISTER;
  // Même empilement exact que layoutInfo() : les lignes rouges mesurées dans
  // le SVG d'origine sont arrondies au millième, alors que la géométrie de flux
  // cumule des octaves entières sans dérive.
  const redYs = [GRID.redY0];
  for (let s = 0; s < spec.systems; s++) {
    redYs.push(redYs[s] + octaves * OCTAVE);
  }
  return {
    layoutId: spec.id, spec, view: spec.view, pageHeight: spec.pageHeight,
    beatsPerLine: spec.beatsPerLine, playablePerLine: spec.playablePerLine,
    redYs, octaves: Array(spec.systems).fill(octaves),
    laMidis: Array(spec.systems).fill(la),
    registers: Array(spec.systems).fill(register),
    transform: spec.transform, layout: 'flow', systems: spec.systems,
    tracksPerPage: 1, rowsPerPage: spec.systems, beatsPerPage: spec.pageBeats
  };
}

// Propriétaire d'une portée d'octave (SOE). Les scores antérieurs à l'ancrage
// par piste n'ont pas toujours de trackId : ils appartiennent à la piste 1.
export function spanOwner(span, fallback = 1) {
  const id = Number(span?.trackId);
  return Number.isFinite(id) && id >= 1 ? Math.round(id) : Number(fallback) || 1;
}

// Spécification de flux d'un score, indépendante de la vue (pistes visibles ou
// mode couplé). Conservée pour les scores et appels historiques : une piste
// seule à 4 octaves change le nombre de systèmes et donc la page d'un beat.
export function scoreFlowSpec(score) {
  const tracks = Array.isArray(score?.tracks) ? score.tracks : [];
  if (tracks.length === 1) return trackFlowSpec(tracks[0], score?.layout ?? 'landscape');
  return layoutSpec(score?.layout ?? 'landscape');
}

// Un piano seul garde 33 colonnes mais empile 4 systèmes de 4 octaves au lieu
// de 5 systèmes de 3. 4 × 134,701 = 538,805 unités tiennent dans un A4 paysage
// avec la même première ligne rouge : aucun facteur d'échelle n'est appliqué,
// donc le rapport 1 temps / 1 octave reste exactement celui de la référence.
const PIANO_RED_YS = Object.freeze(
  Array.from({ length: PIANO_SYSTEMS + 1 }, (_, i) => GRID.redY0 + i * PIANO_SYSTEM_HEIGHT));
export const PIANO_SPEC = Object.freeze({
  ...LAYOUTS.landscape,
  id: 'piano', systems: PIANO_SYSTEMS, redYs: PIANO_RED_YS,
  blanc: Object.freeze({ ...BLANC, centers: PIANO_RED_YS.map(y => y + 0.0092) }),
  pageBeats: PIANO_SYSTEMS * PLAYABLE_BEATS
});

// En portrait, le piano garde 25 colonnes mais empile 6 systèmes de 4 octaves
// au lieu de 8 systèmes de 3 : même hauteur de portée, même facteur uniforme,
// donc aucune compression supplémentaire.
export const PIANO_PORTRAIT_SYSTEMS = Math.floor(
  PORTRAIT_SYSTEMS * GRID.octavesPerSystem / PIANO_OCTAVES); // 6
const PIANO_PORTRAIT_RED_YS = Object.freeze(
  Array.from({ length: PIANO_PORTRAIT_SYSTEMS + 1 }, (_, i) =>
    GRID.redY0 + i * PIANO_SYSTEM_HEIGHT));
export const PIANO_PORTRAIT_SPEC = Object.freeze({
  ...LAYOUTS.portrait,
  id: 'piano-portrait', systems: PIANO_PORTRAIT_SYSTEMS,
  redYs: PIANO_PORTRAIT_RED_YS,
  blanc: Object.freeze({ ...PORTRAIT_BLANC,
    centers: PIANO_PORTRAIT_RED_YS.map(y => y + 0.0092) }),
  pageBeats: PIANO_PORTRAIT_SYSTEMS * PORTRAIT_PLAYABLE_BEATS
});

const isPianoSpec = spec => spec === PIANO_SPEC || spec === PIANO_PORTRAIT_SPEC;

const POSITION_EPS = 1e-6;

// Un système couvre 3 octaves entre ses deux lignes rouges : de Ko grave
// (laMidi − 18) à Ko aigu (laMidi + 18), soit 36 demi-tons.
export const SYSTEM_LA_OFFSET = 1; // offset 1 = ligne de La = laMidi
export const ROW_OFFSETS = GRID.octavesPerSystem + 1; // 0..3 (queue grave)
export const REGISTER = Object.freeze({ minOffset: -18, maxOffset: 18 });

// Portées de changement d'octave ÉCRITE (SOE). La flèche vers le bas déplace la
// ligne rouge d'un octave vers le bas sur la portée ; cette ligne garde la même
// fréquence que la rouge du système. Le registre lisible change, pas le MIDI :
// la lecture n'applique aucun décalage. La flèche vers le haut fait l'inverse.
export const OCTAVE_SHIFTS = Object.freeze({ down: 12, up: -12 });

// Trait d'aide du curseur sur les lignes noires invisibles (To/Na/Fa/So).
// half/gap sont en unités de partition (non zoomées à l'écran). Le trait est
// dessiné en deux bras de part et d'autre du pointeur pour ne pas le masquer.
export const CURSOR_LINE = Object.freeze({ half: 14, gap: 4 });

export function octaveShiftOf(direction) {
  return OCTAVE_SHIFTS[direction] ?? 0;
}

// Décalage actif à un beat absolu, sur la piste concernée. Les portées sont des
// intervalles fermés et n'agissent jamais sur une autre piste que la leur.
export function octaveShiftAt(spans, beat, trackId = null) {
  const owner = trackId == null ? null : Number(trackId);
  for (const span of spans ?? []) {
    if (owner != null && spanOwner(span) !== owner) continue;
    if (beat >= span.startBeat - POSITION_EPS
        && beat <= span.endBeat + POSITION_EPS) {
      return octaveShiftOf(span.direction);
    }
  }
  return 0;
}

// Définition de mesure du SVG de référence (groupe MEDIDA de REF PAGE vide.svg).
// Le grand chiffre = nombre de temps par mesure ; le petit = subdivisions d'un temps.
export const MEASURE = Object.freeze({
  x: 64.5654,
  y: 44.8701,
  smallDx: 7.0,
  tempoDx: 21.367, // smallDx + ~2 espaces après le petit chiffre (compense smallDx réduit)
  bigFont: 14,
  smallFont: 10,
  defaultBeats: 4,
  defaultSubdivision: 2,
  maxBeats: 16,
  maxSubdivision: 8
});

export function rankOf(midi, laMidi = 69) {
  return ((midi - laMidi) % 12 + 12) % 12;
}

// Offset interne de la ligne de La la plus proche : 0 = aigu, 1 = La,
// 2 = grave, 3 = queue grave sous la dernière ligne de La (jusqu'à Ko).
export function lineInSystem(midi, laMidi = 69, octaves = GRID.octavesPerSystem) {
  const shift = Math.floor((midi - laMidi) / 12);
  const rows = Math.max(1, Math.round(Number(octaves) || GRID.octavesPerSystem)) + 1;
  return Math.max(0, Math.min(rows - 1, SYSTEM_LA_OFFSET - shift));
}

// Ligne absolue (0..15) d'une hauteur dans un système donné.
export function lineIndexOf(midi, system = 0, laMidi = 69,
                            systems = GRID.systems, geom = null) {
  const s = Math.max(0, Math.min(systems - 1, system));
  const lines = Array.isArray(geom?.octaves)
    ? geom.octaves.slice(0, s).reduce((a, b) => a + b, 0)
    : s * GRID.octavesPerSystem;
  return lines + lineInSystem(midi, laMidi, geom?.octaves?.[s] ?? GRID.octavesPerSystem);
}

export function systemOf(lineIndex) {
  return Math.floor(lineIndex / GRID.octavesPerSystem);
}

// Bornes rouges du système, utilisées par l'indicateur de lecture.
export function systemBounds(systemIndex, systems = GRID.systems, spec = null, geom = null) {
  // La vue couplée paysage garde sa 6e ligne même si la page paysage simple
  // n'en porte que 5.
  const max = spec?.id === 'landscape'
    ? Math.max(spec.systems, COUPLED_SYSTEMS)
    : (spec?.systems ?? PORTRAIT_SYSTEMS);
  const count = Math.max(1, Math.min(max, Math.floor(Number(systems) || GRID.systems)));
  const i = Math.max(0, Math.min(count - 1, systemIndex));
  const ys = systemRedYs(count, spec, geom);
  return { top: ys[i], bottom: ys[i + 1] };
}

export function clampMidi(midi, laMidi = 69, shift = 0,
                          register = REGISTER) {
  const la = laMidi + shift;
  return Math.max(la + register.minOffset,
    Math.min(la + register.maxOffset, Math.round(midi)));
}

export function laY(lineIndex) {
  return GRID.redY0 + OCTAVE / 2 + lineIndex * OCTAVE;
}

export function koY(lineIndex) {
  return GRID.redY0 + lineIndex * OCTAVE;
}

// Bornes réelles des centres de notes du système : les deux lignes rouges.
export function systemNoteBounds(systemIndex, laMidi = 69,
                                 systems = GRID.systems, shift = 0,
                                 geom = null) {
  const la = laMidi + shift;
  const s = Math.max(0, Math.min(systems - 1, systemIndex));
  const register = geom?.registers?.[s] ?? REGISTER;
  return {
    top: noteY(la + register.maxOffset, s, la, systems, 0, geom),
    bottom: noteY(la + register.minOffset, s, la, systems, 0, geom)
  };
}

export function noteY(midi, system = 0, laMidi = 69,
                      systems = GRID.systems, shift = 0, geom = null) {
  const la = laMidi + shift;
  const s = Math.max(0, Math.min(systems - 1, system));
  const offset = lineInSystem(midi, la, geom?.octaves?.[s] ?? GRID.octavesPerSystem);
  const base = la + (SYSTEM_LA_OFFSET - offset) * 12;
  const red = geom?.redYs?.[s] ?? GRID.redY0 + s * GRID.systemHeight;
  return red + (offset + 0.5) * OCTAVE - (midi - base) * STEP;
}

export function noteX(time) {
  return GRID.x0 + time * GRID.beat;
}

export function timeAt(x) {
  return (x - GRID.x0) / GRID.beat;
}

// projecteur beat absolu ↔ (système, colonne locale)
export function clampBeat(beat, spec = LAYOUTS.landscape) {
  const max = (spec.pageBeats ?? FLOW_BEATS) - 1 / MAX_SUBDIVISION;
  return Math.max(0, Math.min(max, Number(beat) || 0));
}

// Snap : le petit chiffre de la mesure donne la subdivision du temps.
// Avec 2, le pas est 1/2 temps. Il n'existe aucun pas plus fin : les cas qui
// divergent de cette définition relèvent des symboles du bigramme.
export function quantizeBeat(beat, subdivision = MEASURE.defaultSubdivision) {
  const sub = Math.max(1, Math.min(MEASURE.maxSubdivision, Number(subdivision) || 1));
  return clampBeat(Math.round((Number(beat) || 0) * sub) / sub);
}

// La barre de fin de ligne est un repère visuel, jamais une position de note.
// La dernière colonne jouable est donc celle juste avant elle, à la subdivision.
export function lastPlayableTime(subdivision = MEASURE.defaultSubdivision,
                                  spec = LAYOUTS.landscape) {
  const sub = Math.max(1, Math.min(MEASURE.maxSubdivision, Number(subdivision) || 1));
  return Math.max(0, spec.playablePerLine - 1 / sub);
}

// Ramène un beat calculé hors grille (sur la barre ou au-delà) soit à la
// ligne suivante quand on avance, soit à la dernière position jouable quand
// on recule. Le dernier système n'a pas de ligne suivante.
export function resolveBeat(beat, origin = beat,
                            subdivision = MEASURE.defaultSubdivision,
                            limit = MAX_NOTE_BEAT, spec = LAYOUTS.landscape) {
  // `limit` est une borne de flux en beats musicaux (32 temps/ligne en paysage).
  // Le beat est déjà un temps jouable : aucune colonne de barre n'est insérée.
  const cap = Math.max(0, Math.min(flowCap(spec), Number(limit)));
  const b = clampFlowBeat(beat, Math.max(cap, spec.pageBeats - 1));
  const from = Number(origin);
  const at = splitFlow(b, spec);
  const last = flowBeat(at.page, at.system, lastPlayableTime(subdivision, spec), spec);
  if (at.time <= lastPlayableTime(subdivision, spec) + POSITION_EPS) return b;
  if (b >= cap || (Number.isFinite(from) && from > b)) return Math.min(cap, last);
  return Math.min(cap, systemBoundaryBeat(at.page, at.system, spec));
}

// Comptage musical continu : chaque ligne apporte 32 temps jouables, la
// colonne 32 étant un simple repère visuel (jamais un temps). Le retour à la
// ligne ne remet donc pas la mesure à zéro.
export function musicalCount(beat, spec = LAYOUTS.landscape) {
  // Les beats stockés sont déjà des temps musicaux jouables (la colonne de
  // barre n'en consomme aucun). Le comptage continu est donc identique.
  const { page, system, time } = splitFlow(beat, spec);
  const t = Math.max(0, Math.min(time, spec.playablePerLine - POSITION_EPS));
  return page * spec.systems * spec.playablePerLine + system * spec.playablePerLine + t;
}

// Colonnes LOCALES (0…32) où placer une barre dans le système demandé. Une
// barre tombe quand le compte musical continu est un multiple du grand
// chiffre ; les colonnes diffèrent donc d'une ligne à l'autre si 32 n'est pas
// divisible par ce chiffre (3/2, par exemple). La colonne 32 est une barre
// visuelle qui représente le début du système suivant (alias).
export function barBeats(beatsPerMeasure = MEASURE.defaultBeats, system = 0,
                         spec = LAYOUTS.landscape) {
  const n = Math.max(1, Math.round(Number(beatsPerMeasure) || MEASURE.defaultBeats));
  const s = Math.max(0, Math.min(spec.systems - 1, Math.round(Number(system) || 0)));
  const base = s * spec.playablePerLine;
  const out = [];
  for (let time = 0; time <= spec.playablePerLine; time++) {
    if ((base + time) % n === 0) out.push(Math.min(time, spec.beatsPerLine - 1));
  }
  return [...new Set(out)];
}

// Affichage 1-based : les index internes restent 0-based (beat = système × 33
// + temps). Le temps affiché est interne + 1 ; la mesure et la subdivision
// sont comptées à partir de 1, la mesure sur le flux continu.
export function displayTime(time) {
  return Number(((Number(time) || 0) + 1).toFixed(4));
}

export function measureNumber(beat, beatsPerMeasure = MEASURE.defaultBeats,
                              spec = LAYOUTS.landscape) {
  const n = Math.max(1, Math.round(Number(beatsPerMeasure) || MEASURE.defaultBeats));
  return Math.floor(musicalCount(beat, spec) / n) + 1;
}

export function subdivisionNumber(time, subdivision = MEASURE.defaultSubdivision) {
  const sub = Math.max(1, Math.min(MEASURE.maxSubdivision, Number(subdivision) || 1));
  const t = Math.max(0, Number(time) || 0);
  const frac = t - Math.floor(t);
  return Math.min(sub, Math.max(1, Math.round(frac * sub) + 1));
}

// Positions des tirets de subdivision entre deux colonnes.
export function subdivisionTimes(subdivision = MEASURE.defaultSubdivision,
                                  spec = LAYOUTS.landscape) {
  const sub = Math.max(1, Math.min(MEASURE.maxSubdivision, Number(subdivision) || 1));
  const out = [];
  for (let k = 0; k < spec.beatsPerLine - 1; k++) {
    for (let i = 1; i < sub; i++) out.push(k + i / sub);
  }
  return out;
}

// --- Flux multi-pages ----------------------------------------------------
// `splitBeat` reste la projection d'une SEULE page (0…164) pour les appels
// historiques ; `splitFlow` est la projection globale utilisée dès qu'une
// page peut être franchie. Les deux coïncident sur la page 1.

export function clampFlowBeat(beat, limit = FLOW_HARD_CAP) {
  const cap = Math.max(0, Math.min(FLOW_HARD_CAP, Number(limit)));
  return Math.max(0, Math.min(cap, Number(beat) || 0));
}

export function pageOfBeat(beat, spec = LAYOUTS.landscape) {
  const perPage = spec.pageBeats ?? ((spec.systems ?? 1) * (spec.playablePerLine ?? Math.max(1, (spec.beatsPerLine ?? 2) - 1)));
  return Math.max(0, Math.floor((Number(beat) || 0) / perPage));
}

// Dernière position jouable de la page contenant `beat` (borne d'écriture/lecture).
export function flowLimit(beat = 0, spec = LAYOUTS.landscape) {
  const perPage = spec.pageBeats ?? ((spec.systems ?? 1) * (spec.playablePerLine ?? Math.max(1, (spec.beatsPerLine ?? 2) - 1)));
  return (pageOfBeat(beat, spec) + 1) * perPage - 1 / MAX_SUBDIVISION;
}

// Limite d'ÉCRITURE. Les beats sont des temps jouables ; la colonne de barre
// n'existe plus comme position stockée.
export function writeLimit(beat = 0, spec = LAYOUTS.landscape) {
  return flowLimit(beat, spec);
}

// Une page est affichée dès qu'un beat (note, arc ou tête) la rend nécessaire.
export function pageCountFor(beat = 0, spec = LAYOUTS.landscape) {
  return pageOfBeat(beat, spec) + 1;
}

// Ordonnées : les pages sont empilées sans intervalle dans le même document.
export function pageOfY(y, step = PAGE_STEP) {
  return Math.max(0, Math.floor((Number(y) || 0) / step));
}

export function pageY(page, y, step = PAGE_STEP) {
  return y + Math.max(0, Math.floor(Number(page) || 0)) * step;
}

export function localY(y, step = PAGE_STEP) {
  return (Number(y) || 0) - pageOfY(y, step) * step;
}

export function splitFlow(beat, spec = LAYOUTS.landscape) {
  const b = clampFlowBeat(beat, flowCap(spec));
  const page = pageOfBeat(b, spec);
  const local = b - page * spec.pageBeats;
  const playable = spec.playablePerLine ?? Math.max(1, spec.beatsPerLine - 1);
  const system = Math.min(spec.systems - 1, Math.floor(local / playable));
  return { page, system, time: local - system * playable };
}

// Projection d'un chevron de fin de note (FDN). Un beat tombant exactement sur
// une frontière de système ou de page est l'alias du temps 0 de la ligne
// suivante pour une tête de note ; un chevron, lui, termine la ligne qu'il
// coupe et reste sur la colonne de barre (playablePerLine) de cette ligne.
export function splitFlowEnd(beat, spec = LAYOUTS.landscape) {
  const at = splitFlow(beat, spec);
  if (at.time <= POSITION_EPS && (Number(beat) || 0) > POSITION_EPS) {
    const playable = spec.playablePerLine ?? Math.max(1, spec.beatsPerLine - 1);
    if (at.system > 0) return { ...at, system: at.system - 1, time: playable };
    // Dernier système de la page : la frontière mène au système 0 suivant.
    const prev = splitFlow(Math.max(0, beat - POSITION_EPS), spec);
    return { ...prev, time: playable };
  }
  return at;
}

// Frontière entre systèmes en beat global : le dernier système d'une page
// continue sur le système 0 de la page suivante.
export function systemBoundaryBeat(page, system, spec = LAYOUTS.landscape) {
  const p = Math.max(0, Math.floor(Number(page) || 0));
  const s = Math.max(0, Math.floor(Number(system) || 0));
  const playable = spec.playablePerLine ?? Math.max(1, spec.beatsPerLine - 1);
  return clampFlowBeat(
    (p + (s + 1 >= spec.systems ? 1 : 0)) * spec.pageBeats
    + (s + 1 >= spec.systems ? 0 : s + 1) * playable,
    flowCap(spec));
}

export function flowBeat(page, system, time, spec = LAYOUTS.landscape) {
  const p = Math.max(0, Math.floor(Number(page) || 0));
  const s = Math.max(0, Math.min(spec.systems - 1, Math.floor(Number(system) || 0)));
  const playable = spec.playablePerLine ?? Math.max(1, spec.beatsPerLine - 1);
  return clampFlowBeat(p * spec.pageBeats + s * playable + (Number(time) || 0),
    flowCap(spec));
}

// --- Vue couplée : une tranche de 33 temps par instrument -----------------
// `layoutInfo()` est la seule description de projection partagée par le
// renderer, l'éditeur, la tête de lecture et le compte des pages. `view` vient
// du mixer : il n'est jamais sérialisé.
export function layoutInfo(view = {}, score = null) {
  const ids = Array.isArray(view.visibleTracks) ? [...view.visibleTracks] : null;
  const mode = view.mode ?? 'score';
  const count = ids?.length ?? 0;
  const baseSpec = layoutSpec(view.layoutId ?? view.specId ?? 'landscape');
  const tracks = Array.isArray(score?.tracks) ? score.tracks : [];
  const fallbackLa = laForTrack(null, score?.laMidi ?? 69);
  const firstId = ids?.[0] ?? tracks[0]?.id ?? 1;
  const firstTrack = tracks.find(t => t.id === Number(firstId)) ?? null;
  const soloPiano = (baseSpec.id === 'landscape' || baseSpec.id === 'portrait')
    && octavesForTrack(firstTrack) === PIANO_OCTAVES;

  // Un piano seul garde 33 colonnes en paysage, 25 en portrait : ni réduction
  // ni migration de beats. Ses systèmes de 4 octaves tiennent dans la page,
  // quel que soit le mode (y compris 'group' après masquage dans le mixer).
  const spec = soloPiano && count <= 1
    ? (baseSpec.id === 'portrait' ? PIANO_PORTRAIT_SPEC : PIANO_SPEC)
    : baseSpec;
  // Une page paysage couplée garde ses 6 systèmes historiques ; la page
  // portrait en porte 8. Le nombre de pistes ne change pas le format.
  const maxSystems = spec.id === 'landscape' || spec.id === 'piano'
    ? COUPLED_SYSTEMS : spec.systems;
  const coupled = mode !== 'part' && count >= 2 && count <= maxSystems;
  const rowsPerPage = coupled ? Math.max(1, Math.floor(maxSystems / count)) : spec.systems;
  const systems = coupled ? rowsPerPage * count : spec.systems;
  const layoutIds = coupled ? ids : [firstId];

  // Chaque système empile sa propre hauteur : 3 octaves pour la référence,
  // 4 pour le piano. Le pas vertical reste OCTAVE dans tous les cas.
  const octaves = [];
  const laMidis = [];
  const registers = [];
  const redYs = [GRID.redY0];
  for (let s = 0; s < systems; s++) {
    const track = tracks.find(t => t.id === Number(layoutIds[s % layoutIds.length])) ?? null;
    const span = coupled ? octavesForTrack(track)
      : (isPianoSpec(spec) ? PIANO_OCTAVES : GRID.octavesPerSystem);
    octaves.push(span);
    laMidis.push(laForTrack(track, fallbackLa));
    registers.push(span === PIANO_OCTAVES ? REGISTER_PIANO : REGISTER);
    redYs.push(redYs[s] + span * OCTAVE);
  }

  // La grille de référence tient dans une hauteur fixe de page. Quand le piano
  // est combiné à d'autres instruments, on réduit UNIFORMÉMENT x et y pour
  // tenir sur la page : le rapport temps/octave reste identique.
  // La hauteur cible est celle que la page peut afficher : 6 systèmes ramenés
  // à la hauteur des 5 systèmes de référence en paysage, 8 systèmes avec leur
  // propre facteur en portrait, ou 4 systèmes de 4 octaves pour le piano seul.
  // On travaille en octaves entières pour garder un facteur exact, sans
  // dérive due aux arrondis des lignes rouges mesurées dans le SVG d'origine.
  const referenceSystems = spec.id === 'landscape' ? COUPLED_SYSTEMS : spec.systems;
  const referenceOctaves = referenceSystems
    * (isPianoSpec(spec) ? PIANO_OCTAVES : GRID.octavesPerSystem);
  const baseScale = spec.transform?.scale ?? 1;
  const targetScale = spec.id === 'landscape' ? COUPLED_VIEW.scale : baseScale;
  const target = referenceOctaves * OCTAVE * targetScale;
  const total = redYs[systems] - GRID.redY0;
  const scale = total > POSITION_EPS
    ? Math.min(baseScale, target / total) : baseScale;
  let transform = null;
  const standardCoupled = coupled && spec.id === 'landscape'
    && octaves.every(span => span === GRID.octavesPerSystem);
  if (standardCoupled) {
    transform = { ...COUPLED_VIEW };
  } else if (spec.transform || scale < 1 - POSITION_EPS) {
    const xEnd = GRID.x0 + (spec.beatsPerLine - 1) * GRID.beat;
    const width = (spec.view ?? VIEW).width;
    transform = {
      scale,
      tx: (width - scale * (xEnd - GRID.x0)) / 2 - scale * GRID.x0,
      ty: GRID.redY0 * (1 - scale)
    };
  }

  return {
    layoutId: spec.id, spec, view: spec.view, pageHeight: spec.pageHeight,
    beatsPerLine: spec.beatsPerLine, playablePerLine: spec.playablePerLine,
    redYs, octaves, laMidis, registers, transform,
    trackIds: ids ?? [],
    layout: coupled ? 'coupled' : 'flow', systems, rowsPerPage,
    tracksPerPage: coupled ? count : 1,
    beatsPerPage: coupled ? rowsPerPage * spec.playablePerLine : spec.pageBeats
  };
}

export function trackIndexInLayout(geom, trackId) {
  const ids = geom?.trackIds ?? [];
  const index = ids.indexOf(Number(trackId ?? ids[0] ?? 1));
  return index < 0 ? 0 : Math.min((geom?.tracksPerPage ?? 1) - 1, index);
}

export function trackIdAtSystem(geom, system) {
  if (geom?.layout !== 'coupled') return geom?.trackIds?.[0] ?? 1;
  const index = Math.floor(Number(system) || 0) % geom.tracksPerPage;
  return geom.trackIds[index] ?? geom.trackIds[0] ?? 1;
}

export function clampCoupledBeat(beat, geom, limit = FLOW_HARD_CAP) {
  const perPage = (geom?.beatsPerPage ?? PAGE_BEATS);
  const cap = Math.max(0, Math.min(FLOW_CAP, Number(limit)));
  return Math.max(0, Math.min(cap, Number(beat) || 0));
}

export function coupledPageOfBeat(beat, geom) {
  return Math.max(0, Math.floor((Number(beat) || 0) / (geom?.beatsPerPage ?? PAGE_BEATS)));
}

export function coupledFlowLimit(beat, geom) {
  return (coupledPageOfBeat(beat, geom) + 1) * (geom?.beatsPerPage ?? PAGE_BEATS) - 1 / MAX_SUBDIVISION;
}

// Beat AFFICHÉ : dès que la tête atteint la dernière subdivision d'une ligne,
// elle passe directement au premier temps de la ligne suivante. La barre
// finale reste un repère visuel, jamais une position de lecture.
export function displayBeatFor(beat, geom = null,
                               subdivision = MEASURE.defaultSubdivision) {
  const spec = geom?.spec ?? LAYOUTS.landscape;
  const b = Math.max(0, Number(beat) || 0);
  const sub = Math.max(1, Math.min(MEASURE.maxSubdivision,
    Math.round(Number(subdivision) || MEASURE.defaultSubdivision)));
  const lastTime = (spec.playablePerLine ?? Math.max(1, spec.beatsPerLine - 1)) - 1 / sub;
  if (geom?.layout === 'coupled') {
    const at = splitCoupled(b, null, geom);
    return at.time >= lastTime - POSITION_EPS
      ? coupledBoundaryBeat(at.page, at.row, geom) : b;
  }
  const at = splitFlow(b, spec);
  return at.time >= lastTime - POSITION_EPS
    ? systemBoundaryBeat(at.page, at.system, spec) : b;
}

export function splitCoupled(beat, trackId, geom) {
  const perPage = geom?.beatsPerPage ?? PAGE_BEATS;
  const count = geom?.tracksPerPage ?? 1;
  const rows = geom?.rowsPerPage ?? GRID.systems;
  const beats = geom?.playablePerLine ?? Math.max(1, (geom?.beatsPerLine ?? GRID.beats) - 1);
  const b = clampCoupledBeat(beat, geom);
  const page = coupledPageOfBeat(b, geom);
  const local = b - page * perPage;
  const row = Math.max(0, Math.min(rows - 1, Math.floor(local / beats)));
  const index = trackIndexInLayout(geom, trackId);
  return {
    page, row, trackIndex: index,
    system: row * count + index,
    time: local - row * beats
  };
}

// Même règle que splitFlowEnd, en vue couplée : un chevron sur une frontière
// reste sur la ligne de sa piste (rang précédent), à la colonne de barre.
export function splitCoupledEnd(beat, trackId, geom) {
  const at = splitCoupled(beat, trackId, geom);
  if (at.time <= POSITION_EPS && (Number(beat) || 0) > POSITION_EPS) {
    const beats = geom?.playablePerLine ?? Math.max(1, (geom?.beatsPerLine ?? GRID.beats) - 1);
    if (at.row > 0) {
      const row = at.row - 1;
      return { ...at, row, system: row * (geom?.tracksPerPage ?? 1) + at.trackIndex, time: beats };
    }
    const prev = splitCoupled(Math.max(0, beat - POSITION_EPS), trackId, geom);
    return { ...prev, time: beats };
  }
  return at;
}

// À n'utiliser que pour les chevrons de fin de note : les têtes, la tête de
// lecture, les arcs et les SOE conservent la projection générique.
export function projectEndBeat(beat, trackId, geom = null) {
  if (geom?.layout === 'coupled') return splitCoupledEnd(beat, trackId, geom);
  const spec = geom?.spec ?? (trackId && typeof trackId === 'object'
    ? trackId : LAYOUTS.landscape);
  return splitFlowEnd(beat, spec);
}

export function coupledBeat(page, system, time, geom) {
  const count = geom?.tracksPerPage ?? 1;
  const rows = geom?.rowsPerPage ?? GRID.systems;
  const beats = geom?.playablePerLine ?? Math.max(1, (geom?.beatsPerLine ?? GRID.beats) - 1);
  const row = Math.max(0, Math.min(rows - 1, Math.floor((Number(system) || 0) / count)));
  const raw = Math.max(0, Math.floor(Number(page) || 0)) * (geom?.beatsPerPage ?? PAGE_BEATS)
    + row * beats + (Number(time) || 0);
  return clampCoupledBeat(raw, geom);
}

export function coupledBoundaryBeat(page, row, geom) {
  const rows = geom?.rowsPerPage ?? GRID.systems;
  const beats = geom?.playablePerLine ?? Math.max(1, (geom?.beatsPerLine ?? GRID.beats) - 1);
  const p = Math.max(0, Math.floor(Number(page) || 0));
  const r = Math.max(0, Math.floor(Number(row) || 0));
  return clampCoupledBeat((p + (r + 1 >= rows ? 1 : 0)) * (geom?.beatsPerPage ?? PAGE_BEATS)
    + (r + 1 >= rows ? 0 : (r + 1) * beats), geom);
}

export function coupledWriteLimit(beat, geom) {
  return coupledFlowLimit(beat, geom);
}

export function coupledResolveBeat(beat, origin = beat,
                                    subdivision = MEASURE.defaultSubdivision,
                                    limit = FLOW_HARD_CAP, geom = null) {
  const cap = Math.max(0, Math.min(FLOW_CAP, Number(limit)));
  const b = clampCoupledBeat(beat, geom, cap);
  const from = Number(origin);
  const beats = geom?.playablePerLine ?? Math.max(1, (geom?.beatsPerLine ?? GRID.beats) - 1);
  const at = splitCoupled(b, null, geom);
  const last = at.page * (geom?.beatsPerPage ?? PAGE_BEATS)
    + at.row * beats + Math.max(0, beats - 1 / subdivision);
  if (at.time < beats - POSITION_EPS) return b;
  if (b >= cap || (Number.isFinite(from) && from > b)) return Math.min(cap, last);
  return Math.min(cap, coupledBoundaryBeat(at.page, at.row, geom));
}

export function splitBeat(beat, spec = LAYOUTS.landscape) {
  const b = clampBeat(beat, spec);
  const playable = spec.playablePerLine ?? Math.max(1, spec.beatsPerLine - 1);
  const system = Math.min(spec.systems - 1, Math.floor(b / playable));
  return { system, time: b - system * playable };
}

export function systemOfBeat(beat) {
  return splitBeat(beat).system;
}

export function timeOfBeat(beat) {
  return splitBeat(beat).time;
}

export function beatOf(system, time, spec = LAYOUTS.landscape) {
  const s = Math.max(0, Math.min(spec.systems - 1, system));
  const playable = spec.playablePerLine ?? Math.max(1, spec.beatsPerLine - 1);
  return clampBeat(s * playable + time);
}

// Hauteur d'une position : offset interne (0..3) + rang (0..11).
export function midiAt(offset, rank, laMidi = 69) {
  return laMidi + (SYSTEM_LA_OFFSET - offset) * 12 + rank;
}

export function nameOf(midi) {
  return NOTE_NAMES[midi % 12];
}

// Le MIDI écrit est une octave au-dessus du son entendu (transposition -12
// dans audio.js). Retirer 2 donne donc le nom scientifique de la hauteur
// réellement jouée : MIDI 69 → La3 (220 Hz), MIDI 52 → Mi2 (82,4 Hz).
export function octaveName(midi) {
  return nameOf(midi) + (Math.floor(midi / 12) - 2);
}

// Note la plus proche dans un système donné, sur tout son registre Ko→Ko.
export function nearestMidi(y, laMidi = 69, system = 0,
                            systems = GRID.systems, shift = 0, geom = null) {
  const s = Math.max(0, Math.min(systems - 1, system));
  const la = (geom?.laMidis?.[s] ?? laMidi) + shift;
  const register = geom?.registers?.[s] ?? REGISTER;
  let best = null;
  let bestDistance = GRID.hitRadius;
  const rows = (geom?.octaves?.[s] ?? GRID.octavesPerSystem) + 1;
  for (let offset = 0; offset < rows; offset++) {
    for (let rank = 0; rank < 12; rank++) {
      const midi = midiAt(offset, rank, la);
      if (midi < la + register.minOffset || midi > la + register.maxOffset) continue;
      const distance = Math.abs(noteY(midi, s, la, systems, 0, geom) - y);
      if (distance < bestDistance) { bestDistance = distance; best = midi; }
    }
  }
  return best;
}

// Recherche sur toute la page : renvoie aussi le système de la note trouvée.
export function nearestNote(y, laMidi = 69, systems = GRID.systems,
                            geom = null) {
  let best = null;
  let bestDistance = GRID.hitRadius;
  for (let s = 0; s < systems; s++) {
    const la = geom?.laMidis?.[s] ?? laMidi;
    const midi = nearestMidi(y, la, s, systems, 0, geom);
    if (midi == null) continue;
    const distance = Math.abs(noteY(midi, s, la, systems, 0, geom) - y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { midi, system: s, distance };
    }
  }
  return best;
}

// Clic : snap à la subdivision courante, sans pas plus fin (v21).
export function pointToNote(x, y, laMidi = 69,
                            subdivision = MEASURE.defaultSubdivision,
                            shiftOrPage = 0, pageArg = 0,
                            systems = GRID.systems, geom = null) {
  // Ancien 5e argument (Maj, ignoré) conservé pour les appels historiques.
  const page = typeof shiftOrPage === 'boolean' ? pageArg : shiftOrPage;
  const found = nearestNote(localY(y), laMidi, systems, geom);
  if (!found) return null;
  const sub = Math.max(1, Math.min(MEASURE.maxSubdivision, Number(subdivision) || 1));
  const step = 1 / sub;
  const raw = timeAt(x);
  const limit = lastPlayableTime(sub);
  const time = Math.max(0, Math.min(limit, Math.round(raw / step) * step));
  return { midi: found.midi, beat: flowBeat(page, found.system, time) };
}

export function isBlack(midi, laMidi = 69) {
  return rankOf(midi, laMidi) % 2 === 0;
}
