// Lecture SMF (Standard MIDI File) : on isole d'abord la piste de direction.
// Le beat Bigram reste rationnel : un tick est converti en nombre d'unités de
// la signature courante (croche pour /8, blanche pour /2…), jamais arrondi à
// la quarte. Le tempo MIDI (microsecondes par quarte) est converti dans cette
// même unité, de sorte que la durée absolue soit exactement conservée.

import {
  MEASURE, flowCap, layoutInfo, octaveShiftAt, trackFlowGeometry, laForTrack
} from '../core/geometry.js?v=226';
import {
  addNote, ensureTrack, scoreSpec, setMeasure, setTempoMark, clampVelocity,
  beginNoteCache, endNoteCache, noteCacheTouch, snapToSubdivision,
  reflowTrackRegister
} from '../core/score.js?v=226';
import {
  placeArcsNearNotes, syncArcSegments, applyDefaultNumberOffset,
  arcStorageSpec
} from '../core/arcs.js?v=226';
import { detectArcs, applyArcs } from './arcDetection.js?v=226';

const DEFAULT_TEMPO_MICROS = 500000;
const DEFAULT_EXPONENT = 2; // 4/4
const BIGRAM_SUBDIVISION = 2;

// La division du temps se déduit des attaques, pas de la seule signature :
// deux attaques distinctes qui tomberaient sur la même case prouvent que la
// grille est trop grossière. On ne considère que les subdivisions binaires
// (2, 4, 8) : une mesure Bigram ne peut pas être /3, /5, /6 ou /7. Les rapports
// non puissances de 2 (triolets…) restent hors grille : ils relèvent d'un arc
// de division, pas d'une subdivision (v223 ; Kurt Milestones en 4/4 + triolets
// s'importait auparavant en 4/6 sans aucun arc).
export function subdivisionFromOnsets(onsets, fallback = BIGRAM_SUBDIVISION) {
  const fractions = (onsets ?? []).map(n =>
    Number.isFinite(n?.num) && Number.isFinite(n?.den) && n.den > 0
      ? { num: n.num, den: n.den }
      : fraction(Math.round((Number(n?.beat) || 0) * 1e6), 1e6))
    .filter(f => f.den > 0);
  if (fractions.length < 2) return fallback;
  const floor = Math.max(1, fallback);
  for (const sub of [2, 4, 8]) {
    if (sub < floor || sub > MEASURE.maxSubdivision) continue;
    if (fractions.every(f => (f.num * sub) % f.den === 0)) return sub;
  }
  return fallback;
}

// Un tick vaut unitNum / (division × unitDen) beats Bigram dans la signature
// courante. Un triolet à 256 ppq est écrit 85 ticks au lieu de 85,333 : l'écart
// maximal est un demi-tick. On garde une marge de 0,01 tick pour l'arrondi.
//
// Plancher de round-trip : une partition passée par PhotoScore, exportée MIDI
// puis réimportée dans une DAW (Pro Tools) ressort avec des triolets décalés de
// ±12/13 ticks à 9600 ppq, soit 0,00135 beat : 25 fois un demi-tick. À ce
// seuil, `detectArcs()` ne trouvait pas d'arc et les attaques s'empilaient sur
// la grille binaire. 0,005 beat (1/200 de temps) absorbe cet artefact de
// conversion, pas une imprecision d'interprétation : il reste 25 fois plus
// serré qu'un 1/12 de temps et n'affecte que les divisions 3/5/7 arrondies au
// tick (voir ROUNDED_DIVISIONS dans arcDetection.js).
const MIDI_ROUNDTRIP_FLEX = 0.005;

function importTolerance(conductor) {
  let tickBeat = 0;
  for (const mark of conductor?.measures ?? []) {
    const scale = (Number(mark?.unitNum) || 1)
      / ((Number(conductor?.ticksPerQuarter) || 480) * (Number(mark?.unitDen) || 1));
    if (Number.isFinite(scale) && scale > tickBeat) tickBeat = scale;
  }
  return Math.max(0.51 * tickBeat, MIDI_ROUNDTRIP_FLEX);
}

