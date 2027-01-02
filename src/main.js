import { createScore, convertScoreLayout, convertLayoutBeat, scoreSpec, serialize } from './core/score.js?v=227';
import { createRenderer } from './render/renderer.js?v=227';
import { createEditor } from './interaction/editor.js?v=227';
import { createZoom, BUTTON_STEP } from './interaction/zoom.js?v=227';
import { createMixer } from './interaction/mixer.js?v=227';
import { bindPlayShortcut, bindPageNavigation, bindEnterShortcut, bindToolShortcut, isEndToolKey, isArcToolKey, isActiveTextEntry } from './interaction/shortcuts.js?v=227';
import { pickJsonFile, saveJson } from './interaction/fileSave.js?v=227';
import {
  octaveName, rankOf, systemBounds, lineIndexOf, splitFlow, splitCoupled, projectEndBeat,
  layoutInfo, displayBeatFor, playBeatFor, scoreBeatAtPlay, PAGE_STEP,
  displayTime, subdivisionNumber
} from './core/geometry.js?v=227';
import {
  measureAt, tempoAt, setMeasure, removeMeasure,
  setTempoMark, removeTempoMark, clampSwing
} from './core/score.js?v=227';
import { ORIENTATIONS } from './core/arcs.js?v=227';
import { CHORD_QUALITIES } from './core/chords.js?v=227';
import { cleanText, setTextMeta, TEXT_LIMITS } from './core/texts.js?v=227';
import { arcIconMarkup } from './render/arcglyphs.js?v=227';
import { printScore } from './render/pdfprint.js?v=227';
import { createAudioEngine } from './midi/audio.js?v=227';
import { createSequencer } from './midi/sequencer.js?v=227';
import { importSmfProgressive } from './midi/smf.js?v=227';
import { exportSmf } from './midi/exportsmf.js?v=227';

const VERSION = 10;
const APP_VERSION = new URL(import.meta.url).searchParams.get('v') ?? 'dev';
const demoId = new URLSearchParams(location.search).get('demo');

const svg = document.getElementById('score');
const status = document.getElementById('status');
// v227 : filtres d'affichage (menu « Vue ▾ »), état de session non sauvegardé.
const layerVisibility = { chords: true, rest: true };
const playBtn = document.getElementById('play');
const pagePrevBtn = document.getElementById('page-prev');
const pageNextBtn = document.getElementById('page-next');
// Le sélecteur de format est créé ici : index.html reste intact. Deux icônes
// seules, avec des infobulles, pour ne pas encombrer la barre d'outils.
const layoutSwitch = document.createElement('span');
layoutSwitch.id = 'page-layout';
layoutSwitch.className = 'layout-switch';
layoutSwitch.setAttribute('role', 'group');
layoutSwitch.setAttribute('aria-label', 'Format de la page');
const layoutIcons = {
  landscape: '<rect x="1" y="2" width="18" height="10" rx="1.5"/>',
  portrait: '<rect x="6" y="1" width="8" height="12" rx="1.5"/>'
};
for (const [value, label] of [
  ['landscape', 'Page paysage'], ['portrait', 'Page portrait']
]) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.dataset.layout = value;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.innerHTML = `<svg viewBox="0 0 20 14" width="20" height="14" aria-hidden="true" `
    + `fill="none" stroke="currentColor" stroke-width="1.6">${layoutIcons[value]}</svg>`;
  layoutSwitch.appendChild(btn);
}
const toolbar = document.querySelector('.toolbar') ?? document.body;
if (pagePrevBtn) toolbar.insertBefore(layoutSwitch, pagePrevBtn);
else toolbar.appendChild(layoutSwitch);
const subdivBtn = document.getElementById('subdiv');
// v208 : swing global, créé ici pour garder index.html intact. Ce n'est pas une
// donnée de notation : le réglage ne crée pas de point d'annulation, il agit
// seulement sur la lecture et l'export MIDI.
const swingField = document.createElement('label');
swingField.id = 'swing-field';
swingField.className = 'field swing-field';
swingField.title = 'Retarder les contretemps des mesures /2 et /4 vers le triolet (lecture et export MIDI)';
swingField.innerHTML = 'Swing <input id="swing-range" type="range" min="0" max="100"'
  + ' step="1" value="0" aria-label="Swing, de 0 à 100 pour cent">'
  + '<span id="swing-value">0 %</span>';
