'use strict';

import * as Blockly from 'blockly/core';

import {useDataTablesStorage, useConfigurationStorage} from '../hooks/project';
import {playerCount} from '../utils/pxe';
import {processDataTablesStorageDefaults} from './data';
import {availableSceneObjects, decodeScene, isSceneTable, sceneObjectLabel, sceneOfTable} from '../utils/scene';
import {SCENE_ICON} from './icon';
import {PICK_BY, appendIdInput, isIdMode, nameOrIdMixin, pickByField} from './name-or-id';

const SCENE_COLOR = 'rgb(0, 137, 123)';

// The scenes are the Data cards that the Scene tab makes; read afresh each time the dropdown opens so new, renamed and deleted ones show.
export const buildSceneOptions = () => {
  try {
    const data = processDataTablesStorageDefaults(useDataTablesStorage());
    const scenes = data.dataTables.filter(isSceneTable);
    if (!scenes.length) return [['(no scenes yet)', '0']];
    return scenes.map(({id, name}) => [name || `Unnamed ${id}`, `${id}`]);
  } catch (e) {
    console.error('Failed to list scene options', e);
    return [['Error', '0']];
  }
};

// The generator never sees this block: it is replaced by the blocks of the scene when the project is built (utils/scene.js). Picked by name,
// or by its ID (the ID on its card on the Data tab; a number or any value).
Blockly.Blocks['scene_set'] = {
  ...nameOrIdMixin({
    name: (block) => block.appendDummyInput('SCENE_NAME').appendField(new Blockly.FieldDropdown(buildSceneOptions), 'SCENE'),
    id: (block) => appendIdInput(block, 'ID', 1),
  }),
  init: function() {
    this.appendDummyInput('PICK')
        .appendField(`${SCENE_ICON} Set scene`)
        .appendField(pickByField(), PICK_BY);
    this.updatePick_('name');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(SCENE_COLOR);
    this.setTooltip(() => (isIdMode(this) ? 'Sets up a scene by its ID, the ID on its card on the Data tab.' :
      'Sets up the background and sprites of a scene made on the Scene tab.'));
  },
};

// The triggers of the scenes (see utils/scene.js and generators/bbasic/triggers.js). The first three are put in the project when it is built, and
// are never shown; the others are the ones a project uses. A trigger belongs to a scene, but the blocks work for the scene that is showing.
Blockly.Blocks['scene_mark'] = {
  init: function() {
    this.appendDummyInput().appendField('scene shown').appendField(new Blockly.FieldNumber(0, 0, 255, 1), 'SCENE');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(SCENE_COLOR);
  },
};

// The blocks inside run only while the scene with this ID is the one showing (the offset areas of the scenes use it).
Blockly.Blocks['scene_active_if'] = {
  init: function() {
    this.appendDummyInput().appendField('while scene').appendField(new Blockly.FieldNumber(0, 0, 255, 1), 'SCENE').appendField('is showing');
    this.appendStatementInput('DO');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(SCENE_COLOR);
  },
};

Blockly.Blocks['trigger_clear'] = {
  init: function() {
    this.appendDummyInput().appendField('triggers: new frame');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(SCENE_COLOR);
  },
};

Blockly.Blocks['trigger_check'] = {
  init: function() {
    this.appendDummyInput()
        .appendField('trigger')
        .appendField(new Blockly.FieldTextInput(''), 'KEY')
        .appendField(new Blockly.FieldTextInput(''), 'NAME')
        .appendField(new Blockly.FieldNumber(0, 0, 255, 1), 'SCENE')
        .appendField(new Blockly.FieldTextInput('player0'), 'SPRITES')
        .appendField(new Blockly.FieldNumber(0, 0, 255, 1), 'LEFT')
        .appendField(new Blockly.FieldNumber(0, 0, 255, 1), 'TOP')
        .appendField(new Blockly.FieldNumber(1, 1, 255, 1), 'WIDTH')
        .appendField(new Blockly.FieldNumber(1, 1, 255, 1), 'HEIGHT');
    // What the trigger calls when it fires (the Subroutine or the Function its card names).
    this.appendStatementInput('DO');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(SCENE_COLOR);
  },
};

// The dropdowns list the names that the triggers of the scenes have (a name that several scenes use is listed once), and "any trigger".
// Which sprite set the trigger off: any of them (as the block always was), or, inside a Sprite pool block, the pool sprite the pool is working on (see
// blocks/sprite-pool.js: the pool choices only show inside a pool, and "any pool sprite" is for the value block).
// (A project can name the sprite itself as well: that is what the pool choices become when the project is built.)
const TRIGGER_BY_OPTIONS = function() {
  const count = playerCount(((useConfigurationStorage() || {}).value || {}));
  return [['by any sprite', 'any'], ...Array.from({length: count}, (_, i) => ['by Player ' + i, 'player' + i]),
    ...(count > 2 ? [['by pool sprite', 'playerpool'], ['by any pool sprite', 'playerpoolany']] : [])];
};

