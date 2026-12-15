import * as Blockly from 'blockly/core';
import '@blockly/field-grid-dropdown';

import {COLOR_ICON} from './icon';
import {NTSC_COLORS} from '../utils/palette';
import {NTSC_7800_COLORS} from '../utils/palette-7800';
import {is7800} from '../utils/console';
import {configurationValue} from '../hooks/configuration-value';

// 28x28 (up from an original 16x16) - see App.vue's  global .blocklyMenuItem
// padding override, which shrinks each grid cell's  frame to match: a
// swatch this size fills its bordered cell edge to edge instead of floating
// as a small square inside a much bigger padded frame.
const SWATCH_SIZE = 28;

// The 7800's 256 colors are a grid of 16 hues of 16 brightnesses: smaller swatches, so the grid is not wider than the screen.
const SWATCH_SIZE_7800 = 18;

const colorToDataURL = (color, size = SWATCH_SIZE) => {
  const canvas = window.document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;

  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  return canvas.toDataURL();
};

// Exported so other blocks that need the exact same visual swatch-grid
// picker (see @blockly/field-grid-dropdown) - not just this one's
// color_get - can reuse it instead of duplicating the color-to-dataURL
// rendering (see blocks/text-minikernel.js's background-color block).
export const NTSC_COLOR_OPTIONS = NTSC_COLORS.map((color, idx) => ([
  {
    src: colorToDataURL(`#${color}`),
    width: SWATCH_SIZE,
    height: SWATCH_SIZE,
  },
  `${idx << 1}`,
]));

// The Atari 7800's colors: every byte is one (its color, as the editors show it: utils/palette-7800.js), a hue a row. Made the first
// time a 7800 project opens the grid.
let colorOptions7800 = null;
const colorOptions7800Of = () => {
  if (!colorOptions7800) {
    colorOptions7800 = NTSC_7800_COLORS.map((color, byte) => ([
      {src: colorToDataURL(`#${color}`, SWATCH_SIZE_7800), width: SWATCH_SIZE_7800, height: SWATCH_SIZE_7800, alt: `$${byte.toString(16).toUpperCase().padStart(2, '0')}`},
      `${byte}`,
    ]));
  }
  return colorOptions7800;
};

// The colors of the project's console, for the Color block's grid (8 columns of the 2600's 128, or 16 of the 7800's 256). Blockly calls
// options with the field as this.
export const consoleColors = {
  options() {
    const atari7800 = is7800(configurationValue());
    if (this && typeof this.setColumnsInternal === 'function') this.setColumnsInternal(atari7800 ? 16 : 8);
    return atari7800 ? colorOptions7800Of() : NTSC_COLOR_OPTIONS;
  },
};

Blockly.defineBlocksWithJsonArray([
  {
    'type': 'color_get',
    'message0': `${COLOR_ICON} Color %1`,
    'args0': [
      {
        'type': 'field_grid_dropdown',
        'name': 'COLOR',
        'columns': 8,
        'options': consoleColors.options,
      },
    ],
    'output': 'Number',
    'icon': COLOR_ICON,
    'colour': 'purple',
    'tooltip': 'Select a color to use.',
  },
]);
