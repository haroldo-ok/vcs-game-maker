'use strict';

// The ROM bytes a graphic takes, shown to the right of its ID on the Sprites, Playfield and Title tabs. Two numbers:
// - worked out from the picture while it is drawn (estimate*): the rows and colors the build keeps, a picture repeated in an animation counted
//   once, and about what the code that shows it takes (title graphics: titleCardGraphicBytes in generators/bbasic/titlescreen.js). It does not
//   know the project's blocks (which players use an animation, scrolling, backgrounds kept as runs or tiles), so it is about.
// - measured by the last good build (setMeasuredGraphicBytes, called by hooks/rom.js): the bytes between the labels the build puts around each
//   animation and background (see wrapRelocatableGraphics in generators/bbasic.js), with the data the DPC+ build keeps apart from the code
//   (its graphics bank), and the data bytes of each title graphic. A graphic shows the measured number until it is changed again.
import Vue from 'vue';
import VueCompositionApi, {ref} from '@vue/composition-api';
import {isWideAnimation} from './wide-sprite';
import {isSingleHeight} from './sprite-lines';
import {isPxe, pfBuffersOf} from './pxe';

Vue.use(VueCompositionApi);

// About what the code that shows a graphic takes, besides its data (measured in builds of the test projects: an animation of one picture, of
// several (its picture tables, a few bytes a picture more), on the standard kernel and on DPC+ / PXE, whose code writes through the data fetchers).
const ANIMATION_CODE = {standard: {one: 54, several: 90, perPicture: 4}, dpc: {one: 120, several: 170, perPicture: 5}};
const BACKGROUND_CODE = 20;
const DEFAULT_ROW_COLOR = 0x0E;
const DEFAULT_BK_ROW_COLOR = 0x00;

const rowsKey = (rows) => JSON.stringify(rows || []);
const hasColor = (colors) => (colors || []).some((color) => color !== null && color !== undefined && color !== DEFAULT_ROW_COLOR);
// (DPC+ and PXE: PXE is kept as the dpcplus kernel with pxe on.)
const notStandard = (config) => (config || {}).kernel === 'dpcplus';

/**
 * About how many ROM bytes an animation of the Sprites tab takes for one player that shows it.
 * @param {!Object} animation
 * @param {!Object} config The project's configuration.
 * @param {!Array<!Object>} animations Every animation of the project (on DPC+ the row colors are kept for all of them once one has any).
 * @return {number}
 */
export const estimateAnimationBytes = (animation, config, animations = [animation]) => {
  const frames = (animation && animation.frames) || [];
  if (!frames.length) return 0;
  // DPC+ and PXE keep each row twice unless the animation is 1 line; a wide animation keeps both halves of its pictures.
  const rowFactor = notStandard(config) && !isSingleHeight(animation, config) ? 2 : 1;
  const pictureFactor = rowFactor * (isWideAnimation(animation) ? 2 : 1);
  const colored = notStandard(config) ? animations.some((each) => ((each && each.frames) || []).some((frame) => hasColor(frame.rowColors))) :
    !!((config || {}).enablePlayer0SpriteColors || (config || {}).enablePlayer1SpriteColors);
  const pictures = new Map();
  const colorLists = new Map();
  frames.forEach((frame) => {
    const rows = (frame.pixels || []).length;
    pictures.set(rowsKey(frame.pixels), rows);
    if (colored) colorLists.set(rowsKey((frame.pixels || []).map((_, i) => (frame.rowColors || [])[i] ?? DEFAULT_ROW_COLOR)), rows);
  });
  const sum = (map, factor) => [...map.values()].reduce((total, rows) => total + rows * factor, 0);
  const sizes = ANIMATION_CODE[notStandard(config) ? 'dpc' : 'standard'];
  const code = frames.length > 1 ? sizes.several + pictures.size * (sizes.perPicture + (colored ? 2 : 0)) : sizes.one + (colored ? 4 : 0);
  return sum(pictures, pictureFactor) + sum(colorLists, rowFactor) + code;
};