if (playBtn) toolbar.insertBefore(swingField, playBtn.nextSibling);
else toolbar.appendChild(swingField);
const swingRange = swingField.querySelector('#swing-range');
const swingValue = swingField.querySelector('#swing-value');
function syncSwingControl() {
  const value = clampSwing(score.swing);
  if (Number(swingRange.value) !== value) swingRange.value = String(value);
  swingValue.textContent = `${value} %`;
}
swingRange.addEventListener('input', () => {
  score.swing = clampSwing(swingRange.value);
  syncSwingControl();
  if (sequencer) sequencer.refresh();
  updateStatus();
});
// Boutons de repères créés ici pour garder index.html intact.
const mkMarkBtn = (id, text, title) => {
  const b = document.createElement('button');
  b.id = id; b.type = 'button'; b.textContent = text; b.title = title;
  return b;
};
const measureRemoveBtn = mkMarkBtn('measure-remove', 'M−', 'Supprimer la définition de mesure de la mesure de la PP');
const measureAddBtn = mkMarkBtn('measure-add', 'M+', 'Ajouter ou modifier la définition de mesure à la mesure de la PP');
const tempoRemoveBtn = mkMarkBtn('tempo-remove', 'BPM−', 'Supprimer le repère de tempo de la mesure de la PP');
const tempoAddBtn = mkMarkBtn('tempo-add', 'BPM+', 'Ajouter ou modifier le repère de tempo à la mesure de la PP');
const markSep = document.createElement('span');
markSep.className = 'sep';
const measureBtn = document.createElement('button');
measureBtn.id = 'measure-numbers';
measureBtn.type = 'button';
measureBtn.title = 'Afficher les numéros de mesure';
measureBtn.textContent = '№ Mesure';
const anchor = subdivBtn?.nextSibling ?? pagePrevBtn;
toolbar.insertBefore(markSep, anchor);
toolbar.insertBefore(measureRemoveBtn, anchor);
toolbar.insertBefore(measureAddBtn, anchor);
toolbar.insertBefore(tempoRemoveBtn, anchor);
toolbar.insertBefore(tempoAddBtn, anchor);
toolbar.insertBefore(measureBtn, anchor);
// Même principe que « № Mesure » : option locale, non sauvegardée, sans toucher
// à index.html. Le numéro est porté par le calque des contours de pages.
const pageNumbersBtn = document.createElement('button');
pageNumbersBtn.id = 'page-numbers-toggle';
pageNumbersBtn.type = 'button';
pageNumbersBtn.title = 'Afficher les numéros de page';
pageNumbersBtn.textContent = '№ Page';
toolbar.insertBefore(pageNumbersBtn, measureBtn.nextSibling);
// v169 : import JSON réel. Le bouton et son champ de fichier sont créés ici
// pour garder index.html intact, comme le sélecteur de format et « № Page ».
// Les actions d'import/export sont regroupées sous deux menus « Import » et
// « Export » tout en conservant leurs ids et handlers existants.
const exportBtn = document.getElementById('export');
if (exportBtn) exportBtn.textContent = 'JSON';
function createIoMenu(id, label) {
  const wrap = document.createElement('span');
  wrap.className = 'io-menu';
  wrap.id = `${id}-menu`;
  const trigger = document.createElement('button');
  trigger.id = `${id}-trigger`;
  trigger.type = 'button';
  trigger.textContent = `${label} ▾`;
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  const popup = document.createElement('span');
  popup.id = `${id}-popup`;
  popup.className = 'io-popup';
  popup.setAttribute('role', 'menu');
  popup.hidden = true;
  trigger.setAttribute('aria-controls', popup.id);
  wrap.append(trigger, popup);
  return { wrap, trigger, popup };
}
const importMenu = createIoMenu('import', 'Import');
const exportMenu = createIoMenu('export', 'Export');
if (exportBtn) toolbar.insertBefore(importMenu.wrap, exportBtn);
else toolbar.appendChild(importMenu.wrap);
if (exportBtn) toolbar.insertBefore(exportMenu.wrap, exportBtn);
else toolbar.appendChild(exportMenu.wrap);
if (exportBtn) exportMenu.popup.appendChild(exportBtn);
const importBtn = document.createElement('button');
importBtn.id = 'import-json';
importBtn.type = 'button';
importBtn.title = 'Importer un score JSON';
importBtn.textContent = 'JSON';
const importInput = document.createElement('input');
importInput.id = 'import-json-file';
importInput.type = 'file';
importInput.accept = 'application/json,.json';
importInput.hidden = true;
// v216 : sauvegarde du fichier JSON importé, sans nouveau fichier quand le
// navigateur autorise l'écriture en place. Désactivé tant qu'aucun JSON n'est
// associé, et activé par le bouton ou Ctrl/Cmd+S.
const saveJsonBtn = document.createElement('button');
saveJsonBtn.id = 'save-json';
saveJsonBtn.type = 'button';
saveJsonBtn.textContent = 'Sauver JSON';
saveJsonBtn.disabled = true;
saveJsonBtn.title = 'Importer un JSON pour activer la sauvegarde (Ctrl+S)';
// Le champ reste frère du menu : sinon son clic remonterait au bouton et
// redéclencherait importInput.click() en boucle.
toolbar.insertBefore(importInput, importMenu.wrap);
toolbar.insertBefore(saveJsonBtn, exportMenu.wrap.nextSibling);
let savedJson = null;
function setSavedJson(handle, name) {
  savedJson = name ? { handle, name } : null;
  saveJsonBtn.disabled = !savedJson;
  saveJsonBtn.title = savedJson
    ? `Enregistrer dans ${savedJson.name} (Ctrl+S)`
    : 'Importer un JSON pour activer la sauvegarde (Ctrl+S)';
}
importBtn.setAttribute('role', 'menuitem');
importMenu.popup.appendChild(importBtn);
importBtn.addEventListener('click', async () => {
  if (!window.showOpenFilePicker) {
    importInput.click();
    return;
  }
  let handle, file;
  try {
    handle = await pickJsonFile();
    if (!handle) return;
    file = await handle.getFile();
  } catch (error) {
    if (error?.name !== 'AbortError') importInput.click();
    return;
  }
  try {
    await loadJsonFile(file, handle);
  } catch (error) {
    status.textContent = `Import JSON impossible : ${error.message ?? error}`;
  }
});
// v172 : import MIDI réel, créé ici pour garder index.html intact. Le champ
// reste lui aussi frère du menu, pour éviter une boucle de clic.
const importMidiBtn = document.createElement('button');
importMidiBtn.id = 'import-midi';
importMidiBtn.type = 'button';
importMidiBtn.title = 'Importer un fichier MIDI (.mid)';
importMidiBtn.textContent = 'MIDI';
importMidiBtn.setAttribute('role', 'menuitem');
const importMidiInput = document.createElement('input');
importMidiInput.id = 'import-midi-file';
importMidiInput.type = 'file';
importMidiInput.accept = 'audio/midi,audio/x-midi,.mid,.midi';
importMidiInput.hidden = true;
toolbar.appendChild(importMidiInput);
importMenu.popup.append(importMidiBtn, importBtn);
importMidiBtn.addEventListener('click', () => importMidiInput.click());
// v170 : impression native en A4, feuilles blanches seules. Le bouton reste
// créé ici pour ne pas toucher à index.html.
const pdfBtn = document.createElement('button');
pdfBtn.id = 'export-pdf';
pdfBtn.type = 'button';
pdfBtn.title = 'Imprimer / enregistrer en PDF';
pdfBtn.textContent = 'PDF';
pdfBtn.setAttribute('role', 'menuitem');
// v172 : export SMF type 1, premier élément du pop-up Export.
const exportMidiBtn = document.createElement('button');
exportMidiBtn.id = 'export-midi';
exportMidiBtn.type = 'button';
exportMidiBtn.title = 'Exporter le score en fichier MIDI (.mid)';
exportMidiBtn.textContent = 'MIDI';
exportMidiBtn.setAttribute('role', 'menuitem');
if (exportBtn) exportBtn.setAttribute('role', 'menuitem');
if (exportBtn) exportMenu.popup.append(exportMidiBtn, exportBtn, pdfBtn);
else exportMenu.popup.append(exportMidiBtn, pdfBtn);
// v225 : menu « Texte ▾ », titre, auteur et outil commentaire libre.
const textMenu = createIoMenu('text', 'Texte');
textMenu.trigger.title = 'Titre, auteur et commentaires musicaux';
const textSep = document.createElement('span');
textSep.className = 'sep';
const textAnchor = document.getElementById('chord-menu-wrap')
  ?? document.getElementById('arc-menu-wrap');
