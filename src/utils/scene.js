'use strict';

import {isPxe, playerCount} from './pxe';
import {is7800} from './console';

// A scene is a Data table card (see blocks/data.js) with `scene: true`, whose values are laid out the same way for every kind of game, so that a
// stage, a level, a menu or a cut scene can all be kept in one: eight values for the header, then eight for each sprite that is placed.
//
//   header:  [format (1), background id (0 keeps the background that is showing), number of sprites, number of triggers, number of offset areas,
//            1 when the triggers have second rows, number of reference points, 0]
//   sprite:  [object, x, y, color, size, animation, flags, height]
//   trigger:  [left, top, width, height, target x or scene, target y, sprites 0 to 7 that trigger it, kind + sprites 8 to 12]
//   trigger, second row (when header value 6 is 1): [objects 13 to 20, objects 21 to 28, objects 29 to 34, 0, 0, 0, 0, 0]
//
//   offset area: [left column, top row, right column, bottom row, direction (a place of SCENE_OFFSET_DIRECTIONS), 1 whole playfield, how often (the
//   mask of "Every N frames": 0, 1, 3, 7... 255), plus how many frames (0 to 255, the "plus" of that block)]: the area of the playfield (columns 0 to 31 and rows from 0, as the "Playfield offset" block takes them)
//   whose pixels move one step in that direction every so many frames while the scene is showing.
//
//   A trigger is an invisible rectangle of the picture, in pixels (left, width) and lines (top, height) from the top left of the screen. A sprite that
//   touches it for the first time (and again only after it has left it) makes the trigger act for that one frame: kind 0 moves the sprite to X,Y
//   (the numbers the X and Y blocks take), kind 1 sets up the scene whose ID is the target. Which sprites can trigger it is a mask of the objects
//   (bit 0 Player 0 ... bit 9 Player 9, bit 10 Missile 0, bit 11 Missile 1, bit 12 Ball): the low 8 bits are the seventh value, the others the
//   bits 1 to 5 of the eighth, whose bit 0 is the kind. The names of the triggers (for the "trigger fired" block) are kept beside the values,
//   and so is what each trigger calls when it fires (triggerCalls: null, or {type: 'subroutine' or 'function', name, args: the numbers given to
//   the arguments of a Function}), and for a trigger that sets up a scene the sprites it puts at points of that scene (triggerEntries: a list for
//   each trigger of {sprite: an object number, point: the name of a reference point of the scene}: they go there instead of where the scene puts them).
//
//   object:  0 to 9 Player 0 to 9, 10 Missile 0, 11 Missile 1, 12 the Ball, 13 to 34 Player 10 to 31 (PXE has up to Player 16, a 7800
//            project up to Player 31)
//   x, y:    what the sprite's X and Y blocks take (the same numbers as "Player 0 set X to"), 0 to 255
//   color:   the color byte, 0 to 254
//   size:    a player's width and number of copies (what NUSIZ takes, 0 to 7: the options of "Player set width/quantity"); a missile's and the
//            ball's width as a code, 0 to 3 for 1, 2, 4 and 8 pixels
//   animation: the number of the player's animation (the position in the Sprites tab's list), 255 when none
//   flags:   bit 0 hidden, bit 1 set the color, bit 2 set the size, bit 3 set the animation, bit 4 the player faces left, bit 5 set the height
//   height:  a missile's or the ball's height in lines (a player's height is its picture's)
//
//   A sprite can show only when a variable of the project passes a test, set up as the scene is (spriteConditions beside the values, one for each
//   sprite: null, or {variable: its name, op: EQ, NEQ, LT, LTE, GT or GTE, value: 0 to 255, bit: null, or 0 to 7 to test that bit of the variable
//   alone: it is 1 or 0 as value says, op is not used}): when the variable fails it, the sprite is hidden and moved off the picture (as "move away
//   when hidden" moves it).
//
//   reference point: [x, y, the sprite moved to it when the scene is set up (an object number, 255 for none), 0, 0, 0, 0, 0], after the second rows of
//            the triggers: a place on the picture, in the numbers a sprite's X and Y blocks take, that blocks read by its name ("Scene point X",
//            "Move sprite to scene point"). The names are kept beside the values (pointNames).
//
// The Data table card holds eight values to a row, so a header and each sprite are a row of the card.

export const SCENE_FORMAT = 1;
export const SCENE_RECORD_SIZE = 8;
export const SCENE_TRIGGER_MOVE = 0;
export const SCENE_TRIGGER_LOAD = 1;
// A trigger that does nothing by itself: the project's blocks ("On trigger", "Trigger fired") act for it.
export const SCENE_TRIGGER_NONE = 2;
// The ways a "Playfield offset" area moves its pixels (the choices of the block, in the order of its list), and how often: every 1, 2, 4... 256 frames
// (the mask of the "Every N frames" block, 0 to 255).
export const SCENE_OFFSET_DIRECTIONS = ['alternate', 'alternate_rl', 'left', 'right', 'alternate_ud', 'alternate_du', 'up', 'down'];
export const SCENE_OFFSET_MASKS = [0, 1, 3, 7, 15, 31, 63, 127, 255];
export const SCENE_SCREEN_WIDTH = 160;
export const SCENE_SCREEN_LINES = 192;
export const SCENE_NO_ANIMATION = 255;
export const SCENE_FLAG_HIDDEN = 1;
export const SCENE_FLAG_COLOR = 2;
export const SCENE_FLAG_SIZE = 4;
export const SCENE_FLAG_ANIMATION = 8;
export const SCENE_FLAG_FLIPPED = 16;
export const SCENE_FLAG_HEIGHT = 32;
// A reference point that moves no sprite.
export const SCENE_NO_SPRITE = 255;
// The tests of a sprite's variable (the ops of the logic_compare block), and the test that fails when each passes.
export const SCENE_CONDITION_OPS = ['EQ', 'NEQ', 'LT', 'LTE', 'GT', 'GTE'];
const OPPOSITE_OP = {EQ: 'NEQ', NEQ: 'EQ', LT: 'GTE', LTE: 'GT', GT: 'LTE', GTE: 'LT'};
const conditionBit = (bit) => (Number.isInteger(bit) && bit >= 0 && bit <= 7 ? bit : null);
const conditionOf = (condition) => (condition && typeof condition === 'object' && condition.variable ? {
  variable: String(condition.variable),
  op: SCENE_CONDITION_OPS.includes(condition.op) ? condition.op : 'EQ',
  value: conditionBit(condition.bit) === null ? clampByte(condition.value) : (clampByte(condition.value) ? 1 : 0),
  bit: conditionBit(condition.bit),
} : null);
// The conditions of the sprites of a scene, as the card keeps them beside the values.
export const spriteConditionsOf = (objects) => (objects || []).map((sprite) => conditionOf(sprite.condition));

