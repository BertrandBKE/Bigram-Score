import { VIEW, pageOfY } from '../core/geometry.js?v=198';

// Zoom v22 : la vue est une viewBox réduite autour d'un centre. Comme tous les
// gestes de l'éditeur passent par getScreenCTM(), changer la viewBox suffit à
// garder clics, cadrage, chevrons et ligne de lecture dans les mêmes unités.
// 100 % est le zoom d'édition ; le flux entier reste une table continue, sans
// vignettes : sous 100 % on voit plusieurs pages, au-dessus on se déplace à
// l'intérieur d'une page. La molette zoome, Ctrl/Cmd+molette déplace la vue.
export const EDIT_ZOOM = 1;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
export const BUTTON_STEP = 1.25;

// Calcule la viewBox bornée au document pour un niveau et un centre donnés.
// `docHeight` vaut une page par défaut, et `pages × PAGE_STEP` quand le flux
// s'étale sur plusieurs pages. `viewportAspect` est le ratio largeur/hauteur de
// la zone SVG visible : la hauteur de vue suit ce ratio plutôt que page/zoom,
// ce qui donne une fenêtre de partition fixe (utile en portrait à 100 %).
// Sans ratio valide, on retombe sur le ratio de la page.
export function viewFor(level, center, docHeight = VIEW.height, page = VIEW, viewportAspect = null) {
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(level) || MIN_ZOOM));
  const width = page.width / zoom;
  const aspect = Number(viewportAspect);
  const height = aspect > 0 ? width / aspect : page.height / zoom;
  const total = Math.max(page.height, Number(docHeight) || page.height);
  const x = width >= page.width
    ? (page.width - width) / 2
    : Math.max(0, Math.min(page.width - width, center.x - width / 2));
  const maxY = Math.max(0, total - height);
  const y = clamp(Math.max(0, Math.min(maxY, center.y - height / 2)), 0, maxY);
  return { x, y, width, height };
}

function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

// Nouveau centre qui garde `focus` sous le même point de l'écran.
export function focusCenter(focus, center, oldLevel, newLevel) {
  const ratio = oldLevel / newLevel; // nouvelle largeur / ancienne largeur
  return {
    x: focus.x + (center.x - focus.x) * ratio,
    y: focus.y + (center.y - focus.y) * ratio
  };
}

