// Symboles d'accords extraits de "Chords.svg" (10 groupes : 5 qualités ×
// racine blanche/noire). Les coordonnées d'origine sont conservées telles
// quelles ; chaque groupe est normalisé pour que le BORD GAUCHE du carré
// racine soit à x=0 et son CENTRE à y=0. Le facteur 0,75 convertit les
// unités du SVG source, ramenées à deux carrés identiques dont la somme vaut
// une subdivision en x/2 (voir ci-dessous).
import { GRID } from '../core/geometry.js?v=225';
import { CHORD_QUALITIES, CHORD_COLORS, validChordQuality } from '../core/chords.js?v=225';
export { CHORD_QUALITIES, CHORD_COLORS, validChordQuality };

// Longueur = une subdivision en x/2 (GRID.beat / 2 = 11,22525), soit la somme
// de DEUX CARRÉS IDENTIQUES de côté 5,612625 : racine + qualité. La hauteur du
// symbole est donc ce même côté, bien inférieure à l'écart entre lignes.
export const CHORD_TOTAL_WIDTH = GRID.beat / 2;
export const CHORD_SIDE = CHORD_TOTAL_WIDTH / 2;
export const CHORD_HEIGHT = CHORD_SIDE;
export const CHORD_HALF_HEIGHT = CHORD_SIDE / 2;
export const CHORD_SCALE = CHORD_SIDE / 5.613;
export const CHORD_ROOT_SIZE = CHORD_SIDE;
export const CHORD_QUALITY_SIZE = CHORD_SIDE;
export const CHORD_QUALITY_X = CHORD_SIDE;
// Chaque carré est recentré individuellement : bord gauche de la racine à
// x=0, qualité à x=CHORD_SIDE, centre vertical des deux à y=0.

export function chordGlyphId(quality, white) {
  return `chord-${quality}-${white ? 'white' : 'black'}`;
}