export const SCENE_OBJECT_NAMES = [
  'player0', 'player1', 'player2', 'player3', 'player4', 'player5', 'player6', 'player7', 'player8', 'player9', 'missile0', 'missile1', 'ball',
  // (The sprites of PXE past Player 9 come after the ball, so the numbers of the sprites a project already has stay what they were.)
  'player10', 'player11', 'player12', 'player13', 'player14', 'player15', 'player16',
  // (A 7800 project's past Player 16.)
  'player17', 'player18', 'player19', 'player20', 'player21', 'player22', 'player23', 'player24', 'player25', 'player26', 'player27', 'player28',
  'player29', 'player30', 'player31',
];
const SCENE_OBJECT_LABELS = [
  'Player 0', 'Player 1', 'Player 2', 'Player 3', 'Player 4', 'Player 5', 'Player 6', 'Player 7', 'Player 8', 'Player 9', 'Missile 0', 'Missile 1', 'Ball',
  'Player 10', 'Player 11', 'Player 12', 'Player 13', 'Player 14', 'Player 15', 'Player 16',
  'Player 17', 'Player 18', 'Player 19', 'Player 20', 'Player 21', 'Player 22', 'Player 23', 'Player 24', 'Player 25', 'Player 26', 'Player 27',
  'Player 28', 'Player 29', 'Player 30', 'Player 31',
];
export const sceneObjectName = (object) => SCENE_OBJECT_NAMES[object] || 'player0';
export const sceneObjectLabel = (object) => SCENE_OBJECT_LABELS[object] || 'Player 0';
export const isScenePlayer = (object) => (object >= 0 && object <= 9) || (object >= 13 && object < SCENE_OBJECT_NAMES.length);
// The number of the player a scene sprite is.
export const scenePlayerNumber = (object) => (object >= 13 ? object - 3 : object);
// The sprites a trigger can be set off by: every object, a bit of the mask each (bit n for object n). The record of a trigger has room for the bits of players 0 to
// 9, the missiles and the ball (13 bits: the 8 of its seventh value and bits 1 to 5 of its eighth); the players past Player 9 (PXE's up to 16, a 7800 project's up
// to 31) are bits 13 to 34, kept in a second row of the trigger after the offset areas, 8 bits a value (header value 6 is 1 when those rows are there).
// (35 bits are past what JavaScript's bit operators take, 32: a mask is a number, and these work it out by arithmetic.)
export const SCENE_TRIGGER_OBJECT_LIMIT = 34;
export const SCENE_TRIGGER_EXTRA_BIT = 13;
const EXTRA_FACTOR = 2 ** SCENE_TRIGGER_EXTRA_BIT;
export const maskHas = (mask, object) => Math.floor((Number(mask) || 0) / 2 ** object) % 2 === 1;
export const maskWith = (mask, object, on) => (maskHas(mask, object) === !!on ? mask : (Number(mask) || 0) + (on ? 1 : -1) * 2 ** object);
// The bits of objects 13 and up, and the bits under them.
const maskExtra = (mask) => Math.floor((Number(mask) || 0) / EXTRA_FACTOR);
const maskLow = (mask) => (Number(mask) || 0) % EXTRA_FACTOR;
export const MISSILE_WIDTHS = [1, 2, 4, 8];

// (In the order the lists show them: the players from Player 0 up, then Missile 0, Missile 1 and the Ball; the numbers of the objects put the
// players past Player 9 after the ball.)
// The sprites a scene can hold under the kernel and options of the project: Player 0 and the missiles and the ball on the standard kernel; with
// DPC+ also the virtual sprites that the Options tab has turned on (Player 1 up to the highest one that is on).
// A 7800 project: its sprites (the Options tab's Sprites, up to Player 31), the missiles and the ball.
export const availableSceneObjects = (config) => {
  if (is7800(config)) {
    const count = Math.min(SCENE_OBJECT_NAMES.length - 3, playerCount(config));
    return [...Array.from({length: Math.min(count, 10)}, (_, i) => i), ...Array.from({length: Math.max(0, count - 10)}, (_, i) => 13 + i), 10, 11, 12];
  }
  const dpcPlus = !!config && config.kernel === 'dpcplus';
  const highest = playerCount(config) - 1;
  const configured = config && config.dpcPlusSpriteMax;
  const virtual = configured === undefined || configured === null ? 9 : Math.min(highest, Math.max(1, Number(configured) || 1));
  const players = dpcPlus ? Array.from({length: Math.min(virtual, 9) + 1}, (_, i) => i) : [0, 1];
  const pxePlayers = virtual > 9 ? Array.from({length: virtual - 9}, (_, i) => 13 + i) : [];
  return [...players, ...pxePlayers, 10, 11, 12];
};

const clampByte = (value, fallback = 0) => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.min(255, Math.max(0, number)) : fallback;
};

// A sprite as the scene editor holds it, with every field filled in.
export const newSceneObject = (object) => ({
  object,
  x: isScenePlayer(object) ? 80 : 90,
  y: isScenePlayer(object) ? 50 : 40,
  color: object === 1 ? 0x80 : object === 0 ? 0x40 : (object * 3 % 16) * 16 + 14,
  size: 0,
  animation: SCENE_NO_ANIMATION,
  flags: 0,
  height: 4,
});

// An offset area as the scene editor holds it, with every field filled in: the middle of the playfield, moving left every 4 frames.
export const newSceneOffset = () => ({left: 4, top: 2, right: 27, bottom: 7, direction: 'left', whole: false, mask: 3, delta: 0});

// A trigger as the scene editor holds it, with every field filled in: a move trigger that every sprite the project has can trigger.
export const newSceneTrigger = (name, config) => ({
  name,
  left: 56,
  top: 80,
  width: 32,
  height: 32,
  kind: SCENE_TRIGGER_NONE,
  targetX: 80,
  targetY: 50,
  targetScene: 0,
  mask: triggerObjectsOf(config).reduce((mask, object) => maskWith(mask, object, true), 0),
  call: null,
  entries: [],
});

// A reference point as the scene editor holds it: the middle of the picture, moving no sprite.
export const newScenePoint = (name) => ({name, x: 80, y: 50, sprite: SCENE_NO_SPRITE});

// What a trigger calls when it fires, as the card keeps it (null: nothing).
const triggerCallOf = (call) => (call && typeof call === 'object' ? {
  type: call.type === 'function' ? 'function' : 'subroutine',
  name: String(call.name || ''),
  args: (Array.isArray(call.args) ? call.args : []).map((value) => clampByte(value)),
} : null);
// The calls of the triggers of a scene, as the card keeps them beside the values.
export const triggerCallsOf = (triggers) => (triggers || []).map((trigger) => triggerCallOf(trigger.call));
// The sprites a trigger that sets up a scene puts at points of it, as the card keeps them: [{sprite, point}].
const triggerEntriesOfOne = (entries) => (Array.isArray(entries) ? entries : []).filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({sprite: Math.min(SCENE_OBJECT_NAMES.length - 1, clampByte(entry.sprite)), point: String(entry.point || '')}));
// The same for the triggers of a scene, as the card keeps them beside the values.
export const triggerEntriesOf = (triggers) => (triggers || []).map((trigger) => triggerEntriesOfOne(trigger.entries));

