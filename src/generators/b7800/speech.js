'use strict';

// The AtariVox of an Atari 7800 project (generators/b7800.js): its speech and its memory, as on the 2600 (generators/bbasic/speech.js and
// avox-memory.js), on the right controller port.
//
// Speech: the phrases are the 2600's (prepareSpeech: one table of runs of SpeakJet bytes, each ending with 255, the first byte a 255 of no
// phrase), and so is the queue of two (_avoxQ1 the phrase to say next, its number + 1, _avoxQ2 the one after). The bytes are sent by
// 7800basic's driver (set avoxvoice on): once a frame, off the visible screen (MARIA's DMA would break the bits' timing on it), it sends the
// byte speech_addr points at and moves on, until it points at a 255. Each frame _avoxframe (commongamelogic) gives the driver the queue's
// next phrase when it has sent the last one; _avoxcut stops a phrase being sent (speech_addr at the table's first byte), for a phrase said at
// once. voxlock keeps the driver off while speech_addr is changed (its two bytes are written one at a time) and while the memory is used.
//
// The AtariVox instruments of the music (generators/b7800/sound.js): a note of one is a marker in its stream (255, 2, its phrase number + 1),
// which the music puts in _avoxvp for its channel; a note of a voice instrument has a second (255, 3, its frames), which counts down in
// _avoxvt and says the chip's RESET when it runs out, as the 2600 stops the voice when the note ends. _avoxframe says the phrase at once
// (after the RESET when that is the next to say).
//
// Memory: the 2600's subroutine (memoryLines), in the 7800's version: the port is left with every line an input, as the speech driver
// leaves it. A block gosubs _avoxmem with the job in temp3, as on the 2600.
import {useConfigurationStorage} from '../../hooks/project';
import {isIdMode} from '../../blocks/name-or-id';
import {SPEAKJET_END} from '../../utils/speakjet';
import {prepareSpeech, speechKey} from '../bbasic/speech';
import {memoryLines} from '../bbasic/avox-memory';

