'use strict';

// Import of a Tiled map (.tmx) into an Atari 7800 project's Playfield tab (components/Background7800Editor.vue): the map's tile layer becomes a
// background's map7800, and the tiles it uses are made from its tilesets' pictures and added to the tile set (utils/tiles-7800.js).
// 7800basic's incmapfile reads the same files: one layer of tile numbers, each tileset a picture of characters side by side (the PNG an
// incgraphic reads, a PNG pixel a pixel of the format). Read here as well: CSV and base64 layers (plain, zlib or gzip), tilesets in .tsx
// files, tilesets of separate images, flipped tiles (a flipped copy of the tile).
// Answered 2026-12-15: the map and its tiles; a tile in the palette that fits its colors best, each pixel the nearest color of that palette
// (the palettes stay as they are); a tile of another size is cut or filled with see-through pixels, with a note.
// A pixel is see-through when its alpha is under half, or in an indexed PNG when it has the PNG's color 0 (incgraphic's see-through index).
// A tile with the custom property "solid" (true) is a Solid tile. A tile with no pixel showing is the empty tile (0), unless it is solid.

import {FORMATS_7800, palettesUsableOf, shownColor} from './sprite-7800';
import {NTSC_7800_COLORS} from './palette-7800';
import {MAX_MAP_HEIGHT_7800, MAX_MAP_WIDTH_7800, MAX_TILES_7800, resizeMap} from './tiles-7800';

const FLIP_H = 0x80000000;
const FLIP_V = 0x40000000;
const FLIP_D = 0x20000000;
const ROTATE_HEX = 0x10000000;
const GID_MASK = 0x0FFFFFFF;

// A file's name without its folders, in lower case: the files are matched by name (a browser gives no folders).
const baseName = (path) => String(path || '').split(/[\\/]/).pop().toLowerCase();

const intAttr = (element, name, fallback = 0) => {
  const value = parseInt(element.getAttribute(name), 10);
  return Number.isFinite(value) ? value : fallback;
};

const parseXml = (text, what) => {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error(`${what} is not an XML file Tiled saved`);
  return doc;
};

// A tileset element (in the .tmx or a .tsx): its tile size, the picture of all its tiles or each tile's, and its tiles' properties.
const readTileset = (element, firstgid) => {
  const imageElement = Array.from(element.children).find((child) => child.tagName === 'image');
  const tiles = new Map();
  Array.from(element.getElementsByTagName('tile')).forEach((tileElement) => {
    const id = intAttr(tileElement, 'id', -1);
    if (id < 0) return;
    const image = Array.from(tileElement.children).find((child) => child.tagName === 'image');
    const solid = Array.from(tileElement.getElementsByTagName('property')).some((property) =>
      String(property.getAttribute('name')).toLowerCase() === 'solid' && !/^(false|0|)$/i.test(String(property.getAttribute('value') ?? 'true')));
    tiles.set(id, {
      image: image ? {source: image.getAttribute('source'), width: intAttr(image, 'width'), height: intAttr(image, 'height')} : null,
      rect: tileElement.hasAttribute('width') ?
        {x: intAttr(tileElement, 'x'), y: intAttr(tileElement, 'y'), width: intAttr(tileElement, 'width'), height: intAttr(tileElement, 'height')} : null,
      solid,
    });
  });
  return {
    firstgid,
    name: element.getAttribute('name') || '',
    tileWidth: intAttr(element, 'tilewidth'),
    tileHeight: intAttr(element, 'tileheight'),
    spacing: intAttr(element, 'spacing'),
    margin: intAttr(element, 'margin'),
    columns: intAttr(element, 'columns'),
    tileCount: intAttr(element, 'tilecount'),
    image: imageElement ? {source: imageElement.getAttribute('source')} : null,
    tiles,
  };
};

