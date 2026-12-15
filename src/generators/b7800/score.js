'use strict';

// The score of an Atari 7800 project (generators/b7800.js): six digits at the bottom of the screen, as on the 2600, in the Score tab's
// font and the palette the Options tab picks (Score palette). The score is 7800basic's score0: three bytes of two decimal digits each,
// the first the two on the left. The digits are characters of the graphic the tiles are in (b7800/background.js: characterGraphics),
// after the tiles: each 8 color clocks wide (one character, or two in the formats of 4-clock tiles), the font's 8 rows in the middle of
// a zone. Each frame of the game (see frameLines) _scoreplot writes the characters of the six digits into _scorechars and plots them
// as a character object in the screen's last zone, 48 clocks wide in the middle (x 56).
//
// The blocks: Score get, set and change (a number known when the program is built is added as six digits, a value worked out while it
// runs as 0 to 255), a digit's get, set and change, a decimal counter shown in two digits, the score color (the palette color the
// digits show: _scorecol keeps it, the color registers cannot be read) and the font (the Score tab's secondary font, when it has one).
import {useConfigurationStorage} from '../../hooks/project';
import {FORMATS_7800, palettes7800Of, shownColor} from '../../utils/sprite-7800';
import {DECIMAL_DIGIT_COUNT, DIGIT_HEIGHT, DIGIT_WIDTH, fontToDigits, resolveScoreDigitBytes, secondaryScoreFontName}
from '../../utils/score-font';
import {scoreShown7800, tileClocksOf} from '../../utils/tiles-7800';
import {DEFAULTS_7800} from '../../hooks/rom-7800';

