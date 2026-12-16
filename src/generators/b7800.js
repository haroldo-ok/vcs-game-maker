'use strict';

// The 7800basic generator: the blocks of an Atari 7800 project (Options tab: Console) as a 7800basic program, which hooks/rom-7800.js
// builds. It is a separate generator beside the batari Basic one (generators/bbasic.js): 7800basic grew out of batari Basic and
// reads much the same, but the bB generator's block code leans on its kernels' variables, banks and flag pools all through, so the
// blocks a 7800 project can use have their code here (generators/b7800/blocks.js).
//
// The program has the same shape as a 2600 one (generators/bbasic.bb.hbs): the events in the same order (System start; then, from
// fullgameloop, Title screen start, the Title screen update loop when it has blocks, Gameplay start, the main loop with Gameplay
// update and the blocks outside any event, then Gameover start and Gameover update, back to fullgameloop), Change state jumping to a
// start event, and commongamelogic, the work every frame does before the frame is drawn (the frame counter, Run once, the switch and
// Fire button edges, the keypads). The variables: the project's and the generator's (named from an underscore) take a to z, then
// var0 to var99, then the 1.5K of RAM from $2200 (by dim, in finish()); lists take a run of bytes there.
//
// Lines are made without their indent: a line starting with "@" is a label (it goes to column 0, without the @), "end" closes an asm
// block or a data table at column 0, and every other line gets a space in front (normalize).
import Blockly from 'blockly/core';
import {useConfigurationStorage} from '../hooks/project';
import {options7800Of} from '../hooks/rom-7800';
import {RESERVED_NAMES_7800} from './b7800/reserved-names';
import {palettes7800Of} from '../utils/sprite-7800';
import installBlocks, {KEYPAD_KEYS} from './b7800/blocks';
import installSprites from './b7800/sprites';
import installMotion from './b7800/motion';
import installBackground from './b7800/background';
import installSolid from './b7800/solid';
import installScore from './b7800/score';
import installText from './b7800/text';
import installSound from './b7800/sound';
import installSpeech from './b7800/speech';
import installTriggers from './b7800/triggers';
import installSpriteEffects from './b7800/sprite-effects';
import installPfDraw, {PF_DRAW_TYPES_7800} from './b7800/pf-draw';
import installTitle from './b7800/titlescreen';

const B7800 = new Blockly.Generator('B7800');
B7800.addReservedWords(RESERVED_NAMES_7800.join(','));

// The order of operations. 7800basic works out * / // first, then + -, then & | ^ (one level, left to right), so the three bitwise
// operators have one order here: one inside another always gets parentheses.
Object.assign(B7800, {
  ORDER_ATOMIC: 0,
  ORDER_MEMBER: 1.2,
  ORDER_FUNCTION_CALL: 2,
  ORDER_UNARY_NEGATION: 4.3,
  ORDER_LOGICAL_NOT: 4.4,
  ORDER_MULTIPLICATION: 5.1,
  ORDER_DIVISION: 5.2,
  ORDER_MODULUS: 5.3,
  ORDER_SUBTRACTION: 6.1,
  ORDER_ADDITION: 6.2,
  ORDER_RELATIONAL: 8,
  ORDER_EQUALITY: 9,
  ORDER_BITWISE: 10,
  ORDER_LOGICAL_AND: 13,
  ORDER_LOGICAL_OR: 14,
  ORDER_CONDITIONAL: 15,
  ORDER_ASSIGNMENT: 16,
  ORDER_NONE: 99,
});

// The bytes the variables go in, in order: a to z, var0 to var99 (7800basic gives a game these 126), then the RAM from $2200 to $27FF.
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('');
const VAR_SLOTS = Array.from({length: 100}, (_, i) => `var${i}`);
const EXTRA_RAM_START = 0x2200;
const EXTRA_RAM_END = 0x27FF;
const hex4 = (n) => '$' + n.toString(16).toUpperCase().padStart(4, '0');

// The events, as the event block's dropdown names them.
export const EVENT_NAMES_7800 = ['system_start', 'title_start', 'title_update', 'gameplay_start', 'gameplay_update', 'gameover_start',
  'gameover_update'];