const inflate = async (bytes, compression) => {
  if (typeof DecompressionStream === 'undefined') throw new Error('this browser cannot read compressed map layers: save the map with CSV layers');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(compression === 'gzip' ? 'gzip' : 'deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

// A layer's tile numbers, row after row (the flip bits kept).
const readLayerData = async (layer, width, height) => {
  const data = Array.from(layer.children).find((child) => child.tagName === 'data');
  if (!data) return new Array(width * height).fill(0);
  if (data.getElementsByTagName('chunk').length) throw new Error('the map is an infinite map: turn Infinite off in Tiled\'s Map Properties and save it again');
  const encoding = data.getAttribute('encoding');
  const compression = data.getAttribute('compression');
  let gids;
  if (!encoding) {
    gids = Array.from(data.getElementsByTagName('tile')).map((tile) => Number(tile.getAttribute('gid')) || 0);
  } else if (encoding === 'csv') {
    gids = data.textContent.split(',').map((text) => text.trim()).filter((text) => text !== '').map((text) => Number(text) || 0);
  } else if (encoding === 'base64') {
    const binary = atob(data.textContent.replace(/\s+/g, ''));
    let bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    if (compression === 'zlib' || compression === 'gzip') bytes = await inflate(bytes, compression);
    else if (compression) throw new Error(`its layer is compressed with ${compression}: save it with CSV, Base64 (uncompressed), zlib or gzip layers`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    gids = Array.from({length: Math.floor(bytes.byteLength / 4)}, (_, i) => view.getUint32(i * 4, true));
  } else {
    throw new Error(`its layer is in an encoding Tiled does not write (${encoding})`);
  }
  return Array.from({length: width * height}, (_, i) => gids[i] >>> 0 || 0);
};

// The pixels of an image file: RGBA, with the color of an indexed PNG's index 0 (else null).
const readImage = async (file) => {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let indexZero = null;
  // (A PNG: its chunks after the 8-byte signature; IHDR's color type 3 is indexed, PLTE's first entry its color 0.)
  if (bytes.length > 33 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 && bytes[25] === 3) {
    const view = new DataView(buffer);
    for (let at = 8; at + 8 <= bytes.length;) {
      const length = view.getUint32(at);
      const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
      if (type === 'PLTE' && length >= 3) {
        indexZero = [bytes[at + 8], bytes[at + 9], bytes[at + 10]];
        break;
      }
      if (type === 'IDAT' || type === 'IEND') break;
      at += 12 + length;
    }
  }
  const bitmap = await createImageBitmap(new Blob([buffer]), {colorSpaceConversion: 'none', premultiplyAlpha: 'none'});
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0);
  const {data} = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return {width: bitmap.width, height: bitmap.height, rgba: data, indexZero};
};

const hexRgb = (hex) => [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16));

// The colors a tile's pixels can have in each palette it can take (the first of a group of 4 for the formats that use 4): [{palette,
// colors: [{value, rgb}]}].
const paletteChoicesOf = (format, palettes) => {
  const {values, paletteStep} = FORMATS_7800[format] || FORMATS_7800['160A'];
  const starts = [...new Set(palettesUsableOf(format).map((palette) => palette - (palette % paletteStep)))];
  return starts.map((palette) => ({
    palette,
    colors: Array.from({length: values}, (_, i) => {
      const shown = shownColor(format, palette, [i + 1, values], 0);
      const byte = shown && shown.color ? palettes[shown.palette][shown.color - 1] : 0;
      return {value: i + 1, rgb: hexRgb(NTSC_7800_COLORS[byte & 255])};
    }),
  }));
};

const distance = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const nearest = (colors, rgb) => colors.reduce((best, color) => {
  const d = distance(color.rgb, rgb);
  return d < best.d ? {d, value: color.value} : best;
}, {d: Infinity, value: 0});

/**
 * Reads a Tiled map and the files it needs into tiles and a map of a 7800 project.
 * @param {!Array<!File>} files The .tmx, and the .tsx and image files it names (found by name).
 * @param {{format: string, tileWidth: number, tileHeight: number, palettes: !Array, tiles: !Array, minWidth: number}} project The tiles'
 *   format, a tile's size in the format's pixels, the project's palettes (utils/sprite-7800.js palettes7800Of), its tiles, the least
 *   width a map has (the tiles across the screen).
 * @return {!Promise<{name: string, map: !Object, newTiles: !Array, notes: !Array<string>}>} The map (map7800), the tiles to add (with ids
 *   after the project's), what was changed on the way. Throws an Error whose message says what is wrong.
 */
export const importTmx7800 = async (files, project) => {
  const tmxFile = files.find((file) => /\.tmx$/i.test(file.name));
  if (!tmxFile) throw new Error('select the map\'s .tmx file (with its tileset images and any .tsx files)');
  const byName = new Map(files.map((file) => [baseName(file.name), file]));
  const notes = [];
  const missing = new Set();
  const fileOf = (path) => {
    const file = byName.get(baseName(path));
    if (!file) missing.add(String(path).split(/[\\/]/).pop());
    return file;
  };

  const doc = parseXml(await tmxFile.text(), tmxFile.name);
  const mapElement = doc.documentElement;
  if (mapElement.tagName !== 'map') throw new Error(`${tmxFile.name} is not a Tiled map`);
  if (mapElement.getAttribute('infinite') === '1') throw new Error('the map is an infinite map: turn Infinite off in Tiled\'s Map Properties and save it again');
  const orientation = mapElement.getAttribute('orientation') || 'orthogonal';
  if (orientation !== 'orthogonal') notes.push(`The map is ${orientation}; its tiles are put in rows and columns as an orthogonal map's.`);
  const width = intAttr(mapElement, 'width');
  const height = intAttr(mapElement, 'height');
  if (width < 1 || height < 1) throw new Error('the map has no size');

  // The tilesets, in the order of their first numbers.
  const tilesets = [];
  for (const element of Array.from(mapElement.children).filter((child) => child.tagName === 'tileset')) {
    const firstgid = intAttr(element, 'firstgid', 1);
    const source = element.getAttribute('source');
    if (source) {
      const file = fileOf(source);
      if (!file) continue;
      const tsx = parseXml(await file.text(), file.name).documentElement;
      tilesets.push(readTileset(tsx, firstgid));
    } else {
      tilesets.push(readTileset(element, firstgid));
    }
  }
  tilesets.sort((a, b) => a.firstgid - b.firstgid);

  // The first tile layer (7800basic reads one).
  const layers = Array.from(mapElement.getElementsByTagName('layer'));
  if (!layers.length) throw new Error('the map has no tile layer');
  if (layers.length > 1) notes.push(`The map has ${layers.length} tile layers; only the first ("${layers[0].getAttribute('name') || ''}") is imported, as 7800basic reads one.`);
  const gids = await readLayerData(layers[0], width, height);

  // The pictures the used tiles are in (each file read once). (A number past a tileset's last tile is in none.)
  const tilesetOf = (gid) => {
    const tileset = tilesets.reduce((found, other) => (gid >= other.firstgid ? other : found), null);
    return tileset && (!tileset.tileCount || gid - tileset.firstgid < tileset.tileCount) ? tileset : null;
  };
  const used = [...new Set(gids.filter(Boolean))];
  const images = new Map();
  const imageFor = (source) => {
    const file = fileOf(source);
    if (!file) return null;
    const key = baseName(file.name);
    if (!images.has(key)) images.set(key, readImage(file).catch(() => Promise.reject(new Error(`${file.name} is not an image this browser can read`))));
    return images.get(key);
  };
  used.forEach((raw) => {
    const tileset = tilesetOf(raw & GID_MASK);
    if (!tileset) return;
    const tile = tileset.tiles.get((raw & GID_MASK) - tileset.firstgid);
    if (tile && tile.image) imageFor(tile.image.source);
    else if (tileset.image) imageFor(tileset.image.source);
  });
  if (missing.size) {
    throw new Error(`select these files too (with the .tmx, all at once): ${[...missing].join(', ')}`);
  }

  // Each used tile number (with its flips): the project tile it becomes.
  const {format, tileWidth, tileHeight, palettes} = project;
  const choices = paletteChoicesOf(format, palettes);
  const keyOf = (palette, pixels) => `${palette}:${pixels.map((row) => row.join(',')).join(';')}`;
  const known = new Map();
  project.tiles.forEach((tile) => {
    const key = keyOf(Number(tile.palette7800) || 0, tile.pixels || []);
    if (!known.has(key)) known.set(key, tile.id);
  });
  let nextId = Math.max(0, ...project.tiles.map((tile) => tile.id)) + 1;
  const newTiles = [];
  const sizesSeen = new Set();
  let diagonal = 0;
  let unknown = 0;
  const idOf = new Map();
  for (const raw of used) {
    const gid = raw & GID_MASK;
    const tileset = tilesetOf(gid);
    const local = tileset ? gid - tileset.firstgid : -1;
    const info = tileset ? tileset.tiles.get(local) : null;
    let image = null;
    let rect = null;
    if (tileset && info && info.image) {
      image = await imageFor(info.image.source);
      rect = info.rect || {x: 0, y: 0, width: image.width, height: image.height};
    } else if (tileset && tileset.image) {
      image = await imageFor(tileset.image.source);
      const tw = tileset.tileWidth;
      const th = tileset.tileHeight;
      const columns = tileset.columns > 0 ? tileset.columns :
        Math.max(1, Math.floor((image.width - 2 * tileset.margin + tileset.spacing) / (tw + tileset.spacing)));
      rect = {x: tileset.margin + (local % columns) * (tw + tileset.spacing), y: tileset.margin + Math.floor(local / columns) * (th + tileset.spacing),
        width: tw, height: th};
    }
    if (!image) {
      unknown += 1;
      idOf.set(raw, 0);
      continue;
    }
    if (rect.width !== tileWidth || rect.height !== tileHeight) sizesSeen.add(`${rect.width}x${rect.height}`);
    if (raw & (FLIP_D | ROTATE_HEX)) diagonal += 1;
    // The tile's pixels in the project's tile size (cut, or see-through where the picture has none), flipped as the map shows it.
    const flipH = !!(raw & FLIP_H);
    const flipV = !!(raw & FLIP_V);
    const rgbOf = (x, y) => {
      const sx = flipH ? rect.width - 1 - x : x;
      const sy = flipV ? rect.height - 1 - y : y;
      if (x >= rect.width || y >= rect.height) return null;
      const px = rect.x + sx;
      const py = rect.y + sy;
      if (px < 0 || py < 0 || px >= image.width || py >= image.height) return null;
      const at = (py * image.width + px) * 4;
      const rgb = [image.rgba[at], image.rgba[at + 1], image.rgba[at + 2]];
      if (image.rgba[at + 3] < 128) return null;
      if (image.indexZero && rgb.every((v, k) => v === image.indexZero[k])) return null;
      return rgb;
    };
    const picture = Array.from({length: tileHeight}, (_, y) => Array.from({length: tileWidth}, (_, x) => rgbOf(x, y)));
    const solid = !!(info && info.solid);
    if (!solid && picture.every((row) => row.every((rgb) => !rgb))) {
      idOf.set(raw, 0);
      continue;
    }
    // The palette whose colors are nearest the tile's, each pixel the nearest of them.
    const best = choices.reduce((found, choice) => {
      const cost = picture.reduce((sum, row) => sum + row.reduce((rowSum, rgb) => rowSum + (rgb ? nearest(choice.colors, rgb).d : 0), 0), 0);
      return cost < found.cost ? {cost, choice} : found;
    }, {cost: Infinity, choice: choices[0]}).choice;
    const pixels = picture.map((row) => row.map((rgb) => (rgb ? nearest(best.colors, rgb).value : 0)));
    const key = keyOf(best.palette, pixels);
    if (known.has(key)) {
      idOf.set(raw, known.get(key));
      continue;
    }
    const tile = {id: nextId, pixels, palette7800: best.palette, solid};
    nextId += 1;
    known.set(key, tile.id);
    newTiles.push(tile);
    idOf.set(raw, tile.id);
  }
  if (project.tiles.length + newTiles.length > MAX_TILES_7800) {
    throw new Error(`the map needs ${newTiles.length} new tiles, and the tile set has room for ${Math.max(0, MAX_TILES_7800 - project.tiles.length)} ` +
      `(${MAX_TILES_7800} at most)`);
  }
  if (sizesSeen.size) {
    notes.push(`Tiles of ${[...sizesSeen].join(', ')} pixels were cut or filled with see-through pixels to the tile size, ${tileWidth}x${tileHeight}.`);
  }
  if (diagonal) notes.push(`${diagonal} tile${diagonal > 1 ? 's are' : ' is'} rotated in the map; ${diagonal > 1 ? 'they are' : 'it is'} put in unrotated.`);
  if (unknown) notes.push(`${unknown} tile number${unknown > 1 ? 's' : ''} of the map belong${unknown > 1 ? '' : 's'} to no tileset; left empty.`);

  // The map: as many tiles across and down as can be, the screen's width at least.
  const mapWidth = Math.min(width, MAX_MAP_WIDTH_7800);
  const mapHeight = Math.min(height, MAX_MAP_HEIGHT_7800);
  if (mapWidth < width || mapHeight < height) {
    notes.push(`The map is ${width}x${height} tiles; the first ${mapWidth}x${mapHeight} are imported (${MAX_MAP_WIDTH_7800}x${MAX_MAP_HEIGHT_7800} at most).`);
  }
  const cells = Array.from({length: mapHeight}, (_, y) => Array.from({length: mapWidth}, (_, x) => idOf.get(gids[y * width + x]) || 0));
  let map = {width: mapWidth, height: mapHeight, cells};
  if (mapWidth < project.minWidth) map = resizeMap(map, project.minWidth, mapHeight);
  return {name: tmxFile.name.replace(/\.tmx$/i, ''), map, newTiles, notes};
};