toolbar.insertBefore(textSep, textAnchor?.nextSibling ?? null);
toolbar.insertBefore(textMenu.wrap, textSep.nextSibling);
textMenu.popup.classList.add('text-menu');
const titleInput = document.createElement('input');
titleInput.id = 'text-title';
titleInput.type = 'text';
titleInput.maxLength = TEXT_LIMITS.title;
titleInput.placeholder = 'Titre de la partition';
titleInput.setAttribute('aria-label', 'Titre de la partition');
const authorInput = document.createElement('input');
authorInput.id = 'text-author';
authorInput.type = 'text';
authorInput.maxLength = TEXT_LIMITS.author;
authorInput.placeholder = 'Nom de l’auteur';
authorInput.setAttribute('aria-label', 'Nom de l’auteur');
const titleField = document.createElement('label');
titleField.className = 'field';
titleField.append('Titre', titleInput);
const authorField = document.createElement('label');
authorField.className = 'field';
authorField.append('Auteur', authorInput);
const commentBtn = document.createElement('button');
commentBtn.id = 'text-comment';
commentBtn.type = 'button';
commentBtn.setAttribute('role', 'menuitem');
commentBtn.title = 'Poser un commentaire libre sur la page';
commentBtn.textContent = 'Commentaire';
textMenu.popup.append(titleField, authorField, commentBtn);
// v227 : menu « Vue ▾ », deux filtres indépendants pour copier/coller les
// accords ou le reste sans se gêner. État local, jamais dans le score.
const viewMenu = createIoMenu('view', 'Vue');
viewMenu.trigger.title = 'Afficher ou masquer les accords, ou les notes, fins, arcs et SOE';
toolbar.insertBefore(viewMenu.wrap, textSep);
viewMenu.popup.classList.add('view-menu');
const chordsVisible = document.createElement('input');
chordsVisible.id = 'view-chords';
chordsVisible.type = 'checkbox';
chordsVisible.checked = true;
const restVisible = document.createElement('input');
restVisible.id = 'view-rest';
restVisible.type = 'checkbox';
restVisible.checked = true;
const chordsVisibleLabel = document.createElement('label');
chordsVisibleLabel.className = 'field view-field';
chordsVisibleLabel.append(chordsVisible, 'Accords');
const restVisibleLabel = document.createElement('label');
restVisibleLabel.className = 'field view-field';
restVisibleLabel.append(restVisible, 'Notes, fins, arcs et SOE');
viewMenu.popup.append(chordsVisibleLabel, restVisibleLabel);
function applyLayerVisibility() {
  svg.classList.toggle('hide-chords', !layerVisibility.chords);
  svg.classList.toggle('hide-rest', !layerVisibility.rest);
  if (!layerVisibility.chords) {
    if (editor.chordTool) editor.setChordTool(false);
    setChordMenuOpen(false);
  }
  if (!layerVisibility.rest) {
    if (editor.endTool) editor.setEndTool(false);
    if (editor.arcTool) editor.setArcTool(false);
  }
  editor.refreshView();
  updateStatus();
}
chordsVisible.addEventListener('change', () => {
  layerVisibility.chords = chordsVisible.checked;
  applyLayerVisibility();
});
restVisible.addEventListener('change', () => {
  layerVisibility.rest = restVisible.checked;
  applyLayerVisibility();
});
// Un seul pop-up ouvert à la fois ; fermeture au clic extérieur ou à Échap.
const ioMenus = [importMenu, exportMenu, textMenu, viewMenu];
function closeIoMenus(restoreFocus = false) {
  for (const m of ioMenus) {
    const wasOpen = !m.popup.hidden;
    m.popup.hidden = true;
    m.trigger.setAttribute('aria-expanded', 'false');
    if (wasOpen && restoreFocus) m.trigger.focus();
  }
}
function toggleIoMenu(menu) {
  const willOpen = menu.popup.hidden;
  closeIoMenus();
  setArcMenuOpen(false);
  setChordMenuOpen(false);
  menu.popup.hidden = !willOpen;
  menu.trigger.setAttribute('aria-expanded', String(willOpen));
}
for (const m of ioMenus) {
  m.trigger.addEventListener('click', event => {
    event.stopPropagation();
    toggleIoMenu(m);
  });
  m.popup.addEventListener('click', event => {
    if (event.target.closest('button')) closeIoMenus();
  });
  m.popup.addEventListener('keydown', event => {
    const items = [...m.popup.querySelectorAll('button')];
    const i = items.indexOf(event.target.closest('button'));
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(i + step + items.length) % items.length]?.focus();
    }
  });
}
function bindTextMetaInput(input, role) {
  input.addEventListener('change', () => {
    const old = score[role] ?? '';
    const next = cleanText(input.value, TEXT_LIMITS[role]);
    if (next === old) { input.value = old; return; }
    editor.checkpoint();
    setTextMeta(score, role, next);
    editor.refreshView();
  });
  input.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
    else if (event.key === 'Escape') {
      event.preventDefault(); input.value = score[role] ?? ''; input.blur();
    }
  });
}
bindTextMetaInput(titleInput, 'title');
bindTextMetaInput(authorInput, 'author');
function syncTextMenu() {
  if (document.activeElement !== titleInput) titleInput.value = score.title ?? '';
  if (document.activeElement !== authorInput) authorInput.value = score.author ?? '';
  commentBtn.classList.toggle('active', !!editor?.commentTool);
}
commentBtn.addEventListener('click', () => {
  editor.setCommentTool(!editor.commentTool);
  syncTextMenu();
  updateStatus();
});

