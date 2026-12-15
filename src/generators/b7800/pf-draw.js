'use strict';

// The Draw blocks of an Atari 7800 project (Playfield > Draw and Utility, the gravity, the transition): a playfield pixel is a cell of
// the map shown (b7800/background.js), kept in RAM; "on" is a solid tile (as Playfield get pixel reads it), Set puts down the block's
// tile (its Tile input: the Playfield tab's Tile n, the first solid tile when left empty), Clear the empty tile, Flip the one it is not.
//
// As on the 2600 (generators/bbasic/pf-draw.js) the blocks give their work to a drawing engine: a block puts a record in a queue, and at
// the start of each frame (_pfdframe, before the background is drawn) the engine does a number of steps of the work waiting, in the
// order the blocks gave it: the Set playfield draw speed block's 1 to 15, or FAST_STEPS for 0 (as fast as the frame allows on the 2600).
// A step is a row of an area, a circle, a fill or a gravity pass, a cell of a line, or a position along the edge of a terrain. A block
// that finds the queue full has the work waiting finished at once first.
//
// A record (RECORD bytes): the kind (bits 0-3), what is done (bits 4-5: 0 set, 1 clear, 2 flip; the fill: 0 fill, 1 erase) and two
// flags of the kind's (bit 6: a centered area, a circle kept round; bit 7: an area that is a straight line), the tile's character (the
// gravity: its frames), then the block's numbers. The record being drawn is the first; _pfst tells it has started, _pfw are the bytes it
// keeps. The fill keeps the places it still has to look at in _pfsx/_pfsy (a place that finds no room is dropped).
//
// The done blocks: a terrain that finishes sets its side's bit (and "all" when no other terrain waits), a gravity its bit when no other
// waits, in _pfdpn; at the start of the next frame they are moved to the pulse byte the blocks read, for that frame.
const RECORD = 10;
const QUEUE_RECORDS = 6;
const FILL_SEEDS = 32;
// The steps a frame with the draw speed 0.
const FAST_STEPS = 16;
const KIND = {area: 1, line: 2, circle: 3, fill: 4, terrain: 5, gravity: 6};
const OPERATIONS = {on: 0, off: 1, flip: 2};
const TERRAIN_SIDES = {BOTTOM: 0, TOP: 1, LEFT: 2, RIGHT: 3};
const TERRAIN_DONE_KEYS = {ALL: 'all', BOTTOM: 'side0', TOP: 'side1', LEFT: 'side2', RIGHT: 'side3'};
// The blocks that use the engine.
export const PF_DRAW_TYPES_7800 = ['background_fill_circle', 'background_fill_area', 'background_draw_line', 'background_change_hv_line',
  'background_flood_fill', 'background_generate_terrain', 'background_gravity', 'background_generate_terrain_done',
  'background_when_terrain_done', 'background_gravity_done', 'background_when_gravity_done', 'background_draw_speed',
  'background_flood_fill_stop', 'background_flood_fill_done'];

