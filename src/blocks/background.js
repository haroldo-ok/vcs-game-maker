'use strict';

import {superchipOn} from '../utils/superchip';
import * as Blockly from 'blockly/core';
import {registerExtension, numberDefaultsExtension} from './extension';

import {useBackgroundsStorage, useConfigurationStorage} from '../hooks/project';
import {cardOptions} from '../utils/card-refs';
import {pfWidthOf, pfIsWide, resizePixelColumns} from '../utils/pxe';
import {playfieldToMatrix} from '../utils/pixels';
import {is7800, projectIs7800} from '../utils/console';
import {spriteOptionsWithPool} from './sprite-pool';
import {rainbowRangeArgs} from './rainbow-colors';
import {BACKGROUND_ICON, COLOR_ICON, CHECKBOX_CHECKED_ICON, CHECKBOX_CLEAR_ICON, FLIP_ICON, BACKGROUND_PFSCROLL_LEFT_ICON, BACKGROUND_PFSCROLL_RIGHT_ICON, BACKGROUND_PFSCROLL_UP_ICON, BACKGROUND_PFSCROLL_DOWN_ICON, BACKGROUND_PFSCROLL_DOWN2X_ICON, BACKGROUND_PFSCROLL_UP2X_ICON, MISSILE_ICON, BALL_ICON} from './icon';

const BACKGROUND_COLOR = '#ffa500';
// The sprites a "Find playfield pixel collided with" block can look at: the players (under DPC+ the virtual sprites and the pool sprite too), the missiles, the ball.
const COLLISION_PIXEL_SPRITE_OPTIONS = spriteOptionsWithPool([
  [MISSILE_ICON + ' Missile 0', 'missile0'],
  [MISSILE_ICON + ' Missile 1', 'missile1'],
  [BALL_ICON + ' Ball', 'ball'],
]);

// background_fade_to (see generators/bbasic/background.js) is a fire-and-
// forget TRIGGER, not a "call every frame yourself" block - it writes its
// target/pace once, and a per-frame check spliced into commongamelogic (see
// generateBackgroundFadeChecks) does the actual stepping from then on,
// exactly like sound effect fades (generateEnvelopeChecks in generators/
// bbasic/soundfx.js) and music event watches (generateMusicChecks) already
// do. This matters because a fade triggered from inside an "if" block (e.g.
// "if joystick fire") only has its trigger code re-run while that
// condition holds - a single brief tap wouldn't re-enter it on later
// frames, so an earlier "advance one step per call" design silently stalled
// after one step once nested that way (confirmed as a real bug: the fade
// only ever completed when its trigger sat unconditionally at the main
// loop's top level, re-running it every frame by construction).
//
// FADE_STEPS is fixed at 4, not user-choosable - see its  comment below
// for why.
//
// One set of dev vars per target register (COLUBK/COLUPF), only reserved
// when a fade block actually targets that register:
//  - backgroundFadeTimerVarName: frames remaining until the next brightness
//    step, reloaded from backgroundFadePaceVarName each time it fires.
//  - backgroundFadePaceVarName: the reload value itself (frames requested /
//    FADE_STEPS) - stored rather than recomputed each frame, since it
//    depends on the FRAMES input, which can be an arbitrary runtime
//    expression, not just a compile-time constant.
//  - backgroundFadeTargetVarName: the full target color byte (hue in bits
//    7-4, target brightness in bits 3-1) - stored rather than reading the
//    trigger block's  VALUE input again later, since the check runs from
//    a single shared function with no block of its  to read an input
//    from.
// backgroundFadeIncrementVarName isn't needed either, for the same reason
// FADE_STEPS is fixed: with only one possible step count project-wide,
// every fade on a given register shares the exact same brightness
// increment, so it can be baked into generateBackgroundFadeChecks as a
// literal instead of costing its  dev var.
// The brightness itself isn't tracked in its  dev var at all - it's read
// fresh from the live shadow color variable (backgroundrealcolor/
// playfieldrealcolor) every check instead, specifically to avoid a real bug
// an earlier version of this had: a separate brightness tracker defaulting
// to 0 made a "fade down"-only block snap straight to black on its very
// first call, regardless of whatever color was actually on screen.
// Generalized past just COLUBK/COLUPF - scorecolor (score.js's
// score_fade_to) and TextColor (text-minikernel.js's
// text_minikernel_fade_to) share this exact same stepping mechanism, since
// they're ordinary Atari color bytes with the identical hue/brightness
// nibble layout. Unlike COLUBK/COLUPF, neither needs a separate "shadow"
// variable (see generateBackgroundFadeChecks'  targetShadowVar comment in
// generators/bbasic/background.js) - nothing else overwrites scorecolor or
// TextColor every frame the way the score/text drawing routines overwrite
// COLUBK/COLUPF, so the real variable itself doubles as its  shadow.
// player0realcolor/player1realcolor (sprites.js's  sprite_player_fade_to)
// share this same mechanism too, feeding COLUP0/COLUP1 - see
// generateBackgroundFadeChecks'  isShadowedRegister check for why these
// two DO need nameDB_ resolution (like COLUBK/COLUPF), unlike scorecolor/
// TextColor. Fading either one also fades that player's  missile
// (missile0/missile1) for free: real 2600 hardware has no separate missile
// color register at all - missile0 always draws in COLUP0, missile1 in
// COLUP1, the exact same registers Player 0/1's  color already lives in.
const FADE_TAG_BY_VAR = {
  COLUBK: 'bg', COLUPF: 'pf', scorecolor: 'score', TextColor: 'text',
  player0realcolor: 'p0', player1realcolor: 'p1',
};
const fadeTag = (rawVar) => FADE_TAG_BY_VAR[rawVar] || rawVar;
export const backgroundFadeTimerVarName = (rawVar) => `${fadeTag(rawVar)}FadeTimer`;
export const backgroundFadePaceVarName = (rawVar) => `${fadeTag(rawVar)}FadePace`;
export const backgroundFadeTargetVarName = (rawVar) => `${fadeTag(rawVar)}FadeTarget`;

// State of "Fade playfield rows from color to playfield colors" (see that
// block): Step 0-4 is which prebuilt row-color table is showing (255 = idle),
// Timer/Pace count the frames per step, Start picks which fade-from color's
// tables are used, Bg is the background currently loaded.
export const backgroundRowFadeVarName = (part) => `bgRowFade${part}`;
// The state of the multicolor fade of each kind of row colors: 'pf' (the playfield's, which also holds the fade of rows from a
// color) and 'bk' (the background's, DPC+).
export const multicolorFadeVarName = (kind, part) => kind === 'bk' ? `bgBkFade${part}` : backgroundRowFadeVarName(part);
export const ROW_FADE_IDLE_STEP = 255;
// The fade-from color has to be a plain color picker block (a constant), since
// every step's row colors are built into the ROM ahead of time.
export const rowFadeStartColor = (block) => {
  const target = block.getInputTargetBlock('VALUE');
  return target && target.type === 'color_get' ? (parseInt(target.getFieldValue('COLOR')) || 0) & 0xFE : 0;
};

// Fixed at 4 (not a user-choosable STEPS dropdown, as an earlier version of
// this had) specifically because 4 is a power of 2: "frames / 4" always
// compiles to a cheap bit-shift, never the real "jsr div8" subroutine call
// a non-power-of-2 divisor (3, 5, 6, 7) needs (see generateDivMul's
// comment in generators/bbasic.js). That call is only safe from wherever
// div_mul.asm itself got inlined (always bank 1) - fine from
// generateBackgroundFadeChecks (always in commongamelogic, never
// relocated), but NOT fine from this block's  trigger, which lives
// wherever the user's  blocks place it, potentially a relocated event
// bank in a larger project. Confirmed as a real bug: a large enough
// project to relocate an event crashed (a stray audio tone, i.e. a
// runaway program counter) specifically whenever a non-power-of-2 STEPS
// was chosen. 4 is also the highest step count that's actually distinct
// from lower ones on this hardware (see FADE_STEPS's  increment-math
// comment in generators/bbasic/background.js) - 5, 6, and 7 all produced
// the exact same result as 4 anyway, so fixing it there costs nothing.
export const FADE_STEPS = 4;

// One shared byte covers both the "fade finished" watch flags AND the "fade
// currently active" flags for up to four fadeable registers at once - 8 bits
// total (up to 4 registers x 1 for "finished", plus up to 4 registers x 1
// for "active"), filling a byte exactly, so fixed bits are simpler than the
// Music tab's  pooled/overflow allocation (built for open-ended,
// user-defined watch counts) and never need more logic than a second byte
// once a 5th+ register needs the same machinery. COLUBK/COLUPF/scorecolor/
// TextColor fill the first byte exactly; player0realcolor/player1realcolor
// (sprites.js's  sprite_player_fade_to) get their  second byte
// (FADE_FLAGS_BYTE_BY_VAR/FADE_FLAGS_REGISTER_GROUPS below), since the first
// one has no bits left to spare.
// "Finished" fires regardless of which way the fade was moving (brightening
// or dimming) - background_fade_finished used to have its  DIRECTION
// dropdown splitting this by direction, but that meant a project reacting
// to "this fade is done" regardless of which way it happened to go needed
// two near-identical watch blocks wired to the same DO stack; removed in
// favor of one flag per register that fires on either direction's
// completion. The "active" bits are what the per-frame check
// (generateBackgroundFadeChecks) reads to know whether a register has an
// in-progress fade to keep stepping at all - set once by the matching
// trigger block's  code (background_fade_to/score_fade_to/
// text_minikernel_fade_to/sprite_player_fade_to), cleared once the check
// steps the color onto its exact target.
const FADE_FLAGS_BYTE_BY_VAR = {
  COLUBK: 1, COLUPF: 1, scorecolor: 1, TextColor: 1,
  player0realcolor: 2, player1realcolor: 2,
};
export const fadeFlagsVarName = (rawVar) => FADE_FLAGS_BYTE_BY_VAR[rawVar] === 2 ? 'fadeFlags2' : 'fadeFlags';
// Which registers share each of fadeFlagsVarName's  two possible bytes -
// read by bbasic.js's  init() to decide which byte(s) actually need
// reserving for a given project (a project fading only Player colors never
// pays for the Background/Score/Text byte, and vice versa).
export const FADE_FLAGS_REGISTER_GROUPS = [
  ['COLUBK', 'COLUPF', 'scorecolor', 'TextColor'],
  ['player0realcolor', 'player1realcolor'],
];
// Scratch storage for background_get_pixel's  X/Y, ONLY when a non-bare
// expression (e.g. "xCycle - 1") is plugged into one of its sockets (see
// generators/bbasic/background.js) - pfread()'s  arguments can't contain
// an operator, so an expression has to be computed somewhere before it's
// passed in. temp1/temp2 look like the obvious scratch spot (used exactly
// that way everywhere else in this codebase), but are NOT safe here: bB's
// "function" feature passes its arguments through temp1-temp6 directly
// (see generators/bbasic/function.js's  comment) with no other stack or
// register file, so a background_get_pixel block used inside a function
// body could be silently overwriting that function's  live parameter(s)
// out from under it the moment this runs - confirmed directly as a real
// bug (a project's  custom function calling this went from "won't
// compile" to "resets the console the moment it runs" once temp1/temp2
// were reused this way). Two dedicated dev vars sidestep that entirely,
// at the cost of reserving them (see reserveMusicDevVars's  sibling in
// bbasic.js) only for a project that actually uses this block at all.
export const backgroundGetPixelXVarName = () => 'bgGetPixelX';
export const backgroundGetPixelYVarName = () => 'bgGetPixelY';
// background_collision_pixel's  result vars (see generators/bbasic/
// background.js) - same reserveDevVarRW/pfread()-argument-safety reasoning
// as backgroundGetPixelXVarName/YVarName above, just always used (this
// block never has a cheaper temp1-temp6 fallback path to begin with, so
// there's no "only when nested in a function" condition to gate on).
// The one variable "Playfield area ... is clear" needs: the left column its scan restarts from on every row.
export const areaClearLeftVarName = () => 'areaClearLeft';
export const collisionPixelColumnVarName = () => 'collisionPixelColumn';
export const collisionPixelRowVarName = () => 'collisionPixelRow';
// Pure internal scratch for the "nudged by one cell" candidates the
// generator checks alongside the exact column/row before committing a
// final result into the two vars above - never read back by any getter
// block, but still needs a real reserved var (not temp1-temp6, same
// reasoning as the pair above) since it's a bare pfread() argument too.
export const collisionPixelNudgedColumnVarName = () => 'collisionPixelColumn2';
export const collisionPixelNudgedRowVarName = () => 'collisionPixelRow2';
// Bits 0-3: one "finished" bit per fadeable register (fires on either fade
// direction's  completion - see fadeFlagsVarName's
// comment). Bits 4-7: the matching "active" bit for that same register
// (FADE_ACTIVE_BIT_BY_VAR below) - always exactly 4 apart from its
// "finished" bit, which is what backgroundFadeFinishedBit derives from
// rather than keeping a second, parallel map in sync by hand. Player0/
// player1 reuse the exact same 0-3/4-7 layout, just within their byte
// (fadeFlagsVarName('player0realcolor') !== fadeFlagsVarName('COLUBK')) -
// bit numbers can safely repeat across the two bytes.
const FADE_ACTIVE_BIT_BY_VAR = {
  COLUBK: 4, COLUPF: 5, scorecolor: 6, TextColor: 7,
  player0realcolor: 4, player1realcolor: 5,
};
export const fadeActiveBit = (rawVar) => FADE_ACTIVE_BIT_BY_VAR[rawVar];
export const backgroundFadeFinishedBit = (rawVar) => FADE_ACTIVE_BIT_BY_VAR[rawVar] - 4;

