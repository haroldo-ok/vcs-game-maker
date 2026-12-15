'use strict';

// The sound of an Atari 7800 project (generators/b7800.js): the TIA's two channels, as on the 2600 (the 7800 has the same chip). A sound
// is worked out frame by frame when the program is built, from the Sound tab's card as the 2600's player plays it (the volume envelope or
// staircase, the sweep, the frequency envelope and the arpeggio, utils/envelope.js, utils/staircase.js and utils/pitch-table.js), and
// kept as a stream of runs of frames with the same registers: 3 bytes a run, the frames (1 to 126; bit 7 marks the start of a music
// note), AUDF, and AUDC in the high half of a byte with AUDV in the low half. A 0 ends the stream; in music, 255 is a "note played"
// marker (see below).
//
// Sound effects: each channel (X 0 or 1) has where its next run is (_sndplo/_sndphi), the frames its run has left (_sndc, 0 for no sound)
// and, for a sound that loops, where it starts again (_sndllo/_sndlhi, its high byte 0 for one that does not). _sndrun writes a run's
// registers and moves on to the next; each frame (commongamelogic, see soundFrameLines) counts the frames of a channel's run down and
// starts the next one when it is over. A volume limit (Set max sound volume) keeps every volume written at or under _sndmax.
//
// Music: the Music tab's songs, read as the 2600's player reads them (flattenPatternEvents and songChannelLists of
// generators/bbasic/music.js), each note's envelope and arpeggio worked out over the whole note, as the Music tab's preview plays them.
// Each pattern a song plays (on each channel) is a stream; each channel of a song has a list of the streams it plays in order, an entry
// for each time (3 bytes: where the stream is, and the clip's ID when the entry is where the clip's events are told, bit 7 set on the
// clip's last entry), ending with a high byte of 0. Every channel's list lasts as long as the song (the rests are streams too), so they
// end together. Runtime, for each channel: where its next run is (_muplo/_muphi), the frames its run has left (_muc, 0: the channel plays
// no music), where its list's next entry is (_mullo/_mulhi) and where the list starts (_mustlo/_musthi), the ID of the entry playing
// (_mutag), and whether a sound effect has had the channel since the music's last note (_muq: the music comes back at its next note, as
// on the 2600). For the song: its ID while it plays (_musong, 0 none), whether it loops (_muloop), paused (_mupause), the ID of the song
// that has just ended (_mujust, until a When song has stopped block takes it), the clip that has just finished and its song (_mufin and
// _mufins), and a bit for each instrument a When a note is played block watches (_munote0 and _munote1).
import {useConfigurationStorage, useSoundEffectsStorage, useSongsStorage} from '../../hooks/project';
import {findSoundEffectById, processSoundEffectsStorageDefaults} from '../../blocks/soundfx';
import {findSongById, processSongsStorageDefaults, songClips} from '../../blocks/music';
import {isIdMode} from '../../blocks/name-or-id';
import {flattenPatternEvents, musicChannelsUsedBySong, resolveNotePlayedInstruments, setMusicDpcPlusPlan, songChannelLists,
  songPlayedClips, songUnits} from '../bbasic/music';
import {buildEnvelopeCurve} from '../../utils/envelope';
import {ARPEGGIO_PHASE_SEQUENCES, buildPitchTable} from '../../utils/pitch-table';
import {buildVolumeStaircase} from '../../utils/staircase';
import {isVoiceInstrument} from '../../utils/note-speech';

// The most frames a run holds (the 7 low bits of its first byte; 127 would make the marker's 255 with bit 7).
export const MAX_RUN_FRAMES = 126;
// The 2600 counts a sound's frames in a byte.
const MAX_SOUND_FRAMES = 255;
const MARKER = 255;

const clamp = (value, low, high) => Math.max(low, Math.min(high, Math.round(Number(value) || 0)));

// Frames as runs, {frames, audc, audf, audv, start}, the frames of a run at most MAX_RUN_FRAMES. start: the first run starts a note.
export const framesToRuns = (frames, {start = false} = {}) => {
  const runs = [];
  frames.forEach((frame, i) => {
    const last = runs[runs.length - 1];
    if (last && last.frames < MAX_RUN_FRAMES && last.audc === frame.audc && last.audf === frame.audf && last.audv === frame.audv) {
      last.frames += 1;
    } else {
      runs.push({audc: frame.audc, audf: frame.audf, audv: frame.audv, frames: 1, start: start && i === 0});
    }
  });
  return runs;
};

// A run's 3 bytes.
export const runBytes = ({frames, audc, audf, audv, start}) => [frames | (start ? 128 : 0), clamp(audf, 0, 31),
  (clamp(audc, 0, 15) << 4) | clamp(audv, 0, 15)];

