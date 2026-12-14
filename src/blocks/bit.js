import * as Blockly from 'blockly/core';

import {BIT_ICON} from './icon';
import {blockVariableOptions} from '../utils/block-variables';
import {projectIs7800} from '../utils/console';

export const BIT_OPTIONS = [...Array(8).keys()].map((n) => [`${n}`, `${n}`]);

// Built-in batari Basic variables worth reading/writing directly - plain
// names, unlike the user's  variables, which are listed by id. Shared
// between the per-bit blocks below (BUILT_IN_VARIABLES) and
// system_variable_get further down (SYSTEM_VARIABLE_OPTIONS, same list,
// already in dropdown-option [label, value] shape) - reading the WHOLE
// byte only makes sense for the built-in names, not the user's
// variables (those already have a plain Blockly "variables_get" block for
// that), so this doesn't reuse variableOptions()'s combined list below.
export const SYSTEM_VARIABLE_OPTIONS = [
  'player0size',
  'player1size',
  'player0frame',
  'player1frame',
  'framecounter',
  // "repeatcounter" (the "Repeat X times" block's  for-loop variable -
  // see REPEAT_COUNTER_VAR_NAME in generators/bbasic/loops.js) deliberately
  // isn't listed here - unlike every name above (all unconditionally
  // dimmed/real hardware registers), it's only ever declared for a project
  // that actually has a "Repeat" block somewhere, so exposing it in this
  // generic "read a built-in variable" picker would let a project with none
  // reference an undeclared symbol and fail to compile.
  'CTRLPF',
  'NUSIZ0',
  'NUSIZ1',
  'SWCHA',
  'SWCHB',
].map((name) => [name, name]);
// The 7800 has the frame counter and the joystick and console switch registers (see generators/b7800/blocks.js).
export const SYSTEM_VARIABLE_OPTIONS_7800 = ['framecounter', 'SWCHA', 'SWCHB'].map((name) => [name, name]);
const builtInVariables = () => (projectIs7800() ? SYSTEM_VARIABLE_OPTIONS_7800 : SYSTEM_VARIABLE_OPTIONS);

// A block in the toolbox flyout belongs to the flyout's  workspace, which
// has no variables.
const workspaceOf = (field) => {
  const block = field.getSourceBlock();
  if (!block || !block.workspace) return null;
  const workspace = block.workspace;
  return workspace.isFlyout ? workspace.targetWorkspace : workspace;
};

/**
 * Lists the variables offered by the bit blocks' dropdown. Blockly calls this
 * with `this` bound to the field, and re-evaluates it every time the dropdown
 * opens, so variables the user creates later show up without the block needing
 * to be rebuilt.
 * @return {!Array<!Array<string>>} Pairs of label and value.
 */
function variableOptions() {
  // eslint-disable-next-line no-invalid-this
  const workspace = workspaceOf(this);
  const userVariables = workspace ?
    workspace.getAllVariables().map((variable) => [variable.name, variable.getId()]) :
    [];
  return [...userVariables, ...builtInVariables()];
}

const buildVariableField = () => new Blockly.FieldDropdown(variableOptions);

// Resolves the selection to one of the user's variables, or null when a
// built-in batari Basic name is selected.
const selectedVariable = (block) => {
  const value = block.getFieldValue('VAR');
  return block.workspace && block.workspace.getVariableById ?
    block.workspace.getVariableById(value) : null;
};

// The VAR field stores the variable's ID (see variableOptions), so a rename
// elsewhere doesn't break the reference - but FieldDropdown only re-runs its
// options generator (and so only re-reads the variable's current name) when
// its cache is invalidated, which a plain rename never does by itself: the
// field keeps showing whatever label was cached from the last time its
// dropdown opened, stale until the user happens to click it again.
// getOptions() (no cache arg) has to run BEFORE setValue(), same gotcha
// documented in subroutine.js's  setSubroutineDropdownValue - setValue's
// validation reads the cache, so a rename without a preceding fresh
// getOptions() call would just re-validate against the same stale label.
/**
 * @param {!Blockly.Field} field
 * @param {string} value
 */