// Every register some "finished fading" watch block in the project actually
// watches - background_fade_finished (Background/Playfield), score_fade_
// finished (Score), or text_minikernel_fade_finished (Text) - all three
// work identically, just targeting a different register, and all three
// share this exact same resolution/bit/flag machinery. A plain Set, since
// there are only 4 possible registers and each is either watched or not (no
// dedup/index-assignment step needed the way the Music tab's  open-ended
// watches require). Read by both the matching trigger block's  per-frame
// check (to decide whether to bother setting a bit nothing is watching) and
// the watch block itself (to know which bit to check-and-clear) - see
// resolveVar's  callers in generators/bbasic/background.js.
export const backgroundFadeWatchKey = (rawVar) => rawVar;
// score_fade_finished/text_minikernel_fade_finished have no VAR dropdown
// (same reasoning as score_fade_to/text_minikernel_fade_to - see
// their  comments: there's only one possible score/text color register,
// so offering a choice would be pointless) - only background_fade_finished/
// sprite_player_fade_finished (Player 0/Player 1) actually read one.
const FADE_FINISHED_RAW_VAR_BY_TYPE = {
  background_fade_finished: (block) => block.getFieldValue('VAR'),
  score_fade_finished: () => 'scorecolor',
  text_minikernel_fade_finished: () => 'TextColor',
  sprite_player_fade_finished: (block) => block.getFieldValue('VAR'),
};
export const resolveBackgroundFadeFinishedWatches = (workspace) => {
  const watched = new Set();
  workspace.getAllBlocks(false).forEach((block) => {
    const rawVarFor = FADE_FINISHED_RAW_VAR_BY_TYPE[block.type];
    if (!rawVarFor) return;
    watched.add(backgroundFadeWatchKey(rawVarFor(block)));
  });
  return watched;
};

// Which backgrounds the project can ever switch to - read by generateBackgrounds
// (generators/bbasic.js) to leave a background nothing selects out of the ROM.
// A Set of background IDs, or null meaning "can't tell, keep every background":
// the Background select blocks name a background directly, but a background set
// from an arbitrary expression (a variable, a Data table lookup...) could be any
// of them. ID 1 is always included: the game starts on it (see bbasic.bb.hbs).
export const resolveUsedBackgroundIds = (workspace) => {
  const used = new Set([1]);
  let unsafe = false;
  workspace.getAllBlocks(false).forEach((block) => {
    // Blocks inside a disabled block (an event, an if...) are never generated either.
    if (!block.isEnabled() || block.getInheritedDisabled()) return;
    if (block.type === 'background_set_select') {
      const id = Number(block.getFieldValue('VAR'));
      if (Number.isInteger(id)) used.add(id);
      else unsafe = true;
    } else if (block.type === 'background_transition') {
      const id = Number(block.getFieldValue('VAR'));
      if (Number.isInteger(id)) used.add(id);
      else unsafe = true;
    } else if (block.type === 'background_set') {
      const value = block.getInputTargetBlock('VALUE');
      let id = NaN;
      if (value && value.type === 'background_select') id = Number(value.getFieldValue('VAR'));
      else if (value && value.type === 'math_number') id = Number(value.getFieldValue('NUM'));
      if (Number.isInteger(id)) used.add(id);
      else unsafe = true;
    }
  });
  return unsafe ? null : used;
};

// Every register some "is this fade active" block (background_fade_active
// OR sprite_player_fade_active) actually reads - either block reads
// fadeFlagsVarName's  active bit directly (see their generators in
// generators/bbasic/background.js and generators/bbasic/sprites.js), so
// whichever byte a given register lives in needs to be reserved even in the
// (unusual, but valid) case of a project checking "is this fade active" on
// a register that has no matching fade_to block - the check just
// always reads false then, same as a fade that was never triggered. Returns
// a Set of raw var names (not a plain boolean) so bbasic.js's  init() can
// tell which of fadeFlagsVarName's  two possible bytes each one needs.
const FADE_ACTIVE_CHECK_RAW_VAR_BY_TYPE = {
  background_fade_active: (block) => block.getFieldValue('VAR'),
  sprite_player_fade_active: (block) => block.getFieldValue('VAR'),
};
export const hasBackgroundFadeActiveChecks = (workspace) => {
  const found = new Set();
  workspace.getAllBlocks(false).forEach((block) => {
    const rawVarFor = FADE_ACTIVE_CHECK_RAW_VAR_BY_TYPE[block.type];
    if (rawVarFor) found.add(rawVarFor(block));
  });
  return found;
};

// Default color byte for a playfield row when per-row colors (pfcolors) are
// enabled: $0E, the same light grey the playfield uses by default, so switching
// the feature on doesn't visibly change an untouched background.
export const DEFAULT_ROW_COLOR = 0x0E;
// Where nothing is drawn is black: the color of a background row (the DPC+ rows behind the playfield) nobody colored, and the screen's
// background color a project starts with.
export const DEFAULT_BK_ROW_COLOR = 0x00;

// Resets an existing rowColors array back to DEFAULT_ROW_COLOR, one entry
// per row - shared by every tab's "clear colors" handler (Background,
// Sprites, Title screen) so they don't each redeclare the same map().
export const clearRowColors = (rowColors) => (rowColors || []).map(() => DEFAULT_ROW_COLOR);

// Row count used when Superchip RAM's higher-resolution playfield (pfres) is
// not enabled. This is the app's  established default, one row short of
// standard batari Basic's implicit pfres=12 (11 visible + 1 hidden scroll
// row); kept as-is so existing projects don't change shape.
export const DEFAULT_BACKGROUND_ROWS = 11;

// The editable/visible row count for the current configuration. Confirmed
// against a known-working reference program (compiled and run in the
// emulator) that pfres rows of playfield: data - not pfres-1 - render
// correctly, so the Superchip case uses pfres directly.
// The number of playfield rows on screen under DPC+, which has no Superchip RAM to set it with; it uses the DPC+
// setting, or, for a project that never set it, what the standard kernel it came from had.
export const dpcPlusPfresOf = (config) => {
  const cfg = config || {};
  if (Number(cfg.dpcPlusPfres) > 0) return Math.round(Number(cfg.dpcPlusPfres));
  // A project that never set it follows the standard kernel's settings it came from.
  const superchip = cfg.enableSuperchipStandard !== undefined ? cfg.enableSuperchipStandard : !!cfg.enableSuperchip;
  return superchip ? Math.max(1, Number(cfg.pfres) || 12) : 12;
};

// DPC+: a background can have its pfres set in the Background editor, the number of rows on screen; one that does not
// keeps the project's.
export const backgroundPfresOf = (background, config) => {
  const rows = Math.round(Number(background && background.pfres));
  // A background whose groups of columns have separate rows (groupPfres, see backgroundGroupPfres) counts as the most rows of its groups
  // (the finest resolution: the row colors have it, and so does the scroll's layout).
  const groups = background && background.groupPfres;
  if (config && config.kernel === 'dpcplus' && Array.isArray(groups) && groups.length === 4 && groups.every((value) => Math.round(Number(value)) > 0)) {
    return Math.min(192, Math.max(...groups.map((value) => Math.round(Number(value)))));
  }
  if (config && config.kernel === 'dpcplus' && rows > 0) return Math.min(192, rows);
  return dpcPlusPfresOf(config);
};

// DPC+ reads the playfield colors and the background colors through data separate fetchers, each with a separate row step, so a background can have
// a number of color rows apart from its playfield's rows: pfColorRows for the playfield colors, bkColorRows for the background colors (each one
// color for every scanline of picture height / rows, the rows of the pixels when the number is not set). The lists rowColors and bkRowColors have that many colors.
export const backgroundColorRows = (background, kind) => {
  const rows = Math.round(Number(background && background[kind === 'bk' ? 'bkColorRows' : 'pfColorRows']));
  return rows > 0 ? Math.min(255, rows) : ((background && background.pixels) || []).length;
};
export const backgroundHasColorRows = (background, kind) => Math.round(Number(background && background[kind === 'bk' ? 'bkColorRows' : 'pfColorRows'])) > 0;
// A list of row colors as the rows of another number of rows show it (each new row takes the color of the row at its middle).
export const colorsAtRows = (colors, rows) => ((!colors || !colors.length || colors.length === rows) ? colors :
  Array.from({length: rows}, (unused, i) => colors[Math.min(colors.length - 1, Math.floor((i + 0.5) * colors.length / rows))]));
// The same for a background whose color rows are separate: the colors at the rows of its pixels (the list as it is when the number is not set).
export const colorsAtPixelRows = (background, kind) => {
  const colors = kind === 'bk' ? background.bkRowColors : background.rowColors;
  return backgroundHasColorRows(background, kind) ? colorsAtRows(colors, (background.pixels || []).length) : colors;
};

// DPC+ draws the playfield as four groups of eight columns, each read by a data separate fetcher with a separate row step, so a background can
// give every group a number of separate rows (groupPfres: four numbers, the rows on screen of the columns 0 to 7, 8 to 15, 16 to 23 and
// 24 to 31). The pixel matrix of such a background is one matrix of the most rows: a group with fewer rows has them at the top of its columns
// and leaves the rest empty. Returns the four numbers (the background's pfres for each when it has none).
export const backgroundGroupPfres = (background, config) => {
  const base = backgroundPfresOf(background, config);
  const groups = background && background.groupPfres;
  // (The wide PXE playfields have the same step for every column, see PXE_WIDE_PF_MODE: no separate rows for a group.)
  if (!config || config.kernel !== 'dpcplus' || pfIsWide(config) || !Array.isArray(groups) || groups.length !== 4) return [base, base, base, base];
  return groups.map((rows) => {
    const n = Math.round(Number(rows));
    return n > 0 ? Math.min(192, n) : base;
  });
};

// Whether the groups of columns of a background have different numbers of rows.
export const backgroundHasGroups = (background, config) => {
  const rows = backgroundGroupPfres(background, config);
  return rows.some((value) => value !== rows[0]);
};

export const effectiveBackgroundRows = (config) => {
  const cfg = config || {};
  // DPC+ sets a number of playfield rows (the one extra row below the screen is counted in
  // backgroundDataRows, like without Superchip).
  if (cfg.kernel === 'dpcplus') return Math.max(1, dpcPlusPfresOf(cfg) - 1);
  return superchipOn(cfg) ? Math.max(1, Number(cfg.pfres) || DEFAULT_BACKGROUND_ROWS) :
    DEFAULT_BACKGROUND_ROWS;
};

// How many rows of playfield data a background holds: the visible rows plus,
// without Superchip RAM, the one extra row the standard kernel's playfield
// keeps below the 11 you can see (its implicit pfres is 12). It scrolls into
// view with pfscroll. With Superchip, pfres already counts that row.
export const backgroundDataRows = (config) =>
  effectiveBackgroundRows(config) + ((config && superchipOn(config)) ? 0 : 1);

