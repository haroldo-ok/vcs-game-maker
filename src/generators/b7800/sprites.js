'use strict';

// The sprites of an Atari 7800 project (generators/b7800.js): the 7800 has no player hardware, so the program draws each sprite every
// frame with plotsprite, from a table of sprites in RAM, and the sprite blocks (Player 0 and up, as on the 2600) read and write that
// table.
//
// Each animation of the Sprites tab is made into graphics in the format it picked of those the screen shows (utils/sprite-7800.js): a
// PNG for each frame (indexed by the pixels' values, 0 see-through), read by incgraphic. The frames of an animation follow one another in one graphics block, so plotsprite
// draws frame n of it by its number; they all get the width and height of the largest one (a frame taller than a zone is a tall sprite,
// whole zones high). Tables give each animation's number of frames, the frame durations (in frames of the game), its palette and height.
//
// The table of the sprites (a byte a sprite in each, Player 0 first): _sprx and _spry (the top left corner, in pixels), _spra (the
// animation), _sprf (its frame), _sprt (the frames the frame has left), _sprp (the palette, 0 to 7), _sprs (bits: 0 shown, 1 plays once,
// 2 has played to its end, 3 got to its end this frame). Only the sprites the blocks name are kept; they start shown, on animation 0.
//
// Every frame (commongamelogic, between clearscreen and drawscreen) each sprite's animation moves on and the shown ones are drawn, the
// highest number first, so Player 0 is drawn over the others as on the 2600.
import {usePlayerAnimationsStorage} from '../../hooks/project';
import {processPlayerAnimationsStorageDefaults} from '../bbasic/sprites';
import {clampFrameDuration} from '../../utils/duration';
import {encodeIndexedPng} from '../../utils/png-indexed';
import {FORMATS_7800, clampValue, formatOf, hasFramePalette, incgraphicColors, paletteOf, pngIndexOf} from '../../utils/sprite-7800';
import {playfieldToMatrix} from '../../utils/pixels';
import {isIdMode} from '../../blocks/name-or-id';

// (The PNG's colors only have to differ: incgraphic reads the index.)
const PNG_PALETTE = Array.from({length: 16}, (_, i) => [(i * 53) & 255, (i * 97 + 40) & 255, (i * 151 + 80) & 255]);
// A graphics block is 256 bytes across.
const BLOCK_BYTES = 256;
// The missiles and the ball: their widths (color clocks, by the 2600's width code) and the tallest they are drawn (rows).
const OBJECT_NAMES = ['missile0', 'missile1', 'ball'];
const OBJECT_WIDTHS = [1, 2, 4, 8];
const OBJECT_ROWS = 16;