/**
 * About how many ROM bytes a background of the Playfield tab takes: a byte a row for each 8 columns of the playfield (4 at 32 columns, more on
 * PXE's wider ones), a byte a row for each kind of row color it has.
 * @param {!Object} background
 * @param {!Object} config The project's configuration.
 * @return {number}
 */
export const estimateBackgroundBytes = (background, config) => {
  const rows = ((background && background.pixels) || []).length;
  if (!rows) return 0;
  const colorBytes = (list) => (hasColor(list) ? list.length || rows : 0);
  return rows * pfBuffersOf(config) + colorBytes(background.rowColors) + colorBytes(background.bkRowColors) + BACKGROUND_CODE;
};

// A short number for what a graphic is, to tell whether it changed since the build measured it (or the kernel did: DPC+ and PXE apart, and
// PXE's playfield width).
// Not what the build does not put in the ROM: the name, the preview's width, and a row color list of only the default color (the Sprites and
// Playfield tabs fill one in when they show a graphic saved without it, which is not a change).
const FINGERPRINT_SKIPPED = new Set(['name', 'previewWidthScale']);
const DEFAULT_LIST_COLORS = {rowColors: DEFAULT_ROW_COLOR, bkRowColors: DEFAULT_BK_ROW_COLOR};
const fingerprintValue = (key, value) => {
  if (FINGERPRINT_SKIPPED.has(key)) return undefined;
  if (key in DEFAULT_LIST_COLORS && Array.isArray(value) && value.every((color) => color === null || color === undefined || color === DEFAULT_LIST_COLORS[key])) {
    return undefined;
  }
  return value;
};

export const graphicFingerprint = (value, config) => {
  const text = JSON.stringify(value, fingerprintValue) + '|' + ((config || {}).kernel || 'standard') + (isPxe(config) ? '|pxe' + pfBuffersOf(config) : '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
};

// --- Measured by the build ---

const DATA_LINE = /^\s*(?:\.byte|byte|dc\.b|\.word|word|dc\.w|hex)\s+(.*)$/i;
const LABEL_DEFINITION = /^\.?([A-Za-z_]\w*)\s*(?:=\s*\.?([A-Za-z_]\w*))?\s*(?:;.*)?$/;
// The names of the data batari Basic keeps apart from the statements that use it on DPC+ (in its graphics bank), of the picture tables of an
// animation (see utils/dpc-picture-tables.js), and of a background kept as tiles or runs: its description, its map or its runs (see
// generators/bbasic/pf-tiles.js; not the tiles, which all the backgrounds share).
const DATA_NAME = new RegExp('\\b(player(?:color)?L\\d+_\\d+|PF\\d?_data\\d+|pfcolorlabel\\d+|playfieldcolor\\w+|backgroundcolor\\w+|_dpcpic_[gc]_\\w+|' +
  '_pftile_desc\\d+|_pftile_map\\d+|_pfrun_desc\\d+|_pfrun_data\\d+)\\b', 'g');

const dataLineBytes = (line) => {
  const match = DATA_LINE.exec(line.replace(/;.*/, ''));
  if (!match) return null;
  const items = match[1].trim();
  if (/^hex$/i.test(line.trim().split(/\s+/)[0])) return items.replace(/\s+/g, '').length / 2;
  const count = items.split(',').filter((item) => item.trim()).length;
  return /word|dc\.w/i.test(line) ? count * 2 : count;
};

// The assembly's lines, where each label is defined, and an index to find a unit's labels quickly.
const indexAssembly = (asm) => {
  const lines = String(asm || '').replace(/\r/g, '').split('\n');
  const definitions = new Map();
  lines.forEach((line, i) => {
    if (/^\s/.test(line) || !line) return;
    const match = LABEL_DEFINITION.exec(line);
    if (match && !definitions.has(match[1])) definitions.set(match[1], {line: i, alias: match[2] || null});
  });
  return {lines, definitions};
};

// The data lines after a label (to the first line that is not data): their numbers and their bytes.
const dataLinesAfter = (lines, at) => {
  const found = [];
  let total = 0;
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*;/.test(line)) continue;
    const bytes = dataLineBytes(line);
    if (bytes === null) break;
    found.push(i);
    total += bytes;
  }
  return {found, total};
};