// Une attaque est « gridable » si une grille binaire (2, 4 ou 8) la contient
// exactement. Les triolets tickés (85/256) et les attaques jouées au feeling
// n'en font pas partie : elles relèvent des arcs, pas de la mesure.
const fitsGrid = (beat, sub) => {
  const scaled = Number(beat) * sub;
  return Number.isFinite(scaled)
    && Math.abs(scaled - Math.round(scaled)) < 1e-9;
};
const gridable = beat => [2, 4, 8].some(sub => fitsGrid(beat, sub));

// Deux attaques distinctes qui tombent sur la même case prouvent que la grille
// est trop grossière. Les hauteurs identiques (accord) ne comptent pas.
function collidingCells(beats, sub) {
  const cells = new Set();
  for (const beat of beats) {
    const cell = Math.round(beat * sub);
    if (cells.has(cell)) return true;
    cells.add(cell);
  }
  return false;
}

// Une collision résiduelle (par exemple 1,75 et 2 sur une grille /2) exige de
// finer la mesure d'un cran. Mais si la région possède déjà des arcs dont la
// division est précisément le cran suivant, ce sont ces arcs — pas la mesure —
// qui commandent le snap : Beethoven garde ses 13 arcs /4 et sa mesure /2.
function refineSubdivisions(conductor, score, specs) {
  const regions = conductor?.measures ?? [];
  const events = conductor?.noteEvents ?? [];
  for (const mark of regions) {
    const nextTick = regions.find(m => m.tick > mark.tick)?.tick
      ?? conductor.endTick;
    const current = Math.max(1, Math.round(mark.subdivision || BIGRAM_SUBDIVISION));
    const next = current * 2;
    if (next > MEASURE.maxSubdivision) continue;
    // `mark.beats` est la longueur d'une mesure, pas celle de la région :
    // une signature posée une fois couvre tout le morceau (Beethoven, 6/8).
    const regionEnd = tickToBeat(conductor, nextTick);
    if (specs.some(a => a.division === next
      && a.endBeat > mark.beat && a.startBeat < regionEnd)) continue;
    const beats = [...new Set(events
      .filter(n => n.type === 'on' && n.tick >= mark.tick && n.tick < nextTick
        && gridable(n.beat))
      .map(n => Math.round(n.beat * 1e6) / 1e6))];
    if (!collidingCells(beats, current) || !beats.every(b => fitsGrid(b, next))) {
      continue;
    }
    mark.subdivision = next;
    let beat = mark.beat;
    let remaining = mark.beats;
    while (remaining > 0) {
      const chunk = Math.min(MEASURE.maxBeats, remaining);
      setMeasure(score, beat, chunk, next);
      beat += chunk;
      remaining -= chunk;
    }
  }
}

function gcd(a, b) {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y) { const r = x % y; x = y; y = r; }
  return x || 1;
}

function fraction(num, den) {
  if (!(den > 0) || !Number.isFinite(num)) return { num: 0, den: 1 };
  const g = gcd(num, den);
  return { num: Math.round(num / g), den: Math.round(den / g) };
}

function addFrac(a, b) {
  return fraction(a.num * b.den + b.num * a.den, a.den * b.den);
}

function tickFraction(tick, tpq, unitNum, unitDen) {
  return fraction(Math.max(0, tick) * unitNum, tpq * unitDen);
}

const round6 = value => Math.round((Number(value) || 0) * 1e6) / 1e6;
// v201 : le BPM du conducteur a la même définition maximale que le score.
const roundBpm = value => Math.round((Number(value) || 0) * 100) / 100;
// Une signature N/2^d compte en croches (d=3) ou en blanches (d=2) : une
// quarte vaut 2^d/4 temps Bigram. C'est ce facteur qui convertit ticks et BPM.
const unitOf = exponent => ({ num: 2 ** Math.max(0, Math.min(8, exponent)), den: 4 });

