// Têtes de notes et chevron end_of_note extraits de "PALETA SYMBOLS 2024
// minúsculas.svg" (groupes black_note / white_note / end_of_note). Les têtes
// sont recentrées sur leur centre ; le chevron est recentré sur sa POINTE
// afin qu'elle tombe exactement sur le beat de fin. Marqueur DOT de
// "REF PAGE vide.svg". Les tracés sont conservés tels quels. Les définitions
// sont des <g> (et non des <symbol>) pour éviter une mise à l'échelle par <use>.
export const SYMBOLS = `
<defs id="bigram-symbols">
  <g id="note-black">
    <g transform="translate(-236.9236,-46.3446)">
      <path fill="currentColor" d="m 236.9236,49.504605 c -1.743,0 -3.161,-1.418 -3.161,-3.16 0,-1.742 1.418,-3.16 3.161,-3.16 1.743,0 3.161,1.418 3.161,3.16 0.001,1.742 -1.417,3.16 -3.161,3.16 z"/>
      <path fill="currentColor" fill-rule="evenodd" transform="translate(-0.04822,-0.1444)" d="m 236.97182,43.683258 c 1.551,0 2.807,1.256 2.807,2.806 0,1.55 -1.256,2.806 -2.807,2.806 -1.55,0 -2.806,-1.256 -2.806,-2.806 0.001,-1.55 1.257,-2.806 2.806,-2.806 m 0,-0.708 c -1.938,0 -3.515,1.576 -3.515,3.514 0,1.938 1.577,3.514 3.515,3.514 1.938,0 3.516,-1.576 3.516,-3.514 0,-1.938 -1.577,-3.514 -3.516,-3.514 z"/>
    </g>
  </g>
  <g id="note-white">
    <g transform="translate(-219.907,-63.847)">
      <path fill="#ffffff" d="m 219.907,67.008 c -1.743,0 -3.161,-1.418 -3.161,-3.16 0,-1.743 1.418,-3.161 3.161,-3.161 1.743,0 3.161,1.418 3.161,3.161 0,1.742 -1.418,3.16 -3.161,3.16 z"/>
      <path fill="currentColor" fill-rule="evenodd" d="m 219.907,61.041 c 1.55,0 2.807,1.258 2.807,2.807 0,1.55 -1.257,2.806 -2.807,2.806 -1.55,0 -2.806,-1.256 -2.806,-2.806 0,-1.549 1.256,-2.807 2.806,-2.807 m 0,-0.708 c -1.938,0 -3.515,1.577 -3.515,3.515 0,1.938 1.577,3.514 3.515,3.514 1.938,0 3.516,-1.576 3.516,-3.514 -0.001,-1.938 -1.578,-3.515 -3.516,-3.515 z"/>
    </g>
  </g>
  <g id="dot-hit">
    <circle r="2.828" fill="none" stroke="none"/>
    <circle r="0.303" fill="none" stroke="currentColor" stroke-width="0.5"/>
  </g>
  <g id="end-glyph">
    <g transform="translate(-273.352,-60.787)">
      <polyline fill="none" stroke="currentColor" stroke-width="0.7086"
        points="267.74,57.981 273.352,60.787 267.74,63.593"/>
    </g>
  </g>
</defs>`;
