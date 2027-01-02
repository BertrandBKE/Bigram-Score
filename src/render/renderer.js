import {
  GRID, VIEW, OCTAVE, STEP, MEASURE,
  PAGE_STEP, COUPLED_VIEW, systemRedYs, blancFor, layoutSpec,
  noteX, noteY, laY, splitFlow, splitCoupled, projectEndBeat, layoutInfo,
  octaveShiftAt, systemBoundaryBeat, coupledBoundaryBeat, spanOwner,
  trackIndexInLayout, trackIdAtSystem, flowBeat, coupledBeat,
  isBlack, rankOf, octaveName, displayTime, measureNumber, subdivisionNumber,
  CURSOR_LINE
} from '../core/geometry.js?v=227';

import { SYMBOLS } from './symbols.js?v=227';
import { measureAt, tempoAt, scorePageCount, clampTempo, formatBpm } from '../core/score.js?v=227';
import { arcMarkup } from './arcglyphs.js?v=227';
import { arcStorageSpec } from '../core/arcs.js?v=227';
import {
  CHORD_DEFS, chordGlyphId, CHORD_TOTAL_WIDTH, CHORD_HALF_HEIGHT
} from './chordglyphs.js?v=227';
import {
  TITLE_Y, AUTHOR_Y, COMMENT_LINE, COMMENT_MARGIN,
  cleanText, escapeXml, commentLines, commentBlockSize, textRightEdge
} from '../core/texts.js?v=227';

const X_END = GRID.x0 + (GRID.beats - 1) * GRID.beat;
const xEndFor = spec => GRID.x0 + (spec.beatsPerLine - 1) * GRID.beat;
const specOf = geom => geom?.spec ?? layoutSpec(geom?.layoutId ?? 'landscape');
const SUBDIV_DASH_HALF = 0.6; // hauteur totale d'un tiret = 1,2 unité
const DEFAULT_SCORE = {
  measures: [{ beat: 0, beats: MEASURE.defaultBeats, subdivision: MEASURE.defaultSubdivision }],
  tracks: [{ id: 1 }]
};

// Marge visible autour de chaque feuille : la surface métal reste visible dans
// les gouttières, assez loin des colonnes (x = 67,372…) et des libellés (x = 7).
const SHEET_INSET = 6;

// Surface métal bleu nuit : motif vectoriel périodique, sans image ni filtre
// coûteux. Le dégradé a la même couleur aux deux bords et les brossages
// commencent et finissent à la même ordonnée : le tuilage est continu.
const METAL_DEFS = `
<defs id="bigram-metal">
  <linearGradient id="metal-sheen" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#101a27"/>
    <stop offset=".45" stop-color="#1b2a3c"/>
    <stop offset=".55" stop-color="#24364b"/>
    <stop offset="1" stop-color="#101a27"/>
  </linearGradient>
  <pattern id="metal-blue" x="0" y="0" width="180" height="120"
      patternUnits="userSpaceOnUse">
    <rect width="180" height="120" fill="url(#metal-sheen)"/>
    <g fill="none" stroke-linecap="round">
      <path d="M0 6 C 48 5, 108 7, 180 6" stroke="#0a111b" stroke-opacity=".34" stroke-width=".9"/>
      <path d="M0 14 C 56 15, 118 13, 180 14" stroke="#8fb4d4" stroke-opacity=".10" stroke-width=".6"/>
      <path d="M0 22 C 44 21, 110 23, 180 22" stroke="#0a111b" stroke-opacity=".28" stroke-width=".8"/>
      <path d="M0 30 C 60 31, 116 29, 180 30" stroke="#8fb4d4" stroke-opacity=".12" stroke-width=".6"/>
      <path d="M0 38 C 42 37, 104 39, 180 38" stroke="#0a111b" stroke-opacity=".32" stroke-width=".9"/>
      <path d="M24 46 C 70 45, 124 47, 156 46" stroke="#c3d9ec" stroke-opacity=".07" stroke-width=".5"/>
      <path d="M0 54 C 50 55, 112 53, 180 54" stroke="#0a111b" stroke-opacity=".30" stroke-width=".8"/>
      <path d="M0 62 C 58 61, 118 63, 180 62" stroke="#8fb4d4" stroke-opacity=".11" stroke-width=".6"/>
      <path d="M0 70 C 46 71, 106 69, 180 70" stroke="#0a111b" stroke-opacity=".34" stroke-width=".9"/>
      <path d="M34 74 C 78 73, 126 75, 164 74" stroke="#c3d9ec" stroke-opacity=".08" stroke-width=".5"/>
      <path d="M0 78 C 52 77, 114 79, 180 78" stroke="#8fb4d4" stroke-opacity=".10" stroke-width=".6"/>
      <path d="M0 86 C 44 87, 108 85, 180 86" stroke="#0a111b" stroke-opacity=".28" stroke-width=".8"/>
      <path d="M0 94 C 60 93, 118 95, 180 94" stroke="#8fb4d4" stroke-opacity=".12" stroke-width=".6"/>
      <path d="M0 102 C 42 101, 110 103, 180 102" stroke="#0a111b" stroke-opacity=".32" stroke-width=".9"/>
      <path d="M22 106 C 68 105, 122 107, 158 106" stroke="#c3d9ec" stroke-opacity=".07" stroke-width=".5"/>
      <path d="M0 110 C 54 111, 116 109, 180 110" stroke="#8fb4d4" stroke-opacity=".11" stroke-width=".6"/>
      <path d="M0 118 C 48 117, 108 119, 180 118" stroke="#0a111b" stroke-opacity=".26" stroke-width=".8"/>
    </g>
  </pattern>
</defs>`;

// Empile les calques fixes page par page. La page 1 reste au niveau 0 en vue
// Partie ; en vue couplée, chaque page reçoit le scale uniforme, sans changer
// l'espacement entre pages (PAGE_STEP reste la hauteur d'une page à l'écran).
function pageTransform(page, viewTransform, pageStep = PAGE_STEP) {
  if (!viewTransform && page === 0) return null;
  if (!viewTransform) return `translate(0,${(page * pageStep).toFixed(4)})`;
  const { scale, tx, ty } = viewTransform;
  return `translate(${tx.toFixed(4)},${(page * pageStep + ty).toFixed(4)}) `
       + `scale(${scale.toFixed(6)})`;
}

function pagesMarkup(pages, make, viewTransform = null, pageStep = PAGE_STEP) {
  let out = '';
  for (let p = 0; p < pages; p++) {
    const body = make(p);
    const tr = pageTransform(p, viewTransform, pageStep);
    out += tr
      ? `<g class="page" data-page="${p}" transform="${tr}">${body}</g>`
      : body;
  }
  return out;
}

// v225 : titre centré et auteur aligné à droite du bigramme, uniquement sur la
// première page ; commentaires libres en coordonnées de page sur leur page.
function pageTextMarkup(page, score, geom, selected = null) {
  const spec = specOf(geom);
  const width = spec.view.width;
  let out = '';
  if (page === 0) {
    const title = cleanText(score.title);
    const author = cleanText(score.author);
    const titleW = Math.min(width - 40, 560);
    const authorX = textRightEdge(geom);
    const authorW = Math.min(280, Math.max(120, authorX - COMMENT_MARGIN));
    out += `<g class="score-header" data-page="0">`
      + (title
        ? `<rect class="hit" data-text-role="title" data-page="0" `
          + `x="${(width / 2 - titleW / 2).toFixed(4)}" y="5" `
          + `width="${titleW.toFixed(4)}" height="24"/>`
          + `<text class="score-title" data-text-role="title" data-page="0" `
          + `x="${(width / 2).toFixed(4)}" y="${TITLE_Y}" text-anchor="middle">`
          + `${escapeXml(title)}</text>`
        : '')
      + (author
        ? `<rect class="hit" data-text-role="author" data-page="0" `
          + `x="${(authorX - authorW).toFixed(4)}" y="${TITLE_Y + 4}" `
          + `width="${authorW.toFixed(4)}" height="18"/>`
          + `<text class="score-author" data-text-role="author" data-page="0" `
          + `x="${authorX.toFixed(4)}" y="${AUTHOR_Y}" text-anchor="end">`
          + `${escapeXml(author)}</text>`
        : '')
      + `</g>`;
  }
  for (const c of score.comments ?? []) {
    if ((Number(c.page) || 0) !== page) continue;
    const x = Number(c.x) || 0;
    const y = Number(c.y) || 0;
    const size = commentBlockSize(c.text, Math.max(80, width - x - COMMENT_MARGIN));
    const tspans = commentLines(c.text).map((line, i) =>
      `<tspan x="0" y="${(COMMENT_LINE * (i + 1)).toFixed(2)}">${escapeXml(line)}</tspan>`
    ).join('');
    const cls = ['comment', selected?.has(`x:${c.id}`) ? 'selected' : '']
      .filter(Boolean).join(' ');
    out += `<g class="${cls}" data-id="${c.id}" data-page="${page}" `
      + `transform="translate(${x.toFixed(4)},${y.toFixed(4)})">`
      + `<rect class="hit" data-comment-id="${c.id}" x="-4" y="-12" `
      + `width="${(size.width + 8).toFixed(4)}" height="${(size.height + 12).toFixed(4)}"/>`
      + `<text class="comment-text" x="0" y="${COMMENT_LINE}">${tspans}</text>`
      + `</g>`;
  }
  return out;
}

function transformFor(geom) {
  // layoutInfo() calcule l'échelle commune à partir de la hauteur réellement
  // empilée (piano 4 octaves, autres 3). Un score standard retrouve exactement
  // l'ancien facteur 5/6 en vue couplée.
  return geom?.transform ?? null;
}

