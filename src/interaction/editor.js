import {
  GRID, VIEW, MEASURE, OCTAVE, STEP, MAX_FLOW_PAGES, COUPLED_VIEW, systemRedYs,
  PAGE_STEP, clampMidi, clampFlowBeat, nearestMidi, nearestNote, NOTE_NAMES,
  noteX, noteY, splitFlow, splitCoupled, projectEndBeat, coupledBeat, coupledPageOfBeat,
  coupledWriteLimit, coupledResolveBeat, layoutInfo,
  trackIdAtSystem, flowBeat,
  systemBoundaryBeat, systemNoteBounds, timeAt, resolveBeat, octaveShiftAt,
  systemShiftY, systemTopY, spanOwner, layoutSpec as textLayoutSpec
} from '../core/geometry.js?v=227';
import {
  addNote, removeNote, cloneScore, restoreScore, serialize, parse,
  measureAt, setMeasure, removeMeasure, setEndBeat, activeNoteAt, lastNoteOnLineBefore, snapBeat, snapToSubdivision, resolveArcBeat,
  resizeArcBeats, scoreLimit, scoreWriteLimit, clampNoteMidi,
  octaveShiftAtBeat, ensureOctaveSpan, syncOctaveSpans, removeOctaveSpan,
  resizeOctaveSpan, trackView, trackSound, trackLaMidi, trackRegister, validTrackId,
  clampEndBeats, tempoAt, measureStartBeat, setTempoMark, removeTempoMark, formatBpm,
  DEFAULT_VELOCITY
} from '../core/score.js?v=227';
import {
  createArc, removeArc, cloneArcs, arcConflict, arcContains, defaultArcGeometry,
  endpointArcGeometry, applyDefaultNumberOffset, sameArcSystem, isCentered,
  innermostArc, validDivision, validOrientation, systemAtY, snapToArc,
  arcDivisionPoints, arcSegments, syncArcSegments, setArcOrientation,
  arcStorageSpec, trackArcSpec
} from '../core/arcs.js?v=227';
import {
  arcNumberBase, arcSegmentSelectionGeometry
} from '../render/arcglyphs.js?v=227';
import { regenerateRegionArcs } from '../midi/arcDetection.js?v=227';
import { createChord, removeChord, setChordQuality, moveChord, validChordQuality,
  DEFAULT_CHORD_QUALITY } from '../core/chords.js?v=227';
import {
  TITLE_Y, AUTHOR_Y, TITLE_FONT, AUTHOR_FONT, COMMENT_FONT, COMMENT_LINE,
  COMMENT_MARGIN, TEXT_LIMITS,
  cleanText, commentLines, setTextMeta, createComment, removeComment,
  setCommentText, moveComment, clampCommentPosition, textRightEdge
} from '../core/texts.js?v=227';

// Plusieurs éditeurs peuvent vivre sur la même page (tests, futurs panneaux) :
// les raccourcis globaux ne s'adressent qu'au dernier éditeur utilisé.
let activeEditor = null;