// Pads every background's pixel matrix (and per-row colors, if set) up to
// targetRows. Used when the global playfield resolution (pfres) changes, since
// that setting reshapes every non-custom-height background's playfield RAM
// layout at once. Rows are never removed: a background with more rows than
// targetRows keeps them, and the extra rows become rows that scroll into view
// (see backgroundsWithOverflowRows), so lowering pfres cannot crop a scrolling
// background. A background the user has explicitly resized (via the pixel
// editor's "Set height" tool on the Background tab - see BackgroundEditor.vue's
// resize handler, which sets customHeight) is skipped entirely: it's meant to
// be taller than one screen's worth of rows on purpose (e.g. to hold extra rows
// a vertical scroll block will pan through later).
export const reflowBackgroundsToHeight = (backgroundsStorage, targetRows) => {
  const data = processBackgroundStorageDefaults(backgroundsStorage);
  const reflowRows = (rows, emptyRow) => {
    const next = rows.slice();
    while (next.length < targetRows) next.push(emptyRow());
    return next;
  };

  const backgrounds = data.backgrounds.map((background) => {
    if (background.customHeight) return background;
    if (background.pixels.length >= targetRows) return background;
    const width = background.pixels[0] ? background.pixels[0].length : 32;
    return {
      ...background,
      pixels: reflowRows(background.pixels, () => new Array(width).fill(0)),
      rowColors: background.rowColors ?
        reflowRows(background.rowColors, () => DEFAULT_ROW_COLOR) : background.rowColors,
    };
  });

  backgroundsStorage.value = {...data, backgrounds};
};

// Vertical scroll position tracking for background_scroll/background_
// scroll_position (see generators/bbasic.js's generateBackgrounds and
// generators/bbasic/background.js's background_scroll generator). Real bB
// pfscroll has no idea how tall a background's underlying data actually
// is - confirmed directly against public/bb19/includes/pf_scrolling.asm, it
// only ever ROTATES a fixed-size window of exactly pfres rows of live
// playfield RAM (12 if pfres isn't set) - rows beyond that have no RAM
// reserved for them at all and are never read by it. This app tracks the
// CURRENT background's vertical offset itself, in a dev var reset to 0 and
// recomputed to that background's max scroll distance every time
// newbackground changes (see generateBackgrounds), so a scroll block can
// tell whether it's already at the top/bottom of THIS background's real
// row count before calling pfscroll, and a "read scroll position" getter
// always reflects where the currently-shown background actually is. For a
// background taller than pfres (customHeight), this same tracked row also
// drives overwriting the one stale row of the live RAM window on every
// completed row-step (see the comment on backgroundScrollPacking below, and
// generateBackgroundScrollPatch in generators/bbasic.js) - pfscroll's
// rotate alone would otherwise just keep cycling the same rows forever.
// Horizontal (left/right) scrolling has no equivalent, since the standard
// kernel has a hard 32-column playfield width ceiling - there's no way for
// a background to be wider than what's already on screen, so there's no
// "edge" a horizontal scroll could ever reach.
export const backgroundScrollRowVarName = () => 'backgroundScrollRow';
export const backgroundScrollRowMaxVarName = () => 'backgroundScrollRowMax';

// Real pfscroll rotates the live playfield window in place - each completed
// row-step leaves exactly ONE row's worth of stale data behind, at the
// window's BOTTOM edge for the pfscroll direction that advances the
// background and at its TOP edge for the other (byte-level trace of
// public/bb19/includes/pf_scrolling.asm, and std_kernel.asm reads slot 0 as
// screen row 0). generateBackgroundScrollPatch's shared subroutine overwrites
// just that one row's 4 bytes from the active background's table.
//
// When any background overflows the window, that whole feature runs on ONE
// reserved variable (backgroundScrollRowVarName, packed - see
// backgroundScrollPacking) plus bB's scratch variables:
//  - temp5 = what the shared subroutine should do: a window slot to
//    overwrite (0 .. visibleRows-1), 255 = load the whole first window (once,
//    at background-switch time), or 254 = just return the active background's
//    furthest scroll row (its row count minus the visible rows) in temp6,
//    looked up from ROM instead of kept in RAM.
//  - temp3 = the absolute row of the full background (0-based) to copy into
//    that slot.
// Those are only live between a scroll block setting them and its gosub in
// the same frame (nothing in between touches temp3-temp6; the bankswitch
// trampoline only uses temp7), so they need no reserved storage at all.
// Writing only the one stale row instead of the whole window is ~25x less
// work per row-step, which matters on Superchip RAM (slow, separate
// read/write windows).

// backgroundScrollRowVarName holds TWO fields in overflow mode: the window's
// top row in the low rowBits bits and the active background's index (which
// background's table to read) in the remaining high bits - the index is set
// once when a background is switched in and the row only ever changes by
// whole row-steps, so one byte carries both. rowBits is sized to the tallest
// background in the project (at most 64 rows, the data-table ceiling, = 6
// bits), which leaves room for 2^(8-rowBits) backgrounds (4 at 33-64 rows, 8
// at 17-32, ...). A project with more backgrounds than that simply doesn't
// pack: the row variable then holds the whole byte (rowMask 255, no index
// bits) and the index lives in a separate variable,
// backgroundScrollActiveVarName, instead - one extra byte only for projects
// that need it, never a cap on how many backgrounds can scroll.
export const backgroundScrollPacking = (backgrounds) => {
  const rowCounts = (backgrounds || []).map(({pixels}) => (pixels ? pixels.length : 0));
  const maxRows = Math.max(2, ...rowCounts);
  const rowBits = Math.min(7, Math.ceil(Math.log2(maxRows)));
  const packed = (backgrounds || []).length <= (1 << (8 - rowBits));
  if (!packed) {
    return {packed, rowBits: 8, rowMask: 255, indexMask: 0, indexStep: 0};
  }
  return {
    packed,
    rowBits,
    rowMask: (1 << rowBits) - 1,
    indexMask: 255 - ((1 << rowBits) - 1),
    indexStep: 1 << rowBits,
  };
};

// One byte of edge flags for background_scroll_edge_reached watches: bit 0 =
// the top was just reached, bit 1 = the bottom was. background_scroll sets a
// bit when a row-step lands on that edge; the watch block clears it as it runs.
export const backgroundScrollEdgeFlagsVarName = () => 'backgroundScrollEdgeFlags';
export const BACKGROUND_SCROLL_EDGE_BITS = {top: 0, bottom: 1};

// The background that a "Playfield transition" block is scrolling in: 0 = none, else the background's index + 1 (+ 128 when its rows
// come in from the top, scrolling Down). backgroundTransitionCount is how many of its rows have come into the window so far; when it
// has filled the window the target becomes the background showing (see the transition mode of bgscrollpatch).
export const backgroundTransitionVarName = () => 'backgroundTransition';
export const backgroundTransitionCountVarName = () => 'backgroundTransitionCount';

// A requested starting row (+1, so 0 means "none") from background_scroll_set_row,
// waiting for the next background load to apply it - see that block's
// generator and the full-load mode of the bgscrollpatch routine. Only reserved
// for a project with a background taller than the visible window.
export const backgroundScrollStartVarName = () => 'backgroundScrollStart';

// How many pixels pfscroll has turned the rows left, round the 32 of a row (Left adds one, Right takes one away), for "Reset playfield scroll" on
// the standard kernel: the reset turns them back (see background_scroll_reset).
export const backgroundScrollShiftVarName = () => 'backgroundScrollShift';
// How far pfscroll has turned the playfield memory of DPC+ and PXE (the sum of what it was given, round 256), for "Reset playfield scroll"
// when the tall scroll is not used: one for the picture (with the colors that go with it) and one for the scroll blocks that move only the colors.
export const dpcPlusPlainScrollVarName = () => '_dpcPlainScroll';
export const dpcPlusPlainColorScrollVarName = () => '_dpcPlainColorScroll';

// Holds the active background's index only for a project too big to pack it
// into backgroundScrollRowVarName's high bits - see backgroundScrollPacking.
export const backgroundScrollActiveVarName = () => 'backgroundScrollActive';

// Real batari Basic pfscroll up/down moves by ONE SCANLINE per call, not
// one logical playfield row (confirmed directly against
// public/bb19/includes/pf_scrolling.asm: it accumulates into the kernel's
// "playfieldpos" every call, only actually rotating a row once that
// reaches pfRowDivisorFor(config)'s row height, then resets) - a real
// reported bug otherwise, since backgroundScrollRowVarName used to
// increment once per CALL regardless, making "stop at edge" trigger
// roughly pfRowDivisorFor-times too early (confirmed against the
// background_scroll generator in generators/bbasic/background.js, which
// used to treat every call as a full row). This dev var is background_
// scroll's parallel scanline accumulator - not a read of the kernel's
// real sub-row counter (ambiguous to read back - see that generator's
// comment) - incremented by the same 1 (single) or 2 (2x) scanlines
// pfscroll itself steps by, reset the same way, so backgroundScrollRow
// only ever advances once a real row has genuinely completed.
//
// Only used for a background that does NOT overflow the live window - once
// any background in the project does, background_scroll detects a completed
// row-step by reading the kernel's "playfieldpos" right after the pfscroll
// call instead (pfscroll resets it to a known value exactly when it wraps),
// so this shadow accumulator is no longer needed there.
export const backgroundScrollSubRowVarName = () => 'backgroundScrollSubRow';

// Every background whose row count overflows the live playfield RAM
// window (pixels.length > visibleRows) - these are the only ones
// generateBackgrounds needs to cap its literal "playfield:" block for (see
// that function's comment - the uncapped rows have no RAM reserved for them
// at all and would otherwise overwrite whatever happens to sit right after
// the playfield RAM window at boot/background-switch time, a real silent
// memory-corruption risk confirmed directly against 2600basic.h's
// playfield/pfwidth addressing). Also used as the project-wide switch
// deciding whether background_scroll needs the packed-row patching at all
// (see backgroundScrollPacking's comment) - once ANY background overflows,
// generateBackgroundScrollPatch builds a table for EVERY background in the
// project (not just the overflowing ones), so the shared routine has
// something to read from no matter which background happens to be active
// when a scroll block runs.
export const backgroundsWithOverflowRows = (backgrounds, visibleRows) =>
  (backgrounds || []).filter(({pixels}) => pixels && pixels.length > visibleRows);

// Shared by generators/bbasic.js's generateBackgroundScrollPatch (which
// registers the body under this name into Blockly.BBasic.subroutines, so it
// rides the same bank-relocation machinery as a user-defined subroutine - see
// getSubroutineBank - instead of being permanently stuck in bank 1) and
// generators/bbasic/background.js's background_scroll generator (which needs
// the same name to resolve its gosub's bank-jump suffix via that same
// getSubroutineBank call).
export const BACKGROUND_SCROLL_PATCH_SUBROUTINE_NAME = 'bgscrollpatch';

// "Playfield scroll" with "scroll playfield colors" checked: the row colors
// scroll along with the pixels. The kernel reads each row's color through a
// pointer (pfcolortable) into a ROM table with one entry every 4 bytes, so
// scrolling a row just moves that pointer 4 bytes: each background gets a separate
// longer, page-aligned table (see generateBackgroundColorScrollTables in
// generators/bbasic.js) and this subroutine points the kernel at the part of it
// for the current scroll offset. bgColorBg is the loaded background's index and
// bgColorOffset the number of rows its colors are scrolled by.
export const BACKGROUND_COLOR_SCROLL_SUBROUTINE_NAME = 'bgcolorscroll';
export const backgroundColorBgVarName = () => 'bgColorBg';
export const backgroundColorOffsetVarName = () => 'bgColorOffset';

const BACKGROUND_PFPIXEL_OPTIONS = [
  [`${CHECKBOX_CHECKED_ICON} Set`, 'on'],
  [`${CHECKBOX_CLEAR_ICON} Clear`, 'off'],
  [`${FLIP_ICON} Flip`, 'flip'],
];

// (How the Draw blocks draw: see generators/bbasic/pf-draw.js.)
const DRAW_QUEUE_TOOLTIP = 'Drawn at the end of the frame, over several frames if big, in the order the Draw blocks ran.';

const BACKGROUND_FILL_OPTIONS = [
  [`${CHECKBOX_CHECKED_ICON} Fill`, 'on'],
  [`${CHECKBOX_CLEAR_ICON} Erase`, 'off'],
];

const BACKGROUND_LINE_DIRECTION_OPTIONS = [
  [`Horizontally`, 'pfhline'],
  [`Vertically`, 'pfvline'],
];

