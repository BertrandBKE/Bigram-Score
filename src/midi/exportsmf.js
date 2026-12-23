// Écriture SMF (v172) : convertit le score Bigram en fichier .mid type 1.
// Le beat du score est déjà un temps musical continu ; on l'écrit en ticks
// avec un PPQ de 840, divisible par toutes les subdivisions (≤ 8) et divisions (≤ 7).
import { playBeatFor } from '../core/geometry.js?v=218';
import { audibleTrackIds, scoreSpec, trackSound, DEFAULT_VELOCITY } from '../core/score.js?v=218';
import { buildEvents } from './sequencer.js?v=218';

const PPQ = 840;
const PROGRAMS = Object.freeze({ piano: 0, guitar: 24, violin: 40, contrabajo: 32 });
const PRIORITY = Object.freeze({
  name: 0, timeSignature: 1, tempo: 2, program: 3, off: 4, on: 5
});
const encoder = new TextEncoder();

const byte = n => Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
const u16 = n => [(byte((n >> 8) & 255)), byte(n & 255)];
const u32 = n => [byte((n >>> 24) & 255), byte((n >>> 16) & 255),
  byte((n >>> 8) & 255), byte(n & 255)];
const tag = text => Array.from(text, c => c.charCodeAt(0));

function vlq(value) {
  let n = Math.max(0, Math.floor(Number(value) || 0));
  const out = [n & 0x7f];
  while ((n >>= 7) > 0) out.unshift((n & 0x7f) | 0x80);
  return out;
}

function meta(type, data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return [0xff, type, ...vlq(bytes.length), ...bytes];
}

function tempoMeta(bpm) {
  const value = Math.max(1, Math.min(0xffffff,
    Math.round(60000000 / Math.max(1, Number(bpm) || 120))));
  return [0xff, 0x51, 0x03, byte((value >> 16) & 255),
    byte((value >> 8) & 255), byte(value & 255)];
}

// SMF n'a pas de dénominateur 3/5/7 : on écrit 4/4. Les ticks restent exacts
// et le parseur Bigram retrouve les mêmes beats ; la subdivision d'origine
// demeure dans le JSON.
function timeSignatureMeta(beats) {
  return [0xff, 0x58, 0x04, byte(Math.max(1, Math.min(255, beats))), 2, 24, 8];
}

function programChange(channel, program) {
  return [0xc0 | (channel & 15), byte(program) & 127];
}

function trackChunk(events) {
  events.sort((a, b) => a.tick - b.tick || a.priority - b.priority || a.order - b.order);
  const data = [];
  let last = 0;
  for (const event of events) {
    data.push(...vlq(event.tick - last), ...event.bytes);
    last = event.tick;
  }
  data.push(0x00, 0xff, 0x2f, 0x00); // delta 0 depuis le dernier événement
  return [...tag('MTrk'), ...u32(data.length), ...data];
}

function conductorTrack(score, spec, ppq) {
  const events = [];
  let order = 0;
  const add = (tick, priority, bytes) =>
    events.push({ tick, priority, order: order++, bytes });
  const tickOf = beat => Math.max(0,
    Math.round(playBeatFor(beat, spec.beatsPerLine) * ppq));

  add(0, PRIORITY.name, meta(0x03, encoder.encode('Bigram')));
  const measures = new Map();
  for (const mark of score.measures ?? []) {
    measures.set(tickOf(mark.beat), mark);
  }
  if (!measures.size) measures.set(0, { beats: 4 });
  for (const tick of [...measures.keys()].sort((a, b) => a - b)) {
    add(tick, PRIORITY.timeSignature, timeSignatureMeta(measures.get(tick).beats));
  }

  const tempos = new Map();
  const marks = score.tempos?.length ? score.tempos : [{ beat: 0, bpm: 120 }];
  for (const mark of marks) tempos.set(tickOf(mark.beat), mark);
  for (const tick of [...tempos.keys()].sort((a, b) => a - b)) {
    add(tick, PRIORITY.tempo, tempoMeta(tempos.get(tick).bpm));
  }
  return trackChunk(events);
}

function instrumentTrack(score, notes, trackId, channel, ppq) {
  const events = [];
  let order = 0;
  const add = (tick, priority, bytes) =>
    events.push({ tick, priority, order: order++, bytes });
  const sound = trackSound(score, trackId);
  const name = score.tracks?.find(t => t.id === trackId)?.name ?? `Piste ${trackId}`;

  add(0, PRIORITY.name, meta(0x03, encoder.encode(name)));
  add(0, PRIORITY.program, programChange(channel, PROGRAMS[sound] ?? 0));
  for (const note of notes) {
    const start = Math.max(0, Math.round(note.start * ppq));
    const end = Math.max(start + 1, Math.round(note.end * ppq));
    const midi = byte(note.midi) & 127;
    add(end, PRIORITY.off, [0x80 | (channel & 15), midi, 0]);
    add(start, PRIORITY.on,
      [0x90 | (channel & 15), midi, byte(note.velocity ?? DEFAULT_VELOCITY) & 127]);
  }
  return trackChunk(events);
}

// Renvoie les octets du fichier et quelques compteurs utiles au statut/tests.
export function exportSmf(score, options = {}) {
  const ppq = Math.max(1, Math.round(Number(options.ppq) || PPQ));
  const spec = scoreSpec(score);
  const trackIds = audibleTrackIds(score);
  const notes = buildEvents(score, trackIds);
  const byTrack = new Map(trackIds.map(id => [id, []]));
  for (const note of notes) {
    const list = byTrack.get(note.trackId);
    if (list) list.push(note);
  }
  const tracks = [conductorTrack(score, spec, ppq)];
  trackIds.forEach((id, index) => {
    tracks.push(instrumentTrack(score, byTrack.get(id) ?? [], id, index, ppq));
  });
  const header = [...tag('MThd'), ...u32(6), ...u16(1),
    ...u16(tracks.length), ...u16(ppq)];
  const bytes = new Uint8Array(header.length
    + tracks.reduce((total, track) => total + track.length, 0));
  let pos = 0;
  for (const chunk of [header, ...tracks]) {
    bytes.set(chunk, pos);
    pos += chunk.length;
  }
  return {
    bytes, ppq,
    noteCount: notes.length,
    trackCount: tracks.length,
    programs: trackIds.map(id => PROGRAMS[trackSound(score, id)] ?? 0)
  };
}
