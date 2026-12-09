'use strict';

import * as Blockly from 'blockly/core';

import {TITLE_ICON} from './icon';
import {useTitleScreenStorage} from '../hooks/project';
import {cardOptions} from '../utils/card-refs';

const TITLESCREEN_COLOR = 'rgb(233, 30, 99)';

// One entry per bitmap kernel type the Titlescreen Kernel (public/bb19/
// titlescreen/) supports in this app - see generators/bbasic/titlescreen.js
// for how these map to the kernel's  draw_bmp_TYPE_N routines. width is
// the fixed pixel width every card of this type draws at (not adjustable
// per card - it's a property of which minikernel variant is used, same as
// a player sprite's  fixed 8-pixel width). blockCount (width/8) is how
// many separate 8-pixel-wide column strips the kernel's  byte format
// splits the image into - see eventsToTitleScreenBlocks in the generator.
// doubleLine marks the "x2" kernels (48x2/96x2), which draw each pixel row
// across 2 scanlines (square-ish pixels, and support a color PER ROW) vs.
// the "x1" kernels (48x1), which draw 1 scanline per row (half-height
// pixels, single fixed color for the whole image). A single screen can
// freely mix any of these types across its  stacked cards (each card
// picks its  type independently) - the kernel's  examples do exactly
// this (see ex1-basic_color.bas's  titlescreenlayout: a 96x2, two 48x1s,
// a space, gameselect, and score, all stacked in one screen).
export const TITLE_SCREEN_KERNEL_TYPES = {
  '48x1': {width: 48, blockCount: 6, doubleLine: false, hasRowColors: false},
  '48x2': {width: 48, blockCount: 6, doubleLine: true, hasRowColors: true},
  '96x2': {width: 96, blockCount: 12, doubleLine: true, hasRowColors: true},
};

// A 48x2 or 96x2 graphic can be single color (card.singleColor, chosen when it is added): one color for the whole graphic, like 48x1, stored
// in one byte instead of a byte for each row (the kernel copies of its type read that byte: bmp_<key>_onecolor). What a graphic is drawn with:
// its type's numbers, without row colors when it is single color.
export const isSingleColorDoubleLine = (card) => !!(card && card.singleColor && (TITLE_SCREEN_KERNEL_TYPES[card.type] || {}).doubleLine);
export const titleCardTypeInfo = (card) => {
  const typeInfo = card && TITLE_SCREEN_KERNEL_TYPES[card.type];
  if (!typeInfo) return undefined;
  return isSingleColorDoubleLine(card) ? {...typeInfo, hasRowColors: false, singleColor: true} : typeInfo;
};
// A graphic with one color for all of it (48x1, or a single color 48x2 or 96x2): the blocks that set or fade that color work on it.
export const isSingleColorTitleCard = (card) => !!card && (card.type === '48x1' || isSingleColorDoubleLine(card));

