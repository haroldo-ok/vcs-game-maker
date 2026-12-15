'use strict';

// Builds the ROM of an Atari 7800 project (Options tab: Console): the blocks as a 7800basic program
// (generators/b7800.js, with the project's 7800 options: ROM size, zone height, screen height and
// display mode), compiled by hooks/7800-compiler.js and run by the JS7800 emulator worker.
import {compile7800basic} from './7800-compiler';
import {appendCompileLog, useConfigurationStorage, useErrorStorage} from './project';
import {useGeneratedBasic, markGeneratedFresh} from './generated';
import {markRomUpToDate, setCompiledRomBytes, recordLoadedRomForRecovery} from './rom-status';
import {withGopher2600} from './emulator';
import {showError} from '../utils/build-error';
import {getDefaultTextFont} from '../utils/text-font';

import {CONSOLE_7800, DEFAULT_SPRITE_COUNT_7800, is7800} from '../utils/console';
export {CONSOLE_7800, CONSOLE_CHOICE_ENABLED, is7800} from '../utils/console';

// The 7800 options and what each can be (7800basic's set romsize, set zoneheight, set screenheight and displaymode).
export const ROM_SIZES_7800 = ['16k', '32k', '32kRAM', '48k', '128k', '128kRAM', '128kBANKRAM', '144k', '256k', '256kRAM',
  '256kBANKRAM', '272k', '512k', '512kRAM', '512kBANKRAM', '528k'];
export const ZONE_HEIGHTS_7800 = [8, 16];
export const SCREEN_HEIGHTS_7800 = [192, 208, 224];
export const DISPLAY_MODES_7800 = ['160A', '320A', '320B'];
// (scorePalette7800 and textPalette7800: the palettes the score's digits and the text are drawn in, see generators/b7800/score.js and
// text.js; scoreColor7800 the color of its palette the score is drawn in: 7 and 3 is white, as the 2600's score starts.)
export const DEFAULTS_7800 = {romSize7800: '32k', zoneHeight7800: 16, screenHeight7800: 192, displayMode7800: '160A',
  sprites7800: DEFAULT_SPRITE_COUNT_7800, scorePalette7800: 7, scoreColor7800: 3, textPalette7800: 0};

export const options7800Of = (config) => {
  const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
  return {
    romSize: pick(config.romSize7800, ROM_SIZES_7800, DEFAULTS_7800.romSize7800),
    zoneHeight: pick(Number(config.zoneHeight7800), ZONE_HEIGHTS_7800, DEFAULTS_7800.zoneHeight7800),
    screenHeight: pick(Number(config.screenHeight7800), SCREEN_HEIGHTS_7800, DEFAULTS_7800.screenHeight7800),
    displayMode: pick(config.displayMode7800, DISPLAY_MODES_7800, DEFAULTS_7800.displayMode7800),
  };
};

// Sends the console choice to the emulator page (public/index.html's setConsole), which runs the matching emulator worker.
export const applyEmulatorConsole = (config) => {
  withGopher2600((gopher2600) => {
    if (typeof gopher2600.setConsole === 'function') gopher2600.setConsole(is7800(config) ? CONSOLE_7800 : '2600');
  });
};

/**
 * Builds the 7800 project's ROM and runs it in the emulator.
 * @param {function(): string} generate Makes the project's 7800basic program (see generators/b7800.js).
 * @param {function(): Object<string, Uint8Array>} graphicFiles The PNGs the program made last reads (incgraphic), by name.
 * @return {Promise<boolean>} Whether it built.
 */
export const build7800Rom = async (generate, graphicFiles = () => ({})) => {
  const config = useConfigurationStorage().value || {};
  const errorStorage = useErrorStorage();
  const options = options7800Of(config);
  errorStorage.value = '';
  let source;
  try {
    // (The text's default font, which the generator reads when the project's font is not changed: see generators/b7800/text.js.)
    await getDefaultTextFont();
    source = generate();
  } catch (e) {
    appendCompileLog('The blocks could not be made into a 7800basic program.', 'error');
    showError(errorStorage, 'Error while generating the 7800 program', '', e);
    return false;
  }
  useGeneratedBasic().value = source;
  markGeneratedFresh();
  appendCompileLog(`Atari 7800 (alpha): building the program (${options.romSize}, display mode ${options.displayMode}).`, 'stage');
  let result;
  try {
    result = await compile7800basic(source, graphicFiles(), (text, level) => appendCompileLog(text, level || 'info'));
  } catch (e) {
    appendCompileLog('The 7800basic build failed.', 'error');
    showError(errorStorage, 'Error while building the 7800 ROM', source, e);
    return false;
  }
  try {
    applyEmulatorConsole(config);
    withGopher2600((gopher2600) => {
      // (The AtariVox option plugs one into the emulator, as on the 2600: see tools/js7800/worker-entry.js.)
      if (typeof gopher2600.setAtariVoxRequired === 'function') gopher2600.setAtariVoxRequired(!!config.enableAtariVox);
      gopher2600.loadRom(result.output, 'NTSC');
    });
    recordLoadedRomForRecovery(result.output, 'NTSC');
  } catch (previewError) {
    console.error('JS7800: failed to load the compiled ROM into the preview emulator (the ROM itself built):', previewError);
  }
  setCompiledRomBytes(result);
  markRomUpToDate();
  return true;
};
