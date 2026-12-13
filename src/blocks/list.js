'use strict';

import * as Blockly from 'blockly/core';

// Lists: a row of numbers with a fixed length, an item picked by an index that can be a variable (see generators/bbasic/list.js). A "List" block
// on the canvas names a list and says how many items it has; the item blocks pick the list from a dropdown of those names, as the Call block picks
// a subroutine (see blocks/subroutine.js, whose notes on the dropdown's cache apply here word for word).
export const LIST_STORAGE_NOTE = 'On DPC+ (127 playfield rows or fewer, no scrolling background) and PXE the items are in Display RAM; on the ' +
  'standard kernel, and on DPC+ otherwise, they take variable letters next to each other (a list of 8 takes 8 letters). The index is not checked: ' +
  'an index past the end reads or changes the byte after the list.';

Blockly.Blocks['list_define'] = {
  init: function() {
    this.appendDummyInput()
        .appendField('List')
        .appendField(new Blockly.FieldTextInput('list1'), 'NAME')
        .appendField('with')
        .appendField(new Blockly.FieldNumber(8, 1, 128, 1), 'COUNT')
        .appendField('items');
    this.setStyle('variable_blocks');
    this.setTooltip('Makes a list of numbers (0 to 255), all 0 at the start; its items are numbered from 0. ' + LIST_STORAGE_NOTE);
  },
};

// The workspace whose List blocks a dropdown offers: the canvas, also for a block still in the toolbox (the toolbox flyout is a separate workspace).
const listWorkspace = (block) => {
  const workspace = block && block.workspace;
  return workspace && workspace.isFlyout && workspace.targetWorkspace ? workspace.targetWorkspace : workspace;
};

export const definedListNames = (workspace) => {
  if (!workspace) return [];
  return [...new Set(workspace.getBlocksByType('list_define', false).map((block) => block.getFieldValue('NAME')).filter(Boolean))];
};

/**
 * The names of the List blocks, for the dropdown (Blockly calls this with `this` bound to the field).
 * @return {!Array<!Array<string>>} Pairs of label and value.
 */
function buildListOptions() {
  // eslint-disable-next-line no-invalid-this
  const block = this.getSourceBlock && this.getSourceBlock();
  const names = definedListNames(listWorkspace(block));
  if (!names.length) return [['No lists defined', '']];
  return names.map((name) => [name, name]);
}

const LIST_USER_TYPES = ['list_set', 'list_change', 'list_get', 'list_length'];

const setListDropdownValue = (field, value) => {
  field.getOptions();
  field.setValue(value);
  field.forceRerender();
};

const fixListNames = (workspace) => {
  const names = definedListNames(workspace);
  if (!names.length) return;
  LIST_USER_TYPES.forEach((type) => workspace.getBlocksByType(type, false).forEach((block) => {
    const field = block.getField('LIST');
    if (!field) return;
    const current = block.getFieldValue('LIST');
    setListDropdownValue(field, names.includes(current) ? current : names[0]);
  }));
};

// A List block renamed takes the item blocks that named it along.
const cascadeListRename = (workspace, event) => {
  if (event.type !== Blockly.Events.BLOCK_CHANGE || event.element !== 'field' || event.name !== 'NAME') return;
  if (!event.oldValue || !event.newValue || event.oldValue === event.newValue) return;
  const changed = workspace.getBlockById(event.blockId);
  if (!changed || changed.type !== 'list_define') return;
  LIST_USER_TYPES.forEach((type) => workspace.getBlocksByType(type, false).forEach((block) => {
    if (block.getFieldValue('LIST') !== event.oldValue) return;
    const field = block.getField('LIST');
    if (field) setListDropdownValue(field, event.newValue);
  }));
};

const ensureListListener = (workspace) => {
  if (!workspace || workspace.isFlyout || workspace.listNameListener_) return;
  workspace.listNameListener_ = true;
  workspace.addChangeListener((event) => {
    if (event.isUiEvent) return;
    cascadeListRename(workspace, event);
    fixListNames(workspace);
  });
  setTimeout(() => fixListNames(workspace), 0);
};

const acceptAnyDropdownValue = (newValue) => (newValue === undefined ? null : String(newValue));

const listField = (block) => {
  const field = new Blockly.FieldDropdown(buildListOptions);
  field.doClassValidation_ = acceptAnyDropdownValue;
  if (block.workspace) ensureListListener(block.workspace);
  return field;
};

const ITEM_TOOLTIP = 'Items are numbered from 0. ' + LIST_STORAGE_NOTE;

Blockly.Blocks['list_set'] = {
  init: function() {
    this.appendDummyInput()
        .appendField('set')
        .appendField(listField(this), 'LIST')
        .appendField('item');
    this.appendValueInput('INDEX').setCheck('Number');
    this.appendValueInput('VALUE').setCheck('Number').appendField('to');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setStyle('variable_blocks');
    this.setTooltip('Sets an item of a list. ' + ITEM_TOOLTIP);
  },
};

Blockly.Blocks['list_change'] = {
  init: function() {
    this.appendDummyInput()
        .appendField('change')
        .appendField(listField(this), 'LIST')
        .appendField('item');
    this.appendValueInput('INDEX').setCheck('Number');
    this.appendValueInput('VALUE').setCheck('Number').appendField('by');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setStyle('variable_blocks');
    this.setTooltip('Adds a number to an item of a list (it wraps past 255). ' + ITEM_TOOLTIP);
  },
};

Blockly.Blocks['list_get'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(listField(this), 'LIST')
        .appendField('item');
    this.appendValueInput('INDEX').setCheck('Number');
    this.setInputsInline(true);
    this.setOutput(true, 'Number');
    this.setStyle('variable_blocks');
    this.setTooltip('An item of a list. ' + ITEM_TOOLTIP);
  },
};

Blockly.Blocks['list_length'] = {
  init: function() {
    this.appendDummyInput()
        .appendField('length of')
        .appendField(listField(this), 'LIST');
    this.setOutput(true, 'Number');
    this.setStyle('variable_blocks');
    this.setTooltip('How many items a list has (the number on its List block).');
  },
};