// (A label of code written in a bank has the scope "0." in front of it in the symbol table.)
const addressOf = (symbolmap, name) => [`0.${name}`, name, `.${name}`].map((key) => symbolmap[key]).find((address) => address !== undefined);

// The bytes between two labels of the symbol table, 0 without them.
const spanBytes = (symbolmap, first, last) => {
  const start = addressOf(symbolmap, first);
  const end = addressOf(symbolmap, last);
  return start === undefined || end === undefined || end < start ? 0 : end - start;
};

// The bytes between a unit's two labels and the data its code names that is kept elsewhere; null without the labels.
const labeledBytes = (index, symbolmap, key, first, last) => {
  const start = addressOf(symbolmap, `${key}${first}`);
  const end = addressOf(symbolmap, `${key}${last}`);
  if (start === undefined || end === undefined || end < start) return null;
  let total = end - start;
  const from = index.definitions.get(`${key}${first}`);
  const to = index.definitions.get(`${key}${last}`);
  if (!from || !to) return total;
  const counted = new Set();
  // (The lines of the unit, then the data lines of each data it names: a background's description names its map or its runs.)
  const pending = Array.from({length: to.line - from.line - 1}, (_, i) => from.line + 1 + i);
  while (pending.length) {
    for (const match of index.lines[pending.shift()].replace(/;.*/, '').matchAll(DATA_NAME)) {
      let name = match[1];
      let definition = index.definitions.get(name);
      // (A picture table's name is set to the data of its statement.)
      if (definition && definition.alias) {
        name = definition.alias;
        definition = index.definitions.get(name);
      }
      if (!definition || counted.has(name) || (definition.line > from.line && definition.line < to.line)) continue;
      counted.add(name);
      const {found, total: bytes} = dataLinesAfter(index.lines, definition.line);
      total += bytes;
      pending.push(...found);
    }
  }
  return total;
};

/**
 * The bytes of a relocatable graphics unit of a build (an animation of a player, a background): from its _reloc_entry label to its _reloc_end label,
 * and the data its code names that is kept elsewhere (the DPC+ graphics bank). Null when the build has no such unit.
 * @param {{lines: !Array<string>, definitions: !Map}} index From indexAssembly.
 * @param {!Object<string, number>} symbolmap
 * @param {string} key
 * @return {?number}
 */
const unitBytes = (index, symbolmap, key) => {
  // (A DPC+ background loaded in the subroutine of the backgrounds has the labels _bytes_s and _bytes_e instead, and so do the rows of a
  // background in the standard kernel's scroll subroutine, whose unit is then empty: the bytes of both.)
  const parts = [['_reloc_entry', '_reloc_end'], ['_bytes_s', '_bytes_e']].map(([first, last]) => labeledBytes(index, symbolmap, key, first, last))
      .filter((bytes) => bytes !== null);
  return parts.length ? parts.reduce((total, bytes) => total + bytes, 0) : null;
};

/**
 * The data bytes of a title graphic's text (its tables of pictures, row colors and ball), for the build to record.
 * @param {string} code
 * @return {number}
 */
export const titleDataBytes = (code) => String(code || '').split('\n').reduce((total, line) => total + (dataLineBytes(line) || 0), 0);

const measured = ref({sprites: {}, backgrounds: {}, title: {}, titleTotal: null, data: {}, text: {}, sounds: {}, songs: {}});

// What the last good build measured: {sprites: {id: {bytes, fingerprint}}, backgrounds: {...}, title: {"screen:card": {...}}}.
export const useMeasuredGraphicBytes = () => measured;

/**
 * Records what a good build measured.
 * @param {{asm: string, symbolmap: !Object<string, number>, config: !Object, animations: !Array<!Object>, backgrounds: !Array<!Object>,
 *   titleScreens: !Array<!Object>, titleCardBytes: !Object<string, number>, titlePlayerBytes: !Object<number, number>,
 *   titleBallKeys: !Object<string, string>, playerCount: number}} build
 *   (titlePlayerBytes: the bytes the title's Player sprites cards keep for each animation, by its place in the list; titleBallKeys: the
 *   kernel copy of each title graphic with the ball, by its card.)
 */
