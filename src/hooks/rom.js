'use strict';

import {superchipOn} from '../utils/superchip';
import {shareIdenticalPlayerData} from '../utils/dpc-share-data';
import {resolveDpcPictureTables, hasUnresolvedPictureTables, trimRedundantHeightLoads} from '../utils/dpc-picture-tables';
import {expandDpcPlusTiles, resolveDpcTransitionLabels} from '../utils/dpc-tile';
import {moveTilesToDisplayData} from '../generators/bbasic/pf-tiles';
import {compactRainbowRestore} from '../utils/dpc-rainbow-restore';
import {retargetPoolAnimationPointers} from '../utils/pool-pointer-retarget';
import {shareDpcPlusPlayerSource, aliasSharedPlayerData} from '../utils/dpc-share-source';
import {dpcPlusRamUsage} from '../utils/dpc-ram-usage';
import Vue from 'vue';
import VueCompositionApi, {ref} from '@vue/composition-api';

import Blockly from 'blockly';
import {cycleScoreOn, fixFracIncs, flattenBanks, isPxe, pfBuffersOf, pfIsWide, playerCount} from '../utils/pxe';
import {setMeasuredGraphicBytes, useMeasuredGraphicBytes} from '../utils/graphic-bytes';
import {legalizeForPxe} from '../utils/pxe-legalize';
import {preprocessBatariBasic, compileBatariBasicToAsm, assembleBatariBasic, getIncludeIdentifiers} from './bb-compiler';
import {build7800PreviewRom, build7800Rom, is7800, options7800Of} from './rom-7800';
import B7800 from '../generators/b7800';

import '../blocks';
import BlocklyBB, {RELOCATABLE_EVENT_NAMES, SYSTEM_VARIABLES} from '../generators/bbasic';
import {processPlayerAnimationsStorageDefaults} from '../generators/bbasic/sprites';
import {getFastMathSiblingFiles, getPxeMathSiblingFiles, fastMathOn} from '../utils/fast-math';
import {getDpcPlusProgramSiblingFile} from '../utils/dpc-program';
import {patchArmProgramAddress, fillArmProgram, armProgramOf, ARM_PROGRAM_BANK_ROOM} from '../generators/bbasic/offset-arm';
import {getDpcPlusNoScoreSiblingFiles} from '../utils/dpc-noscore';
import {getDpcPlusSquishSiblingFiles} from '../utils/dpc-squish';
import {getDpcPlusAudioSiblingFiles} from '../generators/bbasic/dpcplus-audio';
import {scoreLayoutFileOf, scoreNormalMinikernelFrom, withScoreBarLines, withScoreLayoutBkColor, withScoreLayoutLabels} from '../generators/bbasic/score-layout';
import {getExtendedScoreGraphics, getTextMinikernelSiblingFiles, getDpcPlusTextMinikernelSiblingFiles, textLineColorsOf, withTextLineColors12b,
  dpcPlusTextScreenLines} from '../generators/bbasic/text-minikernel-files';
import {getTitleScreenSiblingFiles} from '../generators/bbasic/titlescreen-files';
import {TITLE_SCREEN_SUBROUTINE_NAME, estimateTitleScreenGraphicsBytes} from '../generators/bbasic/titlescreen';
import {titleScreenAnyPageOverRowBudget, setTitleCompactColors, withTitleCompactColors, processTitleScreenStorageForBuild, titleCardTypeInfo,
  MAX_KERNEL_COPIES_PER_TYPE, titleCardHasBall} from '../blocks/titlescreen';
import {effectiveBackgroundRows, processBackgroundStorageDefaults} from '../blocks/background';
import {pfRowDivisorFor} from '../utils/playfield-coords';
import {findSongById} from '../blocks/music';
import {buildScoreFontOverride, scoreFontIsEdited, SQUISH_SCORE_FONT, SQUISH_CUSTOM_SCORE_FONT} from '../utils/score-font';
import {buildTextFontOverride, buildTextScrollCursorOverride, buildTextRow2ColorOverride,
  packCursorGlyphByte, processCursorGlyphDefaults, resolveBlinkMask} from '../utils/text-font';
import {textLinesMaxVarName, textLinesBaseVarName, textRow2ColorVarName, textBkColorVarName,
  textScrollCursorColorVarName, textEndIconColorVarName, titleTextFlagVar} from '../generators/bbasic/text-minikernel';
import {showError} from '../utils/build-error';
import {removeUnusedDefinitions} from '../utils/unused-definitions';
import {expandSpritePools} from '../utils/sprite-pool';
import {expandSceneBlocks, sceneBlocksXml, sceneTablesHaveOffsets, triggerEventXml} from '../utils/scene';
import {emulatorTvSpec} from '../utils/tv-standard';
import {computeRomCapacity} from '../utils/rom-capacity';
import {parseBankFree, measureUnitSizes, planBankPacking} from '../utils/bank-packer';
import {calledNames, callCounts} from '../utils/call-scan';
import {subroutineEndLabel} from '../generators/bbasic/return-kind';
import {useGeneratedBasic, markGeneratedFresh, setGeneratedCodeBuilder} from './generated';
import {appendCompileLog, clearCompileLog, useBackgroundsStorage, useConfigurationStorage, useErrorStorage,
  useDataTablesStorage, usePlayerAnimationsStorage, useTextFontStorage, useTextStringsStorage, useTitleScreenStorage,
  useWorkspaceStorage, useLastTilemap, useSoundEffectsStorage, useSongsStorage} from './project';
import {songNoteDataBytesOf} from '../generators/bbasic/music';
import {getRelocationBanks, resetRelocationBanks, setRelocationBank, restoreRelocationBanks,
  recordSuccessfulRelocationBanks, seedRelocationBanksFromLastSuccess} from './relocation-banks';
import {markRomUpToDate, markRomOutdated, useRomOutdated, useHasCompiledRom,
  useCompiledRomBytes, setCompiledRomBytes, recordLoadedRomForRecovery, useLastBuildScreenshot} from './rom-status';
import {captureEmulatorScreenshot} from '../utils/emulator-screenshot';
import {CHAR_TO_GLYPH, TEXT_MESSAGE_LENGTH} from '../blocks/text-strings';
import {withGopher2600, setEmulatorPaused} from './emulator';
import {setRomCapacity, useRomCapacity} from './rom-capacity';
import {setDebugVariables, collectDebugVariables, setDebugTitleLoop} from './debug-symbols';
import {inlineConstantMath} from '../utils/const-math';

Vue.use(VueCompositionApi);

export {markRomOutdated, useRomOutdated, useRomCapacity, useHasCompiledRom, useCompiledRomBytes};

const EMPTY_WORKSPACE = '<xml xmlns="https://developers.google.com/blockly/xml"/>';

// Whether ANY build - a real one (buildRom) or a title-screen preview
// (buildTitleScreenPreviewRom) - is currently running. Both funnel their
// actual work through Blockly.BBasic, a single module-level singleton
// object that workspaceToCode()/init() read and write a large amount of
// per-build scratch state onto (nameDB_, titleScreenAnimationChecks,
// relocation banks, etc.) - each individual build is internally self-
// consistent (everything gets reset/reassigned fresh at the start of its
// its call to workspaceToCode()), but two builds interleaved via overlapping
// awaits (this WASM-backed pipeline yields to the event loop between
// preprocess/compile/assemble stages - see bb-compiler.js) could each read
// and write that SAME shared object mid-build, confirmed directly as a real
// bug: clicking a title screen's Play button and then Update ROM shortly
// after produced a corrupted assembly (a variable referenced but never
// declared) that neither build alone would ever produce. Exported so
// both App.vue's "Update ROM" button and TitleScreenEditor.vue's Play
// button can disable themselves while the OTHER kind of build is running,
// on top of the hard guard each function below already has.
const buildInProgress = ref(false);
export const useBuildInProgress = () => buildInProgress;

// Loads the stored workspace headlessly (so this works from any tab, not
// just the editor) and runs it through the given callback, disposing it
// afterwards either way. xmlOverride (optional) skips storage entirely and
// builds the headless workspace from this XML text instead - used by
// buildTitleScreenPreviewRom below to compile a small synthetic program
// (rather than the project's real Actions-tab workspace) without ever
// touching the real one on screen.
const withHeadlessWorkspace = (callback, xmlOverride) => {
  const xmlText = xmlOverride !== undefined ? xmlOverride : useWorkspaceStorage().value;
  const workspace = new Blockly.Workspace();
  try {
    // Blockly.Xml.textToDom moved to Blockly.utils.xml.textToDom somewhere
    // between Blockly 8 and 10 - confirmed directly against the installed
    // package's xml.d.ts files (gone from core/xml.d.ts, now only declared
    // in core/utils/xml.d.ts). domToWorkspace's argument order is
    // unaffected here - (dom, workspace) already matches the installed
    // package's real signature, confirmed directly against core/xml.d.ts.
    const dom = Blockly.utils.xml.textToDom(
        xmlText && xmlText !== 'null' ? xmlText : EMPTY_WORKSPACE);
    // The "Set scene" blocks become the blocks of the scenes, so the build only meets ordinary ones.
    if (xmlOverride === undefined) {
      const tables = useDataTablesStorage().value;
      expandSceneBlocks(dom, tables && tables.dataTables, Blockly, (useConfigurationStorage() || {}).value || {});
      // The Sprite pool blocks become the blocks of a copy for each sprite of the pool.
      // (The Atari 7800 has them too, as copies of the blocks for each sprite.)
      const poolConfig = (useConfigurationStorage() || {}).value || {};
      expandSpritePools(dom, Blockly, {supported: poolConfig.kernel === 'dpcplus' || is7800(poolConfig), copies: is7800(poolConfig)})
          .forEach((note) => appendCompileLog(note, 'info'));
      // A Subroutine or Function that nothing calls is left out of the build, with the variables only it uses.
      removeUnusedDefinitions(dom);
    }
    Blockly.Xml.domToWorkspace(dom, workspace);
    return callback(workspace);
  } finally {
    workspace.dispose();
  }
};

// The generated bBasic bakes in the backgrounds, animations and score font read
// from storage, so it has to be regenerated from the current project at build
// time; a graphics edit alone would otherwise leave the cached code stale.
// (Made again when the plan of the far data tables changes with what this pass read: see planFarDataTables in generators/bbasic.js.)
const regenerateCode = (xmlOverride) => {
  // (A 7800 project's blocks are a 7800basic program: see generators/b7800.js.)
  if (xmlOverride === undefined && is7800(useConfigurationStorage().value)) return generate7800Code();
  const generate = () => withHeadlessWorkspace((workspace) => BlocklyBB.workspaceToCode(workspace), xmlOverride);
  const code = generate();
  return BlocklyBB.planFarDataTables && BlocklyBB.planFarDataTables(!!BlocklyBB.dataTablesFirstBankOut) ? generate() : code;
};

// The 7800basic program of the stored project (a 7800 project).
const generate7800Code = () => withHeadlessWorkspace((workspace) => B7800.workspaceToCode(workspace));

// The Generated tab builds the code of the stored project when it opens, if the project changed (see hooks/generated.js).
setGeneratedCodeBuilder(() => regenerateCode());

// How many letter-pool slots the current project would actually need if
// Superchip RAM were off - used by Configuration.vue to check whether
// disabling it would leave too few letters free. Deliberately NOT just
// Blockly.Variables.allUsedVarModels(workspace).length (pure user-created
// variables) - with Superchip on, every app-internal dev var (missile fire's
// fired-direction/speed, seek's  target/throttle state, background
// fade timers, etc. - see generators/bbasic.js's  routeDevVar) is ALSO
// routed through the very same 26-letter pool the instant Superchip goes
// off, competing with user variables for the exact same slots. Counting only
// user variables against the FULL letter pool undercounted real pressure
// whenever a project leaned on dev-var-heavy features but few explicit
// variables - letting "disable Superchip" through here even though the real
// build (bbasic.js's "Too many variables" throw) would then fail. A real
// headless compile (same as regenerateCode above) is run so
// letterVarsUsed/superchipVarsUsed reflect this exact project's actual
// dev-var + user-var total (see bbasic.js's  routeDevVar/init() comments
// on how those two fields get set) - their SUM is exactly what would need to
// fit in the letter pool alone once Superchip stops splitting that load with
// the Superchip var pool.
export const countUsedVariables = () =>
  withHeadlessWorkspace((workspace) => {
    BlocklyBB.workspaceToCode(workspace);
    return (BlocklyBB.letterVarsUsed || 0) + (BlocklyBB.superchipVarsUsed || 0) + (BlocklyBB.dpcPlusVarsUsed || 0);
  });

// Whether the project needs "playercolors" (player0's  per-row sprite
// color kernel option) - either a real sprite_player_rainbow_colors block
// (PLAYER field set to Player 0) on the canvas, or the standing "Enable
// per-row Player 0 sprite colors"
// toggle (see useSpriteColorsFor in generators/bbasic.js) - needed by
// Configuration.vue to force "Show blank lines" AND the Player 1 sprite
// colors toggle back on (disabling both) whenever either is active. See
// generators/bbasic.js's effectiveShowBlankLines for the "Show blank lines"
// half of that: batari Basic's  kernel_options combination table never
// pairs "playercolors" with "no_blank_lines" in any valid row, confirmed by
// a real "Invalid combination of options" build failure when both were
// emitted together - and generateConfiguration's  comment for the
// "player1colors" half: playercolors is never valid without it either.
export const usesPlayer0RainbowColors = () => {
  const configurationStorage = useConfigurationStorage();
  const config = (configurationStorage && configurationStorage.value) || {};
  if (config.enablePlayer0SpriteColors) return true;
  return withHeadlessWorkspace((workspace) =>
    workspace.getAllBlocks(false).some((block) =>
      block.type === 'sprite_player_rainbow_colors' && block.getFieldValue('PLAYER') === '0' &&
      block.isEnabled()));
};


// "segment overflow" is DASM's plain "ran out of room in this bank"
// message. "Origin Reverse-indexed" is a second, differently-worded DASM
// error also seen from an over-full bank - not confirmed to be tied to any
// particular ROM setting, just observed alongside overflow-shaped symptoms
// (it went away once the same content shrank, with nothing else changed).
// Treated the same way as a plain overflow so the retry loop below gets a
// chance to relocate something and try a different bank, rather than
// surfacing it as an unrelocatable error immediately. Anything else is a
// genuine problem in the user's  project that auto-relocating an event
// would only obscure, so it's surfaced immediately instead.
//
// A THIRD overflow shape, confirmed directly against a real build (Superchip
// RAM + a pfres above the standard 12 + a bankswitched ROM size above 8k -
// none of those three alone reproduces it, only all three together):
// bank 1 overflowing its RORG'd segment in a way DASM doesn't report as a
// clean "segment overflow" at all - instead its  two-pass symbol
// resolution desyncs, and it cascades into "Unknown Mnemonic" errors on
// dozens of unrelated lines throughout the rest of the file, none of which
// the user's  project touches (stock runtime labels like the bankswitch
// trampoline itself, or the score digit table). The one consistent, safe-
// to-match signature across every reproduction of this: DASM can no longer
// resolve "BS_jsr"/"BS_return", the bankswitch call/return trampoline's
// labels - a user's  project can never reference those directly (they're
// pure DASM-internal symbols emitted by the "gosub"/"return" macros), so
// this is unambiguous evidence of the same "bank 1 doesn't fit" condition
// as a plain segment overflow, just reported unrecognizably. Whichever unit
// the retry loop picks to relocate next also shrinks bank 1 by the same
// amount either way, so no separate handling is needed once caught here -
// it just needs to be recognized as "try relocating" instead of surfacing
// the cascade directly.
const isOverflowError = (e) => /segment overflow|origin reverse-indexed|Unknown Mnemonic 'jmp BS_(jsr|return)'/i
    .test((e && e.message) || '');

// Frames with the same rows, on any players, are stored once (see utils/dpc-share-data.js).
const shareDpcPlusPlayerData = (compiled, config) => {
  if (!config || config.kernel !== 'dpcplus') return;
  // The tiles of the playfield tilemap go in the graphics bank (see generators/bbasic/pf-tiles.js).
  const moved = moveTilesToDisplayData(compiled.mainAsm);
  if (moved === null) appendCompileLog('The playfield tiles could not be put in the graphics bank: its end was not found.', 'error');
  else compiled.mainAsm = moved;
  // The scrolling backgrounds keep one repeat of their rows, and the rest is copied in when they load.
  const tiles = expandDpcPlusTiles(compiled.mainAsm, isPxe(config), pfBuffersOf(config));
  compiled.mainAsm = tiles.asm;
  const markers = (compiled.mainAsm.match(/^\.?_dpctile_\d+_\d+_\d+_[pcb]+\s*$/gm) || []).length;
  if (markers !== tiles.expanded) {
    appendCompileLog('A scrolling background could not have its repeated rows filled in: its data statements were not found.', 'error');
  }
  // A Playfield transition copies rows from the backgrounds' data statements: their labels, named after each background's load.
  const transition = resolveDpcTransitionLabels(compiled.mainAsm);
  compiled.mainAsm = transition.asm;
  const transitionMarkers = (compiled.mainAsm.match(/^\.?_bgtrdata_\d+_[pcb]+\s*$/gm) || []).length;
  if (transitionMarkers !== transition.resolved) {
    appendCompileLog('A Playfield transition could not find the rows of a background: its data statements were not found.', 'error');
  }
  // The repeats the source cut out are names for the first copy's data; any other identical block is shared too.
  const aliases = aliasSharedPlayerData(compiled.mainAsm);
  compiled.mainAsm = aliases.asm;
  const {asm, saved} = shareIdenticalPlayerData(compiled.mainAsm);
  compiled.mainAsm = asm;
  if (saved || aliases.aliased) {
    appendCompileLog(`Shared the sprite graphics and colors that repeat (${aliases.aliased} frames pointed at an earlier copy).`);
  }
};