// The objects a trigger's list of sprites offers: every sprite the project has.
export const triggerObjectsOf = (config) => availableSceneObjects(config).filter((object) => object <= SCENE_TRIGGER_OBJECT_LIMIT);
// The sprites a trigger with this mask is set off by, as objects.
export const triggerSpritesOf = (config, mask) => triggerObjectsOf(config).filter((object) => maskHas(mask, object));
// Whether the second rows (players 10 and up) are needed for these triggers.
export const sceneHasTriggerExtra = (triggers) => (triggers || []).some((trigger) => maskExtra(trigger.mask) > 0);

export const isSceneTable = (table) => !!(table && table.scene);

// The scene a Data table's values hold. names: the names of its triggers, calls: what they call, pointNames: the names of its reference points (all
// kept beside the values).
export const decodeScene = (values, names = [], calls = [], pointNames = [], entries = [], conditions = []) => {
  const list = Array.isArray(values) ? values : [];
  const count = Math.min(Math.max(0, clampByte(list[2])), Math.floor((list.length - SCENE_RECORD_SIZE) / SCENE_RECORD_SIZE));
  const triggerCount = Math.min(Math.max(0, clampByte(list[3])),
      Math.floor((list.length - SCENE_RECORD_SIZE - count * SCENE_RECORD_SIZE) / SCENE_RECORD_SIZE));
  const triggers = [];
  for (let i = 0; i < triggerCount; i++) {
    const at = SCENE_RECORD_SIZE * (1 + count + i);
    const flags = clampByte(list[at + 7]);
    const kind = flags & 64 ? SCENE_TRIGGER_NONE : flags & 1 ? SCENE_TRIGGER_LOAD : SCENE_TRIGGER_MOVE;
    triggers.push({
      name: (names && names[i]) || `Trigger ${i + 1}`,
      left: clampByte(list[at]),
      top: clampByte(list[at + 1]),
      width: Math.max(1, clampByte(list[at + 2], 1)),
      height: Math.max(1, clampByte(list[at + 3], 1)),
      kind,
      targetX: kind === SCENE_TRIGGER_MOVE ? clampByte(list[at + 4]) : 80,
      targetY: kind === SCENE_TRIGGER_MOVE ? clampByte(list[at + 5]) : 50,
      targetScene: kind === SCENE_TRIGGER_LOAD ? clampByte(list[at + 4]) : 0,
      mask: clampByte(list[at + 6]) | ((flags >> 1) & 31) << 8,
      call: triggerCallOf(calls && calls[i]),
      entries: triggerEntriesOfOne(entries && entries[i]),
    });
  }
  const offsetCount = Math.min(Math.max(0, clampByte(list[4])),
      Math.floor((list.length - SCENE_RECORD_SIZE * (1 + count + triggerCount)) / SCENE_RECORD_SIZE));
  const offsets = [];
  for (let i = 0; i < offsetCount; i++) {
    const at = SCENE_RECORD_SIZE * (1 + count + triggerCount + i);
    offsets.push({
      left: clampByte(list[at]),
      top: clampByte(list[at + 1]),
      right: clampByte(list[at + 2]),
      bottom: clampByte(list[at + 3]),
      direction: SCENE_OFFSET_DIRECTIONS[clampByte(list[at + 4])] || 'left',
      whole: clampByte(list[at + 5]) === 1,
      mask: SCENE_OFFSET_MASKS.includes(clampByte(list[at + 6])) ? clampByte(list[at + 6]) : 3,
      delta: clampByte(list[at + 7]),
    });
  }
  // The second rows of the triggers (after the offset areas): the players 10 and up, 8 a value.
  const extraRows = clampByte(list[5]) === 1 ? triggerCount : 0;
  if (extraRows) {
    triggers.forEach((trigger, i) => {
      const at = SCENE_RECORD_SIZE * (1 + count + triggerCount + offsetCount + i);
      const extra = [0, 1, 2].reduce((sum, k) => sum + (at + k < list.length ? clampByte(list[at + k]) : 0) * 256 ** k, 0);
      trigger.mask = maskLow(trigger.mask) + Math.min(extra, 2 ** (SCENE_TRIGGER_OBJECT_LIMIT + 1 - SCENE_TRIGGER_EXTRA_BIT) - 1) * EXTRA_FACTOR;
    });
  }
  // The reference points, after them.
  const pointsAt = SCENE_RECORD_SIZE * (1 + count + triggerCount + offsetCount + extraRows);
  const pointCount = Math.min(clampByte(list[6]), Math.max(0, Math.floor((list.length - pointsAt) / SCENE_RECORD_SIZE)));
  const points = [];
  for (let i = 0; i < pointCount; i++) {
    const at = pointsAt + SCENE_RECORD_SIZE * i;
    const sprite = clampByte(list[at + 2], SCENE_NO_SPRITE);
    points.push({
      name: (pointNames && pointNames[i]) || `Point ${i + 1}`,
      x: clampByte(list[at]),
      y: clampByte(list[at + 1]),
      sprite: sprite < SCENE_OBJECT_NAMES.length ? sprite : SCENE_NO_SPRITE,
    });
  }
  const objects = [];
  for (let i = 0; i < count; i++) {
    const at = SCENE_RECORD_SIZE * (i + 1);
    objects.push({
      object: Math.min(SCENE_OBJECT_NAMES.length - 1, clampByte(list[at])),
      x: clampByte(list[at + 1]),
      y: clampByte(list[at + 2]),
      color: clampByte(list[at + 3]),
      size: clampByte(list[at + 4]),
      animation: clampByte(list[at + 5], SCENE_NO_ANIMATION),
      flags: clampByte(list[at + 6]),
      height: clampByte(list[at + 7]),
      condition: conditionOf(conditions && conditions[i]),
    });
  }
  return {background: clampByte(list[1]), objects, triggers, offsets, points};
};