function readVLQ(bytes, pos) {
  let value = 0;
  for (let i = 0; i < 4; i++) {
    if (pos >= bytes.length) throw new Error('Delta-time MIDI incomplet');
    const byte = bytes[pos++];
    value = (value << 7) | (byte & 0x7f);
    if (!(byte & 0x80)) return { value, next: pos };
  }
  throw new Error('Delta-time MIDI trop long');
}

function readLength(bytes, pos) {
  const read = readVLQ(bytes, pos);
  if (read.next + read.value > bytes.length) throw new Error('Événement MIDI tronqué');
  return { value: read.value, next: read.next };
}

function parseTrack(bytes, trackIndex) {
  const events = [];
  const noteEvents = [];
  let pos = 0;
  let tick = 0;
  let running = null;
  let order = 0;

  while (pos < bytes.length) {
    const delta = readVLQ(bytes, pos);
    tick += delta.value;
    pos = delta.next;
    if (pos >= bytes.length) break;

    let status;
    if (bytes[pos] & 0x80) {
      status = bytes[pos++];
      running = status < 0xf0 ? status : null;
    } else {
      if (running == null) throw new Error('Status MIDI absent');
      status = running;
    }

    if (status === 0xff) {
      if (pos >= bytes.length) throw new Error('Méta-événement MIDI tronqué');
      const type = bytes[pos++];
      const length = readLength(bytes, pos);
      const data = bytes.slice(length.next, length.next + length.value);
      pos = length.next + length.value;
      if (type === 0x51 && data.length >= 3) {
        events.push({ tick, track: trackIndex, order: order++, type: 'tempo',
          microseconds: (data[0] << 16) | (data[1] << 8) | data[2] });
      } else if (type === 0x58 && data.length >= 4) {
        events.push({ tick, track: trackIndex, order: order++, type: 'timeSignature',
          numerator: data[0], exponent: data[1], clocks: data[2],
          thirtySeconds: data[3] });
      } else if (type === 0x2f) {
        break;
      }
      continue;
    }

    if (status === 0xf0 || status === 0xf7) {
      const length = readLength(bytes, pos);
      pos = length.next + length.value;
      continue;
    }

    const high = status & 0xf0;
    const count = high === 0xc0 || high === 0xd0 ? 1 : 2;
    if (pos + count > bytes.length) throw new Error('Événement MIDI tronqué');
    const data = bytes.slice(pos, pos + count);
    pos += count;
    if (high === 0x80 || high === 0x90) {
      const velocity = high === 0x90 ? data[1] : 0;
      noteEvents.push({ tick, track: trackIndex, order: order++,
        type: high === 0x90 && velocity > 0 ? 'on' : 'off',
        channel: status & 0x0f, midi: data[0], velocity });
    }
  }
  return { events, noteEvents, endTick: tick };
}

function headerTag(bytes, at) {
  return bytes[at] === 0x4d && bytes[at + 1] === 0x54
    && bytes[at + 2] === 0x68 && bytes[at + 3] === 0x64;
}
function trackTag(bytes, at) {
  return bytes[at] === 0x4d && bytes[at + 1] === 0x54
    && bytes[at + 2] === 0x72 && bytes[at + 3] === 0x6b;
}

function fractionAtTick(conductor, tick) {
  const list = conductor.measures;
  let mark = list[0];
  for (const m of list) {
    if (m.tick <= tick) mark = m;
    else break;
  }
  return addFrac({ num: mark.num, den: mark.den },
    tickFraction(tick - mark.tick, conductor.ticksPerQuarter,
      mark.unitNum, mark.unitDen));
}