const endBtn = document.getElementById('note-end');
const arcToolBtn = document.getElementById('arc-tool');
if (endBtn) endBtn.title = 'Placer une fin de note (>) sur une ligne active (E)';
if (arcToolBtn) arcToolBtn.title = "Déployer un arc de division par glisser (A)";
const arcMenu = document.getElementById('arc-menu');
const arcMenuWrap = document.getElementById('arc-menu-wrap');
const arcDivision = document.getElementById('arc-division');
const arcOrient = document.getElementById('arc-orient');
const arcWarning = document.getElementById('arc-warning');
// Un seul panneau flottant ouvert à la fois, sans réserver de place dans la barre.
function setArcMenuOpen(open, restoreFocus = false) {
  const wasOpen = !arcMenu.hidden;
  if (open) closeIoMenus();
  if (open) setChordMenuOpen(false);
  arcMenu.hidden = !open;
  arcToolBtn.setAttribute('aria-expanded', String(open));
  if (!open && wasOpen && restoreFocus) arcToolBtn.focus();
}
const chordToolBtn = document.getElementById('chord-tool');
const chordMenu = document.getElementById('chord-menu');
const chordMenuWrap = document.getElementById('chord-menu-wrap');
// v226 : en-tête de préhension de la palette flottante.
const chordPaletteHandle = document.createElement('span');
chordPaletteHandle.className = 'chord-menu-handle';
chordPaletteHandle.title = 'Glisser la palette pour la déplacer';
chordPaletteHandle.textContent = 'Accords';
chordMenu.prepend(chordPaletteHandle);
// Les cinq qualités du SVG « Chords.svg » : pastille colorée + libellé.
for (const q of CHORD_QUALITIES) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.dataset.quality = q.id;
  btn.setAttribute('role', 'menuitem');
  btn.title = `Qualité ${q.label} : poser un accord ou modifier l'accord sélectionné`;
  btn.innerHTML = `<span class="chord-pastille" style="background:${q.color}"></span>`
    + `<span class="chord-label">${q.label}</span>`;
  chordMenu.appendChild(btn);
}
let chordPaletteMoved = false;
let chordPaletteDrag = null;
function positionChordPalette() {
  const r = chordToolBtn.getBoundingClientRect();
  const w = chordMenu.offsetWidth || 210;
  const h = chordMenu.offsetHeight || 90;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left));
  const below = r.bottom + 4;
  const top = below + h <= window.innerHeight - 8
    ? below : Math.max(8, r.top - h - 4);
  chordMenu.style.left = `${left}px`;
  chordMenu.style.top = `${top}px`;
}
function clampChordPalette() {
  if (!chordPaletteMoved) { positionChordPalette(); return; }
  const r = chordMenu.getBoundingClientRect();
  chordMenu.style.left = `${Math.max(8, Math.min(window.innerWidth - r.width - 8, r.left))}px`;
  chordMenu.style.top = `${Math.max(8, Math.min(window.innerHeight - r.height - 8, r.top))}px`;
}
function setChordMenuOpen(open, restoreFocus = false) {
  const wasOpen = !chordMenu.hidden;
  if (open) {
    closeIoMenus();
    setArcMenuOpen(false);
  }
  chordMenu.hidden = !open;
  chordToolBtn.setAttribute('aria-expanded', String(open));
  if (open && !wasOpen) clampChordPalette();
  if (!open && wasOpen && restoreFocus) chordToolBtn.focus();
}
window.addEventListener('resize', () => { if (!chordMenu.hidden) clampChordPalette(); });
chordMenu.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  if (!event.target.closest('.chord-menu-handle') && event.target !== chordMenu) return;
  event.preventDefault();
  const r = chordMenu.getBoundingClientRect();
  chordPaletteDrag = {
    pointerId: event.pointerId, dx: event.clientX - r.left, dy: event.clientY - r.top
  };
  chordPaletteMoved = true;
  chordMenu.classList.add('dragging');
  try { chordMenu.setPointerCapture(event.pointerId); } catch (_) {}
});
chordMenu.addEventListener('pointermove', event => {
  if (!chordPaletteDrag || event.pointerId !== chordPaletteDrag.pointerId) return;
  const left = Math.max(8, Math.min(window.innerWidth - chordMenu.offsetWidth - 8,
    event.clientX - chordPaletteDrag.dx));
  const top = Math.max(8, Math.min(window.innerHeight - chordMenu.offsetHeight - 8,
    event.clientY - chordPaletteDrag.dy));
  chordMenu.style.left = `${left}px`;
  chordMenu.style.top = `${top}px`;
  event.preventDefault();
});
for (const type of ['pointerup', 'pointercancel']) {
  chordMenu.addEventListener(type, event => {
    if (!chordPaletteDrag || event.pointerId !== chordPaletteDrag.pointerId) return;
    chordPaletteDrag = null;
    chordMenu.classList.remove('dragging');
    try { chordMenu.releasePointerCapture(event.pointerId); } catch (_) {}
  });
}
document.addEventListener('click', event => {
  if (!ioMenus.some(m => m.wrap.contains(event.target))
      && !arcMenuWrap?.contains(event.target)
      && !chordMenuWrap?.contains(event.target)) {
    closeIoMenus();
    setArcMenuOpen(false);
    // v226 : la palette Accords reste ouverte pendant la saisie des accords.
  }
});
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (!arcMenu.hidden) setArcMenuOpen(false, true);
  else if (!chordMenu.hidden) {
    // v226 : un seul Échap ferme la palette et désarme l'outil Accord.
    event.preventDefault();
    event.stopImmediatePropagation();
    setChordMenuOpen(false, true);
    if (editor.chordTool) {
      editor.setChordTool(false);
      editor.refreshView();
    }
  } else closeIoMenus(true);
});
const zoomOutBtn = document.getElementById('zoom-out');
const zoomLevelBtn = document.getElementById('zoom-level');
const zoomInBtn = document.getElementById('zoom-in');
if (zoomLevelBtn) zoomLevelBtn.title = 'Revenir à la largeur de page';

// Page de garde : guitare et modèle historique 5 systèmes × 3 octaves. Les
// fixtures MIDI gardent le piano déclaré dans leurs métadonnées de pistes.
const score = createScore(69, 120, demoId ? 'piano' : 'guitar');
const renderer = createRenderer(svg);
const audio = createAudioEngine();
let lastStatusPage = 0;
let lastContentPages = 1;
// Un changement de format change le nombre de pages sans qu'aucune note n'en
// crée une nouvelle : ce n'est pas un événement de flux à suivre en fin de page.
let followNewPage = true;
// Synchronisation initiale : même une partition déjà en portrait reçoit le
// ratio de sa page dès le premier updateStatus().
let lastLayoutId = null;
let mixer = null;

// L'état de vue n'appartient ni au score ni à l'annulation : il vient du
// mixer. Le renderer reçoit toujours les pistes actuellement affichées.
const scoreView = () => ({
  ...(mixer?.view() ?? {}),
  showChords: layerVisibility.chords,
  showRest: layerVisibility.rest
});
const viewGeom = () => scoreView().geometry
  ?? layoutInfo({ ...scoreView(), layoutId: score.layout ?? 'landscape' }, score);
const pageStep = () => viewGeom().pageHeight ?? PAGE_STEP;
const projectBeat = (beat, trackId) => viewGeom().layout === 'coupled'
  ? splitCoupled(beat, trackId, viewGeom()) : splitFlow(beat, viewGeom().spec);
const zoom = createZoom({
  svg, renderer,
  onChange(level) {
    zoomLevelBtn.textContent = `${Math.round(level * 100)} %`;
    const page = zoom.currentPage();
    if (page !== lastStatusPage) { lastStatusPage = page; updateStatus(); }
  }
});

let playInfo = '';
let arcMessage = '';
let displayedBeat = 0;
let lastPlayPage = -1;
let lastControlPage = -1;
let sequencer = null;

let tempoControl;

// Interface minimale donnée à l'éditeur pour saisir et déplacer la tête de
// lecture. Le séquenceur reste l'autorité pendant la lecture.
const playheadControl = {
  get beat() { return displayedBeat; },
  setBeat(beat) {
    const rounded = Math.round((Number(beat) || 0) * 1e6) / 1e6;
    displayedBeat = displayBeatFor(rounded, viewGeom(),
      measureAt(score, rounded).subdivision);
    const { page, system, time } = projectBeat(displayedBeat, score.activeTrackId);
    const { subdivision } = measureAt(score, displayedBeat);
    const bounds = systemBounds(system, viewGeom().systems, viewGeom().spec);
    renderer.setPlayPosition({
      beat: displayedBeat,
      top: bounds.top + page * pageStep(),
      bottom: bounds.bottom + page * pageStep()
    });
    if (page !== lastControlPage) { lastControlPage = page; zoom.showPage(page); }
    playInfo = ` · tête T${Math.floor(time) + 1} · sbv ${subdivisionNumber(time, subdivision)}`
      + ` · système ${system + 1}` + (page ? ` · page ${page + 1}` : '');
    updateStatus();
  },
  stop() { if (sequencer.playing) sequencer.stop(); }
};