// A circle's half width on a row d rows from its middle (radius r): the cells of the row within r and a half of the middle.
const circleHalfWidths = () => Array.from({length: 256}, (_, i) => {
  const r = i >> 4;
  const d = i & 15;
  return d > r ? 0 : Math.floor(Math.sqrt(r * r + r - d * d));
});

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name) => B.valueToCode(block, name, B.ORDER_NONE);
  const v = (name) => B.devVar(name);
  const input = () => B.devVar('_pfin', RECORD);
  const kindsUsed = () => B.pfKinds;

  // The engine's parts a block uses (see pfDrawProgram).
  const useDraw = (kind) => {
    Object.assign(B.bg, {used: true, ram: true, draw: true, rowp: true});
    if (kind) B.pfKinds.add(kind);
  };
  // The character of the block's tile (its Tile input, the first solid tile without it): {lines, code}.
  const tileChar = (block) => {
    const data = B.backgroundData();
    const first = Math.max(0, data.tiles.findIndex((tile) => tile.solid)) + 1;
    const code = block.getInput('DRAWTILE') ? value(block, 'DRAWTILE') : '';
    if (!code) return {lines: [], code: String(first * data.bytes)};
    const literal = B.literalOf(code);
    if (literal !== null) return {lines: [], code: String(literal >= 1 && literal <= data.tiles.length ? literal * data.bytes : 0)};
    const held = B.preambleResult();
    return {lines: [`${held} = ${code}`, `if ${held} > ${data.tiles.length} then ${held} = 0`, ...(data.bytes === 2 ? [`${held} = ${held} * 2`] : [])],
      code: held};
  };
  // A block's record: its first byte, the second (the tile's character), its numbers; then given to the engine.
  const submit = (first, second, numbers) => [...second.lines, `${input()}[0] = ${first}`, `${input()}[1] = ${second.code}`,
    ...numbers.map((code, i) => `${input()}[${i + 2}] = ${code}`), 'gosub _pfdsubmit'].join('\n') + '\n';
  const operationOf = (block) => OPERATIONS[block.getFieldValue('OPERATION')] || 0;
  const arg = (block, name, fallback = '0') => value(block, name) || fallback;
  const padding = (block) => (block.getFieldValue('PADMODE') === 'EACH' ? ['PAD_LEFT', 'PAD_RIGHT', 'PAD_TOP', 'PAD_BOTTOM'].map((name) => arg(block, name)) :
    Array(4).fill(arg(block, 'PADDING')));

  forBlock['background_fill_area'] = function(block) {
    useDraw('area');
    const operation = operationOf(block);
    if (block.getFieldValue('MODE') === 'CENTER') {
      return submit(KIND.area | (operation << 4) | 64, tileChar(block), [...['X1', 'Y1', 'WIDTH', 'HEIGHT'].map((name) => arg(block, name)), ...padding(block)]);
    }
    return submit(KIND.area | (operation << 4), tileChar(block), [...['X1', 'Y1', 'X2', 'Y2'].map((name) => arg(block, name)), '0', '0', '0', '0']);
  };
  // (A straight line: an area of a row or a column, bit 7 of its record; the length, and 1 when it is down.)
  forBlock['background_change_hv_line'] = function(block) {
    useDraw('area');
    return submit(KIND.area | (operationOf(block) << 4) | 128, tileChar(block),
        [arg(block, 'X'), arg(block, 'Y'), arg(block, 'LENGTH'), block.getFieldValue('DIRECTION') === 'pfvline' ? '1' : '0']);
  };
  forBlock['background_draw_line'] = function(block) {
    useDraw('line');
    return submit(KIND.line | (operationOf(block) << 4), tileChar(block), ['X1', 'Y1', 'X2', 'Y2'].map((name) => arg(block, name)));
  };
  forBlock['background_fill_circle'] = function(block) {
    useDraw('circle');
    const round = block.getFieldValue('STRETCH') === 'TRUE' ? 64 : 0;
    return submit(KIND.circle | (operationOf(block) << 4) | round, tileChar(block), [arg(block, 'X'), arg(block, 'Y'), arg(block, 'RADIUS'),
      ...padding(block)]);
  };
  forBlock['background_flood_fill'] = function(block) {
    useDraw('fill');
    return submit(KIND.fill | ((block.getFieldValue('OPERATION') === 'off' ? 1 : 0) << 4), tileChar(block), [arg(block, 'X'), arg(block, 'Y')]);
  };
  // (The overhangs, the caves and the tile box in one number: overhangs + caves * 16, + 128 for the tile box.)
  forBlock['background_generate_terrain'] = function(block) {
    useDraw('terrain');
    const [over, caves] = [arg(block, 'OVER'), arg(block, 'CAVES')];
    const tile = block.getFieldValue('TILE') === 'TRUE' ? 128 : 0;
    const [overN, cavesN] = [B.literalOf(over), B.literalOf(caves)];
    const char = tileChar(block);
    const numbers = [String(TERRAIN_SIDES[block.getFieldValue('SIDE')] || 0), arg(block, 'MIN', '3'), arg(block, 'MAX', '6'), arg(block, 'ROUGH', '2')];
    if (overN !== null && cavesN !== null) return submit(KIND.terrain, char, [...numbers, String((overN & 15) + (cavesN & 7) * 16 + tile)]);
    const held = B.preambleResult();
    const packed = `${input()}[6]`;
    return [`${held} = ${caves}`, `${held} = ${held} & 7`, `${held} = ${held} * 16`, `${packed} = ${over}`, `${packed} = ${packed} & 15`,
      `${packed} = ${packed} + ${held}`, ...(tile ? [`${packed} = ${packed} | 128`] : []), ...char.lines, `${input()}[0] = ${KIND.terrain}`,
      `${input()}[1] = ${char.code}`, ...numbers.map((code, i) => `${input()}[${i + 2}] = ${code}`), 'gosub _pfdsubmit'].join('\n') + '\n';
  };
  // (The whole playfield: the corners 0, 0 and 255, 255, cut to the map. Its frames go where a tile would.)
  forBlock['background_gravity'] = function(block) {
    useDraw('gravity');
    const whole = block.getFieldValue('WHOLE') !== 'FALSE';
    return submit(KIND.gravity, {lines: [], code: arg(block, 'DELAY')},
        [...(whole ? ['0', '0', '255', '255'] : ['X1', 'Y1', 'X2', 'Y2'].map((name) => arg(block, name))), '0', '0', '0', '0']);
  };

  // The pulses (true for the frame after): a side's terrain, every terrain, the gravity.
  const pulse = (key) => B.flagBit('pfdp', key);
  const pulseBlock = (key) => (block) => {
    useDraw();
    const skip = B.newLabel('pfdone');
    return [`if !${pulse(key)} then goto ${skip}`, B.statementToCode(block, 'DO'), `@${skip}`].join('\n') + '\n';
  };
  forBlock['background_generate_terrain_done'] = function(block) {
    useDraw();
    return [pulse(TERRAIN_DONE_KEYS[block.getFieldValue('WHICH')] || 'all'), B.ORDER_ATOMIC];
  };
  forBlock['background_when_terrain_done'] = function(block) {
    return pulseBlock(TERRAIN_DONE_KEYS[block.getFieldValue('WHICH')] || 'all')(block);
  };
  forBlock['background_when_gravity_done'] = pulseBlock('grav');
  // Whether no work of a kind is drawn or waiting.
  const noneWaiting = (kind) => {
    useDraw();
    const held = B.preambleResult();
    return [['asm', `lda #${kind}`, 'ldx #0', 'jsr _pfdhas', 'eor #1', `sta ${held}`, 'end', held].join('\n'), B.ORDER_ATOMIC];
  };
  forBlock['background_gravity_done'] = () => noneWaiting(KIND.gravity);
  forBlock['background_flood_fill_done'] = () => noneWaiting(KIND.fill);
  forBlock['background_flood_fill_stop'] = function() {
    useDraw();
    return 'gosub _pfdfillstop\n';
  };
  forBlock['background_draw_speed'] = function(block) {
    useDraw();
    const speed = v('_pfspd');
    return [`${speed} = ${arg(block, 'STEPS')}`, `if ${speed} > 15 then ${speed} = 15`].join('\n') + '\n';
  };

  // Playfield area is clear: no solid tile between the corners (the parts outside the map left out).
  forBlock['background_area_clear'] = function(block) {
    Object.assign(B.bg, {used: true, rowp: true, areaClear: true});
    const held = B.preambleResult();
    return [[...['X1', 'Y1', 'X2', 'Y2'].map((name, i) => `${v(['_pacx1', '_pacy1', '_pacx2', '_pacy2'][i])} = ${arg(block, name)}`),
      'gosub _bgareaclear', `${held} = ${v('_pacr')}`, held].join('\n'), B.ORDER_ATOMIC];
  };
  // Playfield height: the rows of the map shown.
  forBlock['background_get_resolution'] = function() {
    B.bg.used = true;
    return [v('_bgh'), B.ORDER_ATOMIC];
  };

  // Playfield transition: the Playfield scroll blocks that scroll its way bring the other background in a row at a time (see the
  // transition in pfDrawProgram; b7800/background.js sends them there).
  forBlock['background_transition'] = function(block) {
    Object.assign(B.bg, {used: true, scroll: true, transition: true});
    return [`${v('_bgtr')} = ${Number(block.getFieldValue('VAR')) || 0}`, `${v('_bgtd')} = ${block.getFieldValue('DIRECTION') === 'down' ? 1 : 0}`,
      `${v('_bgtk')} = 0`, `${v('_bgtq')} = 0`].join('\n') + '\n';
  };

  // ---------------------------------------------------------------- The program's part
  // {subroutines, tables}: the lines of the engine, the area check and the transition the blocks use.
  B.pfDrawProgram = function() {
    const data = this.backgroundData();
    const subroutines = [];
    const tables = [];
    const [cur, w, h, bl, bh] = ['_bgcur', '_bgw', '_bgh', '_bgbl', '_bgbh'].map(v);
    const toTile = data.bytes === 2 ? ['lsr'] : [];
    const dirtyFlag = /^(.*)\{(\d)\}$/.exec(this.flagBit('bg', 'dirty'));
    const setDirty = [`lda ${dirtyFlag[1]}`, `ora #${1 << Number(dirtyFlag[2])}`, `sta ${dirtyFlag[1]}`];
    // (A cell's solid in A, from (temp8),y; X changed.)
    const solidAt = (pointer = 'temp8') => [`lda (${pointer}),y`, ...toTile, 'tax', 'lda _tilesolid,x'];
    const asm = (lines) => ['asm', ...this.longBranches(lines), 'end'];
    // A row's cells: A the row, temp8/temp9 its first cell (_bgbl/_bgbh + row * width).
    if (this.bg.rowp) {
      subroutines.push(...asm(['@_pfdrowp', 'sta temp8', 'lda #0', 'ldx #8', 'lsr temp8', '@_pfdrowp1', 'bcc _pfdrowp2', 'clc', `adc ${w}`,
        '@_pfdrowp2', 'ror', 'ror temp8', 'dex', 'bne _pfdrowp1', 'sta temp9', 'lda temp8', 'clc', `adc ${bl}`, 'sta temp8', 'lda temp9',
        `adc ${bh}`, 'sta temp9', 'rts']));
    }
    if (this.bg.areaClear) {
      const [x1, y1, x2, y2, result] = ['_pacx1', '_pacy1', '_pacx2', '_pacy2', '_pacr'].map(v);
      subroutines.push('@_bgareaclear', ...asm([
        'lda #1', `sta ${result}`, `lda ${cur}`, 'beq _bgac9',
        `lda ${x2}`, `cmp ${x1}`, 'bcs _bgac1', `ldx ${x1}`, `sta ${x1}`, `stx ${x2}`, '@_bgac1', `lda ${y2}`, `cmp ${y1}`, 'bcs _bgac2',
        `ldx ${y1}`, `sta ${y1}`, `stx ${y2}`, '@_bgac2', `lda ${x1}`, `cmp ${w}`, 'bcs _bgac9', `lda ${y1}`, `cmp ${h}`, 'bcs _bgac9',
        `lda ${w}`, 'sec', 'sbc #1', `cmp ${x2}`, 'bcs _bgac3', `sta ${x2}`, '@_bgac3', `lda ${h}`, 'sec', 'sbc #1', `cmp ${y2}`, 'bcs _bgac4',
        `sta ${y2}`, '@_bgac4', `lda ${y1}`, 'jsr _pfdrowp', `ldy ${x1}`, '@_bgac5', ...solidAt(), 'bne _bgac8', `cpy ${x2}`, 'iny',
        'bcc _bgac5', `lda ${y1}`, `cmp ${y2}`, 'bcs _bgac9', `inc ${y1}`, 'jmp _bgac4', '@_bgac8', 'lda #0', `sta ${result}`, '@_bgac9',
      ]), 'return');
    }
    if (this.bg.transition) subroutines.push(...this.transitionProgram(asm, setDirty));
    if (!this.bg.draw) return {subroutines, tables};

    const kinds = kindsUsed();
    const has = (kind) => kinds.has(kind);
    const queue = this.devVar('_pfq', QUEUE_RECORDS * RECORD);
    const work = this.devVar('_pfw', 10);
    const wk = (i) => `${work}+${i}`;
    const rec = (i) => (i ? `${queue}+${i}` : queue);
    const [count, started, speed, next, yieldVar, flushing, op, ch, x1, x2, y1, y2, steps] =
      ['_pfqn', '_pfst', '_pfspd', '_pfdpn', '_pfyld', '_pffl', '_pfop', '_pfch', '_pfx1', '_pfx2', '_pfy1', '_pfy2', '_pfcnt'].map(v);
    // (The pulses: the byte the blocks read, and each key's mask in it; a key no block reads is 0.)
    const read = this.flagFamilies.get('pfdp');
    const maskOf = (key) => (read && read.has(key) ? 1 << (read.get(key) % 8) : 0);
    const pulseByte = read && read.size ? /^(.*)\{\d\}$/.exec(this.flagBit('pfdp', [...read.keys()][0]))[1] : null;
    const pulses = !!pulseByte;

    // The steps of the frame, at its start: the pulses of the last frame's work moved to the byte the blocks read.
    subroutines.push('@_pfdframe', ...asm([
      ...(pulses ? [`lda ${next}`, `sta ${pulseByte}`, 'lda #0', `sta ${next}`] : []),
      `lda ${count}`, 'beq _pfdframe9',
      // (A gravity waiting for its next pass counts its frames down.)
      ...(has('gravity') ? [`lda ${started}`, 'beq _pfdframe1', `lda ${rec(0)}`, 'and #15', `cmp #${KIND.gravity}`, 'bne _pfdframe1', `lda ${wk(2)}`,
        'beq _pfdframe1', `dec ${wk(2)}`, 'bne _pfdframe9', '@_pfdframe1'] : []),
      `lda ${speed}`, 'bne _pfdframe2', `lda #${FAST_STEPS}`, '@_pfdframe2', `sta ${steps}`, 'lda #0', `sta ${yieldVar}`,
      '@_pfdframe3', 'jsr _pfdstep', `lda ${yieldVar}`, 'bne _pfdframe4', `lda ${count}`, 'beq _pfdframe4', `dec ${steps}`, 'bne _pfdframe3',
      '@_pfdframe4', ...setDirty, '@_pfdframe9',
    ]), 'return');
    // A block's record (in _pfin) into the queue; a full queue is drawn to the end first.
    subroutines.push('@_pfdsubmit', ...asm([
      `lda ${count}`, `cmp #${QUEUE_RECORDS}`, 'bcc _pfdsub1', 'lda #1', `sta ${flushing}`, '@_pfdsub0', 'jsr _pfdstep', `lda ${count}`,
      'bne _pfdsub0', `sta ${flushing}`, ...setDirty,
      '@_pfdsub1', `ldx ${count}`, 'lda _pfdoff,x', 'tax', 'ldy #0', '@_pfdsub2', `lda ${input()},y`, `sta ${queue},x`, 'inx', 'iny',
      `cpy #${RECORD}`, 'bne _pfdsub2', `inc ${count}`,
    ]), 'return');
    // Whether a record of the kind A is in the queue, from record X on: A 1, else 0.
    subroutines.push(...asm(['@_pfdhas', 'sta temp1', '@_pfdhas1', `cpx ${count}`, 'bcs _pfdhas2', 'lda _pfdoff,x', 'tay', `lda ${queue},y`,
      'and #15', 'cmp temp1', 'beq _pfdhas3', 'inx', 'jmp _pfdhas1', '@_pfdhas2', 'lda #0', 'rts', '@_pfdhas3', 'lda #1', 'rts']));
    // The record drawn has finished: its pulses, then the next one moves up.
    subroutines.push(...asm(['@_pfdend',
      ...(pulses && has('terrain') ? [`lda ${rec(0)}`, 'and #15', `cmp #${KIND.terrain}`, 'bne _pfdend1', `ldx ${rec(2)}`, 'lda _pfdsidem,x', `ora ${next}`,
        `sta ${next}`, `lda #${KIND.terrain}`, 'ldx #1', 'jsr _pfdhas', 'bne _pfdend2', `lda ${next}`, `ora #${maskOf('all')}`, `sta ${next}`,
        'jmp _pfdend2', '@_pfdend1'] : []),
      ...(pulses && has('gravity') && maskOf('grav') ? [`lda ${rec(0)}`, 'and #15', `cmp #${KIND.gravity}`, 'bne _pfdend2', `lda #${KIND.gravity}`,
        'ldx #1', 'jsr _pfdhas', 'bne _pfdend2', `lda ${next}`, `ora #${maskOf('grav')}`, `sta ${next}`] : []),
      '@_pfdend2', 'ldx #0', '@_pfdend3', `lda ${queue}+${RECORD},x`, `sta ${queue},x`, 'inx', `cpx #${(QUEUE_RECORDS - 1) * RECORD}`,
      'bne _pfdend3', `dec ${count}`, 'lda #0', `sta ${started}`, 'rts']));
    // Fill stop: the fills taken out of the queue (the one drawn too).
    subroutines.push('@_pfdfillstop', ...asm([
      'ldx #0', '@_pfdfs1', `cpx ${count}`, 'bcs _pfdfs9', 'lda _pfdoff,x', 'tay', `lda ${queue},y`, 'and #15', `cmp #${KIND.fill}`,
      'beq _pfdfs2', 'inx', 'jmp _pfdfs1',
      '@_pfdfs2', 'txa', 'bne _pfdfs3', `sta ${started}`, '@_pfdfs3', '@_pfdfs4', `lda ${queue}+${RECORD},y`, `sta ${queue},y`, 'iny',
      `cpy #${(QUEUE_RECORDS - 1) * RECORD}`, 'bcc _pfdfs4', `dec ${count}`, 'jmp _pfdfs1', '@_pfdfs9',
    ]), 'return');
    // A cell (temp8),y made what the record does to it (_pfop with the character _pfch); Y kept.
    subroutines.push(...asm(['@_pfdput', `lda ${op}`, 'beq _pfdput1', 'cmp #1', 'beq _pfdput2', ...solidAt(), 'bne _pfdput2',
      '@_pfdput1', `lda ${ch}`, 'sta (temp8),y', 'rts', '@_pfdput2', 'lda #0', 'sta (temp8),y', 'rts']));
    // The cells _pfx1 to _pfx2 of the row A; the cells _pfy1 to _pfy2 of the column _pfx1.
    subroutines.push(...asm(['@_pfdhspan', 'jsr _pfdrowp', `ldy ${x1}`, '@_pfdhs1', 'jsr _pfdput', `cpy ${x2}`, 'iny', 'bcc _pfdhs1', 'rts']));
    if (has('terrain')) {
      subroutines.push(...asm(['@_pfdvspan', `lda ${y1}`, 'jsr _pfdrowp', `ldy ${x1}`, `lda ${y1}`, 'sta temp7', '@_pfdvs1', 'jsr _pfdput',
        'lda temp7', `cmp ${y2}`, 'bcs _pfdvs2', 'inc temp7', 'clc', 'lda temp8', `adc ${w}`, 'sta temp8', 'bcc _pfdvs1', 'inc temp9',
        'jmp _pfdvs1', '@_pfdvs2', 'rts']));
    }
    // A step of the record drawn (the first): what it does and its tile, then its kind's step.
    const order = Object.keys(KIND).filter(has);
    subroutines.push(...asm(['@_pfdstep', `lda ${rec(0)}`, 'lsr', 'lsr', 'lsr', 'lsr', 'and #3', `sta ${op}`, `lda ${rec(1)}`, `sta ${ch}`,
      `lda ${rec(0)}`, 'and #15', ...order.flatMap((kind) => [`cmp #${KIND[kind]}`, `bne _pfdstep${KIND[kind]}`, `jmp _pfd${kind}`,
        `@_pfdstep${KIND[kind]}`]), 'jmp _pfdend']));
    // The area of the record cut to the map less the padding (numbers 2 to 5 the corners, in either order, 6 to 9 the padding left,
    // right, top and bottom): carry set when nothing is left.
    if (has('area') || has('gravity')) {
      subroutines.push(...asm(['@_pfdbox', `lda ${cur}`, 'beq _pfdbox9',
        `lda ${rec(4)}`, `cmp ${rec(2)}`, 'bcs _pfdbox1', `ldx ${rec(2)}`, `sta ${rec(2)}`, `stx ${rec(4)}`, '@_pfdbox1', `lda ${rec(5)}`, `cmp ${rec(3)}`,
        'bcs _pfdbox2', `ldx ${rec(3)}`, `sta ${rec(3)}`, `stx ${rec(5)}`,
        '@_pfdbox2', `lda ${w}`, 'sec', 'sbc #1', 'sec', `sbc ${rec(7)}`, 'bcc _pfdbox9', `cmp ${rec(4)}`, 'bcs _pfdbox3', `sta ${rec(4)}`,
        '@_pfdbox3', `lda ${rec(2)}`, `cmp ${rec(6)}`, 'bcs _pfdbox4', `lda ${rec(6)}`, `sta ${rec(2)}`, '@_pfdbox4', `lda ${rec(4)}`, `cmp ${rec(2)}`,
        'bcc _pfdbox9',
        `lda ${h}`, 'sec', 'sbc #1', 'sec', `sbc ${rec(9)}`, 'bcc _pfdbox9', `cmp ${rec(5)}`, 'bcs _pfdbox5', `sta ${rec(5)}`,
        '@_pfdbox5', `lda ${rec(3)}`, `cmp ${rec(8)}`, 'bcs _pfdbox6', `lda ${rec(8)}`, `sta ${rec(3)}`, '@_pfdbox6', `lda ${rec(5)}`, `cmp ${rec(3)}`,
        'bcc _pfdbox9', 'clc', 'rts', '@_pfdbox9', 'sec', 'rts']));
    }
    // An area a row a step (W0 the row). A centered one (bit 6) has its corners worked out first (the extra cell of an even size to the
    // right and below), a straight line (bit 7) its other end.
    if (has('area')) {
      // (The corners of one side: the middle in number m, the size in number m + 2.)
      const centered = (m, label) => [`lda ${rec(m + 2)}`, 'lsr', 'sta temp1', `lda ${rec(m + 2)}`, 'sec', 'sbc #1', 'lsr', 'sta temp2', `lda ${rec(m)}`,
        'sec', 'sbc temp2', `bcs ${label}a`, 'lda #0', `@${label}a`, 'sta temp3', `lda ${rec(m)}`, 'clc', 'adc temp1', `bcc ${label}b`, 'lda #255',
        `@${label}b`, `sta ${rec(m + 2)}`, 'lda temp3', `sta ${rec(m)}`];
      subroutines.push(...asm(['@_pfdarea', `lda ${started}`, 'bne _pfdarea5', 'lda #1', `sta ${started}`, `lda ${rec(0)}`, 'and #$C0',
        'beq _pfdarea4', `lda ${rec(0)}`, 'bmi _pfdarea2',
        `lda ${rec(4)}`, 'beq _pfdarea9', `lda ${rec(5)}`, 'beq _pfdarea9', ...centered(2, '_pfdareax'), ...centered(3, '_pfdareay'),
        'jmp _pfdarea4',
        '@_pfdarea2', `lda ${rec(4)}`, 'beq _pfdarea9', 'sec', 'sbc #1', 'sta temp1', `lda ${rec(5)}`, 'bne _pfdarea3', `lda ${rec(2)}`, 'clc',
        'adc temp1', 'bcc _pfdarea2a', 'lda #255', '@_pfdarea2a', `sta ${rec(4)}`, `lda ${rec(3)}`, `sta ${rec(5)}`, 'jmp _pfdarea3b',
        '@_pfdarea3', `lda ${rec(3)}`, 'clc', 'adc temp1', 'bcc _pfdarea3a', 'lda #255', '@_pfdarea3a', `sta ${rec(5)}`, `lda ${rec(2)}`, `sta ${rec(4)}`,
        '@_pfdarea3b', 'lda #0', `sta ${rec(6)}`, `sta ${rec(7)}`, `sta ${rec(8)}`, `sta ${rec(9)}`,
        '@_pfdarea4', 'jsr _pfdbox', 'bcs _pfdarea9', `lda ${rec(3)}`, `sta ${wk(0)}`,
        '@_pfdarea5', `lda ${rec(2)}`, `sta ${x1}`, `lda ${rec(4)}`, `sta ${x2}`, `lda ${wk(0)}`, 'jsr _pfdhspan', `lda ${wk(0)}`, `cmp ${rec(5)}`,
        'bcs _pfdarea9', `inc ${wk(0)}`, 'rts', '@_pfdarea9', 'jmp _pfdend']));
    }
    // A line a cell a step (Bresenham's): W0 and W1 the cell, W2 and W3 the distances, W4 and W5 the steps (1 or -1), W6/W7 the error.
    if (has('line')) {
      const distance = (a, b, d, s, label) => [`lda ${rec(b)}`, 'sec', `sbc ${rec(a)}`, `bcs ${label}a`, 'eor #$FF', 'adc #1', 'ldx #$FF',
        `bne ${label}b`, `@${label}a`, 'ldx #1', `@${label}b`, `sta ${wk(d)}`, `stx ${wk(s)}`];
      subroutines.push(...asm(['@_pfdline', `lda ${started}`, 'bne _pfdline1', 'lda #1', `sta ${started}`, `lda ${rec(2)}`, `sta ${wk(0)}`,
        `lda ${rec(3)}`, `sta ${wk(1)}`, ...distance(2, 4, 2, 4, '_pfdlinex'), ...distance(3, 5, 3, 5, '_pfdliney'), `lda ${wk(2)}`, 'sec',
        `sbc ${wk(3)}`, `sta ${wk(6)}`, 'lda #0', 'sbc #0', `sta ${wk(7)}`,
        '@_pfdline1', `lda ${cur}`, 'beq _pfdline2', `lda ${wk(0)}`, `cmp ${w}`, 'bcs _pfdline2', `lda ${wk(1)}`, `cmp ${h}`, 'bcs _pfdline2',
        `lda ${wk(0)}`, `sta ${x1}`, `sta ${x2}`, `lda ${wk(1)}`, 'jsr _pfdhspan',
        '@_pfdline2', `lda ${wk(0)}`, `cmp ${rec(4)}`, 'bne _pfdline3', `lda ${wk(1)}`, `cmp ${rec(5)}`, 'bne _pfdline3', 'jmp _pfdend',
        '@_pfdline3', `lda ${wk(6)}`, 'asl', 'sta temp1', `lda ${wk(7)}`, 'rol', 'sta temp2',
        // (Across when 2 * error + the distance down is above 0.)
        'lda temp1', 'clc', `adc ${wk(3)}`, 'sta temp3', 'lda temp2', 'adc #0', 'bmi _pfdline4', 'ora temp3', 'beq _pfdline4',
        `lda ${wk(6)}`, 'sec', `sbc ${wk(3)}`, `sta ${wk(6)}`, `lda ${wk(7)}`, 'sbc #0', `sta ${wk(7)}`, `lda ${wk(0)}`, 'clc', `adc ${wk(4)}`, `sta ${wk(0)}`,
        // (Down when 2 * error is below the distance across.)
        '@_pfdline4', 'lda temp1', 'sec', `sbc ${wk(2)}`, 'lda temp2', 'sbc #0', 'bpl _pfdline5', `lda ${wk(6)}`, 'clc', `adc ${wk(2)}`, `sta ${wk(6)}`,
        `lda ${wk(7)}`, 'adc #0', `sta ${wk(7)}`, `lda ${wk(1)}`, 'clc', `adc ${wk(5)}`, `sta ${wk(1)}`, '@_pfdline5', 'rts']));
    }
    // A circle a row a step: W0 the row from the top of it (0 to W2, twice W1, the rows either side of the middle). Kept round (bit 6):
    // when a tile is narrower than it is tall the rows are wider (the half width times `widen`), when it is wider the circle has twice
    // the rows (`taller`).
    if (has('circle')) {
      // (A tile's width over its height on the screen: a color clock is two lines wide.)
      const aspect = (data.clocks * 2) / this.options.zoneHeight;
      const widen = aspect < 1 ? Math.round(Math.log2(1 / aspect)) : 0;
      const taller = aspect > 1;
      subroutines.push(...asm(['@_pfdcircle', `lda ${started}`, 'bne _pfdcirc2', 'lda #1', `sta ${started}`, `lda ${cur}`, 'bne _pfdcirc0',
        'jmp _pfdend', '@_pfdcirc0', `lda ${rec(4)}`, 'cmp #16', 'bcc _pfdcirc1', 'lda #15', `sta ${rec(4)}`, '@_pfdcirc1',
        ...(taller ? [`bit ${rec(0)}`, 'bvc _pfdcirc1a', 'asl', '@_pfdcirc1a'] : []), `sta ${wk(1)}`, 'asl', `sta ${wk(2)}`, 'lda #0', `sta ${wk(0)}`,
        // (The row: the middle + W0 - W1, left out when it is above the map or in the padding.)
        '@_pfdcirc2', `lda ${rec(3)}`, 'clc', `adc ${wk(0)}`, 'sta temp1', 'lda #0', 'adc #0', 'sta temp2', 'lda temp1', 'sec', `sbc ${wk(1)}`, 'sta temp1',
        'lda temp2', 'sbc #0', 'bne _pfdcirc8', 'lda temp1', `cmp ${rec(7)}`, 'bcc _pfdcirc8', `lda ${h}`, 'sec', 'sbc #1', 'sec', `sbc ${rec(8)}`,
        'bcc _pfdcirc8', 'cmp temp1', 'bcc _pfdcirc8',
        // (Its half width from the table, by the radius and the rows from the middle.)
        `lda ${wk(0)}`, 'sec', `sbc ${wk(1)}`, 'bcs _pfdcirc3', 'eor #$FF', 'adc #1', '@_pfdcirc3',
        ...(taller ? [`bit ${rec(0)}`, 'bvc _pfdcirc3a', 'lsr', '@_pfdcirc3a'] : []),
        'sta temp2', `lda ${rec(4)}`, 'asl', 'asl', 'asl', 'asl', 'ora temp2', 'tax', 'lda _pfcirc,x',
        ...(widen ? [`bit ${rec(0)}`, 'bvc _pfdcirc4', ...Array(widen).fill('asl'), '@_pfdcirc4'] : []), 'sta temp3',
        `lda ${rec(2)}`, 'sec', 'sbc temp3', 'bcs _pfdcirc5', 'lda #0', '@_pfdcirc5', `cmp ${rec(5)}`, 'bcs _pfdcirc6', `lda ${rec(5)}`, '@_pfdcirc6',
        `sta ${x1}`, `lda ${rec(2)}`, 'clc', 'adc temp3', 'bcc _pfdcirc7', 'lda #255', '@_pfdcirc7', `sta ${x2}`, `lda ${w}`, 'sec', 'sbc #1', 'sec',
        `sbc ${rec(6)}`, 'bcc _pfdcirc8', `cmp ${x2}`, 'bcs _pfdcirc7a', `sta ${x2}`, '@_pfdcirc7a', `lda ${x2}`, `cmp ${x1}`, 'bcc _pfdcirc8',
        'lda temp1', 'jsr _pfdhspan',
        '@_pfdcirc8', `lda ${wk(0)}`, `cmp ${wk(2)}`, 'bcs _pfdcirc9', `inc ${wk(0)}`, 'rts', '@_pfdcirc9', 'jmp _pfdend']));
      tables.push('@_pfcirc', ...Array.from({length: 16}, (_, i) => `.byte ${circleHalfWidths().slice(i * 16, i * 16 + 16).join(',')}`));
    }
    // A fill a row a step: a place is taken from the list; the cells joined to it on its row that the fill changes (W9: 1 when it
    // fills the cells that are not solid, 0 when it erases the solid ones) are changed, W2 to W3; the rows above and below get a place
    // for each run of such cells under them.
    if (has('fill')) {
      const [sx, sy2, sn] = [this.devVar('_pfsx', FILL_SEEDS), this.devVar('_pfsy', FILL_SEEDS), v('_pfsn')];
      subroutines.push(...asm(['@_pfdmatch', ...solidAt(), `eor ${wk(9)}`, 'rts']));
      subroutines.push(...asm(['@_pfdseedrow', `sta ${wk(4)}`, 'jsr _pfdrowp', `ldy ${wk(2)}`, 'lda #0', `sta ${wk(5)}`,
        '@_pfdsr1', 'jsr _pfdmatch', 'beq _pfdsr2', `lda ${wk(5)}`, 'bne _pfdsr3', 'lda #1', `sta ${wk(5)}`, `ldx ${sn}`, `cpx #${FILL_SEEDS}`,
        'bcs _pfdsr3', 'tya', `sta ${sx},x`, `lda ${wk(4)}`, `sta ${sy2},x`, `inc ${sn}`, 'jmp _pfdsr3', '@_pfdsr2', 'lda #0', `sta ${wk(5)}`,
        '@_pfdsr3', `cpy ${wk(3)}`, 'iny', 'bcc _pfdsr1', 'rts']));
      subroutines.push(...asm(['@_pfdfill', `lda ${started}`, 'bne _pfdfill1', 'lda #1', `sta ${started}`, `lda ${cur}`, 'beq _pfdfill9',
        `lda ${rec(2)}`, `cmp ${w}`, 'bcs _pfdfill9', `lda ${rec(3)}`, `cmp ${h}`, 'bcs _pfdfill9', `lda ${op}`, 'eor #1', 'and #1', `sta ${wk(9)}`,
        // (A fill with a tile that is not solid would find the cells it filled again: it does nothing.)
        'beq _pfdfill0', `lda ${ch}`, ...toTile, 'tax', 'lda _tilesolid,x', 'beq _pfdfill9', '@_pfdfill0',
        `lda ${rec(2)}`, `sta ${sx}`, `lda ${rec(3)}`, `sta ${sy2}`, 'lda #1', `sta ${sn}`,
        '@_pfdfill1', `lda ${sn}`, 'bne _pfdfill2', '@_pfdfill9', 'jmp _pfdend',
        '@_pfdfill2', `dec ${sn}`, `ldx ${sn}`, `lda ${sx},x`, `sta ${wk(0)}`, `lda ${sy2},x`, `sta ${wk(1)}`, 'jsr _pfdrowp', `ldy ${wk(0)}`,
        'jsr _pfdmatch', 'beq _pfdfill8',
        '@_pfdfill3', 'cpy #0', 'beq _pfdfill4', 'dey', 'jsr _pfdmatch', 'bne _pfdfill3', 'iny', '@_pfdfill4', `sty ${wk(2)}`, `ldy ${wk(0)}`,
        '@_pfdfill5', 'iny', `cpy ${w}`, 'bcs _pfdfill6', 'jsr _pfdmatch', 'bne _pfdfill5', '@_pfdfill6', 'dey', `sty ${wk(3)}`,
        `lda ${wk(2)}`, `sta ${x1}`, `lda ${wk(3)}`, `sta ${x2}`, `lda ${wk(1)}`, 'jsr _pfdhspan',
        `lda ${wk(1)}`, 'beq _pfdfill7', 'sec', 'sbc #1', 'jsr _pfdseedrow', '@_pfdfill7', `lda ${wk(1)}`, 'clc', 'adc #1', `cmp ${h}`,
        'bcs _pfdfill8', 'jsr _pfdseedrow', '@_pfdfill8', 'rts']));
    }
    // A terrain a position a step (see the Generate terrain block): W0 the position along the edge, W1 the height there, W2 the way it is
    // heading (1 deeper), W3 the positions an overhang or a cave goes on for, W4 which (1 an overhang, 2 a cave), W5 the overhang's
    // height, W6 the height at the start, W7 the positions, W8 the depth the map has. (_pfdtspan: the depths temp1 to temp2 at the
    // position, from the side's edge.)
    if (has('terrain')) {
      const random = 'jsr randomize';
      subroutines.push(...asm(['@_pfdtspan', `lda ${rec(2)}`, 'cmp #2', 'bcs _pfdts2', `lda ${wk(0)}`, `sta ${x1}`, `lda ${rec(2)}`, 'bne _pfdts1',
        `lda ${h}`, 'sec', 'sbc #1', 'sec', 'sbc temp2', `sta ${y1}`, `lda ${h}`, 'sec', 'sbc #1', 'sec', 'sbc temp1', `sta ${y2}`, 'jmp _pfdvspan',
        '@_pfdts1', 'lda temp1', `sta ${y1}`, 'lda temp2', `sta ${y2}`, 'jmp _pfdvspan',
        '@_pfdts2', 'bne _pfdts3', 'lda temp1', `sta ${x1}`, 'lda temp2', `sta ${x2}`, `lda ${wk(0)}`, 'jmp _pfdhspan',
        '@_pfdts3', `lda ${w}`, 'sec', 'sbc #1', 'sec', 'sbc temp2', `sta ${x1}`, `lda ${w}`, 'sec', 'sbc #1', 'sec', 'sbc temp1', `sta ${x2}`,
        `lda ${wk(0)}`, 'jmp _pfdhspan']));
      subroutines.push(...asm(['@_pfdterrain', `lda ${started}`, 'bne _pfdter2', 'lda #1', `sta ${started}`, `lda ${cur}`, 'bne _pfdter0',
        'jmp _pfdend',
        '@_pfdter0', `lda ${rec(2)}`, 'and #3', `sta ${rec(2)}`, 'cmp #2', 'bcs _pfdter0a', `lda ${w}`, `sta ${wk(7)}`, `lda ${h}`, `sta ${wk(8)}`,
        'jmp _pfdter0b', '@_pfdter0a', `lda ${h}`, `sta ${wk(7)}`, `lda ${w}`, `sta ${wk(8)}`,
        '@_pfdter0b', `lda ${rec(4)}`, `cmp ${wk(8)}`, 'bcc _pfdter1', `lda ${wk(8)}`, `sta ${rec(4)}`, '@_pfdter1', `lda ${rec(3)}`, `cmp ${rec(4)}`,
        'bcc _pfdter1a', `lda ${rec(4)}`, `sta ${rec(3)}`, '@_pfdter1a', `lda ${rec(3)}`, 'clc', `adc ${rec(4)}`, 'ror', `sta ${wk(1)}`, `sta ${wk(6)}`,
        random, 'and #1', `sta ${wk(2)}`, 'lda #0', `sta ${wk(0)}`, `sta ${wk(3)}`, `sta ${wk(4)}`,
        '@_pfdter2', `lda ${wk(0)}`, `cmp ${wk(7)}`, 'bcc _pfdter3', 'jmp _pfdend',
        // (The height: from a random 0 to 7, 0 turns it round, up to twice the roughness moves it a cell.)
        '@_pfdter3', `lda ${wk(0)}`, 'bne _pfdter3a', 'jmp _pfdter6', '@_pfdter3a', random, 'and #7', 'bne _pfdter4', `lda ${wk(2)}`, 'eor #1',
        `sta ${wk(2)}`, 'jmp _pfdter5', '@_pfdter4', 'sta temp1', `lda ${rec(5)}`, 'asl', 'cmp temp1', 'bcc _pfdter5', `lda ${wk(2)}`, 'beq _pfdter4a',
        `inc ${wk(1)}`, 'jmp _pfdter5', '@_pfdter4a', `lda ${wk(1)}`, 'beq _pfdter5', `dec ${wk(1)}`,
        '@_pfdter5', `lda ${wk(1)}`, `cmp ${rec(4)}`, 'bcc _pfdter5a', `lda ${rec(4)}`, `sta ${wk(1)}`, 'lda #0', `sta ${wk(2)}`,
        '@_pfdter5a', `lda ${rec(3)}`, `cmp ${wk(1)}`, 'bcc _pfdter5b', `sta ${wk(1)}`, 'lda #1', `sta ${wk(2)}`,
        // (Tile: near the end it heads back to the height it started at.)
        '@_pfdter5b', `lda ${rec(6)}`, 'bpl _pfdter6', `lda ${wk(1)}`, 'sec', `sbc ${wk(6)}`, 'bcs _pfdter5c', 'eor #$FF', 'adc #1', '@_pfdter5c',
        'sta temp1', `lda ${wk(7)}`, 'sec', `sbc ${wk(0)}`, 'sec', 'sbc #1', 'cmp temp1', 'beq _pfdter5d', 'bcs _pfdter6', '@_pfdter5d',
        `lda ${wk(1)}`, `cmp ${wk(6)}`, 'beq _pfdter6', 'bcc _pfdter5e', `dec ${wk(1)}`, 'lda #0', `sta ${wk(2)}`, 'jmp _pfdter6',
        '@_pfdter5e', `inc ${wk(1)}`, 'lda #1', `sta ${wk(2)}`,
        // (An overhang or a cave going on, or one starting.)
        '@_pfdter6', `lda ${wk(3)}`, 'beq _pfdter6a', `dec ${wk(3)}`, 'jmp _pfdter8', '@_pfdter6a', 'lda #0', `sta ${wk(4)}`, random, 'and #15',
        'sta temp1', `lda ${rec(6)}`, 'and #15', 'beq _pfdter7', 'sta temp2', 'asl', 'adc temp2', 'cmp temp1', 'bcc _pfdter7', 'beq _pfdter7',
        `lda ${wk(2)}`, 'bne _pfdter7', `lda ${wk(1)}`, 'cmp #4', 'bcc _pfdter7', 'lda #1', `sta ${wk(4)}`, `lda ${wk(1)}`, `sta ${wk(5)}`,
        'jmp _pfdter7b',
        '@_pfdter7', `lda ${rec(6)}`, 'lsr', 'lsr', 'lsr', 'lsr', 'and #7', 'beq _pfdter8', 'asl', 'asl', 'cmp temp1', 'bcc _pfdter8', 'beq _pfdter8',
        `lda ${wk(1)}`, 'cmp #8', 'bcc _pfdter8', 'lda #2', `sta ${wk(4)}`,
        '@_pfdter7b', random, 'and #3', 'clc', 'adc #1', `sta ${wk(3)}`,
        // (The column: the ground from the edge to the height, a cave's gap left out, an overhang's ledge over it.)
        '@_pfdter8', `lda ${wk(1)}`, 'beq _pfdter9', `lda ${wk(4)}`, 'cmp #2', 'bne _pfdter8b',
        `lda ${wk(1)}`, 'lsr', 'lsr', 'bne _pfdter8a', 'lda #1', '@_pfdter8a', 'sta temp3', `lda ${wk(1)}`, 'sec', 'sbc temp3', 'lsr', 'sta temp4',
        'beq _pfdter8c', 'lda #0', 'sta temp1', 'ldx temp4', 'dex', 'stx temp2', 'jsr _pfdtspan', '@_pfdter8c', 'lda temp4', 'clc', 'adc temp3',
        'sta temp1', `lda ${wk(1)}`, 'sec', 'sbc #1', 'sta temp2', 'cmp temp1', 'bcc _pfdter9', 'jsr _pfdtspan', 'jmp _pfdter9',
        '@_pfdter8b', 'lda #0', 'sta temp1', `lda ${wk(1)}`, 'sec', 'sbc #1', 'sta temp2', 'jsr _pfdtspan',
        '@_pfdter9', `lda ${wk(4)}`, 'cmp #1', 'bne _pfdter9b', `lda ${wk(5)}`, `cmp ${wk(1)}`, 'beq _pfdter9b', 'bcc _pfdter9b', 'sec', 'sbc #1',
        'sta temp2', 'lsr', 'lsr', 'lsr', 'lsr', 'sta temp1', 'lda temp2', 'sec', 'sbc temp1', 'sta temp1', 'jsr _pfdtspan',
        '@_pfdter9b', `inc ${wk(0)}`, 'rts']));
      if (pulses) tables.push('@_pfdsidem', `.byte ${[0, 1, 2, 3].map((side) => maskOf(`side${side}`)).join(',')}`);
    }
    // Gravity a row a step, from the row over the bottom of the area up (W0): a solid cell over one that is not moves down a row
    // (the two change places); W1 whether one moved in the pass. A pass that moved none ends it; else the next starts after its frames
    // (number 1; W2 counts them down at the start of the frames, see _pfdframe) or at once when the queue is drawn to the end.
    if (has('gravity')) {
      subroutines.push(...asm(['@_pfdgravity', `lda ${started}`, 'bne _pfdgr1', 'lda #1', `sta ${started}`, 'jsr _pfdbox', 'bcs _pfdgr9',
        `lda ${rec(5)}`, `cmp ${rec(3)}`, 'beq _pfdgr9', 'sec', 'sbc #1', `sta ${wk(0)}`, 'lda #0', `sta ${wk(1)}`, `sta ${wk(2)}`,
        '@_pfdgr1', `lda ${wk(0)}`, 'jsr _pfdrowp', 'lda temp8', 'clc', `adc ${w}`, 'sta temp6', 'lda temp9', 'adc #0', 'sta temp7', `ldy ${rec(2)}`,
        '@_pfdgr2', ...solidAt(), 'beq _pfdgr3', ...solidAt('temp6'), 'bne _pfdgr3', 'lda (temp6),y', 'pha', 'lda (temp8),y', 'sta (temp6),y',
        'pla', 'sta (temp8),y', 'lda #1', `sta ${wk(1)}`, '@_pfdgr3', `cpy ${rec(4)}`, 'iny', 'bcc _pfdgr2',
        `lda ${wk(0)}`, `cmp ${rec(3)}`, 'beq _pfdgr4', `dec ${wk(0)}`, 'rts',
        '@_pfdgr4', `lda ${wk(1)}`, 'beq _pfdgr9', 'lda #0', `sta ${wk(1)}`, `lda ${rec(5)}`, 'sec', 'sbc #1', `sta ${wk(0)}`, `lda ${rec(1)}`,
        'beq _pfdgr5', `ldx ${flushing}`, 'bne _pfdgr5', `sta ${wk(2)}`, 'lda #1', `sta ${yieldVar}`, '@_pfdgr5', 'rts', '@_pfdgr9', 'jmp _pfdend']));
    }
    tables.push('@_pfdoff', `.byte ${Array.from({length: QUEUE_RECORDS}, (_, i) => i * RECORD).join(',')}`);
    return {subroutines, tables};
  };

  // The transition (see background_transition): _bgtr the background coming in (0 none), _bgtd its way (0 up: its rows come in at the
  // bottom from its top; 1 down: at the top from its bottom), _bgtk the rows in so far. A Playfield scroll its way brings a row more in;
  // the other way waits. The rows are not moved in RAM (the game's code runs while the screen is shown, and the display reads the cells
  // where they are): the frame's drawing (_bgframefull) takes each row of the screen from the map shown or from the other background's
  // map, as far as the transition has gone. Once it has the rows shown it is the background shown, at its top (up) or its bottom
  // (down); _bgtq: the frame drawn with all of them in has been.
  B.transitionProgram = function(asm, setDirty) {
    const [cur, w, h, bl, bh, sy, nw, tr, td, tk, tq, r, tx] = ['_bgcur', '_bgw', '_bgh', '_bgbl', '_bgbh', '_bgsy', '_bgnew', '_bgtr', '_bgtd',
      '_bgtk', '_bgtq', '_bgr', '_bgtx'].map(v);
    const rows = this.backgroundData().rows;
    // (The rows shown in A: the map's height, at most the screen's rows.)
    const shown = (label) => [`lda ${h}`, `cmp #${rows}`, `bcc ${label}`, `lda #${rows}`, `@${label}`];
    return [
      '@_bgtrup', ...asm([`lda ${tr}`, 'bne _bgtrup1', 'jmp ._bgdown', '@_bgtrup1', `lda ${td}`, 'beq _bgtrstep', 'rts']),
      '@_bgtrdown', ...asm([`lda ${tr}`, 'bne _bgtrdn1', 'jmp ._bgup', '@_bgtrdn1', `lda ${td}`, 'bne _bgtrstep', 'rts',
        // A step: a row more in, drawn with the next frame.
        '@_bgtrstep', `lda ${cur}`, 'bne _bgtrs1', `sta ${tr}`, 'rts', '@_bgtrs1', ...shown('_bgtrs2'), `cmp ${tk}`, 'beq _bgtrs9', 'bcc _bgtrs9',
        `inc ${tk}`, ...setDirty, '@_bgtrs9', 'rts']),
      // Each frame, first thing: a frame after the frame drawn with all the rows in, the background coming in is the one shown, its view at
      // its top (up) or its bottom (down). (The rows drawn then are all of its map in the ROM, so its cells being copied into RAM by
      // _bgselect does not change the frame being shown.)
      '@_bgtrframe', ...asm([`lda ${tr}`, 'beq _bgtrf9', ...shown('_bgtrf1'), `cmp ${tk}`, 'beq _bgtrf2', 'bcs _bgtrf9', '@_bgtrf2', `lda ${tq}`,
        'bne _bgtrf3', `inc ${tq}`, 'rts',
        '@_bgtrf3', `lda ${tr}`, `sta ${nw}`, 'lda #0', `sta ${tr}`, `sta ${tq}`, `lda ${td}`, 'pha', 'jsr ._bgselect', 'pla', 'beq _bgtrf9',
        `lda ${h}`, 'sec', `sbc #${rows}`, 'bcs _bgtrf4', 'lda #0', '@_bgtrf4', `sta ${sy}`, '@_bgtrf9']), 'return',
      // The first cell drawn of the screen's row _bgr while a background comes in (see _bgframefull in b7800/background.js), in temp6/temp7.
      // Up: the rows shown less those in, the map shown's from _bgtk rows under the view's top; then the other background's from its
      // first. Down: the other's, from its last rows; then the map shown's from the view's top. (temp1/temp2 the map's cells, temp3 its
      // width, temp4 the row of it, temp5 the rows shown.)
      ...asm(['@_bgtrrowp', ...shown('_bgtrp0'), 'sta temp5', `ldx ${tr}`, `lda ${td}`, 'bne _bgtrp3',
        'lda temp5', 'sec', `sbc ${tk}`, 'sta temp4', `lda ${r}`, 'cmp temp4', 'bcs _bgtrp2', 'clc', `adc ${tk}`, 'clc', `adc ${sy}`, 'jmp _bgtrp5',
        '@_bgtrp2', 'sec', 'sbc temp4', 'jmp _bgtrp6',
        '@_bgtrp3', `lda ${r}`, `cmp ${tk}`, 'bcs _bgtrp4', 'clc', 'adc _bghgt,x', 'sec', `sbc ${tk}`, 'jmp _bgtrp6',
        '@_bgtrp4', 'sec', `sbc ${tk}`, 'clc', `adc ${sy}`,
        '@_bgtrp5', 'sta temp4', `lda ${w}`, 'sta temp3', `lda ${bl}`, 'sta temp1', `lda ${bh}`, 'sta temp2', 'jmp _bgtrp7',
        '@_bgtrp6', 'sta temp4', 'lda _bgwid,x', 'sta temp3', 'lda _bgptrlo,x', 'sta temp1', 'lda _bgptrhi,x', 'sta temp2',
        '@_bgtrp7', 'lda #0', 'ldx #8', 'lsr temp4', '@_bgtrp8', 'bcc _bgtrp9', 'clc', 'adc temp3', '@_bgtrp9', 'ror', 'ror temp4', 'dex',
        'bne _bgtrp8', 'sta temp7', 'lda temp4', 'clc', 'adc temp1', 'sta temp6', 'lda temp7', 'adc temp2', 'sta temp7', 'lda temp6', 'clc',
        `adc ${tx}`, 'sta temp6', 'bcc _bgtrp10', 'inc temp7', '@_bgtrp10', 'rts']),
    ];
  };
};
