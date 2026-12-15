'use strict';

// The triggers of the scenes on the Atari 7800 (generators/b7800.js; utils/scene.js has the scenes, generators/bbasic/triggers.js the
// 2600's): the Scene tab's "Set scene" blocks become ordinary blocks when the project is built, and the triggers an event "Gameplay
// update" whose blocks are
//
//   trigger_clear   puts the "fired" bit of every trigger back to 0 (the bit is true for the one frame a "Trigger fired" block is)
//   trigger_check   one for each trigger: the boxes of the sprites that can set it off against its rectangle; when one is in it and none
//                   was the frame before, the trigger fired
//   scene_mark      at the end of the blocks of every scene: which scene is showing, and its triggers counted as having a sprite in them
//                   already (a sprite in a trigger when its scene is set up does not set it off before it has gone out of it)
//
// A trigger's rectangle is in the 7800's numbers, as a sprite's X and Y are: color clocks from the left of the screen and lines from its
// top. A sprite's box is the frame it is on (the one the collision blocks test, see b7800/sprites.js); a hidden sprite is in no trigger.
// The bits are flag bits (B.flagBit): a bit for each scene with triggers or offset areas (the scene showing), and for each trigger "a
// sprite was in it" and "it fired"; and the same two for each trigger and sprite a block asks about by itself ("by Player 2").
import {isIdMode} from '../../blocks/name-or-id';

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name, order) => B.valueToCode(block, name, order === undefined ? B.ORDER_NONE : order);
  const asmBit = (ref) => {
    const [, byte, index] = /^(.*)\{(\d)\}$/.exec(ref);
    return {byte, mask: 1 << Number(index)};
  };
  const setAsm = (ref) => [`lda ${asmBit(ref).byte}`, `ora #${asmBit(ref).mask}`, `sta ${asmBit(ref).byte}`];
  const clearAsm = (ref) => [`lda ${asmBit(ref).byte}`, `and #${255 - asmBit(ref).mask}`, `sta ${asmBit(ref).byte}`];

  // The trigger blocks of the project: the checks (in the order of their bits), the scenes they and the "while the scene is showing" blocks
  // are in, and the sprites the blocks ask about by themselves for each trigger.
  B.triggerScan = function() {
    const blocks = this.enabledBlocks;
    this.triggerChecks = blocks.filter((block) => block.type === 'trigger_check');
    this.triggerScenes = [];
    [...this.triggerChecks, ...blocks.filter((block) => block.type === 'scene_active_if')].forEach((block) => {
      const scene = block.getFieldValue('SCENE');
      if (!this.triggerScenes.includes(scene)) this.triggerScenes.push(scene);
    });
    const bySprites = (name) => blocks.filter((block) => ['trigger_on', 'trigger_fired'].includes(block.type) && !isIdMode(block) &&
      /^player\d+$/.test(block.getFieldValue('BY') || '') && ['*', name].includes(block.getFieldValue('TRIGGER')))
        .map((block) => block.getFieldValue('BY'));
    this.triggerBy = [];
    this.triggerChecks.forEach((check, index) => [...new Set(bySprites(check.getFieldValue('NAME')))].sort()
        .forEach((sprite) => this.triggerBy.push({check, index, sprite})));
  };
  const checks = () => B.triggerChecks || [];
  const sceneBit = (scene) => B.flagBit('trgscene', scene);
  const wasBit = (index) => B.flagBit('trg', `was${index}`);
  const firedBit = (index) => B.flagBit('trg', `fired${index}`);
  const byWasBit = (pair) => B.flagBit('trgby', `was${pair}`);
  const byFiredBit = (pair) => B.flagBit('trgby', `fired${pair}`);
  // A pool sprite ("by pool sprite") is a sprite by the time the blocks are made (see utils/sprite-pool.js); "by any sprite" is the trigger.
  const byOf = (block) => {
    const by = block.getFieldValue('BY') || 'any';
    if (by !== 'any' && !/^player\d+$/.test(by)) throw new Error(`"${block.toString(40)}": the pool sprites are not on the Atari 7800 yet`);
    return by === 'any' ? null : by;
  };
  // The fired bits of the triggers a block means (every trigger for "any trigger"), for one sprite or for any.
  const firedRefsFor = (block) => {
    const name = block.getFieldValue('TRIGGER');
    const by = byOf(block);
    if (by) {
      return (B.triggerBy || []).map((pair, index) => ({pair, index}))
          .filter(({pair}) => pair.sprite === by && (name === '*' || pair.check.getFieldValue('NAME') === name)).map(({index}) => byFiredBit(index));
    }
    return checks().map((check, index) => ({check, index})).filter(({check}) => name === '*' || check.getFieldValue('NAME') === name)
        .map(({index}) => firedBit(index));
  };
  const code = (lines) => lines.join('\n') + '\n';

  // The blocks of a scene are put in place of "Set scene" and of the reference point blocks before the program is made (utils/scene.js);
  // these are for a toolbox and a build that meet them anyway.
  forBlock['scene_set'] = () => '';
  forBlock['scene_point_get'] = () => ['0', B.ORDER_ATOMIC];
  forBlock['scene_point_move'] = () => '';

  forBlock['trigger_clear'] = function() {
    const refs = [...checks().map((_, index) => firedBit(index)), ...(B.triggerBy || []).map((_, pair) => byFiredBit(pair))];
    return refs.length ? code(refs.map((ref) => `${ref} = 0`)) : '';
  };
  forBlock['scene_mark'] = function(block) {
    const scenes = B.triggerScenes || [];
    if (!scenes.length) return '';
    const id = block.getFieldValue('SCENE');
    return code([...scenes.map((scene) => `${sceneBit(scene)} = ${scene === id ? 1 : 0}`),
      ...checks().map((check, index) => (check.getFieldValue('SCENE') === id ? `${wasBit(index)} = 1` : null)).filter(Boolean),
      ...(B.triggerBy || []).map(({check}, pair) => (check.getFieldValue('SCENE') === id ? `${byWasBit(pair)} = 1` : null)).filter(Boolean)]);
  };
  // The blocks inside run while the scene is the one showing.
  forBlock['scene_active_if'] = function(block) {
    if (!(B.triggerScenes || []).length) return '';
    const done = B.newLabel('sceneif');
    return code([`if !${sceneBit(block.getFieldValue('SCENE'))} then goto ${done}`, B.statementToCode(block, 'DO'), `@${done}`]);
  };

  // One trigger: when a sprite that can set it off is in its rectangle and none was the frame before, it fires (and what it calls, from its
  // card, runs); for each sprite a block asks about by itself, the same for that sprite alone.
  forBlock['trigger_check'] = function(block) {
    const index = checks().findIndex((check) => check.id === block.id);
    if (index < 0) return '';
    B.triggerUsed = true;
    B.boxTablesUsed = true;
    const num = (field) => Math.max(0, Math.min(255, Number(block.getFieldValue(field)) || 0));
    const [left, top, width, height] = ['LEFT', 'TOP', 'WIDTH', 'HEIGHT'].map(num);
    const sprites = block.getFieldValue('SPRITES').split(',').filter(Boolean);
    const slot = (name) => B.slotOfName(block, name);
    const label = B.newLabel('trg').slice(1);
    const scene = asmBit(sceneBit(block.getFieldValue('SCENE')));
    const [was, fired] = [wasBit(index), firedBit(index)];
    const lines = [`lda ${scene.byte}`, `and #${scene.mask}`, 'bne ' + `${label}s`, `jmp ${label}d`, `@${label}s`,
      ...[['_trgx', left], ['_trgy', top], ['_trgw', width], ['_trgh', height]].flatMap(([name, n]) => [`lda #${n}`, `sta ${B.devVar(name)}`]),
      // (A jump for each sprite: with many sprites the branch would not reach.)
      ...sprites.flatMap((name, k) => [`ldx #${slot(name)}`, 'jsr _trgin', `beq ${label}n${k}`, `jmp ${label}i`, `@${label}n${k}`]),
      // (None is in it: it can fire again.)
      ...clearAsm(was), `jmp ${label}b`,
      `@${label}i`, `lda ${asmBit(was).byte}`, `and #${asmBit(was).mask}`, `bne ${label}b`, ...setAsm(was), ...setAsm(fired),
      `@${label}b`,
      ...(B.triggerBy || []).flatMap(({check, sprite}, pair) => (check.id !== block.id ? [] : [
        `ldx #${slot(sprite)}`, 'jsr _trgin', `bne ${label}p${pair}`, ...clearAsm(byWasBit(pair)), `jmp ${label}q${pair}`,
        `@${label}p${pair}`, `lda ${asmBit(byWasBit(pair)).byte}`, `and #${asmBit(byWasBit(pair)).mask}`, `bne ${label}q${pair}`,
        ...setAsm(byWasBit(pair)), ...setAsm(byFiredBit(pair)), `@${label}q${pair}`])),
      `@${label}d`];
    const call = B.statementToCode(block, 'DO').replace(/\n$/, '');
    const after = B.newLabel('trgcall');
    return code(['asm', ...lines, 'end', ...(call ? [`if !${fired} then goto ${after}`, call, `@${after}`] : [])]);
  };

  // "On trigger" by name: the blocks inside run in the frame a trigger with the name fired (for the sprite, when it names one).
  forBlock['trigger_on'] = function(block) {
    if (isIdMode(block)) return triggerOnByNumber(block);
    const refs = firedRefsFor(block);
    if (!refs.length) return '';
    const hit = B.newLabel('trgon');
    const done = B.newLabel('trgon');
    return code([...refs.map((ref) => `if ${ref} then goto ${hit}`), `goto ${done}`, `@${hit}`, B.statementToCode(block, 'DO'), `@${done}`]);
  };
  forBlock['trigger_fired'] = function(block) {
    const refs = firedRefsFor(block);
    if (!refs.length) return ['0', B.ORDER_ATOMIC];
    if (refs.length === 1) return [refs[0], B.ORDER_ATOMIC];
    const held = B.preambleResult();
    return [[`${held} = 0`, ...refs.map((ref) => `if ${ref} then ${held} = 1`), held].join('\n'), B.ORDER_ATOMIC];
  };
  // By number: the place of the trigger in its scene's list (from 1) and the scene's ID (0: the scene showing; the triggers of the
  // scenes that are not showing never fire, so any scene does for it).
  const triggerOnByNumber = function(block) {
    const number = B.preambleResult();
    const sceneId = B.preambleResult();
    const hit = B.newLabel('trgn');
    const done = B.newLabel('trgn');
    const lines = [`${number} = ${value(block, 'TRIGGER_NUM') || '0'}`, `${sceneId} = ${value(block, 'SCENE') || '0'}`];
    checks().forEach((check, index) => {
      const next = B.newLabel('trgn');
      const place = Number(check.getFieldValue('KEY').split(':')[1]) + 1;
      const scene = Number(check.getFieldValue('SCENE')) || 0;
      lines.push(`if !${firedBit(index)} then goto ${next}`, `if ${number} <> ${place} then goto ${next}`,
          `if ${sceneId} = 0 then goto ${hit}`, `if ${sceneId} = ${scene} then goto ${hit}`, `@${next}`);
    });
    return code([...lines, `goto ${done}`, `@${hit}`, B.statementToCode(block, 'DO'), `@${done}`]);
  };

  // ---------------------------------------------------------------- The program's part
  // _trgin: whether sprite X, shown, has its box (the frame it is on) over the rectangle _trgx, _trgy, _trgw, _trgh: A 1 (and not equal)
  // or 0. (A gap is the difference of the two places taken as 0 to 255, as the collision test's: a start past the other's by less than
  // its size overlaps it.) null when no trigger is checked.
  B.triggerProgram = function() {
    if (!this.triggerUsed) return null;
    const v = (name) => this.devVar(name);
    const [sx, sy, sa, sf, ss] = ['_sprx', '_spry', '_spra', '_sprf', '_sprs'].map(v);
    const [tx, ty, tw, th] = ['_trgx', '_trgy', '_trgw', '_trgh'].map(v);
    return ['rem The triggers of the scenes: is a sprite in a rectangle.', 'asm',
      '@_trgin', `lda ${ss},x`, 'and #1', 'beq _trgin9', `lda ${sa},x`, 'tay', 'lda _animstart,y', 'clc', `adc ${sf},x`, 'tay',
      `lda ${tx}`, 'sec', `sbc ${sx},x`, 'cmp _framewid,y', 'bcc _trgin1', `lda ${sx},x`, 'sec', `sbc ${tx}`, `cmp ${tw}`, 'bcs _trgin9',
      '@_trgin1', `lda ${ty}`, 'sec', `sbc ${sy},x`, 'cmp _framehgt,y', 'bcc _trgin2', `lda ${sy},x`, 'sec', `sbc ${ty}`, `cmp ${th}`,
      'bcs _trgin9', '@_trgin2', 'lda #1', 'rts', '@_trgin9', 'lda #0', 'rts', 'end'].join('\n');
  };
};
