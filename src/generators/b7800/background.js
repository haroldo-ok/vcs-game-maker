'use strict';

// The backgrounds of an Atari 7800 project (generators/b7800.js): maps of tiles (utils/tiles-7800.js), drawn as 7800basic characters.
//
// The tiles are one graphic (incgraphic, the first in the program so that it starts a graphics block and a tile's character number is
// its place in it): the empty tile, then the tile set's tiles, each 2 bytes wide (set doublewide on), as tall as a zone. A map is a
// byte a cell, the character of its tile (2 times the tile's number, 0 for none), kept in ROM; when the blocks change tiles, the map
// shown is copied into RAM when it is chosen (_bgram), and the display reads it there, so a tile put in shows straight away.
//
// The program draws the background when it changes (_bgframe, in place of clearscreen at the start of each frame): clearscreen, then a
// character object a run of tiles of one palette in each row of the screen (tiles 21 across, 41 in the formats of 4-clock tiles, the
// first at x 0 minus the pixels the view has scrolled into its first tile: the 7800 shows the part of an object past x 255 on the
// left; an object has 32 characters at most, a longer run is two), then savescreen; the frames after it only restorescreen, which keeps
// those objects. (The runs are found first, while the screen may still be drawn, into a list in RAM, _bgruns, and plotted from it in
// the time between frames by 7800basic's plotcharloop.) A scroll within a tile moves the objects' x in the display lists; a scroll onto another tile, a new map or a tile put
// in draws it again. The score line takes the screen's last zone when it is shown. (A tile is 8 color clocks wide, or 4: utils/
// tiles-7800.js; the x below count clocks.)
//
// Runtime: _bgcur the background shown (its id, 0 none), _bgw and _bgh its size in tiles, _bgbl and _bgbh where its cells are, _bgsxl
// and _bgsxh the view's x in pixels, _bgsy its top row, _bgpfine the pixels into its first tile it was drawn with, and the bit "dirty"
// (draw it again).
import Blockly from 'blockly/core';
import {useBackgroundsStorage, useConfigurationStorage} from '../../hooks/project';
import {processBackgroundStorageDefaults} from '../../blocks/background';
import {encodeIndexedPng} from '../../utils/png-indexed';
import {FORMATS_7800, clampValue, incgraphicColors, pngIndexOf} from '../../utils/sprite-7800';
import {ensureTiles7800, mapRowsOf, scoreShown7800, screenTilesAcrossOf, tileClocksOf, tileFormatOf, tileWidthOf}
from '../../utils/tiles-7800';

// (The PNG's colors only have to differ: incgraphic reads the index.)
const PNG_PALETTE = Array.from({length: 16}, (_, i) => [(i * 53) & 255, (i * 97 + 40) & 255, (i * 151 + 80) & 255]);
// The most characters a character object has (the display list's width bits).
const MAX_OBJECT_CHARS = 32;
// The runs the list holds (5 bytes each: plotcharloop's character pointer, palette and width, x and zone); when it is full, they are
// plotted and it starts again.
const RUN_LIST_RUNS = 40;

