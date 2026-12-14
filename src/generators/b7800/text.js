'use strict';

// The text of an Atari 7800 project (generators/b7800.js): the Text tab's messages on rows of the screen the blocks pick (a row is a
// zone, 0 the top). A message's lines are the 2600's (encodeTextMessageLines of generators/bbasic/text-minikernel.js: 12 letters,
// justified in the Text tab's width), kept in ROM as character numbers, so the display reads them where they are; a line is a character object 12 letters
// wide in the middle of the screen, over the background. The letters are characters of the tiles' graphic (b7800/background.js
// characterGraphics, after the tiles and the score's digits), only those the messages use: the Text tab's 4 by 5 glyphs, one character
// each (8 clocks wide, the glyph's pixels doubled, or 4 in the formats of 4-clock tiles), 5 lines tall (10 in zones of 16), in the
// middle of the zone, in the Options tab's Text palette.
//
// Runtime: _txtlo and _txthi by row, where its line is (_txthi 0: none); each frame _txtplot plots the rows that have one. Show text
// puts a message's first line on its row (_txtshow) and, wrapped to line 2, its second on the row under it; by number (_txtshowid) from
// the tables of every message by its place in the list (place 0 none).
import {useTextFontStorage} from '../../hooks/project';
import {isIdMode} from '../../blocks/name-or-id';
import {findTextStringById, listTextStrings, resolveTextMaxDisplayWidth} from '../../blocks/text-strings';
import {encodeTextMessageLines} from '../bbasic/text-minikernel';
import {TEXT_GLYPH_HEIGHT, TEXT_GLYPH_ORDER, TEXT_GLYPH_WIDTH, getDefaultTextFont, loadedDefaultTextFont, processTextFontDefaults}
from '../../utils/text-font';
import {screenTileRows, tileClocksOf} from '../../utils/tiles-7800';