// The values of a Data table for a scene.
export const encodeScene = ({background, objects, triggers = [], offsets = [], points = []}) => {
  const extra = sceneHasTriggerExtra(triggers);
  const values = [SCENE_FORMAT, clampByte(background), objects.length, triggers.length, offsets.length, extra ? 1 : 0, points.length, 0];
  objects.forEach((sprite) => {
    values.push(clampByte(sprite.object), clampByte(sprite.x), clampByte(sprite.y), clampByte(sprite.color), clampByte(sprite.size),
        clampByte(sprite.animation, SCENE_NO_ANIMATION), clampByte(sprite.flags), clampByte(sprite.height));
  });
  triggers.forEach((trigger) => {
    const load = trigger.kind === SCENE_TRIGGER_LOAD;
    values.push(clampByte(trigger.left), clampByte(trigger.top), clampByte(trigger.width), clampByte(trigger.height),
        clampByte(load ? trigger.targetScene : trigger.targetX), clampByte(load ? 0 : trigger.targetY), trigger.mask & 255,
        (load ? 1 : 0) | (trigger.kind === SCENE_TRIGGER_NONE ? 64 : 0) | (((trigger.mask >> 8) & 31) << 1));
  });
  offsets.forEach((offset) => {
    values.push(clampByte(offset.left), clampByte(offset.top), clampByte(offset.right), clampByte(offset.bottom),
        Math.max(0, SCENE_OFFSET_DIRECTIONS.indexOf(offset.direction)), offset.whole ? 1 : 0, clampByte(offset.mask), clampByte(offset.delta));
  });
  if (extra) {
    triggers.forEach((trigger) => {
      const high = maskExtra(trigger.mask);
      values.push(high % 256, Math.floor(high / 256) % 256, Math.floor(high / 65536) % 256, 0, 0, 0, 0, 0);
    });
  }
  points.forEach((point) => values.push(clampByte(point.x), clampByte(point.y), clampByte(point.sprite, SCENE_NO_SPRITE), 0, 0, 0, 0, 0));
  return values;
};

// The names of the triggers of a scene, as the card keeps them.
export const triggerNamesOf = (triggers) => triggers.map((trigger) => trigger.name);
// The names of the reference points of a scene, as the card keeps them.
export const pointNamesOf = (points) => (points || []).map((point) => point.name);
// The scene of a Data table (its names and calls from beside the values).
export const sceneOfTable = (table) => decodeScene(table.values, table.triggerNames, table.triggerCalls, table.pointNames, table.triggerEntries,
    table.spriteConditions);

const elementChildren = (node, tag) => [...node.children].filter((child) => child.tagName === tag);
const fieldOf = (node, name) => {
  const field = elementChildren(node, 'field').find((candidate) => candidate.getAttribute('name') === name);
  return field ? field.textContent : '';
};
// What a trigger can call: the Subroutine and the Function blocks of the Blocks tab (not the turned off ones), and for each Function the number of
// arguments it reads (its highest "Function argument"). workspace: the Blocks tab's XML, as text or as the DOM Blockly reads.
export const triggerCallTargetsOf = (workspace) => {
  const targets = {subroutines: [], functions: []};
  let dom = workspace;
  if (typeof workspace === 'string') {
    if (!workspace || workspace === 'null') return targets;
    dom = new DOMParser().parseFromString(workspace, 'text/xml').documentElement;
  }
  if (!dom || !dom.querySelectorAll || dom.getElementsByTagName('parsererror').length) return targets;
  const on = (node) => node.getAttribute('disabled') !== 'true' && !node.getAttribute('disabled-reasons');
  dom.querySelectorAll('block[type="subroutine_define"]').forEach((node) => {
    const name = fieldOf(node, 'NAME');
    if (name && on(node) && !targets.subroutines.includes(name)) targets.subroutines.push(name);
  });
  dom.querySelectorAll('block[type="function_define"]').forEach((node) => {
    const name = fieldOf(node, 'NAME');
    if (!name || !on(node) || targets.functions.some((fn) => fn.name === name)) return;
    const params = [...node.querySelectorAll('block[type="function_param_get"]')].reduce((most, param) => Math.max(most, Number(fieldOf(param, 'INDEX')) || 0), 0);
    targets.functions.push({name, params});
  });
  return targets;
};
// The names of the variables of the Blocks tab (workspace: its XML as text).
export const workspaceVariableNames = (workspace) => {
  if (!workspace || workspace === 'null' || typeof workspace !== 'string') return [];
  const dom = new DOMParser().parseFromString(workspace, 'text/xml').documentElement;
  if (!dom || dom.getElementsByTagName('parsererror').length) return [];
  return [...new Set([...dom.getElementsByTagName('variable')].map((node) => node.textContent).filter(Boolean))].sort((a, b) => a.localeCompare(b));
};
// The block (as XML text) a trigger's call becomes, or '' when it calls nothing the Blocks tab has.
const triggerCallXml = (call, targets) => {
  if (!call || !call.name) return '';
  if (call.type === 'subroutine') {
    return targets.subroutines.includes(call.name) ? `<block type="subroutine_call"><field name="NAME">${xmlText(call.name)}</field></block>` : '';
  }
  const fn = targets.functions.find((candidate) => candidate.name === call.name);
  if (!fn) return '';
  const args = Array.from({length: fn.params}, (_, i) =>
    `<value name="ARG${i + 1}"><block type="math_number"><field name="NUM">${clampByte((call.args || [])[i])}</field></block></value>`).join('');
  return `<block type="function_call_statement"><field name="NAME">${xmlText(call.name)}</field>${args}</block>`;
};
// Whether a trigger of the scenes calls something the Blocks tab has (the triggers are then worked with no "On trigger" block in the project).
const sceneTablesCallOnTrigger = (tables, targets) => (tables || []).some((table) => isSceneTable(table) &&
  decodeScene(table.values, table.triggerNames, table.triggerCalls).triggers.some((trigger) => triggerCallXml(trigger.call, targets)));

const number = (value) => `<shadow type="math_number"><field name="NUM">${Math.round(value)}</field></shadow>`;
const chain = (blocks) => blocks.reduceRight((next, block) => (next ? block.replace(/<\/block>$/, `<next>${next}</next></block>`) : block), '');
const setPlayer = (player, variable, value) =>
  `<block type="sprite_player_set"><field name="PLAYER">${player}</field><field name="VAR">${variable}</field><value name="VALUE">${value}</value></block>`;
const setMissile = (missile, variable, value) =>
  `<block type="sprite_missile_set"><field name="MISSILE">${missile}</field><field name="VAR">${variable}</field><value name="VALUE">${value}</value></block>`;
const setBall = (variable, value) =>
  `<block type="sprite_ball_set"><field name="VAR">${variable}</field><value name="VALUE">${value}</value></block>`;

// The blocks that put a sprite at X and Y (each the XML of a value block): its X and Y blocks.
const placeSpriteXml = (object, x, y) => {
  const name = sceneObjectName(object);
  if (isScenePlayer(object)) return [setPlayer(scenePlayerNumber(object), `${name}x`, x), setPlayer(scenePlayerNumber(object), `${name}y`, y)];
  if (object === 12) return [setBall('ballx', x), setBall('bally', y)];
  return [setMissile(object - 10, `${name}x`, x), setMissile(object - 10, `${name}y`, y)];
};