// Notes, chevrons, fantômes et arcs sont dessinés en coordonnées de flux et
// mis à l'échelle par un groupe parent. Leur décalage de page doit donc être
// divisé par le scale pour rester égal à la hauteur d'une page à l'écran.
function flowPageStep(geom) {
  const scale = transformFor(geom)?.scale ?? 1;
  return (geom?.pageHeight ?? PAGE_STEP) / scale;
}

function setFlowTransform(layer, geom) {
  const transform = transformFor(geom);
  if (!transform) {
    layer.removeAttribute('transform');
    return;
  }
  const { scale, tx, ty } = transform;
  layer.setAttribute('transform',
    `translate(${tx.toFixed(4)},${ty.toFixed(4)}) scale(${scale.toFixed(6)})`);
}

// La dernière colonne dessinée est la barre de fin de ligne. Un beat
// fractionnaire situé juste après ne doit jamais placer la tête au-delà.
function drawTime(time, spec = layoutSpec()) {
  return Math.max(0, Math.min(spec.beatsPerLine - 1, Number(time) || 0));
}

// Portions de frontière recouvertes par une portée d'octave, pour une page et
// une ligne rouge données. On réutilise exactement les segments du symbole :
// le noir remplace le rouge entre les deux flèches, sans décalage d'un beat.
function spanBoundaryIntervals(spans, geom, page, systems) {
  const intervals = Array.from({ length: systems + 1 }, () => []);
  for (const span of spans ?? []) {
    for (const seg of octaveSpanSegments(span, geom)) {
      if (seg.page !== page) continue;
      const boundary = span.direction === 'down' ? seg.system : seg.system + 1;
      if (boundary < 0 || boundary > systems) continue;
      const x1 = noteX(seg.localStart);
      const x2 = noteX(seg.localEnd);
      if (x2 - x1 > 0.01) intervals[boundary].push([x1, x2]);
    }
  }
  return intervals.map(list => {
    const merged = [];
    for (const [x1, x2] of list.sort((a, b) => a[0] - b[0])) {
      const last = merged[merged.length - 1];
      if (last && x1 <= last[1] + 1e-6) last[1] = Math.max(last[1], x2);
      else merged.push([x1, x2]);
    }
    return merged;
  });
}

function gridMarkup(systems = GRID.systems, spec = layoutSpec(), intervals = null,
                    geom = null) {
  const ys = systemRedYs(systems, spec, geom);
  const yEnd = ys[systems];
  const octaves = Array.isArray(geom?.octaves)
    ? geom.octaves.slice(0, systems) : Array(systems).fill(GRID.octavesPerSystem);
  const lines = [{ s: 0, boundary: 0, y: ys[0], system: true }];
  for (let s = 0; s < systems; s++) {
    // La première ligne du système est la frontière rouge héritée du système
    // précédent : seules les lignes 1…n−1 sont des Ko internes.
    for (let i = 1; i < octaves[s]; i++) {
      lines.push({ s, i, y: ys[s] + i * OCTAVE, system: false });
    }
    lines.push({ s, boundary: s + 1, y: ys[s + 1], system: true });
  }
  const xEndValue = xEndFor(spec);
  const xEnd = xEndValue.toFixed(4);
  let out = '';
  for (let k = 0; k < spec.beatsPerLine; k++) {
    const x = (GRID.x0 + k * GRID.beat).toFixed(4);
    out += `<line class="beat" x1="${x}" y1="${GRID.redY0}" x2="${x}" y2="${yEnd}"/>`;
  }
  for (const entry of lines) {
    const y = entry.y.toFixed(4);
    if (!entry.system) {
      out += `<line class="ko-line" x1="${GRID.x0}" y1="${y}" x2="${xEnd}" y2="${y}"/>`;
      continue;
    }
    // La frontière reste rouge hors portée. Sous le symbole, on ne dessine
    // rien ici : le trait noir est porté par #octave-spans, après le masque
    // blanc, pour rester aussi visible qu'un Ko interne du système.
    const line = (x1, x2) => {
      out += `<line class="system-line" x1="${x1.toFixed(4)}" y1="${y}" `
        + `x2="${x2.toFixed(4)}" y2="${y}"/>`;
    };
    let x = GRID.x0;
    for (const [x1, x2] of intervals?.[entry.boundary] ?? []) {
      if (x1 > x + 1e-6) line(x, x1);
      x = Math.max(x, x2);
    }
    if (x < xEndValue - 1e-6) line(x, xEndValue);
  }
  for (let s = 0; s < systems; s++) {
    for (let i = 0; i < octaves[s]; i++) {
      const y = (ys[s] + (i + 0.5) * OCTAVE).toFixed(4);
      out += `<line class="la-line" x1="${GRID.x0}" y1="${y}" x2="${xEnd}" y2="${y}"/>`;
    }
  }
  return out;
}

function blancMarkup(systems = GRID.systems, spec = layoutSpec(), geom = null) {
  const blanc = blancFor(systems, spec, geom);
  const x = (blanc.centerX - blanc.width / 2).toFixed(4);
  const width = blanc.width.toFixed(4);
  const height = blanc.height.toFixed(4);
  return blanc.centers.slice(0, systems + 1).map(cy => {
    const y = (cy - blanc.height / 2).toFixed(4);
    return `<rect x="${x}" y="${y}" width="${width}" height="${height}" `
         + `opacity="${blanc.opacity}" fill="#ffffff"/>`;
  }).join('');
}

function systemStartBeat(geom, page, system) {
  const spec = specOf(geom);
  if (geom.layout !== 'coupled') return flowBeat(page, system, 0, spec);
  const row = Math.floor(system / geom.tracksPerPage);
  return page * geom.beatsPerPage + row * spec.beatsPerLine;
}

const MARK_EPS = 1e-6;

function measureMarks(score) {
  const list = Array.isArray(score?.measures) && score.measures.length
    ? [...score.measures].sort((a, b) => a.beat - b.beat)
    : [{ beat: 0, beats: MEASURE.defaultBeats,
      subdivision: MEASURE.defaultSubdivision }];
  if (list[0].beat > MARK_EPS) {
    list.unshift({ beat: 0, beats: MEASURE.defaultBeats,
      subdivision: MEASURE.defaultSubdivision });
  }
  return list;
}

function activeMark(marks, beat) {
  let current = marks[0];
  for (const mark of marks) {
    if (mark.beat <= beat + MARK_EPS) current = mark;
    else break;
  }
  return current;
}

// Découpe un système aux beats où une mesure change. Un changement tombe
// parfois entre deux colonnes : il force alors une barre à sa position exacte.
function measureSegments(score, startBeat, endBeat) {
  const marks = measureMarks(score);
  const cuts = [startBeat];
  for (const mark of marks) {
    if (mark.beat > startBeat + MARK_EPS && mark.beat < endBeat - MARK_EPS) {
      cuts.push(mark.beat);
    }
  }
  cuts.push(endBeat);
  return cuts.slice(0, -1).map((from, i) => {
    const exact = marks.find(m => Math.abs(m.beat - from) <= MARK_EPS);
    const mark = exact ?? activeMark(marks, from + MARK_EPS);
    return { from, to: cuts[i + 1], mark, exact: Boolean(exact), measure: mark };
  });
}

// Comptage musical relatif à la page, dans le repère utilisé historiquement
// par barBeats() : chaque page repart de sa propre première colonne.
function pageLocalCount(beat, page, row, geom, spec) {
  const at = splitFlow(beat, spec);
  const rows = geom.layout === 'coupled'
    ? Math.ceil(spec.systems / geom.tracksPerPage) : spec.systems;
  const atRow = geom.layout === 'coupled'
    ? Math.floor(at.system / geom.tracksPerPage) : at.system;
  return (at.page - page) * rows * spec.playablePerLine
    + atRow * spec.playablePerLine
    + Math.min(at.time, spec.playablePerLine - MARK_EPS);
}

function barTimesForSystem(score, page, system, geom, spec) {
  const row = geom.layout === 'coupled'
    ? Math.floor(system / geom.tracksPerPage) : system;
  const start = systemStartBeat(geom, page, system);
  const end = start + spec.playablePerLine;
  const base = row * spec.playablePerLine;
  const times = new Set();
  for (const seg of measureSegments(score, start, end)) {
    const beats = Math.max(1, Math.round(seg.measure.beats));
    // Origine du comptage dans le repère local de la page/ligne. On repart du
    // début réel du segment (même quand un repère tombe exactement au début
    // d'un système : pageLocalCount vaut alors `base`, pas 0).
    const origin = pageLocalCount(seg.from, page, row, geom, spec);
    // Ancre = début de la mesure active. On prolonge sa grille (modulo la
    // longueur de mesure) au lieu de repartir au prochain multiple absolu :
    // nécessaire quand une mesure enjambe un retour à la ligne (32 temps
    // jouables par ligne, pas toujours multiple du grand chiffre).
    const anchor = pageLocalCount(seg.measure.beat, page, row, geom, spec);
    const startCount = anchor
      + Math.ceil((origin - anchor - MARK_EPS) / beats) * beats;
    // La grille d'un segment s'arrête à sa propre fin. Un repère de mesure
    // coupe le segment avant la fin du système : ne pas laisser l'ancienne
    // grille déborder sur le segment suivant.
    const endCount = base + (seg.to - start);
    for (let count = startCount; count <= endCount + MARK_EPS; count += beats) {
      const time = Math.round((count - base) * 1e6) / 1e6;
      if (time >= -MARK_EPS && time <= spec.beatsPerLine - 1 + MARK_EPS) {
        times.add(time);
      }
    }
  }
  return [...times].sort((a, b) => a - b);
}