export function createZoom({ svg, renderer, onChange = () => {} }) {
  let level = EDIT_ZOOM;
  let page = VIEW;
  let center = { x: VIEW.width / 2, y: VIEW.height / 2 };
  let pan = null;
  let docHeight = VIEW.height;
  let currentView = { x: 0, y: 0, width: VIEW.width, height: VIEW.height };

  function viewportAspect() {
    // La fenêtre de partition réelle (app) pilote le ratio. Les SVG de test
    // hors layout gardent le ratio de page pour ne pas changer leur contrat.
    if (svg?.id !== 'score') return page.width / page.height;
    const rect = svg.getBoundingClientRect?.();
    const w = Number(rect?.width) || 0;
    const h = Number(rect?.height) || 0;
    if (w > 0 && h > 0) return w / h;
    return page.width / page.height;
  }

  // Pages croisées par la viewBox, plus une page de réserve : c'est cette
  // plage, et non plus la seule page de lecture, que le renderer doit peindre.
  // Le fenêtrage reste donc borné même sur un très long imported MIDI.
  function visibleRange() {
    const first = pageOfY(Math.max(0, currentView.y), page.height);
    const last = pageOfY(
      Math.max(0, currentView.y + currentView.height - 1e-6), page.height);
    return { from: first, to: Math.max(first, last) + 1 };
  }

  function apply() {
    currentView = viewFor(level, center, docHeight, page, viewportAspect());
    center = {
      x: currentView.x + currentView.width / 2,
      y: currentView.y + currentView.height / 2
    };
    renderer.setViewBox(currentView);
    // La fenêtre de pages suit le cadre, quel que soit le geste qui l'a changé
    // (lecture, navigation, panoramique ou molette).
    renderer.setWindow?.(visibleRange());
    onChange(level, currentView);
    return currentView;
  }

  function toUser(client) {
    const pt = svg.createSVGPoint();
    pt.x = client.clientX;
    pt.y = client.clientY;
    const ctm = renderer.screenCTM?.() ?? svg.getScreenCTM?.();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { ...center };
  }

  function zoomAbout(focus, factor) {
    const next = clamp(level * factor, MIN_ZOOM, MAX_ZOOM);
    if (next === level) return;
    center = focusCenter(focus, center, level, next);
    level = next;
    apply();
  }

  // Zoom en conservant le point sous le curseur à la même place à l'écran.
  function zoomAt(client, factor) {
    zoomAbout(toUser(client), factor);
  }

  // Boutons : zoom autour du centre de la vue, pas autour d'un pointeur.
  function zoomBy(factor) {
    zoomAbout(center, factor);
  }

  function panBy(dxClient, dyClient) {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    center.x -= dxClient * currentView.width / rect.width;
    center.y -= dyClient * currentView.height / rect.height;
    apply();
  }

  function maxPage() {
    return Math.max(0, Math.ceil(docHeight / page.height) - 1);
  }

  // Affiche le haut d'une page, y compris la page blanche de réserve en fin
  // de flux. Avec une fenêtre plus courte que la page (portrait à 100 %), on
  // cale le haut de la vue sur la page : `reset()` et la navigation gardent
  // ainsi le début de la page visible.
  function showPage(index) {
    const p = Math.max(0, Math.min(maxPage(), Math.floor(Number(index) || 0)));
    center = { x: center.x, y: p * page.height + currentView.height / 2 };
    apply();
  }

  function currentPage() {
    return Math.max(0, Math.min(maxPage(), pageOfY(center.y, page.height)));
  }

  // Suivi vertical de la lecture : place le haut du système actif en haut de la
  // vue, avec une petite marge. Dès que la vue est plus courte que la page
  // (portrait à 100 %, ou zoom > 100 %), la vue suit chaque changement de
  // système. Le cadrage horizontal n'est jamais touché. Une cible déjà alignée
  // ne provoque aucun déplacement.
  function alignTopY(top, margin = 12) {
    if (currentView.height >= page.height - 1e-6) return false;
    const value = Number(top);
    if (!Number.isFinite(value)) return false;
    const half = currentView.height / 2;
    const wanted = value - (Number(margin) || 0) + half;
    const target = clamp(wanted, half, Math.max(half, docHeight - half));
    if (Math.abs(target - center.y) < 1e-6) return false;
    center.y = target;
    apply();
    return true;
  }

  // Change seulement le niveau, sans déplacer la page : utilisé par la table
  // pour revenir en édition avant de centrer la page choisie.
  function setLevel(next) {
    const value = clamp(Number(next) || EDIT_ZOOM, MIN_ZOOM, MAX_ZOOM);
    if (value === level) return;
    level = value;
    apply();
  }

  function reset() {
    const index = currentPage();
    level = EDIT_ZOOM;
    const nextHeight = (page.width / EDIT_ZOOM) / viewportAspect();
    center = { x: page.width / 2, y: index * page.height + nextHeight / 2 };
    apply();
  }

  // Appelé après chaque rendu : une nouvelle page agrandit le document et
  // permet de faire défiler la vue jusqu'à elle.
  function setDocumentHeight(height) {
    const next = Math.max(page.height, Number(height) || page.height);
    if (Math.abs(next - docHeight) < 1e-6) return;
    docHeight = next;
    center.y = clamp(center.y, 0, docHeight);
    apply();
  }

  // Changement de format de page : on revient à 100 % sur la page courante.
  // Le renderer a déjà redessiné la grille ; la viewBox suit ici le nouveau
  // format, sans déplacer le contenu du score.
  function setPage(spec) {
    const next = spec?.view ?? VIEW;
    const index = currentPage();
    page = next;
    level = EDIT_ZOOM;
    const nextHeight = (page.width / EDIT_ZOOM) / viewportAspect();
    center = { x: page.width / 2, y: index * page.height + nextHeight / 2 };
    docHeight = Math.max(page.height, docHeight);
    apply();
  }

  function wheelDelta(event, axis) {
    const value = Number(event[axis]) || 0;
    if (event.deltaMode === 1) return value * 16;
    if (event.deltaMode === 2) {
      const rect = svg.getBoundingClientRect();
      return value * (axis === 'x' ? rect.width : rect.height);
    }
    return value;
  }

  // Molette seule : zoom sous le curseur. Ctrl/Cmd+molette : déplacement de la
  // table dans les deux axes, avec un sens naturel (bas = pages suivantes).
  function handleWheel(event) {
    event.preventDefault(); // ni zoom du navigateur, ni défilement de la page
    const dx = wheelDelta(event, 'deltaX');
    const dy = wheelDelta(event, 'deltaY');
    if (event.ctrlKey || event.metaKey) {
      panBy(-dx, -dy);
      return;
    }
    zoomAt(event, clamp(Math.exp(-dy * 0.0015), 0.8, 1.25));
  }

  svg.addEventListener('wheel', handleWheel, { passive: false });

  svg.addEventListener('pointerdown', event => {
    if (event.button !== 1) return; // bouton gauche réservé à l'édition
    event.preventDefault();
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY };
    svg.classList.add('panning');
    try { svg.setPointerCapture(event.pointerId); } catch (_) { /* capture indisponible */ }
  });

  svg.addEventListener('pointermove', event => {
    if (!pan || event.pointerId !== pan.id) return;
    panBy(event.clientX - pan.x, event.clientY - pan.y);
    pan.x = event.clientX;
    pan.y = event.clientY;
  });

  function endPan(event) {
    if (!pan || event.pointerId !== pan.id) return;
    pan = null;
    // Le curseur doit redevvenir celui d'édition dès le geste terminé : `can-pan`
    // doit tomber en même temps que `panning`, sinon la main reste affichée.
    svg.classList.remove('panning', 'can-pan');
    try { svg.releasePointerCapture(event.pointerId); } catch (_) { /* capture déjà relâchée */ }
  }
  svg.addEventListener('pointerup', endPan);
  svg.addEventListener('pointercancel', endPan);
  svg.addEventListener('auxclick', event => {
    if (event.button === 1) event.preventDefault(); // pas de défilement automatique
  });

  // La hauteur réelle du SVG peut changer (redimensionnement de fenêtre). On
  // recalcule la viewBox pour garder le même centre et le bon ratio visible.
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => apply()).observe(svg);
  } else if (typeof window !== 'undefined') {
    window.addEventListener('resize', () => apply());
  }

  return {
    zoomBy,
    zoomAt,
    panBy,
    reset,
    setLevel,
    showPage,
    currentPage,
    alignTopY,
    setDocumentHeight,
    setPage,
    handleWheel,
    visibleRange,
    get level() { return level; },
    get center() { return { ...center }; },
    get documentHeight() { return docHeight; },
    viewBox() { return { ...currentView }; }
  };
}