export const setMeasuredGraphicBytes = ({asm, symbolmap, config, animations, backgrounds, titleScreens, titleCardBytes, titlePlayerBytes, titleBallKeys,
  playerCount, titleSubroutine, dataTables, textStrings, textEntryBytes, soundEffects, songs, songNoteBytes}) => {
  const index = indexAssembly(asm);
  const sprites = {};
  (animations || []).forEach((animation, i) => {
    // Every player that shows the animation has its copy: the bytes of all of them.
    let bytes = null;
    let copies = 0;
    for (let n = 0; n < playerCount; n++) {
      const size = unitBytes(index, symbolmap, `player${n}animation${i}`);
      if (size !== null) {
        bytes = (bytes || 0) + size;
        copies++;
      }
    }
    // (And the copy a Player sprites card of the title screen keeps: an animation only the title shows is in the ROM too.)
    const title = (titlePlayerBytes || {})[i];
    if (title) bytes = (bytes || 0) + title;
    sprites[animation.id] = {bytes, copies, title: !!title, fingerprint: graphicFingerprint(animation, config)};
  });
  const backgroundSizes = {};
  (backgrounds || []).forEach((background) => {
    backgroundSizes[background.id] = {bytes: unitBytes(index, symbolmap, `background${background.id}`),
      fingerprint: graphicFingerprint(background, config)};
  });
  const title = {};
  (titleScreens || []).forEach((screen) => (screen.cards || []).forEach((card) => {
    const key = `${screen.id}:${card.id}`;
    let bytes = titleCardBytes && titleCardBytes[key] !== undefined ? titleCardBytes[key] : null;
    // (A graphic with the ball: and the ball's code in its kernel copy, its setup and its loop, see 48x2_N_kernel.asm. A graphic that uses
    // the tables of an earlier one has no loop: it uses that one's.)
    const ballKey = (titleBallKeys || {})[key];
    if (bytes !== null && ballKey) {
      bytes += spanBytes(symbolmap, `pf${ballKey}_ball_setup`, `pf${ballKey}_ball_setup_end`) +
        spanBytes(symbolmap, `pf${ballKey}_ball_next`, `pf${ballKey}_ball_end`);
    }
    title[key] = {bytes, dataOnly: true, ball: !!ballKey, fingerprint: graphicFingerprint(card, config)};
  }));
  // The whole title screen (the Title tab's total): its subroutine, from its label to the label after its return (the kernel copies, the code
  // of the pages and every graphic's data), null when the build has no title screen.
  const titleStart = titleSubroutine ? addressOf(symbolmap, titleSubroutine) : undefined;
  const titleEnd = titleSubroutine ? addressOf(symbolmap, `${titleSubroutine}__end`) : undefined;
  const titleTotal = {bytes: titleStart !== undefined && titleEnd !== undefined && titleEnd > titleStart ? titleEnd - titleStart : null,
    fingerprint: titleTotalFingerprint(titleScreens, config)};
  // (The Text tab's entries: their bytes in the text table as the generator wrote it, see textEntryBytes in generators/bbasic/text-minikernel.js.)
  const text = {};
  (textStrings || []).forEach((entry) => {
    const bytes = (textEntryBytes || {})[entry.id];
    text[entry.id] = {bytes: bytes === undefined ? null : bytes, note: 'its rows in the text table, and its characters again for the scrolling blocks ' +
      'when it is longer than the text shows', fingerprint: graphicFingerprint(entry, config)};
  });
  measured.value = {sprites, backgrounds: backgroundSizes, title, titleTotal, data: dataTableSizes(index, symbolmap, dataTables || [], config), text,
    sounds: soundEffectSizes(symbolmap, soundEffects || [], config), songs: {}};
  // (The Music tab's songs: the pages of note data each stored, see songNoteDataBytesOf in generators/bbasic/music.js.)
  (songs || []).forEach((song) => {
    const bytes = (songNoteBytes || {})[song.id];
    measured.value.songs[song.id] = {bytes: bytes === undefined ? null : bytes,
      note: 'its note data; a pattern another song plays too is counted with the song that stored it first, and the order of its patterns ' +
        'and the instrument tables the songs share are not counted', fingerprint: graphicFingerprint(song, config)};
  });
};