export default (BlocklyArg, B) => {
  const {forBlock} = B;
  const value = (block, name, order) => B.valueToCode(block, name, order === undefined ? B.ORDER_NONE : order);
  const v = (name) => B.devVar(name);
  // A bit of the background's flag byte, as "byte{bit}"; and as the byte and its mask, for assembly.
  const bit = (key) => B.flagBit('bg', key);
  const byteOf = (key) => /^(.*)\{\d\}$/.exec(bit(key))[1];
  const maskOf = (key) => 1 << Number(/\{(\d)\}$/.exec(bit(key))[1]);
  const setBit = (key) => [`lda ${byteOf(key)}`, `ora #${maskOf(key)}`, `sta ${byteOf(key)}`];
  // Lines n times over.
  const times = (n, lines) => Array.from({length: n}, () => lines).flat();

  // The project's backgrounds with their 7800 parts (a copy: the generator does not change the storage).
  B.backgroundData = function() {
    if (this.bgDataMade) return this.bgDataMade;
    const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
    const stored = processBackgroundStorageDefaults(useBackgroundsStorage());
    const copy = ensureTiles7800(structuredClone(stored), this.options, scoreShown7800(config));
    const format = tileFormatOf(copy, this.options.displayMode);
    const step = FORMATS_7800[format].paletteStep;
    const tiles = copy.tiles7800;
    const indexOfId = new Map(tiles.map((tile, i) => [tile.id, i]));
    // (A character's bytes: 2 with doublewide on, see hooks/rom-7800.js.)
    const bytes = this.options.charBytes;
    this.bgDataMade = {
      format,
      bytes,
      // (A tile's width in clocks, the shifts that divide by it, and the tiles across the screen.)
      clocks: tileClocksOf(format, bytes),
      shift: Math.log2(tileClocksOf(format, bytes)),
      across: screenTilesAcrossOf(format, bytes),
      tiles,
      // (A tile's character: its number times a character's bytes, the empty tile being 0.)
      charOf: (id) => (indexOfId.has(id) ? bytes * (indexOfId.get(id) + 1) : 0),
      palettes: tiles.map((tile) => tile.palette7800 - (tile.palette7800 % step)),
      backgrounds: copy.backgrounds,
      rows: mapRowsOf(this.options, scoreShown7800(config)),
    };
    return this.bgDataMade;
  };

  // The background parts a block uses: the program has them once one does (see backgroundProgram).
  const use = (what = {}) => {
    B.bg.used = true;
    Object.keys(what).forEach((key) => {
      if (what[key]) B.bg[key] = true;
    });
  };

  // A background's id from a block's value: a number (an id) or the value of a Playfield block.
  forBlock['background_select'] = function(block) {
    use();
    return [String(Number(block.getFieldValue('VAR')) || 0), B.ORDER_ATOMIC];
  };
  const selectCode = (idCode) => [`${v('_bgnew')} = ${idCode}`, 'gosub _bgselect'].join('\n') + '\n';
  forBlock['background_set'] = function(block) {
    use();
    return selectCode(value(block, 'VALUE') || '0');
  };
  forBlock['background_set_select'] = function(block) {
    use();
    return selectCode(String(Number(block.getFieldValue('VAR')) || 0));
  };

  // The cell at a column and row of the map shown (_bgcell leaves its address in temp8 and temp9 and A 1, or A 0 when it is outside
  // the map, or there is none).
  const cellLines = (block) => {
    use({cell: true});
    const column = value(block, 'X') || value(block, 'COLUMN') || '0';
    const row = value(block, 'Y') || value(block, 'ROW') || '0';
    return [`${v('_bgcc')} = ${column}`, `${v('_bgcr')} = ${row}`];
  };
  // Reads the cell into a byte: its tile's number (0 none, and outside the map), or whether its tile is solid.
  const readCell = (block, how) => {
    const result = B.preambleResult();
    const skip = B.newLabel('bgget');
    return [...cellLines(block), 'asm', 'jsr _bgcell', `beq ${skip}`, 'ldy #0', 'lda (temp8),y', ...charToTile(),
      ...(how === 'solid' ? ['tax', 'lda _tilesolid,x'] : []), `@${skip}`, `sta ${result}`, 'end', result].join('\n');
  };
  // A cell's character in A made its tile's number (the character divided by a character's bytes).
  const charToTile = () => (B.backgroundData().bytes === 2 ? ['lsr'] : []);
  const writeCell = (block, charCode) => {
    use({cell: true, ram: true});
    const skip = B.newLabel('bgset');
    return [...cellLines(block), `${v('_bgcv')} = ${charCode}`, 'asm', 'jsr _bgcell', `beq ${skip}`, 'ldy #0', `lda ${v('_bgcv')}`,
      'sta (temp8),y', ...setBit('dirty'), `@${skip}`, 'end'].join('\n') + '\n';
  };

  forBlock['background_tile_set'] = function(block) {
    // (Tile n is the Playfield tab's Tile n: character 2n, n with Double-wide tiles off; numbers past the last tile are the empty tile.)
    const tile = value(block, 'TILE') || '0';
    const count = B.backgroundData().tiles.length;
    const charVar = v('_bgch');
    return [`${charVar} = ${tile}`, `if ${charVar} > ${count} then ${charVar} = 0`].join('\n') + '\n' + writeCell(block, B.backgroundData().bytes === 2 ? `${charVar} * 2` : charVar);
  };
  forBlock['background_tile_get'] = function(block) {
    return [readCell(block, 'tile'), B.ORDER_ATOMIC];
  };
  forBlock['background_get_pixel'] = function(block) {
    return [readCell(block, 'solid'), B.ORDER_ATOMIC];
  };
  // On: the first solid tile; off: no tile; flip: the one it is not.
  forBlock['background_change_pixel'] = function(block) {
    const data = B.backgroundData();
    const first = Math.max(0, data.tiles.findIndex((tile) => tile.solid));
    const solidChar = data.bytes * (first + 1);
    const op = block.getFieldValue('OPERATION');
    if (op === 'on') return writeCell(block, String(solidChar));
    if (op === 'off') return writeCell(block, '0');
    // (Flip: read it first.)
    const read = readCell(block, 'solid').split('\n');
    const result = read.pop();
    return [...read, `if ${result} then ${v('_bgch')} = 0 else ${v('_bgch')} = ${solidChar}`].join('\n') + '\n' +
      writeCell(block, v('_bgch'));
  };
  // Playfield offset: the tiles of the map shown move a cell (the 2600 moves the playfield's pixels): an area's rows or columns each go
  // round inside the area, the first left (up) and the next right (down) for the alternate ones; "all left" and "all right" carry the
  // tile that leaves a row on to the next row (the last to the first), as the 2600's pixels do. The area is in cells of the map (columns
  // and rows from 0). _bgod: bit 0 columns, bit 1 the first goes right (down), bit 2 alternate, bit 3 carry.
  const OFFSET_FLAGS = {alternate: 4, alternate_rl: 6, left: 8, right: 10, wrap_left: 0, wrap_right: 2, alternate_ud: 5,
    alternate_du: 7, up: 1, down: 3, wrap_up: 1, wrap_down: 3};
  forBlock['background_offset'] = function(block) {
    use({cell: true, ram: true, offset: true});
    const flags = OFFSET_FLAGS[block.getFieldValue('DIRECTION')] || 0;
    const [ox, oy, ow, oh] = ['_bgox', '_bgoy', '_bgow', '_bgoh'].map(v);
    const area = block.getFieldValue('WHOLE') === 'TRUE' || !block.getInput('X1') ? [`${ox} = 0`, `${oy} = 0`, `${ow} = 255`, `${oh} = 255`] : [
      // (The corners in order, then the size.)
      `${ox} = ${value(block, 'X1') || '0'}`, `${ow} = ${value(block, 'X2') || '0'}`,
      `if ${ow} < ${ox} then temp1 = ${ow} : ${ow} = ${ox} : ${ox} = temp1`, `${ow} = ${ow} - ${ox}`, `${ow} = ${ow} + 1`,
      `${oy} = ${value(block, 'Y1') || '0'}`, `${oh} = ${value(block, 'Y2') || '0'}`,
      `if ${oh} < ${oy} then temp1 = ${oh} : ${oh} = ${oy} : ${oy} = temp1`, `${oh} = ${oh} - ${oy}`, `${oh} = ${oh} + 1`];
    return [...area, `${v('_bgod')} = ${flags}`, 'asm', 'jsr _bgoff', 'end'].join('\n') + '\n';
  };

  forBlock['background_clear'] = function() {
    use({ram: true});
    return 'gosub _bgclear\n';
  };

  // The background color (BACKGRND); the 7800 has no playfield color (the tiles have palettes).
  const backgroundColorOnly = (block) => {
    if (block.getFieldValue('VAR') !== 'COLUBK') {
      throw new Error(`"${block.toString(40)}": the playfield color is not on the Atari 7800 (the tiles take their colors from their palettes)`);
    }
  };
  // (With a fade of the background's color the color is kept in _palcol too, where the fade reads it: b7800/sprite-effects.js.)
  const backgroundFaded = () => B.enabledBlocks.some((block) => block.type === 'background_fade_to' && block.getFieldValue('VAR') === 'COLUBK');
  forBlock['background_set_color'] = function(block) {
    backgroundColorOnly(block);
    const color = value(block, 'VALUE') || '0';
    // (With a title screen the game's background color is kept in _ttgbk too, for after the title: see b7800/titlescreen.js.)
    if (!backgroundFaded() && B.title) return [`${B.devVar('_ttgbk')} = ${color}`, `BACKGRND = ${B.devVar('_ttgbk')}`].join('\n') + '\n';
    if (!backgroundFaded()) return `BACKGRND = ${color}\n`;
    const palcol = B.devVar('_palcol', 25);
    return [`${palcol}[24] = ${color}`, `BACKGRND = ${palcol}[24]`].join('\n') + '\n';
  };
  forBlock['background_get_color'] = function(block) {
    backgroundColorOnly(block);
    return [backgroundFaded() ? `${B.devVar('_palcol', 25)}[24]` : 'BACKGRND', B.ORDER_ATOMIC];
  };

  // Scrolling: Left moves the picture left (the view right, a pixel), Up moves it up (the view down, a row); 2x two rows. The view stops
  // at the map's edges; reaching one sets its edge bit (background_scroll_edge_reached).
  forBlock['background_scroll'] = function(block) {
    use({scroll: true});
    const steps = {up: ['_bgdown', 1], down: ['_bgup', 1], upup: ['_bgdown', 2], downdown: ['_bgup', 2], left: ['_bgright', 1],
      right: ['_bgleft', 1]}[block.getFieldValue('DIRECTION')];
    if (!steps) return '';
    let lines = Array(steps[1]).fill(`gosub ${steps[0]}`);
    // (With a Playfield transition, Up and Down go through it: a scroll its way brings in a row, 2x as well; see b7800/pf-draw.js.)
    if (B.pfTransition && steps[0] !== '_bgright' && steps[0] !== '_bgleft') {
      use({transition: true});
      const through = steps[0] === '_bgdown' ? '_bgtrup' : '_bgtrdown';
      const skip = B.newLabel('bgtr');
      lines = steps[1] === 2 ? [`if ${v('_bgtr')} then goto ${skip}`, `gosub ${steps[0]}`, `@${skip}`, `gosub ${through}`] : [`gosub ${through}`];
    }
    // (The sprites that scroll with the playfield move with it up and down: b7800/sprite-effects.js.)
    return (B.spriteFollow && !['left', 'right'].includes(block.getFieldValue('DIRECTION')) ? B.scrollFollowLines(lines) : lines).join('\n') + '\n';
  };
  forBlock['background_scroll_edge_reached'] = function(block) {
    use({scroll: true});
    const flag = bit(`edge_${block.getFieldValue('EDGE')}`);
    const body = B.statementToCode(block, 'DO');
    const skip = B.newLabel('bgedge');
    return [`if !${flag} then goto ${skip}`, `${flag} = 0`, body, `@${skip}`].join('\n') + '\n';
  };
  forBlock['background_scroll_position'] = function() {
    use();
    return [v('_bgsy'), B.ORDER_ATOMIC];
  };
  forBlock['background_scroll_set_row'] = function(block) {
    use({setRow: true});
    return [`${v('_bgnew')} = ${value(block, 'ROW') || '0'}`, 'gosub _bgsetrow'].join('\n') + '\n';
  };
  forBlock['background_scroll_reset'] = function() {
    use();
    return [`${v('_bgsxl')} = 0`, `${v('_bgsxh')} = 0`, `${v('_bgsy')} = 0`, `${bit('dirty')} = 1`].join('\n') + '\n';
  };

  // A tile's column or row as a sprite's x or y on the screen (where the view is now), and back.
  forBlock['background_pixel_to_sprite'] = function(block) {
    use();
    const coord = value(block, 'COORD') || '0';
    const result = B.preambleResult();
    if (block.getFieldValue('AXIS') === 'Y') {
      return [[`${result} = (${coord} - ${v('_bgsy')}) * ${B.options.zoneHeight}`, result].join('\n'), B.ORDER_ATOMIC];
    }
    const t = v('_bgt');
    const {clocks, shift} = B.backgroundData();
    return [[`${result} = ${coord}`, 'asm', `lda ${v('_bgsxh')}`, `sta ${t}`, `lda ${v('_bgsxl')}`, ...times(shift, [`lsr ${t}`, 'ror']),
      `sta ${t}`, `lda ${result}`, 'sec', `sbc ${t}`, ...times(shift, ['asl']), `sta ${result}`, `lda ${v('_bgsxl')}`,
      `and #${clocks - 1}`, `sta ${t}`, `lda ${result}`, 'sec', `sbc ${t}`, `sta ${result}`, 'end', result].join('\n'), B.ORDER_ATOMIC];
  };
  forBlock['background_sprite_to_pixel'] = function(block) {
    use();
    const coord = value(block, 'COORD') || '0';
    const result = B.preambleResult();
    if (block.getFieldValue('AXIS') === 'Y') {
      return [[`${result} = ${coord} / ${B.options.zoneHeight} + ${v('_bgsy')}`, result].join('\n'), B.ORDER_ATOMIC];
    }
    return [[`${result} = ${coord}`, 'asm', `lda ${result}`, 'clc', `adc ${v('_bgsxl')}`, `sta ${result}`, `lda ${v('_bgsxh')}`, 'adc #0',
      ...times(B.backgroundData().shift, ['lsr', `ror ${result}`]), 'end', result].join('\n'), B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- The program's part
  // The pixels of the filled characters the background rows are drawn with (the score's, the text's), each once.
  B.fillPixels = function() {
    const rows = [this.scoreBkRow(), this.textBkRow ? this.textBkRow() : null].filter(Boolean);
    return [...new Set(rows.map((row) => row.pixel))];
  };
  // The tiles as one graphic: the empty tile, then each tile.
  // The characters as one graphic: the empty tile, the tiles (when a block uses a background), the score's digits (when it is shown,
  // see b7800/score.js), the filled characters of the background rows (fillPixels), the text's scroll cursor (the arrow and the end
  // icon), then the text's glyphs (when a block uses text, b7800/text.js); they have to be in the tiles' graphics block.
  // {name, files, lines, digitBase and glyphBase: the character of the first digit and glyph, fillChar: a filled character's by its
  // pixel, cursorChar: the arrow's}; null when there are no characters.
  B.characterGraphics = function() {
    if (this.charGraphicsMade !== undefined) return this.charGraphicsMade;
    const withScore = this.scoreData().shown;
    if (!this.bg.used && !withScore && !this.textUsed) {
      this.charGraphicsMade = null;
      return null;
    }
    const data = this.backgroundData();
    const format = data.format;
    const zone = this.options.zoneHeight;
    const bytes = data.bytes;
    const tileWidth = tileWidthOf(format, bytes);
    const tiles = this.bg.used ? data.tiles : [];
    const rows = Array.from({length: zone}, (_, y) => [
      ...Array(tileWidth).fill(0),
      ...tiles.flatMap((tile) => Array.from({length: tileWidth}, (__, x) => (tile.pixels[y] || [])[x] || 0)),
    ]);
    const digits = withScore ? this.scoreDigitPixels(tileWidth, zone) : [];
    digits.forEach((row, y) => rows[y].push(...row));
    // (The filled characters of the background rows, one for each pixel they are drawn in: see fillPixels.)
    const fills = this.fillPixels();
    const fillBase = bytes * rows[0].length / tileWidth;
    fills.forEach((pixel) => rows.forEach((row) => row.push(...Array(tileWidth).fill(pixel))));
    // (The text's scroll cursor: the arrow, then the end icon.)
    const cursorChar = bytes * rows[0].length / tileWidth;
    if (this.textCursorDrawn && this.textCursorDrawn()) this.textCursorPixels(tileWidth, zone).forEach((row, y) => rows[y].push(...row));
    const glyphBase = bytes * rows[0].length / tileWidth;
    const glyphs = this.textUsed ? this.textGlyphPixels(tileWidth, zone, glyphBase) : [];
    glyphs.forEach((row, y) => rows[y].push(...row));
    const width = rows[0].length;
    // (A graphics block line is 256 bytes: a character is 2, or 1.)
    if (width / tileWidth * bytes > 256) {
      throw new Error(`The tiles and the score's digits are ${width / tileWidth * bytes} bytes across, more than the 256 of a graphics block: ` +
        'take tiles away (or the secondary score font, or letters from the messages shown)');
    }
    const pixels = rows.flatMap((row) => row.map((raw, x) => pngIndexOf(format, clampValue(format, raw), x)));
    const colors = incgraphicColors(format);
    const name = this.nameDB_.getName('tiles7800', Blockly.Names.DEVELOPER_VARIABLE_TYPE).replace(/[^A-Za-z0-9]/g, '');
    this.charGraphicsMade = {name, files: {[`gfx/${name}.png`]: encodeIndexedPng(width, zone, pixels, PNG_PALETTE.slice(0, colors.length))},
      lines: [`incgraphic gfx/${name}.png ${format} ${colors.join(' ')}`], digitBase: bytes * (tiles.length + 1), glyphBase,
      fillChar: (pixel) => fillBase + bytes * fills.indexOf(pixel), cursorChar};
    return this.charGraphicsMade;
  };

  // The program's background parts: {subroutines, asmTables, dims}; null when no block uses a background. (The tiles' graphic is
  // characterGraphics'.)
  B.backgroundProgram = function() {
    if (!this.bg.used) return null;
    const data = this.backgroundData();
    const graphics = this.characterGraphics();
    const rows = data.rows;
    const {clocks, shift, across} = data;
    const fineMask = `#${clocks - 1}`;
    // (The tiles a row of the screen draws: one more than across while the view is between two.)
    const tilesDrawn = across + 1;
    const maxId = Math.max(0, ...data.backgrounds.map((background) => background.id));
    const byId = new Map(data.backgrounds.map((background) => [background.id, background]));
    const [cur, w, h, bl, bh, sxl, sxh, sy, pfine, tx, n, r, nrows, i, rs, rl, rp, t, d, nw, bo] =
      ['_bgcur', '_bgw', '_bgh', '_bgbl', '_bgbh', '_bgsxl', '_bgsxh', '_bgsy', '_bgpfine', '_bgtx', '_bgn', '_bgr', '_bgrows', '_bgi',
        '_bgrs', '_bgrl', '_bgrp', '_bgt', '_bgd', '_bgnew', '_bgbo'].map(v);
    // (The run list, and its end terminator's two bytes; _bgbo the place of the next run in it.)
    const runList = this.devVar('_bgruns', RUN_LIST_RUNS * 5 + 2);
    const dirtyBit = bit('dirty');
    // (Every tile in one palette: the drawing of a row has nothing to look at.)
    const onePalette = new Set(data.palettes).size <= 1;
    const dims = [];
    // (The map shown in RAM, when the blocks change tiles: as big as the largest map; in the cartridge's RAM at $4000 when it has some.)
    let ram = null;
    if (this.bg.ram) {
      const bytes = Math.max(1, ...data.backgrounds.map((background) => background.map7800.width * background.map7800.height));
      ram = v('_bgram');
      if (/RAM/.test(this.options.romSize)) {
        this.devVars.delete(ram);
        dims.push(`dim ${ram} = $4000`);
      } else {
        this.devVars.get(ram).bytes = bytes;
      }
    }
    const asm = (lines) => ['asm', ...lines, 'end'];
    // (Adds a 16-bit value's low byte to the pointer in temp6/temp7 or temp8/temp9.)
    const addTo = (lo, hi, what, label) => ['clc', `lda ${lo}`, `adc ${what}`, `sta ${lo}`, `bcc ${label}`, `inc ${hi}`, `@${label}`];
    const subroutines = [];
    // Choosing a background (_bgnew its id): its size and cells (copied into RAM when the blocks change tiles), the view at the top
    // left. An id that is no background's shows none.
    subroutines.push('@_bgselect', ...asm([
      `ldx ${nw}`, `cpx #${maxId + 1}`, 'bcc _bgselect1', 'ldx #0', '@_bgselect1', 'lda _bgwid,x', 'bne _bgselect2', 'ldx #0',
      '@_bgselect2', `stx ${cur}`, 'lda _bgwid,x', `sta ${w}`, 'lda _bghgt,x', `sta ${h}`, 'lda _bgptrlo,x', `sta ${bl}`,
      'lda _bgptrhi,x', `sta ${bh}`, 'lda #0', `sta ${sxl}`, `sta ${sxh}`, `sta ${sy}`, ...setBit('dirty'),
      ...(ram ? [
        `lda ${cur}`, 'beq _bgselectdone', `lda ${bl}`, 'sta temp6', `lda ${bh}`, 'sta temp7', `lda #<${ram}`, 'sta temp8', `sta ${bl}`,
        `lda #>${ram}`, 'sta temp9', `sta ${bh}`, `ldx ${h}`, '@_bgcopyrow', 'ldy #0', '@_bgcopycell', 'lda (temp6),y', 'sta (temp8),y',
        'iny', `cpy ${w}`, 'bne _bgcopycell', ...addTo('temp6', 'temp7', w, '_bgcopy1'), ...addTo('temp8', 'temp9', w, '_bgcopy2'), 'dex',
        'bne _bgcopyrow', '@_bgselectdone'] : []),
    ]), 'return');
    // The cell at _bgcc, _bgcr (see cellLines).
    if (this.bg.cell) {
      subroutines.push(...asm([
        '@_bgcell', `lda ${cur}`, 'beq _bgcellout', `lda ${v('_bgcc')}`, `cmp ${w}`, 'bcs _bgcellout', `lda ${v('_bgcr')}`, `cmp ${h}`,
        'bcs _bgcellout', `lda ${bl}`, 'sta temp8', `lda ${bh}`, 'sta temp9', `ldx ${v('_bgcr')}`, 'beq _bgcellcol', '@_bgcellrow',
        ...addTo('temp8', 'temp9', w, '_bgcell1'), 'dex', 'bne _bgcellrow', '@_bgcellcol', ...addTo('temp8', 'temp9', v('_bgcc'), '_bgcell2'),
        'lda #1', 'rts', '@_bgcellout', 'lda #0', 'rts',
      ]));
    }
    // Playfield offset (see background_offset): the area _bgox, _bgoy, _bgow wide and _bgoh tall (cut to the map), _bgod how it moves.
    // _bgrotrow turns the row at temp8/temp9 (_bgow cells) a cell left (temp4 0) or right (1); _bgrotcol the column from temp8/temp9
    // (_bgoh cells) up (0) or down (1). (temp5 counts the rows or columns, temp3 holds the cell that goes round, temp1 and temp2 and temp6
    // and temp7 point at cells.)
    if (this.bg.offset) {
      const [ox, oy, ow, oh, od] = ['_bgox', '_bgoy', '_bgow', '_bgoh', '_bgod'].map(v);
      // (The direction of row or column temp5: bit 1, the other way for an odd one when it alternates.)
      const directionOf = (label) => [`lda ${od}`, 'lsr', 'and #1', 'sta temp4', `lda ${od}`, 'and #4', `beq ${label}`, 'lda temp5', 'and #1',
        'eor temp4', 'sta temp4', `@${label}`];
      subroutines.push(...asm([
        '@_bgoff', `lda ${ox}`, `sta ${v('_bgcc')}`, `lda ${oy}`, `sta ${v('_bgcr')}`, 'jsr _bgcell', 'bne _bgoff1', 'rts',
        '@_bgoff1', `lda ${w}`, 'sec', `sbc ${ox}`, `cmp ${ow}`, 'bcs _bgoff2', `sta ${ow}`, '@_bgoff2', `lda ${h}`, 'sec', `sbc ${oy}`,
        `cmp ${oh}`, 'bcs _bgoff3', `sta ${oh}`, '@_bgoff3', `lda ${ow}`, 'beq _bgoff0', `lda ${oh}`, 'bne _bgoff4', '@_bgoff0', 'rts', '@_bgoff4',
        'lda #0', 'sta temp5',
        `lda ${od}`, 'and #1', 'bne _bgoffcol',
        '@_bgoffrow', ...directionOf('_bgoffrow1'), 'jsr _bgrotrow', ...addTo('temp8', 'temp9', w, '_bgoffrow2'), 'inc temp5', 'lda temp5',
        `cmp ${oh}`, 'bne _bgoffrow',
        // (Carry: the column of the rows' ends goes round too, the last column up for left, the first down for right.)
        `lda ${od}`, 'and #8', 'beq _bgoff8', 'jsr _bgcell', `lda ${od}`, 'lsr', 'and #1', 'sta temp4', 'bne _bgoffcarry', `ldx ${ow}`, 'dex',
        'txa', 'clc', 'adc temp8', 'sta temp8', 'bcc _bgoffcarry', 'inc temp9', '@_bgoffcarry', 'jsr _bgrotcol', 'jmp _bgoff8',
        '@_bgoffcol', ...directionOf('_bgoffcol1'), 'jsr _bgrotcol', 'inc temp8', 'bne _bgoffcol2', 'inc temp9', '@_bgoffcol2', 'inc temp5',
        'lda temp5', `cmp ${ow}`, 'bne _bgoffcol',
        '@_bgoff8', ...setBit('dirty'), 'rts',
        '@_bgrotrow', `ldx ${ow}`, 'dex', 'bne _bgrotrow1', 'rts', '@_bgrotrow1', 'stx temp2', 'lda temp4', 'bne _bgrotrow3', 'ldy #0',
        'lda (temp8),y', 'sta temp3', '@_bgrotrow2', 'iny', 'lda (temp8),y', 'dey', 'sta (temp8),y', 'iny', 'cpy temp2', 'bne _bgrotrow2',
        'lda temp3', 'sta (temp8),y', 'rts',
        '@_bgrotrow3', 'ldy temp2', 'lda (temp8),y', 'sta temp3', '@_bgrotrow4', 'dey', 'lda (temp8),y', 'iny', 'sta (temp8),y', 'dey',
        'bne _bgrotrow4', 'lda temp3', 'sta (temp8),y', 'rts',
        '@_bgrotcol', `ldx ${oh}`, 'dex', 'bne _bgrotcol1', 'rts', '@_bgrotcol1', 'lda temp8', 'sta temp6', 'lda temp9', 'sta temp7', 'ldy #0',
        'lda temp4', 'bne _bgrotcol3', 'lda (temp6),y', 'sta temp3',
        '@_bgrotcol2', 'lda temp6', 'clc', `adc ${w}`, 'sta temp1', 'lda temp7', 'adc #0', 'sta temp2', 'lda (temp1),y', 'sta (temp6),y',
        'lda temp1', 'sta temp6', 'lda temp2', 'sta temp7', 'dex', 'bne _bgrotcol2', 'lda temp3', 'sta (temp6),y', 'rts',
        // (Down: from the bottom cell up.)
        '@_bgrotcol3', 'stx temp1', '@_bgrotcol4', ...addTo('temp6', 'temp7', w, '_bgrotcol5'), 'dec temp1', 'bne _bgrotcol4',
        'lda (temp6),y', 'sta temp3',
        '@_bgrotcol6', 'lda temp6', 'sec', `sbc ${w}`, 'sta temp1', 'lda temp7', 'sbc #0', 'sta temp2', 'lda (temp1),y', 'sta (temp6),y',
        'lda temp1', 'sta temp6', 'lda temp2', 'sta temp7', 'dex', 'bne _bgrotcol6', 'lda temp3', 'sta (temp6),y', 'rts',
      ]));
    }
    // The solid tiles under a box (see b7800/solid.js): _sbx, _sby, _sbw and _sbh the box on the screen, _sbdir the order the cells
    // are looked at in (bit 0 the rows from the bottom up, bit 1 the columns from the right). A is 1 when a cell of a solid tile is in
    // it (the first in that order: _sbrow its row on the screen, _sbcol its column of the map), else 0. Only the rows the screen shows
    // count. (temp1 and temp2 the first and last row, temp3 to temp4 the x in the map, temp5 and temp6 the first and last column,
    // temp7 the row looked at, temp8 and temp9 its cells.)
    if (this.bg.solid) {
      const [sbx, sby, sbw, sbh, sbdir, sbrow, sbcol] = ['_sbx', '_sby', '_sbw', '_sbh', '_sbdir', '_sbrow', '_sbcol'].map(v);
      const byZone = Array(Math.log2(this.options.zoneHeight)).fill('lsr');
      const byTile = (hi) => times(shift, [`lsr ${hi}`, 'ror']);
      subroutines.push(...asm([
        // (The early ways out go back to _bgsnone0, near enough for a branch.)
        '@_bgsnone0', 'lda #0', 'rts',
        '@_bgsolid', `lda ${cur}`, 'beq _bgsnone0', `lda ${sbw}`, 'beq _bgsnone0', `lda ${sbh}`, 'beq _bgsnone0',
        `lda ${sby}`, ...byZone, `cmp #${rows}`, 'bcs _bgsnone0', 'sta temp1',
        `lda ${sbh}`, 'sec', 'sbc #1', 'clc', `adc ${sby}`, 'bcc _bgs1', 'lda #255', '@_bgs1', ...byZone, `cmp #${rows}`, 'bcc _bgs2',
        `lda #${rows - 1}`, '@_bgs2', 'sta temp2',
        // (The rows of the map: the last one at most its height less 1.)
        'lda temp1', 'clc', `adc ${sy}`, `cmp ${h}`, 'bcs _bgsnone0', 'lda temp2', 'clc', `adc ${sy}`, `cmp ${h}`, 'bcc _bgs3', `lda ${h}`,
        'clc', `sbc ${sy}`, 'sta temp2', '@_bgs3',
        // (The columns: the box's x and the view's, in tiles.)
        `lda ${sbx}`, 'clc', `adc ${sxl}`, 'sta temp3', `lda ${sxh}`, 'adc #0', 'sta temp4', 'sta temp5', 'lda temp3', ...byTile('temp5'),
        `cmp ${w}`, 'bcs _bgsnone0', 'sta temp5', `lda ${sbw}`, 'sec', 'sbc #1', 'clc', 'adc temp3', 'sta temp3', 'lda temp4', 'adc #0',
        'sta temp4', 'lda temp3', ...byTile('temp4'), `cmp ${w}`, 'bcc _bgs4', `lda ${w}`, 'sec', 'sbc #1', '@_bgs4', 'sta temp6',
        `lda ${sbdir}`, 'lsr', 'lda temp1', 'bcc _bgs5', 'lda temp2', '@_bgs5', 'sta temp7',
        // A row: its cells at _bgbl/_bgbh + (row + top row) * width.
        '@_bgsrow', 'lda temp7', 'clc', `adc ${sy}`, 'sta temp8', 'lda #0', 'ldx #8', 'lsr temp8', '@_bgsmul', 'bcc _bgsmul1', 'clc',
        `adc ${w}`, '@_bgsmul1', 'ror', 'ror temp8', 'dex', 'bne _bgsmul', 'sta temp9', 'lda temp8', 'clc', `adc ${bl}`, 'sta temp8',
        'lda temp9', `adc ${bh}`, 'sta temp9',
        `lda ${sbdir}`, 'and #2', 'bne _bgsright', 'ldy temp5',
        '@_bgsleft1', 'lda (temp8),y', ...charToTile(), 'tax', 'lda _tilesolid,x', 'bne _bgshit', 'cpy temp6', 'iny', 'bcc _bgsleft1', 'jmp _bgsnext',
        '@_bgsright', 'ldy temp6',
        '@_bgsright1', 'lda (temp8),y', ...charToTile(), 'tax', 'lda _tilesolid,x', 'bne _bgshit', 'cpy temp5', 'beq _bgsnext', 'dey',
        'jmp _bgsright1',
        '@_bgsnext', `lda ${sbdir}`, 'lsr', 'bcs _bgsup', 'lda temp7', 'cmp temp2', 'beq _bgsnone', 'inc temp7', 'jmp _bgsrow',
        '@_bgsup', 'lda temp7', 'cmp temp1', 'beq _bgsnone', 'dec temp7', 'jmp _bgsrow',
        '@_bgshit', 'lda temp7', `sta ${sbrow}`, `sty ${sbcol}`, 'lda #1', 'rts',
        '@_bgsnone', 'lda #0', 'rts',
      ]));
    }
    // Every cell of the map shown made empty (in RAM).
    if (ram) {
      subroutines.push('@_bgclear', ...asm([
        `lda ${cur}`, 'beq _bgcleardone', `lda ${bl}`, 'sta temp8', `lda ${bh}`, 'sta temp9', `ldx ${h}`, '@_bgclearrow', 'ldy #0', 'lda #0',
        '@_bgclearcell', 'sta (temp8),y', 'iny', `cpy ${w}`, 'bne _bgclearcell', ...addTo('temp8', 'temp9', w, '_bgclear1'), 'dex',
        'bne _bgclearrow', ...setBit('dirty'), '@_bgcleardone',
      ]), 'return');
    }
    // (The last top row: the map's height less the rows shown, in A.)
    const maxSy = (label) => [`lda ${h}`, 'sec', `sbc #${rows}`, `bcs ${label}`, 'lda #0', `@${label}`];
    // Scrolling a row down or up, a pixel right or left (see background_scroll).
    if (this.bg.scroll) {
      subroutines.push('@_bgdown', ...asm([
        ...maxSy('_bgdown1'), `cmp ${sy}`, 'beq _bgdowndone', 'bcc _bgdowndone', `inc ${sy}`, ...setBit('dirty'), ...maxSy('_bgdown2'),
        `cmp ${sy}`, 'bne _bgdowndone', ...setBit('edge_bottom'), '@_bgdowndone',
      ]), 'return');
      subroutines.push('@_bgup', ...asm([
        `lda ${sy}`, 'beq _bgupdone', `dec ${sy}`, ...setBit('dirty'), `lda ${sy}`, 'bne _bgupdone', ...setBit('edge_top'), '@_bgupdone',
      ]), 'return');
      // (The farthest x, (width - tiles across) * a tile's clocks, in _bgt (low) and _bgd (high).)
      const maxX = [`lda ${w}`, 'sec', `sbc #${across}`, 'bcs _bgmaxx1', 'lda #0', '@_bgmaxx1', `sta ${t}`, 'lda #0',
        `sta ${d}`, ...times(shift, [`asl ${t}`, `rol ${d}`])];
      subroutines.push('@_bgright', ...asm([
        ...maxX, `lda ${sxl}`, `cmp ${t}`, `lda ${sxh}`, `sbc ${d}`, 'bcs _bgrightdone', `inc ${sxl}`, 'bne _bgright1', `inc ${sxh}`,
        '@_bgright1', `lda ${sxl}`, `and ${fineMask}`, 'bne _bgright2', ...setBit('dirty'), '@_bgright2', `lda ${sxl}`, `cmp ${t}`,
        'bne _bgrightdone', `lda ${sxh}`, `cmp ${d}`, 'bne _bgrightdone', ...setBit('edge_right'), '@_bgrightdone',
      ]), 'return');
      subroutines.push('@_bgleft', ...asm([
        `lda ${sxl}`, `ora ${sxh}`, 'beq _bgleftdone', `lda ${sxl}`, `and ${fineMask}`, 'bne _bgleft1', ...setBit('dirty'), '@_bgleft1',
        `lda ${sxl}`, 'bne _bgleft2', `dec ${sxh}`, '@_bgleft2', `dec ${sxl}`, `lda ${sxl}`, `ora ${sxh}`, 'bne _bgleftdone',
        ...setBit('edge_left'), '@_bgleftdone',
      ]), 'return');
    }
    if (this.bg.setRow) {
      subroutines.push('@_bgsetrow', ...asm([
        ...maxSy('_bgsetrow1'), `cmp ${nw}`, 'bcc _bgsetrow2', `lda ${nw}`, '@_bgsetrow2', `sta ${sy}`, ...setBit('dirty'),
      ]), 'return');
    }
    // The Draw blocks' engine, Playfield area is clear and the transition (b7800/pf-draw.js).
    const drawn = this.pfDrawProgram();
    subroutines.push(...drawn.subroutines);
    // The start of a frame (see frameLines): the background drawn again when it changed, else the saved one back (its x moved when the
    // view moved within a tile).
    subroutines.push('@_bgframe',
        `if ${cur} = 0 then clearscreen : return`,
        `if ${dirtyBit} then goto _bgframefull`,
        'restorescreen',
        ...asm([
          `lda ${sxl}`, `and ${fineMask}`, `sta ${t}`, `lda ${pfine}`, 'sec', `sbc ${t}`, 'beq _bgpatchdone', `sta ${d}`, `lda ${t}`, `sta ${pfine}`,
          '@_bgpatchwait', 'lda visibleover', 'bne _bgpatchwait', `ldx #${rows - 1}`, '@_bgpatchzone', 'lda DLPOINTL,x', 'sta temp6',
          'lda DLPOINTH,x', 'sta temp7', 'ldy #4', '@_bgpatchobj', 'tya', 'sec', 'sbc #4', 'cmp dlendsave,x', 'bcs _bgpatchnext',
          'lda (temp6),y', 'clc', `adc ${d}`, 'sta (temp6),y', 'tya', 'clc', 'adc #5', 'tay', 'jmp _bgpatchobj', '@_bgpatchnext', 'dex',
          'bpl _bgpatchzone', '@_bgpatchdone',
        ]),
        'return',
        '@_bgframefull',
        `${dirtyBit} = 0`,
        'clearscreen',
        ...asm([
          'lda #0', `sta ${bo}`,
          // (The first cell drawn: _bgbl/_bgbh + top row * width + first column.)
          `lda ${bl}`, 'sta temp6', `lda ${bh}`, 'sta temp7', `ldx ${sy}`, 'beq _bgplotnoy', '@_bgplotyrow',
          ...addTo('temp6', 'temp7', w, '_bgplot1'), 'dex', 'bne _bgplotyrow', '@_bgplotnoy',
          `lda ${sxh}`, `sta ${t}`, `lda ${sxl}`, ...times(shift, [`lsr ${t}`, 'ror']), `sta ${tx}`,
          ...addTo('temp6', 'temp7', tx, '_bgplot2'), `lda ${sxl}`, `and ${fineMask}`, `sta ${pfine}`,
          `lda ${w}`, 'sec', `sbc ${tx}`, `cmp #${tilesDrawn}`, 'bcc _bgplot3', `lda #${tilesDrawn}`, '@_bgplot3', `sta ${n}`,
          `lda ${h}`, 'sec', `sbc ${sy}`, `cmp #${rows}`, 'bcc _bgplot4', `lda #${rows}`, '@_bgplot4', `sta ${nrows}`, 'lda #0', `sta ${r}`,
          '@_bgplotrow', `lda ${r}`, `cmp ${nrows}`, 'bcc _bgplotgo', 'jmp _bgplotdone', '@_bgplotgo',
          // (While a background comes in, the row's cells are found for each row: b7800/pf-draw.js.)
          ...(this.bg.transition ? [`lda ${v('_bgtr')}`, 'beq _bgplottr', 'jsr _bgtrrowp', '@_bgplottr'] : []),
          ...(onePalette ? [
            // (One palette for every tile: the row is one run, its empty cells drawn empty.)
            'lda #0', `sta ${rs}`, `ldy ${n}`, 'dey', `sty ${rl}`, `lda #${data.palettes.length ? data.palettes[0] << 5 : 0}`, `sta ${rp}`,
            'jsr _bgemit',
          ] : [
            // The runs of the row: a run is the cells from its first that is not empty, of one palette (the empty cells after it are in it);
            // a cell of another palette ends it. (_tilepalc: the palette by character, see the tables.)
            'ldy #0', '@_bgplotskip', `cpy ${n}`, 'bcs _bgplotrowend', 'lda (temp6),y', 'bne _bgplotfirst', 'iny', 'jmp _bgplotskip',
            '@_bgplotfirst', 'tax', 'lda _tilepalc,x', `sta ${rp}`, `sty ${rs}`, `sty ${rl}`,
            '@_bgplotnext', 'iny', `cpy ${n}`, 'bcs _bgplotlast', 'lda (temp6),y', 'beq _bgplotnext', 'tax', 'lda _tilepalc,x', `cmp ${rp}`,
            'bne _bgplotbreak', `sty ${rl}`, 'jmp _bgplotnext',
            '@_bgplotbreak', 'pha', `sty ${i}`, 'jsr _bgemit', 'pla', `ldy ${i}`, `sta ${rp}`, `sty ${rs}`, `sty ${rl}`, 'jmp _bgplotnext',
            '@_bgplotlast', 'jsr _bgemit',
          ]),
          '@_bgplotrowend', ...addTo('temp6', 'temp7', w, '_bgplot6'), `inc ${r}`, 'jmp _bgplotrow',
          // A run: the cells from _bgrs to _bgrl in palette _bgrp (shifted), at x _bgrs * a tile's clocks - the pixels into the first
          // tile. (A run of more than 32: an object of its first 32, then the rest.)
          ...(tilesDrawn > MAX_OBJECT_CHARS ? [
            '@_bgemit', `lda ${rl}`, 'sec', `sbc ${rs}`, `cmp #${MAX_OBJECT_CHARS}`, 'bcc _bgemit1', `lda ${rl}`, 'pha', `lda ${rs}`, 'clc',
            `adc #${MAX_OBJECT_CHARS - 1}`, `sta ${rl}`, 'jsr _bgemit1', 'pla', `sta ${rl}`, `lda ${rs}`, 'clc', `adc #${MAX_OBJECT_CHARS}`,
            `sta ${rs}`, 'jmp _bgemit',
            '@_bgemit1',
          ] : ['@_bgemit']),
          `ldx ${bo}`, 'clc', 'lda temp6', `adc ${rs}`, `sta ${runList},x`, 'lda temp7', 'adc #0', `sta ${runList}+1,x`, `lda ${rl}`, 'sec',
          `sbc ${rs}`, 'eor #$1F', 'and #$1F', `ora ${rp}`, `sta ${runList}+2,x`, `lda ${rs}`, ...times(shift, ['asl']), 'sec', `sbc ${pfine}`,
          `sta ${runList}+3,x`, `lda ${r}`, `sta ${runList}+4,x`, 'txa', 'clc', 'adc #5', `sta ${bo}`, `cmp #${RUN_LIST_RUNS * 5}`,
          'bcs _bgflush', 'rts',
          '@_bgplotdone', 'jsr _bgflush', 'jmp _bgplotend',
          // The runs in the list plotted (in the time between frames: plotcharloop waits for it), the list made empty.
          '@_bgflush', `ldx ${bo}`, 'lda #0', `sta ${runList},x`, `sta ${runList}+1,x`, `sta ${bo}`, `lda #<${runList}`, 'sta temp8',
          `lda #>${runList}`, 'sta temp9', 'jmp plotcharloop',
          '@_bgplotend',
        ]),
        'savescreen',
        'return');
    // The tables, in assembly: the maps (a byte a cell), and by background id their place, width and height; by tile its palette (shifted
    // to the display list's bits) and whether it is solid.
    const lo = [0];
    const hi = [0];
    const wid = [0];
    const hgt = [0];
    const maps = [];
    for (let id = 1; id <= maxId; id++) {
      const background = byId.get(id);
      const label = `_bgmap${id}`;
      lo.push(background ? `<${label}` : 0);
      hi.push(background ? `>${label}` : 0);
      wid.push(background ? background.map7800.width : 0);
      hgt.push(background ? background.map7800.height : 0);
      if (background) maps.push(`@${label}`, ...background.map7800.cells.map((row) => `.byte ${row.map((cell) => data.charOf(cell)).join(',')}`));
    }
    const byteRows = (label, values) => {
      const out = [`@${label}`];
      for (let k = 0; k < values.length; k += 16) out.push(`.byte ${values.slice(k, k + 16).join(',')}`);
      return out;
    };
    const asmTables = asm([
      ...byteRows('_bgptrlo', lo), ...byteRows('_bgptrhi', hi), ...byteRows('_bgwid', wid), ...byteRows('_bghgt', hgt),
      // (By character, a tile's at 2 times its number: the run loop of _bgframefull reads it so.)
      ...(onePalette ? [] : byteRows('_tilepalc', [0, 0, ...data.palettes.flatMap((palette) => [palette << 5, 0])])),
      ...byteRows('_tilesolid', [0, ...data.tiles.map((tile) => (tile.solid ? 1 : 0))]),
      ...maps,
      ...drawn.tables,
      // (The tiles start a graphics block: a tile's character is its place in it.)
      `if <${graphics.name} != 0`, 'echo "The tiles do not start a graphics block"', 'err', 'endif',
    ]).join('\n');
    return {subroutines: subroutines.join('\n'), asmTables, dims};
  };
};