export function parseSmf(input) {
  const bytes = input instanceof Uint8Array
    ? input : new Uint8Array(input);
  if (bytes.length < 14 || !headerTag(bytes, 0)) {
    throw new Error('En-tête MIDI invalide');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = view.getUint16(8);
  const trackCount = view.getUint16(10);
  const division = view.getUint16(12);
  if (format !== 0 && format !== 1) throw new Error('Format MIDI non pris en charge');
  if (division & 0x8000) throw new Error('Division SMPTE non prise en charge');

  let pos = 8 + view.getUint32(4);
  const events = [];
  const noteEvents = [];
  const trackEnds = [];
  for (let i = 0; i < trackCount; i++) {
    if (pos + 8 > bytes.length || !trackTag(bytes, pos)) {
      throw new Error('Piste MIDI invalide');
    }
    const length = view.getUint32(pos + 4);
    if (pos + 8 + length > bytes.length) throw new Error('Piste MIDI tronquée');
    const parsed = parseTrack(bytes.slice(pos + 8, pos + 8 + length), i);
    events.push(...parsed.events);
    noteEvents.push(...parsed.noteEvents);
    trackEnds.push(parsed.endTick);
    pos += 8 + length;
  }

  // Une signature et un tempo au même tick sont tous deux actifs immédiatement :
  // on applique la signature en premier pour convertir le tempo avec la bonne
  // unité de temps.
  const priority = e => e.type === 'timeSignature' ? 0 : e.type === 'tempo' ? 1 : 2;
  events.sort((a, b) => a.tick - b.tick || priority(a) - priority(b)
    || a.track - b.track || a.order - b.order);

  const conductor = {
    format, division, ticksPerQuarter: division, tracks: trackCount,
    endTick: Math.max(0, ...trackEnds),
    measures: [], tempos: [], noteEvents: []
  };
  let originTick = 0;
  let originBeat = { num: 0, den: 1 };
  let unit = unitOf(DEFAULT_EXPONENT);

  for (const ev of events) {
    const delta = tickFraction(ev.tick - originTick, division, unit.num, unit.den);
    const beat = addFrac(originBeat, delta);
    if (ev.type === 'timeSignature') {
      const exponent = Math.max(0, Math.min(8, Number(ev.exponent) || 0));
      const next = unitOf(exponent);
      conductor.measures.push({
        tick: ev.tick, beat: beat.num / beat.den,
        num: beat.num, den: beat.den,
        numerator: ev.numerator, denominator: next.den, exponent,
        clocks: ev.clocks, thirtySeconds: ev.thirtySeconds,
        beats: Math.max(1, Math.round(Number(ev.numerator) || 1)),
        subdivision: BIGRAM_SUBDIVISION,
        unitNum: next.num, unitDen: next.den,
        unitQuarters: next.num / next.den
      });
      originTick = ev.tick;
      originBeat = beat;
      unit = next;
    } else if (ev.type === 'tempo') {
      const quarterBpm = 60000000 / ev.microseconds;
      conductor.tempos.push({
        tick: ev.tick, beat: beat.num / beat.den,
        num: beat.num, den: beat.den,
        microseconds: ev.microseconds,
        quarterBpm: round6(quarterBpm),
        bpm: roundBpm(quarterBpm * unit.num / unit.den),
        unitQuarters: unit.num / unit.den
      });
    }
  }

  if (!conductor.measures.length || conductor.measures[0].beat !== 0) {
    const u = unitOf(DEFAULT_EXPONENT);
    conductor.measures.unshift({
      tick: 0, beat: 0, num: 0, den: 1,
      numerator: 4, denominator: 4, exponent: DEFAULT_EXPONENT,
      clocks: 24, thirtySeconds: 8, beats: 4,
      subdivision: BIGRAM_SUBDIVISION,
      unitNum: u.num, unitDen: u.den, unitQuarters: 1
    });
  }
  if (!conductor.tempos.length || conductor.tempos[0].beat !== 0) {
    const quarterBpm = 60000000 / DEFAULT_TEMPO_MICROS;
    const u = conductor.measures[0];
    conductor.tempos.unshift({
      tick: 0, beat: 0, num: 0, den: 1,
      microseconds: DEFAULT_TEMPO_MICROS, quarterBpm: round6(quarterBpm),
      bpm: roundBpm(quarterBpm * u.unitNum / u.unitDen),
      unitQuarters: u.unitNum / u.unitDen
    });
  }
  conductor.measures.sort((a, b) => a.tick - b.tick);
  conductor.tempos.sort((a, b) => a.tick - b.tick);

  for (const note of noteEvents) {
    const f = fractionAtTick(conductor, note.tick);
    note.num = f.num;
    note.den = f.den;
    note.beat = f.num / f.den;
  }
  // Chaque région de signature reçoit la division la plus fine réellement
  // nécessaire à ses attaques : c'est le conflit de deux notes à la même
  // place qui la révèle, pas l'en-tête de la mesure.
  conductor.measures.forEach(mark => {
    const nextTick = conductor.measures.find(m => m.tick > mark.tick)?.tick
      ?? conductor.endTick;
    const onsets = noteEvents.filter(n => n.type === 'on'
      && n.tick >= mark.tick && n.tick < nextTick);
    const sub = subdivisionFromOnsets(onsets, mark.subdivision);
    // Plusieurs pistes peuvent écrire la même signature au même tick.
    for (const m of conductor.measures) if (m.tick === mark.tick) m.subdivision = sub;
  });
  conductor.noteEvents = noteEvents;
  return conductor;
}

export function tickToBeat(conductor, tick) {
  const f = fractionAtTick(conductor, tick);
  return f.num / f.den;
}

function measureAtTick(conductor, tick) {
  const list = conductor?.measures ?? [];
  let mark = list[0];
  for (const m of list) {
    if (m.tick <= tick) mark = m;
    else break;
  }
  return mark;
}

// Durée d'une subdivision Bigram dans la signature active, en ticks MIDI.
function subdivisionTicks(conductor, tick) {
  const mark = measureAtTick(conductor, tick);
  if (!mark) return conductor.ticksPerQuarter / 2;
  const sub = Math.max(1, Math.round(mark.subdivision || BIGRAM_SUBDIVISION));
  return conductor.ticksPerQuarter * mark.unitDen / (mark.unitNum * sub);
}

// Apparie les attaques et les extinctions par (canal, hauteur). Une note encore
// ouverte à la fin de piste reçoit une queue d'une subdivision : on garde son
// attaque plutôt que de la perdre, même si le fichier n'a pas de note-off final.
export function notesFromSmf(conductor) {
  const events = [...(conductor?.noteEvents ?? [])]
    .sort((a, b) => a.tick - b.tick || (a.order ?? 0) - (b.order ?? 0));
  const usedTracks = [...new Set(events.map(e => e.track))].sort((a, b) => a - b);
  const trackIds = new Map(usedTracks.map((track, i) => [track, i + 1]));
  const active = new Map();
  const notes = [];
  const endTick = conductor?.endTick
    ?? Math.max(0, ...events.map(e => e.tick));
  let on = 0;
  let off = 0;
  let closed = 0;

  const makeNote = (start, end, tail = false) => notes.push({
    trackId: trackIds.get(start.track) ?? 1,
    midi: start.midi,
    tick: start.tick,
    endTick: end,
    beat: start.beat ?? tickToBeat(conductor, start.tick),
    endBeat: tickToBeat(conductor, end),
    velocity: clampVelocity(start.velocity),
    tail
  });

  for (const ev of events) {
    const key = `${ev.channel}:${ev.midi}`;
    if (ev.type === 'on') {
      on++;
      const stack = active.get(key) ?? [];
      stack.push(ev);
      active.set(key, stack);
      continue;
    }
    off++;
    const stack = active.get(key);
    const start = stack?.pop();
    if (start) makeNote(start, ev.tick);
  }

  for (const stack of active.values()) {
    for (const start of stack) {
      makeNote(start, endTick + subdivisionTicks(conductor, endTick), true);
      closed++;
    }
  }

  notes.sort((a, b) => a.beat - b.beat || a.midi - b.midi
    || a.endBeat - b.endBeat);

  // Dans le flux Bigram, une note tient jusqu'à la prochaine attaque de SA
  // piste, quelle que soit sa hauteur : un chevron ne sert qu'à marquer un
  // vrai silence. Les pianos écrivent souvent le note-off quelques ticks avant
  // l'attaque suivante, sans silence musical : on tolère un écart inférieur à
  // une demi-subdivision. Au-delà, le chevron est conservé.
  const nextTicks = new Map();
  let tied = 0;
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i];
    const next = nextTicks.get(note.trackId);
    const tolerance = note.tail ? 0
      : subdivisionTicks(conductor, note.tick) / 2;
    note.tied = !note.tail && Number.isFinite(next)
      && Math.abs(next - note.endTick) <= tolerance + 1e-9;
    if (note.tied) { delete note.endBeat; tied++; }
    nextTicks.set(note.trackId, note.tick);
  }
  return { notes, stats: {
    on, off, closed, tied, tail: closed,
    gapped: notes.length - tied - closed, count: notes.length
  } };
}

