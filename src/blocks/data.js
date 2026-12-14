'use strict';

import * as Blockly from 'blockly/core';

import {BIT_OPTIONS} from './bit';
import {useDataTablesStorage} from '../hooks/project';
import {cardOptions} from '../utils/card-refs';
import {BIT_ICON, DATA_ICON} from './icon';
import {PICK_BY, appendIdInput, isIdMode, nameOrIdMixin, pickByField} from './name-or-id';
import {sceneOfTable, sceneValueNotes, sceneHasTriggerExtra} from '../utils/scene';

const DATA_COLOR = 'rgb(121, 85, 72)';

// batari Basic's "data" statement caps a table at 256 elements (it's a
// read-only lookup table baked into ROM, indexed like an array - not a
// mutable variable array).
export const MAX_DATA_TABLE_VALUES = 256;

// How many value fields DataEditor.vue displays per row before wrapping to a
// new one - purely a display preference (see table.columns there), stored
// per table so it survives a reload. Also the fallback for any table saved
// before this feature existed, which won't have its "columns" yet.
export const DEFAULT_DATA_TABLE_COLUMNS = 4;

export const DEFAULT_DATA_TABLES = {
  dataTables: [
    {
      id: 1,
      name: 'Example table',
      values: [0, 1, 2, 3],
      columns: DEFAULT_DATA_TABLE_COLUMNS,
    },
  ],
};

export const processDataTablesStorageDefaults = (dataTablesStorage) => {
  const dataTables = dataTablesStorage.value;
  if (!dataTables || !dataTables.dataTables || !dataTables.dataTables.length) {
    return structuredClone(DEFAULT_DATA_TABLES);
  }
  // A scene made before its cells had notes gets them here, so the Data tab shows what every value is.
  dataTables.dataTables.forEach((table) => {
    if (table.scene && (!table.valueNotes || !table.valueNotes.some(Boolean))) {
      const scene = sceneOfTable(table);
      table.valueNotes = sceneValueNotes(scene.objects, scene.triggers, scene.offsets, sceneHasTriggerExtra(scene.triggers), scene.points);
    }
  });
  return dataTables;
};

// A table can only be read correctly from the same bank it's declared in
// (see the bank-targeting feasibility notes), so a table read from more than
// one bank needs a separate physical copy per bank - each copy needs its
// symbol name, hence the bank number baked in here. Bank 1 keeps the
// original (suffix-less) name some existing generated projects may already
// reference. Shared beyond just dataTableSymbolName below (see its
// callers) - the Text Minikernel's  fixed-name tables (text_offsets/
// text_scroll_max/text_static_offsets/text_has_row2/text_lines_max in
// generators/bbasic/text-scroll.js and text-minikernel.js) need this exact
// same per-bank-copy scheme and previously didn't have it: a project reading
// one of those tables from two different banks (e.g. a "Show text ID"
// scroll block used both from ordinary code AND from inside a relocated
// Function) got two data tables emitted with the SAME name, one per bank -
// a duplicate-label EQU/assembly failure confirmed as a real reported build
// break, root-caused to this same missing suffix.
export const bankSuffixedTableName = (name, bank) => bank === 1 ? name : `${name}_b${bank}`;

// The name the user types is free-form text for display, so it is never used
// directly as the bBasic symbol: the id keeps the generated symbol unique and
// stable even if two tables share a display name or one gets renamed.
export const dataTableSymbolName = (table, bank = 1) => {
  const sanitized = (table.name || '').replace(/[^A-Za-z0-9]/g, '_');
  const base = `_dt_${table.id}_${sanitized}`.replace(/_+$/, '');
  return bankSuffixedTableName(base, bank);
};

// Read the data tables afresh rather than through the module level storage:
// that is a computed over localStorage, which is not reactive, so it caches
// the first value it ever read and would keep serving stale names.
const buildDataTableOptions = () => {
  try {
    const data = processDataTablesStorageDefaults(useDataTablesStorage());
    return data.dataTables.map(({id, name}) => [name || `Unnamed ${id}`, `${id}`]);
  } catch (e) {
    console.error('Failed to list data table options', e);
    return [['Error', '1']];
  }
};