function buildBarNumbering(score, geom, pages = null) {
  const spec = specOf(geom);
  const totalPages = Math.max(1, Number.isFinite(pages)
    ? Math.floor(pages)
    : (Math.max(1, geom.pages ?? scorePageCount(score, 0, geom)) + 1));
  const bars = [];
  let next = 1;
  let last = null;
  for (let page = 0; page < totalPages; page++) {
    for (let system = 0; system < geom.systems; system++) {
      const start = systemStartBeat(geom, page, system);
      for (const time of barTimesForSystem(score, page, system, geom, spec)) {
        const beat = Math.round((start + time) * 1e6) / 1e6;
        const lineEnd = Math.abs(time - (spec.beatsPerLine - 1)) <= MARK_EPS;
        let number;
        if (lineEnd) {
          number = last ?? next;
          last = number;
          if (last >= next) next = last + 1;
        } else {
          number = next;
          next += 1;
          last = number;
        }
        bars.push({ beat, number });
      }
    }
  }
  const numberAt = beat => {
    const b = Number(beat) || 0;
    let n = 1;
    for (const bar of bars) {
      if (bar.beat <= b + MARK_EPS) n = bar.number;
      else break;
    }
    return n;
  };
  const startAt = beat => {
    const b = Number(beat) || 0;
    let s = 0;
    for (const bar of bars) {
      if (bar.beat <= b + MARK_EPS) s = bar.beat;
      else break;
    }
    return s;
  };
  return { bars, numberAt, startAt };
}

// Barres et numéros de mesure partagent le même calcul, mais vivent dans deux
// calques : les barres sous #blanc (clipées entre les La), les chiffres dans
// #bar-numbers au-dessus des bandes blanches (v215).
function barMarkup(score, page, geom, numbering) {
  let lines = '';
  let numbers = '';
  const spec = specOf(geom);
  const info = numbering ?? buildBarNumbering(score, geom);

  // Le comptage est continu sur les 32 temps jouables de chaque ligne : les
  // colonnes barrées changent d'une ligne à l'autre quand 32 n'est pas
  // divisible par le grand chiffre. Un repère de mesure interrompt ce comptage
  // exactement à son beat, même au milieu d'un système.
  let barIndex = 0;
  for (let p = 0; p < page; p++) {
    for (let s = 0; s < geom.systems; s++) {
      barIndex += barTimesForSystem(score, p, s, geom, spec).length;
    }
  }
  for (let system = 0; system < geom.systems; system++) {
    const firstLa = geom.octaves
      ? geom.octaves.slice(0, system).reduce((a, b) => a + b, 0)
      : system * GRID.octavesPerSystem;
    const span = geom.octaves?.[system] ?? GRID.octavesPerSystem;
    const y1 = laY(firstLa).toFixed(4);
    // La barre descend jusqu'à la dernière ligne de La du système : 3 lignes
    // dans le modèle de référence, 4 dans le système piano.
    const y2 = laY(firstLa + span - 1).toFixed(4);
    const start = systemStartBeat(geom, page, system);
    const times = barTimesForSystem(score, page, system, geom, spec);
    for (const time of times) {
      const x = noteX(time).toFixed(4);
      const beat = Math.round((start + time) * 1e6) / 1e6;
      const number = info.bars[barIndex]?.number
        ?? info.numberAt(beat);
      barIndex += 1;
      lines += `<line class="barline" x1="${x}" y1="${y1}" x2="${x}" y2="${y2}"/>`;
      numbers += `<text class="measure-number" data-number-beat="${beat}" `
        + `x="${x}" y="${(parseFloat(y1) - 1.8).toFixed(4)}">${number}</text>`;
    }
  }
  return { lines, numbers };
}

function barlinesMarkup(score, page, geom, numbering) {
  return barMarkup(score, page, geom, numbering).lines;
}

function barNumbersMarkup(score, page, geom, numbering) {
  return barMarkup(score, page, geom, numbering).numbers;
}