// The ball behind a 48x2 graphic, drawn on the Title tab's canvas (frame.ballPixels, the cells painted in its Ball mode). It has the playfield's
// color (the box's) and is behind the picture, so it shows where the picture's pixels are off. The kernel (pf48x2_N_ball_loop in
// 48x2_N_kernel.asm) turns it on or off for each row and sets its width (1, 2, 4 or 8 pixels) and moves it (at most 7 pixels left or 8 right)
// for every two rows, all on the line before the row they are for, so the ball is on its rows' lines.
// The width and x are set for row 0 (by the setup), then for the rows 1 and 2, 3 and 4... (one HMOVE for each pair); in a pair, the ball
// starts at the leftmost painted cell and is as wide as the painted cells need (8 at the most). A pair with nothing painted moves the ball
// toward the next pair that has some, so that one is reached sooner.
export const TITLE_BALL_WIDTHS = [1, 2, 4, 8];
// The rows of a frame of the ball as the kernel draws it, for the build and for the canvas: x0 (the column the ball is placed at) and, for
// each row: on (ENABL), its x and its pair's width, and the bytes of its tables (en: ENABL, w: CTRLPF, hm: HMBL of the move into the next
// row when that is the second row of a pass (an odd row), hm2: HMBL of the move into this row when it is the first row of a pass (an even row
// from 2 on), c: the ball's color (COLUPF) for the row). Null with no painted cell.
// The ball moves before every row (an HMOVE on the line before it), at most 8 pixels right or 7 left; its width (1, 2, 4 or 8) changes for row 0,
// then rows 1-2, 3-4... A row is placed at its leftmost painted cell; its pair's width covers the painted cells of each of its rows from there. A
// row with nothing painted moves the ball toward the next row that has some, so that one is reached sooner.
// boxColor: the color of the rows whose ball has no color set (frame.ballColors, a byte a row): the frame's picture background color. perPass: a graphic
// with row colors, whose loop sets the ball's color for two rows at a time (rows 0-1, 2-3...): the first of the two that has a color.
const ballGroupOf = (row) => (row === 0 ? 0 : Math.ceil(row / 2));
export const titleFrameBallLines = (frame, height, boxColor = 0, perPass = false) => {
  const painted = Array.from({length: height}, (_, y) => {
    const row = (frame && frame.ballPixels && frame.ballPixels[y]) || [];
    const cells = [];
    row.forEach((cell, x) => {
      if (cell) cells.push(x);
    });
    return cells.length ? {left: cells[0], right: cells[cells.length - 1]} : null;
  });
  if (!painted.some(Boolean)) return null;
  const groupCount = ballGroupOf(height - 1) + 1;
  // The width each pair asks for: the widest of its rows, each from its leftmost cell.
  const spans = Array.from({length: groupCount}, () => 0);
  painted.forEach((cells, y) => {
    if (!cells) return;
    const group = ballGroupOf(y);
    spans[group] = Math.max(spans[group], cells.right - cells.left + 1);
  });
  // Where each row asks the ball to be (a row with nothing painted: the next painted row's place).
  const targets = painted.map((cells) => (cells ? cells.left : null));
  for (let y = height - 1, next = null; y >= 0; y--) {
    if (targets[y] !== null) next = targets[y];
    else if (next !== null) targets[y] = next;
  }
  let width = 1;
  const groupWidths = spans.map((span) => {
    if (span) width = TITLE_BALL_WIDTHS.find((candidate) => candidate >= span) || 8;
    return width;
  });
  let x = targets[0] !== null ? targets[0] : 0;
  const x0 = x;
  const places = targets.map((target, y) => {
    let delta = 0;
    if (y > 0 && target !== null) delta = Math.max(-7, Math.min(8, target - x));
    x += delta;
    return {x, delta, reached: !painted[y] || target === x};
  });
  const ctrl = (w) => 1 | (TITLE_BALL_WIDTHS.indexOf(w) << 4);
  // HMBL for a move (the HMOVE at the end of a line): 0 none, 1 to 7 that many pixels left, 8 to 15 the rest of 16 to the right.
  const hm = (delta) => (delta < 0 ? -delta : delta > 0 ? 16 - delta : 0) << 4;
  const colors = (frame && frame.ballColors) || [];
  const rows = painted.map((cells, y) => {
    // (The row read for a pair's width is the first of the pair, 0 for row 0.)
    const widthGroup = y === 0 ? 0 : (y % 2 === 1 ? ballGroupOf(y) : ballGroupOf(y - 1));
    const set = (row) => colors[row] !== undefined && colors[row] !== null;
    const first = perPass ? y - (y % 2) : y;
    const color = set(first) ? colors[first] : (perPass && set(first + 1) ? colors[first + 1] : boxColor);
    return {on: !!cells, x: places[y].x, width: groupWidths[ballGroupOf(y)], en: cells ? 2 : 0, w: ctrl(groupWidths[widthGroup]),
      hm: y % 2 === 0 && y + 1 < height ? hm(places[y + 1].delta) : 0, hm2: y % 2 === 0 && y > 0 ? hm(places[y].delta) : 0, c: color};
  });
  return {x0, rows, tooWide: spans.some((span) => span > 8), tooFar: places.some((place) => !place.reached),
    evenMoves: rows.some((row) => row.hm2 !== 0)};
};
// The cells the ball is drawn on (a picture of 48 columns), from the cells painted: the Title tab shows this in Ball mode and outside it, and a
// stroke in Ball mode is made into it (the user, 2026-11-23: the ball shown as drawn both ways).
export const titleDrawnBallPixels = (ballPixels, height) => {
  // (Only the cells: the colors do not matter here.)
  const ball = titleFrameBallLines({ballPixels}, height);
  return Array.from({length: height}, (_, y) => Array.from({length: 48}, (__, x) => {
    const row = ball && ball.rows[y];
    return row && row.on && x >= row.x && x < row.x + row.width ? 1 : 0;
  }));
};
// A Ball mode stroke that only took cells off a pair of rows (the Eraser) makes the pair narrower: its width is the next allowed width down
// (not up, as it is for painted cells) from the widest row the stroke shortened, and each row of the pair is cut to it from the side the
// stroke did not move (its left, when both or neither moved). Gives the cells with those pairs cut (the others as they are), from the cells
// before the stroke and after it; titleDrawnBallPixels then draws them at that width.
export const titleBallEraseTrim = (before, after, height) => {
  const runOf = (row) => {
    const on = (row || []).map((cell, x) => (cell ? x : -1)).filter((x) => x >= 0);
    return on.length ? {left: on[0], right: on[on.length - 1]} : null;
  };
  const cells = after.map((row) => (row || []).slice());
  const pairs = new Map();
  for (let y = 0; y < height; y++) {
    const was = (before && before[y]) || [];
    const now = (after && after[y]) || [];
    const removed = was.some((cell, x) => cell && !now[x]);
    const added = now.some((cell, x) => cell && !was[x]);
    const group = ballGroupOf(y);
    const pair = pairs.get(group) || {rows: [], removed: false, added: false, span: 0};
    pair.rows.push(y);
    pair.removed = pair.removed || removed;
    pair.added = pair.added || added;
    const run = runOf(now);
    if (removed && run) pair.span = Math.max(pair.span, run.right - run.left + 1);
    pairs.set(group, pair);
  }
  pairs.forEach((pair) => {
    if (!pair.removed || pair.added || !pair.span) return;
    const width = [...TITLE_BALL_WIDTHS].reverse().find((candidate) => candidate <= pair.span) || 1;
    pair.rows.forEach((y) => {
      const run = runOf(cells[y]);
      if (!run || run.right - run.left + 1 <= width) return;
      const was = runOf(before && before[y]);
      // (The left kept unless the stroke moved it and not the right.)
      const keepRight = was && run.left !== was.left && run.right === was.right;
      const left = keepRight ? run.right - width + 1 : run.left;
      cells[y] = cells[y].map((cell, x) => (x >= left && x < left + width ? 1 : 0));
    });
  });
  return cells;
};
// Whether a graphic draws the ball (a 48x2 with a painted cell in a frame).
export const titleCardHasBall = (card) => !!card && card.type === '48x2' && (card.frames || []).some((frame) =>
  (frame.ballPixels || []).some((row) => (row || []).some(Boolean)));
// The column the ball is placed at in each frame (a frame with no ball takes the first one's: its rows are all off).
export const titleCardBallPlaces = (card) => {
  const height = cardFrameHeight(card);
  const balls = (card.frames || []).map((frame) => titleFrameBallLines(frame, height));
  const first = balls.find(Boolean) || {x0: 0};
  return balls.map((ball) => ({x: (ball || first).x0}));
};
// A graphic whose frames place the ball in different columns keeps the column in a byte that the animation sets (see
// generateTitleScreenAnimationChecks); the others have it in the ROM.
export const titleCardBallVaries = (card) => {
  const places = titleCardBallPlaces(card);
  return places.some((place) => place.x !== places[0].x);
};
export const titleCardBallXVarName = (ref) => `titleCardBallX_${sanitizeCardRef(ref)}`;

// The kernel ships exactly 8 pre-built copies of each bitmap type (see
// public/bb19/titlescreen/*_kernel.asm, numbered 1-8) - a 9th card of the
// same type has no kernel variant left to use. This pool is shared across
// EVERY title screen in the project (see generators/bbasic/titlescreen.js's
// resolveAllTitleScreens) - a physical kernel copy belongs to exactly
// one card project-wide, not one card per screen. Enforced when adding a
// card (see TitleScreenEditor.vue's  handleAddCard).
export const MAX_KERNEL_COPIES_PER_TYPE = 8;

// The "player" minikernel (draws up to 2 real Player 0/1 hardware sprites
// within a title screen): one card on each page (not a numbered pool like the bitmap types above). Each page's card has
// its data and a routine that sets its numbers for the kernel's one drawing loop (see generators/bbasic/titlescreen.js's
// buildPlayerDataAsm and player_kernel.asm). Enforced in TitleScreenEditor.vue's canAddCardType, for each page.
export const MAX_PLAYER_CARDS = 1;

// Same project-wide singleton reasoning as MAX_PLAYER_CARDS above, for the
// "score" minikernel (draws the real bB "score" variable) - only one real
// score display exists regardless of how many cards ask for it.
export const MAX_SCORE_CARDS = 1;

