'use strict';

import {superchipOn} from '../../utils/superchip';
import {dpcPlusScoreFontPointerLines} from '../../utils/score-font';
import {useConfigurationStorage, appendCompileLog} from '../../hooks/project';
import {cycleScoreOn, isPxe} from '../../utils/pxe';
import {colorByteToBuildBBasic, scoreColorByteOf} from '../../utils/palette';
import {dpcPlusRowLinesFor, pfRowDivisorFor} from '../../utils/playfield-coords';
import {dpcPlusPfresOf, effectiveBackgroundRows} from '../../blocks/background';
import {scoreBarUnitsVarName, scoreLineHueVarName, scoreSideValueVarName} from '../../blocks/score';
import {isInsideFunctionBody} from '../../utils/function-body';
import {dpcPlusScoreFillAsm} from '../../utils/dpc-score-colors';
import {scoreLayoutKeysOf, scoreLayoutLeftUnit, SCORE_LAYOUT_FLAGS_FAMILY} from './score-layout';
import {flagPoolVar, flagPoolBit} from './flag-pool';

// The literal bB identifier itself (not an internal "_xyz" bookkeeping
// name), reserved directly through the normal dev var pool when the Text
// Minikernel is active and the Score tab's picker holds a fixed literal
// (not 'background') - see the scoreBkColorNeedsOwnVar pre-scan in
// generators/bbasic.js's init(). The standard "dim <name> = <letter>"
// mechanism (definitions_['variables'], built from that same pool) then
// declares it automatically, with no aliasing/chaining needed -
// see generateScoreBkColorRuntimeDims below for why that matters.
export const scoreBkColorVarName = () => 'scorebkcolor';

// "Flash Score color": the bytes of the flash of the digits and of the bars (kind 'Digits' or 'Bars'): the phases left (twice the flashes: the color given, the old
// color, the color given ...), the frames left in the phase, the frames of a phase, the color the score had, and the color to flash.
export const SCORE_FLASH_PARTS = [['Phases', 'the phases left (twice the number of flashes)'], ['Timer', 'the frames left in this phase'],
  ['Period', 'the frames of a phase'], ['Orig', 'the color to go back to'], ['Flash', 'the color of the flash']];
export const scoreFlashVarName = (kind, part) => `scoreFlash${kind}${part}`;
// What a Flash Score color block flashes ('Digits', 'Bars'): on DPC+ with "Score bars use the line colors" on and no Score bars set color block, the bars are drawn in
// the colors of the score lines, which are the digits' colors, so they cannot flash alone: they flash with the digits.
export const scoreFlashKinds = (target, config, barsFlat) => {
  const barsWithDigits = config.kernel === 'dpcplus' && !!config.dpcPlusScoreBarColors && !barsFlat;
  if (target === 'digits') return ['Digits'];
  if (barsWithDigits) return ['Digits'];
  return target === 'bars' ? ['Bars'] : ['Digits', 'Bars'];
};

const PFSCORE_ENABLE_CODE = '  const pfscore = 1';

// The score is three bytes of packed BCD, two digits per byte, so each digit is
// one nibble. "score+1" cannot be assigned to directly, but aliasing it with
// dim works. These are aliases onto the existing score bytes, so they cost no
// variable slots.
const scoreDigitAliases = (showVariableComments) => [
  `  dim scorebyte1 = score${showVariableComments ? '  ; first two score digits, byte-addressable' : ''}`,
  `  dim scorebyte2 = score+1${showVariableComments ? '  ; middle two score digits, byte-addressable' : ''}`,
  `  dim scorebyte3 = score+2${showVariableComments ? '  ; last two score digits, byte-addressable' : ''}`,
].join('\n');

/**
 * Locates a score digit within the packed BCD bytes.
 * @param {string} digit Digit number, "1" (leftmost) to "6".
 * @return {{alias: string, address: string, high: boolean}} The dim alias for
 *     reading, the raw address for assembly, and which nibble holds the digit.
 */
const scoreDigitTarget = (digit) => {
  const index = Math.max(0, Math.min(5, parseInt(digit, 10) - 1 || 0));
  const byteIndex = Math.floor(index / 2);
  return {
    alias: `scorebyte${byteIndex + 1}`,
    address: byteIndex ? `score+${byteIndex}` : 'score',
    high: index % 2 === 0,
  };
};

// Shared by score_set and score_digit_set below - pokes a single BCD
// nibble into one of the score's three packed bytes without disturbing
// its partner nibble. batari Basic special-cases any plain assignment
// whose target is the score (or a dim alias of it) to parse a literal
// BCD digit string instead of evaluating an expression, so writing a
// single digit from a runtime value has to drop into inline asm instead.
// temp1/temp2 are only clobbered by drawscreen, which can't run in the
// middle of this. "end" has to sit at column 0, hence the "@" the indent
// normaliser strips.
const buildDigitPokeLines = (address, high, valueExpression) => {
  // A number known at build time needs no temp1 round trip or shifting: its
  // nibble is merged straight in as an immediate (a plain 0 just clears it).
  if (/^\s*\d+\s*$/.test(valueExpression)) {
    const nibble = parseInt(valueExpression, 10) & 0x0F;
    const merged = high ? nibble << 4 : nibble;
    return [
      'asm',
      `lda ${address}`,
      `and #${high ? '$0F' : '$F0'}`,
      ...(merged ? [`ora #$${merged.toString(16).toUpperCase().padStart(2, '0')}`] : []),
      `sta ${address}`,
      '@end',
    ].join('\n');
  }
  return [
    `temp1 = ${valueExpression}`,
    'asm',
    'lda temp1',
    // Four shifts push everything but the low nibble out of the byte, so the
    // mask is only needed for the low digit.
    ...(high ? ['asl', 'asl', 'asl', 'asl'] : ['and #$0F']),
    'sta temp2',
    `lda ${address}`,
    `and #${high ? '$0F' : '$F0'}`,
    'ora temp2',
    `sta ${address}`,
    '@end',
  ].join('\n');
};

// Shared by score_set's literal-VALUE branch and
// generateScanlinesDebugScoreCode below - a plain JS number, known at
// compile time, split into six decimal digits and poked in directly (no
// byte clamp/runtime conversion needed - see score_set's comment for why
// that machinery exists at all, and why it's skipped here). Exported (not
// local to the block-registration closure below) so non-block-triggered
// code can reuse the exact same poke mechanism.
export const pokeScoreLiteral = (value) => {
  const clamped = Math.max(0, Math.min(999999, Math.round(value)));
  const digits = String(clamped).padStart(6, '0').split('');
  // Every digit is known, so each of the three score bytes is written whole (a byte the same as the one before needs no load: 0 to 0 to 0).
  const bytes = [0, 1, 2].map((byteIndex) => {
    const value = `${digits[byteIndex * 2]}${digits[byteIndex * 2 + 1]}`;
    const same = byteIndex > 0 && value === `${digits[byteIndex * 2 - 2]}${digits[byteIndex * 2 - 1]}`;
    return `${same ? '' : `lda #$${value}\n`}sta ${byteIndex ? `score+${byteIndex}` : 'score'}`;
  });
  return ['asm', ...bytes, '@end'].join('\n') + '\n';
};