function refreshVariableDropdownValue(field, value) {
  field.getOptions();
  field.setValue(value);
}

/**
 * @param {?Blockly.Workspace} workspace
 */
function ensureBitVariableRenameListener(workspace) {
  if (!workspace || workspace.isFlyout || workspace.bitVariableRenameListener_) return;
  workspace.bitVariableRenameListener_ = true;
  workspace.addChangeListener((event) => {
    if (event.type !== Blockly.Events.VAR_RENAME) return;
    ['bit_get', 'bit_set', 'nibble_get', 'nibble_set', 'bitpair_get', 'bitpair_set'].flatMap((type) => workspace.getBlocksByType(type, false))
        .forEach((block) => {
          const field = block.getField('VAR');
          if (field && field.getValue() === event.varId) {
            refreshVariableDropdownValue(field, event.varId);
          }
        });
  });
}

Blockly.Blocks['bit_get'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BIT_ICON} bit`)
        .appendField(new Blockly.FieldDropdown(BIT_OPTIONS), 'BIT')
        .appendField('of')
        .appendField(buildVariableField(), 'VAR');
    this.setOutput(true, 'Boolean');
    // A theme style, not a raw colour - matches the stock variables_get/set/change
    // blocks'  colour resolution exactly (see variables.js in Blockly core),
    // instead of going through setColour's separate, compounding desaturation path.
    this.setStyle('variable_blocks');
    this.setTooltip('Checks if a bit of a variable is set (1) or clear (0).');
    if (this.workspace) ensureBitVariableRenameListener(this.workspace);
  },
  // The dropdown is not a variable field, so without this Blockly treats the
  // variable as unused: it would be dropped when the workspace is serialised,
  // never get declared, and not be tracked on rename or delete.
  getVarModels: function() {
    const variable = selectedVariable(this);
    return variable ? [variable] : [];
  },
};

Blockly.Blocks['bit_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck(['Boolean', 'Number'])
        .appendField(`${BIT_ICON} set bit`)
        .appendField(new Blockly.FieldDropdown(BIT_OPTIONS), 'BIT')
        .appendField('of')
        .appendField(buildVariableField(), 'VAR')
        .appendField('to');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setStyle('variable_blocks');
    this.setTooltip('Sets a bit of a variable. Accepts true/false or 1/0.');
    if (this.workspace) ensureBitVariableRenameListener(this.workspace);
  },
  // See bit_get.
  getVarModels: function() {
    const variable = selectedVariable(this);
    return variable ? [variable] : [];
  },
};

const NIBBLE_OPTIONS = [['first 4 bits', 'FIRST'], ['last 4 bits', 'LAST']];

// The first 4 bits (bits 0 to 3) or the last 4 bits (bits 4 to 7) of a variable as a number from 0 to 15.
Blockly.Blocks['nibble_get'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BIT_ICON}`)
        .appendField(new Blockly.FieldDropdown(NIBBLE_OPTIONS), 'HALF')
        .appendField('of')
        .appendField(buildVariableField(), 'VAR');
    this.setOutput(true, 'Number');
    this.setStyle('variable_blocks');
    this.setTooltip('Reads half of a variable as 0 to 15: bits 0 to 3 or bits 4 to 7.');
    if (this.workspace) ensureBitVariableRenameListener(this.workspace);
  },
  // See bit_get.
  getVarModels: function() {
    const variable = selectedVariable(this);
    return variable ? [variable] : [];
  },
};