// The registers of each frame of a Sound tab card, as the 2600's player plays it (see soundfx_play in generators/bbasic/soundfx.js): its
// sound type, the frequency of its pitch table when its pitch changes, the volume of its envelope or staircase. After an envelope's or a
// staircase's last frame the volume stays at its last value, as the 2600's does. A card of no frames gives its first frame alone (the
// 2600 plays a sound of duration 0 until something else is played on the channel).
export const soundEffectFrames = (soundEffect) => {
  const duration = clamp(soundEffect.duration, 0, MAX_SOUND_FRAMES);
  const audc = clamp(soundEffect.audc, 0, 15);
  const audf = clamp(soundEffect.audf, 0, 31);
  const audv = clamp(soundEffect.audv, 0, 15);
  const length = Math.max(1, duration);
  const pitch = buildPitchTable({...soundEffect, duration: length});
  const staircase = buildVolumeStaircase({...soundEffect, duration: length});
  let volumes = null;
  if (staircase) {
    volumes = staircase;
  } else if (soundEffect.envelope) {
    const curve = buildEnvelopeCurve({
      attack: soundEffect.envelopeAttack, decay: soundEffect.envelopeDecay, decayEndPercent: soundEffect.envelopeDecayEnd,
      attackEndPercent: soundEffect.envelopeAttackEnd, sustainLength: soundEffect.envelopeSustainLength,
      releaseStartPercent: soundEffect.envelopeReleaseStart, release: soundEffect.envelopeRelease, peakVolume: audv, totalFrames: length,
    });
    // (The 2600's envelope table is as long as its stages; the volume stays where the last of them left it.)
    const stages = ['envelopeAttack', 'envelopeDecay', 'envelopeSustainLength', 'envelopeRelease']
        .reduce((sum, key) => sum + clamp(soundEffect[key], 0, 255), 0);
    const end = Math.max(1, Math.min(length, stages));
    volumes = curve.map((v, i) => (i < end ? v : curve[end - 1]));
  }
  return Array.from({length}, (_, i) => ({
    audc,
    audf: pitch ? pitch[Math.min(i, pitch.length - 1)] : audf,
    audv: volumes ? volumes[Math.min(i, volumes.length - 1)] : audv,
  }));
};

// The registers of each frame of a music event (a note or a rest, see flattenPatternEvents' whole mode): its envelope over the whole
// note (Sustain held as long as the note lasts, as the Music tab plays it), its arpeggio flipping through its pitches.
const eventFrames = (event) => {
  const frames = Math.max(0, Math.round(Number(event.frames) || 0));
  const audv = clamp(event.audv, 0, 15);
  const volumes = event.envelope && audv ? buildEnvelopeCurve({
    attack: event.envelopeAttack, decay: event.envelopeDecay, decayEndPercent: event.envelopeDecayEnd, attackEndPercent: event.envelopeAttackEnd,
    sustainLength: event.envelopeSustainLength, releaseStartPercent: event.envelopeReleaseStart, release: event.envelopeRelease,
    peakVolume: audv, totalFrames: frames, loopSustain: true,
  }) : null;
  let pitch = null;
  if (event.arpeggioSpeed > 0 && audv) {
    // (The flips repeat after the range's phases: a table of one round of them.)
    const sequence = ARPEGGIO_PHASE_SEQUENCES[event.arpeggioRange] || ARPEGGIO_PHASE_SEQUENCES[0];
    const period = sequence.length * event.arpeggioSpeed;
    const table = buildPitchTable({arpeggio: true, arpeggioRange: event.arpeggioRange, arpeggioInterval: event.arpeggioInterval,
      audf: event.audf, duration: period}, {arpeggioFrames: event.arpeggioSpeed});
    pitch = (i) => table[i % period];
  }
  return Array.from({length: frames}, (_, i) => ({audc: clamp(event.audc, 0, 15), audf: pitch ? pitch(i) : clamp(event.audf, 0, 31),
    audv: volumes ? volumes[i] : audv}));
};

const isRest = (event) => !(Number(event.audv) > 0) && !(Number(event.notePlayedIndex) > 0);

