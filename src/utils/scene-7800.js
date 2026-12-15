'use strict';

// The Scene tab's picture of a scene in an Atari 7800 project (views/SceneEditor.vue; utils/scene.js has the scenes): the map of tiles the
// scene shows, from its top left as Set scene shows it, and the sprites where the 7800 draws them (generators/b7800/sprites.js): x is the
// color clock of the left edge (0 to 159), y the line of the top edge, a player is the first frame of its animation in the animation's
// palette (or the scene's palette for it), a missile a rectangle in color 1 of its player's palette, the ball in palette 7. The picture
// is 160 units across (color clocks: a 320 mode's pixel is half of one) and the screen's lines tall, as the triggers are.
import {processBackgroundStorageDefaults} from '../blocks/background';
import {options7800Of} from '../hooks/rom-7800';
import {FORMATS_7800, formatOf, framePaletteOf, palettes7800Of, shownColor, shownCss} from './sprite-7800';
import {ensureTiles7800, mapRowsOf, scoreShown7800, tileClocksOf, tileFormatOf} from './tiles-7800';
import {MISSILE_WIDTHS, SCENE_FLAG_ANIMATION, SCENE_FLAG_COLOR, SCENE_FLAG_SIZE, isScenePlayer} from './scene';

// What the picture needs from the project: the screen (its format and lines), the tiles (format, size in clocks and lines, each tile's
// colors), the maps by background id, the palettes.
export const scene7800Setup = (config, backgroundsStorage) => {
  const options = options7800Of(config || {});
  const scoreShown = scoreShown7800(config);
  const data = ensureTiles7800(structuredClone(processBackgroundStorageDefaults(backgroundsStorage)), options, scoreShown);
  const format = tileFormatOf(data, options.displayMode);
  const step = FORMATS_7800[format].paletteStep;
  const palettes = palettes7800Of(config || {});
  const pictures = new Map((data.tiles7800 || []).map((tile) => {
    const palette = tile.palette7800 - (tile.palette7800 % step);
    return [tile.id, (tile.pixels || []).map((row) => row.map((_, x) => {
      const shown = shownColor(format, palette, row, x);
      return shown && shown.color ? shownCss(shown, palettes) : null;
    }))];
  }));
  return {screen: options.displayMode, lines: options.screenHeight, zone: options.zoneHeight, format, clocks: tileClocksOf(format, options.charBytes),
    maps: new Map((data.backgrounds || []).map((background) => [background.id, background.map7800])), pictures, palettes,
    rows: mapRowsOf(options, scoreShown)};
};

// The cells of a map the scene shows (for the offset areas and the grid): its columns and rows, a cell's width in clocks and height in lines.
export const sceneGrid7800 = (setup, backgroundId) => {
  const map = setup.maps.get(backgroundId) || [...setup.maps.values()][0];
  return {columns: map ? map.width : 1, rows: map ? map.height : 1, cellWidth: setup.clocks, rowLines: setup.zone, left: 0};
};

// The map's tiles on the picture (black behind them, as the build's BACKGRND).
export const drawMap7800 = (context, setup, backgroundId) => {
  context.fillStyle = '#000';
  context.fillRect(0, 0, 160, setup.lines);
  const map = setup.maps.get(backgroundId);
  if (!map) return;
  const across = Math.min(map.width, Math.ceil(160 / setup.clocks));
  for (let y = 0; y < Math.min(map.height, setup.rows); y++) {
    for (let x = 0; x < across; x++) {
      const picture = setup.pictures.get((map.cells[y] || [])[x]);
      if (!picture || !picture.length) continue;
      const columns = picture[0].length;
      const pw = setup.clocks / columns;
      const ph = setup.zone / picture.length;
      picture.forEach((row, py) => row.forEach((css, px) => {
        if (!css) return;
        context.fillStyle = css;
        context.fillRect(x * setup.clocks + px * pw, y * setup.zone + py * ph, pw, ph);
      }));
    }
  }
};

// The pixels of a sprite's frame as rows of numbers (a 2600 picture's true as 1).
const rowsOf = (frame) => ((frame && frame.pixels) || []).map((row) => (Array.isArray(row) ? row : []).map((pixel) =>
  (pixel === true ? 1 : Math.max(0, Math.round(Number(pixel)) || 0))));
// The animation a player shows: the scene's, else the first.
const animationOf = (sprite, animations) => (sprite.flags & SCENE_FLAG_ANIMATION ? animations[sprite.animation] : animations[0]) || null;
// The palette a player is drawn in: the scene's (its color is the palette), else its frame's or its animation's.
const playerPalette = (sprite, animation, frame, setup) => (sprite.flags & SCENE_FLAG_COLOR ? sprite.color & 7 :
  animation ? framePaletteOf(animation, frame, formatOf(animation, setup.screen)) : 0);

// The rectangle a sprite covers on the picture, in clocks and lines (a list of one, as the 2600's copies are a list).
export const spriteRects7800 = (sprite, setup, animations) => {
  if (isScenePlayer(sprite.object)) {
    const animation = animationOf(sprite, animations);
    const frame = animation && animation.frames && animation.frames[0];
    const rows = rowsOf(frame);
    const format = animation ? formatOf(animation, setup.screen) : setup.screen;
    const width = Math.max(1, ...rows.map((row) => row.length)) * (format.startsWith('320') ? 0.5 : 1);
    return [{left: sprite.x, top: sprite.y, width, height: Math.max(1, rows.length)}];
  }
  const size = sprite.flags & SCENE_FLAG_SIZE ? Math.min(3, sprite.size) : 0;
  return [{left: sprite.x, top: sprite.y, width: MISSILE_WIDTHS[size], height: Math.max(1, sprite.height)}];
};

// A sprite on the picture. objects: the scene's sprites (a missile is in its player's palette).
export const drawSprite7800 = (context, sprite, setup, animations, objects) => {
  const [rect] = spriteRects7800(sprite, setup, animations);
  if (!isScenePlayer(sprite.object)) {
    const owner = sprite.object === 12 ? null : objects.find((candidate) => candidate.object === sprite.object - 10);
    const ownerAnimation = owner ? animationOf(owner, animations) : null;
    const palette = sprite.object === 12 ? 7 : owner ? playerPalette(owner, ownerAnimation, ownerAnimation && ownerAnimation.frames[0], setup) : 0;
    context.fillStyle = shownCss({palette, color: 1}, setup.palettes);
    context.fillRect(rect.left, rect.top, rect.width, rect.height);
    return;
  }
  const animation = animationOf(sprite, animations);
  const frame = animation && animation.frames && animation.frames[0];
  if (!frame) {
    context.fillStyle = shownCss({palette: sprite.color & 7, color: 1}, setup.palettes);
    context.fillRect(rect.left, rect.top, rect.width, rect.height);
    return;
  }
  const format = formatOf(animation, setup.screen);
  const palette = playerPalette(sprite, animation, frame, setup);
  const pixelWidth = format.startsWith('320') ? 0.5 : 1;
  rowsOf(frame).forEach((row, y) => row.forEach((_, x) => {
    const shown = shownColor(format, palette, row, x);
    if (!shown || !shown.color) return;
    context.fillStyle = shownCss(shown, setup.palettes);
    context.fillRect(rect.left + x * pixelWidth, rect.top + y, pixelWidth, 1);
  }));
};
