// Standard MIDI files (.mid) for the Music tab: a song written as one, and one read into a song.
import {songClips, clipParts, cutPattern, patternSongSteps, LANE_CHANNEL, LENGTH_UNITS_PER_STEP, DEFAULT_TEMPO, MAX_PATTERN_STEPS} from '../blocks/music';

// Ticks a quarter note (a beat of the song, two steps): a step is then 32 ticks, one tick a unit of a note's start and length (LENGTH_UNITS_PER_STEP).
export const MIDI_TICKS_PER_QUARTER = 2 * LENGTH_UNITS_PER_STEP;
// The MIDI channel (0 based) of the notes of an instrument with no pitch (a hit, midi 'hit'): the General MIDI drum channel, as an acoustic snare.
const HIT_CHANNEL = 9;
const HIT_KEY = 38;

const varLength = (value) => {
  const bytes = [value & 0x7f];
  let rest = value >> 7;
  while (rest > 0) {
    bytes.unshift((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  return bytes;
};
const text = (string) => Array.from(new TextEncoder().encode(String(string || '')));
const chunk = (id, bytes) => [...text(id), (bytes.length >>> 24) & 255, (bytes.length >>> 16) & 255, (bytes.length >>> 8) & 255, bytes.length & 255, ...bytes];
// A track chunk from events {tick, bytes} (in any order: sorted by tick, a note's end before a start at the same tick).
const trackChunk = (events) => {
  const sorted = events.slice().sort((a, b) => a.tick - b.tick || a.order - b.order);
  const bytes = [];
  let last = 0;
  sorted.forEach(({tick, bytes: data}) => {
    bytes.push(...varLength(Math.max(0, tick - last)), ...data);
    last = Math.max(last, tick);
  });
  bytes.push(0, 0xff, 0x2f, 0);
  return chunk('MTrk', bytes);
};
const nameEvent = (name) => ({tick: 0, order: 0, bytes: [0xff, 0x03, ...varLength(text(name).length), ...text(name)]});

// The notes a song plays, in song steps from its start: each clip's pattern as many times as the clip plays it (the part of a clip cut short too), at the
// song's tempo (a pattern with a tempo set apart from the song is stretched to it). {channel, midi, audv, soundEffectId, start, length} (start and length in steps).
export const songPlayedNotes = (song) => {
  const notes = [];
  songClips(song).forEach((clip) => {
    const pattern = (song.patterns || []).find(({id}) => `${id}` === `${clip.patternId}`);
    if (!pattern) return;
    const per = patternSongSteps(song, pattern);
    const scale = per / ((pattern.stepCount || 1) * LENGTH_UNITS_PER_STEP);
    const {whole, cutUnits} = clipParts(song, clip, pattern);
    const plays = Array.from({length: whole}, (_, i) => ({pattern, at: clip.start + i * per}));
    if (cutUnits) plays.push({pattern: cutPattern(pattern, cutUnits), at: clip.start + whole * per});
    plays.forEach(({pattern: played, at}) => (played.tracks || []).forEach((track) => {
      const channel = track.channel === LANE_CHANNEL ? Number(clip.lane) || 0 : Number(track.channel) || 0;
      (track.notes || []).forEach((note) => notes.push({channel, midi: note.midi, audv: note.audv, soundEffectId: track.soundEffectId,
        start: at + note.step * scale, length: Math.max(1, note.length) * scale}));
    }));
  });
  return notes;
};

/**
 * A song as a standard MIDI file (format 1): a track with the tempo, then a track for each channel of the song with its notes (MIDI channels 1 to 4 for
 * the song's channels 0 to 3; the notes of an instrument with no pitch on channel 10, the drums, as a snare). A note's velocity is its volume (or its
 * instrument's), 0 to 15 made 0 to 127.
 * @param {!Object} song
 * @param {!Array<!Object>} soundEffects The project's sounds (for the volume of their notes).
 * @return {!Uint8Array}
 */
export const songToMidi = (song, soundEffects = []) => {
  const tempo = Number(song.tempo) || DEFAULT_TEMPO;
  const microseconds = Math.round(60000000 / tempo);
  const tempoTrack = [nameEvent(song.name || 'Song'),
    {tick: 0, order: 0, bytes: [0xff, 0x51, 3, (microseconds >> 16) & 255, (microseconds >> 8) & 255, microseconds & 255]},
    {tick: 0, order: 0, bytes: [0xff, 0x58, 4, 4, 2, 24, 8]}];
  const byChannel = new Map();
  const volumeOf = (note) => {
    const sound = soundEffects.find(({id}) => `${id}` === `${note.soundEffectId}`);
    const audv = note.audv != null ? Number(note.audv) : Number(sound && sound.audv);
    return Math.max(1, Math.min(127, Math.round((Number.isFinite(audv) ? audv : 15) * 127 / 15)));
  };
  songPlayedNotes(song).forEach((note) => {
    if (!byChannel.has(note.channel)) byChannel.set(note.channel, []);
    const hit = note.midi === 'hit' || !Number.isFinite(Number(note.midi));
    const midiChannel = hit ? HIT_CHANNEL : Math.min(15, note.channel);
    const key = hit ? HIT_KEY : Math.max(0, Math.min(127, Math.round(Number(note.midi))));
    const start = Math.round(note.start * LENGTH_UNITS_PER_STEP);
    const end = Math.max(start + 1, Math.round((note.start + note.length) * LENGTH_UNITS_PER_STEP));
    byChannel.get(note.channel).push({tick: start, order: 2, bytes: [0x90 | midiChannel, key, volumeOf(note)]},
        {tick: end, order: 1, bytes: [0x80 | midiChannel, key, 0]});
  });
  const channels = [...byChannel.keys()].sort((a, b) => a - b);
  const header = chunk('MThd', [0, 1, 0, channels.length + 1, (MIDI_TICKS_PER_QUARTER >> 8) & 255, MIDI_TICKS_PER_QUARTER & 255]);
  const tracks = [trackChunk(tempoTrack), ...channels.map((channel) => trackChunk([nameEvent(`Channel ${channel}`), ...byChannel.get(channel)]))];
  return new Uint8Array([...header, ...tracks.flat()]);
};

// A standard MIDI file read: {sources, tempo} (sources: the notes of each track and MIDI channel of the file that has any, {key, track, channel, name,
// notes: [{key, start, end}]}, start and end in units at the tempo; tempo: the first tempo of the file in BPM, 120 if it sets none). Each note's time is
// taken through the file's tempo changes, so the notes keep their times played at the one tempo. Throws on a file that is not a MIDI file.
export const parseMidi = (data) => {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let at = 0;
  const u8 = () => {
    if (at >= bytes.length) throw new Error('The MIDI file ends early');
    return bytes[at++];
  };
  const u16 = () => (u8() << 8) | u8();
  const u32 = () => ((u16() << 16) >>> 0) + u16();
  const id = () => String.fromCharCode(u8(), u8(), u8(), u8());
  const readVar = () => {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const byte = u8();
      value = (value << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    return value;
  };
  if (id() !== 'MThd') throw new Error('Not a MIDI file');
  const headerLength = u32();
  const headerEnd = at + headerLength;
  u16();
  const trackCount = u16();
  const division = u16();
  at = headerEnd;
  const tempos = [];
  const raw = [];
  for (let track = 0; track < trackCount && at + 8 <= bytes.length; track++) {
    const chunkId = id();
    const length = u32();
    const end = Math.min(bytes.length, at + length);
    if (chunkId !== 'MTrk') {
      at = end;
      continue;
    }
    let tick = 0;
    let status = 0;
    let name = '';
    const open = new Map();
    const notes = [];
    while (at < end) {
      tick += readVar();
      let byte = u8();
      if (byte === 0xff) {
        const type = u8();
        const size = readVar();
        const body = bytes.subarray(at, at + size);
        at += size;
        if (type === 0x51 && size === 3) tempos.push({tick, microseconds: (body[0] << 16) | (body[1] << 8) | body[2]});
        if (type === 0x03 && !name) name = new TextDecoder().decode(body).trim();
        if (type === 0x2f) break;
        continue;
      }
      if (byte === 0xf0 || byte === 0xf7) {
        at += readVar();
        continue;
      }
      if (byte & 0x80) {
        status = byte;
        byte = u8();
      } else if (!status) {
        throw new Error('A MIDI event with no status');
      }
      const kind = status & 0xf0;
      const channel = status & 0x0f;
      const second = kind === 0xc0 || kind === 0xd0 ? 0 : u8();
      if (kind !== 0x80 && kind !== 0x90) continue;
      const key = `${channel}:${byte}`;
      // (A note ends at its note off, or a note on of velocity 0; a note struck again before its end ends the one before.)
      const started = open.get(key);
      if (started) {
        notes.push({channel, key: byte, startTick: started.tick, endTick: tick});
        open.delete(key);
      }
      if (kind === 0x90 && second > 0) open.set(key, {tick});
    }
    open.forEach((started, key) => notes.push({channel: Number(key.split(':')[0]), key: Number(key.split(':')[1]), startTick: started.tick, endTick: tick}));
    at = end;
    raw.push({track, name, notes});
  }
  // Ticks to seconds: through the tempo changes (a SMPTE division counts frames of a second, with no tempo).
  tempos.sort((a, b) => a.tick - b.tick);
  const smpte = (division & 0x8000) !== 0;
  const ticksPerQuarter = smpte ? 0 : division || 96;
  const ticksPerSecond = smpte ? (256 - (division >> 8)) * (division & 0xff) : 0;
  const segments = [];
  let seconds = 0;
  let lastTick = 0;
  let microseconds = 500000;
  tempos.forEach((change) => {
    seconds += (change.tick - lastTick) * microseconds / 1e6 / ticksPerQuarter;
    lastTick = change.tick;
    microseconds = change.microseconds || microseconds;
    segments.push({tick: lastTick, seconds, microseconds});
  });
  const secondsAt = (tick) => {
    if (smpte) return tick / ticksPerSecond;
    let segment = {tick: 0, seconds: 0, microseconds: 500000};
    for (const next of segments) {
      if (next.tick > tick) break;
      segment = next;
    }
    return segment.seconds + (tick - segment.tick) * segment.microseconds / 1e6 / ticksPerQuarter;
  };
  const tempo = !smpte && tempos.length ? 60e6 / (tempos[0].microseconds || 500000) : 120;
  const unitsPerSecond = tempo / 60 * MIDI_TICKS_PER_QUARTER;
  const sources = [];
  raw.forEach(({track, name, notes}) => {
    const channels = [...new Set(notes.map((note) => note.channel))].sort((a, b) => a - b);
    channels.forEach((channel) => sources.push({key: `${track}:${channel}`, track, channel, name: name || `Track ${track + 1}`,
      notes: notes.filter((note) => note.channel === channel).map((note) => ({key: note.key,
        start: secondsAt(note.startTick) * unitsPerSecond, end: secondsAt(note.endTick) * unitsPerSecond}))}));
  });
  return {sources, tempo};
};

const PATTERN_UNITS = MAX_PATTERN_STEPS * LENGTH_UNITS_PER_STEP;

/**
 * The patterns and clips of a song made from a MIDI file's notes (see parseMidi): the notes of each source given a channel, on the grid of the snap
 * (sliceUnits). A channel plays one note at a time: of the notes that sound together the highest is kept (a lower note ends when a higher one starts,
 * and one that starts while a higher one sounds is left out). pickNote(channel, soundEffectId, key) gives the note an instrument plays for a key ({midi,
 * audf}, an octave up or down for a key it cannot play) or null. The song is cut into patterns of 64 steps, each 64 steps of it a clip on lane 0 (a part
 * with no notes has no clip, a part like the one before it is a repeat of that clip, a part like an earlier one plays that pattern); the last pattern is as
 * long as the song, to the end of its bar.
 * @param {!Array<!Object>} sources
 * @param {!Object<string, {channel: number, soundEffectId: *}>} choices For each source's key: its channel and instrument (a source with none is left out).
 * @param {number} sliceUnits
 * @param {function(number, *, number): ?{midi: *, audf: ?number}} pickNote
 * @return {{patterns: !Array<!Object>, clips: !Array<!Object>, dropped: number}}
 */
export const midiSongParts = (sources, choices, sliceUnits, pickNote) => {
  const slice = Math.max(1, Math.round(sliceUnits));
  const snap = (units) => Math.max(0, Math.round(units / slice) * slice);
  const byChannel = new Map();
  let dropped = 0;
  sources.forEach((source) => {
    const choice = choices[source.key];
    if (!choice || choice.channel == null || choice.channel === '' || choice.soundEffectId == null) return;
    const channel = Number(choice.channel);
    if (!byChannel.has(channel)) byChannel.set(channel, []);
    source.notes.forEach((note) => {
      const start = snap(note.start);
      byChannel.get(channel).push({channel, soundEffectId: choice.soundEffectId, key: note.key, start, end: Math.max(start + slice, snap(note.end))});
    });
  });
  const kept = [];
  byChannel.forEach((notes) => {
    notes.sort((a, b) => a.start - b.start || b.key - a.key);
    let sounding = null;
    notes.forEach((note) => {
      const covered = sounding && sounding.end > note.start;
      if (covered && (note.key < sounding.key || (note.key === sounding.key && note.start === sounding.start))) {
        dropped++;
        return;
      }
      const played = pickNote(note.channel, note.soundEffectId, note.key);
      if (!played) {
        dropped++;
        return;
      }
      if (covered) sounding.end = note.start;
      sounding = {...note, ...played};
      kept.push(sounding);
    });
  });
  const songEnd = Math.max(0, ...kept.map((note) => note.end));
  const partCount = Math.ceil(songEnd / PATTERN_UNITS);
  const parts = Array.from({length: partCount}, () => []);
  kept.filter((note) => note.end > note.start).forEach((note) => {
    for (let part = Math.floor(note.start / PATTERN_UNITS); part * PATTERN_UNITS < note.end; part++) {
      const from = Math.max(note.start, part * PATTERN_UNITS);
      const to = Math.min(note.end, (part + 1) * PATTERN_UNITS);
      parts[part].push({...note, step: from - part * PATTERN_UNITS, length: to - from});
    }
  });
  // The last part's steps: the song's end, to the end of its bar (8 steps).
  const lastSteps = Math.min(MAX_PATTERN_STEPS, Math.max(8, Math.ceil((songEnd - (partCount - 1) * PATTERN_UNITS) / LENGTH_UNITS_PER_STEP / 8) * 8));
  const patterns = [];
  const clips = [];
  const patternByContent = new Map();
  parts.forEach((notes, part) => {
    if (!notes.length) return;
    const stepCount = part === partCount - 1 ? lastSteps : MAX_PATTERN_STEPS;
    const tracks = [];
    notes.sort((a, b) => a.channel - b.channel || a.step - b.step).forEach((note) => {
      let track = tracks.find((candidate) => candidate.channel === note.channel && `${candidate.soundEffectId}` === `${note.soundEffectId}`);
      if (!track) {
        track = {id: tracks.length + 1, soundEffectId: note.soundEffectId, channel: note.channel, notes: []};
        tracks.push(track);
      }
      track.notes.push({step: note.step, midi: note.midi, audf: note.audf, length: note.length});
    });
    const content = JSON.stringify([stepCount, tracks]);
    let pattern = patternByContent.get(content);
    if (!pattern) {
      pattern = {id: patterns.length + 1, name: `Pattern ${patterns.length + 1}`, tempo: DEFAULT_TEMPO, useOwnTempo: false, stepCount, tracks};
      patterns.push(pattern);
      patternByContent.set(content, pattern);
    }
    const start = part * MAX_PATTERN_STEPS;
    const last = clips[clips.length - 1];
    if (last && last.patternId === pattern.id && last.start + last.count * MAX_PATTERN_STEPS === start && stepCount === MAX_PATTERN_STEPS) last.count++;
    else clips.push({id: clips.length + 1, lane: 0, patternId: pattern.id, start, count: 1});
  });
  return {patterns, clips, dropped};
};