// Up first (not Left) - a plain field_dropdown's default selected value
// is always whichever option is FIRST in this list (FieldDropdown has no
// separate "default value" to set independently - see node_modules/
// blockly/core/field_dropdown.js's constructor), and Up works unconditionally
// (Left/Right don't, once Superchip RAM is on - see background_scroll_
// direction_sync's comment below), so it's the only choice that's always
// a valid default regardless of that setting.
const BACKGROUND_PFSCROLL_OPTIONS = [
  [`${BACKGROUND_PFSCROLL_UP_ICON} Up`, 'up'],
  [`${BACKGROUND_PFSCROLL_DOWN_ICON} Down`, 'down'],
  [`${BACKGROUND_PFSCROLL_LEFT_ICON} Left`, 'left'],
  [`${BACKGROUND_PFSCROLL_RIGHT_ICON} Right`, 'right'],
  [`${BACKGROUND_PFSCROLL_UP2X_ICON} Up (2x)`, 'upup'],
  [`${BACKGROUND_PFSCROLL_DOWN2X_ICON} Down (2x)`, 'downdown'],
];

// Real batari Basic doesn't support horizontal (Left/Right) playfield
// scrolling once Superchip RAM is on (see Configuration.vue's
// "Enable Superchip RAM" hint text) - a function menuGenerator (rather
// than the plain static array every other JSON-defined dropdown in this
// file uses) so the option list is recomputed live every time the
// dropdown is actually opened (FieldDropdown.getOptions(false) always
// calls a function generator fresh, unlike its cached array path - see
// node_modules/blockly/core/field_dropdown.js), instead of needing a
// toolbox-rebuild/watcher plumbing like ActionEditor.vue's Player 0/1
// sprite-colors toggle uses.
//
// Also corrects the field's current value at init time if it's
// already Left/Right while Superchip is on - covers a block freshly
// dragged out of the flyout (which otherwise defaulted to Left, the
// filtered menuGenerator's first entry no longer including it, but the
// field's already-set value never re-validated against that by itself
// - confirmed as a real reported bug, "scroll left is still showing
// as the default"), AND a project loaded with an existing Left/Right
// choice from before Superchip was turned on - unlike the toolbox-only
// sprite-colors gate this pattern is modeled on, Left/Right genuinely
// doesn't function under Superchip's kernel at all, so there's no
// "keeps working as it did" case worth preserving here.
registerExtension('background_scroll_direction_sync', function() {
  // eslint-disable-next-line no-invalid-this
  const block = this;
  const field = block.getField('DIRECTION');
  if (!field) return;
  const optionsForCurrentConfig = () => {
    const cfg = useConfigurationStorage().value || {};
    if (!superchipOn(cfg)) return BACKGROUND_PFSCROLL_OPTIONS;
    return BACKGROUND_PFSCROLL_OPTIONS.filter(([, value]) => value !== 'left' && value !== 'right');
  };
  field.menuGenerator_ = optionsForCurrentConfig;
  const validValues = new Set(optionsForCurrentConfig().map(([, value]) => value));
  if (!validValues.has(field.getValue())) {
    field.setValue('up');
  }
});

// Block for scrolling the background. STOPATEDGE only has any effect for
// Up/Down/Up (2x)/Down (2x) - see backgroundScrollRowVarName's
// comment for why Left/Right have no edge to stop at on the standard
// kernel (a fixed 32-column playfield width, nothing to scroll past).
Blockly.Blocks['background_scroll'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} Playfield scroll`)
        .appendField(new Blockly.FieldDropdown(BACKGROUND_PFSCROLL_OPTIONS), 'DIRECTION')
        .appendField(' ')
        .appendField(new Blockly.FieldCheckbox('FALSE'), 'STOPATEDGE')
        .appendField('stop at top/bottom edge')
        .appendField(' ')
        .appendField(new Blockly.FieldCheckbox('FALSE'), 'COLORS')
        .appendField('scroll playfield colors')
        .appendField(' ')
        .appendField(new Blockly.FieldCheckbox('FALSE'), 'BKCOLORS')
        .appendField('scroll background colors');
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour(BACKGROUND_COLOR);
    Blockly.Extensions.apply('background_scroll_direction_sync', this, false);
    this.setTooltip('Scrolls the background in the given direction. Left/Right are not offered with Superchip RAM on. "stop at top/bottom edge" skips the scroll at the top or bottom row of the current background (no effect on Left/Right). "Playfield scroll position" is tracked either way. "scroll playfield colors" (with per-row playfield colors on) moves each row\'s color with its pixels for Up/Down; "scroll background colors" does the same for the background row colors (DPC+ with per-row background colors). Tick them on every scroll block of a project that scrolls colors. "Playfield scroll colors" scrolls only the colors.');
  },
};

// Scrolls only the row colors, leaving the playfield pixels where they are. The standard kernel moves them a whole
// playfield row per block; DPC+ moves them by scanline.
Blockly.Blocks['background_scroll_colors'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} Playfield scroll colors`)
        .appendField(new Blockly.FieldDropdown(BACKGROUND_PFSCROLL_OPTIONS.filter(([, value]) =>
          value !== 'left' && value !== 'right')), 'DIRECTION')
        .appendField(' ')
        .appendField(new Blockly.FieldCheckbox('FALSE'), 'STOPATEDGE')
        .appendField('stop at top/bottom edge')
        .appendField(' ')
        .appendField(new Blockly.FieldCheckbox('TRUE'), 'PFCOLORS')
        .appendField('playfield colors')
        .appendField(' ')
        .appendField(new Blockly.FieldCheckbox('TRUE'), 'BKCOLORS')
        .appendField('background colors');
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour(BACKGROUND_COLOR);
    this.setTooltip('Scrolls only the row colors in the given direction, leaving the playfield pixels. Needs per-row playfield colors (Options tab). The standard kernel moves them a playfield row at a time, DPC+ a scanline at a time. Playfield colors and background colors (DPC+ with per-row background colors) scroll separately: check the ones to move. "stop at top/bottom edge" stops at the top or bottom instead of wrapping.');
  },
};

// The ways "Playfield offset" can move the pixels of an area (one pixel column or row per block).
export const BACKGROUND_OFFSET_OPTIONS = [
  ['alternate rows left and right', 'alternate'],
  ['alternate rows right and left', 'alternate_rl'],
  ['all left', 'left'],
  ['all right', 'right'],
  ['wrap left', 'wrap_left'],
  ['wrap right', 'wrap_right'],
  ['alternate columns up and down', 'alternate_ud'],
  ['alternate columns down and up', 'alternate_du'],
  ['all up', 'up'],
  ['all down', 'down'],
  ['wrap up', 'wrap_up'],
  ['wrap down', 'wrap_down'],
];
// Moves the pixels of the whole playfield, or of an area of it, by one pixel (column or row), wrapping around inside
// the area. Run every few frames it makes the holes of a wall drift sideways, like the shield in Yars' Revenge.
Blockly.Blocks['background_offset'] = {
  init: function() {
    this.appendDummyInput('HEAD')
        .appendField(`${BACKGROUND_ICON} Playfield offset`)
        .appendField(new Blockly.FieldDropdown(BACKGROUND_OFFSET_OPTIONS), 'DIRECTION')
        .appendField(' ')
        .appendField(new Blockly.FieldCheckbox('TRUE', (value) => {
          // The area's corners are only there while it isn't the whole playfield.
          this.updateShape_(value === 'TRUE' || value === true);
          return value;
        }), 'WHOLE')
        .appendField('whole playfield');
    this.setInputsInline(true);
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour(BACKGROUND_COLOR);
    this.setTooltip('Moves the playfield pixels one step in the chosen direction. All left/all right: a pixel leaving a row carries on at the start of the next row (the last row wraps to the first). Wrap left/right: it comes back at the other end of the same row. All up/all down and wrap up/wrap down: the row that leaves the top comes in at the bottom of the area, and the other way round (the same move). "alternate rows left and right" moves the first row left, the next right, and so on ("right and left" starts the other way); "alternate columns up and down" does the same for columns. Untick "whole playfield" to move an area: left and right edges are columns 0 to 31 (0 to 39, 63 or 119 with a wider PXE playfield), top and bottom are rows from 0 as in "Playfield get pixel". Per-row colors stay put. Run it every few frames for a slower drift.');
  },
  mutationToDom: function() {
    const container = Blockly.utils.xml.createElement('mutation');
    container.setAttribute('whole', this.getFieldValue('WHOLE') === 'FALSE' ? '0' : '1');
    return container;
  },
  domToMutation: function(xml) {
    this.updateShape_(xml.getAttribute('whole') !== '0');
    // Older projects chose the left and right edge of an area from a list of the four bytes of eight columns (fields X1 and X2, 0 to 3):
    // the area starts at the first column of the byte and ends at the last one of its byte.
    const block = xml.parentNode;
    if (!block || !this.getInput('X1')) return;
    const legacy = (name) => Array.from(block.childNodes).find((node) => node.nodeName === 'field' && node.getAttribute('name') === name);
    [['X1', 0], ['X2', 7]].forEach(([name, lastColumn]) => {
      const node = legacy(name);
      const text = node ? node.textContent : '';
      // The byte of eight columns (0 to 3), or a column itself (c0 to c31, from the build of this block that listed the columns).
      const column = /^[0-3]$/.test(text) ? Number(text) * 8 + lastColumn : /^c\d+$/.test(text) ? Math.min(31, Number(text.slice(1))) : null;
      const shadow = this.getInputTargetBlock(name);
      if (shadow && column !== null) shadow.setFieldValue(String(column), 'NUM');
    });
  },
  // Adds or removes the top left and bottom right corner of the area.
  updateShape_: function(whole) {
    const hasArea = !!this.getInput('X1');
    if (whole && hasArea) {
      ['Y2', 'X2', 'Y1', 'X1'].forEach((name) => this.removeInput(name));
    } else if (!whole && !hasArea) {
      this.appendValueInput('X1').setCheck('Number').appendField('from X');
      this.appendValueInput('Y1').setCheck('Number').appendField('Y');
      this.appendValueInput('X2').setCheck('Number').appendField('to X');
      this.appendValueInput('Y2').setCheck('Number').appendField('Y');
      [['X1', 0], ['Y1', 0], ['X2', 7], ['Y2', 10]].forEach(([name, rows]) => {
        const shadow = this.workspace.newBlock('math_number');
        shadow.setShadow(true);
        shadow.setFieldValue(String(rows), 'NUM');
        if (this.rendered) shadow.initSvg();
        this.getInput(name).connection.connect(shadow.outputConnection);
      });
      if (this.rendered) this.render();
    }
  },
};

registerExtension('background_gravity_defaults', numberDefaultsExtension({DELAY: 0}));
// Playfield gravity: the pixels of the whole playfield, or of an area of it (set up as the area of "Playfield offset" is), fall down until each one is on
// top of another pixel or on the bottom row of the area. The pixels are moved by the drawing engine (generators/bbasic/pf-draw.js), a few at a time.
Blockly.Blocks['background_gravity'] = {
  init: function() {
    this.appendDummyInput('HEAD')
        .appendField(`${BACKGROUND_ICON} Playfield gravity`)
        .appendField(new Blockly.FieldCheckbox('TRUE', (value) => {
          this.updateShape_(value === 'TRUE' || value === true);
          return value;
        }), 'WHOLE')
        .appendField('whole playfield');
    this.appendValueInput('DELAY').setCheck('Number').appendField('fall one row every');
    this.appendDummyInput('DELAYEND').appendField('frames');
    this.setInputsInline(true);
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour(BACKGROUND_COLOR);
    Blockly.Extensions.apply('background_gravity_defaults', this, false);
    this.setTooltip(`Makes the playfield pixels fall: with 0 frames all of them at once; otherwise every floating pixel moves down one row every that many frames, from the bottom row up, until none can move. in every column, each pixel that is on moves down until it is on top of another pixel or on the bottom row, so pixels left floating (after part of the terrain was destroyed) land. Unticked: only inside the area from one corner to the other (the top left first; the columns and rows count from 0). Pixels outside the area stay. Colors are not changed. ${DRAW_QUEUE_TOOLTIP}`);
  },
  mutationToDom: function() {
    const container = Blockly.utils.xml.createElement('mutation');
    container.setAttribute('whole', this.getFieldValue('WHOLE') === 'FALSE' ? '0' : '1');
    return container;
  },
  domToMutation: function(xml) {
    this.updateShape_(xml.getAttribute('whole') !== '0');
  },
  updateShape_: Blockly.Blocks['background_offset'].updateShape_,
};