// The letters of a line.
const LINE_LETTERS = 12;
// (The default font is loaded from the 2600's text kernel file: started here, so that it is there before a program is made.)
getDefaultTextFont().catch(() => {});

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name) => B.valueToCode(block, name, B.ORDER_NONE);
  const v = (name) => B.devVar(name);
  const use = () => {
    B.textUsed = true;
  };
  const rowLine = (block) => `${v('_txtrow')} = ${value(block, 'ROW') || '0'}`;

  // A message's lines as the screen shows them: the first, and the second when it wraps to line 2; each the glyph labels of its letters.
  const linesOf = (entry) => {
    const lines = encodeTextMessageLines(entry.text || '', entry.justify || 'left', resolveTextMaxDisplayWidth());
    return lines.slice(0, entry.wrapToLine2 && lines.length > 1 ? 2 : 1);
  };

  forBlock['text_7800_show'] = function(block) {
    use();
    if (isIdMode(block)) {
      B.textById = true;
      return [rowLine(block), `${v('_txtn')} = ${value(block, 'VALUE') || '0'}`, 'asm', 'jsr _txtshowid', 'end'].join('\n') + '\n';
    }
    const entry = findTextStringById(block.getFieldValue('TEXT_ID'));
    if (!entry) return [rowLine(block), 'asm', 'jsr _txtclearrow', 'end'].join('\n') + '\n';
    B.textShown.add(String(entry.id));
    const label = `_txtmsg${entry.id}`;
    return [rowLine(block), 'asm', `lda #<${label}`, 'sta temp1', `lda #>${label}`, 'sta temp2', `lda #${linesOf(entry).length}`,
      'sta temp3', 'jsr _txtshow', 'end'].join('\n') + '\n';
  };
  forBlock['text_7800_clear_row'] = function(block) {
    use();
    return [rowLine(block), 'asm', 'jsr _txtclearrow', 'end'].join('\n') + '\n';
  };
  forBlock['text_minikernel_clear'] = function() {
    use();
    return ['asm', 'jsr _txtclear', 'end'].join('\n') + '\n';
  };
  // The text color: the color register the letters show (other things drawn in that palette color change with it). The row does not
  // matter: every row has the one color.
  const colorVar = () => {
    B.textColorUsed = true;
    return v('_txtcol');
  };
  const colorWrite = () => `${B.characterPaint(B.config.textPalette7800).register} = ${colorVar()}`;
  forBlock['text_minikernel_set_color'] = function(block) {
    return [`${colorVar()} = ${value(block, 'VALUE') || '0'}`, colorWrite()].join('\n') + '\n';
  };
  forBlock['text_minikernel_change_color'] = function(block) {
    const target = block.getInputTargetBlock('VALUE');
    const typed = target && target.type === 'math_number' ? Math.round(Number(target.getFieldValue('NUM'))) : null;
    const c = colorVar();
    const change = Number.isFinite(typed) && typed < 0 ? `${c} = ${c} - ${-typed}` : `${c} = ${c} + ${value(block, 'VALUE') || '0'}`;
    return [change, colorWrite()].join('\n') + '\n';
  };

  // The messages the program has (those Show text names, every one when a block picks one by number) with their lines, and the glyphs
  // their letters use (labels in the font's order, the space left out: it is the empty character).
  B.textData = function() {
    if (this.textDataMade) return this.textDataMade;
    const all = listTextStrings();
    const entries = this.textById ? all : all.filter((entry) => this.textShown.has(String(entry.id)));
    const messages = entries.map((entry) => ({entry, lines: linesOf(entry)}));
    const usedLabels = new Set(messages.flatMap(({lines}) => lines.flat()));
    const glyphs = TEXT_GLYPH_ORDER.map(({label}, index) => ({label, index})).filter(({label}) => label !== '_sp' && usedLabels.has(label));
    this.textDataMade = {all, messages, glyphs, paint: this.characterPaint(this.config.textPalette7800)};
    return this.textDataMade;
  };

  // The pixels of the glyphs the messages use, rows of the zone's height, a glyph a character (tileWidth pixels).
  B.textGlyphPixels = function(tileWidth, zoneHeight) {
    const data = this.textData();
    const font = processTextFontDefaults(useTextFontStorage(), loadedDefaultTextFont()).glyphs;
    if (!font) throw new Error('The text font is not loaded yet: build again');
    const across = tileWidth / TEXT_GLYPH_WIDTH;
    const tall = zoneHeight >= 16 ? 2 : 1;
    const top = Math.floor((zoneHeight - TEXT_GLYPH_HEIGHT * tall) / 2);
    return Array.from({length: zoneHeight}, (_, y) => data.glyphs.flatMap(({index}) => Array.from({length: tileWidth}, (__, x) => {
      const row = (font[index] || [])[Math.floor((y - top) / tall)];
      return y >= top && row && row[Math.floor(x / across)] ? data.paint.pixel : 0;
    })));
  };

  // ---------------------------------------------------------------- The program's part
  // {subroutines, asmTables, setup}; null when no block uses text. glyphBase: the character of the first glyph in the graphic.
  B.textProgram = function(glyphBase) {
    if (!this.textUsed) return null;
    const data = this.textData();
    const zones = screenTileRows(this.options);
    const clocks = tileClocksOf(this.backgroundData().format);
    const [lo, hi, row, index] = [v('_txtlo'), v('_txthi'), v('_txtrow'), v('_txti')];
    this.devVars.get(lo).bytes = zones;
    this.devVars.get(hi).bytes = zones;
    // (A glyph's character: the space is the empty one.)
    const charOf = new Map(data.glyphs.map(({label}, k) => [label, glyphBase + 2 * k]));
    const lineBytes = (line) => line.map((label) => charOf.get(label) || 0).join(',');
    const x = Math.floor((160 - LINE_LETTERS * clocks) / 2);
    const asm = (lines) => ['asm', ...lines, 'end'];
    const subroutines = [
      '@_txtplot', ...asm([
        `ldx #${zones - 1}`,
        '@_txtplot1', `lda ${hi},x`, 'beq _txtplot2', 'sta temp2', `lda ${lo},x`, 'sta temp1',
        `lda #$${((data.paint.palette << 5) | ((32 - LINE_LETTERS) & 31)).toString(16).toUpperCase()}`, 'sta temp3', `lda #${x}`, 'sta temp4',
        'stx temp5', `stx ${index}`, 'jsr plotcharacters', `ldx ${index}`,
        '@_txtplot2', 'dex', 'bpl _txtplot1', 'rts',
        // A message's lines (temp1 and temp2 where its first is, temp3 how many: 1 or 2) on row _txtrow and the one under it.
        '@_txtshow', `ldx ${row}`, `cpx #${zones}`, 'bcs _txtshow1', 'lda temp1', `sta ${lo},x`, 'lda temp2', `sta ${hi},x`, 'dec temp3',
        'beq _txtshow1', 'inx', `cpx #${zones}`, 'bcs _txtshow1', 'lda temp1', 'clc', `adc #${LINE_LETTERS}`, `sta ${lo},x`, 'lda temp2',
        'adc #0', `sta ${hi},x`, '@_txtshow1', 'rts',
        ...(this.textById ? [
          // The message at place _txtn of the list (0 and past the last: none).
          '@_txtshowid', `ldx ${v('_txtn')}`, `cpx #${data.all.length + 1}`, 'bcs _txtclearrow', 'lda _txtmhi,x', 'beq _txtclearrow',
          'sta temp2', 'lda _txtmlo,x', 'sta temp1', 'lda _txtmrows,x', 'sta temp3', 'jmp _txtshow',
        ] : []),
        '@_txtclearrow', `ldx ${row}`, `cpx #${zones}`, 'bcs _txtclearrow1', 'lda #0', `sta ${hi},x`, '@_txtclearrow1', 'rts',
        '@_txtclear', `ldx #${zones - 1}`, 'lda #0', '@_txtclear1', `sta ${hi},x`, 'dex', 'bpl _txtclear1', 'rts',
      ]),
    ];
    const byPlace = (pick) => [0, ...data.all.map((entry) => pick(entry))];
    const asmTables = asm([
      ...data.messages.flatMap(({entry, lines}) => [`@_txtmsg${entry.id}`, ...lines.map((line) => `.byte ${lineBytes(line)}`)]),
      ...(this.textById ? [
        '@_txtmlo', `.byte ${byPlace((entry) => `<_txtmsg${entry.id}`).join(',')}`,
        '@_txtmhi', `.byte ${byPlace((entry) => `>_txtmsg${entry.id}`).join(',')}`,
        '@_txtmrows', `.byte ${byPlace((entry) => linesOf(entry).length).join(',')}`,
      ] : []),
    ]).join('\n');
    const setup = ['asm', 'jsr _txtclear', 'end',
      ...(this.textColorUsed ? [`${v('_txtcol')} = $${data.paint.color.toString(16).toUpperCase().padStart(2, '0')}`] : [])];
    return {subroutines: subroutines.join('\n'), asmTables, setup};
  };
};