// Options tab's "Show scanlines used as the score (debug)" toggle
// (config.enableScanlinesDebug) - not a Blockly block at all, since there's
// nothing to configure per-placement, just a project-wide debug switch.
// Prepended to the top-level generated code in Blockly.BBasic.finish()
// (generators/bbasic.js), BEFORE normalizeIndents() runs, the same as every
// other block-generator return value - reusing pokeScoreLiteral's
// "asm...end" digit-poke lines this way (rather than hand-formatting them
// into one of the template's raw Setup-section splices, the "one leading
// space per line, bare zero-indent labels" convention those use) means this
// goes through the exact same indentation handling already proven correct
// for "asm...end" blocks via score_set, instead of a second, unverified
// formatting path. Costs re-poking the same six digits every frame rather
// than once at Setup - harmless (nothing else ever touches these digits
// while this is on) and not worth the extra complexity of a real one-time
// Setup splice for a debug-only feature that's meant to be off before
// shipping anyway. Computed the same way the sprite<->playfield coordinate
// blocks already do (see pfRowDivisorFor's comment in
// utils/playfield-coords.js for why the non-Superchip default has to be
// treated as pfres=12, not the 11 VISIBLE rows effectiveBackgroundRows
// itself returns there) - the kernel draws the playfield as two symmetric
// 96-scanline halves (top then bottom, see that same file's
// "96-scanline-tall half-screen" comment), so the real total is double one
// half's row-height*rows.
// DPC+ is counted in lines, not two-line steps: its rows (dpcPlusPfresOf, 1 to 192) times its row height in lines (dpcPlusRowLinesFor,
// 192 / rows, or twice a pfrowheight set by hand), so 192 unless a row height set by hand makes it more or less. (It was counted as
// the standard kernel's 12 rows of pfRowDivisorFor, which is half the DPC+ row height: 96 rows of 2 lines showed 24.)
export const scanlinesUsedFor = (config) => {
  if (config && config.kernel === 'dpcplus') return Math.round(dpcPlusPfresOf(config) * dpcPlusRowLinesFor(config));
  const rows = superchipOn(config) ? effectiveBackgroundRows(config) : 12;
  return 2 * pfRowDivisorFor(config) * rows;
};

export const generateScanlinesDebugScoreCode = (config) => {
  // (The cycle score writes the score every frame as well, so it is the one that shows when both are on.)
  if (!config || !config.enableScanlinesDebug || cycleScoreOn(config)) return '';
  return pokeScoreLiteral(scanlinesUsedFor(config));
};