const chunk = (values) => {
  const rows = [];
  for (let i = 0; i < values.length; i += 16) rows.push(values.slice(i, i + 16));
  return rows;
};

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name) => B.valueToCode(block, name, B.ORDER_NONE);
  const config = () => (useConfigurationStorage() && useConfigurationStorage().value) || {};
  const muted = () => !!config().muteAllAudio;
  const channelOf = (block) => (Number(block.getFieldValue('CHANNEL')) === 1 ? 1 : 0);
  const asm = (lines) => ['asm', ...lines, 'end'].join('\n') + '\n';
  const v = (name) => B.devVar(name);
  const SFX_BLOCKS = ['soundfx_play', 'simple_sound_set', 'soundfx_stop', 'soundfx_max_volume'];

  // A stream by the key of what it plays (the same sound played by several blocks is one stream): its label. bytes() makes its bytes.
  B.soundStream = function(key, bytes) {
    if (!this.sound.streams.has(key)) this.sound.streams.set(key, {label: `_snd${this.sound.streams.size}`, bytes: bytes()});
    return this.sound.streams.get(key).label;
  };
  const runsStream = (key, frames) => B.soundStream(key, () => [...framesToRuns(frames()).flatMap(runBytes), 0]);

  // ---------------------------------------------------------------- Sound effects
  // The lines that start a stream on a channel: where it is (and, when it loops, where it starts again), then its first run.
  const startLines = (channel, label, loops) => [`ldx #${channel}`, `lda #<${label}`, 'sta _sndplo,x', `lda #>${label}`, 'sta _sndphi,x',
    ...(loops ? [`lda #<${label}`, 'sta _sndllo,x', `lda #>${label}`, 'sta _sndlhi,x'] : (B.sound.loops ? ['lda #0', 'sta _sndlhi,x'] : [])),
    'jsr _sndrun'];

  forBlock['soundfx_play'] = function(block) {
    if (muted()) return 'rem Sound muted\n';
    const soundEffect = findSoundEffectById(block.getFieldValue('SOUNDFX'));
    if (!soundEffect) return 'rem Sound effect not found\n';
    // (A card of the AtariVox kind is said by the AtariVox, not played by the console.)
    if (soundEffect.isAtariVox) return B.avoxSoundLines ? B.avoxSoundLines(soundEffect) : '';
    const label = runsStream(`card${soundEffect.id}`, () => soundEffectFrames(soundEffect));
    // (A duration of 0 keeps the sound on, see simple_sound_set.)
    const held = !clamp(soundEffect.duration, 0, MAX_SOUND_FRAMES);
    const lines = startLines(channelOf(block), label, !held && block.getFieldValue('LOOP') === 'TRUE');
    if (held) lines.push('lda #0', 'sta _sndc,x');
    return asm(lines);
  };

  // Play sound: a sound type, frequency and volume for a number of frames (0: until something else is played on the channel).
  forBlock['simple_sound_set'] = function(block) {
    if (muted()) return 'rem Sound muted\n';
    const frame = {audc: clamp(block.getFieldValue('AUDC'), 0, 15), audf: clamp(block.getFieldValue('AUDF'), 0, 31),
      audv: clamp(block.getFieldValue('AUDV'), 0, 15)};
    const duration = clamp(block.getFieldValue('DURATION'), 0, MAX_SOUND_FRAMES);
    const label = runsStream(`set${frame.audc},${frame.audf},${frame.audv},${duration}`,
        () => Array.from({length: Math.max(1, duration)}, () => frame));
    // (A duration of 0 keeps the sound on: its one frame is written and the channel is left with no run counting down.)
    const lines = startLines(channelOf(block), label, duration > 0 && block.getFieldValue('LOOP') === 'TRUE');
    if (!duration) lines.push('lda #0', 'sta _sndc,x');
    return asm(lines);
  };

  forBlock['soundfx_stop'] = function(block) {
    if (muted()) return 'rem Sound muted\n';
    return asm([`ldx #${channelOf(block)}`, 'lda #0', 'sta _sndc,x', 'sta AUDV0,x', ...(B.sound.loops ? ['sta _sndlhi,x'] : [])]);
  };

  forBlock['soundfx_max_volume'] = function(block) {
    if (muted()) return 'rem Sound muted\n';
    const max = v('_sndmax');
    return `${max} = ${value(block, 'VALUE') || '15'}\nif ${max} > 15 then ${max} = 15\n`;
  };

  // ---------------------------------------------------------------- Music
  // The songs the blocks play (by name; every song when one is played or asked about by ID), each with its channels' lists and the
  // places of its clips' events. Null when there are none.
  B.musicData = function() {
    if (this.musicMade !== undefined) return this.musicMade;
    this.musicMade = null;
    if (muted()) return null;
    const blocks = this.enabledBlocks;
    const byId = blocks.some((block) => ['music_play_song', 'music_song_playing'].includes(block.type) && isIdMode(block));
    const named = new Set(blocks.filter((block) => block.type === 'music_play_song' && !isIdMode(block))
        .map((block) => `${block.getFieldValue('SONG')}`));
    const refs = byId ? processSongsStorageDefaults(useSongsStorage()).songs.map(({id}) => `${id}`) : [...named];
    const found = refs.map((id) => ({id, song: findSongById(id)})).filter(({song}) => song && songClips(song).length);
    if (!found.length) return null;
    // (The 2600's DPC+ chip does not play here: the songs' channels are the TIA's.)
    setMusicDpcPlusPlan(null);
    const cards = processSoundEffectsStorageDefaults(useSoundEffectsStorage()).soundEffects;
    const watch = resolveNotePlayedInstruments(this.workspace);
    // The instruments a When a note is played block watches (their notes set a bit), and the AtariVox ones (their notes are phrases, see
    // b7800/speech.js), by their watch index.
    const watchedIds = new Set(blocks.filter((block) => block.type === 'music_note_played')
        .map((block) => `${block.getFieldValue(isIdMode(block) ? 'INSTRUMENT_ID' : 'INSTRUMENT')}`));
    const avox = {bits: new Set(), cards: new Map()};
    watch.forEach((index, id) => {
      const card = cards.find((candidate) => `${candidate.id}` === id);
      if (card && card.isAtariVox) avox.cards.set(index, card);
      if (watchedIds.has(id) || !(card && card.isAtariVox)) avox.bits.add(index);
    });
    const cfg = config();
    const songs = found.map(({id, song}) => {
      const channels = [...musicChannelsUsedBySong(song)].map(Number).filter((channel) => channel === 0 || channel === 1).sort();
      const allClips = songClips(song);
      const clips = songPlayedClips(song, allClips);
      const placed = Array.isArray(song.clips) && song.clips.length > 0;
      const unitFrames = {};
      const unitNotes = {};
      const unitEvents = {};
      // The notes of each voice instrument (by its watch index), their words and frames: the AtariVox's phrases (see prepareSpeech).
      const voiceNotes = {};
      songUnits(song).forEach(({key, pattern, lane}) => {
        const perChannel = flattenPatternEvents(song, pattern, channels, cards, cfg, watch, null, lane, true);
        unitEvents[key] = perChannel;
        unitFrames[key] = 0;
        unitNotes[key] = {};
        Object.entries(perChannel).forEach(([channel, events]) => {
          unitFrames[key] = Math.max(unitFrames[key], events.reduce((sum, event) => sum + event.frames, 0));
          unitNotes[key][channel] = events.some((event) => !isRest(event));
          events.filter((event) => event.speech !== null && event.speech !== undefined && Number(event.notePlayedIndex) > 0).forEach((event) => {
            (voiceNotes[event.instrumentNp] || (voiceNotes[event.instrumentNp] = [])).push({key: event.speech, frames: event.speechFrames || 0});
          });
        });
      });
      const {timeline, hasNotes, entries} = songChannelLists(song, id, clips, placed, channels, unitFrames, unitNotes);
      // Where each clip's events are told (as resolveProjectMusic's clipPlaces): the song's lowest channel's list when the clip is on it,
      // otherwise the first channel where it has notes, or the first where it is at all.
      const clipPlaces = allClips.map(() => null);
      timeline.forEach(({clip, index}) => {
        const placeOn = (channel) => {
          const seqIndex = (entries[channel] || []).findIndex((entry) => entry.clipIndex === index);
          return seqIndex === -1 ? null : {channel, seqIndex};
        };
        clipPlaces[clip.sourceIndex] = placeOn(channels[0]) || channels.map((channel) => (hasNotes(timeline[index], channel) ?
          placeOn(channel) : null)).find(Boolean) || channels.map(placeOn).find(Boolean) || null;
      });
      const lists = {};
      channels.forEach((channel) => {
        lists[channel] = (entries[channel] || []).flatMap((entry, seqIndex) => {
          const label = entry.rest !== undefined ? this.restStream(entry.rest) : this.patternStream(`${id}|${channel}|${entry.key}`,
              (unitEvents[entry.key] || {})[channel] || [], avox);
          const clip = entry.clipIndex !== undefined ? clips[entry.clipIndex] : null;
          const chip = clip && clipPlaces[clip.sourceIndex] && clipPlaces[clip.sourceIndex].channel === channel &&
            clipPlaces[clip.sourceIndex].seqIndex === seqIndex ? clip.sourceIndex + 1 : 0;
          const count = Math.max(1, entry.count || 1);
          return Array.from({length: count}, (_, k) => ({label, tag: chip ? Math.min(127, chip) | (k === count - 1 ? 128 : 0) : 0}));
        });
      });
      return {id: Number(id), channels, lists, clipPlaces, voiceNotes};
    // (A song that lasts no time plays nothing.)
    }).filter((entry) => entry.channels.some((channel) => entry.lists[channel].length)).map((entry, index) => ({...entry, index}));
    if (!songs.length) return null;
    this.musicMade = {songs, watch, ids: byId, bits: avox.bits};
    return this.musicMade;
  };

  // A rest of a number of frames: a stream of silent runs.
  B.restStream = function(frames) {
    return runsStream(`rest${frames}`, () => Array.from({length: frames}, () => ({audc: 0, audf: 0, audv: 0})));
  };
  // A pattern's events on a channel: their runs, with markers before the first run of a note: "note played" (255, which of the two watch
  // bytes, the instrument's bit) for an instrument a block watches; for an AtariVox instrument its phrase (255, 2, the phrase number + 1),
  // and a voice instrument's frames (255, 3, the frames), which are worked out when the program is made (speechMarkers below).
  B.patternStream = function(key, events, avox) {
    return this.soundStream(key, () => [...events.flatMap((event) => {
      const runs = framesToRuns(eventFrames(event), {start: !!event.noteStart && !isRest(event)}).flatMap(runBytes);
      const index = Number(event.notePlayedIndex) || 0;
      if (!index) return runs;
      const card = avox.cards.get(index);
      const marks = [];
      if (card && !isVoiceInstrument(card)) marks.push({speech: `avox:${card.id}`});
      if (card && isVoiceInstrument(card) && event.speech) marks.push({speech: `vnote:${event.speech}`, frames: event.speechFrames || 0});
      if (avox.bits.has(index)) marks.push(MARKER, (index - 1) >> 3, 1 << ((index - 1) & 7));
      return [...marks, ...runs];
    }), 0]);
  };
  // A phrase marker's bytes (none when the AtariVox does not say it). (A note longer than a byte of frames is not stopped, as on the 2600.)
  const speechMarkers = ({speech, frames}) => {
    const phrase = B.speechPhrase ? B.speechPhrase(speech) : 0;
    if (!phrase) return [];
    return [MARKER, 2, phrase, ...(B.speech.stop && frames > 0 && frames <= 255 ? [MARKER, 3, frames] : [])];
  };

  const songOf = (block) => {
    const music = B.musicData();
    return music && music.songs.find((song) => `${song.id}` === `${block.getFieldValue('SONG')}`);
  };

  forBlock['music_play_song'] = function(block) {
    const music = B.musicData();
    if (!music) return 'rem Song not found\n';
    const loop = `lda #${block.getFieldValue('LOOP') === 'TRUE' ? 1 : 0}`;
    if (isIdMode(block)) {
      return `${v('_mupid')} = ${value(block, 'SONG_ID') || '0'}\n` + asm([loop, `sta ${v('_muloop')}`, 'jsr _muplayid']);
    }
    const song = songOf(block) || music.songs[0];
    return asm([loop, `sta ${v('_muloop')}`, `jsr _muplay${song.index}`]);
  };
  forBlock['music_stop_song'] = function() {
    if (!B.musicData()) return 'rem Song not found\n';
    return asm(['jsr _mustop']);
  };
  forBlock['music_pause_song'] = function() {
    if (!B.musicData()) return 'rem Song not found\n';
    return `${v('_mupause')} = 1\n`;
  };
  forBlock['music_unpause_song'] = function() {
    if (!B.musicData()) return 'rem Song not found\n';
    return `${v('_mupause')} = 0\n`;
  };

  forBlock['music_song_playing'] = function(block) {
    const music = B.musicData();
    if (!music) return ['0', B.ORDER_ATOMIC];
    if (isIdMode(block)) {
      // (The song's ID, kept when it is the one playing: 0 is no song.)
      const result = B.preambleResult();
      return [[`${result} = ${value(block, 'SONG_ID') || '0'}`, `if ${result} <> ${v('_musong')} then ${result} = 0`, result].join('\n'),
        B.ORDER_ATOMIC];
    }
    const song = songOf(block);
    return song ? [`${v('_musong')} = ${song.id}`, B.ORDER_RELATIONAL] : ['0', B.ORDER_ATOMIC];
  };

  // A watch block: its statements when the test lines let it through (they jump to the end label otherwise), the event taken.
  const watchBlock = (block, test, take) => {
    const end = B.newLabel('muwatch');
    const lines = [...test(`${end}_end`), ...take, B.statementToCode(block, 'DO'), `@${end}_end`];
    return lines.join('\n') + '\n';
  };
  const songStopped = (block, songTest) => {
    if (!B.musicData()) return '';
    const just = v('_mujust');
    return watchBlock(block, (end) => [`if ${just} = 0 then goto ${end}`, ...songTest(just, end)], [`${just} = 0`]);
  };
  forBlock['music_song_stopped'] = (block) => songStopped(block, () => []);
  forBlock['music_song_stopped_by_id'] = function(block) {
    if (isIdMode(block)) {
      if (!B.musicData()) return '';
      const id = B.preambleResult();
      return songStopped(block, (just, end) => [`${id} = ${value(block, 'SONG_ID') || '0'}`, `if ${just} <> ${id} then goto ${end}`]);
    }
    const song = songOf(block);
    return song ? songStopped(block, (just, end) => [`if ${just} <> ${song.id} then goto ${end}`]) : '';
  };

  // The clips ("sequence chips"): finished (any, a song's by its ID, the playing song's) and playing.
  B.chipsUsed = function() {
    return this.enabledBlocks.some((block) => block.type.startsWith('music_sequence_chip_'));
  };
  const chipFinished = (block, test) => {
    if (!B.musicData()) return '';
    const fin = v('_mufin');
    return watchBlock(block, (end) => [`if ${fin} = 0 then goto ${end}`, ...test(fin, end)], [`${fin} = 0`]);
  };
  forBlock['music_sequence_chip_finished'] = (block) => chipFinished(block, () => []);
  forBlock['music_sequence_chip_finished_by_id'] = function(block) {
    const song = songOf(block);
    const chip = Number(block.getFieldValue('CHIP_ID'));
    if (!song || !song.clipPlaces[chip - 1]) return '';
    return chipFinished(block, (fin, end) => [`if ${fin} <> ${chip} then goto ${end}`, `if ${v('_mufins')} <> ${song.id} then goto ${end}`]);
  };
  forBlock['music_sequence_chip_finished_current_song'] = function(block) {
    const chip = Number(block.getFieldValue('CHIP_ID'));
    return chipFinished(block, (fin, end) => [`if ${fin} <> ${chip} then goto ${end}`]);
  };
  // Playing: the song playing is the clip's, and the entry its channel plays is the clip's.
  const chipPlaying = (songs, chip) => {
    const places = songs.map((song) => ({song, place: song.clipPlaces[chip - 1]})).filter(({place}) => place);
    if (!places.length) return ['0', B.ORDER_ATOMIC];
    const result = B.preambleResult();
    const lines = [`${result} = 0`, ...places.flatMap(({song, place}) => {
      const skip = B.newLabel('chip');
      return [`if ${v('_musong')} <> ${song.id} then goto ${skip}`, 'asm', `lda _mutag+${place.channel}`, 'and #$7F', `sta ${result}`, 'end',
        `@${skip}`];
    })];
    return [[...lines, `${result} = ${chip}`].join('\n'), B.ORDER_RELATIONAL];
  };
  forBlock['music_sequence_chip_playing_by_id'] = function(block) {
    const song = songOf(block);
    return song ? chipPlaying([song], Number(block.getFieldValue('CHIP_ID'))) : ['0', B.ORDER_ATOMIC];
  };
  forBlock['music_sequence_chip_playing_current_song'] = function(block) {
    const music = B.musicData();
    return music ? chipPlaying(music.songs, Number(block.getFieldValue('CHIP_ID'))) : ['0', B.ORDER_ATOMIC];
  };

  // When a note is played by an instrument: its bit, set by the marker before the note.
  forBlock['music_note_played'] = function(block) {
    const music = B.musicData();
    const index = music && music.watch.get(`${block.getFieldValue(isIdMode(block) ? 'INSTRUMENT_ID' : 'INSTRUMENT')}`);
    if (!index) return '';
    const bit = `${v(`_munote${(index - 1) >> 3}`)}{${(index - 1) & 7}}`;
    return watchBlock(block, (end) => [`if !${bit} then goto ${end}`], [`${bit} = 0`]);
  };

  // ---------------------------------------------------------------- The program's part
  // Before the blocks are made: whether a sound loops anywhere (then every start sets the channel's loop place, see startLines).
  B.soundScan = function() {
    const blocks = muted() ? [] : this.enabledBlocks;
    this.musicMade = undefined;
    this.sound = {streams: new Map(), sfx: blocks.some((block) => SFX_BLOCKS.includes(block.type)),
      maxUsed: blocks.some((block) => block.type === 'soundfx_max_volume'),
      loops: blocks.some((block) => ['soundfx_play', 'simple_sound_set'].includes(block.type) && block.getFieldValue('LOOP') === 'TRUE')};
  };

  // The lines of commongamelogic that play the sound: the music's runs, then the sound effects', each channel's counted down and the next
  // one started when it is over.
  B.soundFrameLines = function() {
    const lines = [];
    if (this.musicData()) lines.push('asm', 'jsr _muframe', 'end');
    if (this.sound.sfx) {
      lines.push('asm', 'ldx #1', '@_sndframe1', 'lda _sndc,x', 'beq _sndframe2', 'dec _sndc,x', 'bne _sndframe2', 'jsr _sndrun',
          '@_sndframe2', 'dex', 'bpl _sndframe1', 'end');
    }
    return lines;
  };

  // {subroutines, asmTables, setup}; null when nothing plays a sound.
  B.soundProgram = function() {
    const music = this.musicData();
    const sfx = this.sound.sfx;
    if (!music && !sfx) return null;
    const loops = this.sound.loops;
    const max = this.sound.maxUsed ? v('_sndmax') : null;
    // (The channels' bytes side by side, read with X: in the RAM from $2200.)
    const arrays = (names) => names.forEach((name) => this.devVar(name, 2));
    // The volume in A written to channel X's AUDV, kept under the limit.
    const writeVolume = (label) => [...(max ? [`cmp ${max}`, `bcc ${label}`, `lda ${max}`, `@${label}`] : []), 'sta AUDV0,x'];
    const subroutines = [];
    if (sfx) {
      arrays(['_sndplo', '_sndphi', '_sndc', ...(loops ? ['_sndllo', '_sndlhi'] : [])]);
      subroutines.push(
          // (The labels inside the asm block: they are called from assembly, which knows the labels of the program by other names.)
          'asm', '@_sndrun',
          // Channel X's next run: its registers written, its frames counted from the next frame on.
          'lda _sndplo,x', 'sta temp1', 'lda _sndphi,x', 'sta temp2', 'ldy #0', 'lda (temp1),y', 'bne _sndrun1',
          ...(loops ? ['lda _sndlhi,x', 'beq _sndrun3', 'sta temp2', 'lda _sndllo,x', 'sta temp1', 'lda (temp1),y'] : ['beq _sndrun3']),
          '@_sndrun1', 'and #$7F', 'sta _sndc,x', 'iny', 'lda (temp1),y', 'sta AUDF0,x', 'iny', 'lda (temp1),y', 'lsr', 'lsr', 'lsr', 'lsr',
          'sta AUDC0,x', 'lda (temp1),y', 'and #$0F', ...writeVolume('_sndrun2'),
          'lda temp1', 'clc', 'adc #3', 'sta _sndplo,x', 'lda temp2', 'adc #0', 'sta _sndphi,x', 'rts',
          // The end of a sound that does not loop: the channel is silent.
          '@_sndrun3', 'lda #0', 'sta _sndc,x', 'sta AUDV0,x', 'rts',
          'end');
    }
    if (music) {
      const chips = this.chipsUsed();
      const watched = music.bits.size > 0;
      // (The AtariVox's markers: a phrase, and the frames of a voice instrument's note.)
      const phrases = !!(this.speech && this.speech.musicPhrases);
      const timers = phrases && !!this.speech.stop;
      arrays(['_muplo', '_muphi', '_muc', '_mullo', '_mulhi', '_mustlo', '_musthi', '_muq', ...(chips ? ['_mutag'] : [])]);
      const [song, loop, pause, just] = [v('_musong'), v('_muloop'), v('_mupause'), v('_mujust')];
      const [fin, fins] = chips ? [v('_mufin'), v('_mufins')] : [];
      const [note0, note1] = watched ? [v('_munote0'), v('_munote1')] : [];
      // (Silences channel X unless a sound effect plays on it.)
      const silence = (label) => [...(sfx ? ['lda _sndc,x', `bne ${label}`] : []), 'lda #0', 'sta AUDV0,x', ...(sfx ? [`@${label}`] : [])];
      subroutines.push(
          'asm',
          // Each frame: nothing while no song plays or it is paused; each channel's run counted down, the next one read when it is over;
          // the song over when no channel plays any more.
          '@_muframe', `lda ${song}`, 'beq _muframe3', `lda ${pause}`, 'bne _muframe3', 'ldx #1',
          '@_muframe1', 'lda _muc,x', 'beq _muframe2', 'dec _muc,x', 'bne _muframe2', 'jsr _munext',
          '@_muframe2', 'dex', 'bpl _muframe1', 'lda _muc', 'ora _muc+1', 'bne _muframe3', `lda ${song}`, `sta ${just}`, 'lda #0', `sta ${song}`,
          '@_muframe3', 'rts',
          // Channel X's next run (a marker before it sets its instrument's bit; at the end of a stream the list's next entry).
          '@_munext', 'lda _muplo,x', 'sta temp1', 'lda _muphi,x', 'sta temp2',
          '@_munext0', 'ldy #0', 'lda (temp1),y', 'bne _munext1', 'jsr _mulist', 'bcc _munext0',
          // (The list is over and the song does not loop: the channel plays no more.)
          'lda #0', 'sta _muc,x', ...silence('_munext5'), 'rts',
          // (A marker: its kind in A, its value in temp3.)
          '@_munext1', `cmp #${MARKER}`, 'bne _munext2',
          ...(watched || phrases ? ['ldy #2', 'lda (temp1),y', 'sta temp3', 'dey', 'lda (temp1),y'] : []),
          ...(watched ? ['bne _munext6', 'lda temp3', `ora ${note0}`, `sta ${note0}`, 'jmp _munext7', '@_munext6',
            ...(phrases ? ['cmp #1', 'bne _munext10'] : []), 'lda temp3', `ora ${note1}`, `sta ${note1}`,
            ...(phrases ? ['jmp _munext7', '@_munext10'] : [])] : []),
          ...(phrases ? [...(timers ? ['cmp #2', 'bne _munext11'] : []), 'lda temp3', 'sta _avoxvp,x',
            ...(timers ? ['jmp _munext7', '@_munext11', 'lda temp3', 'sta _avoxvt,x'] : [])] : []),
          ...(watched || phrases ? ['@_munext7'] : []),
          'lda temp1', 'clc', 'adc #3', 'sta temp1', 'bcc _munext0', 'inc temp2', 'jmp _munext0',
          // A run: written unless a sound effect plays on the channel (or had it, until the next note).
          '@_munext2', 'sta temp3', 'and #$7F', 'sta _muc,x',
          ...(sfx ? ['lda _sndc,x', 'beq _munext8', 'lda #1', 'sta _muq,x', 'jmp _munext4', '@_munext8'] : []),
          'lda _muq,x', 'beq _munext3', 'lda temp3', 'bpl _munext4', 'lda #0', 'sta _muq,x',
          '@_munext3', 'iny', 'lda (temp1),y', 'sta AUDF0,x', 'iny', 'lda (temp1),y', 'lsr', 'lsr', 'lsr', 'lsr', 'sta AUDC0,x', 'lda (temp1),y',
          'and #$0F', ...writeVolume('_munext9'),
          '@_munext4', 'lda temp1', 'clc', 'adc #3', 'sta _muplo,x', 'lda temp2', 'adc #0', 'sta _muphi,x', 'rts',
          // Channel X's list's next entry (its stream in temp1 and temp2, carry clear), or carry set when the list is over and the song
          // does not loop (back to the start when it does). The entry that ends tells its clip has finished.
          '@_mulist',
          ...(chips ? ['lda _mutag,x', 'bpl _mulist0', 'and #$7F', `sta ${fin}`, `lda ${song}`, `sta ${fins}`, '@_mulist0'] : []),
          'lda _mullo,x', 'sta temp1', 'lda _mulhi,x', 'sta temp2', 'ldy #1', 'lda (temp1),y', 'bne _mulist1', `lda ${loop}`, 'beq _mulist2',
          'lda _mustlo,x', 'sta temp1', 'lda _musthi,x', 'sta temp2',
          '@_mulist1', ...(chips ? ['ldy #2', 'lda (temp1),y', 'sta _mutag,x'] : []),
          'ldy #1', 'lda (temp1),y', 'pha', 'dey', 'lda (temp1),y', 'pha', 'lda temp1', 'clc', 'adc #3', 'sta _mullo,x', 'lda temp2', 'adc #0',
          'sta _mulhi,x', 'pla', 'sta temp1', 'pla', 'sta temp2', 'clc', 'rts',
          '@_mulist2', ...(chips ? ['lda #0', 'sta _mutag,x'] : []), 'sec', 'rts',
          // Channel X starts its list (_mustlo and _musthi): from an empty stream, so its first entry is read at once.
          '@_mubegin', 'lda _mustlo,x', 'sta _mullo,x', 'lda _musthi,x', 'sta _mulhi,x', 'lda #0', 'sta _muq,x',
          ...(chips ? ['sta _mutag,x'] : []), 'lda #<_muzero', 'sta _muplo,x', 'lda #>_muzero', 'sta _muphi,x', 'jmp _munext',
          // Stop music: every channel silent (but for a sound effect), no song.
          '@_mustop', 'lda #0', `sta ${song}`, `sta ${pause}`, 'ldx #1', '@_mustop1', 'lda #0', 'sta _muc,x', ...silence('_mustop2'), 'dex',
          'bpl _mustop1', 'rts',
          // Each song: its ID, then each channel's list started (a channel it does not play is silenced).
          ...music.songs.flatMap((entry) => [`@_muplay${entry.index}`, 'jsr _mustop', `lda #${entry.id}`, `sta ${song}`, 'lda #0', `sta ${just}`,
            ...entry.channels.flatMap((channel) => [`ldx #${channel}`, `lda #<_mul${entry.index}c${channel}`, 'sta _mustlo,x',
              `lda #>_mul${entry.index}c${channel}`, 'sta _musthi,x', 'jsr _mubegin']), 'rts']),
          // By ID: the song whose ID is _mupid (none for another number).
          ...(music.ids ? ['@_muplayid', `lda ${v('_mupid')}`, ...music.songs.flatMap((entry) => [`cmp #${entry.id}`, `bne _muplayid${entry.index}`,
            `jmp _muplay${entry.index}`, `@_muplayid${entry.index}`]), 'rts'] : []),
          'end');
    }
    const tables = [...this.sound.streams.values()].flatMap(({label, bytes}) => [`@${label}`,
      ...chunk(bytes.flatMap((byte) => (typeof byte === 'object' ? speechMarkers(byte) : [byte]))).map((row) => `.byte ${row.join(',')}`)]);
    if (music) {
      tables.push('@_muzero', '.byte 0');
      music.songs.forEach((entry) => entry.channels.forEach((channel) => {
        tables.push(`@_mul${entry.index}c${channel}`, ...entry.lists[channel].map(({label, tag}) => `.byte <${label},>${label},${tag}`),
            '.byte 0,0');
      }));
    }
    const setup = [...(max ? [`${max} = 15`] : []), 'AUDV0 = 0', 'AUDV1 = 0'];
    return {subroutines: subroutines.join('\n'), asmTables: ['asm', ...tables, 'end'].join('\n'), setup};
  };
};
