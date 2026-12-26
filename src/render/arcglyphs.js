// Tracés des arcs de division. Le gabarit de la palette couvre exactement un
// temps ; ici l'arc est reconstruit à la largeur voulue. SEUL le tracé de
// l'arc suit la largeur : les points de division gardent leur hauteur et leur
// épaisseur d'origine, quelle que soit l'extension (aucune distorsion).

import { ARC, arcSegments, arcDivisionPoints, isAbove } from '../core/arcs.js?v=220';
import {
  GRID, PAGE_STEP, noteX, splitFlow, layoutSpec, systemRedYs, systemShiftY
} from '../core/geometry.js?v=220';

const fmt = v => Number(v).toFixed(4);

// Cubique dont les abscisses des points de contrôle sont régulièrement
// espacées : x(t) est linéaire, donc un point de division à x correspond à
// t = (x − x1)/(x2 − x1). La flèche au milieu vaut exactement `bulge`.
export function curveControls(y1, y2, bulge) {
  const c = (4 / 3) * bulge;
  return [y1 + (y2 - y1) / 3 + c, y2 - (y2 - y1) / 3 + c];
}

export function curveD(x1, y1, x2, y2, bulge) {
  const [c1, c2] = curveControls(y1, y2, bulge);
  return `M${fmt(x1)},${fmt(y1)} C${fmt(x1 + (x2 - x1) / 3)},${fmt(c1)} `
       + `${fmt(x1 + 2 * (x2 - x1) / 3)},${fmt(c2)} ${fmt(x2)},${fmt(y2)}`;
}

export function curveY(x1, y1, x2, y2, bulge, x) {
  const t = Math.max(0, Math.min(1, (x - x1) / (x2 - x1 || 1)));
  const [c1, c2] = curveControls(y1, y2, bulge);
  const u = 1 - t;
  return u * u * u * y1 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * y2;
}

// La zone de prise du chiffre sert au rendu ET au test du cadre Maj+glisser :
// une seule définition évite que les deux divergent.
const DOT_GAP = 0.6;
const NUMBER_HIT = Object.freeze({ halfWidth: 8, top: 12, bottom: 3 });
export const ARC_NUMBER_GAP = 8; // écart du chiffre au côté lisse

// Position de référence du chiffre, avant décalage éventuel : sur le côté
// lisse de l'arc (opposé aux points de division), à la limite gauche. Partagée
// avec l'éditeur pour que prise, cadre et glisser restent alignés.
export function arcNumberBase(seg, options = {}) {
  const { spec = null, geom = null } = options;
  const systems = Number.isFinite(options.systems) ? options.systems
    : (Number.isFinite(spec?.systems) ? spec.systems : GRID.systems);
  const chosen = spec?.beatsPerLine && spec?.systems ? spec : layoutSpec(spec?.layout ?? 'landscape');
  const xs = noteX(seg.localStart);
  const xe = noteX(seg.localEnd);
  const x = xs;
  const onCurve = curveY(xs, seg.yLeft, xe, seg.yRight, seg.bulge, x);
  const rawY = onCurve + (isAbove(seg.orientation) ? -ARC_NUMBER_GAP : ARC_NUMBER_GAP);
  // Le chiffre reste dans la page, zone de prise comprise. Les arcs posés
  // juste hors des lignes rouges gardent leur décalage normal.
  const ys = systemRedYs(systems, chosen, geom);
  return {
    x,
    y: Math.max(NUMBER_HIT.top, Math.min(ys[systems] - NUMBER_HIT.top, rawY))
  };
}

export function arcNumberPoint(arc, seg, options = {}) {
  const { x, y } = arcNumberBase(seg, options);
  return {
    x: x + (seg.numberOffset?.x ?? 0),
    y: y + (seg.numberOffset?.y ?? 0)
  };
}

export function arcNumberRect(arc, seg, options = {}) {
  const { x, y } = arcNumberPoint(arc, seg, options);
  return {
    x1: x - NUMBER_HIT.halfWidth, y1: y - NUMBER_HIT.top,
    x2: x + NUMBER_HIT.halfWidth, y2: y + NUMBER_HIT.bottom
  };
}

// Géométrie utilisée par le cadre : tracé, marques internes et chiffre. Les
// segments sont renvoyés en polylignes pour un vrai test d'intersection, même
// avec un cadre très fin passant entre deux échantillons.
export function arcSegmentSelectionGeometry(arc, seg, options = {}) {
  const x1 = noteX(seg.localStart);
  const x2 = noteX(seg.localEnd);
  if (!(x2 - x1 > 0.01)) return { curve: [], dots: [], number: null };
  const curve = [];
  for (let i = 0; i <= 12; i++) {
    const x = x1 + (x2 - x1) * i / 12;
    curve.push([x, curveY(x1, seg.yLeft, x2, seg.yRight, seg.bulge, x)]);
  }
  const inward = isAbove(seg.orientation) ? 1 : -1;
  const dots = arcDivisionPoints(arc)
    .filter(p => p >= seg.startBeat - 1e-6 && p < seg.endBeat - 1e-6)
    .map(p => {
      const x = noteX(pointTime(seg, p));
      const y = curveY(x1, seg.yLeft, x2, seg.yRight, seg.bulge, x);
      return [x, y + inward * DOT_GAP, x, y + inward * (DOT_GAP + ARC.dotLength)];
    });
  return { curve, dots, number: arcNumberRect(arc, seg, options) };
}