// Choix du La d'une piste : on minimise d'abord les notes hors registre, puis
// on centre la plage réelle. La contrebasse s'aligne en bas : son Mi grave doit
// tomber juste au-dessus de la ligne rouge inférieure. Le piano dispose d'un
// octave grave de plus.
function chooseLaMidi(midis, sound = 'piano') {
  if (!midis.length) return 69;
  const min = sound === 'piano' ? -30 : -18;
  const max = 18;
  const low = Math.min(...midis);
  const high = Math.max(...midis);
  const center = (low + high) / 2;
  let best = 69;
  let bestPenalty = Infinity;
  let bestDistance = Infinity;
  for (const la of [21, 33, 45, 57, 69, 81, 93]) {
    const penalty = midis.reduce((sum, m) =>
      sum + Math.max(0, la + min - m) + Math.max(0, m - (la + max)), 0);
    const distance = Math.abs(la - center);
    // À pénalité égale, la contrebasse prend le La le plus haut : la note la
    // plus grave vient alors juste au-dessus de la ligne rouge du bas.
    const better = penalty < bestPenalty
      || (penalty === bestPenalty
        && (sound === 'contrabajo' ? la > best : distance < bestDistance));
    if (better) {
      best = la;
      bestPenalty = penalty;
      bestDistance = distance;
    }
  }
  return best;
}

