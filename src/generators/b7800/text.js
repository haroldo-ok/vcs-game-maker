'use strict';

// The text of an Atari 7800 project (generators/b7800.js): the Text tab's messages, and text typed in a block, on rows of the screen
// the blocks pick (a row is a zone, 0 the top). A message's lines are the 2600's (encodeTextMessageLines of
// generators/bbasic/text-minikernel.js: 12 letters, justified in the Text tab's width), kept in ROM as character numbers, so the display
// reads them where they are; a line is a character object 12 letters wide in the middle of the screen, over the background. The letters
// are characters of the tiles' graphic (b7800/background.js characterGraphics, after the tiles and the score's digits), only those the
// messages use: the Text tab's 4 by 5 glyphs, a pixel a color clock wide, 5 lines tall (10 in zones of 16), in the middle of the zone,
// in the Text tab's Text palette. A character of 4 clocks is a letter; one of 8 clocks (Double-wide tiles) is two letters side by side,
// a character for each pair of letters the text uses (a line is then 6 characters; text that scrolls a letter at a time has the pairs
// from its first letter, then those from its second, and shows the ones its place starts on). When the pairs do not fit in the
// characters' graphics block beside the tiles and the score's digits, a letter is a character, its pixels 2 clocks wide (a warning
// says so).
//
// Runtime: _txtlo and _txthi by row, where its line is (_txthi 0: none); each frame _txtplot plots the rows that have one. Show text
// puts a message's first line on its row (_txtshow) and, wrapped to line 2, its second on the row under it; by number (_txtshowid) from
// the tables of every message by its place in the list (place 0 none).
//
// The text area (when a block scrolls text, picks a line, or shows a row of the area): the row the last Show text used (_txtar), where
// its message starts (_txtab, _txtabh), how far in the area is (_txto: letters for a scrolling message, 12 a line for the lines of a
// message) and how far it goes (_txtam), and its state (_txtss): bits 0-1 0 playing, 1 paused, 2 off (cleared, or a row shown by Show
// text row); bit 2 going back; bit 3 scrolling letter by letter; bit 4 two rows (the row under shows the next line); bit 5 paused at the
// right end. A scrolling message steps once every _txtsp frames (_txtst counts) and waits _txtsz frames at its ends.
//
// The work of every frame is at the start of _txtplot: the scroll's step, Clear text after's count (_txtct), Blink text (_txtbk: count
// in bits 0-4, bit 5 forever, bit 6 clear at the end, bit 7 hidden; hidden text is not plotted) and Fade text to (_txtft the color it
// goes to, _txtfm counting _txtfp frames a step). _txtfl: bit 0 the frame blinking is done, bit 1 fading, bit 2 the frame a fade is done.
//
// The background row (Text set background color): filled characters behind each row that has a line, as wide as the line (and the
// cursor), in the text palette's color 3. The scroll cursor (the Text tab's "Show a scroll cursor", with the text area): a character
// right of the area's last row, the arrow (the Text tab's cursor glyph) while there is more of the message past it, blinking at the Text
// tab's blink speed, else the end icon; both in the text palette's color 2, which each frame gets the color of the one shown (_txtcc,
// _txtec). Text scroll cursor hide and show: a bit (txcur hidden).
import {useTextFontStorage} from '../../hooks/project';
import {isIdMode} from '../../blocks/name-or-id';
import {findTextStringById, listTextStrings, resolveTextMaxDisplayWidth} from '../../blocks/text-strings';
import {encodeTextMessage, encodeTextMessageLines} from '../bbasic/text-minikernel';
import {DEFAULT_TEXT_SCROLL_PAUSE, DEFAULT_TEXT_SCROLL_SPEED, encodeScrollableMessage, isScrollable} from '../bbasic/text-scroll';
import {TEXT_CURSOR_HEIGHT, TEXT_GLYPH_HEIGHT, TEXT_GLYPH_ORDER, TEXT_GLYPH_WIDTH, getDefaultTextFont, loadedDefaultTextFont,
  processCursorGlyphDefaults, processTextFontDefaults, resolveBlinkMask} from '../../utils/text-font';
import {screenTileRows, tileClocksOf} from '../../utils/tiles-7800';