// Un point de division garde sa colonne musicale exacte dans le segment.
// La dernière ligne verticale d'un système représente visuellement la colonne
// 0 du système suivant : on n'écrase donc pas les points intermédiaires entre
// localStart et localEnd, on borne seulement ce qui dépasserait la colonne
// locale disponible.
function pointTime(seg, beat) {
  return Math.max(seg.localStart, Math.min(seg.localEnd,
    seg.localStart + (beat - seg.startBeat)));
}

export function arcSegmentMarkup(arc, seg, index, options = {}) {
  const { selected = false, draft = false, color = null, project = null,
    pageStep = PAGE_STEP, spec = null, fromSpec = null, geom = null } = options;
  const x1 = noteX(seg.localStart);
  const x2 = noteX(seg.localEnd);
  if (!(x2 - x1 > 0.01)) return '';
  const y1 = seg.yLeft;
  const y2 = seg.yRight;
  const bulge = seg.bulge;
  const d = curveD(x1, y1, x2, y2, bulge);
  // Les points sont entièrement du côté interne (vers la portée) : jamais
  // à cheval sur le trait, jamais à l'extérieur de l'arc.
  const inward = isAbove(seg.orientation) ? 1 : -1;
  const dots = arcDivisionPoints(arc)
    .filter(p => p >= seg.startBeat - 1e-6 && p < seg.endBeat - 1e-6)
    .map(p => {
      const x = noteX(pointTime(seg, p));
      const y = curveY(x1, y1, x2, y2, bulge, x);
      return `<line class="arc-dot" x1="${fmt(x)}" y1="${fmt(y + inward * DOT_GAP)}" `
           + `x2="${fmt(x)}" y2="${fmt(y + inward * (DOT_GAP + ARC.dotLength))}" stroke-width="${ARC.dotStroke}"/>`;
    }).join('');
  const data = `data-arc-id="${arc.id}" data-segment="${index}"`;
  const numberOptions = { spec, geom, systems: spec?.systems ?? GRID.systems };
  const { x: numX, y: numY } = arcNumberPoint(arc, seg, numberOptions);
  const nrect = arcNumberRect(arc, seg, numberOptions);
  const numberAttrs = `${data} data-handle="number"`;
  // Zone de prise dessinée APRÈS le trait de sélection : sans cela, le trait
  // invisible de 9 unités intercepte le haut du glyphe et le chiffre ne bouge pas.
  // Un arc qui change de système garde exactement le même symbole : aucun
  // repère de continuation, ni chiffre, ni zone de prise sur les segments
  // suivants. Le chiffre n'apparaît qu'une fois, sur le premier segment.
  const numberHit = draft || !seg.first ? '' : `<rect class="arc-number-hit" ${numberAttrs} `
    + `x="${fmt(nrect.x1)}" y="${fmt(nrect.y1)}" `
    + `width="${NUMBER_HIT.halfWidth * 2}" height="${NUMBER_HIT.top + NUMBER_HIT.bottom}"/>`;
  const label = seg.first
    ? `<text class="arc-number" ${numberAttrs} x="${fmt(numX)}" y="${fmt(numY)}">${seg.number ?? arc.division}</text>`
    : '';
  const cls = ['arc', selected ? 'selected' : '', draft ? 'draft' : ''].filter(Boolean).join(' ');
  // La géométrie des segments reste page-locale (hauteurs éditées, chiffre) ;
  // seul le groupe est translaté pour l'empilement des pages et la projection
  // affichée (vue couplée, ou piste piano en vue Partie), sans jamais
  // redessiner les points. `fromSpec` est la spec de flux du score où les
  // segments ont été découpés ; `to` est leur place à l'écran.
  let shiftX = 0;
  let shiftY = (seg.page ?? 0) * pageStep;
  if (typeof project === 'function') {
    const fromSpec0 = fromSpec ?? spec ?? undefined;
    const from = splitFlow(seg.startBeat, fromSpec0);
    const to = project(seg.startBeat, arc.trackId);
    shiftX += noteX(to.time) - noteX(from.time);
    shiftY += (to.page - from.page) * pageStep
      + systemShiftY(from.system, to.system,
        fromSpec0, geom?.spec ?? spec ?? fromSpec0, geom);
  }
  const transform = (shiftX || shiftY)
    ? ` transform="translate(${fmt(shiftX)},${fmt(shiftY)})"` : '';
  const title = `Arc ${arc.division} · orientation ${seg.orientation} · `
              + `système ${seg.system + 1}${seg.page ? ` · page ${seg.page + 1}` : ''}`
              + ` · beats ${fmt(arc.startBeat)}–${fmt(arc.endBeat)}`;
  const hit = draft ? '' : `<path class="arc-hit" ${data} d="${d}"/>`;
  const h = ARC.handleSize / 2;
  const handles = !draft && selected
    ? `<rect class="arc-handle" ${data} data-handle="left" `
      + `x="${fmt(x1 - h)}" y="${fmt(y1 - h)}" `
      + `width="${ARC.handleSize}" height="${ARC.handleSize}"/>`
      + `<rect class="arc-handle" ${data} data-handle="right" `
      + `x="${fmt(x2 - h)}" y="${fmt(y2 - h)}" `
      + `width="${ARC.handleSize}" height="${ARC.handleSize}"/>`
    : '';
  const colorStyle = color ? ` style="color:${color}"` : '';
  return `<g class="${cls}" data-arc-id="${arc.id}" data-segment="${index}"${transform}${colorStyle}>`
       + `<path class="arc-line" d="${d}"/>${dots}${hit}${handles}${numberHit}${label}`
       + `<title>${title}</title></g>`;
}

