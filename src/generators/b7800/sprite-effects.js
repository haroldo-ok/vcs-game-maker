'use strict';

// The sprite effects of an Atari 7800 project (the sprites themselves: b7800/sprites.js): animation pause and play, copies (the 2600's
// player size: 2 or 3 copies; double and quad width are not on the 7800 yet), edge masking (nothing to do: the 7800 always cuts a sprite
// off at the screen's edges), scroll with playfield, ROM noise, the color fade and rainbow colors; and the color fades and rainbow of
// the playfield (see colorEffectsProgram).
//
// The bits of a sprite's _sprs past the four of sprites.js: 4 its animation is paused, 5 it moves with the playfield's up and down
// scrolling, 6 it shows ROM noise, 7 the noise's offset is the frame counter. _sprz is a sprite's copies (the 2600's size code: 1 two
// close, 2 two medium, 3 three close, 4 two wide, 6 three medium; a missile has its player's). ROM noise: _sprno the offset, _sprnh the
// zones it is tall.
//
// The color blocks change the colors of the palette the sprite is drawn in (a 7800 sprite takes its colors from a palette, so all that is
// drawn in that palette changes with it). _palcol keeps the 24 colors of the palettes (the color registers cannot be read), set from the
// project's palettes at the start. Each frame, first thing (_sprcolors, before the screen is drawn), a fade moves the luminance of the
// palette's three colors a step toward the target's in the target's hue, as the text's fade does, and rainbow colors sets them from its
// range (three colors on from the offset), or from the bytes of the ROM when the range is all colors.
import {rainbowColor, rainbowRangeOf} from '../bbasic/rainbow-range';
import {FORMATS_7800, palettes7800Of} from '../../utils/sprite-7800';
import {isIdMode} from '../../blocks/name-or-id';