const IMPORT_BATCH = 500;
const nextFrame = () => typeof requestAnimationFrame === 'function'
  ? new Promise(resolve => requestAnimationFrame(resolve)) : Promise.resolve();

// Les beats du score sont des temps musicaux continus (v193) : la colonne de
// barre ne consomme aucun temps. Les positions MIDI s'importent telles quelles.
const projectWith = (playable, beat) => Math.max(0, Number(beat) || 0);

// Prépare l'import sans toucher aux notes : conducteur, pistes, plafond et
// découpage. Les pistes sont créées avant le calcul du plafond, car le piano
// seul change le nombre de temps par page (donc le nombre de pages possibles).
function prepareImport(score, input, options = {}) {
  const conductor = parseSmf(input);
  applyConductor(score, conductor);
  const raw = notesFromSmf(conductor);
  const metadata = Array.isArray(options.tracks) ? options.tracks : [];

  // Les pistes MIDI qui portent des notes deviennent des pistes du score.
  // Sans ça, validTrackId() renverrait la piste 1 pour tout : un fichier à
  // trois pistes notées serait écrasé sur une seule ligne du mixer.
  for (const id of [...new Set(raw.notes.map(n => n.trackId))].sort((a, b) => a - b)) {
    const info = metadata[id - 1] ?? {};
    const sound = info.sound ?? 'piano';
    const track = ensureTrack(score, id, info.name ?? null, sound);
    // Une piste n°1 existe déjà dans tout score neuf : les métadonnées de la
    // fixture doivent pouvoir la redéfinir (le Beethoven est un violon).
    if (info.sound && track.sound !== sound) track.sound = sound;
    const midis = raw.notes.filter(n => n.trackId === id).map(n => n.midi);
    // Les pistes existent avant les notes : leur La et leur registre doivent
    // être connus avant que addNote() ne borne les hauteurs importées.
    track.laMidi = Number.isFinite(Number(info.laMidi))
      ? Math.round(Number(info.laMidi)) : chooseLaMidi(midis, sound);
    if (sound === 'piano') track.octaves = 4;
    if (info.autoName === false) track.autoName = false;
  }

  const spec = scoreSpec(score);
  const cap = flowCap(spec);
  const playable = Math.max(1, Math.round(spec.beatsPerLine || 1) - 1);
  const geom = layoutInfo({
    layoutId: score.layout,
    visibleTracks: score.tracks.map(t => t.id),
    mode: 'score'
  }, score);

  // Les divisions non binaires sont détectées sur les attaques rationnelles
  // brutes, puis posées dans le beat du score AVANT le reflow et les notes :
  // addNote() et reflowTrackRegister() doivent snapper sur la même grille.
  // Sans ça, deux attaques distinctes retombent sur la même case de la mesure
  // et un SOE manque la note qu'il devrait couvrir.
  // Les triolets écrits en ticks entiers ne sont pas rationnellement exacts :
  // on les reconnaît à un demi-tick près (v199). Les arcs déjà exacts sont
  // calculés d'abord : ils protègent les groupes qu'ils couvrent d'un changement
  // inutile de subdivision (13 arcs /4 chez Beethoven). Une collision de
  // doubles-croches résiduelle peut alors imposer une grille plus fine.
  refineSubdivisions(conductor, score,
    detectArcs(conductor.noteEvents, score, { maxArcs: 128 }));
  const tolerance = importTolerance(conductor);
  const arcs = applyArcs(score, conductor.noteEvents, { maxArcs: 128, tolerance });
  for (const arc of arcs) {
    arc.startBeat = Math.min(cap, projectWith(playable, arc.startBeat));
    arc.endBeat = Math.min(cap, projectWith(playable, arc.endBeat));
    // Les segments créés par applyArcs() utilisent la spec paysage par défaut :
    // on les reconstruit dans la référence native de la piste propriétaire,
    // indépendante du nombre de pistes importées.
    arc.flowFrame = 'track';
    arc.segments = [];
    const spec = arcStorageSpec(score, arc);
    syncArcSegments(arc, spec);
  }

  // Le registre de l'instrument est ajusté AVANT les notes : le La qui garde
  // le plus de notes dans le registre est choisi, puis les passages hors
  // registre reçoivent un SOE. Le MIDI source n'est jamais décalé : seule
  // l'écriture change, avec une rouge déplacée qui garde la même fréquence.
  for (const track of score.tracks) {
    const items = raw.notes
      .filter(n => (n.trackId ?? 1) === track.id)
      .map(n => ({ ref: n, beat: projectWith(playable, n.beat),
        midi: n.midi, trackId: track.id }));
    if (!items.length) continue;
    // Les notes brutes gardent leur MIDI d'origine : c'est celui que
    // addNote() doit poser et que l'audio rejouera, SOE compris ou non.
    reflowTrackRegister(score, track.id, items);
  }
  // placeArcsNearNotes() calcule toujours avec shift = 0. Or noteY(midi, shift)
  // équivaut à noteY(midi − shift, 0) : c'est cette hauteur-là, et non
  // midi + shift, qui correspond aux têtes réellement dessinées sous un SOE.
  const shownNotes = raw.notes.map(n => ({
    ...n, midi: n.midi - octaveShiftAt(score.octaveSpans,
      projectWith(playable, n.beat), n.trackId ?? 1)
  }));
  for (const arc of arcs) {
    const owner = arc.trackId ?? 1;
    const track = score.tracks.find(t => t.id === owner);
    const arcGeom = trackFlowGeometry(track ?? score.tracks[0], score.layout,
      laForTrack(track ?? score.tracks[0], score.laMidi));
    const arcSpec = arcStorageSpec(score, arc);
    placeArcsNearNotes(shownNotes.filter(n => (n.trackId ?? 1) === owner),
      [arc], arcGeom, beat => projectWith(playable, beat), arcGeom.laMidis[0],
      arcSpec);
    // V219 : les arcs détectés reçoivent le même décalage de chiffre que les
    // arcs tracés à la souris, avec le signe du côté finalement choisi.
    applyDefaultNumberOffset(arc);
  }

  const notes = [];
  let skipped = 0;
  for (const note of raw.notes) {
    if (projectWith(playable, note.beat) > cap + 1e-9) skipped++;
    else notes.push(note);
  }
  const pages = Math.floor(cap / spec.pageBeats) + 1;
  score.__import = {
    total: raw.notes.length, imported: notes.length, skipped, cap, pages,
    arcs: arcs.length, truncated: skipped > 0
  };
  return {
    conductor, notes, playable, arcs,
    stats: {
      ...raw.stats, count: notes.length, total: raw.notes.length, skipped,
      cap, pages, arcs: arcs.length
    }
  };
}