export const CHORD_DEFS = `
<defs id="bigram-chord-symbols">
  <g id="chord-sus-white">
    <rect transform="scale(0.999933) translate(-171.1530,-454.3475)" x="171.436" y="451.826" width="5.045" height="5.045" fill="#ffffff"/>
    <path transform="scale(0.999933) translate(-171.1530,-454.3475)" fill="#020202" d="m 176.198,452.11 v 4.477 h -4.479 v -4.477 h 4.479 m 0.567,-0.568 h -5.612 v 5.611 h 5.612 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-176.7650,-454.3480)" x="176.765" y="451.542" width="5.613" height="5.612" fill="#a3a3a3"/>
  </g>
  <g id="chord-sus-black">
    <rect transform="scale(0.999933) translate(-171.1810,-465.7195)" x="171.464" y="463.197" width="5.046" height="5.045" fill="#000000"/>
    <path transform="scale(0.999933) translate(-171.1810,-465.7195)" fill="#000000" d="m 176.227,463.481 v 4.477 h -4.479 v -4.477 h 4.479 m 0.567,-0.567 h -5.613 v 5.611 h 5.613 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-176.8210,-465.7490)" x="176.821" y="462.943" width="5.613" height="5.612" fill="#a3a3a3"/>
  </g>
  <g id="chord-dim-white">
    <rect transform="scale(0.999933) translate(-148.7020,-454.3475)" x="148.986" y="451.825" width="5.045" height="5.045" fill="#ffffff"/>
    <path transform="scale(0.999933) translate(-148.7020,-454.3475)" fill="#050505" d="m 153.748,452.109 v 4.477 h -4.479 v -4.477 h 4.479 m 0.567,-0.567 h -5.613 v 5.611 h 5.613 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-154.3150,-454.3480)" x="154.315" y="451.542" width="5.613" height="5.612" fill="#39b54a"/>
  </g>
  <g id="chord-dim-black">
    <rect transform="scale(0.999933) translate(-148.7020,-465.6895)" x="148.985" y="463.167" width="5.046" height="5.045" fill="#000000"/>
    <path transform="scale(0.999933) translate(-148.7020,-465.6895)" fill="#000000" d="m 153.748,463.452 v 4.477 h -4.479 v -4.477 h 4.479 m 0.567,-0.568 h -5.613 v 5.611 h 5.613 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-154.3420,-465.7200)" x="154.342" y="462.914" width="5.613" height="5.612" fill="#39b54a"/>
  </g>
  <g id="chord---white">
    <rect transform="scale(0.999933) translate(-126.2520,-454.3480)" x="126.535" y="451.825" width="5.045" height="5.046" fill="#ffffff"/>
    <path transform="scale(0.999933) translate(-126.2520,-454.3480)" fill="#020202" d="m 131.298,452.109 v 4.478 h -4.479 v -4.478 h 4.479 m 0.567,-0.567 h -5.613 v 5.612 h 5.613 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-131.8650,-454.3480)" x="131.865" y="451.542" width="5.613" height="5.612" fill="#2dbcee"/>
  </g>
  <g id="chord---black">
    <rect transform="scale(0.999933) translate(-126.2520,-465.6895)" x="126.535" y="463.167" width="5.046" height="5.045" fill="#000000"/>
    <path transform="scale(0.999933) translate(-126.2520,-465.6895)" fill="#000000" d="m 131.298,463.452 v 4.477 h -4.479 v -4.477 h 4.479 m 0.567,-0.568 h -5.613 v 5.611 h 5.613 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-131.8920,-465.7200)" x="131.892" y="462.914" width="5.613" height="5.612" fill="#2dbcee"/>
  </g>
  <g id="chord-10-white">
    <rect transform="scale(0.999933) translate(-103.8010,-454.3480)" x="104.085" y="451.825" width="5.045" height="5.046" fill="#ffffff"/>
    <path transform="scale(0.999933) translate(-103.8010,-454.3480)" fill="#020202" d="m 108.847,452.109 v 4.478 h -4.479 v -4.478 h 4.479 m 0.567,-0.567 h -5.613 v 5.612 h 5.613 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-109.4140,-454.3480)" x="109.414" y="451.542" width="5.613" height="5.612" fill="#f47920"/>
  </g>
  <g id="chord-10-black">
    <rect transform="scale(0.999933) translate(-103.8010,-465.6895)" x="104.085" y="463.167" width="5.046" height="5.045" fill="#000000"/>
    <path transform="scale(0.999933) translate(-103.8010,-465.6895)" fill="#000000" d="m 108.847,463.452 v 4.477 h -4.479 v -4.477 h 4.479 m 0.567,-0.568 h -5.613 v 5.611 h 5.613 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-109.4420,-465.7200)" x="109.442" y="462.914" width="5.613" height="5.612" fill="#f47920"/>
  </g>
  <g id="chord-11-white">
    <rect transform="scale(0.999933) translate(-81.3790,-454.4680)" x="81.663" y="451.945" width="5.045" height="5.046" fill="#ffffff"/>
    <path transform="scale(0.999933) translate(-81.3790,-454.4680)" fill="#020202" d="m 86.425,452.229 v 4.478 h -4.479 v -4.478 h 4.479 m 0.567,-0.567 h -5.613 v 5.612 h 5.613 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-86.9910,-454.4950)" x="86.991" y="451.689" width="5.613" height="5.612" fill="#d53e96"/>
  </g>
  <g id="chord-11-black">
    <rect transform="scale(0.999933) translate(-81.3510,-465.6895)" x="81.635" y="463.167" width="5.046" height="5.045" fill="#000000"/>
    <path transform="scale(0.999933) translate(-81.3510,-465.6895)" fill="#000000" d="m 86.397,463.452 v 4.477 h -4.479 v -4.477 h 4.479 m 0.567,-0.568 h -5.613 v 5.611 h 5.613 z"/>
    <rect transform="translate(5.6126,0) scale(0.999933) translate(-86.9910,-465.7200)" x="86.991" y="462.914" width="5.613" height="5.612" fill="#d53e96"/>
  </g>
</defs>`;