// The number some bits of a variable are set to, from what is typed: as many 0s and 1s as the bits are the bits (0101 is 5 for 4 bits, 10 is 2
// for 2), any other number is held to what the bits can hold. null for what is not a number.
export const bitFieldNumber = (text, bits) => {
  const most = (1 << bits) - 1;
  const trimmed = String(text).trim();
  if (new RegExp(`^[01]{${bits}}$`).test(trimmed)) return parseInt(trimmed, 2);
  // (The ways a number block takes too: %1010 or 0b1010, $1F or 0x1F.)
  if (/^(%|0[bB])[01]+$/.test(trimmed)) return Math.min(most, parseInt(trimmed.replace(/^(%|0[bB])/, ''), 2));
  if (/^(\$|0[xX])[0-9a-fA-F]+$/.test(trimmed)) return Math.min(most, parseInt(trimmed.replace(/^(\$|0[xX])/, ''), 16));
  const value = Number(trimmed);
  if (trimmed === '' || Number.isNaN(value)) return null;
  return Math.max(0, Math.min(most, Math.floor(value)));
};
// The number a half of a variable is set to (0 to 15).
export const nibbleNumber = (text) => bitFieldNumber(text, 4);
// The number two bits of a variable are set to (0 to 3).
export const bitPairNumber = (text) => bitFieldNumber(text, 2);

// The number typed in a block's VALUE input, as it is kept (see bitFieldNumber): the bits typed as 0s and 1s turned into their number, a
// number above what the bits hold put back to that, below 0 to 0.
const keepTypedBitField = (block, bits) => {
  const target = block.getInputTargetBlock('VALUE');
  if (!target || target.type !== 'math_number' || block.isInFlyout) return;
  const text = String(target.getFieldValue('NUM'));
  const held = bitFieldNumber(text, bits);
  if (held !== null && text !== String(held)) target.setFieldValue(String(held), 'NUM');
};

Blockly.Blocks['nibble_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${BIT_ICON} set`)
        .appendField(new Blockly.FieldDropdown(NIBBLE_OPTIONS), 'HALF')
        .appendField('of')
        .appendField(buildVariableField(), 'VAR')
        .appendField('to');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setStyle('variable_blocks');
    this.setTooltip('Sets half of a variable to a number from 0 to 15 (bits 0 to 3 or 4 to 7) and leaves the other half. Four 0s and 1s (like 0101) are read as the bits. A number above 15 is set to 15.');
    if (this.workspace) ensureBitVariableRenameListener(this.workspace);
  },
  // The number typed in the block, as it is kept: four 0s and 1s (0101) are the bits, turned into their number (5); above 15 is put back to
  // 15, below 0 to 0.
  onchange: function() {
    keepTypedBitField(this, 4);
  },
  // See bit_get.
  getVarModels: function() {
    const variable = selectedVariable(this);
    return variable ? [variable] : [];
  },
};

// Two bits of a variable side by side (0 and 1, 2 and 3, 4 and 5, or 6 and 7) as a number from 0 to 3. The value is the lower bit.
export const BIT_PAIR_OPTIONS = [['bits 0-1', '0'], ['bits 2-3', '2'], ['bits 4-5', '4'], ['bits 6-7', '6']];

Blockly.Blocks['bitpair_get'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BIT_ICON}`)
        .appendField(new Blockly.FieldDropdown(BIT_PAIR_OPTIONS), 'PAIR')
        .appendField('of')
        .appendField(buildVariableField(), 'VAR');
    this.setOutput(true, 'Number');
    this.setStyle('variable_blocks');
    this.setTooltip('Reads two bits of a variable as 0 to 3: bits 0 and 1, 2 and 3, 4 and 5, or 6 and 7.');
    if (this.workspace) ensureBitVariableRenameListener(this.workspace);
  },
  // See bit_get.
  getVarModels: function() {
    const variable = selectedVariable(this);
    return variable ? [variable] : [];
  },
};

Blockly.Blocks['bitpair_set'] = {
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${BIT_ICON} set`)
        .appendField(new Blockly.FieldDropdown(BIT_PAIR_OPTIONS), 'PAIR')
        .appendField('of')
        .appendField(buildVariableField(), 'VAR')
        .appendField('to');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setStyle('variable_blocks');
    this.setTooltip('Sets two bits of a variable to a number from 0 to 3 (bits 0 and 1, 2 and 3, 4 and 5, or 6 and 7) and leaves the other bits. ' +
      'Two 0s and 1s (like 10) are read as the bits. A number above 3 is set to 3.');
    if (this.workspace) ensureBitVariableRenameListener(this.workspace);
  },
  // The number typed in the block, as it is kept: two 0s and 1s (10) are the bits, turned into their number (2); above 3 is put back to 3.
  onchange: function() {
    keepTypedBitField(this, 2);
  },
  // See bit_get.
  getVarModels: function() {
    const variable = selectedVariable(this);
    return variable ? [variable] : [];
  },
};