function subdivisionsMarkup(score, page, geom) {
  let out = '';
  const spec = specOf(geom);
  const redYs = systemRedYs(geom.systems, spec, geom);
  for (let s = 0; s < geom.systems; s++) {
    const start = systemStartBeat(geom, page, s);
    const end = start + spec.playablePerLine;
    const times = new Set();
    for (const seg of measureSegments(score, start, end)) {
      const sub = Math.max(1, Math.round(seg.measure.subdivision));
      const from = seg.from - start;
      const to = seg.to - start;
      for (let k = Math.floor(from); k <= Math.floor(to); k++) {
        for (let i = 1; i < sub; i++) {
          const t = k + i / sub;
          if (t > from + MARK_EPS && t < to - MARK_EPS) {
            times.add(Math.round(t * 1e6) / 1e6);
          }
        }
      }
    }
    for (const t of [...times].sort((a, b) => a - b)) {
      const x = noteX(t).toFixed(4);
      // Seules les lignes internes du système : 2 Ko et 3 La. Les lignes
      // rouges de frontière ne portent jamais de tiret, et chaque ligne de La
      // n'est dessinée que dans son propre système (pas de traits superposés).
      const ys = [];
      const span = geom.octaves?.[s] ?? GRID.octavesPerSystem;
      for (let j = 1; j < span; j++) ys.push(redYs[s] + j * OCTAVE);
      const above = geom.octaves
        ? geom.octaves.slice(0, s).reduce((a, b) => a + b, 0)
        : s * GRID.octavesPerSystem;
      for (let i = 0; i < span; i++) ys.push(laY(above + i));
      for (const y of ys) {
        out += `<line class="subdiv-dash" x1="${x}" y1="${(y - SUBDIV_DASH_HALF).toFixed(4)}" `
             + `x2="${x}" y2="${(y + SUBDIV_DASH_HALF).toFixed(4)}"/>`;
      }
    }
  }
  return out;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function roundHalf(v) {
  return Math.round(v * 2) / 2;
}

function markOffset(mark) {
  return { dx: Number(mark?.dx) || 0, dy: Number(mark?.dy) || 0 };
}

function markForBeat(list, beat) {
  const at = Number(beat) || 0;
  return (list ?? []).find(m => Math.abs((Number(m?.beat) || 0) - at) < 1e-6) ?? null;
}

function selectedFor(selection) {
  if (selection instanceof Set) return selection;
  if (selection && typeof selection.has === 'function') return selection;
  if (selection && typeof selection === 'object') {
    return new Set([
      ...[...selection.notes ?? []].map(id => `n:${id}`),
      ...[...selection.ends ?? []].map(id => `e:${id}`),
      ...[...selection.arcs ?? []].map(id => `a:${id}`),
      ...[...selection.chords ?? []].map(id => `c:${id}`),
      ...[...selection.spans ?? []].map(id => `s:${id}`),
      ...[...selection.measures ?? []].map(beat => `m:${beat}`),
      ...[...selection.tempos ?? []].map(beat => `t:${beat}`)
    ]);
  }
  if (Array.isArray(selection)) return new Set(selection);
  if (selection == null) return new Set();
  return new Set([`n:${selection}`]);
}

function pageMarkBounds(geom) {
  // x/y sont les ancres texte (baseline pour y). On borne l'ancre pour garder
  // le libellé lisible sur la feuille (marge ~2 unités / bas ~12 unités).
  const spec = specOf(geom);
  const scale = Number(spec?.transform?.scale) || 1;
  const width = Number(spec?.view?.width) || VIEW.width;
  const height = Number(spec?.view?.height) || VIEW.height;
  return {
    minX: -20,
    maxX: (width / scale) - 24,
    minY: 8,
    maxY: height - 10
  };
}

function measureMarkup(measure, tempo = 120, beat = 0, tempoBeat = beat,
                       pos = null, role = 'all', opts = {}) {
  const baseX = Number(pos?.x ?? MEASURE.x);
  const baseY = Number(pos?.y ?? MEASURE.y);
  const measureOffset = markOffset(opts.measureMark);
  const tempoOffset = markOffset(opts.tempoMark);
  const bounds = opts.bounds;
  const clampPos = (x, y) => bounds
    ? { x: clamp(x, bounds.minX, bounds.maxX), y: clamp(y, bounds.minY, bounds.maxY) }
    : { x, y };
  const mp = clampPos(baseX + measureOffset.dx, baseY + measureOffset.dy);
  // BPM suit la mesure par défaut ; un offset de tempo le rend indépendant.
  const tp = clampPos(baseX + MEASURE.tempoDx + tempoOffset.dx, baseY + tempoOffset.dy);
  const x = mp.x.toFixed(4);
  const xSmall = (mp.x + MEASURE.smallDx).toFixed(4);
  const yy = mp.y.toFixed(4);
  const xTempo = tp.x.toFixed(4);
  const yTempo = tp.y.toFixed(4);
  const selected = opts.selected ?? new Set();
  const mSel = selected.has(`m:${beat}`) ? ' selected' : '';
  const tSel = selected.has(`t:${tempoBeat}`) ? ' selected' : '';
  const beats = role === 'tempo' ? ''
    : `<text class="measure-beats${mSel}" data-measure-role="beats" data-measure-beat="${beat}" `
      + `x="${x}" y="${yy}">${measure.beats}</text>`
      + `<text class="measure-subdivision${mSel}" data-measure-role="subdivision" data-measure-beat="${beat}" `
      + `x="${xSmall}" y="${yy}">${measure.subdivision}</text>`;
  const bpm = role === 'measure' ? ''
    : `<text class="measure-tempo${tSel}" data-tempo-role="bpm" data-tempo-beat="${tempoBeat}"`
      + (opts.initial ? ' data-tempo-initial="true"' : '') + ' '
      + `x="${xTempo}" y="${yTempo}">BPM=${formatBpm(tempo)}</text>`;
  return beats + bpm;
}

// Le repère initial reste à sa place historique, en haut de la page. Les
// changements tombant plus loin sont dessinés juste au-dessus de leur système,
// à leur beat exact — y compris entre deux colonnes. Mesure et tempo sont
// indépendants : un changement de mesure n'affiche pas de BPM, et l'inverse.
function measureMarkupForPage(score, page, geom, selected = new Set()) {
  const spec = specOf(geom);
  const redYs = systemRedYs(geom.systems, spec, geom);
  const offset = redYs[0] - MEASURE.y;
  const bounds = pageMarkBounds(geom);
  let out = measureMarkup(
    score.measures?.[0] ?? { beats: MEASURE.defaultBeats, subdivision: MEASURE.defaultSubdivision },
    score.tempos?.[0]?.bpm ?? 120,
    0, 0, null, 'all',
    { measureMark: score.measures?.[0], tempoMark: score.tempos?.[0], selected, bounds,
      initial: true }
  );
  const extras = new Map();
  for (const mark of score.measures ?? []) {
    if (mark.beat > MARK_EPS) extras.set(mark.beat, 'measure');
  }
  for (const mark of score.tempos ?? []) {
    if (mark.beat > MARK_EPS) {
      extras.set(mark.beat, extras.has(mark.beat) ? 'all' : 'tempo');
    }
  }
  for (const [beat, role] of [...extras].sort((a, b) => a[0] - b[0])) {
    const at = splitFlow(beat, spec);
    if (at.page !== page || at.system >= geom.systems) continue;
    const pos = { x: Math.round((noteX(at.time) - 2) * 1e4) / 1e4,
      y: redYs[at.system] - offset };
    out += measureMarkup(measureAt(score, beat), tempoAt(score, beat),
      beat, beat, pos, role,
      { measureMark: markForBeat(score.measures, beat),
        tempoMark: markForBeat(score.tempos, beat), selected, bounds });
  }
  return out;
}

// Nom de l'instrument au début de chaque système couplé. La pastille reprend
// la couleur de la piste ; la piste active est mise en évidence sans modifier
// le trait de la partition elle-même. Ce calque n'existe pas en vue Partie.
// Un nom long passe sur deux lignes, de préférence sur l'espace central.
function trackNameLines(value) {
  const text = String(value ?? '').slice(0, 24);
  if (text.length <= 12) return [text];
  const ideal = Math.min(12, Math.max(text.length - 12, Math.round(text.length / 2)));
  const spaces = [];
  const from = Math.max(1, text.length - 12);
  for (let i = from; i <= Math.min(12, text.length - 1); i++) {
    if (text[i] === ' ') spaces.push(i);
  }
  const cut = spaces.length
    ? spaces.reduce((best, i) =>
      Math.abs(i - ideal) < Math.abs(best - ideal) ? i : best)
    : ideal;
  const atSpace = text[cut] === ' ';
  return [
    text.slice(0, cut).trimEnd(),
    text.slice(cut + (atSpace ? 1 : 0)).trimStart()
  ];
}

function trackLabelsMarkup(score, geom) {
  if (geom.layout !== 'coupled') return '';
  const tracks = score.tracks ?? DEFAULT_SCORE.tracks;
  const active = score.activeTrackId ?? tracks[0]?.id ?? 1;
  const spec = specOf(geom);
  const redYs = systemRedYs(geom.systems, spec, geom);
  const portrait = spec.id === 'portrait';
  // En portrait, la page est recentrée avec un tx négatif : garder x=7
  // placerait le texte hors feuille. On le ramène à 1 mm du bord, sans
  // déplacer la grille ni réduire les marges d'impression.
  const labelX = portrait
    ? (72 / 25.4 - spec.transform.tx) / spec.transform.scale
    : 7;
  const lineY = portrait ? 9 : 11;
  let out = '';
  for (let system = 0; system < geom.systems; system++) {
    const id = trackIdAtSystem(geom, system);
    const track = tracks.find(t => t.id === id) ?? { name: `Piste ${id}`, color: '#000000' };
    const lines = trackNameLines(track.name ?? `Piste ${id}`);
    const name = lines.join(' ');
    const y = redYs[system] + 12;
    const tspans = lines.map((line, i) =>
      `<tspan x="${labelX.toFixed(4)}" y="${i ? lineY : 0}">`
      + `${line}${i < lines.length - 1 ? ' ' : ''}</tspan>`).join('');
    out += `<g class="track-label${portrait ? ' portrait' : ''}${id === active ? ' active' : ''}" `
         + `data-track-id="${id}" `
         + `title="${name} · système ${system + 1}" `
         + `transform="translate(0,${y.toFixed(4)})">`
         + `<text class="track-label-name" x="${labelX.toFixed(4)}" y="0">${tspans}</text></g>`;
  }
  return out;
}

// Repère visuel : quand un chevron passe dans le système suivant, on suggère
// la tête de note au temps 0 de ce système, sauf si le chevron est déjà sur ce
// premier temps (il suffit alors comme repère). Calque muet : aucun son,
// aucune sélection, aucune modification du score sérialisé.
function ghostNotesMarkup(score, notes, geom, project, pageStep = PAGE_STEP) {
  const rowKey = ({ page, system }) => page * (geom?.systems ?? GRID.systems) + system;
  const occupied = new Set();
  for (const n of notes) {
    const at = project(n.beat, n.trackId);
    if (at.time < 1e-6) occupied.add(`${rowKey(at)}:${n.midi}`);
  }
  return notes.filter(n => Number.isFinite(n.endBeat)).map(n => {
    const end = project(n.endBeat, n.trackId);
    const from = rowKey(project(n.beat, n.trackId));
    const to = rowKey(end);
    if (to <= from || end.time < 1e-6 || occupied.has(`${to}:${n.midi}`)) return '';
    const la = geom?.laMidis?.[end.system] ?? score.laMidi;
    const glyph = isBlack(n.midi, la) ? 'note-black' : 'note-white';
    const x = noteX(0).toFixed(4);
    const y = (noteY(n.midi, end.system, la, geom?.systems,
      octaveShiftAt(score.octaveSpans, n.beat, n.trackId ?? 1), geom)
      + end.page * pageStep).toFixed(4);
    return `<g class="ghost-note" transform="translate(${x},${y})">`
         + `<use href="#${glyph}"/></g>`;
  }).join('');
}

// Une portée d'octave suit la ligne rouge du système de SA piste ; l'enjambement
// est découpé par système affiché, en vue couplée comme en vue de flux. La
// flèche de début montre la nouvelle position de la ligne, la flèche de fin le
// retour à la position d'origine.
function octaveSpanSegments(span, geom) {
  const spec = geom.spec;
  const coupled = geom.layout === 'coupled';
  const owner = spanOwner(span);
  const atBeat = beat => coupled
    ? splitCoupled(beat, owner, geom) : splitFlow(beat, spec);
  const boundaryFor = (page, rowOrSystem) => (coupled
    ? coupledBoundaryBeat(page, rowOrSystem, geom)
    : systemBoundaryBeat(page, rowOrSystem, spec));
  const segs = [];
  let start = Math.max(0, span.startBeat);
  let guard = 0;
  while (start < span.endBeat - 1e-6 && guard++ < 128) {
    const at = atBeat(start);
    const boundary = boundaryFor(at.page, coupled ? at.row : at.system);
    if (!(boundary > start + 1e-6)) break;
    const end = Math.min(span.endBeat, boundary);
    if (end > start + 1e-6) {
      segs.push({
        page: at.page, system: at.system, row: at.row,
        startBeat: start, endBeat: end,
        localStart: at.time,
        localEnd: end >= boundary - 1e-6
          ? spec.playablePerLine : atBeat(end).time,
        first: segs.length === 0,
        last: end >= span.endBeat - 1e-6
      });
    }
    start = boundary;
  }
  return segs;
}

function octaveArrow(x, fromY, toY, handle, id) {
  const down = toY > fromY;
  const head = down ? toY - 2.4 : toY + 2.4;
  return `<g class="octave-arrow" data-span-id="${id}" data-handle="${handle}" `
       + `transform="translate(${x.toFixed(4)},0)">
      <line class="octave-line" x1="0" y1="${fromY.toFixed(4)}" x2="0" y2="${toY.toFixed(4)}"/>
      <path class="octave-head" d="M${(-2.2).toFixed(4)},${head.toFixed(4)} `
        + `L0,${toY.toFixed(4)} L${2.2.toFixed(4)},${head.toFixed(4)}"/>
      <line class="octave-hit" x1="0" y1="${fromY.toFixed(4)}" x2="0" y2="${toY.toFixed(4)}"/>
    </g>`;
}

function octaveSpanMarkup(span, geom, pageStep = PAGE_STEP, selected = null) {
  const spec = geom.spec;
  const ys = systemRedYs(geom.systems, spec, geom);
  const isSelected = selected?.has?.(`s:${span.id}`) ? ' selected' : '';
  return octaveSpanSegments(span, geom).map(seg => {
    const original = span.direction === 'down'
      ? ys[seg.system] : ys[seg.system + 1];
    const shifted = span.direction === 'down'
      ? original + OCTAVE : original - OCTAVE;
    const originalY = original + seg.page * pageStep;
    const y = shifted + seg.page * pageStep;
    const x1 = noteX(seg.localStart);
    const x2 = noteX(seg.localEnd);
    if (!(x2 - x1 > 0.01)) return '';
    const data = `data-span-id="${span.id}" data-handle="body"`;
    const startArrow = seg.first
      ? octaveArrow(x1, originalY, y, 'left', span.id) : '';
    const endArrow = seg.last
      ? octaveArrow(x2, y, originalY, 'right', span.id) : '';
    // La frontière d'origine est redessinée ici, après #blanc : le trait garde
    // exactement le même rendu qu'un Ko interne, sans être lavé par le masque.
    return `<g class="octave-span ${span.direction}${isSelected}" data-span-id="${span.id}">`
      + `<title>${span.direction === 'down' ? 'Octave haute' : 'Octave basse'} · `
        + `beats ${span.startBeat}→${span.endBeat}</title>`
      + `<line class="span-boundary-line" x1="${x1.toFixed(4)}" y1="${originalY.toFixed(4)}" `
        + `x2="${x2.toFixed(4)}" y2="${originalY.toFixed(4)}"/>`
      + `<line class="octave-line" ${data} x1="${x1.toFixed(4)}" y1="${y.toFixed(4)}" `
        + `x2="${x2.toFixed(4)}" y2="${y.toFixed(4)}"/>`
      + `<line class="octave-hit" ${data} x1="${x1.toFixed(4)}" y1="${y.toFixed(4)}" `
        + `x2="${x2.toFixed(4)}" y2="${y.toFixed(4)}"/>`
      + startArrow + endArrow + `</g>`;
  }).join('');
}

export function createRenderer(svg) {
  svg.setAttribute('viewBox', `0 0 ${VIEW.width} ${VIEW.height}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.innerHTML = `${SYMBOLS}${CHORD_DEFS}${METAL_DEFS}
    <rect id="table-surface" fill="url(#metal-blue)" x="0" y="0" width="0" height="0"/>
    <g id="page-sheets" aria-hidden="true"></g>
    <g id="grid" aria-hidden="true">${gridMarkup()}</g>
    <g id="barlines" aria-hidden="true">${barlinesMarkup(DEFAULT_SCORE, 0, layoutInfo({ visibleTracks: [1] }))}</g>
    <g id="blanc" aria-hidden="true">${blancMarkup()}</g>
    <g id="bar-numbers" aria-hidden="true">${barNumbersMarkup(DEFAULT_SCORE, 0, layoutInfo({ visibleTracks: [1] }))}</g>
    <g id="cursor-guide" aria-hidden="true" style="display:none">
      <line id="cursor-guide-line" x1="0" y1="0" x2="0" y2="0"/>
    </g>
    <g id="page-numbers" aria-hidden="true"></g>
    <g id="subdivisions" aria-hidden="true" style="display:none">${subdivisionsMarkup(DEFAULT_SCORE, 0, layoutInfo({ visibleTracks: [1] }))}</g>
    <g id="measure">${measureMarkup({ beats: MEASURE.defaultBeats, subdivision: MEASURE.defaultSubdivision }, 120)}</g>
    <g id="track-labels" aria-hidden="true"></g>
    <g id="arcs"></g>
    <g id="octave-spans"></g>
    <g id="arc-draft"></g>
    <g id="ghost-notes" aria-hidden="true"></g>
    <g id="chords"></g>
    <g id="notes"></g>
    <g id="ends"></g>
    <g id="page-text"></g>
    <rect id="marquee" class="marquee" x="0" y="0" width="0" height="0" style="display:none"/>
    <g id="playhead" aria-hidden="true" style="display:none">
      <line class="playhead" x1="0" y1="0" x2="0" y2="0"/>
      <line class="playhead-hit" x1="0" y1="0" x2="0" y2="0"/>
    </g>
    <g id="cursor" aria-hidden="true">
      <line class="cursor-line cursor-line-left"
            x1="${(-CURSOR_LINE.half).toFixed(4)}" y1="0"
            x2="${(-CURSOR_LINE.gap).toFixed(4)}" y2="0"/>
      <line class="cursor-line cursor-line-right"
            x1="${CURSOR_LINE.gap.toFixed(4)}" y1="0"
            x2="${CURSOR_LINE.half.toFixed(4)}" y2="0"/>
      <circle r="${STEP.toFixed(4)}" />
    </g>`;

  const surface = svg.querySelector('#table-surface');
  const sheetsLayer = svg.querySelector('#page-sheets');
  const numbersLayer = svg.querySelector('#page-numbers');
  const gridLayer = svg.querySelector('#grid');
  const blancLayer = svg.querySelector('#blanc');
  const arcsLayer = svg.querySelector('#arcs');
  const spansLayer = svg.querySelector('#octave-spans');
  const draftLayer = svg.querySelector('#arc-draft');
  const ghostLayer = svg.querySelector('#ghost-notes');
  const chordsLayer = svg.querySelector('#chords');
  const notesLayer = svg.querySelector('#notes');
  const endsLayer = svg.querySelector('#ends');
  const textLayer = svg.querySelector('#page-text');
  const measureLayer = svg.querySelector('#measure');
  const labelsLayer = svg.querySelector('#track-labels');
  const barlinesLayer = svg.querySelector('#barlines');
  const barNumbersLayer = svg.querySelector('#bar-numbers');
  const subdivisionsLayer = svg.querySelector('#subdivisions');
  const cursor = svg.querySelector('#cursor');
  const cursorLines = [...svg.querySelectorAll('#cursor .cursor-line')];
  const cursorGuide = svg.querySelector('#cursor-guide');
  const cursorGuideLine = svg.querySelector('#cursor-guide-line');
  const marquee = svg.querySelector('#marquee');
  const playhead = svg.querySelector('#playhead');
  // Pool stable : les lignes sont réutilisées, jamais remplacées. Un pointeur
  // saisi sur la tête reste valable pendant tout le glisser, y compris quand
  // le nombre de miroirs change en vue couplée.
  const playheadSegments = [{
    line: playhead.querySelector('.playhead'),
    hit: playhead.querySelector('.playhead-hit')
  }];
  let playheadLine = playheadSegments[0].line;
  let playheadHit = playheadSegments[0].hit;
  let playheadTop = 0;      // haut réel de la tête, segment de la piste active
  let activeIds = new Set();
  let noteElements = new Map(); // id -> nœud, pour ne toucher que les notes qui changent
  let ctmCache = null;     // cache getScreenCTM() invalidé sur changement de vue/viewport
  let ctmKey = '';
  let windowRange = null;  // null = toutes les pages ; sinon { from, to }
  let windowKey = 'all';   // évite de retrier les calques si la plage est la même
  let pageCount = 1;       // pages contenant du son : seul compte le schéma v6
  let matrixPageCount = 1; // pages dessinées : contenu + une réserve complète
  let tempo = 120;
  let currentScore = null;
  let currentGeom = layoutInfo({ visibleTracks: [1] });
  let currentLayoutId = 'landscape';
  let staticKey = '';
  let currentNumbering = buildBarNumbering(DEFAULT_SCORE, layoutInfo({ visibleTracks: [1] }));

  // Les calques fixes ne sont reconstruits que quand le nombre de pages ou la
  // géométrie change ; le rendu courant garde sinon le champ d'édition inline.
  function rebuildStatic(pages, geom, spans = []) {
    const spec = specOf(geom);
    const spanKey = (spans ?? []).map(s =>
      `${s.id}:${spanOwner(s)}:${s.startBeat}:${s.endBeat}:${s.direction}`).join('|');
    const key = `${pages}:${spec.id}:${geom.layout}:${geom.systems}`
      + `:${(geom.trackIds ?? []).join(',')}:${spanKey}`;
    if (key === staticKey) return;
    staticKey = key;
    matrixPageCount = pages;
    const viewTransform = transformFor(geom);
    const pageStep = geom.pageHeight ?? PAGE_STEP;
    const width = spec.view.width;
    const height = spec.view.height;
    // Le fond métal déborde largement : à 25 % la viewBox sort des limites de la
    // page, et le déplacement en deux axes ne doit jamais découvrir de blanc.
    surface.setAttribute('x', (-2 * width).toFixed(4));
    surface.setAttribute('y', (-2 * pageStep).toFixed(4));
    surface.setAttribute('width', (5 * width).toFixed(4));
    surface.setAttribute('height', ((pages + 4) * pageStep).toFixed(4));
    // Chaque feuille est posée sur la table, avec son ombre et son cadre, puis
    // les calques musicaux sont dessinés par-dessus. Feuille, cadre et numéro
    // sont déjà en coordonnées page : contrairement à la grille, ils ne reçoivent
    // jamais le transform de mise à l'échelle (sinon le portrait les décalerait).
    sheetsLayer.innerHTML = pagesMarkup(pages, () => {
      const w = (width - 2 * SHEET_INSET).toFixed(4);
      const h = (height - 2 * SHEET_INSET).toFixed(4);
      return `<rect class="paper-sheet" x="0" y="0" `
        + `width="${width.toFixed(4)}" height="${height.toFixed(4)}"/>`
        + `<rect class="page-shadow" x="${(SHEET_INSET + 2).toFixed(4)}" `
        + `y="${(SHEET_INSET + 2).toFixed(4)}" width="${w}" height="${h}"/>`
        + `<rect class="page-frame" x="${SHEET_INSET}" y="${SHEET_INSET}" `
        + `width="${w}" height="${h}"/>`;
    }, null, pageStep);
    numbersLayer.innerHTML = pagesMarkup(pages, p =>
      `<text class="page-number" x="${SHEET_INSET + 9}" `
      + `y="${SHEET_INSET + 16}">${p + 1}</text>`, null, pageStep);
    gridLayer.innerHTML = pagesMarkup(pages, p => gridMarkup(geom.systems, spec,
      spanBoundaryIntervals(spans, geom, p, geom.systems), geom),
      viewTransform, pageStep);
    blancLayer.innerHTML = pagesMarkup(pages, () => blancMarkup(geom.systems, spec, geom),
      viewTransform, pageStep);
  }

  // Le document complet reste dans le DOM, mais seules les pages croisées par
  // la viewBox sont peintes : c'est ce qui évite de repeindre des milliers de
  // nœuds à chaque frame. La règle CSS est portée par #score.
  function applyWindow() {
    let keep = null;
    if (windowRange) {
      keep = new Set();
      for (let p = windowRange.from; p <= windowRange.to; p++) keep.add(p);
    }
    if (!keep) {
      for (const el of svg.querySelectorAll('.off-window')) el.classList.remove('off-window');
      return;
    }
    for (const layer of [sheetsLayer, numbersLayer, textLayer, gridLayer, blancLayer,
      barNumbersLayer, measureLayer, labelsLayer, barlinesLayer,
      subdivisionsLayer, ghostLayer]) {
      for (const g of layer.querySelectorAll(':scope > .page[data-page]')) {
        g.classList.toggle('off-window', !keep.has(Number(g.dataset.page)));
      }
    }
    for (const layer of [chordsLayer, notesLayer, endsLayer]) {
      for (const el of layer.children) {
        el.classList.toggle('off-window', !keep.has(Number(el.dataset.page)));
      }
    }
  }

  return {
    render(score, selection = null, hoveredId = null, view = {}) {
      // Accepte un Set de clés, le retour de editor.selection ({notes, ends, ...}),
      // un tableau de clés, ou l'ancien appel avec un simple id de note.
      const selected = selectedFor(selection);
      // v227 : filtres d'affichage de session (classe sur #score, jamais sur
      // les calques : l'impression clone les calques sans cette classe).
      svg.classList.toggle('hide-chords', view.showChords === false);
      svg.classList.toggle('hide-rest', view.showRest === false);
      const trackIds = view.visibleTracks?.length
        ? [...view.visibleTracks]
        : (score.tracks ?? DEFAULT_SCORE.tracks).map(t => t.id);
      const visible = new Set(trackIds);
      const visibleNotes = score.notes.filter(n => visible.has(n.trackId ?? 1));
      const visibleArcs = (score.arcs ?? []).filter(a => visible.has(a.trackId ?? 1));
      const visibleChords = (score.chords ?? []).filter(c => visible.has(c.trackId ?? 1));
      const visibleSpans = (score.octaveSpans ?? [])
        .filter(s => visible.has(spanOwner(s)));
      const trackColor = id => (score.tracks ?? DEFAULT_SCORE.tracks)
        .find(t => t.id === id)?.color ?? '#000000';
      const geom = layoutInfo({ ...view, layoutId: score.layout ?? 'landscape',
        visibleTracks: trackIds }, score);
      if (geom.layoutId !== currentLayoutId) {
        currentLayoutId = geom.layoutId;
        const { width, height } = geom.spec.view;
        svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      }
      const project = (beat, trackId) => geom.layout === 'coupled'
        ? splitCoupled(beat, trackId, geom) : splitFlow(beat, geom.spec);
      const projectEnd = (beat, trackId) => projectEndBeat(beat, trackId, geom);
      currentGeom = geom;
      const measure = measureAt(score, 0);
      const tempo = tempoAt(score, 0);
      const measureMarks = Array.isArray(score.measures) ? [...score.measures].sort((a,b)=>a.beat-b.beat) : [];
      const tempoMarks = Array.isArray(score.tempos) ? [...score.tempos].sort((a,b)=>a.beat-b.beat) : [];
      const measureBeat = measureMarks.length ? measureMarks[0].beat : 0;
      const tempoBeat = tempoMarks.length ? tempoMarks[0].beat : 0;
      currentScore = score;
      // Les pages suivent les pistes visibles et leur projection : en vue
      // couplée, 99 beats/page avec deux instruments ; en Partie, 165.
      pageCount = scorePageCount({ ...score, notes: visibleNotes,
        arcs: visibleArcs, chords: visibleChords }, 0, geom);
      // La page blanche de réserve porte elle aussi la matrice du bigram :
      // c'est un retour à la ligne, pas une page spéciale sans grille.
      const matrixPages = pageCount + 1;
      rebuildStatic(matrixPages, geom, visibleSpans);
      currentNumbering = buildBarNumbering(score, geom, matrixPages);
      const viewTransform = transformFor(geom);
      const pageStep = flowPageStep(geom);
      const arcOptions = { pageStep, project, spec: geom.spec, geom };
      for (const layer of [spansLayer, arcsLayer, ghostLayer,
        chordsLayer, notesLayer, endsLayer]) {
        setFlowTransform(layer, geom);
      }
      // Ne pas écraser le champ d'édition inline pendant une saisie.
      if (!measureLayer.querySelector('foreignObject')) {
        measureLayer.innerHTML = pagesMarkup(matrixPages,
          p => measureMarkupForPage(score, p, geom, selected),
          viewTransform, geom.pageHeight);
      }
      labelsLayer.innerHTML = pagesMarkup(matrixPages,
        () => trackLabelsMarkup(score, geom), viewTransform, geom.pageHeight);
      const barPages = Array.from({ length: matrixPages }, (_, p) =>
        barMarkup(score, p, geom, currentNumbering));
      barlinesLayer.innerHTML = pagesMarkup(matrixPages,
        p => barPages[p].lines, viewTransform, geom.pageHeight);
      barNumbersLayer.innerHTML = pagesMarkup(matrixPages,
        p => barPages[p].numbers, viewTransform, geom.pageHeight);
      subdivisionsLayer.innerHTML = pagesMarkup(matrixPages,
        p => subdivisionsMarkup(score, p, geom), viewTransform, geom.pageHeight);
      arcsLayer.innerHTML = visibleArcs.map(arc => {
        // Chaque arc garde sa référence de flux native : la projection vers la
        // vue affichée ne modifie jamais ses segments stockés.
        const storage = arcStorageSpec(score, arc);
        return arcMarkup(arc, { ...arcOptions, spec: storage, fromSpec: storage,
          selected: selected.has(`a:${arc.id}`),
          color: trackColor(arc.trackId ?? 1) });
      }).join('');
      spansLayer.innerHTML = visibleSpans.map(span =>
        octaveSpanMarkup(span, geom, pageStep, selected)).join('');
      ghostLayer.innerHTML = ghostNotesMarkup(score, visibleNotes, geom, project, pageStep);

      // Symboles d'accords : le bord gauche du carré racine tombe exactement
      // sur la colonne du beat, centré sur la rangée du MIDI (variante blanc /
      // noir dérivée du La de la piste, comme pour les têtes de note).
      const chordElements = new Map([...chordsLayer.children]
        .filter(el => el.classList.contains('chord'))
        .map(el => [Number(el.dataset.id), el]));
      const seenChords = new Set();
      for (const c of visibleChords) {
        const { page, system, time } = project(c.beat, c.trackId ?? 1);
        const x = noteX(time).toFixed(4);
        const la = geom.laMidis?.[system] ?? score.laMidi;
        const y = (noteY(c.midi, system, la, geom.systems,
          octaveShiftAt(score.octaveSpans, c.beat, c.trackId ?? 1), geom) + page * pageStep).toFixed(4);
        const glyph = chordGlyphId(c.quality, !isBlack(c.midi, la));
        const cls = ['chord', selected.has(`c:${c.id}`) ? 'selected' : ''].filter(Boolean).join(' ');
        const track = c.trackId ?? 1;
        const transform = `translate(${x},${y})`;
        const title = `accord ${c.quality} · ${octaveName(c.midi)} · M=${currentNumbering.numberAt(c.beat)} · `
          + `T=${displayTime(time)}${page ? ` · page ${page + 1}` : ''}`
          + `${(score.tracks?.length ?? 0) > 1 ? ` · piste ${track}` : ''}`;
        let el = chordElements.get(c.id);
        if (!el) {
          el = document.createElementNS('http://www.w3.org/2000/svg', 'g');
          const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
          const hit = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
          hit.setAttribute('class', 'hit');
          hit.setAttribute('x', '0');
          hit.setAttribute('y', String(-CHORD_HALF_HEIGHT));
          hit.setAttribute('width', String(CHORD_TOTAL_WIDTH));
          hit.setAttribute('height', String(CHORD_HALF_HEIGHT * 2));
          const t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
          el.append(use, hit, t);
          chordsLayer.appendChild(el);
          chordElements.set(c.id, el);
        }
        if (el.getAttribute('class') !== cls) el.setAttribute('class', cls);
        if (el.dataset.id !== String(c.id)) el.dataset.id = String(c.id);
        if (el.dataset.page !== String(page)) el.dataset.page = String(page);
        if (el.dataset.trackId !== String(track)) el.dataset.trackId = String(track);
        if (el.getAttribute('transform') !== transform) el.setAttribute('transform', transform);
        const use = el.firstElementChild;
        const href = `#${glyph}`;
        if (use && use.getAttribute('href') !== href) use.setAttribute('href', href);
        const titleEl = el.querySelector('title');
        if (titleEl && titleEl.textContent !== title) titleEl.textContent = title;
        seenChords.add(c.id);
      }
      for (const [id, el] of chordElements) {
        if (!seenChords.has(id)) el.remove();
      }
      let chordCursor = chordsLayer.firstElementChild;
      for (const c of visibleChords) {
        const el = chordElements.get(c.id);
        if (!el) continue;
        if (chordCursor !== el) chordsLayer.insertBefore(el, chordCursor);
        else chordCursor = chordCursor.nextElementSibling;
      }

      // Rendu incrémental des notes : on réconcilie par id pour éviter de
      // détruire/recréer tout le calque à chaque refresh (édition, sélection).
      // Cas courant (survol/sélection/lecture) : mêmes ids, on ne fait que
      // mettre à jour classes/transform/title. Ajout/suppression : rebuild ciblé.
      const existingNotes = new Map([...notesLayer.children]
        .filter(el => el.classList.contains('note'))
        .map(el => [Number(el.dataset.id), el]));
      const sameIds = existingNotes.size === visibleNotes.length
        && visibleNotes.every(n => existingNotes.has(n.id));
      if (!sameIds) {
        // Rebuild complet du calque notes (cas édition structurelle).
        notesLayer.innerHTML = visibleNotes.map(n => {
          const { page, system, time } = project(n.beat, n.trackId ?? 1);
          const x = noteX(time).toFixed(4);
          const la = geom.laMidis?.[system] ?? score.laMidi;
          const y = (noteY(n.midi, system, la, geom.systems,
            octaveShiftAt(score.octaveSpans, n.beat, n.trackId ?? 1), geom) + page * pageStep).toFixed(4);
          const cls = ['note', selected.has(`n:${n.id}`) ? 'selected' : '', n.id === hoveredId ? 'hover' : '',
            activeIds.has(n.id) ? 'active' : ''].filter(Boolean).join(' ');
          const glyph = isBlack(n.midi, la) ? 'note-black' : 'note-white';
          const local = measureAt(score, n.beat);
          const spec = geom.spec;
          const track = n.trackId ?? 1;
          return `<g class="${cls}" data-id="${n.id}" data-page="${page}" data-track-id="${track}" `
               + `transform="translate(${x},${y})">
            <use href="#${glyph}"/>
            <circle class="hit" r="4.8"/>
            <title>${octaveName(n.midi)} · M=${currentNumbering.numberAt(n.beat)} · `
               + `T=${displayTime(time)} · Sbv=${subdivisionNumber(time, local.subdivision)} · `
               + `système ${system + 1}${page ? ` · page ${page + 1}` : ''}`
               + `${(score.tracks?.length ?? 0) > 1 ? ` · piste ${track}` : ''}</title>
          </g>`;
        }).join('');
        noteElements = new Map([...notesLayer.children]
          .filter(el => el.classList.contains('note'))
          .map(el => [Number(el.dataset.id), el]));
      } else {
        for (const n of visibleNotes) {
          const { page, system, time } = project(n.beat, n.trackId ?? 1);
          const x = noteX(time).toFixed(4);
          const la = geom.laMidis?.[system] ?? score.laMidi;
          const y = (noteY(n.midi, system, la, geom.systems,
            octaveShiftAt(score.octaveSpans, n.beat, n.trackId ?? 1), geom) + page * pageStep).toFixed(4);
          const cls = ['note', selected.has(`n:${n.id}`) ? 'selected' : '', n.id === hoveredId ? 'hover' : '',
            activeIds.has(n.id) ? 'active' : ''].filter(Boolean).join(' ');
          const glyph = isBlack(n.midi, la) ? 'note-black' : 'note-white';
          const local = measureAt(score, n.beat);
          const spec = geom.spec;
          const track = n.trackId ?? 1;
          const transform = `translate(${x},${y})`;
          const title = `${octaveName(n.midi)} · M=${currentNumbering.numberAt(n.beat)} · `
               + `T=${displayTime(time)} · Sbv=${subdivisionNumber(time, local.subdivision)} · `
               + `système ${system + 1}${page ? ` · page ${page + 1}` : ''}`
               + `${(score.tracks?.length ?? 0) > 1 ? ` · piste ${track}` : ''}`;
          const el = existingNotes.get(n.id);
          if (!el) continue;
          if (el.getAttribute('class') !== cls) el.setAttribute('class', cls);
          if (el.dataset.page !== String(page)) el.dataset.page = String(page);
          if (el.dataset.trackId !== String(track)) el.dataset.trackId = String(track);
          if (el.getAttribute('transform') !== transform) el.setAttribute('transform', transform);
          const use = el.firstElementChild;
          const href = `#${glyph}`;
          if (use && use.getAttribute('href') !== href) use.setAttribute('href', href);
          const titleEl = el.querySelector('title');
          if (titleEl && titleEl.textContent !== title) titleEl.textContent = title;
        }
        noteElements = existingNotes;
      }

      // Rendu incrémental des chevrons de fin.
      const seenEnds = new Set();
      const endElements = new Map([...endsLayer.children]
        .filter(el => el.classList.contains('note-end'))
        .map(el => [Number(el.dataset.endOf), el]));
      for (const n of visibleNotes) {
        if (!Number.isFinite(n.endBeat)) continue;
        const { page, system, time } = projectEnd(n.endBeat, n.trackId ?? 1);
        const x = noteX(time).toFixed(4);
        const la = geom.laMidis?.[system] ?? score.laMidi;
        const y = (noteY(n.midi, system, la, geom.systems,
          octaveShiftAt(score.octaveSpans, n.beat, n.trackId ?? 1), geom) + page * pageStep).toFixed(4);
        const endClass = ['note-end', selected.has(`e:${n.id}`) ? 'selected' : ''].filter(Boolean).join(' ');
        const track = n.trackId ?? 1;
        const transform = `translate(${x},${y})`;
        const title = `fin de ${octaveName(n.midi)} · beat ${n.endBeat}`;
        let el = endElements.get(n.id);
        if (!el) {
          el = document.createElementNS('http://www.w3.org/2000/svg', 'g');
          const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
          use.setAttribute('href', '#end-glyph');
          const hit = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
          hit.setAttribute('class', 'hit');
          hit.setAttribute('x', '-6.2');
          hit.setAttribute('y', '-3.4');
          hit.setAttribute('width', '6.8');
          hit.setAttribute('height', '6.8');
          hit.setAttribute('rx', '1.4');
          const t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
          el.append(use, hit, t);
          endsLayer.appendChild(el);
          endElements.set(n.id, el);
        }
        if (el.getAttribute('class') !== endClass) el.setAttribute('class', endClass);
        if (el.dataset.endOf !== String(n.id)) el.dataset.endOf = String(n.id);
        if (el.dataset.page !== String(page)) el.dataset.page = String(page);
        if (el.dataset.trackId !== String(track)) el.dataset.trackId = String(track);
        if (el.getAttribute('transform') !== transform) el.setAttribute('transform', transform);
        const titleEl = el.querySelector('title');
        if (titleEl && titleEl.textContent !== title) titleEl.textContent = title;
        seenEnds.add(n.id);
      }
      for (const [id, el] of endElements) {
        if (!seenEnds.has(id)) el.remove();
      }
      let endCursor = endsLayer.firstElementChild;
      for (const n of visibleNotes) {
        if (!Number.isFinite(n.endBeat)) continue;
        const el = endElements.get(n.id);
        if (!el) continue;
        if (endCursor !== el) endsLayer.insertBefore(el, endCursor);
        else endCursor = endCursor.nextElementSibling;
      }
      // Textes de page : coordonnées page (sans transform de grille), au-dessus
      // des notes. On préserve le champ d'édition inline pendant la saisie.
      if (!textLayer.querySelector('foreignObject')) {
        textLayer.innerHTML = pagesMarkup(matrixPages,
          p => pageTextMarkup(p, score, geom, selected), null, geom.pageHeight);
      }
      applyWindow();
    },

    // Aperçu d'un arc en cours de déploiement (avant validation).
    setArcDraft(draft, color = null, projection = null) {
      const project = typeof projection === 'function' ? projection
        : currentGeom.layout === 'coupled'
          ? (beat, trackId) => splitCoupled(beat, trackId, currentGeom) : null;
      setFlowTransform(draftLayer, currentGeom);
      const storage = currentScore && draft
        ? arcStorageSpec(currentScore, draft) : currentGeom.spec;
      draftLayer.innerHTML = draft
        ? arcMarkup(draft, { draft: true, color, project,
          pageStep: flowPageStep(currentGeom), spec: storage,
          fromSpec: storage, geom: currentGeom }) : '';
    },

    // Fenêtre de rendu : une page (avec sa réserve), une plage { from, to },
    // un tableau d'indices, ou `null` pour tout le flux. Le zoom envoie la
    // plage visible, ce qui garde le fenêtrage utile sur les gros fichiers.
    setWindow(page) {
      let next = null;
      if (Number.isFinite(page)) {
        const from = Math.max(0, Math.floor(page));
        next = { from, to: from + 1 };
      } else if (Array.isArray(page) && page.length) {
        const values = page.map(Number).filter(Number.isFinite);
        if (values.length) {
          next = { from: Math.max(0, Math.floor(Math.min(...values))),
            to: Math.max(0, Math.floor(Math.max(...values))) };
        }
      } else if (page && Number.isFinite(Number(page.from))) {
        const from = Math.max(0, Math.floor(Number(page.from)));
        const to = Math.max(from, Math.floor(Number(page.to ?? page.from)));
        next = { from, to };
      }
      const key = next ? `${next.from}:${next.to}` : 'all';
      if (key === windowKey) return false;
      windowKey = key;
      windowRange = next;
      applyWindow();
      return true;
    },

    // Zoom (v22) : la viewBox est la seule source de vérité pour la vue.
    // render() ne la réécrit jamais, ce qui permet de zoomer sans redessiner.
    setViewBox(view) {
      const fmt = value => String(Number(value.toFixed(6)));
      svg.setAttribute('viewBox',
        `${fmt(view.x)} ${fmt(view.y)} ${fmt(view.width)} ${fmt(view.height)}`);
    },

    // Cache du CTM écran→SVG : invalide quand la vue ou le viewport change.
    screenCTM() {
      const r = svg.getBoundingClientRect?.();
      const key = `${svg.getAttribute('viewBox') || ''}|${r?.left ?? 0}|${r?.top ?? 0}|${r?.width ?? 0}|${r?.height ?? 0}|${window.scrollX || 0}|${window.scrollY || 0}`;
      if (key !== ctmKey || !ctmCache) {
        ctmKey = key;
        ctmCache = svg.getScreenCTM?.() ?? null;
      }
      return ctmCache;
    },

    setMarquee(rect) {
      if (!rect) { marquee.style.display = 'none'; return; }
      const x = Math.min(rect.x1, rect.x2);
      const y = Math.min(rect.y1, rect.y2);
      marquee.setAttribute('x', x.toFixed(4));
      marquee.setAttribute('y', y.toFixed(4));
      marquee.setAttribute('width', Math.abs(rect.x2 - rect.x1).toFixed(4));
      marquee.setAttribute('height', Math.abs(rect.y2 - rect.y1).toFixed(4));
      marquee.style.display = '';
    },

    setPlayPosition(position) {
      if (!position) { playhead.style.display = 'none'; return; }
      playhead.style.display = '';
      // Un seul beat absolu, mais un miroir par système occupé en vue couplée :
      // Piano et Guitare restent alignés sur la même colonne.
      const transform = transformFor(currentGeom);
      const pageStep = currentGeom.pageHeight ?? PAGE_STEP;
      const segments = currentGeom.layout === 'coupled'
        ? currentGeom.trackIds.map(trackId => {
          const at = splitCoupled(position.beat, trackId, currentGeom);
          const ys = systemRedYs(currentGeom.systems, currentGeom.spec, currentGeom);
          const { scale = 1, tx = 0, ty = 0 } = transform ?? {};
          return {
            x: tx + scale * noteX(drawTime(at.time, currentGeom.spec)),
            top: at.page * pageStep + ty + scale * ys[at.system],
            bottom: at.page * pageStep + ty + scale * ys[at.system + 1]
          };
        })
        : (() => {
          const at = splitFlow(position.beat, currentGeom.spec);
          const { scale = 1, tx = 0, ty = 0 } = transform ?? {};
          // Les bornes reçues incluent déjà l'offset de page. On le retire
          // avant d'appliquer la transformation du calque : la tête suit ainsi
          // exactement les notes et la grille, y compris en page portrait.
          const localTop = position.top - at.page * pageStep;
          const localBottom = position.bottom - at.page * pageStep;
          return [{
            x: tx + scale * noteX(drawTime(at.time, currentGeom.spec)),
            top: at.page * pageStep + ty + scale * localTop,
            bottom: at.page * pageStep + ty + scale * localBottom
          }];
        })();
      segments.forEach(({ x, top, bottom }, index) => {
        let pair = playheadSegments[index];
        if (!pair) {
          const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          line.setAttribute('class', 'playhead');
          const hit = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          hit.setAttribute('class', 'playhead-hit');
          playhead.append(line, hit);
          pair = { line, hit };
          playheadSegments.push(pair);
        }
        for (const el of [pair.line, pair.hit]) {
          el.style.display = '';
          el.setAttribute('x1', x.toFixed(4));
          el.setAttribute('x2', x.toFixed(4));
          el.setAttribute('y1', top.toFixed(4));
          el.setAttribute('y2', bottom.toFixed(4));
        }
      });
      for (let i = segments.length; i < playheadSegments.length; i++) {
        playheadSegments[i].line.style.display = 'none';
        playheadSegments[i].hit.style.display = 'none';
      }
      playheadLine = playheadSegments[0].line;
      playheadHit = playheadSegments[0].hit;
      const activeIdx = Math.max(0, currentGeom.trackIds.indexOf(currentScore?.activeTrackId ?? 1));
      playheadTop = segments[activeIdx]?.top ?? segments[0]?.top ?? 0;
    },

    setSubdivisionsVisible(visible) {
      subdivisionsLayer.style.display = visible ? '' : 'none';
    },

    setMeasureNumbersVisible(visible) {
      barNumbersLayer.classList.toggle('show-measure-numbers', !!visible);
    },

    setPageNumbersVisible(visible) {
      numbersLayer.classList.toggle('show-page-numbers', !!visible);
    },

    setActive(ids) {
      const next = new Set(ids ?? []);
      // Seules les notes qui changent d'état sont touchées : avec un gros
      // fichier, reparcourir tout le calque à chaque frame coûte plusieurs ms.
      for (const id of activeIds) {
        if (!next.has(id)) noteElements.get(id)?.classList.remove('active');
      }
      for (const id of next) {
        if (!activeIds.has(id)) noteElements.get(id)?.classList.add('active');
      }
      activeIds = next;
    },

    setCursor(point, options = {}) {
      if (!point) {
        cursor.style.display = 'none';
        if (cursorGuide) cursorGuide.style.display = 'none';
        return;
      }
      cursor.style.display = '';
      const at = Number.isFinite(point.time) && Number.isFinite(point.system)
        ? point
        : currentGeom.layout === 'coupled'
          ? splitCoupled(point.beat, point.trackId ?? currentGeom.trackIds[0], currentGeom)
          : splitFlow(point.beat, currentGeom.spec);
      const pageStep = currentGeom.pageHeight ?? PAGE_STEP;
      const la = currentGeom.laMidis?.[at.system] ?? point.laMidi ?? 69;
      // Trait d'hexagramme : uniquement les 4 lignes noires invisibles
      // (To/Na/Fa/So). La (rang 0) et Ko (rang 6) sont déjà tracées.
      const rank = rankOf(point.midi ?? 0, la);
      const showLine = Number.isFinite(point.midi) && rank % 2 === 0 && rank % 6 !== 0;
      for (const line of cursorLines) line.style.display = showLine ? '' : 'none';
      const shift = octaveShiftAt(currentScore?.octaveSpans,
        point.beat ?? at.beat ?? 0, point.trackId ?? 1);
      const flowY = noteY(point.midi, at.system, la,
        currentGeom.systems, shift, currentGeom) + (at.page ?? 0) * pageStep;
      const transform = transformFor(currentGeom);
      const coupled = Boolean(transform);
      const { scale = 1, tx = 0, ty = 0 } = transform ?? {};
      const x = coupled
        ? tx + scale * noteX(drawTime(at.time, currentGeom.spec))
        : noteX(drawTime(at.time, currentGeom.spec));
      const y = coupled
        ? (at.page ?? 0) * pageStep + ty + scale * (flowY - (at.page ?? 0) * pageStep)
        : flowY;
      cursor.setAttribute('transform', `translate(${x.toFixed(4)},${y.toFixed(4)})`);
      // Les deux bras suivent le pointeur réel (pas la colonne accrochée) pour
      // rester centrés sous la souris, avec un vide au milieu pour ne pas masquer
      // le point d'écriture sur un beat/subdivision.
      if (cursorLines.length) {
        const pointerViewX = Number.isFinite(point.pointerX) ? point.pointerX : x;
        const dx = pointerViewX - x;
        for (const line of cursorLines) {
          const baseX1 = line.classList.contains('cursor-line-left') ? -CURSOR_LINE.half : CURSOR_LINE.gap;
          const baseX2 = line.classList.contains('cursor-line-left') ? -CURSOR_LINE.gap : CURSOR_LINE.half;
          line.setAttribute('x1', (dx + baseX1).toFixed(4));
          line.setAttribute('x2', (dx + baseX2).toFixed(4));
        }
      }

      const guide = !!options.guide;
      const guideTime = options.guideTime;
      const guideFlowX = options.guideFlowX;
      if (!guide || !Number.isFinite(guideTime) || !Number.isFinite(guideFlowX) || !cursorGuide || !cursorGuideLine) {
        if (cursorGuide) cursorGuide.style.display = 'none';
      } else {
        const leftFlow = noteX(drawTime(guideTime, currentGeom.spec));
        const rightFlow = Number(guideFlowX);
        const left = coupled ? tx + scale * leftFlow : leftFlow;
        const right = coupled ? tx + scale * rightFlow : rightFlow;
        if (right > left + 1e-6) {
          cursorGuide.style.display = '';
          cursorGuideLine.setAttribute('x1', left.toFixed(4));
          cursorGuideLine.setAttribute('x2', right.toFixed(4));
          cursorGuideLine.setAttribute('y1', y.toFixed(4));
          cursorGuideLine.setAttribute('y2', y.toFixed(4));
        } else {
          cursorGuide.style.display = 'none';
        }
      }
    },

    // Tempo affiché près de la mesure. La valeur vient du score (repère 0) ;
    // setTempo reste l'API utilisée par le séquenceur pour la synchroniser.
    setTempo(value) {
      tempo = clampTempo(Math.max(30, Math.min(300, Number(value) || 120)));
      for (const node of measureLayer.querySelectorAll('[data-tempo-role="bpm"]')) {
        node.textContent = `BPM=${formatBpm(tempo)}`;
      }
      return tempo;
    },
    get tempo() { return currentScore ? tempoAt(currentScore, 0) : tempo; },

    // Numéro de mesure réel, calculé sur les barres dessinées. Permet au statut
    // et aux boutons M/BPM de rester cohérents après un changement de mesure.
    measureNumberAt(beat) { return currentNumbering.numberAt(beat); },
    measureStartAt(beat) { return currentNumbering.startAt(beat); },

    // Hauteur du document SVG : une page par 595,28 unités. Le zoom s'en sert
    // pour borner sa viewBox au flux entier, pas à la seule première page.
    get documentHeight() { return pageCount * (currentGeom.pageHeight ?? PAGE_STEP); },
    get pageCount() { return pageCount; },
    get matrixPageCount() { return matrixPageCount; },
    get playheadTop() { return playheadTop; }
  };
}
