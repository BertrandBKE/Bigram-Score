// Conversion beat absolu ↔ secondes sur une carte de tempo. Le beat reste la
// seule unité du score ; le tempo ne sert qu'à la lecture. Une carte à un seul
// repère redonne exactement l'ancienne conversion linéaire (beat * 60 / bpm).

import { tempoAt, TEMPO } from './score.js?v=198';

function clampBpm(value) {
  return Math.max(TEMPO.min, Math.min(TEMPO.max, Number(value) || 120));
}

function marks(score) {
  const list = Array.isArray(score?.tempos) && score.tempos.length
    ? [...score.tempos].sort((a, b) => a.beat - b.beat)
    : [{ beat: 0, bpm: tempoAt(score) }];
  if (list[0].beat !== 0) list.unshift({ beat: 0, bpm: list[0].bpm });
  return list.map(m => ({ beat: Math.max(0, m.beat), bpm: clampBpm(m.bpm) }));
}

export function beatToSeconds(score, beat = 0) {
  const target = Math.max(0, Number(beat) || 0);
  const list = marks(score);
  let seconds = 0;
  let from = 0;
  let bpm = list[0].bpm;
  for (const mark of list) {
    if (mark.beat >= target) break;
    seconds += Math.max(0, mark.beat - from) * 60 / bpm;
    from = mark.beat;
    bpm = mark.bpm;
  }
  return seconds + Math.max(0, target - from) * 60 / bpm;
}

export function secondsToBeat(score, seconds = 0) {
  let remaining = Math.max(0, Number(seconds) || 0);
  const list = marks(score);
  let from = 0;
  let bpm = list[0].bpm;
  for (const mark of list) {
    const span = Math.max(0, mark.beat - from) * 60 / bpm;
    if (remaining <= span) return from + remaining * bpm / 60;
    remaining -= span;
    from = mark.beat;
    bpm = mark.bpm;
  }
  return from + remaining * bpm / 60;
}
