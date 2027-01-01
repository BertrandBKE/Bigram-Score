// v225 : textes de partition (titre, auteur, commentaires libres).
// Tout est additif et optionnel : un score sans texte garde exactement le même
// JSON qu'en v224, et le schéma reste v10. Les positions des commentaires sont
// en coordonnées de page (indépendantes du transform de la grille).
import { GRID, LAYOUTS, layoutSpec, noteX } from './geometry.js?v=225';

export const TITLE_Y = 27;
export const AUTHOR_Y = 45;
export const TITLE_FONT = 22;
export const AUTHOR_FONT = 13;
export const COMMENT_FONT = 12;
export const COMMENT_LINE = 15;
export const COMMENT_MARGIN = 8;
export const MAX_COMMENTS = 200;
export const TEXT_LIMITS = Object.freeze({ title: 160, author: 100, comment: 1200 });

let nextCommentId = 1;

export function cleanText(value, max = 160) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .slice(0, max)
    .trim();
}

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function commentLines(text) {
  const lines = String(text ?? '').split('\n');
  return lines.length ? lines : [''];
}

// Largeur approximative d'un bloc pour la zone de clic ; le texte reste
// vectoriel, seule la surface interactive est estimée.
export function commentBlockSize(text, maxWidth = 320) {
  const lines = commentLines(text);
  const longest = lines.reduce((m, line) => Math.max(m, line.length), 0);
  return {
    width: Math.max(60, Math.min(maxWidth, Math.ceil(longest * 7.1) + 10)),
    height: lines.length * COMMENT_LINE + 6
  };
}

export function clampCommentPosition(x, y, spec = LAYOUTS.landscape) {
  const width = Number(spec?.view?.width) || LAYOUTS.landscape.view.width;
  const height = Number(spec?.view?.height) || LAYOUTS.landscape.view.height;
  const maxX = width - COMMENT_MARGIN - 48;
  const minY = TITLE_Y + 2;
  const maxY = height - COMMENT_MARGIN - 14;
  return {
    x: Math.min(maxX, Math.round(Math.max(COMMENT_MARGIN,
      Math.min(maxX, Number(x) || 0)) * 2) / 2),
    y: Math.min(maxY, Math.round(Math.max(minY,
      Math.min(maxY, Number(y) || 0)) * 2) / 2)
  };
}

export function syncCommentIds(comments = []) {
  for (const c of comments ?? []) {
    const id = Number(c?.id);
    if (Number.isFinite(id)) nextCommentId = Math.max(nextCommentId, Math.floor(id) + 1);
  }
  return nextCommentId;
}

export function cloneComments(comments = []) {
  return (comments ?? []).map(c => ({ ...c }));
}

export function parseComments(raw, spec = LAYOUTS.landscape, layoutId = 'landscape') {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const page = Number(item.page);
    const x = Number(item.x);
    const y = Number(item.y);
    if (!Number.isFinite(page) || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const text = cleanText(item.text, TEXT_LIMITS.comment);
    if (!text.trim()) continue;
    const id = Number.isInteger(Number(item.id)) && Number(item.id) > 0
      && !seen.has(Number(item.id)) ? Number(item.id) : nextCommentId++;
    seen.add(id);
    const from = layoutSpec(layoutId);
    const to = layoutSpec(spec?.id ?? 'landscape');
    const ratioX = (to.view?.width ?? from.view.width) / from.view.width;
    const ratioY = (to.view?.height ?? from.view.height) / from.view.height;
    const pos = clampCommentPosition(x * ratioX, y * ratioY, to);
    out.push({ id, page: Math.max(0, Math.floor(page)), x: pos.x, y: pos.y, text });
    if (out.length >= MAX_COMMENTS) break;
  }
  syncCommentIds(out);
  return out;
}

// Bord droit réel du bigramme en coordonnées de page, après le transform de la
// géométrie affichée (paysage, portrait ou vue couplée).
export function textRightEdge(geom = null) {
  const spec = geom?.spec ?? layoutSpec(geom?.layoutId ?? 'landscape');
  const transform = geom?.transform ?? spec.transform ?? null;
  const rightFlow = noteX((spec.beatsPerLine ?? GRID.beats) - 1);
  return transform ? transform.tx + transform.scale * rightFlow : rightFlow;
}

// Position relative à la page conservée lors d'un changement de format.
export function convertCommentPosition(comment, fromLayout, toLayout) {
  const from = layoutSpec(fromLayout).view;
  const to = layoutSpec(toLayout).view;
  const pos = clampCommentPosition(
    comment.x * (to.width / from.width),
    comment.y * (to.height / from.height),
    layoutSpec(toLayout));
  return { ...comment, x: pos.x, y: pos.y };
}

export function setTextMeta(score, role, value) {
  const key = role === 'author' ? 'author' : 'title';
  const text = cleanText(value, TEXT_LIMITS[key]).trim();
  if (text) score[key] = text;
  else delete score[key];
  return text;
}

export function createComment(score, { page = 0, x = 0, y = 0, text = '' } = {}) {
  const list = score.comments ?? (score.comments = []);
  if (list.length >= MAX_COMMENTS) return null;
  const spec = layoutSpec(score.layout ?? 'landscape');
  const pos = clampCommentPosition(x, y, spec);
  const comment = {
    id: nextCommentId++,
    page: Math.max(0, Math.floor(Number(page) || 0)),
    x: pos.x,
    y: pos.y,
    text: cleanText(text, TEXT_LIMITS.comment)
  };
  list.push(comment);
  return comment;
}

export function removeComment(score, id) {
  const list = score.comments ?? [];
  const i = list.findIndex(c => c.id === Number(id));
  if (i < 0) return false;
  list.splice(i, 1);
  return true;
}

export function setCommentText(score, id, text) {
  const comment = (score.comments ?? []).find(c => c.id === Number(id));
  if (!comment) return null;
  const clean = cleanText(text, TEXT_LIMITS.comment);
  if (!clean.trim()) {
    removeComment(score, id);
    return null;
  }
  comment.text = clean;
  return comment;
}

export function moveComment(score, id, x, y, spec = null) {
  const comment = (score.comments ?? []).find(c => c.id === Number(id));
  if (!comment) return null;
  const pos = clampCommentPosition(x, y, spec ?? layoutSpec(score.layout ?? 'landscape'));
  comment.x = pos.x;
  comment.y = pos.y;
  return comment;
}

export function scoreTextPages(score, pages = 1) {
  let count = Math.max(1, pages);
  for (const c of score.comments ?? []) {
    count = Math.max(count, (Number(c.page) || 0) + 1);
  }
  return count;
}