export default (Blockly) => {
  Blockly.BBasic[`score_get`] = function(block) {
    // Score getter.
    const code = 'score';
    return [code, Blockly.BBasic.ORDER_ATOMIC];
  };

  Blockly.BBasic[`score_set`] = function(block) {
    // Score setter. batari Basic special-cases "score = <expr>" to parse a
    // LITERAL BCD digit string, not evaluate a real expression - a runtime
    // value (a variable, "framecounter", "loopcounter", ...) just gets its
    // raw BINARY byte poked straight into the packed BCD bytes with no
    // conversion at all, so it displays as whatever decimal digits that
    // byte's  hex NIBBLES happen to spell out, not the actual number -
    // confirmed as a real reported bug this way ("loopcounter" showing a
    // fixed "60", "framecounter" a fixed "54", neither ever changing:
    // exactly what byte 0x60/0x54 read as packed BCD would show). See below
    // for how a literal VALUE (known at compile time) and a runtime
    // expression (only ever a single byte, 0-255) are each handled.
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const blockNumber = Blockly.BBasic.blockNumbers.next('scoreSet');
    const hLoop = `_score_set_hloop_${blockNumber}`;
    const hDone = `_score_set_hdone_${blockNumber}`;
    const tLoop = `_score_set_tens_${blockNumber}_`;
    // A plain integer literal (e.g. a Math Number block) is known at compile
    // time, so it's poked directly as a full 6-digit BCD value here in JS -
    // no byte clamp, no runtime conversion needed. This used to run every
    // literal through the same "clamp to a byte, then convert that byte back
    // to decimal" path built for RUNTIME expressions below, which silently
    // wrapped anything over 255 (confirmed as a real reported bug: typing
    // 111110 displayed "000006", since 111110 mod 256 is 6) - a literal
    // never needed that conversion at all, it can just be split into its
    // six decimal digits directly.
    const literalMatch = /^-?\d+$/.test(argument0.trim());
    if (literalMatch) {
      return pokeScoreLiteral(parseInt(argument0, 10));
    }
    // A RUNTIME expression (a variable, "framecounter", "loopcounter", ...)
    // only ever holds a single byte (0-255), so at most its last three
    // decimal digits are meaningful - converted here via real
    // binary-to-decimal digit extraction (subtraction of 200 or 100, then 80, 40, 20 and
    // 10, not division: a real, reproduced compiler bug ruled out combining
    // division with multiplication in one expression for exactly this kind
    // of conversion, see RAND_OPTIONS' old "1 to 24" comment history in
    // blocks/random.js), with the leading three digits zeroed since a byte
    // can't represent them.
    // In assembly: the hundreds by two compares (200, 100), the tens by four (80, 40, 20, 10), each bit of the tens rotated in from the carry
    // the compare (and the subtract) leaves, the ones what is left; the three bytes of the score written whole (digits 1 to 3 are 0). About 70
    // cycles whatever the value, where the loops of subtractions and the digit by digit writes took about 130 (up to 220) and twice the bytes.
    // (Decimal mode is off here, as it is for every statement: the subtracts are binary.)
    const lines = [
      `temp1 = (${argument0}) & 255`,
      'asm',
      'lda temp1',
      'ldx #0',
      'cmp #200',
      `bcc ${hLoop}`,
      'sbc #200',
      'ldx #2',
      `bne ${hDone}`,
      `@${hLoop}`,
      'cmp #100',
      `bcc ${hDone}`,
      'sbc #100',
      'ldx #1',
      `@${hDone}`,
      'stx score+1',
      'ldx #0',
      'stx score',
      'stx temp2',
      ...[80, 40, 20, 10].flatMap((step) => [`cmp #${step}`, `bcc ${tLoop}${step}`, `sbc #${step}`, `@${tLoop}${step}`, 'rol temp2']),
      'sta temp1',
      'lda temp2',
      'asl',
      'asl',
      'asl',
      'asl',
      'ora temp1',
      'sta score+2',
      '@end',
    ];
    return lines.join('\n') + '\n';
  };

  Blockly.BBasic[`score_change`] = function(block) {
    // Add value to the score.
    const argument0 = Blockly.BBasic.valueToCode(block, 'DELTA',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const isNegativeConstant = /^\s*-\s*\d+\s*$/.test(argument0);
    const operator = isNegativeConstant ? '' : '+';
    return `score = score ${operator} ${argument0}\n`;
  };

  // Two score layouts (Score tab, see score-layout.js): the score is still one BCD number of three bytes (score, score+1, score+2: two digits each),
  // and each side is some of its digits. For each layout and side: the pieces that make up the side (a byte, or a nibble of one: mask 'F0' for the
  // high digit of the byte or '0F' for the low one) and the bytes to clear for a Set.
  const SCORE_SIDES = {
    '3+3': {
      left: {parts: [{byte: 1}, {byte: 2, mask: 'F0'}], clear: ['lda #0', 'sta score', 'lda score+1', 'and #$0F', 'sta score+1']},
      right: {parts: [{byte: 2, mask: '0F'}, {byte: 3}], clear: ['lda score+1', 'and #$F0', 'sta score+1', 'lda #0', 'sta score+2']},
    },
    '4+2': {
      left: {parts: [{byte: 1}, {byte: 2}], clear: ['lda #0', 'sta score', 'sta score+1']},
      right: {parts: [{byte: 3}], clear: ['lda #0', 'sta score+2']},
    },
    '5+1': {
      left: {parts: [{byte: 1}, {byte: 2}, {byte: 3, mask: 'F0'}], clear: ['lda #0', 'sta score', 'sta score+1', 'lda score+2', 'and #$0F', 'sta score+2']},
      right: {parts: [{byte: 3, mask: '0F'}], clear: ['lda score+2', 'and #$F0', 'sta score+2']},
    },
  };
  // The two score layouts in the ROM (the Score tab's first, then the ones Set score layout blocks name); none where the score is one score.
  // The layouts drawn by batari's minikernels: the standard kernel's (DPC+ draws them in its kernel, see dpcPlusScoreLayoutCode in score-layout.js).
  Blockly.BBasic.stdScoreLayoutKeys = function() {
    const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
    return config.kernel === 'dpcplus' ? [] : this.scoreLayoutKeys();
  };
  Blockly.BBasic.scoreLayoutKeys = function() {
    const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
    if (this.isTextMinikernelActive && this.isTextMinikernelActive()) return [];
    return scoreLayoutKeysOf(config, [...(this.scoreLayoutsUsed || [])]);
  };
  const twoScoreLayoutsOrNote = (block) => {
    const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
    const keys = Blockly.BBasic.scoreLayoutKeys();
    if (!keys.length) {
      appendCompileLog('The Score left and Score right blocks need a two score layout (Score tab, standard kernel); they do nothing now.', 'info');
      return null;
    }
    Blockly.BBasic.definitions_['score_digit_aliases'] = scoreDigitAliases(config.showVariableComments ?? false);
    return keys;
  };
  // The code of a block for each layout in the ROM: with one layout the code itself, with several a test of the layout showing before each.
  // The one score layout (normal) has no left and right score: its branch is whenNormal (nothing for the set and change blocks, 0 for the value blocks).
  const forEachScoreLayout = (keys, layoutLines, whenNormal = '') => {
    const lines = (key) => (key === 'normal' ? whenNormal : layoutLines(key));
    if (keys.length === 1) return lines(keys[0]);
    const flags = Blockly.BBasic.nameDB_.getName(flagPoolVar(SCORE_LAYOUT_FLAGS_FAMILY), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const id = Blockly.BBasic.blockNumbers.next('scorelayout');
    const done = `_scorelayout_${id}_done`;
    const out = [];
    keys.slice(1).forEach((key, i) => out.push(`if ${flags}{${flagPoolBit(SCORE_LAYOUT_FLAGS_FAMILY, i)}} then goto _scorelayout_${id}_${i + 1}`));
    out.push(lines(keys[0]), `goto ${done}`);
    keys.slice(1).forEach((key, i) => out.push(`@ _scorelayout_${id}_${i + 1}`, lines(key), `goto ${done}`));
    out.push(`@ ${done}`);
    return out.join('\n');
  };
  // Adds to (or subtracts from) one side of the score N times (N up to 255): one point of the left score is 1000, 100 or 10 of the score (the right: 1),
  // and a side that is at its largest score (or 0) is left as it is, so the score of one side never carries into the other.
  const scoreSideChangeLines = (layout, side, amount, blockNumber) => {
    const {parts} = SCORE_SIDES[layout][side];
    const unit = side === 'left' ? scoreLayoutLeftUnit(layout) : 1;
    const negative = /^\s*-\s*\d+\s*$/.test(amount);
    const count = negative ? amount.replace(/[-\s]/g, '') : amount;
    const loop = `_scoreside_${blockNumber}_loop`;
    const done = `_scoreside_${blockNumber}_done`;
    // (The lines of the limit check are written so that a piece that differs from the limit sends the code on.)
    const limit = [];
    const kind = negative ? 'zero' : 'max';
    parts.forEach((part, i) => {
      const name = `scorebyte${part.byte}`;
      const value = kind === 'max' ? (part.mask ? (part.mask === 'F0' ? '$90' : '$09') : '$99') : '$00';
      if (part.mask) limit.push(`temp4 = ${name} & $${part.mask}`);
      limit.push(`if ${part.mask ? 'temp4' : name} <> ${value} then goto _scoreside_${blockNumber}_go`);
    });
    return [
      `temp3 = ${count}`,
      `@ ${loop}`,
      `if temp3 = 0 then goto ${done}`,
      ...limit,
      `goto ${done}`,
      `@ _scoreside_${blockNumber}_go`,
      `score = score ${negative ? '-' : '+'} ${unit}`,
      'temp3 = temp3 - 1',
      `goto ${loop}`,
      `@ ${done}`,
    ].join('\n');
  };
  const scoreSideClearLines = (layout, side) => ['asm', ...SCORE_SIDES[layout][side].clear, '@end'].join('\n');
  ['left', 'right'].forEach((side) => {
    Blockly.BBasic[`score_${side}_change`] = function(block) {
      const keys = twoScoreLayoutsOrNote(block);
      if (!keys) return '';
      const amount = Blockly.BBasic.valueToCode(block, 'DELTA', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
      return forEachScoreLayout(keys, (layout) => scoreSideChangeLines(layout, side, amount, Blockly.BBasic.blockNumbers.next('scoreside'))) + '\n';
    };
    Blockly.BBasic[`score_${side}_set`] = function(block) {
      const keys = twoScoreLayoutsOrNote(block);
      if (!keys) return '';
      const amount = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
      return forEachScoreLayout(keys, (layout) => scoreSideClearLines(layout, side) + '\n' +
        scoreSideChangeLines(layout, side, amount, Blockly.BBasic.blockNumbers.next('scoreside'))) + '\n';
    };
  });

  // Score left and Score right as numbers (0 to 255, a larger score reads 255): the digits of the side, most significant first, are added up as
  // value = value * 10 + digit, stopping at 255 when the next step would pass it. The lines before the last are hoisted in front of whatever uses the value
  // (see scrub_ in generators/bbasic.js). The value and the digit are in temp5, temp6 and temp4 (a byte each inside a custom Function, where temp1 to temp6
  // hold the arguments).
  const scoreSideDigitExpressions = (layout, side) => SCORE_SIDES[layout][side].parts.flatMap((part) => {
    const alias = `scorebyte${part.byte}`;
    if (part.mask === 'F0') return [`${alias} / 16`];
    if (part.mask === '0F') return [`${alias} & $0F`];
    return [`${alias} / 16`, `${alias} & $0F`];
  });
  ['left', 'right'].forEach((side) => {
    Blockly.BBasic[`score_${side}_get`] = function(block) {
      const keys = twoScoreLayoutsOrNote(block);
      if (!keys) return ['0', Blockly.BBasic.ORDER_ATOMIC];
      const inFunction = isInsideFunctionBody(block);
      const slot = (name, temp) => (inFunction ? Blockly.BBasic.superchipRwPairs[scoreSideValueVarName(name)] : {read: temp, write: temp});
      const value = slot(side === 'left' ? 'Left' : 'Right', side === 'left' ? 'temp5' : 'temp6');
      const digit = slot('Digit', 'temp4');
      const lines = (layout) => {
        const id = Blockly.BBasic.blockNumbers.next('scorevalue');
        return [
          `${value.write} = 0`,
          ...scoreSideDigitExpressions(layout, side).flatMap((expression) => [
            `${digit.write} = ${expression}`,
            `if ${value.read} > 25 then goto _scorevalue_${id}_max`,
            `if ${value.read} = 25 && ${digit.read} > 5 then goto _scorevalue_${id}_max`,
            `${value.write} = ${value.read} * 10 + ${digit.read}`,
          ]),
          `goto _scorevalue_${id}_done`,
          `@ _scorevalue_${id}_max`,
          `${value.write} = 255`,
          `@ _scorevalue_${id}_done`,
        ].join('\n');
      };
      return [forEachScoreLayout(keys, lines, `${value.write} = 0`) + '\n' + value.read, Blockly.BBasic.ORDER_ATOMIC];
    };
  });

  // Set score layout: shows another of the two score layouts in the ROM (the one picked here is in it because this block names it). Only a project
  // with a two score layout on the Score tab can switch (a project with one score has no minikernel to switch from).
  Blockly.BBasic['score_layout_set'] = function(block) {
    const keys = Blockly.BBasic.scoreLayoutKeys();
    if (!keys.length) {
      appendCompileLog('The Set score layout block needs another layout than the one on the Score tab to switch to, the standard or DPC+ kernel and the score showing; it does nothing now.', 'info');
      return '';
    }
    const at = keys.indexOf(block.getFieldValue('LAYOUT'));
    if (at < 0 || keys.length < 2) return '';
    const flags = Blockly.BBasic.nameDB_.getName(flagPoolVar(SCORE_LAYOUT_FLAGS_FAMILY), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    return keys.slice(1).map((key, i) => `${flags}{${flagPoolBit(SCORE_LAYOUT_FLAGS_FAMILY, i)}} = ${at === i + 1 ? 1 : 0}\n`).join('');
  };

  // Points the score code at the table of the chosen font: both tables are in one page of ROM (see
  // buildScoreFontOverride), so only the low byte of the address changes.
  Blockly.BBasic[`score_font_set`] = function(block) {
    const label = block.getFieldValue('FONT') === 'secondary' ? 'scorefontsecondary' : (Blockly.BBasic.dpcPlusMovedScoreFont ? 'scorefontprimary' : 'scoretable');
    if (Blockly.BBasic.dpcPlusScoreFonts) return ['asm', ...dpcPlusScoreFontPointerLines(label), '@end'].join('\n') + '\n';
    // (PXE reads the digits from the table its ROM header names and keeps no pointer to change: the score keeps the primary font.)
    if (isPxe(((useConfigurationStorage() && useConfigurationStorage().value) || {}))) {
      appendCompileLog('The Score set font block does nothing on the PXE kernel: its score table is fixed by the ROM.', 'info');
      return '';
    }
    if (!Blockly.BBasic.scoreFontsEnabled) return 'rem No secondary score font chosen on the Score tab\n';
    const fontLow = Blockly.BBasic.nameDB_.getName('scorefontlow', Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    return ['asm', `lda #<${label}`, `sta ${fontLow}`, '@end'].join('\n') + '\n';
  };

  Blockly.BBasic[`score_color_get`] = function(block) {
    // Score's color getter.
    const code = 'scorecolor';
    return [code, Blockly.BBasic.ORDER_ATOMIC];
  };

  // DPC+ draws the digits of the score in the colors of a table of 8 bytes in the display memory (one for each line of the digits: the
  // "scorecolors:" statement the project starts with), not in scorecolor (which is only the color of what follows the score row), so
  // a new score color has to be written to the table too: the 8 bytes at scoredata.
  // (Each color is rounded the way generateDpcPlusColorTables rounds it, so two bytes that come out the same in the table are not different here.)
  const dpcPlusScoreColorsDiffer = (config) => !config.dpcPlusScoreLineColorsOff && Array.isArray(config.dpcPlusScoreColors) && config.dpcPlusScoreColors.length === 8 &&
    new Set(config.dpcPlusScoreColors.map((byte) => (Number.isFinite(Number(byte)) ? Math.min(254, Math.max(0, Math.round(Number(byte)) & 254)) : 0x08))).size > 1;
  // The 8 bytes written from scorecolor (the same on every line, or shaded: see utils/dpc-score-colors.js; the registers are free
  // between statements).
  const dpcPlusScoreColorTableLines = () => {
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    if (config.kernel !== 'dpcplus') return '';
    // The colors of the Score tab win when the lines have different ones: the "Score line colors hue" block recolors them (see score_line_hue_set).
    if (dpcPlusScoreColorsDiffer(config)) return '';
    return ['asm', 'lda #<scoredata', 'sta DF0LOW', 'lda #((>scoredata) & $0f)', 'sta DF0HI', 'lda scorecolor',
      ...dpcPlusScoreFillAsm(config), '@end'].join('\n') + '\n';
  };

  // Flash Score color (see score_flash in blocks/score.js): the block starts it (or starts it over), generateScoreFlashChecks does it a frame at a time.
  // The digits are scorecolor (and on DPC+ the table of the lines too); the bars are pfscorecolor, put over the color they follow every frame the flash color shows.
  const NL = String.fromCharCode(10);
  const flashVar = (kind, part) => Blockly.BBasic.nameDB_.getName(scoreFlashVarName(kind, part), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  // The lines that give the digits a color: scorecolor, and on DPC+ the 8 bytes of the lines. Back to the old color, the lines the Score tab gave different colors
  // get those back.
  const digitsColorLines = (colorVar, original, raw = false) => {
    const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
    const lines = [` scorecolor = ${colorVar}`];
    if (config.kernel !== 'dpcplus') return lines;
    // (Spliced in the loop as it is, an asm block is written the way the other asm blocks of the loop are: indented lines, and "end".)
    const table = (loads) => (raw ?
      [' asm', ...['lda #<scoredata', 'sta DF0LOW', 'lda #((>scoredata) & $0f)', 'sta DF0HI', ...loads].map((line) => '       ' + line), 'end'] :
      ['asm', 'lda #<scoredata', 'sta DF0LOW', 'lda #((>scoredata) & $0f)', 'sta DF0HI', ...loads, '@end']);
    if (original && dpcPlusScoreColorsDiffer(config)) {
      const bytes = config.dpcPlusScoreColors.map((byte) => (Number.isFinite(Number(byte)) ? Math.min(254, Math.max(0, Math.round(Number(byte)) & 254)) : 0x08));
      return [...lines, ...table(bytes.flatMap((byte) => [`lda #${byte}`, 'sta DF0WRITE']))];
    }
    return [...lines, ...table(['lda scorecolor', ...dpcPlusScoreFillAsm(config)])];
  };
  Blockly.BBasic[`score_flash`] = function(block) {
    if (isPxe(((useConfigurationStorage() && useConfigurationStorage().value) || {}))) {
      appendCompileLog('The Flash Score color block does nothing on the PXE kernel.', 'info');
      return '';
    }
    const target = block.getFieldValue('TARGET');
    const color = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const frames = Blockly.BBasic.valueToCode(block, 'FRAMES', Blockly.BBasic.ORDER_ASSIGNMENT) || '1';
    const times = Blockly.BBasic.valueToCode(block, 'TIMES', Blockly.BBasic.ORDER_ASSIGNMENT) || '1';
    const lines = [];
    const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
    if (target === 'bars' && config.kernel === 'dpcplus' && config.dpcPlusScoreBarColors && !Blockly.BBasic.scoreBarColorFlat) {
      appendCompileLog('Flash Score color on the bars: they use the line colors of the score (Score tab), so they flash with the digits.', 'info');
    }
    scoreFlashKinds(target, config, Blockly.BBasic.scoreBarColorFlat).forEach((kind) => {
      const v = (part) => flashVar(kind, part);
      const skip = `_scoreflash_${kind.toLowerCase()}_${Blockly.BBasic.blockNumbers.next()}_skip`;
      // (What the score had is kept only when no flash is running: a flash started over keeps it.)
      lines.push(` if ${v('Phases')} = 0 then ${v('Orig')} = ${kind === 'Digits' ? 'scorecolor' : 'pfscorecolor'}`,
          ` ${v('Flash')} = ${color}`,
          ` ${v('Period')} = ${frames}`,
          ` if ${v('Period')} = 0 then ${v('Period')} = 1`,
          ` ${v('Phases')} = ${times}`,
          ` if ${v('Phases')} > 127 then ${v('Phases')} = 127`,
          ` ${v('Phases')} = ${v('Phases')} * 2`,
          ` if ${v('Phases')} = 0 then goto ${skip}`,
          ` ${v('Timer')} = ${v('Period')}`,
          ...(kind === 'Digits' ? digitsColorLines(v('Flash'), false) : [` pfscorecolor = ${v('Flash')}`]),
          `@ ${skip}`);
    });
    return lines.join(NL) + NL;
  };

  // The frame by frame part: the flash of the digits changes the color on the frames a phase ends; the flash of the bars shows its color every frame it is on (the
  // bars may follow the digits, which puts their color back every frame).
  Blockly.BBasic.generateScoreFlashChecks = function() {
    const used = this.scoreFlashUsed || {};
    const lines = [];
    if (used.Digits) {
      const v = (part) => flashVar('Digits', part);
      lines.push(` if ${v('Phases')} = 0 then goto _scoreflash_digits_done`,
          ` ${v('Timer')} = ${v('Timer')} - 1`,
          ` if ${v('Timer')} > 0 then goto _scoreflash_digits_done`,
          ` ${v('Timer')} = ${v('Period')}`,
          ` ${v('Phases')} = ${v('Phases')} - 1`,
          ` if ${v('Phases')} = 0 then goto _scoreflash_digits_done`,
          ` temp1 = ${v('Phases')} & 1`,
          ' if temp1 then goto _scoreflash_digits_old',
          ...digitsColorLines(v('Flash'), false, true),
          ' goto _scoreflash_digits_done',
          '_scoreflash_digits_old',
          ...digitsColorLines(v('Orig'), true, true),
          '_scoreflash_digits_done');
    }
    if (used.Bars) {
      const v = (part) => flashVar('Bars', part);
      lines.push(` if ${v('Phases')} = 0 then goto _scoreflash_bars_done`,
          ` ${v('Timer')} = ${v('Timer')} - 1`,
          ` if ${v('Timer')} > 0 then goto _scoreflash_bars_hold`,
          ` ${v('Timer')} = ${v('Period')}`,
          ` ${v('Phases')} = ${v('Phases')} - 1`,
          ` temp1 = ${v('Phases')} & 1`,
          // (Bars that follow the digits go back to the color of the digits, not to one that was kept: the bars may not have followed yet when the flash started.)
          ` if temp1 then pfscorecolor = ${this.scoreBarColorFlat ? v('Orig') : 'scorecolor'}`,
          '_scoreflash_bars_hold',
          ` if ${v('Phases')} = 0 then goto _scoreflash_bars_done`,
          ` temp1 = ${v('Phases')} & 1`,
          ' if temp1 then goto _scoreflash_bars_done',
          ` pfscorecolor = ${v('Flash')}`,
          '_scoreflash_bars_done');
    }
    return lines.length ? lines.join(NL) + NL : '';
  };

  Blockly.BBasic[`score_color_set`] = function(block) {
    // Score's color setter.
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    return 'scorecolor = ' + argument0 + '\n' + dpcPlusScoreColorTableLines();
  };

  // DPC+: changes the hue of the 8 lines of the score and keeps the brightness each line has on the Score tab: the hue (the top 4 bits of the color) is taken
  // from the value, and each line gets it with the brightness it has (the low bits of its Score tab color, or the score's brightness when the lines have one color).
  Blockly.BBasic[`score_line_hue_set`] = function(block) {
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    if (config.kernel !== 'dpcplus') return ' rem Score line colors hue: the score lines need the DPC+ kernel\n';
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const colors = !config.dpcPlusScoreLineColorsOff && Array.isArray(config.dpcPlusScoreColors) && config.dpcPlusScoreColors.length === 8 ? config.dpcPlusScoreColors : Array(8).fill(scoreColorByteOf(config));
    // (temp1 to temp6 hold the arguments inside a custom function: the hue is kept in a byte reserved for it there.)
    const pair = isInsideFunctionBody(block) ? Blockly.BBasic.superchipRwPairs[scoreLineHueVarName()] : null;
    const write = pair ? pair.write : 'temp1';
    const read = pair ? pair.read : 'temp1';
    return `${write} = (${argument0}) & $F0\n` + ['asm', 'lda #<scoredata', 'sta DF0LOW', 'lda #((>scoredata) & $0f)', 'sta DF0HI',
      ...colors.flatMap((byte) => [`lda ${read}`, `ora #${Number(byte) & 15}`, 'sta DF0WRITE']), '@end'].join('\n') + '\n';
  };

  // Gives the score bars one color. Without this block in the project the bars follow the score (see scoreBarColorFollow in bbasic.js).
  Blockly.BBasic[`score_bar_color_set`] = function(block) {
    if (isPxe(((useConfigurationStorage() && useConfigurationStorage().value) || {}))) {
      appendCompileLog('The Score bars set color block does nothing on the PXE kernel: its bars follow the score.', 'info');
      return '';
    }
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    return `pfscorecolor = ${argument0}\n`;
  };

  Blockly.BBasic[`score_fade_to`] = function(block) {
    // Score's color fade trigger - same shared mechanism as Background's
    // "Fade color to" (see emitColorFadeTrigger in
    // generators/bbasic/background.js), always targeting scorecolor.
    const color = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_NONE) || '0';
    const frames = Blockly.BBasic.valueToCode(block, 'FRAMES', Blockly.BBasic.ORDER_NONE) || '1';
    return Blockly.BBasic.emitColorFadeTrigger('scorecolor', color, frames);
  };

  Blockly.BBasic[`score_fade_finished`] = function(block) {
    // Score's  fade-finished watch - same shared mechanism as
    // Background's "When ... color has finished fading" (see
    // emitFadeFinishedWatch in generators/bbasic/background.js), always
    // targeting scorecolor.
    return Blockly.BBasic.emitFadeFinishedWatch(block, 'scorecolor');
  };

  Blockly.BBasic[`score_bk_color_set`] = function(block) {
    // Score's background color setter. scorebkcolor only ever gets dimmed
    // (see generateScoreBkColorRuntimeDims/the scoreBkColorNeedsOwnVar
    // pre-scan in generators/bbasic.js) when the Text Minikernel is active
    // elsewhere in the project - the standard drawscreen kernel's score row
    // has no runtime-settable background color at all, so referencing the
    // variable without that would be a compile error against an undeclared
    // name. Silently no-op otherwise, same convention as
    // generateScoreBkColorAsm/Defaults' "nothing to do" cases just above.
    const dpcPlus = ((useConfigurationStorage() || {}).value || {}).kernel === 'dpcplus';
    if (!dpcPlus && !Blockly.BBasic.isTextMinikernelActive()) return '';
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    return `${scoreBkColorVarName()} = ${argument0}\n`;
  };

  Blockly.BBasic[`score_color_change`] = function(block) {
    // Add value to the score's color.
    const argument0 = Blockly.BBasic.valueToCode(block, 'DELTA',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '1';
    const isNegativeConstant = /^\s*-\s*\d+\s*$/.test(argument0);
    const operator = isNegativeConstant ? '' : '+';
    return `scorecolor = scorecolor ${operator} ${argument0}\n` + dpcPlusScoreColorTableLines();
  };

  // The standard kernel's  generic score-row background hook - a
  // "minikernel" subroutine, called during the score row's  WSYNC-timed
  // drawing, that (if defined) gets to set COLUBK for that one scanline
  // group before the kernel restores it for the rest of the screen. Placed
  // in bbasic.bb.hbs's  trailing "never fallen into" section (see the
  // comment there) - like generateDivMul's div_mul.asm, only ever entered
  // via the kernel's  internal call, never by falling through from the
  // line above, which naturally lands it in whatever bank ends up last
  // once every other, earlier piece of code has been assigned to a bank
  // (matching the reference docs' "add this to last bank"
  // instruction).
  //
  // Only emitted when the Text Minikernel ISN'T active (that case is
  // handled instead by scorebkcolor's  dim - see
  // generateScoreBkColorRuntimeDims/generateScoreBkColorDefaults below -
  // since both this and the Text Minikernel compile to a subroutine
  // literally labeled "minikernel", the standard kernel's one generic
  // score-row hook point; a project can only use one or the other). Always
  // emitted otherwise, defaulting to black (0) the same way
  // generateScoreBkColorDefaults does when the Score tab's background
  // color picker (see views/ScoreFontEditor.vue) hasn't been touched.
  //
  // This whole subroutine is ours (unlike text12a.asm's  vendored one -
  // see generateScoreBkColorRuntimeDims below for how that side handles the
  // same "Use background color" case): a single one-shot "jsr minikernel"
  // call with no packed per-scanline timing budget to protect, so it can
  // read a genuine RAM variable at runtime instead of baking in a literal.
  // "Use background color" (config.scoreBkColor === 'background') takes
  // advantage of that: backgroundrealcolor is the same live bB variable
  // commongamelogic already copies into COLUBK every frame (see
  // bbasic.bb.hbs and generators/bbasic/background.js's "Background:
  // set color" generator, which can write there too), so reading it here
  // tracks the ACTUAL current background color, live, including any later
  // runtime change - not just this project's starting color the way any
  // explicitly picked palette color here is stuck with. Deliberately
  // backgroundrealcolor (COLUBK - the general screen backdrop), not
  // playfieldrealcolor (COLUPF - the playfield's  drawn shape color):
  // the latter only ever reflects a real per-background color when
  // "Enable per-row playfield colors" is on (it's a fixed default
  // otherwise, regardless of what's drawn in the Background editor), so it
  // was a poor match for "the color behind everything" in the common case
  // - backgroundrealcolor has no such caveat, it's always live and
  // meaningful.
  Blockly.BBasic.generateScoreBkColorAsm = function() {
    if (this.isTextMinikernelActive()) return '';
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    // A two score layout has its minikernel (see scoreLayoutBkColorLines): this one would define the label twice.
    if (this.stdScoreLayoutKeys().length) return '';
    // With the score hidden there is no score row to color (the kernel still calls the routine, which would only cost a line).
    if (!(config.showScore ?? true)) return '';
    // The DPC+ kernel draws its score without a minikernel (its colors come from "scorecolors:"), and the
    // routine would be placed in bank 1, which holds the kernel, and break the picture.
    if (config.kernel === 'dpcplus') return '';
    const colorLine = this.scoreBkColorIsBackground(config.scoreBkColor) ?
      '       lda backgroundrealcolor' :
      `       lda #${colorByteToBuildBBasic(this.resolveScoreBkColorByte(config.scoreBkColor))}`;
    // "end" has to sit at column 0, same quirk score_digit_set works around
    // with its "@end" trick (see its  comment) - confirmed directly:
    // the leading space this used to have here reproduced the exact
    // "Missing end keyword at end of inline asm" failure, for every project
    // with the Text Minikernel inactive (the only condition this function
    // ever actually emits anything under), even though the block is
    // otherwise well-formed.
    return [
      ' asm',
      'minikernel',
      '       sta WSYNC',
      colorLine,
      '       sta COLUBK',
      '       rts',
      'end',
    ].join('\n');
  };

  // The lines that set the score row's background color at the start of a two score layout's minikernel (batari's files do not set it): the same
  // as the routine above, put in front of the minikernel's code.
  Blockly.BBasic.scoreLayoutBkColorLines = function() {
    const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
    const colorLine = this.scoreBkColorIsBackground(config.scoreBkColor) ?
      ' lda backgroundrealcolor' :
      ` lda #${colorByteToBuildBBasic(this.resolveScoreBkColorByte(config.scoreBkColor))}`;
    return [' sta WSYNC', colorLine, ' sta COLUBK'].join('\n');
  };

  // scorebkcolor's  RAM home when the Text Minikernel IS active. Used to
  // be a plain "const scorebkcolor = <literal>" (see generateConfiguration
  // in generators/bbasic.js), which text12a.asm read with immediate
  // addressing ("lda #scorebkcolor") - fine for a fixed literal, but a
  // compile-time const has no runtime existence, so there was no way to
  // make it track backgroundrealcolor. text12a.asm has since been patched
  // (see its  inline comment, right where "lda #scorebkcolor" became
  // "lda scorebkcolor") to read scorebkcolor as a real RAM address instead
  // - so it now needs an actual dim.
  //
  // Deliberately never "dim scorebkcolor = <some other dim'd NAME>" -
  // chaining one dim onto another dim's  NAME (rather than a raw
  // register letter/varN) doesn't reliably resolve here (confirmed: it
  // compiled to a bare, unresolved "lda =" - an empty operand - once
  // assembled), unlike scoreDigitAliases'  scorebyte1/2/3 below, which
  // alias onto "score"/"score+N" (bB's  built-in multi-byte variable,
  // not another ordinary dim). So both cases below resolve to a raw
  // target instead: "Use background color" reads backgroundRealColorRawTarget()
  // (the exact same raw letter/varN backgroundrealcolor's
  // SYSTEM_VARIABLES entry already resolves to - see generators/bbasic.js),
  // so it stays live/tracking automatically, the same reasoning as
  // generateScoreBkColorAsm above; anything else reserves scorebkcolor
  // (the literal name, not an internal alias) directly through the normal
  // dev var pool (see the scoreBkColorNeedsOwnVar pre-scan in
  // generators/bbasic.js's init()), which lets the standard "dim <name> =
  // <letter>" mechanism declare it with a raw letter automatically - so
  // this function has nothing left to emit for that case at all.
  Blockly.BBasic.generateScoreBkColorRuntimeDims = function() {
    if (!this.isTextMinikernelActive()) return '';
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    // Never aliases when a "Score set background color" block is in use
    // (see usesScoreBkColorSetter's  comment in generators/bbasic.js) -
    // that block needs a real, independent byte of its  to write to,
    // not backgroundrealcolor's  raw target.
    if (this.usesScoreBkColorSetter) return '';
    // A color picked on the Score tab that no block changes is a constant: the text kernel loads it as a number (scorebkcolorimm), so it takes no RAM.
    if (!this.scoreBkColorIsBackground(config.scoreBkColor)) {
      if (config.kernel === 'dpcplus') return '';
      return `
 const scorebkcolor = ${colorByteToBuildBBasic(this.resolveScoreBkColorByte(config.scoreBkColor))}
 const scorebkcolorimm = 1`;
    }
    const comment = (config.showVariableComments ?? false) ?
      '  ; score row\'s background color, aliased onto the live background color' : '';
    return `\n dim scorebkcolor = ${this.backgroundRealColorRawTarget()}${comment}`;
  };

  // Initializes scorebkcolor's  dev var (see
  // generateScoreBkColorRuntimeDims above) once at Setup time, the same
  // spot TextColor's  default gets written (see
  // generateTextMinikernelDefaults in generators/bbasic/text-minikernel.js,
  // spliced right alongside this in generators/bbasic.js). Needed for the
  // literal/default case, and also (see usesScoreBkColorSetter's
  // comment in generators/bbasic.js) whenever a "Score set background
  // color" block is in use, even with the picker left at its "Use
  // background color" default - that block writes to a real, independent
  // byte now, not an alias, so it needs a real starting value the same way
  // any other independent color var does (resolveScoreBkColorByte's
  // "unset falls back to black" default, same as every other case that
  // reaches it). "Use background color" with NO setter block in use is the
  // only remaining case that still aliases directly onto backgroundrealcolor
  // instead, which is already initialized elsewhere, so there's nothing of
  // its  to set here.
  Blockly.BBasic.generateScoreBkColorDefaults = function() {
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    if (config.kernel === 'dpcplus') {
      return this.usesScoreBkColorSetter ?
        ` scorebkcolor = ${colorByteToBuildBBasic(this.resolveScoreBkColorByte(config.scoreBkColor))}\n` : '';
    }
    if (!this.isTextMinikernelActive()) return '';
    // (Without a block that sets it, the color is an alias of the background color, or a constant.)
    if (!this.usesScoreBkColorSetter) return '';
    return ` scorebkcolor = ${colorByteToBuildBBasic(this.resolveScoreBkColorByte(config.scoreBkColor))}\n`;
  };

  Blockly.BBasic[`score_digit_get`] = function(block) {
    // Single score digit getter. Reading the score bytes compiles correctly,
    // unlike writing to them.
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    Blockly.BBasic.definitions_['score_digit_aliases'] = scoreDigitAliases(config.showVariableComments ?? false);
    const {alias, high} = scoreDigitTarget(block.getFieldValue('DIGIT'));
    // Integer division drops the low nibble.
    const code = high ? `(${alias} / 16)` : `(${alias} & $0F)`;
    return [code, Blockly.BBasic.ORDER_ATOMIC];
  };

  Blockly.BBasic[`score_digit_set`] = function(block) {
    // batari Basic special cases any assignment whose target is the score, and
    // a dim alias of it inherits that: it discards the expression and stores a
    // six digit BCD literal instead. So the digit's nibble is merged in
    // assembly (see buildDigitPokeLines above), leaving its partner in the
    // same byte untouched.
    const {address, high} = scoreDigitTarget(block.getFieldValue('DIGIT'));
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    return buildDigitPokeLines(address, high, argument0) + '\n';
  };

  // A decimal counter's byte is two score digits as it is (see decimal_set in blocks/bit.js). (Written in assembly: batari Basic turns an
  // assignment to the score into a literal.)
  Blockly.BBasic['score_digits_decimal_set'] = function(block) {
    const byteIndex = Number(block.getFieldValue('PAIR')) || 0;
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'), Blockly.VARIABLE_CATEGORY_NAME);
    return ['asm', `lda ${varName}`, `sta ${byteIndex ? `score+${byteIndex}` : 'score'}`, '@end'].join('\n') + '\n';
  };

  Blockly.BBasic[`score_digit_change`] = function(block) {
    // Same "score is special-cased, so writing a single digit needs inline
    // asm" reasoning as score_digit_set above - this just reads the current
    // digit back out first (same expression score_digit_get's  generator
    // builds) and feeds "current +/- delta" into the same poke helper,
    // instead of a plain literal/expression. Whatever that computes is
    // masked down to 4 bits when it's poked back in (see
    // buildDigitPokeLines's "and #$0F") - not a decimal wrap or carry
    // into the neighboring digit, just a hex nibble truncation, which is
    // why the block's  tooltip tells the user to keep the result inside
    // 0-9 themselves rather than claiming any automatic correction.
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    Blockly.BBasic.definitions_['score_digit_aliases'] = scoreDigitAliases(config.showVariableComments ?? false);
    const {alias, address, high} = scoreDigitTarget(block.getFieldValue('DIGIT'));
    const currentDigit = high ? `(${alias} / 16)` : `(${alias} & $0F)`;
    const argument0 = Blockly.BBasic.valueToCode(block, 'DELTA',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '1';
    const isNegativeConstant = /^\s*-\s*\d+\s*$/.test(argument0);
    const operator = isNegativeConstant ? '' : '+';
    return buildDigitPokeLines(address, high, `${currentDigit} ${operator} ${argument0}`) + '\n';
  };

  Blockly.BBasic[`score_bar_get`] = function(block) {
    // Score bar getter.
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'),
        Blockly.VARIABLE_CATEGORY_NAME);
    return [varName, Blockly.BBasic.ORDER_ATOMIC];
  };

  // The number of units a score bar shows: the bits set in its byte (a health bar of N units is N bits in a row, N lives are N dots). The count is worked
  // out by a few lines ahead of the statement that uses it (the value block's lines before the last one are moved there, see scrub_), into temp1,
  // or into a variable kept for it inside a custom function, where temp1 to temp6 hold the arguments.
  Blockly.BBasic[`score_bar_units`] = function(block) {
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'),
        Blockly.VARIABLE_CATEGORY_NAME);
    const id = Blockly.BBasic.blockNumbers.next('score_bar_units');
    const pair = isInsideFunctionBody(block) ? Blockly.BBasic.superchipRwPairs[scoreBarUnitsVarName()] : null;
    const write = pair ? pair.write : 'temp1';
    const read = pair ? pair.read : 'temp1';
    return [[
      'asm',
      `lda ${varName}`,
      'ldx #8',
      'ldy #0',
      `@_scorebarunits_${id}_loop`,
      'lsr',
      `bcc _scorebarunits_${id}_skip`,
      'iny',
      `@_scorebarunits_${id}_skip`,
      'dex',
      `bne _scorebarunits_${id}_loop`,
      `sty ${write}`,
      '@end',
      read,
    ].join('\n'), Blockly.BBasic.ORDER_ATOMIC];
  };

  Blockly.BBasic[`score_bar_set`] = function(block) {
    // Score bar setter.
    Blockly.BBasic.definitions_['pfscore_enable'] = PFSCORE_ENABLE_CODE;
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'),
        Blockly.VARIABLE_CATEGORY_NAME);
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    return varName + ' = ' + argument0 + '\n';
  };

  Blockly.BBasic[`score_bar_change`] = function(block) {
    // Add value to a score bar.
    Blockly.BBasic.definitions_['pfscore_enable'] = PFSCORE_ENABLE_CODE;
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'),
        Blockly.VARIABLE_CATEGORY_NAME);
    const argument0 = Blockly.BBasic.valueToCode(block, 'DELTA',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const isNegativeConstant = /^\s*-\s*\d+\s*$/.test(argument0);
    const operator = isNegativeConstant ? '' : '+';
    return `${varName} = ${varName} ${operator} ${argument0}\n`;
  };

  // A score bar's byte is a raw bit pattern read directly by the kernel, not
  // a plain "N units" value - so building "N units filled, growing outward
  // from the score" means constructing that pattern one step at a time, the
  // same way the batari Basic docs' "add a life"/"add to health" examples
  // do (pfscoreN = pfscoreN*2|1 for a solid bar, pfscoreN = pfscoreN*4|2 for
  // evenly spaced dots) - just run from a value of 0, N times, instead of
  // once. Confirmed directly against the compiler and emulator: N=5 health
  // renders as one solid block, N=3 lives renders as 3 evenly spaced dots,
  // and N=0 is stepped over (a bB for loop always runs once).
  //
  // temp1/temp2 are the compiler's  scratch registers, already reused
  // this way elsewhere for one-off statement-local bookkeeping (see
  // event_frame_even_odd) - nothing needs them to persist past this block.
  // A for loop in batari Basic runs its body once before it looks at the end value, so "for temp2 = 1 to 0" still runs once and
  // would leave one unit in a bar that was set to 0: a count of 0 jumps over the loop instead.
  // A health bar holds 8 units and a lives bar 4 dots: a count above that is limited to it (the bar could not show more).
  const HEALTH_MAX = 8;
  const LIVES_MAX = 4;
  // The bar's pattern for N units: a literal count is worked out here; a count from a variable is made by a short asm loop (about 9
  // cycles a unit for health, 11 for lives, against about 30 for the bB loop), the count limited to the most the bar holds (a lives
  // variable below 0 reads as 255). (No "lda #" in the asm: DPC+'s fast fetch would read a data fetcher for it.)
  const barPattern = (n, step, max) => {
    let v = 0;
    for (let i = 0; i < Math.min(n, max); i++) v = step(v) & 255;
    return v;
  };
  const buildBarFillLoop = (varName, targetCode, lives, max) => {
    const literal = /^\s*(\d+)\s*$/.exec(targetCode);
    if (literal) return `${varName} = ${barPattern(+literal[1], lives ? (v) => v * 4 + 2 : (v) => v * 2 + 1, max)}\n`;
    const n = Blockly.BBasic.blockNumbers.next('score_bar');
    const doneLabel = `_score_bar_${n}_done`;
    const loopLabel = `_score_bar_${n}_loop`;
    return [
      `temp1 = ${targetCode}`,
      'asm',
      'ldy #0',
      'ldx temp1',
      `beq ${doneLabel}`,
      `cpx #${max + 1}`,
      'bcc *+4',
      `ldx #${max}`,
      'tya',
      `@${loopLabel}`,
      ...(lives ? ['asl', 'asl', 'ora #2'] : ['sec', 'rol']),
      'dex',
      `bne ${loopLabel}`,
      'tay',
      `@${doneLabel}`,
      'sty temp1',
      '@end',
      `${varName} = temp1`,
    ].join('\n') + '\n';
  };

  Blockly.BBasic[`score_bar_set_health`] = function(block) {
    // Fill a score bar with a solid block, N units wide (0-8).
    Blockly.BBasic.definitions_['pfscore_enable'] = PFSCORE_ENABLE_CODE;
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'),
        Blockly.VARIABLE_CATEGORY_NAME);
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    return buildBarFillLoop(varName, argument0, false, HEALTH_MAX);
  };

  Blockly.BBasic[`score_bar_set_lives`] = function(block) {
    // Fill a score bar with N evenly spaced dots (0-4).
    Blockly.BBasic.definitions_['pfscore_enable'] = PFSCORE_ENABLE_CODE;
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'),
        Blockly.VARIABLE_CATEGORY_NAME);
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    return buildBarFillLoop(varName, argument0, true, LIVES_MAX);
  };

  // Grows or shrinks a score bar by repeating its one-step doubling/halving
  // move (see buildBarFillLoop above) a number of times, instead of just
  // once like the docs' "add a life"/"add to health" examples do.
  //
  // The existing raw score_bar_get already returns the bar's plain byte
  // value (not BCD, a normal 0-255 number) - callers wanting a relative
  // change from "the current value" read that directly and do the math
  // themselves; this block only needs the delta, not the current value.
  //
  // A literal delta (the common case - a plain number typed into the
  // block, matching the default shadow) has its direction known at
  // generation time, so it compiles to a single fixed-count loop with no
  // runtime branching at all. A non-literal delta (a variable/expression)
  // can't be sign-branched safely with plain bB comparisons - these bytes
  // are unsigned, so a "negative" runtime value is really a large positive
  // one (two's complement wraparound), not something "temp < 0" can detect
  // - so that case only supports growing the bar; shrinking always needs a
  // literal negative number. Documented on the block's  tooltip.
  // (One or two steps of a literal are written out, more are a loop. A count from a variable is the asm loop of buildBarFillLoop, from
  // the bar's value: a count of steps above the most the bar holds is limited to it; a negative one is only a literal, see above.)
  const buildBarChangeLoop = (varName, deltaCode, growStep, shrinkStep, max, lives) => {
    const literalMatch = /^\s*(-?\d+)\s*$/.exec(deltaCode);
    if (literalMatch) {
      const n = parseInt(literalMatch[1], 10);
      if (n === 0) return '';
      const step = n > 0 ? growStep : shrinkStep;
      const count = Math.min(Math.abs(n), max);
      if (count <= 2) return `${varName} = ${step}\n`.repeat(count);
      return [
        `for temp2 = 1 to ${count}`,
        `${varName} = ${step}`,
        'next',
      ].join('\n') + '\n';
    }
    const n = Blockly.BBasic.blockNumbers.next('score_bar');
    const doneLabel = `_score_bar_${n}_done`;
    const loopLabel = `_score_bar_${n}_loop`;
    return [
      `temp1 = ${deltaCode}`,
      `temp2 = ${varName}`,
      'asm',
      'ldx temp1',
      `beq ${doneLabel}`,
      `cpx #${max + 1}`,
      'bcc *+4',
      `ldx #${max}`,
      'lda temp2',
      `@${loopLabel}`,
      ...(lives ? ['asl', 'asl', 'ora #2'] : ['sec', 'rol']),
      'dex',
      `bne ${loopLabel}`,
      'sta temp2',
      `@${doneLabel}`,
      '@end',
      `${varName} = temp2`,
    ].join('\n') + '\n';
  };

  Blockly.BBasic[`score_bar_change_health`] = function(block) {
    // Change a health-style score bar by a number of units.
    Blockly.BBasic.definitions_['pfscore_enable'] = PFSCORE_ENABLE_CODE;
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'),
        Blockly.VARIABLE_CATEGORY_NAME);
    const argument0 = Blockly.BBasic.valueToCode(block, 'DELTA',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    return buildBarChangeLoop(varName, argument0, `${varName}*2+1`, `${varName}/2`, HEALTH_MAX, false);
  };

  Blockly.BBasic[`score_bar_change_lives`] = function(block) {
    // Change a lives-style score bar by a number of dots.
    Blockly.BBasic.definitions_['pfscore_enable'] = PFSCORE_ENABLE_CODE;
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'),
        Blockly.VARIABLE_CATEGORY_NAME);
    const argument0 = Blockly.BBasic.valueToCode(block, 'DELTA',
        Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    return buildBarChangeLoop(varName, argument0, `${varName}*4+2`, `${varName}/4`, LIVES_MAX, true);
  };
};
