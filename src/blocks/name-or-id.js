'use strict';

import * as Blockly from 'blockly/core';

// The blocks that pick a card (a data table, a song, a scene, a message...) by its name or by its ID number have a "name / ID" dropdown
// (field PICK_BY) after their label. "name": the card's dropdown; "ID": a number input instead (a number, a variable or a calculation), or a
// number field where the ID has to be known when the project is built. The choice is saved in the block's mutation (pick="id") as well as in
// the field, so a saved block gets its inputs back before they are filled in. Older projects had a separate "by ID" block for each of these:
// hooks/migrate-name-id-blocks.js turns them into these blocks.
export const PICK_BY = 'PICK_BY';
const PICK_OPTIONS = [['name', 'name'], ['ID', 'id']];

// Whether a block picks its card by ID number (false for a block without the dropdown).
export const isIdMode = (block) => !!block && block.getFieldValue(PICK_BY) === 'id';

// The dropdown: changing it changes the inputs that follow it.
export const pickByField = () => new Blockly.FieldDropdown(PICK_OPTIONS, function(value) {
  // eslint-disable-next-line no-invalid-this
  const block = this.getSourceBlock();
  if (block && block.updatePick_) block.updatePick_(value);
  return value;
});

// A number input with a number in it (the ID inputs).
export const appendIdInput = (block, name, value, label = null) => {
  const input = block.appendValueInput(name).setCheck('Number');
  if (label) input.appendField(label);
  input.connection.setShadowState({type: 'math_number', fields: {NUM: value}});
  return input;
};

// What a block definition adds for the dropdown. name(block) and id(block) append the inputs of that choice (each with a name), which go
// right after the input that holds the dropdown. nameOnlyFields: fields of the other inputs that only show for "name". The block's init
// calls this.updatePick_('name') once the dropdown is in.
export const nameOrIdMixin = ({name, id, nameOnlyFields = []}) => ({
  mutationToDom: function() {
    const container = Blockly.utils.xml.createElement('mutation');
    container.setAttribute('pick', isIdMode(this) ? 'id' : 'name');
    return container;
  },
  domToMutation: function(xml) {
    // Through the field, whose check changes the inputs: the field and the inputs always agree.
    this.getField(PICK_BY).setValue(xml.getAttribute('pick') === 'id' ? 'id' : 'name');
  },
  updatePick_: function(mode) {
    nameOnlyFields.forEach((fieldName) => {
      const field = this.getField(fieldName);
      if (field) field.setVisible(mode === 'name');
    });
    if (this.pickMode_ === mode) return;
    // A block plugged into an input that goes is left beside the block (a number in it goes with the input).
    (this.pickInputs_ || []).forEach((inputName) => this.removeInput(inputName));
    const count = this.inputList.length;
    (mode === 'id' ? id : name)(this);
    const added = this.inputList.slice(count);
    let place = this.inputList.indexOf(this.getField(PICK_BY).getParentInput()) + 1;
    added.forEach((input) => {
      const index = this.inputList.indexOf(input);
      if (index !== place) this.moveNumberedInputBefore(index, place);
      place++;
    });
    this.pickInputs_ = added.map((input) => input.name);
    this.pickMode_ = mode;
    if (this.rendered) this.render();
  },
});