export const DEFAULT_BACKGROUNDS = {
  backgrounds: [
    {
      id: 1,
      name: 'Background',
      pixels: playfieldToMatrix(
          'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX\n' +
        'X..............................X\n' +
        'X..............................X\n' +
        'X..............................X\n' +
        'X..............................X\n' +
        'X..............................X\n' +
        'X..............................X\n' +
        'X..............................X\n' +
        'X..............................X\n' +
        'X..............................X\n' +
        'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'),
    },
  ],
};

// Set, clear or flip every playfield pixel in a circle. The padding keeps the edges of the playfield out of it: one number for all four sides (PADDING),
// or one for each (PAD_LEFT, PAD_RIGHT, PAD_TOP, PAD_BOTTOM), which the PADMODE dropdown picks between (the inputs not used are hidden).
const CIRCLE_PADDING_MODES = [['the same on all sides', 'ALL'], ['separate for each side', 'EACH']];
const CIRCLE_PADDING_INPUTS = {ALL: ['PADDING'], EACH: ['PAD_LEFT', 'PAD_RIGHT', 'PAD_TOP', 'PAD_BOTTOM']};
Blockly.Blocks['background_fill_circle'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} Playfield`)
        .appendField(new Blockly.FieldDropdown(BACKGROUND_PFPIXEL_OPTIONS), 'OPERATION')
        .appendField('circle at X');
    this.appendValueInput('X').setCheck('Number');
    this.appendValueInput('Y').setCheck('Number').appendField('Y');
    this.appendValueInput('RADIUS').setCheck('Number').appendField('radius');
    this.appendDummyInput('PADDING_MODE')
        .appendField('padding')
        .appendField(new Blockly.FieldDropdown(CIRCLE_PADDING_MODES), 'PADMODE');
    this.appendValueInput('PADDING').setCheck('Number');
    this.appendValueInput('PAD_LEFT').setCheck('Number').appendField('left');
    this.appendValueInput('PAD_RIGHT').setCheck('Number').appendField('right');
    this.appendValueInput('PAD_TOP').setCheck('Number').appendField('top');
    this.appendValueInput('PAD_BOTTOM').setCheck('Number').appendField('bottom');
    this.appendDummyInput('SPREAD_ROW')
        .appendField(new Blockly.FieldCheckbox(false), 'SPREAD')
        .appendField('over several frames')
        .appendField(new Blockly.FieldCheckbox(false), 'STRETCH')
        .appendField('keep it round on short rows');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(BACKGROUND_COLOR);
    Blockly.Extensions.apply('background_circle_padding_sync', this, false);
    this.setTooltip(`Sets, clears or flips every playfield pixel within the radius (up to 15) of the center column and row, the same numbers as "Playfield get pixel". Parts outside the playfield are ignored. Padding is how many columns (up to 15) at each side and rows at the top and bottom are left alone (0 draws to the edges): one number for all sides or one for each. Keep it round on short rows: the circle gets more rows so it looks round when the rows are short (a high pfres). ${DRAW_QUEUE_TOOLTIP} Can't be used inside a custom function.`);
  },
};

// Set, clear or flip every playfield pixel in a rectangle: between two corners (MODE CORNERS, the block it always was), or around a center with a width
// and a height (CENTER, with the circle's padding). The inputs of the other mode are hidden.
const AREA_MODES = [['from', 'CORNERS'], ['centered at', 'CENTER']];
Blockly.Blocks['background_fill_area'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} Playfield`)
        .appendField(new Blockly.FieldDropdown(BACKGROUND_PFPIXEL_OPTIONS), 'OPERATION')
        .appendField('area')
        .appendField(new Blockly.FieldDropdown(AREA_MODES), 'MODE');
    this.appendValueInput('X1').setCheck('Number').appendField('X');
    this.appendValueInput('Y1').setCheck('Number').appendField('Y');
    this.appendValueInput('X2').setCheck('Number').appendField('to X');
    this.appendValueInput('Y2').setCheck('Number').appendField('Y');
    this.appendValueInput('WIDTH').setCheck('Number').appendField('width');
    this.appendValueInput('HEIGHT').setCheck('Number').appendField('height');
    this.appendDummyInput('PADDING_MODE')
        .appendField('padding')
        .appendField(new Blockly.FieldDropdown(CIRCLE_PADDING_MODES), 'PADMODE');
    this.appendValueInput('PADDING').setCheck('Number');
    this.appendValueInput('PAD_LEFT').setCheck('Number').appendField('left');
    this.appendValueInput('PAD_RIGHT').setCheck('Number').appendField('right');
    this.appendValueInput('PAD_TOP').setCheck('Number').appendField('top');
    this.appendValueInput('PAD_BOTTOM').setCheck('Number').appendField('bottom');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(BACKGROUND_COLOR);
    Blockly.Extensions.apply('background_area_mode_sync', this, false);
    this.setTooltip(`Sets, clears or flips every playfield pixel in a rectangle (columns 0-31, 0-39, 0-63 or 0-119 with a wider PXE playfield; rows from 0, as in "Playfield get pixel"). "from": between two corners, in either order. "centered at": the width and height (in pixels) around the column and row; an even size has the extra pixel to the right or below. Padding is how many columns at each side and rows at the top and bottom are left alone (0 draws to the edges): one number for all sides or one for each. Parts outside the playfield are ignored. ${DRAW_QUEUE_TOOLTIP} Can't be used inside a custom function.`);
  },
};

// Shows the inputs of the mode picked (the second corner, or the width, the height and the padding) and hides the others, and the padding input(s) of
// the padding mode picked: applied at once and whenever either field changes (a validator of the field, as the circle's padding is, below).
registerExtension('background_area_mode_sync', function() {
  // eslint-disable-next-line no-invalid-this
  const block = this;
  const modeField = block.getField('MODE');
  const padField = block.getField('PADMODE');
  if (!modeField || !padField) return;
  const apply = () => {
    if (block.disposed || !block.workspace || !block.workspace.rendered) return;
    const centered = block.getFieldValue('MODE') === 'CENTER';
    const each = block.getFieldValue('PADMODE') === 'EACH';
    const wanted = {X2: !centered, Y2: !centered, WIDTH: centered, HEIGHT: centered, PADDING_MODE: centered, PADDING: centered && !each,
      PAD_LEFT: centered && each, PAD_RIGHT: centered && each, PAD_TOP: centered && each, PAD_BOTTOM: centered && each};
    Object.entries(wanted).forEach(([name, visible]) => {
      const input = block.getInput(name);
      if (input && input.isVisible() !== visible) input.setVisible(visible);
    });
    if (typeof block.queueRender === 'function') block.queueRender();
    else if (typeof block.render === 'function') block.render();
    if (block.workspace.resizeContents) block.workspace.resizeContents();
  };
  // Every input holds a number block (a shadow) when the block was not built from the toolbox, or by an older version of the block.
  const fillWithNumbers = () => {
    if (!block.workspace || block.disposed || !block.workspace.rendered || block.isInsertionMarker()) return;
    const eventsWereOn = Blockly.Events.isEnabled();
    Blockly.Events.disable();
    try {
      const defaults = {X1: 0, Y1: 0, X2: 3, Y2: 3, WIDTH: 6, HEIGHT: 3};
      ['X1', 'Y1', 'X2', 'Y2', 'WIDTH', 'HEIGHT', 'PADDING', 'PAD_LEFT', 'PAD_RIGHT', 'PAD_TOP', 'PAD_BOTTOM'].forEach((name) => {
        const input = block.getInput(name);
        if (!input || !input.connection || input.connection.targetBlock()) return;
        const shadow = block.workspace.newBlock('math_number');
        shadow.setShadow(true);
        shadow.setFieldValue(defaults[name] || 0, 'NUM');
        shadow.initSvg();
        shadow.render();
        input.connection.connect(shadow.outputConnection);
      });
    } finally {
      if (eventsWereOn) Blockly.Events.enable();
    }
  };
  const changed = (value) => {
    setTimeout(() => {
      apply();
      fillWithNumbers();
    }, 0);
    return value;
  };
  modeField.setValidator(changed);
  padField.setValidator(changed);
  apply();
  setTimeout(fillWithNumbers, 0);
});

// Shows the padding input(s) of the mode picked and hides the others: applied at once and when the mode changes (a validator of the field, as

// The column input of the two "Convert" blocks only means something under DPC+ when a background gives the four groups of columns separate rows (a row then
// depends on the group the column is in): it is shown then, and hidden otherwise (a value in it stays where it is). Looked at when the block is made and
// after every change of the workspace, since the backgrounds and the options are set on other tabs.
registerExtension('background_convert_column_sync', function() {
  // eslint-disable-next-line no-invalid-this
  const block = this;
  const separateRows = () => {
    try {
      const config = (useConfigurationStorage() || {}).value || {};
      if (config.kernel !== 'dpcplus') return false;
      const data = processBackgroundStorageDefaults(useBackgroundsStorage());
      return !!data && (data.backgrounds || []).some((background) => backgroundHasGroups(background, config));
    } catch (e) {
      return true;
    }
  };
  const apply = () => {
    const input = block.getInput('COLUMN');
    if (!input || block.disposed || !block.workspace || !block.workspace.rendered) return;
    const wanted = separateRows();
    if (input.isVisible() === wanted) return;
    input.setVisible(wanted);
    if (typeof block.queueRender === 'function') block.queueRender();
    else if (typeof block.render === 'function') block.render();
  };
  block.setOnChange(apply);
  setTimeout(apply, 0);
});

// 'input_fire_pattern_frames_sync' in blocks/input.js: it also runs for a block built from the toolbox).
registerExtension('background_circle_padding_sync', function() {
  // eslint-disable-next-line no-invalid-this
  const block = this;
  const modeField = block.getField('PADMODE');
  if (!modeField) return;
  const apply = (mode) => {
    // (Nothing to show or hide on a workspace that is not drawn: the generator reads the mode, not what is visible.)
    if (!block.workspace || !block.workspace.rendered) return;
    Object.entries(CIRCLE_PADDING_INPUTS).forEach(([inputMode, names]) => names.forEach((name) => {
      const input = block.getInput(name);
      if (input && input.isVisible() !== (inputMode === mode)) input.setVisible(inputMode === mode);
    }));
    if (typeof block.queueRender === 'function') block.queueRender();
    else if (typeof block.render === 'function') block.render();
    if (block.workspace.resizeContents) block.workspace.resizeContents();
  };
  // Every input holds a number block (a shadow, 0 for the padding) when the block was not built from the toolbox, or by an older version of the block.
  const fillWithNumbers = () => {
    if (!block.workspace || block.disposed || !block.workspace.rendered || block.isInsertionMarker()) return;
    // (Without events: a shadow made later than the block would be an undo step of its own, and undoing the block's creation first leaves
    // that step pointing at a block that is gone: "The associated block is undefined".)
    const eventsWereOn = Blockly.Events.isEnabled();
    Blockly.Events.disable();
    try {
      ['X', 'Y', 'RADIUS', 'PADDING', 'PAD_LEFT', 'PAD_RIGHT', 'PAD_TOP', 'PAD_BOTTOM'].forEach((name) => {
        const input = block.getInput(name);
        if (!input || !input.connection || input.connection.targetBlock()) return;
        const shadow = block.workspace.newBlock('math_number');
        shadow.setShadow(true);
        shadow.setFieldValue(name === 'X' ? 16 : name === 'Y' ? 5 : name === 'RADIUS' ? 4 : 0, 'NUM');
        shadow.initSvg();
        shadow.render();
        input.connection.connect(shadow.outputConnection);
      });
    } finally {
      if (eventsWereOn) Blockly.Events.enable();
    }
  };
  modeField.setValidator((value) => {
    apply(value);
    setTimeout(fillWithNumbers, 0);
    return value;
  });
  apply(modeField.getValue());
  setTimeout(fillWithNumbers, 0);
});