const chunk = (values, size) => {
  const rows = [];
  for (let i = 0; i < values.length; i += size) rows.push(values.slice(i, i + size));
  return rows;
};

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name, fallback = '0') => B.valueToCode(block, name, B.ORDER_NONE) || fallback;
  const v = (name) => B.devVar(name);
  const asm = (lines) => ['asm', ...lines, 'end'];
  const queue = () => [v('_avoxQ1'), v('_avoxQ2')];

  // Before the blocks are made (after soundScan, as it reads the music): the phrases, and what the memory blocks use.
  B.speechScan = function() {
    const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
    const music = this.musicData();
    // (prepareSpeech is the 2600's: what it reads and gives is kept on this object.)
    const shared = {notePlayedInstruments: music ? music.watch : new Map(),
      projectMusic: music ? {songs: music.songs.map((song) => ({voiceNotes: song.voiceNotes}))} : null};
    prepareSpeech({BBasic: shared}, this.workspace);
    // ("Mute in-game audio" silences the AtariVox too; the memory is not a sound.)
    const used = !!shared.speechUsed && !config.muteAllAudio;
    this.speech = {
      used,
      shared,
      memory: !!shared.avoxMemoryUsed,
      highScores: !!shared.avoxHighScoresUsed,
      range: shared.avoxFileRange || {start: 65, end: 65},
      // The music's phrases: an AtariVox instrument's notes, and the RESET that ends a voice instrument's.
      musicPhrases: used && (shared.avoxInstruments || []).length > 0,
      stop: used ? shared.avoxStopPhrase || 0 : 0,
    };
  };

  // A phrase's number + 1 by its key in the table (0 when there is none).
  B.speechPhrase = function(key) {
    if (!this.speech || !this.speech.musicPhrases) return 0;
    const number = (this.speech.shared.speechNumbers || {})[key];
    return number === undefined ? 0 : number + 1;
  };

  // Says the phrase whose number + 1 is `what` (a number or a variable): at once (what is being sent stops and the queue is emptied), or
  // after the phrase being sent and the one waiting.
  const sayLines = (what, mode) => {
    const [q1, q2] = queue();
    if (mode === 'now') return [`${q1} = ${what}`, `${q2} = 0`, ...asm(['jsr _avoxcut'])];
    const second = B.newLabel('avoxq');
    const done = B.newLabel('avoxq');
    return [`if ${q1} <> 0 then goto ${second}`, `${q1} = ${what}`, `goto ${done}`, `@${second}`, `if ${q2} = 0 then ${q2} = ${what}`, `@${done}`];
  };
  const out = (lines) => lines.join('\n') + '\n';
  const phraseOf = (block) => {
    if (!B.speech.used) return undefined;
    return (B.speech.shared.speechNumbers || {})[speechKey(block)];
  };

  const say = (mode) => function(block) {
    const number = phraseOf(block);
    return number === undefined ? '' : out(sayLines(number + 1, mode || block.getFieldValue('MODE') || 'now'));
  };
  forBlock['speech_say'] = say();
  forBlock['speech_effect'] = say();
  // (A change of voice goes in the queue like a phrase, so it comes in its place between the phrases.)
  forBlock['speech_voice'] = say('after');

  // By ID (a message of the Text tab, or a voice): the phrases made for every ID, from the first one (an ID past the last says nothing).
  const byId = (block, base, max, mode) => {
    if (!B.speech.used) return '';
    const skip = B.newLabel('avoxid');
    const id = B.preambleResult();
    return out([`${id} = ${value(block, 'VALUE')}`, `if ${id} = 0 then goto ${skip}`, `if ${id} > ${max} then goto ${skip}`,
      ...(base ? [`${id} = ${id} + ${base}`] : []), ...sayLines(id, mode), `@${skip}`]);
  };
  forBlock['speech_say_text'] = function(block) {
    if (!isIdMode(block)) return say()(block);
    const {speechCardBase, speechCardMax} = B.speech.shared;
    return byId(block, speechCardBase || 0, speechCardMax || 0, block.getFieldValue('MODE') || 'now');
  };
  forBlock['speech_use_voice'] = function(block) {
    if (!isIdMode(block)) return say('after')(block);
    const {speechVoiceBase, speechVoiceMax} = B.speech.shared;
    return byId(block, speechVoiceBase || 0, speechVoiceMax || 0, 'after');
  };

  // A number from 0 to 255 as words: the hundreds (a phrase for 100 and one for 200), then the rest (0 to 99, not said after a hundred when
  // it is 0).
  forBlock['speech_say_number'] = function(block) {
    if (!B.speech.used) return '';
    const {speechNumbers, speechNumberBase} = B.speech.shared;
    const [q1, q2] = queue();
    const rest = B.preambleResult();
    const hundreds = B.preambleResult();
    const [under, has, more, done] = ['avoxn', 'avoxn', 'avoxn', 'avoxn'].map((kind) => B.newLabel(kind));
    const lines = [`${rest} = ${value(block, 'VALUE')}`, `${hundreds} = 0`,
      `if ${rest} < 100 then goto ${under}`, `${hundreds} = ${speechNumbers['number:100'] + 1}`, `${rest} = ${rest} - 100`,
      `if ${rest} < 100 then goto ${under}`, `${hundreds} = ${speechNumbers['number:200'] + 1}`, `${rest} = ${rest} - 100`, `@${under}`,
      `${rest} = ${rest} + ${speechNumberBase + 1}`, `if ${hundreds} = 0 then goto ${has}`, `if ${rest} = ${speechNumberBase + 1} then ${rest} = 0`,
      `@${has}`];
    if ((block.getFieldValue('MODE') || 'now') === 'now') {
      lines.push(`if ${hundreds} = 0 then goto ${more}`, `${q1} = ${hundreds}`, `${q2} = ${rest}`, `goto ${done}`, `@${more}`, `${q1} = ${rest}`,
          `${q2} = 0`, `@${done}`, ...asm(['jsr _avoxcut']));
    } else {
      [hundreds, rest].forEach((part) => {
        const skip = B.newLabel('avoxn');
        lines.push(`if ${part} = 0 then goto ${skip}`, ...sayLines(part, 'after'), `@${skip}`);
      });
    }
    return out(lines);
  };

  forBlock['speech_stop'] = function() {
    if (!B.speech.used) return '';
    const [q1, q2] = queue();
    return out([`${q1} = 0`, `${q2} = 0`, ...asm(['jsr _avoxcut'])]);
  };

  // Busy: a phrase is being sent (speech_addr is not at a 255) or one waits.
  forBlock['speech_busy'] = function() {
    if (!B.speech.used) return ['0', B.ORDER_ATOMIC];
    const result = B.preambleResult();
    const idle = B.newLabel('avoxbusy');
    return [[`${result} = ${queue()[0]}`, ...asm(['ldy #0', 'lda (speech_addr),y', `cmp #${SPEAKJET_END}`, `beq ${idle}`, 'lda #1', `sta ${result}`,
      `@${idle}`]), `${result} <> 0`].join('\n'), B.ORDER_RELATIONAL];
  };

  // A Play sound effect block of an AtariVox card: its effect at once.
  B.avoxSoundLines = function(soundEffect) {
    if (!this.speech.used) return '';
    const number = (this.speech.shared.speechNumbers || {})[`avox:${soundEffect.id}`];
    return number === undefined ? '' : out(sayLines(number + 1, 'now'));
  };

  // ---------------------------------------------------------------- Memory
  // The save file of a block in temp6: counted from the first of the range (Vox tab), and kept in it (the table of the high scores has the
  // last file when the range has more than one).
  const fileLines = (block) => {
    const code = value(block, 'FILE');
    const {range, highScores} = B.speech;
    const top = highScores && range.end > range.start ? range.end - 1 : range.end;
    const span = top - range.start;
    if (/^\d+$/.test(code.trim())) return [`temp6 = ${range.start + Math.min(span, Number(code))}`];
    return [`temp6 = ${code}`, `if temp6 > ${span} then temp6 = ${span}`, ...(range.start ? [`temp6 = temp6 + ${range.start}`] : [])];
  };
  // The slot of a block in temp4: after the table's 31 slots when the table shares the one save file.
  const slotLines = (code) => {
    const {range, highScores} = B.speech;
    if (!highScores || range.end > range.start) return [`temp4 = ${code}`];
    if (/^\d+$/.test(code.trim())) return [`temp4 = ${Math.min(224, Number(code)) + 31}`];
    return [`temp4 = ${code}`, 'if temp4 > 224 then temp4 = 224', 'temp4 = temp4 + 31'];
  };
  const memory = (lines) => (B.speech.memory ? out([...lines]) : '');
  const variable = (block) => B.variableName(block.getFieldValue('VAR'));

  forBlock['avox_memory_save'] = (block) => memory([`temp5 = ${value(block, 'VALUE')}`, ...slotLines(value(block, 'SLOT')), ...fileLines(block),
    'temp3 = 1', 'gosub _avoxmem']);
  // (A memory that does not answer leaves the variable as it was.)
  forBlock['avox_memory_load'] = function(block) {
    const skip = B.newLabel('avoxload');
    return memory([...slotLines(value(block, 'SLOT')), ...fileLines(block), 'temp3 = 2', 'gosub _avoxmem', `if temp6 = 0 then goto ${skip}`,
      `${variable(block)} = temp5`, `@${skip}`]);
  };
  forBlock['avox_memory_check'] = (block) => memory(['temp6 = 0', 'temp3 = 3', 'gosub _avoxmem', `${variable(block)} = temp6`]);
  forBlock['avox_highscore_add'] = (block) => memory(['temp6 = 0', 'temp3 = 4', 'gosub _avoxmem', `${variable(block)} = temp6`]);
  forBlock['avox_highscore_get'] = (block) => memory([`temp4 = ${value(block, 'PLACE', '1')}`, 'temp3 = 5', 'gosub _avoxmem']);
  forBlock['avox_highscore_clear'] = () => memory(['temp3 = 6', 'gosub _avoxmem']);

  // ---------------------------------------------------------------- The program's part
  // The line that sends the speech each frame (commongamelogic, after the music).
  B.speechFrameLines = function() {
    return this.speech.used ? asm(['jsr _avoxframe']) : [];
  };

  // {options, subroutines, asmTables}; null when the AtariVox has nothing to do.
  B.speechProgram = function() {
    const {used, memory: memoryUsed, highScores, range, musicPhrases, stop, shared} = this.speech;
    if (!used && !memoryUsed) return null;
    const subroutines = [];
    const tables = [];
    if (memoryUsed) {
      const hsVars = highScores ? ['_avoxHsA', '_avoxHsB', '_avoxHsC'].map((name) => v(name)) : null;
      // (Called with gosub: the code ends by falling out of the asm into the return.)
      subroutines.push('@_avoxmem', ...asm(memoryLines(hsVars, range.end, {console7800: true})), 'return');
    }
    if (used) {
      const [q1, q2] = queue();
      const table = shared.speechTable;
      const offsets = shared.speechOffsets;
      tables.push('@_avox_data', ...chunk(table, 16).map((row) => `.byte ${row.join(',')}`),
          '@_avox_slo', ...chunk(offsets.map((at) => `<(_avox_data+${at})`), 8).map((row) => `.byte ${row.join(',')}`),
          '@_avox_shi', ...chunk(offsets.map((at) => `>(_avox_data+${at})`), 8).map((row) => `.byte ${row.join(',')}`));
      const lines = [
        // Stops the phrase being sent: the driver is pointed at the table's first byte, a 255.
        '@_avoxcut', 'lda #1', 'sta voxlock', 'lda #<_avox_data', 'sta speech_addr', 'lda #>_avox_data', 'sta speech_addr+1', 'lda #0', 'sta voxlock',
        'rts',
        '@_avoxframe'];
      if (musicPhrases) {
        B.devVar('_avoxvp', 2);
        if (stop) B.devVar('_avoxvt', 2);
        lines.push('ldx #1', '@_avoxf1',
            // A voice instrument's note is over: the RESET of the chip next, at once.
            ...(stop ? ['lda _avoxvt,x', 'beq _avoxf2', 'dec _avoxvt,x', 'bne _avoxf2', `lda #${stop}`, `sta ${q1}`, 'lda #0', `sta ${q2}`,
              'jsr _avoxcut'] : []),
            // A note of an AtariVox instrument: its phrase at once (after the RESET when that is the next to say).
            '@_avoxf2', 'lda _avoxvp,x', 'beq _avoxf4', 'pha', 'lda #0', 'sta _avoxvp,x', 'pla',
            ...(stop ? [`ldy ${q1}`, `cpy #${stop}`, 'bne _avoxf3', `sta ${q2}`, 'jmp _avoxf4'] : []),
            '@_avoxf3', `sta ${q1}`, 'lda #0', `sta ${q2}`, 'jsr _avoxcut',
            '@_avoxf4', 'dex', 'bpl _avoxf1');
      }
      lines.push(
          // The driver has sent the phrase: the queue's next one, if there is one.
          'ldy #0', 'lda (speech_addr),y', `cmp #${SPEAKJET_END}`, 'bne _avoxf9', `ldx ${q1}`, 'beq _avoxf9',
          'lda #1', 'sta voxlock', 'lda _avox_slo-1,x', 'sta speech_addr', 'lda _avox_shi-1,x', 'sta speech_addr+1', 'lda #0', 'sta voxlock',
          `lda ${q2}`, `sta ${q1}`, 'lda #0', `sta ${q2}`,
          '@_avoxf9', 'rts');
      subroutines.push(...asm(lines));
    }
    return {options: used ? ['set avoxvoice on'] : [], subroutines: subroutines.join('\n'), asmTables: tables.length ? asm(tables).join('\n') : ''};
  };
};