export function createEditor({
  svg, renderer, score, audio = null, zoom = null, playhead = null,
  tempo = null, view = null, onChange = () => {}
}) {
  // clés : n:<id> pour une tête, e:<id> pour le chevron d'une note,
  // a:<id> pour un arc, c:<id> pour un symbole d'accord (v224),
  // x:<id> pour un commentaire libre (v225).
  const selected = new Set();
  let hovered = null;
  let hoveredEl = null;
  let drag = null;
  let marquee = null;
  let endTool = false;
  let arcTool = false;
  let chordTool = false;
  let commentTool = false; // v225 : outil commentaire libre
  let chordQuality = DEFAULT_CHORD_QUALITY;
  let arcDraft = null;
  let arcSettings = { division: 3, orientation: 'e' };
  let previewEnabled = true;
  // Détection du double clic par appuis réels : detail = 0 sur pointerdown et
  // le dblclick vise un nœud déjà remplacé par refresh().
  let pendingDouble = null;   // info du premier appui, en attente d'un second
  let secondOfDouble = false; // l'appui courant est le second candidat
  let pressMoved = false;     // l'appui courant a bougé
  // Double clic sur libellé M/BPM (séparé des notes/arcs/espaces).
  let pendingMarkDouble = null;
  let markDrag = null;        // déplacement d'un repère M ou BPM
  // v225 : sélection/édition des textes de page (titre, auteur, commentaires).
  let pendingTextDouble = null;
  let textDrag = null;
  let textEdit = null;
  // Zoom actif : clic maintenu sur le vide = déplacement de la vue. Le pan ne
  // démarre qu'après 4 px en coordonnées écran, pour garder clic et double clic.
  let viewPan = null;
  let handSuppressed = false; // après un pan, la main reste éteinte jusqu'au prochain appui
  let playheadDrag = null;    // saisie de la tête de lecture, en beats absolus
  let ppHandled = false;      // Ctrl/Cmd+clic : neutralise le contextmenu suivant
  let clipboard = null;       // presse-papiers interne (notes + chevrons + arcs + accords)
  // Une seule règle pour Alt gauche et AltGr : n'importe quel état Alt exposé
  // par le navigateur (`Alt`, `AltGraph`, `AltGr` selon les moteurs). Aucun
  // test de key/code/location : `location === 2` désignerait aussi Maj droite,
  // qui détruirait la sélection multiple.
  let altHeld = false;
  let altGrFakeKeyup = false;
  const altState = event => ['Alt', 'AltGraph', 'AltGr']
    .some(name => event?.getModifierState?.(name) === true);
  const altDown = event => event?.altKey === true || altState(event);
  const altActive = event => !!(altDown(event) || altHeld);
  // Contrôles sans saisie de texte : un raccourci de score doit pouvoir
  // fonctionner même si le focus clavier traîne sur l'un d'eux (curseur Swing,
  // liste de division, case du mixer, bouton…). Les champs texte gardent leur
  // comportement natif.
  const NON_TEXT_INPUT_TYPES = new Set([
    'button', 'checkbox', 'color', 'file', 'image',
    'radio', 'range', 'reset', 'submit'
  ]);
  const releaseFocus = () => {
    const focused = document.activeElement;
    if (focused && focused !== document.body && !svg.contains(focused)
        && typeof focused.blur === 'function') focused.blur();
  };
  const editorToken = {};     // identité de cet éditeur pour les raccourcis
  const undoStack = [];
  const redoStack = [];

  const noteKey = id => `n:${id}`;
  const endKey = id => `e:${id}`;
  const chordKey = id => `c:${id}`;
  const commentKey = id => `x:${id}`;
  const activeTrack = () => validTrackId(score, score.activeTrackId ?? 1);
  const localScore = () => trackView(score, activeTrack());
  const trackColor = id => (score.tracks ?? []).find(t => t.id === id)?.color ?? '#000000';
  // v227 : les calques masqués par « Vue ▾ » sont inertes pour la sélection,
  // l'édition et le presse-papiers.
  const showChords = () => view?.().showChords !== false;
  const showRest = () => view?.().showRest !== false;
  const visibleKey = key => key.startsWith('c:') ? showChords()
    : (key.startsWith('n:') || key.startsWith('e:')
        || key.startsWith('a:') || key.startsWith('s:')) ? showRest()
      : true;

  // DNRKMFYSPLWT : initiales uniques des douze noms, dérivées de NOTE_NAMES.
  const NOTE_KEY_RANK = Object.freeze(Object.fromEntries(
    NOTE_NAMES.map((name, rank) => [name[0].toLowerCase(), rank])));
  const LA_RANK = NOTE_NAMES.indexOf('La');

  // Accord au clavier : 1…9 et 0 (= 10) demi-tons. On lit `code` plutôt que
  // `key` pour rester indépendant de l'AZERTY (où « 1 » s'écrit Maj+&).
  function digitValue(code) {
    const m = /^(?:Digit|Numpad)([0-9])$/.exec(code ?? '');
    if (!m) return 0;
    const n = Number(m[1]);
    return n === 0 ? 10 : n;
  }

  // Saisie clavier : après la note sélectionnée, sur la subdivision suivante.
  // Sans sélection, on repart de la tête de lecture.
  function nextKeyboardBeat() {
    const id = selectedIds('n:')[0];
    if (id != null) {
      const note = score.notes.find(n => n.id === id);
      if (note) {
        const sub = measureAt(score, note.beat).subdivision;
        return resolveWrite(note.beat + 1 / sub, note.beat);
      }
    }
    return playhead?.beat ?? 0;
  }

  // La hauteur demandée est prise dans l'octave de la ligne La de la piste
  // active, puis rapprochée de la dernière note : après Pi (80), L donne le
  // La au-dessus (81), pas celui de la ligne de départ (69). À égale distance,
  // on garde l'octave de départ. Les plages et transpositions restent
  // appliquées par addNote/clampNoteMidi.
  function keyboardMidi(rank) {
    const track = activeTrack();
    const la = trackLaMidi(score, track);
    const id = selectedIds('n:')[0];
    const selected = id == null
      ? null : score.notes.find(n => n.id === id && n.trackId === track);
    const previous = selected
      ?? [...score.notes].reverse().find(n => n.trackId === track);
    let midi = la + ((rank - LA_RANK + 12) % 12);
    if (previous) {
      while (midi - previous.midi > 6) midi -= 12;
      while (previous.midi - midi > 6) midi += 12;
    }
    return midi;
  }

  // Une seule projection par geste : elle vient de la vue du mixer, jamais du
  // schéma. En Score/Groupe à plusieurs pistes, les systèmes sont couplés ;
  // en Partie, le flux historique à 5 systèmes reste inchangé.
  const geometry = () => view?.()?.geometry
    ?? layoutInfo({ ...(view?.() ?? {}), layoutId: score.layout ?? 'landscape' }, score);
  const viewTransform = g => g?.transform
    ?? (g?.layout === 'coupled' ? COUPLED_VIEW : null);
  const specOf = g => g?.spec ?? layoutInfo({ layoutId: score.layout ?? 'landscape' }).spec;
  // Spec de flux où les arcs sont stockés : indépendante de la vue affichée,
  // pour qu'un arc créé, édité ou relu garde toujours sa page et son système.
  // Chaque arc est stocké dans la référence native de SA piste : la lecture,
  // le dessin et les gestes utilisent toujours cette référence-là, jamais la
  // géométrie couplée affichée ni celle d'une autre piste.
  const arcFrame = arc => arcStorageSpec(score, arc);
  const trackFrame = trackId => trackArcSpec(score, trackId ?? activeTrack());
  const project = (beat, trackId) => geometry().layout === 'coupled'
    ? splitCoupled(beat, trackId, geometry()) : splitFlow(beat, specOf(geometry()));
  // Un chevron sur une frontière reste sur la ligne qu'il termine : l'outil fin
  // et le glisser de chevron suivent exactement la projection du rendu.
  const projectEnd = (beat, trackId) => projectEndBeat(beat, trackId, geometry());
  // Le pas de flux est la hauteur d'une page divisée par le scale : c'est le
  // même décalage que celui utilisé par le renderer pour notes et arcs.
  const flowPageStep = (g = geometry()) =>
    (g.pageHeight ?? PAGE_STEP) / (viewTransform(g)?.scale ?? 1);
  const flowPageOfY = (y, g = geometry()) =>
    Math.max(0, Math.floor((Number(y) || 0) / flowPageStep(g)));
  const flowLocalY = (y, g = geometry()) =>
    (Number(y) || 0) - flowPageOfY(y, g) * flowPageStep(g);
  const playheadSystemOf = y => {
    const g = geometry();
    return g.layout === 'coupled'
      ? Math.floor(systemAtY(y, g.systems, g) / g.tracksPerPage)
      : systemAtY(y, g.systems, g);
  };
  const trackAtY = y => {
    const g = geometry();
    return g.layout === 'coupled'
      ? trackIdAtSystem(g, systemAtY(y, g.systems, g)) : activeTrack();
  };

  // Cliquer une note, un chevron ou un arc rend sa piste active. Changer de
  // piste vide la sélection : aucun geste ne peut modifier deux pistes à la
  // fois. Le Ctrl/Cmd+clic sur la PP fait exception : il change de piste pour
  // projeter la tête sur la ligne cliquée sans toucher à la sélection.
  // Ce changement est un état d'édition, pas une donnée annulable.
  function activateTrack(id, keepSelection = false) {
    const next = validTrackId(score, id);
    if (next === score.activeTrackId) return false;
    score.activeTrackId = next;
    if (!keepSelection) selected.clear();
    clearHover();
    return true;
  }

  function selectedIds(prefix) {
    return [...selected]
      .filter(key => key.startsWith(prefix) && visibleKey(key))
      .map(key => Number(key.slice(2)))
      .filter(id => prefix === 'a:'
        ? (score.arcs ?? []).some(a => a.id === id)
        : prefix === 'c:'
          ? (score.chords ?? []).some(c => c.id === id)
          : prefix === 'x:'
            ? (score.comments ?? []).some(c => c.id === id)
            : score.notes.some(n => n.id === id));
  }

  function selectOnly(key = null) {
    selected.clear();
    if (key != null) selected.add(key);
  }

  function toggleKey(key) {
    if (selected.has(key)) selected.delete(key);
    else selected.add(key);
  }

  function selectedTempoBeats() {
    const beats = [];
    const seen = new Set();
    for (const key of selected) {
      if (!key.startsWith('t:')) continue;
      const beat = Number(key.slice(2));
      if (!Number.isFinite(beat)) continue;
      const mark = (score.tempos ?? []).find(m => Math.abs((Number(m?.beat) || 0) - beat) < MARK_EPS);
      if (!mark) continue;
      const at = Number(mark.beat) || 0;
      const k = at.toFixed(6);
      if (seen.has(k)) continue;
      seen.add(k);
      beats.push(at);
    }
    return beats.sort((a, b) => a - b);
  }

  function pruneSelection() {
    const track = activeTrack();
    for (const key of [...selected]) {
      if (!visibleKey(key)) { selected.delete(key); continue; }
      if (key.startsWith('m:')) continue; // libellé de mesure
      if (key.startsWith('t:')) {
        const beat = Number(key.slice(2));
        if (!Number.isFinite(beat)
            || !(score.tempos ?? []).some(m => Math.abs((Number(m?.beat) || 0) - beat) < MARK_EPS)) {
          selected.delete(key);
        }
        continue;
      }
      if (key.startsWith('a:')) {
        const arc = (score.arcs ?? []).find(a => a.id === Number(key.slice(2)));
        if (!arc || (arc.trackId ?? 1) !== track) selected.delete(key);
        continue;
      }
      if (key.startsWith('c:')) {
        const chord = (score.chords ?? []).find(c => c.id === Number(key.slice(2)));
        if (!chord || (chord.trackId ?? 1) !== track) selected.delete(key);
        continue;
      }
      if (key.startsWith('s:')) continue;
      if (key.startsWith('x:')) {
        if (!(score.comments ?? []).some(c => c.id === Number(key.slice(2)))) {
          selected.delete(key);
        }
        continue;
      }
      const note = score.notes.find(n => n.id === Number(key.slice(2)));
      if (!note || (note.trackId ?? 1) !== track
          || (key.startsWith('e:') && !Number.isFinite(note.endBeat))) selected.delete(key);
    }
  }

  // Coordonnées dans la viewBox (avant le scale uniforme de la vue couplée).
  function viewPoint(event) {
    const pt = svg.createSVGPoint();
    pt.x = event.clientX;
    pt.y = event.clientY;
    const ctm = renderer.screenCTM?.() ?? svg.getScreenCTM?.();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
  }

  // Tout le reste de l'éditeur raisonne en coordonnées de flux, avec une page
  // de 6 systèmes en vue couplée. L'inverse du scale est appliqué autour de la
  // page affichée : le système 6 reste dans la page 1, pas dans la page 2.
  function localPoint(event) {
    const p = viewPoint(event);
    const g = geometry();
    const transform = viewTransform(g);
    if (!transform) return p;
    const { scale, tx, ty } = transform;
    const pageStep = g.pageHeight ?? PAGE_STEP;
    const page = Math.max(0, Math.floor(p.y / pageStep));
    return {
      x: (p.x - tx) / scale,
      y: page * flowPageStep(g) + (p.y - page * pageStep - ty) / scale,
      page
    };
  }

  // Coordonnées de page (v225) : le calque #page-text n'est pas mis à l'échelle,
  // seul le décalage vertical entre feuilles s'applique.
  function pagePoint(event) {
    const p = viewPoint(event);
    const step = geometry().pageHeight ?? PAGE_STEP;
    const page = Math.max(0, Math.floor(p.y / step));
    return { x: p.x, y: p.y - page * step, page };
  }

  function viewOfFlowPoint(p) {
    const g = geometry();
    const transform = viewTransform(g);
    if (!transform) return p;
    const { scale, tx, ty } = transform;
    const pageStep = g.pageHeight ?? PAGE_STEP;
    const page = flowPageOfY(p.y, g);
    return {
      x: tx + scale * p.x,
      y: page * pageStep + ty + scale * (p.y - page * flowPageStep(g))
    };
  }

  function viewOfFlowRect(rect) {
    const a = viewOfFlowPoint({ x: rect.x1, y: rect.y1 });
    const b = viewOfFlowPoint({ x: rect.x2, y: rect.y2 });
    return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
  }

  // Ctrl/Cmd+A : toute la piste active, sur toutes les pages, sans tenir compte
  // du cadre courant. On sélectionne les têtes, les chevrons de fin et les arcs
  // de la piste, comme le ferait un rectangle englobant toute la portée : les
  // actions existantes (flèches, copier, couper, supprimer) s'appliquent ainsi
  // à un groupe cohérent. C'est un changement de sélection, pas une donnée :
  // aucun checkpoint.
  function selectAllTrack() {
    const track = activeTrack();
    const vw = view?.();
    if (vw?.visibleTracks?.length
        && !vw.visibleTracks.map(Number).includes(track)) {
      selectOnly();
      clearHover();
      refresh();
      return 0;
    }
    const notes = showRest()
      ? score.notes.filter(n => (n.trackId ?? 1) === track) : [];
    const arcs = showRest()
      ? (score.arcs ?? []).filter(a => (a.trackId ?? 1) === track) : [];
    selectOnly();
    for (const note of notes) {
      selected.add(noteKey(note.id));
      if (Number.isFinite(note.endBeat)) selected.add(endKey(note.id));
    }
    for (const arc of arcs) selected.add(`a:${arc.id}`);
    if (showChords()) {
      for (const chord of (score.chords ?? []).filter(c => (c.trackId ?? 1) === track)) {
        selected.add(chordKey(chord.id));
      }
    }
    clearHover();
    refresh();
    return notes.length;
  }

  // Un pointeur donne TOUJOURS un beat absolu : la page vient de l'ordonnée,
  // le système de la ligne locale, la colonne du x. Sur la page 1 ces helpers
  // redonnent exactement system * 33 + timeAt(x).
  function localBeat(p, system) {
    const g = geometry();
    const page = flowPageOfY(p.y, g);
    return g.layout === 'coupled'
      ? coupledBeat(page, system, timeAt(p.x), g)
      : flowBeat(page, system, timeAt(p.x), specOf(g));
  }

  function beatAtPoint(p, trackId = null) {
    const g = geometry();
    const page = flowPageOfY(p.y, g);
    const y = flowLocalY(p.y, g);
    if (g.layout !== 'coupled') {
      return flowBeat(page, systemAtY(y, g.systems, g), timeAt(p.x), specOf(g));
    }
    const system = systemAtY(y, g.systems, g);
    return coupledBeat(page, system, timeAt(p.x), g);
  }

  function flowBeatAtPoint(p) {
    const g = geometry();
    const page = flowPageOfY(p.y, g);
    const system = systemAtY(flowLocalY(p.y, g), g.systems, g.spec);
    return flowBeat(page, system, timeAt(p.x), g.spec);
  }

  function noteAtPoint(p) {
    const g = geometry();
    const y = flowLocalY(p.y, g);
    const system = systemAtY(y, g.systems, g);
    const beat = localBeat(p, system);
    const owner = g.layout === 'coupled' ? trackIdAtSystem(g, system) : activeTrack();
    const shift = octaveShiftAtBeat(score, beat, owner);
    const la = g.laMidis?.[system] ?? score.laMidi;
    const midi = nearestMidi(y, la, system, g.systems, shift, g);
    if (midi == null) return null;
    if (g.layout === 'coupled') {
      return {
        midi, system, beat, page: flowPageOfY(p.y, g),
        time: timeAt(p.x), trackId: trackIdAtSystem(g, system)
      };
    }
    return { midi, system, beat };
  }

  // Limite d'écriture : fin de la page contenant déjà du contenu (ou visée).
  const editLimit = (atBeat = 0) => scoreLimit(score, atBeat, geometry());
  // Variante pour les gestes : la colonne 32 ouvre la page suivante, sinon un
  // pas à droite depuis la dernière subdivision resterait bloqué sur la page 1.
  const editWriteLimit = (atBeat = 0) => scoreWriteLimit(score, atBeat, geometry());
  const resolveWrite = (beat, origin) => {
    const g = geometry();
    const limit = editWriteLimit(Math.max(Number(beat) || 0, Number(origin) || 0));
    return g.layout === 'coupled'
      ? coupledResolveBeat(beat, origin,
        measureAt(score, origin).subdivision, limit, g)
      : resolveBeat(beat, origin, measureAt(score, origin).subdivision, limit, g.spec);
  };

  function syncHover() {
    if (!hovered) { hoveredEl = null; return; }
    hoveredEl = svg.querySelector(`#notes .note[data-id="${hovered}"]`);
    if (hoveredEl) hoveredEl.classList.add('hover');
    else hovered = null;
  }

  function setHover(id) {
    const next = id ?? null;
    if (next === hovered) return;
    if (hoveredEl?.isConnected) hoveredEl.classList.remove('hover');
    hovered = next;
    hoveredEl = null;
    if (hovered != null) {
      hoveredEl = svg.querySelector(`#notes .note[data-id="${hovered}"]`);
      if (hoveredEl) hoveredEl.classList.add('hover');
    }
  }

  function clearHover() { setHover(null); }

  function refresh() {
    pruneSelection();
    renderer.render(score, selected, hovered, view?.() ?? {});
    syncHover();
    onChange();
  }

  function checkpoint() {
    undoStack.push(cloneScore(score));
    if (undoStack.length > 80) undoStack.shift();
    redoStack.length = 0;
  }

  function noteIdAt(event) {
    const el = event.target.closest?.('.note');
    return el ? Number(el.dataset.id) : null;
  }

  function endIdAt(event) {
    const el = event.target.closest?.('.note-end');
    return el ? Number(el.dataset.endOf) : null;
  }

  function chordIdAt(event) {
    const el = event.target.closest?.('.chord');
    return el ? Number(el.dataset.id) : null;
  }

  function textTargetAt(event) {
    const el = event.target?.closest?.('#page-text [data-text-role], #page-text .comment');
    if (!el) return null;
    if (el.dataset.textRole) return { kind: el.dataset.textRole };
    return { kind: 'comment', id: Number(el.dataset.id) };
  }

  function candidateAt(event) {
    const p = localPoint(event);
    const found = noteAtPoint(p);
    if (!found) return null;
    // Snap à la division active DE LA PISTE CLICKÉE, jamais de la piste active
    // précédente : en Score/Groupe, chaque système appartient à un instrument.
    const track = found.trackId ?? activeTrack();
    const beat = snapBeat(trackView(score, track), found.beat);
    const projected = (endTool || drag?.kind === 'end')
      ? projectEnd(beat, track) : project(beat, track);
    return {
      midi: found.midi, beat, trackId: track,
      laMidi: geometry().laMidis?.[found.system ?? system] ?? score.laMidi,
      ...projected
    };
  }

  function arcTargetAt(event) {
    const el = event.target?.closest?.('.arc-hit, .arc-handle, .arc-number, .arc-number-hit');
    if (!el) return null;
    return {
      id: Number(el.dataset.arcId),
      segment: Number.isFinite(Number(el.dataset.segment)) ? Number(el.dataset.segment) : 0,
      handle: el.dataset.handle ?? 'body'
    };
  }

  function arcIdAt(event) {
    return arcTargetAt(event)?.id ?? null;
  }

  function spanTargetAt(event) {
    const el = event.target?.closest?.('[data-span-id]');
    if (!el || !el.closest('#octave-spans')) return null;
    return {
      id: Number(el.dataset.spanId),
      handle: el.dataset.handle ?? 'body'
    };
  }

  function sameSpot(info, event) {
    if (!info) return false;
    const p = localPoint(event);
    const tolerance = 6 / (viewTransform(geometry())?.scale ?? 1);
    return Math.hypot(p.x - info.x, p.y - info.y) <= tolerance;
  }

  // Pan sur le vide à tout niveau de zoom : la table continue se parcourt
  // aussi à 100 % et en dessous. Hors Maj (réservé au cadre) et hors outils.
  function panArmable(event) {
    return !event.shiftKey && !arcTool && !endTool && !chordTool && !commentTool
      && !textTargetAt(event)
      && !event.target?.closest?.('[data-measure-role]')
      && !event.target?.closest?.('[data-tempo-role="bpm"]')
      && noteIdAt(event) == null && endIdAt(event) == null && !arcTargetAt(event);
  }

  function cancelTransient(event) {
    drag = null;
    arcDraft = null;
    marquee = null;
    textDrag = null;
    pendingTextDouble = null;
    renderer.setArcDraft(null);
    renderer.setMarquee(null);
    if (event?.pointerId != null) {
      try { svg.releasePointerCapture(event.pointerId); } catch (_) {}
    }
  }

  // Double clic : créer une note sur le vide, supprimer UNIQUEMENT la note
  // cliquée. Les autres éléments de la sélection restent intacts ; c'est
  // Backspace/Suppr qui vide une sélection multiple. Actif dans tous les modes.
  function handleNoteDoubleClick(event, info) {
    // La cible vient du pointerdown mémorisé : le pointerup, lui, est capturé
    // par le <svg> et n'a plus la note comme target.
    const role = info?.role;
    const noteId = info?.noteId;
    const endId = info?.endId;
    const chordId = info?.chordId;
    const onArc = !!info?.onArc;

    // Avec l'outil Accords armé, le premier appui a déjà posé le symbole :
    // le second ne doit ni l'annuler ni créer une note à la place.
    if (info?.chordTool) { refresh(); return; }

    cancelTransient(event);
    // Annule TOUTES les mutations des deux appuis (arc, chevron, etc.).
    if (info) {
      let undos = Math.max(0, undoStack.length - info.undoDepth);
      while (undos-- > 0) undo();
      arcTool = !!info.arcTool;
      endTool = !!info.endTool;
      chordTool = !!info.chordTool;
      selected.clear();
      for (const key of info.selection) selected.add(key);
    }

    if (chordId != null && (score.chords ?? []).some(c => c.id === chordId)) {
      checkpoint();
      removeChord(score, chordId);
      selected.delete(chordKey(chordId));
      refresh();
      return;
    }
    if (role || onArc) { refresh(); return; }
    if (endId != null) {
      // Double clic sur un chevron : retirer uniquement ce chevron, jamais la
      // note ni les chevrons voisins d'un accord. Le garde-fou couvre le cas
      // où le premier appui avait créé le chevron et a été annulé.
      const note = score.notes.find(n => n.id === endId);
      if (note && Number.isFinite(note.endBeat)) {
        checkpoint();
        setEndBeat(score, endId, null);
        selected.delete(endKey(endId));
      }
      refresh();
      return;
    }
    if (noteId != null && score.notes.some(n => n.id === noteId)) {
      checkpoint();
      // endBeat vit sur la note : removeNote() emporte aussi son chevron.
      removeNote(score, noteId);
      selected.delete(noteKey(noteId));
      selected.delete(endKey(noteId));
      clearHover();
      refresh();
      return;
    }
    const candidate = candidateAt(event);
    if (!candidate || !showRest()) { refresh(); return; }
    checkpoint();
    const note = addNote(score, candidate.midi, candidate.beat);
    preview(note.midi,
      trackSound(score, note.trackId), note.trackId);
    selectOnly(noteKey(note.id));
    clearHover();
    refresh();
  }

  // Intersection segment/rectangle (Liang-Barsky) : le cadre sélectionne l'arc
  // dès qu'il touche son tracé, même s'il ne contient aucun échantillon entier.
  function segmentHitsBox(ax, ay, bx, by, x1, y1, x2, y2) {
    let t0 = 0;
    let t1 = 1;
    const clip = (p, q) => {
      if (Math.abs(p) < 1e-12) return q >= 0;
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
      return true;
    };
    return clip(ax - bx, ax - x1) && clip(bx - ax, x2 - ax)
        && clip(ay - by, ay - y1) && clip(by - ay, y2 - ay) && t0 <= t1;
  }

  // Le tracé stocké reste en géométrie de flux ; la vue couplée ne fait que
  // translater chaque segment, exactement comme le renderer.
  function arcShift(seg, arc) {
    const g = geometry();
    const step = flowPageStep(g);
    const baseY = (seg.page ?? 0) * step;
    const storage = arcFrame(arc);
    const from = splitFlow(seg.startBeat, storage);
    const to = project(seg.startBeat, arc.trackId ?? activeTrack());
    if (g.layout !== 'coupled' && from.page === to.page
        && from.system === to.system && from.time === to.time
        && systemShiftY(from.system, to.system, storage, g.spec, g) === 0) {
      return { x: 0, y: baseY };
    }
    return {
      x: noteX(to.time) - noteX(from.time),
      y: baseY + (to.page - from.page) * step
        + systemShiftY(from.system, to.system, storage, g.spec, g)
    };
  }

  // Même bornage que le rendu : le chiffre et sa zone de prise restent dans
  // l'étage affiché, y compris en vue couplée.
  function arcNumberOptions(seg, arc) {
    const g = geometry();
    return { spec: g.spec, geom: g, systems: g.systems };
  }

  // V219 : recalcule l'aperçu d'un arc pendant le glisser. Pour les quatre
  // modèles inclinés, l'ordonnée de l'appui fixe le côté gauche et celle du
  // pointeur le côté droit, afin que la pente suive le contour des notes.
  function updateArcDraft(p, render = true) {
    if (!arcDraft) return;
    const page = arcDraft.page ?? flowPageOfY(p.y);
    const g = geometry();
    const storage = trackFrame(activeTrack());
    const shown = Number.isFinite(arcDraft.shownSystem)
      ? arcDraft.shownSystem
      : systemAtY(arcDraft.originY ?? flowLocalY(p.y, g), g.systems, g);
    const row = Number.isFinite(arcDraft.flowSystem)
      ? arcDraft.flowSystem
      : (g.layout === 'coupled'
        ? Math.floor(shown / Math.max(1, g.tracksPerPage ?? 1))
        : shown);
    const raw = g.layout === 'coupled'
      ? coupledBeat(page, shown, timeAt(p.x), g)
      : flowBeat(page, row, timeAt(p.x), storage);
    const parent = (score.arcs ?? []).find(a => a.id === arcDraft.parentId);
    const end = parent ? snapToArc(parent, raw) : snapBeat(localScore(), raw);
    const endBeat = Math.max(arcDraft.startBeat, end);
    const slanted = !isCentered(arcDraft.orientation);
    const leftY = arcDraft.leftY;
    const rightY = flowLocalY(p.y, g)
      - systemShiftY(arcDraft.flowSystem ?? row, shown, storage, g.spec, g);
    const free = slanted && Number.isFinite(leftY)
      && sameArcSystem(arcDraft.startBeat, endBeat, storage);
    const originY = free ? (leftY + rightY) / 2
      : slanted && Number.isFinite(leftY) ? leftY
        : arcDraft.originY ?? flowLocalY(p.y, g);
    arcDraft = {
      ...arcDraft,
      endBeat,
      flowSystem: row,
      shownSystem: shown,
      ...(free
        ? endpointArcGeometry(arcDraft.startBeat, endBeat, arcDraft.orientation,
          arcDraft.parentId, leftY, rightY, storage)
        : defaultArcGeometry(arcDraft.startBeat, endBeat, arcDraft.orientation,
          arcDraft.parentId, originY, storage)),
      leftY: slanted ? leftY : null,
      rightY: free ? rightY : null,
      segments: []
    };
    syncArcSegments(arcDraft, storage, free ? { yLeft: leftY, yRight: rightY } : null);
    applyDefaultNumberOffset(arcDraft);
    if (render) {
      renderer.setArcDraft(arcDraft, trackColor(activeTrack()), project);
      renderer.setCursor(null);
    }
  }

  function arcHitsBox(arc, x1, y1, x2, y2) {
    for (const seg of arcSegments(arc, arcFrame(arc))) {
      // La géométrie d'un segment reste locale à sa page ; le cadre, lui, est
      // en coordonnées absolues dans le SVG empilé.
      const shift = arcShift(seg, arc);
      const { curve, dots, number } = arcSegmentSelectionGeometry(
        arc, seg, arcNumberOptions(seg, arc));
      for (let i = 1; i < curve.length; i++) {
        const [ax, ay] = curve[i - 1];
        const [bx, by] = curve[i];
        if (segmentHitsBox(ax + shift.x, ay + shift.y, bx + shift.x, by + shift.y,
          x1, y1, x2, y2)) return true;
      }
      for (const [ax, ay, bx, by] of dots) {
        if (segmentHitsBox(ax + shift.x, ay + shift.y, bx + shift.x, by + shift.y,
          x1, y1, x2, y2)) return true;
      }
      if (number && x1 <= number.x2 + shift.x && x2 >= number.x1 + shift.x
          && y1 <= number.y2 + shift.y && y2 >= number.y1 + shift.y) return true;
    }
    return false;
  }

  // Cadre Maj+glisser : les libellés BPM sont dessinés par page dans #measure,
  // avec la même mise à l'échelle que les notes. Leur boîte locale getBBox()
  // devient une boîte de flux en ajoutant le décalage de page ; le recouper
  // avec le cadre suffit à les sélectionner. Le tempo est global (aucun filtre
  // de piste). Le repère initial répété en tête de chaque page est exclu :
  // un cadre qui englobe le haut de la page ne doit pas changer le tempo de
  // base ; il reste supprimable par clic + Suppr comme les autres repères.
  function tempoMarksInBox(x1, y1, x2, y2) {
    const beats = new Set();
    const nodes = svg.querySelectorAll(
      '#measure [data-tempo-role="bpm"]:not([data-tempo-initial])');
    for (const node of nodes) {
      const beat = Number(node.dataset.tempoBeat);
      if (!Number.isFinite(beat)) continue;
      let box;
      try { box = node.getBBox(); } catch (_) { continue; }
      if (!(box.width > 0 || box.height > 0)) continue; // page masquée
      const page = Number(node.closest('.page')?.dataset.page) || 0;
      const shift = page * flowPageStep();
      const bx1 = box.x, bx2 = box.x + box.width;
      const by1 = box.y + shift, by2 = box.y + box.height + shift;
      if (bx2 >= x1 && bx1 <= x2 && by2 >= y1 && by1 <= y2) beats.add(beat);
    }
    return [...beats].sort((a, b) => a - b);
  }

  // Préécoute au clic et à la saisie clavier : ni pendant un glisser, ni avec
  // les flèches (la lecture du séquenceur reste la seule autre source de son).
  function preview(midi, sound = 'piano', trackId = 1) {
    if (!previewEnabled || !audio || typeof audio.noteOn !== 'function') return;
    try {
      const t = audio.currentTime();
      const voice = audio.noteOn(midi, t, 100, sound, trackId);
      audio.noteOff(midi, t + 0.18, voice);
    } catch (_) { /* audio indisponible */ }
  }

  function dragOrigin(note) {
    const { page, system, time } = project(note.beat, note.trackId ?? activeTrack());
    return {
      pointerX: 0,
      pointerY: 0,
      x: noteX(time),
      y: noteY(note.midi, system,
        geometry().laMidis?.[system] ?? score.laMidi, geometry().systems, 0,
        geometry()) + page * flowPageStep(),
      midi: note.midi,
      beat: note.beat,
      system,
      trackId: note.trackId ?? activeTrack()
    };
  }

  function chordDragOrigin(chord) {
    const { page, system, time } = project(chord.beat, chord.trackId ?? activeTrack());
    const g = geometry();
    return {
      pointerX: 0,
      pointerY: 0,
      x: noteX(time),
      y: noteY(chord.midi, system,
        g.laMidis?.[system] ?? score.laMidi, g.systems,
        octaveShiftAtBeat(score, chord.beat, chord.trackId ?? activeTrack()), g)
        + page * flowPageStep(g),
      midi: chord.midi,
      beat: chord.beat,
      system,
      trackId: chord.trackId ?? activeTrack()
    };
  }

  function selectedNoteOrigins() {
    return new Map(selectedIds('n:').map(id => {
      const note = score.notes.find(n => n.id === id);
      return note ? [id, {
        midi: note.midi, beat: note.beat,
        endBeat: Number.isFinite(note.endBeat) ? note.endBeat : null
      }] : null;
    }).filter(Boolean));
  }

  function selectedArcOrigins() {
    return new Map(selectedIds('a:').map(id => {
      const arc = (score.arcs ?? []).find(a => a.id === id);
      return arc ? [id, cloneArcs([arc])[0]] : null;
    }).filter(Boolean));
  }

  function mixedSelection() {
    return selectedIds('n:').length > 0 && selectedIds('a:').length > 0;
  }

  // Translation d'un groupe : UN seul delta, quantifié sur la mesure, est
  // appliqué à toutes les notes et à tous les arcs. Leur géométrie relative
  // (écarts de beats, hauteurs, largeurs) reste donc intacte.
  function translateArcOrigins(origins, deltaBeat, dy, step = null) {
    for (const [id, orig] of origins) {
      const arc = (score.arcs ?? []).find(a => a.id === id);
      if (!arc) continue;
      const spec = arcFrame(orig);
      const grid = step ?? ((orig.endBeat - orig.startBeat) / orig.division || 1);
      const snapped = Math.round(deltaBeat / grid) * grid;
      const next = cloneArcs([orig])[0];
      const limit = editWriteLimit(Math.max(orig.startBeat + snapped, orig.endBeat + snapped));
      next.startBeat = clampFlowBeat(orig.startBeat + snapped, limit);
      next.endBeat = clampFlowBeat(orig.endBeat + snapped, limit);
      // Les segments doivent suivre les nouvelles bornes : sinon la
      // reconstruction ne les retrouve pas et écrase la hauteur éditée.
      const segs = [];
      let start = next.startBeat;
      let i = 0;
      while (start < next.endBeat - 1e-6 && segs.length <= MAX_FLOW_PAGES * spec.systems) {
        const { page, system } = splitFlow(start, spec);
        const boundary = systemBoundaryBeat(page, system, spec);
        const end = Math.min(next.endBeat, boundary);
        const old = (orig.segments ?? []).find(s =>
          s.system === system && (s.page ?? 0) === page) ?? (orig.segments ?? [])[i];
        segs.push({
          ...(old ?? {}),
          page,
          system,
          startBeat: start,
          endBeat: end,
          localStart: i === 0 ? splitFlow(start, spec).time : 0,
          localEnd: boundary - end < 1e-6 ? spec.beatsPerLine - 1 : splitFlow(end, spec).time,
          first: i === 0,
          last: next.endBeat - end < 1e-6,
          yLeft: Number.isFinite(old?.yLeft) ? old.yLeft + dy : undefined,
          yRight: Number.isFinite(old?.yRight) ? old.yRight + dy : undefined,
          originY: Number.isFinite(old?.originY) ? old.originY + dy : undefined
        });
        start = end;
        i++;
      }
      next.segments = segs;
      Object.assign(arc, next);
      syncArcSegments(arc, spec);
    }
  }

  function translateNoteOrigins(origins, deltaBeat, deltaMidi) {
    const spec = geometry().spec;
    for (const [id, orig] of origins) {
      const note = score.notes.find(n => n.id === id);
      if (!note) continue;
      // Écriture directe : moveNote() re-snapperait chaque beat sur la
      // division de l'arc et détruirait la géométrie relative du groupe.
      const sub = measureAt(score, orig.beat).subdivision;
      const wrap = raw => resolveBeat(raw,
        deltaBeat >= 0 ? raw - 1e-6 : raw + 1e-6, sub, editWriteLimit(raw), spec);
      note.beat = wrap(orig.beat + deltaBeat);
      note.midi = clampNoteMidi(score, orig.midi + deltaMidi, note.beat);
      // Le chevron suit sa tête sans être re-snappé : sinon la durée change.
      // La barre n'étant pas jouable, on l'installe dans le système suivant
      // (ou on le ramène à la dernière colonne en reculant).
      if (Number.isFinite(orig.endBeat)) {
        const end = wrap(orig.endBeat + deltaBeat);
        if (end > note.beat) note.endBeat = end;
        else delete note.endBeat;
      }
    }
  }

  // Déplacement vertical aux flèches : même contrat que le glisser souris.
  // Un franchissement de ligne rouge crée un SOE ; toutes les notes d'un même
  // temps suivent le signe, donc l'intervalle d'un accord reste intact. On ne
  // borne plus chaque note séparément sur Ko : c'est ce qui entassait le
  // groupe sur la ligne rouge.
  function keyVerticalBeat(info) {
    return info.note.beat.toFixed(6);
  }

  function planVerticalMove(ids, deltaMidi) {
    if (!deltaMidi) return null;
    const infos = [];
    for (const id of new Set(ids)) {
      const note = score.notes.find(n => n.id === id);
      if (!note || !Number.isFinite(note.midi)) continue;
      const track = note.trackId ?? activeTrack();
      const la = trackLaMidi(score, track);
      const register = trackRegister(score, track);
      const target = Math.round(note.midi) + deltaMidi;
      const shift = octaveShiftAtBeat(score, note.beat, track);
      infos.push({
        id, note, trackId: track, la, register, target,
        // Le franchissement se juge sur le registre NORMAL : la rouge d'un
        // SOE garde la même fréquence que celle du système.
        high: target > la + register.maxOffset,
        low: target < la + register.minOffset,
        current: shift > 0 ? 'down' : shift < 0 ? 'up' : null
      });
    }
    if (!infos.length) return null;

    // Un seul signe par temps. Si aucune note de l'accord ne franchit la
    // rouge, on garde le signe déjà en vigueur : ses notes restent bornées
    // dans le registre écrit décalé, comme avec clampNoteMidi().
    const beatState = new Map();
    for (const info of infos) {
      const key = keyVerticalBeat(info);
      const state = beatState.get(key) ?? { direction: info.current, crosses: false };
      if (info.high) {
        state.crosses = true;
        state.direction = 'down';
      } else if (info.low && state.direction !== 'down') {
        state.crosses = true;
        state.direction = 'up';
      }
      beatState.set(key, state);
    }

    let changed = false;
    const changes = infos.map(info => {
      const state = beatState.get(keyVerticalBeat(info));
      const direction = state?.direction ?? null;
      const shift = direction === 'down' ? 12 : direction === 'up' ? -12 : 0;
      const midi = clampMidi(info.target, info.la, shift, info.register);
      if (midi !== info.note.midi) changed = true;
      return {
        id: info.id, midi, beat: info.note.beat, direction,
        trackId: info.trackId,
        crosses: state?.crosses ?? false
      };
    });
    return changed ? changes : null;
  }

  function applyVerticalMove(changes) {
    // Poser d'abord toutes les hauteurs des temps qui franchissent, pour que
    // la création du SOE voie l'accord entier et les notes successives,
    // exactement comme le glisser souris.
    for (const item of changes) {
      if (!item.crosses || !item.direction) continue;
      const note = score.notes.find(n => n.id === item.id);
      if (note) note.midi = item.midi;
    }
    const seen = new Set();
    for (const item of changes) {
      if (!item.crosses || !item.direction || seen.has(item.beat)) continue;
      seen.add(item.beat);
      ensureOctaveSpan(score, item.beat, item.direction, item.trackId);
    }
    for (const item of changes) {
      const note = score.notes.find(n => n.id === item.id);
      if (note) note.midi = item.midi;
    }
    syncOctaveSpans(score);
  }

  // Déplacement d'une note avec chevron solidaire. Contrairement à moveNote(),
  // la fin n'est ni tronquée à l'attaque suivante ni re-snappée : le chevron
  // garde sa durée exacte, y compris en franchissant une barre ou un arc.
  function moveNoteKeepingEnd(id, midi, beat) {
    const note = score.notes.find(n => n.id === id);
    const spec = geometry().spec;
    if (!note) return;
    const next = clampFlowBeat(beat, editWriteLimit(beat));
    const delta = next - note.beat;
    note.midi = clampNoteMidi(score, midi, next);
    if (Number.isFinite(note.endBeat)) {
      const raw = note.endBeat + delta;
      const sub = measureAt(score, note.beat).subdivision;
      // La barre n'est pas jouable : en avançant, le chevron s'installe au
      // temps 0 du système suivant ; en reculant, à la dernière colonne.
      const end = resolveBeat(raw, delta >= 0 ? raw - 1e-6 : raw + 1e-6, sub,
        editWriteLimit(raw), spec);
      if (end > next) note.endBeat = end;
      else delete note.endBeat;
    }
    note.beat = next;
  }

  function groupBeatStep(anchorBeat, shift = false) {
    return shift ? 1 : 1 / measureAt(score, anchorBeat).subdivision;
  }

  function groupBeatBounds(noteOrigins, arcOrigins) {
    let min = Infinity;
    let max = -Infinity;
    for (const o of noteOrigins?.values() ?? []) {
      min = Math.min(min, o.beat);
      max = Math.max(max, o.beat);
    }
    for (const o of arcOrigins?.values() ?? []) {
      min = Math.min(min, o.startBeat);
      max = Math.max(max, o.endBeat);
    }
    return { min, max };
  }

  function groupDeltaBeat(dx, step, bounds) {
    const raw = Math.round((dx / GRID.beat) / step) * step;
    const target = bounds.max + Math.max(0, raw);
    return Math.max(-bounds.min, Math.min(editWriteLimit(target) - bounds.max, raw));
  }

  // --- Copie / coupe / collage -------------------------------------------
  function copySelection(withChords = true) {
    const notes = showRest() ? selectedIds('n:').map(id => {
      const note = score.notes.find(n => n.id === id);
      return note ? {
        id, midi: note.midi, beat: note.beat,
        endBeat: Number.isFinite(note.endBeat) ? note.endBeat : null,
        velocity: note.velocity ?? DEFAULT_VELOCITY
      } : null;
    }).filter(Boolean) : [];
    const arcs = showRest() ? selectedIds('a:').map(id => {
      const arc = (score.arcs ?? []).find(a => a.id === id);
      return arc ? cloneArcs([arc])[0] : null;
    }).filter(Boolean) : [];
    const chords = withChords && showChords() ? selectedIds('c:').map(id => {
      const chord = (score.chords ?? []).find(c => c.id === id);
      return chord ? {
        id, beat: chord.beat, midi: chord.midi, quality: chord.quality
      } : null;
    }).filter(Boolean) : [];
    if (!notes.length && !arcs.length && !chords.length) return null;
    return {
      notes, arcs, chords,
      anchor: Math.min(
        ...notes.map(n => n.beat),
        ...arcs.map(a => a.startBeat),
        ...chords.map(c => c.beat))
    };
  }

  function pasteData(data, targetBeat, doCheckpoint = true, skipConflicts = false) {
    const spec = specOf(geometry());
    if (!data) return null;
    // v227 : un presse-papiers mixte ne colle que les catégories visibles ;
    // l'ancre est recalculée sur les éléments réellement collés.
    const filtered = {
      notes: showRest() ? (data.notes ?? []) : [],
      arcs: showRest() ? (data.arcs ?? []) : [],
      chords: showChords() ? (data.chords ?? []) : []
    };
    if (!filtered.notes.length && !filtered.arcs.length && !filtered.chords.length) return null;
    const anchor = Math.min(
      ...filtered.notes.map(n => n.beat),
      ...filtered.arcs.map(a => a.startBeat),
      ...filtered.chords.map(c => c.beat));
    if (doCheckpoint) checkpoint();
    const delta = (Number(targetBeat) || 0) - anchor;
    const forward = delta >= 0;
    // La barre de fin de ligne n'est jamais une position de note. En avançant
    // on passe au système suivant ; en reculant on reste sur la dernière
    // colonne jouable du système courant.
    const wrapBeat = value => {
      const raw = clampFlowBeat(value, editWriteLimit(value));
      const sub = measureAt(score, raw).subdivision;
      return resolveBeat(raw, forward ? raw - 1e-6 : raw + 1e-6, sub,
        editWriteLimit(raw), spec);
    };
    const sourceArcIds = new Set(filtered.arcs.map(a => a.id));
    const noteIds = new Map();
    const keys = [];
    score.__pasting = true;

    for (const item of filtered.notes) {
      // Le drapeau évite le re-snap : les écarts relatifs du groupe sont
      // préservés, y compris dans un arc à division fine.
      const beat = wrapBeat(item.beat + delta);
      const note = addNote(score, item.midi, beat, null, null, item.velocity);
      note.beat = beat;
      if (item.endBeat != null) {
        const end = wrapBeat(item.endBeat + delta);
        if (end > beat) note.endBeat = end;
        else delete note.endBeat;
      } else delete note.endBeat;
      noteIds.set(item.id, note.id);
      keys.push(noteKey(note.id));
    }

    const chordIds = new Map();
    for (const item of filtered.chords) {
      const chord = createChord(score, {
        beat: wrapBeat(item.beat + delta),
        midi: item.midi, quality: item.quality, trackId: activeTrack()
      });
      chordIds.set(item.id, chord.id);
      keys.push(chordKey(chord.id));
    }

    const created = filtered.arcs.map(item => {
      const startBeat = wrapBeat(item.startBeat + delta);
      let endBeat = wrapBeat(item.endBeat + delta);
      if (!(endBeat > startBeat)) {
        endBeat = Math.min(editWriteLimit(startBeat), startBeat + 1 / (item.division || 3));
      }
      const sourceSpec = arcFrame(item);
      const destSpec = trackFrame(activeTrack());
      const step = flowPageStep();
      // Conversion de la référence source vers la référence native de la piste
      // cible : la projection à l'écran reste celle de l'original. Le beat
      // source et le beat collé peuvent appartenir à des systèmes différents.
      const convertY = (sourceBeat, destBeat, y) => {
        const from = splitFlow(sourceBeat, sourceSpec);
        const to = splitFlow(destBeat, destSpec);
        const dy = (to.page - from.page) * step
          + systemTopY(to.system, destSpec, geometry())
          - systemTopY(from.system, sourceSpec, null);
        return (Number.isFinite(y) ? y : 0) + dy;
      };
      const oldSegs = item.segments ?? [];
      const arc = createArc(score, {
        startBeat, endBeat,
        trackId: activeTrack(),
        division: item.division,
        orientation: item.orientation,
        originY: convertY(oldSegs[0]?.startBeat ?? item.startBeat, startBeat,
          oldSegs[0]?.originY ?? item.originY ?? 0)
      });
      // Reprendre la géométrie de l'original (hauteur, courbure, chiffre
      // déplacé) dans le repère de la piste collée.
      if (oldSegs.length) {
        arc.segments = oldSegs.map((seg, i) => {
          const s = wrapBeat(seg.startBeat + delta);
          const e = i === oldSegs.length - 1 ? arc.endBeat : wrapBeat(seg.endBeat + delta);
          const at = splitFlow(s, destSpec);
          const boundary = systemBoundaryBeat(at.page, at.system, destSpec);
          const dy = convertY(seg.startBeat, s, 0);
          return {
            ...seg,
            page: at.page,
            system: at.system,
            startBeat: s,
            endBeat: e,
            localStart: i === 0 ? splitFlow(s, destSpec).time : 0,
            localEnd: boundary - e < 1e-6
              ? destSpec.beatsPerLine - 1 : splitFlow(e, destSpec).time,
            yLeft: (Number.isFinite(seg.yLeft) ? seg.yLeft : 0) + dy,
            yRight: (Number.isFinite(seg.yRight) ? seg.yRight : 0) + dy,
            originY: (Number.isFinite(seg.originY) ? seg.originY : 0) + dy,
            first: i === 0,
            last: i === oldSegs.length - 1
          };
        });
        const first = arc.segments[0];
        if (first) {
          arc.yLeft = first.yLeft;
          arc.yRight = first.yRight;
          arc.originY = first.originY;
          arc.bulge = first.bulge;
        }
      }
      return { item, arc };
    });
    const arcIds = new Map(created.map(({ item, arc }) => [item.id, arc.id]));
    for (const { item, arc } of created) {
      arc.parentId = item.parentId != null ? (arcIds.get(item.parentId) ?? null) : null;
      // Recalcule yLeft/yRight/originY de l'arc à partir de son premier segment.
      syncArcSegments(arc, spec);
    }
    for (const { arc } of created) {
      // On tolère la copie exacte de l'arc source, mais aucun conflit avec
      // un arc tiers n'est accepté.
      if (!skipConflicts && arcConflict(score, arc, sourceArcIds)) removeArc(score, arc.id);
      else keys.push(`a:${arc.id}`);
    }
    clampEndBeats(score, noteIds.values());
    delete score.__pasting;
    return { noteIds, chordIds, arcIds, keys };
  }

  function copyToClipboard() {
    const data = copySelection();
    if (data) clipboard = data;
    return !!data;
  }

  function pasteAt(targetBeat) {
    const result = pasteData(clipboard, targetBeat);
    if (!result) return false;
    selected.clear();
    for (const key of result.keys) selected.add(key);
    clearHover();
    refresh();
    return true;
  }

  function cutSelection() {
    pruneSelection();
    const data = copySelection();
    if (!data) return false;
    checkpoint();
    for (const id of selectedIds('n:')) removeNote(score, id);
    for (const id of selectedIds('c:')) removeChord(score, id);
    for (const id of selectedIds('a:')) removeArc(score, id);
    selected.clear();
    clearHover();
    clipboard = data;
    refresh();
    return true;
  }

  // Alt+glisser : on duplique le groupe sélectionné sur place, puis on
  // réutilise le glisser rigide existant pour déplacer uniquement les copies.
  function duplicateForAltDrag() {
    // La copie par Alt+glisser reste limitée aux notes et aux arcs : les
    // accords sélectionnés ne suivent pas le glisser de groupe.
    const data = copySelection(false);
    if (!data) return null;
    checkpoint();
    const result = pasteData(data, data.anchor, false, true);
    const noteIds = new Map();
    const arcIds = new Map();
    for (const item of data.notes) {
      const orig = score.notes.find(n => n.id === item.id);
      const copyId = result.noteIds.get(item.id);
      if (orig && copyId != null) noteIds.set(orig.id, copyId);
    }
    for (const item of data.arcs) {
      const copyId = result.arcIds.get(item.id);
      if (copyId != null) arcIds.set(item.id, copyId);
    }
    selected.clear();
    for (const id of noteIds.values()) selected.add(noteKey(id));
    for (const id of arcIds.values()) selected.add(`a:${id}`);
    clearHover();
    refresh();
    return { noteIds, arcIds };
  }

  // Restaure l'état figé au pointerdown quand Alt arrive en cours de geste.
  function restoreDragSource(source) {
    for (const item of source.notes) {
      const note = score.notes.find(n => n.id === item.id);
      if (!note) continue;
      note.midi = item.midi;
      note.beat = item.beat;
      if (item.endBeat != null) note.endBeat = item.endBeat;
      else delete note.endBeat;
    }
    for (const item of source.arcs) {
      const arc = score.arcs.find(a => a.id === item.id);
      if (arc) Object.assign(arc, cloneArcs([item])[0]);
    }
    selected.clear();
    for (const item of source.notes) selected.add(noteKey(item.id));
    for (const item of source.arcs) selected.add(`a:${item.id}`);
  }

  // Prépare le drag sur les seules copies, dans les deux axes, sans verrou.
  function beginAltDrag(copyNote, copyArc, duplicates, p) {
    const targetNoteId = copyNote?.id ?? null;
    const targetArcId = copyArc?.id ?? null;
    const groupNotes = [...duplicates.noteIds.values()];
    const groupArcs = [...duplicates.arcIds.values()];
    const groupNoteOrigins = new Map(groupNotes.map(id => {
      const n = score.notes.find(item => item.id === id);
      return [id, {
        midi: n.midi, beat: n.beat,
        endBeat: Number.isFinite(n.endBeat) ? n.endBeat : null
      }];
    }));
    const groupArcOrigins = new Map(groupArcs.map(id => [
      id, cloneArcs([score.arcs.find(a => a.id === id)])[0]
    ]));
    if (copyNote) {
      const origin = dragOrigin(copyNote);
      origin.pointerX = p.x;
      origin.pointerY = p.y;
      drag = {
        kind: 'notes', id: targetNoteId, origin, axis: null, checkpointed: true,
        altCopy: true, subdivision: measureAt(score, copyNote.beat).subdivision,
        group: groupNotes,
        groupArcOrigins,
        groupNoteOrigins,
        groupOrigins: new Map(groupNotes.map(id => {
          const n = score.notes.find(item => item.id === id);
          return [id, { midi: n.midi, beat: n.beat,
            system: project(n.beat, n.trackId ?? activeTrack()).system }];
        }))
      };
    } else {
      const seg = arcSegments(copyArc, arcFrame(copyArc))[0];
      drag = {
        kind: 'arc', id: targetArcId, segment: 0, mode: 'body',
        checkpointed: true, altCopy: true,
        subdivision: measureAt(score, copyArc.startBeat).subdivision,
        groupNoteOrigins, groupArcOrigins,
        origin: {
          pointerX: p.x, pointerY: p.y,
          yLeft: seg.yLeft, yRight: seg.yRight,
          numberOffset: { ...(seg.numberOffset ?? { x: 0, y: 0 }) }
        }
      };
    }
  }

  // Alt peut être activé après le pointerdown : on transforme le geste en
  // copie avant d'appliquer le moindre déplacement.
  function convertDragToCopy(event, p) {
    const source = drag?.source;
    if (!source || drag.altCopy || !altActive(event)) return;
    const origin = {
      x: drag.origin?.pointerX ?? p.x,
      y: drag.origin?.pointerY ?? p.y
    };
    if (drag.checkpointed) {
      // Le micro-déplacement éventuel est annulé : il ne restera qu'un undo.
      undoStack.pop();
      redoStack.length = 0;
    }
    restoreDragSource(source);
    const duplicates = duplicateForAltDrag();
    if (!duplicates) return;
    // Le point d'appui peut être une note ou son chevron : dans les deux cas
    // drag.id est l'id de la note, donc la copie à saisir est la même.
    const targetNoteId = drag.kind === 'arc' ? null
      : duplicates.noteIds.get(drag.id) ?? null;
    const targetArcId = drag.kind === 'arc'
      ? duplicates.arcIds.get(drag.id) ?? null : null;
    const copyNote = targetNoteId != null
      ? score.notes.find(n => n.id === targetNoteId) : null;
    const copyArc = targetArcId != null
      ? score.arcs.find(a => a.id === targetArcId) : null;
    if (!copyNote && !copyArc) return;
    // On garde le point d'appui d'origine : le mouvement déjà effectué avant
    // Alt n'est pas perdu et la copie ne saute pas sous le curseur.
    beginAltDrag(copyNote, copyArc, duplicates, origin);
  }

  // Le glisser part du centre réel de la note. L'axe dominant est verrouillé :
  // vertical ⇒ hauteur dans le système, horizontal ⇒ beat absolu (donc
  // passage possible au système suivant en fin de ligne).
  function candidateFromDrag(p, event) {
    const origin = drag.origin;
    const g = geometry();
    const dragLa = g.laMidis?.[origin.system] ?? score.laMidi;
    const dragRegister = g.registers?.[origin.system];
    const dx = p.x - origin.pointerX;
    const dy = p.y - origin.pointerY;
    const threshold = 1.5;

    if (!altActive(event) && !drag.axis && Math.hypot(dx, dy) < threshold) {
      return { midi: origin.midi, beat: origin.beat };
    }

    // Alt+glisser n'a PAS de verrouillage d'axe : horizontal et vertical
    // s'appliquent ensemble, comme pour un déplacement de groupe.
    if (drag.altCopy || altActive(event)) {
      const delta = Math.round((dx / GRID.beat) * drag.subdivision) / drag.subdivision;
      const raw = origin.beat + delta;
      return {
        midi: clampMidi(origin.midi - Math.round(dy / STEP), dragLa,
          octaveShiftAtBeat(score, origin.beat, origin.trackId), dragRegister),
        beat: clampFlowBeat(raw, editWriteLimit(raw))
      };
    }

    if (!drag.axis) drag.axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';

    if (drag.axis === 'y') {
      const systems = geometry().systems;
      const bounds = systemNoteBounds(origin.system, dragLa, systems, 0, g);
      // L'origine porte l'y absolu (page comprise) : on revient à l'y local
      // de la page avant de chercher la hauteur dans le système d'origine.
      // Au-delà des lignes rouges, on change de registre : la note Ko reste
      // écrite sur sa ligne, déplacée d'un octave par la portée créée.
      const rawY = flowLocalY(origin.y) + dy * 0.5;
      const shift = rawY < bounds.top - 1e-6 ? 12
        : rawY > bounds.bottom + 1e-6 ? -12 : 0;
      // Au-delà d'une ligne rouge, la note ne sort pas du système : elle
      // bascule sur la ligne horizontale du symbole (une octave plus haut en
      // registre aigu, une octave plus bas en registre grave). Borner y avant
      // nearestMidi évite aussi de dépendre du rayon d'accroche quand le
      // glisser dépasse largement la frontière.
      // Le signe ne s'impose que si la note dépasse la rouge : au-delà, on
      // pose la première note réellement au-dessus (Ko + 1), pas Ko lui-même.
      const y = shift > 0
        ? Math.max(bounds.top + OCTAVE - STEP, Math.min(bounds.bottom, rawY))
        : shift < 0
          ? Math.max(bounds.top, Math.min(bounds.bottom - OCTAVE + STEP, rawY))
          : Math.max(bounds.top, Math.min(bounds.bottom, rawY));
      const midi = nearestMidi(y, dragLa, origin.system, systems, shift, g);
      return midi == null ? null : { midi, beat: origin.beat, octaveShift: shift };
    }

    const raw = origin.beat + dx / GRID.beat;
    // Glisser : division active au point d'origine (arc ou mesure).
    const beat = resolveArcBeat(score, raw, origin.beat);
    return { midi: origin.midi, beat };
  }

  function markBeatAt(key) {
    if (typeof key !== 'string') return null;
    if (key.startsWith('m:')) return Number(key.slice(2));
    if (key.startsWith('t:')) return Number(key.slice(2));
    return null;
  }

  function isMarkKey(key) {
    return typeof key === 'string' && (key.startsWith('m:') || key.startsWith('t:'));
  }

  function markTargetAt(event) {
    const tempoNode = event.target?.closest?.('[data-tempo-role="bpm"]');
    if (tempoNode) return { type: 'tempo', beat: Number(tempoNode.dataset.tempoBeat) || 0, node: tempoNode };
    const measureNode = event.target?.closest?.('[data-measure-role]');
    if (measureNode) {
      return { type: 'measure', beat: Number(measureNode.dataset.measureBeat) || 0,
        node: measureNode, role: measureNode.dataset.measureRole };
    }
    return null;
  }

  const MARK_EPS = 1e-6;
  const clampMark = (v, min, max) => Math.max(min, Math.min(max, v));

  // Bornes de l'ancre texte dans la page (même convention que le renderer).
  function pageMarkBounds() {
    const g = geometry();
    const spec = specOf(g);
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

  function ensureMeasureMark(beat) {
    const at = Math.max(0, Number(beat) || 0);
    const existing = (score.measures ?? []).find(m => Math.abs(m.beat - at) < MARK_EPS);
    if (existing) return existing;
    const m = measureAt(score, at);
    return setMeasure(score, at, m.beats, m.subdivision);
  }

  function ensureTempoMarkAt(beat) {
    const at = Math.max(0, Number(beat) || 0);
    const existing = (score.tempos ?? []).find(m => Math.abs(m.beat - at) < MARK_EPS);
    if (existing) return existing;
    return setTempoMark(score, at, tempoAt(score, at));
  }

  function setMarkOffset(type, beat, dx, dy) {
    const mark = type === 'measure' ? ensureMeasureMark(beat) : ensureTempoMarkAt(beat);
    const ndx = Math.round(clampMark(dx, -5000, 5000) * 2) / 2;
    const ndy = Math.round(clampMark(dy, -5000, 5000) * 2) / 2;
    if (ndx === 0) delete mark.dx; else mark.dx = ndx;
    if (ndy === 0) delete mark.dy; else mark.dy = ndy;
    // Bornage fin sur la position finale (ancre + offset) fait par le renderer
    // à l'affichage ; ici on borne seulement l'offset de manière large.
    return mark;
  }

  // Édition intégrée des champs du SVG (mesure et tempo) : clic, saisie,
  // Entrée valide, Échap annule. Un seul chemin pour les trois champs.
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function editSvgField(role, targetNode = null) {
    const isTempo = role === 'bpm';
    if (isTempo && tempo?.editable === false) return;
    const node = targetNode ?? svg.querySelector(isTempo
      ? '[data-tempo-role="bpm"]' : `[data-measure-role="${role}"]`);
    if (!node) return;
    const beat = Number(isTempo ? node.dataset.tempoBeat : node.dataset.measureBeat) || 0;
    const current = measureAt(score, beat);
    const value = isTempo
      ? (tempo?.valueAt?.(beat) ?? tempoAt(score, beat) ?? renderer.tempo ?? 120)
      : (role === 'beats' ? current.beats : current.subdivision);
    const box = node.getBBox();
    const foreign = document.createElementNS(SVG_NS, 'foreignObject');
    foreign.setAttribute('x', (box.x - 3).toFixed(2));
    foreign.setAttribute('y', (box.y - 4).toFixed(2));
    foreign.setAttribute('width', isTempo ? '62' : '42');
    foreign.setAttribute('height', '30');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = isTempo ? formatBpm(value) : String(value);
    input.setAttribute('aria-label', isTempo ? 'Tempo en battements par minute'
      : role === 'beats' ? 'Temps par mesure' : 'Subdivision du temps');
    const font = isTempo || role === 'subdivision' ? MEASURE.smallFont : MEASURE.bigFont;
    Object.assign(input.style, {
      width: isTempo ? '56px' : '36px', height: '24px', font: `${font}px sans-serif`,
      border: '1px solid #1e66cc', background: '#fff', padding: '0 2px'
    });
    foreign.appendChild(input);
    node.parentNode.appendChild(foreign);
    input.focus();
    input.select();

    let closed = false;
    const close = commit => {
      if (closed) return;
      closed = true;
      const next = Number(input.value.trim());
      const valid = commit && Number.isFinite(next) && next > 0;
      if (valid) {
        if (isTempo) {
          checkpoint(); // le tempo est désormais une donnée du score v7
          if (tempo?.setAt) tempo.setAt(beat, next);
          else tempo?.set?.(next);
        } else {
          checkpoint();
          const oldSub = current.subdivision;
          setMeasure(score, beat,
            role === 'beats' ? next : current.beats,
            role === 'subdivision' ? next : current.subdivision);
          // V223 : changer la subdivision d'une mesure peut libérer des attaques
          // hors grille (triolets importés en /6, passages en /2) ; on régénère
          // les arcs de cette région sans toucher aux arcs ni aux notes existants.
          if (role === 'subdivision'
              && measureAt(score, beat).subdivision !== oldSub) {
            const until = (score.measures ?? [])
              .filter(m => m.beat > beat + 1e-6)
              .map(m => m.beat)
              .sort((a, b) => a - b)[0] ?? Infinity;
            regenerateRegionArcs(score, beat, until);
          }
        }
      }
      foreign.remove();
      if (valid) refresh();
    };
    input.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Enter') { event.preventDefault(); close(true); }
      else if (event.key === 'Escape') { event.preventDefault(); close(false); }
    });
    input.addEventListener('blur', () => close(true));
  }

  // v225 : édition intégrée du titre, de l'auteur et des commentaires.
  function editTextField(kind, id = null, opts = {}) {
    if (textEdit) textEdit.close(false);
    const layer = svg.querySelector('#page-text');
    if (!layer) return;
    const g = geometry();
    const spec = textLayoutSpec(g.layoutId ?? score.layout ?? 'landscape');
    const pageWidth = spec.view.width;
    const pageSize = g.pageHeight ?? PAGE_STEP;
    const comment = kind === 'comment'
      ? (score.comments ?? []).find(c => c.id === Number(id)) : null;
    if (kind === 'comment' && !comment) return;
    const current = kind === 'title' ? (score.title ?? '')
      : kind === 'author' ? (score.author ?? '') : comment.text;
    const multiline = kind === 'comment';
    let fx, fy, fw, fh;
    if (kind === 'title') {
      fw = Math.min(pageWidth - 40, 560);
      fx = (pageWidth - fw) / 2; fy = 2; fh = 30;
    } else if (kind === 'author') {
      const right = textRightEdge(g);
      fw = 280; fx = right - fw; fy = AUTHOR_Y - 18; fh = 24;
    } else {
      const p = Number(comment.page) || 0;
      fw = Math.min(320, Math.max(100, pageWidth - comment.x - COMMENT_MARGIN));
      fx = comment.x - 4;
      fy = comment.y + p * pageSize - 12;
      fh = Math.max(52, commentLines(current).length * COMMENT_LINE + 14);
    }
    const foreign = document.createElementNS(SVG_NS, 'foreignObject');
    foreign.setAttribute('x', fx.toFixed(2));
    foreign.setAttribute('y', fy.toFixed(2));
    foreign.setAttribute('width', fw.toFixed(2));
    foreign.setAttribute('height', fh.toFixed(2));
    const input = document.createElement(multiline ? 'textarea' : 'input');
    if (!multiline) input.type = 'text';
    input.value = current;
    input.setAttribute('aria-label', kind === 'title' ? 'Titre de la partition'
      : kind === 'author' ? 'Nom de l’auteur' : 'Commentaire musical');
    Object.assign(input.style, {
      width: '100%', height: '100%', boxSizing: 'border-box',
      font: kind === 'title' ? `${TITLE_FONT}px Arial, sans-serif`
        : kind === 'author' ? `${AUTHOR_FONT}px Arial, sans-serif`
          : `${COMMENT_FONT}px Arial, sans-serif`,
      fontWeight: kind === 'title' ? '700' : '400',
      lineHeight: `${COMMENT_LINE}px`,
      textAlign: kind === 'title' ? 'center' : kind === 'author' ? 'right' : 'left',
      border: '1px solid #1e66cc', background: '#fff', color: '#000',
      padding: '1px 3px', resize: 'none', outline: 'none'
    });
    foreign.appendChild(input);
    layer.appendChild(foreign);
    input.focus();
    if (!multiline) input.select();
    let closed = false;
    const close = commit => {
      if (closed) return;
      closed = true;
      if (textEdit?.foreign === foreign) textEdit = null;
      const limit = kind === 'comment' ? TEXT_LIMITS.comment : TEXT_LIMITS[kind];
      const next = cleanText(input.value, limit);
      foreign.remove();
      if (commit && next !== current) {
        if (!opts.checkpointed) checkpoint();
        if (kind === 'comment') {
          setCommentText(score, id, next);
          selected.delete(commentKey(id));
        } else setTextMeta(score, kind, next);
        refresh();
      } else if (!commit && opts.isNew) {
        // Pose annulée : on efface le commentaire vierge et son point d'annulation.
        removeComment(score, id);
        selected.delete(commentKey(id));
        if (opts.checkpointed) undoStack.pop();
        refresh();
      }
    };
    textEdit = { foreign, close };
    input.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); close(false); }
      else if (event.key === 'Enter' && (!multiline || event.ctrlKey || event.metaKey)) {
        event.preventDefault(); close(true);
      }
    });
    input.addEventListener('blur', () => close(true));
  }

  svg.addEventListener('pointerdown', event => {
    activeEditor = editorToken;
    // Un contrôle de la barre d'outils / du mixer peut garder le focus clavier
    // (le pointerdown appelle preventDefault plus bas) : on le rend au score.
    // Les champs d'édition à l'intérieur du SVG ne sont jamais touchés.
    releaseFocus();
    ppHandled = false;
    // v225 : outil « Commentaire » armé, clic sur le vide de la page.
    const textTarget = textTargetAt(event);
    if (!textTarget) pendingTextDouble = null;
    if (commentTool && event.button === 0 && !textTarget) {
      event.preventDefault();
      pendingDouble = null;
      secondOfDouble = false;
      pendingTextDouble = null;
      textDrag = null;
      const p = pagePoint(event);
      checkpoint();
      const c = createComment(score, { page: p.page, x: p.x - 2, y: p.y - 8, text: '' });
      if (!c) { undoStack.pop(); return; }
      selected.clear();
      clearHover();
      refresh();
      editTextField('comment', c.id, { checkpointed: true, isNew: true });
      return;
    }
    // Ctrl/Cmd+clic : placer la PP sur la position cliquée, sans éditer la
    // note éventuellement dessous. Priorité sur la poignée, la mesure et le pan.
    if (playhead && event.button === 0
        && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      ppHandled = true;
      playhead.stop();
      viewPan = null;
      playheadDrag = null;
      handSuppressed = true;
      pendingDouble = null;
      secondOfDouble = false;
      pressMoved = false;
      const p = localPoint(event);
      const track = trackAtY(flowLocalY(p.y));
      if (geometry().layout === 'coupled') activateTrack(track, true);
      const raw = beatAtPoint(p, track);
      const snapped = snapToSubdivision(score, raw, track);
      playhead.setBeat(Math.max(0, Math.min(editLimit(snapped), snapped)));
      return;
    }
    // Tête de lecture : priorité sur notes, mesure et pan. L'appui arrête
    // une lecture en cours, puis le glisser fixe un beat entier.
    if (playhead && event.button === 0 && event.target?.closest?.('.playhead-hit')) {
      event.preventDefault();
      playhead.stop();
      viewPan = null;
      handSuppressed = true;
      pendingDouble = null;
      secondOfDouble = false;
      pressMoved = false;
      // Le déplacement est mesuré en pixels écran : le x SVG revient à zéro
      // à chaque changement de système, alors que le beat reste absolu.
      const viewW = svg.viewBox?.baseVal?.width || VIEW.width;
      const scale = viewTransform(geometry())?.scale ?? 1;
      const pxPerBeat = scale * GRID.beat * svg.getBoundingClientRect().width / viewW;
      const startPoint = localPoint(event);
      playheadDrag = {
        id: event.pointerId, startClientX: event.clientX, pxPerBeat,
        startViewY: zoom?.viewBox().y ?? 0,
        startBeat: playhead.beat,
        // Index ABSOLU de ligne : une ligne plus bas sur la page suivante
        // compte aussi +33 beats, comme un changement de système ordinaire.
        startSystem: flowPageOfY(startPoint.y) * geometry().rowsPerPage
          + playheadSystemOf(flowLocalY(startPoint.y)),
        subdivision: measureAt(score, playhead.beat).subdivision
      };
      svg.classList.add('scrubbing-playhead');
      try { svg.setPointerCapture(event.pointerId); } catch (_) {}
      return;
    }
    // Libellés M / BPM : clic simple = sélection + glisser, double clic = édition.
    const markTarget = markTargetAt(event);
    if (event.button === 0 && markTarget) {
      event.preventDefault();
      viewPan = null;
      playheadDrag = null;
      pendingDouble = null;
      secondOfDouble = false;
      pressMoved = false;
      const key = markTarget.type === 'tempo' ? `t:${markTarget.beat}` : `m:${markTarget.beat}`;
      const p = localPoint(event);
      if (event.shiftKey && markTarget.type === 'tempo') {
        pendingMarkDouble = null;
        markDrag = null;
        toggleKey(key);
        refresh();
        return;
      }
      const same = pendingMarkDouble
        && pendingMarkDouble.key === key
        && pendingMarkDouble.pointerId === event.pointerId
        && (performance.now() - pendingMarkDouble.time) < 450
        && Math.hypot(p.x - pendingMarkDouble.x, p.y - pendingMarkDouble.y) < 6;
      if (same) {
        pendingMarkDouble = null;
        markDrag = null;
        selectOnly(key);
        refresh();
        const role = markTarget.type === 'tempo' ? 'bpm' : markTarget.role;
        const selector = role === 'bpm'
          ? `#measure [data-tempo-role="bpm"][data-tempo-beat="${markTarget.beat}"]`
          : `#measure [data-measure-role="${role}"][data-measure-beat="${markTarget.beat}"]`;
        const liveNode = svg.querySelector(selector);
        editSvgField(role, liveNode);
        return;
      }
      pendingMarkDouble = { key, type: markTarget.type, beat: markTarget.beat, role: markTarget.role,
        pointerId: event.pointerId, time: performance.now(), x: p.x, y: p.y, moved: false };
      selectOnly(key);
      markDrag = {
        key, type: markTarget.type, beat: markTarget.beat, pointerId: event.pointerId,
        startX: p.x, startY: p.y, moved: false, started: false,
        // offsets au départ (du repère existant, ou 0 pour le repère par défaut)
        originDx: (markTarget.type === 'tempo'
          ? (score.tempos ?? []).find(m => Math.abs(m.beat - markTarget.beat) < 1e-6)?.dx
          : (score.measures ?? []).find(m => Math.abs(m.beat - markTarget.beat) < 1e-6)?.dx) || 0,
        originDy: (markTarget.type === 'tempo'
          ? (score.tempos ?? []).find(m => Math.abs(m.beat - markTarget.beat) < 1e-6)?.dy
          : (score.measures ?? []).find(m => Math.abs(m.beat - markTarget.beat) < 1e-6)?.dy) || 0,
        nodes: []
      };
      refresh();
      return;
    }
    // v225 : textes de page. Un commentaire se sélectionne et se déplace ;
    // un double clic ouvre la saisie. Titre et auteur s'éditent au double clic.
    if (event.button === 0 && textTarget) {
      event.preventDefault();
      viewPan = null;
      playheadDrag = null;
      pendingDouble = null;
      secondOfDouble = false;
      pressMoved = false;
      const p = pagePoint(event);
      const key = textTarget.kind === 'comment'
        ? commentKey(textTarget.id) : textTarget.kind;
      const same = pendingTextDouble
        && pendingTextDouble.key === key
        && pendingTextDouble.pointerId === event.pointerId
        && pendingTextDouble.page === p.page
        && (performance.now() - pendingTextDouble.time) < 450
        && Math.hypot(p.x - pendingTextDouble.x, p.y - pendingTextDouble.y) < 6;
      if (same) {
        pendingTextDouble = null;
        textDrag = null;
        if (textTarget.kind === 'comment') selectOnly(key);
        refresh();
        editTextField(textTarget.kind,
          textTarget.kind === 'comment' ? textTarget.id : null);
        return;
      }
      pendingTextDouble = { key, kind: textTarget.kind, page: p.page,
        pointerId: event.pointerId, time: performance.now(), x: p.x, y: p.y, moved: false };
      if (textTarget.kind === 'comment') {
        const c = (score.comments ?? []).find(item => item.id === textTarget.id);
        if (!c) return;
        if (event.shiftKey) { toggleKey(key); refresh(); return; }
        selectOnly(key);
        textDrag = {
          id: c.id, pointerId: event.pointerId, page: c.page,
          startX: p.x, startY: p.y, originX: c.x, originY: c.y,
          moved: false, checkpointed: false
        };
        refresh();
        try { svg.setPointerCapture(event.pointerId); } catch (_) {}
      }
      return;
    }
    if (event.button !== 0) return;
    viewPan = null;       // un appui précédent terminé hors du SVG ne doit pas rester armé
    playheadDrag = null;
    handSuppressed = false; // un nouvel appui réautorise la main au survol

    // La cible est mémorisée ici : au second pointerup, le <svg> a la capture
    // et event.target n'est plus la note. detail vaut 0 en navigation réelle.
    const noteId = noteIdAt(event);
    const endId = endIdAt(event);
    const arcTarget = arcTargetAt(event);
    const arcId = arcTarget?.id ?? null;
    const spanTarget = spanTargetAt(event);
    const chordId = chordIdAt(event);
    // La piste cliquée devient la seule éditable. Les autres restent visibles
    // mais aucun geste ne les touchera.
    if (noteId != null) {
      activateTrack(score.notes.find(n => n.id === noteId)?.trackId ?? activeTrack());
    } else if (endId != null) {
      activateTrack(score.notes.find(n => n.id === endId)?.trackId ?? activeTrack());
    } else if (arcId != null) {
      activateTrack((score.arcs ?? []).find(a => a.id === arcId)?.trackId ?? activeTrack());
    } else if (chordId != null) {
      activateTrack((score.chords ?? []).find(c => c.id === chordId)?.trackId ?? activeTrack());
    }

    pressMoved = false;
    const p = localPoint(event);
    // Cliquer dans le système d'un instrument le rend éditable, même sur le
    // vide : c'est la ligne qui désigne la piste en vue couplée.
    if (noteId == null && endId == null && arcId == null && chordId == null) {
      activateTrack(trackAtY(flowLocalY(p.y)));
    }
    const role = event.target?.closest?.('[data-measure-role]')?.dataset.measureRole ?? null;
    const info = {
      x: p.x, y: p.y, time: performance.now(), pointerId: event.pointerId,
      undoDepth: undoStack.length,
      selection: [...selected], arcTool, endTool, chordTool,
      role, noteId, endId, arcId, chordId, spanId: spanTarget?.id ?? null, onArc: !!arcTarget
    };
    // Un double clic est deux appuis courts au même endroit. On refuse le cas
    // où les deux appuis visent deux éléments DIFFÉRENTS (ex. shift-clic rapide
    // sur deux notes distinctes) : sinon le 2e est pris pour un double clic et
    // supprime/crée au lieu de sélectionner. Les autres cas (même élément,
    // vide→vide, élément→vide après refresh) restent acceptés comme avant.
    const sameTarget = pendingDouble
      && pendingDouble.noteId === noteId
      && pendingDouble.endId === endId
      && pendingDouble.arcId === arcId
      && pendingDouble.chordId === chordId
      && pendingDouble.spanId === (spanTarget?.id ?? null);
    const firstHadTarget = !!(pendingDouble && (
      pendingDouble.noteId != null || pendingDouble.endId != null
      || pendingDouble.arcId != null || pendingDouble.chordId != null
      || pendingDouble.spanId != null));
    const thisHasTarget = noteId != null || endId != null || arcId != null
      || chordId != null || spanTarget != null;
    const differentElements = firstHadTarget && thisHasTarget && !sameTarget;
    if (pendingDouble && !pendingDouble.moved
        && event.pointerId === pendingDouble.pointerId && sameSpot(pendingDouble, event)
        && !differentElements) {
      secondOfDouble = true; // même appui, même place, < 1 s
    } else {
      pendingDouble = info;
      secondOfDouble = false;
    }

    // Outil « arc » : appuyer au début, glisser jusqu'à la fin, relâcher.
    if (arcTool) {
      if (!showRest()) return;
      event.preventDefault();
      const g = geometry();
      const spec = specOf(g);
      const storage = trackFrame(activeTrack());
      const raw = localBeat(p, systemAtY(flowLocalY(p.y), g.systems, g));
      const parent = innermostArc(localScore(), raw);
      const startBeat = snapBeat(localScore(), raw);
      // Les points d'un arc sont toujours stockés en géométrie de flux du
      // score : on retire le décalage réel du système affiché vers la ligne
      // de flux (rang temporel du beat), jamais l'index de piste.
      const at = project(startBeat, activeTrack());
      const flowSystem = splitFlow(startBeat, storage).system;
      const shownSystem = at.system;
      const originY = flowLocalY(p.y)
        - systemShiftY(flowSystem, shownSystem, storage, g.spec, g);
      const slanted = !isCentered(arcSettings.orientation);
      arcDraft = {
        id: -1, trackId: activeTrack(), flowFrame: 'track',
        page: flowPageOfY(p.y), startBeat, endBeat: startBeat,
        division: arcSettings.division, orientation: arcSettings.orientation,
        flowSystem,
        shownSystem,
        ...(slanted
          ? endpointArcGeometry(startBeat, startBeat, arcSettings.orientation,
            parent?.id ?? null, originY, originY, storage)
          : defaultArcGeometry(startBeat, startBeat, arcSettings.orientation,
            parent?.id ?? null, originY, storage)),
        // V219 : l'appui fixe l'extrémité gauche d'un arc incliné.
        leftY: slanted ? originY : null,
        rightY: slanted ? originY : null,
        segments: []
      };
      renderer.setArcDraft(arcDraft, trackColor(activeTrack()), project);
      try { svg.setPointerCapture(event.pointerId); } catch (_) {}
      return;
    }

    // Outil « accords » : un clic pose le symbole de la qualité active, le
    // bord gauche du carré racine aligné sur la colonne du beat/subdivision,
    // centré sur la rangée de hauteur pointée. L'outil reste armé ; cliquer un
    // accord existant le sélectionne / le déplace normalement.
    if (chordTool && chordId == null) {
      if (!showChords()) return;
      event.preventDefault();
      const candidate = candidateAt(event);
      if (!candidate) return;
      checkpoint();
      createChord(score, {
        beat: candidate.beat, midi: candidate.midi,
        quality: chordQuality, trackId: candidate.trackId
      });
      // Le symbole posé n'est PAS sélectionné : choisir ensuite une autre
      // qualité arme l'outil pour le prochain accord sans modifier celui-ci.
      selected.clear();
      clearHover();
      refresh();
      return;
    }

    // Outil « fin de note » : le > se pose sur un point vide de la ligne.
    // Toutes les cibles déjà présentes (note, chevron, arc, plage) et les
    // gestes de sélection (Maj, Alt) restent disponibles : activer l'outil ne
    // doit jamais empêcher de sélectionner ni de glisser ce qui est dessus.
    if (endTool) {
      if (!showRest()) return;
      event.preventDefault();
      const selectableHit = noteId != null || endId != null || arcId != null
        || chordId != null || spanTarget != null || event.shiftKey || altActive(event);
      if (!selectableHit) {
        const endCandidate = candidateAt(event);
        if (!endCandidate) return;
        const track = endCandidate.trackId ?? activeTrack();
        const target = activeNoteAt(score, endCandidate.beat, endCandidate.midi, track)
          ?? lastNoteOnLineBefore(score, endCandidate.beat, endCandidate.midi, track);
        if (!target) return;
        const beat = endCandidate.beat;
        // Un accord déjà sélectionné reçoit un chevron sur chacune de ses
        // notes sélectionnées ; les notes non sélectionnées sont intactes.
        // La pile se reconnaît au beat d'attaque de la note visée, pas au
        // beat où le chevron est posé.
        const start = target.beat;
        const chord = selectedIds('n:').filter(id => {
          const note = score.notes.find(n => n.id === id);
          return note && Math.abs(note.beat - start) < 1e-6;
        });
        const targets = chord.length ? chord : [target.id];
        checkpoint();
        const placed = targets.filter(id => setEndBeat(score, id, beat));
        if (placed.length) {
          selected.clear();
          placed.forEach(id => selected.add(endKey(id)));
        }
        refresh();
        return;
      }
      // Cible sélectionnable : on continue vers la sélection et le glisser
      // normaux, exactement comme si l'outil n'était pas actif.
    }

    if (event.shiftKey && !altActive(event)) {
      event.preventDefault();
      if (arcId != null) { toggleKey(`a:${arcId}`); refresh(); return; }
      if (spanTarget) { toggleKey(`s:${spanTarget.id}`); refresh(); return; }
      if (chordId != null) { toggleKey(chordKey(chordId)); refresh(); return; }
      if (noteId != null) { toggleKey(noteKey(noteId)); refresh(); return; }
      if (endId != null) { toggleKey(endKey(endId)); refresh(); return; }
      // Maj+glisser sur le vide : cadre de sélection.
      marquee = { x1: p.x, y1: p.y, x2: p.x, y2: p.y, moved: false };
      renderer.setMarquee(viewOfFlowRect(marquee));
      try { svg.setPointerCapture(event.pointerId); } catch (_) {}
      return;
    }

    // Alt+glisser : on prépare la cible dès l'appui, mais la copie n'est créée
    // qu'au premier mouvement. Un simple Alt+clic ne duplique donc rien.
    // Les événements pointer pouvant perdre `altKey`, l'état clavier est
    // réinterrogé à chaque pointermove (voir convertDragToCopy).
    if (altActive(event) && (noteId != null || arcId != null || endId != null)) {
      event.preventDefault();
      pendingDouble = null;
      secondOfDouble = false;
      pressMoved = false;
      if (arcId != null && !selected.has(`a:${arcId}`)) selectOnly(`a:${arcId}`);
      else if (noteId != null && !selected.has(noteKey(noteId))) selectOnly(noteKey(noteId));
      else if (endId != null && !selected.has(endKey(endId))
        && !selected.has(noteKey(endId))) selectOnly(endKey(endId));
    }

    if (spanTarget) {
      const span = (score.octaveSpans ?? []).find(s => s.id === spanTarget.id);
      if (!span) return;
      if (!selected.has(`s:${span.id}`)) selectOnly(`s:${span.id}`);
      drag = {
        kind: 'span', id: span.id, handle: spanTarget.handle,
        checkpointed: false, source: copySelection(),
        origin: {
          pointerX: p.x, pointerY: p.y,
          startBeat: span.startBeat, endBeat: span.endBeat,
          beat: flowBeatAtPoint(p)
        }
      };
      try { svg.setPointerCapture(event.pointerId); } catch (_) {}
      event.preventDefault();
      refresh();
      return;
    }

    if (arcTarget) {
      const arc = (score.arcs ?? []).find(a => a.id === arcTarget.id);
      if (!arc) return;
      if (!selected.has(`a:${arcTarget.id}`)) selectOnly(`a:${arcTarget.id}`);
      const segs = arcSegments(arc, arcFrame(arc));
      const seg = segs[arcTarget.segment] ?? segs[0];
      drag = {
        kind: 'arc', id: arc.id, segment: segs.indexOf(seg),
        mode: arcTarget.handle, checkpointed: false,
        source: copySelection(),
        subdivision: measureAt(score, arc.startBeat).subdivision,
        groupNoteOrigins: mixedSelection() ? selectedNoteOrigins() : null,
        groupArcOrigins: mixedSelection() ? selectedArcOrigins() : null,
        // État figé du geste : le redimensionnement part toujours des beats et
        // des hauteurs de l'appui, jamais de l'image précédente.
        axisLock: null,
        origin: {
          pointerX: p.x, pointerY: p.y,
          yLeft: seg.yLeft, yRight: seg.yRight,
          startBeat: arc.startBeat, endBeat: arc.endBeat, parentId: arc.parentId,
          originalArc: { startBeat: arc.startBeat, endBeat: arc.endBeat, division: arc.division },
          notes: trackView(score, arc.trackId ?? activeTrack()).notes
            .filter(n => arcContains(arc, n.beat))
            .map(n => ({ id: n.id, beat: n.beat, endBeat: n.endBeat })),
          numberOffset: { ...(seg.numberOffset ?? { x: 0, y: 0 }) }
        }
      };
    } else if (chordId != null) {
      const chord = (score.chords ?? []).find(c => c.id === chordId);
      if (!chord) return;
      if (!selected.has(chordKey(chordId))) selectOnly(chordKey(chordId));
      const origin = chordDragOrigin(chord);
      origin.pointerX = p.x;
      origin.pointerY = p.y;
      drag = {
        kind: 'chord', id: chordId, origin, axis: null, checkpointed: false,
        subdivision: measureAt(score, chord.beat).subdivision
      };
    } else if (noteId != null) {
      const note = score.notes.find(n => n.id === noteId);
      if (!note) return;
      if (!selected.has(noteKey(noteId))) selectOnly(noteKey(noteId));
      const origin = dragOrigin(note);
      origin.pointerX = p.x;
      origin.pointerY = p.y;
      const group = selectedIds('n:');
      drag = {
        kind: 'notes', id: noteId, origin, axis: null, checkpointed: false,
        source: copySelection(),
        subdivision: measureAt(score, note.beat).subdivision,
        group,
        groupArcOrigins: mixedSelection() ? selectedArcOrigins() : null,
        groupNoteOrigins: mixedSelection() ? selectedNoteOrigins() : null,
        groupOrigins: new Map(group.map(id => {
          const item = score.notes.find(n => n.id === id);
          return [id, { midi: item.midi, beat: item.beat,
            system: project(item.beat, item.trackId ?? activeTrack()).system }];
        }))
      };
    } else if (endId != null) {
      if (!altActive(event)) selectOnly(endKey(endId));
      drag = {
        kind: 'end', id: endId, checkpointed: false,
        // Sous Alt, le chevron peut servir de point d'appui à la copie du
        // groupe sélectionné : on garde la sélection et la source figée.
        source: altActive(event) ? copySelection() : null,
        origin: { pointerX: p.x, pointerY: p.y }
      };
    } else {
      // Clic simple dans le vide : on désélectionne, sans créer de note.
      // Si le zoom est actif, on arme un pan qui ne partira qu'après 4 px.
      if (panArmable(event)) {
        viewPan = {
          id: event.pointerId, clientX: event.clientX, clientY: event.clientY,
          moved: false
        };
      }
      selected.clear();
      clearHover();
      refresh();
      return;
    }
    try { svg.setPointerCapture(event.pointerId); } catch (_) {}
    event.preventDefault();
    refresh();
  });

  svg.addEventListener('pointermove', event => {
    // v225 : glisser un commentaire dans les limites de sa page.
    if (textDrag && event.pointerId === textDrag.pointerId) {
      const p = pagePoint(event);
      if (pendingTextDouble && event.pointerId === pendingTextDouble.pointerId
          && Math.hypot(p.x - pendingTextDouble.x, p.y - pendingTextDouble.y) > 4) {
        pendingTextDouble.moved = true;
      }
      const dx = p.x - textDrag.startX;
      const dy = p.y - textDrag.startY;
      if (!textDrag.moved && Math.hypot(dx, dy) <= 4) return;
      const pos = clampCommentPosition(textDrag.originX + dx, textDrag.originY + dy,
        textLayoutSpec(score.layout ?? 'landscape'));
      if (!textDrag.moved) {
        textDrag.moved = true;
        pendingTextDouble = null;
        checkpoint();
        textDrag.checkpointed = true;
        svg.classList.add('dragging');
        try { svg.setPointerCapture(event.pointerId); } catch (_) {}
      }
      const c = (score.comments ?? []).find(item => item.id === textDrag.id);
      if (c) { c.x = pos.x; c.y = pos.y; }
      const node = svg.querySelector(`#page-text .comment[data-id="${textDrag.id}"]`);
      if (node) node.setAttribute('transform', `translate(${pos.x} ${pos.y})`);
      event.preventDefault();
      return;
    }
    if (pendingTextDouble && event.pointerId === pendingTextDouble.pointerId) {
      const p = pagePoint(event);
      if (Math.hypot(p.x - pendingTextDouble.x, p.y - pendingTextDouble.y) > 4) {
        pendingTextDouble.moved = true;
      }
    }
    // Glisser un libellé M/BPM (2 axes, pas 0.5, borné au rendu ; undo = 1 pas).
    if (markDrag && event.pointerId === markDrag.pointerId) {
      const p = localPoint(event);
      const dx = p.x - markDrag.startX;
      const dy = p.y - markDrag.startY;
      if (!markDrag.moved && Math.hypot(dx, dy) <= 4) return;
      if (!markDrag.moved) {
        markDrag.moved = true;
        markDrag.started = true;
        checkpoint();
        pendingMarkDouble = null;
        // Capturer les nœuds SVG vivants (reconstruits par refresh au pointerdown).
        const selector = markDrag.type === 'tempo'
          ? `#measure [data-tempo-role="bpm"][data-tempo-beat="${markDrag.beat}"]`
          : `#measure [data-measure-role][data-measure-beat="${markDrag.beat}"]`;
        markDrag.nodes = [...svg.querySelectorAll(selector)];
        svg.classList.add('dragging');
        try { svg.setPointerCapture(event.pointerId); } catch (_) {}
      }
      const ndx = Math.round((markDrag.originDx + dx) * 2) / 2;
      const ndy = Math.round((markDrag.originDy + dy) * 2) / 2;
      markDrag.dx = ndx;
      markDrag.dy = ndy;
      for (const node of markDrag.nodes) node.setAttribute('transform', `translate(${ndx} ${ndy})`);
      event.preventDefault();
      return;
    }
    // Pan au clic maintenu : on travaille en coordonnées écran, car la viewBox
    // se déplace sous le curseur et localPoint() change à chaque mouvement.
    if (viewPan && event.pointerId === viewPan.id) {
      const dx = event.clientX - viewPan.clientX;
      const dy = event.clientY - viewPan.clientY;
      if (viewPan.moved || Math.hypot(dx, dy) > 4) {
        if (!viewPan.moved) {
          viewPan.moved = true;
          pendingDouble = null;
          secondOfDouble = false;
          pressMoved = false;
          svg.classList.add('panning');
          try { svg.setPointerCapture(event.pointerId); } catch (_) {}
        }
        zoom.panBy(dx, dy);
        viewPan.clientX = event.clientX;
        viewPan.clientY = event.clientY;
        event.preventDefault();
        return;
      }
    }
    if (playheadDrag && event.pointerId === playheadDrag.id) {
      // Le beat de référence reste celui de l'appui : chaque mouvement est
      // mesuré depuis le point de départ, sans cumul (sinon la tête s'emballe).
      // Pas = subdivision de la mesure à l'appui, pas un temps entier.
      const raw = (event.clientX - playheadDrag.startClientX) / playheadDrag.pxPerBeat;
      const sub = playheadDrag.subdivision;
      const delta = Math.round(raw * sub) / sub;
      // Franchir une ligne rouge saute d'un système, donc de 33 beats — y
      // compris entre la dernière ligne d'une page et la première suivante.
      // La vue peut suivre la tête d'une page à l'autre pendant le geste :
      // on travaille dans la viewBox, où l'espacement des pages reste
      // PAGE_STEP, puis on annule le scale pour retrouver le système.
      const g = geometry();
      const heldViewY = viewPoint(event).y
        + ((zoom?.viewBox().y ?? 0) - playheadDrag.startViewY);
      const pageStep = g.pageHeight ?? PAGE_STEP;
      const page = Math.max(0, Math.floor(heldViewY / pageStep));
      const transform = viewTransform(g);
      const heldY = transform
        ? (heldViewY - page * pageStep - transform.ty) / transform.scale
        : flowLocalY(heldViewY, g);
      const absoluteSystem = page * g.rowsPerPage + playheadSystemOf(heldY);
      const systemDelta = absoluteSystem - playheadDrag.startSystem;
      const target = playheadDrag.startBeat + delta + systemDelta * specOf(g).playablePerLine;
      const beat = Math.max(0, Math.min(editLimit(target), target));
      if (beat !== playhead.beat) playhead.setBeat(beat);
      event.preventDefault();
      return;
    }
    const p = localPoint(event);
    if (pendingDouble && event.pointerId === pendingDouble.pointerId
        && Math.hypot(p.x - pendingDouble.x, p.y - pendingDouble.y) > 4) {
      pendingDouble.moved = true;
      if (secondOfDouble) pressMoved = true;
    }
    if (marquee) {
      marquee.x2 = p.x;
      marquee.y2 = p.y;
      if (Math.hypot(p.x - marquee.x1, p.y - marquee.y1) > 2) marquee.moved = true;
      renderer.setMarquee(viewOfFlowRect(marquee));
      renderer.setCursor(null);
      return;
    }

    if (arcDraft) {
      updateArcDraft(p);
      return;
    }

    const candidate = candidateAt(event);
    let guide = null;
    if (endTool && !arcTool && candidate) {
      const target = activeNoteAt(score, candidate.beat, candidate.midi, candidate.trackId)
        ?? lastNoteOnLineBefore(score, candidate.beat, candidate.midi, candidate.trackId);
      if (target) {
        const at = project(target.beat, target.trackId ?? candidate.trackId);
        if (at.page === candidate.page && at.system === candidate.system) {
          guide = { guide: true, guideTime: at.time, guideFlowX: localPoint(event).x };
        }
      }
    }
    // Le trait suit le pointeur réel pour rester centré sous la souris ; la
    // hauteur/colonne restent accrochées (candidate) pour l'écriture.
    const cursorPoint = candidate ? { ...candidate, pointerX: viewPoint(event).x } : null;
    renderer.setCursor(cursorPoint, guide ?? undefined);
    const hoverNoteId = noteIdAt(event);
    setHover(hoverNoteId);
    // Après un pan, la main reste éteinte jusqu'à un nouvel appui ; pendant
    // un pan au bouton du milieu (géré par zoom.js), elle doit aussi rester
    // éteinte, sinon le curseur redevient « main » avant la fin du geste.
    if (handSuppressed || svg.classList.contains('panning')) svg.classList.remove('can-pan');
    else svg.classList.toggle('can-pan', panArmable(event));
    const hoverArcId = arcIdAt(event);
    // Le curseur de copie apparaît dès qu'Alt survole une cible, même si elle
    // n'était pas encore sélectionnée : l'Alt+glisser la sélectionne et la copie.
    const overCopyable = hoverNoteId != null || hoverArcId != null;
    svg.classList.toggle('can-copy', altActive(event) && overCopyable && !arcTool && !endTool);
    if (!drag) return;
    convertDragToCopy(event, p);

    if (drag.kind === 'span') {
      const span = (score.octaveSpans ?? []).find(s => s.id === drag.id);
      if (!span) return;
      const beat = flowBeatAtPoint(p);
      if (!drag.checkpointed) { checkpoint(); drag.checkpointed = true; }
      if (drag.handle === 'left') {
        if (beat >= span.endBeat - 1e-6) return;
        const next = resizeOctaveSpan(score, span.id, beat, span.endBeat);
        if (!next) return;
      } else if (drag.handle === 'right') {
        if (beat <= span.startBeat + 1e-6) return;
        const next = resizeOctaveSpan(score, span.id, span.startBeat, beat);
        if (!next) return;
      } else {
        const delta = beat - drag.origin.beat;
        if (Math.abs(delta) < 1e-6) return;
        let start = Math.max(0, drag.origin.startBeat + delta);
        let end = drag.origin.endBeat + delta;
        const width = drag.origin.endBeat - drag.origin.startBeat;
        end = Math.max(start + width, end);
        const next = resizeOctaveSpan(score, span.id, start, end);
        if (!next) return;
      }
      refresh();
      event.preventDefault();
      return;
    }

    if (drag.kind === 'arc') {
      const arc = (score.arcs ?? []).find(a => a.id === drag.id);
      if (!arc) return;
      const dx = p.x - drag.origin.pointerX;
      const dy = p.y - drag.origin.pointerY;
      const mixed = drag.mode === 'body'
        && drag.groupNoteOrigins?.size && drag.groupArcOrigins?.size;
      const handleResize = drag.mode === 'left' || drag.mode === 'right';
      // Poignées : au premier mouvement franc (> 4 px écran), l'axe dominant
      // est verrouillé. Un décalage perpendiculaire ne peut plus modifier
      // l'autre dimension, même si le curseur dévie ensuite.
      let moveX = dx;
      let moveY = dy;
      if (handleResize && !drag.altCopy && !altActive(event)) {
        const viewW = svg.viewBox?.baseVal?.width || VIEW.width;
        const pxPerUnit = (svg.getBoundingClientRect().width || viewW) / viewW;
        if (!drag.axisLock && Math.max(Math.abs(dx), Math.abs(dy)) * pxPerUnit >= 4) {
          drag.axisLock = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
        }
        if (drag.axisLock === 'y') moveX = 0;
        if (drag.axisLock === 'x') moveY = 0;
        // Sous le seuil, aucun axe n'est encore choisi : on n'applique rien.
        if (!drag.axisLock) return;
      }
      if (!drag.altCopy && !altActive(event) && drag.mode !== 'number'
          && Math.abs(moveY) < 0.01 && !mixed
          && !(handleResize && Math.abs(moveX) >= 0.01)) return;
      if (!drag.altCopy && !altActive(event) && mixed
          && Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return;
      const segs = arcSegments(arc, arcFrame(arc));
      const seg = segs[drag.segment] ?? segs[0];
      if (!seg) return;
      const systems = geometry().systems;
      const clampY = y => Math.max(12,
        Math.min(systemRedYs(systems, geometry().spec, geometry())[systems] - 12, y));
      let changed = false;
      if (drag.mode === 'number') {
        // Position de référence du chiffre, avant décalage : la même que celle
        // du rendu et du cadre de sélection, bornée dans l'étage affiché.
        const numberOptions = arcNumberOptions(seg, arc);
        const { x: baseX, y: baseY } = arcNumberBase(seg, numberOptions);
        const systems = numberOptions.systems;
        const redYs = systemRedYs(systems, numberOptions.spec, numberOptions.geom);
        const shownSystem = project(seg.startBeat, arc.trackId ?? activeTrack()).system;
        const rowTop = shownSystem === 0 ? 0 : redYs[shownSystem];
        const rowBottom = shownSystem === systems - 1
          ? redYs[systems] : redYs[shownSystem + 1];
        const x = Math.max(noteX(0) + 4,
          Math.min(noteX(specOf(geometry()).playablePerLine) - 4,
          baseX + drag.origin.numberOffset.x + dx));
        const y = Math.max(rowTop + 4, Math.min(rowBottom - 4,
          baseY + drag.origin.numberOffset.y + dy));
        const offset = { x: x - baseX, y: y - baseY };
        if (offset.x === (seg.numberOffset?.x ?? 0)
          && offset.y === (seg.numberOffset?.y ?? 0)) return;
        if (!drag.checkpointed) { checkpoint(); drag.checkpointed = true; }
        seg.numberOffset = offset;
        changed = true;
      } else if (mixed || drag.altCopy || altActive(event)) {
        const copyDrag = drag.altCopy || altActive(event);
        const step = copyDrag
          ? 1 / drag.subdivision
          : groupBeatStep(arc.startBeat, event.shiftKey);
        const bounds = groupBeatBounds(drag.groupNoteOrigins, drag.groupArcOrigins);
        const rawDelta = Math.round((dx / GRID.beat) / step) * step;
        const delta = copyDrag
          ? Math.max(-bounds.min, Math.min(
            editWriteLimit(bounds.max + Math.max(0, rawDelta)) - bounds.max, rawDelta))
          : groupDeltaBeat(dx, step, bounds);
        const deltaMidi = -Math.round(dy / STEP);
        if (Math.abs(delta) < 1e-9 && deltaMidi === 0) return;
        if (!drag.checkpointed) { checkpoint(); drag.checkpointed = true; }
        translateArcOrigins(drag.groupArcOrigins, delta, -deltaMidi * STEP, step);
        translateNoteOrigins(drag.groupNoteOrigins, delta, deltaMidi);
        changed = true;
      } else if (handleResize) {
        // Carrés d'extrémité : horizontal = borne (pas de l'arc parent, sinon
        // de la mesure), vertical = hauteur du côté. L'axe verrouillé décide
        // lequel des deux est autorisé pour tout le geste.
        const parent = (score.arcs ?? []).find(a => a.id === drag.origin.parentId);
        const local = trackView(score, arc.trackId ?? activeTrack());
        const withoutThis = { ...local, arcs: local.arcs.filter(a => a.id !== arc.id) };
        let start = drag.origin.startBeat;
        let end = drag.origin.endBeat;
        if (drag.axisLock !== 'y') {
          // En mode horizontal, l'Y de l'appui évite qu'une déviation
          // verticale change de système (et donc de beat) en cours de geste.
          const yRef = drag.axisLock === 'x' ? drag.origin.pointerY : p.y;
          const raw = beatAtPoint({ x: p.x, y: yRef }, arc.trackId ?? activeTrack());
          let beat = parent ? snapToArc(parent, raw) : snapBeat(withoutThis, raw);
          const step = parent
            ? 1 / parent.division
            : 1 / measureAt(score, drag.origin.startBeat).subdivision;
          if (drag.mode === 'left') beat = Math.min(drag.origin.endBeat - step, beat);
          else beat = Math.max(drag.origin.startBeat + step, beat);
          beat = clampFlowBeat(beat, editWriteLimit(beat));
          if (drag.mode === 'left') start = beat;
          else end = beat;
        }
        const beatChanged = Math.abs(start - arc.startBeat) > 1e-9
          || Math.abs(end - arc.endBeat) > 1e-9;
        if (!beatChanged && Math.abs(moveY) < 0.01) return;

        const options = {
          noteIds: drag.origin.notes.map(n => n.id),
          originalBeats: new Map(drag.origin.notes.map(n => [n.id, n.beat])),
          originalEnds: new Map(drag.origin.notes.map(n => [n.id, n.endBeat]))
        };
        if (beatChanged) {
          if (!drag.checkpointed) { checkpoint(); drag.checkpointed = true; }
          if (!resizeArcBeats(score, arc.id, start, end, {
            ...options, originalArc: drag.origin.originalArc
          }).ok) return;
        } else if (!drag.checkpointed) {
          checkpoint(); drag.checkpointed = true;
        }
        if (drag.axisLock !== 'x' && Math.abs(moveY) >= 0.01) {
          const current = arcSegments(arc, arcFrame(arc));
          const target = current[drag.segment] ?? current[0];
          if (target) {
            if (drag.mode === 'left') {
              const y = clampY(drag.origin.yLeft + moveY);
              if (y !== target.yLeft) { target.yLeft = y; changed = true; }
            }
            if (drag.mode === 'right') {
              const y = clampY(drag.origin.yRight + moveY);
              if (y !== target.yRight) { target.yRight = y; changed = true; }
            }
          }
        }
        changed = changed || beatChanged;
      } else {
        if (!drag.checkpointed) { checkpoint(); drag.checkpointed = true; }
        if (drag.mode === 'body') {
          const left = clampY(drag.origin.yLeft + dy);
          const right = clampY(drag.origin.yRight + dy);
          if (left !== seg.yLeft) { seg.yLeft = left; changed = true; }
          if (right !== seg.yRight) { seg.yRight = right; changed = true; }
        }
      }
      if (changed) {
        syncArcSegments(arc, arcFrame(arc));
        refresh();
      }
      return;
    }

    if (drag.kind === 'end') {
      const note = score.notes.find(n => n.id === drag.id);
      if (!note) return;
      const beat = resolveArcBeat(score, beatAtPoint(p, note.trackId ?? activeTrack()),
        note.beat);
      if (beat === note.endBeat) return;
      if (!drag.checkpointed) { checkpoint(); drag.checkpointed = true; }
      setEndBeat(score, drag.id, beat);
      refresh();
      return;
    }

    if (drag.kind === 'chord') {
      const chord = (score.chords ?? []).find(c => c.id === drag.id);
      if (!chord) return;
      const moved = candidateFromDrag(p, event);
      if (!moved) return;
      if (Math.abs(moved.beat - chord.beat) < 1e-9 && moved.midi === chord.midi) return;
      if (!drag.checkpointed) { checkpoint(); drag.checkpointed = true; }
      moveChord(score, chord.id, { beat: moved.beat, midi: moved.midi });
      refresh();
      return;
    }

    const moved = candidateFromDrag(p, event);
    if (!moved) return;
    const current = score.notes.find(n => n.id === drag.id);
    if (!current) return;
    const mixed = !!(drag.groupArcOrigins?.size && drag.groupNoteOrigins?.size);
    const step = mixed ? groupBeatStep(drag.origin.beat, event.shiftKey) : 0;
    let deltaMidi = moved.midi - drag.origin.midi;
    let deltaBeat = moved.beat - drag.origin.beat;
    if (drag.altCopy || altActive(event)) {
      const bounds = groupBeatBounds(drag.groupNoteOrigins, drag.groupArcOrigins);
      deltaBeat = Math.max(-bounds.min, Math.min(
        editWriteLimit(bounds.max + Math.max(0, deltaBeat)) - bounds.max, deltaBeat));
    } else if (mixed) {
      deltaMidi = drag.axis === 'y' ? deltaMidi : 0;
      deltaBeat = drag.axis === 'x'
        ? groupDeltaBeat(p.x - drag.origin.pointerX, step,
          groupBeatBounds(drag.groupNoteOrigins, drag.groupArcOrigins))
        : 0;
    }
    if (Math.abs(deltaBeat) < 1e-9 && deltaMidi === 0 && !moved.octaveShift) return;
    if (!drag.checkpointed) { checkpoint(); drag.checkpointed = true; }
    // L'Alt+glisser déplace les copies comme un groupe rigide : moveNote()
    // re-snapperait chaque beat et supprimerait le chevron dès qu'il franchit
    // l'attaque d'une autre note. Les origines des copies portent endBeat,
    // donc translateNoteOrigins() préserve la durée exacte, comme Ctrl+V.
    if (mixed || drag.altCopy || altActive(event)) {
      translateNoteOrigins(drag.groupNoteOrigins, deltaBeat, deltaMidi);
      translateArcOrigins(drag.groupArcOrigins, deltaBeat, -deltaMidi * STEP, step);
    } else {
      for (const itemId of drag.group) {
        const orig = drag.groupOrigins.get(itemId);
        const beat = resolveArcBeat(localScore(), orig.beat + deltaBeat, orig.beat);
        const note = score.notes.find(n => n.id === itemId);
        const g = geometry();
        const system = g.layout === 'coupled'
          ? project(orig.beat, note?.trackId ?? activeTrack()).system
          : (drag.groupOrigins.get(itemId)?.system ?? 0);
        const la = g.laMidis?.[system] ?? score.laMidi;
        const owner = note?.trackId ?? activeTrack();
        const shift = moved.octaveShift ?? octaveShiftAtBeat(score, beat, owner);
        const targetMidi = clampMidi(orig.midi + deltaMidi, la, shift,
          g.registers?.[system]);
        if (note) {
          note.midi = targetMidi;
          if (!moved.octaveShift) syncOctaveSpans(score);
          else {
            // Le seuil est strict : la note est déjà au-delà de la rouge, le
            // signe qui la couvre peut être créé avant le bornage final.
            // Ko (87) ne crée rien ; Ko+1 (88) crée le SOE et garde sa hauteur.
            const restoreActive = score.activeTrackId;
            score.activeTrackId = owner;
            try {
              if (moved.octaveShift > 0) ensureOctaveSpan(score, beat, 'down');
              else ensureOctaveSpan(score, beat, 'up');
            } finally {
              score.activeTrackId = restoreActive;
            }
          }
          moveNoteKeepingEnd(itemId, targetMidi, beat);
        }
      }
    }
    refresh();
  });

  function endPointer(event) {
    // Pan au bouton du milieu (zoom.js) : même extinction de la main qu'au pan
    // au clic gauche. zoom.js retire déjà `panning` avant ce gestionnaire.
    if (event.button === 1) {
      svg.classList.remove('panning', 'can-pan');
      handSuppressed = true;
    }
    if (textDrag && event.pointerId === textDrag.pointerId) {
      const finished = textDrag;
      textDrag = null;
      svg.classList.remove('dragging');
      try { svg.releasePointerCapture(event.pointerId); } catch (_) {}
      if (finished.moved && event.type === 'pointercancel') {
        const prev = undoStack.pop();
        if (prev) restoreScore(score, prev);
      }
      refresh();
      return;
    }
    if (markDrag && event.pointerId === markDrag.pointerId) {
      const finished = markDrag;
      markDrag = null;
      svg.classList.remove('dragging');
      try { svg.releasePointerCapture(event.pointerId); } catch (_) {}
      if (finished.moved && event.type !== 'pointercancel') {
        // Ecriture définitive (le checkpoint a déjà été fait au premier mouvement).
        setMarkOffset(finished.type, finished.beat,
          finished.dx ?? finished.originDx, finished.dy ?? finished.originDy);
        refresh();
      } else if (finished.moved) {
        // Annulation : restaurer l'état d'avant le checkpoint.
        const prev = undoStack.pop();
        if (prev) restoreScore(score, prev);
        refresh();
      }
      // Si pas bougé : simple clic → sélection déjà posée au pointerdown.
      return;
    }
    if (viewPan && event.pointerId === viewPan.id) {
      const moved = viewPan.moved;
      viewPan = null;
      if (moved) {
        svg.classList.remove('panning');
        svg.classList.remove('can-pan');
        handSuppressed = true;
        try { svg.releasePointerCapture(event.pointerId); } catch (_) {}
        event.preventDefault();
        return; // un pan n'est ni un clic de sélection ni un double clic
      }
    }
    if (playheadDrag && event.pointerId === playheadDrag.id) {
      playheadDrag = null;
      svg.classList.remove('scrubbing-playhead');
      try { svg.releasePointerCapture(event.pointerId); } catch (_) {}
      event.preventDefault();
      return; // saisir la tête n'est ni un clic ni un double clic
    }
    if (drag?.altCopy) {
      // Le relâchement d'une copie Alt+glisser n'est jamais un double clic.
      pendingDouble = null;
      secondOfDouble = false;
    }
    const p = localPoint(event);
    if (pendingDouble && event.pointerId === pendingDouble.pointerId
        && Math.hypot(p.x - pendingDouble.x, p.y - pendingDouble.y) > 4) {
      pendingDouble.moved = true;
      if (secondOfDouble) pressMoved = true;
    }
    // Détection réelle du double clic : deux appuis courts, même place, < 1 s.
    // On ne dépend ni de event.detail (0 sur pointerdown) ni du dblclick,
    // dont la cible est detachée après le refresh du premier appui.
    if (secondOfDouble && pendingDouble && !pendingDouble.moved && !pressMoved
        && event.pointerId === pendingDouble.pointerId && sameSpot(pendingDouble, event)) {
      const info = pendingDouble;
      pendingDouble = null;
      secondOfDouble = false;
      event.preventDefault();
      handleNoteDoubleClick(event, info);
      return;
    }
    if (secondOfDouble) secondOfDouble = false;
    if (arcDraft) {
      // V219 : l'ordonnée au relâchement fixe l'extrémité droite de l'arc incliné.
      updateArcDraft(p, false);
      const draft = arcDraft;
      arcDraft = null;
      renderer.setArcDraft(null);
      try { svg.releasePointerCapture(event.pointerId); } catch (_) {}
      if (draft.endBeat > draft.startBeat && !arcConflict(localScore(), draft)) {
        checkpoint();
        const arc = createArc(score, draft);
        selectOnly(`a:${arc.id}`);
        arcTool = false; // retour automatique au mode note
      }
      refresh();
      return;
    }
    if (marquee) {
      const box = marquee;
      marquee = null;
      renderer.setMarquee(null);
      try { svg.releasePointerCapture(event.pointerId); } catch (_) {}
      if (box.moved) {
        selected.clear();
        const x1 = Math.min(box.x1, box.x2);
        const x2 = Math.max(box.x1, box.x2);
        const y1 = Math.min(box.y1, box.y2);
        const y2 = Math.max(box.y1, box.y2);
        const inside = (x, y) => x >= x1 && x <= x2 && y >= y1 && y <= y2;
        const track = activeTrack();
        for (const note of (showRest()
          ? score.notes.filter(n => (n.trackId ?? 1) === track) : [])) {
          const { page, system, time } = project(note.beat, note.trackId ?? 1);
          const g = geometry();
          const shift = page * flowPageStep();
          if (inside(noteX(time), noteY(note.midi, system,
            g.laMidis?.[system] ?? score.laMidi, g.systems,
            octaveShiftAtBeat(score, note.beat, note.trackId ?? 1), g) + shift)) {
            selected.add(noteKey(note.id));
          }
          if (Number.isFinite(note.endBeat)) {
            const end = projectEnd(note.endBeat, note.trackId ?? 1);
            const endShift = end.page * flowPageStep();
            if (inside(noteX(end.time),
              noteY(note.midi, end.system, g.laMidis?.[end.system] ?? score.laMidi,
                g.systems, octaveShiftAtBeat(score, note.beat, note.trackId ?? 1), g) + endShift)) {
              selected.add(endKey(note.id));
            }
          }
        }
        for (const arc of (showRest()
          ? (score.arcs ?? []).filter(a => (a.trackId ?? 1) === track) : [])) {
          if (arcHitsBox(arc, x1, y1, x2, y2)) selected.add(`a:${arc.id}`);
        }
        const cg = geometry();
        for (const chord of (showChords()
          ? (score.chords ?? []).filter(c => (c.trackId ?? 1) === track) : [])) {
          const { page, system, time } = project(chord.beat, chord.trackId ?? 1);
          const shift = page * flowPageStep();
          if (inside(noteX(time), noteY(chord.midi, system,
            cg.laMidis?.[system] ?? score.laMidi, cg.systems,
            octaveShiftAtBeat(score, chord.beat, chord.trackId ?? 1), cg) + shift)) {
            selected.add(chordKey(chord.id));
          }
        }
        // Les BPM sont globaux : le cadre les prend tous, quelle que soit la
        // piste active, à l'exception du repère initial répété en tête de page.
        for (const beat of tempoMarksInBox(x1, y1, x2, y2)) {
          selected.add(`t:${beat}`);
        }
      } else {
        selected.clear();
      }
      refresh();
      return;
    }
    if (!drag) return;
    const finished = drag;
    drag = null;
    try { svg.releasePointerCapture(event.pointerId); } catch (_) {}
    if (finished.kind === 'notes') {
      clampEndBeats(score, finished.group ?? [finished.id]);
      syncOctaveSpans(score);
    }
    refresh();
  }
  svg.addEventListener('pointerup', endPointer);
  svg.addEventListener('pointercancel', endPointer);
  svg.addEventListener('pointerleave', () => {
    renderer.setCursor(null);
    svg.classList.remove('can-pan', 'can-copy');
    // Sortir puis revenir réautorise la main, sauf si un pan est en cours :
    // un mouvement capturé pourrait alors la rallumer avant le relâchement.
    handSuppressed = svg.classList.contains('panning');
  });

  svg.addEventListener('contextmenu', event => {
    event.preventDefault();
    pendingDouble = null; secondOfDouble = false;
    // Sur certains systèmes Ctrl+clic ouvre aussi ce menu : ce n'est pas une
    // demande de suppression, seulement le geste de placement de la PP.
    if (ppHandled && (event.ctrlKey || event.metaKey)) {
      ppHandled = false;
      return;
    }
    ppHandled = false;
    const textTarget = textTargetAt(event);
    if (textTarget?.kind === 'comment') {
      checkpoint();
      removeComment(score, textTarget.id);
      selected.delete(commentKey(textTarget.id));
      refresh();
      return;
    }
    const spanTarget = spanTargetAt(event);
    if (spanTarget) {
      checkpoint();
      removeOctaveSpan(score, spanTarget.id);
      selected.delete(`s:${spanTarget.id}`);
      refresh();
      return;
    }
    const arcId = arcIdAt(event);
    if (arcId != null) {
      checkpoint();
      removeArc(score, arcId);
      selected.delete(`a:${arcId}`);
      refresh();
      return;
    }
    const endId = endIdAt(event);
    if (endId != null) {
      checkpoint();
      setEndBeat(score, endId, null);
      selected.delete(endKey(endId));
      refresh();
      return;
    }
    const chordId = chordIdAt(event);
    if (chordId != null) {
      checkpoint();
      removeChord(score, chordId);
      selected.delete(chordKey(chordId));
      refresh();
      return;
    }
    const noteId = noteIdAt(event);
    if (noteId == null) return;
    const note = score.notes.find(n => n.id === noteId);
    if (note) activateTrack(note.trackId ?? activeTrack());
    const group = selected.has(noteKey(noteId))
      ? selectedIds('n:').filter(id =>
        (score.notes.find(n => n.id === id)?.trackId ?? activeTrack()) === activeTrack())
      : [noteId];
    checkpoint();
    group.forEach(id => removeNote(score, id));
    selected.clear();
    clearHover();
    refresh();
  });

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(cloneScore(score));
    restoreScore(score, undoStack.pop());
    selected.clear(); clearHover();
    pendingDouble = null; secondOfDouble = false;
    pendingTextDouble = null; textDrag = null;
    refresh();
  }

  function redo() {
    if (!redoStack.length) return;
    undoStack.push(cloneScore(score));
    restoreScore(score, redoStack.pop());
    selected.clear(); clearHover();
    pendingDouble = null; secondOfDouble = false;
    refresh();
  }

  function clear() {
    if (!score.notes.length && !(score.arcs ?? []).length
        && !(score.chords ?? []).length && !(score.octaveSpans ?? []).length
        && !(score.comments ?? []).length) return;
    checkpoint();
    score.notes.length = 0;
    score.arcs = [];
    score.chords = [];
    score.octaveSpans = [];
    // v225 : le titre et l'auteur sont des métadonnées de page, conservées.
    score.comments = [];
    selected.clear(); clearHover();
    refresh();
  }

  function setCommentTool(enabled) {
    commentTool = !!enabled;
    if (commentTool) {
      arcTool = false;
      endTool = false;
      chordTool = false;
      arcDraft = null;
      renderer.setArcDraft(null);
      renderer.setCursor(null);
    }
    svg.classList.toggle('can-comment', commentTool);
  }

  function setChordTool(enabled) {
    chordTool = !!enabled;
    if (chordTool) {
      arcTool = false;
      endTool = false;
      commentTool = false;
      svg.classList.remove('can-comment');
      arcDraft = null;
      renderer.setArcDraft(null);
      renderer.setCursor(null);
    }
  }

  // Qualité choisie dans le menu « Accords » : modifie l'accord sélectionné en
  // un pas d'annulation, ou arme l'outil pour les poses suivantes.
  function chooseChordQuality(quality) {
    const q = validChordQuality(quality);
    if (!q) return false;
    const ids = selectedIds('c:');
    if (ids.length) {
      const changed = ids.some(id =>
        (score.chords ?? []).find(c => c.id === id)?.quality !== q);
      if (changed) {
        checkpoint();
        ids.forEach(id => setChordQuality(score, id, q));
      }
      refresh();
    } else {
      chordQuality = q;
      setChordTool(true);
      refresh();
    }
    return true;
  }

  // État Alt indépendant des raccourcis : les éditeurs de test partagent la
  // fenêtre, chacun garde son propre drapeau mais un seul reçoit les gestes.
  window.addEventListener('keydown', event => {
    if (!altDown(event)) return;
    altHeld = true;
    // AltGr = Ctrl+Alt. Firefox émet juste après l'appui un `keyup` Alt
    // factice (sans état Alt) alors que la touche est toujours maintenue :
    // on l'ignore une fois, pour que le glisser qui suit copie encore.
    if (event.ctrlKey && !event.metaKey) altGrFakeKeyup = true;
  });
  window.addEventListener('keyup', event => {
    if (altDown(event)) {
      // Un `keyup` qui porte encore Alt n'est pas le factice : le vrai
      // relâchement viendra ensuite et devra bien éteindre le verrou.
      altGrFakeKeyup = false;
      return;
    }
    if (altGrFakeKeyup) {
      altGrFakeKeyup = false;
      return;
    }
    altHeld = false;
    svg.classList.remove('can-copy');
  });
  window.addEventListener('blur', () => {
    altHeld = false;
    altGrFakeKeyup = false;
    svg.classList.remove('can-copy');
  });

  window.addEventListener('keydown', event => {
    // Une keyup Alt perdue ne doit pas laisser le verrou Alt bloquer Ctrl+A.
    if (!altDown(event)) altHeld = false;
    const target = event.target;
    const tag = target?.tagName ?? '';
    const textEntry = target?.isContentEditable === true || tag === 'TEXTAREA'
      || (tag === 'INPUT'
          && !NON_TEXT_INPUT_TYPES.has(String(target.type || 'text').toLowerCase()));
    if (textEntry) return;
    if (event.defaultPrevented || activeEditor !== editorToken) return;
    const k = event.key.toLowerCase();
    // Les contrôles sans saisie de texte gardent leurs touches natives
    // (flèches, Espace, Entrée, frappe dans un select), mais les raccourcis
    // du score passent quand même : le focus peut rester sur Swing ou un select.
    const control = tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON';
    const scoreChord = (event.ctrlKey || event.metaKey) && !altActive(event)
      && ((k === 'a' && !event.shiftKey)
          || k === 'z' || k === 'c' || k === 'x' || k === 'v');
    if (control && !scoreChord) return;
    if (control && scoreChord) releaseFocus();
    // Alt et AltGr partagent le même état : sans cette garde, AltGr+A
    // déclencherait "tout sélectionner" au lieu d'un outil ou d'une note.
    // Maj est exclu : Ctrl+Maj+A reste libre.
    if (!altActive(event) && !event.shiftKey && (event.ctrlKey || event.metaKey)
        && k === 'a') {
      event.preventDefault(); // le navigateur ne sélectionne pas la page
      selectAllTrack();
      return;
    }
    if (!altActive(event) && (event.ctrlKey || event.metaKey) && k === 'z') {
      event.preventDefault();
      event.shiftKey ? redo() : undo();
      return;
    }
    if (!altActive(event) && (event.ctrlKey || event.metaKey) && k === 'c') {
      event.preventDefault();
      copyToClipboard();
      return;
    }
    if (!altActive(event) && (event.ctrlKey || event.metaKey) && k === 'x') {
      event.preventDefault();
      cutSelection();
      return;
    }
    if (!altActive(event) && (event.ctrlKey || event.metaKey) && k === 'v') {
      if (clipboard) {
        event.preventDefault();
        pasteAt(playhead?.beat ?? 0);
      }
      return;
    }
    // Outil fin de note : Échap vide la sélection sans quitter l'outil, pour
    // enchaîner les chevrons. On casse aussi la mémoire du double clic, sinon
    // le prochain appui au même endroit pourrait supprimer une note.
    if (event.key === 'Escape' && endTool && selected.size > 0 && !event.repeat) {
      event.preventDefault();
      selected.clear();
      clearHover();
      pendingDouble = null;
      secondOfDouble = false;
      refresh();
      return;
    }
    // Échap désarme l'outil Accords (comme le clic sur le bouton Accords).
    if (event.key === 'Escape' && chordTool && !event.repeat) {
      event.preventDefault();
      setChordTool(false);
      refresh();
      return;
    }
    // v225 : Échap désarme l'outil Commentaire.
    if (event.key === 'Escape' && commentTool && !event.repeat) {
      event.preventDefault();
      setCommentTool(false);
      refresh();
      return;
    }
    if (!altActive(event) && !event.ctrlKey && !event.metaKey && !event.shiftKey
        && !event.repeat && Object.prototype.hasOwnProperty.call(NOTE_KEY_RANK, k)) {
      event.preventDefault();
      const beat = nextKeyboardBeat();
      const note = insert(keyboardMidi(NOTE_KEY_RANK[k]), beat);
      if (note) {
        preview(note.midi,
          trackSound(score, note.trackId), note.trackId);
      }
      return;
    }
    const interval = digitValue(event.code);
    if (interval && !event.repeat && !event.metaKey) {
      // AltGr se présente soit avec l'état AltGraph, soit comme Ctrl+Alt :
      // dans les deux cas il fait la même chose qu'Alt (note au-dessus).
      const altGraph = event.getModifierState?.('AltGraph') === true
        || (event.ctrlKey && event.altKey);
      const above = event.altKey === true || altGraph;
      const below = !above && event.shiftKey && !event.ctrlKey;
      if (above || below) {
        const root = selectedIds('n:')
          .map(id => score.notes.find(n => n.id === id))
          .find(Boolean);
        if (root) {
          event.preventDefault();
          const midi = clampNoteMidi(score,
            root.midi + (above ? interval : -interval), root.beat, root.trackId);
          const duplicate = score.notes.some(n => n.trackId === root.trackId
            && Math.abs(n.beat - root.beat) < 1e-9 && n.midi === midi);
          if (!duplicate) {
            const note = insert(midi, root.beat, root.trackId);
            if (note) {
              preview(note.midi,
                trackSound(score, note.trackId), note.trackId);
            }
          }
          return;
        }
      }
    }
    if (event.key.startsWith('Arrow')) {
      event.preventDefault(); // les flèches déplacent la sélection, jamais la vue
      const notes = selectedIds('n:');
      const ends = selectedIds('e:');
      const arcs = selectedIds('a:');
      const chords = selectedIds('c:');
      const comments = selectedIds('x:');
      if (!notes.length && !ends.length && !arcs.length && !chords.length && !comments.length) return;

      // v225 : un commentaire seul se déplace par pas de 2 unités de page
      // (10 avec Maj), borné à la page.
      if (comments.length && !notes.length && !ends.length && !arcs.length && !chords.length) {
        const step = event.shiftKey ? 10 : 2;
        const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
        const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
        if (!dx && !dy) return;
        checkpoint();
        for (const id of comments) {
          const c = (score.comments ?? []).find(item => item.id === id);
          if (c) moveComment(score, id, c.x + dx, c.y + dy);
        }
        refresh();
        return;
      }

      const vertical = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
      // Maj transforme le cran vertical en octave ; le beat, lui, garde son
      // pas habituel (une subdivision, ou un temps entier avec Maj à l'horizontal).
      const verticalStep = vertical * (event.shiftKey ? 12 : 1);
      const dir = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;

      // Accords sélectionnés : mêmes pas que les notes (↑/↓ demi-ton ou octave
      // avec Maj, ←/→ subdivision ou temps entier avec Maj), bornés comme elles.
      const chordTargets = (deltaMidi, deltaBeat) => {
        const out = [];
        for (const id of chords) {
          const c = (score.chords ?? []).find(x => x.id === id);
          if (!c) continue;
          const track = c.trackId ?? activeTrack();
          const midi = deltaMidi
            ? clampNoteMidi(score, c.midi + deltaMidi, c.beat, track) : c.midi;
          const beat = deltaBeat ? c.beat + deltaBeat : c.beat;
          if (midi === c.midi && Math.abs(beat - c.beat) < 1e-9) continue;
          out.push({ id, midi, beat });
        }
        return out;
      };
      const applyChordTargets = targets => {
        for (const t of targets) moveChord(score, t.id, { midi: t.midi, beat: t.beat });
      };
      if (chords.length && !notes.length && !ends.length && !arcs.length) {
        if (vertical) {
          const targets = chordTargets(verticalStep, 0);
          if (!targets.length) return;
          checkpoint();
          applyChordTargets(targets);
          refresh();
          return;
        }
        const first = (score.chords ?? []).find(c => c.id === chords[0]);
        if (!first) return;
        const track = first.trackId ?? activeTrack();
        const sub = measureAt(score, first.beat).subdivision;
        const arc = !event.shiftKey ? innermostArc(trackView(score, track), first.beat) : null;
        let stepBeat;
        if (arc) {
          const pts = arcDivisionPoints(arc);
          let i = pts.findIndex(p => Math.abs(p - first.beat) < 1e-6);
          if (i < 0) i = pts.reduce((best, p, k) =>
            Math.abs(p - first.beat) < Math.abs(pts[best] - first.beat) ? k : best, 0);
          const next = pts[i + dir];
          stepBeat = next == null ? 0 : next - first.beat;
        } else {
          const step = event.shiftKey ? 1 : 1 / sub;
          const candidate = event.shiftKey
            ? first.beat + dir * step
            : Math.round((first.beat + dir * step) / step) * step;
          stepBeat = resolveBeat(candidate, first.beat, sub,
            editWriteLimit(candidate), geometry().spec) - first.beat;
        }
        const targets = chordTargets(0, stepBeat);
        if (!targets.length) return;
        checkpoint();
        applyChordTargets(targets);
        refresh();
        return;
      }

      // Sélection contenant un arc : translation rigide du groupe entier,
      // quantifiée sur la sbv de la mesure (Maj = un temps entier).
      if (arcs.length) {
        const noteOrigins = notes.length ? selectedNoteOrigins() : null;
        const arcOrigins = arcs.length ? selectedArcOrigins() : null;
        const firstNote = notes.length ? score.notes.find(n => n.id === notes[0]) : null;
        const anchor = firstNote?.beat ?? arcOrigins.values().next().value?.startBeat ?? 0;
        const step = groupBeatStep(anchor, event.shiftKey);
        const bounds = groupBeatBounds(noteOrigins, arcOrigins);
        const deltaBeat = vertical ? 0
          : groupDeltaBeat(dir * step * GRID.beat, step, bounds);
        const deltaMidi = vertical ? verticalStep : 0;
        const changes = deltaMidi && noteOrigins?.size
          ? planVerticalMove([...noteOrigins.keys()], deltaMidi) : null;
        // Groupe rigide : si aucune note ne peut bouger, on ne décale pas
        // les arcs seuls.
        if (vertical && noteOrigins?.size && !changes) return;
        if (Math.abs(deltaBeat) < 1e-9 && deltaMidi === 0) return;
        checkpoint();
        if (chords.length) applyChordTargets(chordTargets(deltaMidi, deltaBeat));
        if (noteOrigins?.size) {
          if (changes) applyVerticalMove(changes);
          else if (!vertical) translateNoteOrigins(noteOrigins, deltaBeat, deltaMidi);
          clampEndBeats(score, noteOrigins.keys());
          if (!vertical) syncOctaveSpans(score);
        }
        translateArcOrigins(arcOrigins, deltaBeat, -deltaMidi * STEP, step);
        refresh();
        return;
      }

      const group = notes.length ? notes : ends;
      if (vertical) {
        // ↑/↓ changent la hauteur (un demi-ton, ou une octave avec Maj) sans
        // toucher au beat. Un chevron suit sa note porteuse.
        const changes = planVerticalMove(group, verticalStep);
        if (!changes && !chords.length) return;
        checkpoint();
        if (chords.length) applyChordTargets(chordTargets(verticalStep, 0));
        if (changes) applyVerticalMove(changes);
        if (notes.length) clampEndBeats(score, notes);
        else clampEndBeats(score);
        refresh();
        return;
      }
      const origins = group.map(id => {
        const note = score.notes.find(n => n.id === id);
        // Depuis v157 un chevron peut dépasser la prochaine attaque : sa
        // position affichée est toujours son point de départ, sans rabattage.
        const at = notes.length ? note.beat : note.endBeat;
        return {
          id, midi: note.midi, noteBeat: note.beat, beat: at, base: at,
          sub: measureAt(score, at).subdivision,
          arc: innermostArc(localScore(), at)
        };
      });
      const moved = origins.map(o => {
        if (o.arc && !event.shiftKey) {
          const points = arcDivisionPoints(o.arc);
          let index = points.findIndex(p => Math.abs(p - o.base) < 1e-6);
          if (index < 0) {
            index = points.reduce((best, p, i) =>
              Math.abs(p - o.base) < Math.abs(points[best] - o.base) ? i : best, 0);
          }
          const next = points[index + dir];
          return { ...o, beat: next == null ? o.base : next };
        }
        const step = event.shiftKey ? 1 : 1 / o.sub;
        const candidate = event.shiftKey
          ? o.base + dir * step
          : Math.round((o.base + dir * step) / step) * step;
        return { ...o, beat: resolveBeat(candidate, o.base, o.sub,
          editWriteLimit(candidate), geometry().spec) };
      });
      if (moved.every((item, i) => item.midi === origins[i].midi && item.beat === origins[i].beat)
          && !chords.length) return;
      checkpoint();
      if (chords.length) {
        applyChordTargets(chordTargets(0, notes.length
          ? moved[0].beat - origins[0].beat : 0));
      }
      if (notes.length) {
        moved.forEach(item => moveNoteKeepingEnd(item.id, item.midi, item.beat));
        clampEndBeats(score, notes);
        syncOctaveSpans(score);
      } else {
        moved.forEach(item => setEndBeat(score, item.id, item.beat));
      }
      refresh();
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const notes = selectedIds('n:');
      const ends = selectedIds('e:');
      const arcs = selectedIds('a:');
      const chords = selectedIds('c:');
      const spans = selectedIds('s:');
      const comments = selectedIds('x:');
      const tempoBeats = selectedTempoBeats();
      if (!notes.length && !ends.length && !arcs.length && !chords.length
          && !spans.length && !comments.length && !tempoBeats.length) return;
      event.preventDefault();
      checkpoint();
      pendingDouble = null; secondOfDouble = false;
      notes.forEach(id => removeNote(score, id));
      ends.forEach(id => {
        if (score.notes.some(n => n.id === id)) setEndBeat(score, id, null);
      });
      arcs.forEach(id => removeArc(score, id));
      chords.forEach(id => removeChord(score, id));
      spans.forEach(id => removeOctaveSpan(score, id));
      comments.forEach(id => removeComment(score, id));
      tempoBeats.forEach(beat => removeTempoMark(score, beat));
      selected.clear(); clearHover();
      refresh();
    }
  });

  function insert(midi, beat, trackId = null) {
    if (!showRest() || !Number.isFinite(midi) || midi < 0 || midi > 127) return null;
    checkpoint();
    const note = addNote(score, midi, beat, null, trackId);
    selectOnly(noteKey(note.id));
    refresh();
    return note;
  }

  return {
    undo, redo, clear, insert, checkpoint,
    refreshView() { refresh(); },
    editMarkAt(beat, role) {
      const b = Number(beat) || 0;
      const selector = role === 'bpm'
        ? `[data-tempo-beat="${b}"][data-tempo-role="bpm"]`
        : `[data-measure-beat="${b}"][data-measure-role="${role}"]`;
      // On laisse le DOM se reconstruire avant d'ouvrir le champ.
      requestAnimationFrame(() => {
        const node = svg.querySelector(selector)
          ?? svg.querySelector(role === 'bpm'
            ? '[data-tempo-role="bpm"]'
            : `[data-measure-role="${role}"]`);
        if (node) editSvgField(role, node);
      });
    },
    get activeTrackId() { return activeTrack(); },
    setActiveTrack(id) {
      if (!activateTrack(id)) return false;
      refresh();
      return true;
    },
    setPreviewEnabled(enabled) { previewEnabled = !!enabled; },
    setEndTool(enabled) {
      endTool = !!enabled;
      if (enabled) { arcTool = false; chordTool = false; commentTool = false;
        svg.classList.remove('can-comment'); }
      if (!endTool) renderer.setCursor(null);
    },
    get endTool() { return endTool; },
    setArcTool(enabled) {
      arcTool = !!enabled;
      if (arcTool) {
        endTool = false;
        chordTool = false;
        commentTool = false;
        svg.classList.remove('can-comment');
        renderer.setCursor(null);
      }
      arcDraft = null;
      renderer.setArcDraft(null);
    },
    get arcTool() { return arcTool; },
    get arcSettings() { return { ...arcSettings }; },
    setArcSetting(key, value) {
      if (key === 'division') {
        const n = validDivision(value);
        if (n) arcSettings.division = n;
      } else if (key === 'orientation') {
        const o = validOrientation(value);
        if (o) arcSettings.orientation = o;
      }
    },
    get selectedArc() {
      const id = selectedIds('a:')[0];
      return (score.arcs ?? []).find(a => a.id === id) ?? null;
    },
    setSelectedArcOrientation(orientation) {
      const o = validOrientation(orientation);
      const arcs = (score.arcs ?? []).filter(a => selected.has(`a:${a.id}`));
      if (!o || !arcs.length) return false;
      const changed = arcs.some(a => a.orientation !== o);
      if (!changed) return false;
      checkpoint();
      for (const arc of arcs) setArcOrientation(arc, o, arcFrame(arc));
      arcSettings.orientation = o;
      refresh();
      return true;
    },
    setChordTool,
    get chordTool() { return chordTool; },
    get chordQuality() { return chordQuality; },
    chooseChordQuality,
    setCommentTool,
    get commentTool() { return commentTool; },
    setText(role, value) {
      checkpoint();
      setTextMeta(score, role, value);
      refresh();
    },
    editText(role) { editTextField(role); },
    get selection() {
      return {
        notes: selectedIds('n:'), ends: selectedIds('e:'), arcs: selectedIds('a:'),
        chords: selectedIds('c:'), comments: selectedIds('x:'),
        tempos: selectedTempoBeats()
      };
    },
    copy() { return copyToClipboard(); },
    cut() { return cutSelection(); },
    paste(beat) { return pasteAt(Number(beat) || 0); },
    clearSelection() { selected.clear(); refresh(); },
    focus() { activeEditor = editorToken; },
    selectAllTrack,
    get canUndo() { return undoStack.length > 0; },
    get undoDepth() { return undoStack.length; },
    get canRedo() { return redoStack.length > 0; },
    exportJSON: () => serialize(score),
    loadJSON: json => {
      checkpoint();
      const parsed = parse(json);
      restoreScore(score, parsed);
      selected.clear(); clearHover();
      refresh();
      return Boolean(parsed.__truncated);
    },
    timeAtPoint: event => timeAt(localPoint(event).x)
  };
}