// A blank starting image for a freshly added bitmap card. A single row (an
// earlier default) rendered as a barely-visible sliver, unlike every other
// tab's "add" default (PlayerEditor.vue's handleAddFrame starts frames
// at a full 8x8 grid, BackgroundEditor.vue's handleAddBackground starts at
// the project's  full row count) - 20 rows gives a usable starting canvas
// at any of the kernel's supported widths, well within the ~192-scanline
// budget documented in the kernel's  docs, and is still just a starting
// point the "Set height" tool can resize freely.
const DEFAULT_TITLE_SCREEN_CARD_HEIGHT = 20;
export const blankTitleScreenPixels = (width) =>
  Array.from({length: DEFAULT_TITLE_SCREEN_CARD_HEIGHT}, () => new Array(width).fill(0));

// A bitmap card's frame list - {id, duration, pixels, rowColors} per
// frame, same shape as a Player sprite's animation.frames (see
// DEFAULT_SPRITES in generators/bbasic/sprites.js) so the Title tab's
// editor UI can reuse that exact same frame-list pattern (TitleScreenEditor.vue
// mirrors PlayerEditor.vue's add/delete/copy/paste/set-height frame
// controls). duration is in real frame ticks, same unit a sprite animation's
// frame.duration already uses - more than one frame plays back
// automatically (see generateTitleScreenAnimationChecks in generators/
// bbasic/titlescreen.js), no trigger block needed. card.color (48x1 cards
// only - see TITLE_SCREEN_KERNEL_TYPES' hasRowColors) stays a per-CARD
// field, not per-frame - the 48x1 kernel's per-copy asm only ever reads
// one fixed color byte, not an indexed table the way hasRowColors types do,
// so every frame of an animated 48x1 card always shows in the same color.
export const cardFrameHeight = (card) =>
  (card.frames && card.frames[0] && card.frames[0].pixels && card.frames[0].pixels.length) || 1;

// More than one frame means this card plays back automatically (see
// generateTitleScreenAnimationChecks' comment in generators/bbasic/
// titlescreen.js) - read by both the editor (to gate frame-count-dependent
// UI) and the generator's pre-scan (bbasic.js's init(), to know which
// cards need a duration-counter dev var reserved at all).
export const isCardAnimated = (card) => !!(card.frames && card.frames.length > 1);

// Dev var names for an animated card's runtime state (see
// generateTitleScreenAnimationChecks' comment in generators/bbasic/
// titlescreen.js) - keyed by "screenId:cardId" (ref), NOT by resolved
// kernel slot key, since slot assignment doesn't happen until
// registerTitleScreenSubroutine runs, well after these have to be reserved
// (bbasic.js's init(), same "reserve before any generator needs to resolve
// it" timing every other dev var pre-scan in this codebase already follows).
// titleCardFrameCounterVarName is reserved for EVERY animated card
// (drives its automatic playback); titleCardScrollOffsetVarName only for
// ones ALSO targeted by a "Set title screen scroll position" block.
const sanitizeCardRef = (ref) => ref.replace(':', '_');
export const titleCardFrameCounterVarName = (ref) => `titleCardFrame_${sanitizeCardRef(ref)}`;
export const titleCardScrollOffsetVarName = (ref) => `titleCardScroll_${sanitizeCardRef(ref)}`;
// The window height of a scrolling graphic that a "Set title screen graphic window height" block changes: the number of lines the kernel draws, less one for a 48
// wide graphic (the kernel counts down to 0) and as it is for a 96x2 one (see windowVarValue in generators/bbasic/titlescreen.js).
export const titleCardWindowVarName = (ref) => `titleCardWindow_${sanitizeCardRef(ref)}`;
// bmp_${key}_index (generators/bbasic/titlescreen.js's  buildCardDataAsm) is
// an alias for THIS dev var's resolved address, not a raw asm byte -
// declared via reserveDevVar (like the two above) so it actually lands in
// real RIOT RAM. A raw ".byte 0" in the card's image-data block sits in
// ROM instead (that whole block is emitted inside an "asm...@end" subroutine,
// which assembles wherever the current bank's code lives), so a runtime
// write to it is a dead store - the index byte never actually changes even
// though every compiled instruction looks correct at every level (confirmed
// by direct ROM byte inspection: the write executes, the stored value just
// never updates). Needed by any card the kernel reads this byte for at all -
// animated (cycles frames) OR merely scrolling (windowHeight < height, see
// buildCardDataAsm) with just one frame.
export const titleCardIndexVarName = (ref) => `titleCardIndex_${sanitizeCardRef(ref)}`;
// A frame offset for the row color list alone, for an animation whose frames repeat the same picture under
// different colors (see titleCardColorSplit): the picture is stored once and bmp_KEY_colorindex
// (aliased to this byte) picks the color list, while bmp_KEY_index picks the picture.
export const titleCardColorIndexVarName = (ref) => `titleCardColorIndex_${sanitizeCardRef(ref)}`;

// Every frame of a card padded or cut to the first frame's height (frames must all be the same
// height), as its picture rows and, for the types that have them, its row colors.
export const padTitleCardFrames = (card, typeInfo) => {
  const frames = card.frames && card.frames.length ? card.frames :
    [{pixels: [new Array(typeInfo.width).fill(0)]}];
  const frameHeight = (frames[0].pixels && frames[0].pixels.length) || 1;
  const paddedFrames = frames.map((frame) => {
    const framePixels = frame.pixels || [];
    const pixelRows = Array.from({length: frameHeight}, (_, i) => framePixels[i] || new Array(typeInfo.width).fill(0));
    const frameColors = frame.rowColors || [];
    const colorRows = typeInfo.hasRowColors ?
      Array.from({length: frameHeight}, (_, i) => frameColors[i] ?? 0) : null;
    return {pixelRows, colorRows};
  });
  return {frames, frameHeight, paddedFrames};
};

// The multicolor (48x2) graphics a "Fade title screen graphic color" block fades, by "screenId:cardId" ref: where each fades to and the
// color lists of its steps (see planTitleRowFade), set by the generator's init before the graphics are built.
let rowFadePlans = {};
export const setTitleRowFadePlans = (plans) => {
  rowFadePlans = plans || {};
};

// The color lists of a multicolor graphic fading to a color: from the graphic's row colors toward the target a step at a time,
// each row's brightness moving toward the target's the way the single-color fade does (the hue stays until the brightness lands, then
// becomes the target's). At most as many steps as fit in the 255 rows the kernel's color offset can reach; with fewer steps each
// moves further. The last list is every row on the target.
export const planTitleRowFade = (rowColors, targetColor) => {
  const height = rowColors.length || 1;
  const brightness = (color) => color & 0x0E;
  const steps = (color) => (color === targetColor ? 0 :
    Math.max(1, Math.ceil(Math.abs(brightness(color) - brightness(targetColor)) / 2)));
  const needed = Math.max(1, ...rowColors.map(steps));
  const stepCount = Math.max(1, Math.min(needed, Math.floor(255 / height)));
  const increment = 2 * Math.ceil(needed / stepCount);
  const at = (color, step) => {
    const from = brightness(color);
    const to = brightness(targetColor);
    const moved = from < to ? Math.min(from + increment * step, to) : Math.max(from - increment * step, to);
    return moved === to ? ((targetColor & 0xF0) | to) : ((color & 0xF0) | moved);
  };
  const lists = Array.from({length: stepCount}, (_, index) => rowColors.map((color) => at(color, index + 1)));
  return {lists, stepCount, height};
};