// The bytes of each data table in a build (the Data and Scene tabs): a table is written in each bank that reads it, after a jump over it (3 bytes),
// as _dt_<id>_<name>_b<bank> (see generateDataTables); a far table once, after the return of its read subroutine _dtfar_<id> (the subroutine
// with it, see registerFarDataTable). Null for a table the build left out (no block reads it).
const dataTableSizes = (index, symbolmap, dataTables, config) => {
  const sizes = {};
  dataTables.forEach((table) => {
    const label = new RegExp(`^_dt_${table.id}(_|$)`);
    let bytes = null;
    let copies = 0;
    const farStart = addressOf(symbolmap, `_dtfar_${table.id}`);
    const farEnd = addressOf(symbolmap, `_dtfar_${table.id}__end`);
    const far = farStart !== undefined && farEnd !== undefined && farEnd > farStart;
    if (far) {
      bytes = farEnd - farStart;
      copies = 1;
    } else {
      index.definitions.forEach((definition, name) => {
        if (!label.test(name)) return;
        bytes = (bytes || 0) + 3 + dataLinesAfter(index.lines, definition.line).total;
        copies++;
      });
    }
    sizes[table.id] = {bytes, copies, far,
      note: bytes === null ? null : far ? 'once, with the subroutine that reads it from other banks' :
        copies > 1 ? `${copies} copies: one in each bank that reads it, each with a jump over it` : 'with the jump over it',
      fingerprint: graphicFingerprint(table, config)};
  });
  return sizes;
};

// The bytes of each sound effect in a build (the Sound tab): the code of every Play sound block that plays it, between the labels
// _sfxbytes_<id>_<n>_s and _e around each (see soundfx_play in generators/bbasic/soundfx.js). Null when no block plays it. The envelope and pitch
// tables the sounds share are not counted.
const SOUND_BYTES_LABEL = /^(?:0\.)?\.?_sfxbytes_(\d+)_(\d+)_(s|e)$/;
const soundEffectSizes = (symbolmap, soundEffects, config) => {
  const ends = {};
  Object.keys(symbolmap || {}).forEach((name) => {
    const match = SOUND_BYTES_LABEL.exec(name);
    if (!match) return;
    const key = `${match[1]}_${match[2]}`;
    (ends[key] || (ends[key] = {id: match[1]}))[match[3]] = symbolmap[name];
  });
  const totals = {};
  Object.values(ends).forEach(({id, s, e}) => {
    if (s === undefined || e === undefined || e < s) return;
    const total = totals[id] || (totals[id] = {bytes: 0, plays: 0});
    total.bytes += e - s;
    total.plays++;
  });
  const sizes = {};
  soundEffects.forEach((sound) => {
    const total = totals[String(sound.id)];
    sizes[sound.id] = {bytes: total ? total.bytes : null,
      note: total ? `the code of the ${total.plays === 1 ? 'Play sound block' : `${total.plays} Play sound blocks`} that ${total.plays === 1 ? 'plays' : 'play'} it; ` +
        'the envelope and pitch tables the sounds share are not counted' : null,
      fingerprint: graphicFingerprint(sound, config)};
  });
  return sizes;
};

/**
 * The bytes of a sound effect's code for one Play sound block, worked out from its settings and the other sounds of the project: the four
 * sound registers and its length, written as numbers (4 bytes each); the number of the sound a channel plays when a sound of the project
 * changes pitch (4 more); the envelope stage when a sound of the project has an envelope or steps (4 more), and the number of its shape
 * when the shapes are not in one table (4 more). See soundfx_play in generators/bbasic/soundfx.js. (A build may leave out a load the line
 * before already made, and a looping sound sets the number too: about.)
 * @param {!Object} sound
 * @param {!Array<!Object>=} sounds Every sound of the project.
 * @param {boolean=} flat Whether the envelope shapes are in one table (see envelopeFlatOn).
 * @return {?number} Null for an AtariVox sound (its bytes are the speech data's).
 */