// Add to or subtract from a variable, and run the blocks inside when it wraps around: past 255 (the 6502's carry) or below 0 (its borrow).
// The number is held to 0 to 255 as it is typed (eight 0s and 1s are the bits), as a byte can only change by that much.
// The overflow blocks are the same with the variable read as -128 to 127 (the 6502's overflow flag), the number held to 0 to 127.
const carryBlock = (word, joiner, wraps, tooltip, bits = 8) => ({
  init: function() {
    this.appendValueInput('VALUE')
        .setCheck('Number')
        .appendField(`${BIT_ICON} ${word}`);
    this.appendDummyInput()
        .appendField(joiner)
        .appendField(new Blockly.FieldVariable(null), 'VAR');
    this.appendStatementInput('DO')
        .appendField(wraps);
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setStyle('variable_blocks');
    this.setTooltip(tooltip);
  },
  onchange: function() {
    keepTypedBitField(this, bits);
  },
});

Blockly.Blocks['carry_add'] = carryBlock('add', 'to', 'if it wraps past 255',
    'Adds a number (0 to 255) to a variable. When the sum goes past 255 the variable wraps around (250 + 10 is 4) and the blocks inside run: ' +
    'the 6502\'s carry flag. For counters, timers and coins that count on in another variable.');
Blockly.Blocks['carry_subtract'] = carryBlock('subtract', 'from', 'if it wraps below 0',
    'Subtracts a number (0 to 255) from a variable. When it goes below 0 the variable wraps around (3 - 5 is 254) and the blocks inside run: ' +
    'the 6502\'s borrow (its carry flag clear). For counters and timers that borrow from another variable.');
Blockly.Blocks['overflow_add'] = carryBlock('add', 'to', 'if it goes past 127',
    'Adds a number (0 to 127) to a variable read as -128 to 127 (128 to 255 are -128 to -1). When the sum goes past 127 it comes out ' +
    'negative (120 + 10 is -126) and the blocks inside run: the 6502\'s overflow flag. For speeds and offsets that go either way. ' +
    'A worked out number is read as -128 to 127 too: adding a negative one runs the blocks when it goes below -128.', 7);
Blockly.Blocks['overflow_subtract'] = carryBlock('subtract', 'from', 'if it goes below -128',
    'Subtracts a number (0 to 127) from a variable read as -128 to 127 (128 to 255 are -128 to -1). When it goes below -128 it comes out ' +
    'positive (-120 - 10 is 126) and the blocks inside run: the 6502\'s overflow flag. For speeds and offsets that go either way. ' +
    'A worked out number is read as -128 to 127 too: subtracting a negative one runs the blocks when it goes past 127.', 7);

// Whether a variable read as -128 to 127 is below 0: 128 to 255 (bit 7, the 6502's negative flag).
Blockly.Blocks['variable_negative'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(BIT_ICON)
        .appendField(new Blockly.FieldVariable(null), 'VAR')
        .appendField('is negative');
    this.setOutput(true, 'Boolean');
    this.setStyle('variable_blocks');
    this.setTooltip('True when a variable read as -128 to 127 is below 0 (128 to 255 are -128 to -1): its bit 7, the 6502\'s negative flag. ' +
      'For speeds and offsets that go either way, with the overflow add and subtract blocks.');
  },
};

// A decimal counter: a variable that counts 00 to 99 in two digits, as the score does (42 is kept as the digits 4 and 2), so it can be shown in two
// score digits as it is. The numbers are fields of 0 to 99 (worked out at build time), as turning a worked out number into digits while the game
// runs is a divide by 10.
const decimalNumberField = (value) => new Blockly.FieldNumber(value, 0, 99, 1);

