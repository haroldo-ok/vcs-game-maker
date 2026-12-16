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
//
// The score bars (the Score bar blocks): two bytes, _scorebar1 and _scorebar2, each a row of 8 units of 4 color clocks in the score's
// zone, bar 1 left of the score and bar 2 right of it, each growing out from the score (bit 0 is the unit next to it), as the 2600's.
// A unit is drawn with characters after the digits in the graphic (one for each pattern of the units a character holds, the empty
// tile for none). The two scores (the Score tab's Score layout, and the layouts Set score layout blocks name): the score is still one
// number of six digits, drawn as two groups with a gap; Score left and Score right read and change the digits of a group.
import {useConfigurationStorage} from '../../hooks/project';
import {FORMATS_7800, palettes7800Of, shownColor} from '../../utils/sprite-7800';
import {DECIMAL_DIGIT_COUNT, DIGIT_HEIGHT, DIGIT_WIDTH, fontToDigits, resolveScoreDigitBytes, secondaryScoreFontName}
from '../../utils/score-font';
import {scoreShown7800, tileClocksOf} from '../../utils/tiles-7800';
import {DEFAULTS_7800} from '../../hooks/rom-7800';
import {SCORE_LAYOUTS, scoreLayoutKeysOf} from '../bbasic/score-layout';