cardOptions('datatable', buildDataTableOptions);

// Looks up one stored data table by id, or null if it can't be found.
export const findDataTableById = (id) => {
  try {
    const data = processDataTablesStorageDefaults(useDataTablesStorage());
    return data.dataTables.find((table) => `${table.id}` === `${id}`) || null;
  } catch (e) {
    console.error('Failed to load data table', e);
    return null;
  }
};

// The table: picked from the Data tab's cards by name, or by its ID number (the ID badge on its card), a plain number or any value worked out
// while the game runs. Which table is read is baked into the code when the ID is a plain number, the same way the name's choice is (see
// resolveTableIdLiteral in generators/bbasic/data.js); any other value is looked up while the game runs. The name dropdown is defined in JS
// rather than a JSON array, because a JSON definition can only take a fixed list of options: passing the function to FieldDropdown lets
// Blockly rebuild the list every time the dropdown opens, so renamed, added and deleted tables show up without reloading the page.
const pickTable = nameOrIdMixin({
  name: (block) => block.appendDummyInput('TABLE_NAME').appendField(new Blockly.FieldDropdown(buildDataTableOptions), 'TABLE'),
  id: (block) => appendIdInput(block, 'TABLE_ID', 1),
});
const appendTablePick = (block, label) => {
  block.appendDummyInput('PICK').appendField(`${DATA_ICON} ${label}`).appendField(pickByField(), PICK_BY);
  block.updatePick_('name');
};

Blockly.Blocks['data_get_element'] = {
  ...pickTable,
  init: function() {
    appendTablePick(this, 'Data table');
    this.appendValueInput('INDEX')
        .setCheck('Number')
        .appendField('at index');
    this.setInputsInline(true);
    this.setOutput(true, 'Number');
    this.setColour(DATA_COLOR);
    this.setTooltip(() => (isIdMode(this) ?
      'Reads a value from a read-only data table chosen by ID (the ID badge on its Data tab card, a plain number).' :
      'Reads a value from a read-only data table.'));
  },
};

// The number of values in a data table. Picked by name (or by a plain number for its ID), the count is known when the project is built, so
// the block compiles to a plain number: no ROM, no variable and no table read.
Blockly.Blocks['data_table_size'] = {
  ...pickTable,
  init: function() {
    appendTablePick(this, 'Size of data table');
    this.setInputsInline(true);
    this.setOutput(true, 'Number');
    this.setColour(DATA_COLOR);
    this.setTooltip(() => (isIdMode(this) ?
      'The number of values in the table with this ID (the ID badge on its Data tab card). A table with 256 values reports 255 when the ID is not a plain number.' :
      'The number of values in a data table. The last index is one less.'));
  },
};

// A plain VALUE block, pluggable directly into a standard "if" (or any
// other Number/Boolean socket) - unlike batari Basic's "{n}" bit-index
// syntax (see generators/bbasic/bit.js), which only works on a plain
// variable and can't be chained onto an array read like "table[index]{n}"
// (confirmed by a real compile: the assembler choked on a mangled
// "LDX #0]{0" line). Its generator instead computes the bit with pure
// arithmetic (see its  comment there) - no "{n}" syntax, no temp
// variable, so it never runs into that limitation at all.
Blockly.Blocks['data_get_bit'] = {
  ...pickTable,
  init: function() {
    appendTablePick(this, 'Data table');
    this.appendDummyInput('BITS')
        .appendField(`${BIT_ICON} bit`)
        .appendField(new Blockly.FieldDropdown(BIT_OPTIONS), 'BIT');
    this.appendValueInput('INDEX')
        .setCheck('Number')
        .appendField('at index');
    this.setInputsInline(true);
    this.setOutput(true, 'Boolean');
    this.setColour(DATA_COLOR);
    this.setTooltip(() => (isIdMode(this) ?
      'Checks one bit (0-7) of a value read from a read-only data table chosen by ID (the ID badge on its Data tab card, a plain number).' :
      'Checks one bit (0-7) of a value read from a read-only data table.'));
  },
};