// How a card keeps its pictures and its row color lists apart ('' when it doesn't, 'offset' or 'page'): only the 48-wide two-line
// kernels can (96x2 reads colors with the same row counter as the picture), and only when the
// animation repeats a picture under different colors, so the picture takes less ROM stored once.
// Everything else stores each frame whole, as before.
// A title screen too big for its bank (see 48x2_S_kernel.asm) stores the list of row colors of a 48-wide two-line graphic that is one
// color on every row as a single byte (the color with bit 0 set, which the kernel takes as "one color"), instead of a byte for each row.
let compactColors = false;
export const setTitleCompactColors = (on) => {
  compactColors = !!on;
};
// Runs fn with the one byte lists on or off (the Title tab's estimates, worked out as the next build would lay the title screen out), then
// puts the setting back.
export const withTitleCompactColors = (on, fn) => {
  const was = compactColors;
  compactColors = !!on;
  try {
    return fn();
  } finally {
    compactColors = was;
  }
};
export const isUniformColorList = (rows) => !!rows && rows.length > 0 && rows.every((color) => color === rows[0]);
// Whether a graphic may store its row color lists that way: not one that is faded (its steps are offsets of whole lists).
export const titleCardUniformAllowed = (card, ref) => {
  const typeInfo = titleCardTypeInfo(card);
  // (Not one with the ball: its loop reads every row's color, see draw_bmp_48x2_XB.)
  return compactColors && !!typeInfo && typeInfo.width === 48 && typeInfo.hasRowColors && !(ref && rowFadePlans[ref]) && !titleCardHasBall(card);
};

export const titleCardColorSplit = (card, ref) => {
  const typeInfo = titleCardTypeInfo(card);
  // (A graphic with the ball keeps its frames whole: its loop reads the row colors with the picture's index, see pf48x2_N_ball_loop.)
  if (titleCardHasBall(card)) return '';
  // A multicolor graphic that is faded has its color lists apart as well: the original one, and one for each step of the fade.
  if (ref && rowFadePlans[ref] && typeInfo && typeInfo.width === 48 && typeInfo.hasRowColors) return 'offset';
  if (!typeInfo || typeInfo.width !== 48 || !typeInfo.hasRowColors || !isCardAnimated(card)) return '';
  const {frameHeight, paddedFrames} = padTitleCardFrames(card, typeInfo);
  const colorLists = new Set(paddedFrames.map(({colorRows}) => JSON.stringify(colorRows)));
  const pictures = new Set(paddedFrames.map(({pixelRows}) => JSON.stringify(pixelRows)));
  const whole = new Set(paddedFrames.map(({pixelRows, colorRows}) => JSON.stringify([pixelRows, colorRows])));
  if (pictures.size >= whole.size) return '';
  // The color list's frame offset is one byte, so with the lists stacked, the last one has to start within
  // the first 256 rows. Past that, the lists are stacked a page at a time and a second byte picks the page
  // (which can't also scroll: the scroll offset needs the offset byte).
  // (A list of one color is one byte when the title screen is compact: the last list then starts after fewer rows.)
  const uniform = titleCardUniformAllowed(card, ref);
  const sizes = [...colorLists].map((list) => (uniform && isUniformColorList(JSON.parse(list)) ? 1 : frameHeight));
  if (sizes.slice(0, -1).reduce((sum, size) => sum + size, 0) <= 255) return 'offset';
  const scrollWindow = Number(card.scrollWindow) || 0;
  return scrollWindow > 0 && scrollWindow < frameHeight ? '' : 'page';
};

// The page of the color lists, for a graphic with more lists than fit in a page ('page' in titleCardColorSplit).
export const titleCardColorPageVarName = (ref) => `titleCardColorPage_${sanitizeCardRef(ref)}`;

// Every card whose color lists are stacked a page at a time, as "screenId:cardId" refs.
export const resolveColorPageCardRefs = () => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  const refs = [];
  screens.forEach((screen) => {
    (screen.cards || []).forEach((card) => {
      if (titleCardColorSplit(card, `${screen.id}:${card.id}`) === 'page') refs.push(`${screen.id}:${card.id}`);
    });
  });
  return refs;
};

// Every card that keeps its colors apart, as "screenId:cardId" refs.
export const resolveColorSplitCardRefs = () => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  const refs = [];
  screens.forEach((screen) => {
    (screen.cards || []).forEach((card) => {
      if (titleCardColorSplit(card, `${screen.id}:${card.id}`)) refs.push(`${screen.id}:${card.id}`);
    });
  });
  return refs;
};
// A single-color (48x1) graphic's color as a real RAM byte, for the "Set title screen graphic
// color" block: bmp_KEY_color (see buildCardDataAsm) is aliased to it instead of a ROM byte.
export const titleCardColorVarName = (ref) => `titleCardColor_${sanitizeCardRef(ref)}`;
// A fade of that color (the "Fade title screen graphic color" block): the color it is going to, the frames left until the next
// step and, unless every fade of the graphic takes the same time, the frames each step takes.
export const titleCardFadeTargetVarName = (ref) => `titleCardFadeTarget_${sanitizeCardRef(ref)}`;
export const titleCardFadeTimerVarName = (ref) => `titleCardFadeTimer_${sanitizeCardRef(ref)}`;
export const titleCardFadePaceVarName = (ref) => `titleCardFadePace_${sanitizeCardRef(ref)}`;
// The title screen player sprites' frame (bmp_playerN_index, a raw byte offset - see buildPlayerDataAsm) and,
// for an animation with several frames that plays by itself, its duration counter.
export const titlePlayerIndexVarName = (playerIndex) => `titlePlayerIndex${playerIndex}`;
export const titlePlayerFrameVarName = (playerIndex) => `titlePlayerFrame${playerIndex}`;
// The box behind a 48-wide graphic as RAM bytes, for the box blocks: bmp_KEY_background, bmp_KEY_PF1 and
// bmp_KEY_PF2 (see buildCardDataAsm) are aliased to them instead of ROM bytes.
export const titleCardBoxColorVarName = (ref) => `titleCardBoxColor_${sanitizeCardRef(ref)}`;
export const titleCardBoxPf1VarName = (ref) => `titleCardBoxPf1_${sanitizeCardRef(ref)}`;
export const titleCardBoxPf2VarName = (ref) => `titleCardBoxPf2_${sanitizeCardRef(ref)}`;
// The title screen's background color while "Set title screen background color" overrides the
// page's: the kernel driver reads it (see buildDriverAsm).
export const TITLE_BG_COLOR_VAR_NAME = 'titleScreenBgColor';
// One byte per scrolling card watched by a "When title screen scroll reaches"
// block: bit 0 = the top was just reached, bit 1 = the bottom was. Set by
// "Scroll title screen graphic" when it stops at an edge, cleared by the watch.
// One bit for each watched "ref|edge", packed eight to a byte: the byte's variable name and the bit in it.
export const titleScrollEdgeFlagsByteVarName = (byteIndex) => `titleScrollEdgeFlags_${byteIndex}`;
export const titleScrollEdgeFlagSlots = (watches) => new Map([...watches].map((watch, index) =>
  [watch, {varName: titleScrollEdgeFlagsByteVarName(index >> 3), bit: index & 7}]));