function describe(note) {
  const { page, system, time } = projectBeat(note.beat, note.trackId);
  const geom = viewGeom();
  const la = geom.laMidis?.[system] ?? score.laMidi;
  const line = lineIndexOf(note.midi, system, la, geom.systems, geom);
  const measure = measureAt(score, note.beat);
  return `${octaveName(note.midi)} (rang ${rankOf(note.midi, la)}, ligne ${line}) · `
       + `M=${renderer.measureNumberAt(note.beat)} · T=${displayTime(time)} · `
       + `Sbv=${subdivisionNumber(time, measure.subdivision)} · `
       + `système ${system + 1}` + (page ? ` · page ${page + 1}` : '')
       + ` · beat ${displayTime(time)}`
       + (Number.isFinite(note.endBeat) ? ` · fin > ${displayTime(projectEndBeat(note.endBeat, note.trackId, geom).time)}` : '');
}

function syncArcMenu() {
  const arc = editor.selectedArc;
  const settings = arc ?? editor.arcSettings;
  // La division est toujours un réglage d'arc À CRÉER : choisir 4 n'a jamais
  // raison d'écraser un arc existant, même sélectionné.
  arcDivision.value = String(editor.arcSettings.division);
  for (const btn of arcOrient.querySelectorAll('button[data-orientation]')) {
    btn.classList.toggle('active', btn.dataset.orientation === settings.orientation);
  }
  arcToolBtn.classList.toggle('active', editor.arcTool);
  arcWarning.textContent = arcMessage;
}

function syncChordMenu() {
  const selectedChord = editor.selection.chords.length
    ? (score.chords ?? []).find(c => c.id === editor.selection.chords[0]) : null;
  const active = selectedChord?.quality ?? editor.chordQuality;
  for (const btn of chordMenu.querySelectorAll('button[data-quality]')) {
    btn.classList.toggle('active', btn.dataset.quality === active);
  }
  chordToolBtn.classList.toggle('active', editor.chordTool);
}

function updateStatus() {
  syncSwingControl();
  if ((score.layout ?? 'landscape') !== lastLayoutId) {
    lastLayoutId = score.layout ?? 'landscape';
    for (const btn of layoutSwitch.querySelectorAll('button[data-layout]')) {
      btn.classList.toggle('active', btn.dataset.layout === lastLayoutId);
    }
    playInfo = '';
    zoom.setPage(scoreSpec(score));
  }
  // Une page créée par une note agrandit le document : la vue peut désormais
  // défiler jusqu'à elle. Une page blanche de réserve reste atteignable en fin
  // de flux, comme la ligne suivante d'un texte : c'est le clic dedans qui la
  // crée, et elle n'est jamais stockée ni dessinée tant qu'elle est vide.
  const contentPages = Math.max(1, renderer.pageCount);
  zoom.setDocumentHeight((contentPages + 1) * pageStep());
  if (contentPages !== lastContentPages) {
    // Une note franchissant la dernière subdivision crée la page suivante :
    // la vue l'accompagne, comme elle accompagne déjà la tête de lecture.
    // Les changements de format passent `followNewPage = false` : le nombre de
    // pages varie, mais c'est le beat converti qui doit décider de la page.
    lastContentPages = contentPages;
    if (followNewPage) zoom.showPage(contentPages - 1);
  }
  const sel = editor.selection;
  const count = sel.notes.length + sel.ends.length;
  const tempoSel = (sel.tempos ?? []).map(beat => {
    const mark = (score.tempos ?? []).find(m => Math.abs((Number(m?.beat) || 0) - beat) < 1e-6);
    return { beat, bpm: mark?.bpm };
  });
  let base;
  if (sel.arcs.length) {
    const arc = score.arcs.find(a => a.id === sel.arcs[0]);
    base = `${score.notes.length} notes · sélection : `
         + (arc ? `arc ${arc.division}/${arc.orientation} · beats ${arc.startBeat}–${arc.endBeat}` : 'arc introuvable');
  } else if (count === 1 && sel.notes.length) {
    const note = score.notes.find(n => n.id === sel.notes[0]);
    base = `${score.notes.length} notes · sélection : ${note ? describe(note) : 'note introuvable'}`;
  } else if (count === 1 && sel.ends.length) {
    const note = score.notes.find(n => n.id === sel.ends[0]);
    base = `${score.notes.length} notes · sélection : fin de ${note ? octaveName(note.midi) : '?'} · beat ${note?.endBeat ?? '?'}`;
  } else if (tempoSel.length === 1 && count === 0) {
    const t = tempoSel[0];
    base = `${score.notes.length} notes · sélection : BPM=${t.bpm ?? '?'} · beat ${displayTime(t.beat)}`;
  } else if (tempoSel.length > 1 && count === 0) {
    base = `${score.notes.length} notes · ${tempoSel.length} BPM sélectionnés`;
  } else if (count > 1 || (count > 0 && tempoSel.length > 0)) {
    const parts = [];
    if (sel.notes.length) parts.push(`${sel.notes.length} note${sel.notes.length > 1 ? 's' : ''}`);
    if (sel.ends.length) parts.push(`${sel.ends.length} fin${sel.ends.length > 1 ? 's' : ''}`);
    if (tempoSel.length) parts.push(`${tempoSel.length} BPM`);
    base = `${score.notes.length} notes · ${parts.join(' + ')} sélectionnés`;
  } else {
    const las = [...new Set((score.tracks ?? []).map(t =>
      t.laMidi ?? score.laMidi))].sort((a, b) => a - b);
    const laText = las.length > 1 ? las.join(' / ') : String(las[0] ?? score.laMidi);
    base = `${score.notes.length} notes · La = MIDI ${laText} · 1 temps = 22,4505 unités`;
  }
  const arcCount = score.arcs?.length ?? 0;
  if (arcCount) base += ` · ${arcCount} arc${arcCount > 1 ? 's' : ''}`;
  const imported = score.__import;
  if (imported?.truncated) {
    base += ` · import tronqué : ${imported.imported} notes sur ${imported.total}`
      + ` · ${imported.pages} pages / beat ${Math.round(imported.cap)}`;
  }
  // Page 1 seule : le statut de référence reste exact. Dès qu'une seconde
  // page est atteignable ou affichée, on indique où l'on se trouve.
  const visiblePage = zoom.currentPage() + 1;
  const pageTotal = Math.max(renderer.pageCount, visiblePage);
  const pageSuffix = (pageTotal > 1 && !playInfo.includes(' · page '))
    ? ` · page ${visiblePage}/${pageTotal}` : '';
  const markBeat = renderer.measureStartAt(displayedBeat);
  const m = measureAt(score, markBeat);
  const hasMeasureMark = (score.measures ?? []).some(x => Math.abs(x.beat - markBeat) < 1e-6);
  const hasTempoMark = (score.tempos ?? []).some(x => Math.abs(x.beat - markBeat) < 1e-6);
  measureRemoveBtn.disabled = !hasMeasureMark;
  tempoRemoveBtn.disabled = !hasTempoMark;
  const measureNumber = renderer.measureNumberAt(displayedBeat);
  status.textContent = base + playInfo + pageSuffix
    + ` · mesure ${measureNumber} (${m.beats}/${m.subdivision})`
    + (editor.endTool ? ' · outil fin de note' : '')
    + (editor.arcTool ? ' · outil arc' : '')
    + (editor.chordTool ? ` · outil accord ${editor.chordQuality}` : '')
    + (editor.commentTool ? ' · outil commentaire' : '')
    + (mixer?.mode && mixer.mode !== 'score' ? ` · vue ${mixer.mode}` : '')
    + (score.layout === 'portrait' ? ' · vue portrait' : '')
    + (!layerVisibility.chords ? ' · accords masqués' : '')
    + (!layerVisibility.rest ? ' · notes masquées' : '')
    + ` · v${APP_VERSION} · schéma v${VERSION}`;
  syncArcMenu();
  syncChordMenu();
  syncTextMenu();
}