export const buildTriggerOptions = () => {
  try {
    const data = processDataTablesStorageDefaults(useDataTablesStorage());
    const names = [];
    data.dataTables.filter(isSceneTable).forEach((table) => {
      decodeScene(table.values, table.triggerNames).triggers.forEach((trigger) => {
        if (!names.includes(trigger.name)) names.push(trigger.name);
      });
    });
    return [['any trigger', '*'], ...names.map((name) => [name, name])];
  } catch (e) {
    console.error('Failed to list trigger options', e);
    return [['any trigger', '*']];
  }
};

// "On trigger": the blocks inside run when a trigger of the scene that is showing acts (once, for the one frame): the project's actions for it.
// Picked by name (and which sprite set it off), or by number: the place of the trigger in the list on the card of the scene, starting at 1,
// and the ID of the scene (0 for the scene that is showing); both can be any value. (The number's input is TRIGGER_NUM: the name is the
// TRIGGER field.)
Blockly.Blocks['trigger_on'] = {
  ...nameOrIdMixin({
    name: (block) => block.appendDummyInput('TRIGGER_NAME')
        .appendField(new Blockly.FieldDropdown(buildTriggerOptions), 'TRIGGER')
        .appendField(new Blockly.FieldDropdown(TRIGGER_BY_OPTIONS), 'BY'),
    id: (block) => {
      appendIdInput(block, 'TRIGGER_NUM', 1);
      appendIdInput(block, 'SCENE', 0, 'of scene ID');
    },
  }),
  init: function() {
    this.appendDummyInput('PICK')
        .appendField(`${SCENE_ICON} On trigger`)
        .appendField(pickByField(), PICK_BY);
    this.updatePick_('name');
    this.appendStatementInput('DO');
    this.setInputsInline(true);
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(SCENE_COLOR);
    this.setTooltip(() => (isIdMode(this) ?
      'Like "On trigger" by name, picking the trigger by its number (its place in the scene card\'s list, from 1) and the scene ID (the ID on the card; 0 is the showing scene). Both can be variables or calculations.' :
      'Runs the blocks inside once when a sprite touches a trigger (a rectangle on the Scene tab) of the showing scene, and not again until the sprite has left it. Triggers are picked by name, so scenes can reuse names; "any trigger" runs for each. Set which sprites trigger it on the Scene tab.'));
  },
};

// The names the reference points of the scenes have (a name that several scenes use is listed once).
export const buildScenePointOptions = () => {
  try {
    const data = processDataTablesStorageDefaults(useDataTablesStorage());
    const names = [];
    data.dataTables.filter(isSceneTable).forEach((table) => sceneOfTable(table).points.forEach((point) => {
      if (!names.includes(point.name)) names.push(point.name);
    }));
    return names.length ? names.map((name) => [name, name]) : [['(no points yet)', '']];
  } catch (e) {
    console.error('Failed to list scene point options', e);
    return [['(no points yet)', '']];
  }
};
// The sprites the project has (the ones a scene can hold), by their scene object numbers.
const scenePointSpriteOptions = () => {
  try {
    return availableSceneObjects(((useConfigurationStorage() || {}).value || {})).map((object) => [sceneObjectLabel(object), `${object}`]);
  } catch (e) {
    console.error('Failed to list scene point sprites', e);
    return [['Player 0', '0']];
  }
};

// The reference points of the scenes (see utils/scene.js): a place on the picture with a name, read in the scene that is showing. The generator
// never sees these two either: they become numbers and the sprites' X and Y blocks when the project is built.
Blockly.Blocks['scene_point_get'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${SCENE_ICON} Scene point`)
        .appendField(new Blockly.FieldDropdown(buildScenePointOptions), 'NAME')
        .appendField(new Blockly.FieldDropdown([['X', 'x'], ['Y', 'y']]), 'AXIS');
    this.setOutput(true, 'Number');
    this.setColour(SCENE_COLOR);
    this.setTooltip('The X or Y of a reference point (a place set on the Scene tab) of the showing scene, in the numbers the X and Y blocks take. Points are picked by name, so scenes can reuse names: each scene can have the point in a different place. 0 when no scene has the point.');
  },
};

Blockly.Blocks['scene_point_move'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${SCENE_ICON} Move`)
        .appendField(new Blockly.FieldDropdown(scenePointSpriteOptions), 'SPRITE')
        .appendField('to scene point')
        .appendField(new Blockly.FieldDropdown(buildScenePointOptions), 'NAME');
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setColour(SCENE_COLOR);
    this.setTooltip('Puts a sprite at a reference point (a place set on the Scene tab) of the showing scene: its X and Y are set to the point\'s. Points are picked by name, so each scene can have the point in a different place.');
  },
};

Blockly.Blocks['trigger_fired'] = {
  init: function() {
    this.appendDummyInput()
        .appendField(`${SCENE_ICON} Trigger`)
        .appendField(new Blockly.FieldDropdown(buildTriggerOptions), 'TRIGGER')
        .appendField(new Blockly.FieldDropdown(TRIGGER_BY_OPTIONS), 'BY')
        .appendField('fired');
    this.setOutput(true, 'Boolean');
    this.setColour(SCENE_COLOR);
    this.setTooltip('True for one frame when a sprite touches a trigger (a rectangle on the Scene tab) of the showing scene: the frame it comes in, and not again until it has left. The trigger is picked by name; "any trigger" is true for each.');
  },
};