const decimalStepBlock = (word, joiner, wraps, tooltip) => ({
  init: function() {
    this.appendDummyInput()
        .appendField(`${BIT_ICON} ${word}`)
        .appendField(decimalNumberField(1), 'NUM')
        .appendField(`${joiner} decimal counter`)
        .appendField(new Blockly.FieldVariable(null), 'VAR');
    this.appendStatementInput('DO')
        .appendField(wraps);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setStyle('variable_blocks');
    this.setTooltip(tooltip);
  },
});

Blockly.Blocks['decimal_add'] = decimalStepBlock('add', 'to', 'if it goes past 99',
    'Adds 0 to 99 to a decimal counter (a variable that counts 00 to 99 in two digits, like the score). Past 99 it wraps around (95 + 10 is 05) ' +
    'and the blocks inside run: the 6502\'s carry in decimal mode. Set the counter with "set decimal counter" first.');
Blockly.Blocks['decimal_subtract'] = decimalStepBlock('subtract', 'from', 'if it goes below 00',
    'Subtracts 0 to 99 from a decimal counter. Below 00 it wraps around (03 - 5 is 98) and the blocks inside run: the 6502\'s borrow in decimal mode.');

Blockly.Blocks['decimal_set'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BIT_ICON} set decimal counter`)
        .appendField(new Blockly.FieldVariable(null), 'VAR')
        .appendField('to')
        .appendField(decimalNumberField(0), 'NUM');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setStyle('variable_blocks');
    this.setTooltip('Sets a decimal counter (a variable that counts 00 to 99 in two digits, like the score) to 0 to 99. ' +
      'Change it with the decimal add and subtract blocks, show it with "Score digits show decimal counter".');
  },
};

Blockly.Blocks['decimal_get'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BIT_ICON} decimal counter`)
        .appendField(new Blockly.FieldVariable(null), 'VAR')
        .appendField('as a number');
    this.setOutput(true, 'Number');
    this.setStyle('variable_blocks');
    this.setTooltip('A decimal counter\'s value as an ordinary number, 0 to 99 (the counter 42 is the number 42), to compare or do math with.');
  },
};

// Reads any of the built-in batari Basic variables (see
// SYSTEM_VARIABLE_OPTIONS above) as a whole byte, not one bit at a time
// like bit_get.
// The names of the variables that the blocks of the project make (see utils/block-variables.js) come after the built-in ones. A project that is
// being loaded makes the blocks one after the other, so the block that makes a variable may not be there yet when the block that reads it
// is: any name is taken, and shown as it is.
/** The dropdown of the block that reads a built-in variable. */
class FieldBuiltInVariable extends Blockly.FieldDropdown {
  /** Lists the built-in names and the variables the blocks of the project make. */
  constructor() {
    super(function() {
      // eslint-disable-next-line no-invalid-this
      const workspace = workspaceOf(this);
      return [...builtInVariables(), ...(workspace ? blockVariableOptions(workspace) : [])];
    });
  }
  /**
   * @param {*} newValue
   * @return {?string} The name, or null when it is not one.
   */
  doClassValidator_(newValue) {
    return typeof newValue === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(newValue) ? newValue : null;
  }
  /**
   * @param {boolean=} useCache
   * @return {!Array<!Array<string>>} Pairs of label and value, with the current value in them.
   */
  getOptions(useCache) {
    const options = super.getOptions(useCache);
    const value = this.getValue();
    return value && !options.some((option) => option[1] === value) ? [...options, [value, value]] : options;
  }
}

Blockly.Blocks['system_variable_get'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${BIT_ICON} `)
        .appendField(new FieldBuiltInVariable(), 'VAR');
    this.setOutput(true, 'Number');
    this.setStyle('variable_blocks');
    this.setTooltip('Reads a built-in batari Basic variable, e.g. "framecounter" (frames since power-on). Variables kept by other blocks of the project (Platform state and speed, a Seek target, ...) are listed while that block is in the project.');
  },
};