tempoControl = {
  get value() { return sequencer?.tempo ?? tempoAt(score, 0); },
  get editable() { return sequencer ? !sequencer.playing : true; },
  valueAt(beat) { return tempoAt(score, beat); },
  set(value) { this.setAt(0, value); },
  setAt(beat, value) {
    if (!sequencer) {
      setTempoMark(score, beat, value);
      renderer.render(score, undefined, undefined, scoreView());
      updateStatus();
      return;
    }
    sequencer.setTempoAt(beat, value);
    editor.refreshView();
  }
};

const editor = createEditor({
  svg, renderer, score, audio, zoom, playhead: playheadControl,
  tempo: tempoControl, view: scoreView, onChange: updateStatus
});
// Un seul éditeur dans l'application : il reçoit les raccourcis dès le
// chargement, sans attendre le premier clic sur la partition.
editor.focus();

sequencer = createSequencer({
  score, audio, tempo: tempoAt(score, 0),
  onPlayhead(beat, activeIds) {
    // Le séquenceur travaille sur le même beat de temps continu : la colonne
    // de barre ne consomme aucun temps. On revient au beat de score pour
    // placer la tête, le statut et le zoom, sans plateau à la fin de ligne.
    const shownBeat = beat == null ? displayedBeat
      : scoreBeatAtPlay(beat, viewGeom().beatsPerLine);
    if (beat != null) displayedBeat = shownBeat;
    if (beat == null) {
      // Arrêt : on retire le surlignage mais la ligne reste au point d'arrêt.
      renderer.setActive([]);
      playheadControl.setBeat(displayedBeat);
      return;
    }
    const { page, system } = projectBeat(shownBeat, score.activeTrackId);
    const { top, bottom } = systemBounds(system, viewGeom().systems, viewGeom().spec);
    renderer.setActive(activeIds);
    renderer.setPlayPosition({
      beat: shownBeat, top: top + page * pageStep(), bottom: bottom + page * pageStep()
    });
    // Réécrire la viewBox à chaque frame repeint le SVG. Au changement de page
    // à 100 %, on recadre la page. Dès que la vue est plus courte que la page
    // (portrait à 100 %, ou zoom > 100 %), alignTopY() place le haut du système
    // actif en haut de la vue, avec une petite marge. La cible reste constante
    // dans un même système, donc la vue n'est réécrite qu'au changement de
    // système. Le cadrage horizontal reste libre.
    if (page !== lastPlayPage) {
      lastPlayPage = page;
      if (zoom.level <= 1) zoom.showPage(page);
    }
    zoom.alignTopY(renderer.playheadTop, 12);
    playInfo = ` · lecture beat=${shownBeat.toFixed(2)} · système ${system + 1}`
      + (page ? ` · page ${page + 1}` : '')
      + ` · ${activeIds.length} active(s)`;
    updateStatus();
  },
  onState(playing) {
    editor.setPreviewEnabled(!playing);
    playBtn.textContent = playing ? '■ Arrêt' : '▶ Lecture';
    playBtn.classList.toggle('active', playing);
    if (!playing) { playInfo = ''; lastPlayPage = -1; }
    updateStatus();
  }
});

mixer = createMixer({
  svg, score, editor, sequencer, audio, onChange: () => updateStatus()
});

for (let n = 2; n <= 7; n++) {
  arcDivision.add(new Option(String(n), String(n)));
}
arcOrient.innerHTML = ORIENTATIONS.map(o =>
  `<button type="button" data-orientation="${o}" title="Orientation ${o}">${arcIconMarkup(o)}</button>`
).join('');

function armMarkButtons() {
  const markAt = () => renderer.measureStartAt(displayedBeat);
  measureAddBtn.addEventListener('click', () => {
    playheadControl.stop();
    const beat = markAt();
    const current = measureAt(score, beat);
    editor.checkpoint();
    setMeasure(score, beat, current.beats, current.subdivision);
    editor.refreshView();
    sequencer.refresh();
    editor.editMarkAt(beat, 'beats');
  });
  measureRemoveBtn.addEventListener('click', () => {
    playheadControl.stop();
    const beat = markAt();
    if (!(score.measures ?? []).some(m => Math.abs(m.beat - beat) < 1e-6)) return;
    editor.checkpoint();
    removeMeasure(score, beat);
    editor.refreshView();
    sequencer.refresh();
  });
  tempoAddBtn.addEventListener('click', () => {
    playheadControl.stop();
    const beat = markAt();
    const current = tempoAt(score, beat);
    editor.checkpoint();
    setTempoMark(score, beat, current);
    editor.refreshView();
    sequencer.refresh();
    editor.editMarkAt(beat, 'bpm');
  });
  tempoRemoveBtn.addEventListener('click', () => {
    playheadControl.stop();
    const beat = markAt();
    if (!(score.tempos ?? []).some(m => Math.abs(m.beat - beat) < 1e-6)) return;
    editor.checkpoint();
    removeTempoMark(score, beat);
    editor.refreshView();
    sequencer.refresh();
  });
}
armMarkButtons();