export const processBackgroundStorageDefaults = (backgroundsStorage) => {
  const backgrounds = backgroundsStorage.value;
  if (!backgrounds || !backgrounds.backgrounds || !backgrounds.backgrounds.length) {
    // The starting background is a border of lit pixels along the top, left and right edges and two rows at the bottom,
    // sized to the project's full row count (see backgroundDataRows).
    const defaults = structuredClone(DEFAULT_BACKGROUNDS);
    const rows = backgroundDataRows((useConfigurationStorage() || {}).value);
    defaults.backgrounds.forEach((background) => {
      const width = pfWidthOf((useConfigurationStorage() || {}).value);
      background.pixels = Array.from({length: rows}, (_, y) =>
        Array.from({length: width}, (__, x) =>
          (y === 0 || y >= rows - 2 || x === 0 || x === width - 1) ? 1 : 0));
    });
    return defaults;
  }
  // A background of another width than the project's playfield (the PXE kernel has 32 and 40 columns, see pfWidthOf) is made the right one.
  const width = pfWidthOf((useConfigurationStorage() || {}).value);
  backgrounds.backgrounds.forEach((background) => {
    if (background.pixels && background.pixels[0] && background.pixels[0].length !== width) background.pixels = resizePixelColumns(background.pixels, width);
  });
  // Background rows that all still hold the old starting color (a copy of the playfield's light grey) were never colored: they are black now.
  backgrounds.backgrounds.forEach((background) => {
    const rows = background.bkRowColors;
    if (rows && rows.length && rows.every((color) => color === DEFAULT_ROW_COLOR)) background.bkRowColors = rows.map(() => DEFAULT_BK_ROW_COLOR);
  });
  return backgrounds;
};

// Read the backgrounds afresh rather than through the module level storage:
// that is a computed over localStorage, which is not reactive, so it caches the
// first value it ever read and would keep serving stale names.
const buildBackgroundOptions = () => {
  try {
    const background = processBackgroundStorageDefaults(useBackgroundsStorage());

    return background.backgrounds.map(({id, name}) => [name || `Unnamed ${id}`, `${id}`]);
  } catch (e) {
    console.error('Failed to list background options', e);
    return [['Error', '1']];
  }
};

cardOptions('background', buildBackgroundOptions);

// These two are defined below instead of in the JSON array, because a JSON
// definition can only take a fixed list of options. Passing the function to
// FieldDropdown lets Blockly rebuild the list every time the dropdown opens, so
// renamed, added and deleted backgrounds show up without reloading the page.
Blockly.Blocks['background_select'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} Playfield`)
        .appendField(new Blockly.FieldDropdown(buildBackgroundOptions), 'VAR');
    this.setOutput(true, 'Number');
    this.setColour(BACKGROUND_COLOR);
    this.setTooltip('Selects a background.');
  },
};

// Scrolls another background in over the one showing, row by row, using the Playfield scroll blocks.
Blockly.Blocks['background_transition'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} Playfield transition to`)
        .appendField(new Blockly.FieldDropdown(buildBackgroundOptions), 'VAR')
        .appendField('scrolling')
        .appendField(new Blockly.FieldDropdown([
          ['Up', 'up'],
          ['Down', 'down'],
        ]), 'DIRECTION');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(BACKGROUND_COLOR);
    this.setTooltip('Scrolls another background in one row at a time instead of swapping to it. Each "Playfield scroll" block moving the same way (Up or Down, 1x or 2x) brings in one more row; when its rows fill the screen it becomes the background showing. Scrolling the other way waits until the transition is over. On the standard kernel the rows coming in take their row colors when it completes (the rows going out keep theirs); on DPC+ and PXE they come in with the rows. The backgrounds should be the same size.');
  },
};