// The Title tab's help text ("~85 rows of 48x2/96x2, ~170 rows of
// 48x1") is a PER-PAGE, on-screen draw-time budget - how many TV scanlines
// the kernel takes to draw ONE page - not a ROM storage limit (see
// generators/bbasic/titlescreen.js's estimateTitleScreenGraphicsBytes for
// that one). Only ONE frame of an animated card ever draws per actual video
// frame, so unlike ROM storage, a card's OTHER frames don't count here -
// this uses cardFrameHeight (one frame's height) only, never multiplied by
// frame count. Screens are also NOT summed together here - only one page's
// routine runs per actual frame rendered, so a page over budget is a
// problem even if every OTHER page is small, and a page under budget is
// fine even if every OTHER page combined is huge.
export const TITLE_SCREEN_PAGE_ROW_BUDGET = 85;

export const titleScreenPageWeightedRows = (screen) =>
  (screen.cards || []).reduce((total, card) => {
    const typeInfo = TITLE_SCREEN_KERNEL_TYPES[card.type];
    if (!typeInfo) return total;
    return total + cardFrameHeight(card) * (typeInfo.doubleLine ? 1 : 0.5);
  }, 0);

// Whether any single page's stacked height actually exceeds the draw-time
// budget above - read by hooks/rom.js's titleScreenOverflowHint so it only
// mentions the "~85/170 rows" guidance when it's genuinely relevant, rather
// than always pairing it with the (unrelated) ROM storage overflow this
// project may hit for a totally different reason - a project can legitimately
// need far more than "85 rows" of stored graphics data (many frames, many
// pages) while every individual page still draws well within budget.
export const titleScreenAnyPageOverRowBudget = (storage) => {
  const {screens} = processTitleScreenStorageForBuild(storage);
  return screens.some((screen) => titleScreenPageWeightedRows(screen) > TITLE_SCREEN_PAGE_ROW_BUDGET);
};

// Every card that exists, of any type, across every screen, as "screenId:cardId" refs: what a block's
// graphic choice has to match for it to still refer to something (a deleted graphic leaves its blocks behind).
export const resolveAllTitleScreenCardRefs = () => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  return screens.flatMap((screen) => (screen.cards || []).map((card) => `${screen.id}:${card.id}`));
};

// Every animated card, across every screen, as "screenId:cardId" refs - see
// titleCardFrameCounterVarName's comment for why this is resolved by
// ref rather than waiting for kernel slot assignment.
export const resolveAnimatedTitleScreenCardRefs = () => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  const refs = [];
  screens.forEach((screen) => {
    (screen.cards || []).forEach((card) => {
      if (isCardAnimated(card)) refs.push(`${screen.id}:${card.id}`);
    });
  });
  return refs;
};

// The picture background (box) a frame of a 48-wide graphic shows: the blocks of the playfield that are switched
// on (pf1 and pf2) and their color. Values set on the frame win over the graphic's, which win over the defaults (no
// blocks on, the page's color).
const firstSet = (...values) => values.find((value) => value !== undefined && value !== null);
export const titleFrameBox = (card, frame, pageColor) => ({
  pf1: firstSet(frame && frame.pf1, card.pf1, 0),
  pf2: firstSet(frame && frame.pf2, card.pf2, 0),
  background: firstSet(frame && frame.background, card.background, pageColor),
});

// Every animated 48-wide graphic whose frames do not all have the same picture background, as
// "screenId:cardId" refs: those need the background written as the animation moves from frame to frame.
// Every graphic with the ball whose place or width differs between its frames, as "screenId:cardId" refs (two bytes each, see titleCardBallVaries).
export const resolveBallVaryCardRefs = () => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  return screens.flatMap((screen) => (screen.cards || []).filter((card) => titleCardHasBall(card) && titleCardBallVaries(card))
      .map((card) => `${screen.id}:${card.id}`));
};

export const resolveFrameBoxCardRefs = () => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  const refs = [];
  screens.forEach((screen) => {
    const pageColor = Number(screen.backgroundColor) || 0;
    (screen.cards || []).forEach((card) => {
      if (!isCardAnimated(card) || (TITLE_SCREEN_KERNEL_TYPES[card.type] || {}).width !== 48) return;
      const boxes = card.frames.map((frame) => titleFrameBox(card, frame, pageColor));
      const same = boxes.every((box) => box.pf1 === boxes[0].pf1 && box.pf2 === boxes[0].pf2 &&
        box.background === boxes[0].background);
      if (!same) refs.push(`${screen.id}:${card.id}`);
    });
  });
  return refs;
};

// The animated graphics whose "Play animation once" switch is on (see TitleScreenEditor.vue).
export const resolvePlayOnceCardRefs = () => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  const refs = [];
  screens.forEach((screen) => {
    (screen.cards || []).forEach((card) => {
      if (card.playOnce && isCardAnimated(card)) refs.push(`${screen.id}:${card.id}`);
    });
  });
  return refs;
};

// Every card needing a bmp_KEY_index at all - animated (cycles frames) OR
// merely scrolling with just one frame (windowHeight < height) - see
// titleCardIndexVarName's comment for why this has to be a real dev var
// reserved by ref, same timing as the two resolvers/vars above.
export const resolveTitleScreenCardsNeedingIndexRefs = () => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  const refs = [];
  screens.forEach((screen) => {
    (screen.cards || []).forEach((card) => {
      const frameHeight = (card.frames && card.frames[0] &&
        card.frames[0].pixels && card.frames[0].pixels.length) || 1;
      const scrollWindow = Number(card.scrollWindow) || 0;
      const needsIndex = isCardAnimated(card) || (scrollWindow > 0 && scrollWindow < frameHeight);
      if (needsIndex) refs.push(`${screen.id}:${card.id}`);
    });
  });
  return refs;
};