document.getElementById('undo').addEventListener('click', () => editor.undo());
document.getElementById('redo').addEventListener('click', () => editor.redo());
function togglePlayback() {
  // Repart de la tête si elle a été déplacée, sinon du début après un arrêt.
  sequencer.toggle(playBeatFor(displayedBeat, viewGeom().beatsPerLine) >= sequencer.stopBeat
    ? 0 : displayedBeat);
}
playBtn.addEventListener('click', togglePlayback);
bindPlayShortcut(togglePlayback);
function resetPlayPosition() {
  playheadControl.stop();
  playheadControl.setBeat(0);
}
bindEnterShortcut(resetPlayPosition, () => editor.endTool);
function movePage(dir) {
  zoom.showPage(zoom.currentPage() + dir);
}
pagePrevBtn.addEventListener('click', () => movePage(-1));
pageNextBtn.addEventListener('click', () => movePage(1));
// Beat à garder visible lors d'un changement de format. Les identifiants de
// sélection survivent à la conversion : leur beat est déjà dans la nouvelle
// page. Sans sélection unique, c'est la tête de lecture qui fait foi.
function focusBeatForLayoutChange() {
  const sel = editor.selection;
  const noteById = id => score.notes.find(n => n.id === id);
  if (sel.notes.length === 1) return noteById(sel.notes[0])?.beat;
  if (sel.ends.length === 1) return noteById(sel.ends[0])?.endBeat;
  if (sel.arcs.length === 1) {
    return score.arcs.find(a => a.id === sel.arcs[0])?.startBeat;
  }
  return null;
}