B7800.init = function(workspace) {
  Object.getPrototypeOf(this).init.call(this, workspace);
  // A disabled block, and the blocks inside one, make no code, and the scans below do not see them.
  this.workspace = workspace;
  this.enabledBlocks = workspace.getAllBlocks(false).filter((block) => block.isEnabled() && !block.getInheritedDisabled());
  // A project with no blocks yet plays the 2600's starting game (see emptyProjectStart).
  this.emptyProject = !this.enabledBlocks.length;
  // Blocks the 7800 does not have yet (those of a project made for the 2600, say): all named at once, by their text on the workspace.
  const missing = new Map();
  this.enabledBlocks.forEach((block) => {
    if (!supports7800(block.type) && !missing.has(block.type)) missing.set(block.type, block.toString(40));
  });
  if (missing.size) {
    throw new Error(`these blocks are not on the Atari 7800 yet (disable or remove them): ${[...missing.values()].map((text) => `"${text}"`).join(', ')}`);
  }
  if (!this.nameDB_) this.nameDB_ = new Blockly.Names(this.RESERVED_WORDS_);
  else this.nameDB_.reset();
  this.nameDB_.setVariableMap(workspace.getVariableMap());
  this.nameDB_.populateVariables(workspace);
  this.nameDB_.populateProcedures(workspace);
  this.config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
  this.options = options7800Of(this.config);
  this.gameEvents = {};
  EVENT_NAMES_7800.forEach((name) => {
    this.gameEvents[name] = [];
  });
  this.subroutines = new Map();
  this.functions = new Map();
  this.dataTablesUsed = new Map();
  this.labelNumber = 0;
  this.pendingPreambleLines = [];
  this.preambleSlot = 0;
  this.preambleSlotsUsed = 0;
  // The generator's variables, in the order they are asked for: {name, bytes}; and the bits it packs into shared bytes.
  this.devVars = new Map();
  this.flagFamilies = new Map();
  this.commonLines = [];
  this.runOnceCount = 0;
  // Whether a Shake screen block is used (see commonGameLogic).
  this.shakeUsed = false;
  // The Draw screen blocks' frames: true in the game, false on the title screen (see draw_screen in b7800/blocks.js).
  this.drawFrames = new Set();
  this.runOnceTotal = this.enabledBlocks.filter((block) => block.type === 'event_run_once').length;
  this.everyCounters = new Map();
  this.switchEdges = new Set();
  this.firePatterns = new Map();
  this.doubleTaps = [];
  this.direction8 = new Set();
  this.keypadIds = new Set();
  this.keypadsUsed = new Set();
  this.lists = new Map();
  this.repeatDepth = 0;
  this.repeatDepthMax = 0;
  // The sprites the blocks name (Player 0 and up), the animation tables they read, and the graphics (see b7800/sprites.js).
  this.spritesUsed = new Set();
  this.objectsUsed = new Set();
  this.objectSlots = null;
  this.slotCounts = null;
  this.spriteTablesUsed = new Set();
  this.spriteGraphicsMade = null;
  this.graphicFiles = {};
  // The box test of the collision blocks, and the pairs of sprites the overlap blocks watch (see b7800/sprites.js).
  this.hitUsed = false;
  this.boxTablesUsed = false;
  // The sprites the behavior blocks move, and what they use (see b7800/motion.js).
  this.motion = {velocity: new Map(), gravity: new Map(), fire: new Map(), seek: new Map(), lock: new Map(), accel: new Map(),
    decel: new Map(), edges: new Set(), modes: new Set(), axes: new Set(), turns: new Set(), fireVelocity: false, decelUsed: false,
    pfcheck: new Set(), land: new Map()};
  // The blocks that test the solid tiles: Undo last move's sprites, the Platform block's (see b7800/solid.js).
  this.solidUsed = false;
  this.solidDirectionTable = false;
  this.undo = new Map();
  this.platform = new Map();
  this.overlapPairs = new Map();
  // The background parts the blocks use (see b7800/background.js).
  this.bg = {};
  this.bgDataMade = null;
  // The characters' graphic (the tiles and the score's digits), and what the score blocks use (see b7800/score.js).
  this.charGraphicsMade = undefined;
  this.scoreDataMade = null;
  this.scoreBcdUsed = false;
  this.scoreColorUsed = false;
  this.scoreFontSwitched = false;
  // (The score bars and their color, and the two score layouts in the program: see b7800/score.js.)
  this.scoreBarsUsed = false;
  this.scoreBarColorUsed = false;
  this.scoreLayoutScan();
  // (The score's color fade and flashes, d the digits and b the bars; whether a flash of the bars is in the program, which gives them a
  // separate color, and a background color block, which gives the score its background row: known first, for the graphic.)
  this.scoreFade = false;
  this.scoreFlashes = new Set();
  this.scoreFlashBars = this.enabledBlocks.some((block) => block.type === 'score_flash' && block.getFieldValue('TARGET') !== 'digits');
  this.scoreBkUsed = this.enabledBlocks.some((block) => block.type === 'score_bk_color_set');
  this.scoreBkRowMade = undefined;
  // The sprite effects the blocks use (see b7800/sprite-effects.js); whether a sprite follows the playfield's scrolling is known first,
  // for the Playfield scroll blocks.
  this.spritePlayback = false;
  this.spriteSize = false;
  this.spriteNoise = false;
  this.spriteFades = new Set();
  this.spriteRainbows = new Set();
  this.rainbowRanges = [];
  this.spriteFollow = this.enabledBlocks.some((block) => block.type === 'sprite_scroll_with_playfield_set');
  // The playfield's color fades ('bk', 'pf') and rainbow (see b7800/sprite-effects.js); its Draw blocks' kinds of work, and whether a
  // block gives the drawing engine work or brings a background in with a transition (see b7800/pf-draw.js). Whether a color block or
  // the drawing engine works each frame is known first, for the frames of blocks made before them (see frameLines).
  this.pfFades = new Set();
  this.pfRainbow = false;
  this.pfKinds = new Set();
  const used = (types) => this.enabledBlocks.some((block) => types.includes(block.type));
  this.colorFxUsed = used(['sprite_player_fade_to', 'sprite_player_rainbow_colors', 'background_fade_to', 'background_rainbow_colors']);
  this.pfDrawUsed = used(PF_DRAW_TYPES_7800);
  this.pfTransition = used(['background_transition']);
  // What the text blocks use (see b7800/text.js): the messages Show text names (ids as strings), whether one picks a message by number.
  this.textUsed = false;
  this.textById = false;
  this.textShown = new Set();
  this.textColorUsed = false;
  this.textDataMade = null;
  this.textPairs = false;
  // (The text area, the scrolling, the line scroll, Clear text after, Blink text and Fade text to; the scrolling messages by id, all of
  // them by number; the text typed in blocks.)
  this.textArea = false;
  this.textScroll = false;
  this.textLineScroll = false;
  this.textClearAfter = false;
  this.textBlink = false;
  this.textFade = false;
  this.textScrollIds = new Set();
  this.textScrollById = false;
  this.textLiterals = new Map();
  // (Whether a block sets the text's background color, which gives the text its background row: known first, for the graphic.)
  this.textBkUsed = this.enabledBlocks.some((block) => block.type === 'text_minikernel_set_background');
  this.textBkRowMade = undefined;
  // The triggers of the scenes (see b7800/triggers.js): the checks and the scenes, and whether a check is made.
  this.triggerUsed = false;
  this.triggerScan();
  // What plays sound (see b7800/sound.js).
  this.soundScan();
  // What the AtariVox says and keeps (see b7800/speech.js; after the sound, as it reads the music).
  this.speechScan();
  this.warnings = [];
  // The title screen's pages and what its blocks use (see b7800/titlescreen.js).
  this.titleGraphicsMade = undefined;
  this.titleFadeUsed = false;
  this.titleScan();
};