// Migrates a pre-animation card (flat pixels/rowColors/color fields
// directly on the card) into the one-frame array shape above - only bitmap
// types (48x1/48x2/96x2) ever had those fields; "space"/"player"/"score"
// cards pass through untouched. Idempotent (a card that already has
// `frames` is returned as-is), so this is safe to run on every load, not
// just once.
export const migrateCardFrames = (card) => {
  if (Array.isArray(card.frames) || !TITLE_SCREEN_KERNEL_TYPES[card.type]) return card;
  const {pixels, rowColors, ...rest} = card;
  return {
    ...rest,
    frames: [{
      id: 1,
      duration: 10,
      pixels: pixels || blankTitleScreenPixels(TITLE_SCREEN_KERNEL_TYPES[card.type].width),
      ...(rowColors ? {rowColors} : {}),
    }],
  };
};

// One title-screen "page" - its  ordered card list and its
// background color, selectable independently by name from a "Draw title
// screen" block's  dropdown (see generateTitleScreenOptions below and
// the block definition's SCREEN field). id is stable across renames/
// reordering (assigned once, at creation - see TitleScreenEditor.vue's
// getMaxId pattern), which is what "Draw title screen" blocks actually
// store, not the display name.
export const defaultTitleScreenScreen = (id) => ({
  id,
  name: `Title Screen ${id}`,
  backgroundColor: 0,
  cards: [],
});

export const DEFAULT_TITLE_SCREEN_STORAGE = {
  screens: [defaultTitleScreenScreen(1)],
};

// A freshly loaded/imported project may not have a titleScreen key at all
// yet (added after this feature existed) - same "structuredClone the
// default shape" fallback every other tab's *StorageDefaults function
// already uses (see e.g. blocks/music.js's processSongsStorageDefaults).
// Also migrates the ORIGINAL single-screen shape ({backgroundColor, cards})
// from before multiple screens existed into a one-screen "screens" list,
// so an existing project's already-built title screen isn't silently
// dropped the first time this loads under the new format.
export const processTitleScreenStorageDefaults = (storage) => {
  const data = storage.value;
  if (!data || (!Array.isArray(data.screens) && !Array.isArray(data.cards))) {
    const fresh = structuredClone(DEFAULT_TITLE_SCREEN_STORAGE);
    storage.value = fresh;
    return fresh;
  }
  if (!Array.isArray(data.screens)) {
    const migrated = {
      screens: [{
        id: 1,
        name: 'Title Screen 1',
        backgroundColor: data.backgroundColor || 0,
        cards: (data.cards || []).map(migrateCardFrames),
      }],
    };
    storage.value = migrated;
    return migrated;
  }
  if (!data.screens.length) {
    data.screens.push(defaultTitleScreenScreen(1));
  }
  // (Written back only when a card was changed: a new list every time made anything that reads it while the Title tab draws draw again.)
  data.screens.forEach((screen) => {
    const cards = screen.cards || [];
    const migrated = cards.map(migrateCardFrames);
    if (!screen.cards || migrated.some((card, index) => card !== cards[index])) screen.cards = migrated;
  });
  return data;
};

// Where a scrolling graphic starts: the row of the picture at the top of its window when the title screen begins (the card's scrollStart, from 0 to the rows of the
// picture less the window); 0 for a graphic that does not scroll.
export const titleScrollStartOf = (card) => {
  const windowRows = Number(card.scrollWindow) || 0;
  const height = cardFrameHeight(card);
  if (!(windowRows > 0 && windowRows < height)) return 0;
  return Math.max(0, Math.min(height - windowRows, Math.round(Number(card.scrollStart) || 0)));
};

// Whether the graphic of a "screenId:cardId" ref scrolls (has a window smaller than its picture), which is what a window height block works on.
export const titleScrollsHere = (ref) => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  return screens.some((screen) => (screen.cards || []).some((card) => `${screen.id}:${card.id}` === ref &&
    Number(card.scrollWindow) > 0 && Number(card.scrollWindow) < cardFrameHeight(card)));
};

// The graphics that start scrolled down, as "screenId:cardId" refs with their starting row.
export const resolveScrollStarts = () => {
  const {screens} = processTitleScreenStorageForBuild(useTitleScreenStorage());
  const starts = new Map();
  screens.forEach((screen) => (screen.cards || []).forEach((card) => {
    const start = titleScrollStartOf(card);
    if (start > 0) starts.set(`${screen.id}:${card.id}`, start);
  }));
  return starts;
};

// The pages some "Draw title screen" block of the code being built names (ids as strings), or null before any build: set by the generator's
// init (see titleScreenDrawUsed in generators/bbasic.js) from the blocks that make code.
let drawnTitleScreenIds = null;
export const setDrawnTitleScreenIds = (ids) => {
  drawnTitleScreenIds = ids ? new Set([...ids].map(String)) : null;
};

// The title screens as they are compiled: a page no "Draw title screen" block names is left out (it can not be shown), and so are the cards a
// card's eye button has hidden (card.hidden), so that they take no ROM, no kernel copy and no variables, and a block that names one does nothing
// (as with a deleted one). The Title tab and the dropdowns of the blocks still see every page and card.
export const processTitleScreenStorageForBuild = (storage) => {
  const data = processTitleScreenStorageDefaults(storage);
  const screens = drawnTitleScreenIds ? data.screens.filter((screen) => drawnTitleScreenIds.has(String(screen.id))) : data.screens;
  return {...data, screens: screens.map((screen) => ({...screen, cards: (screen.cards || []).filter((card) => !card.hidden)}))};
};

// Every screen's  id/name, for the "Draw title screen" block's
// dropdown field - re-read from storage every time the dropdown opens
// (rather than cached), the same "computed over localStorage isn't
// reactive" reasoning as background.js's  buildBackgroundOptions, so a
// renamed/added/deleted screen shows up without reloading the page. Values
// are the screen's stable id (as a string, matching Blockly's
// string-only field convention), not its display name, so a rename doesn't
// silently retarget every "Draw title screen" block that already pointed
// at it.
const buildTitleScreenOptions = () => {
  try {
    const {screens} = processTitleScreenStorageDefaults(useTitleScreenStorage());
    if (!screens.length) return [['No title screens', '']];
    return screens.map(({id, name}) => [name || `Title Screen ${id}`, `${id}`]);
  } catch (e) {
    console.error('Failed to list title screen options', e);
    return [['Error', '1']];
  }
};

cardOptions('titlescreen', buildTitleScreenOptions);

// Programmatic block definition (not defineBlocksWithJsonArray) - a JSON
// definition can only take a fixed list of dropdown options, but this one
// needs to rebuild its list from storage every time it's opened (see
// buildTitleScreenOptions above), the same reason background_select/
// background_set_select in blocks/background.js use a real FieldDropdown
// instead.
Blockly.Blocks['titlescreen_draw'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${TITLE_ICON} Draw title screen`)
        .appendField(new Blockly.FieldDropdown(buildTitleScreenOptions), 'SCREEN');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Draws the chosen Title Screen page. Call it every frame to keep it shown.');
  },
};

// Stops the Titlescreen Kernel from inside "Title screen update" and carries on with the regular
// game screen, without leaving the event (see generateGameLoopEvent in generators/bbasic.js).
Blockly.Blocks['titlescreen_end'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${TITLE_ICON} End title screen`);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Stops the Title Screen Kernel and shows the regular game screen from the next frame; the event keeps running. Blocks after this still run this frame. "Title screen start" turns the kernel back on. Only works inside "Title screen update".');
  },
};