// The y a hidden sprite is moved to (as generators/bbasic/sprites.js's hiddenSpriteY): below the picture on DPC+, 0 on the standard kernel and PXE.
const hiddenY = (config) => (config.kernel === 'dpcplus' && !isPxe(config) ? 200 : 0);
// The blocks that hide a sprite and move it off the picture.
const hideSpriteXml = (object, config) => {
  const name = sceneObjectName(object);
  if (isScenePlayer(object)) {
    return [`<block type="sprite_player_set"><field name="PLAYER">${scenePlayerNumber(object)}</field><field name="VAR">${name}visibility</field>` +
      '<field name="ORIGIN">TRUE</field><value name="VALUE"><block type="logic_boolean"><field name="BOOL">FALSE</field></block></value></block>'];
  }
  if (object === 12) return [setBall('ballheight', number(0)), setBall('bally', number(hiddenY(config)))];
  return [setMissile(object - 10, `${name}height`, number(0)), setMissile(object - 10, `${name}y`, number(hiddenY(config)))];
};
const testPasses = (value, op, against) => ({EQ: value === against, NEQ: value !== against, LT: value < against, LTE: value <= against,
  GT: value > against, GTE: value >= against}[op]);
// The test of a sprite's variable, after the blocks that place it: the sprite hidden when the variable fails it. variables: the project's
// variables (name -> id); null when there are none to read (the Scene tab's test of a scene): the variables are 0 then.
const conditionBlocks = (sprite, config, variables) => {
  const condition = sprite.condition;
  if (!condition) return [];
  const bit = condition.bit;
  if (!variables) {
    const passes = bit === null ? testPasses(0, condition.op, condition.value) : condition.value === 0;
    return passes ? [] : hideSpriteXml(sprite.object, config);
  }
  const id = variables.get(condition.variable);
  if (!id) return [];
  // (A bit: the "bit of" block, the sprite hidden when the bit is not what value says; the whole variable: the opposite test.)
  const bitXml = `<block type="bit_get"><field name="BIT">${bit}</field><field name="VAR">${xmlText(id)}</field></block>`;
  const failsXml = bit !== null ? (condition.value ? `<block type="logic_negate"><value name="BOOL">${bitXml}</value></block>` : bitXml) :
    `<block type="logic_compare"><field name="OP">${OPPOSITE_OP[condition.op]}</field>` +
    `<value name="A"><block type="variables_get"><field name="VAR" id="${xmlText(id)}">${xmlText(condition.variable)}</field></block></value>` +
    `<value name="B">${number(condition.value)}</value></block>`;
  return [`<block type="controls_if"><value name="IF0">${failsXml}</value><statement name="DO0">${chain(hideSpriteXml(sprite.object, config))}</statement></block>`];
};

// The blocks (as XML text, each in the next of the one before) that put a scene on the screen: the same blocks as a project would have for it.
// variables: the project's variables, name -> id (see conditionBlocks).
export const sceneBlocksXml = (table, config = {}, mark = false, variables = null) => chain(sceneBlockList(table, config, mark, variables));
// The same blocks, each by itself (in a list).
const sceneBlockList = (table, config = {}, mark = false, variables = null) => {
  const scene = sceneOfTable(table);
  const blocks = [];
  // With triggers in the project the scene that is showing is kept (see generators/bbasic/triggers.js).
  if (mark) blocks.push(`<block type="scene_mark"><field name="SCENE">${table.id}</field></block>`);
  if (scene.background > 0) blocks.push(`<block type="background_set_select"><field name="VAR">${scene.background}</field></block>`);
  // (A 7800 sprite's color is its palette, 0 to 7; it has no width/quantity and no flip.)
  const console7800 = is7800(config);
  scene.objects.forEach((sprite) => {
    const name = sceneObjectName(sprite.object);
    const flags = sprite.flags;
    if (isScenePlayer(sprite.object)) {
      const player = scenePlayerNumber(sprite.object);
      blocks.push(...placeSpriteXml(sprite.object, number(sprite.x), number(sprite.y)));
      if (flags & SCENE_FLAG_COLOR) blocks.push(setPlayer(player, `${name}realcolor`, number(console7800 ? sprite.color & 7 : sprite.color)));
      if (flags & SCENE_FLAG_SIZE && !console7800) {
        blocks.push(`<block type="sprite_player_size"><field name="PLAYER">${player}</field><field name="SIZE">$${Math.min(7, sprite.size)}</field></block>`);
      }
      if (flags & SCENE_FLAG_ANIMATION && sprite.animation !== SCENE_NO_ANIMATION) {
        blocks.push(`<block type="sprite_player_set_animation"><field name="PLAYER">${player}</field><field name="VAR">${sprite.animation}</field>` +
          '<field name="RESTART">TRUE</field><field name="START">1</field><field name="LOOP">TRUE</field></block>');
      }
      if (!console7800) blocks.push(setPlayer(player, `__${name}size_3_`, number(flags & SCENE_FLAG_FLIPPED ? 1 : 0)));
      blocks.push(setPlayer(player, `${name}visibility`, number(flags & SCENE_FLAG_HIDDEN ? 0 : 1)));
    } else if (sprite.object === 12) {
      blocks.push(...placeSpriteXml(sprite.object, number(sprite.x), number(sprite.y)));
      if (flags & SCENE_FLAG_HEIGHT) blocks.push(setBall('ballheight', number(sprite.height)));
      if (flags & SCENE_FLAG_SIZE) blocks.push(setBall('ballwidth', number(Math.min(3, sprite.size))));
      if (flags & SCENE_FLAG_HIDDEN) blocks.push(setBall('ballheight', number(0)));
    } else {
      const missile = sprite.object - 10;
      blocks.push(...placeSpriteXml(sprite.object, number(sprite.x), number(sprite.y)));
      if (flags & SCENE_FLAG_HEIGHT) blocks.push(setMissile(missile, `${name}height`, number(sprite.height)));
      if (flags & SCENE_FLAG_SIZE) blocks.push(setMissile(missile, `${name}width`, number(MISSILE_WIDTHS[Math.min(3, sprite.size)])));
      // A missile has a color apart from its player's only with DPC+.
      if (flags & SCENE_FLAG_COLOR && config.kernel === 'dpcplus') blocks.push(setMissile(missile, `${name}color`, number(sprite.color)));
      if (flags & SCENE_FLAG_HIDDEN) blocks.push(setMissile(missile, `${name}height`, number(0)));
    }
  });
  // The tests of the sprites' variables, after every sprite is placed.
  scene.objects.forEach((sprite) => blocks.push(...conditionBlocks(sprite, config, variables)));
  // The sprites the reference points move to them (after the sprites, so a point wins over where the scene places the sprite), when the project has them.
  const available = availableSceneObjects(config);
  scene.points.forEach((point) => {
    if (point.sprite !== SCENE_NO_SPRITE && available.includes(point.sprite)) blocks.push(...placeSpriteXml(point.sprite, number(point.x), number(point.y)));
  });
  return blocks;
};
// What a trigger that sets up a scene does when it fires: the blocks of that scene, then the sprites it names put at the scene's points (after the places the
// scene gives them, so they win; a point the scene does not have, or a sprite the project does not have, is left out). [] when its scene is not a scene.
const triggerLoadBlocks = (trigger, tables, config, variables) => {
  if (trigger.kind !== SCENE_TRIGGER_LOAD) return [];
  const target = (tables || []).find((table) => isSceneTable(table) && table.id === trigger.targetScene);
  if (!target) return [];
  const points = sceneOfTable(target).points;
  const available = availableSceneObjects(config);
  return [...sceneBlockList(target, config, true, variables), ...trigger.entries.flatMap((entry) => {
    const point = points.find((candidate) => candidate.name === entry.point);
    return point && available.includes(entry.sprite) ? placeSpriteXml(entry.sprite, number(point.x), number(point.y)) : [];
  })];
};
// Whether a trigger of the scenes sets up a scene by itself (the triggers are then worked with no "On trigger" block in the project).
const sceneTablesLoadOnTrigger = (tables) => (tables || []).some((table) => isSceneTable(table) &&
  sceneOfTable(table).triggers.some((trigger) => trigger.kind === SCENE_TRIGGER_LOAD && (tables || []).some((other) => isSceneTable(other) && other.id === trigger.targetScene)));

