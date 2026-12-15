'use strict';

// The backgrounds of an Atari 7800 project (Options tab: Console): a tile set and maps painted with its tiles. They are kept in the
// backgrounds storage beside the 2600 playfields, which a 7800 project does not use:
//   tiles7800: [{id, pixels (rows of numbers, 0 see-through, as a sprite frame's), palette7800, solid}], id 1 and up;
//   tileFormat7800: the graphics format of every tile (one of the two the display mode shows, see utils/sprite-7800.js);
//   each background's map7800: {width, height, cells: rows of tile ids, 0 for no tile}.
// A tile is two bytes wide (7800basic's doublewide characters, the Options tab's Double-wide tiles): 8 color clocks (20 across the
// screen) in 160A, 320A and 320D, 4 (40 across) in 160B, 320B and 320C, whose bytes hold fewer pixels; one byte wide, half as wide, with
// Double-wide tiles off (options.charBytes 1, see hooks/rom-7800.js). It is a zone tall. The blocks test the solid tiles where the 2600
// tests the lit playfield pixels.
import {FORMATS_7800, formatsOfScreen} from './sprite-7800';

export const TILE_BYTES_7800 = 2;
export const MAX_MAP_WIDTH_7800 = 128;
export const MAX_MAP_HEIGHT_7800 = 64;
// The tiles a set can have: a graphics block line is 256 bytes, the first two the empty tile's (and room is kept for the score digits
// and a font, which have to be in the same block).
export const MAX_TILES_7800 = 100;

// The format of the tiles on a screen (display mode): the one picked, when the screen shows it, else the screen's.
export const tileFormatOf = (backgrounds, screen) => {
  const wanted = backgrounds && backgrounds.tileFormat7800;
  return formatsOfScreen(screen).includes(wanted) ? wanted : (FORMATS_7800[screen] ? screen : '160A');
};

// A tile's width in its format's pixels, and in color clocks (the screen is 160 across, a sprite's x counts them); the tiles across
// the screen. (bytes: a character's, 2 with doublewide on.)
export const tileWidthOf = (format, bytes = TILE_BYTES_7800) => bytes * (FORMATS_7800[format] || FORMATS_7800['160A']).perByte;
export const tileClocksOf = (format, bytes = TILE_BYTES_7800) =>
  tileWidthOf(format, bytes) / (/^320/.test((FORMATS_7800[format] || FORMATS_7800['160A']).screen) ? 2 : 1);
export const screenTilesAcrossOf = (format, bytes = TILE_BYTES_7800) => 160 / tileClocksOf(format, bytes);

// The tile rows a screen shows (the zones), and those a map has at first: one fewer with the score line at the bottom.
export const screenTileRows = (options) => Math.floor(options.screenHeight / options.zoneHeight);
export const mapRowsOf = (options, scoreShown) => screenTileRows(options) - (scoreShown ? 1 : 0);

// A tile's pixels of the right size: rows of the tile's width, as many as a zone has (cut or filled with see-through pixels).
export const fitTilePixels = (pixels, width, height) => Array.from({length: height}, (_, y) =>
  Array.from({length: width}, (__, x) => Math.max(0, Math.round(Number(((pixels || [])[y] || [])[x])) || 0)));

// A tile's pixels when its tiles are made narrower or wider (Double-wide tiles turned off or on): the right part a narrower tile loses
// is kept (pixelsWide), and comes back when the tile is wide again, beside the pixels drawn while it was narrow. Changes the tile.
const keptWidePixels = (tile, width) => {
  const pixels = Array.isArray(tile.pixels) ? tile.pixels : [];
  const across = Math.max(0, ...pixels.map((row) => (Array.isArray(row) ? row.length : 0)));
  if (across > width) {
    tile.pixelsWide = pixels.map((row) => row.slice());
    return pixels;
  }
  if (across < width && Array.isArray(tile.pixelsWide)) {
    const wide = tile.pixelsWide;
    delete tile.pixelsWide;
    return wide.map((row, y) => row.map((pixel, x) => (x < across ? ((pixels[y] || [])[x] ?? pixel) : pixel)));
  }
  return pixels;
};