// Blocks that run every frame while the Titlescreen Kernel draws (see generateGameLoopEvent in generators/bbasic.js), wherever the block is: for example in "Title screen
// start", after "Start title screen", which runs once.
Blockly.Blocks['titlescreen_while_showing'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${TITLE_ICON} While title screen is showing`);
    this.appendStatementInput('DO');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Runs the blocks inside every frame while the Titlescreen Kernel draws the title screen, and not after End title screen. Can go anywhere, for example in "Title screen start" after "Start title screen"; there, with an End title screen block in the project, the blocks after it wait and run once when the title screen ends.');
  },
};

// The other way round: starts the title screen again, so the Title Screen Kernel draws once more after "End title screen".
Blockly.Blocks['titlescreen_start'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${TITLE_ICON} Start title screen`);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Restarts the title screen: the kernel draws again, the title screen variables and flags are reset, and "Title screen start" runs again. Blocks after this do not run. Inside "Title screen start" it keeps the Titlescreen Kernel on for "Title screen update" (drawing the Draw title screen block that follows it) until "End title screen", so the game kernel does not run.');
  },
};

// The graphics (cards with pictures) of every title screen that pass the test, as dropdown
// options valued "screenId:cardId" (a card's id is only unique within its screen).
const buildCardOptions = (isWanted, emptyLabel) => () => {
  try {
    const {screens} = processTitleScreenStorageDefaults(useTitleScreenStorage());
    const options = [];
    screens.forEach((screen) => {
      (screen.cards || []).forEach((card) => {
        if (!isWanted(card)) return;
        const screenLabel = screen.name || `Title Screen ${screen.id}`;
        options.push([`${screenLabel} → ${card.type}${isSingleColorDoubleLine(card) ? ' single color' : ''} (ID:${card.id})`, `${screen.id}:${card.id}`]);
      });
    });
    return options.length ? options : [[emptyLabel, '']];
  } catch (e) {
    console.error('Failed to list title screen graphics', e);
    return [['Error', '']];
  }
};
const buildBoxCardOptions = buildCardOptions(
    (card) => (TITLE_SCREEN_KERNEL_TYPES[card.type] || {}).width === 48, 'No 48-wide graphics');
const buildColorCardOptions = buildCardOptions(isSingleColorTitleCard, 'No single-color graphics');
const buildFadeCardOptions = buildCardOptions((card) => isSingleColorTitleCard(card) || card.type === '48x2',
    'No single-color or 48x2 graphics');
const buildFrameCardOptions = buildCardOptions((card) => isCardAnimated(card), 'No graphics with more than one frame');

[buildBoxCardOptions, buildColorCardOptions, buildFadeCardOptions, buildFrameCardOptions].forEach((builder) => cardOptions('titlecard', builder));

// Changes a single-color graphic's color while the title screen runs (48x1, and a 48x2 or 96x2 that is single color).
Blockly.Blocks['titlescreen_card_color_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${TITLE_ICON} Set title screen graphic`)
        .appendField(new Blockly.FieldDropdown(buildColorCardOptions), 'CARD')
        .appendField('color to');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Changes the color of a single-color graphic (48x1, or single color 48x2 or 96x2) while the title screen shows. "Title screen start" resets it. Graphics with a color for every row keep the Title tab colors.');
  },
};

// Fades a single-color graphic's color (or a 48x2 graphic's row colors) to another over some frames, the way the Score, Text and Background fades work.
Blockly.Blocks['titlescreen_card_color_fade'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${TITLE_ICON} Fade title screen graphic`)
        .appendField(new Blockly.FieldDropdown(buildFadeCardOptions), 'CARD')
        .appendField('color to');
    this.appendValueInput('FRAMES')
        .setCheck('Number')
        .appendField('over');
    this.appendDummyInput().appendField('frames');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Fades a graphic\'s color toward the given color over about that many frames. It keeps going by itself once started; "Title screen start" resets it. A 48x2 graphic with a color for every row fades from its first frame\'s row colors and needs a color picker block and a typed-in number of frames.');
  },
};

// The box behind a 48-wide graphic (the Title tab's "Box behind the picture"), changed while the title
// screen runs.
Blockly.Blocks['titlescreen_box_set'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${TITLE_ICON} Set title screen graphic`)
        .appendField(new Blockly.FieldDropdown(buildBoxCardOptions), 'CARD')
        .appendField('picture background to')
        .appendField(new Blockly.FieldDropdown([
          ['behind the picture', 'fit'], ['off', 'off'], ['the full width', 'full']]), 'MODE');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Shows or hides the area behind a 48-wide graphic (the Title tab\'s "Picture background"): right behind the picture, off, or across the screen. "Title screen start" resets it.');
  },
};

Blockly.Blocks['titlescreen_box_color_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${TITLE_ICON} Set title screen graphic`)
        .appendField(new Blockly.FieldDropdown(buildBoxCardOptions), 'CARD')
        .appendField('picture background color to');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Changes the color of the area behind a 48-wide graphic. Only shows where the picture background is on. "Title screen start" resets it.');
  },
};

// What an animation does after the frame a block sets it to: go round again, or stop on the last frame.
const PLAYBACK_OPTIONS = [['loop', 'loop'], ['play once', 'once']];

// Jumps a graphic with several frames to one of them.
Blockly.Blocks['titlescreen_card_frame_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${TITLE_ICON} Set title screen graphic`)
        .appendField(new Blockly.FieldDropdown(buildFrameCardOptions), 'CARD')
        .appendField('to frame');
    this.appendDummyInput()
        .appendField('hold it')
        .appendField(new Blockly.FieldCheckbox('FALSE'), 'HOLD')
        .appendField('then')
        .appendField(new Blockly.FieldDropdown(PLAYBACK_OPTIONS), 'PLAYBACK');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Jumps a multi-frame graphic to the chosen frame (0 is the first). "Hold it" off keeps playing from that frame; on, it stays there until another block with it off or "Title screen start". "Then": "loop" keeps playing, "play once" stops on the last frame.');
  },
};