export const sceneTablesHaveTriggers = (tables) => (tables || []).some((table) =>
  isSceneTable(table) && decodeScene(table.values, table.triggerNames).triggers.length > 0);
export const sceneTablesHaveOffsets = (tables) => (tables || []).some((table) =>
  isSceneTable(table) && decodeScene(table.values, table.triggerNames).offsets.length > 0);

// The blocks that move the pixels of the offset areas of a scene, while it is the scene showing (see scene_active_if in generators/bbasic/triggers.js):
// each area is a "Playfield offset" block in an "Every N frames" block, with the settings of the area.
const offsetBlocksXml = (offsets) => offsets.map((offset) => {
  const corners = offset.whole ? '' : `<mutation whole="0"></mutation>`;
  const input = (name, value) => `<value name="${name}"><shadow type="math_number"><field name="NUM">${Math.round(value)}</field></shadow></value>`;
  const block = `<block type="background_offset">${corners}<field name="DIRECTION">${offset.direction}</field>` +
    `<field name="WHOLE">${offset.whole ? 'TRUE' : 'FALSE'}</field>` +
    (offset.whole ? '' : input('X1', Math.min(offset.left, offset.right)) + input('Y1', Math.min(offset.top, offset.bottom)) +
      input('X2', Math.max(offset.left, offset.right)) + input('Y2', Math.max(offset.top, offset.bottom))) + '</block>';
  return `<block type="event_frame_every_n"><field name="MASK">${offset.mask}</field><field name="DELTA">${clampByte(offset.delta)}</field><statement name="DO">${block}</statement></block>`;
});

// The "Gameplay update" event that works the triggers of the scenes (as XML text): every frame the fired bits are put back to 0, and then each
// trigger is looked at (see generators/bbasic/triggers.js). A trigger fires, sets up the scene its card names when it is one that does (with the sprites
// it puts at that scene's points, see triggerLoadBlocks), calls the Subroutine or the Function its card names (targets: what the Blocks tab has, see
// triggerCallTargetsOf), and the blocks of the project ("On trigger", "Trigger fired") act for it. Moving the sprite that touched it (the move kind)
// is not worked. '' when no scene has a trigger.
/**
 * @param {*} text
 * @return {string} The text with the characters XML takes as markup escaped.
 */