// The score's x (in color clocks: the middle of the screen for its 48) and its digits.
const SCORE_X = 56;
const SCORE_DIGITS = 6;

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name) => B.valueToCode(block, name, B.ORDER_NONE);
  const config = () => (useConfigurationStorage() && useConfigurationStorage().value) || {};
  const hex = (n) => `$${(n & 255).toString(16).toUpperCase().padStart(2, '0')}`;
  // (A number known when the program is built: a number block's number as it is typed, decimal, the code of which is a byte; else a
  // value's code that is a plain number.)
  const literalOf = (block, name, code) => {
    const target = block.getInputTargetBlock(name);
    if (target && target.type === 'math_number') {
      const text = String(target.getFieldValue('NUM')).trim();
      if (/^-?\d+(\.\d*)?$/.test(text)) return Math.round(Number(text));
    }
    return /^\s*\d+\s*$/.test(code) ? parseInt(code, 10) : null;
  };
  // A number as the score's three bytes (its last six decimal digits, two a byte).
  const bcdBytes = (n) => {
    const digits = String(Math.abs(n) % 1000000).padStart(6, '0');
    return [0, 1, 2].map((i) => parseInt(digits.slice(i * 2, i * 2 + 2), 16));
  };

  // How characters are drawn in a palette (an Options tab number, 0 to 7) in the tiles' format: {palette, pixel: the pixel number they are
  // drawn with, register: the color register it shows, color: its color byte at the start}. (The pixel number whose color is the
  // palette's color `colorSetting` (1 to 3), else its color 1, else the first that shows one of its colors, else the first that shows at
  // all: 320B's and 320C's palettes go by groups.)
  B.characterPaint = function(paletteSetting, colorSetting = 1) {
    const cfg = config();
    const format = this.backgroundData().format;
    const values = FORMATS_7800[format].values;
    const palette = Math.max(0, Math.min(7, Math.round(Number(paletteSetting)) || 0));
    const candidates = Array.from({length: values}, (_, i) => i + 1).map((v) => ({v, shown: shownColor(format, palette, [v, v], 0)}))
        .filter(({shown}) => shown && shown.color);
    const wanted = Math.max(1, Math.min(3, Math.round(Number(colorSetting)) || 1));
    const pick = candidates.find(({shown}) => shown.palette === palette && shown.color === wanted) ||
      candidates.find(({shown}) => shown.palette === palette && shown.color === 1) ||
      candidates.find(({shown}) => shown.palette === palette) || candidates[0] || {v: 1, shown: {palette, color: 1}};
    return {palette, pixel: pick.v, register: `P${pick.shown.palette}C${pick.shown.color}`,
      color: palettes7800Of(cfg)[pick.shown.palette][pick.shown.color - 1]};
  };

  // The score's look: its format (the tiles'), the characters a digit takes, and how it is drawn (characterPaint) in the Options tab's
  // Score palette and Score color (white when the project has not set them).
  B.scoreData = function() {
    if (this.scoreDataMade) return this.scoreDataMade;
    const cfg = config();
    const format = this.backgroundData().format;
    const clocks = tileClocksOf(format);
    this.scoreDataMade = {
      shown: scoreShown7800(cfg),
      format,
      ...this.characterPaint(cfg.scorePalette7800 ?? DEFAULTS_7800.scorePalette7800, cfg.scoreColor7800 ?? DEFAULTS_7800.scoreColor7800),
      charsPerDigit: 8 / clocks,
      // (A font bit is a color clock: 2 pixels of the 320 formats.)
      pixelsPerBit: /^320/.test(FORMATS_7800[format].screen) ? 2 : 1,
      zone: this.backgroundData().rows,
    };
    return this.scoreDataMade;
  };

  // The fonts the score has: the Score tab's, and its secondary font when it has one and a block switches to it.
  B.scoreFonts = function() {
    const cfg = config();
    const fonts = [cfg.scoreFont];
    const secondary = secondaryScoreFontName(cfg.scoreFont, cfg.secondaryScoreFont);
    if (secondary !== null && this.scoreFontSwitched) fonts.push(secondary);
    return fonts;
  };

  // The pixels of the digits of the score's fonts, rows of the zone's height: a font's ten digits after each other, a digit as wide as
  // its characters.
  B.scoreDigitPixels = function(tileWidth, zoneHeight) {
    const data = this.scoreData();
    const digitWidth = tileWidth * data.charsPerDigit;
    const top = Math.max(0, Math.floor((zoneHeight - DIGIT_HEIGHT) / 2));
    const glyphs = this.scoreFonts().flatMap((font) => fontToDigits(resolveScoreDigitBytes(font)).slice(0, DECIMAL_DIGIT_COUNT));
    return Array.from({length: zoneHeight}, (_, y) => glyphs.flatMap((glyph) => Array.from({length: digitWidth}, (__, x) => {
      const bit = Math.floor(x / data.pixelsPerBit);
      const row = glyph[y - top];
      return bit < DIGIT_WIDTH && row && row[bit] ? data.pixel : 0;
    })));
  };

  const score = (offset) => (offset ? `score0+${offset}` : 'score0');
  // (A value worked out while the program runs, 0 to 255, as decimal digits: _scorebcd, temp2 the hundreds, temp3 the tens and ones.)
  const runtimeBcd = (code) => {
    B.scoreBcdUsed = true;
    return [`temp1 = ${code}`, 'asm', 'jsr _scorebcd'];
  };

  forBlock['score_get'] = function() {
    // (As the 2600's: the first byte, the two digits on the left.)
    return ['score0', B.ORDER_ATOMIC];
  };
  forBlock['score_set'] = function(block) {
    const code = value(block, 'VALUE') || '0';
    const n = literalOf(block, 'VALUE', code);
    if (n !== null) {
      return ['asm', ...bcdBytes(n).flatMap((byte, i) => [`lda #${hex(byte)}`, `sta ${score(i)}`]), 'end'].join('\n') + '\n';
    }
    return [...runtimeBcd(code), 'lda #0', `sta ${score(0)}`, 'lda temp2', `sta ${score(1)}`, 'lda temp3', `sta ${score(2)}`, 'end']
        .join('\n') + '\n';
  };
  // Adds to the score (or takes away, a negative number), in decimal mode: past 999999 it goes round to 0, below 0 to 999999.
  forBlock['score_change'] = function(block) {
    const code = value(block, 'DELTA') || '0';
    const n = literalOf(block, 'DELTA', code);
    if (n !== null) {
      const bytes = bcdBytes(n);
      const op = n < 0 ? ['sec', 'sbc'] : ['clc', 'adc'];
      return ['asm', 'sed', op[0], ...[2, 1, 0].flatMap((i) => [`lda ${score(i)}`, `${op[1]} #${hex(bytes[i])}`, `sta ${score(i)}`]), 'cld',
        'end'].join('\n') + '\n';
    }
    return [...runtimeBcd(code), 'sed', 'clc', `lda ${score(2)}`, 'adc temp3', `sta ${score(2)}`, `lda ${score(1)}`, 'adc temp2',
      `sta ${score(1)}`, `lda ${score(0)}`, 'adc #0', `sta ${score(0)}`, 'cld', 'end'].join('\n') + '\n';
  };

  // A digit (1 to 6 from the left): its byte and whether it is the byte's high half.
  const digitOf = (block) => {
    const index = Math.max(0, Math.min(5, (parseInt(block.getFieldValue('DIGIT'), 10) || 1) - 1));
    return {address: score(Math.floor(index / 2)), high: index % 2 === 0};
  };
  const digitPoke = (address, high, code) => {
    const n = /^\s*\d+\s*$/.test(code) ? parseInt(code, 10) : null;
    if (n !== null) {
      const merged = high ? (n & 15) << 4 : n & 15;
      return ['asm', `lda ${address}`, `and #${high ? '$0F' : '$F0'}`, ...(merged ? [`ora #${hex(merged)}`] : []), `sta ${address}`, 'end']
          .join('\n') + '\n';
    }
    return [`temp1 = ${code}`, 'asm', 'lda temp1', ...(high ? ['asl', 'asl', 'asl', 'asl'] : ['and #$0F']), 'sta temp2', `lda ${address}`,
      `and #${high ? '$0F' : '$F0'}`, 'ora temp2', `sta ${address}`, 'end'].join('\n') + '\n';
  };
  const digitRead = (block) => {
    const {address, high} = digitOf(block);
    const result = B.preambleResult();
    return ['asm', `lda ${address}`, ...(high ? ['lsr', 'lsr', 'lsr', 'lsr'] : ['and #$0F']), `sta ${result}`, 'end', result].join('\n');
  };
  forBlock['score_digit_get'] = function(block) {
    return [digitRead(block), B.ORDER_ATOMIC];
  };
  forBlock['score_digit_set'] = function(block) {
    const {address, high} = digitOf(block);
    return digitPoke(address, high, value(block, 'VALUE') || '0');
  };
  // (As the 2600's: the digit's new number is kept to 4 bits, the digit beside it does not change.)
  forBlock['score_digit_change'] = function(block) {
    const {address, high} = digitOf(block);
    const read = digitRead(block).split('\n');
    const current = read.pop();
    const delta = value(block, 'DELTA') || '1';
    const n = literalOf(block, 'DELTA', delta);
    return read.join('\n') + '\n' + digitPoke(address, high, n !== null && n < 0 ? `${current} - ${-n}` : `${current} + ${delta}`);
  };
  forBlock['score_digits_decimal_set'] = function(block) {
    const byteIndex = Math.max(0, Math.min(2, Number(block.getFieldValue('PAIR')) || 0));
    return ['asm', `lda ${B.variableName(block.getFieldValue('VAR'))}`, `sta ${score(byteIndex)}`, 'end'].join('\n') + '\n';
  };

  // The score color: the color register the digits show (other things drawn in that palette color change with it).
  const colorVar = () => {
    B.scoreColorUsed = true;
    return B.devVar('_scorecol');
  };
  const colorWrite = () => `${B.scoreData().register} = ${colorVar()}`;
  forBlock['score_color_get'] = function() {
    return [colorVar(), B.ORDER_ATOMIC];
  };
  forBlock['score_color_set'] = function(block) {
    return [`${colorVar()} = ${value(block, 'VALUE') || '0'}`, colorWrite()].join('\n') + '\n';
  };
  forBlock['score_color_change'] = function(block) {
    const delta = value(block, 'DELTA') || '1';
    const n = literalOf(block, 'DELTA', delta);
    const v = colorVar();
    return [n !== null && n < 0 ? `${v} = ${v} - ${-n}` : `${v} = ${v} + ${delta}`, colorWrite()].join('\n') + '\n';
  };
  forBlock['score_font_set'] = function(block) {
    const cfg = config();
    if (secondaryScoreFontName(cfg.scoreFont, cfg.secondaryScoreFont) === null) return 'rem No secondary score font chosen on the Score tab\n';
    B.scoreFontSwitched = true;
    return `${B.devVar('_scorefont')} = ${block.getFieldValue('FONT') === 'secondary' ? 1 : 0}\n`;
  };

  // ---------------------------------------------------------------- The program's part
  // {subroutines, setup}: the score's subroutines (_scoreplot when it is shown) and its setup. digitBase: the character of the first
  // font's 0 in the graphic.
  B.scoreProgram = function(digitBase) {
    const data = this.scoreData();
    const dc = data.charsPerDigit;
    const chars = data.shown ? this.devVar('_scorechars', SCORE_DIGITS * dc) : null;
    // (A character is 2 bytes, so its number is its place in the graphic in bytes: a digit is 2 * its characters a number on.)
    const fontStride = DECIMAL_DIGIT_COUNT * 2 * dc;
    const switched = this.scoreFontSwitched;
    const fontVar = switched ? this.devVar('_scorefont') : null;
    const base = switched ? this.devVar('_scorebase') : null;
    const add = switched ? ['clc', `adc ${base}`] : ['clc', `adc #${digitBase}`];
    // A digit's character(s) from A (its number times 2 * the characters a digit takes), at X in _scorechars.
    const store = [...add, `sta ${chars},x`, 'inx', ...(dc > 1 ? ['clc', 'adc #2', `sta ${chars},x`, 'inx'] : [])];
    const width = SCORE_DIGITS * dc;
    const subroutines = [...(data.shown ? ['@_scoreplot', 'asm',
      // (The font: the first's 0, or the second's.)
      ...(switched ? [`lda #${digitBase}`, `ldx ${fontVar}`, 'beq _scoreplot0', `lda #${digitBase + fontStride}`, '@_scoreplot0',
        `sta ${base}`] : []),
      // (Written in the time between frames, so the screen never shows the digits half written.)
      '@_scorewait', 'lda visibleover', 'bne _scorewait', 'ldx #0', 'ldy #0',
      '@_scoreplot1', 'lda score0,y', 'and #$F0', 'lsr', 'lsr', ...(dc > 1 ? [] : ['lsr']), ...store,
      'lda score0,y', 'and #$0F', 'asl', ...(dc > 1 ? ['asl'] : []), ...store, 'iny', 'cpy #3', 'bne _scoreplot1',
      `lda #<${chars}`, 'sta temp1', `lda #>${chars}`, 'sta temp2', `lda #${hex((data.palette << 5) | ((32 - width) & 31))}`, 'sta temp3',
      `lda #${SCORE_X}`, 'sta temp4', `lda #${data.zone}`, 'sta temp5', 'jmp plotcharacters', 'end'] : []),
    ...(this.scoreBcdUsed ? ['asm',
      // temp1 as decimal digits: temp2 the hundreds (by 200 and 100), temp3 the tens (by 80, 40, 20 and 10, each a bit) and the ones.
      '@_scorebcd', 'lda temp1', 'ldx #0', 'cmp #200', 'bcc _scorebcd1', 'sbc #200', 'ldx #2', 'bne _scorebcd2', '@_scorebcd1', 'cmp #100',
      'bcc _scorebcd2', 'sbc #100', 'ldx #1', '@_scorebcd2', 'stx temp2', 'ldx #0', 'stx temp3',
      ...[80, 40, 20, 10].flatMap((step) => [`cmp #${step}`, `bcc _scorebcd${step}`, `sbc #${step}`, `@_scorebcd${step}`, 'rol temp3']),
      'sta temp1', 'lda temp3', 'asl', 'asl', 'asl', 'asl', 'ora temp1', 'sta temp3', 'rts', 'end',
    ] : [])];
    const setup = [
      ...(this.scoreColorUsed ? [`${this.devVar('_scorecol')} = ${hex(data.color)}`] : []),
    ];
    return {subroutines: subroutines.join('\n'), setup};
  };
};