function applyImportHeads(score, plan, made, from, to) {
  for (let i = from; i < to; i++) {
    const note = plan.notes[i];
    made[i] = addNote(score, note.midi,
      projectWith(plan.playable, note.beat), null, note.trackId, note.velocity);
  }
}

function applyImportEnds(score, plan, made, from, to) {
  for (let i = from; i < to; i++) {
    const raw = plan.notes[i];
    const note = made[i];
    if (!note || !Number.isFinite(raw.endBeat)) continue;
    const head = note.beat;
    const end = projectWith(plan.playable, raw.endBeat);
    // La fin suit la division active (arc ou mesure) : un note-off humanisé ne
    // dessine pas de chevron à une position qui n'existe pas sur la grille.
    // Une fin rabattue sur la tête est un blip : on ne le dessine pas non plus.
    const snapped = snapToSubdivision(score, end, note.trackId);
    if (!(snapped > head + 1e-9)) continue;
    note.endBeat = snapped;
    noteCacheTouch(score, note);
  }
}

function importResult(score, plan) {
  return {
    conductor: plan.conductor, midiNotes: plan.notes,
    stats: plan.stats, scoreNotes: score.notes
  };
}

// Import synchrone : même comportement qu'avant, mais avec un index de notes
// construit une seule fois pour ne pas retomber en O(n²).
export function importSmf(score, input, options = {}) {
  const plan = prepareImport(score, input, options);
  const made = new Array(plan.notes.length);
  beginNoteCache(score);
  try {
    applyImportHeads(score, plan, made, 0, plan.notes.length);
    applyImportEnds(score, plan, made, 0, plan.notes.length);
  } finally {
    endNoteCache(score);
  }
  return importResult(score, plan);
}