// The starting tile: a solid block of color 1 (320B's color 2: its color 1 alone does not show).
export const solidBlockTile = (id, format, zoneHeight, bytes = TILE_BYTES_7800) => ({
  id,
  pixels: fitTilePixels([], tileWidthOf(format, bytes), zoneHeight).map((row) => row.map(() => (format === '320B' ? 2 : 1))),
  palette7800: 0,
  solid: true,
});

// The tile a project starts with: in 160A white (palette 7's color 3), as the 2600's starting playfield is; in the other formats the
// solid block above.
const startingTile = (id, format, zoneHeight, bytes) => (format === '160A' ? {
  ...solidBlockTile(id, format, zoneHeight, bytes),
  pixels: fitTilePixels([], tileWidthOf(format, bytes), zoneHeight).map((row) => row.map(() => 3)),
  palette7800: 7,
} : solidBlockTile(id, format, zoneHeight, bytes));

// An empty map, or one with a border of the tile (the starting map: like the 2600's starting playfield, walls on the left, right and top
// and a floor one row deep).
export const emptyMap = (width, height, borderTile = 0) => ({
  width,
  height,
  cells: Array.from({length: height}, (_, y) => Array.from({length: width}, (__, x) =>
    (borderTile && (y === 0 || y === height - 1 || x === 0 || x === width - 1) ? borderTile : 0))),
});

// A map of another size: the cells kept from the top left, new ones empty.
export const resizeMap = (map, width, height) => ({
  width,
  height,
  cells: Array.from({length: height}, (_, y) => Array.from({length: width}, (__, x) => ((map.cells || [])[y] || [])[x] || 0)),
});

const clampInt = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

// A map read from storage made whole (its size within the limits, every cell a tile id that is there, else 0).
// (width: the screen's tiles across, the least a map has.)
export const normalizeMap = (map, tileIds, width, height) => {
  const w = clampInt(map && map.width, width, MAX_MAP_WIDTH_7800, width);
  const h = clampInt(map && map.height, 1, MAX_MAP_HEIGHT_7800, height);
  const ids = new Set(tileIds);
  const sized = resizeMap(map || {cells: []}, w, h);
  sized.cells = sized.cells.map((row) => row.map((id) => (ids.has(id) ? id : 0)));
  return sized;
};

/**
 * The 7800 parts of the backgrounds storage, made whole: the tile set (a solid block to start with), its format, and a map for every
 * background (the starting map has a border of the first tile). Changes the object given.
 * @param {!Object} data The backgrounds storage's value ({backgrounds: [...]}).
 * @param {{zoneHeight: number, screenHeight: number, displayMode: string}} options The project's 7800 options (hooks/rom-7800.js).
 * @param {boolean} scoreShown Whether the score line takes the screen's last zone.
 * @return {!Object} The same object.
 */
export const ensureTiles7800 = (data, options, scoreShown) => {
  const format = tileFormatOf(data, options.displayMode);
  const bytes = options.charBytes || TILE_BYTES_7800;
  const width = tileWidthOf(format, bytes);
  if (!Array.isArray(data.tiles7800) || !data.tiles7800.length) {
    data.tiles7800 = [startingTile(1, format, options.zoneHeight, bytes)];
  }
  data.tiles7800.forEach((tile, i) => {
    if (!(tile.id > 0)) tile.id = Math.max(0, ...data.tiles7800.map((other) => other.id || 0)) + 1;
    tile.pixels = keptWidePixels(tile, width);
    tile.pixels = fitTilePixels(tile.pixels, width, options.zoneHeight);
    tile.palette7800 = clampInt(tile.palette7800, 0, 7, 0);
    tile.solid = tile.solid !== false;
  });
  const ids = data.tiles7800.map((tile) => tile.id);
  const rows = mapRowsOf(options, scoreShown);
  const across = screenTilesAcrossOf(format, bytes);
  (data.backgrounds || []).forEach((background) => {
    background.map7800 = background.map7800 ?
      normalizeMap(background.map7800, ids, across, rows) :
      emptyMap(across, rows, ids[0]);
  });
  return data;
};

// Whether the score line is shown (the Options tab's Show score, on unless turned off): it takes the screen's last zone.
export const scoreShown7800 = (config) => ((config && config.showScore) ?? true) !== false;