Blockly.Blocks['background_set_select'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} Playfield`)
        .appendField(new Blockly.FieldDropdown(buildBackgroundOptions), 'VAR');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(BACKGROUND_COLOR);
    this.setTooltip('Updates the background');
  },
};

registerExtension('background_terrain_defaults', numberDefaultsExtension({MIN: 3, MAX: 6, ROUGH: 2, OVER: 0, CAVES: 0}));
registerExtension('background_fill_defaults', numberDefaultsExtension({X: 16, Y: 5}));

Blockly.defineBlocksWithJsonArray([
  // Block for the setter.
  {
    'type': `background_set`,
    'message0': `${BACKGROUND_ICON} Playfield set to %1`,
    'args0': [
      {
        'type': 'input_value',
        'name': 'VALUE',
      },
    ],
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': `Updates the background`,
  },
  // Block for the color setter.
  {
    'type': `background_set_color`,
    'message0': `${BACKGROUND_ICON} Playfield set %1 ${COLOR_ICON} color to %2`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'VAR',
        'options': [
          ['Background', `COLUBK`],
          ['Playfield', `COLUPF`],
        ],
      },
      {
        'type': 'input_value',
        'name': 'VALUE',
      },
    ],
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': `Sets the background color`,
  },
  // Block for the color getter - one block with a Background/Playfield
  // dropdown (same VAR options as the setter above), rather than two
  // separate blocks, since both read the exact same kind of value and a
  // project switching which one it reads only ever needs to change the
  // dropdown, not swap blocks out.
  {
    'type': `background_get_color`,
    'message0': `${BACKGROUND_ICON} Get %1 ${COLOR_ICON} color`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'VAR',
        'options': [
          ['Background', `COLUBK`],
          ['Playfield', `COLUPF`],
        ],
      },
    ],
    'output': 'Number',
    'colour': BACKGROUND_COLOR,
    'tooltip': `Gets the current background or playfield color`,
  },
  // Block for fading a background/playfield color TOWARD a target color -
  // a one-shot TRIGGER (see backgroundFadeTimerVarName's  comment
  // above): call it once and the color keeps stepping toward the target by itself,
  // every frame from then on, via a check spliced into
  // commongamelogic - no need to keep re-calling this block yourself.
  // Brightness steps one level closer to the target each time the check
  // fires, AUTOMATICALLY going up or down depending on whether the color's
  // current brightness is currently below or above the target's - no
  // separate "fade up"/"fade down" choice needed (an earlier version of
  // this had two separate blocks for that; folded into one since which
  // direction is "correct" is really just a fact about the current color,
  // not something worth asking the user to get right).
  // No STEPS field at all (an earlier version of this had a user-facing
  // dropdown for it) - always FADE_STEPS (4), fixed, for the real bug its
  // comment describes: any other choice risked a crash once this
  // block's  trigger code ended up in a relocated bank.
  {
    'type': `background_fade_to`,
    'message0': `${BACKGROUND_ICON} Fade %1 ${COLOR_ICON} color to %2 over %3 frames`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'VAR',
        'options': [
          ['Background', `COLUBK`],
          ['Playfield', `COLUPF`],
        ],
      },
      {
        'type': 'input_value',
        'name': 'VALUE',
      },
      {
        'type': 'input_value',
        'name': 'FRAMES',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Fades the background or playfield color toward the given color over roughly this many frames, keeping the hue of the target. Trigger it once; the fade keeps running every frame, even from an "if" that is only briefly true. With per-row playfield (or, on DPC+, per-row background) colors on, every row fades from its color to the target, which must be a color from the color picker block.',
  },
  {
    'type': `background_fade_rows_from`,
    'message0': `${BACKGROUND_ICON} Fade %1 rows from ${COLOR_ICON} color %2 up/down to row colors over %3 frames`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'VAR',
        'options': [
          ['Playfield', `COLUPF`],
          ['Background', `COLUBK`],
        ],
      },
      {
        'type': 'input_value',
        'name': 'VALUE',
      },
      {
        'type': 'input_value',
        'name': 'FRAMES',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Starts every playfield (or background) row at the brightness of the chosen color and fades each row to its real color from the Background editor over roughly this many frames. Needs "Enable per-row playfield colors" (Options tab; for background rows, "Enable per-row background colors" on DPC+) and a color from the color picker block. Trigger it once. Switching backgrounds cancels it. "Fade color to" does the opposite.',
  },
  // Palette cycling of the row colors (DPC+): every row's color changes by a number.
  {
    'type': `background_change_row_colors`,
    'message0': `${BACKGROUND_ICON} Change %1 row ${COLOR_ICON} colors by %2`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'VAR',
        'options': [
          ['Playfield', `COLUPF`],
          ['Background', `COLUBK`],
        ],
      },
      {
        'type': 'input_value',
        'name': 'VALUE',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'DPC+ only: adds a number to the color of every playfield (or background) row. 16 is the next hue at the same brightness: inside an "Every x frames" block the rows cycle through the hues (palette cycling). Needs per-row playfield (or background) colors on the Options tab. Loading a background brings its row colors back. Takes about 16 cycles a row.',
  },
  // Block for reading a playfield pixel
  {
    'type': `background_get_pixel`,
    'message0': `${BACKGROUND_ICON} Playfield get pixel at X %1 and Y %2`,
    'args0': [
      {
        'type': 'input_value',
        'name': 'X',
        'check': 'Number',
      },
      {
        'type': 'input_value',
        'name': 'Y',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'output': 'Boolean',
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Reads a pixel of the background; can only be used on "if" statements.',
  },
  // Block for checking a whole area of the playfield
  {
    'type': `background_area_clear`,
    'message0': `${BACKGROUND_ICON} Playfield area from X %1 Y %2 to X %3 Y %4 is clear`,
    'args0': [
      {'type': 'input_value', 'name': 'X1', 'check': 'Number'},
      {'type': 'input_value', 'name': 'Y1', 'check': 'Number'},
      {'type': 'input_value', 'name': 'X2', 'check': 'Number'},
      {'type': 'input_value', 'name': 'Y2', 'check': 'Number'},
    ],
    'inputsInline': true,
    'output': 'Boolean',
    'colour': BACKGROUND_COLOR,
    'tooltip': 'True when every playfield pixel in the rectangle between the two corners is off (columns 0-31, 0-39, 0-63 or 0-119 with a wider PXE playfield; rows from 0, as in "Playfield get pixel"). Corners can be in either order; parts outside the playfield are ignored. It reads pixel by pixel, so a big area is slow: do not use it every frame. Can\'t be used inside a custom function.',
  },
  // Block for setting a playfield pixel
  {
    'type': `background_change_pixel`,
    'message0': `${BACKGROUND_ICON} Playfield %1 pixel at X %2 and Y %3`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'OPERATION',
        'options': BACKGROUND_PFPIXEL_OPTIONS,
      },
      {
        'type': 'input_value',
        'name': 'X',
        'check': 'Number',
      },
      {
        'type': 'input_value',
        'name': 'Y',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': `Changes a pixel of the background. ${DRAW_QUEUE_TOOLTIP}`,
  },
  // Block for drawing an horizontal/vertical line
  {
    'type': `background_change_hv_line`,
    'message0': `${BACKGROUND_ICON} Playfield %1 %2 %3 pixels at X %4 and Y %5`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'DIRECTION',
        'options': BACKGROUND_LINE_DIRECTION_OPTIONS,
      },
      {
        'type': 'field_dropdown',
        'name': 'OPERATION',
        'options': BACKGROUND_PFPIXEL_OPTIONS,
      },
      {
        'type': 'input_value',
        'name': 'LENGTH',
        'check': 'Number',
      },
      {
        'type': 'input_value',
        'name': 'X',
        'check': 'Number',
      },
      {
        'type': 'input_value',
        'name': 'Y',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': `Draws an horizontal/vertical line. ${DRAW_QUEUE_TOOLTIP}`,
  },
  // Block for drawing an arbitrary (diagonal) line between two points (Bresenham's, in the drawing engine: see generators/bbasic/pf-draw.js).
  {
    'type': `background_draw_line`,
    'message0': `${BACKGROUND_ICON} Playfield %1 line from X %2 Y %3 to X %4 Y %5`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'OPERATION',
        'options': BACKGROUND_PFPIXEL_OPTIONS,
      },
      {
        'type': 'input_value',
        'name': 'X1',
        'check': 'Number',
      },
      {
        'type': 'input_value',
        'name': 'Y1',
        'check': 'Number',
      },
      {
        'type': 'input_value',
        'name': 'X2',
        'check': 'Number',
      },
      {
        'type': 'input_value',
        'name': 'Y2',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': `Draws a straight line of any angle between two playfield points. ${DRAW_QUEUE_TOOLTIP}`,
  },
  // The fill (the bucket of the graphic editors) and the blocks that stop it and tell when it is done.
  {
    'type': 'background_flood_fill',
    'message0': `${BACKGROUND_ICON} Playfield %1 from X %2 Y %3`,
    'args0': [
      {'type': 'field_dropdown', 'name': 'OPERATION', 'options': BACKGROUND_FILL_OPTIONS},
      {'type': 'input_value', 'name': 'X', 'check': 'Number'},
      {'type': 'input_value', 'name': 'Y', 'check': 'Number'},
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'extensions': ['background_fill_defaults'],
    'tooltip': `Fill: sets every off pixel joined to the pixel at X and Y (up, down, left or right) up to the on pixels. Erase: clears every on pixel joined to it. Nothing happens if that pixel is already the way the fill makes it. It keeps only a few places to come back to, so a very winding area can be left partly filled (more places on DPC+). ${DRAW_QUEUE_TOOLTIP}`,
  },
  // Random hills along one side of the playfield, drawn by the drawing engine (see generators/bbasic/pf-draw.js).
  {
    'type': 'background_generate_terrain',
    'message0': `${BACKGROUND_ICON} Playfield generate terrain on %1 height min %2 max %3 roughness %4 overhangs %5 caves %6 %7 tile`,
    'args0': [
      {'type': 'field_dropdown', 'name': 'SIDE', 'options': [['bottom', 'BOTTOM'], ['top', 'TOP'], ['left', 'LEFT'], ['right', 'RIGHT']]},
      {'type': 'input_value', 'name': 'MIN', 'check': 'Number'},
      {'type': 'input_value', 'name': 'MAX', 'check': 'Number'},
      {'type': 'input_value', 'name': 'ROUGH', 'check': 'Number'},
      {'type': 'input_value', 'name': 'OVER', 'check': 'Number'},
      {'type': 'input_value', 'name': 'CAVES', 'check': 'Number'},
      {'type': 'field_checkbox', 'name': 'TILE', 'checked': false},
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'extensions': ['background_terrain_defaults'],
    'tooltip': `Random ground along an edge, kept between the two heights in pixels. Roughness 0 to 8: 0 is flat, more changes height and turns the ground more often. Overhangs 0 to 4: how many ledges with a gap below. Caves 0 to 4: how many gaps under the surface. Tile: the end of the edge comes back to the height of its start (horizontally on the bottom and top, vertically on the left and right), so it can be repeated. Uses the random seed. Clear the playfield first. Colors are not changed. ${DRAW_QUEUE_TOOLTIP}`,
  },
  {
    'type': 'background_generate_terrain_done',
    'message0': `${BACKGROUND_ICON} Playfield %1 terrain done`,
    'args0': [
      {'type': 'field_dropdown', 'name': 'WHICH', 'options': [['all', 'ALL'], ['bottom', 'BOTTOM'], ['top', 'TOP'], ['left', 'LEFT'], ['right', 'RIGHT']]},
    ],
    'output': 'Boolean',
    'colour': BACKGROUND_COLOR,
    'tooltip': `True for one frame, the one after the terrain of that side is finished (all: after no terrain is left to draw). Can only be used on "if" statements.`,
  },
  {
    'type': 'background_when_terrain_done',
    'message0': `${BACKGROUND_ICON} When playfield %1 terrain is done`,
    'args0': [
      {'type': 'field_dropdown', 'name': 'WHICH', 'options': [['all', 'ALL'], ['bottom', 'BOTTOM'], ['top', 'TOP'], ['left', 'LEFT'], ['right', 'RIGHT']]},
    ],
    'message1': '%1',
    'args1': [{'type': 'input_statement', 'name': 'DO'}],
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Runs the blocks inside once, in the frame after the terrain of that side is finished (all: after no terrain is left to draw). Put it in code that runs every frame.',
  },
  {
    'type': 'background_draw_speed',
    'message0': `${BACKGROUND_ICON} Set playfield draw speed to %1 steps per frame`,
    'args0': [{'type': 'input_value', 'name': 'STEPS', 'check': 'Number'}],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'How many steps of drawing the Draw blocks that run over several frames (a big circle, fill, line, area, terrain) take each frame: a step is a pixel or a row. 1 to 15 (more is 15); 0 draws as fast as the frame allows. Lower is slower, so the picture builds up over more frames.',
  },
  {
    'type': 'background_flood_fill_stop',
    'message0': `${BACKGROUND_ICON} Stop playfield fill`,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Stops the fill being drawn and removes waiting fills from the queue (other waiting Draw blocks are still drawn).',
  },
  {
    'type': 'background_when_gravity_done',
    'message0': `${BACKGROUND_ICON} When playfield gravity is done`,
    'message1': '%1',
    'args1': [{'type': 'input_statement', 'name': 'DO'}],
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Runs the blocks inside once, in the frame after the pixels of a Playfield gravity block have landed (when no other gravity is waiting). Put it in code that runs every frame.',
  },
  {
    'type': 'background_gravity_done',
    'message0': `${BACKGROUND_ICON} Playfield gravity done`,
    'output': 'Boolean',
    'colour': BACKGROUND_COLOR,
    'tooltip': `True when no playfield gravity is being drawn or waiting to be drawn. Can only be used on "if" statements.`,
  },
  {
    'type': 'background_flood_fill_done',
    'message0': `${BACKGROUND_ICON} Playfield fill done`,
    'output': 'Boolean',
    'colour': BACKGROUND_COLOR,
    'tooltip': `True when no fill is being drawn or waiting to be drawn. Can only be used on "if" statements.`,
  },
  // Block for reading the playfield's vertical resolution (row count)
  {
    'type': `background_get_resolution`,
    'message0': `${BACKGROUND_ICON} Playfield height (rows)`,
    'args0': [],
    'output': 'Number',
    'colour': BACKGROUND_COLOR,
    'tooltip': 'The playfield height in rows: the Superchip RAM pfres setting if on (Options tab), otherwise 11.',
  },
  // Blocks for converting between playfield pixel coordinates (columns
  // 0-31, rows 0-10/pfres-1 - the same space background_get_pixel/
  // background_change_pixel already read/write) and sprite coordinates (the
  // raw X/Y a Player/Missile/Ball's  X/Y setter blocks use) - see the
  // real batari Basic formulas in generators/bbasic/background.js's
  // comment. One value-returning block per DIRECTION (two total, not one
  // per axis), with an AXIS dropdown - same shape as background_get_
  // resolution above for the no-variable-required part, and the same "one
  // dropdown instead of two near-identical blocks" convention background_
  // get_color/background_set_color already use for Background vs Playfield.
  // WIDTH only actually affects the X formula (see its  generator
  // comment) - still shown for a Y conversion for simplicity, just unused
  // by it.
  {
    'type': `background_pixel_to_sprite`,
    'message0': `${BACKGROUND_ICON} Convert playfield %1 %2 to %3 column %4`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'AXIS',
        'options': [
          ['X', 'X'],
          ['Y', 'Y'],
        ],
      },
      {
        'type': 'input_value',
        'name': 'COORD',
        'check': 'Number',
      },
      {
        'type': 'field_dropdown',
        'name': 'WIDTH',
        'options': [
          ['single-wide sprite', 'SINGLE'],
          ['double/quad-wide sprite', 'WIDE'],
        ],
      },
      {'type': 'input_value', 'name': 'COLUMN', 'check': 'Number'},
    ],
    'inputsInline': true,
    'output': 'Number',
    'colour': BACKGROUND_COLOR,
    'extensions': ['background_convert_column_sync'],
    'tooltip': 'Converts a playfield pixel column (0-31, 0-39, 0-63 or 0-119 with a wider PXE playfield) or row to the matching Player/Missile/Ball X or Y coordinate. Under DPC+, when the four playfield columns of a background have separate rows, a row means the rows of the playfield column that the column (0-31) is in.',
  },
  {
    'type': `background_sprite_to_pixel`,
    'message0': `${BACKGROUND_ICON} Convert %3 %1 %2 to playfield column %4`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'AXIS',
        'options': [
          ['X', 'X'],
          ['Y', 'Y'],
        ],
      },
      {
        'type': 'input_value',
        'name': 'COORD',
        'check': 'Number',
      },
      {
        'type': 'field_dropdown',
        'name': 'WIDTH',
        'options': [
          ['single-wide sprite', 'SINGLE'],
          ['double/quad-wide sprite', 'WIDE'],
        ],
      },
      {'type': 'input_value', 'name': 'COLUMN', 'check': 'Number'},
    ],
    'inputsInline': true,
    'output': 'Number',
    'colour': BACKGROUND_COLOR,
    'extensions': ['background_convert_column_sync'],
    'tooltip': 'Converts a Player/Missile/Ball X or Y coordinate to the matching playfield pixel column (0-31) or row. Under DPC+, when the four playfield columns of a background have separate rows, a row means the rows of the playfield column that the column (0-31) is in.',
  },
  // Given a sprite that just registered a hardware collision with the
  // Playfield (see collision_get/collision_check_position in blocks/
  // collision.js), works out exactly which playfield column/row it hit -
  // width is read back automatically (no WIDTH field here, unlike
  // background_sprite_to_pixel above), and the two Boolean inputs are the
  // sprite's  current direction of travel, supplied by whatever
  // movement logic already tracks it (see this block's  generator in
  // generators/bbasic/background.js for why direction isn't auto-tracked
  // here instead). Results are read back via background_collision_pixel_
  // column/_row below, right after this runs.
  {
    'type': `background_collision_pixel`,
    'message0': `${BACKGROUND_ICON} Find playfield pixel %1 collided with`,
    'message1': `moving right %1 moving down %2`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'SPRITE',
        'options': COLLISION_PIXEL_SPRITE_OPTIONS,
      },
    ],
    'args1': [
      {
        'type': 'input_value',
        'name': 'MOVING_RIGHT',
        'check': 'Boolean',
      },
      {
        'type': 'input_value',
        'name': 'MOVING_DOWN',
        'check': 'Boolean',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Finds which playfield column/row the chosen sprite is touching. Place it right after a "Collided <sprite> and Playfield" check. "Moving right"/"moving down" should match the sprite\'s current direction (use the variable that tracks it). Read the result with "Playfield collision column" / "Playfield collision row".',
  },
  // The same block, but taking one direction of travel instead of the two
  // "moving right"/"moving down" true/false inputs, so every direction works
  // (up and left too, and the diagonals) and a sprite that is not moving can
  // say so. The direction is 0-7 clockwise from Up, the same scale as the Fire
  // block's angle and the "Joystick direction (8-way)" block; any other value
  // (255 for "no direction") checks only the exact cell. The older block above
  // still works in existing projects but is no longer in the toolbox.
  {
    'type': `background_collision_pixel_direction`,
    'message0': `${BACKGROUND_ICON} Find playfield pixel %1 collided with`,
    'message1': `moving in direction %1`,
    'args0': [
      {
        'type': 'field_dropdown',
        'name': 'SPRITE',
        'options': COLLISION_PIXEL_SPRITE_OPTIONS,
      },
    ],
    'args1': [
      {
        'type': 'input_value',
        'name': 'DIRECTION',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Finds which playfield column/row the chosen sprite is touching. Place it right after a "Collided <sprite> and Playfield" check. "Moving in direction": 0 Up, 1 Up-Right, 2 Right, 3 Down-Right, 4 Down, 5 Down-Left, 6 Left, 7 Up-Left (as the Fire block angle and joystick direction), or 255 for none. Read the result with "Playfield collision column" / "Playfield collision row".',
  },
  {
    'type': `background_collision_pixel_column`,
    'message0': `${BACKGROUND_ICON} Playfield collision column`,
    'args0': [],
    'output': 'Number',
    'colour': BACKGROUND_COLOR,
    'tooltip': 'The playfield column (0-31, 0-39, 0-63 or 0-119 with a wider PXE playfield) found by the last "Find playfield pixel collided with" block. Meaningless before that block has run this frame. 255 when nothing new was hit: when the sprite has a Bounce block, from the second frame of the same collision on (so a hit counts once). Leave 255 out of a check such as "column > 20" (column > 20 and column < 255).',
  },
  {
    'type': `background_collision_pixel_row`,
    'message0': `${BACKGROUND_ICON} Playfield collision row`,
    'args0': [],
    'output': 'Number',
    'colour': BACKGROUND_COLOR,
    'tooltip': 'The playfield row found by the last "Find playfield pixel collided with" block. Meaningless before that block has run this frame. 255 when nothing new was hit: when the sprite has a Bounce block, from the second frame of the same collision on (so a hit counts once). Leave 255 out of a check such as "row > 18" (row > 18 and row < 255).',
  },
  // Per-row color noise for the playfield, the background twin of the player
  // "rainbow colors" block.
  {
    'type': `background_rainbow_colors`,
    'message0': `${BACKGROUND_ICON} Playfield rainbow colors, offset %1 colors from %2 to %3 %4 %5 %6`,
    'args0': [
      {
        'type': 'input_value',
        'name': 'OFFSET',
        'check': 'Number',
      },
      ...rainbowRangeArgs(),
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'extensions': ['rainbow_legacy_hues'],
    'tooltip': 'Gives every playfield row a different color. Leave "offset" unplugged for a shimmering pattern (it follows the frame counter), or plug in a number to hold or scroll the pattern. "Colors from ... to" limits the colors to a range of values (0 to 255, it can go round; 0 to 15 is grays, 16 to 31 golds, and so on; a range over 64 values is sampled); 0 to 255 leaves them as they are. A block saved with a span of hues keeps it (shown after the numbers; the numbers do not apply while it is set) until a hue is set to "any hue". Needs "Playfield row colors" on in Options, or it does nothing. Loading a background restores its row colors only until the next frame: use "Stop background rainbow colors" to go back to them.',
  },
  {
    'type': `background_rainbow_colors_stop`,
    'message0': `${BACKGROUND_ICON} Stop playfield rainbow colors`,
    'args0': [],
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Stops "Playfield rainbow colors" and puts the rows back to the loaded background\'s row colors (Background tab). Pixels are left alone.',
  },
  // Block for clearing every playfield pixel at once
  {
    'type': `background_clear`,
    'message0': `${BACKGROUND_ICON} Playfield clear`,
    'args0': [],
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Turns off every playfield pixel (batari Basic\'s "pfclear").',
  },
  // Read-only - how far Up/Down scrolling has moved the CURRENTLY shown
  // background from its top row (0 = top, at most that background's
  // row count minus the visible row count - see backgroundScrollRowVarName's
  // comment). Reset to 0 every time newbackground changes. Only ever
  // updated by background_scroll's Up/Down/Up (2x)/Down (2x) calls
  // (Left/Right never touch it, see that block's tooltip).
  {
    'type': `background_scroll_position`,
    'message0': `${BACKGROUND_ICON} Playfield scroll position`,
    'args0': [],
    'output': 'Number',
    'colour': BACKGROUND_COLOR,
    'tooltip': 'How many rows Up/Down scrolling has moved the shown background from its top row (0 = top). Only "Playfield scroll" blocks using Up/Down/Up (2x)/Down (2x) change it. Resets to 0 when a different background is switched to.',
  },
  // Jumps the scroll position to a chosen row instead of always starting at
  // the top - see this block's generator in generators/bbasic/background.js.
  {
    'type': `background_scroll_set_row`,
    'message0': `${BACKGROUND_ICON} Set playfield scroll to row %1`,
    'args0': [
      {
        'type': 'input_value',
        'name': 'ROW',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Starts the scroll at this row of the background (0 = top, the default); with a 64-row background and a 12-row screen, 32 shows rows 32 to 43. A row past the last scrollable one is clamped. Only does anything for a background taller than the screen. Works before or after a "Set background" block in the same event; sprites that follow the scroll are not moved.',
  },
  // The playfield tilemap (DPC+, the Options tab's "Keep backgrounds as tiles"): one tile put in while the game runs.
  {
    'type': `background_tile_set`,
    'message0': `${BACKGROUND_ICON} Set playfield tile at column %1 row %2 to tile %3`,
    'args0': [
      {'type': 'input_value', 'name': 'COLUMN', 'check': 'Number'},
      {'type': 'input_value', 'name': 'ROW', 'check': 'Number'},
      {'type': 'input_value', 'name': 'TILE', 'check': 'Number'},
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Puts a tile in the playfield (DPC+ with "Keep backgrounds as tiles" on, Options tab): column 0 to 3 (each 8 pixels wide; 0 to 7, each 4 pixels wide, with 4-pixel tiles), the playfield row (the tile with that row is replaced), and the tile number (shown by the tile tool of the Playfield tab). Tile numbers come from the backgrounds and can change when one is edited. Add 128 to flip a tile left to right (with 128 tiles or fewer). On the standard kernel a tile is kept for its column (numbers as in the Tiles button) and adding 128 does not flip it. Collision and pixel blocks see the new tile.',
  },
  // The tile at a column and row of the map shown (Atari 7800: see generators/b7800/background.js).
  {
    'type': `background_tile_get`,
    'message0': `${BACKGROUND_ICON} Playfield tile at column %1 row %2`,
    'args0': [
      {'type': 'input_value', 'name': 'COLUMN', 'check': 'Number'},
      {'type': 'input_value', 'name': 'ROW', 'check': 'Number'},
    ],
    'inputsInline': true,
    'output': 'Number',
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Atari 7800: the number of the tile (Tile n of the Playfield tab) at a column and row of the background shown, counted from its top left (0, 0) whatever the scroll; 0 for no tile, and outside the map.',
  },
  // Back to the top row: the same as "Set playfield scroll to row" 0.
  {
    'type': `background_scroll_reset`,
    'message0': `${BACKGROUND_ICON} Reset playfield scroll`,
    'args0': [],
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Puts the playfield back as before it scrolled: the top row of the background at the top (the same as "Set playfield scroll to row" 0), keeping pixels drawn since. Works before or after a "Set background" block in the same event; sprites that follow the scroll are not moved.',
  },
  // Block for drawing the screen
  {
    'type': `draw_screen`,
    'message0': `Draw screen`,
    'args0': [],
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': `Draws the screen`,
  },
  // Standard kernel's  undocumented "shakescreen" hook (see
  // generateShakeScreenChecks'  comment in generators/bbasic/
  // background.js for the real per-frame mechanism this drives) - a whole-
  // screen effect, not a background/playfield one specifically, same
  // reasoning draw_screen above already lives in this file despite not
  // being "background_"-prefixed. Self-contained, unlike every other
  // trigger block in this codebase (Fire/Bounce/Seek/Fade all leave their
  // timing up to the user) - confirmed with the user: a raw on/off
  // toggle only sets a constant one-scanline offset, not an actual
  // vibration, so a useful "shake" needs the frame-by-frame alternation
  // built in, not left for the user to wire up themselves.
  {
    'type': `screen_shake`,
    'message0': `${BACKGROUND_ICON} Shake screen for %1 frames`,
    'args0': [
      {
        'type': 'input_value',
        'name': 'FRAMES',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'Vibrates the screen up and down one scanline, every other frame, for roughly this many frames (at most 127; a longer count becomes 127), then stops. Trigger it once; it keeps running every frame, even from an "if" that is only briefly true. Triggering it again while shaking restarts the countdown.',
  },
  // DPC+ only (see blockly-toolbox.xml.hbs's own {{#if kernelIsDpcPlus}}
  // gate) - the standard kernel derives its playfield row height from
  // pfres/pfrowheight, both compile-time constants with no DPC+ equivalent;
  // DPC+ instead reads it every frame from a runtime register (DFxFRACINC)
  // that nothing initializes on its own (confirmed: no default anywhere in
  // DPCplus_kernel.asm's startup) - so a project with no block like this
  // one anywhere would render its playfield at whatever height happens to
  // be left in uninitialized RAM. See generators/bbasic/background.js's
  // generateDpcPlusRowHeight for the actual DFxFRACINC math.
  {
    'type': `background_set_dpc_plus_row_height`,
    'message0': `${BACKGROUND_ICON} Set playfield row height to %1 scanlines`,
    'args0': [
      {
        'type': 'input_value',
        'name': 'SCANLINES',
        'check': 'Number',
      },
    ],
    'inputsInline': true,
    'previousStatement': null,
    'nextStatement': null,
    'colour': BACKGROUND_COLOR,
    'tooltip': 'DPC+ only: sets how many scanlines tall each playfield row is. DPC+ has no default, so run this somewhere (once at startup is enough) or the height is whatever is left in RAM. Per-row playfield/background color resolution (Options tab) follows this height. Running it again with a different value re-flows every row live.',
  },
]);

// Fires once, the moment a matching background_fade_to block (same
// register) actually reaches its  target color, regardless of which way
// brightness was moving to get there - see
// resolveBackgroundFadeFinishedWatches/backgroundFadeFinishedBit above for
// how this is resolved to one of fadeFlagsVarName's  fixed
// bits, and generators/bbasic/background.js for where that bit actually
// gets set (inside the per-frame check's  step branch, only the exact
// frame a step causes it to reach the target, either direction) and
// checked-and-cleared (this block's  generator). Used to have its
// DIRECTION dropdown (fading in/brightening vs fading out/dimming), removed
// since a project reacting to "this fade is done" regardless of direction
// needed two near-identical copies of this block wired to the same DO stack
// - background_fade_to itself never states a direction either (it
// auto-detects which way to go from the current color), so there was no
// direction-aware trigger to actually pair a direction-specific watch
// against in the first place. A fade that starts already AT its target
// (nothing to actually step) still fires this, on that same first active
// frame - confirmed as a real reported bug: a project fading the playfield
// to a color that happened to share its starting color's luminance nibble
// (hue commits instantly regardless, only luminance ramps - see
// generators/bbasic/background.js's  buildFadeCheckAsm) took the
// "already" shortcut on frame one and silently never reported completion,
// even though the register visibly was at its target the whole time.
Blockly.Blocks['background_fade_finished'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} When`)
        .appendField(new Blockly.FieldDropdown([
          ['Background', 'COLUBK'],
          ['Playfield', 'COLUPF'],
        ]), 'VAR')
        .appendField(`${COLOR_ICON} color has finished fading`);
    this.appendStatementInput('DO');
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour(BACKGROUND_COLOR);
    this.setTooltip('Runs the blocks inside once when a matching "Fade" block (same Background/Playfield choice) reaches its target color. Does nothing if no matching fade runs in the project.');
  },
};