// The score's x (in color clocks: the middle of the screen for its 48) and its digits.
const SCORE_X = 56;
const SCORE_DIGITS = 6;
// The score bars' x (each 32 clocks: 8 units of 4) and the gap between the two scores of a two score layout (clocks on each side).
const BAR_X = [16, 112];
const BAR_UNITS = 8;
const SPLIT_GAP = 4;
// The most units a health bar (a solid block) and a lives bar (a dot, then a gap) hold.
const HEALTH_MAX = 8;
const LIVES_MAX = 4;
// A fade of the score's color: the frames given over this are the frames a step takes; a step moves the luminance this much (as the text's).
const FADE_STEPS = 4;
const FADE_INCREMENT = 4;
// The most characters a character object is wide (its width is 5 bits, 0 being 32).
const PLOT_MAX = 32;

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
    const clocks = tileClocksOf(format, this.backgroundData().bytes);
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
    // (The bars' characters: each pattern of the units one holds but the empty one, the rows of the digits lit.)
    const bars = this.scoreBarsUsed ? this.scoreBarLayout() : null;
    const barPixel = this.scoreBarsSeparateColor() ? this.scoreBarPaint().pixel : data.pixel;
    const unitWidth = bars ? tileWidth / bars.unitsPerChar : 0;
    return Array.from({length: zoneHeight}, (_, y) => [
      ...glyphs.flatMap((glyph) => Array.from({length: digitWidth}, (__, x) => {
        const bit = Math.floor(x / data.pixelsPerBit);
        const row = glyph[y - top];
        return bit < DIGIT_WIDTH && row && row[bit] ? data.pixel : 0;
      })),
      ...(bars ? Array.from({length: bars.patterns - 1}, (__, i) => i + 1).flatMap((pattern) => Array.from({length: tileWidth}, (___, x) => {
        const unit = Math.floor(x / unitWidth);
        const lit = (pattern >> (bars.unitsPerChar - 1 - unit)) & 1;
        return lit && y >= top && y < top + DIGIT_HEIGHT ? barPixel : 0;
      })) : []),
    ]);
  };

  // How the bars are made of characters: a unit is 4 clocks, so a character (2, 4 or 8 clocks) holds part of one or 1 or 2 units.
  // {unitsPerChar, charsPerUnit, patterns: the patterns of a character's units, width: a bar's characters}.
  B.scoreBarLayout = function() {
    const clocks = 8 / this.scoreData().charsPerDigit;
    const unitsPerChar = Math.max(1, clocks / 4);
    const charsPerUnit = Math.max(1, 4 / clocks);
    return {unitsPerChar, charsPerUnit, patterns: 2 ** unitsPerChar, width: BAR_UNITS / unitsPerChar * charsPerUnit};
  };
  // The bars' color, when a block sets it: another color of the score's palette than the digits' (its color register is what the
  // block sets, so other things drawn in that color of the palette change with it).
  B.scoreBarPaint = function() {
    const cfg = config();
    const digits = Math.max(1, Math.min(3, Math.round(Number(cfg.scoreColor7800 ?? DEFAULTS_7800.scoreColor7800)) || 1));
    return this.characterPaint(cfg.scorePalette7800 ?? DEFAULTS_7800.scorePalette7800, digits % 3 + 1);
  };
  // Whether the bars have a separate color (scoreBarPaint's): a block sets it, or a flash of the bars needs it.
  B.scoreBarsSeparateColor = function() {
    return this.scoreBarColorUsed || this.scoreFlashBars;
  };
  // The score's background row (Score set background color): the third color of the score's palette (not the digits' or the bars').
  B.scoreBkPaint = function() {
    const cfg = config();
    const digits = Math.max(1, Math.min(3, Math.round(Number(cfg.scoreColor7800 ?? DEFAULTS_7800.scoreColor7800)) || 1));
    return this.characterPaint(cfg.scorePalette7800 ?? DEFAULTS_7800.scorePalette7800, (digits + 1) % 3 + 1);
  };
  // The color the score's background row starts in: the Score tab's Score background color, black when it is the background's.
  B.scoreBkStart = function() {
    const byte = config().scoreBkColor;
    return Number.isFinite(Number(byte)) && byte !== null && byte !== '' ? Number(byte) & 255 : 0;
  };
  // The background row's paint when the score has one: a block sets its color, the score is shown, and the tiles' format draws it in a
  // pixel the digits and the bars' color are not drawn in (else null, with a warning). (From the settings only: the block asks while the
  // blocks are made, before it is known whether the bars have a separate color.)
  B.scoreBkRow = function() {
    if (this.scoreBkRowMade !== undefined) return this.scoreBkRowMade;
    let row = null;
    if (this.scoreBkUsed && this.scoreData().shown) {
      const paint = this.scoreBkPaint();
      const taken = [this.scoreData().pixel, this.scoreBarPaint().pixel];
      if (taken.includes(paint.pixel)) {
        this.warnings.push('Score set background color: the tiles\' format has no third color of the score palette to draw the score\'s background in; it does nothing.');
      } else {
        row = paint;
      }
    }
    this.scoreBkRowMade = row;
    return row;
  };
  // The two score layouts in the program (scoreLayoutKeysOf: the Score tab's first, then those Set score layout blocks name); [] for one score.
  B.scoreLayoutScan = function() {
    this.scoreLayoutsUsed = [...new Set(this.enabledBlocks.filter((block) => block.type === 'score_layout_set')
        .map((block) => block.getFieldValue('LAYOUT')))];
  };
  B.scoreLayoutKeys = function() {
    const cfg = config();
    return scoreShown7800(cfg) ? scoreLayoutKeysOf(cfg, this.scoreLayoutsUsed || []) : [];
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
  // Score line colors hue: the score has one color on the 7800, so its hue (the top 4 bits) is the value's and its brightness stays.
  forBlock['score_line_hue_set'] = function(block) {
    const v = colorVar();
    return [`${v} = (${v} & $0F) | ((${value(block, 'VALUE') || '0'}) & $F0)`, colorWrite()].join('\n') + '\n';
  };
  // Fade Score color to: as the text's fade (the luminance a step toward the color's, in its hue, FADE_STEPS steps over the frames); given
  // again while it fades to the same color it goes on, and a color the score has already does nothing. _scoreplot does the steps.
  const fadeBits = () => ({on: B.flagBit('scfx', 'fading'), done: B.flagBit('scfx', 'faded')});
  forBlock['score_fade_to'] = function(block) {
    B.scoreFade = true;
    const {on} = fadeBits();
    const [c, target, pace, timer] = [B.preambleResult(), B.devVar('_scft'), B.devVar('_scfp'), B.devVar('_scfm')];
    const frames = value(block, 'FRAMES') || '1';
    const n = B.literalOf(frames);
    const reset = B.newLabel('scfade');
    const skip = B.newLabel('scfade');
    return [`${c} = ${value(block, 'VALUE') || '0'}`, `if ${target} <> ${c} then goto ${reset}`, `if ${on} then goto ${skip}`,
      `if ${colorVar()} = ${c} then goto ${skip}`, `@${reset}`, `${target} = ${c}`,
      ...(n !== null ? [`${pace} = ${Math.max(1, Math.min(255, Math.floor(n / FADE_STEPS)))}`] :
        [`${pace} = (${frames}) / ${FADE_STEPS}`, `if ${pace} = 0 then ${pace} = 1`]),
      `${timer} = ${pace}`, `${on} = 1`, `@${skip}`].join('\n') + '\n';
  };
  forBlock['score_fade_finished'] = function(block) {
    B.scoreFade = true;
    colorVar();
    const skip = B.newLabel('scfaded');
    return [`if !${fadeBits().done} then goto ${skip}`, B.statementToCode(block, 'DO'), `@${skip}`].join('\n') + '\n';
  };
  // Flash Score color: the digits, the bars or both show the color for the frames, then their usual color for as many, the times given (kept to
  // 127). Each kind (d the digits, b the bars) counts its phases down from twice the times: the color shows while they are even and not 0.
  // Its color stays in _scorecol (the bars': _sbcol, or the digits' when they follow them), so _scoreplot writes the register each frame.
  const flashVars = (kind) => ['c', 'p', 't', 'n'].map((part) => B.devVar(`_sfl${part}${kind}`));
  forBlock['score_flash'] = function(block) {
    const target = block.getFieldValue('TARGET');
    const kinds = target === 'digits' ? ['d'] : target === 'bars' ? ['b'] : ['d', 'b'];
    const color = value(block, 'VALUE') || '0';
    const frames = value(block, 'FRAMES') || '1';
    const times = value(block, 'TIMES') || '1';
    colorVar();
    kinds.forEach((kind) => B.scoreFlashes.add(kind));
    if (kinds.includes('b')) B.scoreBarsUsed = true;
    const first = B.preambleResult();
    const lines = [`${first} = ${color}`];
    kinds.forEach((kind) => {
      const [c, p, t, n] = flashVars(kind);
      lines.push(`${c} = ${first}`, `${p} = ${frames}`, `if ${p} = 0 then ${p} = 1`, `${n} = ${times}`, `if ${n} > 127 then ${n} = 127`,
          `${n} = ${n} * 2`, `${t} = ${p}`);
    });
    return lines.join('\n') + '\n';
  };
  // Score set background color: a row of filled characters behind the score, as wide as the screen, in a color of the score's palette
  // that is not the digits' or the bars' (see scoreBkPaint; the register is the color).
  forBlock['score_bk_color_set'] = function(block) {
    if (!B.scoreBkRow()) return '';
    return `${B.scoreBkRow().register} = ${value(block, 'VALUE') || '0'}\n`;
  };
  forBlock['score_font_set'] = function(block) {
    const cfg = config();
    if (secondaryScoreFontName(cfg.scoreFont, cfg.secondaryScoreFont) === null) return 'rem No secondary score font chosen on the Score tab\n';
    B.scoreFontSwitched = true;
    return `${B.devVar('_scorefont')} = ${block.getFieldValue('FONT') === 'secondary' ? 1 : 0}\n`;
  };

  // ---------------------------------------------------------------- The score bars
  const barVar = (block) => {
    B.scoreBarsUsed = true;
    return B.devVar(block.getFieldValue('VAR') === 'pfscore2' ? '_scorebar2' : '_scorebar1');
  };
  forBlock['score_bar_get'] = function(block) {
    return [barVar(block), B.ORDER_ATOMIC];
  };
  forBlock['score_bar_set'] = function(block) {
    return `${barVar(block)} = ${value(block, 'VALUE') || '0'}\n`;
  };
  forBlock['score_bar_change'] = function(block) {
    const bar = barVar(block);
    const delta = value(block, 'DELTA') || '0';
    const n = literalOf(block, 'DELTA', delta);
    return `${bar} = ${bar} ${n !== null && n < 0 ? `- ${-n}` : `+ ${delta}`}\n`;
  };
  // The units a bar shows: the bits set in its byte.
  forBlock['score_bar_units'] = function(block) {
    const bar = barVar(block);
    const result = B.preambleResult();
    const loop = B.newLabel('scorebarunits');
    const skip = B.newLabel('scorebarunits');
    return [['asm', `lda ${bar}`, 'ldx #8', 'ldy #0', `@${loop}`, 'lsr', `bcc ${skip}`, 'iny', `@${skip}`, 'dex', `bne ${loop}`, `sty ${result}`,
      'end', result].join('\n'), B.ORDER_ATOMIC];
  };
  // A health bar of N units is N bits from bit 0 (a step: one more bit), a lives bar of N dots is N times the bits 10 (a step: two more
  // bits, the lower clear); a count above the most the bar holds is kept to it. A number known when the program is built is worked out
  // here; a value worked out while it runs counts the steps (only up: a negative change is a typed number, as on the 2600).
  const steps = (lives) => (lives ? ['asl', 'asl', 'ora #2'] : ['sec', 'rol']);
  const backSteps = (lives) => (lives ? ['lsr', 'lsr'] : ['lsr']);
  const barFill = (block, name, lives, fromZero) => {
    const bar = barVar(block);
    const max = lives ? LIVES_MAX : HEALTH_MAX;
    const code = value(block, name) || '0';
    const n = literalOf(block, name, code);
    if (n !== null) {
      const count = Math.min(Math.abs(n), max);
      if (!fromZero && !count) return '';
      const step = !fromZero && n < 0 ? backSteps(lives) : steps(lives);
      return ['asm', fromZero ? 'lda #0' : `lda ${bar}`, ...Array.from({length: count}, () => step).flat(), `sta ${bar}`, 'end'].join('\n') + '\n';
    }
    const loop = B.newLabel('scorebar');
    const store = B.newLabel('scorebar');
    const counted = B.newLabel('scorebar');
    return [`temp1 = ${code}`, 'asm', fromZero ? 'lda #0' : `lda ${bar}`, 'ldx temp1', `beq ${store}`, `cpx #${max + 1}`, `bcc ${counted}`,
      `ldx #${max}`, `@${counted}`, `@${loop}`, ...steps(lives), 'dex', `bne ${loop}`, `@${store}`, `sta ${bar}`, 'end'].join('\n') + '\n';
  };
  forBlock['score_bar_set_health'] = (block) => barFill(block, 'VALUE', false, true);
  forBlock['score_bar_set_lives'] = (block) => barFill(block, 'VALUE', true, true);
  forBlock['score_bar_change_health'] = (block) => barFill(block, 'DELTA', false, false);
  forBlock['score_bar_change_lives'] = (block) => barFill(block, 'DELTA', true, false);
  // One flat color for the bars (see scoreBarPaint).
  // (With a flash of the bars in the program, _sbcol keeps the color for the frames after it.)
  forBlock['score_bar_color_set'] = function(block) {
    B.scoreBarsUsed = true;
    B.scoreBarColorUsed = true;
    if (!B.scoreFlashBars) return `${B.scoreBarPaint().register} = ${value(block, 'VALUE') || '0'}\n`;
    const kept = B.devVar('_sbcol');
    return [`${kept} = ${value(block, 'VALUE') || '0'}`, `${B.scoreBarPaint().register} = ${kept}`].join('\n') + '\n';
  };

  // ---------------------------------------------------------------- The two scores
  // The code of a block for each layout in the program: with one, the code itself; with several, a test of the one showing (_scorelay,
  // its place in the list) before each. The one score has no left and right score: whenNormal.
  const forEachLayout = (keys, lines, whenNormal = '') => {
    const of = (key) => (key === 'normal' ? whenNormal : lines(key));
    if (keys.length === 1) return of(keys[0]);
    const showing = B.devVar('_scorelay');
    const done = B.newLabel('scorelay');
    const labels = keys.map(() => B.newLabel('scorelay'));
    return [...keys.slice(1).map((key, i) => `if ${showing} = ${i + 1} then goto ${labels[i + 1]}`), of(keys[0]), `goto ${done}`,
      ...keys.slice(1).flatMap((key, i) => [`@${labels[i + 1]}`, of(key), `goto ${done}`]), `@${done}`].filter((line) => line !== '').join('\n');
  };
  const layoutKeysOrNote = () => {
    const keys = B.scoreLayoutKeys();
    if (!keys.length) B.warnings.push('The Score left and Score right blocks need a two score layout (Score tab); they do nothing now.');
    return keys;
  };
  // A side's digits (0 to 5 from the left), and the bytes of the score they are in: {byte, mask} (mask: 'F0' or '0F' for half a byte).
  const sideDigits = (layout, side) => {
    const left = SCORE_LAYOUTS[layout].left;
    return side === 'left' ? Array.from({length: left}, (_, i) => i) : Array.from({length: SCORE_DIGITS - left}, (_, i) => left + i);
  };
  const sideParts = (digits) => [0, 1, 2].map((byte) => {
    const inByte = digits.filter((digit) => Math.floor(digit / 2) === byte);
    if (!inByte.length) return null;
    return {byte, mask: inByte.length === 2 ? null : (inByte[0] % 2 === 0 ? 'F0' : '0F')};
  }).filter(Boolean);
  // Adds one to a side (its last digit), or takes one away, count times (temp1, or a number), stopping where the side is at its largest
  // (all 9s) or 0: a side never carries into the other or past the score.
  const sideChange = (layout, side, count, down) => {
    const digits = sideDigits(layout, side);
    const last = digits[digits.length - 1];
    const unit = [0, 0, 0];
    unit[Math.floor(last / 2)] = last % 2 === 0 ? 0x10 : 0x01;
    const loop = B.newLabel('scoreside');
    const go = B.newLabel('scoreside');
    const done = B.newLabel('scoreside');
    const limit = (mask) => (down ? 0 : (mask === 'F0' ? 0x90 : mask === '0F' ? 0x09 : 0x99));
    return ['asm', typeof count === 'number' ? `ldx #${count}` : `ldx ${count}`, `beq ${done}`, `@${loop}`,
      ...sideParts(digits).flatMap(({byte, mask}) => [`lda ${score(byte)}`, ...(mask ? [`and #$${mask}`] : []), `cmp #${hex(limit(mask))}`,
        `bne ${go}`]),
      `jmp ${done}`, `@${go}`, 'sed', down ? 'sec' : 'clc',
      ...[2, 1, 0].flatMap((byte) => [`lda ${score(byte)}`, `${down ? 'sbc' : 'adc'} #${hex(unit[byte])}`, `sta ${score(byte)}`]),
      'cld', 'dex', `bne ${loop}`, `@${done}`, 'end'].join('\n');
  };
  const sideClear = (layout, side) => ['asm', ...sideParts(sideDigits(layout, side)).flatMap(({byte, mask}) => (mask ?
    [`lda ${score(byte)}`, `and #$${mask === 'F0' ? '0F' : 'F0'}`, `sta ${score(byte)}`] : ['lda #0', `sta ${score(byte)}`])), 'end'].join('\n');
  // (A count: a typed number, kept to 255, with whether it takes away; else the value, in temp1.)
  const countOf = (block, name) => {
    const code = value(block, name) || '0';
    const n = literalOf(block, name, code);
    if (n !== null) return {pre: '', count: Math.min(255, Math.abs(n)), down: n < 0};
    return {pre: `temp1 = ${code}`, count: 'temp1', down: false};
  };
  ['left', 'right'].forEach((side) => {
    forBlock[`score_${side}_change`] = function(block) {
      const keys = layoutKeysOrNote();
      if (!keys.length) return '';
      const {pre, count, down} = countOf(block, 'DELTA');
      return [pre, forEachLayout(keys, (layout) => sideChange(layout, side, count, down))].filter(Boolean).join('\n') + '\n';
    };
    forBlock[`score_${side}_set`] = function(block) {
      const keys = layoutKeysOrNote();
      if (!keys.length) return '';
      const {pre, count} = countOf(block, 'VALUE');
      return [pre, forEachLayout(keys, (layout) => [sideClear(layout, side), ...(count === 0 ? [] : [sideChange(layout, side, count, false)])]
          .join('\n'))].filter(Boolean).join('\n') + '\n';
    };
    // The side as a number: value * 10 + digit for each digit, 255 when it would pass it (a value of 26 or more times 10 does).
    forBlock[`score_${side}_get`] = function() {
      const keys = layoutKeysOrNote();
      if (!keys.length) return ['0', B.ORDER_ATOMIC];
      const result = B.preambleResult();
      const lines = (layout) => {
        const max = B.newLabel('scorevalue');
        const done = B.newLabel('scorevalue');
        const toMax = () => {
          const fine = B.newLabel('scorevalue');
          return [`bcc ${fine}`, `jmp ${max}`, `@${fine}`];
        };
        return ['asm', 'lda #0', `sta ${result}`, ...sideDigits(layout, side).flatMap((digit) => [
          `lda ${result}`, 'cmp #26', ...toMax(), 'asl', 'sta temp1', 'asl', 'asl', 'clc', 'adc temp1', `sta ${result}`,
          `lda ${score(Math.floor(digit / 2))}`, ...(digit % 2 === 0 ? ['lsr', 'lsr', 'lsr', 'lsr'] : ['and #$0F']), 'clc', `adc ${result}`,
          ...toMax(), `sta ${result}`,
        ]), `jmp ${done}`, `@${max}`, 'lda #255', `sta ${result}`, `@${done}`, 'end'].join('\n');
      };
      return [[forEachLayout(keys, lines, `${result} = 0`), result].join('\n'), B.ORDER_ATOMIC];
    };
  });
  forBlock['score_layout_set'] = function(block) {
    const keys = B.scoreLayoutKeys();
    const at = keys.indexOf(block.getFieldValue('LAYOUT'));
    if (keys.length < 2 || at < 0) return '';
    return `${B.devVar('_scorelay')} = ${at}\n`;
  };

  // ---------------------------------------------------------------- The program's part
  // The color work of each frame, at the start of _scoreplot: the fade's step (done the frame it gets there), then each flash's (its
  // timer, and the color its register shows: the flash's while its phases are even and not 0, else the color it keeps).
  const bitParts = (flag) => {
    const [, byte, bit] = /^(.*)\{(\d+)\}$/.exec(flag);
    return {byte, mask: 1 << Number(bit)};
  };
  B.scoreColorWork = function() {
    const lines = [];
    const col = this.scoreColorUsed ? this.devVar('_scorecol') : null;
    const register = this.scoreData().register;
    if (this.scoreFade) {
      const on = bitParts(B.flagBit('scfx', 'fading'));
      const done = bitParts(B.flagBit('scfx', 'faded'));
      const [target, pace, timer] = [this.devVar('_scft'), this.devVar('_scfp'), this.devVar('_scfm')];
      lines.push(`lda ${done.byte}`, `and #${255 - done.mask}`, `sta ${done.byte}`, `lda ${on.byte}`, `and #${on.mask}`, 'beq _scfx9',
          `dec ${timer}`, 'bne _scfx9', `lda ${pace}`, `sta ${timer}`, `lda ${target}`, 'and #$0F', 'sta temp1', `lda ${col}`, 'and #$0F',
          'cmp temp1', 'beq _scfx5', 'bcc _scfx2',
          // (Down: carry set from the compare.)
          `sbc #${FADE_INCREMENT}`, 'bcc _scfx5', 'cmp temp1', 'bcc _scfx5', 'beq _scfx5', 'jmp _scfx3',
          // (Up: carry clear.)
          '@_scfx2', `adc #${FADE_INCREMENT}`, 'cmp temp1', 'bcs _scfx5',
          '@_scfx3', 'sta temp1', `lda ${target}`, 'and #$F0', 'ora temp1', `sta ${col}`, 'jmp _scfx8',
          '@_scfx5', `lda ${target}`, `sta ${col}`, `lda ${on.byte}`, `and #${255 - on.mask}`, `sta ${on.byte}`, `lda ${done.byte}`,
          `ora #${done.mask}`, `sta ${done.byte}`,
          '@_scfx8', `lda ${col}`, `sta ${register}`, '@_scfx9');
    }
    const flash = (kind, normal, reg) => {
      const [c, p, t, n] = ['c', 'p', 't', 'n'].map((part) => this.devVar(`_sfl${part}${kind}`));
      const label = `_scfl${kind}`;
      lines.push(`lda ${n}`, `beq ${label}1`, `dec ${t}`, `bne ${label}1`, `lda ${p}`, `sta ${t}`, `dec ${n}`,
          `@${label}1`, `lda ${n}`, `beq ${label}2`, 'and #1', `bne ${label}2`, `lda ${c}`, `jmp ${label}3`,
          `@${label}2`, `lda ${normal}`, `@${label}3`, `sta ${reg}`);
    };
    if (this.scoreFlashes.has('d')) flash('d', col, register);
    if (this.scoreFlashes.has('b') && this.scoreBarsUsed) {
      flash('b', this.scoreBarColorUsed ? this.devVar('_sbcol') : col, this.scoreBarPaint().register);
    }
    return lines;
  };

  // {subroutines, setup}: the score's subroutines (_scoreplot when it is shown) and its setup. digitBase: the character of the first
  // font's 0 in the graphic.
  B.scoreProgram = function(digitBase) {
    const data = this.scoreData();
    const dc = data.charsPerDigit;
    const bytes = this.backgroundData().bytes;
    const chars = data.shown ? this.devVar('_scorechars', SCORE_DIGITS * dc) : null;
    // (A character's number is its place in the graphic in bytes: a digit is its characters times a character's bytes (2, or 1) a
    // number on; shifts is the power of 2 that is.)
    const step = bytes * dc;
    const shifts = Math.log2(step);
    const fontStride = DECIMAL_DIGIT_COUNT * step;
    const switched = this.scoreFontSwitched;
    const fontVar = switched ? this.devVar('_scorefont') : null;
    const base = switched ? this.devVar('_scorebase') : null;
    const add = switched ? ['clc', `adc ${base}`] : ['clc', `adc #${digitBase}`];
    // A digit's character(s) from A (its number times step: a character's bytes times the characters a digit takes), at X in _scorechars.
    const store = [...add, `sta ${chars},x`, 'inx', ...Array.from({length: dc - 1}, () => ['clc', `adc #${bytes}`, `sta ${chars},x`, 'inx']).flat()];
    const width = SCORE_DIGITS * dc;
    // (A plot of characters: their address, the palette and width byte, x, the score's zone; temp1 to temp5, as plotcharacters takes them.)
    // (With a Score card on the title screen the zone is in _scorez: the card's while the title shows, b7800/titlescreen.js.)
    const zone = this.titleScoreCard ? this.devVar('_scorez') : `#${data.zone}`;
    const plotArgs = (lo, hi, paletteWidth, x) => [lo, 'sta temp1', hi, 'sta temp2', paletteWidth, 'sta temp3', x, 'sta temp4',
      `lda ${zone}`, 'sta temp5'];
    const paletteWidth = (chars) => hex((data.palette << 5) | ((32 - chars) & 31));
    // The bars: each bar's units into its characters (bar 1 from bit 7, its unit on the left, bar 2 from bit 0), then plotted.
    const bars = this.scoreBarsUsed ? this.scoreBarLayout() : null;
    const barBase = digitBase + this.scoreFonts().length * fontStride;
    const barLines = bars ? [1, 2].flatMap((n) => {
      const bar = this.devVar(`_scorebar${n}`);
      const barChars = this.devVar(`_scorebarchars${n}`, bars.width);
      return [`lda ${bar}`, 'sta temp6', 'ldx #0', `@_scorebarloop${n}`, 'lda #0',
        ...Array.from({length: bars.unitsPerChar}, () => [n === 1 ? 'asl temp6' : 'lsr temp6', 'rol']).flat(), 'tay', 'lda _scorebarglyph,y',
        ...Array.from({length: bars.charsPerUnit}, () => [`sta ${barChars},x`, 'inx']).flat(), `cpx #${bars.width}`, `bne _scorebarloop${n}`,
        ...plotArgs(`lda #<${barChars}`, `lda #>${barChars}`, `lda #${paletteWidth(bars.width)}`, `lda #${BAR_X[n - 1]}`), 'jsr plotcharacters'];
    }) : [];
    // The digits: one plot, or with two scores two (the left digits, a gap, the right ones); with several layouts, the one showing's
    // (_scorelay) from tables.
    const keys = this.scoreLayoutKeys();
    const split = (key) => SCORE_LAYOUTS[key].right ? SCORE_LAYOUTS[key].left * dc : width;
    const leftX = (key) => (SCORE_LAYOUTS[key].right ? SCORE_X - SPLIT_GAP : SCORE_X);
    const rightX = (key) => SCORE_X + SCORE_LAYOUTS[key].left * 8 + SPLIT_GAP;
    const several = keys.length > 1;
    const pick = (table, valueOf) => (several ? `lda ${table},x` : `lda #${valueOf(keys[0])}`);
    const anyNormal = keys.includes('normal');
    const plotLines = !keys.length ?
      [...plotArgs(`lda #<${chars}`, `lda #>${chars}`, `lda #${paletteWidth(width)}`, `lda #${SCORE_X}`), 'jmp plotcharacters'] :
      [...(several ? [`ldx ${this.devVar('_scorelay')}`] : []),
        ...plotArgs(`lda #<${chars}`, `lda #>${chars}`, pick('_scorelw', (key) => paletteWidth(split(key))), pick('_scorelx', leftX)),
        'jsr plotcharacters', ...(several ? [`ldx ${this.devVar('_scorelay')}`] : []),
        // (The right digits start split characters on; the one score has none.)
        pick('_scorerw', (key) => (split(key) === width ? 0 : paletteWidth(width - split(key)))), ...(anyNormal ? ['beq _scoreplot2'] : []), 'sta temp3',
        pick('_scoreroff', split), 'clc', `adc #<${chars}`, 'sta temp1', `lda #>${chars}`, 'adc #0', 'sta temp2',
        pick('_scorerx', rightX), 'sta temp4', `lda ${zone}`, 'sta temp5', 'jmp plotcharacters', ...(anyNormal ? ['@_scoreplot2', 'rts'] : [])];
    const tableOf = (name, valueOf) => [`@${name}`, `.byte ${keys.map((key) => valueOf(key)).join(',')}`];
    // The background row: filled characters across the screen, PLOT_MAX at a time, first (behind the digits and the bars).
    const bkRow = data.shown ? this.scoreBkRow() : null;
    const across = 160 / (8 / dc);
    const fillLines = bkRow ? Array.from({length: Math.ceil(across / PLOT_MAX)}, (_, i) => {
      const chars = Math.min(PLOT_MAX, across - i * PLOT_MAX);
      return [...plotArgs('lda #<_scorefill', 'lda #>_scorefill', `lda #${paletteWidth(chars)}`, `lda #${i * PLOT_MAX * (8 / dc)}`),
        'jsr plotcharacters'];
    }).flat() : [];
    const scoreTables = [
      ...(bkRow ? ['@_scorefill', `.byte ${Array(Math.min(PLOT_MAX, across)).fill(this.characterGraphics().fillChar(bkRow.pixel)).join(',')}`] : []),
      ...(bars ? ['@_scorebarglyph', `.byte ${Array.from({length: bars.patterns}, (_, i) => (i ? barBase + (i - 1) * bytes : 0)).join(',')}`] : []),
      ...(several ? [...tableOf('_scorelw', (key) => paletteWidth(split(key))), ...tableOf('_scorelx', leftX),
        ...tableOf('_scorerw', (key) => (split(key) === width ? 0 : paletteWidth(width - split(key)))), ...tableOf('_scoreroff', split),
        ...tableOf('_scorerx', rightX)] : []),
    ];
    const subroutines = [...(data.shown ? ['@_scoreplot', 'asm',
      // (The font: the first's 0, or the second's.)
      ...(switched ? [`lda #${digitBase}`, `ldx ${fontVar}`, 'beq _scoreplot0', `lda #${digitBase + fontStride}`, '@_scoreplot0',
        `sta ${base}`] : []),
      // (Written in the time between frames, so the screen never shows the digits half written.)
      '@_scorewait', 'lda visibleover', 'bne _scorewait', ...this.scoreColorWork(), ...fillLines, 'ldx #0', 'ldy #0',
      '@_scoreplot1', 'lda score0,y', 'and #$F0', ...Array(4 - shifts).fill('lsr'), ...store,
      'lda score0,y', 'and #$0F', ...Array(shifts).fill('asl'), ...store, 'iny', 'cpy #3', 'bne _scoreplot1',
      ...barLines, ...plotLines, ...scoreTables, 'end'] : []),
    ...(this.scoreBcdUsed ? ['asm',
      // temp1 as decimal digits: temp2 the hundreds (by 200 and 100), temp3 the tens (by 80, 40, 20 and 10, each a bit) and the ones.
      '@_scorebcd', 'lda temp1', 'ldx #0', 'cmp #200', 'bcc _scorebcd1', 'sbc #200', 'ldx #2', 'bne _scorebcd2', '@_scorebcd1', 'cmp #100',
      'bcc _scorebcd2', 'sbc #100', 'ldx #1', '@_scorebcd2', 'stx temp2', 'ldx #0', 'stx temp3',
      ...[80, 40, 20, 10].flatMap((step) => [`cmp #${step}`, `bcc _scorebcd${step}`, `sbc #${step}`, `@_scorebcd${step}`, 'rol temp3']),
      'sta temp1', 'lda temp3', 'asl', 'asl', 'asl', 'asl', 'ora temp1', 'sta temp3', 'rts', 'end',
    ] : [])];
    const setup = [
      ...(this.scoreColorUsed ? [`${this.devVar('_scorecol')} = ${hex(data.color)}`] : []),
      ...(this.scoreFlashBars && this.scoreBarColorUsed ? [`${this.devVar('_sbcol')} = ${hex(this.scoreBarPaint().color)}`] : []),
      ...(bkRow ? [`${bkRow.register} = ${hex(this.scoreBkStart())}`] : []),
    ];
    return {subroutines: subroutines.join('\n'), setup};
  };
};