// The letters of a line.
const LINE_LETTERS = 12;
// A pair of spaces: the empty character.
const SPACE_PAIR = '_sp|_sp';
// The lines a message keeps past those it shows (the area's offset is a byte: 21 lines of 12).
const MAX_LINES_PAST = 21;
// The frames a step of a fade takes are the frames given over this (the 2600's 4 steps).
const FADE_STEPS = 4;
// How much a step of a fade moves the luminance.
const FADE_INCREMENT = 4;
// _txtfl's bits.
const BLINK_DONE = 1;
const FADING = 2;
const FADE_DONE = 4;
// The end icon: a square two pixels of the font wide and two rows tall.
const END_ICON = [[1, 1], [1, 1]];
// The scroll cursor's and the end icon's color at the start (the 2600's).
const CURSOR_COLOR = 0x0E;
// (The default font is loaded from the 2600's text kernel file: started here, so that it is there before a program is made.)
getDefaultTextFont().catch(() => {});

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name) => B.valueToCode(block, name, B.ORDER_NONE);
  const v = (name) => B.devVar(name);
  const use = () => {
    B.textUsed = true;
  };
  const area = () => {
    use();
    B.textArea = true;
  };
  const rowLine = (block) => `${v('_txtrow')} = ${(block.getInput('ROW') && value(block, 'ROW')) || '0'}`;
  const asm = (lines) => ['asm', ...lines, 'end'];
  const code = (lines) => lines.join('\n') + '\n';
  const pointer = (label) => [`lda #<${label}`, 'sta temp1', `lda #>${label}`, 'sta temp2'];
  const literalNumber = (text) => (/^\s*\d+\s*$/.test(String(text)) ? Number(text) : null);

  // A message's lines as the screen shows them: the first, and the second when it wraps to line 2; each the glyph labels of its letters.
  // With the text area, every line (the line scroll blocks bring the rest in).
  const allLinesOf = (entry) => encodeTextMessageLines(entry.text || '', entry.justify || 'left', resolveTextMaxDisplayWidth());
  const shownOf = (entry) => (entry.wrapToLine2 && allLinesOf(entry).length > 1 ? 2 : 1);
  const linesOf = (entry) => allLinesOf(entry).slice(0, B.textArea ? shownOf(entry) + MAX_LINES_PAST : shownOf(entry));
  // The byte Show text gives _txtshow: the lines shown (1 or 2), and 4 times the lines past them.
  const showByte = (entry) => shownOf(entry) + 4 * Math.min(MAX_LINES_PAST, allLinesOf(entry).length - shownOf(entry));
  // (For a title screen's Text card, b7800/titlescreen.js: the rows a message shows.)
  B.textShownLines = shownOf;
  // A scrolling message's letters, and the furthest it goes (its letters past the first 12).
  const scrollGlyphs = (text) => encodeScrollableMessage(text);
  const scrollMax = (glyphs) => Math.min(255, Math.max(0, glyphs.length - LINE_LETTERS));
  // Letters two by two ("a|b"; a space after the last of an odd number); and a scrolling text's: from its first letter, then from its
  // second.
  const pairsOf = (labels) => Array.from({length: Math.ceil(labels.length / 2)}, (_, i) => `${labels[2 * i]}|${labels[2 * i + 1] || '_sp'}`);
  const scrollPairs = (labels) => [...pairsOf(labels), ...pairsOf(labels.slice(1))];

  // Text typed in a block: a line (12 letters, Show text and Show text row) or a scrolling message, labeled once for each text.
  const literal = (kind, text) => {
    const key = `${kind}:${text}`;
    if (!B.textLiterals.has(key)) {
      const glyphs = kind === 'scroll' ? scrollGlyphs(text) : encodeTextMessage(text, 'left');
      B.textLiterals.set(key, {label: `_txtlit${B.textLiterals.size}`, glyphs, kind});
    }
    return B.textLiterals.get(key);
  };

  // ---------------------------------------------------------------- Show text
  // A line on a row (temp3 the show byte).
  const showLines = (block, label, byte) => code([rowLine(block), ...asm([...pointer(label), `lda #${byte}`, 'sta temp3', 'jsr _txtshow'])]);
  // A Text tab message by name or by number, on the block's row.
  const showEntry = (block) => {
    if (isIdMode(block)) {
      B.textById = true;
      return code([rowLine(block), `${v('_txtn')} = ${value(block, 'VALUE') || '0'}`, ...asm(['jsr _txtshowid'])]);
    }
    const entry = findTextStringById(block.getFieldValue('TEXT_ID'));
    if (!entry) return code([rowLine(block), ...asm(['jsr _txtclearrow'])]);
    B.textShown.add(String(entry.id));
    return showLines(block, `_txtmsg${entry.id}`, showByte(entry));
  };
  forBlock['text_7800_show'] = function(block) {
    use();
    return showEntry(block);
  };
  // The 2600's Show text (no row: the top row, 0); a 7800 project's toolbox has Show text at row instead.
  forBlock['text_minikernel_show_named'] = function(block) {
    use();
    return showEntry(block);
  };
  // A scrolling message on the block's row: the speed and the wait at its ends, then where it is and how far it goes (temp4 1: it starts
  // at the end).
  const scrollSettings = (block, speed, pause) => {
    area();
    B.textScroll = true;
    const startAtEnd = block.getFieldValue('START_AT_END') === 'TRUE' ? 1 : 0;
    return [rowLine(block), `${v('_txtsp')} = ${speed}`, `${v('_txtsz')} = ${pause}`, startAtEnd];
  };
  const scrollFields = (block) => [value(block, 'SCROLL_SPEED') || String(DEFAULT_TEXT_SCROLL_SPEED),
    value(block, 'SCROLL_PAUSE') || String(DEFAULT_TEXT_SCROLL_PAUSE)];
  // (temp5: how far on the pairs from its second letter are, with letter pairs: the label's symbol, see textProgram; 0 for a line.)
  const scrollCode = (lines, label, max, odd = '0') => {
    const startAtEnd = lines.pop();
    return code([...lines, ...asm([...pointer(label), `lda #${max}`, 'sta temp3', `lda #${startAtEnd}`, 'sta temp4', `lda #${odd}`,
      'sta temp5', 'jsr _txtscroll'])]);
  };
  // Text typed in the block: a line, or scrolling when it is longer than the Text tab's width.
  forBlock['text_minikernel_show'] = function(block) {
    use();
    const text = block.getFieldValue('TEXT') || '';
    if (isScrollable(text)) {
      const {label, glyphs} = literal('scroll', text);
      return scrollCode(scrollSettings(block, DEFAULT_TEXT_SCROLL_SPEED, DEFAULT_TEXT_SCROLL_PAUSE), label, scrollMax(glyphs), `${label}o`);
    }
    return showLines(block, literal('line', text).label, 1);
  };
  forBlock['text_minikernel_show_scroll'] = function(block) {
    use();
    const text = block.getFieldValue('TEXT') || '';
    const settings = scrollSettings(block, ...scrollFields(block));
    if (!isScrollable(text)) return scrollCode(settings, literal('line', text).label, 0);
    const {label, glyphs} = literal('scroll', text);
    return scrollCode(settings, label, scrollMax(glyphs), `${label}o`);
  };
  forBlock['text_minikernel_show_named_scroll'] = function(block) {
    use();
    const settings = scrollSettings(block, ...scrollFields(block));
    if (isIdMode(block)) {
      B.textById = true;
      B.textScrollById = true;
      const startAtEnd = settings.pop();
      return code([...settings, `${v('_txtn')} = ${value(block, 'VALUE') || '0'}`, ...asm([`lda #${startAtEnd}`, 'sta temp4',
        'jsr _txtscrollid'])]);
    }
    const entry = findTextStringById(block.getFieldValue('TEXT_ID'));
    if (!entry) return code([settings[0], ...asm(['jsr _txtclearrow'])]);
    B.textShown.add(String(entry.id));
    if (!isScrollable(entry.text)) return scrollCode(settings, `_txtmsg${entry.id}`, 0);
    B.textScrollIds.add(String(entry.id));
    return scrollCode(settings, `_txtscr${entry.id}`, scrollMax(scrollGlyphs(entry.text)), `_txtscr${entry.id}o`);
  };
  // Show text row: a line on the area's row (1) or the row under it (2), the other row blank.
  const showRow = (block, label) => code(asm([...pointer(label), `lda #${block.getFieldValue('ROW') === '2' ? 1 : 0}`, 'sta temp3',
    'jsr _txtshowrow']));
  forBlock['text_minikernel_show_row'] = function(block) {
    area();
    return showRow(block, literal('line', block.getFieldValue('TEXT') || '').label);
  };
  forBlock['text_minikernel_show_named_row'] = function(block) {
    area();
    if (isIdMode(block)) {
      B.textById = true;
      return code([`${v('_txtn')} = ${value(block, 'VALUE') || '0'}`, ...asm([`lda #${block.getFieldValue('ROW') === '2' ? 1 : 0}`,
        'sta temp3', 'jsr _txtshowrowid'])]);
    }
    const entry = findTextStringById(block.getFieldValue('TEXT_ID'));
    if (!entry) return code(asm(['lda #0', 'sta temp2', 'lda #0', 'sta temp3', 'jsr _txtshowrow']));
    B.textShown.add(String(entry.id));
    return showRow(block, `_txtmsg${entry.id}`);
  };

  // ---------------------------------------------------------------- Clearing, blinking
  forBlock['text_7800_clear_row'] = function(block) {
    use();
    return code([rowLine(block), ...asm(['jsr _txtclearrow'])]);
  };
  forBlock['text_minikernel_clear'] = function() {
    use();
    return code(asm(['jsr _txtclear']));
  };
  forBlock['text_minikernel_clear_after'] = function(block) {
    use();
    B.textClearAfter = true;
    const timer = v('_txtct');
    const frames = value(block, 'FRAMES') || '60';
    const n = literalNumber(frames);
    if (n !== null) return code([`${timer} = ${Math.max(1, Math.min(255, n))}`]);
    return code([`${timer} = ${frames}`, `if ${timer} = 0 then ${timer} = 1`]);
  };
  forBlock['text_minikernel_blink'] = function(block) {
    use();
    B.textBlink = true;
    const state = v('_txtbk');
    if (block.getFieldValue('FOREVER') === 'TRUE') return code([`${state} = 32`]);
    const clear = block.getFieldValue('CLEAR') === 'TRUE' ? 64 : 0;
    const times = value(block, 'TIMES') || '3';
    const n = literalNumber(times);
    if (n !== null) return code([`${state} = ${Math.max(1, Math.min(16, n)) + clear}`]);
    return code([`${state} = ${times}`, `if ${state} = 0 then ${state} = 1`, `if ${state} > 16 then ${state} = 16`,
      ...(clear ? [`${state} = ${state} + ${clear}`] : [])]);
  };
  // The blocks inside run in the frame the blinking is done (or a fade is: the flag is on for that frame).
  const whenFlag = (block, bit) => {
    const end = B.newLabel('txtwhen');
    return code([`if !${v('_txtfl')}{${bit}} then goto ${end}`, B.statementToCode(block, 'DO'), `@${end}`]);
  };
  forBlock['text_minikernel_blink_done'] = function(block) {
    use();
    B.textBlink = true;
    return whenFlag(block, 0);
  };

  // ---------------------------------------------------------------- Color
  // The text color: the color register the letters show (other things drawn in that palette color change with it). The row does not
  // matter: every row has the one color.
  const colorVar = () => {
    B.textColorUsed = true;
    return v('_txtcol');
  };
  const colorRegister = () => B.characterPaint(B.config.textPalette7800).register;
  const colorWrite = () => `${colorRegister()} = ${colorVar()}`;
  forBlock['text_minikernel_set_color'] = function(block) {
    return code([`${colorVar()} = ${value(block, 'VALUE') || '0'}`, colorWrite()]);
  };
  forBlock['text_minikernel_change_color'] = function(block) {
    const target = block.getInputTargetBlock('VALUE');
    const typed = target && target.type === 'math_number' ? Math.round(Number(target.getFieldValue('NUM'))) : null;
    const c = colorVar();
    const change = Number.isFinite(typed) && typed < 0 ? `${c} = ${c} - ${-typed}` : `${c} = ${c} + ${value(block, 'VALUE') || '0'}`;
    return code([change, colorWrite()]);
  };
  // Fade text to: the luminance steps toward the color's (FADE_INCREMENT a step, FADE_STEPS steps over the frames), in the color's hue.
  // Given again while it fades to the same color, it goes on (a block in an "if" that stays true does not start it over); a color the
  // text already has does nothing.
  forBlock['text_minikernel_fade_to'] = function(block) {
    use();
    B.textFade = true;
    const color = value(block, 'VALUE') || '0';
    const frames = value(block, 'FRAMES') || '1';
    const [c, target, pace, timer, flags] = [B.preambleResult(), v('_txtft'), v('_txtfp'), v('_txtfm'), v('_txtfl')];
    const reset = B.newLabel('txtfade');
    const skip = B.newLabel('txtfade');
    const n = literalNumber(frames);
    return code([`${c} = ${color}`, `if ${target} <> ${c} then goto ${reset}`, `if ${flags}{1} then goto ${skip}`,
      `if ${colorVar()} = ${c} then goto ${skip}`, `@${reset}`, `${target} = ${c}`,
      ...(n !== null ? [`${pace} = ${Math.max(1, Math.min(255, Math.floor(n / FADE_STEPS)))}`] :
        [`${pace} = (${frames}) / ${FADE_STEPS}`, `if ${pace} = 0 then ${pace} = 1`]),
      `${timer} = ${pace}`, `${flags}{1} = 1`, `@${skip}`]);
  };
  forBlock['text_minikernel_fade_finished'] = function(block) {
    use();
    B.textFade = true;
    return whenFlag(block, 2);
  };
  // The background row's color: its register (see textBkRow).
  forBlock['text_minikernel_set_background'] = function(block) {
    use();
    const row = B.textBkRow();
    return row ? code([`${row.register} = ${value(block, 'VALUE') || '0'}`]) : '';
  };
  // The scroll cursor's and the end icon's colors, and whether it shows: only with the Text tab's scroll cursor on (see textCursorOn).
  const cursorBlock = (lines) => {
    use();
    return B.textCursorOn() ? code(lines()) : '';
  };
  forBlock['text_minikernel_set_cursor_color'] = (block) => cursorBlock(() => [`${v('_txtcc')} = ${value(block, 'VALUE') || '0'}`]);
  forBlock['text_minikernel_set_end_icon_color'] = (block) => cursorBlock(() => [`${v('_txtec')} = ${value(block, 'VALUE') || '0'}`]);
  forBlock['text_minikernel_scroll_cursor_visible'] = (block) => cursorBlock(() =>
    [`${B.flagBit('txcur', 'hidden')} = ${block.getFieldValue('ACTION') === 'hide' ? 1 : 0}`]);

  // ---------------------------------------------------------------- Scrolling
  // The scroll's state, when it is not off: Pause, Start and Unpause (not of a scroll that is off), Stop (to the start, paused) and Restart
  // (to the start, waiting before its first step).
  forBlock['text_minikernel_scroll_control'] = function(block) {
    area();
    B.textScroll = true;
    const ss = v('_txtss');
    const skip = B.newLabel('txtctl').slice(1);
    const toStart = ['lda #0', `sta ${v('_txto')}`, `lda ${ss}`, 'and #$D8'];
    const action = {
      pause: [`lda ${ss}`, 'ora #1', `sta ${ss}`],
      start: [`lda ${ss}`, 'and #$FC', `sta ${ss}`],
      unpause: [`lda ${ss}`, 'and #$FC', `sta ${ss}`],
      stop: [...toStart, 'ora #1', `sta ${ss}`, 'jsr _txtapply'],
      restart: [...toStart, `sta ${ss}`, `lda ${v('_txtsz')}`, `bne ${skip}a`, 'lda #1', `@${skip}a`, `sta ${v('_txtst')}`, 'jsr _txtapply'],
    }[block.getFieldValue('ACTION')] || [];
    return code(asm([`lda ${ss}`, 'and #3', 'cmp #2', `beq ${skip}`, ...action, `@${skip}`]));
  };
  forBlock['text_minikernel_scroll_at'] = function(block) {
    area();
    if (block.getFieldValue('SIDE') === 'right') return [`${v('_txtss')}{5}`, B.ORDER_ATOMIC];
    return [`${v('_txto')} = 0`, B.ORDER_RELATIONAL];
  };
  forBlock['text_minikernel_end_icon_visible'] = function() {
    area();
    return [`${v('_txto')} >= ${v('_txtam')}`, B.ORDER_RELATIONAL];
  };
  const lineScroll = (block, routine) => {
    area();
    B.textLineScroll = true;
    return code(asm([`ldx #${block.getFieldValue('LINES') === '2' ? 2 : 1}`, `jsr ${routine}`]));
  };
  forBlock['text_minikernel_line_scroll_up'] = (block) => lineScroll(block, '_txtlup');
  forBlock['text_minikernel_line_scroll_down'] = (block) => lineScroll(block, '_txtldn');

  // ---------------------------------------------------------------- What the program has
  // The messages the program has (those the blocks name, every one when a block picks one by number) with their lines, the scrolling
  // ones, the text typed in blocks, and the glyphs their letters use (labels in the font's order, the space left out: it is the empty
  // character).
  B.textData = function() {
    if (this.textDataMade) return this.textDataMade;
    const all = listTextStrings();
    const entries = this.textById ? all : all.filter((entry) => this.textShown.has(String(entry.id)));
    const messages = entries.map((entry) => ({entry, lines: linesOf(entry)}));
    const scrolls = all.filter((entry) => isScrollable(entry.text) &&
      (this.textScrollById || this.textScrollIds.has(String(entry.id)))).map((entry) => ({entry, glyphs: scrollGlyphs(entry.text)}));
    const literals = [...this.textLiterals.values()];
    const usedLabels = new Set([...messages.flatMap(({lines}) => lines.flat()), ...scrolls.flatMap(({glyphs}) => glyphs),
      ...literals.flatMap(({glyphs}) => glyphs)]);
    const glyphs = TEXT_GLYPH_ORDER.map(({label}, index) => ({label, index})).filter(({label}) => label !== '_sp' && usedLabels.has(label));
    // (With characters of 8 clocks, the pairs of letters: those of the lines, and of the scrolling text from its first and second letter.)
    const {format, bytes} = this.backgroundData();
    const pairable = tileClocksOf(format, bytes) === 8;
    const pairKeys = new Set(pairable ? [...messages.flatMap(({lines}) => lines.flatMap(pairsOf)), ...scrolls.flatMap(({glyphs: g}) => scrollPairs(g)),
      ...literals.flatMap(({glyphs: g, kind}) => (kind === 'scroll' ? scrollPairs(g) : pairsOf(g)))] : []);
    pairKeys.delete(SPACE_PAIR);
    this.textDataMade = {all, messages, scrolls, literals, glyphs, pairable, pairs: [...pairKeys],
      paint: this.characterPaint(this.config.textPalette7800)};
    return this.textDataMade;
  };

  // The pixels of the characters of the text, rows of the zone's height, a character tileWidth pixels: a glyph each, or a pair of letters
  // each (when the characters are 8 clocks wide and the pairs fit from glyphBase on: textPairs).
  B.textGlyphPixels = function(tileWidth, zoneHeight, glyphBase) {
    const data = this.textData();
    const font = processTextFontDefaults(useTextFontStorage(), loadedDefaultTextFont()).glyphs;
    if (!font) throw new Error('The text font is not loaded yet: build again');
    const {bytes} = this.backgroundData();
    this.textPairs = data.pairable && glyphBase + bytes * data.pairs.length <= 256;
    if (data.pairable && !this.textPairs) {
      this.warnings.push(`The text's ${data.pairs.length} pairs of letters do not fit in the characters beside the tiles and the score's digits: ` +
        'the letters are drawn twice as wide (fewer different letter pairs, or fewer tiles, make room).');
    }
    const tall = zoneHeight >= 16 ? 2 : 1;
    const top = Math.floor((zoneHeight - TEXT_GLYPH_HEIGHT * tall) / 2);
    const lit = (index, y, column) => {
      const row = (font[index] || [])[Math.floor((y - top) / tall)];
      return y >= top && row && row[column] ? data.paint.pixel : 0;
    };
    if (this.textPairs) {
      const indexOf = new Map(TEXT_GLYPH_ORDER.map(({label}, index) => [label, index]));
      const half = tileWidth / 2;
      const across = half / TEXT_GLYPH_WIDTH;
      return Array.from({length: zoneHeight}, (_, y) => data.pairs.flatMap((key) => {
        const [left, right] = key.split('|').map((label) => (label === '_sp' ? -1 : indexOf.get(label)));
        return Array.from({length: tileWidth}, (__, x) => (x < half ? lit(left, y, Math.floor(x / across)) : lit(right, y, Math.floor((x - half) / across))));
      }));
    }
    const across = tileWidth / TEXT_GLYPH_WIDTH;
    return Array.from({length: zoneHeight}, (_, y) => data.glyphs.flatMap(({index}) => Array.from({length: tileWidth}, (__, x) =>
      lit(index, y, Math.floor(x / across)))));
  };

  // Whether the scroll cursor is on (the Text tab's switch), and whether it is drawn (with the text area: its place is the area's).
  B.textCursorOn = function() {
    return !!(this.config || {}).enableTextScrollCursor;
  };
  B.textCursorDrawn = function() {
    return this.textUsed && this.textArea && this.textCursorOn();
  };
  // The background row's paint: the text palette's color 3, when a block sets it and the tiles' format draws it in a pixel the letters
  // (and the cursor, when the Text tab has it) are not drawn in (else null, with a warning). (From the settings only: the Text set
  // background color block asks while the blocks are made, before the text's data is known.)
  B.textBkRow = function() {
    if (this.textBkRowMade !== undefined) return this.textBkRowMade;
    let row = null;
    if (this.textBkUsed && this.textUsed) {
      const paint = this.characterPaint(this.config.textPalette7800, 3);
      const taken = [this.characterPaint(this.config.textPalette7800).pixel,
        ...(this.textCursorOn() ? [this.characterPaint(this.config.textPalette7800, 2).pixel] : [])];
      if (taken.includes(paint.pixel)) {
        this.warnings.push('Text set background color: the tiles\' format has no other color of the text palette to draw the text\'s background in; it does nothing.');
      } else {
        row = paint;
      }
    }
    this.textBkRowMade = row;
    return row;
  };
  // The pixels of the cursor's two characters, the arrow and the end icon, rows of the zone's height: each at the left of its character,
  // a pixel of the font as wide as the letters' (half a character of 8 clocks holds a letter), at the bottom of where the letters are.
  B.textCursorPixels = function(tileWidth, zoneHeight) {
    const pixel = this.characterPaint(this.config.textPalette7800, 2).pixel;
    const tall = zoneHeight >= 16 ? 2 : 1;
    const bottom = Math.floor((zoneHeight - TEXT_GLYPH_HEIGHT * tall) / 2) + TEXT_GLYPH_HEIGHT * tall;
    const top = bottom - TEXT_CURSOR_HEIGHT * tall;
    const across = (this.textData().pairable ? tileWidth / 2 : tileWidth) / TEXT_GLYPH_WIDTH;
    const shape = (rows) => Array.from({length: zoneHeight}, (_, y) => Array.from({length: tileWidth}, (__, x) => {
      const row = y >= top && y < bottom ? rows[Math.floor((y - top) / tall)] : null;
      return row && row[Math.floor(x / across)] ? pixel : 0;
    }));
    const arrow = shape(processCursorGlyphDefaults(useTextFontStorage()));
    const end = shape(END_ICON);
    return arrow.map((row, y) => [...row, ...end[y]]);
  };

  // The work of every frame, before the rows are plotted (see the top of this file).
  B.textFrameWork = function() {
    const lines = [];
    const flags = v('_txtfl');
    const pulses = (this.textBlink ? BLINK_DONE : 0) | (this.textFade ? FADE_DONE : 0);
    if (pulses) lines.push(`lda ${flags}`, `and #${255 - pulses}`, `sta ${flags}`);
    if (this.textClearAfter) {
      const timer = v('_txtct');
      lines.push(`lda ${timer}`, 'beq _txtwct', `dec ${timer}`, 'bne _txtwct', 'jsr _txtclear', '@_txtwct');
    }
    if (this.textScroll) {
      const [ss, o, m, st] = [v('_txtss'), v('_txto'), v('_txtam'), v('_txtst')];
      lines.push(`lda ${ss}`, 'and #$0B', 'cmp #$08', 'bne _txtwsc9', `dec ${st}`, 'bne _txtwsc9', `lda ${ss}`, 'and #4', 'bne _txtwsc3',
          // (Forward: a letter on, and at the end it waits and turns back; paused at the right end when there is room to scroll.)
          `lda ${o}`, `cmp ${m}`, 'bcs _txtwsc2', `inc ${o}`, `lda ${o}`, `cmp ${m}`, 'bcc _txtwsc5',
          '@_txtwsc2', `lda ${ss}`, 'ora #4', `ldy ${m}`, 'beq _txtwsc2a', 'ora #$20', '@_txtwsc2a', `sta ${ss}`, `lda ${v('_txtsz')}`,
          'jmp _txtwsc6',
          // (Back: a letter back, and at the start it waits and turns forward.)
          '@_txtwsc3', `lda ${ss}`, 'and #$DF', `sta ${ss}`, `lda ${o}`, 'beq _txtwsc4', `dec ${o}`, 'bne _txtwsc5',
          '@_txtwsc4', `lda ${ss}`, 'and #$FB', `sta ${ss}`, `lda ${v('_txtsz')}`, 'jmp _txtwsc6',
          '@_txtwsc5', `lda ${v('_txtsp')}`, '@_txtwsc6', 'bne _txtwsc7', 'lda #1', '@_txtwsc7', `sta ${st}`, 'jsr _txtapply', '@_txtwsc9');
    }
    if (this.textFade) {
      const [col, target, pace, timer] = [v('_txtcol'), v('_txtft'), v('_txtfp'), v('_txtfm')];
      lines.push(`lda ${flags}`, `and #${FADING}`, 'beq _txtwfd9', `dec ${timer}`, 'bne _txtwfd9', `lda ${pace}`, `sta ${timer}`,
          `lda ${target}`, 'and #$0F', 'sta temp1', `lda ${col}`, 'and #$0F', 'cmp temp1', 'beq _txtwfd5', 'bcc _txtwfd2',
          // (Down: carry set from the compare.)
          `sbc #${FADE_INCREMENT}`, 'bcc _txtwfd5', 'cmp temp1', 'bcc _txtwfd5', 'beq _txtwfd5', 'jmp _txtwfd3',
          // (Up: carry clear.)
          '@_txtwfd2', `adc #${FADE_INCREMENT}`, 'cmp temp1', 'bcs _txtwfd5',
          '@_txtwfd3', 'sta temp1', `lda ${target}`, 'and #$F0', 'ora temp1', `sta ${col}`, 'jmp _txtwfd8',
          '@_txtwfd5', `lda ${target}`, `sta ${col}`, `lda ${flags}`, `and #${255 - FADING}`, `ora #${FADE_DONE}`, `sta ${flags}`,
          '@_txtwfd8', `lda ${col}`, `sta ${colorRegister()}`, '@_txtwfd9');
    }
    if (this.textBlink) {
      const state = v('_txtbk');
      const mask = resolveBlinkMask((this.config || {}).textScrollCursorBlinkSpeed) || '$10';
      lines.push(`lda ${state}`, 'and #$3F', 'beq _txtwbk9', `lda ${v('_frame')}`, `and #${mask}`, 'beq _txtwbk2',
          `lda ${state}`, 'ora #$80', `sta ${state}`, 'jmp _txtwbk9',
          '@_txtwbk2', `lda ${state}`, 'bpl _txtwbk9', 'and #$7F', `sta ${state}`, 'and #$20', 'bne _txtwbk9', `dec ${state}`,
          `lda ${state}`, 'and #$1F', 'bne _txtwbk9', `lda ${state}`, 'and #$40', 'beq _txtwbk3', 'jsr _txtclear',
          '@_txtwbk3', 'lda #0', `sta ${state}`, `lda ${flags}`, `ora #${BLINK_DONE}`, `sta ${flags}`, '@_txtwbk9',
          // (Hidden text is not plotted; with a background row or the cursor, only its letters are not: see textProgram.)
          ...(this.textBkRow() || this.textCursorDrawn() ? [] : [`bit ${state}`, 'bpl _txtwbk10', 'rts', '@_txtwbk10']));
    }
    return lines;
  };

  // ---------------------------------------------------------------- The program's part
  // {subroutines, asmTables, setup}; null when no block uses text. glyphBase: the character of the first glyph in the graphic.
  B.textProgram = function(glyphBase) {
    if (!this.textUsed) return null;
    const graphics = this.characterGraphics();
    const data = this.textData();
    const zones = screenTileRows(this.options);
    const {format, bytes} = this.backgroundData();
    const clocks = tileClocksOf(format, bytes);
    const [lo, hi, row, index] = [v('_txtlo'), v('_txthi'), v('_txtrow'), v('_txti')];
    this.devVars.get(lo).bytes = zones;
    this.devVars.get(hi).bytes = zones;
    // (A glyph's character, or a pair's: the space, and two, are the empty one. A line is LINE_LETTERS characters, or half as many pairs.)
    const pairs = !!this.textPairs;
    const lineChars = pairs ? LINE_LETTERS / 2 : LINE_LETTERS;
    const charOf = new Map((pairs ? data.pairs : data.glyphs.map(({label}) => label)).map((key, k) => [key, glyphBase + bytes * k]));
    const lineBytes = (line) => (pairs ? pairsOf(line) : line).map((key) => charOf.get(key) || 0).join(',');
    // (A scrolling text's characters, and how far on those from its second letter are.)
    const scrollBytes = (glyphs) => (pairs ? [lineBytes(glyphs), lineBytes(glyphs.slice(1))] : [lineBytes(glyphs)]);
    const oddPlace = (glyphs) => (pairs ? Math.ceil(glyphs.length / 2) : 0);
    const x = Math.floor((160 - lineChars * clocks) / 2);
    const withArea = !!this.textArea;
    const [ar, ab, abh, o, m, ss] = withArea ? [v('_txtar'), v('_txtab'), v('_txtabh'), v('_txto'), v('_txtam'), v('_txtss')] : [];
    const areaOff = withArea ? [`lda ${ss}`, 'and #$FC', 'ora #2', `sta ${ss}`] : [];
    const paletteWidth = (chars) => `#$${((data.paint.palette << 5) | ((32 - chars) & 31)).toString(16).toUpperCase()}`;
    // The background row (as wide as the line, and the cursor right of it) and the cursor: their characters.
    const bkRow = this.textBkRow();
    const cursor = this.textCursorDrawn();
    const fillChars = lineChars + (cursor ? 1 : 0);
    // (What a title screen's Text card plots its lines with: b7800/titlescreen.js.)
    this.textLayout = {lineChars, x, paletteWidth, fill: !!bkRow};
    // (Hidden text, Blink text's: its letters are not plotted, its background row and the cursor are.)
    const hiddenCheck = this.textBlink && (bkRow || cursor) ? [`bit ${v('_txtbk')}`, 'bmi _txtplot2'] : [];
    // The cursor: on the area's last row (the one under it with two), when the area is on, the row has a line and the cursor is not hidden;
    // the arrow while the area is not at its end (blinking), else the end icon, color 2 of the text palette the color of the one shown.
    const cursorLines = cursor ? (() => {
      const [, hbyte, hbit] = /^(.*)\{(\d+)\}$/.exec(B.flagBit('txcur', 'hidden'));
      const blinkMask = resolveBlinkMask((this.config || {}).textScrollCursorBlinkSpeed);
      const register = this.characterPaint(this.config.textPalette7800, 2).register;
      return [`lda ${hbyte}`, `and #${1 << Number(hbit)}`, 'bne _txtcur9', `lda ${ss}`, 'and #3', 'cmp #2', 'beq _txtcur9',
        `ldx ${ar}`, `lda ${ss}`, 'and #$10', 'beq _txtcur1', 'inx', '@_txtcur1', `cpx #${zones}`, 'bcs _txtcur9', `lda ${hi},x`, 'beq _txtcur9',
        'stx temp5', `lda ${o}`, `cmp ${m}`, 'bcs _txtcur3',
        ...(blinkMask ? [`lda ${v('_frame')}`, `and #${blinkMask}`, 'beq _txtcur9'] : []),
        `lda ${v('_txtcc')}`, `sta ${register}`, 'lda #<_txtcurc', 'sta temp1', 'lda #>_txtcurc', 'jmp _txtcur4',
        '@_txtcur3', `lda ${v('_txtec')}`, `sta ${register}`, 'lda #<_txtendc', 'sta temp1', 'lda #>_txtendc',
        '@_txtcur4', 'sta temp2', `lda ${paletteWidth(1)}`, 'sta temp3', `lda #${x + lineChars * clocks}`, 'sta temp4', 'jsr plotcharacters',
        '@_txtcur9'];
    })() : [];
    const routines = [
      ...this.textFrameWork(),
      `ldx #${zones - 1}`,
      '@_txtplot1', `lda ${hi},x`, 'beq _txtplot2',
      ...(bkRow ? ['lda #<_txtfill', 'sta temp1', 'lda #>_txtfill', 'sta temp2', `lda ${paletteWidth(fillChars)}`, 'sta temp3', `lda #${x}`,
        'sta temp4', 'stx temp5', `stx ${index}`, 'jsr plotcharacters', `ldx ${index}`] : []),
      ...hiddenCheck,
      ...(bkRow ? [`lda ${hi},x`] : []), 'sta temp2', `lda ${lo},x`, 'sta temp1',
      `lda ${paletteWidth(lineChars)}`, 'sta temp3', `lda #${x}`, 'sta temp4',
      'stx temp5', `stx ${index}`, 'jsr plotcharacters', `ldx ${index}`,
      '@_txtplot2', 'dex', 'bpl _txtplot1', ...cursorLines, 'rts',
      // (The background row's characters, and the cursor's two.)
      ...(bkRow ? ['@_txtfill', `.byte ${Array(fillChars).fill(graphics.fillChar(bkRow.pixel)).join(',')}`] : []),
      ...(cursor ? ['@_txtcurc', `.byte ${graphics.cursorChar}`, '@_txtendc', `.byte ${graphics.cursorChar + bytes}`] : []),
      // A message's lines (temp1 and temp2 where its first is, temp3 the show byte) on row _txtrow and, with two shown, the one under it.
      ...(withArea ? [
        // (The area: the message's place, its lines past those shown (12 times the number in temp3's bits 2-7), two rows or one.)
        '@_txtshow', `lda ${row}`, `sta ${ar}`, 'lda temp1', `sta ${ab}`, 'lda temp2', `sta ${abh}`, 'lda #0', `sta ${o}`,
        // (The lines past: 4 times their number in temp3, made lineChars times it.)
        'lda temp3', 'and #$FC', ...(pairs ? ['lsr'] : []), `sta ${m}`, 'asl', `adc ${m}`, `sta ${m}`, 'lda temp3', 'and #2', 'asl', 'asl', 'asl',
        `sta ${ss}`,
        // The area's rows, from where its message is and how far in it is (not when it is off).
        '@_txtapply', `lda ${ss}`, 'and #3', 'cmp #2', 'beq _txtapply1', `ldx ${ar}`, `cpx #${zones}`, 'bcs _txtapply1',
        // (With letter pairs, a text scrolling a letter at a time is at half its place, in the pairs from its second letter when the
        // place is odd: temp2 how far on those are.)
        `lda ${o}`, ...(pairs ? ['ldy #0', 'sta temp1', `lda ${ss}`, 'and #8', 'beq _txtapply0', 'lda temp1', 'lsr', 'sta temp1',
          'bcc _txtapply0', `ldy ${v('_txtod')}`, '@_txtapply0', 'sty temp2', 'lda temp1'] : []),
        'clc', `adc ${ab}`, `sta ${lo},x`, `lda ${abh}`, 'adc #0', `sta ${hi},x`,
        ...(pairs ? [`lda ${lo},x`, 'clc', 'adc temp2', `sta ${lo},x`, `lda ${hi},x`, 'adc #0', `sta ${hi},x`] : []),
        `lda ${ss}`, 'and #$10', 'beq _txtapply1',
        'inx', `cpx #${zones}`, 'bcs _txtapply1', `lda ${lo}-1,x`, 'clc', `adc #${lineChars}`, `sta ${lo},x`, `lda ${hi}-1,x`, 'adc #0',
        `sta ${hi},x`, '@_txtapply1', 'rts',
      ] : [
        '@_txtshow', `ldx ${row}`, `cpx #${zones}`, 'bcs _txtshow1', 'lda temp1', `sta ${lo},x`, 'lda temp2', `sta ${hi},x`, 'lda temp3',
        'and #2', 'beq _txtshow1', 'inx', `cpx #${zones}`, 'bcs _txtshow1', 'lda temp1', 'clc', `adc #${lineChars}`, `sta ${lo},x`,
        'lda temp2', 'adc #0', `sta ${hi},x`, '@_txtshow1', 'rts',
      ]),
      ...(this.textById ? [
        // The message at place _txtn of the list (0 and past the last: none).
        // (The clearing is further than a branch goes.)
        '@_txtshowid', `ldx ${v('_txtn')}`, `cpx #${data.all.length + 1}`, 'bcc _txtshowid1', '@_txtshowid0', 'jmp _txtclearrow',
        '@_txtshowid1', 'lda _txtmhi,x', 'beq _txtshowid0', 'sta temp2', 'lda _txtmlo,x', 'sta temp1', 'lda _txtmrows,x', 'sta temp3', 'jmp _txtshow',
      ] : []),
      ...(this.textScroll ? [
        // A scrolling message (temp1 and temp2 where it is, temp3 how far it goes, temp4 1 to start at the end) on row _txtrow: it waits
        // before its first step.
        '@_txtscroll', `lda ${row}`, `sta ${ar}`, 'lda temp1', `sta ${ab}`, 'lda temp2', `sta ${abh}`, 'lda temp3', `sta ${m}`,
        'ldy #$08', 'lda #0', 'ldx temp4', 'beq _txtscroll1', 'ldy #$0C', 'lda temp3', 'beq _txtscroll1', 'ldy #$2C',
        '@_txtscroll1', `sta ${o}`, `sty ${ss}`, ...(pairs ? ['lda temp5', `sta ${v('_txtod')}`] : []), `lda ${v('_txtsz')}`, 'bne _txtscroll2',
        'lda #1', '@_txtscroll2', `sta ${v('_txtst')}`,
        'jmp _txtapply',
      ] : []),
      ...(this.textScrollById ? [
        '@_txtscrollid', `ldx ${v('_txtn')}`, `cpx #${data.all.length + 1}`, 'bcc _txtscrollid1', '@_txtscrollid0', 'jmp _txtclearrow',
        '@_txtscrollid1', 'lda _txtshi,x', 'beq _txtscrollid0', 'sta temp2', 'lda _txtslo,x', 'sta temp1', 'lda _txtsmx,x', 'sta temp3',
        'lda _txtsod,x', 'sta temp5', 'jmp _txtscroll',
      ] : []),
      ...(withArea ? [
        // A line (temp1 and temp2) on the area's row (temp3 0) or the row under it (1), the other blank; the area is off.
        '@_txtshowrow', ...areaOff, `ldx ${ar}`, `cpx #${zones}`, 'bcs _txtshowrow2', 'lda #0', `sta ${hi},x`, 'inx', `cpx #${zones}`,
        'bcs _txtshowrow1', `sta ${hi},x`, '@_txtshowrow1', `ldx ${ar}`, 'lda temp3', 'beq _txtshowrow3', 'inx', `cpx #${zones}`,
        'bcs _txtshowrow2', '@_txtshowrow3', 'lda temp1', `sta ${lo},x`, 'lda temp2', `sta ${hi},x`, '@_txtshowrow2', 'rts',
      ] : []),
      ...(withArea && this.textById ? [
        '@_txtshowrowid', `ldx ${v('_txtn')}`, 'lda #0', `cpx #${data.all.length + 1}`, 'bcs _txtshowrowid1', 'lda _txtmlo,x',
        'sta temp1', 'lda _txtmhi,x', '@_txtshowrowid1', 'sta temp2', 'jmp _txtshowrow',
      ] : []),
      ...(this.textLineScroll ? [
        // The area's lines up or down x lines (not past its first or last; not of a scrolling message, or when it is off).
        '@_txtlup', `lda ${ss}`, 'and #$0A', 'bne _txtlup3', '@_txtlup1', `lda ${o}`, 'beq _txtlup2', 'sec', `sbc #${lineChars}`,
        `sta ${o}`, 'dex', 'bne _txtlup1', '@_txtlup2', 'jmp _txtapply', '@_txtlup3', 'rts',
        '@_txtldn', `lda ${ss}`, 'and #$0A', 'bne _txtldn3', '@_txtldn1', `lda ${o}`, `cmp ${m}`, 'bcs _txtldn2', `adc #${lineChars}`,
        `sta ${o}`, 'dex', 'bne _txtldn1', '@_txtldn2', 'jmp _txtapply', '@_txtldn3', 'rts',
      ] : []),
      // Clear a row (the area goes off when it is one of its rows), and every row.
      '@_txtclearrow', `ldx ${row}`, `cpx #${zones}`, 'bcs _txtclearrow1', 'lda #0', `sta ${hi},x`,
      ...(withArea ? [`cpx ${ar}`, 'beq _txtclearrow2', 'dex', `cpx ${ar}`, 'bne _txtclearrow1', `lda ${ss}`, 'and #$10',
        'beq _txtclearrow1', '@_txtclearrow2', ...areaOff] : []),
      '@_txtclearrow1', 'rts',
      '@_txtclear', `ldx #${zones - 1}`, 'lda #0', '@_txtclear1', `sta ${hi},x`, 'dex', 'bpl _txtclear1', ...areaOff, 'rts',
    ];
    const byPlace = (pick) => [0, ...data.all.map((entry) => pick(entry))];
    const scrollOf = new Map(data.scrolls.map(({entry, glyphs}) => [String(entry.id), glyphs]));
    const asmTables = asm([
      ...data.messages.flatMap(({entry, lines}) => [`@_txtmsg${entry.id}`, ...lines.map((line) => `.byte ${lineBytes(line)}`)]),
      // (A scrolling text's symbol "o": how far on its characters from its second letter are.)
      ...data.scrolls.flatMap(({entry, glyphs}) => [`@_txtscr${entry.id}o = ${oddPlace(glyphs)}`, `@_txtscr${entry.id}`,
        ...scrollBytes(glyphs).map((line) => `.byte ${line}`)]),
      ...data.literals.flatMap(({label, glyphs, kind}) => (kind === 'scroll' ? [`@${label}o = ${oddPlace(glyphs)}`, `@${label}`,
        ...scrollBytes(glyphs).map((line) => `.byte ${line}`)] : [`@${label}`, `.byte ${lineBytes(glyphs)}`])),
      ...(this.textById ? [
        '@_txtmlo', `.byte ${byPlace((entry) => `<_txtmsg${entry.id}`).join(',')}`,
        '@_txtmhi', `.byte ${byPlace((entry) => `>_txtmsg${entry.id}`).join(',')}`,
        '@_txtmrows', `.byte ${byPlace((entry) => showByte(entry)).join(',')}`,
      ] : []),
      // (By number, a scrolling message: its scrolling letters, or its first line when it fits.)
      ...(this.textScrollById ? [
        '@_txtslo', `.byte ${byPlace((entry) => `<${scrollOf.has(String(entry.id)) ? '_txtscr' : '_txtmsg'}${entry.id}`).join(',')}`,
        '@_txtshi', `.byte ${byPlace((entry) => `>${scrollOf.has(String(entry.id)) ? '_txtscr' : '_txtmsg'}${entry.id}`).join(',')}`,
        '@_txtsmx', `.byte ${byPlace((entry) => (scrollOf.has(String(entry.id)) ? scrollMax(scrollOf.get(String(entry.id))) : 0)).join(',')}`,
        '@_txtsod', `.byte ${byPlace((entry) => (scrollOf.has(String(entry.id)) ? oddPlace(scrollOf.get(String(entry.id))) : 0)).join(',')}`,
      ] : []),
    ]).join('\n');
    const hex = (n) => `$${(n & 255).toString(16).toUpperCase().padStart(2, '0')}`;
    const bkStart = Number((this.config || {}).textBkColor);
    const setup = ['asm', 'jsr _txtclear', 'end',
      ...(this.textColorUsed ? [`${v('_txtcol')} = ${hex(data.paint.color)}`] : []),
      ...(bkRow ? [`${bkRow.register} = ${hex(Number.isFinite(bkStart) ? bkStart : 0)}`] : []),
      ...(cursor ? [`${v('_txtcc')} = ${hex(CURSOR_COLOR)}`, `${v('_txtec')} = ${hex(CURSOR_COLOR)}`] : [])];
    return {subroutines: ['@_txtplot', ...asm(routines)].join('\n'), asmTables, setup};
  };
};
