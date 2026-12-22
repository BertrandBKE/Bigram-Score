// Raccourci global : la barre d'espace est réservée à play/stop. Sans ce
// gestionnaire, le navigateur active nativement le dernier bouton focalisé.
export function isPlayKey(event) {
  return event.code === 'Space' || event.key === ' ' || event.key === 'Spacebar';
}

export function isEndToolKey(event) {
  return event.code === 'KeyE' || String(event.key ?? '').toLowerCase() === 'e';
}

export function isArcToolKey(event) {
  return event.code === 'KeyA' || String(event.key ?? '').toLowerCase() === 'a';
}

// Espace appartient à Play/Stop partout : partition, barre d'outils, boutons,
// faders, cases, listes déroulantes, corps de page. Seul un champ de texte
// actif garde Espace pour écrire un espace.
const NON_TEXT_INPUTS = new Set([
  'button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'
]);

export function isActiveTextEntry(target) {
  if (target?.isContentEditable === true) return true;
  const tag = target?.tagName ?? '';
  if (tag === 'TEXTAREA') return true;
  if (tag !== 'INPUT') return false;
  return !NON_TEXT_INPUTS.has(String(target.type || 'text').toLowerCase());
}

function modifiedOrRepeated(event) {
  return event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
    || event.getModifierState?.('AltGraph') || event.getModifierState?.('AltGr')
    || event.repeat === true;
}

function shouldIgnore(event) {
  const target = event.target;
  const editable = /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '')
    || target?.isContentEditable === true;
  return editable || modifiedOrRepeated(event);
}

function shouldIgnoreForPlay(event) {
  return isActiveTextEntry(event.target) || modifiedOrRepeated(event);
}

// PageUp / PageDown déplacent la vue d'une page, comme une page de texte.
// -1 = précédente, +1 = suivante, 0 = autre touche.
export function isPageKey(event) {
  if (event.code === 'PageUp' || event.key === 'PageUp') return -1;
  if (event.code === 'PageDown' || event.key === 'PageDown') return 1;
  return 0;
}

export function bindPageNavigation(move) {
  const onKeyDown = event => {
    const dir = isPageKey(event);
    if (!dir || shouldIgnore(event)) return;
    event.preventDefault(); // le navigateur ne doit pas faire défiler la fenêtre
    move(dir);
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}

export function isEnterKey(event) {
  return event.code === 'Enter' || event.code === 'NumpadEnter'
    || event.key === 'Enter';
}

// Entrée replace la tête de lecture au début du flux. Les boutons et les champs
// gardent leur activation native, sauf si `force(event)` demande le retour PP
// (outil fin de note actif) : dans ce cas l'activation native est annulée et
// l'outil reste en place.
export function bindEnterShortcut(reset, force = () => false) {
  const onKeyDown = event => {
    if (!isEnterKey(event) || shouldIgnore(event)) return;
    if (!force(event) && event.target?.closest?.('button, [role="button"]')) return;
    event.preventDefault();
    reset();
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}

export function bindPlayShortcut(toggle) {
  const onKeyDown = event => {
    if (!isPlayKey(event) || shouldIgnoreForPlay(event)) return;
    event.preventDefault(); // annule l'activation native du contrôle focalisé
    toggle();
  };
  // Certains navigateurs activent le bouton ou la case au relâchement : on
  // bloque aussi ce chemin, sans re-déclencher la lecture.
  const onKeyUp = event => {
    if (!isPlayKey(event) || shouldIgnoreForPlay(event)) return;
    event.preventDefault();
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
  };
}

export function bindToolShortcut(isKey, toggle) {
  const onKeyDown = event => {
    if (!isKey(event) || shouldIgnore(event)) return;
    event.preventDefault();
    toggle();
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