// A new label for a block's code, unique in the program.
B7800.newLabel = function(kind) {
  this.labelNumber += 1;
  return `_${kind}_${this.labelNumber}`;
};

// Assembly lines (inside asm ... end, labels as "@name") with each branch that may not reach its label (a label in the lines) made a
// branch the other way over a jmp. A line is taken at its most bytes (an address as 2 bytes, as it is when the variable is not in the
// zero page), so a branch left alone reaches.
const BRANCHES = {bcc: 'bcs', bcs: 'bcc', beq: 'bne', bne: 'beq', bmi: 'bpl', bpl: 'bmi', bvc: 'bvs', bvs: 'bvc'};
const asmBytesAtMost = (line) => {
  const [op, ...rest] = line.trim().split(/\s+/);
  if (!op || op.startsWith('@') || op.startsWith(';')) return 0;
  if (op === '.byte') return rest.join('').split(',').length;
  if (BRANCHES[op]) return 2;
  const operand = rest.join('');
  if (!operand || /^a$/i.test(operand)) return 1;
  return /^[#(]/.test(operand) ? 2 : 3;
};
B7800.longBranches = function(lines) {
  let out = lines;
  for (;;) {
    const places = [];
    const labels = new Map();
    out.reduce((pc, line, i) => {
      places[i] = pc;
      if (line.trim().startsWith('@')) labels.set(line.trim().slice(1).trim(), pc);
      return pc + asmBytesAtMost(line);
    }, 0);
    let changed = false;
    out = out.flatMap((line, i) => {
      const [op, target, more] = line.trim().split(/\s+/);
      if (!BRANCHES[op] || more !== undefined || !labels.has(target)) return [line];
      const distance = labels.get(target) - (places[i] + 2);
      if (distance <= 127 && distance >= -128) return [line];
      changed = true;
      const over = this.newLabel('far');
      return [`${BRANCHES[op]} ${over}`, `jmp ${target}`, `@${over}`];
    });
    if (!changed) return out;
  }
};

// A variable the generator uses (a byte, or `bytes` side by side), named from an underscore; the name it got (a project variable
// with the same name keeps it, this one gets a number after it). A name given first as a byte and later with more keeps the most.
B7800.devVar = function(name, bytes = 1) {
  const real = this.nameDB_.getName(name, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const known = this.devVars.get(real);
  if (!known) this.devVars.set(real, {name: real, bytes});
  else if (bytes > known.bytes) known.bytes = bytes;
  return real;
};

// A bit the generator uses: the bits of a family share bytes, eight to a byte (the frame-to-frame flags of the input checks and the
// double taps). Returns "byte{bit}".
B7800.flagBit = function(family, key) {
  if (!this.flagFamilies.has(family)) this.flagFamilies.set(family, new Map());
  const bits = this.flagFamilies.get(family);
  if (!bits.has(key)) bits.set(key, bits.size);
  const index = bits.get(key);
  return `${this.devVar(`_${family}${Math.floor(index / 8)}`)}{${index % 8}}`;
};

// A project variable's name, by its id.
B7800.variableName = function(id) {
  return this.nameDB_.getName(id, Blockly.Names.NameType.VARIABLE);
};

// The byte a value worked out ahead of its statement is left in (random from-to, a function's result, a table read by a worked out
// id): one a value of the statement, shared by the statements (they use it up before the next one starts).
B7800.preambleResult = function() {
  const slot = this.preambleSlot++;
  this.preambleSlotsUsed = Math.max(this.preambleSlotsUsed, this.preambleSlot);
  return this.devVar(`_pv${slot}`);
};

// The lines that run one frame of the game: the display lists cleared, the work of every frame, the frame drawn. In the game (not the
// title screen) the score is plotted when it is shown; the text rows in both.
B7800.frameLines = function(game = false) {
  // (With a background, the frame starts from the background drawn last frame: see b7800/background.js.)
  // (The sprite color blocks' work first, before the screen is drawn: see b7800/sprite-effects.js.)
  // (And first the transition's steps and the drawing engine's, before the background is drawn: see b7800/pf-draw.js.)
  // (First the game's colors back after the title's: see b7800/titlescreen.js.)
  return [...this.titleRestoreLine(), ...(this.pfTransition ? ['gosub _bgtrframe'] : []), ...(this.colorFxUsed || this.spriteFades.size || this.spriteRainbows.size ? ['gosub _sprcolors'] : []),
    ...(this.pfDrawUsed ? ['gosub _pfdframe'] : []), this.bg.used ? 'gosub _bgframe' : 'clearscreen', ...(game && this.scoreData().shown ? ['gosub _scoreplot'] : []),
    ...(this.textUsed ? ['gosub _txtplot'] : []), 'gosub commongamelogic', 'drawscreen'];
};

B7800.addGameEvent = function(eventName, code) {
  (this.gameEvents[eventName] || (this.gameEvents[eventName] = [])).push(code);
};

// A statement's code: the lines worked out ahead of its values first (see preambleResult; a value gives them as lines in front of the
// value, joined by new lines, which scrub_ takes off the value and keeps here until its statement is done), then the comment of the block.
B7800.scrub_ = function(block, code, thisOnly) {
  if (block.outputConnection && typeof code === 'string' && code.includes('\n')) {
    const lines = code.split('\n');
    this.pendingPreambleLines.push(...lines.slice(0, -1));
    code = lines[lines.length - 1];
  }
  let commentCode = '';
  if (!block.outputConnection || !block.outputConnection.targetConnection) {
    const comment = block.getCommentText();
    if (comment) commentCode += comment.split('\n').map((line) => `rem ${line}`).join('\n') + '\n';
  }
  let preambleCode = '';
  if (!block.outputConnection) {
    if (this.pendingPreambleLines.length) preambleCode = this.pendingPreambleLines.map((line) => line + '\n').join('');
    this.pendingPreambleLines = [];
    this.preambleSlot = 0;
  }
  const nextBlock = block.nextConnection && block.nextConnection.targetBlock();
  const nextCode = thisOnly ? '' : this.blockToCode(nextBlock);
  return commentCode + preambleCode + code + nextCode;
};

// A value block alone on the workspace makes nothing.
B7800.scrubNakedValue = function() {
  return '';
};

// Takes the lines worked out ahead of the values read so far (a condition's, before the line that tests it).
B7800.takePreamble = function() {
  const lines = this.pendingPreambleLines;
  this.pendingPreambleLines = [];
  return lines;
};

// One line a statement, the labels at column 0.
const normalize = (code) => {
  let inAsm = false;
  return code.split('\n').map((raw) => {
    const line = raw.trim();
    if (!line) return '';
    if (line.startsWith('@')) return line.replace(/^@\s*/, '');
    if (line === 'end') {
      inAsm = false;
      return 'end';
    }
    if (line === 'asm') inAsm = true;
    return (inAsm ? '  ' : ' ') + line;
  }).filter((line, i, lines) => line !== '' || (i > 0 && lines[i - 1] !== '')).join('\n');
};
B7800.normalize = normalize;

// The work every frame does before the frame is drawn (see the template in finish()).
B7800.commonGameLogic = function() {
  const lines = [`${this.devVar('_frame')} = ${this.devVar('_frame')} + 1`];
  // Run once (see event_run_once in blocks.js): each block has a touched bit (low half of its byte) and a fired bit (high half);
  // every frame the fired bits of the blocks that were not reached last frame are cleared, and the touched bits too.
  for (let byte = 0; byte < Math.ceil(this.runOnceCount / 4); byte++) {
    const name = this.devVar(`_runonce${byte}`);
    lines.push('asm', `lda ${name}`, 'lsr', 'lsr', 'lsr', 'lsr', `and ${name}`, 'asl', 'asl', 'asl', 'asl', `sta ${name}`, 'end');
  }
  // The console switches "was just switched on": the state of each one last frame in a bit, the edge in another.
  this.switchEdges.forEach((name) => {
    const last = this.flagBit('edge', `${name}_last`);
    const just = this.flagBit('edge', `${name}_just`);
    const skip = this.newLabel('edge');
    lines.push(`${just} = 0`, `if !${name} then ${last} = 0 : goto ${skip}`, `if !${last} then ${just} = 1`, `${last} = 1`, `@${skip}`);
  });
  // The Fire button's patterns, a joystick at a time: the frames it has been held (up to 255), and released this frame.
  this.firePatterns.forEach((uses, joy) => {
    const held = this.devVar(`_${joy}held`);
    const released = this.flagBit('fire', `${joy}_released`);
    const down = this.newLabel('fire');
    const done = this.newLabel('fire');
    lines.push(`${released} = 0`, `if ${joy}fire then goto ${down}`, `if ${held} then ${released} = 1`, `${held} = 0`, `goto ${done}`,
        `@${down}`, `if ${held} < 255 then ${held} = ${held} + 1`, `@${done}`);
  });
  // Double-tapped: each block's window counts down from its frames after a release; a release while it is open is the double tap.
  this.doubleTaps.forEach(({joy, frames, index}) => {
    const windowVar = this.devVar(`_dtap${index}`);
    const result = this.flagBit('fire', `dtap${index}`);
    const released = this.flagBit('fire', `${joy}_released`);
    const skip = this.newLabel('dtap');
    lines.push(`${result} = 0`, `if ${windowVar} then ${windowVar} = ${windowVar} - 1`, `if !${released} then goto ${skip}`,
        `if ${windowVar} then ${result} = 1 : ${windowVar} = 0 : goto ${skip}`, `${windowVar} = ${frames}`, `@${skip}`);
  });
  // The 8-way direction of a joystick, from its nibble of SWCHA (0 for pressed) through a table (see input_joystick_direction8).
  this.direction8.forEach((joy) => {
    lines.push('asm', 'lda SWCHA', ...(joy === 'joy0' ? ['lsr', 'lsr', 'lsr', 'lsr'] : ['and #$0F']), 'eor #$0F', 'tax',
        'lda _joydir8table,x', `sta ${this.devVar(`_${joy}dir8`)}`, 'end');
  });
  // Shake screen: while frames are left, the picture moves a few lines (7800basic's shakescreen lo, a random 0 to a quarter of a zone)
  // on the frames the count left is odd, and is put back on the others and at the end.
  if (this.shakeUsed) {
    const shake = this.devVar('_shake');
    const off = this.newLabel('shake');
    const done = this.newLabel('shake');
    lines.push(`if ${shake} = 0 then goto ${done}`, `${shake} = ${shake} - 1`, `if !${shake}{0} then goto ${off}`, 'shakescreen lo',
        `goto ${done}`, `@${off}`, 'shakescreen off', `@${done}`);
  }
  // The key held on a keypad, 1 to 12 (* is 10, 0 is 11, # is 12), 0 for none.
  this.keypadIds.forEach((port) => {
    const id = this.devVar(`_keypad${port}`);
    const done = this.newLabel('keypad');
    lines.push(`${id} = 0`, ...KEYPAD_KEYS.map((key, i) => `if keypad${port}key${key} then ${id} = ${i + 1} : goto ${done}`), `@${done}`);
  });
  // The title screen's animations and fades (see b7800/titlescreen.js).
  lines.push(...this.titleCommonLines());
  return lines.join('\n');
};

// The game event's code, between its begin and end labels.
B7800.eventCode = function(eventName) {
  return (this.gameEvents[eventName] || []).filter((code) => code.trim()).join('\n');
};

// The dim lines: every variable a byte (or its run of bytes), a to z first, then var0 to var99, then the RAM from $2200. Throws when
// they do not fit.
B7800.variableDims = function(userNames) {
  const singles = [];
  const runs = [];
  [...userNames.map((name) => ({name, bytes: 1})), ...this.devVars.values(), ...[...this.lists.values()].map((list) => ({name: list.name, bytes: list.count}))]
      .forEach((entry) => (entry.bytes > 1 ? runs : singles).push(entry));
  const dims = [];
  const slots = [...LETTERS, ...VAR_SLOTS];
  let extra = EXTRA_RAM_START;
  singles.forEach(({name}) => {
    if (slots.length) {
      dims.push(`dim ${name} = ${slots.shift()}`);
      return;
    }
    dims.push(`dim ${name} = ${hex4(extra)}`);
    extra += 1;
  });
  runs.forEach(({name, bytes}) => {
    dims.push(`dim ${name} = ${hex4(extra)}`);
    extra += bytes;
  });
  if (extra - 1 > EXTRA_RAM_END) {
    throw new Error(`Too many variables for the Atari 7800: ${extra - EXTRA_RAM_START} bytes past var99, and the RAM from $2200 has 1536.`);
  }
  return dims;
};

B7800.finish = function(code) {
  // (The events, subroutines and functions were collected while their blocks were made; what is left is the blocks outside them.)
  const body = code;
  // (The Title screen update loop that draws the title, made first: the blocks of While title screen is showing are made in it.)
  const titleUpdate = this.eventCode('title_update');
  const titleLoop = this.titleLoopLines(titleUpdate);
  // (The project's variables that an enabled block names, by a variable field or by its id in a dropdown, as the bit blocks do.)
  const named = new Set();
  this.enabledBlocks.forEach((block) => block.inputList.forEach((input) => input.fieldRow.forEach((field) => {
    const value = field.getValue && field.getValue();
    if (typeof value === 'string') named.add(value);
  })));
  const userNames = this.workspace.getAllVariables().filter((variable) => named.has(variable.getId()))
      .map((variable) => this.variableName(variable.getId()));
  // (A project with no blocks shows Player 0, Player 1 and the first background, as a new 2600 project does.)
  if (this.emptyProject) {
    this.spritesUsed.add(0).add(1);
    this.bg.used = true;
  }
  // (Made before the dims: its lines ask for the variables they use.)
  const background = this.backgroundProgram();
  const sprites = this.spriteProgram();
  const colors = this.colorEffectsProgram();
  const emptyStart = this.emptyProject ? this.emptyProjectStart() : [];
  const chars = this.characterGraphics();
  const score = this.scoreProgram(chars ? chars.digitBase : 0);
  const text = this.textProgram(chars ? chars.glyphBase : 0);
  const sound = this.soundProgram();
  const speech = this.speechProgram();
  const common = [this.commonGameLogic(), ...(sprites ? sprites.common : []), ...this.soundFrameLines(), ...this.speechFrameLines()].join('\n');
  const title = this.titleProgram();
  this.graphicFiles = {...(chars ? chars.files : {}), ...(sprites ? sprites.files : {}), ...(title ? title.files : {})};
  const subroutines = [...this.subroutines.entries()].map(([name, lines]) => [`@${name}`, lines, 'return'].join('\n'));
  this.drawFrames.forEach((game) => subroutines.push([`@${game ? '_drawframe' : '_drawframetitle'}`, ...this.frameLines(game), 'return'].join('\n')));
  if (background) subroutines.push(background.subroutines);
  subroutines.push(score.subroutines);
  if (text) subroutines.push(text.subroutines);
  if (sound) subroutines.push(sound.subroutines);
  if (speech) subroutines.push(speech.subroutines);
  if (title) subroutines.push(title.subroutines);
  const triggers = this.triggerProgram();
  if (triggers) subroutines.push(triggers);
  if (sprites) subroutines.push(sprites.subroutines.join('\n'));
  if (colors) subroutines.push(colors.subroutines.join('\n'));
  const functions = [...this.functions.values()];
  for (let i = this.preambleSlotsUsed; i > 0; i--) this.devVar(`_pv${i - 1}`);
  const dims = this.variableDims(userNames);
  const tables = [...this.dataTablesUsed.values()].map(({name, values}) =>
    [`data ${name}`, ...chunkValues(values), 'end'].join('\n'));
  if (sprites) sprites.tables.forEach(([name, values]) => tables.push([`data ${name}`, ...chunkValues(values), 'end'].join('\n')));
  if (this.direction8.size) tables.push(['data _joydir8table', JOY_DIR8_TABLE.join(', '), 'end'].join('\n'));
  if (background) tables.push(background.asmTables);
  if (text) tables.push(text.asmTables);
  if (sound) tables.push(sound.asmTables);
  if (speech && speech.asmTables) tables.push(speech.asmTables);
  if (title && title.tables) tables.push(title.tables);
  const options = this.options;
  const keypadSetup = [...this.keypadsUsed].sort().map((port) => `changecontrol ${port} keypad`);
  const program = [
    'rem Generated by VCS Game Maker for the Atari 7800 (7800basic).',
    `set romsize ${options.romSize}`,
    `set zoneheight ${options.zoneHeight}`,
    `set screenheight ${options.screenHeight}`,
    ...(speech ? speech.options : []),
    // (The tiles and the score's digits are characters 2 bytes wide, unless Double-wide tiles is off: before displaymode, which reads it.)
    ...(chars && this.options.charBytes === 2 ? ['set doublewide on'] : []),
    `displaymode ${options.displayMode}`,
    '',
    ...dims,
    ...(background ? background.dims : []),
    '',
    // (The characters first: they start a graphics block, see b7800/background.js.)
    ...(chars ? chars.lines : []),
    ...(sprites ? sprites.graphics : []),
    ...(title ? title.graphics : []),
    '',
    ...keypadSetup,
    `BACKGRND = $${this.emptyProject ? 'C4' : '00'}`,
    // (The palettes: the sprites', the tiles' and the score's.)
    ...(sprites || chars ? palettes7800Of(this.config).flatMap((palette, p) => palette.map((color, c) =>
      `P${p}C${c + 1} = $${color.toString(16).toUpperCase().padStart(2, '0')}`)) : []),
    ...(colors ? colors.setup : []),
    ...(sprites ? sprites.setup : []),
    ...emptyStart,
    ...(chars ? [`characterset ${chars.name}`] : []),
    ...score.setup,
    ...(text ? text.setup : []),
    ...(sound ? sound.setup : []),
    ...(title ? title.setup : []),
    '',
    'rem Event: system_start.',
    this.eventCode('system_start'),
    '',
    '@fullgameloop',
    '@title_start_begin',
    ...this.titleStartLines(),
    this.eventCode('title_start'),
    ...this.titleStartEndLines(),
    '',
    // (Title screen update is a loop when it has blocks; without, the title screen goes straight on to the game, as on the 2600.)
    ...(titleLoop || ['@title_update_begin', ...(titleUpdate ? [...this.frameLines(), titleUpdate, 'goto title_update_begin'] : [])]),
    '',
    '@gameplay_start_begin',
    ...this.titleLeaveLines(),
    this.eventCode('gameplay_start'),
    '',
    'rem Main loop: one frame of the game each time round.',
    '@main',
    ...this.frameLines(true),
    this.eventCode('gameplay_update'),
    body,
    'goto main',
    '',
    '@gameover_start_begin',
    ...this.titleLeaveLines(),
    this.eventCode('gameover_start'),
    '@gameover_update_begin',
    this.eventCode('gameover_update'),
    'goto fullgameloop',
    '',
    'rem The work of every frame, before it is drawn.',
    '@commongamelogic',
    common,
    'return',
    '',
    ...subroutines,
    '',
    ...functions,
    '',
    ...tables,
    '',
  ].join('\n');
  return normalize(this.resolveObjectSlots(program)) + '\n';
};

// The start of a project with no blocks, the 2600's starting game: the green background ($C4, see BACKGRND), the first background
// (its border of the white starting tile, see utils/tiles-7800.js), Player 0 (palette 0, red) and Player 1 (palette 1, blue) where a
// new 2600 project has them: x 75, the bottom of Player 0 on line 150 and of Player 1 on line 50, running animation 0.
B7800.emptyProjectStart = function() {
  const height = ((this.spriteGraphicsMade && this.spriteGraphicsMade.animations[0]) || {height: 0}).height;
  const at = (table, index) => `${this.devVar(table)}[${index}]`;
  return [
    `${at('_sprx', 0)} = 75`, `${at('_spry', 0)} = ${Math.max(0, 150 - height)}`,
    `${at('_sprx', 1)} = 75`, `${at('_spry', 1)} = ${Math.max(0, 50 - height)}`, `${at('_sprp', 1)} = 1`,
    `${this.devVar('_bgnew')} = 1`, 'gosub _bgselect',
  ];
};

// The 8-way direction of a joystick by its pressed directions (up 1, down 2, left 4, right 8): 0 up, 1 up-right ... 7 up-left, 255 none.
const JOY_DIR8_TABLE = [255, 0, 4, 255, 6, 7, 5, 255, 2, 1, 3, 255, 255, 255, 255, 255];

const chunkValues = (values) => {
  const rows = [];
  for (let i = 0; i < values.length; i += 16) rows.push(values.slice(i, i + 16).join(', '));
  return rows.length ? rows : ['0'];
};

installBlocks(Blockly, B7800);
installSprites(Blockly, B7800);
installMotion(Blockly, B7800);
installBackground(Blockly, B7800);
installSolid(Blockly, B7800);
installScore(Blockly, B7800);
installText(Blockly, B7800);
installSound(Blockly, B7800);
installSpeech(Blockly, B7800);
installTriggers(Blockly, B7800);
installSpriteEffects(Blockly, B7800);
installPfDraw(Blockly, B7800);
installTitle(Blockly, B7800);

// Whether a 7800 project has the block (it has code here): the toolbox of a 7800 project shows only these (see filterToolboxFor7800).
export const supports7800 = (type) => typeof B7800.forBlock[type] === 'function';

// The toolbox XML with only the blocks a 7800 project has, and without the categories that are left empty (the Variables category,
// filled by code, stays; its blocks are filtered where it is filled, see BlocklyComponent.vue).
export const filterToolboxFor7800 = (xmlText) => {
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  // (A sprite's color is a palette number on the 7800 (0 to 7), not a color: a Color block in a Player color block becomes the number 0.)
  [...doc.getElementsByTagName('shadow')].filter((shadow) => shadow.getAttribute('type') === 'color_get').forEach((shadow) => {
    const owner = shadow.parentNode && shadow.parentNode.parentNode;
    const field = owner && [...owner.children].find((child) => child.tagName === 'field' && child.getAttribute('name') === 'VAR');
    if (!owner || owner.getAttribute('type') !== 'sprite_player_set' || !field || !/realcolor/.test(field.textContent)) return;
    const number = doc.createElementNS(shadow.namespaceURI, 'shadow');
    number.setAttribute('type', 'math_number');
    const num = doc.createElementNS(shadow.namespaceURI, 'field');
    num.setAttribute('name', 'NUM');
    num.textContent = '0';
    number.appendChild(num);
    shadow.parentNode.replaceChild(number, shadow);
  });
  // (A block goes when it, or a block inside it, is not one of them: a ready-made stack keeps working.)
  const supportedWithin = (block) => supports7800(block.getAttribute('type')) &&
    [...block.getElementsByTagName('block'), ...block.getElementsByTagName('shadow')].every((inner) => supports7800(inner.getAttribute('type')));
  [...doc.getElementsByTagName('block')].filter((block) => block.parentNode.tagName === 'category' && !supportedWithin(block))
      .forEach((block) => block.parentNode.removeChild(block));
  // (Innermost first, so a category whose sub-categories all went goes too.)
  [...doc.getElementsByTagName('category')].reverse().forEach((category) => {
    if (category.getAttribute('custom') || category.getAttribute('kind') === 'search') return;
    if (![...category.children].some((child) => child.tagName === 'block' || child.tagName === 'category')) category.parentNode.removeChild(category);
  });
  return new XMLSerializer().serializeToString(doc);
};

export default B7800;