const PAUSED = 16;
const FOLLOW = 32;
const NOISE = 64;
const NOISE_FRAME = 128;
// A fade: the frames given over this are the frames a step takes; a step moves the luminance this much (as the text's fade).
const FADE_STEPS = 4;
const FADE_INCREMENT = 4;
// ROM noise and the rainbow read the program's code from $8000 on: pages $80 to $8F, which the DMA holes leave alone. The lines of ROM
// noise in the zone under its last whole one read from the block of NOISE_LAST_16 (zones of 16 lines) or NOISE_LAST_8 (8 lines): ROM
// whose pages just below are in a hole ($E000 is the graphics, $9000 code).
const NOISE_PAGE = '$80';
const NOISE_LAST_16 = '$E0';
const NOISE_LAST_8 = '$90';
// A ramp of rainbow colors is repeated to fill this many bytes (a whole number of ramps), so the offset is taken modulo it in a step or two.
const RAMP_BYTES = 252;
// The most zones ROM noise is tall.
const NOISE_ZONES = 4;

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name) => B.valueToCode(block, name, B.ORDER_NONE);
  const v = (name) => B.devVar(name);
  const at = (table, index) => `${v(table)}[${index}]`;
  // ("byte{bit}" of B.flagBit as the byte and the bit's mask, for asm.)
  const bitParts = (flag) => {
    const [, byte, bit] = /^(.*)\{(\d+)\}$/.exec(flag);
    return {byte, mask: 1 << Number(bit)};
  };
  const setFlag = (flag, on) => `${flag} = ${on ? 1 : 0}`;

  // ---------------------------------------------------------------- Pause, copies, masking
  forBlock['sprite_player_animation_playback'] = function(block) {
    const state = at('_sprs', B.spriteOfBlock(block));
    B.spritePlayback = true;
    return block.getFieldValue('STATE') === 'pause' ? `${state} = ${state} | ${PAUSED}\n` : `${state} = ${state} & ${255 - PAUSED}\n`;
  };
  forBlock['sprite_player_size'] = function(block) {
    const sprite = B.spriteOfBlock(block);
    const code = parseInt(String(block.getFieldValue('SIZE') || '0').replace('$', ''), 16) & 7;
    if (code === 5 || code === 7) throw new Error(`"${block.toString(40)}": double and quad width are not on the Atari 7800 yet`);
    B.spriteSize = true;
    return `${at('_sprz', sprite)} = ${code}\n`;
  };
  // (The 7800 draws nothing past the screen's edges: a sprite is always cut off there.)
  forBlock['sprite_player_mask'] = () => '';

  // ---------------------------------------------------------------- Scroll with playfield
  const objectSlotOf = (block) => B.slotOfName(block, block.getFieldValue('OBJECT'));
  forBlock['sprite_scroll_with_playfield_set'] = function(block) {
    const state = at('_sprs', objectSlotOf(block));
    const code = value(block, 'VALUE') || '0';
    const literal = B.literalOf(code);
    if (literal !== null) return literal ? `${state} = ${state} | ${FOLLOW}\n` : `${state} = ${state} & ${255 - FOLLOW}\n`;
    const input = block.getInputTargetBlock('VALUE');
    const skip = B.newLabel('follow');
    const lines = [`${state} = ${state} & ${255 - FOLLOW}`];
    if (input && B.isBooleanBlock(input)) B.jumpIf(input, skip, false, lines);
    else lines.push(`if ${code} = 0 then goto ${skip}`);
    lines.push(`${state} = ${state} | ${FOLLOW}`, `@${skip}`);
    return lines.join('\n') + '\n';
  };
  forBlock['sprite_scroll_with_playfield_get'] = function(block) {
    const held = B.preambleResult();
    return [[`${held} = ${at('_sprs', objectSlotOf(block))} & ${FOLLOW}`, `if ${held} then ${held} = 1`, held].join('\n'), B.ORDER_ATOMIC];
  };
  // The lines of a Playfield scroll up or down block (b7800/background.js) around its steps: the sprites that follow move as far as
  // the view did.
  B.scrollFollowLines = function(steps) {
    return [`${v('_sfoy')} = ${v('_bgsy')}`, ...steps, 'gosub _sprfollow'];
  };

  // ---------------------------------------------------------------- ROM noise
  forBlock['sprite_player_rom_noise'] = function(block) {
    const sprite = B.spriteOfBlock(block);
    B.spriteNoise = true;
    const state = at('_sprs', sprite);
    const zone = B.options.zoneHeight;
    const lines = [];
    // (No offset: the frame counter, each frame, as the 2600's shimmering pattern.)
    if (block.getInputTargetBlock('OFFSET')) {
      lines.push(`${at('_sprno', sprite)} = ${value(block, 'OFFSET') || '0'}`, `${state} = ${state} & ${255 - NOISE_FRAME}`, `${state} = ${state} | ${NOISE}`);
    } else {
      lines.push(`${state} = ${state} | ${NOISE | NOISE_FRAME}`);
    }
    const rows = value(block, 'HEIGHT') || '8';
    const n = B.literalOf(rows);
    if (n !== null) {
      lines.push(`${at('_sprnh', sprite)} = ${Math.max(1, Math.min(NOISE_ZONES, Math.ceil(n / zone)))}`);
    } else {
      const held = B.preambleResult();
      lines.push(`${held} = ${rows}`, `if ${held} > ${NOISE_ZONES * zone} then ${held} = ${NOISE_ZONES * zone}`, `${held} = ${held} + ${zone - 1}`,
          `${held} = ${held} / ${zone}`, `if ${held} = 0 then ${held} = 1`, `${at('_sprnh', sprite)} = ${held}`);
    }
    return lines.join('\n') + '\n';
  };
  forBlock['sprite_player_rom_noise_stop'] = function(block) {
    const state = at('_sprs', B.spriteOfBlock(block));
    B.spriteNoise = true;
    return `${state} = ${state} & ${255 - NOISE - NOISE_FRAME}\n`;
  };

  // ---------------------------------------------------------------- The color fade
  // The sprite a fade block names (its VAR: player0realcolor ...); its fade's bits: on, and done (for the frame the fade is done).
  const fadeSpriteOf = (block) => {
    const match = /^player(\d+)realcolor$/.exec(String(block.getFieldValue('VAR')));
    if (!match) throw new Error(`"${block.toString(40)}": the pool sprites are not on the Atari 7800 yet`);
    const sprite = Number(match[1]);
    B.spritesUsed.add(sprite);
    B.spriteFades.add(sprite);
    return sprite;
  };
  const fadeBits = (sprite) => ({on: B.flagBit('sfade', `on${sprite}`), done: B.flagBit('sfade', `done${sprite}`)});
  // Given again while it fades to the same color, it goes on (a block in an "if" that stays true does not start it over); a color the
  // palette already has (all three) does nothing.
  forBlock['sprite_player_fade_to'] = function(block) {
    const sprite = fadeSpriteOf(block);
    const {on} = fadeBits(sprite);
    const [c, same] = [B.preambleResult(), B.preambleResult()];
    const [target, pace, timer] = [v(`_sfdt${sprite}`), v(`_sfdp${sprite}`), v(`_sfdm${sprite}`)];
    const frames = value(block, 'FRAMES') || '1';
    const n = B.literalOf(frames);
    const reset = B.newLabel('sprfade');
    const skip = B.newLabel('sprfade');
    const sprp = `${v('_sprp')}+${sprite}`;
    const differ = B.newLabel('sprfade');
    return [`${c} = ${value(block, 'VALUE') || '0'}`, `if ${target} <> ${c} then goto ${reset}`, `if ${on} then goto ${skip}`,
      'asm', `lda ${sprp}`, 'asl', 'clc', `adc ${sprp}`, 'tax', 'ldy #0', `lda ${c}`, `cmp ${v('_palcol')},x`, `bne ${differ}`,
      `cmp ${v('_palcol')}+1,x`, `bne ${differ}`, `cmp ${v('_palcol')}+2,x`, `bne ${differ}`, 'iny', `@${differ}`, `sty ${same}`, 'end',
      `if ${same} then goto ${skip}`,
      `@${reset}`, `${target} = ${c}`,
      ...(n !== null ? [`${pace} = ${Math.max(1, Math.min(255, Math.floor(n / FADE_STEPS)))}`] :
        [`${pace} = (${frames}) / ${FADE_STEPS}`, `if ${pace} = 0 then ${pace} = 1`]),
      `${timer} = ${pace}`, setFlag(on, true), `@${skip}`].join('\n') + '\n';
  };
  forBlock['sprite_player_fade_finished'] = function(block) {
    const {done} = fadeBits(fadeSpriteOf(block));
    const skip = B.newLabel('sprfaded');
    return [`if !${done} then goto ${skip}`, B.statementToCode(block, 'DO'), `@${skip}`].join('\n') + '\n';
  };
  forBlock['sprite_player_fade_active'] = function(block) {
    return [fadeBits(fadeSpriteOf(block)).on, B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- Rainbow colors
  // A range of the block (null: all colors, the bytes of the ROM): its kind, 0 for the ROM, else 1 and on (B.rainbowRanges).
  const rangeKind = (range) => {
    if (!range) return 0;
    const key = JSON.stringify(range);
    const found = B.rainbowRanges.findIndex((other) => JSON.stringify(other) === key);
    if (found >= 0) return found + 1;
    B.rainbowRanges.push(range);
    return B.rainbowRanges.length;
  };
  const rainbowBits = (sprite) => ({on: B.flagBit('srainbow', `on${sprite}`), frame: B.flagBit('srainbow', `frame${sprite}`)});
  const rainbowSpriteOf = (block) => {
    if (isIdMode(block)) throw new Error(`"${block.toString(40)}": this block by number is not on the Atari 7800 yet`);
    const sprite = B.spriteOfBlock(block);
    B.spriteRainbows.add(sprite);
    return sprite;
  };
  forBlock['sprite_player_rainbow_colors'] = function(block) {
    const sprite = rainbowSpriteOf(block);
    const {on, frame} = rainbowBits(sprite);
    const offset = block.getInputTargetBlock('OFFSET') ? [`${v(`_srbo${sprite}`)} = ${value(block, 'OFFSET') || '0'}`, setFlag(frame, false)] :
      [setFlag(frame, true)];
    return [...offset, `${v(`_srbk${sprite}`)} = ${rangeKind(rainbowRangeOf(block))}`, setFlag(on, true)].join('\n') + '\n';
  };
  // Stops it: the palette's colors are the project's again.
  forBlock['sprite_player_rainbow_colors_stop'] = function(block) {
    const sprite = rainbowSpriteOf(block);
    const {on} = rainbowBits(sprite);
    const skip = B.newLabel('rainbowstop');
    return [`if !${on} then goto ${skip}`, setFlag(on, false), 'asm', `lda ${v('_sprp')}+${sprite}`, 'jsr _sprpalreset', 'end', `@${skip}`]
        .join('\n') + '\n';
  };

  // ---------------------------------------------------------------- The program's part
  // What sprites.js puts in its program: {subroutines, setup, colors (whether _sprcolors runs each frame)}. count: the sprites in the
  // table (a mark, see B.slotMark); graphic: a sprite graphic's name (ROM noise is drawn in its mode).
  B.spriteEffectsProgram = function(count, graphic) {
    const subroutines = [];
    const setup = [];
    const zone = this.options.zoneHeight;
    const [px, py, index, timer] = ['_plotx', '_ploty', '_spri', '_sprtm'].map(v);
    if (this.spriteFollow) {
      // (The rows the view moved, times a zone's lines, off each sprite that follows.)
      const shifts = Math.log2(zone);
      const times = Number.isInteger(shifts) ? Array(shifts).fill('asl') : null;
      subroutines.push('@_sprfollow', 'asm', `lda ${v('_bgsy')}`, 'sec', `sbc ${v('_sfoy')}`, 'beq _sprfollow9',
          ...(times || ['sta temp2', 'lda #0', ...Array.from({length: zone}, () => ['clc', 'adc temp2']).flat()]), 'sta temp1',
          `ldx #${count}`, '@_sprfollow1', 'dex', `lda ${v('_sprs')},x`, `and #${FOLLOW}`, 'beq _sprfollow2', `lda ${v('_spry')},x`, 'sec',
          'sbc temp1', `sta ${v('_spry')},x`, '@_sprfollow2', 'cpx #0', 'bne _sprfollow1', '@_sprfollow9', 'rts', 'end');
    }
    if (this.spriteNoise) {
      // ROM noise: the sprite drawn from the ROM's bytes, 2 bytes wide, its zones (_sprnh) of lines from its y down (the next 16 bytes on
      // for each). Each part is plotted lined up with a zone, so plotsprite draws it in that zone alone, and its first page is moved so
      // that the lines it should not show read a DMA hole: the zone the sprite starts in reads from NOISE_PAGE + the lines it starts down
      // (its lines above it read the hole above NOISE_PAGE's block), the whole zones from NOISE_PAGE, and the lines it reaches into the
      // zone under it from NOISE_LAST's block (whose page below is in a hole, which NOISE_PAGE's is not: $7000 is not ROM). _sprtm is the
      // palette, _plotx and _ploty where, _spri the sprite (as _sprplot has them).
      const [low, top, zones, page, down] = ['_snl', '_sny', '_snk', '_snp', '_snd'].map(v);
      const last = zone === 16 ? NOISE_LAST_16 : NOISE_LAST_8;
      // (A part, at _sny: A its first page.) The parts stop at the first one under the screen; a sprite a zone above the top (its y
      // 256 less a zone and on, as plotsprite takes it) comes in from the top.
      const screen = Math.min(255, this.options.screenHeight);
      const plot = ['sta temp2', `lda ${top}`, 'sta temp5', `lda ${low}`, 'sta temp1', `lda ${timer}`, 'asl', 'asl', 'asl', 'asl', 'asl', 'ora #$1E',
        'sta temp3', `lda ${px}`, 'sta temp4', `lda #(${graphic}_mode|%01000000)`, 'sta temp6', 'jsr plotsprite'];
      subroutines.push('@_sprnoise', 'asm', `ldx ${index}`, `lda ${v('_sprnh')},x`, `sta ${zones}`, `lda ${v('_sprs')},x`, 'bmi _sprnoise1',
          `lda ${v('_sprno')},x`, 'jmp _sprnoise2', '@_sprnoise1', `lda ${v('_frame')}`, '@_sprnoise2', `sta ${low}`,
          `lda ${py}`, `and #${zone - 1}`, `sta ${down}`, `ora #${NOISE_PAGE}`, `sta ${page}`, `lda ${py}`, `and #${256 - zone}`, `sta ${top}`,
          `cmp #${screen}`, 'bcc _sprnoise3', `cmp #${256 - zone}`, 'beq _sprnoise4', '@_sprnoise7', 'rts',
          '@_sprnoise3', `lda ${top}`, `cmp #${screen}`, 'bcs _sprnoise7', `lda ${page}`, ...plot,
          '@_sprnoise4', `lda #${NOISE_PAGE}`, `sta ${page}`, `lda ${top}`, 'clc', `adc #${zone}`, `sta ${top}`, `lda ${low}`, 'clc', 'adc #16',
          `sta ${low}`, `dec ${zones}`, 'beq _sprnoise6', 'jmp _sprnoise3', '@_sprnoise6',
          `lda ${down}`, 'beq _sprnoise5', `lda ${top}`, `cmp #${screen}`, 'bcs _sprnoise5', `lda ${down}`, 'clc', `adc #(${last}-${zone})`, ...plot,
          '@_sprnoise5', 'rts', 'end');
    }
    return {subroutines, setup};
  };

  // ---------------------------------------------------------------- The playfield's colors
  // The Background color (BACKGRND) is _palcol's 25th byte; the Playfield color is the colors of the palettes the tiles are drawn in
  // (a tile's palette and the ones after it its format takes, see utils/tiles-7800.js). Fade color to fades them as the sprite's fade
  // does; Playfield rainbow colors gives each of those palettes three colors of its range on from the offset, the next palette the three
  // after.
  B.playfieldPalettes = function() {
    const data = this.backgroundData();
    const step = FORMATS_7800[data.format].paletteStep;
    return [...new Set(data.palettes.flatMap((base) => Array.from({length: step}, (_, i) => base + i)))].filter((p) => p < 8).sort((a, b) => a - b);
  };
  const pfFadeKey = (block) => (block.getFieldValue('VAR') === 'COLUPF' ? 'pf' : 'bk');
  const pfFadeBits = (key) => ({on: B.flagBit('pfade', `on${key}`), done: B.flagBit('pfade', `done${key}`)});
  const pfFadeKeyUsed = (block) => {
    const key = pfFadeKey(block);
    B.pfFades.add(key);
    if (key === 'pf') B.bg.used = true;
    return key;
  };
  // (As the sprite's: given again while it fades to the same color it goes on; a color all of them have already does nothing.)
  forBlock['background_fade_to'] = function(block) {
    const key = pfFadeKeyUsed(block);
    const {on} = pfFadeBits(key);
    const [c, same] = [B.preambleResult(), B.preambleResult()];
    const [target, pace, timer] = [v(`_pcft${key}`), v(`_pcfp${key}`), v(`_pcfm${key}`)];
    const frames = value(block, 'FRAMES') || '1';
    const n = B.literalOf(frames);
    const reset = B.newLabel('pffade');
    const skip = B.newLabel('pffade');
    const palcol = v('_palcol');
    const check = key === 'bk' ? [`${same} = 0`, `if ${palcol}[24] = ${c} then ${same} = 1`] :
      ['asm', `lda ${c}`, 'jsr _pcfsame', `sta ${same}`, 'end'];
    return [`${c} = ${value(block, 'VALUE') || '0'}`, `if ${target} <> ${c} then goto ${reset}`, `if ${on} then goto ${skip}`, ...check,
      `if ${same} then goto ${skip}`,
      `@${reset}`, `${target} = ${c}`,
      ...(n !== null ? [`${pace} = ${Math.max(1, Math.min(255, Math.floor(n / FADE_STEPS)))}`] :
        [`${pace} = (${frames}) / ${FADE_STEPS}`, `if ${pace} = 0 then ${pace} = 1`]),
      `${timer} = ${pace}`, setFlag(on, true), `@${skip}`].join('\n') + '\n';
  };
  forBlock['background_fade_finished'] = function(block) {
    const {done} = pfFadeBits(pfFadeKeyUsed(block));
    const skip = B.newLabel('pffaded');
    return [`if !${done} then goto ${skip}`, B.statementToCode(block, 'DO'), `@${skip}`].join('\n') + '\n';
  };
  forBlock['background_fade_active'] = function(block) {
    return [pfFadeBits(pfFadeKeyUsed(block)).on, B.ORDER_ATOMIC];
  };
  const pfRainbowBits = () => ({on: B.flagBit('pfrainbow', 'on'), frame: B.flagBit('pfrainbow', 'frame')});
  forBlock['background_rainbow_colors'] = function(block) {
    B.pfRainbow = true;
    B.bg.used = true;
    const {on, frame} = pfRainbowBits();
    const offset = block.getInputTargetBlock('OFFSET') ? [`${v('_pcro')} = ${value(block, 'OFFSET') || '0'}`, setFlag(frame, false)] :
      [setFlag(frame, true)];
    return [...offset, `${v('_pcrk')} = ${rangeKind(rainbowRangeOf(block))}`, setFlag(on, true)].join('\n') + '\n';
  };
  // Stops it: the palettes' colors are the project's again.
  forBlock['background_rainbow_colors_stop'] = function() {
    B.pfRainbow = true;
    B.bg.used = true;
    const {on} = pfRainbowBits();
    const skip = B.newLabel('pfrainbowstop');
    return [`if !${on} then goto ${skip}`, setFlag(on, false), 'asm', 'jsr _pcrstop', 'end', `@${skip}`].join('\n') + '\n';
  };

  // ---------------------------------------------------------------- The program's part (the colors)
  // The color fades and rainbows of the sprites and of the playfield: {subroutines, setup}, null when no block uses them. _sprcolors does
  // their work each frame, first thing (see frameLines).
  B.colorEffectsProgram = function() {
    const pfPalettes = this.pfFades.has('pf') || this.pfRainbow ? this.playfieldPalettes() : [];
    const fades = this.spriteFades.size || this.pfFades.size;
    const rainbows = this.spriteRainbows.size || this.pfRainbow;
    if (!fades && !rainbows) return null;
    const subroutines = [];
    const setup = [];
    const palcol = this.devVar('_palcol', this.pfFades.has('bk') ? 25 : 24);
    // The colors: the project's palettes (and the background's color), copied into _palcol at the start; _sprpalreset (A a palette) puts
    // a palette's back.
    const initial = palettes7800Of(this.config).flat();
    setup.push('asm', 'ldx #23', '@_sprpalinit1', 'lda _sprpalinit,x', `sta ${palcol},x`, 'dex', 'bpl _sprpalinit1',
        ...(this.pfFades.has('bk') ? [`lda #$${this.emptyProject ? 'C4' : '00'}`, `sta ${palcol}+24`] : []), 'end');
    const work = [];
    // (temp2: the palette's first color register less P0C1, temp3: its first color in _palcol.)
    const palettePlaces = (sprite) => [`lda ${v('_sprp')}+${sprite}`, 'asl', 'asl', 'sta temp2', `lda ${v('_sprp')}+${sprite}`, 'asl', 'clc',
      `adc ${v('_sprp')}+${sprite}`, 'sta temp3'];
    // (A fade's bits and frames: when its frames are up, `stepLines` with temp1 its target, A left the colors not there yet.)
    const fadeWork = (on, done, timer, pace, target, label, stepLines) => [`lda ${done.byte}`, `and #${255 - done.mask}`, `sta ${done.byte}`,
      `lda ${on.byte}`, `and #${on.mask}`, `beq ${label}`, `dec ${timer}`, `bne ${label}`, `lda ${pace}`, `sta ${timer}`, `lda ${target}`,
      'sta temp1', ...stepLines, `bne ${label}`, `lda ${on.byte}`, `and #${255 - on.mask}`, `sta ${on.byte}`, `lda ${done.byte}`,
      `ora #${done.mask}`, `sta ${done.byte}`, `@${label}`];
    [...this.spriteFades].sort((a, b) => a - b).forEach((sprite) => {
      work.push(...fadeWork(bitParts(B.flagBit('sfade', `on${sprite}`)), bitParts(B.flagBit('sfade', `done${sprite}`)), v(`_sfdm${sprite}`),
          v(`_sfdp${sprite}`), v(`_sfdt${sprite}`), `_sprcolorsf${sprite}`, [...palettePlaces(sprite), 'jsr _sprfadestep']));
    });
    // (The background's color: one color, register BACKGRND, P0C1 less 1, which "sta P0C1,x" reaches with x $FF in the zero page.)
    if (this.pfFades.has('bk')) {
      work.push(...fadeWork(bitParts(B.flagBit('pfade', 'onbk')), bitParts(B.flagBit('pfade', 'donebk')), v('_pcfmbk'), v('_pcfpbk'),
          v('_pcftbk'), '_sprcolorsbk', ['lda #$FF', 'sta temp2', 'lda #24', 'sta temp3', 'lda #1', 'sta temp6', 'jsr _sprfadestepn']));
    }
    if (this.pfFades.has('pf')) {
      work.push(...fadeWork(bitParts(B.flagBit('pfade', 'onpf')), bitParts(B.flagBit('pfade', 'donepf')), v('_pcfmpf'), v('_pcfppf'),
          v('_pcftpf'), '_sprcolorspf', ['jsr _pcfpf']));
    }
    [...this.spriteRainbows].sort((a, b) => a - b).forEach((sprite) => {
      const on = bitParts(B.flagBit('srainbow', `on${sprite}`));
      const frame = bitParts(B.flagBit('srainbow', `frame${sprite}`));
      const skip = `_sprcolorsr${sprite}`;
      const offset = `_sprcolorso${sprite}`;
      work.push(`lda ${on.byte}`, `and #${on.mask}`, `beq ${skip}`, ...palettePlaces(sprite), `lda ${v(`_srbo${sprite}`)}`, 'sta temp1', `lda ${frame.byte}`, `and #${frame.mask}`, `beq ${offset}`, `lda ${v('_frame')}`, 'sta temp1', `@${offset}`,
          `lda ${v(`_srbk${sprite}`)}`, 'jsr _sprrainbow', `@${skip}`);
    });
    if (this.pfRainbow) {
      const on = bitParts(B.flagBit('pfrainbow', 'on'));
      work.push(`lda ${on.byte}`, `and #${on.mask}`, 'beq _sprcolorspr', 'jsr _pcrstep', '@_sprcolorspr');
    }
    const step = v('_sfx');
    // (The playfield's palettes, one by one: _pcfi counts them down.)
    const pi = pfPalettes.length ? v('_pcfi') : null;
    const eachPalette = (label, lines) => [`lda #${pfPalettes.length}`, `sta ${pi}`, `@${label}`, `ldx ${pi}`, 'lda _pcfpals-1,x', 'sta temp1',
      'asl', 'asl', 'sta temp2', 'lda temp1', 'asl', 'clc', 'adc temp1', 'sta temp3', ...lines, `dec ${pi}`, `bne ${label}`];
    const lines = [...work, 'rts',
      // A step of a fade: each of the palette's three colors (temp3 the first in _palcol, temp2 its register less P0C1; temp6 of them
      // from _sprfadestepn) a step toward temp1, the luminance FADE_INCREMENT nearer in temp1's hue, or temp1 itself once it is there.
      // A: the colors not there yet.
      ...(fades ? ['@_sprfadestep', 'lda #3', 'sta temp6', '@_sprfadestepn', 'lda temp1', 'and #$0F', 'sta temp4', 'lda #0', 'sta temp5',
        '@_sprfadestep1', 'ldx temp3', `lda ${palcol},x`, 'and #$0F', 'cmp temp4', 'beq _sprfadestep4', 'bcc _sprfadestep2',
        // (Down: carry set from the compare.)
        `sbc #${FADE_INCREMENT}`, 'bcc _sprfadestep4', 'cmp temp4', 'bcc _sprfadestep4', 'beq _sprfadestep4', 'jmp _sprfadestep3',
        // (Up: carry clear.)
        '@_sprfadestep2', `adc #${FADE_INCREMENT}`, 'cmp temp4', 'bcs _sprfadestep4',
        '@_sprfadestep3', `sta ${step}`, 'lda temp1', 'and #$F0', `ora ${step}`, 'inc temp5', 'jmp _sprfadestep5',
        '@_sprfadestep4', 'lda temp1',
        '@_sprfadestep5', 'ldx temp3', `sta ${palcol},x`, 'ldx temp2', 'sta P0C1,x', 'inc temp3', 'inc temp2', 'dec temp6', 'bne _sprfadestep1',
        'lda temp5', 'rts'] : []),
      // The playfield's fade step: each of its palettes a step (A the colors not there yet); and whether each of their colors is A
      // (A 1, else 0).
      ...(this.pfFades.has('pf') ? ['@_pcfpf', 'lda #0', 'sta temp7', ...eachPalette('_pcfpf1', [`lda ${v('_pcftpf')}`, 'sta temp1',
        'jsr _sprfadestep', 'ora temp7', 'sta temp7']), 'lda temp7', 'rts',
      '@_pcfsame', 'sta temp7', ...eachPalette('_pcfsame1', ['ldy #3', 'ldx temp3', '@_pcfsame2', `lda ${palcol},x`, 'cmp temp7',
        'bne _pcfsame3', 'inx', 'dey', 'bne _pcfsame2']), 'lda #1', 'rts', '@_pcfsame3', 'lda #0', 'rts'] : []),
      // The rainbow: A the kind of range, temp1 the offset; the three colors from the range's ramp (or the ROM) on from the offset.
      ...(rainbows ? ['@_sprrainbow', 'tax', 'lda _sprrbwlo,x', 'sta temp4', 'lda _sprrbwhi,x', 'sta temp5', 'lda _sprrbwlen,x',
        'sta temp6', 'beq _sprrainbow2', 'lda temp1', '@_sprrainbow1', 'cmp temp6', 'bcc _sprrainbow1a', 'sbc temp6', 'jmp _sprrainbow1',
        '@_sprrainbow1a', 'sta temp1', '@_sprrainbow2', 'ldy temp1',
        ...Array.from({length: 3}, () => ['lda (temp4),y', 'ldx temp3', `sta ${palcol},x`, 'ldx temp2', 'sta P0C1,x', 'inc temp3', 'inc temp2', 'iny'])
            .flat(), 'rts'] : []),
      // The playfield's rainbow: its palettes from the offset (or the frame counter), 3 colors on for each; and stopped, their colors
      // back. (_pcrn the offset of the palette.)
      ...(this.pfRainbow ? ['@_pcrstep', `lda ${v('_pcro')}`, `sta ${v('_pcrn')}`, `lda ${bitParts(B.flagBit('pfrainbow', 'frame')).byte}`,
        `and #${bitParts(B.flagBit('pfrainbow', 'frame')).mask}`, 'beq _pcrstep0', `lda ${v('_frame')}`, `sta ${v('_pcrn')}`, '@_pcrstep0',
        ...(pfPalettes.length ? eachPalette('_pcrstep1', [`lda ${v('_pcrn')}`, 'sta temp1', 'clc', 'adc #3', `sta ${v('_pcrn')}`,
          `lda ${v('_pcrk')}`, 'jsr _sprrainbow']) : []), 'rts',
        '@_pcrstop', ...pfPalettes.flatMap((p) => [`lda #${p}`, 'jsr _sprpalreset']), 'rts'] : []),
      // A palette's colors back to the project's (A the palette).
      '@_sprpalreset', 'sta temp1', 'asl', 'asl', 'tay', 'lda temp1', 'asl', 'clc', 'adc temp1', 'tax', 'lda #3', 'sta temp1',
      '@_sprpalreset1', 'lda _sprpalinit,x', `sta ${palcol},x`, 'sta P0C1,y', 'inx', 'iny', 'dec temp1', 'bne _sprpalreset1', 'rts',
      '@_sprpalinit', `.byte ${initial.join(',')}`,
      // (From the last: _pcfi counts down, so the first palette is first.)
      ...(pfPalettes.length ? ['@_pcfpals', `.byte ${[...pfPalettes].reverse().join(',')}`] : []),
      // (The ranges: the ROM's bytes, then each ramp, repeated to RAMP_BYTES and 2 more for the colors after the last.)
      ...(rainbows ? [
        '@_sprrbwlo', `.byte 0${this.rainbowRanges.map((range, i) => `,<_sprrbw${i + 1}`).join('')}`,
        '@_sprrbwhi', `.byte ${NOISE_PAGE}${this.rainbowRanges.map((range, i) => `,>_sprrbw${i + 1}`).join('')}`,
        '@_sprrbwlen', `.byte 0${this.rainbowRanges.map((range) => `,${Math.floor(RAMP_BYTES / range.span) * range.span}`).join('')}`,
        ...this.rainbowRanges.flatMap((range, i) => {
          const length = Math.floor(RAMP_BYTES / range.span) * range.span + 2;
          const bytes = Array.from({length}, (_, row) => rainbowColor(range, row));
          return [`@_sprrbw${i + 1}`, ...Array.from({length: Math.ceil(length / 16)}, (_, line) => `.byte ${bytes.slice(line * 16, line * 16 + 16).join(',')}`)];
        }),
      ] : []),
    ];
    subroutines.push('@_sprcolors', 'asm', ...this.longBranches(lines), 'end');
    return {subroutines, setup};
  };
};