// The multiply and divide routine (div_mul.asm) is included whenever a multiply or divide block exists, though the compiler turns a
// multiply or divide by a power of 2 into shifts and may never call it. The routine takes room in the first bank (on DPC+ the
// kernel's bank, which has under 100 bytes free), so when nothing in the compiled code or the files next to it calls it, the
// include is left out.
// On DPC+ the routine would sit in bank 1 with the kernel, which has under 100 bytes free, and a project that divides by 12 was 28 bytes
// too big for that bank by the routine alone. The compiler sends every multiply and divide to the bank in X (always 1, where the
// routine is included), so the routine is moved to the end of bank 2 (the bank the program starts in) and the calls are given the new
// bank. A bank 2 that is then too full shrinks like any other bank, by relocating events and graphics out of it.
const moveDivMulOutOfKernelBank = (compiled) => {
  const asm = compiled.mainAsm;
  if (!/__dpcplus_mainbody_entry/.test(asm)) return;
  const includeLine = /^[ \t]*include[ \t]+"?div_mul\.asm"?[ \t]*\r?\n/m;
  const bank3 = /^\.L\d+ ;;line \d+;;  bank 3[ \t]*$/m;
  const calls = /( lda #<\((?:mul8|div8)-1\)\r?\n pha\r?\n lda temp7\r?\n pha\r?\n txa\r?\n pha\r?\n ldx #)1(\r?\n jmp BS_jsr)/g;
  if (!includeLine.test(asm) || !bank3.test(asm)) return;
  compiled.mainAsm = asm
      .replace(includeLine, '')
      .replace(bank3, (line) => ` include div_mul.asm\n${line}`)
      .replace(calls, (all, before, after) => `${before}2${after}`);
  appendCompileLog('Moved the multiply and divide routine from bank 1 (the kernel, which has little room) to bank 2.');
};

// The compiler jumps (goto, and gosub with the return address pushed first) to another bank with a call to BS_jsr, which keeps A and X across the jump (the compiler saves A in temp7, pushes it and X,
// and BS_jsr gets them back): 49 cycles. The code after a jump starts with statements that load what they use, so nothing has to survive (but for a few
// routines that read A or X), and the jump only has to read the bank's hotspot and return to the address
// pushed (BS_goto): 25 cycles. DPC+ only (see withBankGoto in bb-compiler.js, which adds BS_goto to the bank switching code of every bank).
// The routine that puts the background's rows back when the playfield rainbow stops gets one copy of the code that loads them (see utils/dpc-rainbow-restore.js).
const compactRainbowRestoreRoutine = (compiled, config) => {
  if (!config || config.kernel !== 'dpcplus' || isPxe(config)) return;
  const before = compiled.mainAsm;
  const after = compactRainbowRestore(before);
  if (after !== before) {
    compiled.mainAsm = after;
    appendCompileLog('The routine that restores the playfield colors after the rainbow loads the rows of all backgrounds with one copy of the code.');
  }
};

// The animation code the sprites of a Sprite pool share writes the pointers of the sprite that runs it (see utils/pool-pointer-retarget.js).
const retargetPoolPointers = (compiled, config) => {
  if (!config || config.kernel !== 'dpcplus' || isPxe(config)) return;
  const {asm, count} = retargetPoolAnimationPointers(compiled.mainAsm);
  if (count) {
    compiled.mainAsm = asm;
    appendCompileLog(`The animation code shared by the sprites of a pool writes the pictures and colors of the sprite that runs it (${count} places): they are not exchanged.`);
  }
};

const cheapBankJumps = (compiled, config) => {
  if (!config || config.kernel !== 'dpcplus' || isPxe(config)) return;
  let count = 0;
  const jump = /^ sta temp7\r?\n((?: lda #>\([^)\r\n]+-1\)\r?\n pha\r?\n lda #<\([^)\r\n]+-1\)\r?\n pha\r?\n){1,2}) lda temp7\r?\n pha\r?\n txa\r?\n pha\r?\n( ldx #\d+\r?\n) jmp BS_jsr/gm;
  compiled.mainAsm = compiled.mainAsm.replace(jump, (all, push, load) => {
    // (The multiply and divide routines are given a number in A; pfsetup and commongamelogic need A or X kept: projects that call them with
    // the cheap jump drew a different picture or played differently.)
    if (/\b(mul|div)(8|16)\b|pfsetup|commongamelogic/.test(push)) return all;
    count++;
    return `${push}${load} jmp BS_goto`;
  });
  if (count) appendCompileLog(`${count} jumps to another bank take 24 cycles less.`);
};

// A 64K standard ROM (EF, 16 banks) returns from a routine that ends in RETURN (BS_return) to the bank in the high nibble of the return address, which a
// call through BS_jsr sets to the bank it came from (bank - 1). The compiler calls the multiply and divide routines with a plain jsr from the bank they
// are in, which pushes the real address: its nibble is not the bank (bank 1's code is at $1000, read as bank 2), and the routine went back into the
// wrong bank (a crash in the 64K Bricks). Each such call pushes the return address with its bank in the nibble, as BS_jsr's callers do, and jumps to
// the routine (A, X and Y as they were).
const SAME_BANK_RETURN_ROUTINES = ['mul8', 'div8', 'mul16', 'div16'];
const fixSameBankCalls64k = (compiled, config) => {
  if (!config || config.kernel === 'dpcplus' || config.romSize !== '64k') return;
  const bankLine = /^\.L\d+ ;;line \d+;;  bank (\d+)[ \t\r]*$/;
  const call = new RegExp(`^[ \\t]+jsr[ \\t]+(${SAME_BANK_RETURN_ROUTINES.join('|')})[ \\t\\r]*$`);
  let bank = 1;
  let count = 0;
  compiled.mainAsm = compiled.mainAsm.split('\n').map((line) => {
    const marker = bankLine.exec(line);
    if (marker) bank = Number(marker[1]);
    const found = call.exec(line);
    if (!found) return line;
    count++;
    const back = `_samebank64_${count}`;
    return [' sta temp7', ` lda #(((>(${back}-1)) & $0F) | $${((bank - 1) << 4).toString(16).padStart(2, '0')})`, ' pha',
      ` lda #<(${back}-1)`, ' pha', ' lda temp7', ` jmp ${found[1]}`, back].join('\n');
  }).join('\n');
  if (count) appendCompileLog(`${count} calls to the multiply and divide routine in its bank return there (64K ROM).`);
};

// The Options tab's "Optimize for speed": the multiplies and divides by a number that call the routine are written out in place (see
// utils/const-math.js), before the routine is left out when nothing calls it any more.
const inlineConstantMultiplyDivide = (compiled, config) => {
  if (!config || !config.enableOptimizationSpeed) return;
  const {asm, count} = inlineConstantMath(compiled.mainAsm);
  if (!count) return;
  compiled.mainAsm = asm;
  appendCompileLog(`Optimize for speed: ${count} multiplies and divides by a number written out in place, without a call to the routine.`);
};

const dropUnusedDivMul = (compiled, siblingFiles) => {
  const includeLine = /^[ \t]*include[ \t]+"?div_mul\.asm"?[ \t\r]*$/m;
  if (!includeLine.test(compiled.mainAsm)) return;
  const calls = /\b(mul8|div8|mul16|div16)\b/;
  const rest = compiled.mainAsm.replace(includeLine, '');
  const others = Object.entries(siblingFiles || {}).filter(([name]) => !/^div_mul/.test(name)).map(([, text]) => String(text));
  const code = (text) => text.replace(/;.*$/gm, '');
  if (calls.test(code(rest)) || others.some((text) => calls.test(code(text)))) {
    moveDivMulOutOfKernelBank(compiled);
    return;
  }
  compiled.mainAsm = rest;
  appendCompileLog('Left out the multiply and divide routine: nothing calls it (the compiler turned the multiplies and divides into shifts).');
};

// The animations load their pictures from tables of addresses: the statements that make the rows' addresses are cut out of the
// assembly, and the tables use the names they leave (see utils/dpc-picture-tables.js).
const resolveAnimationPictureTables = (compiled) => {
  compiled.mainAsm = trimRedundantHeightLoads(resolveDpcPictureTables(compiled.mainAsm).asm).asm;
  if (hasUnresolvedPictureTables(compiled.mainAsm)) {
    // (Left in, the code would assemble with names that have no address and run as garbage.)
    throw new Error('An animation picture could not be found in the compiled code.');
  }
};

// The DPC+ kernel keeps every graphic of the project in a single bank (the player frames and their color rows, the playfield
// rows and the row color tables), and nothing moves out of it, so relocating events or graphics to other banks cannot help.
const isDpcPlusGraphicsOverflow = (e) => isOverflowError(e) && /DPC_graphics_end/.test((e && e.message) || '');

// Appended to the end of a build-failure error whenever it's an overflow
// (see isOverflowError above) that the relocation retry loop either had no
// bank left to try, or burned through its whole MAX_RELOCATION_ATTEMPTS
// budget without ever succeeding - both mean the project's content
// genuinely doesn't fit in the ROM size currently configured, not a
// transient/relocatable overflow. Named with the actual configured size
// (config.romSize, e.g. "4k") rather than a generic "doesn't fit" message,
// so this is immediately actionable without the user having to go check
// the Configuration tab themselves to find out what's even selected.
const romSizeOverflowHint = (e, config) => {
  if (!isOverflowError(e)) return '';
  if (isDpcPlusGraphicsOverflow(e)) {
    return `

The DPC+ graphics bank is full. It holds every player's frames and color rows (a frame costs twice its height in ` +
      `bytes with colors), the playfield (a background that scrolls is stored as 255 rows, 4 bytes each) and the row color ` +
      `tables, and a larger ROM size doesn't add to it. Use fewer or shorter frames and animations, or fewer players.`;
  }
  // (A DPC+ ROM is always 32K: the ROM size of the Configuration tab, kept from another kernel, does not apply to it.)
  if (bankSizeKeyFor(config) === 'dpcplus') {
    return `\n\nThis project may be too large to fit in a DPC+ ROM (32K, the only size DPC+ has). Make the code or the graphics smaller.`;
  }
  return `\n\nThis project may be too large to fit in the configured ROM size ` +
    `(${(config && config.romSize) || '4k'}) - try a larger ROM size on the Configuration tab.`;
};

// Every title screen's combined graphics (see generators/bbasic/titlescreen.js's
// registerTitleScreenSubroutine) compile into ONE subroutine, which - unlike
// ordinary relocatable content - needs a bank fully to itself (the
// Titlescreen Kernel's documentation: "make sure the minikernel has the
// bank fully to itself"). That means an overflow caused by too much title
// screen data can never be fixed by relocating things to different banks -
// no bank is any bigger than any other - so the real build's 64-attempt
// relocation retry loop below would otherwise burn through its whole budget
// (confirmed to take about a minute) before giving up with a generic "gave
// up after trying 64 combinations" message that never mentions title
// screens at all. Surfaced only as a hint alongside the real DASM error
// (never in place of it, and never used to skip/short-circuit a build) -
// estimateTitleScreenGraphicsBytes is only a fallback here - whenever the
// failed compile left a usable partial symbol table (e.partialSymbolmap,
// see bb-compiler.js's assemble()), computeRomCapacity reads the REAL
// assembled bytes for the title screen's bank straight from that failed
// attempt instead - the actual total (graphics data AND the kernel/driver
// code sharing the same bank), not an estimate. That real number is also
// logged as a dedicated bold compile-log line (not just folded into the
// plain-text error banner below), so it stands out as the one concrete fact
// pointing at what's actually filling up the bank. Deliberately talks in
// ROM BYTES, not the Title tab's "~85/170 rows" help text - that number is
// a completely different, per-PAGE budget (how many TV scanlines ONE page
// takes to draw, unaffected by an animated card's OTHER frames or by other
// pages), and reusing it here for a ROM STORAGE problem (every frame on
// every page, whether currently visible or not) was confirmed directly as
// misleading - a project can legitimately need far more than "85 rows" of
// stored graphics data while every individual page still draws in time.
// Rough, but not dependent on any particular build having already run or
// left usable partial diagnostic data (unlike the real usedBytes/totalBytes
// path below, which needs a failed compile's partial DASM symbol table to
// exist AND be usable - confirmed directly as unreliable for exactly the
// overflow case this hint exists for: a bank that fails deep inside the
// title screen kernel's content can abort before DASM ever resolves a
// usable "scoretable" symbol for that bank at all). titleScreenUsedKernelKeys
// (set by registerTitleScreenSubroutine during code GENERATION, which
// already succeeded by the time an ASSEMBLY-stage overflow like this is
// caught) says exactly which minikernel copies are actually compiled in -
// each is a separate #ifconst-included file with its real code,
// on top of the driver's fixed vsync/vblank/overscan/playfield boilerplate
// every title screen pays regardless of card count.
const TITLE_SCREEN_DRIVER_CODE_BYTES = 300;
// Per-copy code size genuinely differs by graphic type (public/bb19/
// titlescreen/*_kernel.asm) - 96x2 pushes twice the pixel columns through
// the same per-scanline draw loop as 48x1/48x2, and needs its
// row-color table logic 48x1 skips entirely, so a single flat estimate
// for every type under- or over-counted depending on which types a
// project actually used. Approximate (still no way to know the REAL
// assembled size without a compile - see this function's caller's
// comment), scaled from each type's real combined source line count
// (48x1: 158 lines across its 1/X files, 48x2: 199, 96x2: 259 self-
// contained) against the previous flat 150 baseline (kept as 48x2's
// number, since it sits in the middle).
const TITLE_SCREEN_PER_KERNEL_COPY_CODE_BYTES_BY_TYPE = {
  '48x1': 120,
  '48x2': 150,
  '96x2': 195,
};
const DEFAULT_PER_KERNEL_COPY_CODE_BYTES = 150;
// The kernel copies the title cards take (one for each graphic of a type, at most MAX_KERNEL_COPIES_PER_TYPE, see assignKernelSlots), as keys:
// for an estimate before any code has been made (the Title tab's byte numbers), so it agrees with the one the build makes.
const titleKernelKeysOfCards = () => {
  const keys = new Set();
  try {
    const slotByType = {};
    processTitleScreenStorageForBuild(useTitleScreenStorage()).screens.forEach((screen) => (screen.cards || []).forEach((card) => {
      if (!titleCardTypeInfo(card)) return;
      slotByType[card.type] = (slotByType[card.type] || 0) + 1;
      if (slotByType[card.type] <= MAX_KERNEL_COPIES_PER_TYPE) keys.add(`${card.type}_${slotByType[card.type]}`);
    }));
  } catch (e) {
    // (No title screen storage: no copies.)
  }
  return keys;
};
const estimateTitleScreenKernelCodeBytes = () => {
  const usedKeys = BlocklyBB.titleScreenUsedKernelKeys || titleKernelKeysOfCards();
  if (!usedKeys.size) return TITLE_SCREEN_DRIVER_CODE_BYTES;
  let bytes = TITLE_SCREEN_DRIVER_CODE_BYTES;
  usedKeys.forEach((key) => {
    // Strips the "_N" kernel-copy slot suffix (e.g. "96x2_3" -> "96x2") -
    // see assignKernelSlots' `${card.type}_${slot}` key format.
    const type = key.replace(/_\d+$/, '');
    bytes += TITLE_SCREEN_PER_KERNEL_COPY_CODE_BYTES_BY_TYPE[type] ?? DEFAULT_PER_KERNEL_COPY_CODE_BYTES;
  });
  return bytes;
};

// Every title screen's combined graphics (see generators/bbasic/titlescreen.js's
// registerTitleScreenSubroutine) compile into ONE subroutine, which - unlike
// ordinary relocatable content - needs a bank fully to itself (the
// Titlescreen Kernel's documentation: "make sure the minikernel has the
// bank fully to itself"). That means an overflow caused by too much title
// screen data can never be fixed by relocating things to different banks -
// no bank is any bigger than any other - so the real build's 64-attempt
// relocation retry loop below would otherwise burn through its whole budget
// (confirmed to take about a minute) before giving up with a generic "gave
// up after trying 64 combinations" message that never mentions title
// screens at all. Surfaced only as a hint alongside the real DASM error
// (never in place of it, and never used to skip/short-circuit a build).
// Prefers the REAL assembled bytes for the title screen's bank (graphics
// AND kernel code together) whenever the failed compile left a usable
// partial DASM symbol table (see bb-compiler.js's assemble()); falls back
// to estimateTitleScreenGraphicsBytes + estimateTitleScreenKernelCodeBytes
// otherwise, clearly labeled as an estimate rather than presented as exact.
// Deliberately talks in ROM BYTES, not the Title tab's "~85/170 rows" help
// text - that number is a completely different, per-PAGE budget (how many
// TV scanlines ONE page takes to draw, unaffected by an animated card's
// OTHER frames or by other pages), and reusing it here for a ROM STORAGE
// problem (every frame on every page, whether currently visible or not)
// was confirmed directly as misleading - a project can legitimately need
// far more than "85 rows" of stored graphics data while every individual
// page still draws in time.
// Returns {text, highlight}: text is the plain-text paragraph appended to
// the error banner's <pre> (see showError - safe by default, escaped),
// highlight is a short, bold HTML snippet (built only from this function's
// plain numbers, never from e/project data) rendered separately above
// it via showError's highlightHtml param and useErrorBannerHighlight - a
// plain <pre v-text> can't render inline <b> itself, confirmed directly as
// why an earlier version of this (the bytes count folded into the plain
// text alone) never actually appeared bold in the error banner, only in
// the compile log line below returns '' for text when there's nothing to
// say (see the early return just below) - always paired with an empty
// highlight too, callers pass both together.
const titleScreenOverflowHint = (e) => {
  // Nothing to say if the project has no title screen content at all - a
  // plain kernel driver overhead number would wrongly imply the title
  // screen is even relevant to an unrelated overflow.
  if (!BlocklyBB.titleScreenUsedKernelKeys || !BlocklyBB.titleScreenUsedKernelKeys.size) {
    return {text: '', highlight: ''};
  }
  const bank = (getRelocationBanks().subroutineBanks || {})[TITLE_SCREEN_SUBROUTINE_NAME] || 1;
  // Only worth bringing up when a page is ACTUALLY over that separate
  // draw-time budget - otherwise every ROM storage overflow would wrongly
  // imply the rows guidance was violated too, when a project can easily
  // need far more than "85 rows" of stored graphics (many frames, many
  // pages) while every individual page still draws well within budget.
  const rowsClause = titleScreenAnyPageOverRowBudget(useTitleScreenStorage()) ?
    ` This is separate from the Title tab's "~85/170 rows" guidance, which is also currently ` +
    `exceeded on at least one page - that limits how much ONE page draws on screen (a draw-time ` +
    `budget), not how much is stored.` : '';
  let usedBytes = null;
  let totalBytes = null;
  let isEstimate = false;
  if (e && e.partialSymbolmap) {
    try {
      const capacity = computeRomCapacity({output: e.partialOutput, symbolmap: e.partialSymbolmap}, 0, bankSizeKeyFor(config) === 'dpcplus', isPxe(config));
      const bankCapacity = capacity && capacity.perBank[bank - 1];
      if (bankCapacity) {
        usedBytes = bankCapacity.usableBytes - bankCapacity.freeBytes;
        totalBytes = bankCapacity.usableBytes;
      }
    } catch (capacityErr) {
      // Falls through to the estimate below - losing this real number
      // isn't worth failing the whole error report over.
    }
  }
  if (usedBytes == null) {
    isEstimate = true;
    usedBytes = estimateTitleScreenGraphicsBytes(useTitleScreenStorage()) + estimateTitleScreenKernelCodeBytes();
    // 3956, not 4096 - measured directly against a real successful compile
    // (a near-empty title screen used 418 of 3956 usable bytes per
    // computeRomCapacity), the standard kernel's footer/bankswitch
    // trampoline (ORG $2FF4-bscode_length in the shipped kernel asm)
    // reserves real space this fallback needs to account for too. Even
    // with that correction, this estimate can still be WRONG - confirmed
    // directly against a real project that overflowed while this exact
    // formula predicted only 3032/3956 bytes used - the estimate has no
    // way to see the 256-byte row-color alignment padding buildCardDataAsm
    // can need, so it can undercount a real failure. Phrased in the
    // message as "estimated to need at least", not a guarantee either way.
    totalBytes = 3956;
  }
  appendCompileLog(`Title screen bank ${bank} usage${isEstimate ? ' (estimated)' : ''}: ` +
    `<b>${usedBytes} / ${totalBytes} bytes</b> (graphics data + kernel code)`, 'info', true);
  // The error banner's <pre> can't render inline HTML (see App.vue's
  // v-text vs v-html split, and useErrorBannerHighlight's comment), so the
  // WHOLE explanatory paragraph lives here (rendered as a separate div right
  // after the <pre>, see App.vue's template) rather than split between a
  // plain-text "text" paragraph and a separate bold summary - text stays
  // empty below, this is the one and only paragraph shown.
  const highlight = `This may be caused by the Title Screen's graphics data: every different picture and every different row color list ` +
    `on every page a "Draw title screen" block draws is baked into ROM at once (one that repeats is stored once), and the title screen's bank (bank ${bank}) ` +
    `${isEstimate ? 'is estimated to need at least' : 'is using'} <b>${usedBytes} of its ${totalBytes}</b> ` +
    `usable bytes${isEstimate ? ' (a real build can still fail even under this estimate)' : ''}.` +
    `${rowsClause} Try reducing animation frame counts, shrinking card heights, ` +
    `or reusing frames across cards.`;
  return {text: '', highlight};
};

// std_kernel.asm/score_graphics.asm both self-report free space via a real
// `echo "... bytes of ROM space left in bank 1"` before the bankswitch
// footer's ORG statement runs - DASM still executes that echo even on a
// build that goes on to fail moments later (see bb-compiler.js's
// `err.dasmStdout` comment), so a negative number here is a direct,
// authoritative answer to "is bank 1's fixed content over capacity",
// independent of whichever unit the relocation retry loop happens to be
// trying this attempt. Takes the LAST match (a project can hit this echo
// more than once across relocation attempts within the same stdout blob in
// principle) - returns null if the line isn't present at all (an overflow
// shape that isn't this one, e.g. a genuinely different bank).
const parseBank1FreeBytesEcho = (stdout) => {
  const matches = [...((stdout || '').matchAll(/(-?\d+) bytes of ROM space left in bank 1/g))];
  if (!matches.length) return null;
  return parseInt(matches[matches.length - 1][1], 10);
};

// The bank the assembler reported as too full, from the "bytes of ROM space left in bank N" lines (the last negative one: the
// assembly stops at the first bank that does not fit). Null when no bank is reported over.
const parseOverflowingBank = (stdout) => {
  const left = [...((stdout || '').matchAll(/(-?\d+) bytes of ROM space left in bank (\d+)/g))];
  const over = left.filter((match) => parseInt(match[1], 10) < 0);
  if (over.length) return parseInt(over[over.length - 1][2], 10);
  // A bank that overflows far enough runs into the next one's origin, and the assembler stops there without saying how much room the bank had:
  // it is the one after the last bank that was reported.
  if (left.length && /origin reverse-indexed|segment overflow/i.test(stdout || '')) {
    return Math.max(...left.map((match) => parseInt(match[2], 10))) + 1;
  }
  return null;
};

// The bank the Title Screen Kernel is in, as a list to spread into a set of banks other units must not be moved to (empty for the kernel
// itself, and before it has a bank): the kernel takes about 3,300 bytes of its bank, and the units that were moved there with it made it overflow.
// After a number of attempts without a layout that fits, the bank the Title Screen Kernel is in may take other units too, when the assembler says it has room
// (the room each bank had at the last attempt: the banks before the one that overflowed are reported).
let titleBankLastResort = false;
let lastSpaceLeft = {};
// What each bank has left, as far as is known: what the assembler reported (the banks before the one that overflowed, and the overflowed one by how
// much it is over), then moved by the units that were put in or taken out since, so a unit is only sent to a bank it fits in.
let knownFree = {};
// The sizes of the units are estimates from the amount of code the blocks make, and come out too small: how many times too small is found out from
// the banks that took units and were reported after (sizeScale), and every size is multiplied by it.
const INITIAL_SIZE_SCALE = 2.5;
let sizeScale = INITIAL_SIZE_SCALE;
let pendingAdds = {};
// The exact size of a unit, when it was the only one that moved between two attempts and both banks were reported before and after (unit key -> bytes).
const measuredSize = new Map();
let attemptMoves = [];
let reportedFree = {};
// The size of a unit in bytes: the measured one, else its estimate (in bytes of the blocks' code) times the scale.
const sizeOf = (key, estimate) => (measuredSize.has(key) ? measuredSize.get(key) : estimate * sizeScale);
// bytes: the size the unit is taken to have (see sizeOf); estimate: the estimate the scale is learned from.
const noteMove = (bytes, fromBank, toBank, key, estimate) => {
  if (!bytes) return;
  if (key) attemptMoves.push({key, from: fromBank, to: toBank});
  if (knownFree[fromBank] !== undefined) knownFree[fromBank] += bytes;
  if (knownFree[toBank] !== undefined) {
    if (!pendingAdds[toBank]) pendingAdds[toBank] = {estimated: 0, freeBefore: knownFree[toBank]};
    pendingAdds[toBank].estimated += estimate === undefined ? bytes / sizeScale : estimate;
    knownFree[toBank] -= bytes;
  }
};
// The assembler reported the banks: a lone unit that moved shows its size in what the two banks gained and lost.
const learnMeasuredSize = (reported) => {
  if (attemptMoves.length === 1) {
    const move = attemptMoves[0];
    const before = reportedFree;
    if ([move.from, move.to].every((bank) => before[bank] !== undefined && reported[bank] !== undefined)) {
      const gained = reported[move.from] - before[move.from];
      const lost = before[move.to] - reported[move.to];
      if (gained > 50 && lost > 50 && Math.abs(gained - lost) <= 0.2 * Math.max(gained, lost)) measuredSize.set(move.key, Math.round((gained + lost) / 2));
    }
  }
  attemptMoves = [];
  reportedFree = {...reportedFree, ...reported};
};
// A bank was reported: the units that went in since it was last reported took (room before - room now) bytes, against the estimate of their sizes.
const learnSizeScale = (bank, free) => {
  const pending = pendingAdds[bank];
  delete pendingAdds[bank];
  if (!pending || pending.estimated < 150) return;
  const ratio = (pending.freeBefore - free) / pending.estimated;
  if (Number.isFinite(ratio) && ratio > 0.3) sizeScale = Math.min(8, Math.max(0.5, ratio));
};
// A bank that overflowed far enough to run into the next one is not told how much it is over: the units that come out of it are then 300 bytes, 600,
// 1,200... more for each time in a row it overflows again.
const OVER_UNKNOWN_BYTES = 300;
let overBank = null;
let overStreak = 0;
const FIT_MARGIN_RATIO = 1.1;
const FIT_MARGIN_BYTES = 64;
const TITLE_BANK_LAST_RESORT_ATTEMPT = 8;
const TITLE_BANK_MIN_ROOM = 300;

const titleKernelBankFor = (unit) => {
  if (titleBankLastResort) return [];
  if (unit && unit.kind === 'subroutineBanks' && unit.name === TITLE_SCREEN_SUBROUTINE_NAME) return [];
  const bank = (getRelocationBanks().subroutineBanks || {})[TITLE_SCREEN_SUBROUTINE_NAME];
  return bank ? [bank] : [];
};

// How many bytes a bank is over by, from the same lines (0 when it is not over or is not reported).
const parseBankOverflowBytes = (stdout, bank) => {
  const matches = [...((stdout || '').matchAll(new RegExp(`(-?\\d+) bytes of ROM space left in bank ${bank}(?!\\d)`, 'g')))];
  if (!matches.length) return 0;
  return Math.max(0, -parseInt(matches[matches.length - 1][1], 10));
};

// How many physical banks each bankswitched ROM size actually provides
// (2k/4k don't bankswitch at all, so they're absent - overflowing there just
// surfaces the real error, with nowhere to relocate anything). Every bank
// past bank 1 is a valid relocation target - the standard kernel's
// bankswitch trampoline is duplicated at the same relative offset in every
// bank, and cross-bank calls work identically regardless of which bank
// number is used (confirmed for bank 2 directly against the compiler and
// the emulator - see the bank-targeting feasibility notes).
// 'dpcplus' isn't a romSize value - DPC+ fixes its own bank count (1-6
// addressable, 8 total 4K regions) the moment "set kernel DPC+" is seen, independent of whatever
// romSize the UI would otherwise offer (which is hidden entirely once DPC+
// is selected - see Configuration.vue). Callers key this table (and every
// other romSize-keyed cache in this file) via bankSizeKeyFor below rather
// than config.romSize directly.
// DPC+ is 6, not 7 or 8. The 32KB DPC+ ROM has 8 total 4K regions, but only
// 6 (bank 1 through bank 6) are addressable via a bBasic "bank N" tag - the
// other two are the graphics bank and a SEPARATE ARM-driver bank, confirmed
// directly against both the real batari Basic docs (randomterrain.com's own
// DPC+ Kernel section: "4K bB system, 20K of your basic code, 4K graphics
// data, and 4K ARM code = 32K binary" - i.e. bank 1 + banks 2-6 = 6 code
// banks, graphics + ARM as two distinct reserved 4K regions) and gopher2600's
// own DPC+ mapper source (driverSize=3072/dataSize=4096/freqSize=1024 fixed
// regions = 8192 bytes reserved, leaving exactly 32768-8192=24576=6*4096 for
// addressable banks). 8 was wrong first (forced an unsupported "bank 8"
// declaration, corrupting the compiler's own internal per-bank bookkeeping -
// confirmed directly: DASM crashed with a WASM "memory access out of bounds"
// fault reading whatever postprocess.wasm's own out-of-bounds write had left
// behind). 7 was ALSO wrong (an earlier fix that stopped that crash by
// happening to stay under DASM's own hard "bank not supported" ceiling, but
// still overflows the real 32K budget: 7*4096 + 8192 = 36864 > 32768) -
// confirmed directly this time by the compiled ROM's own 6507 program
// hitting a genuine CPU JAM (illegal-opcode hardware halt) a few hundred
// bytes into what should have been bank 1's own tiny "goto bank2" stub, from
// whatever got misplaced at the resulting bank-boundary overflow.
export const BANK_COUNT_BY_ROMSIZE = {'8k': 2, '16k': 4, '32k': 8, '64k': 16, 'dpcplus': 6};

export const bankSizeKeyFor = (config) => ((config && config.kernel) === 'dpcplus' ? 'dpcplus' : config && config.romSize);

// DPC+ permanently reserves bank 2 for the whole commongamelogic/main-loop
// body (see generateDpcPlusBankPreamble's own comment in generators/
// bbasic.js) - bank 2 is never part of the shared pool individual events/
// graphics/music/subroutines compete for there, unlike every other kernel
// (where that pool starts at bank 2, right after bank 1's own normal,
// roomy content). Passed as pickNextBank's own minBank param everywhere it's
// called.
const minRelocationBankFor = (config) => (bankSizeKeyFor(config) === 'dpcplus' ? 3 : 2);

// The bank every relocatable unit implicitly defaults to until it's
// explicitly moved elsewhere (see pickRelocationCandidate/
// estimateBank1Total/familyStillInBank1's own "no entry defaults to this"
// convention) - bank 2 for DPC+ (see generateDpcPlusBankPreamble's own
// comment: DPC+ physically compiles everything not individually relocated
// into bank 2, not bank 1), bank 1 for every other kernel.
const primaryBankFor = (config) => (bankSizeKeyFor(config) === 'dpcplus' ? 2 : 1);

// Graphics unit keys (see wrapRelocatableGraphics in generators/bbasic.js)
// are generated, code-facing identifiers ("background3", "player0default",
// "player1animation2"), not anything a user would recognize - this resolves
// one back to whatever the user actually named it (a background's  name,
// or an animation's  name), for the ROM capacity display's bank-contents
// listing only. No player number in the returned label itself - the caller
// already splits player0/player1 into their  separate lists (see
// computeBankContents below), so repeating it per-entry would be redundant.
// Falls back to the raw unit key if the name can't be resolved (e.g. the
// background/animation was since deleted but a stale relocation decision
// still references it - shouldn't happen in practice, since banks are
// re-derived fresh every build, but cheap to guard against).
const BACKGROUND_UNIT_RE = /^background(\d+)$/;
const PLAYER_ANIMATION_UNIT_RE = /^(player[01])animation(\d+)$/;
const PLAYER_DEFAULT_UNIT_RE = /^(player[01])default$/;
const resolveGraphicsUnitLabel = (unitKey) => {
  const backgroundMatch = BACKGROUND_UNIT_RE.exec(unitKey);
  if (backgroundMatch) {
    try {
      const {backgrounds} = processBackgroundStorageDefaults(useBackgroundsStorage());
      const background = backgrounds.find((bg) => `${bg.id}` === backgroundMatch[1]);
      if (background) return background.name || `Background ${backgroundMatch[1]}`;
    } catch (e) {
      console.error('Failed to resolve background name', e);
    }
    return unitKey;
  }
  const animationMatch = PLAYER_ANIMATION_UNIT_RE.exec(unitKey);
  if (animationMatch) {
    const [, , index] = animationMatch;
    try {
      const data = processPlayerAnimationsStorageDefaults(usePlayerAnimationsStorage());
      const animation = data.animations[Number(index)];
      return (animation && animation.name) || `Unnamed ${Number(index) + 1}`;
    } catch (e) {
      console.error('Failed to resolve animation name', e);
    }
    return unitKey;
  }
  const defaultMatch = PLAYER_DEFAULT_UNIT_RE.exec(unitKey);
  if (defaultMatch) return 'Default frame';
  return unitKey;
};

// Every song/pattern actually included in this build is baked directly into
// the single "musicEngine" relocatable unit's  payload (see
// wrapRelocatableMusic's call site in generators/bbasic/music.js) rather
// than tracked as its  relocatable unit or data table - there's no such
// thing as "this song is in bank 3 but that one is in bank 5", every song
// and pattern always shares musicEngine's one bank. This expands that single
// "musicEngine" entry into the actual song names (with each song's
// pattern count) it contains, for the ROM capacity display's bank-contents
// listing, rather than literally showing the code-facing "musicEngine" name.
// How many ROM bytes the data of a song takes: the note data of the pages that
// belong to it plus its sequence order and repeat tables. The instrument and
// envelope tables are shared by every song and the music engine's code is not
// counted, so this is the data alone.
const songDataBytes = (music, builtSong) => {
  let total = 0;
  Object.entries(music.channelPages || {}).forEach(([channel, pages]) => {
    const pageSongIds = (music.channelPageSongIds && music.channelPageSongIds[channel]) || [];
    pages.forEach((bytes, page) => {
      if (pageSongIds[page] === builtSong.songId) total += bytes.length;
    });
    const sequence = builtSong.sequenceStartPage && builtSong.sequenceStartPage[channel];
    if (sequence && builtSong.totalSteps > 1) total += sequence.length;
  });
  if (music.hasRepeats && builtSong.sequenceRepeatPacked && builtSong.totalSteps > 1) {
    total += builtSong.sequenceRepeatPacked.length;
  }
  return total;
};

const resolveMusicSongLabels = () => {
  const music = BlocklyBB.projectMusic;
  if (!music || !music.songs || !music.songs.length) return [];
  return music.songs.map((builtSong) => {
    const {songId} = builtSong;
    const song = findSongById(songId);
    const name = (song && song.name) || `Song ${songId}`;
    const patternCount = song ? (song.patterns || []).length : 0;
    const bytes = songDataBytes(music, builtSong);
    const details = [];
    if (patternCount) details.push(`${patternCount} pattern${patternCount === 1 ? '' : 's'}`);
    if (bytes) details.push(`${bytes.toLocaleString()} bytes`);
    return details.length ? `${name} (${details.join(', ')})` : name;
  });
};

// Snapshot of this build's  variable-pool usage (see letterVarsUsed/
// letterVarsAvailable/superchipVarsUsed/superchipVarsAvailable's  comment
// in generators/bbasic.js) for the ROM capacity display - both pools are
// filled fresh on every regenerateCode() call, so this only needs to read
// whatever the just-finished build already left on BlocklyBB, not recompute
// anything itself. superchip.available is 0 (not the full 29-slot budget)
// when Superchip RAM is off, matching how routeDevVar itself never touches
// that pool in that case either.
const computeVariableUsage = () => {
  const config = useConfigurationStorage().value || {};
  // The 12 SYSTEM_VARIABLES (player0frame, framecounter, etc. - see their
  // comment in generators/bbasic.js) are always dimmed, but land on a
  // DIFFERENT pool depending on Superchip: real letters when it's off, or
  // var0-var11 (a fixed region OUTSIDE letterVarsAvailable/
  // superchipVarsAvailable's  26-letter/32-slot totals, which only ever
  // described the competitive dev/user pool) when it's on. "Total Variables"
  // is meant to read as everything actually reserved out of whichever pool
  // it really lives in, so this folds systemVarCount into whichever side
  // System reserved is ACTUALLY occupying this build, rather than leaving it
  // out of both (the previous, confusing behavior this replaces).
  // A system variable the build left out (nothing but the template used it) takes no slot.
  const omittedSystemVars = BlocklyBB.omittedSystemVars || new Set();
  const keptSystemVariables = SYSTEM_VARIABLES.map((entry, i) => [...entry, i])
      .filter(([name]) => !omittedSystemVars.has(name) && !(BlocklyBB.displayRamVars && BlocklyBB.displayRamVars.has(name)));
  const systemVarCount = keptSystemVariables.length;
  return {
    letters: {
      used: (BlocklyBB.letterVarsUsed || 0) + (superchipOn(config) ? 0 : systemVarCount),
      available: BlocklyBB.letterVarsAvailable || 0,
    },
    superchip: {
      used: (BlocklyBB.superchipVarsUsed || 0) + (superchipOn(config) ? systemVarCount : 0),
      available: superchipOn(config) ? (BlocklyBB.superchipVarsAvailable || 0) + systemVarCount : 0,
    },
    // Superchip RAM's  SEPARATE read/write pool (r000-r127/w000-w127 -
    // see reserveDevVarRW's  comment in generators/bbasic.js) - a
    // completely different resource from the "letters"/"superchip" pools
    // above (those two compete for the SAME 48-byte-freed-playfield-plus-
    // 26-letter budget; this one is its  distinct 128-byte region, only
    // ever used for a small, hand-picked set of internal vars, never
    // offered to the user). available is 0 whenever Superchip itself is
    // off, or once pfres claims the whole 128 bytes (pfres=32) - same
    // "0 means not applicable, not broken" convention as superchip.available
    // above.
    superchipRw: {
      used: BlocklyBB.superchipRwUsed || 0,
      available: BlocklyBB.superchipRwAvailable || 0,
    },
    // DPC+'s own always-on bonus RAM pool (var0-var8, 9 slots - see
    // DPCPLUS_VAR_COUNT's own comment in generators/bbasic.js) - unlike
    // Superchip, there's no toggle for this; available is simply 0 whenever
    // kernel isn't DPC+, same "0 means not applicable" convention as the
    // other pools here.
    dpcPlus: {
      used: BlocklyBB.dpcPlusVarsUsed || 0,
      available: BlocklyBB.dpcPlusVarsAvailable || 0,
    },
    // User variables the build put in the display memory because the ordinary variable space ran out (DPC+ only).
    displayRam: {
      used: BlocklyBB.displayRamVars ? BlocklyBB.displayRamVars.size : 0,
    },
    // System variables (player0frame, newbackground, etc. - see
    // SYSTEM_VARIABLES' comment in generators/bbasic.js) are a SEPARATE,
    // always-unconditional set of "dim" lines - never routed through
    // routeDevVar/letterVarAssignments/superchipVarAssignments at all, since
    // they're not part of that competitive pool (every one of them exists on
    // every build, dev/user var count or not). Computed directly here, the
    // same "var${i}"-with-Superchip/literal-letter-otherwise rule
    // generateSystemDims itself uses, rather than threading a third array
    // through BlocklyBB, since it needs nothing from an actual compile -
    // just the current Superchip toggle.
    systemAssignments: keptSystemVariables.map(([name, letter, , i]) =>
      ({name, slot: superchipOn(config) ? `var${i}` : letter})),
    // Per-slot breakdown for the dynamic dev/user var pool (see bbasic.js's
    // letterVarAssignments/superchipVarAssignments comment) - which
    // actual name landed on which letter/var slot, for the ROM capacity
    // display's  expandable list.
    letterAssignments: BlocklyBB.letterVarAssignments || [],
    superchipAssignments: BlocklyBB.superchipVarAssignments || [],
    dpcPlusAssignments: BlocklyBB.dpcPlusVarAssignments || [],
    displayRamAssignments: BlocklyBB.displayRamVarAssignments || [],
    // Same per-slot breakdown, for Superchip's  separate r/w pool (see
    // reserveDevVarRW's  comment in generators/bbasic.js) - every entry
    // here always has isUserVariable: false (this pool is never offered to
    // the user), so it only ever shows up under the block/system list, not
    // the user-variable one.
    superchipRwAssignments: BlocklyBB.superchipRwAssignments || [],
  };
};

// Every graphics/event/music/subroutine unit's  current bank, grouped by
// bank instead of by unit (the shape getRelocationBanks/pickRelocationCandidate
// use) - built fresh after a successful build for the ROM capacity display,
// which wants "what's actually in bank N" for every bank, not just the ones
// something got reactively relocated INTO (getRelocationBanks'  maps only
// ever have entries for units that left bank 1 at all - a unit still sitting
// at its default only shows up here, in whichever bank's  list it falls
// into). BANK_COUNT_BY_ROMSIZE doubles as the Text Minikernel's  reserved
// bank number too (see KERNEL_BANK_BY_ROMSIZE's identical values and
// duplicated-on-purpose comment in generators/bbasic/text-minikernel.js) -
// always the single highest-numbered bank for the ROM's size.
const computeBankContents = (maxBanks, textMinikernelActive, titleScreenKernelActive) => {
  const banks = getRelocationBanks();
  const contents = {};
  for (let bank = 1; bank <= maxBanks; bank++) {
    contents[bank] = {
      events: [], backgrounds: [], player0Sprites: [], player1Sprites: [], music: [], subroutines: [],
      functions: [], dataTables: [], soundEffects: [], textMinikernel: false, titleScreenKernel: false,
      bankOverhead: false, fixed: [],
    };
  }
  // What is in the banks whatever the project has: the main loop sits in the main bank with the kernel's code, and DPC+ keeps its
  // kernel and driver in bank 1.
  const dpcPlus = (useConfigurationStorage().value || {}).kernel === 'dpcplus';
  if (dpcPlus) {
    if (contents[1]) contents[1].fixed.push('DPC+ kernel, driver, score digits and startup code');
    if (contents[2]) contents[2].fixed.push('Main game loop and common game logic');
  } else if (contents[1]) {
    contents[1].fixed.push('Main game loop and common game logic', 'Kernel, score digits and bank switching code');
  }
  const place = (list, names, bankMap, labelFn) => {
    names.forEach((name) => {
      const bank = bankMap[name] || BlocklyBB.primaryBank();
      if (contents[bank]) contents[bank][list].push(labelFn ? labelFn(name) : name);
    });
  };
  place('events', RELOCATABLE_EVENT_NAMES, banks.eventBanks || {});
  // Split by unit key shape (see resolveGraphicsUnitLabel's  regexes just
  // above) rather than lumping every graphics unit into one list - a
  // background and a player's  sprite frame/animation are different
  // enough kinds of content that a shared "Graphics" label was more
  // confusing than useful once a bank actually held both at once, and the
  // two players' sprites are kept in their  separate lists too rather
  // than sharing one (with a player number on each entry) for the same
  // reason.
  const graphicsKeys = BlocklyBB.getGraphicsUnitKeys();
  place('backgrounds', graphicsKeys.filter((key) => BACKGROUND_UNIT_RE.test(key)),
      banks.graphicsBanks || {}, resolveGraphicsUnitLabel);
  place('player0Sprites', graphicsKeys.filter((key) => key.startsWith('player0')),
      banks.graphicsBanks || {}, resolveGraphicsUnitLabel);
  place('player1Sprites', graphicsKeys.filter((key) => key.startsWith('player1')),
      banks.graphicsBanks || {}, resolveGraphicsUnitLabel);
  // Sound FX envelope-check asm + its  data tables (see
  // wrapRelocatableGraphics'  call site at the end of generateEnvelopeChecks
  // in generators/bbasic/soundfx.js) - shares the same graphics pool/bank map
  // as backgrounds/player sprites above (not a dedicated pool the way music
  // gets one), just filtered out into its  labeled list here for the same
  // "different enough kinds of content" reason those are split out too.
  place('soundEffects', graphicsKeys.filter((key) => key === 'soundfxEnvelopeChecks'),
      banks.graphicsBanks || {}, () => 'Sound envelope checks');
  BlocklyBB.getMusicUnitKeys().forEach((unitKey) => {
    const bank = (banks.musicBanks || {})[unitKey] || BlocklyBB.primaryBank();
    if (!contents[bank]) return;
    const labels = unitKey === 'musicEngine' ? resolveMusicSongLabels() : [];
    contents[bank].music.push(...(labels.length ? labels : [unitKey]));
  });
  // The Title Screen Kernel is listed by itself (below) instead of among the subroutines.
  const titleKernelBank = (banks.subroutineBanks || {})[TITLE_SCREEN_SUBROUTINE_NAME] || 1;
  place('subroutines', BlocklyBB.getSubroutineNames().filter((name) => name !== TITLE_SCREEN_SUBROUTINE_NAME),
      banks.subroutineBanks || {});
  // titleScreenKernelActive is captured at the start of the build, for the same reason as textMinikernelActive below.
  if (titleScreenKernelActive && contents[titleKernelBank]) {
    contents[titleKernelBank].titleScreenKernel = true;
  }
  // A function relocates as part "family" (see
  // computeFunctionFamilies) rather than entirely independently, but still
  // ends up with a real per-function entry in banks.functionBanks either
  // way (see setRelocationBank's  call sites in buildRom(), which iterate
  // every family member individually). Listed under its  label (not
  // lumped into Subroutines) so it's visible at a glance which bank a
  // function ended up in relative to whatever calls it - relevant since a
  // caller outside its family can't safely call a function pinned here
  // (function calls don't get a bank-jump tag the way gosub/goto do).
  place('functions', Object.keys(BlocklyBB.functions), banks.functionBanks || {});
  // Each table's  bank usage (see trackDataTableBank/generateDataTables in
  // generators/bbasic.js) - a table can end up with a physical copy in
  // several banks at once (every bank it's actually read from), unlike the
  // other kinds above which only ever live in one, so this pushes into
  // every bank it has a copy in rather than just one. A table nothing ever
  // read (no usage entry at all) still gets an implicit bank 1 copy,
  // matching generateDataTables'  fallback.
  const dataTablesData = BlocklyBB.getDataTablesData();
  const dataTableUsage = BlocklyBB.getDataTableBankUsage();
  ((dataTablesData && dataTablesData.dataTables) || [])
      .filter((table) => table.values && table.values.length)
      .forEach((table) => {
        // A table no block reads is not in the ROM, so it is not listed.
        const usage = dataTableUsage[table.id];
        const tableBanks = usage && usage.size ? [...usage] : [];
        tableBanks.forEach((bank) => {
          if (contents[bank]) contents[bank].dataTables.push(table.name || `Unnamed ${table.id}`);
        });
      });
  // textMinikernelActive is passed in by the caller (captured at the exact
  // moment THIS build's  regenerateCode() ran) rather than read fresh off
  // BlocklyBB.isTextMinikernelActive() here - this function runs well after
  // that, following the real async compile/assemble steps, and BlocklyBB is
  // a shared singleton reused across every workspaceToCode() call (see its
  // comment in generators/bbasic.js) - anything else touching it in the
  // meantime (e.g. the Actions tab's  live code preview,
  // ActionEditor.vue's  workspaceToCode call) can flip textMinikernelUsed
  // back before this ever reads it, silently dropping the Text Minikernel's
  // real bank-8-ish usage from the display - a real reported bug (the
  // top bank showing real used bytes with no "Text Minikernel" entry to
  // account for them).
  if (textMinikernelActive && contents[maxBanks]) {
    contents[maxBanks].textMinikernel = true;
    const textBank = BlocklyBB.textKernelBank();
    if (textBank && contents[textBank]) contents[textBank].textMinikernel = true;
  }
  // generateRelocatedSections (generators/bbasic.js) always declares this
  // exact top bank on a bankswitched, non-Text-Minikernel build, even with
  // nothing relocated into it, so DASM pads it to full size instead of
  // truncating the assembled binary - that costs real bytes (bB's
  // per-bank bankswitch entry code), but none of the categories above ever
  // account for it, so the top bank showed used space with an empty content
  // list whenever nothing else happened to be relocated there.
  if (!textMinikernelActive && maxBanks > 1 && contents[maxBanks]) {
    contents[maxBanks].bankOverhead = true;
  }
  return contents;
};

// Builds the "family" grouping every function (see function_define in
// generators/bbasic/function.js) and every function_call_statement wrapper
// subroutine (registerFunctionCallWrapper there) needs before either can be
// relocated safely: a bB function-call expression ("name(args)") has no
// bank-tag syntax (see codeReferencesAnyFunction's  comment in
// generators/bbasic.js), so a function and everything that reaches it
// through a plain VALUE-form call - another function's  body, or a
// wrapper subroutine's  body, both scanned here the same way
// codeReferencesAnyFunction does - must always land in the exact same bank
// as each other, whichever bank that turns out to be. Anything reaching a
// function through a wrapper's "gosub" (bank-taggable) is deliberately
// NOT part of this - only the wrapper itself joins the family, not whatever
// calls the wrapper, which stays free to relocate independently.
//
// Returns every function/wrapper in the project grouped into families, each
// {members: [{kind, name}, ...]} - kind is always 'functionBanks' (a real
// function) or 'subroutineBanks' (a wrapper subroutine, which physically
// lives in the same subroutines map/bucket as an ordinary user-authored one,
// see registerFunctionCallWrapper). Every function/wrapper appears in
// EXACTLY one family, even one nothing else calls and that calls nothing
// else itself (a size-1 family, trivially relocatable alone) - a plain
// connected-components pass (union-find) over the "calls" graph, not just
// direct pairs, so a chain (event-callable wrapper -> function A -> function
// B) still lands all three in one family together.
const computeFunctionFamilies = () => {
  const functionNames = BlocklyBB.getFunctionNames();
  const wrapperNames = [...(BlocklyBB.functionCallWrapperNames || [])];
  const nodeKind = new Map([
    ...functionNames.map((name) => [name, 'functionBanks']),
    ...wrapperNames.map((name) => [name, 'subroutineBanks']),
  ]);
  const codeOf = (name) => nodeKind.get(name) === 'functionBanks' ?
    (BlocklyBB.functions[name] || '') : (BlocklyBB.subroutines[name] || '');

  const parent = new Map([...nodeKind.keys()].map((name) => [name, name]));
  const find = (name) => {
    let root = name;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = name;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur);
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a, b) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent.set(rootA, rootB);
  };

  // A subroutine that a function gosubs and has to share a bank with it (a sprite pool's blocks inside a function): the function's family.
  Object.entries(BlocklyBB.functionHostedSubroutines || {}).forEach(([subroutine, host]) => {
    if (!BlocklyBB.subroutines[subroutine] || !nodeKind.has(host)) return;
    // (One that is a wrapper already is a node of its own: it is joined to the family of its host all the same.)
    if (!nodeKind.has(subroutine)) {
      nodeKind.set(subroutine, 'subroutineBanks');
      parent.set(subroutine, subroutine);
    }
    union(subroutine, host);
  });
  nodeKind.forEach((kind, name) => {
    const code = codeOf(name);
    functionNames.forEach((otherName) => {
      if (otherName === name) return;
      if (code.includes(`${otherName}(`)) union(name, otherName);
    });
  });

  const families = new Map();
  nodeKind.forEach((kind, name) => {
    const root = find(name);
    if (!families.has(root)) families.set(root, []);
    families.get(root).push({kind, name});
  });
  return [...families.values()].map((members) => ({members}));
};

// A function family's  combined estimated size - the sum of every
// member's  size estimate, since the whole family always relocates (or
// stays) together as one atomic unit.
const estimateFamilySize = (members) => members.reduce((sum, {kind, name}) =>
  sum + (kind === 'functionBanks' ?
    BlocklyBB.estimateFunctionSize(name) : BlocklyBB.estimateSubroutineSize(name)), 0);

// True only if EVERY member of the family is still at bank 1 in the given
// banks snapshot - a family only ever moves as a whole, so it's only a
// relocation candidate while none of its members have already been moved
// elsewhere (which, given every relocation always moves a whole family at
// once, really means none of them have - this is written per-member anyway
// so a family whose members haven't been touched yet, the common case,
// still reads correctly as bank 1 by the same "no entry defaults to 1"
// convention every other bank map in this file already uses).
const familyStillInBank1 = (members, banks, primaryBank) => {
  const primary = primaryBank || 1;
  return members.every(({kind, name}) => ((banks[kind] || {})[name] || primary) === primary);
};

// True if ANYTHING outside this family bare-calls one of its  function
// members directly - an ordinary user-authored subroutine (or an event)
// that references a function this way, WITHOUT itself being pulled into
// the family (computeFunctionFamilies only ever unions functions/wrapper
// subroutines together - an ordinary subroutine bare-calling one of them is
// invisible to it, on purpose: see pickRelocationCandidate's  comment on
// why THAT subroutine stays excluded from independent relocation, pinned to
// bank 1 forever). If such a caller exists, this family can never safely
// relocate anywhere else: a bare function call has no bank-tag syntax (same
// reason the family itself has to move as one atomic unit), so the moment
// the family leaves bank 1, that external, bank-1-pinned caller's  calls
// jump into whatever happens to be paged in at the family's old address
// instead - a real reported bug this way ("Auto: failed" in the emulator,
// confirmed directly: an ordinary subroutine bare-calling the exact same
// auto-generated dispatch functions a real Function's  body also called
// worked fine through the Function - itself a family member, always
// reached via a bank-tagged wrapper - but crashed the moment those same
// functions got relocated off bank 1 for unrelated reasons, since nothing
// previously checked for this from the FUNCTION's  side). Checked
// against every ordinary subroutine NOT already in this family, and every
// event - the same two "bare-calls a function" pools pickRelocationCandidate
// already excludes as STANDALONE candidates for the identical reason.
const familyHasExternalBareCaller = (members) => {
  const functionMemberNames = members.filter(({kind}) => kind === 'functionBanks').map(({name}) => name);
  if (!functionMemberNames.length) return false;
  const memberNames = new Set(members.map(({name}) => name));
  const referencesAnyMember = (code) => functionMemberNames.some((name) => code.includes(`${name}(`));
  const subroutineHit = BlocklyBB.getSubroutineNames()
      .filter((name) => !memberNames.has(name))
      .some((name) => referencesAnyMember(BlocklyBB.subroutines[name] || ''));
  if (subroutineHit) return true;
  return RELOCATABLE_EVENT_NAMES.some((name) => referencesAnyMember((BlocklyBB.gameEvents[name] || []).join('\n')));
};

// Largest-first, across every relocatable kind: relocating the biggest
// still-inline unit (event, graphics - a background, a player's default
// frame, or a single named animation, see wrapRelocatableGraphics - a
// user-defined subroutine, see getSubroutineBank in generators/bbasic.js -
// music, see wrapRelocatableMusic, kept in its  separate pool/config key
// from graphics - or a function "family", see computeFunctionFamilies)
// frees the most bank 1 space per attempt, minimizing how many rebuild
// cycles are needed. Must run right after a regenerateCode() call, while
// every kind's size estimate is still current - graphics/music unit keys
// and subroutine/function names are only known after that call too, since
// they're generated from the project's  content rather than fixed like
// the event names.
// (A unit that runs on every frame is not moved to free room in the main bank, only when the main bank has no other way to fit.)
const EVERY_FRAME = 3;
// The code that the main loop runs on every pass whatever the project has: the checks the sprites and the background ask for, and the animation code of the
// sprites of a pool, and the pool's steps, swaps and body, which run for each of its sprites that is shown, every frame.
const PER_PASS_NAMES = /^(_(pass_checks|fire_checks|seek_checks|lock_checks|inertia_checks|platformer_checks|bg_fade_checks|poolanim|poolstep|poolswap)|poolbody\d)/;
// The code a collision runs (a Bounce block's stage, Find playfield pixel): not every frame, but on the frames that already do the most (a hit, a bounce,
// what they set off), where a call into another bank is what makes the frame too long. Moved after the other subroutines.
const ON_COLLISION_NAMES = /^_(bouncestage_|bouncespr_|bouncepix|findpixel_)/;
const ON_COLLISION = 2.5;
// Who calls whom, made once for the code of a build (a build makes new tables, and the count of the entries is checked in case one is changed in place):
// calls: for each subroutine and function the names it calls (see calledNames); eventCalls: the same for each event; reached: the subroutines and functions that
// the main loop runs on every pass, the ones its events call except under a rare condition (an input, a collision, a random number, a block that runs once or every
// few frames), the ones those call in the same way in turn, and the per pass ones above. A call under a rare condition does not make its callee run on every pass,
// and weighs less in the layout (see planLayoutFromMeasurement).
let callCache = null;
const callGraph = () => {
  const subroutines = BlocklyBB.subroutines || {};
  const functions = BlocklyBB.functions || {};
  const events = BlocklyBB.gameEvents || {};
  const stamp = [subroutines, functions, events].map((table) => Object.keys(table).length).join('|');
  if (callCache && callCache.subroutines === subroutines && callCache.functions === functions && callCache.events === events && callCache.stamp === stamp) return callCache;
  const known = new Set([...Object.keys(subroutines), ...Object.keys(functions)]);
  const calls = new Map([...known].map((name) => [name, calledNames(subroutines[name] !== undefined ? subroutines[name] : functions[name], known)]));
  const eventCalls = new Map(Object.entries(events).map(([eventName, code]) => [eventName, calledNames(code.join('\n'), known)]));
  const reached = new Set();
  const queue = [];
  const add = (name) => {
    if (!reached.has(name)) {
      reached.add(name);
      queue.push(name);
    }
  };
  eventCalls.forEach((called, eventName) => {
    if (!RELOCATABLE_EVENT_NAMES.includes(eventName)) called.forEach((always, name) => always && add(name));
  });
  known.forEach((name) => PER_PASS_NAMES.test(name) && add(name));
  while (queue.length) calls.get(queue.pop()).forEach((always, name) => always && add(name));
  callCache = {subroutines, functions, events, stamp, calls, eventCalls, reached};
  return callCache;
};
// How often a unit runs, from 0 (a screen or a load that comes seldom) to EVERY_FRAME.
const unitRunFrequency = (kind, name) => {
  if (kind === 'eventBanks') return 0;
  if (kind === 'graphicsBanks') {
    if (/^soundfx/.test(name)) return EVERY_FRAME;
    return /animation\d+$/.test(name) ? 1 : 0;
  }
  if (kind === 'subroutineBanks') {
    if (/^_(pfbox|sprite_box|run_once_edge_reset)/.test(name)) return EVERY_FRAME;
    if (ON_COLLISION_NAMES.test(name)) return ON_COLLISION;
    // (The setup runs once, as the program starts: see PROGRAM_SETUP_NAME in generators/bbasic.js.)
    return /^(_background_load|_program_setup$)/.test(name) ? 0 : 2;
  }
  return 2;
};
// How often a unit is called on a pass, for the planner of the layout (which keeps what the main loop runs on every pass near the code that calls it): EVERY_FRAME
// for a unit with a part the main loop reaches by calls that are not under a condition (see callGraph), else what unitRunFrequency says. The moves of single units use unitRunFrequency.
const unitPassFrequency = (unit) => {
  if (unit.frequency === EVERY_FRAME || unit.kind === 'eventBanks' || unit.kind === 'graphicsBanks' || /^_background_load/.test(unit.name)) return unit.frequency;
  const {reached} = callGraph();
  return membersOf(unit).some((member) => reached.has(member.name)) ? EVERY_FRAME : unit.frequency;
};
// (`anywhere`: every unit that can move, wherever it is now and music too, for the planner of the bank layout.)
const relocationCandidates = (banks, hasReservedMusicBank, primaryBank, anywhere = false) => {
  const primary = primaryBank || 1;
  const here = (map, name) => anywhere || (map[name] || primary) === primary;
  const eventBanks = banks.eventBanks || {};
  const graphicsBanks = banks.graphicsBanks || {};
  const musicBanks = banks.musicBanks || {};
  const subroutineBanks = banks.subroutineBanks || {};
  const musicCandidates = BlocklyBB.getMusicUnitKeys()
      .filter((name) => here(musicBanks, name))
      .map((name) => ({kind: 'musicBanks', name, size: BlocklyBB.estimateMusicUnitSize(name)}));
  // Music still sitting in bank 1 jumps the queue whenever it has its
  // reserved bank waiting (see musicReservedBank) - moving it there is a
  // pure win with no downside, unlike graphics/events/subroutines, which
  // compete for space in whichever shared-pool bank they land in. Sorting
  // it in with everything else and picking by size alone only got to it
  // once music happened to be the single largest still-in-bank-1 unit -
  // confirmed directly as a real bug on a project with several sizeable
  // graphics units and one small music engine: bank 1 kept overflowing
  // (evicting graphics into an already-tight shared pool, sized as if only
  // 6 banks existed) while music's  reserved 7th bank sat completely
  // empty for all 64 relocation attempts, since nothing ever picked it.
  if (!anywhere && hasReservedMusicBank && musicCandidates.length) {
    return musicCandidates.sort((a, b) => b.size - a.size).slice(0, 1);
  }
  const candidates = [
    // Excludes anything that calls a bB function via a plain value-form
    // call (see codeReferencesAnyFunction's  comment in
    // generators/bbasic.js) - an ordinary event or user-authored subroutine
    // matching this stays pinned to bank 1 (the minimal fix for the exact
    // same "no bank-tag syntax" reason function families themselves need
    // to move together, confirmed directly: a real project's title_start
    // crashed in the emulator the moment it called ANY function while
    // relocated off bank 1). A function_call_statement WRAPPER subroutine
    // also matches this same check, but is deliberately NOT excluded here
    // for a different reason - it's picked up by the family-based
    // candidates below instead, never as an ordinary standalone subroutine.
    ...RELOCATABLE_EVENT_NAMES
        .filter((name) => here(eventBanks, name))
        .filter((name) => !BlocklyBB.codeReferencesAnyFunction((BlocklyBB.gameEvents[name] || []).join('\n')))
        .map((name) => ({kind: 'eventBanks', name, size: BlocklyBB.estimateEventSize(name)})),
    ...BlocklyBB.getGraphicsUnitKeys()
        .filter((name) => here(graphicsBanks, name))
        .map((name) => ({kind: 'graphicsBanks', name, size: BlocklyBB.estimateGraphicsUnitSize(name)})),
    ...musicCandidates,
    ...BlocklyBB.getSubroutineNames()
        .filter((name) => here(subroutineBanks, name))
        .filter((name) => !BlocklyBB.codeReferencesAnyFunction(BlocklyBB.subroutines[name] || ''))
        .filter((name) => !(BlocklyBB.functionHostedSubroutines || {})[name])
        // (A wrapper is part of a family, which moves as one: the animation code of a pool has no function call, so the test above does not leave it out.)
        .filter((name) => !(BlocklyBB.functionCallWrapperNames || new Set()).has(name))
        .filter((name) => !(BlocklyBB.pinnedSubroutines || new Set()).has(name))
        .map((name) => ({kind: 'subroutineBanks', name, size: BlocklyBB.estimateSubroutineSize(name)})),
    // Every function/wrapper "family" still entirely at bank 1 - relocated
    // as one atomic unit (see setRelocationBank's  call sites in
    // buildRom() below, which iterate candidate.members instead of a single
    // kind/name whenever this is present), sized as the sum of every
    // member's  estimate. Excludes any family an ordinary subroutine or
    // event bare-calls directly (see familyHasExternalBareCaller's
    // comment) - such a family can never safely leave bank 1 at all, so it's
    // not a candidate here any more than an ordinary function-referencing
    // subroutine/event is above.
    ...computeFunctionFamilies()
        .filter(({members}) => anywhere || familyStillInBank1(members, banks, primary))
        .filter(({members}) => !familyHasExternalBareCaller(members))
        .map(({members}) => ({
          kind: 'family',
          name: members.map((m) => m.name).join(', '),
          size: estimateFamilySize(members),
          members,
        })),
  ];
  // What leaves first is what runs least: a call into another bank costs 35-50 cycles through the bank trampolines. The events of the
  // title and game over screens, the loads of a background, and the pictures that are only loaded when an animation changes go first;
  // an animation's code, which the main bank steps past on most frames, and the other subroutines next; the subroutines that run on
  // every frame (the box checks, the edge reset) last. Within a group the largest goes first, to need the fewest rebuilds.
  candidates.forEach((unit) => {
    unit.frequency = unitRunFrequency(unit.kind, unit.name);
    unit.passFrequency = unitPassFrequency(unit);
  });
  return candidates.sort((a, b) => a.frequency - b.frequency || b.size - a.size);
};

// The subroutines and functions that the units call and no code outside the units does (not the main loop, an event that stays in the main bank, or a
// subroutine that cannot move), from the code of the build: such a unit costs nothing by itself away from the main bank, only by the calls of the
// units that call it (the edges of the plan), so it can go with them. Bricks' _pfbox_player0, called only by the box checks in bank 5, stayed in the main
// bank by the rating of a unit that runs every frame, and each frame the box checks made a call across banks to it. Null when the code is not known.
// The generated code of a part of a unit (an event, a subroutine or a function; graphics have no calls).
const unitBodyText = (kind, name) => (kind === 'eventBanks' ? (BlocklyBB.gameEvents[name] || []).join('\n') :
  kind === 'subroutineBanks' ? (BlocklyBB.subroutines || {})[name] || '' : kind === 'functionBanks' ? (BlocklyBB.functions || {})[name] || '' : '');
let unitOnlyCache = null;
const unitOnlyCalledNames = (code) => {
  if (!code) return null;
  if (unitOnlyCache && unitOnlyCache.code === code) return unitOnlyCache.names;
  const subroutines = BlocklyBB.subroutines || {};
  const functions = BlocklyBB.functions || {};
  const known = new Set([...Object.keys(subroutines), ...Object.keys(functions)]);
  const outside = callCounts(code, known);
  const inUnits = new Map();
  relocationCandidates(getRelocationBanks(), false, 1, true).forEach((unit) => membersOf(unit).forEach(({kind, name}) => {
    callCounts(unitBodyText(kind, name), known).forEach((count, called) => {
      inUnits.set(called, (inUnits.get(called) || 0) + count);
      outside.set(called, (outside.get(called) || 0) - count);
    });
  }));
  const names = new Set([...inUnits.keys()].filter((name) => outside.get(name) <= 0));
  unitOnlyCache = {code, names};
  return names;
};
// Whether every part of a unit is a subroutine or function that only units call (see unitOnlyCalledNames).
const calledOnlyByUnits = (unit, names) => !!names && membersOf(unit)
    .every(({kind, name}) => (kind === 'subroutineBanks' || kind === 'functionBanks') && names.has(name));

// The names the first label of a unit can have in the assembly (a label of code written in a bank has the scope "0." in front of it).
const unitEndLabels = (kind, name) => {
  const names = kind === 'eventBanks' ? [`${name}_end`] : kind === 'graphicsBanks' ? [`${name}_reloc_end`] : kind === 'subroutineBanks' ? [subroutineEndLabel(name)] : null;
  return names && names.flatMap((label) => [`0.${label}`, label]);
};
const unitLabels = (kind, name) => {
  const names = kind === 'eventBanks' ? [`${name}_begin`] : kind === 'graphicsBanks' ? [`${name}_reloc_entry`] : [name];
  return names.flatMap((label) => [`0.${label}`, label]);
};
const PLAN_WEIGHTS = [1, 4, 12, 80];
// The weight of a rating (ON_COLLISION, between 2 and EVERY_FRAME, weighs between theirs).
const planWeight = (frequency) => (frequency === ON_COLLISION ? 40 : PLAN_WEIGHTS[frequency] || 1);
const PLAN_MARGINS = [48, 24, 8];
const PLAN_ENTER_BYTES = 10;
// The bytes a call to another bank takes more than a call in the same bank: on DPC+ the return address and the target pushed, the bank and the jump to
// BS_goto (17 bytes, against a jsr of 3, see cheapBankJumps); on the standard kernel A and X are kept too (sta temp7 and four more, 24 bytes).
const PLAN_CALL_BYTES = 14;
const PLAN_CALL_BYTES_STANDARD = 21;
const MAX_PLAN_ATTEMPTS = 12;

// Plans the whole layout from what the assembler measured (see utils/bank-packer.js): the units go where they fit, the ones that run often stay in
// the main bank. Applies the moves it makes and returns them; {moves: [], deficit} when it found nothing to change (deficit: bytes short).
const planLayoutFromMeasurement = (measured, config, reservedMusicBank, maxBanks, textMinikernelActive, extraMargin, memory) => {
  const free = parseBankFree(measured.stdout);
  const primary = primaryBankFor(config);
  const lowest = minRelocationBankFor(config);
  // (On DPC+ the units of the top bank go in the Text Minikernel's section, after its code: see generateRelocatedSections.)
  const top = textMinikernelActive && bankSizeKeyFor(config) !== 'dpcplus' ? maxBanks - 1 : maxBanks;
  const bins = [];
  // (The main bank is below the lowest bank units are moved to, and takes units too.)
  for (let bank = Math.min(lowest, primary); bank <= top; bank++) {
    if (bank !== reservedMusicBank && free[bank] !== undefined) bins.push(bank);
  }
  if (!bins.includes(primary)) return null;
  const banksNow = getRelocationBanks();
  const candidates = relocationCandidates(banksNow, false, primary, true).filter((unit) => unit.kind !== 'musicBanks');
  const sizes = measureUnitSizes(measured.symbolmap, free, candidates.flatMap((unit) => membersOf(unit)
      .map((member) => ({key: `${member.kind}:${member.name}`, labels: unitLabels(member.kind, member.name), endLabels: unitEndLabels(member.kind, member.name),
        // (The bank the build put it in: a unit past the end of a bank that is over has the address of another bank's page.)
        bank: (banksNow[member.kind] || {})[member.name] || primary}))));
  const chars = (member) => estimatedUnitBytes(member.kind, member.name);
  // What is measured now is kept for the next layouts of this build: a unit that is not measured again (it has no label where it is now) keeps its size.
  // (Not a guess from the distance to the next label in the main bank, which has the code of the program between its units.)
  sizes.forEach((found, key) => {
    if (found.exact || found.bank !== primary) memory.set(key, found.size);
  });
  // How many times its estimate a kind of unit turns out to be, from the ones measured.
  const ratios = {};
  candidates.flatMap((unit) => membersOf(unit)).forEach((member) => {
    const known = memory.get(`${member.kind}:${member.name}`);
    if (known === undefined || !chars(member)) return;
    const entry = (ratios[member.kind] = ratios[member.kind] || {actual: 0, estimated: 0});
    entry.actual += known;
    entry.estimated += chars(member);
  });
  const ratioOf = (kind) => (ratios[kind] && ratios[kind].estimated > 200 ? ratios[kind].actual / ratios[kind].estimated : 2);
  let guessed = 0;
  const units = [];
  const unitOnly = unitOnlyCalledNames(measured.code);
  candidates.forEach((unit) => {
    const members = membersOf(unit);
    let size = 0;
    let bank = null;
    let settled = true;
    members.forEach((member) => {
      const key = `${member.kind}:${member.name}`;
      const found = sizes.get(key);
      if (found && bank === null) bank = found.bank;
      if (memory.has(key)) size += memory.get(key);
      else {
        size += chars(member) * ratioOf(member.kind);
        guessed++;
        settled = false;
      }
    });
    if (bank === null) bank = (banksNow[members[0].kind] || {})[members[0].name] || primary;
    if (!bins.includes(bank)) return;
    // (A unit only other units call costs what the calls cost, by the edges below.)
    const weight = calledOnlyByUnits(unit, unitOnly) ? 1 : planWeight(unit.passFrequency);
    units.push({key: `${unit.kind}:${unit.name}`, unit, bank, size, settled, frequency: unit.passFrequency, weight,
      // (The Title Screen Kernel of the standard kernel, which its documentation asks a bank to itself for, is not put in the main bank or with other units.)
      apart: bankSizeKeyFor(config) !== 'dpcplus' && unit.kind === 'subroutineBanks' && unit.name === TITLE_SCREEN_SUBROUTINE_NAME,
      // (The data tables are kept out of the main bank when it did not fit with them (dataTablesFirstBankOut): a far table's subroutine, the one with its
      // bytes after its return, is not put there.)
      notMain: !!BlocklyBB.dataTablesFirstBankOut && unit.kind === 'subroutineBanks' && !!(BlocklyBB.subroutineTrailers || {})[unit.name]});
  });
  // Which units call which (by the names of their parts in the code), each call with what it costs across banks: how often the less frequent of the two runs.
  const unitOfName = new Map();
  units.forEach(({key, unit}) => membersOf(unit).forEach(({kind, name}) => {
    if (kind === 'subroutineBanks' || kind === 'functionBanks') unitOfName.set(name, key);
  }));
  const frequencyOf = new Map(units.map(({key, frequency}) => [key, frequency]));
  const graph = callGraph();
  const edges = new Map();
  units.forEach(({key, unit}) => membersOf(unit).forEach(({kind, name}) => {
    (kind === 'eventBanks' ? graph.eventCalls : graph.calls).get(name)?.forEach((always, calledName) => {
      const callee = unitOfName.get(calledName);
      if (!callee || callee === key) return;
      // A call under a rare condition is made less often than the code that makes it runs (a collision's code, under its collision, keeps the rating it has).
      const weight = planWeight(Math.min(frequencyOf.get(key), frequencyOf.get(callee), always ? EVERY_FRAME : ON_COLLISION));
      const pair = [key, callee].sort().join('|');
      if (!edges.has(pair) || edges.get(pair).weight < weight) edges.set(pair, {a: key, b: callee, weight});
    });
  }));
  // The calls written in the code to the subroutines of the units, from each unit and from the code that stays in the main bank, counted: a call to a
  // unit in another bank takes more bytes than one in the same bank, in the bank of the code that makes it (see planBankPacking). Without them the
  // plan moved a unit out of the main bank and the main bank's calls to it grew: Bricks' main bank stayed about 300 bytes over, plan after plan.
  const callSites = [];
  if (measured.code) {
    const known = new Set(unitOfName.keys());
    const fromUnits = new Map();
    units.forEach(({key, unit}) => membersOf(unit).forEach(({kind, name}) => callCounts(unitBodyText(kind, name), known).forEach((count, calledName) => {
      fromUnits.set(calledName, (fromUnits.get(calledName) || 0) + count);
      if (unitOfName.get(calledName) !== key) callSites.push({from: key, to: unitOfName.get(calledName), count});
    })));
    callCounts(measured.code, known).forEach((count, calledName) => {
      const fixed = count - (fromUnits.get(calledName) || 0);
      if (fixed > 0) callSites.push({from: null, to: unitOfName.get(calledName), count: fixed});
    });
  }
  let result = null;
  for (const margin of PLAN_MARGINS) {
    result = planBankPacking({units, banks: bins, free, primary, margin: margin + extraMargin, enterBytes: PLAN_ENTER_BYTES, edges: [...edges.values()],
      callSites, callBytes: bankSizeKeyFor(config) === 'dpcplus' ? PLAN_CALL_BYTES : PLAN_CALL_BYTES_STANDARD});
    if (result.feasible) break;
  }
  const moves = [];
  units.forEach(({key, unit, bank}) => {
    const target = result.assignment.get(key);
    if (target === bank) return;
    membersOf(unit).forEach(({kind, name}) => setRelocationBank(kind, name, target));
    moves.push({kind: unit.kind, name: unit.name, bank: target, members: unit.members});
  });
  // A unit measured bigger than the room any bank but the main one has for units (its free bytes and the units in it now): no layout fits it.
  const roomOf = {};
  bins.forEach((bank) => (roomOf[bank] = free[bank]));
  units.forEach(({bank, size}) => (roomOf[bank] += size));
  const room = Math.max(...bins.filter((bank) => bank !== primary).map((bank) => roomOf[bank]));
  const tooBig = units.filter(({settled, size}) => settled && size > room).map(({unit, size}) => ({unit, size: Math.round(size)}));
  return {moves, deficit: result.deficit, feasible: result.feasible, guessed, free, unitCount: units.length, tooBig, room};
};

const pickRelocationCandidate = (banks, hasReservedMusicBank, primaryBank) =>
  relocationCandidates(banks, hasReservedMusicBank, primaryBank)[0] || null;

// A unit that runs on every frame and is in another bank, and fits in the free bytes the main bank measured in the last good build: the
// largest one that does. Each call into another bank takes 35 to 50 cycles, which the relocation of the first attempts (it moves what is
// biggest, by estimates) can cost for no reason once the main bank turns out to have room. Null when none fits.
const pickPullBackMove = (capacity, config, banks, tried, unitOnly) => {
  const primary = primaryBankFor(config);
  const mainBank = capacity && capacity.perBank && capacity.perBank[primary - 1];
  if (!mainBank) return null;
  const found = [];
  // (Not a subroutine of a family, a hosted one or a wrapper: the calls between the members of a family are plain ones, so a member moved alone is called
  // in the wrong bank. Platformer Example's _sprite_box_checks, pulled back without the _pass_checks that calls it, ran another bank's bytes and reset the
  // game. The planner moves a family as one: see planLayoutFromMeasurement.)
  const inFamily = (kind, name) => kind === 'subroutineBanks' && (!!(BlocklyBB.functionHostedSubroutines || {})[name] ||
    (BlocklyBB.functionCallWrapperNames || new Set()).has(name));
  ['eventBanks', 'graphicsBanks', 'subroutineBanks'].forEach((kind) => {
    Object.entries(banks[kind] || {}).forEach(([name, bank]) => {
      // (Nor one only units call: it goes with them, see unitOnlyCalledNames.)
      if (bank === primary || tried.has(`pull:${kind}:${name}`) || unitRunFrequency(kind, name) < EVERY_FRAME || inFamily(kind, name) ||
        calledOnlyByUnits({kind, name}, unitOnly)) return;
      const need = estimatedUnitBytes(kind, name) * SQUEEZE_MARGIN;
      if (need <= mainBank.freeBytes) found.push({kind, name, bank, need});
    });
  });
  found.sort((a, b) => b.need - a.need);
  return found[0] || null;
};

// The single highest-numbered available bank (excluding the Text
// Minikernel's  reserved top bank, same as pickNextBank below) is set
// aside for music units specifically, rather than sharing the same pool
// backgrounds/animations/events pack into - see pickNextBank's  comment
// for why a dedicated reservation was tried and reverted once before,
// and generateMusicChecks/generatePlaySong's  comments for why music's
// size can vary a lot build to build in a way fixed content can't.
// Reverting that revert here, at the user's  explicit request, after a
// real project demonstrated the earlier "shared pool" reasoning's
// tradeoff cuts the other way just as easily: a project that's ALREADY
// packed every other bank tight leaves music with nowhere to fit at all
// otherwise, which is worse than dedicating it a bank up front. Returns null
// if there aren't enough banks to spare one just for music (need at least
// one bank left over for the shared graphics/events pool too).
const musicReservedBank = (maxBanks, textMinikernelActive, minBank) => {
  // A project without music has nothing to keep there: the bank joins the shared pool.
  if (!BlocklyBB.getMusicUnitKeys().length) return null;
  const lowestBank = minBank || 2;
  let highestBank = textMinikernelActive ? maxBanks - 1 : maxBanks;
  // The Text Minikernel's drawing code and messages are in the bank below the kernel's (textKernelBank), which is the one the line
  // above lands on: music there shares 4 KB with the text, and a song and its engine did not fit in what is left of it.
  if (textMinikernelActive && highestBank === BlocklyBB.textKernelBank()) highestBank--;
  return highestBank - lowestBank >= 1 ? highestBank : null;
};

// About how many bytes of 6502 code a character of the generated source turns into, measured on a real project (the generated text
// has long labels and comments, and an animation's text is mostly the graphics, which go to the graphics bank, not the code).
const COMPILED_BYTES_PER_EVENT_CHAR = 0.3;
const BANK_FULL_ESTIMATE = 3500;
const BANK_PACK_ESTIMATE = 2800;
const SQUEEZE_MARGIN = 1.3;
const MAX_SQUEEZE_ATTEMPTS = 12;
const COMPILED_BYTES_PER_GRAPHICS_CHAR = 0.09;
const COMPILED_BYTES_PER_SUBROUTINE_CHAR = 0.22;

// The bytes a character of a unit's generated source turns into, by the kind of unit (a music unit's estimate is in bytes already).
const bytesPerChar = (kind) => (kind === 'eventBanks' ? COMPILED_BYTES_PER_EVENT_CHAR : kind === 'graphicsBanks' ? COMPILED_BYTES_PER_GRAPHICS_CHAR :
  kind === 'musicBanks' ? 1 : COMPILED_BYTES_PER_SUBROUTINE_CHAR);
// The length of a unit's generated source (see the estimate functions of generators/bbasic.js), and the bytes that is guessed to compile to.
const unitSourceSize = (kind, name) => (kind === 'eventBanks' ? BlocklyBB.estimateEventSize(name) : kind === 'graphicsBanks' ? BlocklyBB.estimateGraphicsUnitSize(name) :
  kind === 'musicBanks' ? BlocklyBB.estimateMusicUnitSize(name) : kind === 'functionBanks' ? BlocklyBB.estimateFunctionSize(name) : BlocklyBB.estimateSubroutineSize(name));
const estimatedUnitBytes = (kind, name) => unitSourceSize(kind, name) * bytesPerChar(kind);
// The parts of a relocation candidate: the members of a family, else the unit itself.
const membersOf = (unit) => unit.members || [{kind: unit.kind, name: unit.name}];

// About how many bytes of code each bank holds, from the units the banks object puts there.
const estimateBankBytes = (banks) => {
  const bytes = {};
  ['eventBanks', 'graphicsBanks', 'subroutineBanks', 'functionBanks'].forEach((kind) => Object.entries(banks[kind] || {}).forEach(([name, bank]) => {
    bytes[bank] = (bytes[bank] || 0) + estimatedUnitBytes(kind, name);
  }));
  return bytes;
};

// Spreads relocated units (events, graphics, and subroutines together, since
// they share the same physical banks) across every available bank rather
// than piling them all into one - picks whichever bank (2..maxBanks, minus
// excludeBank - see musicReservedBank above) currently holds the fewest
// relocated units, ties broken toward the lowest bank number.
//
// Two other strategies were each tried and reverted here in the same
// session: balancing by a summed source-length estimate (see
// estimateEventSize/estimateGraphicsUnitSize's  comments on why that
// doesn't reliably track compiled bytes), and always packing into the
// lowest-numbered bank with no balancing at all. The latter failed hard on a
// real project: it crammed 20+ units into bank 2 alone before ever trying
// bank 3, bank 2 genuinely overflowed, and the fallback below (which only
// ever reconsiders the MOST RECENTLY relocated unit) kept cycling whichever
// unit happened to be last through every other bank - never addressing the
// real problem, since DASM only ever reports ONE overflowing segment at a
// time and there's no way from its error message alone to confirm THAT was
// actually the segment (bank) responsible. Spreading by count avoids ever
// concentrating that much untested content in one bank in the first place -
// it doesn't know any better than the size estimate did whether a given
// bank is ACTUALLY full, but bounding how much accumulates in any one bank
// before compiling bounds how bad a wrong guess can be.
// extraExcluded (a Set, e.g. a unit's  already-tried banks in the
// stuckBank fallback below) is additional to excludeBank (always the
// reserved music bank, if any) - kept as a separate param rather than
// folded into one exclusion set since excludeBank alone is the common case
// every other caller uses.
// excludeBanks is a HARD exclusion - always the reserved music bank (never
// a valid target for non-music content at all) and, from the stuckBank
// fallback's  call site, every bank already tried for THIS unit
// (including its  current bank - moving a unit to the bank it's already
// in is a pure no-op that still counts as an attempt). A SOFT version of
// this (a large penalty added to an already-tried bank's tally instead of
// excluding it outright) was tried and reverted here: it fixed the
// "permanently out of options" dead-end below by letting a previously-tried
// bank stay pickable as a last resort, but introduced a different, equally
// real bug - once two or more banks were EQUALLY penalized, the tie-break
// (still just "fewest current occupants") could alternate a unit back and
// forth between exactly two of them forever, each move flipping which one
// currently has fewer occupants - confirmed directly on a real project (one
// event alternating between the same two banks, ~19 times, zero net
// progress). Hard exclusion doesn't have that failure mode (a bank, once
// tried, is simply never offered again), so the "ran out of every bank"
// case is instead handled at the stuckBank fallback's  call site by
// clearing that one unit's  tried-set and giving it a fresh attempt,
// rather than by softening the exclusion here.
const pickNextBank = (banks, maxBanks, textMinikernelActive, excludeBanks, minBank, unitKinds, primaryBank, unitBytes) => {
  const lowestBank = minBank || 2;
  // A unit of a known size goes to a bank that is known to have room for it (the one with the most room), before the estimates of how full the banks are
  // are looked at.
  if (unitBytes && Object.keys(knownFree).length) {
    const top = textMinikernelActive ? maxBanks - 1 : maxBanks;
    const titleBank = (banks.subroutineBanks || {})[TITLE_SCREEN_SUBROUTINE_NAME];
    const fitting = [];
    // (The main bank too, below the lowest bank of the others, when the assembler says it has room: in an 8K ROM it is the only other bank, and the units
    // moved out of it all at once, by estimates, could not come back when the bank they went to was then over.)
    const fitBanks = [...(primaryBank && primaryBank < lowestBank ? [primaryBank] : []), ...Array.from({length: Math.max(0, top - lowestBank + 1)}, (_, i) => lowestBank + i)];
    for (const bank of fitBanks) {
      if ((excludeBanks && excludeBanks.has(bank)) || (bank === titleBank && !titleBankLastResort)) continue;
      if (knownFree[bank] !== undefined && knownFree[bank] >= unitBytes * FIT_MARGIN_RATIO + FIT_MARGIN_BYTES) fitting.push(bank);
    }
    if (fitting.length) return fitting.reduce((best, bank) => (knownFree[bank] > knownFree[best] ? bank : best));
    // None of the banks with a known room has enough: only the banks that are not known (not reported yet) are left to try.
    const tooSmall = Object.keys(knownFree).map(Number).filter((bank) => knownFree[bank] < unitBytes * FIT_MARGIN_RATIO + FIT_MARGIN_BYTES);
    excludeBanks = new Set([...(excludeBanks || []), ...tooSmall]);
  }
  // Nothing else goes in the bank the Title Screen Kernel is in (its documentation asks for a bank to itself, and the title screen's
  // graphics take most of it) - unless that leaves no bank at all.
  const titleKernelBank = (banks.subroutineBanks || {})[TITLE_SCREEN_SUBROUTINE_NAME];
  if (titleBankLastResort && titleKernelBank >= lowestBank && !(excludeBanks && excludeBanks.has(titleKernelBank))) {
    // The bank that has the most room, by what the assembler reported (the kernel's bank included).
    const roomiest = Object.keys(lastSpaceLeft).map(Number)
        .filter((bank) => bank >= lowestBank && bank <= (textMinikernelActive ? maxBanks - 1 : maxBanks) && !(excludeBanks && excludeBanks.has(bank)))
        .reduce((best, bank) => (best === null || lastSpaceLeft[bank] > lastSpaceLeft[best] ? bank : best), null);
    if (roomiest !== null && lastSpaceLeft[roomiest] >= TITLE_BANK_MIN_ROOM) return roomiest;
  }
  if (!titleBankLastResort && titleKernelBank >= lowestBank && !(excludeBanks && excludeBanks.has(titleKernelBank))) {
    const avoided = pickNextBank(banks, maxBanks, textMinikernelActive,
        new Set([...(excludeBanks || []), titleKernelBank]), minBank, null, primaryBank);
    if (avoided) return avoided;
  }
  const highestBank = textMinikernelActive ? maxBanks - 1 : maxBanks;
  if (highestBank < lowestBank) return null;
  const counts = {};
  for (let bank = lowestBank; bank <= highestBank; bank++) {
    if (excludeBanks && excludeBanks.has(bank)) continue;
    counts[bank] = 0;
  }
  if (!Object.keys(counts).length) return null;
  // The banks are filled by about how many bytes each holds, not by how many units: one subroutine can be bigger than all the
  // animations and backgrounds together.
  const bytes = estimateBankBytes(banks);
  Object.keys(counts).forEach((bank) => {
    counts[bank] = bytes[bank] || 0;
  });
  // Units go to as few banks as possible: every bank that holds code also holds a copy of the data tables that code reads and its
  // bank switching code, so spreading units over every bank takes more room than filling one bank before starting the next.
  const roomy = Object.keys(counts).map(Number).filter((bank) => counts[bank] < BANK_PACK_ESTIMATE);
  const lightest = roomy.length ?
    roomy.reduce((best, bank) => counts[bank] > counts[best] ? bank : best) :
    Object.keys(counts).map(Number).reduce((best, bank) => counts[bank] < counts[best] ? bank : best);
  // The main bank is only a place to put a unit when every other bank is about full (the estimates leave out what each bank holds
  // besides units, a copy of the data tables its code reads and the bank switching code, so a bank is called full a little early).
  if (primaryBank && !(excludeBanks && excludeBanks.has(primaryBank)) && counts[lightest] >= BANK_FULL_ESTIMATE) return primaryBank;
  return lightest;
};

// Safety cap on relocation attempts, not a real limit on how many units
// exist: every attempt either moves one previously-still-bank-1 unit out (so
// it's never picked again) or gives up, and the total number of relocatable
// units (fixed events plus however many backgrounds/animations the project
// defines) realistically never approaches this.
const MAX_RELOCATION_ATTEMPTS = 64;

/**
 * Compiles the current project into a ROM and loads it into the emulator.
 * If it doesn't fit in bank 1, automatically relocates the largest
 * still-inline relocatable unit - an event, a background, a player's default
 * frame, or a single named animation - into whichever available bank
 * currently holds the fewest relocated units, and retries - repeating until
 * it fits, every relocatable unit has been tried, or every bank the ROM size
 * provides is in use.
 * @return {!Promise<boolean>} Whether the ROM was built.
 */
const SCREENSHOT_DELAY_MS = 1500;

// The most that fits in the bank of the Titlescreen Kernel (see titleScreenOverflowHint).
export const TITLE_BANK_USABLE_BYTES = 3956;
// The compact title screen: the 48x2 graphics share one setup routine and a list of row colors of one color is one byte.
const setTitleCompact = (on) => {
  BlocklyBB.titleShareSetup = on;
  setTitleCompactColors(on);
};
const titleScreenHas48x2Graphic = () => {
  try {
    return (useTitleScreenStorage().value.screens || []).some((screen) => (screen.cards || []).some((card) => card.type === '48x2' && !card.hidden));
  } catch (e) {
    return false;
  }
};
// The title screen that needed the shared setup when the build was tried without it (kept for the session, so the next build of the same
// title screen starts compact instead of working through the relocations that cannot fit it first).
let compactTitleSignature = null;
const titleScreenSignature = () => {
  try {
    return JSON.stringify(useTitleScreenStorage().value.screens || []);
  } catch (e) {
    return null;
  }
};
// With a title screen that has 48x2 graphics, a build that has moved the Titlescreen Kernel this many times and still overflows another
// bank will not fit without the shared setup: the build stops there and is tried again compact (each attempt takes about half a second).
const TITLE_COMPACT_GIVE_UP_ATTEMPTS = 6;
const titleScreenNeedsSharedSetup = () => {
  if (!titleScreenHas48x2Graphic()) return false;
  try {
    return estimateTitleScreenGraphicsBytes(useTitleScreenStorage()) + estimateTitleScreenKernelCodeBytes() > TITLE_BANK_USABLE_BYTES;
  } catch (e) {
    return false;
  }
};

// Whether the last good build laid the title screen out compact (also when the build went compact only after failing without it, because the
// banks were short as a whole, which no estimate knows ahead): the Title tab's byte numbers follow it until the next build.
const lastBuildTitleCompact = ref(false);
export const useLastBuildTitleCompact = () => lastBuildTitleCompact;

// The title screen's code for the Title tab's total, from the parts measured in a build (p6_ball3's symbols): the driver (vertical sync, the
// pages, the end of the screen, the text call) about 230 bytes; for 48x2 graphics one drawing loop for all of them (48x2_X_kernel.asm) 378
// with the loop for one color graphics, 122 more for the ball, about 75 a kernel copy, and on DPC+ about 420 more for two-tone ones (the
// 48x2_T kernel); for 48x1 graphics one loop (48x1_X_kernel.asm) 123 and about 68 a copy; a 96x2 copy has a loop in it, about 195; the Player
// kernel about 273. (The build's choice of the compact layout keeps estimateTitleScreenKernelCodeBytes, so builds are not changed by this.)
const titleKernelCodeBytesFromCards = () => {
  const config = useConfigurationStorage().value || {};
  let cards = [];
  try {
    cards = processTitleScreenStorageForBuild(useTitleScreenStorage()).screens.flatMap((screen) => (screen.cards || []).filter((card) => !card.hidden));
  } catch (e) {
    // (No title screen storage: the driver only.)
  }
  const copies = {};
  titleKernelKeysOfCards().forEach((key) => {
    const type = key.replace(/_\d+$/, '');
    copies[type] = (copies[type] || 0) + 1;
  });
  const doubleLine48 = cards.filter((card) => card.type === '48x2');
  let bytes = 230;
  if (copies['48x2']) {
    bytes += 174 + (doubleLine48.some((card) => (titleCardTypeInfo(card) || {}).singleColor) ? 204 : 0) + copies['48x2'] * 75;
    if (doubleLine48.some(titleCardHasBall)) bytes += 122;
    if (config.kernel === 'dpcplus' && !isPxe(config) && doubleLine48.some((card) => card.twoTone)) bytes += 420;
    // (Measured over the projects of tests/projects: a two-tone graphic about 320 more, its code and data; with every 48x2 graphic of one color
    // about 150 less.)
    bytes += doubleLine48.filter((card) => card.twoTone && !isPxe(config)).length * 320;
    if (doubleLine48.every((card) => (titleCardTypeInfo(card) || {}).singleColor)) bytes -= 150;
  }
  if (copies['48x1']) bytes += 123 + copies['48x1'] * 68;
  bytes += (copies['96x2'] || 0) * 195;
  if (cards.some((card) => card.type === 'player')) bytes += 273;
  return bytes;
};
// What decides the title screen's code: the kernel, and for each page the kinds of graphics on it. The code a build measured is used for the
// total while this stays the same.
const titleKernelSignature = () => {
  const config = useConfigurationStorage().value || {};
  try {
    return JSON.stringify([config.kernel || '', isPxe(config), processTitleScreenStorageForBuild(useTitleScreenStorage()).screens
        .map((screen) => (screen.cards || []).filter((card) => !card.hidden).map((card) => [card.type, !!(titleCardTypeInfo(card) || {}).singleColor,
          !!card.twoTone, titleCardHasBall(card), (card.frames || []).length, card.textId ?? null]))]);
  } catch (e) {
    return null;
  }
};
// The title screen's code as the last build measured it: its total less its graphics (estimated as that build laid them out, so a difference
// between the graphics' estimate and their bytes is in it too), with the signature it was built with.
let lastTitleCodeMeasure = null;
const measureTitleCode = (totalBytes, compact) => {
  lastTitleCodeMeasure = typeof totalBytes === 'number' ?
    {signature: titleKernelSignature(), bytes: totalBytes - estimateTitleScreenGraphicsBytes(useTitleScreenStorage(), !!compact)} : null;
};

// The Title tab's total before a build: every page's graphics laid out as the next build will (compact or not) and the code of the kernels
// and the driver (as the last build measured it when the kinds of graphics are the same, see titleKernelSignature).
export const estimateTitleScreenTotalBytes = (compact) => {
  const signature = titleKernelSignature();
  const code = lastTitleCodeMeasure && signature !== null && lastTitleCodeMeasure.signature === signature ? lastTitleCodeMeasure.bytes :
    titleKernelCodeBytesFromCards();
  return estimateTitleScreenGraphicsBytes(useTitleScreenStorage(), !!compact) + code;
};

// Whether the next build starts with the compact title screen: the estimate of the title screen laid out in full is over its bank, or this
// title screen needed it in an earlier build of the session. (The estimate is worked out with the one byte lists off whatever the last build
// used, so the answer does not change with the last build. Also read by the Title tab, whose byte numbers follow the layout the build will use.)
export const titleScreenBuildsCompact = (signature = titleScreenSignature()) => {
  if (!titleScreenHas48x2Graphic()) return false;
  if (signature !== null && signature === compactTitleSignature) return true;
  return withTitleCompactColors(false, () => titleScreenNeedsSharedSetup());
};

// Set by the Cancel button while a build runs: the build stops before its next attempt (an attempt is one synchronous run of the compiler,
// which cannot be stopped in the middle, and the page cannot react to a click while it runs; the click is handled between the attempts).
let buildCancelRequested = false;
export const cancelBuild = () => {
  if (!buildInProgress.value || buildCancelRequested) return;
  buildCancelRequested = true;
  appendCompileLog('Cancelling: the build stops when the compile that is running ends.', 'stage');
};

export const buildRom = async () => {
  // See buildInProgress's comment above - a title screen preview build
  // running concurrently with this one corrupted a real build's output
  // before this guard existed.
  if (buildInProgress.value) {
    appendCompileLog('Another build is already in progress - try again once it finishes.', 'error');
    return false;
  }
  buildInProgress.value = true;
  buildCancelRequested = false;
  setEmulatorPaused(true);
  const screenshotRef = useLastBuildScreenshot();
  screenshotRef.value = null;
  // An Atari 7800 project is built with 7800basic instead (see hooks/rom-7800.js).
  if (is7800(useConfigurationStorage().value)) {
    try {
      return await build7800Rom(withGeneratorWarnings7800(generate7800Code), () => B7800.graphicFiles || {});
    } finally {
      buildInProgress.value = false;
      setEmulatorPaused(false);
    }
  }
  try {
    // A title screen too big for its bank has its 48x2 graphics share one setup routine (about 50 bytes less for each, but each
    // graphic starts up to a line lower: see 48x2_S_kernel.asm). It is used when the title screen cannot fit without it: when the
    // estimate of its size is already over, or when the build fails and there are graphics to share.
    const signature = titleScreenSignature();
    setTitleCompact(titleScreenBuildsCompact(signature));
    let built = await buildRomInner();
    if (!built && !buildCancelRequested && !BlocklyBB.titleShareSetup && titleScreenHas48x2Graphic()) {
      setTitleCompact(true);
      built = await buildRomInner();
      if (built) compactTitleSignature = signature;
    }
    // (Code made as one family of subroutines did not fit the banks: it is made again with its parts called one by one, the main loop's checks first, then the
    // routines that run a Sprite pool for each of its sprites too. A build that failed for another reason is not made again.)
    const familyKnobs = [];
    try {
      for (const [used, off] of [['combinedChecksUsed', 'combineChecksOff'], ['poolStepsUsed', 'poolStepsOff'], ['spillPoolUsed', 'spillPoolOff']]) {
        if (built || buildCancelRequested || !lastBuildFailedForFit || !BlocklyBB[used]) continue;
        familyKnobs.push(off);
        familyKnobs.forEach((knob) => {
          BlocklyBB[knob] = true;
        });
        built = await buildRomInner();
      }
    } finally {
      familyKnobs.forEach((knob) => {
        BlocklyBB[knob] = false;
      });
    }
    // Grabbed once the game has been running a moment, so the picture shows
    // the game rather than a blank first frame.
    if (built) {
      window.setTimeout(() => {
        const shot = captureEmulatorScreenshot();
        if (shot) screenshotRef.value = shot.toDataURL('image/png');
      }, SCREENSHOT_DELAY_MS);
    }
    if (built) lastBuildTitleCompact.value = !!BlocklyBB.titleShareSetup;
    return built;
  } finally {
    setTitleCompact(false);
    buildInProgress.value = false;
    setEmulatorPaused(false);
  }
};

// Whether the last build failed because the code does not fit the banks (the one failure a different way of making the code can put right).
let lastBuildFailedForFit = false;
// The two score layouts' minikernels (batari's files, see generators/bbasic/score-layout.js) go in the kernel's bank like the text minikernel: the Score tab's layout
// and the ones Set score layout blocks name. With several, each file's labels get the layout's name (generateTextMinikernel adds the dispatcher).
const addScoreLayoutFiles = async (siblingFiles, generator) => {
  const keys = generator.stdScoreLayoutKeys();
  for (const key of keys) {
    const file = scoreLayoutFileOf(key);
    let text = key === 'normal' ?
      scoreNormalMinikernelFrom(await fetch('bb19/includes/std_kernel.asm').then((response) => response.text())) :
      withScoreBarLines(await fetch(`bb19/score-minikernel/${file}`).then((response) => response.text()), key);
    if (keys.length > 1) text = withScoreLayoutLabels(text, key);
    siblingFiles[file] = withScoreLayoutBkColor(text, generator);
  }
};

// The Text Minikernel's files when the build has text (a copy: the cached object is shared, and the build changes some of the files), with the colors of
// the lines of text on the standard kernel (see withTextLineColors12b). showScore: whether the build shows the score; squish: the Squish score loop.
const textMinikernelSiblingFiles = async (showScore, squish) => {
  if (!BlocklyBB.isTextMinikernelActive()) return {};
  const config = useConfigurationStorage().value || {};
  const files = {...(config.kernel === 'dpcplus' ? await getDpcPlusTextMinikernelSiblingFiles(BlocklyBB.isTextRow2Used(), !!BlocklyBB.textScrollCursorUsed,
      (showScore ?? true) === false, squish, textLineColorsOf(config)) : await getTextMinikernelSiblingFiles())};
  if (config.kernel !== 'dpcplus' && textLineColorsOf(config) && files['text12b.asm']) files['text12b.asm'] = withTextLineColors12b(files['text12b.asm'], textLineColorsOf(config));
  return files;
};

// The files next to the source that the generated code of the build asks for, the same for the game and the previews: the hand-written assembly of
// the animations (player animation frame pointers, see generateAnimations in generators/bbasic.js; inlined as text12a.asm and text12b.asm are), a
// two score layout (batari's score minikernel, see generators/bbasic/score-layout.js), the fast multiply and divide, PXE's math routines, and the
// Titlescreen Kernel's shared code with this build's layouts and data (only the per-copy kernels the cards of the project use).
const addGeneratedSiblingFiles = async (siblingFiles) => {
  const config = useConfigurationStorage().value || {};
  Object.assign(siblingFiles, BlocklyBB.playerAnimAsmFiles || {});
  await addScoreLayoutFiles(siblingFiles, BlocklyBB);
  if (BlocklyBB.usesDivMulRoutine() && fastMathOn(config)) Object.assign(siblingFiles, await getFastMathSiblingFiles(config.kernel));
  if (BlocklyBB.pxeScratch && BlocklyBB.usesDivMulRoutine()) Object.assign(siblingFiles, getPxeMathSiblingFiles(BlocklyBB.pxeScratch));
  if (BlocklyBB.titleScreenUsedKernelKeys) {
    Object.assign(siblingFiles, await getTitleScreenSiblingFiles(BlocklyBB.titleScreenUsedKernelKeys, !!BlocklyBB.titleScreenHasScoreCard, !!BlocklyBB.titleShareSetup,
        !!(BlocklyBB.titleTwoToneKeys && BlocklyBB.titleTwoToneKeys.size)));
    Object.assign(siblingFiles, BlocklyBB.titleScreenAsmFiles || {});
  }
};

// From the generated code and the files next to it to the assembled ROM, the same for the game and the previews: preprocessing, the files the
// compiled code asks for (DPC+ sound, the Squish score loop, a hidden score, the coprocessor program), the compile, the passes over the assembly
// and the assembly. Each stage's command and its time go to the compile log, as running the batari Basic toolchain by hand prints them.
// squish: the Squish score loop (the game's score font; the previews have none); showScore: whether the build shows the score (a preview hides it
// whatever the project has).
const compileAndAssemble = async (code, siblingFiles, {squish, showScore}) => {
  const config = useConfigurationStorage().value || {};
  const log = (text) => appendCompileLog(text);
  appendCompileLog('Preprocessing...', 'stage');
  // Sprite frames that repeat are cut out of the source batari Basic compiles (see utils/dpc-share-source.js).
  const sharedSource = config.kernel === 'dpcplus' ? shareDpcPlusPlayerSource(code) : null;
  const source = sharedSource ? sharedSource.code : code;
  const preprocessed = await preprocessBatariBasic(
      isPxe(config) ? fixFracIncs(flattenBanks(source), pfIsWide(config), pfBuffersOf(config), !!config.pxeSeparateScroll) : source, log);
  appendCompileLog('Compiling to assembly...', 'stage');
  Object.assign(siblingFiles, await getDpcPlusAudioSiblingFiles(siblingFiles, BlocklyBB.dpcAudioFiles, BlocklyBB.dpcAudioMidLevel));
  // The text builds' kernels are made before, with the Squish loop in them.
  if (squish && !BlocklyBB.isTextMinikernelActive()) {
    Object.assign(siblingFiles, await getDpcPlusSquishSiblingFiles(siblingFiles));
  }
  // A hidden score gives its scanlines to the picture (the Text Minikernel's score row stays, it draws the text).
  if (config.kernel === 'dpcplus' && (showScore ?? true) === false && !BlocklyBB.isTextMinikernelActive()) {
    Object.assign(siblingFiles, await getDpcPlusNoScoreSiblingFiles(siblingFiles));
  }
  Object.assign(siblingFiles, await getDpcPlusProgramSiblingFile(config.kernel, {
    math: !!(BlocklyBB.usesDivMulRoutine() && fastMathOn(config)),
    rows: !!BlocklyBB.pfBoxArmRows,
    // (The playfield offset areas of a scene work on the coprocessor too.)
    offset: !!BlocklyBB.offsetArmUsed || !!BlocklyBB.pfBoxArm || !!BlocklyBB.dpcAudioArm || !!BlocklyBB.pfTilesArm,
    scoreFont: !!BlocklyBB.dpcPlusScoreFonts,
  }));
  const compiled = await compileBatariBasicToAsm(preprocessed, siblingFiles, log);
  // (The compiler puts the bank of a data table in front of its name, with a bank of one "$10" (names of data tables start with an underscore): the PXE kernel has one bank, and no such address.)
  if (isPxe(config)) compiled.mainAsm = legalizeForPxe(compiled.mainAsm.replace(/\$[0-9a-f]0(?=[g-z_])/gi, ''), BlocklyBB.pxeScratch, true);
  inlineConstantMultiplyDivide(compiled, config);
  dropUnusedDivMul(compiled, siblingFiles);
  fixSameBankCalls64k(compiled, config);
  shareDpcPlusPlayerData(compiled, config);
  resolveAnimationPictureTables(compiled);
  cheapBankJumps(compiled, config);
  compactRainbowRestoreRoutine(compiled, config);
  retargetPoolPointers(compiled, config);
  appendCompileLog('Assembling ROM...', 'stage');
  const compiledResult = await assembleBatariBasic(compiled.mainAsm, compiled.workDir, log);
  // (The assembly the bytes of each graphic are measured from, see utils/graphic-bytes.js.)
  compiledResult.mainAsm = compiled.mainAsm;
  if (BlocklyBB.offsetArmUsed || BlocklyBB.pfBoxArm || BlocklyBB.dpcAudioArm || BlocklyBB.pfTilesArm) patchArmProgramAddress(compiledResult);
  return compiledResult;
};

// What the bank search has learned in a build (the room in each bank, the sizes of the units, the choices the generator was told to make), set back
// at the start of a build and when the layout of the last good build did not fit (the search then starts again as a build without it would).
const resetBankSearchState = () => {
  titleBankLastResort = false;
  lastSpaceLeft = {};
  knownFree = {};
  measuredSize.clear();
  attemptMoves = [];
  reportedFree = {};
  overBank = null;
  overStreak = 0;
  sizeScale = INITIAL_SIZE_SCALE;
  pendingAdds = {};
  BlocklyBB.displayRamExcludedSeed = null;
  BlocklyBB.pfBoxArmOff = false;
  BlocklyBB.pfTilesArmOff = false;
  // (The data tables the main bank reads stay there until it does not fit: see planFarDataTables in generators/bbasic.js.)
  BlocklyBB.dataTablesFirstBankOut = false;
};

const buildRomInner = async () => {
  lastBuildFailedForFit = false;
  // (The names the kernels' assembly uses: the variables the spill may take from var0 to var8 must not be among them, see spillInternalVariables.)
  BlocklyBB.kernelIdentifiers = await getIncludeIdentifiers().catch(() => null);
  const errorStorage = useErrorStorage();
  const configurationStorage = useConfigurationStorage();
  const relocatedThisBuild = [];
  resetBankSearchState();
  // How many bytes over a bank the Titlescreen Kernel was when it was moved by itself (0 when it never overflowed one).
  let titleOverBytes = 0;
  // The units the log has said no bank has room for (see planLayoutFromMeasurement's tooBig).
  const tooBigReported = new Set();

  // Tracks every bank each unit has already been tried in during THIS
  // build (keyed by "kind:name"), so the fallback below (see its
  // comment) can tell which banks are left to try for whichever unit needs
  // it, rather than repeating one that already overflowed.
  const retriedBanksByUnit = new Map();

  // Persists across attempts, unlike relocatedThisBuild's  last entry -
  // see the fallback below's  comment for why RE-DERIVING "which bank is
  // actually the problem" fresh every single attempt (from whichever unit
  // the PREVIOUS attempt's  guess happened to move) kept drifting to a
  // new, usually-innocent bank each time instead of ever systematically
  // working through one bank's real occupants.
  let stuckBank = null;
  const stuckBankTriedUnits = new Set();
  // The layout planner (see planLayoutFromMeasurement): how many layouts it has made, and the extra room it asks of the banks once a layout it
  // made did not assemble.
  let planAttempts = 0;
  const planSizeMemory = new Map();
  let planExtraMargin = 0;

  // Tracks the most recent failure so the post-loop fallback (see its
  // comment, right after the for loop below) can still report something
  // useful if the attempt budget runs out without the loop's "nothing
  // left to try" branch ever firing.
  let lastCode = '';
  let lastFailure = null;

  // Every relocatable unit (events, graphics, music, subroutines - see
  // hooks/relocation-banks.js) starts this build fresh, back at bank 1,
  // rather than carrying over wherever a PREVIOUS build happened to leave
  // it. Bank assignments aren't PERSISTED across builds (see relocation-
  // banks.js's  comment for why that was tried and reverted), but the
  // last SUCCESSFUL build's  layout is kept in memory for this session as
  // a first-attempt hint (seedRelocationBanksFromLastSuccess, below) -
  // abandoned the moment that first attempt doesn't compile clean (see the
  // catch block below): the search then starts again from bank 1 with
  // nothing learned from it and its full number of attempts, as a build
  // without the hint does, so a build of the same project comes out the
  // same whatever was built before it.
  resetRelocationBanks();
  let seededFromLastSuccess = seedRelocationBanksFromLastSuccess(
      bankSizeKeyFor(configurationStorage.value || {}));
  clearCompileLog();
  if (BlocklyBB.titleShareSetup) {
    appendCompileLog('The title screen is too big for its bank: its 48x2 graphics share one setup routine, which saves ROM but ' +
        'starts each graphic up to a line lower.', 'stage');
  }
  if (seededFromLastSuccess) {
    appendCompileLog('Trying the last successful bank layout first...', 'stage');
  }
  const buildStartedAt = performance.now();

  // After a build that works, the layout is planned again (tryReplan) or a unit is pulled back into the main bank (tryPullBack). A move that does not
  // fit is taken back, and the last good build stays loaded.
  let squeeze = null;
  let squeezeCount = 0;
  let goodCapacity = null;
  const squeezeTried = new Set();
  // The bB code of the attempt, for the units only other units call (see unitOnlyCalledNames).
  let planCode = null;
  // After a build that works: a unit that runs on every frame, moved into the main bank when the last good build left room there.
  const tryPullBack = (capacity) => {
    if (squeezeCount >= MAX_SQUEEZE_ATTEMPTS || isPxe(configurationStorage.value)) return false;
    const config = configurationStorage.value || {};
    const move = pickPullBackMove(capacity, config, getRelocationBanks(), squeezeTried, unitOnlyCalledNames(planCode));
    if (!move) return false;
    setRelocationBank(move.kind, move.name, primaryBankFor(config));
    squeeze = {members: [{kind: move.kind, name: move.name}], key: `pull:${move.kind}:${move.name}`, from: move.bank};
    squeezeCount++;
    appendCompileLog(`Trying ${move.kind.replace('Banks', '')} "${move.name}" in the main bank, as it runs on every frame.`);
    return true;
  };

  // Every bankswitched ROM (standard and DPC+), once a build: the whole layout planned again from the good build (the sizes of the units where they are,
  // the room the assembler reports for each bank, the calls between units: see planLayoutFromMeasurement), which keeps what runs every frame in the main
  // bank with what it calls. A plan that does not build is taken back. (It took the place of a step that moved units out of the main bank one at a time
  // after a good build, 11 to 13 compiles on a standard 8K project.)
  let replanned = false;
  const tryReplan = (compiledResult, maxBanks) => {
    const config = configurationStorage.value || {};
    if (replanned || (BANK_COUNT_BY_ROMSIZE[bankSizeKeyFor(config)] || 0) < 2 || isPxe(config) || !compiledResult || !compiledResult.stdout) return false;
    replanned = true;
    const before = JSON.parse(JSON.stringify(getRelocationBanks()));
    const planMusicBank = musicReservedBank(maxBanks, BlocklyBB.isTextMinikernelActive(), minRelocationBankFor(config));
    const plan = planLayoutFromMeasurement({stdout: compiledResult.stdout, symbolmap: compiledResult.symbolmap, code: planCode}, config, planMusicBank, maxBanks,
        BlocklyBB.isTextMinikernelActive(), 0, planSizeMemory);
    if (!plan || !plan.feasible || !plan.moves.length) {
      if (plan && plan.moves.length) restoreRelocationBanks(before);
      return false;
    }
    squeeze = {restore: () => restoreRelocationBanks(before), key: 'replan'};
    squeezeCount++;
    appendCompileLog(`Planned the layout again from this build: ${plan.moves.length} moved.`);
    return true;
  };

  for (let attempt = 0; attempt <= MAX_RELOCATION_ATTEMPTS + MAX_SQUEEZE_ATTEMPTS; attempt++) {
    // Every stage below is a synchronous, CPU-bound WASM run (see
    // bb-compiler.js's runWasi - wasi.start blocks until the module exits),
    // chained together with awaits on already-resolved/microtask promises -
    // none of which are real macrotasks, so the browser never gets a chance
    // to repaint or process input between them. A project that needs many
    // relocation attempts to converge (see MAX_RELOCATION_ATTEMPTS's
    // comment) used to run all of them back-to-back with zero yields at
    // all, appearing as a total tab freeze for however long that took - up
    // to roughly a minute for the full 64-attempt budget, confirmed
    // directly (see the post-loop fallback's  comment below). A single
    // setTimeout(0) forces a real macrotask boundary here, letting the
    // compile log's  live updates actually paint and the tab stay
    // responsive between attempts, without changing anything about the
    // relocation logic itself.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (buildCancelRequested) {
      appendCompileLog('Build cancelled.');
      return false;
    }
    appendCompileLog(attempt === 0 ? 'Generating bBasic code...' :
      `Attempt ${attempt + 1}: generating bBasic code...`, 'stage');
    let code;
    // The TV standard this code was generated for, read now - the compile
    // below is async, and the standard can be changed meanwhile, which would
    // pair a ROM built for one standard with the emulator spec of the other.
    let buildTvSpec;
    try {
      const generateStarted = performance.now();
      let generated = regenerateCode();
      appendCompileLog(`Generating took ${Math.round(performance.now() - generateStarted)}ms.`);
      // A coprocessor program that is too big for a bank (it is data alone in a bank): first the backgrounds are kept as rows, not as runs or tiles
      // (those only save bytes; Blammo_0-0-1's runs made its program 4032 bytes), then the box tests are done by the 6502.
      let program = await armProgramOf(generated);
      if (program && program.size > ARM_PROGRAM_BANK_ROOM && /[rt]/.test(program.key) && !BlocklyBB.pfTilesArmOff) {
        BlocklyBB.pfTilesArmOff = true;
        appendCompileLog(`The coprocessor program (${program.size} bytes) is too big for a bank: the backgrounds are loaded as rows, not as ` +
          `${program.key.includes('r') ? 'runs' : 'tiles'}.`);
        generated = regenerateCode();
        program = await armProgramOf(generated);
      }
      if (program && program.size > ARM_PROGRAM_BANK_ROOM && program.key.includes('b') && !BlocklyBB.pfBoxArmOff) {
        BlocklyBB.pfBoxArmOff = true;
        appendCompileLog(`The coprocessor program (${program.size} bytes) is too big for a bank: the playfield box tests are done by the 6502.`);
        generated = regenerateCode();
      }
      code = await fillArmProgram(generated);
      planCode = code;
      buildTvSpec = emulatorTvSpec(useConfigurationStorage().value || {});
      useGeneratedBasic().value = code;
      markGeneratedFresh();
      // What the first pass found cannot go in Display RAM holds for the later ones too (only where the units are changes).
      BlocklyBB.displayRamExcludedSeed = new Set(BlocklyBB.displayRamExcluded || []);
    } catch (e) {
      appendCompileLog('Failed to generate bBasic code.', 'error');
      showError(errorStorage, 'Error while generating bBasic code', code, e);
      return false;
    }

    const config = configurationStorage.value || {};
    try {
      errorStorage.value = '';
      // The Text Minikernel's text12a.asm/text12b.asm need to sit next to
      // the source throughout the whole compile pipeline - see
      // text-minikernel-files.js and compileBatariBasicToAsm.
      const textMinikernelActive = BlocklyBB.isTextMinikernelActive();
      const titleScreenKernelActive = BlocklyBB.getSubroutineNames().includes(TITLE_SCREEN_SUBROUTINE_NAME);
      // Copied rather than used directly: getTextMinikernelSiblingFiles()
      // returns the same cached object every call, and this block below
      // mutates whatever ends up in siblingFiles['score_graphics.asm'] - doing
      // that in place used to corrupt the cache permanently (e.g. picking a
      // preset font once would leave that override stuck there forever,
      // masking the Text Minikernel's  extended file even after switching
      // back to Squish or to a different project).
      // A Squish score font on DPC+ shortens the score's loop (see utils/dpc-squish.js); with the score hidden there is nothing to shorten.
      const dpcPlusSquish = config.kernel === 'dpcplus' && (config.scoreFont === SQUISH_SCORE_FONT || config.scoreFont === SQUISH_CUSTOM_SCORE_FONT) &&
        !cycleScoreOn(config) && !config.enableScanlinesDebug && ((configurationStorage.value || {}).showScore ?? true) !== false;
      const siblingFiles = await textMinikernelSiblingFiles(config.showScore, dpcPlusSquish);
      await addGeneratedSiblingFiles(siblingFiles);
      // The compiler has no font support, so point its score
      // digits at the selected font by overriding score_graphics.asm.
      // Squish is special (see utils/score-font.js/SQUISH_SCORE_FONT): it's
      // the Text Minikernel's  extended score_graphics.asm, already
      // placed above whenever the Text Minikernel is active, but selectable
      // on its  too, independent of whether the Text Minikernel is used -
      // combining it with one of the byte-swappable preset/custom fonts
      // isn't supported, so those are skipped whenever Squish is picked.
      // "Show remaining CPU cycles as the score" (config.enableCycleScore,
      // bB's "set debug cyclescore") always forces the stock/Default
      // font here regardless of the Score tab's  selection - it reuses
      // the standard kernel's  digit-drawing routine to overlay its cycle
      // count, and a Custom/Squish font's  digit shapes would otherwise
      // still get swapped in underneath that debug overlay, which isn't
      // what a font picked for the REAL score digits should also affect.
      // "Show scanlines used as the score" (config.enableScanlinesDebug)
      // forces the same thing, for the same reason - it pokes plain digits
      // straight into the score too, sized for the standard kernel's
      // full-height digits, not Squish's shorter ones.
      // DPC+ draws the digits from the same table (scoretable) through its ARM code, so the primary font works there as it does
      // with the standard kernel, extra glyphs included, and so do the Squish fonts (written as a plain table, with the kernel's score
      // loop shortened to match, see utils/dpc-squish.js). A secondary font is a separate table in another bank (see dpcPlusScoreFonts).
      const dpcPlusScore = config.kernel === 'dpcplus';
      const effectiveScoreFont = (cycleScoreOn(config) || config.enableScanlinesDebug) ? null : config.scoreFont;
      if (!dpcPlusScore && effectiveScoreFont === SQUISH_SCORE_FONT && !scoreFontIsEdited(SQUISH_SCORE_FONT)) {
        if (!textMinikernelActive) siblingFiles['score_graphics.asm'] = await getExtendedScoreGraphics();
      } else {
        // (A hidden score draws no digits on DPC+, so the kernel's bank keeps none of the table either, as when the font is moved; not PXE, whose header
        // names the table, nor the debug scores, which draw the digits.)
        const dpcPlusHiddenScore = dpcPlusScore && !isPxe(config) && (config.showScore ?? true) === false && !cycleScoreOn(config) && !config.enableScanlinesDebug;
        const scoreFontOverride = await buildScoreFontOverride(effectiveScoreFont,
            (cycleScoreOn(config) || config.enableScanlinesDebug || dpcPlusScore) ? undefined : config.secondaryScoreFont,
            dpcPlusScore, !!BlocklyBB.dpcPlusMovedScoreFont || dpcPlusHiddenScore);
        if (scoreFontOverride) siblingFiles['score_graphics.asm'] = scoreFontOverride;
      }
      // Same override mechanism, for the Text Minikernel's  drawn
      // character set (see utils/text-font.js) - only reachable when the
      // Text Minikernel is active at all (siblingFiles only carries
      // text12b.asm in the first place then), and only actually returns an
      // override once the Text Font Editor has ever written to storage.
      if (textMinikernelActive) {
        // The text on a Title Screen page: the stack of the Title Screen kernel's call to the text kernel runs over statusbarlength ($f5),
        // where the text color is by default, so there it is a variable of its own (see titleTextColor in generators/bbasic.js).
        if (BlocklyBB.isTitleTextUsed() && config.kernel !== 'dpcplus' && siblingFiles['text12a.asm']) {
          siblingFiles['text12a.asm'] = siblingFiles['text12a.asm'].replace(/^TextColor = statusbarlength/m, 'TextColor = titleTextColor');
        }
        // DPC+ keeps its whole text kernel in one file, the standard kernel's drawing code is text12b.asm
        const textKernelFile = config.kernel === 'dpcplus' ? 'text12DPCplus.asm' : 'text12b.asm';
        const textFontOverride = await buildTextFontOverride(
            config.kernel === 'dpcplus' ? siblingFiles[textKernelFile] : null);
        if (textFontOverride) siblingFiles[textKernelFile] = textFontOverride;
        // Row 2's  color ("Text: set row 2 color" block) - see
        // buildTextRow2ColorOverride's  doc comment in utils/text-font.js.
        // Real resolved name read off BlocklyBB.nameDB_ the same way
        // linesMaxVarName/linesBaseVarName are below.
        if (BlocklyBB.isTextRow2Used()) {
          const colorVarName = BlocklyBB.nameDB_.getName(
              textRow2ColorVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
          siblingFiles[textKernelFile] = buildTextRow2ColorOverride(
              siblingFiles[textKernelFile], {colorVarName});
        }
        // A "Text set background color" block: the kernel loads the color from its byte where it used the constant textbkcolor (a project with the block
        // draws each text line a cycle later: a zero page load takes 3 cycles, the immediate one 2).
        if (BlocklyBB.textBkColorBlockUsed) {
          const bkVar = BlocklyBB.nameDB_.getName(textBkColorVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
          ['text12a.asm', textKernelFile].forEach((file) => {
            if (siblingFiles[file]) siblingFiles[file] = siblingFiles[file].replace(/(ldy|lda) #textbkcolor/g, `$1 ${bkVar}`);
          });
        }
        // The flag of a text call from the Title Screen kernel is bit 0 of a pooled byte: INC sets it and DEC clears it (the same cycles as the
        // load and the store they replace), and the check masks the bit.
        if (BlocklyBB.isTitleTextUsed()) {
          const flagByte = BlocklyBB.nameDB_.getName(titleTextFlagVar(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
          ['text12a.asm', textKernelFile].forEach((file) => {
            if (!siblingFiles[file]) return;
            siblingFiles[file] = siblingFiles[file]
                .replace(/lda #1(\r?\n)(\s*)sta titleTextFlag/g, `inc ${flagByte}`)
                .replace(/lda titleTextFlag(\r?\n)(\s*)beq (\w+)(\r?\n)(\s*)lda #0(\r?\n)(\s*)sta titleTextFlag/g,
                    `lda ${flagByte}$1$2and #1$1$2beq $3$1$2dec ${flagByte}$1$2lda #0`);
          });
        }
        // The "more below" scroll cursor (see utils/text-font.js's
        // buildTextScrollCursorOverride) splices its  drawing code into
        // WHATEVER text12b.asm content is already staged above (the font
        // override, if any, otherwise the sibling file's  pristine
        // copy) - applied on top, not instead of, so a project customizing
        // both its glyphs AND the cursor gets both at once. _textLinesMax's
        // real resolved name is read directly off BlocklyBB.nameDB_
        // here, right after this same build's regenerateCode() call
        // already resolved it the same way for the actual generated source
        // (see that function's  doc comment in utils/text-font.js for
        // why a standalone util module can't resolve this by itself).
        if (config.enableTextScrollCursor) {
          const glyphByte = packCursorGlyphByte(processCursorGlyphDefaults(useTextFontStorage()));
          const linesMaxVarName = BlocklyBB.nameDB_.getName(
              textLinesMaxVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
          const linesBaseVarName = BlocklyBB.nameDB_.getName(
              textLinesBaseVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
          const colorVarName = BlocklyBB.nameDB_.getName(
              textScrollCursorColorVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
          const endColorVarName = BlocklyBB.nameDB_.getName(
              textEndIconColorVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
          const blinkMask = resolveBlinkMask(config.textScrollCursorBlinkSpeed);
          siblingFiles[textKernelFile] = buildTextScrollCursorOverride(siblingFiles[textKernelFile],
              {glyphByte, linesMaxVarName, linesBaseVarName, colorVarName, endColorVarName, blinkMask});
        }
      }
      const compiledResult = await compileAndAssemble(code, siblingFiles, {squish: dpcPlusSquish, showScore: config.showScore});
      // The ROM itself is fully compiled and valid at this point - a failure
      // from here on is the PREVIEW emulator's problem, not a compile error,
      // and must never be reported (or retried into) as one. In particular,
      // if gopher2600.wasm has previously crashed (a fatal WASM trap - its
      // JS object reference survives, but every call into it throws "Go
      // program has already exited"), every future build would otherwise
      // permanently masquerade as a bBasic compile failure even though
      // nothing about the project or the compiler is actually broken.
      try {
        withGopher2600((gopher2600) => {
          gopher2600.setAtariVoxRequired(!!BlocklyBB.avoxEnabled);
          gopher2600.loadRom(compiledResult.output, buildTvSpec);
          gopher2600.setKeypadMode('left', !!BlocklyBB.keypad0Used);
          gopher2600.setKeypadMode('right', !!BlocklyBB.keypad1Used);
        });
        recordLoadedRomForRecovery(compiledResult.output, buildTvSpec);
      } catch (previewError) {
        console.error('gopher2600-wasm: failed to load the compiled ROM into the preview emulator ' +
          '(the ROM itself compiled successfully) - try "Refresh emulator":', previewError);
      }

      setCompiledRomBytes(compiledResult);
      markRomUpToDate();
      // The tile numbers of this build, for the Playfield tab's tile tool.
      const tilemap = BlocklyBB.pfTilemap;
      // (Not the runs: they have no tiles.)
      useLastTilemap().value = tilemap && !tilemap.runs ? {
        height: tilemap.height,
        byId: Object.fromEntries([...tilemap.numbers.entries()].map(([id, index]) => [id, tilemap.maps[index]])),
      } : null;
      const bankSizeKey = bankSizeKeyFor(config);
      const capacity = computeRomCapacity(compiledResult, bankSizeKey === 'dpcplus' ? 1 : 0, bankSizeKey === 'dpcplus', isPxe(config));
      const maxBanks = BANK_COUNT_BY_ROMSIZE[bankSizeKey];
      // Safety net for the "third overflow shape" isOverflowError's
      // comment documents (Superchip + a pfres above 12 + a bankswitched ROM
      // above 8k): bank 1 can overflow its RORG'd segment without DASM
      // raising ANY recognizable error at all - the assembly reports success,
      // but the resulting binary is silently corrupt (confirmed directly: a
      // real project matching that exact combination built with no errors,
      // but showed garbled text and wrong scene graphics in the emulator,
      // traced to bank 1 actually being over its real capacity - fixed by
      // shrinking its content). computeRomCapacity's  bank1.freeBytes
      // going negative is the same unambiguous "doesn't fit" signal a
      // genuine assembler-caught overflow already gives the catch block
      // below - thrown here (before this build is ever treated as a success,
      // recorded as a relocation hint, or left loaded in the emulator) so
      // it's caught by that exact same isOverflowError branch instead of
      // duplicating the retry logic for this rare, quiet case. Scoped to
      // bankswitched ROMs only (maxBanks truthy) - a 2k/4k ROM has no other
      // bank to relocate into anyway, and DASM's  overflow detection
      // there isn't masked by a bankswitch trampoline the way this specific
      // failure mode requires.
      if (maxBanks && capacity && capacity.bank1 && capacity.bank1.freeBytes < 0) {
        throw new Error(
            `segment overflow (bank 1 measured ${-capacity.bank1.freeBytes} bytes over capacity, ` +
            'no assembler error raised)');
      }
      // romSize is stored alongside the measurement (not just the bank
      // contents) so a LATER build's  proactive relocation pre-pass (see
      // its  comment near the top of this function) can confirm this
      // capacity was actually measured under the SAME ROM size before
      // trusting it - bank 1's  usable-byte boundary genuinely differs
      // between a bankswitched and non-bankswitched build (only bankswitched
      // sizes pay for the hotspot-detection trampoline at all), so a cached
      // measurement from a since-changed ROM size would misinform rather
      // than help.
      const variableUsage = computeVariableUsage();
      // DPC+'s 4K of display RAM: the kernel's fixed buffers come first, and USERSTACK is where what is left starts (the
      // same figure the kernel reports as "DPC free RAM").
      const dpcPlusStack = compiledResult.symbolmap && compiledResult.symbolmap.USERSTACK;
      const dpcPlusRam = config.kernel === 'dpcplus' && dpcPlusStack !== undefined ?
        dpcPlusRamUsage(compiledResult.symbolmap) : undefined;
      const dpcPlusRamFree = dpcPlusRam ? dpcPlusRam.free :
        (config.kernel === 'dpcplus' && dpcPlusStack !== undefined ? 0x1000 - (dpcPlusStack & 0x0FFF) : undefined);
      setRomCapacity(capacity ?
        {...capacity, romSize: bankSizeKey, dpcPlusRamFree, dpcPlusRamItems: dpcPlusRam ? dpcPlusRam.items : undefined,
          bankContents: maxBanks ? computeBankContents(maxBanks, textMinikernelActive, titleScreenKernelActive) : undefined,
          variableUsage} :
        capacity);
      // Where each variable lives, for the emulator's debug info.
      setDebugVariables(collectDebugVariables(variableUsage, compiledResult.symbolmap));
      // The bytes of each graphic, shown beside its ID on the Sprites, Playfield and Title tabs (see utils/graphic-bytes.js).
      try {
        setMeasuredGraphicBytes({asm: compiledResult.mainAsm, symbolmap: compiledResult.symbolmap, config,
          animations: processPlayerAnimationsStorageDefaults(usePlayerAnimationsStorage()).animations || [],
          backgrounds: processBackgroundStorageDefaults(useBackgroundsStorage()).backgrounds || [],
          titleScreens: (useTitleScreenStorage().value || {}).screens || [],
          titleCardBytes: BlocklyBB.titleCardDataBytes || {}, titlePlayerBytes: BlocklyBB.titlePlayerAnimationBytes || {}, titleBallKeys: BlocklyBB.titleBallKeys || {},
          playerCount: playerCount(config), titleSubroutine: BlocklyBB.getSubroutineNames().includes(TITLE_SCREEN_SUBROUTINE_NAME) ? TITLE_SCREEN_SUBROUTINE_NAME : null,
          dataTables: (BlocklyBB.getDataTablesData() || {}).dataTables || [], textStrings: (useTextStringsStorage().value || {}).textStrings || [],
          textEntryBytes: BlocklyBB.textEntryBytes || {}, soundEffects: (useSoundEffectsStorage().value || {}).soundEffects || [],
          songs: (useSongsStorage().value || {}).songs || [], songNoteBytes: songNoteDataBytesOf(BlocklyBB.projectMusic)});
        measureTitleCode((useMeasuredGraphicBytes().value.titleTotal || {}).bytes, BlocklyBB.titleShareSetup);
      } catch (e) {
        console.error('Failed to measure the bytes of the graphics', e);
      }
      setDebugTitleLoop(BlocklyBB.titleScreenDrawUsed ? BlocklyBB.titleKernelLoopWatch || null : null);
      // Remembers THIS build's  final layout as the next build's
      // first-attempt hint (see seedRelocationBanksFromLastSuccess's
      // comment in relocation-banks.js) - recorded on every success, not
      // just ones that needed relocation at all, so a project that fits in
      // bank 1 alone keeps skipping straight to a real compile too (an empty
      // banks object is itself a perfectly valid, useful "hint").
      squeeze = null;
      goodCapacity = capacity;
      // (A layout that came from the last good build, and worked again, was squeezed then.)
      if (!(attempt === 0 && seededFromLastSuccess) && (tryReplan(compiledResult, maxBanks) || tryPullBack(capacity))) continue;
      recordSuccessfulRelocationBanks(bankSizeKey);
      appendCompileLog('Build succeeded.', 'stage');
      appendCompileLog(`Total build time: ${Math.round(performance.now() - buildStartedAt)}ms.`, 'stage');
      return true;
    } catch (e) {
      if (squeeze) {
        // The move did not work out: back to the layout of the last good build, which is still the ROM that is loaded.
        if (squeeze.restore) squeeze.restore();
        else squeeze.members.forEach(({kind, name}) => setRelocationBank(kind, name, squeeze.from));
        squeezeTried.add(squeeze.key);
        squeeze = null;
        appendCompileLog('That did not fit: keeping the previous layout.');
        if (tryPullBack(goodCapacity)) continue;
        regenerateCode();
        recordSuccessfulRelocationBanks(bankSizeKeyFor(configurationStorage.value || {}));
        appendCompileLog('Build succeeded.', 'stage');
        appendCompileLog(`Total build time: ${Math.round(performance.now() - buildStartedAt)}ms.`, 'stage');
        return true;
      }
      // The seeded first attempt (see seedRelocationBanksFromLastSuccess
      // above) didn't pan out: the search starts again from bank 1 as if it
      // had never been tried. (Planning the next move from its overflow, as
      // was done before, applied moves measured on the seeded layout to the
      // emptied one, and left the search one attempt short: the same project
      // could build or not depending on what was built before it.)
      if (attempt === 0 && seededFromLastSuccess) {
        resetRelocationBanks();
        resetBankSearchState();
        seededFromLastSuccess = false;
        attempt = -1;
        appendCompileLog('The last successful bank layout does not fit this build: planning the banks from the start.');
        continue;
      }
      lastCode = code;
      lastFailure = e;
      const maxBanks = BANK_COUNT_BY_ROMSIZE[bankSizeKeyFor(config)];
      if (isOverflowError(e) && maxBanks && !isDpcPlusGraphicsOverflow(e)) {
        // Diagnostic-only for now (see bb-compiler.js's  comment on
        // partialOutput/partialSymbolmap) - not read by anything below yet.
        // DASM writes its symbol table incrementally as it assembles, so an
        // overflow caught partway through a LATER bank can still leave an
        // earlier bank's  boundary-adjacent symbols (e.g. "scoretable")
        // resolved and usable; whether that holds for the bank that
        // actually overflowed is exactly what this is here to find out,
        // logged so a real overflow during normal use surfaces the answer
        // without needing a separate investigation session. Wrapped in a
        // try/catch since computeRomCapacity assumes a well-formed binary/
        // symbol table that a partial, overflowed assembly may not actually
        // have - a failure here must never break the real relocation retry
        // below, only skip logging.
        if (e.partialSymbolmap) {
          try {
            const partialCapacity = computeRomCapacity({output: e.partialOutput, symbolmap: e.partialSymbolmap},
                bankSizeKeyFor(config) === 'dpcplus' ? 1 : 0, bankSizeKeyFor(config) === 'dpcplus', isPxe(config));
            appendCompileLog(partialCapacity ?
              `[diagnostic] Partial capacity on overflow - bank 1 free: ${partialCapacity.bank1.freeBytes}b, ` +
              `per-bank free: ${partialCapacity.perBank.map((b) => b.freeBytes).join(', ')}` :
              '[diagnostic] Partial symbol table present but computeRomCapacity returned null ' +
              '(no "scoretable" symbol, or bank size mismatch).');
          } catch (diagErr) {
            appendCompileLog(`[diagnostic] computeRomCapacity threw on partial data: ${diagErr.message}`);
          }
        } else {
          appendCompileLog('[diagnostic] No partial symbol table available on this overflow.');
        }
        // The assembler measured every bank (see measureBanks in bb-compiler.js): the whole layout is planned from the sizes of the units, and the
        // old way of moving one unit at a time by estimates is only left for what the plan cannot do.
        if (e.measured && (BANK_COUNT_BY_ROMSIZE[bankSizeKeyFor(config)] || 0) >= 2 && !isPxe(config) && planAttempts < MAX_PLAN_ATTEMPTS) {
          const planMusicBank = musicReservedBank(maxBanks, BlocklyBB.isTextMinikernelActive(), minRelocationBankFor(config));
          let plan = planLayoutFromMeasurement({...e.measured, code: planCode}, config, planMusicBank, maxBanks, BlocklyBB.isTextMinikernelActive(), planExtraMargin, planSizeMemory);
          if (plan && !plan.moves.length && planExtraMargin < 120) {
            planExtraMargin += 40;
            plan = planLayoutFromMeasurement({...e.measured, code: planCode}, config, planMusicBank, maxBanks, BlocklyBB.isTextMinikernelActive(), planExtraMargin, planSizeMemory);
          }
          if (plan && planMusicBank) {
            BlocklyBB.getMusicUnitKeys().filter((name) => (getRelocationBanks().musicBanks || {})[name] !== planMusicBank).forEach((name) => {
              setRelocationBank('musicBanks', name, planMusicBank);
              plan.moves.push({kind: 'musicBanks', name, bank: planMusicBank});
            });
          }
          // The planner cannot make the banks fit as they are and the main bank reads data tables: those are kept in other banks and read through their
          // subroutines (see registerFarDataTable in generators/bbasic/data.js), which the planner can then move, from the next attempt on.
          const mainBank = primaryBankFor(config);
          if ((!plan || !plan.feasible) && !BlocklyBB.dataTablesFirstBankOut &&
              Object.values(BlocklyBB.dataTableReadCounts || {}).some((perBank) => perBank[mainBank])) {
            BlocklyBB.dataTablesFirstBankOut = true;
            if (plan) plan.moves.forEach((move) => relocatedThisBuild.push({...move}));
            appendCompileLog(`The banks do not fit as they are: the data tables bank ${mainBank} reads are kept in other banks, read with a bank switch.`);
            continue;
          }
          if (plan && plan.moves.length) {
            planAttempts++;
            const freeNow = parseBankFree(e.measured.stdout);
            appendCompileLog('Room left in each bank: ' + Object.keys(freeNow).map((bank) => `bank ${bank}: ${freeNow[bank]}`).join(', ') + '.');
            plan.moves.forEach((move) => relocatedThisBuild.push({...move}));
            appendCompileLog(`Planned the layout from the measured sizes of ${plan.unitCount} units: ${plan.moves.length} moved` +
              (plan.feasible ? '.' : `, and the banks are still about ${plan.deficit} bytes short of fitting.`) +
              (plan.guessed ? ` (${plan.guessed} sizes are estimates.)` : ''));
            // (Once a build: a part of the code that no bank has room for, so no layout can fit, with what to do about it.)
            plan.tooBig.filter(({unit}) => !tooBigReported.has(`${unit.kind}:${unit.name}`)).forEach(({unit, size}) => {
              tooBigReported.add(`${unit.kind}:${unit.name}`);
              const what = unit.kind === 'eventBanks' ? `The ${unit.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())} event` : `${unit.name}`;
              appendCompileLog(`${what} is about ${size} bytes, more than any bank has room for (${Math.round(plan.room)}): no layout of the banks can fit it. ` +
                'Split its blocks into subroutines, which can go in other banks.', 'error');
            });
            if (!plan.feasible && !BlocklyBB.titleShareSetup && titleScreenHas48x2Graphic()) {
              appendCompileLog('The title screen does not fit in a bank as it is: trying it with its 48x2 graphics sharing one setup routine.', 'stage');
              return false;
            }
            continue;
          }
        }
        const textMinikernelActive = BlocklyBB.isTextMinikernelActive();
        const reservedMusicBank = musicReservedBank(maxBanks, textMinikernelActive, minRelocationBankFor(config));
        const banks = getRelocationBanks();
        let candidate = pickRelocationCandidate(banks, !!reservedMusicBank, primaryBankFor(config));
        let bank = candidate && (
          candidate.kind === 'musicBanks' && reservedMusicBank ?
            reservedMusicBank :
            pickNextBank(banks, maxBanks, textMinikernelActive,
                reservedMusicBank ? new Set([reservedMusicBank]) : null, minRelocationBankFor(config),
                membersOf(candidate).map(({kind}) => kind)));

        // The bank that is too full is not the one the units start in: moving more out of that one does not help, the bank that
        // is over has to give up some of its units (the fallback just below does that).
        const overflowingBank = parseOverflowingBank(e.dasmStdout);
        const bank1Echo = parseBank1FreeBytesEcho(e.dasmStdout);
        const spaceMatches = [...((e.dasmStdout || '').matchAll(/(-?\d+) bytes of ROM space left in bank (\d+)/g))];
        lastSpaceLeft = {};
        const reportedNow = {};
        spaceMatches.forEach((match) => {
          lastSpaceLeft[Number(match[2])] = Number(match[1]);
          reportedNow[Number(match[2])] = Number(match[1]);
          learnSizeScale(Number(match[2]), Number(match[1]));
          knownFree[Number(match[2])] = Number(match[1]);
        });
        learnMeasuredSize(reportedNow);
        if (attempt >= TITLE_BANK_LAST_RESORT_ATTEMPT && !titleBankLastResort) {
          titleBankLastResort = true;
          appendCompileLog('No layout fits yet: the bank of the Title Screen Kernel may now take other units too, where the assembler says it has room.');
        }
        const spaceLeft = spaceMatches.map((match) => `bank ${match[2]}: ${match[1]}`);
        appendCompileLog(`Bank ${overflowingBank === null ? '?' : overflowingBank} is over capacity; bank 1 has ${bank1Echo === null ? 'an unknown number of' : bank1Echo} bytes free.` +
          (spaceLeft.length ? ` Space left by bank: ${spaceLeft.join(', ')}.` : ''));
        const emptyThisBank = overflowingBank !== null && overflowingBank !== primaryBankFor(config) && overflowingBank !== 1 &&
          overflowingBank >= minRelocationBankFor(config) && relocatedThisBuild.length ? overflowingBank : null;
        if (emptyThisBank !== null) {
          candidate = null;
          bank = null;
        }

        // Bank 1 itself (not some other bank) is over capacity, AND nothing
        // is left in it to relocate out (candidate came back empty just
        // above) - the stuckBank fallback right below this exists to shuffle
        // content between OTHER banks, which can never shrink bank 1's own
        // fixed/mandatory footprint (the trampoline, score table, and
        // whatever of the project's own code can't be relocated at all).
        // Every one of the up-to-64 remaining attempts would fail identically
        // no matter what gets shuffled where, so this stops immediately with
        // the real, exact number instead of burning through all of them
        // first - confirmed directly against a bare-minimum DPC+ project
        // (kernel's own fixed header/score-table/startup overhead alone
        // already leaves less than a full 4096-byte bank1 budget available,
        // unlike the standard kernel).
        if (!candidate) {
          const freeBytes = parseBank1FreeBytesEcho(e.dasmStdout);
          if (freeBytes != null && freeBytes < 0 && titleOverBytes > 0) {
            // The Titlescreen Kernel was too big for every bank it was tried in, and ended in bank 1 with the others.
            lastBuildFailedForFit = true;
            appendCompileLog('Build failed.', 'error');
            const titleHint = titleScreenOverflowHint(e);
            showError(errorStorage, 'Error while compiling bBasic code', code, new Error(
                `The Title screen is ${titleOverBytes} bytes too big for a bank: its kernels and graphics take more room than one bank ` +
                'has, and they can only go in one bank. Make the title screen smaller (fewer or shorter cards, fewer different pictures ' +
                'or row color lists).'), titleHint.highlight);
            return false;
          }
          if (freeBytes != null && freeBytes < 0) {
            appendCompileLog('Build failed.', 'error');
            lastBuildFailedForFit = true;
            const bank1Error = new Error(
                `Bank 1 is ${-freeBytes} bytes over capacity, and every relocatable unit is already ` +
                'in another bank - nothing left to move out of bank 1 to fix this. Reduce bank 1\'s ' +
                'own fixed content (fewer/simpler always-resident events, a shorter startup routine, ' +
                'DPC+\'s own always-included score table, etc.) rather than adding more content ' +
                'elsewhere.' +
                // (On DPC+ the two score layouts are routines of the kernel, in its bank: see dpcscorelayout in DPCplus_kernel.asm.)
                (config.kernel === 'dpcplus' && BlocklyBB.scoreLayoutKeys().length > 1 ?
                  ` On DPC+ each score layout in the ROM (${BlocklyBB.scoreLayoutKeys().length} here: the Score tab's and the ones Set score ` +
                  'layout blocks name) is drawn by the kernel, in this bank: fewer layouts in the ROM, or one, may make it fit.' : ''));
            showError(errorStorage, 'Error while compiling bBasic code', code, bank1Error);
            return false;
          }
        }

        // Fallback for when nothing is left in bank 1 to relocate, but some
        // OTHER bank turns out to be too full too - the one case
        // pickRelocationCandidate structurally can't handle by itself,
        // since it only ever looks at units still sitting in bank 1.
        //
        // Systematically empties out ONE bank at a time (stuckBank, chosen
        // once and then held onto across attempts - see its  comment
        // above), moving its LARGEST still-untried occupant elsewhere on
        // each attempt, rather than re-guessing which bank and which unit
        // fresh every time. DASM only ever reports ONE overflowing segment
        // at a time, with no way to confirm from its error message alone
        // WHICH bank that is, let alone which of its several occupants is
        // actually responsible - re-deriving both from scratch every single
        // attempt (an earlier version of this) meant each guess almost
        // always landed on something innocent (whatever the PREVIOUS wrong
        // guess had just moved), never converging on the real cause.
        // Confirmed directly against a real project: first an unused event
        // (its  generated body is nearly empty), then a small animation,
        // each cycled through every bank and failed in all of them, while
        // the project's total content provably fit in a single 4096-byte
        // bank moments earlier - nowhere near enough content to fill five
        // others, so neither one was ever really the problem.
        //
        // Once every occupant of stuckBank has been tried elsewhere without
        // fixing anything, it's dropped so the NEXT failure picks a fresh
        // target instead of looping on a bank that was never really the
        // problem. Bounded by retriedBanksByUnit (at most maxBanks - 1
        // attempts per unit) and stuckBankTriedUnits (each occupant of a
        // given stuckBank only ever tried once), so this can't loop any
        // longer than MAX_RELOCATION_ATTEMPTS already allows for.
        // Bounded to a handful of tries (not just one) within THIS same
        // attempt: if stuckBank turns out fully exhausted (every occupant
        // already tried elsewhere), it's dropped and re-derived from
        // scratch immediately, rather than giving up on the whole build
        // right there - a freshly re-derived stuckBank always has at least
        // the just-relocated unit as an untried occupant, so this only ever
        // needs to retry a small, fixed number of times before either
        // finding a candidate or genuinely running out of banks (the outer
        // MAX_RELOCATION_ATTEMPTS is what actually bounds total build time).
        if (!candidate && relocatedThisBuild.length) {
          // A function or function_call_statement wrapper subroutine can
          // never be picked as a co-resident on its  here - see
          // computeFunctionFamilies'  comment: it has no bank-tag syntax,
          // so it can only ever move together with the rest of
          // its family. Resolved once per rederive (not per member found
          // below) since it's cheap and this fallback path is already rare.
          const wrapperNames = BlocklyBB.functionCallWrapperNames || new Set();
          const functionFamilies = computeFunctionFamilies();
          const familyForMember = (kind, name) => functionFamilies.find(
              ({members}) => members.some((m) => m.kind === kind && m.name === name));
          const familyUnitKey = (members) =>
            `family:${members.map((m) => `${m.kind}:${m.name}`).sort().join('|')}`;

          stuckBank = null;
          for (let rederive = 0; !candidate && rederive < maxBanks; rederive++) {
            if (stuckBank === null) {
              // The bank a relocation actually landed in is already recorded
              // directly on its  relocatedThisBuild entry - no need to
              // look it back up through banks[kind][name], which (unlike
              // "bank" here) has no sensible meaning for a multi-member
              // family's  synthetic "family" kind.
              // The bank the assembler reported, or else the fullest by the estimates (the last unit moved is not a better
              // guess: the units go to the emptiest bank, so it is the one least likely to be too full).
              const bankBytes = estimateBankBytes(banks);
              const poolBanks = Object.keys(bankBytes).map(Number).filter((bank) =>
                bank >= minRelocationBankFor(config) && bank !== reservedMusicBank);
              stuckBank = emptyThisBank !== null ? emptyThisBank : poolBanks.length ?
                poolBanks.reduce((best, bank) => (bankBytes[bank] > bankBytes[best] ? bank : best)) :
                relocatedThisBuild[relocatedThisBuild.length - 1].bank;
            }
            if (!stuckBank || stuckBank === 1) break;

            const coResidents = [];
            const addedFamilyKeys = new Set();
            ['eventBanks', 'graphicsBanks', 'musicBanks', 'subroutineBanks', 'functionBanks'].forEach((kind) => {
              Object.entries(banks[kind] || {}).forEach(([name, unitBank]) => {
                if (unitBank !== stuckBank) return;
                const isWrapper = kind === 'subroutineBanks' && wrapperNames.has(name);
                if (kind === 'functionBanks' || isWrapper) {
                  const family = familyForMember(kind, name);
                  const members = family ? family.members : [{kind, name}];
                  const unitKey2 = familyUnitKey(members);
                  if (stuckBankTriedUnits.has(unitKey2) || addedFamilyKeys.has(unitKey2)) return;
                  addedFamilyKeys.add(unitKey2);
                  coResidents.push({
                    kind: 'family',
                    name: members.map((m) => m.name).join(', '),
                    size: estimateFamilySize(members),
                    members,
                    unitKey: unitKey2,
                  });
                  return;
                }
                const unitKey2 = `${kind}:${name}`;
                if (!stuckBankTriedUnits.has(unitKey2)) {
                  coResidents.push({kind, name, size: estimatedUnitBytes(kind, name), unitKey: unitKey2});
                }
              });
            });
            // The Title Screen Kernel is the biggest unit by far, and moving it first just made the next bank too full for it (it went round
            // the banks): it is left where it is, and the other units go.
            const isTitleKernel = (unit) => unit.kind === 'subroutineBanks' && unit.name === TITLE_SCREEN_SUBROUTINE_NAME;
            // (A unit that no bank is known to have room for goes after the ones that fit somewhere.)
            const roomiest = Math.max(-1, ...Object.keys(knownFree).map(Number).filter((b) => b !== stuckBank && (b >= minRelocationBankFor(config) || b === primaryBankFor(config)) &&
              b !== reservedMusicBank).map((b) => knownFree[b]));
            const fitsSomewhere = (unit) => roomiest < 0 || Object.keys(knownFree).length === 0 || sizeOf(unit.unitKey, unit.size) * FIT_MARGIN_RATIO + FIT_MARGIN_BYTES <= roomiest;
            coResidents.sort((a, b) => (isTitleKernel(a) - isTitleKernel(b)) || (!fitsSomewhere(a) - !fitsSomewhere(b)) || (b.size - a.size));
            const next = coResidents[0];
            if (!next) {
              // Every occupant of this bank has already been tried
              // elsewhere without fixing anything - it probably isn't the
              // real problem. Drop it and loop around to derive a fresh
              // target instead.
              stuckBank = null;
              stuckBankTriedUnits.clear();
              continue;
            }

            stuckBankTriedUnits.add(next.unitKey);
            const unitKey = next.unitKey;
            if (!retriedBanksByUnit.has(unitKey)) retriedBanksByUnit.set(unitKey, new Set());
            const triedBanks = retriedBanksByUnit.get(unitKey);
            triedBanks.add(stuckBank);
            // A music unit always goes straight back to its  reserved
            // bank (same rule the primary candidate path above enforces) -
            // never left to the generic pool below, which would otherwise
            // let it land anywhere, including a bank shared with unrelated
            // graphics/event/subroutine content it's meant to have entirely
            // to itself. Also excluded from the generic pool given TO
            // non-music units, for the same reason in reverse - confirmed
            // directly as a real bug: without this, this fallback (unlike
            // the primary path) could dump ordinary content into the bank
            // reserved for music, or bounce music itself through several
            // unrelated banks before ever reaching its real one.
            if (next.kind === 'musicBanks' && reservedMusicBank && !triedBanks.has(reservedMusicBank)) {
              candidate = {kind: next.kind, name: next.name};
              bank = reservedMusicBank;
            } else if (next.kind !== 'musicBanks') {
              // Balanced by current occupancy (same as pickNextBank's
              // primary use above), not just "lowest untried bank number" -
              // confirmed directly as a real bug: the untried-lowest-number
              // version piled the vast majority of a project's content into
              // bank 2 while later banks sat completely empty, since once
              // bank 1's "still there" candidates run out (which happens
              // within the first few attempts), nearly every relocation for
              // the rest of the build goes through this exact fallback path.
              // Every bank already tried for THIS unit (triedBanks, which
              // already includes stuckBank - added a few lines above) is a
              // HARD exclusion, not a soft penalty - see pickNextBank's
              // comment for why a softer version of this (letting a
              // previously-tried bank stay pickable, just deprioritized)
              // caused a different real bug, a unit oscillating forever
              // between the same two equally-penalized banks.
              const excludeBanks = new Set([reservedMusicBank, ...triedBanks, ...titleKernelBankFor(next)].filter(Boolean));
              let nextBank = pickNextBank(banks, maxBanks, textMinikernelActive, excludeBanks,
                  minRelocationBankFor(config), [next.kind], primaryBankFor(config), sizeOf(next.unitKey, next.size));
              // Every available bank has now been tried for this ONE unit
              // (not the whole build - see the outer stuckBank exhaustion
              // check above, a separate case) - rather than give up on it
              // for the rest of the build the way a permanent hard exclusion
              // would, its  tried-set is reset here and it gets one more
              // fresh attempt (still never straight back to stuckBank
              // itself, the one place a move is guaranteed to be a no-op).
              // A bank that didn't fit this unit alongside 40 attempts' worth
              // of OTHER since-moved content may well fit it now that
              // everything around it has changed.
              if (!nextBank) {
                triedBanks.clear();
                triedBanks.add(stuckBank);
                nextBank = pickNextBank(banks, maxBanks, textMinikernelActive,
                    new Set([reservedMusicBank, stuckBank].filter(Boolean)), minRelocationBankFor(config), [next.kind],
                    primaryBankFor(config));
              }
              if (nextBank) {
                candidate = {kind: next.kind, name: next.name, members: next.members};
                bank = nextBank;
                noteMove(sizeOf(next.unitKey, next.size), stuckBank, nextBank, next.unitKey, next.size);
              }
            }
          }
        }

        if (candidate && bank) {
          // Same "family moves as one unit" expansion as the proactive
          // pre-pass above.
          membersOf(candidate)
              .forEach(({kind, name}) => setRelocationBank(kind, name, bank));
          relocatedThisBuild.push({kind: candidate.kind, name: candidate.name, bank, members: candidate.members});
          if (candidate.kind === 'subroutineBanks' && candidate.name === TITLE_SCREEN_SUBROUTINE_NAME) {
            // Only an overflow of a bank other than bank 1 says the title screen is too big: bank 1 over by some bytes with the kernel
            // moved out is bank 1 itself being full, whatever the title screen is (the message would then blame the wrong thing).
            const overflowedBank = parseOverflowingBank(e.dasmStdout);
            if (overflowedBank !== null && overflowedBank !== 1) {
              titleOverBytes = Math.max(titleOverBytes, parseBankOverflowBytes(e.dasmStdout, overflowedBank));
            }
          }
          if (!BlocklyBB.titleShareSetup && titleOverBytes > 0 && attempt >= TITLE_COMPACT_GIVE_UP_ATTEMPTS && titleScreenHas48x2Graphic()) {
            appendCompileLog('The title screen does not fit in a bank as it is: trying it with its 48x2 graphics sharing one setup routine.', 'stage');
            return false;
          }
          // Not an 'error'-level entry - an overflow here is an expected,
          // automatically-handled part of the relocation retry loop, not a
          // real problem the user needs to act on (see isOverflowError's
          // comment); only a failure that survives every retry (below) is
          // shown in red.
          appendCompileLog(
              `Bank overflow - relocating ${candidate.kind.replace('Banks', '')} "${candidate.name}" to bank ${bank}, retrying...`);
          // The assembler says how many bytes the bank is over by, so units are moved until about that many bytes are out, not one
          // per compile (each compile takes seconds).
          const scaledBytes = (unit) => unit.size * bytesPerChar(unit.kind);
          let stillOver = parseBankOverflowBytes(e.dasmStdout, primaryBankFor(config)) - scaledBytes(candidate);
          while (stillOver > 0 && emptyThisBank === null) {
            const more = pickRelocationCandidate(getRelocationBanks(), !!reservedMusicBank, primaryBankFor(config));
            if (!more || more.kind === 'musicBanks') break;
            const moreBank = pickNextBank(getRelocationBanks(), maxBanks, textMinikernelActive,
                new Set([reservedMusicBank, ...titleKernelBankFor(more)].filter(Boolean)), minRelocationBankFor(config),
                membersOf(more).map(({kind}) => kind));
            if (!moreBank) break;
            membersOf(more).forEach(({kind, name}) => setRelocationBank(kind, name, moreBank));
            relocatedThisBuild.push({kind: more.kind, name: more.name, bank: moreBank, members: more.members});
            appendCompileLog(`Also relocating ${more.kind.replace('Banks', '')} "${more.name}" to bank ${moreBank}.`);
            stillOver -= scaledBytes(more);
          }
          // The same for a bank other than the one the units start in: the unit just moved came out of the bank the assembler says is
          // over, so more of the biggest units in that bank follow it until about the overflow is out. Families and music stay
          // for the one-at-a-time path above.
          // The biggest units of a bank that is over go to the banks they fit in, until about `over` bytes are out (skip: a unit already moved).
          const evictFromBank = (fromBank, overBytes, skip) => {
            let over = overBytes;
            const wrapperNames = BlocklyBB.functionCallWrapperNames || new Set();
            const occupants = [];
            const banksNow = getRelocationBanks();
            ['eventBanks', 'graphicsBanks', 'subroutineBanks'].forEach((kind) => {
              Object.entries(banksNow[kind] || {}).forEach(([name, unitBank]) => {
                if (unitBank !== fromBank || (kind === 'subroutineBanks' && wrapperNames.has(name)) ||
                  (skip && skip.kind === kind && skip.name === name) || (kind === 'subroutineBanks' && name === TITLE_SCREEN_SUBROUTINE_NAME)) return;
                occupants.push({kind, name, size: estimatedUnitBytes(kind, name), key: `${kind}:${name}`});
              });
            });
            occupants.sort((a, b) => sizeOf(b.key, b.size) - sizeOf(a.key, a.size));
            for (const unit of occupants) {
              if (over <= 0) break;
              const unitKey = unit.key;
              if (!retriedBanksByUnit.has(unitKey)) retriedBanksByUnit.set(unitKey, new Set());
              const triedBanks = retriedBanksByUnit.get(unitKey);
              triedBanks.add(fromBank);
              const toBank = pickNextBank(getRelocationBanks(), maxBanks, textMinikernelActive,
                  new Set([reservedMusicBank, ...triedBanks, ...titleKernelBankFor(unit)].filter(Boolean)), minRelocationBankFor(config),
                  [unit.kind], primaryBankFor(config), sizeOf(unitKey, unit.size));
              if (!toBank) continue;
              noteMove(sizeOf(unitKey, unit.size), fromBank, toBank, unitKey, unit.size);
              setRelocationBank(unit.kind, unit.name, toBank);
              stuckBankTriedUnits.add(unitKey);
              relocatedThisBuild.push({kind: unit.kind, name: unit.name, bank: toBank});
              appendCompileLog(`Also relocating ${unit.kind.replace('Banks', '')} "${unit.name}" to bank ${toBank}.`);
              over -= sizeOf(unitKey, unit.size);
            }
          };
          // The same for a bank other than the one the units start in: the unit just moved came out of the bank the assembler says is
          // over, so more of the biggest units in that bank follow it until about the overflow is out. Families and music stay
          // for the one-at-a-time path above.
          if (emptyThisBank !== null && candidate.kind !== 'musicBanks') {
            if (overBank === emptyThisBank) overStreak++;
            else {
              overBank = emptyThisBank;
              overStreak = 0;
            }
            const reportedOver = parseBankOverflowBytes(e.dasmStdout, emptyThisBank);
            evictFromBank(emptyThisBank, (reportedOver > 0 ? reportedOver : OVER_UNKNOWN_BYTES * (2 ** Math.min(overStreak, 4))) -
              sizeScale * (candidate.kind === 'family' ? estimateFamilySize(candidate.members) : estimatedUnitBytes(candidate.kind, candidate.name)),
            candidate);
            // Other banks the assembler also reported as over (it says how much each is over): they give up units too.
            Object.keys(lastSpaceLeft).map(Number).filter((b) => b !== emptyThisBank && lastSpaceLeft[b] < 0 && b > 1 && b !== primaryBankFor(config) &&
              b >= minRelocationBankFor(config) && b !== reservedMusicBank).forEach((b) => evictFromBank(b, -lastSpaceLeft[b] * 1.05, null));
          }
          continue;
        }
      }
      appendCompileLog('Build failed.', 'error');
      // Appended so a failure can be fully diagnosed from just the copy-pasted
      // error banner text - same info someone would otherwise have to open
      // devtools and read hooks/relocation-banks.js's in-memory state to get.
      // relocatedThisBuild is this build's  history (what got moved where,
      // in order) - empty means the very first compile attempt already
      // failed and nothing was even tried yet.
      const diagnostics = {
        ...getRelocationBanks(),
        relocatedThisBuild,
        // Which unit keys the relocator can currently see at all - e.g. an
        // empty "music" array despite a music_play_song block existing in
        // the project means resolveProjectMusic returned null this build
        // (muted audio, or no song actually referenced), not that music
        // failed to relocate.
        debugUnitKeys: {
          graphics: BlocklyBB.getGraphicsUnitKeys(),
          music: BlocklyBB.getMusicUnitKeys(),
          subroutines: BlocklyBB.getSubroutineNames(),
          functions: BlocklyBB.getFunctionNames(),
        },
      };
      const titleScreenHint = titleScreenOverflowHint(e);
      const annotatedError = new Error(
          `${e.message}${titleScreenHint.text}${romSizeOverflowHint(e, config)}\n\n` +
          `Bank assignments at failure:\n${JSON.stringify(diagnostics, null, 2)}`);
      lastBuildFailedForFit = isOverflowError(e);
      showError(errorStorage, 'Error while compiling bBasic code', code, annotatedError, titleScreenHint.highlight);
      return false;
    }
  }
  // Reached only if every single attempt up to MAX_RELOCATION_ATTEMPTS kept
  // finding SOME new combination worth trying (see the retry loop's
  // comment) without ever actually succeeding - i.e. genuine exhaustion of
  // the attempt budget itself, not the "nothing left to try" case the loop
  // above already reports by itself (that one returns straight from inside
  // the loop, never reaching here). Without this, a project stuck this way
  // silently returned false with NOTHING shown at all - confirmed directly:
  // the error banner stayed completely empty after a build spent about a
  // minute (all 64 real, blocking compile attempts) failing over and over.
  const diagnostics = {
    ...getRelocationBanks(),
    relocatedThisBuild,
    debugUnitKeys: {
      graphics: BlocklyBB.getGraphicsUnitKeys(),
      music: BlocklyBB.getMusicUnitKeys(),
      subroutines: BlocklyBB.getSubroutineNames(),
    },
  };
  lastBuildFailedForFit = isOverflowError(lastFailure);
  appendCompileLog('Build failed.', 'error');
  const titleScreenHint = titleScreenOverflowHint(lastFailure);
  showError(errorStorage, 'Error while compiling bBasic code', lastCode,
      new Error(`The code and data do not fit in the banks: gave up after trying ${MAX_RELOCATION_ATTEMPTS} different bank combinations ` +
        'without finding one that compiles (the banks the main game loop and the kernel use cannot give anything up).' +
        `${titleScreenHint.text}${romSizeOverflowHint(lastFailure, configurationStorage.value)}\n\n` +
        `Bank assignments at failure:\n${JSON.stringify(diagnostics, null, 2)}\n\n` +
        'The last assembler messages (a bank that is over capacity makes the assembler report many lines that are not the cause):\n' +
        `${(lastFailure && lastFailure.message) || 'Ran out of relocation attempts.'}`), titleScreenHint.highlight);
  return false;
};

// A synthetic single-block program - "On Title screen update: Draw title
// screen [screenId]" - matching the exact pattern titlescreen_draw's
// tooltip recommends ("call this repeatedly... for as long as you want it
// shown"). No "Change state to Title screen" block needed alongside it:
// bbasic.bb.hbs's template (see systemStartEvent/titleStartEvent/
// titleUpdateEvent) already runs Title state unconditionally right after
// boot, before ever falling into the main gameplay loop - title_update
// starts running every frame from power-on with no explicit state block at
// all, exactly like a real project's title screen normally starts out.
const buildTitleScreenPreviewXml = (screenId) =>
  `<xml xmlns="https://developers.google.com/blockly/xml">` +
    `<block type="event_block">` +
      `<field name="EVENT">title_update</field>` +
      `<statement name="DO">` +
        `<block type="titlescreen_draw">` +
          `<field name="SCREEN">${screenId}</field>` +
        `</block>` +
      `</statement>` +
    `</block>` +
  `</xml>`;

/**
 * Compiles a tiny, throwaway ROM that does nothing but show one Title
 * screen page, and loads it into the preview emulator - lets a single card
 * be test-played without building (or disturbing) the real project's
 * compiled ROM, "ROM up to date" status, ROM capacity numbers, or Generated
 * Code tab content, all of which stay exactly as they were before this was
 * called. Deliberately NOT a thin wrapper around buildRom() above - that
 * function's side effects (setCompiledRomBytes/markRomUpToDate/
 * setRomCapacity/recordSuccessfulRelocationBanks/useGeneratedBasic) are all
 * specifically about the REAL project's last build, and would have
 * been silently overwritten with data about this one-off synthetic program
 * instead had this reused it directly.
 * @param {number|string} screenId Which Title Screen tab page to show
 *   (screen.id, same value titlescreen_draw's SCREEN field expects).
 * @return {!Promise<boolean>} Whether the preview ROM was built and loaded.
 */
export const buildTitleScreenPreviewRom = (screenId) => buildPreviewRom({
  name: `Title Screen ${screenId}`,
  xml: buildTitleScreenPreviewXml(screenId),
  titleScreen: true,
  onlyTitleScreenId: screenId,
});

// Same throwaway-ROM preview for one Background tab card: "System start:
// Background [id]", then the normal game loop draws it. The ROM only
// contains what that block uses (unused backgrounds are left out).
// The block that shows a preview's name on the Text Minikernel's first line:
// centered when it fits the 12 characters of the row, scrolled when longer.
const previewNameBlockXml = (name) => {
  const text = String(name || '').toUpperCase().split('').map((char) => CHAR_TO_GLYPH[char] ? char : ' ').join('').trim();
  const escape = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (text.length > TEXT_MESSAGE_LENGTH) {
    const number = (value) => `<shadow type="math_number"><field name="NUM">${value}</field></shadow>`;
    return `<block type="text_minikernel_show_scroll"><field name="TEXT">${escape(text)}</field>` +
      `<field name="START_AT_END">FALSE</field>` +
      `<value name="SCROLL_SPEED">${number(8)}</value><value name="SCROLL_PAUSE">${number(30)}</value>`;
  }
  const centered = ' '.repeat(Math.floor((TEXT_MESSAGE_LENGTH - text.length) / 2)) + text;
  return `<block type="text_minikernel_show"><field name="TEXT">${escape(centered)}</field>`;
};

// The name line of a preview (the steps of its blocks), or none when the Options tab turns the names off.
const previewNameSteps = (name) => ((useConfigurationStorage().value || {}).previewShowNames === false ? [] : [previewNameBlockXml(name)]);

// Setting every preview needs: the 12-character row, and the score (which
// the text replaces) left on.
const PREVIEW_TEXT_CONFIG = {
  textMaxDisplayWidth: TEXT_MESSAGE_LENGTH,
  scoreBkColor: 0,
  // The debug displays that write numbers into the score.
  enableCycleScore: false,
  enableScanlinesDebug: false,
};

// The score of the Playfield, Scene and Sprite previews: left out, unless the project shows the remaining CPU cycles as the score (Options
// tab), when the preview shows them too (not with PXE, whose kernel has no cycle score).
const previewScoreConfig = () => {
  const config = useConfigurationStorage().value || {};
  return cycleScoreOn(config) ? {enableCycleScore: true, showScore: true} : {showScore: false};
};

// A preview of a 7800 project (see build7800PreviewRom in hooks/rom-7800.js): the blocks in the system start event, then the game loop
// draws the screen. Only the sprites the blocks name are in the program, and the score is left out.
const preview7800Xml = (steps) => {
  const chain = steps.map((step) => step + '<next>').join('') + steps.map(() => '</next></block>').join('');
  return '<xml xmlns="https://developers.google.com/blockly/xml"><block type="event_block"><field name="EVENT">system_start</field>' +
    `<statement name="DO">${chain}</statement></block></xml>`;
};
const PREVIEW_7800_CONFIG = {showScore: false};
// A 7800 program's making, its generator's warnings (what it left out or changed, see generators/b7800.js) put in the compile log.
const withGeneratorWarnings7800 = (generate) => () => {
  const source = generate();
  (B7800.warnings || []).forEach((text) => appendCompileLog(text, 'warning'));
  return source;
};
// The name line of a 7800 preview: the same block as the 2600's, on the screen's last row (a zone), over the map (the preview has no
// score). None when the Options tab turns the names off.
const previewNameSteps7800 = (name) => {
  const config = useConfigurationStorage().value || {};
  if (config.previewShowNames === false) return [];
  const options = options7800Of(config);
  const row = Math.floor(options.screenHeight / options.zoneHeight) - 1;
  return [previewNameBlockXml(name) + `<value name="ROW"><shadow type="math_number"><field name="NUM">${row}</field></shadow></value>`];
};

export const buildBackgroundPreviewRom = (backgroundId, name) => {
  if (is7800(useConfigurationStorage().value)) {
    return buildPreviewRom({
      name: name ? `Background ${backgroundId} (${name})` : `Background ${backgroundId}`,
      configOverride: PREVIEW_7800_CONFIG,
      xml: preview7800Xml([`<block type="background_set_select"><field name="VAR">${backgroundId}</field>`, ...previewNameSteps7800(name)]),
    });
  }
  // Both players hidden, so only the background shows.
  const hide = (player) => `<block type="sprite_player_set"><field name="PLAYER">${player}</field>` +
    `<field name="VAR">player${player}visibility</field><value name="VALUE"><shadow type="math_number">` +
    `<field name="NUM">0</field></shadow></value>`;
  // With a color for each row of the background (DPC+), the colors of the background itself show; setting one color would paint over them all.
  const projectConfig = useConfigurationStorage().value || {};
  const rowBackgroundColors = projectConfig.kernel === 'dpcplus' && !!projectConfig.enableDpcPlusBkColors;
  const steps = [
    `<block type="background_set_select"><field name="VAR">${backgroundId}</field>`,
    // The screen behind the playfield is black.
    ...(rowBackgroundColors ? [] : [`<block type="background_set_color"><field name="VAR">COLUBK</field><value name="VALUE">` +
      `<shadow type="math_number"><field name="NUM">0</field></shadow></value>`]),
    ...previewNameSteps(name),
    hide(0),
    hide(1),
  ];
  const chain = steps.map((step) => step + '<next>').join('') + steps.map(() => '</next></block>').join('');
  return buildPreviewRom({
    name: name ? `Background ${backgroundId} (${name})` : `Background ${backgroundId}`,
    // The score area is left out whether score fade is on or off, so the text row sits in the same place.
    configOverride: {...PREVIEW_TEXT_CONFIG, ...previewScoreConfig()},
    xml: `<xml xmlns="https://developers.google.com/blockly/xml">` +
      `<block type="event_block"><field name="EVENT">system_start</field>` +
      `<statement name="DO">${chain}</statement></block></xml>`,
  });
};

// Same for one scene of the Scene tab: the project as it is, with the blocks of the scene run once at the start (the ones a "Set scene" block
// stands for, see utils/scene.js), so the playfield and the sprites show as placed. A sprite that is not in the scene is hidden.
export const buildScenePreviewRom = (table) => {
  const config = useConfigurationStorage().value || {};
  // The playfield offset areas of the scene move in the preview, as they do in a game (an event that works them while the scene is showing).
  const offsets = sceneTablesHaveOffsets([table]);
  // A 7800 preview has only the sprites the scene names (its name on the last row, no score).
  if (is7800(config)) {
    const named = previewNameSteps7800(table.name);
    return buildPreviewRom({
      name: `Scene ${table.id}${table.name ? ` (${table.name})` : ''}`,
      configOverride: PREVIEW_7800_CONFIG,
      xml: '<xml xmlns="https://developers.google.com/blockly/xml"><block type="event_block"><field name="EVENT">system_start</field>' +
        `<statement name="DO">${named.map((step) => step + '<next>').join('')}${sceneBlocksXml(table, config, offsets)}` +
        `${named.map(() => '</next></block>').join('')}</statement></block>${offsets ? triggerEventXml([table], config, false) : ''}</xml>`,
    });
  }
  const hide = (player) => `<block type="sprite_player_set"><field name="PLAYER">${player}</field>` +
    `<field name="VAR">player${player}visibility</field><value name="VALUE"><shadow type="math_number">` +
    `<field name="NUM">0</field></shadow></value>`;
  // The name of the scene shows on the Text Minikernel's first line, as the previews of a playfield and of a sprite show theirs.
  const steps = [...previewNameSteps(table.name), hide(0), hide(1)];
  const chain = steps.map((step) => step + '<next>').join('') + sceneBlocksXml(table, config, offsets) + steps.map(() => '</next></block>').join('');
  const offsetEvent = offsets ? triggerEventXml([table], config, false) : '';
  return buildPreviewRom({
    name: `Scene ${table.id}${table.name ? ` (${table.name})` : ''}`,
    // The score area is left out, so the text row sits in the same place as in the other previews.
    configOverride: {...PREVIEW_TEXT_CONFIG, ...previewScoreConfig()},
    xml: `<xml xmlns="https://developers.google.com/blockly/xml">` +
      `<block type="event_block"><field name="EVENT">system_start</field>` +
      `<statement name="DO">${chain}</statement></block>${offsetEvent}</xml>`,
  });
};

// Same for one Player tab animation: only Player 0 shows, playing that
// animation (looping) roughly centered on a black screen with no playfield.
// animationIndex is its position in the list (the value the "set animation"
// block's dropdown holds). centerX is the middle of the lit pixels (in sprite
// pixels from the left, over every frame), height the sprite's height in rows
// and widthScale 1/2/4, so the sprite ends up centered.
export const buildPlayerAnimationPreviewRom = (animationIndex, centerX, height, widthScale, spriteColors, name) => {
  // A 7800 sprite's x and y are its top left corner (in color clocks and lines; centerX and height are in them too): Player 0 is put in the
  // middle of the screen (no background block: none is drawn; no score).
  const projectConfig = useConfigurationStorage().value || {};
  if (is7800(projectConfig)) {
    const set7800 = (variable, value) => `<block type="sprite_player_set"><field name="PLAYER">0</field>` +
      `<field name="VAR">player0${variable}</field><value name="VALUE"><shadow type="math_number"><field name="NUM">${value}</field></shadow></value>`;
    return buildPreviewRom({
      name: name ? `Player animation ${animationIndex} (${name})` : `Player animation ${animationIndex}`,
      configOverride: PREVIEW_7800_CONFIG,
      xml: preview7800Xml([
        set7800('x', Math.max(0, Math.min(159, Math.round(80 - centerX)))),
        set7800('y', Math.max(0, Math.round((options7800Of(projectConfig).screenHeight - (height || 8)) / 2))),
        `<block type="sprite_player_set_animation"><field name="PLAYER">0</field><field name="VAR">${animationIndex}</field>` +
          '<field name="RESTART">TRUE</field><field name="START">1</field><field name="LOOP">TRUE</field>',
        ...previewNameSteps7800(name),
      ]),
    });
  }
  const num = (value) => `<value name="VALUE"><shadow type="math_number">` +
    `<field name="NUM">${value}</field></shadow></value>`;
  const setPlayer = (player, variable, value) =>
    `<block type="sprite_player_set"><field name="PLAYER">${player}</field>` +
    `<field name="VAR">player${player}${variable}</field>${num(value)}`;
  // A player's x is one more than the screen pixel its left edge sits on, so
  // the middle of the 160-pixel screen is x 81 for a sprite's middle. A player's
  // y is the BOTTOM of the sprite (it is drawn upwards from there, one row per
  // 2 scanlines, and the first scanline of the picture is about y 1). The
  // sprite area runs from y 1 down through the playfield's rows (each as many y
  // units tall as the playfield's row divisor), the score below it, so its
  // middle is half way along that and the sprite's bottom goes half its height
  // below it.
  const config = useConfigurationStorage().value || {};
  const middle = effectiveBackgroundRows(config) * pfRowDivisorFor(config) / 2 - 1;
  const x = Math.round(81 - centerX * (widthScale || 1));
  // The block that sets y converts the standard kernel's units for DPC+ (2 * y minus the tallest sprite's height in
  // lines, see sprite_player_set), so the value is worked back from where the top edge should be: the sprite
  // centered on the shortened screen the text leaves (the preview always hides the score).
  const dpcPlus = config.kernel === 'dpcplus';
  const y = dpcPlus ?
    Math.min(191, Math.max(1, Math.round((dpcPlusTextScreenLines(false, false, true) / 2 - (height || 8) +
      BlocklyBB.dpcPlusSpriteLines()) / 2))) :
    Math.min(191, Math.max(1, Math.round(middle + (height || 8) / 2)));
  const steps = [
    // Playfield memory (Superchip RAM, say) holds whatever the emulator powered up with, which would show as lines.
    `<block type="background_clear">`,
    `<block type="background_set_color"><field name="VAR">COLUBK</field>${num(0)}`,
    // 0 = no background: the game loop would otherwise load background 1 on its first pass.
    `<block type="background_set">${num(0)}`,
    ...previewNameSteps(name),
    setPlayer(1, 'visibility', 0),
    // White unless the animation has row colors.
    ...(spriteColors ? [] : [setPlayer(0, 'realcolor', 0x0E)]),
    setPlayer(0, 'x', x),
    setPlayer(0, 'y', y),
    `<block type="sprite_player_set_animation"><field name="PLAYER">0</field>` +
      `<field name="VAR">${animationIndex}</field><field name="LOOP">TRUE</field>`,
  ];
  // Each block nests inside the previous one's <next>.
  const chain = steps.map((step) => step + '<next>').join('') + steps.map(() => '</next></block>').join('');
  return buildPreviewRom({
    name: `Player animation ${animationIndex}`,
    // The score area is left out, as in the Background preview, so the text row sits in the same place on every kernel.
    configOverride: {...PREVIEW_TEXT_CONFIG, ...previewScoreConfig(), previewAnimationOnly: animationIndex,
      ...(spriteColors ? {enablePlayer0SpriteColors: true, enablePlayer1SpriteColors: true} : {})},
    xml: `<xml xmlns="https://developers.google.com/blockly/xml">` +
      `<block type="event_block"><field name="EVENT">system_start</field>` +
      `<statement name="DO">${chain}</statement></block></xml>`,
  });
};

const buildPreviewRom = async ({name, xml, titleScreen = false, configOverride = null, onlyTitleScreenId = null}) => {
  // See buildInProgress's comment near the top of this file - running
  // this concurrently with a real buildRom() (or another preview) corrupted
  // BOTH builds' output before this guard existed, since they share
  // Blockly.BBasic's module-level scratch state across the awaits either
  // one's WASM-backed compile pipeline yields on.
  if (buildInProgress.value) {
    appendCompileLog('Another build is already in progress - try again once it finishes.', 'error');
    return false;
  }
  buildInProgress.value = true;
  setEmulatorPaused(true);
  const errorStorage = useErrorStorage();
  const configurationStorage = useConfigurationStorage();
  // A 7800 project's preview is a 7800basic program (the override in place only while it is generated, as below).
  if (is7800(configurationStorage.value)) {
    try {
      clearCompileLog();
      const generate = () => {
        const original = configurationStorage.value;
        const romOutdated = useRomOutdated();
        const wasOutdated = romOutdated.value;
        configurationStorage.value = {...(original || {}), ...(configOverride || {})};
        try {
          return withHeadlessWorkspace((workspace) => B7800.workspaceToCode(workspace), xml);
        } finally {
          configurationStorage.value = original;
          romOutdated.value = wasOutdated;
        }
      };
      return await build7800PreviewRom(name, withGeneratorWarnings7800(generate), () => B7800.graphicFiles || {});
    } finally {
      buildInProgress.value = false;
      setEmulatorPaused(false);
    }
  }
  try {
    clearCompileLog();
    appendCompileLog(`Building a preview of ${name}...`, 'stage');
    // Starts every preview from a clean slate rather than whatever
    // relocation state the last REAL build (or a previous preview) happened
    // to leave behind - resetRelocationBanks()'s effect is purely an
    // in-memory working set for whichever build is currently running, not
    // anything that needs to be restored again afterward for the real
    // project's next build to behave correctly (that build resets it
    // again itself, the same first step buildRomInner() above always takes).
    resetRelocationBanks();
    // Gives the Titlescreen Kernel a bank to itself, matching the
    // Titlescreen Kernel's documentation ("make sure that the minikernel
    // has the bank fully to itself" - its troubleshooting section). Pinning
    // _titlescreen_system to bank 2 alone isn't enough, though - confirmed
    // directly (raw main.asm inspection) that the trailing "bank 1"
    // statement generateRelocatedSections emits after a relocated section
    // is silently a no-op once a LATER bank has already been opened (DASM
    // only supports moving forward through banks, never back to one already
    // closed) - so everything compiled after it (the standard kernel's
    // always-appended files: pf_drawing/pf_scrolling/std_routines/
    // score_graphics/the footer) stayed stuck in bank 2 right alongside
    // _titlescreen_system instead of correctly landing back in bank 1,
    // exactly the entanglement the Kernel's docs warn about. Also
    // relocating gameover_start - a real event this synthetic program
    // already has, entered only via "Change state to Gameover" (never used
    // here, so nothing actually calls it - genuinely inert) - to bank 3
    // gives the file a bank AFTER the title screen's, so bank 2 closes via
    // a real forward transition (confirmed working) instead of being the
    // last bank in the file, and the standard kernel's trailing files land
    // in bank 3 instead of bank 2. gameover_start's exit already cross-
    // bank-jumps to wherever gameover_update ends up (still bank 1), the
    // same mechanism every other relocated event already relies on.
    // The banks are the ones after the bank the program starts in (primaryBankFor): bank 2 and 3 on the standard kernel, 3 and 4 on DPC+,
    // whose program starts in bank 2 (bank 1 is the DPC+ kernel's): in bank 2 the title screen shared its bank with the whole program
    // there, and a big page did not fit.
    if (titleScreen) {
      const primary = primaryBankFor(configurationStorage.value || {});
      setRelocationBank('subroutineBanks', TITLE_SCREEN_SUBROUTINE_NAME, primary + 1);
      setRelocationBank('eventBanks', 'gameover_start', primary + 2);
    }
    let code;
    // A title screen preview compiles the page it shows only: every page of the project goes into the one bank the preview gives the
    // title screens, and a project with big pages did not fit it. (Put back straight after the code is generated; nothing is saved.)
    const generateCode = () => {
      if (onlyTitleScreenId === null) return regenerateCode(xml);
      const storage = useTitleScreenStorage();
      const original = storage.value;
      const romOutdated = useRomOutdated();
      const wasOutdated = romOutdated.value;
      try {
        storage.value = {...original, screens: ((original && original.screens) || []).filter(({id}) => String(id) === String(onlyTitleScreenId))};
        return regenerateCode(xml);
      } finally {
        storage.value = original;
        romOutdated.value = wasOutdated;
      }
    };
    // The TV standard this code was generated for, read now - the compile
    // below is async, and the standard can be changed meanwhile, which would
    // pair a ROM built for one standard with the emulator spec of the other.
    let buildTvSpec;
    try {
      if (configOverride) {
        // The generator reads the project's options, so the override is in
        // place only for this synchronous generation and put straight back
        // (nothing is saved).
        const original = configurationStorage.value;
        configurationStorage.value = {...(original || {}), ...configOverride};
        // The project's Text tab messages are left out too: the name must sit
        // within the first 256 bytes of the text table (the Text Minikernel
        // indexes it with one byte), and a project with many messages pushed
        // the name past that, so only its first characters showed.
        const textStrings = useTextStringsStorage();
        const originalTextStrings = textStrings.value;
        // Writing either setting flags the real ROM as out of date; this is
        // temporary, so put that flag back as it was.
        const romOutdated = useRomOutdated();
        const wasOutdated = romOutdated.value;
        textStrings.value = {textStrings: []};
        try {
          code = generateCode();
        } finally {
          configurationStorage.value = original;
          textStrings.value = originalTextStrings;
          romOutdated.value = wasOutdated;
        }
      } else {
        code = generateCode();
      }
      // The score digits stay (the text sits beneath them) but are drawn in
      // black on the black score strip (scoreBkColor below), so they can't be seen. Plain string search,
      // a no-op if the template ever changes.
      // (Not the remaining CPU cycles, which show as the score.)
      if (!titleScreen && !(configOverride && configOverride.enableCycleScore)) {
        code = code.replace(' pfscorecolor = scorecolor', ' scorecolor = 0' + String.fromCharCode(10) + ' pfscorecolor = scorecolor');
      }
      buildTvSpec = emulatorTvSpec(useConfigurationStorage().value || {});
      // Left as the project's configured ROM size (Configuration.vue)
      // whenever it already has room for banks 1/2/3 above (bankswitched,
      // 16k or bigger) - confirmed directly as a real bug to override it
      // unconditionally: the generator's bank bookkeeping (which banks
      // must exist, reserved-bank placement, etc.) reads the REAL
      // configured romSize DURING regenerateCode() above, so forcing a
      // DIFFERENT value into the text afterward left the generator's
      // internal assumptions and the final "set romsize" text disagreeing -
      // surfaced as nonsensical bank numbers/addresses (e.g. "bank10" at a
      // $15000+ address) once the project's real setting was something
      // other than what this used to force it to. Only bumped up (and
      // ONLY the text, since this throwaway preview never gets saved/
      // exported, so nothing depends on it matching the project's real
      // cartridge size) when the project's setting genuinely doesn't have
      // room for the title screen kernel's bank at all (2k/4k/8k - not
      // bankswitched, or bankswitched with fewer than 3 banks) - \r?
      // before the end anchor is required, not optional tidiness -
      // bbasic.bb.hbs (the template this line comes from) is saved with
      // CRLF line endings, so without it \S+$ silently fails to match at
      // all (confirmed directly against a plain "\n" test string, which
      // matched fine, vs the real "\r\n" content, which didn't).
      const config = configurationStorage.value || {};
      if (titleScreen && (BANK_COUNT_BY_ROMSIZE[config.romSize] || 0) < 3) {
        code = code.replace(/^(\s*set romsize )(\S+)(\r?)$/m,
            (full, prefix, value, cr) => `${prefix}16k${/SC$/i.test(value) ? 'SC' : ''}${cr}`);
      }
      // The coprocessor program (the tilemap, the offset block, DPC+ sounds) goes in as its bytes, as in the build: left as the line that
      // names it, the program was empty and the coprocessor stopped the preview on its first call (a black screen).
      code = await fillArmProgram(code);
    } catch (e) {
      appendCompileLog('Failed to generate the preview bBasic code.', 'error');
      showError(errorStorage, `Error while generating ${name} preview code`, code, e);
      return false;
    }
    try {
      errorStorage.value = '';
      // No text minikernel/custom score font override siblings here (see
      // buildRomInner's much longer equivalent block above) - this
      // synthetic program has no text/score blocks at all, so BlocklyBB.
      // isTextMinikernelActive() is always false for it regardless of what
      // the real project uses, and there's no user-edited score font to
      // splice in - bB's stock score_graphics.asm is left as-is rather
      // than overridden with getExtendedScoreGraphics() the way
      // buildRomInner's default path does. An earlier version of this
      // forced the extended file unconditionally, on the theory that the
      // stock file didn't fit this toolchain's bank layout - confirmed
      // directly (by line count) as the wrong fix instead: the extended
      // file is 2924 lines against the stock file's 207, adding many more
      // ALWAYS-compiled symbol tables (hex/dollar/pound/etc.) regardless of
      // which font is selected, not just the chosen font's digits - real
      // extra ROM bytes that made bank 3's overflow worse, not better.
      // The name shown on the Text Minikernel (background and sprite
      // previews) needs its asm files next to the source; a copy, since the
      // cached object is shared (see buildRomInner).
      const previewDpcPlus = (configurationStorage.value || {}).kernel === 'dpcplus';
      // The override was only in place while the code was generated, so a score it hides is read from it here: the kernel's screen height
      // has to be the one of a hidden score, as the code it goes with (dpchidescore) is.
      const previewShowScore = configOverride && 'showScore' in configOverride ? configOverride.showScore :
        (configurationStorage.value || {}).showScore;
      const siblingFiles = await textMinikernelSiblingFiles(previewShowScore, false);
      await addGeneratedSiblingFiles(siblingFiles);
      if (BlocklyBB.isTextMinikernelActive()) {
        const textKernelFile = previewDpcPlus ? 'text12DPCplus.asm' : 'text12b.asm';
        const textFontOverride = await buildTextFontOverride(previewDpcPlus ? siblingFiles[textKernelFile] : null);
        if (textFontOverride) siblingFiles[textKernelFile] = textFontOverride;
      }
      const compiledResult = await compileAndAssemble(code, siblingFiles, {squish: false, showScore: previewShowScore});
      try {
        withGopher2600((gopher2600) => {
          gopher2600.setAtariVoxRequired(false);
          gopher2600.loadRom(compiledResult.output, buildTvSpec);
          gopher2600.setKeypadMode('left', false);
          gopher2600.setKeypadMode('right', false);
        });
        recordLoadedRomForRecovery(compiledResult.output, buildTvSpec);
      } catch (previewError) {
        console.error('gopher2600-wasm: failed to load the preview ROM into the emulator ' +
          '(the ROM itself compiled successfully) - try "Refresh emulator":', previewError);
      }
      appendCompileLog('Preview build succeeded.', 'stage');
      return true;
    } catch (e) {
      appendCompileLog('Preview build failed.', 'error');
      // Unlike the real build, there's no relocation retry loop to burn
      // through here - _titlescreen_system either fits its dedicated bank
      // or it doesn't, so an overflow-shaped failure here is title screen
      // data almost by construction (this build compiles nothing else that
      // could overflow a bank by itself). Still phrased as a hint, not a
      // certainty - see titleScreenOverflowHint's comment.
      const titleScreenHint = isOverflowError(e) ? titleScreenOverflowHint(e) : {text: '', highlight: ''};
      const annotatedError = isOverflowError(e) ? new Error(`${e.message}${titleScreenHint.text}`) : e;
      showError(errorStorage, `Error while compiling ${name} preview code`, code, annotatedError,
          titleScreenHint.highlight);
      return false;
    }
  } finally {
    buildInProgress.value = false;
    setEmulatorPaused(false);
  }
};