export function arcMarkup(arc, options = {}) {
  return arcSegments(arc, options.spec ?? null)
    .map((seg, index) => arcSegmentMarkup(arc, seg, index, options)).join('');
}

// Icônes exactes de la ligne 2 de "PALETA SYMBOLS 2024 minúsculas.svg" :
// les six orientations du groupe 3, telles quelles (tracés et points).
const PALETTE_ICONS = {
  a: {
    dot: [[265.279, 121.805, 120.672], [272.762, 113.535, 112.399], [280.245, 111.319, 110.185]],
    path: 'M287.789,109.203v0.5c-12.14,0-22.015,4.922-22.015,10.975h-0.496 C265.279,114.35,275.377,109.203,287.789,109.203z'
  },
  b: {
    dot: [[293.859, 110.381, 109.246], [301.342, 111.09, 109.955], [308.825, 113.634, 112.498]],
    path: 'M293.859,109.203v0.5c12.055,0,21.86,4.922,21.86,10.976h0.492 C316.211,114.35,306.185,109.203,293.859,109.203z'
  },
  c: {
    dot: [[293.761, 138.569, 139.704], [301.244, 137.706, 138.841], [308.728, 135.276, 136.41]],
    path: 'M293.761,139.737v-0.5c12.055,0,21.86-4.923,21.86-10.975h0.492 C316.114,134.59,306.087,139.737,293.761,139.737z'
  },
  d: {
    dot: [[265.279, 127.418, 128.552], [272.762, 135.418, 136.552], [280.245, 137.509, 138.643]],
    path: 'M287.729,139.737v-0.5c-12.049,0-21.851-4.922-21.851-10.975h-0.492 C265.386,134.59,275.408,139.737,287.729,139.737z'
  },
  e: {
    dot: [[280.525, 122.31, 121.175], [295.491, 117.446, 116.312], [288.008, 117.545, 116.41]],
    path: 'M302.974,121.804c0-3.102-5.02-5.611-11.225-5.611 c-6.204,0-11.224,2.51-11.224,5.612',
    thin: true
  },
  f: {
    dot: [[280.525, 124.611, 125.746], [295.491, 129.475, 130.608], [288.009, 129.523, 130.658]],
    path: 'M302.976,125.488c0,3.103-5.021,5.612-11.225,5.612 s-11.225-2.511-11.225-5.613',
    thin: true
  }
};

// Centre réel de chaque silhouette dans les coordonnées de la palette. Le
// dessin est recentré dans une petite boîte commune, sans déformation.
const ICON_CENTER = {
  a: [276.533, 115.504], b: [305.035, 114.941], c: [304.937, 133.999],
  d: [276.504, 133.577], e: [291.749, 119.251], f: [291.751, 127.856]
};

export function arcIconMarkup(orientation) {
  const icon = PALETTE_ICONS[orientation];
  if (!icon) return '';
  const dots = icon.dot.map(([x, y1, y2]) =>
    `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="#000000" stroke-width="${ARC.dotStroke}"/>`
  ).join('');
  const stroke = icon.thin
    ? `<path d="${icon.path}" fill="none" stroke="#231F20" stroke-width="0.5"/>`
    : `<path d="${icon.path}" fill="#231F20"/>`;
  const [cx, cy] = ICON_CENTER[orientation];
  const viewBox = `${fmt(cx - 13)} ${fmt(cy - 8)} 26 16`;
  return `<svg viewBox="${viewBox}" width="36" height="22" `
       + `preserveAspectRatio="xMidYMid meet" aria-hidden="true">`
       + stroke + dots + `</svg>`;
}

export { GRID };
