'use strict';

// Builds the ROM of an Atari 7800 project (Options tab: Console). The blocks do not make 7800basic
// code yet, so for now every 7800 project builds the same short program: a sprite moved with the
// left joystick, made with the project's 7800 options (ROM size, zone height, screen height and
// display mode). It is compiled by hooks/7800-compiler.js and run by the JS7800 emulator worker.
import {compile7800basic} from './7800-compiler';
import {appendCompileLog, useConfigurationStorage, useErrorStorage} from './project';
import {useGeneratedBasic, markGeneratedFresh} from './generated';
import {markRomUpToDate, setCompiledRomBytes, recordLoadedRomForRecovery} from './rom-status';
import {withGopher2600} from './emulator';
import {showError} from '../utils/build-error';
import {encodeIndexedPng} from '../utils/png-indexed';

export const CONSOLE_7800 = '7800';
// For now the Console choice is only in the development server (npm run serve): a production build hides the Options tab's Console
// select and treats every project as a 2600 one, whatever its saved configuration says (public/index.html checks the same).
export const CONSOLE_CHOICE_ENABLED = process.env.NODE_ENV === 'development';
export const is7800 = (config) => CONSOLE_CHOICE_ENABLED && !!config && config.console === CONSOLE_7800;

// The 7800 options and what each can be (7800basic's set romsize, set zoneheight, set screenheight and displaymode).
export const ROM_SIZES_7800 = ['16k', '32k', '32kRAM', '48k', '128k', '128kRAM', '128kBANKRAM', '144k', '256k', '256kRAM',
  '256kBANKRAM', '272k', '512k', '512kRAM', '512kBANKRAM', '528k'];
export const ZONE_HEIGHTS_7800 = [8, 16];
export const SCREEN_HEIGHTS_7800 = [192, 208, 224];
export const DISPLAY_MODES_7800 = ['160A', '320A', '320B'];
export const DEFAULTS_7800 = {romSize7800: '32k', zoneHeight7800: 16, screenHeight7800: 192, displayMode7800: '160A'};

export const options7800Of = (config) => {
  const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
  return {
    romSize: pick(config.romSize7800, ROM_SIZES_7800, DEFAULTS_7800.romSize7800),
    zoneHeight: pick(Number(config.zoneHeight7800), ZONE_HEIGHTS_7800, DEFAULTS_7800.zoneHeight7800),
    screenHeight: pick(Number(config.screenHeight7800), SCREEN_HEIGHTS_7800, DEFAULTS_7800.screenHeight7800),
    displayMode: pick(config.displayMode7800, DISPLAY_MODES_7800, DEFAULTS_7800.displayMode7800),
  };
};

// The template's sprite, 8 pixels across and 8 rows (doubled to 16 rows for a zone height of 16). 0 is see-through; 1 to 3 are
// the three colors of palette 0 (P0C1 to P0C3). 320A has one color a sprite, so there every set pixel is color 1.
const SPRITE_ROWS = [
  '...11...',
  '..1221..',
  '.123321.',
  '12333321',
  '12333321',
  '.122221.',
  '.1.11.1.',
  '1..11..1',
];
const SPRITE_PALETTE = [[0, 0, 0], [255, 96, 64], [255, 200, 64], [255, 255, 255]];

const templateSpritePng = (zoneHeight, oneColor) => {
  const rows = zoneHeight >= 16 ? SPRITE_ROWS.flatMap((row) => [row, row]) : SPRITE_ROWS;
  const pixels = [];
  rows.forEach((row) => [...row].forEach((cell) => {
    const index = cell === '.' ? 0 : Number(cell);
    pixels.push(oneColor && index ? 1 : index);
  }));
  return encodeIndexedPng(8, rows.length, pixels, oneColor ? SPRITE_PALETTE.slice(0, 2) : SPRITE_PALETTE);
};

export const templateSource7800 = (options) => [
  ' rem VCS Game Maker: Atari 7800 template (a sprite moved with the left joystick)',
  ` set romsize ${options.romSize}`,
  ` set zoneheight ${options.zoneHeight}`,
  ` set screenheight ${options.screenHeight}`,
  ` displaymode ${options.displayMode}`,
  '',
  ' dim spritex=a',
  ' dim spritey=b',
  '',
  ` incgraphic sprite.png ${options.displayMode}`,
  '',
  ' BACKGRND=$00',
  ' P0C1=$36',
  ' P0C2=$1c',
  ' P0C3=$0f',
  '',
  ' spritex=76',
  ` spritey=${Math.floor(options.screenHeight / 2) - options.zoneHeight / 2}`,
  '',
  'main',
  ' clearscreen',
  ' if joy0left then spritex=spritex-1',
  ' if joy0right then spritex=spritex+1',
  ' if joy0up then spritey=spritey-1',
  ' if joy0down then spritey=spritey+1',
  ' plotsprite sprite 0 spritex spritey',
  ' drawscreen',
  ' goto main',
  '',
].join('\n');

// Sends the console choice to the emulator page (public/index.html's setConsole), which runs the matching emulator worker.
export const applyEmulatorConsole = (config) => {
  withGopher2600((gopher2600) => {
    if (typeof gopher2600.setConsole === 'function') gopher2600.setConsole(is7800(config) ? CONSOLE_7800 : '2600');
  });
};

/**
 * Builds the 7800 project's ROM and runs it in the emulator.
 * @return {Promise<boolean>} Whether it built.
 */
export const build7800Rom = async () => {
  const config = useConfigurationStorage().value || {};
  const errorStorage = useErrorStorage();
  const options = options7800Of(config);
  const source = templateSource7800(options);
  useGeneratedBasic().value = source;
  markGeneratedFresh();
  errorStorage.value = '';
  appendCompileLog(`Atari 7800 (alpha): building the template program (${options.romSize}, display mode ${options.displayMode}).`,
      'stage');
  let result;
  try {
    result = await compile7800basic(source, {'sprite.png': templateSpritePng(options.zoneHeight, options.displayMode === '320A')},
        (text, level) => appendCompileLog(text, level || 'info'));
  } catch (e) {
    appendCompileLog('The 7800basic build failed.', 'error');
    showError(errorStorage, 'Error while building the 7800 ROM', source, e);
    return false;
  }
  try {
    applyEmulatorConsole(config);
    withGopher2600((gopher2600) => gopher2600.loadRom(result.output, 'NTSC'));
    recordLoadedRomForRecovery(result.output, 'NTSC');
  } catch (previewError) {
    console.error('JS7800: failed to load the compiled ROM into the preview emulator (the ROM itself built):', previewError);
  }
  setCompiledRomBytes(result);
  markRomUpToDate();
  return true;
};
