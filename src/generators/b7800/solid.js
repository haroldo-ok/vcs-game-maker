'use strict';

// The blocks of an Atari 7800 project that test the playfield (generators/b7800.js): on the 7800 the playfield is the background's
// solid tiles (the Solid box of a tile on the Playfield tab). A sprite is tested by its box (the frame it is on, its full width and
// height whatever pixels are lit), with the subroutine _bgsolid of b7800/background.js: whether a cell of a solid tile is under a box
// of the screen.
//
// Undo last move, the Platform block, the Playfield in the collision blocks and Find playfield pixel are here; "stop at playfield" of
// Gravity and "check playfield while moving" of Fire are in b7800/motion.js, which calls the routines made here.
//
// The work of every frame (solidProgram, in commongamelogic once the behaviors have moved the sprites and before they are drawn): the
// sprites Undo last move ran for are taken back out of the solid tiles, then the Platform block's sprites jump, fall and land.
import {MAX_PLATFORMER_JUMPS, PLATFORMER_FALLING_BIT, PLATFORMER_GROUND_BIT, PLATFORMER_JUMPING_BIT, platformerPlanOf,
  platformerStartsOf} from '../bbasic/collision';

// The lines of a sprite the box modes test: all of it (0), or its lowest 8, 4 or 2.
const FEET_LINES = {whole: 0, feet: 8, feet4: 4, feet2: 2};
// The order Find playfield pixel looks at the cells in, by the direction moved (0 up to 7 up-left): bit 0 the rows from the bottom up
// (moving down: the floor first), bit 1 the columns from the right (moving right: the wall on the right first).
const DIRECTION_ORDER = [0, 2, 2, 3, 1, 1, 0, 0];
// The Platform block's numbers: its inputs, the least and the most each can be.
const PLATFORM_INPUTS = {jump: ['SPEED', 1, 16], fall: ['MAXFALL', 1, 16], gravity: ['GRAVITY', 1, 16], jumps: ['MAXJUMPS', 1, MAX_PLATFORMER_JUMPS]};

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name, order) => B.valueToCode(block, name, order === undefined ? B.ORDER_NONE : order);
  const v = (name) => B.devVar(name);
  const notYet = (block, what) => new Error(`"${block.toString(40)}": ${what} is not on the Atari 7800 yet`);
  // A bit as "byte{bit}", and as its byte and mask for assembly.
  const flag = (key) => B.flagBit('solid', key);
  const asmBit = (ref) => {
    const [, byte, index] = /^(.*)\{(\d)\}$/.exec(ref);
    return {byte, mask: 1 << Number(index)};
  };
  const zoneShift = () => Math.log2(B.options.zoneHeight);
  const times = (count, op) => Array(count).fill(op);

  // The program has the box test once a block uses it.
  B.useSolid = function() {
    this.bg.used = true;
    this.bg.solid = true;
    this.boxTablesUsed = true;
    this.solidUsed = true;
  };

  // The lines (assembly) that test a sprite against the solid tiles: A and _sbhit 1 when its box (the lowest `feet` lines of it, all of
  // it for 0) has a solid tile in it; a hidden sprite has none. `slot` is its place (a number, or a mark of b7800/sprites.js), or a
  // byte that holds it with `inByte`.
  const spriteTestAsm = (slot, feet, inByte = false) => {
    B.useSolid();
    return [`ldx ${inByte ? '' : '#'}${slot}`, `lda #${feet}`, `sta ${v('_sbfeet')}`, 'jsr _sprsolid'];
  };
  B.spriteSolidAsm = spriteTestAsm;

  // ---------------------------------------------------------------- The Playfield in the collision blocks
  // (For the collision blocks of b7800/sprites.js: the lines that leave the answer in `result`, a "byte{bit}"; `first` a sprite's name,
  // 'any' or 'anyplayer'.)
  B.playfieldHitLines = function(block, first, result) {
    const box = block.getField('BOX') && block.getFieldValue('BOX') === 'TRUE';
    const feet = box ? FEET_LINES[block.getFieldValue('BOXMODE')] || 0 : 0;
    const hit = v('_sbhit');
    if (first === 'playfield') return [`${result} = 0`];
    if (first !== 'any' && first !== 'anyplayer') {
      return [`${result} = 0`, 'asm', ...spriteTestAsm(this.slotOfName(block, first), feet), 'end', `if ${hit} then ${result} = 1`];
    }
    const w = v('_sprw');
    const [loop, done] = [this.newLabel('pfany'), this.newLabel('pfany')];
    return [`${result} = 0`, `${w} = ${this.slotMark(first === 'any' ? 'count' : 'players')}`, `@${loop}`, `if !${w} then goto ${done}`,
      `${w} = ${w} - 1`, 'asm', ...spriteTestAsm(w, feet, true), 'end',
      `if !${hit} then goto ${loop}`, `${result} = 1`, `@${done}`];
  };

  // ---------------------------------------------------------------- Undo last move
  // The block saves where the sprite is and marks that it ran; the work of the frame then tests the sprite where the blocks put it (see
  // undoLines).
  const playerSlot = (block, raw) => {
    if (!/^\d+$/.test(String(raw))) throw notYet(block, 'The pool sprite');
    return B.slotOfName(block, `player${raw}`);
  };
  forBlock['collision_check_position'] = function(block) {
    const raw = block.getFieldValue('PLAYER');
    const slot = playerSlot(block, raw);
    B.useSolid();
    // (With several blocks for a sprite: all of it, unless each says a number of lines; then the most of them.)
    const feet = FEET_LINES[block.getFieldValue('BOXMODE')] || 0;
    const entry = B.undo.get(raw) || {slot, feet};
    entry.feet = entry.feet === 0 || feet === 0 ? 0 : Math.max(entry.feet, feet);
    B.undo.set(raw, entry);
    return [`${v(`_unx${raw}`)} = ${v('_sprx')}[${slot}]`, `${v(`_uny${raw}`)} = ${v('_spry')}[${slot}]`, `${flag(`undo${raw}`)} = 1`]
        .join('\n') + '\n';
  };
  // A sprite in a solid tile takes back as much of its move as it needs: the move along the axis that moved; when both moved, the x
  // only when the old x with the new y is clear, else both.
  const undoLines = (raw, {slot, feet}) => {
    const ran = flag(`undo${raw}`);
    const [ux, uy] = [v(`_unx${raw}`), v(`_uny${raw}`)];
    const [sx, sy] = [v('_sprx'), v('_spry')];
    const {byte, mask} = asmBit(ran);
    const [go, done, moved, hit, both, xback] = ['undo', 'undo', 'undo', 'undo', 'undo', 'undo'].map((kind) => B.newLabel(kind));
    // (All assembly: its labels are not the program's.)
    return ['asm', `lda ${byte}`, `and #${mask}`, `bne ${go}`, `jmp ${done}`, `@${go}`, `lda ${byte}`, `and #${255 ^ mask}`, `sta ${byte}`,
      `ldx #${slot}`, `lda ${sx},x`, `cmp ${ux}`, `bne ${moved}`,
      `lda ${sy},x`, `cmp ${uy}`, `bne ${moved}`, `jmp ${done}`,
      `@${moved}`, ...spriteTestAsm(slot, feet), `bne ${hit}`, `jmp ${done}`,
      `@${hit}`, `ldx #${slot}`, `lda ${sy},x`, `cmp ${uy}`, `beq ${xback}`, `lda ${sx},x`, `cmp ${ux}`, `bne ${both}`, `lda ${uy}`,
      `sta ${sy},x`, `jmp ${done}`,
      // (Both moved: the old x with the new y; still in one, the old y too.)
      `@${both}`, `lda ${ux}`, `sta ${sx},x`, ...spriteTestAsm(slot, feet), `beq ${done}`, `ldx #${slot}`, `lda ${uy}`, `sta ${sy},x`,
      `jmp ${done}`,
      `@${xback}`, `lda ${ux}`, `sta ${sx},x`, `@${done}`, 'end'];
  };

  // ---------------------------------------------------------------- Platform
  // The sprite a Platform block (or one that asks about it) names: its key (the field's value) and place in the table.
  const platformOf = (block) => {
    const raw = String(block.getFieldValue('PLAYER'));
    if (/^\d+$/.test(raw)) return {key: raw, slot: B.slotOfName(block, `player${raw}`)};
    if (/^(missile[01]|ball)$/.test(raw)) return {key: raw, slot: B.slotOfName(block, raw)};
    throw notYet(block, 'The pool sprite');
  };
  const platformBlocksOf = (key) => B.enabledBlocks.filter((block) => block.type === 'sprite_platformer' &&
    String(block.getFieldValue('PLAYER')) === key);
  // The sprite's entry: its place, the bytes it uses, and which numbers are plain numbers (the same in each of its Platform blocks).
  const platformEntry = (key, slot) => {
    if (B.platform.has(key)) return B.platform.get(key);
    const blocks = platformBlocksOf(key);
    const plan = platformerPlanOf(blocks);
    // (A sprite only asked about, with no Platform block, does not move.)
    const entry = {slot, plan, starts: platformerStartsOf(blocks[0] || null), moves: blocks.length > 0,
      walls: blocks.some((block) => block.getFieldValue('WALLS') === 'TRUE'), landed: false, moving: false, state: v(`_pls${key}`)};
    B.platform.set(key, entry);
    B.useSolid();
    return entry;
  };
  // A number of the Platform block that changes is kept in a byte (set to the first block's at the start).
  const numberVar = (key, field) => v(`_pl${field}${key}`);

  forBlock['sprite_platformer'] = function(block) {
    const {key, slot} = platformOf(block);
    const entry = platformEntry(key, slot);
    const lines = [];
    Object.keys(entry.plan.slots).forEach((field) => {
      const [input, min, max] = PLATFORM_INPUTS[field];
      const target = numberVar(key, field);
      if (field === 'jumps' && block.getFieldValue('MULTI') !== 'TRUE') {
        lines.push(`${target} = 1`);
      } else {
        lines.push(`${target} = ${value(block, input, B.ORDER_ASSIGNMENT) || String(entry.starts[field])}`,
            `if ${target} < ${min} then ${target} = ${min}`, `if ${target} > ${max} then ${target} = ${max}`);
      }
    });
    // (Bit 7: a jump asked for this frame.)
    return [...lines, `${entry.state} = ${entry.state} | 128`].join('\n') + '\n';
  };
  forBlock['sprite_platformer_state'] = function(block) {
    const {key, slot} = platformOf(block);
    const entry = platformEntry(key, slot);
    const state = block.getFieldValue('STATE');
    if (state === 'landed') {
      entry.landed = true;
      return [flag(`landed_${key}`), B.ORDER_ATOMIC];
    }
    if (state === 'moving') {
      entry.moving = true;
      return [flag(`moved_${key}`), B.ORDER_ATOMIC];
    }
    const bit = {jumping: PLATFORMER_JUMPING_BIT, falling: PLATFORMER_FALLING_BIT}[state] ?? PLATFORMER_GROUND_BIT;
    return [`${entry.state}{${bit}}`, B.ORDER_ATOMIC];
  };
  forBlock['sprite_platformer_jumps'] = function(block) {
    const {key, slot} = platformOf(block);
    return [`(${platformEntry(key, slot).state} & 7)`, B.ORDER_BITWISE];
  };

  // A sprite's jump and fall each frame, as on the 2600 (generators/bbasic/collision.js): the state byte's bits 0 to 2 the jumps made,
  // 3 rising, 4 falling, 5 on the ground, 6 a jump asked for last frame, 7 this frame; the speed in eighths of a pixel a frame and the
  // eighths not yet moved. A move up or down tests only the lines it goes through, and stops against the first solid row: standing, it
  // looks at the line under the sprite.
  const platformLines = (key, entry) => {
    const {slot, plan, walls, landed, moving, state: st} = entry;
    const [spd, frac, cnt, height] = [v(`_plv${key}`), v(`_plr${key}`), v('_plc'), v('_plh')];
    const [sx, sy] = [v('_sprx'), v('_spry')];
    const [sby, sbh, sbdir, sbrow] = ['_sby', '_sbh', '_sbdir', '_sbrow'].map(v);
    const lastX = walls || moving ? v(`_plpx${key}`) : '';
    const lastY = moving ? v(`_plpy${key}`) : '';
    const lab = (name) => `_pl${key}${name}`;
    // A number of the block in A: a plain number, or its byte.
    const num = (field) => (plan.constants[field] !== undefined ? [`lda #${plan.constants[field]}`] : [`lda ${numberVar(key, field)}`]);
    const shift = zoneShift();
    const lines = ['asm'];
    // The walls: a move in x that puts the sprite in a solid tile goes back to the x it had at the end of the last frame (none the first
    // frame, while it is 0).
    if (walls) {
      lines.push(`ldx #${slot}`, `lda ${sx},x`, `cmp ${lastX}`, `beq ${lab('wdone')}`, `lda ${lastX}`, `beq ${lab('wdone')}`,
          ...spriteTestAsm(slot, 0), `beq ${lab('wdone')}`, `ldx #${slot}`, `lda ${lastX}`, `sta ${sx},x`, `@${lab('wdone')}`);
    }
    lines.push(
        // A jump asked for this frame and not the last: from the ground, or in the air with jumps left.
        `lda ${st}`, 'tax', 'and #$3F', `sta ${st}`, 'txa', 'and #$80', `beq ${lab('nojump')}`, `lda ${st}`, 'ora #$40', `sta ${st}`,
        'txa', 'and #$40', `bne ${lab('nojump')}`, 'txa', 'and #$20', `bne ${lab('dojump')}`, ...num('jumps'), `sta ${cnt}`, 'txa',
        'and #7', `cmp ${cnt}`, `bcs ${lab('nojump')}`,
        `@${lab('dojump')}`, `lda ${st}`, 'and #$40', `sta ${st}`, 'txa', 'and #7', 'clc', 'adc #9', `ora ${st}`, `sta ${st}`,
        ...num('jump'), 'asl', 'asl', 'asl', `sta ${spd}`, 'lda #0', `sta ${frac}`, `jmp ${lab('move')}`,
        // Standing (on the ground, not rising): the line under the sprite; walking off an edge starts a fall, a jump used.
        `@${lab('nojump')}`, 'txa', 'and #$28', 'cmp #$20', `beq ${lab('stand')}`, `jmp ${lab('move')}`,
        `@${lab('stand')}`, `ldx #${slot}`, 'jsr _sprbox', `lda ${sby}`, 'clc', `adc ${sbh}`, `bcs ${lab('off')}`, `sta ${sby}`, 'lda #1',
        `sta ${sbh}`, 'lda #0', `sta ${sbdir}`, 'jsr _bgsolid', `beq ${lab('off')}`, `jmp ${lab('end')}`,
        `@${lab('off')}`, `lda ${st}`, 'and #$DF', 'ora #$10', `sta ${st}`, 'and #7', `bne ${lab('used')}`, `inc ${st}`, `@${lab('used')}`,
        'lda #0', `sta ${spd}`, `sta ${frac}`, 'lda #1', `sta ${cnt}`, `jmp ${lab('step')}`,
        // The pixels to move this frame: the speed and the eighths left over.
        `@${lab('move')}`, 'clc', `lda ${frac}`, `adc ${spd}`, 'tay', 'and #7', `sta ${frac}`, 'tya', 'lsr', 'lsr', 'lsr', `sta ${cnt}`,
        `lda ${st}`, 'and #8', `bne ${lab('step')}`, `lda ${st}`, 'ora #$10', `sta ${st}`,
        `@${lab('step')}`, `lda ${cnt}`, `bne ${lab('go')}`, `jmp ${lab('speed')}`,
        `@${lab('go')}`, `ldx #${slot}`, 'jsr _sprbox', `lda ${sbh}`, `sta ${height}`, `ldx #${slot}`, `lda ${st}`, 'and #8',
        `bne ${lab('rise')}`,
        // Falling: the lines under the sprite it goes through (no further than y 255); against a solid row, put on it.
        `lda ${sy},x`, 'cmp #255', `bne ${lab('canfall')}`, `jmp ${lab('land')}`,
        `@${lab('canfall')}`, 'lda #255', 'sec', `sbc ${sy},x`, `cmp ${cnt}`, `bcs ${lab('fok')}`, `sta ${cnt}`, `@${lab('fok')}`,
        `lda ${sby}`, 'clc', `adc ${sbh}`, `bcs ${lab('fmove')}`, `sta ${sby}`, `lda ${cnt}`, `sta ${sbh}`, 'lda #0', `sta ${sbdir}`,
        'jsr _bgsolid', `bne ${lab('fhit')}`,
        `@${lab('fmove')}`, `ldx #${slot}`, `lda ${sy},x`, 'clc', `adc ${cnt}`, `sta ${sy},x`, `jmp ${lab('speed')}`,
        // (Its top at the row's top less its height; never moved up.)
        `@${lab('fhit')}`, `lda ${sbrow}`, ...times(shift, 'asl'), 'sec', `sbc ${height}`, `bcc ${lab('fset')}`, `ldx #${slot}`,
        `cmp ${sy},x`, `bcc ${lab('fset')}`, `sta ${sy},x`, `@${lab('fset')}`, `jmp ${lab('land')}`,
        // Rising: the lines over it (no further than y 0); against a solid row, put under it.
        `@${lab('rise')}`, `lda ${sy},x`, `bne ${lab('canrise')}`, `jmp ${lab('bump')}`,
        `@${lab('canrise')}`, `cmp ${cnt}`, `bcs ${lab('rok')}`, `sta ${cnt}`, `@${lab('rok')}`,
        `lda ${sby}`, 'sec', `sbc ${cnt}`, `sta ${sby}`, `lda ${cnt}`, `sta ${sbh}`, 'lda #1', `sta ${sbdir}`, 'jsr _bgsolid',
        `bne ${lab('rhit')}`, `ldx #${slot}`, `lda ${sy},x`, 'sec', `sbc ${cnt}`, `sta ${sy},x`, `jmp ${lab('speed')}`,
        // (Its top at the row's bottom; never moved down.)
        `@${lab('rhit')}`, `lda ${sbrow}`, 'clc', 'adc #1', ...times(shift, 'asl'), `ldx #${slot}`, `cmp ${sy},x`, `bcs ${lab('rset')}`,
        `sta ${sy},x`, `@${lab('rset')}`, `jmp ${lab('bump')}`,
        // On the ground: stopped, the jumps made forgotten.
        `@${lab('land')}`, 'lda #0', `sta ${spd}`, `lda ${st}`, 'and #$40', 'ora #$20', `sta ${st}`, `jmp ${lab('end')}`,
        // Hit its head: the fall starts.
        `@${lab('bump')}`, 'lda #0', `sta ${spd}`, `sta ${frac}`, `lda ${st}`, 'and #$F7', 'ora #$10', `sta ${st}`, `jmp ${lab('end')}`,
        // Gravity: slows the rise, then speeds the fall up to the max fall speed.
        `@${lab('speed')}`, `lda ${st}`, 'and #8', `bne ${lab('rising')}`, ...num('gravity'), 'clc', `adc ${spd}`, `sta ${spd}`,
        ...num('fall'), 'asl', 'asl', 'asl', `cmp ${spd}`, `bcs ${lab('end')}`, `sta ${spd}`, `jmp ${lab('end')}`,
        `@${lab('rising')}`, ...num('gravity'), `sta ${cnt}`, `cmp ${spd}`, `bcs ${lab('top')}`, `lda ${spd}`, 'sec', `sbc ${cnt}`,
        `sta ${spd}`, `jmp ${lab('end')}`,
        `@${lab('top')}`, 'lda #0', `sta ${spd}`, `lda ${st}`, 'and #$F7', 'ora #$10', `sta ${st}`,
        `@${lab('end')}`, 'end');
    // Landed: on the ground now and not at the end of the last frame. Moving: x or y not what it was at the end of the last frame.
    if (landed) {
      const [now, before] = [flag(`landed_${key}`), flag(`ground_${key}`)];
      lines.push(`${now} = 0`, `if !${st}{${PLATFORMER_GROUND_BIT}} then ${before} = 0 : goto ${lab('landdone')}`, `if !${before} then ${now} = 1`,
          `${before} = 1`, `@${lab('landdone')}`);
    }
    if (moving) {
      const did = flag(`moved_${key}`);
      lines.push(`${did} = 0`, `if ${sx}[${slot}] <> ${lastX} then ${did} = 1`, `if ${sy}[${slot}] <> ${lastY} then ${did} = 1`,
          `${lastY} = ${sy}[${slot}]`);
    }
    if (lastX) lines.push(`${lastX} = ${sx}[${slot}]`);
    return lines;
  };

  // ---------------------------------------------------------------- Find playfield pixel
  // The map's column and row of the solid tile the sprite's box is on (_pfcol, _pfrow), the first in the order the direction it moves in
  // says (see DIRECTION_ORDER); 255 for both when there is none.
  const findLines = (block, orderLines) => {
    const name = block.getFieldValue('SPRITE');
    if (!/^(player\d+|missile[01]|ball)$/.test(name)) throw notYet(block, 'The pool sprite');
    const slot = B.slotOfName(block, name);
    B.useSolid();
    const [col, row] = [v('_pfcol'), v('_pfrow')];
    const [found, done] = [B.newLabel('pffind'), B.newLabel('pffind')];
    return [...orderLines, 'asm', `ldx #${slot}`, 'jsr _sprbox', 'jsr _bgsolid', `bne ${found}`, 'lda #255', `sta ${col}`, `sta ${row}`,
      `jmp ${done}`, `@${found}`, `lda ${v('_sbcol')}`, `sta ${col}`, `lda ${v('_sbrow')}`, 'clc', `adc ${v('_bgsy')}`, `sta ${row}`,
      `@${done}`, 'end'].join('\n') + '\n';
  };
  forBlock['background_collision_pixel_direction'] = function(block) {
    const order = v('_sbdir');
    const direction = value(block, 'DIRECTION', B.ORDER_ASSIGNMENT) || '255';
    const literal = B.literalOf(direction);
    if (literal !== null) return findLines(block, [`${order} = ${literal >= 0 && literal < 8 ? DIRECTION_ORDER[literal] : 0}`]);
    B.solidDirectionTable = true;
    // (Any other number is the last entry, 0.)
    return findLines(block, [`${order} = ${direction}`, `if ${order} > 8 then ${order} = 8`, `${order} = _pforder[${order}]`]);
  };
  forBlock['background_collision_pixel'] = function(block) {
    const order = v('_sbdir');
    const right = value(block, 'MOVING_RIGHT') || '0';
    const down = value(block, 'MOVING_DOWN') || '0';
    return findLines(block, [`${order} = 0`, `if ${right} then ${order} = 2`, `if ${down} then ${order} = ${order} | 1`]);
  };
  forBlock['background_collision_pixel_column'] = function() {
    return [v('_pfcol'), B.ORDER_ATOMIC];
  };
  forBlock['background_collision_pixel_row'] = function() {
    return [v('_pfrow'), B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- The program's part
  // {common, setup, subroutines (assembly), tables}, or null when no block tests the solid tiles.
  B.solidProgram = function() {
    if (!this.solidUsed) return null;
    const [sx, sy, sa, sf, ss] = ['_sprx', '_spry', '_spra', '_sprf', '_sprs'].map(v);
    const [sbx, sby, sbw, sbh, sbdir, sbhit, feet] = ['_sbx', '_sby', '_sbw', '_sbh', '_sbdir', '_sbhit', '_sbfeet'].map(v);
    const common = [];
    this.undo.forEach((entry, raw) => common.push(...undoLines(raw, entry)));
    this.platform.forEach((entry, key) => entry.moves && common.push(...platformLines(key, entry)));
    // The numbers of the Platform block that change start as its first block's.
    const setup = [];
    this.platform.forEach((entry, key) => entry.moves && Object.keys(entry.plan.slots).forEach((field) =>
      setup.push(`${numberVar(key, field)} = ${entry.starts[field]}`)));
    const subroutines = ['rem The box tests of the solid tiles.', 'asm',
      // _sprbox: the box of sprite X (the frame it is on) in _sbx, _sby, _sbw and _sbh, the cells looked at from the top left.
      '@_sprbox', `lda ${sa},x`, 'tay', 'lda _animstart,y', 'clc', `adc ${sf},x`, 'tay', 'lda _framewid,y', `sta ${sbw}`, 'lda _framehgt,y',
      `sta ${sbh}`, `lda ${sx},x`, `sta ${sbx}`, `lda ${sy},x`, `sta ${sby}`, 'lda #0', `sta ${sbdir}`, 'rts',
      // _sprsolid: whether sprite X, shown, has a solid tile in its box (its lowest _sbfeet lines, 0 all of it): A and _sbhit.
      '@_sprsolid', 'lda #0', `sta ${sbhit}`, `lda ${ss},x`, 'and #1', 'beq _sprsolid2', 'jsr _sprbox', `lda ${feet}`, 'beq _sprsolid1',
      `cmp ${sbh}`, 'bcs _sprsolid1', `lda ${sbh}`, 'sec', `sbc ${feet}`, 'clc', `adc ${sby}`, `sta ${sby}`, `lda ${feet}`, `sta ${sbh}`,
      '@_sprsolid1', 'jsr _bgsolid', `sta ${sbhit}`, '@_sprsolid2', `lda ${sbhit}`, 'rts',
      ...(this.motion.pfcheck && this.motion.pfcheck.size ? stepAsm() : []),
      'end'];
    const tables = this.solidDirectionTable ? [['_pforder', [...DIRECTION_ORDER, 0]]] : [];
    return {common, setup, subroutines, tables};
  };
  // _bgstep (Fire's "check playfield while moving"): sprite X has moved from _sbox, _sboy to where it is; it goes there again a pixel at a
  // time (x and y each a pixel toward it), and stops at the first place its box has a solid tile in it.
  const stepAsm = () => {
    const [sx, sy] = [v('_sprx'), v('_spry')];
    const [ox, oy, dx, dy, slot, feet] = ['_sbox', '_sboy', '_sbdx', '_sbdy', '_sbslot', '_sbfeet'].map(v);
    return ['@_bgstep', `stx ${slot}`, `lda ${sx},x`, 'sec', `sbc ${ox}`, `sta ${dx}`, `lda ${sy},x`, 'sec', `sbc ${oy}`, `sta ${dy}`,
      `lda ${ox}`, `sta ${sx},x`, `lda ${oy}`, `sta ${sy},x`, 'lda #0', `sta ${feet}`,
      '@_bgstep1', `ldx ${slot}`, `lda ${dx}`, 'beq _bgstep3', 'bmi _bgstep2', `inc ${sx},x`, `dec ${dx}`, 'jmp _bgstep3',
      '@_bgstep2', `dec ${sx},x`, `inc ${dx}`,
      '@_bgstep3', `lda ${dy}`, 'beq _bgstep5', 'bmi _bgstep4', `inc ${sy},x`, `dec ${dy}`, 'jmp _bgstep5',
      '@_bgstep4', `dec ${sy},x`, `inc ${dy}`,
      '@_bgstep5', 'jsr _sprsolid', 'bne _bgstep6', `lda ${dx}`, `ora ${dy}`, 'bne _bgstep1', '@_bgstep6', 'rts'];
  };
};