// Variante progressive : mêmes données, mais les têtes puis les fins sont
// posées par lots de 500, avec une frame rendue entre deux lots. L'onglet
// reste réactif pendant l'import d'un très gros fichier.
export async function importSmfProgressive(score, input, options = {}, onProgress = () => {}) {
  const plan = prepareImport(score, input, options);
  const made = new Array(plan.notes.length);
  beginNoteCache(score);
  try {
    for (let i = 0; i < plan.notes.length; i += IMPORT_BATCH) {
      const to = Math.min(plan.notes.length, i + IMPORT_BATCH);
      applyImportHeads(score, plan, made, i, to);
      onProgress({ phase: 'heads', done: to, total: plan.notes.length });
      await nextFrame();
    }
    for (let i = 0; i < plan.notes.length; i += IMPORT_BATCH) {
      const to = Math.min(plan.notes.length, i + IMPORT_BATCH);
      applyImportEnds(score, plan, made, i, to);
      onProgress({ phase: 'ends', done: to, total: plan.notes.length });
      await nextFrame();
    }
  } finally {
    endNoteCache(score);
  }
  return importResult(score, plan);
}

// Écrit le conducteur dans un score v10. Un numérateur au-delà de la limite
// d'affichage est découpé en tranches contiguës, sans changer la durée totale.
export function applyConductor(score, conductor) {
  for (const m of conductor?.measures ?? []) {
    let beat = m.beat;
    let remaining = m.beats;
    while (remaining > 0) {
      const chunk = Math.min(MEASURE.maxBeats, remaining);
      setMeasure(score, beat, chunk, m.subdivision);
      beat += chunk;
      remaining -= chunk;
    }
  }
  for (const t of conductor?.tempos ?? []) setTempoMark(score, t.beat, t.bpm);
  return score;
}