// Runs its blocks once, the moment background_scroll lands a row-step on the
// top or bottom row - see backgroundScrollEdgeFlagsVarName. Works like
// background_fade_finished above (the flag is set by the scroll block and
// cleared here as the blocks run).
Blockly.Blocks['background_scroll_edge_reached'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} When playfield scroll reaches the`)
        // (An Atari 7800 map can be wider than the screen: it has a left and a right edge too.)
        .appendField(new Blockly.FieldDropdown(() => [
          ['Top', 'top'],
          ['Bottom', 'bottom'],
          ...(is7800((useConfigurationStorage() || {}).value) ? [['Left', 'left'], ['Right', 'right']] : []),
        ]), 'EDGE');
    this.appendStatementInput('DO');
    this.setPreviousStatement(true);
    this.setNextStatement(true);
    this.setColour(BACKGROUND_COLOR);
    this.setTooltip('Runs the blocks inside once each time a "Playfield scroll" (Up/Down) moves the view onto the top or bottom row of the current background. Reaching the edge by "Set background scroll to row" or by switching backgrounds does not count.');
  },
};

// Plain, always-current boolean read of fadeActiveBit - not an
// event like background_fade_finished above (nothing to "watch" or clear),
// just whatever the bit currently holds: true from the moment a matching
// background_fade_to block triggers until the per-frame check (see
// generateBackgroundFadeChecks) steps that register's color onto its exact
// target, false the rest of the time, including before the first trigger.
Blockly.Blocks['background_fade_active'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BACKGROUND_ICON} Is`)
        .appendField(new Blockly.FieldDropdown([
          ['Background', 'COLUBK'],
          ['Playfield', 'COLUPF'],
        ]), 'VAR')
        .appendField(`${COLOR_ICON} color fade active?`);
    this.setOutput(true, 'Boolean');
    this.setColour(BACKGROUND_COLOR);
    this.setTooltip('True from when a "Fade" block starts a fade of the Background or Playfield color until it reaches its target, false otherwise.');
  },
};

// In a 7800 project the Draw blocks put down a tile (a playfield pixel is a cell of the map there): the blocks get its number, the
// Playfield tab's Tile n (see generators/b7800/pf-draw.js; the first solid tile when it is left empty).
['background_fill_circle', 'background_fill_area', 'background_draw_line', 'background_change_hv_line', 'background_flood_fill',
  'background_generate_terrain'].forEach((type) => {
  const {init} = Blockly.Blocks[type];
  Blockly.Blocks[type].init = function() {
    init.call(this);
    if (!projectIs7800()) return;
    this.appendValueInput('DRAWTILE').setCheck('Number').appendField('tile');
    this.setInputsInline(true);
  };
});
