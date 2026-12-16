'use strict';

// Builds the ROM of an Atari 7800 project (Options tab: Console): the blocks as a 7800basic program
// (generators/b7800.js, with the project's 7800 options: ROM size, zone height, screen height and
// display mode), compiled by hooks/7800-compiler.js and run by the JS7800 emulator worker.
import {compile7800basic} from './7800-compiler';
import {appendCompileLog, useConfigurationStorage, useErrorStorage} from './project';
import {useGeneratedBasic, markGeneratedFresh} from './generated';
import {markRomUpToDate, setCompiledRomBytes, recordLoadedRomForRecovery} from './rom-status';
import {setRomCapacity} from './rom-capacity';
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
// text.js; scoreColor7800 the color of its palette the score is drawn in: 7 and 3 is white, as the 2600's score starts. doubleWide7800:
// 7800basic's set doublewide, characters (the tiles, the score's digits, the letters) 2 bytes wide, or 1 when it is off.)
export const DEFAULTS_7800 = {romSize7800: '32k', zoneHeight7800: 16, screenHeight7800: 192, displayMode7800: '160A',
  sprites7800: DEFAULT_SPRITE_COUNT_7800, scorePalette7800: 7, scoreColor7800: 3, textPalette7800: 0, doubleWide7800: true,
  titlePalettes7800: 4};

export const options7800Of = (config) => {
  const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
  return {
    romSize: pick(config.romSize7800, ROM_SIZES_7800, DEFAULTS_7800.romSize7800),
    zoneHeight: pick(Number(config.zoneHeight7800), ZONE_HEIGHTS_7800, DEFAULTS_7800.zoneHeight7800),
    screenHeight: pick(Number(config.screenHeight7800), SCREEN_HEIGHTS_7800, DEFAULTS_7800.screenHeight7800),
    displayMode: pick(config.displayMode7800, DISPLAY_MODES_7800, DEFAULTS_7800.displayMode7800),
    // (The bytes a character is wide: 2 with doublewide on.)
    charBytes: config.doubleWide7800 === false ? 1 : 2,
  };
};

// Sends the console choice to the emulator page (public/index.html's setConsole), which runs the matching emulator worker.
export const applyEmulatorConsole = (config) => {
  withGopher2600((gopher2600) => {
    if (typeof gopher2600.setConsole === 'function') gopher2600.setConsole(is7800(config) ? CONSOLE_7800 : '2600');
  });
};

// The lines of a 7800basic build's output that tell how much room is left (the main area of each bank, the graphics
// blocks, the DMA holes, the reserved area, the zone memory and the stack), shown in the ROM space panel under the ROM
// buttons; freeBytes adds up the main areas.
const SPACE_LINE_7800 = /bytes (of ROM space )?left|zone memory|stack allowance/;
export const romSpaceOf7800 = (lines) => {
  const space = lines.map((line) => line.replace(/^\*+\s*INFO\s*/, '').trim()).filter((line) => SPACE_LINE_7800.test(line));
  const mains = space.map((line) => /^(-?\d+) bytes of ROM space left in the main area/.exec(line)).filter(Boolean);
  return mains.length ? {console7800: true, total: {freeBytes: mains.reduce((sum, m) => sum + Number(m[1]), 0), usableBytes: 0},
    lines7800: space} : null;
};

// Runs a built ROM in the emulator (the AtariVox option plugs one in, as on the 2600: see tools/js7800/worker-entry.js).
const loadInEmulator = (config, output, atariVox) => {
  try {
    applyEmulatorConsole(config);
    withGopher2600((gopher2600) => {
      if (typeof gopher2600.setAtariVoxRequired === 'function') gopher2600.setAtariVoxRequired(atariVox);
      gopher2600.loadRom(output, 'NTSC');
    });
    recordLoadedRomForRecovery(output, 'NTSC');
  } catch (previewError) {
    console.error('JS7800: failed to load the compiled ROM into the preview emulator (the ROM itself built):', previewError);
  }
};

/**
 * Builds a preview of one part of a 7800 project (a sprite's animation, a background: see the build...PreviewRom functions of
 * hooks/rom.js) and runs it in the emulator, leaving the project's ROM, its "up to date" mark, the Generated tab and the ROM space
 * panel as they were.
 * @param {string} name What the preview shows, for the compile log.
 * @param {function(): string} generate Makes the preview's 7800basic program.
 * @param {function(): Object<string, Uint8Array>} graphicFiles The PNGs that program reads (incgraphic), by name.
 * @return {Promise<boolean>} Whether it built.
 */
export const build7800PreviewRom = async (name, generate, graphicFiles) => {
  const config = useConfigurationStorage().value || {};
  const errorStorage = useErrorStorage();
  errorStorage.value = '';
  appendCompileLog(`Building a preview of ${name}...`, 'stage');
  let source;
  try {
    await getDefaultTextFont();
    source = generate();
  } catch (e) {
    appendCompileLog('Failed to generate the preview 7800basic code.', 'error');
    showError(errorStorage, `Error while generating ${name} preview code`, '', e);
    return false;
  }
  let result;
  try {
    result = await compile7800basic(source, graphicFiles(), (text, level) => appendCompileLog(text, level || 'info'));
  } catch (e) {
    appendCompileLog('Preview build failed.', 'error');
    showError(errorStorage, `Error while compiling ${name} preview code`, source, e);
    return false;
  }
  loadInEmulator(config, result.output, false);
  appendCompileLog('Preview build succeeded.', 'stage');
  return true;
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
  // (The ROM space panel's figures are the last build's: a 2600 build's would otherwise stay there.)
  setRomCapacity(null);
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
  const buildLines = [];
  try {
    result = await compile7800basic(source, graphicFiles(), (text, level) => {
      buildLines.push(...String(text).split('\n'));
      appendCompileLog(text, level || 'info');
    });
  } catch (e) {
    appendCompileLog('The 7800basic build failed.', 'error');
    showError(errorStorage, 'Error while building the 7800 ROM', source, e);
    return false;
  }
  loadInEmulator(config, result.output, !!config.enableAtariVox);
  setCompiledRomBytes(result);
  setRomCapacity(romSpaceOf7800(buildLines));
  markRomUpToDate();
  return true;
};