export const soundEffectBytesEstimate = (sound, sounds = [sound], flat = true) => {
  if (!sound || sound.isAtariVox) return null;
  const either = (s, test) => !!s && (test(s) || (!!s.arm && test(s.arm)));
  const hasEnvelope = (s) => either(s, (x) => x.envelope || x.staircase);
  const changesPitch = (s) => either(s, (x) => x.sweep || x.pitchEnvelope || x.arpeggio);
  const all = (sounds || []).filter((s) => s && !s.isAtariVox).concat([sound]);
  const envelope = all.some(hasEnvelope);
  return 20 + (all.some(changesPitch) ? 4 : 0) + (envelope ? (flat ? 4 : 8) : 0);
};
export const SOUND_BYTES_ESTIMATE_TITLE = 'About how many ROM bytes the code of one Play sound block takes for this sound (each block that plays it ' +
  'has its code); a build measures every block that plays it';

/**
 * The bytes a data table takes, worked out from its values: one copy, with the 3 byte jump over it.
 * @param {!Object} table
 * @return {number}
 */
export const dataTableBytesEstimate = (table) => ((table && table.values) || []).length + 3;
export const DATA_BYTES_ESTIMATE_TITLE = 'About how many ROM bytes this table takes: its values and the jump over them, for one bank that reads it ' +
  '(each bank that reads it has a copy); a build measures it';

/**
 * The fingerprint of the whole title screen for its total: every page and card as they are now.
 * @param {!Array<!Object>} titleScreens
 * @param {!Object} config
 * @return {number}
 */
export const titleTotalFingerprint = (titleScreens, config) => graphicFingerprint(titleScreens || [], config);

/**
 * What to show to the right of a graphic's ID: the number the last build measured while the graphic is as it was then, else the estimate.
 * @param {?{bytes: ?number, fingerprint: number}} entry What the build measured for the graphic.
 * @param {*} graphic The graphic now.
 * @param {!Object} config
 * @param {?number} estimate
 * @param {string=} what What the item is called in the tooltips.
 * @param {?string=} estimateTitle The tooltip of the estimate, when not a graphic's.
 * @return {?{text: string, title: string}} Null when there is nothing to show.
 */
export const graphicBytesLabel = (entry, graphic, config, estimate, what = 'graphic', estimateTitle = null) => {
  if (entry && entry.fingerprint === graphicFingerprint(graphic, config)) {
    if (entry.bytes === null) {
      return {text: 'not in ROM', title: `The last build did not put this ${what} in the ROM: no block ${what === 'graphic' ? 'shows' : 'uses'} it`};
    }
    if (entry.note !== undefined) {
      return {text: `${entry.bytes} bytes`, title: `The ROM bytes of this ${what} in the last build` + (entry.note ? ` (${entry.note})` : '')};
    }
    if (entry.dataOnly) {
      return {text: `${entry.bytes} bytes`,
        title: 'The ROM bytes of this graphic\'s data in the last build' +
          (entry.ball ? ', with the code of its ball (its setup, and its loop unless an earlier graphic has the same tables)' : '') +
          ' (a picture that an earlier graphic has too is kept once, with that one)'};
    }
    return {text: `${entry.bytes} bytes`, title: 'The ROM bytes of this graphic in the last build, with the code that shows it' +
      (entry.copies > 1 ? ` (${entry.copies} players show it, each with its copy)` : '') +
      (entry.title ? (entry.copies ? ', and its copy on the title screen\'s Player sprites card' : ': its copy on the title screen\'s Player sprites card') : '')};
  }
  if (estimate === null || estimate === undefined) return null;
  return {text: `≈${Math.round(estimate)} bytes`,
    title: estimateTitle || 'About how many ROM bytes this graphic takes, worked out from the picture (an animation: for one player that shows it); ' +
      'a build measures it exactly'};
};