function changeLayout(to) {
  const from = score.layout ?? 'landscape';
  if (from === to) return;
  if (sequencer.playing) sequencer.stop();
  editor.checkpoint();
  convertScoreLayout(score, to);
  displayedBeat = focusBeatForLayoutChange()
    ?? convertLayoutBeat(displayedBeat, from, to);
  // La page de la tête peut être la même qu'avant : on force quand même le
  // recentrage, sinon le cache empêcherait showPage() de corriger la vue.
  lastControlPage = -1;
  lastPlayPage = -1;
  followNewPage = false;
  try {
    // updateStatus() détecte le changement de page et recadre le zoom à 100 %.
    editor.refreshView();
    zoom.setDocumentHeight((Math.max(1, renderer.pageCount) + 1) * pageStep());
    playheadControl.setBeat(displayedBeat);
    sequencer.refresh();
    updateStatus();
  } finally {
    followNewPage = true;
  }
}
for (const btn of layoutSwitch.querySelectorAll('button[data-layout]')) {
  btn.addEventListener('click', () => changeLayout(btn.dataset.layout));
}
bindPageNavigation(movePage);
subdivBtn.addEventListener('click', () => {
  const visible = subdivBtn.classList.toggle('active');
  renderer.setSubdivisionsVisible(visible);
});
measureBtn.addEventListener('click', () => {
  const visible = measureBtn.classList.toggle('active');
  renderer.setMeasureNumbersVisible(visible);
});
pageNumbersBtn.addEventListener('click', () => {
  const visible = pageNumbersBtn.classList.toggle('active');
  renderer.setPageNumbersVisible(visible);
});
zoomOutBtn.addEventListener('click', () => zoom.zoomBy(1 / BUTTON_STEP));
zoomInBtn.addEventListener('click', () => zoom.zoomBy(BUTTON_STEP));
zoomLevelBtn.addEventListener('click', () => zoom.reset());
function toggleEndTool() {
  if (!layerVisibility.rest) return; // v227 : calques inertes quand masqués
  const on = !editor.endTool;
  editor.setEndTool(on);
  endBtn.classList.toggle('active', on);
  if (on) setArcMenuOpen(false);
  arcMessage = '';
  updateStatus();
}
function toggleArcTool(fromButton = false) {
  if (!layerVisibility.rest) return; // v227 : calques inertes quand masqués
  if (fromButton && !arcMenu.hidden) {
    setArcMenuOpen(false, true);
  } else if (editor.arcTool) {
    editor.setArcTool(false);
    setArcMenuOpen(false);
  } else {
    editor.setArcTool(true);
    endBtn.classList.remove('active');
    if (fromButton) setArcMenuOpen(true);
  }
  arcMessage = '';
  updateStatus();
}
// v226 : le bouton « Accords » arme l'outil et ouvre la palette flottante.
function openChordPalette() {
  setArcMenuOpen(false);
  setChordMenuOpen(true);
  editor.setChordTool(true);
  updateStatus();
}
chordToolBtn.addEventListener('click', event => {
  event.stopPropagation();
  // v227 : réafficher les accords avant d'armer l'outil s'ils étaient masqués.
  if (!layerVisibility.chords) {
    layerVisibility.chords = true;
    chordsVisible.checked = true;
    applyLayerVisibility();
  }
  openChordPalette();
});
chordMenu.addEventListener('click', event => {
  const btn = event.target.closest('button[data-quality]');
  if (!btn) return;
  editor.chooseChordQuality(btn.dataset.quality);
  // v226 : la palette reste ouverte pour enchaîner les qualités sans la rouvrir.
  updateStatus();
});
chordMenu.addEventListener('keydown', event => {
  const items = [...chordMenu.querySelectorAll('button')];
  const i = items.indexOf(event.target.closest('button'));
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    items[(i + step + items.length) % items.length]?.focus();
  }
});
endBtn.addEventListener('click', toggleEndTool);
arcToolBtn.addEventListener('click', () => toggleArcTool(true));
bindToolShortcut(isEndToolKey, toggleEndTool);
bindToolShortcut(isArcToolKey, () => toggleArcTool(false));
arcDivision.addEventListener('change', () => {
  // 2…7 préparent le prochain arc ; un arc existant n'est jamais modifié.
  editor.setArcSetting('division', Number(arcDivision.value));
  arcMessage = '';
  updateStatus();
});
arcOrient.addEventListener('click', event => {
  const btn = event.target.closest('button[data-orientation]');
  if (!btn) return;
  const o = btn.dataset.orientation;
  if (editor.selectedArc) editor.setSelectedArcOrientation(o);
  else editor.setArcSetting('orientation', o);
  arcMessage = '';
  updateStatus();
});
exportBtn.addEventListener('click', () => {
  const blob = new Blob([editor.exportJSON()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'bigram-score.json';
  a.click();
  URL.revokeObjectURL(a.href);
});
// Le texte est confié à parse() via loadJSON : le schéma est migré au besoin,
// le chargement est annulable et aucune confirmation n'est demandée.
async function loadJsonFile(file, handle = null) {
  const text = await file.text();
  playheadControl.stop();
  followNewPage = false;
  lastControlPage = -1;
  lastPlayPage = -1;
  const truncated = editor.loadJSON(text);
  mixer.sync();
  editor.refreshView();
  playheadControl.setBeat(0);
  zoom.reset();
  zoom.showPage(0);
  sequencer.refresh();
  updateStatus();
  setSavedJson(handle, file.name);
  status.textContent = truncated
    ? `JSON importé (tronqué à 30 pages) : ${file.name}`
    : `JSON importé : ${file.name}`;
}
importInput.addEventListener('change', async () => {
  const file = importInput.files?.[0];
  if (!file) return;
  try {
    await loadJsonFile(file, null);
  } catch (error) {
    status.textContent = `Import JSON impossible : ${error.message ?? error}`;
  } finally {
    importInput.value = '';
    followNewPage = true;
  }
});
async function saveImportedJson() {
  if (!savedJson) return;
  const name = savedJson.name;
  const result = await saveJson({
    handle: savedJson.handle, filename: name, text: editor.exportJSON()
  });
  if (result.mode === 'fallback') setSavedJson(null, name);
  status.textContent = result.mode === 'handle'
    ? `JSON sauvegardé : ${name}`
    : result.mode === 'fallback'
      ? `Sauvegarde directe impossible : téléchargement de ${name}`
      : `JSON téléchargé : ${name}`;
}
saveJsonBtn.addEventListener('click', () => { saveImportedJson(); });
// Ctrl/Cmd+S enregistre dans le fichier JSON importé dès qu'un fichier est
// associé, y compris quand le focus reste sur un contrôle de la barre d'outils.
// Les champs de saisie de texte gardent leur comportement natif.
window.addEventListener('keydown', event => {
  if (!savedJson || event.defaultPrevented || event.repeat) return;
  const k = String(event.key ?? '').toLowerCase();
  if (k !== 's' || !(event.ctrlKey || event.metaKey)
      || event.altKey || event.shiftKey) return;
  if (isActiveTextEntry(event.target)) return;
  event.preventDefault();
  saveImportedJson();
});
importMidiInput.addEventListener('change', async () => {
  const file = importMidiInput.files?.[0];
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    playheadControl.stop();
    followNewPage = false;
    lastControlPage = -1;
    lastPlayPage = -1;
    // loadJSON crée le point d'annulation avant de vider le score : le ↶
    // suivant rend l'état exact qui précédait l'import.
    // Le MIDI remplace le score : on détache le fichier JSON associé pour
    // qu'un Ctrl+S ultérieur n'écrase pas ce dernier par erreur.
    setSavedJson(null, '');
    editor.loadJSON(serialize(createScore()));
    await importSmfProgressive(score, bytes, {}, ({ phase, done, total }) => {
      status.textContent = `Import MIDI ${phase === 'heads' ? 'des têtes' : 'des fins'}`
        + ` : ${done}/${total}`;
    });
    mixer.sync();
    editor.refreshView();
    playheadControl.setBeat(0);
    zoom.reset();
    zoom.showPage(0);
    sequencer.refresh();
    updateStatus();
    status.textContent = `MIDI importé : ${file.name}`;
  } catch (error) {
    status.textContent = `Import MIDI impossible : ${error.message ?? error}`;
  } finally {
    importMidiInput.value = '';
    followNewPage = true;
  }
});
exportMidiBtn.addEventListener('click', () => {
  const exported = exportSmf(score);
  const blob = new Blob([exported.bytes], { type: 'audio/midi' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'bigram-score.mid';
  a.click();
  URL.revokeObjectURL(a.href);
  status.textContent = `MIDI exporté : ${exported.noteCount} note(s)`
    + ` · ${exported.trackCount - 1} piste(s)`;
});
pdfBtn.addEventListener('click', () => {
  if (sequencer.playing) sequencer.stop();
  const spec = scoreSpec(score);
  printScore(svg, {
    pageCount: renderer.pageCount,
    pageStep: pageStep(),
    viewTransform: viewGeom().transform ?? null,
    width: spec.view.width,
    height: spec.view.height,
    pageNumbers: pageNumbersBtn.classList.contains('active'),
    subdivisions: subdivBtn.classList.contains('active')
  });
  status.textContent = `PDF : ${renderer.pageCount} page(s) — enregistrer en PDF`
    + ' dans le dialogue d’impression';
});

function renderInitial() {
  renderer.setWindow(zoom.visibleRange());
  renderer.render(score, null, null, scoreView());
  renderer.setPlayPosition({ beat: 0, ...systemBounds(0, viewGeom().systems) });
  updateStatus();
}

// Point d'accès pour les tests automatisés.
window.__bigram = {
  score, renderer, editor, audio, sequencer, zoom, mixer, layerVisibility,
  view: scoreView
};

// Audio à la demande : pas de fetch/décodage de banque au chargement. Le
// contexte est créé (et la banque de la piste active préchargée) au premier
// geste utilisateur, ce qui satisfait aussi la politique d'autoplay.
let audioPrimed = false;
function primeAudio() {
  if (audioPrimed) return;
  audioPrimed = true;
  try {
    audio.ensure();
    const track = score?.tracks?.find(t => t.id === (score.activeTrackId ?? 1))
      ?? score?.tracks?.[0];
    audio.preload?.(track?.sound ?? 'piano');
  } catch (_) { /* Web Audio indisponible */ }
}
for (const ev of ['pointerdown', 'keydown', 'touchstart']) {
  window.addEventListener(ev, primeAudio, { capture: true, once: true, passive: true });
}

// DEMO_MIDI : ?demo=midi charge le premier exemple, ?demo=beethoven le concerto,
// sans ajouter de bouton ni de sélecteur d'import. Les métadonnées de pistes
// restent attachées à la fixture : le parseur ne devine pas les instruments.
const demoFixtures = {
  midi: { file: './test/fixtures/slonmsk-cuadritone-1.mid' },
  cuadritone2: { file: './test/fixtures/cuadritone-2.mid' },
  acuarela: { file: './test/fixtures/acuarela-do-brasil.mid' },
  expchain1: { file: './test/fixtures/exp-chain1.mid', tracks: [
    { name: 'Piano', sound: 'piano' },
    { name: 'Piano 2', sound: 'piano' },
    { name: 'Contrabajo', sound: 'contrabajo' }
  ] },
  beethoven: { file: './test/fixtures/beethoven-concerto.mid', tracks: [
    { name: 'Concerto re menor', sound: 'violin' }
  ] }
};
const demoFixture = demoFixtures[demoId];
if (demoFixture) {
  (async () => {
    try {
      const response = await fetch(`${demoFixture.file}?v=227`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = await response.arrayBuffer();
      // L'import est découpé : le statut affiche l'avancement avant même que
      // le premier rendu n'ait lieu, et la lecture ne démarre qu'à la fin.
      await importSmfProgressive(score, new Uint8Array(buffer), demoFixture,
        ({ phase, done, total }) => {
          status.textContent = `Import MIDI ${phase === 'heads' ? 'des têtes' : 'des fins'}`
            + ` : ${done}/${total}`;
        });
      // Le mixer a été créé avant l'import : sans cette resynchronisation,
      // la vue ne garderait que la première piste et le piano seul cacherait
      // les autres instruments de la démonstration.
      mixer.sync();
      renderInitial();
    } catch (error) {
      status.textContent = `Import MIDI impossible : ${error.message}`;
      renderInitial();
    }
  })();
} else {
  renderInitial();
}