function xmlText(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
export const triggerEventXml = (tables, config = {}, withTriggers = true, targets = {subroutines: [], functions: []}, variables = null) => {
  const checks = [];
  const offsetBlocks = [];
  (tables || []).filter(isSceneTable).forEach((table) => {
    const scene = sceneOfTable(table);
    const areas = offsetBlocksXml(scene.offsets);
    if (areas.length) offsetBlocks.push(`<block type="scene_active_if"><field name="SCENE">${table.id}</field><statement name="DO">${chain(areas)}</statement></block>`);
    if (!withTriggers) return;
    scene.triggers.forEach((trigger, index) => {
      const sprites = triggerSpritesOf(config, trigger.mask).map(sceneObjectName);
      if (!sprites.length) return;
      const acts = chain([...triggerLoadBlocks(trigger, tables, config, variables), triggerCallXml(trigger.call, targets)].filter(Boolean));
      checks.push(`<block type="trigger_check"><field name="KEY">${table.id}:${index}</field><field name="NAME">${xmlText(trigger.name)}</field>` +
        `<field name="SCENE">${table.id}</field><field name="SPRITES">${sprites.join(',')}</field><field name="LEFT">${trigger.left}</field>` +
        `<field name="TOP">${trigger.top}</field><field name="WIDTH">${trigger.width}</field><field name="HEIGHT">${trigger.height}</field>` +
        (acts ? `<statement name="DO">${acts}</statement>` : '') + '</block>');
    });
  });
  if (!checks.length && !offsetBlocks.length) return '';
  const blocks = [...(checks.length ? ['<block type="trigger_clear"></block>', ...checks] : []), ...offsetBlocks];
  return `<block type="event_block"><field name="EVENT">gameplay_update</field><statement name="DO">${chain(blocks)}</statement></block>`;
};

const parse = (xml, Blockly) => Blockly.utils.xml.textToDom(`<xml xmlns="https://developers.google.com/blockly/xml">${xml}</xml>`).firstElementChild;
const lastOfChain = (block) => {
  let current = block;
  for (;;) {
    const next = elementChildren(current, 'next')[0];
    const inner = next && elementChildren(next, 'block')[0];
    if (!inner) return current;
    current = inner;
  }
};

// The blocks of the reference points (see blocks/scene.js) become ordinary blocks. "Move sprite to scene point" is the sprite's X and Y blocks, each set
// to a "Scene point" value. A "Scene point" value is the X or the Y of the point with its name in the scene that is showing: a number when every scene
// that has a point of that name has it at the same place (0 when none has); otherwise the block it is in (the statement) is copied once for each of
// those scenes, each copy inside a "while the scene is showing" block (scene_active_if, see generators/bbasic/triggers.js) with that scene's number.
// Returns whether any copy was made (the scenes then keep which one is showing).
const expandScenePointBlocks = (dom, tables, Blockly) => {
  const scenes = (tables || []).filter(isSceneTable).map((table) => ({id: `${table.id}`, points: sceneOfTable(table).points}));
  const fieldText = (node, name) => {
    const field = elementChildren(node, 'field').find((candidate) => candidate.getAttribute('name') === name);
    return field ? field.textContent : '';
  };
  const getterXml = (name, axis) => `<block type="scene_point_get"><field name="NAME">${xmlText(name)}</field><field name="AXIS">${axis}</field></block>`;
  [...dom.querySelectorAll('block[type="scene_point_move"]')].forEach((node) => {
    const object = Number(fieldText(node, 'SPRITE'));
    const name = fieldText(node, 'NAME');
    const known = Number.isInteger(object) && object >= 0 && object < SCENE_OBJECT_NAMES.length;
    replaceBlockXml(node, known ? chain(placeSpriteXml(object, getterXml(name, 'x'), getterXml(name, 'y'))) : '', Blockly);
  });
  // (The scenes with a point of the name, and where each has it.)
  const valuesOf = (name, axis) => scenes.map(({id, points}) => {
    const point = points.find((candidate) => candidate.name === name);
    return point ? {scene: id, value: axis === 'y' ? point.y : point.x} : null;
  }).filter(Boolean);
  // (The scene a "while the scene is showing" block around the block says is showing, or null.)
  const showingOf = (node) => {
    for (let at = node.parentNode; at && at.nodeType === 1; at = at.parentNode) {
      if (at.tagName === 'block' && at.getAttribute('type') === 'scene_active_if') return fieldText(at, 'SCENE');
    }
    return null;
  };
  // (The statement a value block is in: the block in a chain or a statement input that holds it, or null for one that is not in a stack.)
  const statementOf = (node) => {
    let block = node;
    while (block.parentNode && block.parentNode.tagName === 'value') block = block.parentNode.parentNode;
    const holder = block.parentNode && block.parentNode.tagName;
    return holder === 'statement' || holder === 'next' ? block : null;
  };
  const numberXml = (value) => `<block type="math_number"><field name="NUM">${Math.round(value)}</field></block>`;
  let copied = false;
  for (let guard = 0; guard < 10000; guard++) {
    const node = dom.querySelector('block[type="scene_point_get"]');
    if (!node) break;
    const values = valuesOf(fieldText(node, 'NAME'), fieldText(node, 'AXIS'));
    const showing = showingOf(node);
    const statement = statementOf(node);
    const distinct = new Set(values.map(({value}) => value));
    if (showing !== null || distinct.size <= 1 || !statement) {
      const found = showing !== null ? values.find(({scene}) => scene === showing) : values[0];
      replaceBlockXml(node, numberXml(found && (showing !== null || distinct.size <= 1) ? found.value : 0), Blockly);
      continue;
    }
    // (The copies are of the statement without the blocks after it, and without the ids: Blockly would give the copies new ones anyway.)
    const template = statement.cloneNode(true);
    elementChildren(template, 'next').forEach((next) => template.removeChild(next));
    [template, ...template.querySelectorAll('block, shadow')].forEach((element) => {
      element.removeAttribute('id');
      element.removeAttribute('x');
      element.removeAttribute('y');
    });
    const body = new XMLSerializer().serializeToString(template);
    replaceBlockXml(statement, chain(values.map(({scene}) =>
      `<block type="scene_active_if"><field name="SCENE">${scene}</field><statement name="DO">${body}</statement></block>`)), Blockly);
    copied = true;
  }
  return copied;
};

// Puts the XML of a chain of blocks (or of one value block) in place of a block of a workspace's DOM: the blocks after it come after the chain. ''
// takes the block out.
const replaceBlockXml = (node, chainXml, Blockly) => {
  const nextBlock = (() => {
    const next = elementChildren(node, 'next')[0];
    return next ? elementChildren(next, 'block')[0] : null;
  })();
  const parent = node.parentNode;
  if (chainXml) {
    const first = parse(chainXml, Blockly);
    if (nextBlock) {
      const last = lastOfChain(first);
      const wrapper = last.ownerDocument.createElementNS(last.namespaceURI, 'next');
      wrapper.appendChild(nextBlock);
      last.appendChild(wrapper);
    }
    parent.replaceChild(first, node);
  } else if (nextBlock) {
    parent.replaceChild(nextBlock, node);
  } else {
    // Nothing is left in its place: an empty "next" would not load.
    if (parent.tagName === 'next') parent.parentNode.removeChild(parent);
    else parent.removeChild(node);
  }
};

// Puts the blocks of the scenes in place of the "Set scene" blocks (by name and by ID) of a workspace's XML (the DOM Blockly reads), so that
// the generator only ever meets the ordinary blocks a scene is made of, and the project builds the same as if they had been put there by hand.
// tables: the Data tables of the project.
export const expandSceneBlocks = (dom, tables, Blockly, config = {}) => {
  const sceneTables = new Map((tables || []).filter(isSceneTable).map((table) => [`${table.id}`, table]));
  // The triggers are only worked when a block of the project uses one ("On trigger", "Trigger fired"), or one calls a Subroutine or a Function, or
  // sets up a scene.
  const targets = triggerCallTargetsOf(dom);
  const triggers = sceneTablesHaveTriggers(tables) &&
    (!!dom.querySelector('block[type^="trigger_on"], block[type^="trigger_fired"]') || sceneTablesCallOnTrigger(tables, targets) ||
      sceneTablesLoadOnTrigger(tables));
  // The offset areas of the scenes work whenever a scene is set up.
  const offsets = sceneTablesHaveOffsets(tables);
  // The reference points' blocks first (the copies they make can hold "Set scene" blocks); with copies the scene showing is kept as well.
  const points = expandScenePointBlocks(dom, tables, Blockly);
  const mark = triggers || offsets || points;
  // (The project's variables, for the tests of the sprites: name -> id.)
  const variables = new Map([...dom.querySelectorAll('variables > variable')].map((node) => [node.textContent, node.getAttribute('id')]));
  const usesScenes = !!dom.querySelector('block[type="scene_set"]');
  const replace = (node, chainXml) => replaceBlockXml(node, chainXml, Blockly);
  const fieldText = (node, name) => {
    const field = elementChildren(node, 'field').find((candidate) => candidate.getAttribute('name') === name);
    return field ? field.textContent : null;
  };
  const sceneSets = [...dom.querySelectorAll('block[type="scene_set"]')];
  sceneSets.filter((node) => fieldText(node, 'PICK_BY') !== 'id').forEach((node) => {
    const table = sceneTables.get(fieldText(node, 'SCENE'));
    replace(node, table ? sceneBlocksXml(table, config, mark, variables) : '');
  });
  sceneSets.filter((node) => fieldText(node, 'PICK_BY') === 'id').forEach((node) => {
    const input = elementChildren(node, 'value').find((candidate) => candidate.getAttribute('name') === 'ID');
    const ifs = [...sceneTables.values()].map((table) => {
      const body = sceneBlocksXml(table, config, mark, variables);
      if (!body) return '';
      const idXml = input ? [...input.children].map((child) => new XMLSerializer().serializeToString(child)).join('') : number(0);
      return `<block type="controls_if"><value name="IF0"><block type="logic_compare"><field name="OP">EQ</field><value name="A">${idXml}</value>` +
        `<value name="B">${number(table.id)}</value></block></value><statement name="DO0">${body}</statement></block>`;
    }).filter(Boolean);
    replace(node, chain(ifs));
  });
  // The triggers of the scenes work from an event that is added for them.
  if ((triggers || offsets) && usesScenes) {
    const eventXml = triggerEventXml(tables, config, triggers, targets, variables);
    if (eventXml) dom.appendChild(parse(eventXml, Blockly));
  }
};

// How the cells of a scene show in the Data tab: the background and the animations as their pickers, the colors as color swatches. The
// tab renumbers these when a background or an animation is moved or deleted, so a scene follows them.
// triggers: the triggers (the scene a trigger sets up is a Data card number, which the tab renumbers when the scenes move).
export const sceneValueFormats = (objectCount, triggerCount = 0, offsetCount = 0, extraRows = 0, pointCount = 0, triggers = []) => {
  const formats = [];
  formats[1] = 'background';
  triggers.forEach((trigger, i) => {
    if (trigger.kind === SCENE_TRIGGER_LOAD) formats[SCENE_RECORD_SIZE * (1 + objectCount + i) + 4] = 'datatable';
  });
  for (let i = 0; i < objectCount; i++) {
    const at = SCENE_RECORD_SIZE * (i + 1);
    formats[at + 3] = 'color';
    formats[at + 5] = 'player0';
  }
  const length = SCENE_RECORD_SIZE * (1 + objectCount + triggerCount + offsetCount + extraRows + pointCount);
  return Array.from({length: Math.max(formats.length, length)}, (_, i) => formats[i] || 'dec');
};

const HEADER_NOTES = [
  'Header: the format of the scene (1)',
  'Header: the ID of the playfield to show (0 keeps the playfield that is showing)',
  'Header: how many sprites follow (8 values each)',
  'Header: how many triggers follow the sprites (8 values each)',
  'Header: how many playfield offset areas follow the triggers (8 values each)',
  'Header: 1 when each trigger has a second row after the offset areas, with the players 10 and up that trigger it (PXE, a 7800 project); 0 when not',
  'Header: how many reference points follow the second rows of the triggers (8 values each)', 'Header: not used (keep 0)',
];

// What each value means, to show as the note of its cell in the Data tab.
export const sceneValueNotes = (objects, triggers = [], offsets = [], extra = false, points = []) => {
  const notes = HEADER_NOTES.slice();
  objects.forEach((sprite, i) => {
    const label = `Sprite ${i + 1} (${sceneObjectLabel(sprite.object)})`;
    notes.push(
        `${label}: which sprite: 0 to 9 Player 0 to 9, 10 Missile 0, 11 Missile 1, 12 Ball, 13 to 34 Player 10 to 31`,
        `${label}: X position (the number the X blocks take, 0 to 255)`,
        `${label}: Y position (the number the Y blocks take, 0 to 255)`,
        `${label}: color (a color byte, used when the color flag is on)`,
        `${label}: width. A player: width/quantity 0 to 7 as in "Player set width/quantity". A missile or the ball: 0 to 3 for 1, 2, 4 or 8 pixels (used when the width flag is on)`,
        `${label}: animation number, the place in the Sprites tab's list (255 for none; used when the animation flag is on)`,
        `${label}: flags, added together: 1 hidden, 2 set the color, 4 set the width, 8 set the animation, 16 player faces left, 32 set the height`,
        `${label}: height in lines for a missile or the ball`,
    );
  });
  triggers.forEach((trigger, i) => {
    const label = `Trigger ${i + 1} (${trigger.name})`;
    notes.push(
        `${label}: left edge in pixels from the left of the screen (0 to 159)`,
        `${label}: top edge in lines from the top of the screen (0 to 191)`,
        `${label}: width in pixels`,
        `${label}: height in lines`,
        `${label}: a move trigger: the X the sprite is moved to. A scene trigger: the ID of the scene it sets up`,
        `${label}: a move trigger: the Y the sprite is moved to (not used by a scene trigger)`,
        `${label}: the sprites that trigger it, added together: 1 Player 0, 2 Player 1, 4 Player 2, 8 Player 3, 16 Player 4, 32 Player 5, 64 Player 6, 128 Player 7 (Player 8 and 9, the missiles and the ball are in the next value)`,
        `${label}: added together: 1 sets up a scene (0 moves the sprite), 2 Player 8, 4 Player 9, 8 Missile 0, 16 Missile 1, 32 Ball, 64 does nothing itself (the On trigger blocks act)`,
    );
  });
  offsets.forEach((offset, i) => {
    const label = `Offset area ${i + 1}`;
    notes.push(
        `${label}: left column of the area (0 to 31, a playfield cell is 4 pixels wide)`,
        `${label}: top row of the area (rows count from 0)`,
        `${label}: right column of the area`,
        `${label}: bottom row of the area`,
        `${label}: the way the pixels move: 0 alternate rows left and right, 1 alternate rows right and left, 2 all left, 3 all right, 4 alternate columns up and down, 5 alternate columns down and up, 6 all up, 7 all down`,
        `${label}: 1 moves the whole playfield (the corners are not used)`,
        `${label}: how often, one step every 1, 2, 4... 256 frames: 0, 1, 3, 7, 15, 31, 63, 127, 255`,
        `${label}: plus this many frames (0 to 255) on top of how often, so areas can step on different frames`,
    );
  });
  if (extra) {
    triggers.forEach((trigger, i) => {
      const label = `Trigger ${i + 1} (${trigger.name}), second row`;
      notes.push(`${label}: the players 10 to 17 that trigger it, added together: 1 Player 10, 2 Player 11, 4 Player 12, 8 Player 13, 16 Player 14, 32 Player 15, 64 Player 16, 128 Player 17`,
          `${label}: the players 18 to 25 that trigger it, added together: 1 Player 18, 2 Player 19 ... 128 Player 25`,
          `${label}: the players 26 to 31 that trigger it, added together: 1 Player 26, 2 Player 27 ... 32 Player 31`,
          ...Array.from({length: 5}, () => `${label}: not used (keep 0)`));
    });
  }
  points.forEach((point, i) => {
    const label = `Point ${i + 1} (${point.name})`;
    notes.push(
        `${label}: X (the number the X blocks take, 0 to 255)`,
        `${label}: Y (the number the Y blocks take, 0 to 255)`,
        `${label}: the sprite moved to it when the scene is set up: 0 to 9 Player 0 to 9, 10 Missile 0, 11 Missile 1, 12 Ball, 13 to 34 Player 10 to 31 (255 for none)`,
        ...Array.from({length: 5}, () => `${label}: not used (keep 0)`),
    );
  });
  return notes;
};