// A frame's pixels as rows of color numbers (0 see-through): the Sprites tab keeps them as rows of numbers (1 on a 2600 project; see
// utils/pixels.js for how a project file writes them).
const rowsOf = (pixels) => (Array.isArray(pixels) ? pixels : playfieldToMatrix(String(pixels || '.')))
    .map((row) => (Array.isArray(row) ? row : []).map((pixel) => (pixel === true ? 1 : Math.max(0, Math.round(Number(pixel)) || 0))));

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name, order) => B.valueToCode(block, name, order === undefined ? B.ORDER_NONE : order);

  // The project's animations (the default ones when it has none).
  const animations = () => processPlayerAnimationsStorageDefaults(usePlayerAnimationsStorage()).animations || [];

  // The sprite a block names (its Player dropdown); the sprite becomes one the program keeps.
  const spriteOf = (block) => {
    const raw = block.getFieldValue('PLAYER');
    if (!/^\d+$/.test(String(raw))) throw new Error(`"${block.toString(40)}": the pool and colliding sprites are not on the Atari 7800 yet`);
    const index = Number(raw);
    B.spritesUsed.add(index);
    return index;
  };
  // (For the sprite effects too: b7800/sprite-effects.js.)
  B.spriteOfBlock = spriteOf;
  const at = (table, index) => `${B.devVar(table)}[${index}]`;
  // What a Player get / set / change block's VAR names, without the player: x, y, animation, frame, realcolor, visibility, ...
  const propertyOf = (block) => {
    const raw = String(block.getFieldValue('VAR') || '');
    const match = /^(?:__)?player(?:\d+|pool|poolall|colliding)(.*?)_?$/.exec(raw);
    return match ? match[1].replace(/^size_3$/, 'flip').replace(/^size_w$/, 'width') : raw;
  };
  const notYet = (block, what) => new Error(`"${block.toString(40)}": ${what} is not on the Atari 7800 yet`);

  // A sprite's animation or frame set through the subroutines (see spriteSubroutines): the lines that call them.
  const setAnimationLines = (sprite, animationCode, startFrame, playsOnce) => [
    `${B.devVar('_sprw')} = ${sprite}`, `${B.devVar('_sprv')} = ${animationCode}`, `${B.devVar('_sprfr')} = ${startFrame}`,
    `${B.devVar('_spran')} = ${playsOnce ? 1 : 0}`, 'gosub _sprsetanim'];
  const setFrameLines = (sprite, frameCode) => [
    `${B.devVar('_sprw')} = ${sprite}`, `${B.devVar('_sprfr')} = ${frameCode}`, 'gosub _sprsetframe'];
  const loopOf = (block) => !block.getField('LOOP') || block.getFieldValue('LOOP') === 'TRUE';

  // ---------------------------------------------------------------- Blocks
  forBlock['sprite_player_get'] = function(block) {
    const sprite = spriteOf(block);
    const property = propertyOf(block);
    const simple = {x: '_sprx', y: '_spry', animation: '_spra', frame: '_sprf', realcolor: '_sprp'};
    if (simple[property]) return [at(simple[property], sprite), B.ORDER_MEMBER];
    if (property === 'visible') return [`${at('_sprs', sprite)} & 1`, B.ORDER_BITWISE];
    if (property === 'height' || property === 'width') {
      B.spriteTablesUsed.add(property);
      const held = B.preambleResult();
      return [`${held} = ${at('_spra', sprite)}\n${held} = _anim${property}[${held}]\n${held}`, B.ORDER_ATOMIC];
    }
    throw notYet(block, property === 'flip' ? 'Horizontal flip' : property);
  };

  forBlock['sprite_player_set'] = function(block) {
    const sprite = spriteOf(block);
    const property = propertyOf(block);
    const input = block.getInputTargetBlock('VALUE');
    if (property === 'visibility') {
      const flags = B.devVar('_sprflags');
      const code = value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0';
      const literal = B.literalOf(code);
      const lines = [`${flags} = ${at('_sprs', sprite)} & 254`];
      if (literal !== null) {
        if (literal) lines.push(`${flags} = ${flags} | 1`);
      } else {
        const skip = B.newLabel('show');
        if (input && B.isBooleanBlock(input)) B.jumpIf(input, skip, false, lines);
        else lines.push(`if ${code} = 0 then goto ${skip}`);
        lines.push(`${flags} = ${flags} | 1`, `@${skip}`);
      }
      lines.push(`${at('_sprs', sprite)} = ${flags}`);
      // ("Move it away" of the sprite pool's release: off the bottom of the screen too.)
      if (block.getField('ORIGIN') && block.getFieldValue('ORIGIN') === 'TRUE' && literal === 0) lines.push(`${at('_spry', sprite)} = 255`);
      return lines.join('\n') + '\n';
    }
    const code = value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0';
    if (property === 'x' || property === 'y') return `${at(`_spr${property}`, sprite)} = ${code}\n`;
    if (property === 'realcolor') return `${at('_sprp', sprite)} = (${code}) & 7\n`;
    if (property === 'animation') return setAnimationLines(sprite, code, 255, !loopOf(block)).join('\n') + '\n';
    if (property === 'frame') return setFrameLines(sprite, code).join('\n') + '\n';
    throw notYet(block, property === 'flip' ? 'Horizontal flip' : property);
  };

  forBlock['sprite_player_change'] = function(block) {
    const sprite = spriteOf(block);
    const property = propertyOf(block);
    const delta = value(block, 'DELTA', B.ORDER_ADDITION) || '0';
    if (property === 'x' || property === 'y') {
      const name = at(`_spr${property}`, sprite);
      return `${name} = ${name} + ${delta}\n`;
    }
    if (property === 'realcolor') return `${at('_sprp', sprite)} = (${at('_sprp', sprite)} + ${delta}) & 7\n`;
    if (property === 'animation') return setAnimationLines(sprite, `${at('_spra', sprite)} + ${delta}`, 255, !loopOf(block)).join('\n') + '\n';
    if (property === 'frame') return setFrameLines(sprite, `${at('_sprf', sprite)} + ${delta}`).join('\n') + '\n';
    throw notYet(block, property === 'flip' ? 'Horizontal flip' : property);
  };

  forBlock['sprite_player_animation_select'] = function(block) {
    return [String(Number(block.getFieldValue('VAR')) || 0), B.ORDER_ATOMIC];
  };
  forBlock['sprite_player_set_animation'] = function(block) {
    const sprite = spriteOf(block);
    const restart = block.getFieldValue('RESTART') === 'TRUE';
    if (isIdMode(block)) {
      return setAnimationLines(sprite, value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0', restart ? 0 : 255, !loopOf(block)).join('\n') + '\n';
    }
    const start = Math.max(1, Math.min(255, Math.round(Number(block.getFieldValue('START')) || 1)));
    return setAnimationLines(sprite, String(Number(block.getFieldValue('VAR')) || 0), restart ? start - 1 : 255, !loopOf(block)).join('\n') + '\n';
  };
  forBlock['sprite_player_animation_id_get'] = function(block) {
    return [at('_spra', spriteOf(block)), B.ORDER_MEMBER];
  };
  // Runs on the frame a sprite's animation that plays once gets to its end (bit 3, set by the frame's work for one frame).
  forBlock['sprite_player_animation_finished'] = function(block) {
    const flags = B.devVar('_sprflags');
    const skip = B.newLabel('finished');
    return [`${flags} = ${at('_sprs', spriteOf(block))}`, `if !${flags}{3} then goto ${skip}`, B.statementToCode(block, 'DO'), `@${skip}`]
        .join('\n') + '\n';
  };

  // ---------------------------------------------------------------- The sprite pool
  // The Sprite pool blocks are made into ordinary blocks before the build (utils/sprite-pool.js, a copy of the blocks inside for each
  // sprite of the pool): these are the blocks that leaves. A sprite of a pool is free while it is hidden.
  forBlock['sprite_pool_visible'] = function(block) {
    const sprite = Number(block.getFieldValue('PLAYER')) || 0;
    B.spritesUsed.add(sprite);
    const held = B.preambleResult();
    const shown = block.getFieldValue('VISIBLE') === '1';
    return [[`${held} = ${at('_sprs', sprite)} & 1`, ...(shown ? [] : [`${held} = ${held} ^ 1`]), held].join('\n'), B.ORDER_ATOMIC];
  };
  // (Copies of blocks for the other sprites, which the 2600's build makes for their variables: nothing here.)
  forBlock['sprite_pool_shadow'] = () => '';
  // The blocks themselves never get here (they are made into the ones above first); listed so the toolbox of a 7800 project has them.
  ['sprite_pool_define', 'sprite_pool_spawn', 'sprite_pool_each', 'sprite_pool_release', 'sprite_pool_release_player', 'sprite_pool_release_all',
    'sprite_pool_full', 'sprite_pool_free'].forEach((type) => {
    forBlock[type] = function(block) {
      throw new Error(`"${block.toString(40)}": the Sprite pool blocks are made into other blocks before the build; this one was left as it was`);
    };
  });

  // ---------------------------------------------------------------- Missiles and the ball
  // Small sprites in the table after the players (see objectSlot): x, y and height (0 hides it), and a width (a missile's in color clocks,
  // 1, 2, 4 or 8; the ball's as its 2600 width code, 0 to 3). The height is kept in the object's timer (its animation is stopped).
  const objectOf = (block) => {
    if (block.type.startsWith('sprite_ball_')) return 'ball';
    const raw = block.getFieldValue('MISSILE');
    if (raw !== '0' && raw !== '1') throw new Error(`"${block.toString(40)}": the colliding sprite is not on the Atari 7800 yet`);
    return `missile${raw}`;
  };
  const objectProperty = (block, name) => String(block.getFieldValue('VAR') || '').slice(name.length);
  const objectLines = (slot, subroutine, valueCode) => [`${B.devVar('_sprw')} = ${slot}`, `${B.devVar('_sprv')} = ${valueCode}`, `gosub ${subroutine}`];
  const objectGet = function(block) {
    const name = objectOf(block);
    const slot = B.objectSlot(name);
    const property = objectProperty(block, name);
    if (property === 'x' || property === 'y') return [at(`_spr${property}`, slot), B.ORDER_MEMBER];
    if (property === 'height') return [at('_sprt', slot), B.ORDER_MEMBER];
    throw notYet(block, property);
  };
  const objectSet = (change) => function(block) {
    const name = objectOf(block);
    const slot = B.objectSlot(name);
    const property = objectProperty(block, name);
    const code = change ? value(block, 'DELTA', B.ORDER_ADDITION) || '0' : value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0';
    if (property === 'x' || property === 'y') {
      const target = at(`_spr${property}`, slot);
      return `${target} = ${change ? `${target} + ${code}` : code}\n`;
    }
    if (property === 'height') return objectLines(slot, '_objheight', change ? `${at('_sprt', slot)} + ${code}` : code).join('\n') + '\n';
    if (property === 'width' && !change) {
      // (The ball's width is the 2600's code: 0 to 3 for 1, 2, 4 and 8 color clocks.)
      if (name === 'ball') return `${at('_spra', slot)} = ${animations().length} + ((${code}) & 3)\n`;
      return objectLines(slot, '_objwidth', code).join('\n') + '\n';
    }
    throw notYet(block, property);
  };
  ['sprite_missile', 'sprite_ball'].forEach((prefix) => {
    forBlock[`${prefix}_get`] = objectGet;
    forBlock[`${prefix}_set`] = objectSet(false);
    forBlock[`${prefix}_change`] = objectSet(true);
  });
  forBlock['sprite_missile_size'] = function(block) {
    const slot = B.objectSlot(objectOf(block));
    // (SIZE is the 2600's NUSIZ bits: $00, $10, $20 or $30 for 1, 2, 4 and 8 color clocks.)
    const code = (parseInt(String(block.getFieldValue('SIZE')).replace('$', ''), 16) >> 4) & 3;
    return `${at('_spra', slot)} = ${animations().length} + ${code}\n`;
  };

  // ---------------------------------------------------------------- Collisions
  // The 7800 has no collision hardware: two sprites collide when their boxes (the frame each is on, its full width and height whatever
  // pixels are lit) overlap, tested by the subroutine _sprhit (see spriteProgram). A hidden sprite never collides.
  const slotOfName = (block, name) => {
    const player = /^player(\d+)$/.exec(name);
    if (player) {
      B.spritesUsed.add(Number(player[1]));
      return player[1];
    }
    if (OBJECT_NAMES.includes(name)) return B.objectSlot(name);
    throw notYet(block, name === 'playfield' ? 'The Playfield' : 'The pool sprite');
  };
  // Distance X or Y between two sprites, or between a sprite and a number: the larger place less the smaller (worked out where it is
  // read, not every frame as on the 2600).
  const distance = (a, b) => {
    const held = B.preambleResult();
    return [`${held} = ${a} - ${b}`, `if ${a} < ${b} then ${held} = ${b} - ${a}`, held].join('\n');
  };
  ['x', 'y'].forEach((axis) => {
    forBlock[`distance_${axis}_get`] = function(block) {
      const a = at(`_spr${axis}`, slotOfName(block, block.getFieldValue('VAR0')));
      const b = at(`_spr${axis}`, slotOfName(block, block.getFieldValue('VAR1')));
      return [distance(a, b), B.ORDER_ATOMIC];
    };
    forBlock[`distance_${axis}_to_point_get`] = function(block) {
      const a = at(`_spr${axis}`, slotOfName(block, block.getFieldValue('VAR0')));
      const point = (value(block, 'POINT', B.ORDER_ATOMIC) || '0').trim();
      if (/^(\d+|\$[0-9a-fA-F]+|%[01]+)$/.test(point)) return [distance(a, point), B.ORDER_ATOMIC];
      const held = B.preambleResult();
      return [`${held} = ${point}\n${distance(a, held)}`, B.ORDER_ATOMIC];
    };
  });
  // The bit the test leaves its answer in.
  // (For the behaviors too: b7800/motion.js.)
  B.slotOfName = slotOfName;
  const hitBit = () => B.flagBit('hit', 'result');
  // The lines that test the block's two sprites (VAR0 and VAR1), the answer left in hitBit. "Any sprite" and "Player sprites" try each
  // sprite of the table (or each player) in turn, but the other one, until one collides.
  const hitLines = (block) => {
    const first = block.getFieldValue('VAR0');
    const second = block.getFieldValue('VAR1');
    // (The Playfield: the solid tiles under the sprite's box, see b7800/solid.js.)
    if (first === 'playfield' || second === 'playfield') return B.playfieldHitLines(block, first === 'playfield' ? second : first, hitBit());
    B.hitUsed = true;
    const result = hitBit();
    const [w, v] = ['_sprw', '_sprv'].map((name) => B.devVar(name));
    const other = slotOfName(block, second);
    if (first !== 'any' && first !== 'anyplayer') {
      if (first === second) return [`${result} = 0`];
      return [`${w} = ${slotOfName(block, first)}`, `${v} = ${other}`, 'gosub _sprhit'];
    }
    const loop = B.newLabel('hitany');
    const done = B.newLabel('hitany');
    // (_sprw is the sprite tried: _sprhit leaves it as it is.)
    return [`${result} = 0`, `${w} = ${B.slotMark(first === 'any' ? 'count' : 'players')}`, `@${loop}`, `if !${w} then goto ${done}`,
      `${w} = ${w} - 1`, `if ${w} = ${other} then goto ${loop}`, `${v} = ${other}`, 'gosub _sprhit', `if !${result} then goto ${loop}`,
      `@${done}`];
  };
  forBlock['collision_get'] = function(block) {
    // (Kept in a byte of its statement: a second test in the same statement would change the bit.)
    const held = B.preambleResult();
    return [[...hitLines(block), `${held} = 0`, `if ${hitBit()} then ${held} = 1`, held].join('\n'), B.ORDER_ATOMIC];
  };
  // Runs the blocks inside on the frame the two start to collide: a bit for each block keeps whether they collided when it last ran.
  forBlock['collision_when'] = function(block) {
    const last = B.flagBit('hit', `when_${block.id}`);
    const skip = B.newLabel('collide');
    return [...hitLines(block), `if !${hitBit()} then ${last} = 0 : goto ${skip}`, `if ${last} then goto ${skip}`, `${last} = 1`,
      B.statementToCode(block, 'DO'), `@${skip}`].join('\n') + '\n';
  };
  // True for one frame when two sprites start or stop overlapping: each pair is tested in the work of every frame (see spriteProgram),
  // which keeps whether they overlapped the frame before and sets its start and stop bits.
  forBlock['sprite_overlap_event'] = function(block) {
    const first = block.getFieldValue('VAR0');
    const second = block.getFieldValue('VAR1');
    if (first === second) return ['0', B.ORDER_ATOMIC];
    const a = slotOfName(block, first);
    const b = slotOfName(block, second);
    B.hitUsed = true;
    const key = [first, second].sort().join(' ');
    if (!B.overlapPairs.has(key)) {
      const index = B.overlapPairs.size;
      B.overlapPairs.set(key, {a, b, last: B.flagBit('hit', `overlap${index}`), start: B.flagBit('hit', `overlap${index}_start`),
        stop: B.flagBit('hit', `overlap${index}_stop`)});
    }
    const pair = B.overlapPairs.get(key);
    return [block.getFieldValue('MODE') === 'stops' ? pair.stop : pair.start, B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- The program's part
  // The animations as graphics: {lines (incgraphic and newblock), files (the PNGs by name), animations: [{name, frames, durations,
  // palette, width, height}]}.
  // The place in the table of a missile or the ball ("missile0", "missile1", "ball"): a mark in the code, which finish() replaces once the
  // players are known (see resolveObjectSlots).
  B.objectSlot = function(name) {
    this.objectsUsed.add(name);
    return `\u0001${name}\u0001`;
  };
  // The same for the number of sprites in the table ("count") or of players ("players").
  B.slotMark = function(name) {
    return `\u0001#${name}\u0001`;
  };
  B.resolveObjectSlots = function(code) {
    return code.replace(/\u0001(#?\w+)\u0001/g, (_, name) => {
      if (name.startsWith('#')) return String((this.slotCounts || {})[name.slice(1)] || 0);
      return String(this.objectSlots ? this.objectSlots.get(name) : 0);
    });
  };

  B.spriteGraphics = function() {
    if (this.spriteGraphicsMade) return this.spriteGraphicsMade;
    const zone = this.options.zoneHeight;
    const screen = this.options.displayMode;
    const lines = [];
    const files = {};
    let blockUsed = BLOCK_BYTES;
    // (Each animation in the format it picked, of those the screen shows: see utils/sprite-7800.js.)
    const sources = animations().map((animation, index) => {
      const frames = animation.frames && animation.frames.length ? animation.frames : [{pixels: [[1]], duration: 1}];
      const format = formatOf(animation, screen);
      return {label: animation.name || index + 1, prefix: `gfx${index}f`, format, frames: frames.map((frame) => rowsOf(frame.pixels)),
        durations: frames.map((frame) => Math.min(255, clampFrameDuration(frame.duration))), palette: paletteOf(animation, format),
        // (In an animation with frames that have palettes picked for them each frame's palette, the animation's for the others; 255 in
        // one without, whose frames keep the sprite's palette, which a Player color block may have changed.)
        framePalettes: frames.map((frame) => (!(animation.frames || []).some(hasFramePalette) ? 255 :
          paletteOf(hasFramePalette(frame) ? frame : animation, format)))};
    });
    // The missiles and the ball (when the blocks use them) are rectangles: an animation for each width (1, 2, 4 and 8 color clocks, the
    // 2600's), whose frame n is n + 1 rows tall, drawn in the screen's format in color 1 (320B's color 2: its color 1 alone does not show).
    this.objectBase = sources.length;
    if (this.objectsUsed.size) {
      const double = screen.startsWith('320') ? 2 : 1;
      const value = screen === '320B' ? 2 : 1;
      OBJECT_WIDTHS.forEach((clocks, code) => sources.push({label: `missile width ${clocks}`, prefix: `obj${code}f`, format: screen,
        frames: Array.from({length: OBJECT_ROWS}, (_, h) => Array.from({length: h + 1}, () => Array(clocks * double).fill(value))),
        durations: Array(OBJECT_ROWS).fill(1), palette: 0, framePalettes: Array(OBJECT_ROWS).fill(255)}));
    }
    const made = sources.map(({label, prefix, format, frames, durations, palette, framePalettes}) => {
      const perByte = FORMATS_7800[format].perByte;
      const colors = incgraphicColors(format);
      const drawnWidth = Math.max(1, ...frames.map((rows) => Math.max(0, ...rows.map((row) => row.length))));
      const width = Math.ceil(drawnWidth / perByte) * perByte;
      const drawnHeight = Math.max(1, ...frames.map((rows) => rows.length));
      // (A frame taller than a zone is a tall sprite: whole zones, or 7800basic would keep only one.)
      const height = drawnHeight > zone ? Math.ceil(drawnHeight / zone) * zone : drawnHeight;
      const bytes = frames.length * (width / perByte) * Math.ceil(height / zone);
      if (bytes > BLOCK_BYTES) {
        throw new Error(`The animation "${label}" is too big for the Atari 7800: its frames take ${bytes} bytes across, a graphics block 256.`);
      }
      // (The frames of an animation have to be in one block: a new one is started when they do not fit in what is left.)
      if (blockUsed + bytes > BLOCK_BYTES) {
        lines.push('newblock');
        blockUsed = 0;
      }
      blockUsed += bytes;
      const names = frames.map((rows, frameIndex) => {
        const name = this.nameDB_.getName(`${prefix}${frameIndex}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE).replace(/[^A-Za-z0-9]/g, '');
        const pixels = [];
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) pixels.push(pngIndexOf(format, clampValue(format, (rows[y] || [])[x]), x));
        }
        files[`gfx/${name}.png`] = encodeIndexedPng(width, height, pixels, PNG_PALETTE.slice(0, colors.length));
        lines.push(`incgraphic gfx/${name}.png ${format} ${colors.join(' ')}`);
        return name;
      });
      // (Each frame's box for the collision blocks: its width in the 160 units of x, a 320 format's pixel being half of one.)
      const half = format.startsWith('320') ? 2 : 1;
      const boxWidths = frames.map((rows) => Math.ceil(Math.max(0, ...rows.map((row) => row.length)) / half));
      return {name: names[0], frames: frames.length, durations, palette, framePalettes, width: drawnWidth, height: drawnHeight, boxWidths,
        boxHeights: frames.map((rows) => rows.length)};
    });
    this.spriteGraphicsMade = {lines, files, animations: made};
    return this.spriteGraphicsMade;
  };

  // The program's sprite parts, once the blocks are made: {graphics, setup, common, subroutines, tables, files}; null without sprites.
  B.spriteProgram = function() {
    if (!this.spritesUsed.size && !this.objectsUsed.size) return null;
    // (The missiles and the ball after the players: their places, put in for the marks their blocks made, see objectSlot.)
    const players = this.spritesUsed.size ? Math.max(...this.spritesUsed) + 1 : 0;
    this.objectSlots = new Map(OBJECT_NAMES.filter((name) => this.objectsUsed.has(name)).map((name, i) => [name, players + i]));
    const count = players + this.objectSlots.size;
    this.slotCounts = {count, players};
    // (The behaviors: b7800/motion.js.)
    const motion = this.motionProgram(count);
    // (The blocks that test the solid tiles: b7800/solid.js.)
    const solid = this.solidProgram();
    // (The blocks asked for these as they were made, before the number of sprites was known.)
    // (And those of the sprite effects, when used: b7800/sprite-effects.js.)
    ['_sprx', '_spry', '_spra', '_sprf', '_sprt', '_sprp', '_sprs', ...(this.spriteSize ? ['_sprz'] : []),
      ...(this.spriteNoise ? ['_sprno', '_sprnh'] : [])].forEach((name) => {
      this.devVars.get(this.devVar(name)).bytes = count;
    });
    const graphics = this.spriteGraphics();
    const list = graphics.animations;
    const v = (name) => this.devVar(name);
    const effects = this.spriteEffectsProgram(this.slotMark('count'), list[0].name);
    const [w, anim, frame, once, flags, timer, index] = ['_sprw', '_sprv', '_sprfr', '_spran', '_sprflags', '_sprtm', '_spri'].map(v);
    const [px, py] = ['_plotx', '_ploty'].map(v);
    const hit = this.hitUsed ? this.flagBit('hit', 'result') : null;
    // (The frames with palettes picked for them: a frame's palette is put in the sprite's when the sprite gets to it.)
    const framePalettes = list.some((a) => a.framePalettes.some((palette) => palette !== 255));
    const arr = (name, i) => `${this.devVar(name)}[${i}]`;
    // Setting an animation: _sprw the sprite, _sprv the animation, _sprfr the frame to start on (255: the frame it is on), _spran 1 to
    // play once; setting a frame: _sprw and _sprfr. (A frame past the end is the last one; an animation past the end is the first.)
    const subroutines = [
      '@_sprsetanim',
      `if ${anim} >= ${list.length} then ${anim} = 0`,
      // (255: the frame it is on when the animation stays the same, else the first.)
      `if ${frame} <> 255 then goto _sprsetanim1`,
      `${frame} = ${arr('_sprf', w)}`,
      `if ${anim} <> ${arr('_spra', w)} then ${frame} = 0`,
      '@_sprsetanim1',
      `${arr('_spra', w)} = ${anim}`,
      `${arr('_sprp', w)} = _animpalette[${anim}]`,
      `${flags} = ${arr('_sprs', w)} & %11110001`,
      `if ${once} then ${flags} = ${flags} | 2`,
      `${arr('_sprs', w)} = ${flags}`,
      '@_sprsetframe',
      `${once} = ${arr('_spra', w)}`,
      `if ${frame} >= _animframes[${once}] then ${frame} = _animframes[${once}] : ${frame} = ${frame} - 1`,
      `${arr('_sprf', w)} = ${frame}`,
      `${timer} = _animstart[${once}] + ${frame}`,
      // (Its whole time: the work of the next frame counts one off before it is first drawn.)
      `${arr('_sprt', w)} = _animduration[${timer}]`,
      ...(framePalettes ? [`${anim} = _framepal[${timer}]`, `if ${anim} < 8 then ${arr('_sprp', w)} = ${anim}`] : []),
      'return',
      '',
      // Draws a sprite: _spran its animation, _sprfr the frame, _sprtm the palette, _plotx and _ploty where.
      ...(this.objectSlots.size ? [
        // An object's height: _sprw its place, _sprv the height (0 hides it; its frame is the height less 1, up to the tallest frame).
        '@_objheight',
        `${arr('_sprt', w)} = ${anim}`,
        `${flags} = ${arr('_sprs', w)} | %101`,
        `if !${anim} then ${flags} = ${flags} & %11111110`,
        `${arr('_sprs', w)} = ${flags}`,
        `if ${anim} > ${OBJECT_ROWS} then ${anim} = ${OBJECT_ROWS}`,
        `if ${anim} then ${anim} = ${anim} - 1`,
        `${arr('_sprf', w)} = ${anim}`,
        'return',
        // A missile's width: _sprw its place, _sprv the width in color clocks (1, 2, 4 or 8; others the next one down).
        '@_objwidth',
        `${frame} = ${this.objectBase}`,
        ...OBJECT_WIDTHS.slice(1).map((clocks, i) => `if ${anim} >= ${clocks} then ${frame} = ${this.objectBase + i + 1}`),
        `${arr('_spra', w)} = ${frame}`,
        'return',
        ''] : []),
      // Whether sprites _sprw and _sprv collide (the hit bit, see the collision blocks): both shown, and their boxes overlap. Each box is
      // the frame's (_framewid, _framehgt, by the frame's place in the tables, as _animduration); a gap is the difference of the two
      // places taken as 0 to 255, so a box past the other's start by less than its size overlaps it.
      ...(this.hitUsed ? [
        '@_sprhit',
        `${hit} = 0`,
        `${flags} = ${arr('_sprs', w)}`,
        `${flags} = ${flags} & ${arr('_sprs', anim)}`,
        `if !${flags}{0} then return`,
        `${once} = ${arr('_spra', anim)}`,
        `${timer} = _animstart[${once}]`,
        `${timer} = ${timer} + ${arr('_sprf', anim)}`,
        `${px} = _framewid[${timer}]`,
        `${py} = _framehgt[${timer}]`,
        `${once} = ${arr('_spra', w)}`,
        `${timer} = _animstart[${once}]`,
        `${timer} = ${timer} + ${arr('_sprf', w)}`,
        `${frame} = ${arr('_sprx', anim)}`,
        `${frame} = ${frame} - ${arr('_sprx', w)}`,
        `${index} = _framewid[${timer}]`,
        `if ${frame} < ${index} then goto _sprhity`,
        `${frame} = ${arr('_sprx', w)}`,
        `${frame} = ${frame} - ${arr('_sprx', anim)}`,
        `if ${frame} >= ${px} then return`,
        '@_sprhity',
        `${frame} = ${arr('_spry', anim)}`,
        `${frame} = ${frame} - ${arr('_spry', w)}`,
        `${index} = _framehgt[${timer}]`,
        `if ${frame} < ${index} then ${hit} = 1 : return`,
        `${frame} = ${arr('_spry', w)}`,
        `${frame} = ${frame} - ${arr('_spry', anim)}`,
        `if ${frame} < ${py} then ${hit} = 1`,
        'return',
        ''] : []),
      // (A sprite showing ROM noise is drawn by _sprnoise: b7800/sprite-effects.js.)
      ...(this.spriteNoise ? ['@_sprplotone', `if ${flags}{6} then goto _sprnoise`] : []),
      '@_sprplot',
      ...(list.length > 1 ? [`on ${once} goto ${list.map((a, i) => `_sprplot${i}`).join(' ')}`] : []),
      ...list.flatMap((a, i) => [`@_sprplot${i}`, `plotsprite ${a.name} ${timer} ${px} ${py} ${frame}`, 'return']),
    ];
    // (The work of every frame: each sprite's animation moves on, and a shown sprite is drawn. A missile is in its player's palette, as
    // on the 2600.)
    const plot = this.spriteNoise ? 'gosub _sprplotone' : 'gosub _sprplot';
    const copies = this.spriteSize ? v('_sprcz') : null;
    const common = [
      ...['missile0', 'missile1'].filter((name) => this.objectSlots.has(name)).map((name) =>
        `${arr('_sprp', this.objectSlots.get(name))} = ${this.spritesUsed.has(Number(name.slice(-1))) ? arr('_sprp', name.slice(-1)) : 0}`),
      // (A missile has its player's copies, as on the 2600.)
      ...(this.spriteSize ? ['missile0', 'missile1'].filter((name) => this.objectSlots.has(name) && this.spritesUsed.has(Number(name.slice(-1))))
          .map((name) => `${arr('_sprz', this.objectSlots.get(name))} = ${arr('_sprz', name.slice(-1))}`) : []),
      ...(motion ? motion.common : []),
      ...(solid ? solid.common : []),
      // (The pairs of the overlap blocks, as they are at the end of the frame: started or stopped overlapping since the last one.)
      ...[...this.overlapPairs.values()].flatMap((pair, i) => [
        `${w} = ${pair.a}`, `${anim} = ${pair.b}`, 'gosub _sprhit', `${pair.start} = 0`, `${pair.stop} = 0`,
        `if ${hit} then goto _sprover${i}`, `if ${pair.last} then ${pair.stop} = 1`, `${pair.last} = 0`, `goto _sprovered${i}`,
        `@_sprover${i}`, `if !${pair.last} then ${pair.start} = 1`, `${pair.last} = 1`, `@_sprovered${i}`]),
      // (Not while the title is drawn in its loop: see b7800/titlescreen.js. With a Player card the animations go on, and the page draws
      // Player 0 and 1.)
      ...(this.titleLoopBit() && !this.titlePlayers ? [`if ${this.titleLoopBit()} then goto _sprloopend`] : []),
      `${index} = ${count}`,
      '@_sprloop',
      `${index} = ${index} - 1`,
      `${flags} = ${arr('_sprs', index)} & %11110111`,
      `${once} = ${arr('_spra', index)}`,
      `if ${flags}{2} then goto _sprdraw`,
      // (Paused: b7800/sprite-effects.js.)
      ...(this.spritePlayback ? [`if ${flags}{4} then goto _sprdraw`] : []),
      `${timer} = ${arr('_sprt', index)}`,
      `if ${timer} then ${arr('_sprt', index)} = ${timer} - 1 : goto _sprdraw`,
      `${frame} = ${arr('_sprf', index)} + 1`,
      `if ${frame} < _animframes[${once}] then goto _sprnewframe`,
      `if !${flags}{1} then ${frame} = 0 : goto _sprnewframe`,
      `${flags} = ${flags} | %00001100`,
      'goto _sprdraw',
      '@_sprnewframe',
      `${arr('_sprf', index)} = ${frame}`,
      `${timer} = _animstart[${once}] + ${frame}`,
      `${arr('_sprt', index)} = _animduration[${timer}] - 1`,
      ...(framePalettes ? [`${timer} = _framepal[${timer}]`, `if ${timer} < 8 then ${arr('_sprp', index)} = ${timer}`] : []),
      '@_sprdraw',
      `${arr('_sprs', index)} = ${flags}`,
      ...(this.titleLoopBit() && this.titlePlayers ? [`if ${this.titleLoopBit()} then goto _sprnext`] : []),
      `if !${flags}{0} then goto _sprnext`,
      `${px} = ${arr('_sprx', index)}`,
      `${py} = ${arr('_spry', index)}`,
      `${frame} = ${arr('_sprf', index)}`,
      `${timer} = ${arr('_sprp', index)}`,
      plot,
      // (Its copies, the 2600's player size: the second and the third copy so many color clocks on.)
      ...(this.spriteSize ? [`${copies} = ${arr('_sprz', index)}`, `if !${copies} then goto _sprnext`, `${px} = _sprcopy2[${copies}]`,
        `${px} = ${px} + ${arr('_sprx', index)}`, plot, `${copies} = _sprcopy3[${copies}]`, `if !${copies} then goto _sprnext`,
        `${px} = ${copies} + ${arr('_sprx', index)}`, plot] : []),
      '@_sprnext',
      `if ${index} then goto _sprloop`,
      ...(this.titleLoopBit() && !this.titlePlayers ? ['@_sprloopend'] : []),
    ];
    // The sprites the blocks name start shown, on animation 0's first frame, at 0, 0; the missiles and the ball start hidden (height 0),
    // 1 color clock wide, stopped (their frame is their height), the ball in palette 7.
    const setup = [...[...this.spritesUsed].sort((a, b) => a - b).flatMap((sprite) => [
      `${arr('_sprs', sprite)} = 1`, ...setAnimationLines(sprite, '0', 0, false)]),
    ...[...this.objectSlots].flatMap(([name, slot]) => [`${arr('_sprs', slot)} = %100`, `${arr('_spra', slot)} = ${this.objectBase}`,
      ...(name === 'ball' ? [`${arr('_sprp', slot)} = 7`] : [])])];
    const starts = [];
    list.reduce((offset, a) => {
      starts.push(offset);
      return offset + a.frames;
    }, 0);
    const durations = list.flatMap((a) => a.durations);
    if (durations.length > 256) throw new Error(`Too many animation frames for the Atari 7800 build: ${durations.length}, at most 256.`);
    const tables = [
      ['_animframes', list.map((a) => a.frames)],
      ['_animstart', starts],
      ['_animduration', durations],
      ['_animpalette', list.map((a) => a.palette)],
      ...(this.spriteTablesUsed.has('height') ? [['_animheight', list.map((a) => a.height)]] : []),
      ...(this.spriteTablesUsed.has('width') ? [['_animwidth', list.map((a) => a.width)]] : []),
      ...(framePalettes ? [['_framepal', list.flatMap((a) => a.framePalettes)]] : []),
      ...(motion ? motion.tables : []),
      ...(solid ? solid.tables : []),
      ...(this.spriteSize ? [['_sprcopy2', [0, 16, 32, 16, 64, 0, 32, 0]], ['_sprcopy3', [0, 0, 0, 32, 0, 0, 64, 0]]] : []),
      ...(this.hitUsed || this.boxTablesUsed ? [['_framewid', list.flatMap((a) => a.boxWidths)], ['_framehgt', list.flatMap((a) => a.boxHeights)]] : []),
    ];
    if (motion) subroutines.push('', ...motion.subroutines);
    subroutines.push('', ...effects.subroutines);
    setup.push(...effects.setup);
    if (solid) {
      subroutines.push('', ...solid.subroutines);
      setup.push(...solid.setup);
    }
    return {graphics: graphics.lines, setup, common, subroutines, tables, files: graphics.files};
  };
};