// Starts a graphic's animation from its beginning (or, in reverse, from its last frame).
Blockly.Blocks['titlescreen_card_animate'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${TITLE_ICON} Animate title screen graphic`)
        .appendField(new Blockly.FieldDropdown(buildFrameCardOptions), 'CARD')
        .appendField(new Blockly.FieldDropdown([['forward', 'forward'], ['in reverse', 'reverse']]), 'DIRECTION')
        .appendField('then')
        .appendField(new Blockly.FieldDropdown(PLAYBACK_OPTIONS), 'PLAYBACK');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Starts a multi-frame graphic\'s animation from the beginning, forward or in reverse, and releases a hold. "Then": "loop" goes round again, "play once" stays on the last frame reached.');
  },
};

// Overrides the background color of the title screen page being drawn.
Blockly.Blocks['titlescreen_bg_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${TITLE_ICON} Set title screen background color to`);
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Changes the title screen background color on every page, replacing the page colors. "Reset title screen background color" and "Title screen start" restore them.');
  },
};

Blockly.Blocks['titlescreen_bg_reset'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${TITLE_ICON} Reset title screen background color`);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Restores the background colors chosen for each page on the Title tab.');
  },
};

// Every card, across every screen, whose "Window height (scrolling)"
// field is set smaller than one frame's height - only those actually get a
// runtime scroll-offset byte at all (see buildCardDataAsm's
// "ifconst"-gated declaration), so a card that isn't scrolling has nothing
// for this block to target. Compared against cardFrameHeight (one frame),
// not the card's full stacked height - a card with multiple frames still
// scrolls WITHIN whichever frame is currently showing (see
// generateTitleScreenAnimationChecks' comment in generators/bbasic/
// titlescreen.js), not through its stacked frames, which already advance on
// theirs. Value is "screenId:cardId" (a card's id is only unique
// within its screen - see handleAddCard's getMaxId), parsed back apart
// by the generator (see generators/bbasic/titlescreen.js's
// titlescreen_scroll_set).
const buildScrollableCardOptions = () => {
  try {
    const {screens} = processTitleScreenStorageDefaults(useTitleScreenStorage());
    const options = [];
    screens.forEach((screen) => {
      (screen.cards || []).forEach((card) => {
        const height = cardFrameHeight(card);
        const scrollWindow = Number(card.scrollWindow) || 0;
        if (!(scrollWindow > 0 && scrollWindow < height)) return;
        const screenLabel = screen.name || `Title Screen ${screen.id}`;
        options.push([`${screenLabel} → ${card.type}${isSingleColorDoubleLine(card) ? ' single color' : ''} (ID:${card.id})`, `${screen.id}:${card.id}`]);
      });
    });
    if (!options.length) return [['No scrolling graphics configured', '']];
    return options;
  } catch (e) {
    console.error('Failed to list scrollable title screen graphics', e);
    return [['Error', '']];
  }
};

cardOptions('titlecard', buildScrollableCardOptions);

Blockly.Blocks['titlescreen_scroll_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${TITLE_ICON} Set title screen scroll position of`)
        .appendField(new Blockly.FieldDropdown(buildScrollableCardOptions), 'CARD')
        .appendField('to');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Scrolls a graphic whose "Window height" is smaller than its frame: 0 shows the top rows, higher values scroll down. Animation frames keep playing. Only graphics with scrolling enabled are listed.');
  },
};

Blockly.Blocks['titlescreen_window_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${TITLE_ICON} Set title screen graphic`)
        .appendField(new Blockly.FieldDropdown(buildScrollableCardOptions), 'CARD')
        .appendField('window height to');
    this.appendDummyInput().appendField('rows');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Changes how many rows a scrolling graphic shows (1 to one frame\'s height) and keeps its top row; the scroll position moves up if the window would pass the bottom. Graphics below move with it. Needs a "Window height" smaller than the picture; costs a byte of memory and a few bytes of code.');
  },
};

Blockly.Blocks['titlescreen_scroll_by'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${TITLE_ICON} Scroll title screen graphic`)
        .appendField(new Blockly.FieldDropdown(buildScrollableCardOptions), 'CARD')
        .appendField(new Blockly.FieldDropdown([['Up', 'up'], ['Down', 'down']]), 'DIRECTION')
        .appendField('by');
    this.appendDummyInput()
        .appendField('stop at edge')
        .appendField(new Blockly.FieldCheckbox('TRUE'), 'STOP');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Moves a scrolling graphic up or down by the given rows. With "stop at edge" on, it stops when the graphic\'s top or bottom reaches the window\'s; with several animation frames the edge is the current frame\'s.');
  },
};

// Runs its blocks each time a title screen graphic's animation reaches its end (every time round when it
// loops, once when it plays once), the way "When animation finishes" does for a sprite.
Blockly.Blocks['titlescreen_animation_finished'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${TITLE_ICON} When title screen graphic`)
        .appendField(new Blockly.FieldDropdown(buildFrameCardOptions), 'CARD')
        .appendField('animation finishes');
    this.appendStatementInput('DO');
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Runs once each time a multi-frame graphic finishes its animation: every loop, or once if it plays once.');
  },
};

Blockly.Blocks['titlescreen_scroll_edge_reached'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${TITLE_ICON} When title screen scroll of`)
        .appendField(new Blockly.FieldDropdown(buildScrollableCardOptions), 'CARD')
        .appendField('reaches the')
        .appendField(new Blockly.FieldDropdown([['Top', 'top'], ['Bottom', 'bottom']]), 'EDGE');
    this.appendStatementInput('DO');
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Runs once each time a "Scroll title screen graphic" block with "stop at edge" on lands on an edge. Setting the position directly does not count.');
  },
};

// Frame number is a plain 0-based index into the chosen Player 0/1
// animation, same numbering PlayerNFrame/the animation frame list itself
// already use - the generator (titlescreen.js's  titlescreen_player_
// frame_set) converts that into the raw byte offset bmp_playerN_index
// actually expects, using that animation's  per-frame height (baked in
// at compile time), so this block never needs to know that detail. Not
// gated behind "does a player card exist" the way buildScrollableCardOptions
// gates its  dropdown - there's only ever one Player 0 and one Player 1
// slot project-wide (see MAX_PLAYER_CARDS), so a plain fixed dropdown is
// enough; the generator itself falls back to a no-op rem if no "player"
// card has actually been added on the Title tab yet.
Blockly.Blocks['titlescreen_player_frame_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${TITLE_ICON} Set title screen player`)
        .appendField(new Blockly.FieldDropdown([['0', '0'], ['1', '1']]), 'PLAYER')
        .appendField('sprite frame to');
    this.appendDummyInput()
        .appendField('then')
        .appendField(new Blockly.FieldDropdown(PLAYBACK_OPTIONS), 'PLAYBACK');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(TITLESCREEN_COLOR);
    this.setTooltip('Jumps the Title tab\'s player sprite to a frame of its Player 0/1 animation (0 is the first; with cards on several pages, the drawn page\'s). The animation then carries on: "loop" keeps playing, "play once" stops on the last frame. A one-frame animation stays. Position it with the "Player 0/1 set X/Y" blocks.');
  },
};
