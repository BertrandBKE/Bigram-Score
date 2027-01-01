// Impression native (v170) : une feuille A4 blanche par page musicale, sans
// dépendance. Le conteneur n'existe que pendant le dialogue d'impression : le
// fenêtrage et la vue de l'éditeur ne sont jamais modifiés.
const NS = 'http://www.w3.org/2000/svg';
const PT_TO_MM = 25.4 / 72;

// Calques dont les pages sont déjà groupées sous `.page[data-page]`.
const PAGED_LAYERS = new Set([
  'grid', 'blanc', 'bar-numbers', 'measure', 'track-labels', 'barlines',
  'subdivisions', 'page-numbers', 'page-text'
]);
// Calques dont chaque enfant porte directement `data-page`.
const CHILD_PAGED_LAYERS = new Set(['chords', 'notes', 'ends']);
// Arcs, SOE et fantômes restent en coordonnées de flux : on les copie tous et
// la viewBox de la feuille se charge de recadrer.
const FULL_LAYERS = new Set(['arcs', 'octave-spans', 'ghost-notes']);
// Décor d'écran et outils : jamais sur le papier.
const SKIPPED_LAYERS = new Set([
  'table-surface', 'arc-draft', 'playhead', 'cursor', 'cursor-guide', 'marquee'
]);
const PRINT_EXCLUDE = [
  '.arc-hit', '.arc-handle', '.arc-number-hit', '.octave-hit',
  '.note > .hit', '.note-end > .hit', '.chord > .hit',
  '.score-header .hit', '.comment .hit', 'foreignObject'
];
const UI_CLASSES = [
  'off-window', 'selected', 'hover', 'active', 'can-pan', 'panning', 'can-copy'
];

function cleanClone(el) {
  const copy = el.cloneNode(true);
  for (const node of [copy, ...copy.querySelectorAll('*')]) {
    node.classList?.remove(...UI_CLASSES);
  }
  for (const hit of copy.querySelectorAll(PRINT_EXCLUDE.join(', '))) hit.remove();
  return copy;
}

function cloneLayer(source) {
  const layer = document.createElementNS(NS, 'g');
  for (const attr of source.attributes) layer.setAttribute(attr.name, attr.value);
  return layer;
}

// Construit le conteneur d'impression. `pageStep` est la hauteur écran d'une
// page ; `viewTransform.ty` décale le flux en vue couplée.
export function buildPrintPages(svg, options = {}) {
  const {
    pageCount = 1, pageStep = 0, viewTransform = null,
    width = 841.891, height = 595.28,
    pageNumbers = false, subdivisions = false
  } = options;
  const count = Math.max(1, Math.floor(Number(pageCount) || 1));
  const widthMm = +(width * PT_TO_MM).toFixed(2);
  const heightMm = +(height * PT_TO_MM).toFixed(2);
  const offsetY = Number(viewTransform?.ty) || 0;
  const container = document.createElement('div');
  container.id = 'pdf-pages';
  container.className = 'pdf-pages';

  // Les <use> des têtes de note résolvent leurs id dans tout le document :
  // une seule copie des définitions suffit pour toutes les feuilles.
  const defs = document.createElementNS(NS, 'svg');
  defs.classList.add('pdf-defs');
  defs.setAttribute('aria-hidden', 'true');
  for (const node of svg.querySelectorAll(':scope > defs')) {
    defs.appendChild(node.cloneNode(true));
  }
  container.appendChild(defs);

  for (let p = 0; p < count; p++) {
    const sheet = document.createElementNS(NS, 'svg');
    sheet.classList.add('pdf-sheet');
    sheet.setAttribute('viewBox',
      `0 ${(p * pageStep + offsetY).toFixed(4)} ${width} ${height}`);
    sheet.setAttribute('width', `${widthMm}mm`);
    sheet.setAttribute('height', `${heightMm}mm`);
    sheet.setAttribute('preserveAspectRatio', 'xMidYMid meet');

    for (const child of Array.from(svg.children)) {
      if (child.tagName.toLowerCase() === 'defs') continue;
      const id = child.id;
      if (SKIPPED_LAYERS.has(id)) continue;
      if (id === 'page-sheets') {
        // Feuille blanche pure : ni métal, ni ombre, ni cadre.
        const paper = document.createElementNS(NS, 'rect');
        paper.classList.add('paper-sheet');
        paper.setAttribute('x', '0');
        paper.setAttribute('y', '0');
        paper.setAttribute('width', String(width));
        paper.setAttribute('height', String(height));
        paper.setAttribute('fill', '#ffffff');
        sheet.appendChild(paper);
        continue;
      }
      if (id === 'subdivisions' && !subdivisions) continue;
      if (PAGED_LAYERS.has(id)) {
        const group = child.querySelector(`:scope > .page[data-page="${p}"]`);
        // Sans viewTransform, la page 0 n'a pas de groupe enveloppe dans
        // pagesMarkup() : son contenu est posé directement dans le calque.
        if (!group && (p !== 0 || viewTransform)) continue;
        const layer = cloneLayer(child);
        if (id === 'page-numbers') {
          layer.classList.toggle('show-page-numbers', !!pageNumbers);
        }
        if (group) {
          layer.appendChild(cleanClone(group));
        } else {
          for (const el of child.children) {
            if (Number(el.dataset.page) > 0) continue;
            layer.appendChild(cleanClone(el));
          }
        }
        sheet.appendChild(layer);
        continue;
      }
      if (CHILD_PAGED_LAYERS.has(id)) {
        const layer = cloneLayer(child);
        for (const el of child.children) {
          if (Number(el.dataset.page) === p) layer.appendChild(cleanClone(el));
        }
        if (layer.childNodes.length) sheet.appendChild(layer);
        continue;
      }
      if (FULL_LAYERS.has(id)) {
        const layer = cloneLayer(child);
        for (const el of child.children) layer.appendChild(cleanClone(el));
        if (layer.childNodes.length) sheet.appendChild(layer);
      }
    }

    const page = document.createElement('div');
    page.className = 'pdf-page';
    page.dataset.page = String(p);
    page.style.width = `${widthMm}mm`;
    page.style.height = `${heightMm}mm`;
    page.appendChild(sheet);
    container.appendChild(page);
  }

  return { container, widthMm, heightMm, pageCount: count };
}

// Ouvre le dialogue d'impression avec un @page calé sur le format courant.
export function printScore(svg, options = {}) {
  document.getElementById('pdf-pages')?.remove();
  document.getElementById('pdf-page-size')?.remove();
  const built = buildPrintPages(svg, options);
  const style = document.createElement('style');
  style.id = 'pdf-page-size';
  style.textContent = `@page { size: ${built.widthMm}mm ${built.heightMm}mm; margin: 0; }`;
  document.head.appendChild(style);
  document.body.appendChild(built.container);
  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup);
    built.container.remove();
    style.remove();
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();
  return { ...built, style, cleanup };
}
