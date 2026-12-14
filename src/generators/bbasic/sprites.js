'use strict';

import {superchipOn} from '../../utils/superchip';
import {playfieldToMatrix} from '../../utils/pixels';
import {useConfigurationStorage, usePlayerAnimationsStorage} from '../../hooks/project';
import {isPxe, playerColorPointerBase, playerCount, EXTRA_PLAYER_NAME} from '../../utils/pxe';
import {clampFrameDuration} from '../../utils/duration';
import {fireObjectName} from '../../utils/fire-object';
import {pfRowDivisorFor as exactRowDivisorFor, missileBallPfXOffset, pfColumnOf, pfMaxColumn, pfScrollColumns} from '../../utils/playfield-coords';
import {ensureArmProgram, buildPixArmCall, ARM_FIND_PIXEL_FUNCTION, buildFireBatchCall, FIRE_BATCH_SIZE} from './offset-arm';
import {rainbowTableName, rainbowTableAddress, rainbowTableValues, rainbowColor, rainbowPhaseLines, rainbowPhaseAsm} from './rainbow-range';

// batari Basic can only multiply and divide by whole numbers, and with DPC+ a row is not always a whole number of
// y steps, so the nearest whole number of steps is used.

// The lines of an assembly block as the code that is not given to normalizeIndents wants them (the missile and ball fire code is put in the program as it is):
// a block that starts with "asm" and ends with "@end", labels written "@name" and the instructions with no indent (the form every generator that is normalized
// uses), become " asm", the instructions indented, the labels in the first column, and "end".
const rawAsmLines = (lines) => {
  let inAsm = false;
  return lines.map((line) => {
    if (line === 'asm') {
      inAsm = true;
      return ' asm';
    }
    if (line === '@end') {
      inAsm = false;
      return 'end';
    }
    if (!inAsm) return line;
    return line.startsWith('@') ? line.slice(1) : `  ${line}`;
  });
};

const pfRowDivisorFor = (config) => Math.max(1, Math.round(exactRowDivisorFor(config)));
import {flagPoolVar, flagPoolBit} from './flag-pool';
import {PF_BOX_X, PF_BOX_Y, PF_BOX_HIT, callPfBox} from './pf-box-sub';
import {firstObjectNames} from './collision-names';
import {isIdMode} from '../../blocks/name-or-id';
import {fadeFlagsVarName, fadeActiveBit, effectiveBackgroundRows} from '../../blocks/background';

// The high byte of the pointers of the noise (memory read as graphics or colors): DPC+ reads the display memory at $04xx; PXE reads a page of
// its header with 256 different bytes (the lookup tables of PXEheader.asm), at $0600.
const noiseHighByte = (config) => (isPxe(config) ? '$06' : '$04');


export const DEFAULT_SPRITES={
  animations: [
    {
      id: 1,
      name: 'Example1',
      frames: [
        {
          id: 1,
          duration: 10,
          pixels: playfieldToMatrix(
              '...XXX..\n'+
            '...XXX..\n'+
            '...XXX..\n'+
            '..X.X...\n'+
            '..XXXXX.\n'+
            '....X.X.\n'+
            '...X.X..\n'+
            '..X...X.'),
        },
        {
          id: 2,
          duration: 10,
          pixels: playfieldToMatrix(
              '...XXX..\n'+
            '...XXX..\n'+
            '...XXX..\n'+
            '....X.X.\n'+
            '..XXXXX.\n'+
            '..X.X...\n'+
            '...X.X..\n'+
            '...X.X..'),
        },
      ],
    },
  ],
};

// playerAnimationsStorage is the ONE shared pool (see
// hooks/project.js's usePlayerAnimationsStorage) - both hardware players
// (Player 0 and Player 1) read from this same storage/animation list now.
export const processPlayerAnimationsStorageDefaults = (playerAnimationsStorage) => {
  const player = playerAnimationsStorage.value;
  if (!player?.animations?.length) {
    return structuredClone(DEFAULT_SPRITES);
  }
  return player;
};

// Which animation indices each player's  dispatch chain can actually be
// sent to at runtime - read by generateAnimations (generators/bbasic.js) to
// skip compiling (and paying the ROM bytes for) an animation nothing in the
// project ever selects. Per player, either a Set of reachable indices, or
// null meaning "couldn't prove which indices are reachable here, keep every
// animation" - the conservative fallback whenever playerNanimation is set
// from anything other than a literal sprite_player_animation_select block
// (an arbitrary expression, a plain number, a Data table lookup...) or
// changed by a runtime delta (sprite_player_change on Animation) - either
// way, the actual index reached at runtime isn't known until the game
// itself runs, so nothing can safely be excluded.
//
// Index 0 is always included for both players - it's processAnimations'
// dispatch-chain fallthrough default (see its "if (!animationIndex)
// return ''" - no explicit check is ever emitted for it, so it's reachable
// the instant player0animation/player1animation holds anything unmatched,
// not just a literal 0), not something a project's  blocks need to
// reference by name to reach. It is also what both players start on:
// bbasic.bb.hbs sets player0animation and player1animation to 0 at boot.
// 'player0'..'player9' for a Player block's dropdown value (players 2 to 9 are the DPC+ kernel's virtual sprites).
// The byte, per player, that remembers a "Player set width/quantity" block ran for it: 0 until then, else the size code it set plus
// one. The player's animations apply a width every frame, and leave the player's size alone once a block set it.
export const sizeSetVarName = (name) => `${name}sizeset`;
// DPC+: the frame counter value at which a player's animation has to run again (the next picture, or the end of the animation); until the
// counter gets there the animation code is not entered at all (see processAnimations in generators/bbasic.js).
export const animNextVarName = (name) => `${name}animnext`;
export const reserveAnimNextDevVars = (reserveDevVar, players) => {
  (players || new Set()).forEach((name) => {
    reserveDevVar(animNextVarName(name), undefined, `The frame counter value at which ${name}'s animation code runs next (DPC+)`);
  });
};
export const reserveSizeSetDevVars = (reserveDevVar, players) => {
  (players || new Set()).forEach((name) => {
    reserveDevVar(sizeSetVarName(name), undefined, `0, or the width/quantity code a block set for ${name} plus 1`);
  });
};

// DPC+ players whose animations have per-row colors: a block that sets or fades the player's color puts this byte to 1, and from then on the
// player is drawn in that one color (the animations stop loading their row colors) instead of the row colors.
// One bit for each player (shared bytes, eight players to a byte: see flag-pool.js).
const colorSetFamily = (name) => (Number(name.slice(6)) < 8 ? 'colorSetFlags' : 'colorSetFlagsB');
const colorSetBit = (name) => Number(name.slice(6)) % 8;
// The families the plan needs: [{family, bits}].
export const colorSetFamilies = (players) => ['colorSetFlags', 'colorSetFlagsB'].map((family) => ({
  family, bits: [...(players || [])].filter((name) => colorSetFamily(name) === family).map(colorSetBit)}));
// The player's bit, as batari Basic writes it.
export const colorOverrideRef = (Blockly, name) => `${Blockly.BBasic.nameDB_.getName(flagPoolVar(colorSetFamily(name)),
    Blockly.Names.DEVELOPER_VARIABLE_TYPE)}{${flagPoolBit(colorSetFamily(name), colorSetBit(name))}}`;
// PXE edge masking: one bit for each player a Masking block names (Players 1 to 16, eight to a byte, see flag-pool.js).
const maskFamily = (number) => `maskFlags${Math.floor(Number(number) / 8)}`;
export const maskFamilies = (players) => [0, 1, 2].map((index) => ({
  family: `maskFlags${index}`, bits: [...(players || [])].filter((number) => Math.floor(number / 8) === index).map((number) => number % 8)}));
// The player's bit, as batari Basic writes it.
export const maskRef = (Blockly, number) => `${Blockly.BBasic.nameDB_.getName(flagPoolVar(maskFamily(number)),
    Blockly.Names.DEVELOPER_VARIABLE_TYPE)}{${flagPoolBit(maskFamily(number), Number(number) % 8)}}`;
export const reserveMaskDevVars = (reserveDevVar, players) => {
  [...new Set([...(players || [])].map(maskFamily))].forEach((family) => {
    reserveDevVar(flagPoolVar(family), undefined, 'a bit for each player a Masking block was used for: edge masking on (PXE)');
  });
};
export const reserveColorOverrideDevVars = (reserveDevVar, players) => {
  [...new Set([...(players || [])].map(colorSetFamily))].forEach((family) => {
    reserveDevVar(flagPoolVar(family), undefined, 'a bit for each player that a block set or faded the color of, over its row colors');
  });
};
// The lines that mark a set color as overriding the row colors; the picture and colors are loaded again when the mark is new.
export const colorOverrideLines = (Blockly, owner) => {
  if (!Blockly.BBasic.colorOverridePlayers || !Blockly.BBasic.colorOverridePlayers.has(owner)) return '';
  const flag = colorOverrideRef(Blockly, owner);
  return `if !${flag} then ${owner}size{7} = 0
${flag} = 1
`;
};

export const playerNameOfValue = (value) => `player${/^([0-9]|1[0-6])$/.test(String(value)) ? value : '0'}`;

export const resolveUsedPlayerAnimations = (workspace) => {
  const used = {player0: new Set([0]), player1: new Set([0])};
  const unsafe = {player0: false, player1: false};
  const track = (name, index) => {
    if (!used[name]) {
      used[name] = new Set([0]);
      unsafe[name] = false;
    }
    if (Number.isInteger(index)) {
      used[name].add(index);
    } else {
      unsafe[name] = true;
    }
  };
  const animationOf = (varField) => {
    const match = /^(player\d+)animation$/.exec(varField || '');
    return match ? match[1] : null;
  };
  const selectedIndex = (valueBlock) => valueBlock && valueBlock.type === 'sprite_player_animation_select' ?
    Number(valueBlock.getFieldValue('VAR')) : NaN;
  workspace.getAllBlocks(false).forEach((block) => {
    if (block.type === 'sprite_player_set') {
      const name = animationOf(block.getFieldValue('VAR'));
      if (name) track(name, selectedIndex(block.getInputTargetBlock('VALUE')));
    } else if (block.type === 'sprite_player_set_animation' && !isIdMode(block)) {
      // Same reachability tracking as the sprite_player_set + nested
      // sprite_player_animation_select combo above, just read straight off
      // this block's PLAYER/VAR fields directly - no separate VALUE input
      // to dig into, since both are baked into one block here.
      track(playerNameOfValue(block.getFieldValue('PLAYER')), Number(block.getFieldValue('VAR')));
    } else if (block.type === 'sprite_player_set_animation') {
      // The VALUE is as arbitrary an expression as in sprite_player_set above: provably safe only
      // when a sprite_player_animation_select block is plugged into it.
      track(playerNameOfValue(block.getFieldValue('PLAYER')), selectedIndex(block.getInputTargetBlock('VALUE')));
    } else if (block.type === 'sprite_player_change') {
      const name = animationOf(block.getFieldValue('VAR'));
      if (name) track(name, NaN);
    }
  });
  // The Sprites tab's animation preview (see buildPlayerAnimationPreviewRom in
  // hooks/rom.js) shows one animation on Player 0 and hides Player 1, so only that
  // animation is built: without this, index 0 for both players came along with
  // it, and a preview of any later animation could overflow the ROM (the preview
  // has no relocation to make room).
  const previewOnly = (useConfigurationStorage().value || {}).previewAnimationOnly;
  if (Number.isInteger(previewOnly)) return {player0: new Set([previewOnly]), player1: new Set()};
  return Object.fromEntries(Object.keys(used).map((name) => [name, unsafe[name] ? null : used[name]]));
};

// Every player a sprite_player_animation_finished watch block actually
// exists for - read by bbasic.js's generateAnimations (processAnimation) to
// skip setting the "finished" bit (playerNsize{5}) on a non-looping
// animation's last frame when nothing in the project ever checks it, same
// "don't pay for a flag nothing reads" reasoning
// resolveBackgroundFadeFinishedWatches (blocks/background.js) already uses
// for color fades. A plain Set, same shape as that one - only 2 possible
// players, each either watched or not.
export const resolvePlayerAnimationFinishedWatches = (workspace) => {
  const watched = new Set();
  workspace.getAllBlocks(false).forEach((block) => {
    if (block.type !== 'sprite_player_animation_finished') return;
    watched.add(playerNameOfValue(block.getFieldValue('PLAYER')));
  });
  return watched;
};

// sprite_*_rom_noise (below) points a sprite's pointer/height straight at raw
// ROM bytes instead of a drawn graphic - the classic Yars' Revenge "neutral
// zone" trick, reading real CODE bytes, not a dedicated data table.
//
// Real bugs had to be fixed to get here, all only visible from an actual
// compile+run, not from reading the bB docs alone:
//
// 1. The very first version pointed at "commongamelogic" using
//    "pointer = commongamelogic + offset" - confirmed WRONG by a real build
//    failure ("Unknown Mnemonic 'lda commongamelogic'"), reproduced 3
//    separate times including a fresh session, so it's not flaky. Tried
//    "main" next (reached only by fallthrough/a plain "goto", confirmed
//    from the compiled output to be a direct "jmp .label", not a
//    gosub/return trampoline the way "commongamelogic" is) - identical
//    failure, "Unknown Mnemonic 'lda main'". Tried a raw hex address next
//    ("pointer = $D000 + offset", bank 1's  real RORG base per ROM size -
//    see public/bb19/includes/2600basicheader.asm) - DIFFERENT failure this
//    time ("Value in 'lda #$D000' must be <$100"): batari Basic compiles a
//    plain numeric literal here as an 8-bit IMMEDIATE load, not a 16-bit
//    address, so no bare number over 255 can work this way either. Tried a
//    small in-range constant next (confirming the "+offset" idiom's real,
//    undocumented behavior: it only ever sets the pointer's LOW byte,
//    inheriting whatever HIGH byte the last real animation-pointer
//    assignment left there that same frame) - this one compiled, but read a
//    uniform/blank memory region (a solid-color sprite, not noise) since
//    the inherited high byte wasn't pointing anywhere interesting.
//    Fixed by not using the "+offset" idiom at ALL: 2600basic.h aliases
//    player0pointerlo/player0pointerhi (and the player1 equivalents) onto
//    the exact same zero-page pair player0pointer itself is, so both bytes
//    can be set with two independent, ordinary 8-bit assignments instead -
//    no label, no 16-bit immediate, no "+" arithmetic at all. baseHigh
//    (below) is bank 1's  real RORG base address's high byte; every one
//    of those bases is page-aligned ($D000/$9000/$1000/$F000, all low byte
//    $00), so "low = 0 + offset" can never carry into the high byte - true
//    real-code noise, genuinely zero ROM cost, exactly like the original
//    Yars' Revenge trick.
// 2. This block's  line (wherever the user placed it) only ever set
//    player0pointer for a single instant - but generateAnimations() ALWAYS
//    unconditionally reassigns every player's pointer/height once per frame,
//    from inside commongamelogic, for ANY player with animation frames (even
//    a blank default one - see its "if player0frame <> 255 ... else
//    player0: %00000000" fallback), and commongamelogic runs before every
//    single drawscreen. So the animation logic silently clobbered this
//    block's  assignment before the next frame ever got drawn, no matter
//    where the block was placed. Fixed the same way background_fade_to/text-
//    scroll.js's  scrolling already solve "something needs to keep
//    happening every frame, unconditionally, right up until drawscreen":
//    this block is now a one-shot TRIGGER (stores the requested offset/
//    height in dev vars and sets an "active" flag), and a real per-frame
//    check - generateRomNoiseChecks below - is spliced into commongamelogic
//    right AFTER generateAnimations'  output, so it runs (and wins) after
//    the animation logic but still before that frame's drawscreen.
// Bank 1's  fixed base address per ROM size - confirmed against public/
// bb19/includes/2600basicheader.asm's "RORG" directive: $F000 with no
// bankswitching, $D000/$9000/$1000 for 8k/16k/32k+ (64k shares 32k's
// $1000 - both hit the "if bankswitch == 32"/"if bankswitch == 64" branches,
// which RORG to the identical address). Every one of these is already
// page-aligned (low byte $00) - deliberately not arbitrary: that's what
// makes the split-byte assignment below safe with no carry/overflow handling
// needed (see its  comment).
const ROM_NOISE_BASE_HIGH_BYTE_BY_ROMSIZE = {
  '2k': 0xF0,
  '4k': 0xF0,
  '8k': 0xD0,
  '16k': 0x90,
  '32k': 0x10,
  '64k': 0x10,
};

// superchipheader.asm (used instead of 2600basicheader.asm whenever
// Superchip RAM is on) pads the FIRST 256 bytes right at that same base
// address with "repeat 256 / .byte $ff / repend" before any real code -
// confirmed directly against a real reported bug: with Superchip on, the
// noise sprite sometimes rendered as a solid block instead of noise,
// because an offset landing in that padding reads nothing but $FF
// (all bits set = solid). Skipped by bumping the base address forward one
// full page (256 bytes, i.e. +1 on the high byte - safe since every base
// above is already page-aligned) whenever Superchip is on, landing offset 0
// on real compiled content instead. 2600basicheader.asm (Superchip off) has
// no such padding, so this only applies conditionally.
const romNoiseBaseHighByteHex = (config) => {
  const high = ROM_NOISE_BASE_HIGH_BYTE_BY_ROMSIZE[config && config.romSize] ?? 0xF0;
  const paddingPages = config && superchipOn(config) ? 1 : 0;
  return `$${(high + paddingPages).toString(16).toUpperCase()}`;
};

// One shared flags byte covers both features' "active" bits for both
// players - only ever 4 possible bits total (2 features x 2 players), same
// reasoning fadeFlagsVarName's  shared byte uses in
// blocks/background.js.
export const ROM_NOISE_FLAGS_FAMILY = 'romNoiseFlags';
// Players 2 to 9 (DPC+) have a byte for this, one bit each, so the shared byte above keeps its room.
export const ROM_NOISE_EXTRA_FAMILY = 'romNoiseExtraFlags';
export const isRomNoiseExtra = (name) => EXTRA_PLAYER_NAME.test(name);
export const romNoiseExtraOwnBit = (name) => Number(name.slice(6)) - 2;
export const romNoiseFlagsVarName = (name) =>
  flagPoolVar(name && isRomNoiseExtra(name) ? ROM_NOISE_EXTRA_FAMILY : ROM_NOISE_FLAGS_FAMILY);
export const romNoiseOwnBit = (name) => name === 'player1' ? 1 : 0;
export const romNoiseActiveBit = (name) => isRomNoiseExtra(name) ?
  flagPoolBit(ROM_NOISE_EXTRA_FAMILY, romNoiseExtraOwnBit(name)) : flagPoolBit(ROM_NOISE_FLAGS_FAMILY, romNoiseOwnBit(name));
export const romNoiseOffsetVarName = (name) => `${name}RomNoiseOffset`;
export const romNoiseHeightVarName = (name) => `${name}RomNoiseHeight`;
export const rainbowColorOwnBit = (name) => name === 'player1' ? 3 : 2;
// Players 2 to 9 (DPC+) have a separate byte for the rainbow colors too, one bit each.
export const RAINBOW_EXTRA_FAMILY = 'rainbowExtraFlags';
export const rainbowColorFlagsVarName = (name) => flagPoolVar(name && isRomNoiseExtra(name) ? RAINBOW_EXTRA_FAMILY : ROM_NOISE_FLAGS_FAMILY);
export const rainbowColorActiveBit = (name) => (isRomNoiseExtra(name) ? flagPoolBit(RAINBOW_EXTRA_FAMILY, romNoiseExtraOwnBit(name)) :
  flagPoolBit(ROM_NOISE_FLAGS_FAMILY, rainbowColorOwnBit(name)));
export const rainbowColorOffsetVarName = (name) => `${name}RainbowColorOffset`;
// The playfield twin of the player rainbow colors: the same shared flags byte
// (bit 4) and a separate offset var.
export const BACKGROUND_RAINBOW_OWN_BIT = 4;
export const backgroundRainbowActiveBit = () => flagPoolBit(ROM_NOISE_FLAGS_FAMILY, BACKGROUND_RAINBOW_OWN_BIT);
// DPC+ only: set once the rainbow's color rows are loaded, cleared whenever a background loads its color rows.
export const BACKGROUND_RAINBOW_LOADED_BIT = 5;
export const backgroundRainbowLoadedBit = () => flagPoolBit(ROM_NOISE_FLAGS_FAMILY, BACKGROUND_RAINBOW_LOADED_BIT);
export const backgroundRainbowOffsetVarName = () => 'backgroundRainbowColorOffset';
// DPC+ moves the rainbow by scrolling its color rows, so it keeps the offset it last scrolled to.
export const backgroundRainbowLastVarName = () => 'backgroundRainbowColorLast';
// DPC+: which background was loaded last, so "Stop playfield rainbow colors" can put that background's color rows back.
export const BACKGROUND_RAINBOW_RESTORE_NAME = '_background_rainbow_restore';
// Where the loaded background's color table is (address low and high byte),
// saved when it loads so "Stop background rainbow colors" can point the kernel
// back at it.
export const backgroundColorTableLoVarName = () => 'backgroundColorTableLo';
export const backgroundColorTableHiVarName = () => 'backgroundColorTableHi';

// sprite_*_fire's  dev vars (see its  trigger generator and
// generateMissileFireChecks below) - one shared flags byte (same "one byte
// covers every player/missile's  active bit" convention as
// romNoiseFlagsVarName above) plus, per missile, a direction (0-7, or
// 255/anything else for "no direction") and a speed (1-7), both captured
// once at fire time so the per-frame check never has to re-evaluate the
// original ANGLE/SPEED block inputs.
// RAM shadow for CTRLPF - see reserveCtrlpfShadowDevVar's  comment for
// why ball width/priority can't safely read the real hardware register back.
export const ctrlpfShadowVarName = () => '_ctrlpf';

// Both missiles' widths, a 2-bit code each, kept apart from playerNsize: NUSIZ's bits 4-5 are the missile width, but
// the upper bits 4-6 of playerNsize hold the animation's loop, finished and pause flags, so sharing one byte made every
// "set animation" change a missile's width (and every missile width change the animation's looping). Missile 0's
// code sits in bits 4-5 (where NUSIZ0 has it) and missile 1's in bits 6-7.
export const missileWidthsVarName = () => '_missileWidths';
// DPC+ only: which of a player's animation frames' graphics is in display RAM right now (0 = none), so a
// frame already shown isn't copied in again every frame.
// A sprite that shows the right half of a wide player (sharedPlayers) uses its player's animation, frame and color variables
// (see the aliases in init of generators/bbasic.js), so it only needs a size byte.
export const reserveDpcPlusShownDevVars = (reserveDevVar, used, extraPlayers = [], sharedPlayers = new Set()) => {
  if (!used) return;
  // Players 2 to 9 are plain kernel sprites with no such state: their animation, frame and size/flip
  // live in variables of the same names the first two players use.
  extraPlayers.forEach((n) => {
    if (!sharedPlayers.has(n)) {
      reserveDevVar(`player${n}animation`, undefined, `Which animation is playing on player${n} (DPC+)`);
      reserveDevVar(`player${n}frame`, undefined, `Which frame player${n} shows; 255 hides it (DPC+)`);
      reserveDevVar(`player${n}realcolor`, undefined, `player${n}'s color (DPC+)`);
    }
    reserveDevVar(`player${n}size`, undefined, `player${n}'s copies (bits 0-2), flip (bit 3) and animation flags (DPC+)`);
  });
};
export const reserveMissileWidthsDevVar = (reserveDevVar, used) => {
  if (!used) return;
  reserveDevVar(missileWidthsVarName(), undefined, 'Missile 0 (bits 4-5) and Missile 1 (bits 6-7) width codes');
};

export const MISSILE_FIRE_FLAGS_FAMILY = 'missileFireFlags';
export const missileFireFlagsVarName = () => flagPoolVar(MISSILE_FIRE_FLAGS_FAMILY);
export const missileFireOwnBit = (name) => ({missile0: 0, missile1: 1, ball: 2,
  player0: 3, player1: 4, player2: 5, player3: 6, player4: 7, player5: 8, player6: 9, player7: 10, player8: 11,
  player9: 12, player10: 13, player11: 14, player12: 15, player13: 16, player14: 17, player15: 18, player16: 19})[name];
export const missileFireActiveBit = (name) => flagPoolBit(MISSILE_FIRE_FLAGS_FAMILY, missileFireOwnBit(name));
// One bit for each object a block asks about: set when its Fire stopped because it went off the screen, cleared by the next Fire.
export const FIRE_OFFSCREEN_FLAGS_FAMILY = 'fireOffscreenFlags';
export const fireOffscreenFlagsVarName = () => flagPoolVar(FIRE_OFFSCREEN_FLAGS_FAMILY);
export const fireOffscreenBit = (name) => flagPoolBit(FIRE_OFFSCREEN_FLAGS_FAMILY, missileFireOwnBit(name));
export const missileFireDirVarName = (name) => `${name}FireDir`;
export const missileFireSpeedVarName = (name) => `${name}FireSpeed`;
// Only reserved for a sprite using 16-way Fire (missileFire16UsedFor) - see
// generateMissileFireChecks'  comment on why the 16-way dispatch can't
// just inline "(speedVar/2)" the way the plain half-speed math would
// suggest: bB's integer division rounds 1/2 down to 0, which would make
// every "halfway" direction's slower axis vanish entirely at speed 1,
// collapsing 16-way movement to look identical to 8-way. This holds
// speedVar/2, computed once per frame instead of per dispatch line; at speed 1
// it alternates between 0 and 1 from frame to frame, so the slower axis moves
// every other frame.
export const missileFireHalfSpeedVarName = (name) => `${name}FireHalfSpeed`;

// The halfway directions of 16 directions (the odd angles) move at the same total speed as a
// diagonal, at 22.5 degrees from their main axis: the main axis at speed * sqrt(2) * cos(22.5)
// pixels per frame and the other axis at speed * sqrt(2) * sin(22.5). Those are not whole
// pixels, so the extra fractions are worked out in sixteenths of a pixel, 0 to 15 of them each
// frame. The leftover sixteenths of each axis are kept in a byte for the object (see missileFireFracSlots).
// The y a hidden sprite is moved to when its block asks for it (the Player block's "move away when hidden", the Sprite pool's releases, the end of the
// title screen): 200 on DPC+, below the picture; 0 on the standard kernel and PXE.
export const hiddenSpriteY = () => {
  const config = useConfigurationStorage().value || {};
  return config.kernel === 'dpcplus' && !isPxe(config) ? 200 : 0;
};
const LEAN_MAIN_PER_SPEED = Math.SQRT2 * Math.cos(Math.PI / 8);
const LEAN_OTHER_PER_SPEED = Math.SQRT2 * Math.sin(Math.PI / 8);
export const leanSixteenths = (speed) => ({
  main: Math.round(speed * LEAN_MAIN_PER_SPEED * 16),
  other: Math.round(speed * LEAN_OTHER_PER_SPEED * 16),
});
export const missileFireFracVarName = (index) => `missileFireFrac${index}`;
// Any direction (the Fire block's third choice, a heading of 0-255 for a full turn): the leftover 32nds of a pixel of each axis, a byte each for the object, and the
// byte the playfield checked movement keeps its step heading in (shared by the objects: only one moves at a time).
export const missileFireAnyFracVarName = (name, axis) => `${name}FireFrac${axis.toUpperCase()}`;
export const fireAnyHeadVarName = () => 'fireAnyHead';
// Which objects need their leftover sixteenths kept (16 directions, with a speed that is not a fixed
// number or movement that is throttled), in the order missile0, missile1, ball. Each takes a
// byte: the low nibble is the main axis's leftover and the high nibble the other axis's, and the
// slot is the index of the byte (missileFireFracVarName).
// DPC+ (not PXE): every object keeps them, for the stretch of its vertical movement (see stretchRow). An object that checks the playfield is stretched
// only where the coprocessor moves it (the Enable coprocessor option, see firemove in armprog.c): the 6502 way of checking the playfield pixel by pixel
// took too long for the extra pixels and rolled the screen in Bricks.
export const fireStretches = (config, name, usedPfCheck) => config.kernel === 'dpcplus' && !config.pxe &&
  (!(usedPfCheck && usedPfCheck.has(name)) || !!config.enableFireCoprocessor);
export const missileFireFracSlots = (usedFor, used16, usedPfCheck) => {
  const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
  // Every object that fires in 16 directions keeps its leftover sixteenths in a separate byte. That makes the movement smooth
  // for any speed and however often the object moves; working them out from the frame counter made the halfway directions
  // slower and jerky when the movement is throttled (it only runs on some frames of the counter).
  const slots = new Map();
  [...(usedFor || [])].filter((name) => (used16 && used16.has(name)) || fireStretches(config, name, usedPfCheck)).forEach((name) => slots.set(name, slots.size));
  return slots;
};

// sprite_*_seek_to's  dev vars (see its  trigger generator and
// generateSeekChecks below) - same shape as sprite_*_fire's  above: one
// shared flags byte (one bit per sprite name, since up to all 5 - both
// players, both missiles, and the ball - can each be seeking independently)
// plus, per sprite, the target X/Y and speed, captured once when the block
// runs so the per-frame check never has to re-evaluate the original X/Y/
// SPEED block inputs.
export const SEEK_FLAGS_FAMILY = 'seekFlags';
export const seekFlagsVarName = () => flagPoolVar(SEEK_FLAGS_FAMILY);
// The bit number of a sprite in the seek, scroll and inertia flag bytes.
export const spriteOwnBit = (name) => {
  const bits = {player0: 0, player1: 1, missile0: 2, missile1: 3, ball: 4,
    player2: 5, player3: 6, player4: 7, player5: 8, player6: 9, player7: 10, player8: 11, player9: 12,
    player10: 13, player11: 14, player12: 15, player13: 16, player14: 17, player15: 18, player16: 19};
  return bits[name];
};
export const seekActiveBit = (name) => flagPoolBit(SEEK_FLAGS_FAMILY, spriteOwnBit(name));
// One bit for each sprite a Move block with "one axis at a time" moves: set by the block that moved it last when that block has the box checked.
export const SEEK_AXIS_FAMILY = 'seekAxisFlags';
export const seekAxisFlagsVarName = () => flagPoolVar(SEEK_AXIS_FAMILY);
export const seekAxisBit = (name) => flagPoolBit(SEEK_AXIS_FAMILY, spriteOwnBit(name));
export const seekXVarName = (name) => `${name}SeekX`;
export const seekYVarName = (name) => `${name}SeekY`;
export const seekSpeedVarName = (name) => `${name}SeekSpeed`;

// sprite_scroll_with_playfield_set/_get's shared runtime flags byte - one
// bit per sprite name (same bits as seekActiveBit above, reused directly
// rather than a duplicate map, since there's no reason the two features'
// bit layouts need to differ). This is the ONLY dedicated state the
// feature needs - the actual per-frame Y nudge (background_scroll's
// generator, generators/bbasic/background.js) reuses backgroundScrollRow
// directly rather than keeping a second, per-sprite scroll offset of its
// ; see backgroundScrollRowVarName's comment in blocks/background.js.
// The standard kernel's two players are hidden by a flag kept for the purpose, so that a hidden player's animation goes on (a player on
// frame 255, the way DPC+ hides one, does not run its animation). A bit for each player a visibility block names.
export const SPRITE_HIDDEN_FLAGS_FAMILY = 'spriteHiddenFlags';
export const spriteHiddenBit = (name) => flagPoolBit(SPRITE_HIDDEN_FLAGS_FAMILY, spriteOwnBit(name));
// Whether the player has the flag: only on the standard kernel, and only for the players a visibility block names.
export const hasHiddenFlag = (Blockly, name) => !!(Blockly.BBasic.spriteHiddenUsedFor && Blockly.BBasic.spriteHiddenUsedFor.has(name));
// "var{bit}": the player's hidden flag as batari Basic reads and writes it.
export const hiddenFlagRef = (Blockly, name) => `${Blockly.BBasic.nameDB_.getName(flagPoolVar(SPRITE_HIDDEN_FLAGS_FAMILY),
    Blockly.Names.DEVELOPER_VARIABLE_TYPE)}{${spriteHiddenBit(name)}}`;
export const SPRITE_SCROLL_FLAGS_FAMILY = 'spriteScrollFlags';
export const spriteScrollFlagsVarName = () => flagPoolVar(SPRITE_SCROLL_FLAGS_FAMILY);
export const spriteScrollActiveBit = (name) => flagPoolBit(SPRITE_SCROLL_FLAGS_FAMILY, spriteOwnBit(name));

// object_seek_arrived's "finished" bits - deliberately a SEPARATE byte
// from seekFlagsVarName's  active bits above (not packed into the same
// byte the way background.js's  fadeFlagsVarName does for its 4
// registers): seek has 5 possible names, so 5 active + 5 finished bits would
// be 10, over a single byte's 8. Same bit-per-name layout as
// seekActiveBit, reused via seekArrivedBit rather than a second parallel
// map. Only reserved at all when resolveSeekArrivedWatches (blocks/
// sprites.js) finds at least one object_seek_arrived block actually
// watching - see this file's  reserveSeekArrivedDevVars.
export const SEEK_ARRIVED_FLAGS_FAMILY = 'seekArrivedFlags';
export const seekArrivedFlagsVarName = () => flagPoolVar(SEEK_ARRIVED_FLAGS_FAMILY);
export const seekArrivedBit = (name) => flagPoolBit(SEEK_ARRIVED_FLAGS_FAMILY, spriteOwnBit(name));

// "throttle movement" (see object_seek_to/sprite_*_fire's  checkbox
// field) - an opt-in countdown that slows the per-frame movement check
// itself down to whatever "every X frames" block the trigger is placed
// inside, instead of always stepping every frame. A plain decrement-and-
// compare-to-zero countdown, not a bitwise-AND against a runtime variable
// mask (unlike event_frame_every_n's  compile-time-literal mask) - every
// existing "& mask" in this codebase's generated output is against a
// literal, never a variable, so this avoids relying on an operator
// combination with no precedent here. ...ThrottleVarName is the countdown
// itself; ...ThrottleResetVarName is what it resets to each time it hits
// zero (the resolved "every X frames" interval, or 1 - "step every frame",
// the same behavior as if throttling were off - when not actually
// wrapped/enabled).
export const seekThrottleVarName = (name) => `${name}SeekThrottle`;
export const seekThrottleResetVarName = (name) => `${name}SeekThrottleReset`;
export const missileFireThrottleVarName = (name) => `${name}FireThrottle`;
// A fired object's throttle is one byte: with the same interval in every Fire block of the object (missileFireThrottleConst) the byte is the countdown and it starts
// again from that number; else the low nibble is the countdown and the high nibble the interval it starts again from (an interval is held to 1 to 15).
export const fireThrottleStart = (Blockly, name, interval) => {
  const constant = (Blockly.BBasic.missileFireThrottleConst || new Map()).get(name);
  return constant !== undefined ? constant : Math.max(1, Math.min(15, interval)) * 17;
};
// The lines of a frame of the throttle: a count down, and a jump to doneLabel (a bB label) unless it ran out, when it starts again.
const fireThrottleTick = (Blockly, name, pair, continueLabel, doneLabel) => {
  const constant = (Blockly.BBasic.missileFireThrottleConst || new Map()).get(name);
  return [' asm', `       lda ${pair.read}`, '       sec', '       sbc #1', `       sta ${pair.write}`, ...(constant !== undefined ? [] : ['       and #15']),
    `       beq ${continueLabel}`, `       jmp .${doneLabel}`, continueLabel,
    ...(constant !== undefined ? [`       lda #${constant}`, `       sta ${pair.write}`] :
      [`       lda ${pair.read}`, '       and #$F0', `       sta ${pair.write}`, '       lsr', '       lsr', '       lsr', '       lsr', `       ora ${pair.read}`, `       sta ${pair.write}`]),
    'end'];
};
// The leftover of the frames a diagonal skips to move at the speed of a straight shot ("same speed at every angle").
export const missileFireEvenVarName = (name) => `${name}FireEven`;

// sprite_inertia_accelerate/sprite_inertia_decelerate's  dev vars (see
// their  trigger generators and generateInertiaChecks below) - same
// "one shared flags byte, one bit per sprite name" convention as
// seekFlagsVarName above, just TWO such bytes (accel-active and decel-
// active can't share one byte - 5 names each means 10 bits, over a single
// byte's 8, same reasoning seekArrivedFlagsVarName's  comment gives for
// why IT isn't packed into seekFlagsVarName either).
//
// velocityX/Y are the one genuinely new kind of state this codebase's
// movement blocks have needed: every existing one (Seek's target X/Y,
// Fire's angle/speed) stores direction+magnitude, always unsigned - never
// a persisted signed delta. Inertia's  velocity has to be signed (an
// object accelerating opposite to its current motion needs to slow down
// and reverse, which a direction+magnitude model can't do without real
// vector math) - stored as an ordinary byte holding a two's-complement
// signed value (0-127 = 0..+127, 128-255 = -128..-1, the standard 6502
// convention). Plain bB addition (name x = name x + velocityX) works
// correctly on this with NO special handling (6502 ADC is identical for
// signed and unsigned) - only the max-speed clamp and the decelerate-
// toward-zero step need to treat it as signed, which bB's  unsigned-only
// "if" comparisons can't safely do (see generateInertiaChecks'  comment
// on the hand-asm clamp this requires).
export const INERTIA_ACCEL_FLAGS_FAMILY = 'inertiaAccelFlags';
export const INERTIA_DECEL_FLAGS_FAMILY = 'inertiaDecelFlags';
export const inertiaAccelFlagsVarName = () => flagPoolVar(INERTIA_ACCEL_FLAGS_FAMILY);
export const inertiaDecelFlagsVarName = () => flagPoolVar(INERTIA_DECEL_FLAGS_FAMILY);
// Same bit-per-name layout as seekActiveBit's  map - a separate function
// (not a direct reuse) since these are two entirely separate flag bytes,
// not a shared one, even though the layout happens to match.
export const inertiaAccelActiveBit = (name) => flagPoolBit(INERTIA_ACCEL_FLAGS_FAMILY, spriteOwnBit(name));
export const inertiaDecelActiveBit = (name) => flagPoolBit(INERTIA_DECEL_FLAGS_FAMILY, spriteOwnBit(name));
// The Gravity block (object_gravity): an active bit for each object, one signed byte for each object (its fall speed in pixels a frame, in the read/write RAM
// pool, which is the Superchip RAM or DPC+ display memory when there is room), and its numbers (the frames between a speed-up, the max fall speed and how much of the
// speed a bounce keeps, in quarters) as constants when every Gravity block for the object has the same, else bytes too.
export const OBJECT_GRAVITY_FLAGS_FAMILY = 'objectGravityFlags';
export const objectGravityFlagsVarName = () => flagPoolVar(OBJECT_GRAVITY_FLAGS_FAMILY);
export const objectGravityBit = (name) => flagPoolBit(OBJECT_GRAVITY_FLAGS_FAMILY, spriteOwnBit(name));
// Start gravity turns the gravity on in the first frame it runs and not while it keeps running every frame: a Start sets the "ran" bit of the object, and
// turns the gravity on when the bit was not set at the end of the last frame (once a frame, in generateGravityChecks, the bits move from "ran" to "ran last frame").
export const OBJECT_GRAVITY_RAN_FAMILY = 'objectGravityRan';
// A Stop gravity block inside a "When ... collides with playfield" block: the hardware collision is only seen once the object is in the playfield (by up to its fall
// speed), so the Stop sets the object's bit here and the gravity checks of the next pass through commongamelogic take it back up out of the playfield (see backOutLines).
export const OBJECT_GRAVITY_BACKOUT_FAMILY = 'objectGravityBackOut';
// The Stop gravity blocks that do that: in a When ... collide block with the playfield, for an object of that collision.
export const stopGravityBackOutNames = (block) => {
  if (block.type !== 'object_gravity_control' || block.getFieldValue('ACTION') !== 'stop') return [];
  for (let up = block.getSurroundParent(); up; up = up.getSurroundParent()) {
    if (up.type !== 'collision_when') continue;
    const playfieldFirst = up.getFieldValue('VAR0') === 'playfield';
    if (!playfieldFirst && up.getFieldValue('VAR1') !== 'playfield') return [];
    const sprites = playfieldFirst ? [up.getFieldValue('VAR1')] : firstObjectNames(up.getFieldValue('VAR0'), 'playfield');
    const object = block.getFieldValue('OBJECT');
    return object === 'colliding' ? sprites : sprites.filter((name) => name === object);
  }
  return [];
};
export const OBJECT_GRAVITY_RAN_LAST_FAMILY = 'objectGravityRanLast';
const gravityRanRef = (Blockly, family, name) => `${Blockly.BBasic.nameDB_.getName(flagPoolVar(family), Blockly.Names.DEVELOPER_VARIABLE_TYPE)}{${flagPoolBit(family, spriteOwnBit(name))}}`;
export const objectGravitySpeedVarName = (name) => `${name}GravitySpeed`;
export const OBJECT_GRAVITY_FIELDS = ['pull', 'max', 'keep', 'angle'];
// One byte for each object: the eighths of a pixel of the fall speed (bits 0 to 2) and the eighths of a pixel of position not moved yet (bits 3 to 5).
export const objectGravityFineVarName = (name) => `${name}GravityFine`;
export const objectGravityFracVarName = (name, axis) => `${name}GravityFrac${axis}`;
export const objectGravityFieldVarName = (name, field) => `${name}Gravity${field[0].toUpperCase()}${field.slice(1)}`;
// The value of a number every Gravity block of the object gives alike (a number block), else undefined: it is a byte then.
export const objectGravityConstant = (Blockly, name, field) => {
  const values = ((Blockly.BBasic.objectGravityParams || {})[name] || {})[field];
  return values && values.size === 1 && ![...values].some((value) => value === null) ? [...values][0] : undefined;
};
// One shared byte for the fired objects that check the playfield: the cell the object being moved started its frame in (see buildPlayfieldCheckedMovement).
export const fireCellVarName = () => 'fireCell';
// And one for the cell the last playfield look of the movement was at (see buildPlayfieldCheckedMovement): a step that ends in the same cell is not looked at again.
export const fireLastVarName = () => 'fireLast';
export const inertiaVelocityXVarName = (name) => `${name}VelocityX`;
export const inertiaVelocityYVarName = (name) => `${name}VelocityY`;
// Only reserved for a sprite with an actual "Accelerate" block targeting
// it (see inertiaAccelUsedFor's  pre-scan in bbasic.js) - a sprite only
// ever decelerated (never accelerated) has nothing for these to hold: with
// nothing ever pushing velocity away from 0 in the first place, decelerate
// alone can never move it.
export const inertiaAccelRateVarName = (name) => `${name}AccelRate`;
export const inertiaMaxSpeedVarName = (name) => `${name}MaxSpeed`;
// Persists which of the 8 directions is currently being accelerated toward
// while the accel-active bit stays set (same reason missileFireDirVarName
// persists across frames rather than being re-read from the trigger block
// every check) - same 0-7 clockwise-from-Up scale generateMissileFireChecks'
// 8-way dispatch already uses, reused directly rather than inventing a
// second angle convention.
export const inertiaAccelDirVarName = (name) => `${name}AccelDir`;
// Only reserved for a sprite using 16-way Accelerate (inertiaAccel16UsedFor) -
// same reasoning and same fix as missileFireHalfSpeedVarName above: holds
// rateVar/2, computed once per frame (alternating between 0 and 1 at rate 1),
// instead of inlining "(rateVar/2)" which rounds down to 0 at rate 1 and
// collapses 16-way to look like 8-way.
export const inertiaAccelHalfRateVarName = (name) => `${name}AccelHalfRate`;
// Only reserved for a sprite with an actual "Decelerate" block targeting it
// (see inertiaDecelUsedFor's  pre-scan in bbasic.js).
export const inertiaDecelRateVarName = (name) => `${name}DecelRate`;

// "Fine" mode's fixed-point state (see inertiaFineUsedFor's  pre-scan in
// bbasic.js, and generateInertiaChecks/buildFineDecelerateAsm/
// buildFinePositionStepAsm further down) - only reserved for a sprite in
// that set. velocityXVar/YVar (above) stay the signed WHOLE-pixel half of
// a 16-bit two's complement pair once Fine is on for a name; these are the
// unsigned (0-255) fractional halves, one per axis for velocity and one per
// axis for position, matching the classic high-byte/low-byte sub-pixel
// technique real hardware of this era actually used (confirmed directly
// against the real Asteroids arcade disassembly - computerarcheology.com's
// Code.html: velocity added into a low position byte, carry propagated via
// ADC into the high byte every frame).
export const inertiaVelocityFracXVarName = (name) => `${name}VelocityFracX`;
export const inertiaVelocityFracYVarName = (name) => `${name}VelocityFracY`;
export const inertiaPosFracXVarName = (name) => `${name}PosFracX`;
export const inertiaPosFracYVarName = (name) => `${name}PosFracY`;

// sprite_*_bounce's  Combat-style state (see its  generator further
// down for the stage sequence this backs, matched against the real 1977
// Combat disassembly's  missile-bounce routine at $F4A6-$F4CD in
// atariage.com's "Definitive Combat Disassembly") - stageVar tracks how many
// consecutive stuck frames have been seen so far (0 = not currently stuck,
// 1-3 = that many consecutive stuck frames, capped at 3 - Combat's
// MxPFcount keeps counting past 3 forever, but every value >= 3 behaves
// identically here, so this caps instead of growing unbounded), origDirVar
// freezes the heading the FIRST stuck frame started from (stage 3's "corner,
// give up" reflection always reflects THIS, never whatever an earlier stage
// left behind), and frameVar is the framecounter value the last time this
// object's Bounce block ran, the only way to tell "still the same collision,
// one frame later" apart from "a brand new collision" with no dedicated
// event to hook a reset into (see generateMissileFireChecks'  comment on
// why).
export const missileBounceStageVarName = (name) => `${name}BounceStage`;
// object_bounce's  velocity-reflection snapshot (see its  generator's
// comment) - the same role as missileBounceOrigDirVarName above, just for
// Inertia's velocity vector instead of Fire's angle. Only reserved for a
// sprite with BOTH object_bounce AND Inertia used on it (a sprite using
// only Fire+Bounce, unchanged from before, never touches these).
export const missileBounceOrigVelocityXVarName = (name) => `${name}BounceOrigVelocityX`;
export const missileBounceOrigVelocityYVarName = (name) => `${name}BounceOrigVelocityY`;
// Only reserved for a sprite with Bounce, Inertia, AND Fine mode all three
// on it - the fractional half of the velocity snapshot above, needed
// alongside it so a Fine-mode sprite's bounce reflects the whole 16-bit
// fixed-point value (see object_bounce's comment on why negating just
// the whole-pixel byte isn't enough once there's a fractional byte too,
// and why the fraction has to be genuinely snapshotted, not reset to 0 -
// it's what lets a bounced object keep moving slower than 1px/frame
// instead of snapping back to whole-pixel speed on every bounce).
export const missileBounceOrigVelocityFracXVarName = (name) => `${name}BounceOrigVelocityFracX`;
export const missileBounceOrigVelocityFracYVarName = (name) => `${name}BounceOrigVelocityFracY`;

// Compile-time lookup, not a runtime one: walks up from the trigger block
// through its  enclosing STATEMENT blocks (getSurroundParent, not the
// getParent()-loop isInsideFunctionBody in utils/function-body.js uses - that
// one also has to follow value-input connections since it's checking a
// block that sits in an "if" condition socket, this one only ever needs
// statement nesting, since a trigger block is always a plain statement)
// looking for an event_frame_every_n ancestor. Its MASK field's VALUE
// is interval-1 (see FRAME_OPTIONS in blocks/event.js) - "+ 1" recovers the
// real interval.
export const resolveEnclosingFrameInterval = (block) => {
  let ancestor = block.getSurroundParent();
  while (ancestor) {
    if (ancestor.type === 'event_frame_every_n') {
      return Number(ancestor.getFieldValue('MASK')) + 1;
    }
    ancestor = ancestor.getSurroundParent();
  }
  return null;
};

// "Rainbow colors" (its  block, sprite_*_rainbow_colors) is a REAL,
// existing batari Basic kernel feature (see std_kernel.asm's "ifnconst
// playercolors"/"ifnconst player1colors" checks - it reads (player0color),y
// / (player1color),y every scanline, the SAME Y the graphic pointer itself
// uses, into COLUP0/COLUP1), not something built from scratch here - just
// never wired up by this app before. 2600basic.h confirms player0color/
// player1color are each 2-byte zero-page pointers like player0pointer, but
// WITHOUT the same lo/hi-split alias names that let the graphic pointer be
// set safely (see generateRomNoiseChecks'  comment on why "pointer = X +
// offset" can't be used) - EXCEPT they happen to double up on other named
// registers at the exact same physical addresses, which the header's
// comments confirm is deliberate, not coincidental ("currentpaddle = $90 ;
// replaces missile 0 (and can't be used with playercolor)"): player0color's
// low byte IS player0color itself, and its high byte is "paddle";
// player1color's low byte is player1color itself, and its high byte is
// "missile1y". Reusing those exact names lets the color pointer be set the
// same safe, plain-8-bit-assignment way as the graphic pointer, with no new
// mechanism needed. Deliberately independent of sprite_*_rom_noise (its
// offset/dev var, its  active bit) - this reads real ROM bytes into the
// COLOR channel regardless of whatever the player's  GRAPHIC pointer is
// currently showing, a normal animation frame or ROM noise.
export const ROM_NOISE_COLOR_REGISTERS = {
  player0: {low: 'player0color', high: 'paddle', kernelOption: 'playercolors'},
  player1: {low: 'player1color', high: 'missile1y', kernelOption: 'player1colors'},
};

// DPC+: "Player set Height" keeps a player's picture no taller than a limit, whatever its animation frame says. The
// animation code sets the height again every frame, so the block stores the limit (plus one, so 0 means none: 255
// is the same as no limit) in this byte and generatePlayerHeightLimitChecks applies it right after the animations.
export const playerHeightLimitVarName = (name) => `${name}HeightLimit`;
export const reservePlayerHeightLimitDevVars = (reserveDevVar, usedFor) => {
  (usedFor || []).forEach((name) => reserveDevVar(playerHeightLimitVarName(name), undefined,
      'this player height limit plus one, from the Player set Height block (0 for none)'));
};
export const generatePlayerHeightLimitChecks = (Blockly) => {
  const used = [...(Blockly.BBasic.playerHeightLimitUsedFor || [])];
  if (!used.length) return '';
  return used.map((name) => {
    const limit = Blockly.BBasic.nameDB_.getName(playerHeightLimitVarName(name), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const done = `_heightlimit_${name}_done`;
    return [
      ` if ${limit} = 0 then goto ${done}`,
      ` temp1 = ${limit} - 1`,
      ` if temp1 < ${name}height then ${name}height = temp1`,
      `${done}`,
    ].join('\n');
  }).join('\n') + '\n';
};

// Actually allocates a RAM slot (letter or varN) for each dev var name this
// feature needs, and gets each one a real "dim name = ..." declaration -
// merely resolving a name through nameDB_.getName (what every generator
// function here does via resolveVar) only assigns it a SYMBOL, it does not
// reserve storage or emit a dim for it. Confirmed as a real build failure
// (DASM: "Unknown Mnemonic 'sta _player0RomNoiseOffset'" - an undeclared
// symbol) from an earlier version of this that only ever called
// nameDB_.getName from inside the trigger/check generators, the same way
// reserveTextScrollDevVars already has to for the Text Minikernel's
// scroll state (see its  call site in bbasic.js's init(), which this
// mirrors) - called with a pre-scanned Set of which player names actually
// use rom_noise anywhere in the project (bbasic.js's init() has to know this
// BEFORE user variable letters are handed out, well before either
// generator would otherwise run).
export const reserveRomNoiseDevVars = (reserveDevVar, usedFor, constHeights = {}) => {
  if (!usedFor || !usedFor.size) return;
  if ([...usedFor].some((name) => !isRomNoiseExtra(name))) {
    reserveDevVar(romNoiseFlagsVarName(), undefined, 'shared active-bit byte (ROM noise + rainbow colors)');
  }
  if ([...usedFor].some(isRomNoiseExtra)) {
    reserveDevVar(romNoiseFlagsVarName('player2'), undefined, 'active bit of the ROM noise of each of Player 2 to 9');
  }
  usedFor.forEach((name) => {
    reserveDevVar(romNoiseOffsetVarName(name), undefined, 'this player\'s ROM noise: pointer offset');
    if (constHeights[name] === undefined) {
      reserveDevVar(romNoiseHeightVarName(name), undefined, 'this player\'s ROM noise: sprite height');
    }
  });
};

// Same reasoning as reserveRomNoiseDevVars above, for sprite_*_rainbow_
// colors'  offset dev var - deliberately separate from ROM noise's,
// since either block can be used without the other. Shares the SAME flags
// byte (romNoiseFlagsVarName) rather than a byte - see that
// function's "one shared flags byte" comment.
export const reserveBackgroundRainbowDevVars = (reserveDevVar, reserveDevVarRW, used, simpleOffsets) => {
  if (!used) return;
  reserveDevVar(romNoiseFlagsVarName(), undefined, 'shared active-bit byte (ROM noise + rainbow colors)');
  if (!(simpleOffsets && simpleOffsets.background)) {
    reserveDevVarRW(backgroundRainbowOffsetVarName(), 'playfield rainbow colors: cycle offset');
  }
  // Only ever written when a background loads and read by Stop, so they live in
  // the read/write pool.
  if ((useConfigurationStorage().value || {}).kernel === 'dpcplus') {
    reserveDevVarRW(backgroundRainbowLastVarName(), 'playfield rainbow colors: offset it last scrolled to (DPC+)');
    return;
  }
  reserveDevVarRW(backgroundColorTableLoVarName(), 'loaded background row colors: table address, low byte');
  reserveDevVarRW(backgroundColorTableHiVarName(), 'loaded background row colors: table address, high byte');
};

export const reserveRainbowColorDevVars = (reserveDevVar, reserveDevVarRW, usedFor, simpleOffsets) => {
  if (!usedFor || !usedFor.size) return;
  if ([...usedFor].some((name) => !isRomNoiseExtra(name))) reserveDevVar(romNoiseFlagsVarName(), undefined, 'shared active-bit byte (ROM noise + rainbow colors)');
  if ([...usedFor].some(isRomNoiseExtra)) reserveDevVar(rainbowColorFlagsVarName('player2'), undefined, 'active bit of the rainbow colors of each of Player 2 to 9');
  usedFor.forEach((name) => {
    if (!(simpleOffsets && simpleOffsets[name])) {
      reserveDevVarRW(rainbowColorOffsetVarName(name), 'rainbow colors: cycle offset');
    }
  });
};

// Same reasoning as reserveRomNoiseDevVars above, for sprite_*_fire - called
// with a pre-scanned Set of which missile names actually have a Fire block
// used anywhere in the project (bbasic.js's  init() has to know this
// before user variable letters are handed out, well before this feature's
// generator would otherwise run).
// throttleVar/throttleResetVar route through reserveDevVarRW (the
// Superchip r/w pool - see its  big comment in generators/bbasic.js)
// instead of the ordinary lettered pool - a plain decrement-then-if-
// comparison countdown is exactly the "safe" usage shape that pool's
// restrictions allow (never a loop counter, goto/gosub target, or fixed-
// point/16-bit math - confirmed by reading every call site below by hand
// before making this change). Falls back to the ordinary lettered pool
// automatically whenever Superchip is off, pfres is too high, or the r/w
// pool is already full, so this is free real-var savings on Superchip
// builds with no fallback risk.
export const reserveMissileFireDevVars = (reserveDevVar, reserveDevVarRW, usedFor, used16, usedPfCheck, usedThrottle, constSpeed, usedEven, usedAny) => {
  if (!usedFor || !usedFor.size) return;
  reserveDevVar(missileFireFlagsVarName(), undefined, 'shared active-bit byte for fired missiles');
  if (usedPfCheck && usedPfCheck.size) reserveDevVarRW(fireCellVarName(), 'playfield cell a fired object started its frame in (while it moves)');
  // (The standard kernel only: on DPC+ the playfield read is cheap, and skipping it saved 2 cycles a frame in a measurement, for a byte of memory.)
  const fireConfig = useConfigurationStorage().value || {};
  if (usedPfCheck && usedPfCheck.size && fireConfig.kernel !== 'dpcplus') {
    reserveDevVarRW(fireLastVarName(), 'playfield cell the last look of a fired object movement was at');
  }
  usedFor.forEach((name) => {
    reserveDevVar(missileFireDirVarName(name), undefined, 'this missile\'s fired direction (0-7, or 255 for none)');
    const speedIsConst = !!(constSpeed && constSpeed.has(name));
    if (!speedIsConst) {
      reserveDevVarRW(missileFireSpeedVarName(name), 'fired speed (pixels/frame)');
    }
    if (usedEven && usedEven.has(name)) {
      reserveDevVarRW(missileFireEvenVarName(name), 'the count of frames skipped to move at the same speed at every angle');
    }
    if (usedThrottle && usedThrottle.has(name)) {
      // (The interval it starts again from is a constant or the high nibble: see fireThrottleStart.)
      reserveDevVarRW(missileFireThrottleVarName(name), 'this missile\'s "throttle movement" countdown (and its interval in the high nibble when the Fire blocks differ)');
    }
  });
  // Any direction: the leftover 32nds of a pixel of both axes, a byte each.
  if (usedAny && usedAny.size) {
    usedFor.forEach((name) => {
      if (!usedAny.has(name)) return;
      reserveDevVarRW(missileFireAnyFracVarName(name, 'x'), 'fired object (any direction): leftover 32nds of a pixel of x');
      reserveDevVarRW(missileFireAnyFracVarName(name, 'y'), 'fired object (any direction): leftover 32nds of a pixel of y');
    });
    if ([...usedAny].some((name) => usedFor.has(name) && usedPfCheck && usedPfCheck.has(name))) {
      reserveDevVar(fireAnyHeadVarName(), undefined, 'step heading of the playfield checked movement of a fired object (any direction)');
    }
  }
  // The leftover sixteenths of a pixel of the halfway directions, a byte for each object.
  const slots = missileFireFracSlots([...usedFor].filter((name) => !(usedAny && usedAny.has(name))), used16, usedPfCheck, usedThrottle, constSpeed);
  for (let index = 0; index < slots.size; index++) {
    reserveDevVarRW(missileFireFracVarName(index),
        'fired object: leftover sixteenths of a pixel of the halfway directions');
  }
};

// Same reasoning as reserveMissileFireDevVars above, for sprite_*_bounce's
// Combat-style state (see missileBounceStageVarName's comment) - called
// with a pre-scanned Set of which missile/ball names actually have a
// Bounce block used anywhere in the project. Deliberately separate from
// reserveMissileFireDevVars/missileFireUsedFor: dirVar itself is needed
// whenever EITHER Fire or Bounce is used (Bounce reads/writes it even
// without a matching Fire block), but this extra state is only ever touched
// by Bounce's generator, so a project using Fire without Bounce shouldn't
// pay for unused dev vars per missile - same reasoning extended to
// origDirVar below, which previously reserved unconditionally for every
// Bounce-using sprite even though object_bounce's generator only
// reads/writes it when hasFire is true.
//
// Routed through reserveDevVarRW (the Superchip r/w pool, see its comment
// in bbasic.js's init()) instead of the ordinary lettered pool - every one
// of these five vars' actual usage in object_bounce below is a plain
// comparison, a plain assignment, or a read used as an arithmetic operand
// assigned to a different variable (e.g. "dirVar = origDirVar + half"),
// the same safe shape background_collision_pixel's col2/row2 already use
// successfully (generators/bbasic/background.js's "col2.write =
// col2.read - 1") - none are a loop counter, goto/gosub target, or
// fixed-point/16-bit math. Falls back to the ordinary pool automatically
// whenever Superchip is off (reserveDevVarRW's fallback), so this is
// free real-var savings on Superchip builds with no fallback risk.
export const reserveMissileBounceDevVars = (reserveDevVarRW, usedFor, inertiaUsedFor, fireUsedFor, fineUsedFor) => {
  if (!usedFor || !usedFor.size) return;
  const inertiaSet = inertiaUsedFor || new Set();
  const fineSet = fineUsedFor || new Set();
  usedFor.forEach((name) => {
    // One byte: bits 0-3 the heading when the current collision started, bits 4-5
    // the consecutive stuck frames so far (0-3), bit 6 set when a Bounce block
    // ran this frame (generateBounceStageChecks clears the stuck frames at the
    // start of any frame that follows one without a Bounce call).
    reserveDevVarRW(missileBounceStageVarName(name), 'bounce: stuck frames (bits 4-5), heading at the hit (bits 0-3)');
    if (inertiaSet.has(name)) {
      reserveDevVarRW(missileBounceOrigVelocityXVarName(name),
          'this sprite\'s Combat-style bounce: velocity X when the current collision started');
      reserveDevVarRW(missileBounceOrigVelocityYVarName(name),
          'this sprite\'s Combat-style bounce: velocity Y when the current collision started');
      // Fine mode's fractional half of the same snapshot - see
      // missileBounceOrigVelocityFracXVarName's comment. Only reserved
      // when the sprite is ALSO Fine-mode (a sprite using non-Fine Inertia
      // with Bounce has nothing fractional to snapshot).
      if (fineSet.has(name)) {
        reserveDevVarRW(missileBounceOrigVelocityFracXVarName(name),
            'this sprite\'s Combat-style bounce: Fine-mode velocity X fraction when the current collision started');
        reserveDevVarRW(missileBounceOrigVelocityFracYVarName(name),
            'this sprite\'s Combat-style bounce: Fine-mode velocity Y fraction when the current collision started');
      }
    }
  });
};

// Same reasoning as reserveMissileFireDevVars above, for sprite_*_seek_to -
// called with a pre-scanned Set of which sprite names actually have a Seek
// block used anywhere in the project.
// throttleVar/throttleResetVar route through reserveDevVarRW - same
// reasoning as reserveMissileFireDevVars'  identical change above.
export const reserveSeekDevVars = (reserveDevVar, reserveDevVarRW, usedFor, axisUsedFor) => {
  if (!usedFor || !usedFor.size) return;
  reserveDevVar(seekFlagsVarName(), undefined, 'shared active-bit byte for seeking sprites');
  if (axisUsedFor && axisUsedFor.size) reserveDevVar(seekAxisFlagsVarName(), undefined, 'shared byte of the sprites that move one axis at a time');
  usedFor.forEach((name) => {
    reserveDevVar(seekXVarName(name), undefined, 'this sprite\'s seek target X');
    reserveDevVar(seekYVarName(name), undefined, 'this sprite\'s seek target Y');
    reserveDevVar(seekSpeedVarName(name), undefined, 'this sprite\'s seek speed (pixels/frame/axis)');
    reserveDevVarRW(seekThrottleVarName(name), 'this sprite\'s "throttle movement" countdown');
    reserveDevVarRW(seekThrottleResetVarName(name),
        'this sprite\'s "throttle movement" countdown reset value');
  });
};

// One shared byte, reserved only when at least one sprite_scroll_with_
// playfield_set/_get block is used anywhere in the project (spriteScrollUsedFor,
// bbasic.js's pre-scan - same shape as seekUsedFor). Also forces
// backgroundScrollRow/backgroundScrollRowMax to be reserved even without any
// "Background scroll" block present, since a "set/is scrolling with
// playfield" block by itself still needs somewhere to read/nudge - see
// bbasic.js's init().
// A non-looping animation of a player that a "When animation has finished" block watches sets its finished bit (bit 5 of the size byte) on the frame it
// ends on only: this bit, one for each such player, says it was already set for the animation, until a block sets the animation again.
export const ANIM_FINISHED_DONE_FAMILY = 'animFinishedDone';
export const animFinishedDoneRef = (Blockly, name) => `${Blockly.BBasic.nameDB_.getName(flagPoolVar(ANIM_FINISHED_DONE_FAMILY),
    Blockly.Names.DEVELOPER_VARIABLE_TYPE)}{${flagPoolBit(ANIM_FINISHED_DONE_FAMILY, spriteOwnBit(name))}}`;
export const reserveAnimFinishedDoneDevVars = (reserveDevVar, watched) => {
  if (!watched || !watched.size) return;
  reserveDevVar(flagPoolVar(ANIM_FINISHED_DONE_FAMILY), undefined, 'shared byte of the players whose animation has finished (a bit for each)');
};

export const reserveSpriteHiddenDevVars = (reserveDevVar, usedFor) => {
  if (!usedFor || !usedFor.size) return;
  reserveDevVar(flagPoolVar(SPRITE_HIDDEN_FLAGS_FAMILY), undefined, 'shared byte of the players that are hidden (a bit for each)');
};

export const reserveSpriteScrollDevVars = (reserveDevVar, usedFor) => {
  if (!usedFor || !usedFor.size) return;
  reserveDevVar(spriteScrollFlagsVarName(), undefined,
      'shared active-bit byte for sprites following playfield scroll');
};

// One shared byte, reserved only when at least one object_seek_arrived
// block actually watches something (see resolveSeekArrivedWatches in
// blocks/sprites.js and seekArrivedFlagsVarName's  comment above) -
// called with that same pre-scanned Set, same "known before user variable
// letters are handed out" timing as reserveSeekDevVars above.
export const reserveSeekArrivedDevVars = (reserveDevVar, watches) => {
  if (!watches || !watches.size) return;
  reserveDevVar(seekArrivedFlagsVarName(), undefined, 'shared "seek arrived" finished-bit byte');
};

// velocityX/Y are reserved for every sprite in usedFor (either Accelerate or
// Decelerate targets it) - accelRate/maxSpeed/accelDir only for names in
// accelUsedFor (a sprite only ever Decelerated has nothing to hold, see
// inertiaAccelRateVarName's  comment), decelRate only for names in
// decelUsedFor. The two flag bytes are reserved whenever their  Set is
// non-empty, regardless of usedFor (mirrors reserveSeekArrivedDevVars'
// "only when actually watched" gate).
export const reserveInertiaDevVars = (reserveDevVar, usedFor, accelUsedFor, decelUsedFor, accel16UsedFor, fineUsedFor) => {
  const fineSet = fineUsedFor || new Set();
  if (usedFor && usedFor.size) {
    usedFor.forEach((name) => {
      reserveDevVar(inertiaVelocityXVarName(name), undefined, 'this sprite\'s inertia velocity X (signed)');
      reserveDevVar(inertiaVelocityYVarName(name), undefined, 'this sprite\'s inertia velocity Y (signed)');
      if (fineSet.has(name)) {
        reserveDevVar(inertiaVelocityFracXVarName(name), undefined,
            'this sprite\'s Fine-mode inertia: velocity X fractional byte (0-255, low half of a 16-bit signed pair with velocity X)');
        reserveDevVar(inertiaVelocityFracYVarName(name), undefined,
            'this sprite\'s Fine-mode inertia: velocity Y fractional byte (0-255, low half of a 16-bit signed pair with velocity Y)');
        reserveDevVar(inertiaPosFracXVarName(name), undefined,
            'this sprite\'s Fine-mode inertia: X position sub-pixel accumulator (0-255)');
        reserveDevVar(inertiaPosFracYVarName(name), undefined,
            'this sprite\'s Fine-mode inertia: Y position sub-pixel accumulator (0-255)');
      }
    });
  }
  if (accelUsedFor && accelUsedFor.size) {
    reserveDevVar(inertiaAccelFlagsVarName(), undefined, 'shared active-bit byte for accelerating sprites');
    accelUsedFor.forEach((name) => {
      reserveDevVar(inertiaAccelRateVarName(name), undefined, 'this sprite\'s inertia acceleration rate');
      reserveDevVar(inertiaMaxSpeedVarName(name), undefined, 'this sprite\'s inertia max speed (per axis)');
      reserveDevVar(inertiaAccelDirVarName(name), undefined, 'this sprite\'s inertia acceleration direction (0-7)');
      if (accel16UsedFor && accel16UsedFor.has(name)) {
        reserveDevVar(inertiaAccelHalfRateVarName(name), undefined,
            'this sprite\'s inertia acceleration rate / 2, clamped to a minimum of 1, for 16-way\'s halfway directions');
      }
    });
  }
  if (decelUsedFor && decelUsedFor.size) {
    reserveDevVar(inertiaDecelFlagsVarName(), undefined, 'shared active-bit byte for decelerating sprites');
    decelUsedFor.forEach((name) => {
      reserveDevVar(inertiaDecelRateVarName(name), undefined, 'this sprite\'s inertia deceleration rate');
    });
  }
};

// Ball width and playfield priority both need to read-modify-write CTRLPF -
// clear just their  bits, keep everything else. That's unsafe done
// directly against the real hardware register: CTRLPF's write address ($0A)
// is ALIASED on real 2600 hardware with INPT2 (paddle port 2) in read mode -
// TIA only decodes 6 address bits and distinguishes write-only vs read-only
// registers sharing an address purely by the CPU's R/W line, not by the
// address itself (confirmed directly against vcs.h: CTRLPF and INPT2 are
// both "ds 1" at the same offset, in TIA_REGISTERS_WRITE and
// TIA_REGISTERS_READ respectively). So "CTRLPF & 207" doesn't read back
// whatever was last written to CTRLPF at all - it reads live paddle-port
// input (open bus/garbage if nothing's plugged in), and OR/ANDing that into
// a "preserve the other bits" write can set or clear ANY bit, including bit
// 1 (score mode) - confirmed as the actual root cause of a real reported bug
// ("ball width flips half the playfield to player1's color"), after ruling
// out compiler operator-precedence (splitting the multiply into its
// statement first didn't fix it either, since the read-back itself was
// always the problem, however the expression was shaped).
// This dev var is CTRLPF's  RAM shadow: ball width/priority read-modify-
// write THIS instead (an ordinary RAM byte, safe to read back), then flush
// it to the real CTRLPF right after - CTRLPF isn't touched anywhere else in
// the generated kernel (unlike NUSIZ0/COLUP0/etc, it's never clobbered by
// the score routine), so a flush immediately after each write is enough;
// no once-per-frame restore in commongamelogic is needed.
export const reserveCtrlpfShadowDevVar = (reserveDevVar, used) => {
  if (!used) return;
  reserveDevVar(ctrlpfShadowVarName(), undefined,
      'RAM shadow of CTRLPF - the real register can\'t be safely read back (aliases INPT2)');
};

// Setup-section one-off (see bbasic.bb.hbs's  generatedCtrlpfShadowSetup
// splice, right alongside generatedKeypadSetup) - matches startup.asm's
// real CTRLPF initial value (reflect bit only) so the shadow and the
// hardware register agree from the very first ball width/priority write,
// rather than the shadow starting at 0 (bB's normal all-vars-start-at-zero
// default) and silently dropping reflect the first time either block runs.
export const generateCtrlpfShadowSetup = (Blockly) => {
  if (!Blockly.BBasic.ctrlpfShadowUsed) return '';
  const shadowVar = Blockly.BBasic.nameDB_.getName(ctrlpfShadowVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  return ` ${shadowVar} = 1`;
};

// Spliced into commongamelogic right after generatedAnimations (see this
// file's  top-of-block comment for why the ordering matters) - one check
// per player that actually has a rom_noise block anywhere in the project,
// each only touching that one player's  pointer/height. Follows the same
// literal-whitespace convention generateBackgroundFadeChecks/
// generateTextScrollAdvance already rely on for this same splice style
// (bypasses normalizeIndents() - one leading space per statement line, bare
// zero-indent labels).
export const generateRomNoiseChecks = (Blockly) => {
  const used = Blockly.BBasic.romNoiseUsedFor;
  if (!used || !used.size) return '';
  const resolveVar = (canonicalName) =>
    Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const configurationStorage = useConfigurationStorage();
  const config = (configurationStorage && configurationStorage.value) || {};
  // DPC+ reads graphics at an offset into the cartridge's data instead of at a 6507 address, and only Player 0's
  // pointer is a variable (player0pointerlo/hi).
  const dpcPlus = config.kernel === 'dpcplus';
  const baseHigh = dpcPlus ? noiseHighByte(config) : romNoiseBaseHighByteHex(config);
  const lines = [];
  Array.from({length: playerCount(config)}, (_, n) => `player${n}`).forEach((name) => {
    if (!used.has(name)) return;
    const flagsVar = resolveVar(romNoiseFlagsVarName(name));
    const doneLabel = `_romnoise_${name}_done`;
    const offsetVar = resolveVar(romNoiseOffsetVarName(name));
    const constHeight = (Blockly.BBasic.romNoiseConstHeight || {})[name];
    const heightVar = constHeight !== undefined ? String(constHeight) : resolveVar(romNoiseHeightVarName(name));
    // (A height that is a number: the lines below are worked out here, not while the game runs: the height in lines, the range the offset is
    // folded into, and the size of that range.)
    const fixed = /^\d+$/.test(heightVar) ? (dpcPlus ? Math.min(Number(heightVar), 127) * 2 : Number(heightVar)) : null;
    const heightRef = fixed !== null ? String(fixed) : dpcPlus ? 'temp4' : heightVar;
    const range = fixed !== null ? String((255 - fixed) & 255) : 'temp1';
    const rangeSize = fixed !== null ? String((256 - fixed) & 255) : 'temp3';
    lines.push(
        // "flagsVar{bit} = 0" (an equality comparison against the bit-index
        // syntax) isn't valid here - confirmed by a real compile failure
        // ("Unknown keyword: 0"); the bit-index syntax only works as a
        // direct boolean condition, negated with "!" (see backgroundFadeTo's
        // "if !${activeBit} then goto ..." in generators/bbasic/
        // background.js, the proven working precedent this mirrors).
        ` if !${flagsVar}{${romNoiseActiveBit(name)}} then goto ${doneLabel}`,
        // The kernel reads the sprite with "lda (pointer),y", which takes an
        // extra cycle whenever pointer low + y carries into the next page.
        // Every scanline the sprite covers is timed to the cycle, so that extra
        // cycle shifted the playfield on those rows (seen with offsets over
        // 255 - height). The offset is folded into 0..255-height, so no row
        // of the sprite can cross a page: subtract the range size when the
        // offset is past it (twice, which covers heights up to 128 fully and
        // larger ones approximately), then clamp.
        // Under DPC+ the rows count in scanlines, and every row of the standard kernel's sprites is two lines tall, so the
        // same height covers twice the lines.
        ...(dpcPlus && fixed === null ? [` temp4 = ${heightVar}`, ' if temp4 > 127 then temp4 = 127', ' temp4 = temp4 + temp4'] : []),
        ...(fixed === null ? [` temp1 = 255 - ${heightRef}`] : []),
        ` temp2 = ${offsetVar}`,
        ...(fixed === null ? [` temp3 = temp1 + 1`] : []),
        ` if temp2 >= ${rangeSize} then temp2 = temp2 - ${rangeSize}`,
        ` if temp2 >= ${rangeSize} then temp2 = temp2 - ${rangeSize}`,
        ` if temp2 > ${range} then temp2 = ${range}`,
        // Sets player0pointer's  hi/lo bytes DIRECTLY (2600basic.h
        // aliases player0pointerlo/player0pointerhi onto the exact same
        // zero-page pair player0pointer itself uses) instead of the
        // "pointer = X + offset" idiom every earlier attempt here used -
        // confirmed by exhaustive testing that idiom only ever works for a
        // "data" table's  label (see this file's  top-of-block
        // comment for the full history: two different code labels and a
        // raw hex address all failed, one other combination compiled but
        // read the wrong memory entirely). Two plain 8-bit assignments sidestep
        // that whole idiom: baseHigh is a compile-time constant (no label,
        // no 16-bit immediate), and offsetVar becomes the low byte
        // directly with NO overflow risk, because every ROM_NOISE_BASE_
        // HIGH_BYTE_BY_ROMSIZE entry is page-aligned (low byte $00) - so
        // "low = 0 + offset" can never carry into the high byte, meaning
        // this reads real code starting from the very base of bank 1's
        // mapped ROM, offset by 0-255 bytes into it - genuine Yars'
        // Revenge-style "read whatever code is there", zero ROM cost.
        // On the standard kernel both players' pointers are a pair of bytes (player0pointerlo/hi, player1pointerlo/hi). On
        // DPC+ only Player 0's is; the other players' are two bytes of display memory, written through data fetcher 0
        // (the same way a "player2:" graphic statement does).
        ...(name === 'player0' || !dpcPlus ? [
          ` ${name}pointerlo = temp2`,
          ` ${name}pointerhi = ${baseHigh}`,
        ] : [
          ' asm',
          `  lda #<(playerpointers+${2 * (Number(name.slice(6)) - 1)})`,
          '  sta DF0LOW',
          `  lda #(>(playerpointers+${2 * (Number(name.slice(6)) - 1)})) & $0F`,
          '  sta DF0HI',
          '  ldx temp2',
          '  stx DF0WRITE',
          `  lda #${baseHigh}`,
          '  sta DF0WRITE',
          'end',
        ]),
        ` ${name}height = ${heightRef}`,
        `${doneLabel}`,
    );
  });
  return lines.join('\n') + '\n';
};

// Whether kernel_options needs "playercolors" - see the real, confirmed
// language rule (from an actual working example program, not guesswork):
// "playercolors cannot be set by itself; player1colors must also be set."
// "player1colors" alone (player1-only multicolor) is fine by itself - only
// "playercolors" (needed whenever player0 wants it) has this extra
// requirement. So both real kernel_options AND both player0color:/
// player1color: graphic-literal declarations below are needed together
// whenever player0 is in use, even if player1 itself never asked for
// rainbow colors.
export const rainbowColorNeedsPlayerColors = (usedFor) => !!(usedFor && usedFor.has('player0'));
export const rainbowColorNeedsPlayer1Colors = (usedFor) => !!(usedFor && (usedFor.has('player0') || usedFor.has('player1')));

// Real batari Basic graphic-literal declarations (player0color:/
// player1color:, confirmed syntax from a real working example program) -
// NOT a runtime assignment. This has to exist for kernel_options
// "playercolors"/"player1colors" to compile at all (confirmed by a real
// build failure otherwise), the same way a normal "player0: ... end" sprite
// frame has to exist for the standard graphic pointer mechanism to work.
// The actual byte VALUES here are throwaway placeholders - never read
// during normal gameplay, since generateRainbowColorChecks below
// immediately overrides player0color/player1color's  pointer bytes at
// runtime, every frame, before this default table could ever matter. Only
// its declaration needs to exist, once, matching the exact same "player0: /
// %00000000 / end" raw literal syntax generateAnimations already uses for
// its  blank-default frame (2-space content indent, "end" at column 0 -
// this bypasses normalizeIndents() the same way, spliced into the same
// commongamelogic region right alongside generatedAnimations, so it needs
// the same literal formatting, not the one-space-per-statement convention
// the per-frame checks below it use).
export const generateRainbowColorGraphics = (Blockly) => {
  if ((useConfigurationStorage().value || {}).kernel === 'dpcplus') return '';
  const used = Blockly.BBasic.rainbowColorUsedFor;
  if (!used || !used.size) return '';
  const lines = [];
  // A player whose sprite colors come from its animation frames sets the
  // color table pointer every frame, so these stand-in tables are declared but
  // jumped over for it: running them would replace that pointer with a plain
  // white table every frame and rainbow colors could never give it back.
  const declare = (name, label) => {
    const skip = Blockly.BBasic.useSpriteColorsFor(name);
    if (skip) lines.push(` goto _rainbowph_${name}_end`);
    lines.push(`  ${label}:`, '  $0E', 'end');
    if (skip) lines.push(`_rainbowph_${name}_end`);
  };
  if (rainbowColorNeedsPlayerColors(used)) declare('player0', 'player0color');
  if (rainbowColorNeedsPlayer1Colors(used)) declare('player1', 'player1color');
  return lines.join('\n') + '\n';
};

// Same splice point/whitespace convention as generateRomNoiseChecks above,
// but entirely independent of it - see sprite_*_rainbow_colors'  block
// comment for why this is a separate block/check rather than folded into
// the noise one.
// How the per-frame check reads the offset: the plan from bbasic.js's
// simpleOffset (a number, a variable or the frame counter), or the offset
// variable the block stored.
const rainbowOffsetExpression = (Blockly, plan, varName) => {
  if (plan && plan.kind === 'number') return String(plan.value);
  if (plan && plan.kind === 'variable') {
    return Blockly.BBasic.nameDB_.getName(plan.id, Blockly.VARIABLE_CATEGORY_NAME);
  }
  if (plan) return 'framecounter';
  return Blockly.BBasic.superchipRwPairs[varName].read;
};

// The playfield rainbow on DPC+: the playfield color rows hold a rainbow (loaded when the block first runs), and
// each frame they are scrolled by however far the offset has moved since the frame before.
// An offset (a number, or the name of a variable) as a load. (The variables of the app have a name in the assembly on every kernel, Superchip RAM included: the ones
// that are in the Superchip RAM itself are the read/write pairs, which already come as the names of their read and write addresses.)
const asmLoad = (Blockly, offset) => (/^\d+$/.test(String(offset)) ? `lda #${offset}` : `lda ${offset}`);

const generateDpcPlusBackgroundRainbowChecks = (Blockly) => {
  if (!Blockly.BBasic.backgroundRainbowUsed) return '';
  const flagsVar = Blockly.BBasic.nameDB_.getName(romNoiseFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const lastPair = Blockly.BBasic.superchipRwPairs[backgroundRainbowLastVarName()];
  const offset = rainbowOffsetExpression(Blockly, (Blockly.BBasic.rainbowSimpleOffset || {}).background,
      backgroundRainbowOffsetVarName());
  const doneLabel = '_rainbowcolor_background_done';
  const loadedLabel = '_rainbowcolor_background_loaded';
  // The playfield color rows: a rainbow, one hue per row, 15 hues so the 255 rows join up seamlessly. The kernel's
  // color queue holds 256 rows: the last one is filled in after moving the queue back one row (the trick the
  // batari Basic DPC+ color scrolling examples use).
  const range = (Blockly.BBasic.rainbowRanges || {}).background;
  const rainbowRow = (r) => '  $' + (range ? rainbowColor(range, r) : (r % 15) * 16 + 10).toString(16).toUpperCase().padStart(2, '0');
  const rows = Array.from({length: 255}, (_, r) => rainbowRow(r));
  // The tests and the work out of how far the offset moved each frame are assembly (the loading of the rows, which needs the compiler's labels for the rows, and the
  // scroll, which is the call the compiler of the kernel in use makes, stay as statements): the flag byte is read once and the last offset is only written when it moved.
  const activeMask = 1 << backgroundRainbowActiveBit();
  const loadedMask = 1 << backgroundRainbowLoadedBit();
  return [
    ' asm',
    `  lda ${flagsVar}`,
    '  tax',
    `  and #${activeMask}`,
    '  bne .rbbg_active',
    `  jmp .${doneLabel}`,
    '.rbbg_active',
    '  txa',
    `  and #${loadedMask}`,
    '  beq .rbbg_load',
    `  jmp .${loadedLabel}`,
    '.rbbg_load',
    'end',
    '  pfcolors:', ...rows, 'end',
    ' pfscroll 255 4 4',
    '  pfcolors:', rainbowRow(255), 'end',
    ` ${flagsVar}{${backgroundRainbowLoadedBit()}} = 1`,
    loadedLabel,
    // (How far the offset moved since the frame before goes in temp2; the scroll is the statement, which is the call the compiler of the kernel in use makes.)
    ' asm',
    `  ${asmLoad(Blockly, offset)}`,
    '  sta temp6',
    '  sec',
    `  sbc ${lastPair.read}`,
    '  bne .rbbg_move',
    `  jmp .${doneLabel}`,
    '.rbbg_move',
    '  sta temp2',
    '  lda temp6',
    `  sta ${lastPair.write}`,
    'end',
    ' pfscroll temp2 4 4',
    doneLabel,
  ].join('\n') + '\n';
};

const generateDpcPlusRainbowColorChecks = (Blockly) => {
  const used = Blockly.BBasic.rainbowColorUsedFor;
  if (!used || !used.size) return generateDpcPlusBackgroundRainbowChecks(Blockly);
  const lines = [];
  const ranges = Blockly.BBasic.rainbowRanges || {};
  // (Player 2 to 9: virtual sprites like Player 1, whose color pointers follow Player 1's in the same table.)
  ['player0', 'player1', ...[...used].filter(isRomNoiseExtra).sort()].forEach((name) => {
    if (!used.has(name)) return;
    const flagsVar = Blockly.BBasic.nameDB_.getName(rainbowColorFlagsVarName(name), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const pointerAt = playerColorPointerBase(useConfigurationStorage().value) + (name === 'player0' ? 0 : 2 * (Number(name.slice(6)) - 1));
    const doneLabel = `_rainbowcolor_${name}_done`;
    const offset = rainbowOffsetExpression(Blockly, (Blockly.BBasic.rainbowSimpleOffset || {})[name],
        rainbowColorOffsetVarName(name));
    // With a span of hues the pointer is aimed into a table of the colors of the span. The drawing routine (the coprocessor) reads the colors from the cartridge's
    // data, not from RAM, so the table is declared the way a color table of an animation is ("player1color:", which puts its rows in the data and sets the
    // pointer of the player to the first of them) and the start row is added to the pointer after that: the offset modulo the span.
    const range = ranges[name];
    if (range) {
      const at = playerColorPointerBase(useConfigurationStorage().value) + (name === 'player0' ? 0 : 2 * (Number(name.slice(6)) - 1));
      // The test of the flag and the start row of the ramp are assembly (the table is a statement: it puts its rows in the data and sets the pointer to the first).
      const phase = rainbowPhaseAsm(asmLoad(Blockly, offset), range.span, 1, `rbp_${name}`);
      lines.push(
          ' asm',
          `  lda ${flagsVar}`,
          `  and #${1 << rainbowColorActiveBit(name)}`,
          `  bne .rbp_${name}_go`,
          `  jmp .${doneLabel}`,
          `.rbp_${name}_go`,
          ...phase,
          '  sta temp1',
          'end',
          `  ${name}color:`, ...rainbowTableValues(range).map((value) => `  $${value.toString(16).toUpperCase().padStart(2, '0')}`), 'end',
          ' asm', '       clc',
          ...(name === 'player0' ? [
            '       lda player0color', '       adc temp1', '       sta player0color', '       lda player0color+1', '       adc #0', '       sta player0color+1',
          ] : [
            `       lda #<(playerpointers+${at})`, '       sta DF0LOW', '       sta DF1LOW',
            `       lda #(>(playerpointers+${at})) & $0F`, '       sta DF0HI', '       sta DF1HI',
            '       lda DF0DATA', '       adc temp1', '       sta DF1WRITE', '       lda DF0DATA', '       adc #0', '       sta DF1WRITE',
          ]),
          'end',
          doneLabel);
      return;
    }
    // All in assembly: the flag byte is tested, the offset loaded once (into X for Player 1, whose pointer is written through data fetcher 0) and the pointer set.
    lines.push(
        ' asm',
        `  lda ${flagsVar}`,
        `  and #${1 << rainbowColorActiveBit(name)}`,
        `  beq .rbcolor_${name}_done`,
        `  ${asmLoad(Blockly, offset)}`,
        // Player 0's color pointer is a pair of variables; Player 1's is two bytes of display memory, written
        // through data fetcher 0 (the way a "player1color:" statement does).
        ...(name === 'player0' ? [
          '  sta player0color',
          `  lda #${noiseHighByte(useConfigurationStorage().value)}`,
          '  sta player0color+1',
        ] : [
          '  tax',
          `  lda #<(playerpointers+${pointerAt})`,
          '  sta DF0LOW',
          `  lda #(>(playerpointers+${pointerAt})) & $0F`,
          '  sta DF0HI',
          '  stx DF0WRITE',
          `  lda #${noiseHighByte(useConfigurationStorage().value)}`,
          '  sta DF0WRITE',
        ]),
        `.rbcolor_${name}_done`,
        'end',
        doneLabel);
  });
  return lines.join('\n') + '\n' + generateDpcPlusBackgroundRainbowChecks(Blockly);
};

export const generateRainbowColorChecks = (Blockly) => {
  // DPC+ reads Player 0's colors through the two-byte pointer player0color (an offset into the cartridge's data),
  // so the rainbow aims that at ROM bytes the same way. The other players' pointers are not variables.
  if ((useConfigurationStorage().value || {}).kernel === 'dpcplus') return generateDpcPlusRainbowColorChecks(Blockly);
  const used = Blockly.BBasic.rainbowColorUsedFor;
  const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
  const backgroundLines = [];
  if (Blockly.BBasic.backgroundRainbowUsed && Blockly.BBasic.usePlayfieldRowColors()) {
    const flags = Blockly.BBasic.nameDB_.getName(romNoiseFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const offset = rainbowOffsetExpression(Blockly,
        (Blockly.BBasic.rainbowSimpleOffset || {}).background, backgroundRainbowOffsetVarName());
    // The kernel reads each row's color through the pfcolortable pointer
    // (low byte pfcolortable, high byte aux2): aim it at ROM bytes.
    const backgroundRange = (Blockly.BBasic.rainbowRanges || {}).background;
    const stridePhase = backgroundRange ? rainbowPhaseAsm(asmLoad(Blockly, offset), backgroundRange.span, backgroundRange.stride, 'rbbg') : null;
    if (!backgroundRange || stridePhase) {
      // Everything in one block: the flag, the pointer and the top row's color.
      backgroundLines.push(
          ' asm',
          `  lda ${flags}`,
          `  and #${1 << backgroundRainbowActiveBit()}`,
          '  beq .rbbg_done',
          ...(backgroundRange ? [...stridePhase, '  clc', `  adc #<${rainbowTableAddress(backgroundRange)}`, '  sta pfcolortable', `  lda #>${rainbowTableAddress(backgroundRange)}`, '  adc #0', '  sta aux2'] : [
            `  ${asmLoad(Blockly, offset)}`, '  sta pfcolortable', `  lda #${romNoiseBaseHighByteHex(config)}`, '  sta aux2']),
          // The top row's color is not in that table: it is whatever COLUPF holds at the start of the frame, so it gets one of the same ROM bytes too. Written to
          // COLUPF itself, not the playfield color variable: the next frame's "COLUPF = playfieldrealcolor" puts the real color back without any saving.
          '  ldy #0',
          '  lda (pfcolortable),y',
          '  sta COLUPF',
          '.rbbg_done',
          'end',
          '_rainbowcolor_background_done');
    } else {
      // (A stride that is not a power of two: the start row is worked out with statements.)
      backgroundLines.push(
          ` if !${flags}{${backgroundRainbowActiveBit()}} then goto _rainbowcolor_background_done`,
          ...rainbowPhaseLines(offset, backgroundRange.span, 'temp1', backgroundRange.stride),
          ' asm', `       lda #<${rainbowTableAddress(backgroundRange)}`, '       clc', '       adc temp1',
          '       sta pfcolortable', `       lda #>${rainbowTableAddress(backgroundRange)}`, '       adc #0', '       sta aux2',
          '       ldy #0',
          '       lda (pfcolortable),y',
          '       sta COLUPF',
          'end',
          '_rainbowcolor_background_done');
    }
  }
  if (!used || !used.size) return backgroundLines.length ? backgroundLines.join('\n') + '\n' : '';
  const flagsVar = Blockly.BBasic.nameDB_.getName(romNoiseFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const baseHigh = romNoiseBaseHighByteHex(config);
  const lines = [];
  ['player0', 'player1'].forEach((name) => {
    if (!used.has(name)) return;
    const doneLabel = `_rainbowcolor_${name}_done`;
    const offsetVar = rainbowOffsetExpression(Blockly, (Blockly.BBasic.rainbowSimpleOffset || {})[name],
        rainbowColorOffsetVarName(name));
    const registers = ROM_NOISE_COLOR_REGISTERS[name];
    const range = (Blockly.BBasic.rainbowRanges || {})[name];
    const phase = range ? rainbowPhaseAsm(asmLoad(Blockly, offsetVar), range.span, 1, `rbp_${name}`) : null;
    lines.push(
        ' asm',
        `  lda ${flagsVar}`,
        `  and #${1 << rainbowColorActiveBit(name)}`,
        `  beq .rbp_${name}_done`,
        ...(range ? [...phase, '  clc', `  adc #<${rainbowTableName(range)}`, `  sta ${registers.low}`, `  lda #>${rainbowTableName(range)}`, '  adc #0', `  sta ${registers.high}`] : [
          `  ${asmLoad(Blockly, offsetVar)}`, `  sta ${registers.low}`, `  lda #${baseHigh}`, `  sta ${registers.high}`]),
        `.rbp_${name}_done`,
        'end',
        doneLabel);
  });
  return [...lines, ...backgroundLines].join('\n') + '\n';
};

// Spliced into commongamelogic right after generateRomNoiseChecks/
// generateRainbowColorChecks (same region, same reasoning: nothing else
// there touches missile position) - one check per missile that actually has
// a Fire block used anywhere in the project. Two independent 8-way dispatch
// chains (X, then Y) rather than one combined per-direction chain, because
// bB's "if X then A" only conditions the single statement immediately after
// "then" (a real, previously-confirmed bug class in this codebase - see
// controls_repeat_ext's  label comment above) - a single "if dir=1 then
// x=x-speed : y=y-speed"-style line would silently only ever run the first
// statement. No multiplication anywhere: every direction's  step is
// always exactly -speed/0/+speed, so applying speed is a plain add/subtract.
// Per-direction (x, y) step multipliers for the "16 directions" mode - see
// sprite_*_fire's tooltip in blocks/sprites.js. There's no trig here: the 8
// halfway points inserted between the original compass points each move at
// full speed on their dominant axis and HALF speed (integer division,
// rounds down) on the other, the same coarse lookup-table approximation
// classic 2600 games used instead of real sine/cosine (see this app's
// research into how Combat's shells ricochet). Index matches ANGLE's 0-15,
// clockwise from Up, same convention as the 8-way scale just with a step
// inserted between each original point.
// The value of a generated expression that is just a number (optionally in parentheses),
// or null. Lets a generator skip a range check on a value it can see is already in range.
const literalNumber = (code) => {
  const match = /^\s*\(?\s*(\d+)\s*\)?\s*$/.exec(code);
  return match ? Number(match[1]) : null;
};

// The largest value a generated expression can have when it is a random number
// divided down, "(rand/N)", which is 255 / N at most; null for anything else.
const randomDivisionMax = (code) => {
  const match = /^\s*\(\s*rand\s*\/\s*(\d+)\s*\)\s*$/.exec(code);
  return match && Number(match[1]) > 0 ? Math.floor(255 / Number(match[1])) : null;
};

export const DIRECTION16_STEPS = [
  [0, -1], [1, -2], [1, -1], [2, -1],
  [1, 0], [2, 1], [1, 1], [1, 2],
  [0, 1], [-1, 2], [-1, 1], [-2, 1],
  [-1, 0], [-2, -1], [-1, -1], [-1, -2],
];

// In DIRECTION16_STEPS an axis value of 2 marks the dominant axis of a halfway
// direction and 1 the minor one (a pure compass point or a diagonal uses 1 on
// each axis it moves along, at full speed). So an axis steps at HALF speed only
// when its value is 1 and the other axis is 2. This used to be read the other
// way round (2 meant half), which made every halfway direction lean toward the
// wrong axis (the 16-way angles came out in the wrong order).
const isHalfStep = (step, otherStep) => Math.abs(step) === 1 && Math.abs(otherStep) === 2;

// The y that counts the playfield rows for the top edge of an object: one past its top row, except that under DPC+ a missile's or the ball's y is
// its top scanline itself (see topYText in generators/bbasic/background.js). Reading the row one line up put a ball that only touches a ceiling
// inside it: it could never take a step upwards, slid along the ceiling and, touching only, never set a collision for the Bounce.
const pfTopY = (config, name) => (config.kernel === 'dpcplus' && /^(missile|ball)/.test(name) ? (/^missile/.test(name) && !config.pxe ? (name === 'missile1' ? `${name}y - 1` : `${name}y + 1`) : `${name}y`) : `${name}y - 1`);

// The tables of the direction a Fire movement works from (16 entries, a byte each; an 8 way direction is the entry of twice its number): the step of the main axis
// and of the other axis in x and y (-1, 0 or 1; a diagonal or a compass point has no other axis step), the sign of an axis and, in the last, which amount each takes
// when the object is not stepped a pixel at a time (bit 0: x takes temp3, the main amount; bit 1: y does; a halfway direction has the other axis take temp4).
const FIRE_TABLES = {
  mainx: '_fire_tab_mainx', mainy: '_fire_tab_mainy', minx: '_fire_tab_minx', miny: '_fire_tab_miny', sx: '_fire_tab_sx', sy: '_fire_tab_sy', big: '_fire_tab_big',
  stretchbig: '_fire_tab_sbig', stretchmain: '_fire_tab_smm', stretchminor: '_fire_tab_snm',
  smainx: '_fire_tab_smainx', smainy: '_fire_tab_smainy', sminx: '_fire_tab_sminx', sminy: '_fire_tab_sminy',
};
// The stretch of the vertical movement on DPC+: a pixel is about 1.6 lines wide on a TV, so a step of a line moves an object less on the screen than a step of a
// pixel. Every heading moves its vertical part 1.6 times as far, in two amounts a frame (in sixteenths of the speed): the main one (the axis that moves pixel by
// pixel: the vertical axis for an up or down heading and for a diagonal, the dominant axis of a halfway heading) and the minor one. Sideways goes at the speed, up
// and down 1.625 times, a diagonal 1.625 vertically and 1 sideways, a halfway heading is the 22.5 degrees heading of leanSixteenths with its vertical part
// 1.6 times.
const stretchRow = (i) => {
  const [, y] = DIRECTION16_STEPS[i];
  if (i % 4 === 0) return y !== 0 ? {big: 2, main: 26, minor: 0} : {big: 1, main: 16, minor: 0};
  if (i % 4 === 2) return {big: 2, main: 26, minor: 16};
  return Math.abs(y) === 2 ? {big: 2, main: 33, minor: 9} : {big: 1, main: 21, minor: 14};
};
// Any direction: a quarter turn of a sine, 65 entries (the angle in 256ths of a turn, 0 to 64), in 32nds of the speed (32 * sin); the other quarters are this one
// read backwards and negated. The second table has the 1.625 times of the vertical stretch of DPC+ in it (a pixel is about 1.6 lines wide on a TV).
const SINE_QUARTER = Array.from({length: 65}, (_, i) => Math.round(32 * Math.sin((i * Math.PI) / 128)));
const SINE_QUARTER_STRETCH = Array.from({length: 65}, (_, i) => Math.round(52 * Math.sin((i * Math.PI) / 128)));
const FIRE_ANY_TABLES = {sin: '_fire_tab_sinq', sinStretch: '_fire_tab_sinqs'};
const fireTables = (Blockly) => {
  const sign = (v) => (v > 0 ? 1 : v < 0 ? 255 : 0);
  const minorOf = (step, other) => Math.abs(step) === 1 && Math.abs(other) === 2;
  const row = (fn) => '       .byte ' + DIRECTION16_STEPS.map(([x, y], i) => fn(x, y, i)).join(',');
  // The 16 headings turn a quarter (4 places) a quarter turn, which swaps the axes, so what the y axis does for a heading is what the x axis does for the heading 4
  // places before it (checked for these tables: y(i) = x(i - 4)): one table of 20 bytes serves both, the y table starting 4 bytes before the x one.
  const pair = (xName, yName, fn) => {
    const at = (i) => fn(...DIRECTION16_STEPS[i]);
    return [yName, '       .byte ' + [12, 13, 14, 15].map(at).join(','), xName, row((x, y) => fn(x, y))];
  };
  return [
    ' asm',
    '       jmp _fire_tables_end',
    ...(Blockly.BBasic.fireSineUsed ? [FIRE_ANY_TABLES.sin, `       .byte ${SINE_QUARTER.join(',')}`] : []),
    ...(Blockly.BBasic.fireSineStretchUsed ? [FIRE_ANY_TABLES.sinStretch, `       .byte ${SINE_QUARTER_STRETCH.join(',')}`] : []),
    ...(!Blockly.BBasic.fireTablesUsed ? [] : [
      ...pair(FIRE_TABLES.mainx, FIRE_TABLES.mainy, (x, y) => (x && !minorOf(x, y) ? sign(x) : 0)),
      ...pair(FIRE_TABLES.minx, FIRE_TABLES.miny, (x, y) => (x && minorOf(x, y) ? sign(x) : 0)),
      ...pair(FIRE_TABLES.sx, FIRE_TABLES.sy, (x) => sign(x)),
      FIRE_TABLES.big, row((x, y) => (Math.abs(x) === 2 ? 1 : 0) | (Math.abs(y) === 2 ? 2 : 0)),
    ]),
    ...(Blockly.BBasic.fireStretchTablesUsed ? [
      FIRE_TABLES.stretchbig, '       .byte ' + DIRECTION16_STEPS.map((_, i) => stretchRow(i).big).join(','),
      FIRE_TABLES.stretchmain, '       .byte ' + DIRECTION16_STEPS.map((_, i) => stretchRow(i).main).join(','),
      FIRE_TABLES.stretchminor, '       .byte ' + DIRECTION16_STEPS.map((_, i) => stretchRow(i).minor).join(','),
      // The step of the main axis and of the minor axis of each heading, for the movement a pixel at a time (the minor one only where the heading has a minor amount).
      FIRE_TABLES.smainx, row((x, y, i) => (stretchRow(i).big === 1 ? sign(x) : 0)),
      FIRE_TABLES.smainy, row((x, y, i) => (stretchRow(i).big === 2 ? sign(y) : 0)),
      FIRE_TABLES.sminx, row((x, y, i) => (stretchRow(i).big === 2 && stretchRow(i).minor ? sign(x) : 0)),
      FIRE_TABLES.sminy, row((x, y, i) => (stretchRow(i).big === 1 && stretchRow(i).minor ? sign(y) : 0)),
    ] : []),
    '_fire_tables_end',
    'end',
  ];
};

// Any direction. The heading (the object's byte) is a full turn of 256, clockwise from up (64 right, 128 down, 192 left). Each frame an axis moves by speed times
// the sine of the heading (x) or of the heading less a quarter turn (y, up is minus), from the quarter turn table (SINE_QUARTER, in 32nds of a pixel): the table
// is read at the heading within its quarter, backwards in the odd quarters, and the result is negative in the second half of the turn. The leftover 32nds of each
// axis are kept in a byte, so a slow shot still moves the pixels it adds up to. One axis, in assembly (temp6 and temp7 work bytes, A the result):
//   'apply': the pixels are added to or taken off the object's coordinate; 'store': the signed number of pixels goes to the byte named by dest.
// Under DPC+ (stretch) the vertical axis takes the table with the 1.625 times of the stretch and adds in 16 bits (up to 12 pixels a frame).
const anyAxisAsm = ({name, coord = name, axis, dirVar, speedOperand, fracPair, stretch, mode, dest, table = FIRE_ANY_TABLES.sin}) => {
  const l = (part) => `_missilefire_${name}_any${axis}${part}${mode === 'store' ? 's' : ''}`;
  const wide = stretch && axis === 'y';
  const lines = [`       lda ${dirVar}`];
  if (axis === 'y') lines.push('       sec', '       sbc #64');
  lines.push('       sta temp7', '       and #$40', `       beq ${l('e')}`, '       lda temp7', '       and #$3F', '       eor #$3F', '       tay', '       iny', `       jmp ${l('t')}`,
      l('e'), '       lda temp7', '       and #$3F', '       tay', l('t'), `       lda ${wide ? FIRE_ANY_TABLES.sinStretch : table},y`);
  const constant = /^#\d+$/.test(speedOperand) ? Number(speedOperand.slice(1)) : null;
  if (wide) {
    lines.push('       sta temp6', '       lda #0', '       tax', `       ldy ${speedOperand}`, `       beq ${l('md')}`, l('ml'), '       clc', '       adc temp6', `       bcc ${l('mn')}`, '       inx',
        l('mn'), '       dey', `       bne ${l('ml')}`, l('md'), '       clc', `       adc ${fracPair.read}`, `       bcc ${l('mf')}`, '       inx', l('mf'),
        '       sta temp6', '       and #$1F', `       sta ${fracPair.write}`, '       lda temp6', '       lsr', '       lsr', '       lsr', '       lsr', '       lsr', '       cpx #0',
        `       beq ${l('mp')}`, '       clc', '       adc #8', l('mp'));
  } else {
    if (constant === null) {
      lines.push('       sta temp6', '       lda #0', `       ldy ${speedOperand}`, `       beq ${l('md')}`, l('ml'), '       clc', '       adc temp6', '       dey', `       bne ${l('ml')}`, l('md'));
    } else {
      // A speed that is a number: the table value times it in a few shifts and adds.
      lines.push(...({
        1: [], 2: ['       asl'], 3: ['       sta temp6', '       asl', '       clc', '       adc temp6'], 4: ['       asl', '       asl'],
        5: ['       sta temp6', '       asl', '       asl', '       clc', '       adc temp6'], 6: ['       asl', '       sta temp6', '       asl', '       clc', '       adc temp6'],
        7: ['       sta temp6', '       asl', '       asl', '       asl', '       sec', '       sbc temp6'],
      }[Math.min(7, Math.max(1, constant))]));
    }
    lines.push('       clc', `       adc ${fracPair.read}`, '       sta temp6', '       and #$1F', `       sta ${fracPair.write}`, '       lda temp6', '       lsr', '       lsr', '       lsr', '       lsr', '       lsr');
  }
  if (mode === 'apply') {
    lines.push('       bit temp7', `       bmi ${l('n')}`, '       clc', `       adc ${coord}${axis}`, `       jmp ${l('s')}`, l('n'), '       sta temp6', `       lda ${coord}${axis}`, '       sec', '       sbc temp6',
        l('s'), `       sta ${coord}${axis}`);
  } else {
    lines.push('       bit temp7', `       bpl ${l('s')}`, '       eor #$FF', '       clc', '       adc #1', l('s'), `       sta ${dest}`);
  }
  return lines;
};

// The playfield checked movement of an any direction object works from the heading of one of the odd (halfway) directions of 16 and the pixels of its main and
// other axis, so that it can use the tables and the stepping of the 16 directions (see buildPlayfieldCheckedMovement): given the pixels of the axes (signed, in
// temp1 for x and temp2 for y) this puts the larger amount in temp3, the smaller in temp4, and in headVar the halfway direction whose main axis is the larger
// one, with the signs of the two axes (1 up and a little right, 3 right and a little up, 5 right and a little down, 7 down and a little right, 9, 11, 13, 15 on).
const anyHeadAsm = (name, headVar) => {
  const l = (part) => `_missilefire_${name}_anyh${part}`;
  return [
    '       lda temp1', `       bpl ${l('xp')}`, '       eor #$FF', '       clc', '       adc #1', l('xp'), '       sta temp3',
    '       lda temp2', `       bpl ${l('yp')}`, '       eor #$FF', '       clc', '       adc #1', l('yp'), '       sta temp4',
    '       cmp temp3', `       bcs ${l('ym')}`,
    // x is the main axis: right (3 up, 5 down) or left (13 up or level, 11 down)
    '       lda temp1', `       bmi ${l('xl')}`, '       lda temp2', `       bmi ${l('r3')}`, '       lda #5', `       jmp ${l('d')}`, l('r3'), '       lda #3', `       jmp ${l('d')}`,
    l('xl'), '       lda temp2', `       bmi ${l('l13')}`, `       beq ${l('l13')}`, '       lda #11', `       jmp ${l('d')}`, l('l13'), '       lda #13', `       jmp ${l('d')}`,
    // y is the main axis: the amounts swap places; down (7 right, 9 left) or up (1 right, 15 left)
    l('ym'), '       lda temp3', '       ldx temp4', '       stx temp3', '       sta temp4', '       lda temp2', `       bmi ${l('yu')}`, '       lda temp1', `       bmi ${l('d9')}`,
    '       lda #7', `       jmp ${l('d')}`, l('d9'), '       lda #9', `       jmp ${l('d')}`,
    l('yu'), '       lda temp1', `       bmi ${l('u15')}`, '       lda #1', `       jmp ${l('d')}`, l('u15'), '       lda #15',
    l('d'), `       sta ${headVar}`,
  ];
};

// "Check playfield while moving": the object moves one pixel at a time and, after each pixel,
// looks at the playfield cell it is in; the first lit cell ends the frame's movement there. The
// object then overlaps that playfield pixel when the frame is drawn, so the hardware collision
// flag the project's collision blocks read is set, however fast the object moves.
//
// With 16 directions the halfway directions (odd angles) move their main axis one pixel per
// step, temp3 steps in the frame, and their other axis temp4 pixels in the frame, spread evenly
// over those steps (temp5 collects the share of a pixel, against temp6, the number of steps). The
// caller works temp3 and temp4 out first (the "lean lines" in generateMissileFireChecks): temp3
// is the speed for every other direction.
const buildPlayfieldCheckedMovement = ({Blockly, name, is16, dirVar, speedVar, stepsVar, stretch, anyDirVar = null}) => {
  const configurationStorage = useConfigurationStorage();
  const config = (configurationStorage && configurationStorage.value) || {};
  const maxRow = Blockly.BBasic.maxRowText(config);
  // Under DPC+ every object's y counts lines, not two-line steps.
  const rowDivisor = Blockly.BBasic.rowDivisorText(config, true);
  Blockly.BBasic.usesDivMul = true;
  const id = Blockly.BBasic.blockNumbers.next('fireStep');
  const label = (part) => `_missilefire_${name}_${id}_${part}`;
  // The cell the object is in now. x/y are unsigned bytes, so a value that wrapped below 0 shows up as too large here and is
  // skipped. A lit cell ends the movement there.
  // An object that starts the frame inside a lit cell (a Bounce has just turned it round near a wall, or it was pinned against the wall by the
  // paddle) is not stopped by that cell, but by any other lit cell it comes to: it gets out of the wall, but can not go on through the pixels (stopping
  // on the first step in a lit cell left it one pixel a frame in the wall, and so on through it). A byte (shared by the fired objects, as only one moves at a
  // time; temp7 is not safe across the playfield read in a bankswitched ROM) holds 1 + a number of the cell it started in
  // (its column xor 8 times its row, different for neighbouring cells), or 0 when it started in a clear cell.
  const cellPair = Blockly.BBasic.superchipRwPairs[fireCellVarName()];
  // The cell the movement looked at last (the same number as the cell byte: column xor 8 times row, plus 1; 0 for none, and for a start in a lit cell, which has
  // to go through the rules of the walls): a step that stays in that cell is not looked at again, which saves the playfield read (a call into another bank in a
  // ROM of more than 4k) on three steps in four.
  const lastPair = Blockly.BBasic.superchipRwPairs[fireLastVarName()];
  const stagePair = (Blockly.BBasic.missileBounceUsedFor || new Set()).has(name) ? Blockly.BBasic.superchipRwPairs[missileBounceStageVarName(name)] : null;
  const litEnd = stagePair ? 'endlit' : 'end';
  const cellRead = (target) => [
    ...rawAsmLines(Blockly.BBasic.rowOfLineCode(config, 'temp2', pfTopY(config, name), rowDivisor)),
    ` temp1 = ${pfColumnOf(`${name}x`, missileBallPfXOffset(config, name), config)}`,
    ` if temp1 > ${pfMaxColumn(config)} then goto ${target}`,
    ` if temp2 > ${maxRow} then goto ${target}`,
  ];
  const sameCell = (tag) => {
    if (!lastPair) return [];
    const stay = label(`stay${tag}`);
    return [' asm', '  lda temp2', '  asl', '  asl', '  asl', '  eor temp1', '  clc', '  adc #1', `  cmp ${lastPair.read}`, `  bne ${stay}`,
      `  jmp .${label(`skip${tag}`)}`, stay, `  sta ${lastPair.write}`, 'end'];
  };
  const cellCheck = (tag) => [
    ...cellRead(label(`skip${tag}`)),
    ...sameCell(tag),
    ` if pfread(temp1, temp2) then goto ${label(`lit${tag}`)}`,
    ` goto ${label(`skip${tag}`)}`,
    label(`lit${tag}`),
    // An object that comes into a lit cell from a clear one meets a new wall: the stage of the Bounce (the stuck frames of an earlier wall) starts again, so
    // that its next Bounce is a first one and turns it (a second wall met in the frames after the first was passed over, and the object went through it).
    ...(stagePair ? [` if ${cellPair.read} <> 0 then goto ${label(`known${tag}`)}`, ` ${stagePair.write} = ${stagePair.read} & 207`, ` goto ${label(litEnd)}`, label(`known${tag}`)] :
      [` if ${cellPair.read} = 0 then goto ${label(litEnd)}`]),
    // (The playfield read leaves temp1 and temp2 as it likes: the cell is worked out again.)
    ...cellRead(label(`skip${tag}`)),
    ' temp2 = temp2 * 8',
    ' temp1 = temp1 ^ temp2',
    ' temp1 = temp1 + 1',
    ...(stagePair ? [` if temp1 = ${cellPair.read} then goto ${label(`same${tag}`)}`,
      // An object held in a wall by all the stages of the Bounce, which has been turned from the heading it had (the low bits of the stage byte) by the last of them, is
      // let move on: it was held in a wall along which it moved. One whose heading is still the one it had (a game that aims it at the wall every frame) is held.
      ` if !${stagePair.read}{4} then goto ${label(`undo${tag}`)}`, ` if !${stagePair.read}{5} then goto ${label(`undo${tag}`)}`,
      // (An any direction heading is compared by the nearest of 16 directions, which is what the stage byte keeps.)
      ...(anyDirVar ? [` temp1 = ${anyDirVar} + 8`, ' temp1 = temp1 / 16', ' temp1 = temp1 ^ ' + stagePair.read] : [` temp1 = ${dirVar} ^ ${stagePair.read}`]),
      ' temp1 = temp1 & 15', ` if temp1 = 0 then goto ${label(`undo${tag}`)}`, ` goto ${label(`skip${tag}`)}`, label(`same${tag}`)] :
      [` if temp1 <> ${cellPair.read} then goto ${label(`undo${tag}`)}`]),
    // In the cell it started in the object only crawls, a step a frame, until a Bounce has turned it (its stage, bits 4 and 5 of the stage byte, is not 0): the
    // Bounce looks at the collision a frame late, and an object let loose in the cell with its old heading came out on the far side of a thin wall.
    ...(stagePair ? [` if ${stagePair.read}{4} then goto ${label(`skip${tag}`)}`, ` if ${stagePair.read}{5} then goto ${label(`skip${tag}`)}`, ` goto ${label(litEnd)}`] :
      [` goto ${label(litEnd)}`]),
    label(`skip${tag}`),
  ];
  // The cell the object starts the frame in is looked at every frame (about 150 cycles). Looking only when the last frame ended in a lit cell (bit 7 of the stage byte,
  // set at endlit) was tried and lost an object pinned against a wall (it ran on through the wall a pixel a frame), for a reason that was not found.
  const lines = [
    ` ${cellPair.write} = 0`,
    ...(lastPair ? [` ${lastPair.write} = 0`] : []),
    ...rawAsmLines(Blockly.BBasic.rowOfLineCode(config, 'temp2', pfTopY(config, name), rowDivisor)),
    ` temp1 = ${pfColumnOf(`${name}x`, missileBallPfXOffset(config, name), config)}`,
    ` if temp1 > ${pfMaxColumn(config)} then goto ${label('probed')}`,
    ` if temp2 > ${maxRow} then goto ${label('probed')}`,
    // (The cell of the start is the last one looked at; a lit one is put back to 0 below.)
    ...(lastPair ? [' asm', '  lda temp2', '  asl', '  asl', '  asl', '  eor temp1', '  clc', '  adc #1', `  sta ${lastPair.write}`, 'end'] : []),
    ` if pfread(temp1, temp2) then goto ${label('inside')}`,
    ` goto ${label('probed')}`,
    label('inside'),
    ...(lastPair ? [` ${lastPair.write} = 0`] : []),
    ...cellRead(label('probed')),
    ' temp2 = temp2 * 8',
    ` ${cellPair.write} = temp1 ^ temp2`,
    ` ${cellPair.write} = ${cellPair.read} + 1`,
    label('probed'),
  ];
  // The steps are taken from tables of the direction (see fireTables): the main axis, or both axes of a diagonal, one pixel, and on a halfway direction the other
  // axis now and then, in assembly (about 40 bytes) instead of a line for each direction, each compared in turn.
  Blockly.BBasic.fireTablesUsed = true;
  const stepCode = (kind, count, tag, undo = false) => {
    const skip = label(`${tag}move`);
    return [
      ' asm',
      `       ldx ${dirVar}`,
      `       cpx #${count}`,
      `       bcs ${skip}`,
      ...(count === 8 ? ['       txa', '       asl', '       tax'] : []),
      `       lda ${name}x`, undo ? '       sec' : '       clc', `       ${undo ? 'sbc' : 'adc'} ${FIRE_TABLES[(stretch ? 's' : '') + kind + 'x']},x`, `       sta ${name}x`,
      `       lda ${name}y`, undo ? '       sec' : '       clc', `       ${undo ? 'sbc' : 'adc'} ${FIRE_TABLES[(stretch ? 's' : '') + kind + 'y']},x`, `       sta ${name}y`,
      skip,
      'end',
    ];
  };
  // (With the stretch every heading has a main axis and, where its minor amount is not 0, another that moves on some of the steps: the amounts are in temp3 and temp4.)
  const minorKind = is16 || stretch;
  const count = is16 ? 16 : 8;
  if (minorKind) {
    // (An any direction object can have no whole pixel to move this frame.)
    if (anyDirVar) lines.push(` if temp3 = 0 then goto ${label('end')}`);
    lines.push(' temp6 = temp3', ' temp5 = 0', label('sub'), ...stepCode('main', count, 'm'));
    // The other axis of a halfway direction moves on some of the steps. The cell is looked at after the main axis moved and again
    // after the other one did: with both axes moving at once the object could slip through the corner between two lit cells that
    // touch diagonally.
    lines.push(
        ...(stretch ? [' if temp4 = 0 then goto ' + label('final')] : [` if !${dirVar}{0} then goto ${label('final')}`]),
        ...cellCheck('a'),
        ' temp5 = temp5 + temp4',
        ` if temp5 < temp6 then goto ${label('next')}`,
        ' temp5 = temp5 - temp6',
        ...stepCode('min', count, 'n'),
        label('final'));
  } else {
    lines.push(` ${stepsVar} = ${speedVar}`, label('sub'), ...stepCode('main', 8, 'm'));
  }
  lines.push(
      ...cellCheck('b'),
      label('next'),
      ` ${stepsVar} = ${stepsVar} - 1`,
      ` if ${stepsVar} > 0 then goto ${label('sub')}`,
      ...(stagePair ? [` if ${cellPair.read} = 0 then goto ${label('end')}`, ` goto ${label('endlit')}`] : [` goto ${label('end')}`]),
      // An object that started in a lit cell does not go into another one: the step that did is taken back (the main axis' step after the first look, and
      // after the second look the other axis' step when there was one).
      ...(minorKind ? [label('undoa'), ...stepCode('main', count, 'ua', true), ` goto ${label(litEnd)}`] : []),
      label('undob'),
      ...(minorKind ? [stretch ? ' if temp4 = 0 then goto ' + label('undoa') : ` if !${dirVar}{0} then goto ${label('undoa')}`, ' goto ' + label('undon'),
        label('undon'), ...stepCode('min', count, 'un', true)] : [...stepCode('main', 8, 'ub', true)]),
      // Ended the frame in a lit cell: next frame looks at the cell it starts in.
      ...(stagePair ? [label('endlit')] : []),
      label('end'),
  );
  return lines;
};

// Start of every frame: the stuck-frame count of a Bounce object survives only
// if a Bounce block ran on it the frame before (bit 6, set by the block);
// otherwise the collision is over and the count starts again. Replaces a
// separate "frame of the last bounce" variable.
export const generateBounceStageChecks = (Blockly) => {
  const used = Blockly.BBasic.missileBounceUsedFor;
  if (!used || !used.size) return '';
  const lines = [];
  used.forEach((name) => {
    const pair = Blockly.BBasic.superchipRwPairs[missileBounceStageVarName(name)];
    if (!pair) return;
    const clearLabel = `_bouncestage_${name}_clear`;
    const doneLabel = `_bouncestage_${name}_done`;
    lines.push(
        ` if !${pair.read}{6} then goto ${clearLabel}`,
        // Only the mark goes (bit 6; bit 7 stays too, it says the object ended its last frame in a lit cell, see buildPlayfieldCheckedMovement): the stage (bits 4 and 5) and the heading it started from (bits 0 to 3) stay, so the stage can go on to
        // the next one. (The mask here used to keep bit 6 and clear the stage, which put every frame of a collision back at the first stage.)
        ` ${pair.write} = ${pair.read} & 191`,
        ` goto ${doneLabel}`,
        clearLabel,
        ` ${pair.write} = ${pair.read} & 143`,
        doneLabel);
  });
  return lines.length ? lines.join('\n') + '\n' : '';
};

export const generateMissileFireChecks = (Blockly) => {
  // The bytes of the objects moved on the coprocessor that are best kept in the display memory, where it reads and writes them itself (see fireStatePlan
  // in generators/bbasic.js): the direction, the speed and the sixteenths, which the 6502 then uses only when a block sets them. Not the stage byte of a
  // Bounce, which the 6502 looks at every frame (generateBounceStageChecks).
  Blockly.BBasic.fireArmStateNames = new Set();
  const used = Blockly.BBasic.missileFireUsedFor;
  if (!used || !used.size) return '';
  const usedPfCheck = Blockly.BBasic.missileFirePfCheckUsedFor || new Set();
  const used16 = Blockly.BBasic.missileFire16UsedFor;
  const resolveVar = (canonicalName) =>
    Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const resolveRW = (canonicalName) => Blockly.BBasic.superchipRwPairs[canonicalName];
  const flagsVar = resolveVar(missileFireFlagsVarName());
  const offscreenUsed = Blockly.BBasic.fireOffscreenUsedFor || new Set();
  // The first y below the picture: the standard kernel draws 192 lines, DPC+ 212.
  const bottomY = (useConfigurationStorage().value || {}).kernel === 'dpcplus' ? 212 : 192;
  const offscreenVar = offscreenUsed.size ? resolveVar(fireOffscreenFlagsVarName()) : null;
  const usedAny = Blockly.BBasic.missileFireAnyUsedFor || new Set();
  const fracSlots = missileFireFracSlots([...used].filter((name) => !usedAny.has(name)), used16, usedPfCheck);
  const fireConfig = (useConfigurationStorage() && useConfigurationStorage().value) || {};
  const lines = [];
  Blockly.BBasic.fireTablesUsed = false;
  Blockly.BBasic.fireStretchTablesUsed = false;
  Blockly.BBasic.fireSineUsed = false;
  Blockly.BBasic.fireSineStretchUsed = false;
  // The objects moved on the coprocessor: after the others, FIRE_BATCH_SIZE to a call (see the end of this function).
  const armObjects = [];
  ['missile0', 'missile1', 'ball', ...[...used].filter((name) => /^player([0-9]|1[0-6])$/.test(name))].forEach((name) => {
    if (!used.has(name)) return;
    const doneLabel = `_missilefire_${name}_done`;
    const edgeDoneLabel = `_missilefire_${name}_edgedone`;
    const dirVar = resolveVar(missileFireDirVarName(name));
    const constSpeed = (Blockly.BBasic.missileFireConstSpeed || new Map()).get(name);
    const speedPair = constSpeed !== undefined ? null : resolveRW(missileFireSpeedVarName(name));
    const speedVar = constSpeed !== undefined ? String(constSpeed) : speedPair.read;
    const activeBit = missileFireActiveBit(name);
    const throttlePair = resolveRW(missileFireThrottleVarName(name));
    const throttled = !!throttlePair;
    const is16 = used16 && used16.has(name);
    const isAny = usedAny.has(name);
    const pfChecked = usedPfCheck.has(name);
    const armConfig = (useConfigurationStorage().value || {});
    const armRowDivisor = Blockly.BBasic.rowDivisorText(armConfig, true);
    const armMaxRow = Blockly.BBasic.maxRowText(armConfig);
    const armStagePair = (Blockly.BBasic.missileBounceUsedFor || new Set()).has(name) ? Blockly.BBasic.superchipRwPairs[missileBounceStageVarName(name)] : null;
    const armFracPair = fracSlots.has(name) ? resolveRW(missileFireFracVarName(fracSlots.get(name))) : null;
    const plainName = (text) => /^[A-Za-z_]\w*$/.test(String(text));
    const evenPair = (Blockly.BBasic.missileFireEvenUsedFor || new Set()).has(name) ? resolveRW(missileFireEvenVarName(name)) : null;
    // (A byte the coprocessor gives back is one name, read and written: the RAM of DPC+ has no separate addresses for the two.)
    const onePlace = (pair) => !pair || (plainName(pair.read) && pair.read === pair.write);
    const fireArm = !isAny && pfChecked && !!armConfig.enableFireCoprocessor && armConfig.kernel === 'dpcplus' && !armConfig.pxe && plainName(dirVar) &&
      (constSpeed !== undefined || plainName(speedVar)) && onePlace(armStagePair) && onePlace(armFracPair) && onePlace(evenPair) && !Blockly.BBasic.dpcPlusGroupFracVars && !pfScrollColumns(armConfig) &&
      /^\d+$/.test(String(armRowDivisor)) && Number(armRowDivisor) < 256 && /^\d+$/.test(String(armMaxRow));
    // (Rows a whole number of lines that does not divide 256: the lines, with bit 6 of the flags, and the coprocessor divides by them.)
    const fireRowDiv = fireArm && 256 % Number(armRowDivisor) !== 0;
    const stretch = !isAny && fireStretches(fireConfig, name, usedPfCheck) && (!pfChecked || fireArm);

    // Every "if dirVar = N then ..." line only ever conditions the ONE
    // statement right after "then" (see this function's long-standing
    // comment further down) - a step whose (x, y) pair has BOTH a nonzero x
    // and y (every 16-way entry except the 4 pure compass points) needs two
    // separate lines, one per axis, both guarded by the same dirVar check,
    // rather than one combined statement. Half-speed steps use halfSpeedVar
    // (speedVar/2, clamped to a minimum of 1 below) instead of inlining
    // "(speedVar/2)" - bB's integer division rounds 1/2 down to 0, which at
    // speed 1 would make every halfway direction's slower axis vanish,
    // making 16-way look identical to 8-way (see missileFireHalfSpeedVarName's
    // comment).
    // One computed jump on the heading (the "on ... goto" statement) to a
    // handler that makes that heading's steps, instead of a chain of 12 (8
    // directions) or 20 (16) "if heading = n" lines run on every frame the object
    // moves. A heading outside 0..steps-1 moves nothing, as before.
    const dispatchSteps = is16 ? DIRECTION16_STEPS :
      [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
    const dispatchEnd = `_missilefire_${name}_dispatchend`;
    // A halfway direction (an odd angle) moves its main axis by temp3 and its other axis by
    // temp4, worked out each frame by the lines before the dispatch (see leanLines).
    // One step along each axis from the tables of the direction (see fireTables): the sign of the axis and which amount it takes (the speed, or temp3 and temp4
    // for the two axes of a halfway direction, worked out by the lines before this): about 90 bytes for every direction, where a handler for each took 300.
    if (!fireArm && !isAny) Blockly.BBasic.fireTablesUsed = true;
    if (stretch && !fireArm) Blockly.BBasic.fireStretchTablesUsed = true;
    const bigTable = stretch ? FIRE_TABLES.stretchbig : FIRE_TABLES.big;
    const axisAsm = (axis) => {
      const lab = (part) => `_missilefire_${name}_${axis}${part}`;
      return [
        `       lda ${FIRE_TABLES['s' + axis]},x`,
        `       beq ${lab('skip')}`,
        '       sta temp7',
        `       lda ${bigTable},x`,
        `       and #${axis === 'x' ? 1 : 2}`,
        `       beq ${lab('nb')}`,
        '       lda temp3',
        `       jmp ${lab('have')}`,
        lab('nb'),
        `       lda ${bigTable},x`,
        `       and #${axis === 'x' ? 2 : 1}`,
        `       beq ${lab('speed')}`,
        '       lda temp4',
        `       jmp ${lab('have')}`,
        lab('speed'),
        `       lda ${speedVar.startsWith('#') || /^[0-9]+$/.test(speedVar) ? '#' + speedVar.replace('#', '') : speedVar}`,
        lab('have'),
        '       sta temp6',
        '       lda temp7',
        `       bmi ${lab('sub')}`,
        `       lda ${name}${axis}`, '       clc', '       adc temp6', `       jmp ${lab('store')}`,
        lab('sub'),
        `       lda ${name}${axis}`, '       sec', '       sbc temp6',
        lab('store'),
        `       sta ${name}${axis}`,
        lab('skip'),
      ];
    };
    const dispatch = [
      ' asm',
      `       ldx ${dirVar}`,
      `       cpx #${dispatchSteps.length}`,
      `       bcs ${dispatchEnd}`,
      ...(is16 ? [] : ['       txa', '       asl', '       tax']),
      ...axisAsm('x'),
      ...axisAsm('y'),
      dispatchEnd,
      'end',
    ];
    // Any direction (see anyAxisAsm): the pixels of each axis from the sine of the heading; an object that checks the playfield takes them as the steps of a halfway
    // direction of 16 (anyHeadAsm). Not on the coprocessor (its program has the 8 and 16 direction steps in it); the stretch of DPC+ only where the 6502 moves
    // the object without the pixel by pixel check, as for the other directions.
    const anyLines = [];
    if (isAny) {
      const anyFrac = {x: resolveRW(missileFireAnyFracVarName(name, 'x')), y: resolveRW(missileFireAnyFracVarName(name, 'y'))};
      const anySpeed = constSpeed !== undefined ? `#${constSpeed}` : speedVar;
      const anyStretch = fireConfig.kernel === 'dpcplus' && !fireConfig.pxe && !pfChecked;
      Blockly.BBasic.fireSineUsed = true;
      if (anyStretch) Blockly.BBasic.fireSineStretchUsed = true;
      const axis = (which, mode, dest) => anyAxisAsm({name, axis: which, dirVar, speedOperand: anySpeed, fracPair: anyFrac[which], stretch: anyStretch, mode, dest});
      if (!pfChecked) {
        anyLines.push(' asm', ...axis('x', 'apply'), ...axis('y', 'apply'), 'end');
      } else {
        Blockly.BBasic.fireTablesUsed = true;
        const headVar = resolveVar(fireAnyHeadVarName());
        anyLines.push(' asm', ...axis('x', 'store', 'temp1'), ...axis('y', 'store', 'temp2'), ...anyHeadAsm(name, headVar), 'end',
            ...buildPlayfieldCheckedMovement({Blockly, name, is16: true, dirVar: headVar, speedVar, stepsVar: 'temp3', stretch: false, anyDirVar: dirVar}));
      }
    }
    // The steps of a halfway direction (see stepLine), skipped for the other directions.
    const leanDone = `_missilefire_${name}_leandone`;
    const leanLines = [];
    if (is16) {
      // The pixel-by-pixel movement takes its step count from temp3, which is the speed unless the
      // direction is a halfway one.
      if (pfChecked) leanLines.push(` temp3 = ${speedVar}`);
      leanLines.push(` if !${dirVar}{0} then goto ${leanDone}`);
      // A halfway direction moves at the same total speed as a diagonal (speed * 1.41), 22.5 degrees from
      // its main axis: the main axis at speed * 1.31 (speed + 5/16 of speed) and the other at speed * 0.54
      // (9/16 of speed). Whole pixels every move; the sixteenths left over each time are kept in the object's
      // byte (low nibble: main axis, high nibble: the other axis) and added to the next move's.
      const fracPair = resolveRW(missileFireFracVarName(fracSlots.get(name)));
      leanLines.push(
          ` temp3 = ${constSpeed !== undefined ? 5 * constSpeed : `${speedVar} * 5`}`,
          ` temp4 = ${constSpeed !== undefined ? 9 * constSpeed : `${speedVar} * 9`}`,
          ` temp5 = ${fracPair.read} & 15`,
          ' temp3 = temp3 + temp5',
          ` temp5 = ${fracPair.read} / 16`,
          ' temp4 = temp4 + temp5',
          ' temp5 = temp3 & 15',
          ' temp6 = temp4 & 15',
          ' temp6 = temp6 * 16',
          ` ${fracPair.write} = temp5 | temp6`,
          ' temp3 = temp3 / 16',
          ` temp3 = temp3 + ${speedVar}`,
          ' temp4 = temp4 / 16');
      leanLines.push(leanDone);
    }
    // The stretch (see stretchRow): temp3 is the amount of the main axis and temp4 the minor one for this frame (the speed times the sixteenths of the heading in the
    // tables, with the leftover sixteenths of each kept in the object's byte: the low nibble the main amount's, the high one the minor's).
    const stretchLines = [];
    if (stretch) {
      const fracPair = resolveRW(missileFireFracVarName(fracSlots.get(name)));
      const speedOperand = /^\d+$/.test(String(speedVar)) ? `#${speedVar}` : speedVar;
      const skip = `_missilefire_${name}_stretchskip`;
      const mulLoop = (tag, table, adjust) => [
        `       lda ${table},x`, ...adjust, '       sta temp6', '       lda #0', `       ldy ${speedOperand}`, `       beq ${skip}${tag}1`, `${skip}${tag}0`,
        '       clc', '       adc temp6', '       dey', `       bne ${skip}${tag}0`, `${skip}${tag}1`];
      stretchLines.push(' asm',
          `       ldx ${dirVar}`, `       cpx #${is16 ? 16 : 8}`, `       bcs ${skip}`,
          ...(is16 ? [] : ['       txa', '       asl', '       tax']),
          ...mulLoop('m', FIRE_TABLES.stretchmain, ['       sec', '       sbc #16']),
          '       sta temp3', `       lda ${fracPair.read}`, '       and #15', '       clc', '       adc temp3', '       sta temp3',
          ...mulLoop('n', FIRE_TABLES.stretchminor, []),
          '       sta temp4', `       lda ${fracPair.read}`, '       lsr', '       lsr', '       lsr', '       lsr', '       clc', '       adc temp4', '       sta temp4',
          '       lda temp3', '       and #15', '       sta temp5', '       lda temp4', '       and #15', '       asl', '       asl', '       asl', '       asl', '       ora temp5', `       sta ${fracPair.write}`,
          '       lda temp3', '       lsr', '       lsr', '       lsr', '       lsr', '       clc', `       adc ${speedOperand}`, '       sta temp3',
          '       lda temp4', '       lsr', '       lsr', '       lsr', '       lsr', '       sta temp4',
          skip, 'end');
    }
    // Under DPC+ the coprocessor does the movement of an object that checks the playfield when the option for it is on (function 101 of armprog.c, the same steps and
    // checks: the 6502 hands it the object's numbers and takes them back, about 85 bytes less for each object and some 150 to 300 cycles a frame less at a speed of 2 or
    // 3 pixels, but the program is 720 to 840 bytes and a speed of 1 takes more cycles than the 6502 code; an object that does not check the playfield has about
    // 100 cycles of 6502 code, less than the call, so it is never moved this way). One row height and no scrolling, as for the pixel finding.
    const throttleContinueLabel = `_missilefire_${name}_throttlecontinue`;
    // Off screen (see below): the lines that stop it. It goes to the y of a hidden sprite (y 0 is on the screen on DPC+, where a shot that left
    // it showed at the top left), and an object with Gravity has its gravity stopped too: still pulled, it fell down the left edge from there and
    // came round again and again (Blammo_0-0-1, 2026-11-25).
    const gravityStop = (Blockly.BBasic.objectGravityUsedFor || new Set()).has(name) ? [
      ` ${Blockly.BBasic.superchipRwPairs[objectGravitySpeedVarName(name)].write} = 0`,
      ` ${resolveVar(objectGravityFlagsVarName())}{${objectGravityBit(name)}} = 0`,
    ] : [];
    const edgeLines = (Blockly.BBasic.missileEdgeBounceUsedFor || new Set()).has(name) ? [] : [
      ` if ${name}x < 160 && ${name}y < ${bottomY} then goto ${edgeDoneLabel}`,
      ` ${flagsVar}{${activeBit}} = 0`,
      ...(offscreenUsed.has(name) ? [` ${offscreenVar}{${fireOffscreenBit(name)}} = 1`] : []),
      ...gravityStop,
      ` ${name}x = 0`,
      ` ${name}y = ${hiddenSpriteY()}`,
    ];
    if (fireArm) {
      // Moved on the coprocessor with the others that are (see armObjects below): here only whether it moves this frame, and what stops it off screen.
      ensureArmProgram(Blockly, undefined, 'f');
      Blockly.BBasic.pfBoxArm = true;
      if (constSpeed === 0) return;
      [dirVar, constSpeed === undefined ? speedVar : null, armFracPair && armFracPair.read, evenPair && evenPair.read].filter(Boolean)
          .forEach((varName) => Blockly.BBasic.fireArmStateNames.add(varName));
      const topShift = /\+ 1$/.test(pfTopY(armConfig, name)) ? 4 : /- 1$/.test(pfTopY(armConfig, name)) ? 8 : 0;
      armObjects.push({
        pre: [
          ` if !${flagsVar}{${activeBit}} then goto ${doneLabel}`,
          ...(throttled ? fireThrottleTick(Blockly, name, throttlePair, throttleContinueLabel, doneLabel) : []),
        ],
        doneLabel, edgeLines, edgeDoneLabel,
        object: {x: `${name}x`, y: `${name}y`, flags: (is16 ? 1 : 0) + 2 + topShift + (fireRowDiv ? 64 : 0) + (evenPair ? 128 : 0),
          offset: missileBallPfXOffset(armConfig, name), maxRow: armMaxRow, inc: fireRowDiv ? Number(armRowDivisor) : (256 / Number(armRowDivisor)) & 255,
          dir: dirVar, speed: constSpeed !== undefined ? `#${constSpeed}` : speedVar, frac: armFracPair ? armFracPair.read : '#0',
          stage: armStagePair ? armStagePair.read : '#0', even: evenPair ? evenPair.read : '#0'},
      });
      return;
    }
    lines.push(
        ` if !${flagsVar}{${activeBit}} then goto ${doneLabel}`,
        // Was "throttlePair.write = throttlePair.read - 1" followed by a
        // separately bB-compiled "if throttlePair.read then goto doneLabel" -
        // that second line re-loaded the very same byte from RAM purely to
        // re-derive the zero flag the subtraction just above already left
        // set (STA doesn't touch flags, nothing else runs in between). Raw
        // asm instead, branching straight off that flag - read/write pool
        // addresses differ physically (see reserveDevVarRW's  comment),
        // so this still can't be a single in-place "dec", just the same
        // lda/sec/sbc/sta bB itself already compiles to, with the reload
        // removed. doneLabel is a bB-generated label defined OUTSIDE this
        // asm block, so the jump to it needs the same dot-prefixed local
        // name DASM itself expects (see generators/bbasic/music.js's
        // extensive comment on this) - throttleContinueLabel is purely
        // local to this block, so it doesn't need one.
        ...(throttled ? fireThrottleTick(Blockly, name, throttlePair, throttleContinueLabel, doneLabel) : []),
        // Speed 0 means stand still: nothing below (the half-speed minimum of
        // 1, or the pixel-step counter) may run for it.
        ...(constSpeed === undefined ? [` if ${speedVar} = 0 then goto ${doneLabel}`] :
          constSpeed === 0 ? [` goto ${doneLabel}`] : []),
        // Same speed at every angle: a straight shot (up, down, left, right) goes about 1.41 times as fast, as a diagonal does, by taking extra
        // pixels now and then (7/16 of the speed a frame, kept in sixteenths: the low half of the object's byte; the high half holds the pixels added to
        // the speed for this frame, which are taken off again after the movement).
        ...(evenPair ? [` if (${dirVar} & ${is16 ? 3 : 1}) <> 0 then goto _missilefire_${name}_evengo`,
          ` temp1 = ${speedVar} * 7`, ` temp2 = ${evenPair.read} & 15`, ' temp1 = temp1 + temp2', ' temp2 = temp1 / 16', ' temp1 = temp1 & 15',
          ' temp3 = temp2 * 16', ` ${evenPair.write} = temp1 | temp3`, ` ${speedVar} = ${speedVar} + temp2`, `_missilefire_${name}_evengo`] : []),
        ...(isAny ? anyLines : [
          ...(stretch ? stretchLines : is16 ? leanLines : []),
          ...(pfChecked ?
            buildPlayfieldCheckedMovement({
              Blockly, name, is16, dirVar, speedVar,
              // temp3 survives the playfield reads (only temp1/temp2 are overwritten),
              // so the sub-step counter needs no variable.
              stepsVar: 'temp3',
              stretch,
            }) :
            dispatch)]),
        ...(evenPair ? [` temp1 = ${evenPair.read} / 16`, ` ${speedVar} = ${speedVar} - temp1`, ` ${evenPair.write} = ${evenPair.read} & 15`] : []),
        // Off-screen (standard NTSC playfield bounds) stops the movement -
        // clears the active bit so this missile's  dispatch above is
        // skipped every frame from here on - WITHOUT touching its
        // Height (confirmed with the user: it should stop, not change
        // size/visibility by itself - that stays entirely up to whatever
        // "Missile: set Height" blocks the user has elsewhere). x/y are
        // unsigned bytes (see math.js's "Player coordinates ... are
        // unsigned bytes" comment) - stepping past 0 wraps around to a large
        // positive value rather than going negative, so there's no separate
        // "< 0" case to check: an out-of-range value from EITHER direction
        // always lands as "> 159"/"> 191" here.
        // (Off screen it stops and is hidden at the top left corner: x of 160 or more would be drawn again on the other side.)
        ...(edgeLines.length ? [...edgeLines, edgeDoneLabel] : []),
        `${doneLabel}`,
    );
  });
  // The coprocessor's objects: for each call, the bits of the ones that move this frame (active, and not held back by the throttle) in temp4, the call (none when
  // none moves), then the bits of the ones that moved (a speed other than 0) in temp4, and for those the off screen check. A call for one object
  // has the tests of that object go past the call themselves, and its bit as a number.
  for (let first = 0; first < armObjects.length; first += FIRE_BATCH_SIZE) {
    const batch = armObjects.slice(first, first + FIRE_BATCH_SIZE);
    const goLabel = `_missilefire_batch${first}_go`;
    const skipLabel = `_missilefire_batch${first}_skip`;
    if (batch.length === 1) {
      const [o] = batch;
      lines.push(...o.pre, ' asm', ...buildFireBatchCall({objects: [o.object], first, go: '#1', moved: 'temp4'}).map((line) => `       ${line}`), 'end',
          ...(o.edgeLines.length ? [' if !temp4{0} then goto ' + o.edgeDoneLabel, ...o.edgeLines, o.edgeDoneLabel] : []), o.doneLabel);
      continue;
    }
    lines.push(' temp4 = 0');
    batch.forEach((o, k) => lines.push(...o.pre, ' asm', '       lda temp4', `       ora #${1 << k}`, '       sta temp4', 'end', o.doneLabel));
    lines.push(' asm', '       lda temp4', `       bne ${goLabel}`, `       jmp .${skipLabel}`, goLabel,
        ...buildFireBatchCall({objects: batch.map((o) => o.object), first, go: 'temp4', moved: 'temp4'}).map((line) => `       ${line}`), 'end');
    batch.forEach((o, k) => {
      if (o.edgeLines.length) lines.push(` if !temp4{${k}} then goto ${o.edgeDoneLabel}`, ...o.edgeLines, o.edgeDoneLabel);
    });
    lines.push(skipLabel);
  }
  return [...(Blockly.BBasic.fireTablesUsed || Blockly.BBasic.fireSineUsed ? fireTables(Blockly) : []), ...lines].join('\n') + '\n';
};

// Spliced into commongamelogic right alongside generateMissileFireChecks
// (same region, same reasoning: nothing else there touches this sprite's
// position) - one check per sprite name that actually has a Seek block used
// anywhere in the project. Per axis: step toward the target by up to speed
// pixels, landing exactly on it rather than overshooting. The remaining
// distance is always computed via subtraction in whichever direction the
// branch just taken already guarantees is safe (the larger value minus the
// smaller), THEN clamped to speed - never the other way around - so this
// stays correct however large speed or the remaining distance is, with no
// unsigned-byte-underflow risk (the exact class of bug the playfield-
// collision work ran into repeatedly - worth being deliberate about here
// even though this arithmetic is much simpler). temp1 is safe scratch here:
// only clobbered by drawscreen, which can't run mid-statement (see
// score.js's  comment on the same convention), and nothing in this block
// calls pfread() to worry about clobbering it early.
// Every sprite Seek and Inertia can move: the two players, the missiles and the ball, and, on DPC+, the extra
// players the project uses.
const moveableSpriteNames = (Blockly) => ['player0', 'player1',
  ...(Blockly.BBasic.dpcPlusExtraPlayers || []).map((n) => `player${n}`), 'missile0', 'missile1', 'ball'];

export const generateSeekChecks = (Blockly) => {
  const used = Blockly.BBasic.seekUsedFor;
  if (!used || !used.size) return '';
  const resolveVar = (canonicalName) =>
    Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const flagsVar = resolveVar(seekFlagsVarName());
  const arrivedWatches = Blockly.BBasic.seekArrivedWatches || new Set();
  const lines = [];
  moveableSpriteNames(Blockly).forEach((name) => {
    if (!used.has(name)) return;
    const blockNumber = Blockly.BBasic.blockNumbers.next(`seek_${name}`);
    const doneLabel = `_seek_${name}_${blockNumber}_done`;
    const arrivedLabel = `_seek_${name}_${blockNumber}_arrived`;
    const targetXVar = resolveVar(seekXVarName(name));
    const targetYVar = resolveVar(seekYVarName(name));
    const speedVar = resolveVar(seekSpeedVarName(name));
    const activeBit = seekActiveBit(name);
    const isArrivedWatched = arrivedWatches.has(name);
    const arrivedFlagBit = isArrivedWatched ?
      `${resolveVar(seekArrivedFlagsVarName())}{${seekArrivedBit(name)}}` : null;
    const throttlePair = Blockly.BBasic.superchipRwPairs[seekThrottleVarName(name)];
    const throttleResetPair = Blockly.BBasic.superchipRwPairs[seekThrottleResetVarName(name)];
    const axisBit = (Blockly.BBasic.seekAxisUsedFor || new Set()).has(name) ? `${resolveVar(seekAxisFlagsVarName())}{${seekAxisBit(name)}}` : null;

    const buildAxisSteps = (axis, targetVar) => {
      const axisDoneLabel = `_seek_${name}_${blockNumber}_${axis}done`;
      const rightLabel = `_seek_${name}_${blockNumber}_${axis}right`;
      const coord = `${name}${axis}`;
      return [
        ` if ${coord} = ${targetVar} then goto ${axisDoneLabel}`,
        ` if ${targetVar} > ${coord} then goto ${rightLabel}`,
        ` temp1 = ${coord} - ${targetVar}`,
        ` if temp1 > ${speedVar} then temp1 = ${speedVar}`,
        ` ${coord} = ${coord} - temp1`,
        ` goto ${axisDoneLabel}`,
        `${rightLabel}`,
        ` temp1 = ${targetVar} - ${coord}`,
        ` if temp1 > ${speedVar} then temp1 = ${speedVar}`,
        ` ${coord} = ${coord} + temp1`,
        `${axisDoneLabel}`,
      ];
    };

    lines.push(
        ` if !${flagsVar}{${activeBit}} then goto ${doneLabel}`,
        ` ${throttlePair.write} = ${throttlePair.read} - 1`,
        ` if ${throttlePair.read} then goto ${doneLabel}`,
        ` ${throttlePair.write} = ${throttleResetPair.read}`,
        ...buildAxisSteps('x', targetXVar),
        // "One axis at a time": the y moves only once x is on the target column, so the two never move in the same frame.
        ...(axisBit ? [` if ${axisBit} && ${name}x <> ${targetXVar} then goto _seek_${name}_${blockNumber}_ystay`] : []),
        ...buildAxisSteps('y', targetYVar),
        ...(axisBit ? [`_seek_${name}_${blockNumber}_ystay`] : []),
        ` if ${name}x = ${targetXVar} && ${name}y = ${targetYVar} then goto ${arrivedLabel}`,
        ` goto ${doneLabel}`,
        `${arrivedLabel}`,
        ` ${flagsVar}{${activeBit}} = 0`,
        ...(isArrivedWatched ? [` ${arrivedFlagBit} = 1`] : []),
        `${doneLabel}`,
    );
  });
  return lines.join('\n') + '\n';
};

// Clamps velocityVar (a two's-complement signed byte) to +/-maxSpeedVar
// (an ordinary unsigned magnitude, realistically well under 128) - bB's
// "if" comparisons are unsigned-only (see inertiaVelocityXVarName's
// comment), so this branches on the sign bit first (BPL/BMI, a single cheap
// check) and does a plain UNSIGNED compare within whichever half of the
// byte range applies from there - valid specifically because both operands
// stay within 0-127 (positive branch) or 128-255 (negative branch) after
// that split, where unsigned and signed comparison agree. negMaxVar is
// computed fresh each call (0 - maxSpeedVar) rather than kept as its
// dev var - two extra instructions, cheaper than a whole extra byte of
// state kept in sync with every "set max speed" write.
const buildSignedClampAsm = (velocityVar, maxSpeedVar, uid) => {
  const posLabel = `_inertiaclamp${uid}_pos`;
  const doneLabel = `_inertiaclamp${uid}_done`;
  return [
    '       lda ' + velocityVar,
    '       bpl ' + posLabel,
    '       lda #0',
    '       sec',
    '       sbc ' + maxSpeedVar,
    '       sta temp7',
    '       lda ' + velocityVar,
    '       cmp temp7',
    '       bcs ' + doneLabel,
    '       lda temp7',
    '       jmp ' + doneLabel,
    posLabel,
    '       cmp ' + maxSpeedVar,
    '       bcc ' + doneLabel,
    '       lda ' + maxSpeedVar,
    doneLabel,
    '       sta ' + velocityVar,
  ];
};

// Steps velocityVar one decelRateVar closer to 0, clamping AT (not past)
// zero - the classic "friction overshoot" bug this guards against directly:
// subtracting decelRateVar from a small positive velocity (or adding it to
// a small negative one) can otherwise cross zero and start moving the
// OPPOSITE direction, which real friction never does. Same sign-bit-first
// split as buildSignedClampAsm above; the positive branch's "cmp
// decelRateVar / bcc" is a plain unsigned compare, valid for the same
// reason (both operands 0-127 here).
const buildDecelerateAsm = (velocityVar, decelRateVar, uid) => {
  const negLabel = `_inertiadecel${uid}_neg`;
  const zeroLabel = `_inertiadecel${uid}_zero`;
  const doneLabel = `_inertiadecel${uid}_done`;
  return [
    '       lda ' + velocityVar,
    '       bmi ' + negLabel,
    '       cmp ' + decelRateVar,
    '       bcc ' + zeroLabel,
    '       sec',
    '       sbc ' + decelRateVar,
    '       jmp ' + doneLabel,
    negLabel,
    '       clc',
    '       adc ' + decelRateVar,
    '       bmi ' + doneLabel,
    zeroLabel,
    '       lda #0',
    doneLabel,
    '       sta ' + velocityVar,
  ];
};

// "Fine" mode's fixed-point helpers (see inertiaFineUsedFor's pre-scan in
// bbasic.js, and inertiaVelocityFracXVarName's comment in this file) - a
// [intVar:fracVar] pair, intVar the signed high byte, fracVar the unsigned
// (0-255) low byte, is a standard 16-bit two's complement number
// representing intVar + fracVar/256 for every value including negative ones
// (confirmed by hand: -1.25 in this scheme is intVar=$FE (-2), fracVar=$C0
// (192) = -2 + 192/256 = -1.25) - so plain ADC/SBC chains below work
// correctly for both signs with no branching needed, unlike
// buildSignedClampAsm/buildDecelerateAsm above (which both need a sign-bit
// branch because THEIR single-byte values can't carry/borrow into anything
// wider). Matches the real technique this era's hardware used for sub-pixel
// movement (confirmed directly against the Asteroids arcade disassembly at
// computerarcheology.com/Arcade/Asteroids/Code.html: velocity added into a
// low position byte, carry propagated via ADC into the high byte).

// [intVar:fracVar] += [0:amountVar] - amountVar is a plain 0-255 magnitude
// (Fine mode's "rate" - always sub-1, no whole-pixel part), so only the low
// byte needs an explicit add; the high byte just needs the carry folded in.
const build16BitAddAsm = (intVar, fracVar, amountVar) => [
  '       lda ' + fracVar,
  '       clc',
  '       adc ' + amountVar,
  '       sta ' + fracVar,
  '       lda ' + intVar,
  '       adc #0',
  '       sta ' + intVar,
];

// Mirror of build16BitAddAsm above for the opposite direction.
const build16BitSubAsm = (intVar, fracVar, amountVar) => [
  '       lda ' + fracVar,
  '       sec',
  '       sbc ' + amountVar,
  '       sta ' + fracVar,
  '       lda ' + intVar,
  '       sbc #0',
  '       sta ' + intVar,
];

// Standard 16-bit two's complement negation (invert every bit, add 1, with
// the +1's carry propagating from the low byte into the high byte) - used
// by object_bounce's Fine-mode reflection below. Only valid for a plain,
// single-symbol var (same physical address for read and write) - NOT safe
// to call directly against an RW-pool {read, write} pair's symbols,
// since a carry chain needs to read-then-write the SAME address each step;
// object_bounce's Fine-mode branch below always copies an RW-pool
// snapshot into an ordinary var first, then negates the ordinary var in
// place, rather than ever negating an RW-pool pair directly.
const build16BitNegateAsm = (intVar, fracVar) => [
  '       lda ' + fracVar,
  '       eor #$FF',
  '       clc',
  '       adc #1',
  '       sta ' + fracVar,
  '       lda ' + intVar,
  '       eor #$FF',
  '       adc #0',
  '       sta ' + intVar,
];

// 16-bit widened version of buildDecelerateAsm above, same "clamp AT zero,
// never overshoot past it" guarantee, just done across the fixed-point
// pair instead of a single byte. amountVar is applied unconditionally
// first (compute-then-correct, rather than comparing magnitudes up front -
// simpler to get right across two bytes), then checked for having crossed
// zero: the positive branch only overshoots if the OLD value was already
// below 1.0 (intVar was 0) and amountVar pushed it negative; the negative
// branch only overshoots if the old value was already above -1.0 (intVar
// was -1) and amountVar pushed it to positive OR to exactly zero with a
// nonzero fracVar remainder (landing at a small positive value is just as
// much a direction reversal as landing at a large one, so it's clamped
// too - the same "friction never overshoots" guarantee buildDecelerateAsm
// itself makes, just checked across two bytes instead of one).
const buildFineDecelerateAsm = (intVar, fracVar, amountVar, uid) => {
  const negLabel = `_inertiafinedecel${uid}_neg`;
  const clampLabel = `_inertiafinedecel${uid}_clamp`;
  const doneLabel = `_inertiafinedecel${uid}_done`;
  return [
    '       lda ' + intVar,
    '       bmi ' + negLabel,
    '       lda ' + fracVar,
    '       sec',
    '       sbc ' + amountVar,
    '       sta ' + fracVar,
    '       lda ' + intVar,
    '       sbc #0',
    '       sta ' + intVar,
    '       bpl ' + doneLabel,
    '       jmp ' + clampLabel,
    negLabel,
    '       lda ' + fracVar,
    '       clc',
    '       adc ' + amountVar,
    '       sta ' + fracVar,
    '       lda ' + intVar,
    '       adc #0',
    '       sta ' + intVar,
    '       bmi ' + doneLabel,
    '       bne ' + clampLabel,
    '       lda ' + fracVar,
    '       beq ' + doneLabel,
    clampLabel,
    '       lda #0',
    '       sta ' + intVar,
    '       sta ' + fracVar,
    doneLabel,
  ];
};

// Fine mode's position integration - replaces the plain bB
// "${name}x = ${name}x + velocityXVar" line for a Fine-using sprite:
// accumulates velocity's fractional byte into a dedicated position
// sub-pixel accumulator (posFracVar), then adds velocity's signed whole-
// pixel byte PLUS whatever carried out of that accumulation into the real
// on-screen position - the exact Asteroids technique cited above, just
// with the "velocity" role played by intVar/fracVar instead of a plain
// per-frame delta.
const buildFinePositionStepAsm = (posVar, intVar, fracVar, posFracVar) => [
  '       lda ' + posFracVar,
  '       clc',
  '       adc ' + fracVar,
  '       sta ' + posFracVar,
  '       lda ' + posVar,
  '       adc ' + intVar,
  '       sta ' + posVar,
];

export const reserveGravityDevVars = (Blockly, reserveDevVar, reserveDevVarRW, usedFor, landFor) => {
  if (!usedFor || !usedFor.size) return;
  reserveDevVar(objectGravityFlagsVarName(), undefined, 'shared active-bit byte for objects with gravity');
  reserveDevVar(flagPoolVar(OBJECT_GRAVITY_RAN_FAMILY), undefined, 'a Start gravity block ran for the object in this frame (a bit for each object)');
  reserveDevVar(flagPoolVar(OBJECT_GRAVITY_RAN_LAST_FAMILY), undefined, 'a Start gravity block ran for the object in the last frame (a bit for each object)');
  if (Blockly.BBasic.objectGravityBackOut && Blockly.BBasic.objectGravityBackOut.size) {
    reserveDevVar(flagPoolVar(OBJECT_GRAVITY_BACKOUT_FAMILY), undefined, 'a Stop gravity block stopped the object in the playfield: taken back out (a bit for each object)');
  }
  usedFor.forEach((name) => {
    reserveDevVarRW(objectGravitySpeedVarName(name), 'fall speed of this object with gravity (signed, whole pixels a frame)');
    reserveDevVarRW(objectGravityFineVarName(name), 'gravity of this object: the eighths of a pixel of its fall speed (bits 0-2) and of its position (bits 3-5)');
    OBJECT_GRAVITY_FIELDS.forEach((field) => {
      if (objectGravityConstant(Blockly, name, field) === undefined) reserveDevVarRW(objectGravityFieldVarName(name, field), `gravity of this object: ${field}`);
    });
    // A direction other than down: the leftover 32nds of each axis.
    if (objectGravityConstant(Blockly, name, 'angle') !== 128) {
      ['X', 'Y'].forEach((axis) => reserveDevVarRW(objectGravityFracVarName(name, axis), `gravity of this object: the leftover 32nds of ${axis.toLowerCase()}`));
    }
  });
};

// What an instruction of the assembly reads of a number of the gravity of an object: the constant, or the byte that holds it.
const gravityOperand = (Blockly, name, field) => {
  const constant = objectGravityConstant(Blockly, name, field);
  return constant !== undefined ? `#${constant}` : Blockly.BBasic.superchipRwPairs[objectGravityFieldVarName(name, field)].read;
};

// A bounce turns the fall speed of an object with Gravity round and keeps keep quarters of its size (worked out on the size, so a slow speed is not
// made faster by the rounding of a negative number). Uses temp1 and temp2. `at` is "@" in code that goes through normalizeIndents.
const buildGravityBounceAsm = (Blockly, name, label, at = '@') => {
  const flags = Blockly.BBasic.nameDB_.getName(objectGravityFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  // A bounce that leaves no speed ends the gravity of the object (it rests: its Bounce block would not turn it again while it is touching the wall, and it would fall
  // through).
  // (A fired object stops all its movement then: its Fire stops too.)
  const hasFire = (Blockly.BBasic.missileFireUsedFor || new Set()).has(name);
  const fireFlags = hasFire ? Blockly.BBasic.nameDB_.getName(missileFireFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE) : null;
  // (And so do Accelerate and Decelerate: the velocity goes to 0 and their action stops.)
  const resolve = (canonicalName) => Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const inertiaStop = [];
  if ((Blockly.BBasic.inertiaUsedFor || new Set()).has(name)) {
    const fine = (Blockly.BBasic.inertiaFineUsedFor || new Set()).has(name);
    inertiaStop.push('       lda #0', '       sta ' + resolve(inertiaVelocityXVarName(name)), '       sta ' + resolve(inertiaVelocityYVarName(name)));
    if (fine) inertiaStop.push('       sta ' + resolve(inertiaVelocityFracXVarName(name)), '       sta ' + resolve(inertiaVelocityFracYVarName(name)));
    [[Blockly.BBasic.inertiaAccelUsedFor, inertiaAccelFlagsVarName, inertiaAccelActiveBit], [Blockly.BBasic.inertiaDecelUsedFor, inertiaDecelFlagsVarName, inertiaDecelActiveBit]]
        .forEach(([used, flagsName, bitOf]) => {
          if (!used || !used.has(name)) return;
          inertiaStop.push('       lda ' + resolve(flagsName()), `       and #${255 ^ (1 << bitOf(name))}`, '       sta ' + resolve(flagsName()));
        });
  }
  const stopAtRest = ['       lda ' + Blockly.BBasic.superchipRwPairs[objectGravitySpeedVarName(name)].read, '       bne ' + label + 'live', '       lda ' + flags,
    `       and #${255 ^ (1 << objectGravityBit(name))}`, '       sta ' + flags,
    ...(hasFire ? ['       lda ' + fireFlags, `       and #${255 ^ (1 << missileFireActiveBit(name))}`, '       sta ' + fireFlags] : []),
    ...inertiaStop, at + label + 'live'];
  const speed = Blockly.BBasic.superchipRwPairs[objectGravitySpeedVarName(name)];
  const keep = objectGravityConstant(Blockly, name, 'keep');
  const keepOperand = gravityOperand(Blockly, name, 'keep');
  const fine = Blockly.BBasic.superchipRwPairs[objectGravityFineVarName(name)];
  const negate = ['       lda ' + speed.read, '       eor #$FF', '       clc', '       adc #1', '       sta ' + speed.write];
  // The object takes back the move of the fall speed it just made (it is in the wall by that much), so that it is out of it when it goes the other way.
  // (The eighths of a pixel of the fall speed are dropped by a bounce: the whole pixels turn round.)
  const stepBack = ['       lda ' + name + 'y', '       sec', '       sbc ' + speed.read, '       sta ' + name + 'y', '       lda ' + fine.read, '       and #$F8', '       sta ' + fine.write];
  if (keep === 4) return [...stepBack, ...negate, ...stopAtRest];
  const dispatch = keep === undefined ? [
    '       sta temp1', '       lda ' + keepOperand, '       cmp #3', '       beq ' + label + 'k3', '       cmp #2', '       beq ' + label + 'k2',
    '       cmp #1', '       beq ' + label + 'k1', '       lda #0', '       jmp ' + label + 'res',
    at + label + 'k1', '       lda temp1', '       jmp ' + label + 'res',
    at + label + 'k2', '       txa', '       jmp ' + label + 'res',
    at + label + 'k3', '       stx temp1', '       txa', '       clc', '       adc temp1',
  ] : (keep === 0 ? ['       lda #0'] : keep === 2 ? ['       txa'] : keep === 3 ? ['       stx temp1', '       clc', '       adc temp1'] : []);
  return [
    ...stepBack,
    ...(keep === undefined ? ['       lda ' + keepOperand, '       cmp #4', '       bcc ' + label + 'scale', ...negate, '       jmp ' + label + 'done', at + label + 'scale'] : []),
    '       lda ' + speed.read, '       sta temp2', '       bpl ' + label + 'mag', '       eor #$FF', '       clc', '       adc #1', at + label + 'mag',
    '       lsr', '       tax', '       lsr',
    ...dispatch,
    at + label + 'res',
    '       ldx temp2', '       bmi ' + label + 'out', '       eor #$FF', '       clc', '       adc #1',
    at + label + 'out', '       sta ' + speed.write,
    at + label + 'done',
    ...stopAtRest,
  ];
};

// Once a frame (spliced into commongamelogic): an object with Gravity on is pulled down: every so many frames its fall speed (pixels a frame, signed) grows by 1,
// until it is the max fall speed (a rising object, after a bounce, slows down first), and the object moves by it.
// "Stop on the playfield" (pulling down only): after the fall, the box of the object is tried at its new place (the software box test, see pf-box-sub.js); in a lit pixel, it is taken
// back up a line at a time (at most 16) until it is clear, the fall speed set to 0 and the gravity turned off, as the Stop block does. A fall speed going up (after a bounce) is left alone.
const gravityLandLines = (Blockly, name) => {
  if (!Blockly.BBasic.objectGravityLand || !Blockly.BBasic.objectGravityLand.has(name) || objectGravityConstant(Blockly, name, 'angle') !== 128) return [];
  const resolveVar = (canonicalName) => Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const flags = resolveVar(objectGravityFlagsVarName());
  const speed = Blockly.BBasic.superchipRwPairs[objectGravitySpeedVarName(name)];
  const fine = Blockly.BBasic.superchipRwPairs[objectGravityFineVarName(name)];
  const [bx, by, hit] = [PF_BOX_X, PF_BOX_Y, PF_BOX_HIT].map(resolveVar);
  const box = ` ${callPfBox(Blockly, name, false, false, Blockly.BBasic.objectGravityLand.get(name))}`;
  const up = `_gravland_${name}_up`;
  const out = `_gravland_${name}_out`;
  const stop = `_gravland_${name}_stop`;
  const done = `_gravland_${name}_done`;
  return [` rem ${name} stops on the playfield:`,
    ` if ${speed.read} > 127 then goto ${done}`,
    ` ${bx} = ${name}x`, ` ${by} = ${name}y`, box,
    ` if ${hit} = 0 then goto ${done}`,
    // (The lines left to go up are counted on the stack: no byte for it.)
    ' asm', '       lda #16', '       pha', 'end',
    up,
    ` if ${name}y = 0 then goto ${out}`,
    ` ${name}y = ${name}y - 1`, ` ${by} = ${name}y`, box,
    ` if ${hit} = 0 then goto ${out}`,
    ' asm', '       pla', '       sec', '       sbc #1', '       pha', `       bne .${up}`, 'end',
    out,
    ' asm', '       pla', 'end',
    stop,
    ` ${speed.write} = 0`, ` ${fine.write} = 0`, ` ${flags}{${objectGravityBit(name)}} = 0`,
    done];
};

const gravityBackOutRef = (Blockly, name) => gravityRanRef(Blockly, OBJECT_GRAVITY_BACKOUT_FAMILY, name);

// An object a Stop gravity block stopped in the playfield (its bit, see OBJECT_GRAVITY_BACKOUT_FAMILY) is taken back up a line at a time (at most 16) until its box
// (the software box test, the sprite's drawn columns for a player) is clear of lit pixels, as "stop on the playfield" does.
const backOutLines = (Blockly, name) => {
  if (!Blockly.BBasic.objectGravityBackOut || !Blockly.BBasic.objectGravityBackOut.has(name)) return [];
  const resolveVar = (canonicalName) => Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const [bx, by, hit] = [PF_BOX_X, PF_BOX_Y, PF_BOX_HIT].map(resolveVar);
  const box = ` ${callPfBox(Blockly, name, false, false, true)}`;
  const up = `_gravout_${name}_up`;
  const out = `_gravout_${name}_out`;
  const done = `_gravout_${name}_done`;
  const bit = gravityBackOutRef(Blockly, name);
  return [` rem ${name} stopped in the playfield is taken back out:`,
    ` if !${bit} then goto ${done}`, ` ${bit} = 0`,
    ` ${bx} = ${name}x`, ` ${by} = ${name}y`, box,
    ` if ${hit} = 0 then goto ${done}`,
    ' asm', '       lda #16', '       pha', 'end',
    up,
    ` if ${name}y = 0 then goto ${out}`,
    ` ${name}y = ${name}y - 1`, ` ${by} = ${name}y`, box,
    ` if ${hit} = 0 then goto ${out}`,
    ' asm', '       pla', '       sec', '       sbc #1', '       pha', `       bne .${up}`, 'end',
    out,
    ' asm', '       pla', 'end',
    done];
};

// A Wait block runs the frame's work again and again: a Start gravity block that ran just before it must not look as if it had stopped running (and start the gravity
// again after the wait), so each frame of the wait keeps the "ran" bit of an object that ran in the last frame.
export const generateGravityWaitKeep = (Blockly) => [...(Blockly.BBasic.objectGravityUsedFor || [])].map((name) =>
  `if ${gravityRanRef(Blockly, OBJECT_GRAVITY_RAN_LAST_FAMILY, name)} then ${gravityRanRef(Blockly, OBJECT_GRAVITY_RAN_FAMILY, name)} = 1`).join(String.fromCharCode(10));

export const generateGravityChecks = (Blockly) => {
  const used = Blockly.BBasic.objectGravityUsedFor;
  if (!used || !used.size) return '';
  const flags = Blockly.BBasic.nameDB_.getName(objectGravityFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  // (The quarter turn table of a direction other than down: the Accelerate code writes it when that has an any direction too.)
  const anyAngle = [...used].some((name) => objectGravityConstant(Blockly, name, 'angle') !== 128);
  const lines = anyAngle && !(Blockly.BBasic.inertiaAccelAnyUsedFor || new Set()).size ? [...inertiaSineTable()] : [];
  // (What the Start blocks ran for in this frame becomes what they ran for in the last one.)
  used.forEach((name) => {
    const ran = gravityRanRef(Blockly, OBJECT_GRAVITY_RAN_FAMILY, name);
    const last = gravityRanRef(Blockly, OBJECT_GRAVITY_RAN_LAST_FAMILY, name);
    lines.push(` ${last} = 0`, ` if ${ran} then ${last} = 1`, ` ${ran} = 0`);
  });
  used.forEach((name) => {
    const speed = Blockly.BBasic.superchipRwPairs[objectGravitySpeedVarName(name)];
    const fine = Blockly.BBasic.superchipRwPairs[objectGravityFineVarName(name)];
    const skip = `_gravity_${name}_skip`;
    const move = `_gravity_${name}_move`;
    lines.push(
        ` if !${flags}{${objectGravityBit(name)}} then goto ${skip}`,
        ' asm',
        // The fall speed grows every frame by the eighths of a pixel of the pull (1 to 16; the speed is whole pixels and the eighths left over, bits 0 to 2 of the fine byte),
        // up to the max fall speed (a speed that is going up, after a bounce, slows first); the object then moves by the whole pixels, and one more when the eighths it has not
        // moved yet (bits 3 to 5) add up to 8.
        `       lda ${fine.read}`, '       and #7', '       clc', `       adc ${gravityOperand(Blockly, name, 'pull')}`, '       sta temp1',
        `       lda ${speed.read}`, `       bmi _gravity_${name}_inc`, `       cmp ${gravityOperand(Blockly, name, 'max')}`, `       bcs _gravity_${name}_top`,
        `_gravity_${name}_inc`,
        '       lda temp1', '       lsr', '       lsr', '       lsr', '       clc', `       adc ${speed.read}`, `       sta ${speed.write}`,
        '       lda temp1', '       and #7', '       sta temp1',
        `       lda ${speed.read}`, `       bmi ${move}`, `       cmp ${gravityOperand(Blockly, name, 'max')}`, `       bcc ${move}`,
        `_gravity_${name}_top`,
        `       lda ${gravityOperand(Blockly, name, 'max')}`, `       sta ${speed.write}`, '       lda #0', '       sta temp1',
        move,
        `       lda ${fine.read}`, '       lsr', '       lsr', '       lsr', '       and #7', '       clc', '       adc temp1', '       ldx #0', '       cmp #8', `       bcc _gravity_${name}_nc`, '       sbc #8', '       ldx #1',
        `_gravity_${name}_nc`,
        '       asl', '       asl', '       asl', '       ora temp1', `       sta ${fine.write}`,
        ...(objectGravityConstant(Blockly, name, 'angle') === 128 ? ['       txa', '       clc', `       adc ${speed.read}`, '       clc', `       adc ${name}y`, `       sta ${name}y`] : [
          // A direction other than down: the speed (held to 7 here) times the sine and the cosine of the heading, as the Fire block's any direction does; a negative speed
          // (after a bounce) is the same speed the other way round (the heading turned half a turn).
          `       lda ${speed.read}`, `       bmi _gravity_${name}_neg`, '       sta temp5', `       lda ${gravityOperand(Blockly, name, 'angle')}`, '       sta temp4', `       jmp _gravity_${name}_go`,
          `_gravity_${name}_neg`, '       eor #$FF', '       clc', '       adc #1', '       sta temp5', `       lda ${gravityOperand(Blockly, name, 'angle')}`, '       clc', '       adc #128', '       sta temp4',
          `_gravity_${name}_go`, '       lda temp5', '       cmp #8', `       bcc _gravity_${name}_ok`, '       lda #7', '       sta temp5', `_gravity_${name}_ok`,
          ...anyAxisAsm({name: `${name}g`, coord: name, axis: 'x', dirVar: 'temp4', speedOperand: 'temp5', fracPair: Blockly.BBasic.superchipRwPairs[objectGravityFracVarName(name, 'X')], stretch: false, mode: 'apply', table: INERTIA_SINE_TABLE}),
          ...anyAxisAsm({name: `${name}g`, coord: name, axis: 'y', dirVar: 'temp4', speedOperand: 'temp5', fracPair: Blockly.BBasic.superchipRwPairs[objectGravityFracVarName(name, 'Y')], stretch: false, mode: 'apply', table: INERTIA_SINE_TABLE}),
        ]),
        'end',
        ...gravityLandLines(Blockly, name),
        skip,
        ...backOutLines(Blockly, name));
  });
  return lines.join(String.fromCharCode(10)) + String.fromCharCode(10);
};

// Spliced into commongamelogic right alongside generateSeekChecks/
// generateMissileFireChecks (same region, same "nothing else touches this
// sprite's position there" reasoning) - one block per sprite name that
// actually has Accelerate and/or Decelerate used anywhere in the project.
// Accelerate's  direction dispatch (which axis/sign accelRateVar adds
// to) is plain bB if/goto, the exact same 12-line 8-way shape
// generateMissileFireChecks'  dispatch already uses (just adding into
// velocityX/Y instead of stepping name x/y directly) - only the max-speed
// clamp and the decelerate-toward-zero step need hand asm (see
// buildSignedClampAsm/buildDecelerateAsm's  comments on why). Position
// integration itself is a single plain bB add per axis, unconditional,
// after both accel/decel have had their turn - works correctly on the
// two's-complement byte with no special handling at all.
// The tables of Accelerate's direction: for each of the 16 directions what the x and the y do, as bits (see axisCode in generateInertiaChecks).
const INERTIA_TABLE_X = '_inertia_table_x';
const INERTIA_TABLE_Y = '_inertia_table_y';
const inertiaActionTables = () => {
  const entry = (step, other) => (step ? 1 | (step < 0 ? 2 : 0) | (isHalfStep(step, other) ? 4 : 0) : 0);
  return [
    ' asm',
    '       jmp _inertia_tables_end',
    // (The y table is the x one turned a quarter, the same as the fire tables: y(i) = x(i - 4), so it starts 4 bytes before the x table.)
    INERTIA_TABLE_Y,
    '       .byte ' + [12, 13, 14, 15].map((i) => entry(DIRECTION16_STEPS[i][0], DIRECTION16_STEPS[i][1])).join(','),
    INERTIA_TABLE_X,
    '       .byte ' + DIRECTION16_STEPS.map(([x, y]) => entry(x, y)).join(','),
    '_inertia_tables_end',
    'end',
  ];
};

// Accelerate in any direction: the velocity of each axis goes up by the rate times the sine of the heading (x) or of the heading less a quarter turn (y, up is minus) in 32nds
// (the quarter turn table of the Fire block, SINE_QUARTER, a copy here), kept in the fine velocity (whole pixels and 256ths), and is held to the speed limit times
// that sine (rounded). One axis, in assembly (temp1 to temp7 work bytes): the table is read at the heading within its quarter (backwards in the odd quarters), the result is
// negative in the second half of the turn, and a multiplication of a byte by the sine (6 bits) shifts and adds into temp5 and temp6, the 32nds being the 5 bits it drops.
const INERTIA_SINE_TABLE = '_inertia_tab_sinq';
const inertiaSineTable = () => [' asm', '       jmp _inertia_sine_end', INERTIA_SINE_TABLE, `       .byte ${SINE_QUARTER.join(',')}`, '_inertia_sine_end', 'end'];
const inertiaAnyAxisAsm = ({uid, axis, dirVar, rateVar, maxVar, velVar, fracVar}) => {
  const l = (part) => `_inertiaany${uid}${axis}${part}`;
  const mul = (operand, round, tag) => [
    '       lda #0', '       sta temp5', '       sta temp6', '       lda temp4', '       sta temp3', '       ldx #6',
    l(`${tag}m`), '       asl temp6', '       rol temp5', '       asl temp3', `       bcc ${l(`${tag}n`)}`,
    '       lda temp6', '       clc', `       adc ${operand}`, '       sta temp6', `       bcc ${l(`${tag}n`)}`, '       inc temp5',
    l(`${tag}n`), '       dex', `       bne ${l(`${tag}m`)}`,
    ...(round ? ['       lda temp6', '       clc', '       adc #16', '       sta temp6', `       bcc ${l(`${tag}r`)}`, '       inc temp5', l(`${tag}r`)] : []),
    '       lda temp6', '       lsr', '       lsr', '       lsr', '       lsr', '       lsr', '       sta temp6', '       lda temp5', '       asl', '       asl', '       asl', '       ora temp6',
  ];
  return [
    `       lda ${dirVar}`, ...(axis === 'y' ? ['       sec', '       sbc #64'] : []), '       sta temp7', '       and #$40', `       beq ${l('e')}`, '       lda temp7', '       and #$3F',
    '       eor #$3F', '       tay', '       iny', `       jmp ${l('t')}`, l('e'), '       lda temp7', '       and #$3F', '       tay', l('t'),
    `       lda ${INERTIA_SINE_TABLE},y`, '       asl', '       asl', '       sta temp4',
    ...mul(rateVar, false, 'a'), '       sta temp1',
    ...mul(maxVar, true, 'b'), '       sta temp2',
    '       bit temp7', `       bmi ${l('sub')}`,
    ...build16BitAddAsm(velVar, fracVar, 'temp1'), `       jmp ${l('cl')}`,
    l('sub'), ...build16BitSubAsm(velVar, fracVar, 'temp1'),
    l('cl'), ...buildSignedClampAsm(velVar, 'temp2', `${uid}${axis}`),
  ];
};

export const generateInertiaChecks = (Blockly) => {
  const usedFor = Blockly.BBasic.inertiaUsedFor;
  if (!usedFor || !usedFor.size) return '';
  const accelUsedFor = Blockly.BBasic.inertiaAccelUsedFor || new Set();
  const accel16UsedFor = Blockly.BBasic.inertiaAccel16UsedFor || new Set();
  const decelUsedFor = Blockly.BBasic.inertiaDecelUsedFor || new Set();
  const fineUsedFor = Blockly.BBasic.inertiaFineUsedFor || new Set();
  const resolveVar = (canonicalName) =>
    Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
  const accelFlagsVar = accelUsedFor.size ? resolveVar(inertiaAccelFlagsVarName()) : null;
  const decelFlagsVar = decelUsedFor.size ? resolveVar(inertiaDecelFlagsVarName()) : null;
  const accelAnyUsedFor = Blockly.BBasic.inertiaAccelAnyUsedFor || new Set();
  const lines = accelUsedFor.size ? [...inertiaActionTables(), ...(accelAnyUsedFor.size ? inertiaSineTable() : [])] : [];
  moveableSpriteNames(Blockly).forEach((name) => {
    if (!usedFor.has(name)) return;
    const velocityXVar = resolveVar(inertiaVelocityXVarName(name));
    const velocityYVar = resolveVar(inertiaVelocityYVarName(name));
    const accelBit = () => inertiaAccelActiveBit(name);
    const decelBit = () => inertiaDecelActiveBit(name);
    const uid = `${name}${Blockly.BBasic.blockNumbers.next(`inertia_${name}`)}`;
    const isFine = fineUsedFor.has(name);
    const velocityFracXVar = isFine ? resolveVar(inertiaVelocityFracXVarName(name)) : null;
    const velocityFracYVar = isFine ? resolveVar(inertiaVelocityFracYVarName(name)) : null;

    if (accelUsedFor.has(name)) {
      const dirVar = resolveVar(inertiaAccelDirVarName(name));
      const rateVar = resolveVar(inertiaAccelRateVarName(name));
      const maxSpeedVar = resolveVar(inertiaMaxSpeedVarName(name));
      const skipLabel = `_inertiaaccel_${name}_skip`;
      // Fine mode only supports 8-way (see sprite_inertia_accelerate's
      // tooltip in blocks/sprites.js - "can't be combined with 16
      // directions") - 16-way's DIRECTIONS16 checkbox is simply
      // ignored here if Fine is also on, rather than adding a second,
      // fixed-point-aware half-rate concept on top of everything else.
      const is16 = !isFine && accel16UsedFor.has(name);
      const halfRateVar = is16 ? resolveVar(inertiaAccelHalfRateVarName(name)) : null;
      // Same 8-way/16-way dispatch generateMissileFireChecks'  Fire
      // dispatch uses (see its  comments, including DIRECTION16_STEPS'
      // "no trig, dominant axis full rate / other axis half rate"
      // approximation, and missileFireHalfSpeedVarName's  comment on why
      // the half-rate step needs a clamped-to-minimum-1 var instead of
      // inlining "(rateVar/2)") - just adding into velocityX/Y here instead
      // of stepping name x/y directly. Fine mode wraps each conditional
      // add/subtract in its goto/label pair so the fixed-point asm
      // (build16BitAddAsm/build16BitSubAsm) can run as the "then" action -
      // a plain bB "if X then Y" only allows one statement for Y, and an
      // asm block isn't one, unlike the non-Fine path's plain add/subtract
      // line.
      // Bare labels (no "@" prefix) - this function's output is
      // spliced directly into commongamelogic's body (see this file's
      // generateInertiaChecks call site in bbasic.js), never passed through
      // Blockly.BBasic.normalizeIndents() the way a normal per-block
      // generator's output automatically is - the SAME reason skipLabel
      // below (in the existing, non-Fine code) has always been a bare
      // label rather than "@"-prefixed. An earlier version of this used
      // "@"-prefixed labels here (copying the convention from block
      // generators that DO go through normalizeIndents, like
      // background_scroll) and it reached preprocess.wasm as a literal,
      // unrecognized "@" character - confirmed directly against a real
      // failed build.
      //
      // One shared asm block per axis-direction (add vs subtract), not one
      // per compass direction - the three directions that add to a given
      // axis (e.g. 1/2/3 for X) all run the exact same build16BitAddAsm
      // body, so branching all three "if dirVar = N" checks at the SAME
      // doLabel instead of giving each a separate copy cuts this dispatch's
      // spliced-into-commongamelogic size by roughly 3x per axis. This is
      // the fix for a real reported build failure ("Unknown Mnemonic 'sta
      // TextColor'", only when Fine is on): confirmed via this codebase's
      // existing relocation-system comments (generators/bbasic.js's
      // banksBeforeGapFill/everyDeclaredBank and hooks/rom.js's isOverflow
      // Error) that this exact "Unknown Mnemonic" cascade, after the
      // auto-relocation retry loop exhausts its attempts, is this
      // toolchain's known fingerprint for bank 1 genuinely not fitting -
      // and this dispatch (like generateSeekChecks/generateMissileFire
      // Checks alongside it) is spliced directly into commongamelogic,
      // never wrapped as a relocatable unit, so the auto-relocation system
      // can never move it out of bank 1 no matter how large it gets.
      // The direction picks what each axis does from a table of 16 entries (the DIRECTION16_STEPS ones, see inertiaActionTables), a byte each: bit 0 says the axis
      // moves, bit 1 that it is a subtraction and bit 2 that it uses the half rate. An 8 way direction is the entry of twice its number (the compass points and
      // diagonals are the even ones). About 40 bytes and 40 cycles for an axis, where a line for each direction (12 or 20 of them, each compared in turn) was a few
      // hundred, and the same code for the three kinds of mode.
      const axisCode = (axis, velVar, fracVar) => {
        const lab = (part) => `_inertiatab_${uid}_${axis}${part}`;
        return [
          `       lda ${axis === 'x' ? INERTIA_TABLE_X : INERTIA_TABLE_Y},x`,
          `       beq ${lab('skip')}`,
          '       sta temp7',
          ...(is16 ? [
            '       and #4',
            `       beq ${lab('full')}`,
            `       lda ${halfRateVar}`,
            `       jmp ${lab('have')}`,
            lab('full'),
            `       lda ${rateVar}`,
            lab('have'),
          ] : [`       lda ${rateVar}`]),
          '       sta temp6',
          '       lda temp7',
          '       and #2',
          `       bne ${lab('sub')}`,
          ...(isFine ? build16BitAddAsm(velVar, fracVar, 'temp6') : [
            `       lda ${velVar}`, '       clc', '       adc temp6', `       jmp ${lab('store')}`,
            lab('sub'),
            `       lda ${velVar}`, '       sec', '       sbc temp6',
            lab('store'),
            `       sta ${velVar}`,
          ]),
          ...(isFine ? [`       jmp ${lab('skip')}`, lab('sub'), ...build16BitSubAsm(velVar, fracVar, 'temp6')] : []),
          lab('skip'),
        ];
      };
      const dispatch = [
        ' asm',
        '       lda ' + dirVar,
        `       cmp #${is16 ? 16 : 8}`,
        `       bcs _inertiatab_${uid}_end`,
        ...(is16 ? [] : ['       asl']),
        '       tax',
        ...axisCode('x', velocityXVar, velocityFracXVar),
        ...axisCode('y', velocityYVar, velocityFracYVar),
        `_inertiatab_${uid}_end`,
        'end',
      ];
      if (accelAnyUsedFor.has(name)) {
        lines.push(` if !${accelFlagsVar}{${accelBit()}} then goto ${skipLabel}`, ' asm',
            ...inertiaAnyAxisAsm({uid, axis: 'x', dirVar, rateVar, maxVar: maxSpeedVar, velVar: velocityXVar, fracVar: velocityFracXVar}),
            ...inertiaAnyAxisAsm({uid, axis: 'y', dirVar, rateVar, maxVar: maxSpeedVar, velVar: velocityYVar, fracVar: velocityFracYVar}),
            'end', skipLabel);
      } else {
        lines.push(
            ` if !${accelFlagsVar}{${accelBit()}} then goto ${skipLabel}`,
            ...(is16 ? [
              ` ${halfRateVar} = ${rateVar} / 2`,
              // A rate of 1 has no whole-number half: the slower axis alternates between adding 0
              // and 1 each frame, instead of 1 every frame (which made every halfway direction
              // accelerate like the diagonal beside it).
              ` if ${halfRateVar} = 0 then ${halfRateVar} = framecounter & 1`,
            ] : []),
            ...dispatch,
            ' asm',
            ...buildSignedClampAsm(velocityXVar, maxSpeedVar, `${uid}x`),
            ...buildSignedClampAsm(velocityYVar, maxSpeedVar, `${uid}y`),
            'end',
            skipLabel,
        );
      }
    }

    if (decelUsedFor.has(name)) {
      const rateVar = resolveVar(inertiaDecelRateVarName(name));
      const skipLabel = `_inertiadecel_${name}_skip`;
      // Auto-stop: once decelerate has clamped velocity all the way to
      // exactly 0 on both axes (buildDecelerateAsm/buildFineDecelerateAsm
      // both clamp AT zero, never past it - see their comments), there's
      // nothing left to decelerate, so this clears the active bit itself
      // instead of leaving Decelerate running (and re-checking already-zero
      // velocity) every frame forever until a "Stop" block runs. Reuses
      // skipLabel as the "still moving, leave it on" bail-out target - if
      // ANY of these checks finds a nonzero byte, it jumps straight past the
      // "clear the flag" line below to the same fallthrough point a
      // still-decelerating frame already reaches. Fine mode also has to
      // check both fractional bytes (a whole-pixel byte of 0 with leftover
      // sub-pixel velocity is still moving), not just the whole-pixel ones.
      const autoStopChecks = [velocityXVar, velocityYVar,
        ...(isFine ? [velocityFracXVar, velocityFracYVar] : [])]
          .map((v) => ` if ${v} <> 0 then goto ${skipLabel}`);
      lines.push(
          ` if !${decelFlagsVar}{${decelBit()}} then goto ${skipLabel}`,
          ' asm',
          ...(isFine ? [
            ...buildFineDecelerateAsm(velocityXVar, velocityFracXVar, rateVar, `${uid}x`),
            ...buildFineDecelerateAsm(velocityYVar, velocityFracYVar, rateVar, `${uid}y`),
          ] : [
            ...buildDecelerateAsm(velocityXVar, rateVar, `${uid}x`),
            ...buildDecelerateAsm(velocityYVar, rateVar, `${uid}y`),
          ]),
          'end',
          ...autoStopChecks,
          ` ${decelFlagsVar}{${decelBit()}} = 0`,
          skipLabel,
      );
    }

    if (isFine) {
      const posFracXVar = resolveVar(inertiaPosFracXVarName(name));
      const posFracYVar = resolveVar(inertiaPosFracYVarName(name));
      lines.push(
          ' asm',
          ...buildFinePositionStepAsm(`${name}x`, velocityXVar, velocityFracXVar, posFracXVar),
          ...buildFinePositionStepAsm(`${name}y`, velocityYVar, velocityFracYVar, posFracYVar),
          'end',
      );
    } else {
      lines.push(
          ` ${name}x = ${name}x + ${velocityXVar}`,
          ` ${name}y = ${name}y + ${velocityYVar}`,
      );
    }
  });
  return lines.join('\n') + '\n';
};

// Writes the two spare playerNsize bits sprite_player_set/sprite_player_
// change's "loop" checkbox (see blocks/sprites.js's LOOP_INPUT comment) and
// the one-step sprite_player_set_animation block (by name and by ID)
// all share: bit 4 ("loop disabled" - 0, the power-on/boot default,
// means looping IS on, matching the checkbox's default-checked state with
// no extra init code needed anywhere) and bit 5 ("animation finished" -
// always cleared here, since assigning a new animation index starts a fresh
// playthrough regardless of whether the previous one had finished). Only
// ever called where varName is known to end in "animation" (see each call
// site) - playerNsize's bits 4/5 (unlike 0-3, 6 - see bbasic.js's
// processAnimation comment on the full layout) are otherwise unused, so
// writing them for every OTHER property would be harmless but pointless.
// DPC+ loads a player's graphic and color tables only when something changed, and bit 7 of the player's size
// variable says they are loaded. A change of the animation or color has to clear it, and setting the value it
// already has must not (the same block often runs every frame).
// (fixedAtZero: an animation variable that is always 0, see animationFixedAtZero: setting it to 0 does nothing.)
const assignAndReload = (varName, valueCode, fixedAtZero = false) => {
  if (fixedAtZero && /^\s*0\s*$/.test(valueCode)) return '';
  if ((useConfigurationStorage().value || {}).kernel !== 'dpcplus') return `${varName} = ${valueCode}\n`;
  const sizeVar = varName.replace(/(animation|realcolor)$/, 'size');
  if (/^\s*\d+\s*$/.test(valueCode)) {
    return `if ${varName} <> ${valueCode.trim()} then ${sizeVar}{7} = 0\n${varName} = ${valueCode}\n`;
  }
  return `temp1 = ${valueCode}\nif ${varName} <> temp1 then ${sizeVar}{7} = 0\n${varName} = temp1\n`;
};

const animationLoopBitsCode = (block, varName, clearDone = '', clearNext = '') => {
  const loopField = block.getField('LOOP');
  const loop = loopField ? block.getFieldValue('LOOP') === 'TRUE' : true;
  const sizeVar = varName.replace('animation', 'size');
  // "restart" (only on the one-step set animation blocks) puts the animation's
  // frame counter back to its first frame; without it the new animation picks
  // up from the counter's current position.
  const restart = block.getField('RESTART') && block.getFieldValue('RESTART') === 'TRUE';
  return `${sizeVar}{4} = ${loop ? 0 : 1}\n` +
    `${sizeVar}{5} = 0\n` +
    clearDone +
    (restart ? `${varName.replace('animation', 'frame')} = 0\n` + clearNext : '');
};

// How many frames of the game the frames of an animation before the given frame (1 is the first) last: where the frame counter is when that frame starts.
const animationStartTicks = (index, startFrame) => {
  try {
    const animation = (processPlayerAnimationsStorageDefaults(usePlayerAnimationsStorage()).animations || [])[Number(index)];
    const frames = (animation && animation.frames) || [];
    let ticks = 0;
    for (let i = 0; i < Math.min(Math.round(startFrame), frames.length) - 1; i++) ticks += clampFrameDuration(frames[i].duration);
    return Math.min(ticks, 254);
  } catch (e) {
    return 0;
  }
};

export default (Blockly) => {
  // A write of a player's frame counter (DPC+): the animation code has to run on the next frame to find where it is now.
  // Player 0's or 1's animation variable when every block that sets it gives 0 (usedPlayerAnimations proved it: it holds exactly 0): it never
  // changes from the 0 it starts at, so a block that sets it to 0 writes nothing, and with nothing else using it the build leaves it out
  // (see OMITTABLE_SYSTEM_VARIABLES in generators/bbasic.js), which frees its letter.
  const animationFixedAtZero = (varName) => {
    const player = /^(player[01])animation$/.exec(varName);
    const used = player && Blockly.BBasic.usedPlayerAnimations && Blockly.BBasic.usedPlayerAnimations[player[1]];
    return !!used && used.size === 1 && used.has(0);
  };
  const animNextClear = (player) => (Blockly.BBasic.animNextPlayers && Blockly.BBasic.animNextPlayers.has(player) ?
    `${Blockly.BBasic.nameDB_.getName(animNextVarName(player), Blockly.Names.DEVELOPER_VARIABLE_TYPE)} = 0\n` : '');
  // The loop and finished bits the blocks that set an animation write; a player that has a "When animation has finished" block also forgets
  // that the animation already finished.
  const loopBitsCode = (block, varName) => {
    const player = varName.replace('animation', '');
    const watched = Blockly.BBasic.playerAnimationFinishedWatches;
    return animationLoopBitsCode(block, varName, watched && watched.has(player) ? `${animFinishedDoneRef(Blockly, player)} = 0\n` : '',
        animNextClear(player));
  };
  // Players 2 to 9 (DPC+) keep their animation, frame, color and size in bytes the generator reserves itself, so the name is used as it
  // is: asking the variable names for it handed back a renamed one (player3animation2, player2realcolor2) that nothing declares.
  const spriteVarName = (field) => /^player([2-9]|1[0-6])(animation|frame|realcolor|size)$/.test(field) ? field :
    Blockly.BBasic.nameDB_.getName(field, Blockly.VARIABLE_CATEGORY_NAME);

  const createGeneratorForSprite = (name) => {
    Blockly.BBasic[`sprite_${name}_get`] = function(block) {
      // Variable getter.
      // The width/quantity option reads the low 3 bits of the size variable.
      const widthOf = /^__(player\d+)size_w_$/.exec(block.getFieldValue('VAR') || '');
      if (widthOf) return [`(${widthOf[1]}size & 7)`, Blockly.BBasic.ORDER_ATOMIC];
      // A missile's color under DPC+ is the kernel's COLUM0/COLUM1 register.
      const missileColor = /^missile([01])color$/.exec(block.getFieldValue('VAR') || '');
      if (missileColor) return [`COLUM${missileColor[1]}`, Blockly.BBasic.ORDER_ATOMIC];
      // Visibility: a hidden player is on frame 255, which is the one frame with every bit set. Anding the frame with itself
      // shifted right by each of the 7 places leaves bit 0 set only then, and that is worked out with shifts alone, with no
      // call to the divide routine.
      const visibleOf = /^__(player\d+)visible_$/.exec(block.getFieldValue('VAR') || '');
      if (visibleOf && hasHiddenFlag(Blockly, visibleOf[1])) {
        // (A bit read inside a sum is not understood by batari Basic, so the bit is picked out with a shift and a mask.)
        const flagByte = Blockly.BBasic.nameDB_.getName(flagPoolVar(SPRITE_HIDDEN_FLAGS_FAMILY), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
        const bit = spriteHiddenBit(visibleOf[1]);
        return [`(1 - ((${flagByte}${bit ? ` / ${2 ** bit}` : ''}) & 1))`, Blockly.BBasic.ORDER_ATOMIC];
      }
      if (visibleOf) {
        const frame = `${visibleOf[1]}frame`;
        const shifted = [2, 4, 8, 16, 32, 64, 128].map((by) => `(${frame} / ${by})`).join(' & ');
        return [`(1 - (${frame} & ${shifted} & 1))`, Blockly.BBasic.ORDER_ATOMIC];
      }
      // Horizontal flip is bit 3 of the size variable.
      const flipOf = /^__(player\d+)size_3_$/.exec(block.getFieldValue('VAR') || '');
      if (flipOf) return [`((${flipOf[1]}size & 8) / 8)`, Blockly.BBasic.ORDER_ATOMIC];
      const code = spriteVarName(block.getFieldValue('VAR'));
      return [code, Blockly.BBasic.ORDER_ATOMIC];
    };


    const dpcPlusThinHeight = /^(missile[01]|ball)height$/;

    Blockly.BBasic[`sprite_${name}_set`] = function(block) {
      // Variable setter.
      const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
          Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
      const varName = spriteVarName(block.getFieldValue('VAR'));
      const missileColor = /^missile([01])color$/.exec(varName);
      if (missileColor) {
        return `COLUM${missileColor[1]} = ${argument0}
`;
      }
      if (varName === 'ballwidth') {
        // Ball width packs into CTRLPF's  bits 4-5 - masked in against
        // CTRLPF's CURRENT value (207 = 0b11001111, clearing only bits 4-5)
        // rather than overwriting the whole byte, which used to also
        // hardcode bit 0 (playfield reflect) permanently on and reset bit 2
        // (playfield priority - see sprite_priority_set's `CTRLPF{2} =`
        // bit-safe write just below) back to 0 every time ball width was
        // set - a real bug (reported as "changing sprite priority flips the
        // right half of the playfield," since whichever of the two blocks
        // ran later silently undid the other's  bit).
        //
        // Reads/writes the CTRLPF RAM shadow (see reserveCtrlpfShadowDevVar's
        // comment for why the real hardware register can't be safely
        // read back), flushing it to the real CTRLPF right after. temp1
        // holds the multiply as its  statement rather than inline (not
        // the actual root cause of the playfield-flip bug, but still cheap
        // insurance against batari Basic's  documented history of
        // compound-expression bugs, e.g. RAND_OPTIONS ruling out division
        // combined with multiplication in one expression) - safe here, only
        // clobbered by drawscreen, which can't run mid-statement (see
        // score.js's  comment on the same convention).
        const shadowVar = Blockly.BBasic.nameDB_.getName(ctrlpfShadowVarName(),
            Blockly.Names.DEVELOPER_VARIABLE_TYPE);
        return `temp1 = (${argument0}) * 16\n` +
            `${shadowVar} = (${shadowVar} & 207) + temp1\n` +
            `CTRLPF = ${shadowVar}\n`;
      } else if (varName.endsWith('width')) {
        // Missile width packs into NUSIZ's  bits 4-5 as a 2-bit code
        // (0-3), not the pixel width itself - unlike ballwidth's  CTRLPF
        // branch just above (which exposes that raw 0-3 code directly),
        // this block takes the actual pixel width (1/2/4/8, the only values
        // real hardware supports) and converts it here, since typing the
        // real width a project actually wants is more intuitive than
        // remembering the code that produces it. Captured into temp1 first
        // (argument0 might be an arbitrary expression, not just a bare
        // literal) and compared against each of the 4 valid widths in turn -
        // temp2 starts at 0 (matching width 1, the code's  natural
        // "nothing set" value) and only needs updating for the other three;
        // any other width the project might pass in (not 1/2/4/8) falls
        // back to that same 0/1-pixel code rather than producing an
        // invalid NUSIZ pattern.
        const widthsVar = Blockly.BBasic.nameDB_.getName(missileWidthsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
        const secondMissile = varName.startsWith('missile1');
        // (A width that is a number: its code is worked out here, the bits put in with one statement.)
        if (/^\s*\d+\s*$/.test(argument0)) {
          const bits = ({2: 1, 4: 2, 8: 3}[Number(argument0)] || 0) * (secondMissile ? 64 : 16);
          const keep = `${widthsVar} & ${secondMissile ? '$3F' : '$CF'}`;
          return bits ? `${widthsVar} = (${keep}) | ${bits}\n` : `${widthsVar} = ${keep}\n`;
        }
        return `temp1 = ${argument0}\n` +
            `temp2 = 0\n` +
            `if temp1 = 2 then temp2 = 1\n` +
            `if temp1 = 4 then temp2 = 2\n` +
            `if temp1 = 8 then temp2 = 3\n` +
            `temp2 = temp2 * ${secondMissile ? 64 : 16}\n` +
            `${widthsVar} = (${widthsVar} & ${secondMissile ? '$3F' : '$CF'}) + temp2\n`;
      } else if (/^player\d+height$/.test(varName) && (useConfigurationStorage().value || {}).kernel === 'dpcplus') {
        const limit = Blockly.BBasic.nameDB_.getName(playerHeightLimitVarName(varName.replace('height', '')),
            Blockly.Names.DEVELOPER_VARIABLE_TYPE);
        return `${limit} = ${argument0} + 1
`;
      } else if (varName.endsWith('visibility')) {
        const blockNumber = Blockly.BBasic.blockNumbers.next();
        const baseLabel = `_visibility_${blockNumber}`;

        const frameVarName = varName.replace('visibility', 'frame');
        // The "move away when hidden" checkbox: on DPC+ the hidden sprite is moved below the picture, y 200 (it was moved to x and y 0, the top left
        // corner, still in the picture); on the standard kernel and PXE to y 0 (see hiddenSpriteY). Not x: the kernels place an object on its line by counting x down in 15s, and past 159 that runs over the end of the line,
        // which adds a line to every frame.
        const spriteName = varName.replace('visibility', '');
        const origin = block.getFieldValue('ORIGIN') === 'TRUE';
        const toOrigin = origin ? ` : ${spriteName}y = ${hiddenSpriteY()}` : '';
        const originLines = origin ? `${spriteName}y = ${hiddenSpriteY()}\n` : '';
        // The standard kernel's players: a flag, so a hidden player's animation goes on.
        if (hasHiddenFlag(Blockly, varName.replace('visibility', ''))) {
          const hidden = hiddenFlagRef(Blockly, varName.replace('visibility', ''));
          if (argument0.trim() === 'true') return `${hidden} = 0\n`;
          if (argument0.trim() === 'false') return `${hidden} = 1\n${originLines}`;
          return `if ${argument0} then ${hidden} = 0 else ${hidden} = 1${toOrigin}\n`;
        }
        // A constant Visible/Hidden needs no test at all.
        // (The players 2 and up that the NUSIZ line leaves out while they are hidden get theirs as they are shown: see extraPlayerNusizLines in bbasic.js.)
        const extraNumber = /^player(\d+)$/.test(spriteName) ? Number(spriteName.slice(6)) : -1;
        const nusizOnShow = (Blockly.BBasic.dpcPlusExtraPlayers || []).includes(extraNumber) && (Blockly.BBasic.hideablePlayers || new Set()).has(spriteName) ?
          `${Blockly.BBasic.extraPlayerNusizLine(extraNumber)}\n` : '';
        const showLines = (label) => (nusizOnShow ? `if ${frameVarName} <> 255 then goto ${label}\n${frameVarName} = 0\n${nusizOnShow}@ ${label}\n` :
          `if ${frameVarName} = 255 then ${frameVarName} = 0\n`);
        if (argument0.trim() === 'true') {
          return showLines(`${baseLabel}_shown`);
        }
        if (argument0.trim() === 'false') {
          return `${frameVarName} = 255
${originLines}`;
        }
        return [
          `if ${argument0} then goto ${baseLabel}_visible else ${frameVarName} = 255${toOrigin} : goto ${baseLabel}_end`,
          `@ ${baseLabel}_visible`,
          showLines(`${baseLabel}_shown`).trimEnd(),
          `@ ${baseLabel}_end`,
        ].join('\n') + '\n\n';
      } else if (varName.endsWith('size_3_')) {
        const bitVarName = varName.replace('__', '').replace('_3_', '{3}');
        return `if ${argument0} then ${bitVarName} = 1 else ${bitVarName} = 0\n`;
      } else if (varName.endsWith('animation')) {
        return assignAndReload(varName, argument0, animationFixedAtZero(varName)) + loopBitsCode(block, varName);
      }
      // Players 2 to 9 are colored by a table in ROM per color, so each fixed color a block gives one is noted
      // (see generateAnimations); a color worked out while the game runs can not be shown on them.
      const extraColor = /^(player\d+)realcolor$/.exec(varName);
      if (extraColor) {
        const literal = /^\s*(?:\$([0-9a-fA-F]{1,2})|(\d+))\s*$/.exec(argument0);
        if (literal) {
          const byte = literal[1] ? parseInt(literal[1], 16) : Number(literal[2]);
          const colors = Blockly.BBasic.dpcPlusPlayerColors;
          if (byte >= 0 && byte <= 255 && colors) (colors[extraColor[1]] = colors[extraColor[1]] || new Set()).add(byte);
        }
      }
      if (extraColor && (useConfigurationStorage().value || {}).kernel === 'dpcplus') {
        return assignAndReload(varName, argument0) + colorOverrideLines(Blockly, extraColor[1]);
      }
      // DPC+ counts a player's y in scanlines down to the sprite's top edge, the standard kernel in units of two
      // scanlines down to the sprite's bottom edge (line 2 * y + 4), and the DPC+ picture starts 4 lines higher, so
      // the same spot is 2 * y minus the sprite's height in lines.
      if (/^player\d+y$/.test(varName) && (useConfigurationStorage().value || {}).kernel === 'dpcplus') {
        // A value worked out from the y of a player, a missile or the ball (put a player where another one is, a few lines lower...) is
        // already in lines, the unit the y of those is read in: it is set as it is.
        if (/\b(player\d+|missile[01]|ball)y\b/.test(argument0)) {
          return `${varName} = ${argument0.trim()}\n`;
        }
        // (A y worked out by a "Convert playfield row to sprite" block is meant for the sprite that is set: the height of that sprite, not the tallest's.
        // The Convert block may be inside the value, a row plus a few lines: a sprite put a few lines below a brick was the tallest sprite's height
        // too high, under the top of the screen when that sprite is tall.)
        const valueBlock = block.getInputTargetBlock('VALUE');
        const fromRow = !!valueBlock && valueBlock.getDescendants(false)
            .some((inner) => inner.type === 'background_pixel_to_sprite' && inner.getFieldValue('AXIS') === 'Y');
        const lines = Blockly.BBasic.dpcPlusSpriteLines(/^player\d+/.exec(varName)[0], fromRow);
        const literal = /^\s*(\d+)\s*$/.exec(argument0);
        if (literal) return `${varName} = ${Math.min(255, Math.max(0, 2 * Number(literal[1]) - lines))}\n`;
        return `temp1 = (${argument0}) * 2\n${varName} = temp1 - ${lines}\n`;
      }
      if (dpcPlusThinHeight.test(varName) && (useConfigurationStorage().value || {}).kernel === 'dpcplus') {
        // Under DPC+ a missile or the ball one line tall is drawn on every other y only (and its collisions are missed the
        // same way), so a height of 1 is made 2.
        const literal = /^\s*(\d+)\s*$/.exec(argument0);
        if (literal) return `${varName} = ${Number(literal[1]) === 1 ? 2 : literal[1]}\n`;
        return `${varName} = ${argument0}\nif ${varName} = 1 then ${varName} = 2\n`;
      }
      return varName + ' = ' + argument0 + '\n' + (varName.endsWith('frame') ? animNextClear(varName.replace('frame', '')) : '');
    };

    Blockly.BBasic[`sprite_${name}_change`] = function(block) {
    // Add value do a variable.
      const argument0 = Blockly.BBasic.valueToCode(block, 'DELTA',
          Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
      const varName = spriteVarName(block.getFieldValue('VAR'));
      const isNegativeConstant = /^\s*-\s*\d+\s*$/.test(argument0);
      const operator = isNegativeConstant ? '' : '+';
      const assignment = `${varName} = ${varName} ${operator} ${argument0}\n`;
      if (dpcPlusThinHeight.test(varName) && (useConfigurationStorage().value || {}).kernel === 'dpcplus') {
        return assignment + `if ${varName} = 1 then ${varName} = 2\n`;
      }
      if (varName.endsWith('animation') && (useConfigurationStorage().value || {}).kernel === 'dpcplus') {
        return assignment + `${varName.replace('animation', 'size')}{7} = 0\n` + loopBitsCode(block, varName);
      }
      return varName.endsWith('animation') ? assignment + loopBitsCode(block, varName) :
        assignment + (varName.endsWith('frame') ? animNextClear(varName.replace('frame', '')) : '');
    };
  };

  // Player 0/1 now share these six combined block types (sprite_player_size,
  // etc. - see PLAYER_OPTIONS' comment in blocks/sprites.js), so this is
  // called once, not once per name (unlike createGeneratorForSprite/
  // createGeneratorForFireBall below, still per-name for Missile 0/1/Ball) -
  // each generator resolves which player THIS block instance is set to via
  // resolvePlayerName, reading the PLAYER field at generation time instead
  // of a closed-over name.
  const createGeneratorForPlayer = () => {
    const resolvePlayerName = (block) => playerNameOfValue(block.getFieldValue('PLAYER'));
    // Players 2 to 9 (DPC+) are bytes the generator reserves itself, so their name is used as it is: asking the variable names for
    // it handed back a renamed one (player2animation2) that nothing declares.
    const animationVarOf = (player) => EXTRA_PLAYER_NAME.test(player) ? `${player}animation` :
      Blockly.BBasic.nameDB_.getName(`${player}animation`, Blockly.VARIABLE_CATEGORY_NAME);

    // The dropdown already holds the animation's position in the list, which is
    // what the generated animation dispatch compares against - player-
    // independent (the shared animation pool), so no resolvePlayerName call
    // needed here at all.
    Blockly.BBasic['sprite_player_animation_select'] = function(block) {
      const index = block.getFieldValue('VAR') || '0';
      return [index, Blockly.BBasic.ORDER_ATOMIC];
    };

    // Same assignment sprite_player_set's generic setter emits for VAR =
    // "Animation" (see createGeneratorForSprite's `animation`-suffix
    // branch), just with the player and the animation both baked into this
    // one block instead of a separate "Player set Animation to" block plugged
    // with the sprite_player_animation_select value block above - including
    // the same LOOP checkbox/animationLoopBitsCode handling that branch has.
    Blockly.BBasic['sprite_player_set_animation'] = function(block) {
      if (isIdMode(block)) return setAnimationById(block);
      const varName = animationVarOf(resolvePlayerName(block));
      const index = block.getFieldValue('VAR') || '0';
      // Starting at a frame other than the first: the counter of the animation (the durations of the frames added up) is put where that frame starts.
      const startTicks = block.getFieldValue('RESTART') === 'TRUE' ? animationStartTicks(index, Number(block.getFieldValue('START')) || 1) : 0;
      return assignAndReload(varName, index, animationFixedAtZero(varName)) + loopBitsCode(block, varName) +
        (startTicks > 0 ? `${varName.replace('animation', 'frame')} = ${startTicks}\n` + animNextClear(varName.replace('animation', '')) : '');
    };

    // Same assignment, for the "ID" choice's VALUE input - an arbitrary
    // plugged expression instead of a fixed dropdown value.
    const setAnimationById = function(block) {
      const varName = animationVarOf(resolvePlayerName(block));
      const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
      return assignAndReload(varName, argument0, animationFixedAtZero(varName)) + loopBitsCode(block, varName);
    };

    // One-step getter pairing with "set animation to ID" above -
    // same raw read sprite_player_get's generic getter emits for VAR =
    // "Animation" (nameDB_.getName resolves straight to the real
    // player0animation/player1animation variable, same as there).
    Blockly.BBasic['sprite_player_animation_id_get'] = function(block) {
      return [animationVarOf(resolvePlayerName(block)), Blockly.BBasic.ORDER_ATOMIC];
    };

    Blockly.BBasic['sprite_player_size'] = function(block) {
      const name = resolvePlayerName(block);
      const size = block.getFieldValue('SIZE') || '0';
      const varName = name + 'size';
      const setVar = Blockly.BBasic.sizeSetPlayers && Blockly.BBasic.sizeSetPlayers.has(name) ?
        Blockly.BBasic.nameDB_.getName(sizeSetVarName(name), Blockly.Names.DEVELOPER_VARIABLE_TYPE) : null;
      // (One statement for the width and copies bits; the byte that tells a block set them gets the number worked out here.)
      const sizeNumber = /^\$[0-9A-Fa-f]+$/.test(size) ? parseInt(size.slice(1), 16) : /^\d+$/.test(size) ? Number(size) : null;
      return `${varName} = (${varName} & $F8) | ${size}\n` +
        (setVar ? `${setVar} = ${sizeNumber === null ? `${size} + 1` : sizeNumber + 1}\n` : '');
    };

    // PXE: a bit for the player asks for the kernel's edge masking, which is bit 6 of NUSIZ (see the NUSIZ lines in bbasic.js).
    Blockly.BBasic['sprite_player_mask'] = function(block) {
      return `${maskRef(Blockly, block.getFieldValue('PLAYER'))} = ${block.getFieldValue('STATE') === 'on' ? 1 : 0}\n`;
    };

    // Bit 6 of the size variable pauses the animation: the frame counter is
    // frozen while it is set. It is unused by NUSIZ, so it rides along
    // harmlessly when the size variable is loaded into the register.
    Blockly.BBasic['sprite_player_animation_playback'] = function(block) {
      const name = resolvePlayerName(block);
      const paused = block.getFieldValue('STATE') === 'pause';
      return `${name}size{6} = ${paused ? 1 : 0}\n`;
    };

    // player0pointer/player1pointer and player0height/player1height are
    // real batari Basic kernel symbols (confirmed directly against
    // public/bb19/includes/2600basic.h and std_kernel.asm) - plain,
    // already-defined zero-page RAM the standard kernel reads every
    // scanline as "lda (player0pointer),y" (y counting down from
    // player0height), the exact same mechanism the compiler's
    // "player0: ... end" graphic-literal syntax sets up automatically
    // behind the scenes for every normal animation frame (see
    // generateAnimations in generators/bbasic.js). Every OTHER player
    // graphic in this app goes through that literal-bitmap path.
    //
    // This is only the TRIGGER - see this file's  top-of-block comment
    // (bug #2) for why the actual player0pointer/player0height writes live
    // in generateRomNoiseChecks instead, spliced into commongamelogic AFTER
    // generateAnimations'  per-frame reassignment. Stores into dev vars
    // (not a direct assignment) because the per-frame check has no block
    // context of its  to re-evaluate OFFSET/HEIGHT's expressions from -
    // same reasoning background_fade_to's  trigger stores its target/pace
    // into dev vars for generateBackgroundFadeChecks to read later.
    //
    // romNoiseUsedFor itself is populated by a pre-scan in bbasic.js's
    // init() (see reserveRomNoiseDevVars'  comment for why it has to be
    // known before this generator ever runs), not mutated here.
    Blockly.BBasic['sprite_player_rom_noise'] = function(block) {
      const name = resolvePlayerName(block);
      const resolveVar = (canonicalName) =>
        Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      const offsetVar = resolveVar(romNoiseOffsetVarName(name));
      const constHeight = (Blockly.BBasic.romNoiseConstHeight || {})[name];
      const heightVar = constHeight !== undefined ? String(constHeight) : resolveVar(romNoiseHeightVarName(name));
      const flagsVar = resolveVar(romNoiseFlagsVarName(name));
      // Defaults to framecounter (already ticking every frame regardless
      // of anything else in the project) rather than a plain "0" fallback
      // - the whole point of this block is a shimmering, ever-changing
      // pattern with no setup required, and a fixed offset would instead
      // show the exact same static bytes forever until the user thought
      // to wire up their  changing value.
      const offset = Blockly.BBasic.valueToCode(block, 'OFFSET', Blockly.BBasic.ORDER_ASSIGNMENT) ||
        'framecounter';
      const height = Blockly.BBasic.valueToCode(block, 'HEIGHT', Blockly.BBasic.ORDER_ASSIGNMENT) || '8';
      return `${offsetVar} = ${offset}\n` +
        (constHeight !== undefined ? '' : `${heightVar} = ${height}\n`) +
        `${flagsVar}{${romNoiseActiveBit(name)}} = 1\n`;
    };

    // Clears the active flag sprite_${name}_rom_noise's  trigger sets -
    // see that block's  tooltip/comment for why this is needed at all:
    // generateRomNoiseChecks' per-frame override runs AFTER the animation
    // logic every frame and only ever gets turned ON by the trigger above,
    // never off, so without this there was no way back to a normal
    // animation frame once ROM noise had been used even once.
    // romNoiseUsedFor's  pre-scan in bbasic.js's init() treats this
    // block the same as the trigger above (either one on a player is
    // enough to reserve that player's dev vars), so the flag var is always
    // guaranteed to exist here.
    Blockly.BBasic['sprite_player_rom_noise_stop'] = function(block) {
      const name = resolvePlayerName(block);
      const resolveVar = (canonicalName) =>
        Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      const flagsVar = resolveVar(romNoiseFlagsVarName(name));
      // On DPC+ the animation only loads a frame's graphic when it changes, so it has to be told to load it again.
      const dpcPlus = (useConfigurationStorage().value || {}).kernel === 'dpcplus';
      const reload = dpcPlus ? `${name}size{7} = 0\n` : '';
      return `${flagsVar}{${romNoiseActiveBit(name)}} = 0\n${reload}`;
    };

    // Trigger for sprite_player_rainbow_colors - see this file's
    // ROM_NOISE_COLOR_REGISTERS comment for the real kernel mechanism this
    // uses, and generateRainbowColorChecks for the per-frame write this
    // only primes (same trigger+check split as sprite_player_rom_noise's
    // trigger, and for the same reason: this line alone would only ever
    // take effect for a single instant, not stick).
    Blockly.BBasic['sprite_player_rainbow_colors'] = function(block) {
      const name = resolvePlayerName(block);
      const resolveVar = (canonicalName) =>
        Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      const offsetPair = Blockly.BBasic.superchipRwPairs[rainbowColorOffsetVarName(name)];
      const flagsVar = resolveVar(rainbowColorFlagsVarName(name));
      const offset = Blockly.BBasic.valueToCode(block, 'OFFSET', Blockly.BBasic.ORDER_ASSIGNMENT) ||
        'framecounter';
      const simple = !!(Blockly.BBasic.rainbowSimpleOffset || {})[name];
      return (simple ? '' : `${offsetPair.write} = ${offset}\n`) +
        `${flagsVar}{${rainbowColorActiveBit(name)}} = 1\n`;
    };

    // Clears the active flag sprite_player_rainbow_colors'  trigger
    // sets - see that block's  tooltip/comment for what this can and
    // can't undo. rainbowColorUsedFor's  pre-scan in bbasic.js's init()
    // treats this block the same as the trigger above, so the flag var is
    // always guaranteed to exist here.
    // The player's color table pointer is set again every frame (by its
    // animation frame, or by the stand-in table), so clearing the flag is all it
    // takes for the next frame to show the player's real colors.
    Blockly.BBasic['sprite_player_rainbow_colors_stop'] = function(block) {
      const name = resolvePlayerName(block);
      const resolveVar = (canonicalName) =>
        Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      const flagsVar = resolveVar(rainbowColorFlagsVarName(name));
      // On DPC+ the colors are only loaded when the animation frame changes (until bit 7 of the size variable is clear), so they
      // have to be told to load again.
      const dpcPlus = (useConfigurationStorage().value || {}).kernel === 'dpcplus';
      // Only when the rainbow was on: a Stop block that runs every frame would otherwise load the colors again every frame.
      return (dpcPlus ? `if ${flagsVar}{${rainbowColorActiveBit(name)}} then ${name}size{7} = 0\n` : '') +
        `${flagsVar}{${rainbowColorActiveBit(name)}} = 0\n`;
    };
  };

  // Missile 0/1 now share this one combined block type (sprite_missile_size
  // - see MISSILE_OPTIONS' comment in blocks/sprites.js, same "one
  // combined type with a dropdown field" treatment Player 0/1 already got),
  // so this is called once, not once per name - Ball has no equivalent
  // block at all (its  width is set through sprite_ball_set's
  // "Width" option instead, see buildMissileOptions/writeOnlyOptions), so
  // there's no third name to worry about here the way createGeneratorFor
  // FireBall below has to.
  const createGeneratorForMissileSize = () => {
    Blockly.BBasic['sprite_missile_size'] = function(block) {
      const name = `missile${block.getFieldValue('MISSILE') === '1' ? '1' : '0'}`;
      const size = block.getFieldValue('SIZE') || 0;
      const widthsVar = Blockly.BBasic.nameDB_.getName(missileWidthsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      const secondMissile = name === 'missile1';
      // The option's value ($00, $10, $20, $30) is the code in missile 0's place; missile 1's is four times that.
      const code = Number(String(size).replace('$', '0x')) * (secondMissile ? 4 : 1);
      return `${widthsVar} = (${widthsVar} & ${secondMissile ? '$3F' : '$CF'}) | ${code}\n`;
    };
  };

  // sprite_*_fire's trigger, plus sprite_*_bounce - shared by missile0/
  // missile1/ball (nothing here is missile-specific: ballx/bally are plain
  // bB vars exactly like missile0x/missile0y, and missileFireActiveBit/
  // missileFireDirVarName/missileFireSpeedVarName already cover 'ball' too).
  // registrationName is the block-type suffix to register under
  // (sprite_${registrationName}_fire/_bounce) - 'ball' for Ball's
  // still-separate-from-Missile-0/1 blocks, 'missile' for the combined
  // Missile 0/1 type (see MISSILE_OPTIONS' comment in blocks/
  // sprites.js). resolveName(block) resolves the REAL object name
  // ('missile0'/'missile1'/'ball') this particular block instance means,
  // read fresh every time a generator runs rather than closed over once -
  // Ball's  generator context passes a fixed () => 'ball' (nothing to
  // resolve, it never had a twin), Missile's reads the MISSILE dropdown
  // field.
  const createGeneratorForFireBall = (registrationName, resolveName) => {
    // TRIGGER only - see sprite_${name}_rom_noise's  top-of-block comment
    // for why a one-shot assignment here can't be the whole story:
    // generateMissileFireChecks (spliced into commongamelogic) does the
    // actual per-frame movement, reading these dev vars back every frame
    // until the missile goes off-screen. <angleExpr> is evaluated into
    // ${name}dir EXACTLY ONCE (not re-inlined below) since it can itself be
    // a real expression (e.g. the joystick 8-way direction getter's
    // table lookup), not just a bare variable - see this block's
    // tooltip. Always re-launches, even if a previous shot from this same
    // missile is still in flight (no "already active" guard) - confirmed
    // with the user: this block is meant to be placed behind its  rate
    // limiter (e.g. an "every X frames" block) rather than fire every
    // single frame it's reached, so every time it DOES run, it should
    // actually fire, resetting position to whatever X/Y it's given right
    // then (a moving X/Y, like a player's  position, naturally "resets
    // to current" this way with no special-casing needed). If the evaluated
    // angle is 255 ("no clear direction" - the joystick 8-way direction
    // getter's  value when the joystick is centered), falls back to the
    // block's "default" dropdown (any of the 8 directions, user-picked -
    // see MISSILE_FIRE_DEFAULT_ANGLE_OPTIONS in blocks/sprites.js) rather
    // than skipping the launch - an idle joystick should still fire the
    // missile, not silently do nothing, and the direction that happens in
    // should be up to the user, not a single hardcoded choice.
    // missileFireUsedFor's  pre-scan in bbasic.js's init() treats this
    // block type as "in use" (same reasoning as romNoiseUsedFor), so every
    // dev var referenced here is always guaranteed to already exist.
    Blockly.BBasic[`sprite_${registrationName}_fire`] = function(block) {
      const name = resolveName(block);
      const resolveVar = (canonicalName) =>
        Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      const dirVar = resolveVar(missileFireDirVarName(name));
      const speedIsConst = (Blockly.BBasic.missileFireConstSpeed || new Map()).has(name);
      const speedPair = speedIsConst ? null : Blockly.BBasic.superchipRwPairs[missileFireSpeedVarName(name)];
      const flagsVar = resolveVar(missileFireFlagsVarName());
      const x = Blockly.BBasic.valueToCode(block, 'X', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
      const y = Blockly.BBasic.valueToCode(block, 'Y', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
      const angle = Blockly.BBasic.valueToCode(block, 'ANGLE', Blockly.BBasic.ORDER_ASSIGNMENT) || '255';
      // "default" only ever offers the 8 original compass points (see
      // MISSILE_FIRE_DEFAULT_ANGLE_OPTIONS in blocks/sprites.js) regardless
      // of "16 directions" - doubled here to land on the matching index of
      // the finer 0-15 scale (0=Up stays 0, 2=Right becomes 8, ...) so the
      // fallback always points the same real direction either way.
      const is16 = block.getFieldValue('DIRECTIONS16') === 'TRUE';
      const defaultAngle = (parseInt(block.getFieldValue('DEFAULT_ANGLE'), 10) || 0) * (is16 ? 2 : 1);
      const speed = Blockly.BBasic.valueToCode(block, 'SPEED', Blockly.BBasic.ORDER_ASSIGNMENT) || '1';
      const activeBit = missileFireActiveBit(name);
      // "throttle movement" - see this block's  tooltip and
      // resolveEnclosingFrameInterval's  comment. Write-only here
      // (see reserveMissileFireDevVars'  comment on why these two route
      // through the Superchip r/w pool), so only .write is ever needed.
      const throttlePair = Blockly.BBasic.superchipRwPairs[missileFireThrottleVarName(name)];
      // The countdown variables only exist when some Fire block on this object
      // has throttle movement ticked.
      const throttled = !!throttlePair;
      const interval = block.getFieldValue('THROTTLE') === 'TRUE' ?
        (resolveEnclosingFrameInterval(block) || 1) : 1;
      // 255 means "no clear direction" and picks the default. An angle that is a number, or a
      // random number too small to reach 255, needs no check for it, and a speed that is a
      // number is held to 0-7 here instead of at runtime.
      const angleNumber = literalNumber(angle);
      const randomMax = randomDivisionMax(angle);
      const plainAngleLines = angleNumber === 255 ?
        `${dirVar} = ${defaultAngle}
` :
        `${dirVar} = ${angle}
` +
        (angleNumber !== null || (randomMax !== null && randomMax < 255) ? '' :
          `if ${dirVar} = 255 then ${dirVar} = ${defaultAngle}
`);
      // An object with an any direction Fire block keeps its heading as a full turn of 256 (see anyAxisAsm): an any direction block gives the angle as it is (255 is an
      // angle, there is no default), an 8 or 16 direction block of the same object scales its angle onto the turn (255 and the like take the default).
      const fireAny = (Blockly.BBasic.missileFireAnyUsedFor || new Set()).has(name);
      const blockMode = block.getFieldValue('DIRECTIONS16');
      const scaleTurns = blockMode === 'TRUE' ? 16 : 8;
      const scaleDefault = parseInt(block.getFieldValue('DEFAULT_ANGLE'), 10) || 0;
      const scaledAngleLines = angleNumber !== null ?
        `${dirVar} = ${((angleNumber < scaleTurns ? angleNumber : scaleDefault) * (256 / scaleTurns)) & 255}\n` :
        `${dirVar} = ${angle}\nif ${dirVar} > ${scaleTurns - 1} then ${dirVar} = ${scaleDefault}\n${dirVar} = ${dirVar} * ${256 / scaleTurns}\n`;
      const angleLines = !fireAny ? plainAngleLines : blockMode === 'ANY' ? `${dirVar} = ${angle}\n` : scaledAngleLines;
      // The leftover 32nds of a pixel start from 0 with each shot.
      const anyFracLines = fireAny ? ['x', 'y'].map((axis) => `${Blockly.BBasic.superchipRwPairs[missileFireAnyFracVarName(name, axis)].write} = 0\n`).join('') : '';
      const speedNumber = literalNumber(speed);
      const speedLines = speedIsConst ? '' : speedNumber !== null ?
        `${speedPair.write} = ${Math.min(speedNumber, 7)}\n` :
        `${speedPair.write} = ${speed}\n` +
        // The speed is held to 0-7 whatever was plugged in.
        `if ${speedPair.read} > 7 then ${speedPair.write} = 7\n`;
      return angleLines + anyFracLines +
        `${name}x = ${x}\n` +
        `${name}y = ${y}\n` +
        speedLines +
        // Was "= 1", forcing the very FIRST step to fire after just 1
        // frame regardless of interval, before falling into the correct
        // every-${interval}-frames cadence from the second step onward -
        // seeded from the same interval instead, so the first step waits
        // the full interval too, same as every step after it. (The countdown and, unless it is a constant, the interval: see fireThrottleStart.)
        (throttled ? `${throttlePair.write} = ${fireThrottleStart(Blockly, name, interval)}\n` : '') +
        // A new Fire starts the object again, so it has not gone off the screen.
        (Blockly.BBasic.fireOffscreenUsedFor && Blockly.BBasic.fireOffscreenUsedFor.has(name) ?
          `${resolveVar(fireOffscreenFlagsVarName())}{${fireOffscreenBit(name)}} = 0\n` : '') +
        `${flagsVar}{${activeBit}} = 1\n`;
    };
  };

  // 'player'/'missile' register the combined sprite_player_get/set/change
  // and sprite_missile_get/set/change types (see PLAYER_OPTIONS'/
  // MISSILE_OPTIONS' comments in blocks/sprites.js) -
  // createGeneratorForSprite's  get/set/change bodies only ever read
  // VAR's already-real-variable-name value, never `name` itself, so this
  // needs no changes beyond two extra names to register under.
  ['player', 'missile', 'ball'].forEach(createGeneratorForSprite);
  createGeneratorForPlayer();
  createGeneratorForMissileSize();
  // Ball keeps its  separate block type (never had a twin to combine
  // with - see createGeneratorForFireBall's  comment); Missile 0/1
  // share the combined 'missile' type, resolving which one a given block
  // instance means from its  MISSILE field.

  createGeneratorForFireBall('missile',
      (block) => fireObjectName(block.getFieldValue('MISSILE')));

  // Just captures the target/speed and sets the active bit for whichever
  // object OBJECT picks - the actual per-frame movement happens in
  // generateSeekChecks (spliced into commongamelogic), same "trigger block
  // sets dev vars + flag bit, a separate generate*Checks() does the
  // per-frame work" pattern sprite_${name}_fire's  trigger generator
  // already uses above. Unlike Fire (one block type per missile), this is a
  // single block for all 5 sprite names, with OBJECT as a dropdown - "name"
  // is read from that field instead of being fixed per block type, but
  // otherwise every dev var this reads/writes still comes from the exact
  // same per-name functions (seekXVarName/seekYVarName/seekSpeedVarName/
  // seekActiveBit) generateSeekChecks itself uses. seekUsedFor's
  // pre-scan in bbasic.js's init() reads this same OBJECT field to know
  // which names are "in use" (same reasoning as missileFireUsedFor), so
  // every dev var referenced here is always guaranteed to already exist.
  Blockly.BBasic['object_seek_to'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const resolveVar = (canonicalName) =>
      Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const targetXVar = resolveVar(seekXVarName(name));
    const targetYVar = resolveVar(seekYVarName(name));
    const speedVar = resolveVar(seekSpeedVarName(name));
    const flagsVar = resolveVar(seekFlagsVarName());
    const x = Blockly.BBasic.valueToCode(block, 'X', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const y = Blockly.BBasic.valueToCode(block, 'Y', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const speed = Blockly.BBasic.valueToCode(block, 'SPEED', Blockly.BBasic.ORDER_ASSIGNMENT) || '1';
    const activeBit = seekActiveBit(name);
    // "throttle movement" - see this block's  tooltip and
    // resolveEnclosingFrameInterval's  comment. Write-only here (see
    // reserveSeekDevVars'  comment on why these two route through the
    // Superchip r/w pool), so only .write is ever needed.
    const throttlePair = Blockly.BBasic.superchipRwPairs[seekThrottleVarName(name)];
    const throttleResetPair = Blockly.BBasic.superchipRwPairs[seekThrottleResetVarName(name)];
    const interval = block.getFieldValue('THROTTLE') === 'TRUE' ?
      (resolveEnclosingFrameInterval(block) || 1) : 1;
    // Clears this object's "arrived" bit (object_seek_arrived, if
    // watched) every time a new target is set - without this, the bit would
    // stay stuck true from a previous arrival even after re-triggering
    // toward a brand-new target that hasn't been reached yet.
    // seekArrivedWatches'  pre-scan (bbasic.js's init()) guarantees the
    // flags byte only actually exists when at least one object_seek_arrived
    // block is watching, so this only reads/writes it when that's the case.
    const arrivedWatches = Blockly.BBasic.seekArrivedWatches || new Set();
    // The box "one axis at a time" of this block: the bit of the sprite is set or cleared (it only exists when a block of the project has the box checked).
    const axisLine = (Blockly.BBasic.seekAxisUsedFor || new Set()).has(name) ?
      `${resolveVar(seekAxisFlagsVarName())}{${seekAxisBit(name)}} = ${block.getFieldValue('AXIS') === 'TRUE' ? 1 : 0}
` : '';
    const clearArrived = arrivedWatches.has(name) ?
      `${resolveVar(seekArrivedFlagsVarName())}{${seekArrivedBit(name)}} = 0\n` : '';
    return `${targetXVar} = ${x}\n` +
      `${targetYVar} = ${y}\n` +
      `${speedVar} = ${speed}\n` +
      `${throttleResetPair.write} = ${interval}\n` +
      // Same fix as sprite_*_fire's  trigger above - was "= 1", making
      // the first step happen after just 1 frame instead of the full
      // interval.
      `${throttlePair.write} = ${interval}\n` +
      `${flagsVar}{${activeBit}} = 1\n` +
      axisLine +
      clearArrived;
  };

  // object_seek_arrived's  generator - a plain, always-current boolean
  // read of the arrived bit (same shape as background_fade_active's
  // generator), NOT a watch-and-clear: this plugs into an "if" condition
  // socket as a value (per explicit request - "if (object) arrives at its
  // seek target do..."), so it can be read any number of times (or not at
  // all, if optimized away) without a read itself having a side effect.
  // generateSeekChecks sets this bit the moment this object's  Seek
  // reaches its target; object_seek_to's  generator above clears it again
  // the next time that object is given a new target.
  // True once the object's Fire went off the screen and stopped there; false for an object no Fire block launches.
  Blockly.BBasic['object_fire_offscreen'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const used = Blockly.BBasic.fireOffscreenUsedFor;
    if (!used || !used.has(name)) return ['0', Blockly.BBasic.ORDER_ATOMIC];
    const flagsVar = Blockly.BBasic.nameDB_.getName(fireOffscreenFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    return [`${flagsVar}{${fireOffscreenBit(name)}}`, Blockly.BBasic.ORDER_ATOMIC];
  };

  Blockly.BBasic['object_seek_arrived'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const resolveVar = (canonicalName) =>
      Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const flagBit = `${resolveVar(seekArrivedFlagsVarName())}{${seekArrivedBit(name)}}`;
    return [flagBit, Blockly.BBasic.ORDER_ATOMIC];
  };

  // A literal can be assigned straight to the bit; anything else has to be
  // branched on, since a batari Basic condition is not a value - same
  // reasoning/shape as bit_set's BIT_LITERALS in generators/bbasic/bit.js
  // (duplicated locally rather than imported, since it's a 4-entry map not
  // worth coupling the two files over).
  const SPRITE_SCROLL_VALUE_LITERALS = {'true': '1', '1': '1', 'false': '0', '0': '0'};

  // sprite_scroll_with_playfield_set's generator - just flips this object's
  // bit in the shared flags byte; background_scroll's generator
  // (generators/bbasic/background.js) is what actually reads it to decide
  // whether to nudge this object's Y alongside the playfield each scroll.
  Blockly.BBasic['sprite_scroll_with_playfield_set'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const resolveVar = (canonicalName) =>
      Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const target = `${resolveVar(spriteScrollFlagsVarName())}{${spriteScrollActiveBit(name)}}`;
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_ASSIGNMENT) || 'true';
    const literal = SPRITE_SCROLL_VALUE_LITERALS[argument0.trim()];
    if (literal) {
      return `${target} = ${literal}\n`;
    }
    return `if ${argument0} then ${target} = 1 else ${target} = 0\n`;
  };

  // sprite_scroll_with_playfield_get's generator - a plain, always-current
  // boolean read of the same bit the setter above writes.
  Blockly.BBasic['sprite_scroll_with_playfield_get'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const resolveVar = (canonicalName) =>
      Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const code = `${resolveVar(spriteScrollFlagsVarName())}{${spriteScrollActiveBit(name)}}`;
    return [code, Blockly.BBasic.ORDER_ATOMIC];
  };

  // Captures direction/rate/max speed and sets the accel-active bit for
  // whichever object OBJECT picks - the actual per-frame velocity update
  // happens in generateInertiaChecks (spliced into commongamelogic), same
  // "trigger block sets dev vars + flag bit" shape as object_seek_to above.
  // Direction is a plain 0-7 number input (not a fixed dropdown), same as
  // sprite_*_fire's  ANGLE - lets it be wired directly from a "Joystick
  // direction (8-way)" block for continuous joystick-driven thrust, not
  // just a literal.
  // ACTION dropdown (Start/Stop) - same shape as sprite_inertia_decelerate
  // below (was two separate block types before the combination - see the
  // block definition's comment). Stop clears the accel-active bit only -
  // velocity is left exactly where it is (holds at its current value
  // unless Decelerate is also on for this object), matching this feature's
  // "engine off, still coasting" framing rather than an instant stop -
  // DIRECTION/RATE/MAXSPEED are only meaningful (and only read) on Start,
  // same "don't disturb state Stop has no reason to touch" reasoning
  // sprite_inertia_decelerate's generator already uses.
  Blockly.BBasic['sprite_inertia_accelerate'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const resolveVar = (canonicalName) =>
      Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const flagsVar = resolveVar(inertiaAccelFlagsVarName());
    const activeBit = inertiaAccelActiveBit(name);
    if (block.getFieldValue('ACTION') === 'stop') return `${flagsVar}{${activeBit}} = 0\n`;
    const dirVar = resolveVar(inertiaAccelDirVarName(name));
    const rateVar = resolveVar(inertiaAccelRateVarName(name));
    const maxSpeedVar = resolveVar(inertiaMaxSpeedVarName(name));
    const direction = Blockly.BBasic.valueToCode(block, 'DIRECTION', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const rate = Blockly.BBasic.valueToCode(block, 'RATE', Blockly.BBasic.ORDER_ASSIGNMENT) || '1';
    const maxSpeed = Blockly.BBasic.valueToCode(block, 'MAXSPEED', Blockly.BBasic.ORDER_ASSIGNMENT) || '127';
    // (An object with an any direction Accelerate keeps its direction as a heading of 256 to the turn: the other blocks give theirs times 32 (8 directions) or 16.)
    const mode = block.getFieldValue('DIRECTIONS16');
    const anyObject = (Blockly.BBasic.inertiaAccelAnyUsedFor || new Set()).has(name) && mode !== 'ANY';
    const headingCode = anyObject ? (mode === 'TRUE' ? `((${direction}) & 15) * 16` : `((${direction}) & 7) * 32`) : direction;
    return `${dirVar} = ${headingCode}\n` +
      `${rateVar} = ${rate}\n` +
      `${maxSpeedVar} = ${maxSpeed}\n` +
      `${flagsVar}{${activeBit}} = 1\n`;
  };

  // ACTION dropdown (Start/Stop) - same shape as
  // text_minikernel_scroll_control's  single-block-multiple-actions
  // convention. RATE is only meaningful (and only read) on Start - Stop
  // just clears the bit, leaving whatever rate was last set untouched for
  // the next Start (same "don't disturb state Stop has no reason to
  // touch" reasoning collision_check_position/scroll_control already use
  // elsewhere in this codebase).
  Blockly.BBasic['sprite_inertia_decelerate'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const resolveVar = (canonicalName) =>
      Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const flagsVar = resolveVar(inertiaDecelFlagsVarName());
    const activeBit = inertiaDecelActiveBit(name);
    const action = block.getFieldValue('ACTION');
    if (action === 'stop') return `${flagsVar}{${activeBit}} = 0\n`;
    const rateVar = resolveVar(inertiaDecelRateVarName(name));
    const rate = Blockly.BBasic.valueToCode(block, 'RATE', Blockly.BBasic.ORDER_ASSIGNMENT) || '1';
    return `${rateVar} = ${rate}\n` +
      `${flagsVar}{${activeBit}} = 1\n`;
  };

  // Gravity: Start sets the numbers the Gravity blocks of the object do not all give alike (in bytes) and turns the gravity on, in the first frame it runs: a Start
  // that runs again every frame sets nothing to 0 and turns nothing on again (see OBJECT_GRAVITY_RAN_FAMILY). Stop turns the gravity off and sets the fall speed
  // to 0 (the object stops falling at once), and it stays off until a Start runs again after a frame it did not.
  const gravityStartLines = (name) => {
    const label = `_gravstart_${Blockly.BBasic.blockNumbers.next('gravstart')}_on`;
    const flagsVar = Blockly.BBasic.nameDB_.getName(objectGravityFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    return `${gravityRanRef(Blockly, OBJECT_GRAVITY_RAN_FAMILY, name)} = 1\nif ${gravityRanRef(Blockly, OBJECT_GRAVITY_RAN_LAST_FAMILY, name)} then goto ${label}\n${flagsVar}{${objectGravityBit(name)}} = 1\n@ ${label}\n`;
  };
  Blockly.BBasic['object_gravity'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const flagsVar = Blockly.BBasic.nameDB_.getName(objectGravityFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const bit = objectGravityBit(name);
    const speed = Blockly.BBasic.superchipRwPairs[objectGravitySpeedVarName(name)];
    const fine = Blockly.BBasic.superchipRwPairs[objectGravityFineVarName(name)];
    if (block.getFieldValue('ACTION') === 'stop') {
      return `${flagsVar}{${bit}} = 0
${speed.write} = 0
${fine.write} = 0
`;
    }
    const lines = [];
    const setField = (field, value) => {
      if (objectGravityConstant(Blockly, name, field) === undefined) {
        lines.push(`${Blockly.BBasic.superchipRwPairs[objectGravityFieldVarName(name, field)].write} = ${value}`);
      }
    };
    // (A number that is not a number block is the frames between speed-ups less 1, for the frames are counted with a mask.)
    // (1 to 16 eighths of a pixel, as the gravity of the Platform block: the number less 1, held to 4 bits, plus 1.)
    setField('pull', `((${Blockly.BBasic.valueToCode(block, 'PULL', Blockly.BBasic.ORDER_ASSIGNMENT) || '3'}) - 1 & 15) + 1`);
    setField('max', Blockly.BBasic.valueToCode(block, 'MAXFALL', Blockly.BBasic.ORDER_ASSIGNMENT) || '4');
    setField('keep', `${Number(block.getFieldValue('BOUNCE')) || 0}`);
    setField('angle', `(${Blockly.BBasic.valueToCode(block, 'ANGLE', Blockly.BBasic.ORDER_ASSIGNMENT) || '128'}) & 255`);
    return lines.map((line) => line + String.fromCharCode(10)).join('') + gravityStartLines(name);
  };

  // Gravity start and stop without the numbers: Start turns the object's gravity on (the fall speed 0), Stop turns it off; nothing for an object no Gravity block uses.
  Blockly.BBasic['object_gravity_control'] = function(block) {
    // "Colliding sprite": the sprite whose collision started, in the blocks of a When ... collide block (made for each sprite when it says Any sprite).
    const name = block.getFieldValue('OBJECT') === 'colliding' ? Blockly.BBasic.collidingSprite : block.getFieldValue('OBJECT');
    if (!name) return '';
    if (!Blockly.BBasic.objectGravityUsedFor || !Blockly.BBasic.objectGravityUsedFor.has(name)) return '';
    const flagsVar = Blockly.BBasic.nameDB_.getName(objectGravityFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const speed = Blockly.BBasic.superchipRwPairs[objectGravitySpeedVarName(name)];
    if (block.getFieldValue('ACTION') !== 'stop') return gravityStartLines(name);
    // (Taken back out of the playfield by the gravity checks, see OBJECT_GRAVITY_BACKOUT_FAMILY; only an object that was falling.)
    const backOut = Blockly.BBasic.objectGravityBackOut && Blockly.BBasic.objectGravityBackOut.has(name) && stopGravityBackOutNames(block).includes(name) ?
      `if ${speed.read} < 128 then ${gravityBackOutRef(Blockly, name)} = 1
` : '';
    return `${backOut}${speed.write} = 0\n${Blockly.BBasic.superchipRwPairs[objectGravityFineVarName(name)].write} = 0\n${flagsVar}{${objectGravityBit(name)}} = 0\n`;
  };

  // Reflects whichever movement system(s) the chosen object actually uses
  // off of whatever it just collided with - Fire's  fired direction
  // (missile0/1/ball only) AND/OR Inertia's  velocity (any of the 5
  // names), sharing ONE stage/frame progression between them (see
  // missileBounceStageVarName's  comment - "how many consecutive stuck
  // frames" isn't specific to either representation). Neither true (an
  // object using neither Fire nor Inertia) still emits the frame/stage
  // bookkeeping but reflects nothing - harmless no-op, same as this
  // block's  tooltip documents.
  //
  // Matches the real 1977 Combat cartridge's  missile-bounce routine
  // (COLMPF/COLMPFX/Rev180/Bump180 in atariage.com's "Definitive Combat
  // Disassembly", $F4A6-$F4CD) stage-for-stage, not just "3 guesses then
  // give up" in spirit - Stella genuinely has no idea which wall/edge was
  // actually hit, so it can't compute a correct reflection on the first
  // try, and neither can this:
  //
  //   Stage 1 (dirVar/frameVar just went from "not stuck" to "stuck this
  //   frame", stageVar 0 -> 1): mirror the CURRENT heading across a
  //   vertical wall (dirVar = N - dirVar), the routine's  first guess.
  //   Combat then nudges the result off any exact compass point (N/E/S/W)
  //   by one step - a mirror of a purely-vertical heading (dirVar 0 or
  //   N/2) is a no-op (0 and N/2 are their  negation on this scale),
  //   which would make this stage look like nothing happened; the original
  //   game avoids that dead-looking case (and any other exact-axis result)
  //   by always nudging 22.5 degrees off it. dirVar is on a 0 to (N-1)
  //   clockwise-from-Up scale, N=8 or N=16 depending on
  //   missileFire16UsedFor - "exact compass point" is a multiple of N/4 on
  //   that scale.
  //
  //   Stage 2 (still stuck one frame later, stageVar 1 -> 2): add 180
  //   degrees (N/2) to WHATEVER stage 1 just left in dirVar (not a fresh
  //   mirror of the original heading) - Combat's  Rev180/Bump180 reads
  //   DIRECTN directly, already holding stage 1's result. Composing "mirror
  //   vertical" with "+180" is algebraically a horizontal-wall mirror of
  //   the original, so this still reads as "try the other wall orientation
  //   next" - it's just computed as a delta from stage 1, matching Combat
  //   exactly (and inheriting stage 1's off-axis nudge for free).
  //
  //   Stage 3 (still stuck a SECOND frame later, stageVar 2 -> 3): do
  //   nothing at all - Combat's  MxPFcount=$02 case, a deliberate grace
  //   frame giving the object one more chance to clear the wall pixel on
  //   its current (stage 2) heading before giving up.
  //
  //   Stage 4+ (still stuck a THIRD frame later, stageVar 3 and up): give
  //   up guessing and reverse the ORIGINAL pre-collision heading outright
  //   (dirVar = origDirVar + N/2), assuming a corner - and keep reapplying
  //   that same reversed heading every frame for as long as the collision
  //   keeps being reported, exactly like Combat's "or higher" case.
  //
  // velocityX/Y need no angle math at all - two's-complement negation is
  // just "0 - x" (6502 SBC produces the identical bit pattern whether the
  // byte is read as signed or unsigned, not a special case) - so this
  // mirrors the same 4-stage timing (vertical mirror / +180 from stage 1's
  // result / grace frame / corner-reverses-the-original) using plain X/Y
  // negation instead of dirVar arithmetic. There's no equivalent to
  // Combat's off-axis nudge for a raw velocity component (an angle scale
  // has a natural "smallest step" to nudge by; a signed pixel/frame value
  // doesn't), so a sprite using ONLY Inertia (no Fire) can still see a
  // stage-1 mirror that looks like a no-op if the axis being flipped was
  // already 0 - stage 2 (the other axis) still fires normally the frame
  // after, same fallback Combat itself effectively relies on.
  //
  // "Still stuck" vs. "a brand new collision" is told apart by frameVar
  // (the framecounter value at the last Bounce call) - any gap other than
  // exactly 1 frame resets stageVar back to 0. reserveMissileBounceDevVars
  // (bbasic.js's  init()) guarantees stageVar/frameVar/origDirVar (if
  // hasFire)/origVelocityX/Y (if hasInertia) already exist here.
  // Clears the object's "fired" flag - the same thing that happens when it
  // goes off-screen - so generateMissileFireChecks stops stepping it. Nothing
  // to do (and no flag byte to write) for an object no Fire or Bounce block
  // uses, which includes both players.
  // The stored direction of the object a Fire block launched (see
  // sprite_fire_angle_get in blocks/sprites.js). The variable is reserved
  // whenever this block is used, via the same pre-scan Fire uses.
  Blockly.BBasic['sprite_fire_angle_get'] = function(block) {
    const field = block.getFieldValue('MISSILE');
    const name = fireObjectName(field);
    const dirVar = Blockly.BBasic.nameDB_.getName(
        missileFireDirVarName(name), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    return [dirVar, Blockly.BBasic.ORDER_ATOMIC];
  };

  // Writes the speed variable Fire's movement reads every frame. An object whose Fire blocks all
  // use one plain number has no speed variable (see missileFireConstSpeed in bbasic.js), but a
  // block of this type makes it keep one.
  Blockly.BBasic['sprite_fire_speed_set'] = function(block) {
    const field = block.getFieldValue('MISSILE');
    const name = fireObjectName(field);
    const used = Blockly.BBasic.missileFireUsedFor;
    if (!used || !used.has(name)) return '';
    const speedPair = Blockly.BBasic.superchipRwPairs[missileFireSpeedVarName(name)];
    if (!speedPair) return '';
    const speed = Blockly.BBasic.valueToCode(block, 'SPEED', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const speedNumber = literalNumber(speed);
    return speedNumber !== null ?
      `${speedPair.write} = ${Math.min(speedNumber, 7)}
` :
      `${speedPair.write} = ${speed}
` +
      `if ${speedPair.read} > 7 then ${speedPair.write} = 7
`;
  };

  Blockly.BBasic['object_fire_stop'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const used = Blockly.BBasic.missileFireUsedFor;
    if (!used || !used.has(name)) return '';
    const flagsVar = Blockly.BBasic.nameDB_.getName(
        missileFireFlagsVarName(), Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    return `${flagsVar}{${missileFireActiveBit(name)}} = 0\n`;
  };

  // "Bounce [object] off screen edges": no collision and no guessing. A
  // position past an edge puts the object back on that edge and flips the
  // matching direction: left/right edges mirror horizontal movement,
  // top/bottom mirror vertical movement - Fire's direction and/or Inertia's
  // velocity, whichever the object uses. x/y are unsigned bytes, so going
  // below 0 wraps to 240 or more. The edges are in sprite coordinates, measured
  // on the emulator: X runs 0-159 across the picture, and Y starts at 8 (the
  // top of the playfield) and ends where the playfield's visible rows end.
  // Y moves in steps of two scanlines, so that is 8 plus the number of
  // visible rows times the row height: 8 + 11 * 8 = 96 by default, and
  // 8 + 23 * 4 = 100 for pfres 24 (with Superchip the last of pfres rows is
  // not drawn). A fixed 96 bounced objects too early on Superchip builds with
  // taller playfields, before they reached the bottom playfield pixels.
  // The lines of the Bounce block's random angle spread (none while its checkbox is off or the object has no Fire heading): the heading is turned
  // by 0 to N steps either way, wrapping.
  // The same for an any direction heading (a full turn of 256): a step is 22.5 degrees (16 of the 256), a heading that is exactly up, down, left or right is turned a step
  // either way, and the half of the circle works on the heading itself (128 is the line between the halves, mirrored by 128 - heading or 0 - heading).
  // temp1 = a random 0 to count - 1: the high byte of rand times count, by shifts and adds (a division by a number that is not a power of two is a call of
  // the division routine, often in another bank: about 200 cycles on the frame of a bounce, where this takes about 50). temp2 is the high byte.
  const randomBelowLines = (count) => {
    const mulLines = count.toString(2).slice(1).split('').flatMap((bit) => ['  asl', '  rol temp2', ...(bit === '1' ? ['  clc', '  adc temp1', '  bcc *+4', '  inc temp2'] : [])]);
    return [' temp1 = rand', ' asm', '  lda #0', '  sta temp2', '  lda temp1', ...mulLines, '  lda temp2', '  sta temp1', '@end'];
  };
  const anySpreadTurnLines = (block, name, dirVar) => {
    const id = Blockly.BBasic.blockNumbers.next(`bouncespreadany_${name}`);
    const skip = `_bouncespread_${name}_${id}_ok`;
    const half = `_bouncespread_${name}_${id}_half`;
    const notStraight = [` if (${dirVar} & 63) <> 0 then goto ${skip}`, ' temp1 = rand & 2', ' temp1 = temp1 * 16', ` ${dirVar} = ${dirVar} + 240 + temp1`, `@ ${skip}`];
    const hemisphereLines = {
      TOP: [` temp1 = ${dirVar} + 64`, ` if temp1 < 128 then goto ${half}`, ` ${dirVar} = 128 - ${dirVar}`, `@ ${half}`],
      BOTTOM: [` temp1 = ${dirVar} + 64`, ` if temp1 >= 128 then goto ${half}`, ` ${dirVar} = 128 - ${dirVar}`, `@ ${half}`],
      LEFT: [` if ${dirVar} > 128 then goto ${half}`, ` ${dirVar} = 0 - ${dirVar}`, `@ ${half}`],
      RIGHT: [` if ${dirVar} < 128 then goto ${half}`, ` ${dirVar} = 0 - ${dirVar}`, `@ ${half}`],
    }[block.getFieldValue('HEMISPHERE')] || [];
    const stepsCode = Blockly.BBasic.valueToCode(block, 'SPREAD_STEPS', Blockly.BBasic.ORDER_NONE) || '1';
    const stepsNumber = literalNumber(stepsCode);
    if (stepsNumber !== null) {
      const steps = Math.min(4, Math.max(1, Math.round(stepsNumber)));
      return [...randomBelowLines(2 * steps + 1), ' temp1 = temp1 * 16', ` ${dirVar} = ${dirVar} + temp1 + ${256 - steps * 16}`, ...notStraight, ...hemisphereLines];
    }
    Blockly.BBasic.usesDivMul = true;
    return [` temp2 = ${stepsCode}`, ' if temp2 = 0 then temp2 = 1', ' if temp2 > 4 then temp2 = 4',
      ' temp1 = temp2 * 2 + 1', ' temp1 = (rand & 15) * temp1', ' temp1 = temp1 / 16', ' temp1 = temp1 * 16', ' temp2 = temp2 * 16',
      ` ${dirVar} = ${dirVar} + temp1`, ` ${dirVar} = ${dirVar} - temp2`, ...notStraight, ...hemisphereLines];
  };

  const spreadTurnLines = (block, name, resolveVar, hasFire) => {
    if (!hasFire || block.getFieldValue('SPREAD') !== 'TRUE') return [];
    const dirVar = resolveVar(missileFireDirVarName(name));
    if ((Blockly.BBasic.missileFireAnyUsedFor || new Set()).has(name)) return anySpreadTurnLines(block, name, dirVar);
    const maxAngle = (Blockly.BBasic.missileFire16UsedFor || new Set()).has(name) ? 15 : 7;
    // Never ends straight up, down, left or right (a multiple of a quarter turn): a heading like that can bounce between two walls for ever.
    // It is turned one step either way instead.
    const skip = `_bouncespread_${name}_${Blockly.BBasic.blockNumbers.next(`bouncespreadfix_${name}`)}_ok`;
    const notStraight = [` if (${dirVar} & ${(maxAngle + 1) / 4 - 1}) <> 0 then goto ${skip}`, ' temp1 = rand & 2',
      ` ${dirVar} = (${dirVar} + ${maxAngle} + temp1) & ${maxAngle}`, `@ ${skip}`];
    // The half of the circle the heading is kept in, if one is chosen: a heading in the other half is mirrored over the line between the halves (a quarter turn is
    // never left by now, so no heading is on that line). The directions go clockwise from up, 0 to maxAngle.
    const turns = maxAngle + 1;
    const quarter = turns / 4;
    const hemisphere = block.getFieldValue('HEMISPHERE');
    const hemisphereSkip = `_bouncespread_${name}_${Blockly.BBasic.blockNumbers.next(`bouncehemi_${name}`)}_half`;
    const hemisphereLines = {
      // Up: a heading a quarter turn either side of up, which is the same as the first half of the directions moved on by a quarter turn.
      TOP: [` temp1 = (${dirVar} + ${quarter}) & ${maxAngle}`, ` if temp1 < ${turns / 2} then goto ${hemisphereSkip}`,
        ` ${dirVar} = (${turns / 2 + turns} - ${dirVar}) & ${maxAngle}`, `@ ${hemisphereSkip}`],
      BOTTOM: [` temp1 = (${dirVar} + ${quarter}) & ${maxAngle}`, ` if temp1 >= ${turns / 2} then goto ${hemisphereSkip}`,
        ` ${dirVar} = (${turns / 2 + turns} - ${dirVar}) & ${maxAngle}`, `@ ${hemisphereSkip}`],
      LEFT: [` if ${dirVar} > ${turns / 2} then goto ${hemisphereSkip}`, ` ${dirVar} = (${turns} - ${dirVar}) & ${maxAngle}`, `@ ${hemisphereSkip}`],
      RIGHT: [` if ${dirVar} < ${turns / 2} then goto ${hemisphereSkip}`, ` ${dirVar} = (${turns} - ${dirVar}) & ${maxAngle}`, `@ ${hemisphereSkip}`],
    }[hemisphere] || [];
    const stepsCode = Blockly.BBasic.valueToCode(block, 'SPREAD_STEPS', Blockly.BBasic.ORDER_NONE) || '1';
    const stepsNumber = literalNumber(stepsCode);
    if (stepsNumber !== null) {
      const steps = Math.min(4, Math.max(1, Math.round(stepsNumber)));
      return [...randomBelowLines(2 * steps + 1),
        ` ${dirVar} = (${dirVar} + temp1 + ${maxAngle + 1 - steps}) & ${maxAngle}`, ...notStraight, ...hemisphereLines];
    }
    // A value worked out when the program runs: clamped to 1-4, then a random 0 to 2N from 16 steps scaled to 2N+1 values.
    Blockly.BBasic.usesDivMul = true;
    return [` temp2 = ${stepsCode}`, ' if temp2 = 0 then temp2 = 1', ' if temp2 > 4 then temp2 = 4',
      ' temp1 = temp2 * 2 + 1', ' temp1 = (rand & 15) * temp1', ' temp1 = temp1 / 16',
      ` ${dirVar} = (${dirVar} + temp1 + 16 - temp2) & ${maxAngle}`, ...notStraight, ...hemisphereLines];
  };

  const buildEdgeBounce = (block, name, resolveVar, hasFire, hasInertia) => {
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    const visibleRows = effectiveBackgroundRows(config) - (superchipOn(config) ? 1 : 0);
    // The backgrounds do not all have the same rows under DPC+ when they set a pfres: the bottom is worked out from the
    // geometry of the one showing, into temp6.
    const bottomVaries = !!Blockly.BBasic.dpcPlusRowMaxVar;
    if (bottomVaries) Blockly.BBasic.usesDivMul = true;
    const bottomY = bottomVaries ? 'temp6' : 8 + visibleRows * pfRowDivisorFor(config);
    const id = Blockly.BBasic.blockNumbers.next(`edgebounce_${name}`);
    const label = (part) => `_edgebounce_${name}_${id}_${part}`;
    const lines = [];
    const flipX = [];
    const flipY = [];
    if (hasFire) {
      const dirVar = resolveVar(missileFireDirVarName(name));
      const steps = (Blockly.BBasic.missileFire16UsedFor || new Set()).has(name) ? 16 : 8;
      const half = steps / 2;
      if ((Blockly.BBasic.missileFireAnyUsedFor || new Set()).has(name)) {
        // (A full turn of 256: the mirror over a vertical wall is 0 - heading and over a horizontal one 128 - heading, which wrap by themselves.)
        flipX.push(` ${dirVar} = 0 - ${dirVar}`, ...spreadTurnLines(block, name, resolveVar, hasFire));
        flipY.push(` ${dirVar} = 128 - ${dirVar}`, ...spreadTurnLines(block, name, resolveVar, hasFire));
      } else {
        flipX.push(
            ` ${dirVar} = ${steps} - ${dirVar}`,
            ` if ${dirVar} = ${steps} then ${dirVar} = 0`,
            ...spreadTurnLines(block, name, resolveVar, hasFire));
        flipY.push(
            ` if ${dirVar} > ${half} then goto ${label('dirhigh')}`,
            ` ${dirVar} = ${half} - ${dirVar}`,
            ` goto ${label('dirdone')}`,
            `@ ${label('dirhigh')}`,
            ` ${dirVar} = ${steps + half} - ${dirVar}`,
            `@ ${label('dirdone')}`,
            ...spreadTurnLines(block, name, resolveVar, hasFire));
      }
    }
    if (hasInertia) {
      const velocityXVar = resolveVar(inertiaVelocityXVarName(name));
      const velocityYVar = resolveVar(inertiaVelocityYVarName(name));
      if ((Blockly.BBasic.inertiaFineUsedFor || new Set()).has(name)) {
        // 16-bit fixed-point velocity: negate the whole pair (see the stage
        // code in object_bounce below for why "@end" closes the asm block).
        const velocityFracXVar = resolveVar(inertiaVelocityFracXVarName(name));
        const velocityFracYVar = resolveVar(inertiaVelocityFracYVarName(name));
        flipX.push(' asm', ...build16BitNegateAsm(velocityXVar, velocityFracXVar), '@end');
        flipY.push(' asm', ...build16BitNegateAsm(velocityYVar, velocityFracYVar), '@end');
      } else {
        flipX.push(` ${velocityXVar} = 0 - ${velocityXVar}`);
        flipY.push(` ${velocityYVar} = 0 - ${velocityYVar}`);
      }
    }
    if ((Blockly.BBasic.objectGravityUsedFor || new Set()).has(name)) {
      flipY.push(' asm', ...buildGravityBounceAsm(Blockly, name, `_gravkeep_${name}_${id}_`), '@end');
    }
    lines.push(
        ` if ${name}x >= 240 then goto ${label('left')}`,
        ` if ${name}x > 159 then goto ${label('right')}`,
        ` goto ${label('xend')}`,
        `@ ${label('left')}`,
        ` ${name}x = 0`,
        ` goto ${label('flipx')}`,
        `@ ${label('right')}`,
        ` ${name}x = 159`,
        `@ ${label('flipx')}`,
        ...flipX,
        `@ ${label('xend')}`,
        ...(bottomVaries ? [` temp6 = ${Blockly.BBasic.dpcPlusRowMaxVar} + 1`, ` temp6 = temp6 * ${Blockly.BBasic.dpcPlusRowDivVar}`,
          ' temp6 = temp6 + 8'] : []),
        ` if ${name}y >= 240 then goto ${label('top')}`,
        ` if ${name}y < 8 then goto ${label('top')}`,
        ` if ${name}y > ${bottomY} then goto ${label('bottom')}`,
        ` goto ${label('yend')}`,
        `@ ${label('top')}`,
        ` ${name}y = 8`,
        ` goto ${label('flipy')}`,
        `@ ${label('bottom')}`,
        ` ${name}y = ${bottomY}`,
        `@ ${label('flipy')}`,
        ...flipY,
        `@ ${label('yend')}`,
    );
    return lines.join('\n') + '\n';
  };

  // Bounce on a collision, first frame: work out which way to reflect from the
  // playfield pixels around the object instead of guessing. The object's
  // heading gives a horizontal and a vertical direction. Going straight along one
  // axis simply flips that axis. On a diagonal, the pixel next to the object's
  // cell along x and the pixel next to it along y say what was hit: a lit pixel
  // along x is a vertical wall (flip x), a lit pixel along y is a horizontal wall
  // (flip y), and both or neither is a corner (flip both). Calls on the
  // following frames, while the object is still touching the wall, are ignored
  // for a few frames so the reflected object can move away instead of being
  // flipped back (see the stage code below).
  // pfread overwrites temp1 and temp2, so everything kept across a pfread lives
  // in temp3-temp6: temp3/temp4 the object's base cell (column/row), temp5 the
  // heading (bit 0: moving along x, bit 1: that is leftwards, bit 2: moving
  // along y, bit 3: that is upwards) and temp6 the neighboring column/row being
  // checked. No variables.
  const buildPixelReflect = ({Blockly, name, resolveVar, hasFire, hasInertia, uid, sprite = null}) => {
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    const maxRow = Blockly.BBasic.maxRowText(config);
    // Under DPC+ every object's y counts lines, not two-line steps.
    const rowDivisor = Blockly.BBasic.rowDivisorText(config, true);
    Blockly.BBasic.usesDivMul = true;
    const label = (part) => `_bouncepix_${name}_${uid}_${part}`;
    const lab = (part) => `@ ${label(part)}`;
    const isFine = (Blockly.BBasic.inertiaFineUsedFor || new Set()).has(name);
    const isAny = (Blockly.BBasic.missileFireAnyUsedFor || new Set()).has(name);
    // (An any direction heading is looked at as the nearest of 16 directions: the walls it can meet are the ones of those.)
    const is16 = (Blockly.BBasic.missileFire16UsedFor || new Set()).has(name) || isAny;
    const steps = is16 ? 16 : 8;
    const half = steps / 2;
    const lines = [];
    // --- heading, and which axes to flip
    const fireDirVar = hasFire ? resolveVar(missileFireDirVarName(name)) : null;
    // Under DPC+ the coprocessor works the new heading out (function 100 of armprog.c: the same cells in the same order, about 900 cycles less): a Fire
    // heading only, on a playfield with one row height and no scrolling.
    if (!isAny && !sprite && hasFire && !hasInertia && !(Blockly.BBasic.objectGravityUsedFor || new Set()).has(name) && config.kernel === 'dpcplus' && !config.pxe && !Blockly.BBasic.dpcPlusGroupFracVars && !pfScrollColumns(config) &&
        /^(ball|missile)/.test(name) && /^\d+$/.test(String(rowDivisor)) && 256 % Number(rowDivisor) === 0 && /^\d+$/.test(String(maxRow))) {
      ensureArmProgram(Blockly, undefined, 'p');
      Blockly.BBasic.pfBoxArm = true;
      const topLines = /\+ 1$/.test(pfTopY(config, name)) ? [`lda ${name}y`, 'clc', 'adc #1'] : [`lda ${name}y`];
      return [
        ...buildPixArmCall({fn: ARM_FIND_PIXEL_FUNCTION.bounce, read: 1, args: [[`lda ${name}x`], topLines, [`lda ${fireDirVar}`], [`lda #${steps}`], [`lda #${maxRow}`],
          [`lda #${missileBallPfXOffset(config, name)}`], [`lda #${256 / Number(rowDivisor)}`]]}).split('\n'),
        ` ${fireDirVar} = temp3`,
      ];
    }
    if (sprite) lines.push(` temp1 = ${sprite}size & 7`, ' temp2 = 8', ' if temp1 = 5 then temp2 = 16', ' if temp1 = 7 then temp2 = 32');
    const hasGravity = (Blockly.BBasic.objectGravityUsedFor || new Set()).has(name);
    const gravitySpeed = hasGravity ? Blockly.BBasic.superchipRwPairs[objectGravitySpeedVarName(name)] : null;
    const gravityHeading = hasFire && hasGravity;
    const velocityXVar = hasInertia ? resolveVar(inertiaVelocityXVarName(name)) : null;
    const velocityYVar = hasInertia ? resolveVar(inertiaVelocityYVarName(name)) : null;
    const diagonalLines = [
      lab('diagonal'),
      // the object's cell (clamped), stepping back out of it when it is
      // already inside the wall
      ` temp3 = ${pfColumnOf(`${name}x`, missileBallPfXOffset(config, name), config)}`,
      ...Blockly.BBasic.rowOfLineCode(config, 'temp4', pfTopY(config, name), rowDivisor),
      ` if temp3 > ${pfMaxColumn(config)} then temp3 = ${pfMaxColumn(config)}`,
      ` if temp4 > ${maxRow} then temp4 = ${maxRow}`,
      ` if pfread(temp3, temp4) then goto ${label('inside')}`,
      ` goto ${label('base')}`,
      lab('inside'),
      // The pixel before the one the object is on (one step back along its heading) says which way it came in: if only the column changed it came in along x,
      // if only the row did, along y (with two walls touching at their corners the cell behind it along the other axis is on the far side of the wall). That is
      // looked at first; when both changed (or neither) the halfway direction's own guess stands: one that mostly goes along y (bit 4 of the heading) came in along y.
      // (Not for an object with Gravity: its fall speed moves it too, so the step back along the heading is not the way it came in.)
      ...(hasGravity ? [] : [
        ` temp6 = ${name}x`,
        ` if temp5{1} then temp6 = temp6 + 1`,
        ` if !temp5{1} then temp6 = temp6 - 1`,
        ` temp1 = ${pfColumnOf('temp6', missileBallPfXOffset(config, name), config)}`,
        ` if temp1 <> temp3 then temp5 = temp5 | 32`,
        ` temp6 = ${pfTopY(config, name)}`,
        ` if temp5{3} then temp6 = temp6 + 1`,
        ` if !temp5{3} then temp6 = temp6 - 1`,
        ...Blockly.BBasic.rowOfLineCode(config, 'temp6', 'temp6', rowDivisor),
        ` if temp6 <> temp4 then temp5 = temp5 | 64`,
        ` if !temp5{5} then goto ${label('chg_noxc')}`,
        ` if temp5{6} then goto ${label('chg_done')}`,
        ` temp5 = temp5 & 239`,
        ` goto ${label('chg_done')}`,
        lab('chg_noxc'),
        ` if temp5{6} then temp5 = temp5 | 16`,
        lab('chg_done'),
      ]),
      ` if temp5{4} then goto ${label('inside_yfirst')}`,
      // Inside a wall: the base is the cell just outside it, found by stepping back along the axis the object came in on (a Check
      // playfield movement ends the moment a cell is lit, so the object came in on one axis, and stepping back along both would
      // land on the wrong cell beside a wall, which made the bounce turn the wrong way and the object hug the wall).
      // x first: if the cell behind it along x is clear, that is the way in.
      ` temp6 = temp3`,
      ` if temp5{1} then goto ${label('bxplus')}`,
      ` if temp6 > 0 then temp6 = temp6 - 1`,
      ` goto ${label('bxtest')}`,
      lab('bxplus'),
      ` if temp6 < ${pfMaxColumn(config)} then temp6 = temp6 + 1`,
      lab('bxtest'),
      ` if pfread(temp6, temp4) then goto ${label('inside_y')}`,
      ` temp3 = temp6`,
      ` goto ${label('base')}`,
      // Not along x: along y if the cell behind it is clear, else (a corner) along both.
      lab('inside_y'),
      ` temp6 = temp4`,
      ` if temp5{3} then goto ${label('byplus')}`,
      ` if temp6 > 0 then temp6 = temp6 - 1`,
      ` goto ${label('bytest')}`,
      lab('byplus'),
      ` if temp6 < ${maxRow} then temp6 = temp6 + 1`,
      lab('bytest'),
      ` if pfread(temp3, temp6) then goto ${label('inside_both')}`,
      ` temp4 = temp6`,
      ` goto ${label('base')}`,
      lab('inside_both'),
      ` if temp5{1} then goto ${label('bxplus2')}`,
      ` if temp3 > 0 then temp3 = temp3 - 1`,
      ` goto ${label('bxdone2')}`,
      lab('bxplus2'),
      ` if temp3 < ${pfMaxColumn(config)} then temp3 = temp3 + 1`,
      lab('bxdone2'),
      ` temp4 = temp6`,
      ` goto ${label('base')}`,
      // Mostly along y: the cell behind it along y first, then along x, and a corner is behind along both.
      lab('inside_yfirst'),
      ` temp6 = temp4`,
      ` if temp5{3} then goto ${label('yfplus')}`,
      ` if temp6 > 0 then temp6 = temp6 - 1`,
      ` goto ${label('yftest')}`,
      lab('yfplus'),
      ` if temp6 < ${maxRow} then temp6 = temp6 + 1`,
      lab('yftest'),
      ` if pfread(temp3, temp6) then goto ${label('yf_x')}`,
      ` temp4 = temp6`,
      ` goto ${label('base')}`,
      lab('yf_x'),
      ` temp6 = temp3`,
      ` if temp5{1} then goto ${label('yfxplus')}`,
      ` if temp6 > 0 then temp6 = temp6 - 1`,
      ` goto ${label('yfxtest')}`,
      lab('yfxplus'),
      ` if temp6 < ${pfMaxColumn(config)} then temp6 = temp6 + 1`,
      lab('yfxtest'),
      ` if pfread(temp6, temp4) then goto ${label('yf_both')}`,
      ` temp3 = temp6`,
      ` goto ${label('base')}`,
      lab('yf_both'),
      ` temp3 = temp6`,
      ` if temp5{3} then goto ${label('yfbplus')}`,
      ` if temp4 > 0 then temp4 = temp4 - 1`,
      ` goto ${label('base')}`,
      lab('yfbplus'),
      ` if temp4 < ${maxRow} then temp4 = temp4 + 1`,
      lab('base'),
      // A: the pixel next to the base cell along x
      ` temp6 = temp3`,
      ` if temp5{1} then goto ${label('axminus')}`,
      ` if temp6 < ${pfMaxColumn(config)} then temp6 = temp6 + 1`,
      ` goto ${label('axdone')}`,
      lab('axminus'),
      ` if temp6 > 0 then temp6 = temp6 - 1`,
      lab('axdone'),
      ` if pfread(temp6, temp4) then goto ${label('alit')}`,
      // A is clear: B, the pixel next to the base cell along y, decides
      ` temp6 = temp4`,
      ` if temp5{3} then goto ${label('byminus')}`,
      ` if temp6 < ${maxRow} then temp6 = temp6 + 1`,
      ` goto ${label('bydone')}`,
      lab('byminus'),
      ` if temp6 > 0 then temp6 = temp6 - 1`,
      lab('bydone'),
      ` if pfread(temp3, temp6) then goto ${label('flipy')}`,
      ` goto ${label('flipboth')}`,
      // A is lit: a lit B too means a corner
      lab('alit'),
      ` temp6 = temp4`,
      ` if temp5{3} then goto ${label('byminus2')}`,
      ` if temp6 < ${maxRow} then temp6 = temp6 + 1`,
      ` goto ${label('bydone2')}`,
      lab('byminus2'),
      ` if temp6 > 0 then temp6 = temp6 - 1`,
      lab('bydone2'),
      ` if pfread(temp3, temp6) then goto ${label('flipboth')}`,
      ` goto ${label('flipx')}`,
    ];
    if (hasFire) {
      // One table read on the heading instead of a chain of 12 (8 directions) or 20
      // (16) compare lines, or an "on ... goto" with a handler per direction:
      // the entry is 0 for a straight vertical heading (go to the vertical flip),
      // 255 for a straight horizontal one (the horizontal flip), and anything
      // else is a diagonal heading's bits (go on to look at the wall).
      // A heading outside 0..steps-1 (no heading) flips both axes, as before.
      const table = is16 ? DIRECTION16_STEPS : [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
      const entries = table.map(([xStep, yStep]) => (xStep && yStep) ?
        (xStep > 0 ? 1 : 3) | (yStep > 0 ? 4 : 12) | (Math.abs(yStep) === 2 ? 16 : 0) : (xStep ? 255 : 0));
      lines.push(
          ...(isAny ? [] : [` if ${fireDirVar} >= ${steps} then goto ${label('flipboth')}`]),
          ' asm',
          ...(isAny ? [` lda ${fireDirVar}`, ' clc', ' adc #8', ' lsr', ' lsr', ' lsr', ' lsr', ' tax'] : [` ldx ${fireDirVar}`]),
          ` lda ${label('headtab')},x`,
          ` jmp ${label('headgo')}`,
          `@ ${label('headtab')}`,
          ` .byte ${entries.join(',')}`,
          `@ ${label('headgo')}`,
          ' sta temp5',
          '@end',
          // An object with Gravity that is fired straight along x is also falling (or rising): the pixels around it say which wall it met, with the
          // vertical way from the fall speed (down when it is 0: gravity pulls it down), as the diagonal heading's bits would.
          ...(gravityHeading ? [
            ` if temp5 <> 255 then goto ${label('gravdone')}`,
            ' temp5 = 1',
            ` if ${fireDirVar} >= ${isAny ? 128 : half} then temp5 = 3`,
            ` if ${gravitySpeed.read} > 127 then goto ${label('gravup')}`,
            ' temp5 = temp5 | 4',
            ` goto ${label('gravdone')}`,
            lab('gravup'),
            ' temp5 = temp5 | 12',
            lab('gravdone'),
            // A heading that goes up or down and along x, of an object with Gravity: the fall speed moves it too and mostly decides which wall it met (a ball fired
            // up and along x that gravity brings down onto a floor met the floor, not what is above it): its vertical way is the fall speed's, when it has one.
            ' asm',
            '       lda temp5',
            `       beq ${label('gravdone2')}`,
            `       ldx ${gravitySpeed.read}`,
            `       beq ${label('gravdone2')}`,
            '       and #243',
            `       cpx #128`,
            '       bcs ' + label('gravup2'),
            '       ora #4',
            `       bne ${label('gravset2')}`,
            lab('gravup2'),
            '       ora #12',
            lab('gravset2'),
            '       sta temp5',
            lab('gravdone2'),
            '@end',
          ] : []),
          ` if temp5 = 0 then goto ${label('flipy')}`,
          ` if temp5 = 255 then goto ${label('flipx')}`,
          ` goto ${label('diagonal')}`);
    } else {
      lines.push(' temp5 = 0');
      if (hasGravity) {
        lines.push(` temp5 = temp5 | $04`, ` if ${gravitySpeed.read} > 127 then temp5 = temp5 | $0C`);
      }
      if (hasInertia) {
        lines.push(
            ` if ${velocityXVar} > 0 then temp5 = temp5 | $01`,
            ` if ${velocityXVar} > 127 then temp5 = temp5 | $03`,
            ` if ${velocityYVar} > 0 then temp5 = temp5 | $04`,
            ` if ${velocityYVar} > 127 then temp5 = temp5 | $0C`);
      }
      lines.push(
          ` if !temp5{0} then goto ${label('nox')}`,
          ` if !temp5{2} then goto ${label('flipx')}`,
          ` goto ${label('diagonal')}`,
          lab('nox'),
          ` if !temp5{2} then goto ${label('flipboth')}`,
          ` goto ${label('flipy')}`);
    }
    // Off a sprite (see bounceSpriteOf) the playfield cells are not looked at: the object came in by the side of the sprite's box it is least far into, counted
    // on the sides it moves towards (a box it does not overlap along an axis is 0 far into it along that axis: it met that side). The same boxes as the Collided
    // block's box test: x to x + width, y to y + height. A straight heading was turned above, as off the playfield.
    const objectWidth = /^player/.test(name) ? 8 : 2;
    const spriteLines = sprite ? [
      lab('diagonal'),
      ` if temp5{1} then goto ${label('sxleft')}`,
      ` temp3 = ${name}x + ${objectWidth} - ${sprite}x`,
      ` goto ${label('sxdone')}`,
      lab('sxleft'),
      ` temp3 = ${sprite}x + temp2 - ${name}x`,
      lab('sxdone'),
      ' if temp3 > 127 then temp3 = 0',
      ` if temp5{3} then goto ${label('syup')}`,
      ` temp4 = ${name}y + ${name}height - ${sprite}y`,
      ` goto ${label('sydone')}`,
      lab('syup'),
      ` temp4 = ${sprite}y + ${sprite}height - ${name}y`,
      lab('sydone'),
      ' if temp4 > 127 then temp4 = 0',
      ` if temp3 < temp4 then goto ${label('flipx')}`,
      ` if temp4 < temp3 then goto ${label('flipy')}`,
      ` goto ${label('flipboth')}`,
    ] : null;
    lines.push(...(spriteLines || diagonalLines));
    // --- apply the flips
    const fireFlipX = !hasFire ? [] : isAny ? [` ${fireDirVar} = 0 - ${fireDirVar}`] : [
      ` ${fireDirVar} = ${steps} - ${fireDirVar}`,
      ` if ${fireDirVar} = ${steps} then ${fireDirVar} = 0`,
    ];
    const fireFlipY = !hasFire ? [] : isAny ? [` ${fireDirVar} = 128 - ${fireDirVar}`] : [
      ` if ${fireDirVar} > ${half} then goto ${label('dirhigh')}`,
      ` ${fireDirVar} = ${half} - ${fireDirVar}`,
      ` goto ${label('dirdone')}`,
      lab('dirhigh'),
      ` ${fireDirVar} = ${steps + half} - ${fireDirVar}`,
      lab('dirdone'),
    ];
    const fireFlipBoth = !hasFire ? [] : isAny ? [` ${fireDirVar} = ${fireDirVar} + 128`] : [
      ` ${fireDirVar} = ${fireDirVar} + ${half}`,
      ` if ${fireDirVar} >= ${steps} then ${fireDirVar} = ${fireDirVar} - ${steps}`,
    ];
    // The Inertia velocity (Accelerate) is reflected too for an object that also has a Fire heading: both are turned.
    // (The fall speed of an object with Gravity is reflected too, by the flip of y, also when the object is fired: the Fire heading and the fall speed are both
    // turned, and a bounce keeps only part of the fall speed.)
    let keepCount = 0;
    const velocityFlip = (axis) => {
      // (The fall speed of an object with Gravity is turned by the flip of y, fired or not: a bounce keeps only part of it.)
      const gravityFlip = hasGravity && axis === 'y' ? (keepCount++, [' asm', ...buildGravityBounceAsm(Blockly, name, `_gravkeep_${name}_${uid}_${keepCount}_`), '@end']) : [];
      if (!hasInertia) return gravityFlip;
      const intVar = axis === 'x' ? velocityXVar : velocityYVar;
      if (isFine) {
        const fracVar = resolveVar(axis === 'x' ? inertiaVelocityFracXVarName(name) :
          inertiaVelocityFracYVarName(name));
        return [' asm', ...build16BitNegateAsm(intVar, fracVar), '@end', ...gravityFlip];
      }
      return [` ${intVar} = 0 - ${intVar}`, ...gravityFlip];
    };
    lines.push(
        lab('flipx'), ...fireFlipX, ...velocityFlip('x'), ` goto ${label('done')}`,
        lab('flipy'), ...fireFlipY, ...velocityFlip('y'), ` goto ${label('done')}`,
        lab('flipboth'), ...fireFlipBoth, ...velocityFlip('x'), ...velocityFlip('y'),
        lab('done'));
    return lines;
  };

  // The sprite a Bounce block bounces off: the player that a Collided test of the If the block is in (one of its "do" parts) names with the object
  // (also inside an "and"), searched outward through the Ifs it is in. Null when there is none: the Bounce bounces off the playfield.
  const bounceSpriteOf = (block, name) => {
    const inCondition = (condition) => {
      if (!condition) return null;
      if (condition.type === 'collision_get') {
        const first = condition.getFieldValue('VAR0');
        const second = condition.getFieldValue('VAR1');
        if (first === name && /^player([0-9]|1[0-6])$/.test(second)) return second;
        if (second === name && /^player([0-9]|1[0-6])$/.test(first)) return first;
        return null;
      }
      if (condition.type === 'logic_operation' && condition.getFieldValue('OP') === 'AND') {
        return inCondition(condition.getInputTargetBlock('A')) || inCondition(condition.getInputTargetBlock('B'));
      }
      return null;
    };
    for (let node = block; node;) {
      let top = node;
      while (top.getPreviousBlock() && top.getPreviousBlock().getNextBlock() === top) top = top.getPreviousBlock();
      const parent = top.getParent();
      if (!parent) return null;
      if (parent.type === 'controls_if') {
        const input = parent.getInputWithBlock(top);
        const match = input && /^DO(\d+)$/.exec(input.name);
        const found = match ? inCondition(parent.getInputTargetBlock(`IF${match[1]}`)) : null;
        if (found) return found;
      }
      node = parent;
    }
    return null;
  };

  // A Bounce off a sprite of an object with a Fire heading (no Inertia, no Gravity), in assembly: the stage code and the reflect of the bB version in about
  // 150 bytes, one routine per object for all the sprites it bounces off. The Bounce block puts the sprite's x, y, height and size in temp1 to temp4 before the
  // call. Stages as in the playfield version (bits 4-5 of the stage byte: 0 the first frame, 16 and 32 wait, 48 turns the heading at the hit right round).
  // The first frame: a heading straight along y flips y, straight along x flips x, no heading (outside 0 to steps - 1) turns round; a diagonal one flips
  // the axis whose side of the sprite's box the object is least far into, counted on the sides it moves towards (both when the two are the same).
  // spread (the Bounce block's angle range with a number of steps, see spreadTurnLines): {steps, hemisphere}, done here on the first frame after the flip, from a
  // random byte the Bounce block puts in temp5 (one routine for each object, number of steps and half).
  const buildSpriteBounceAsm = (Blockly, name, dirVar, stagePair, spread = null) => {
    const steps = (Blockly.BBasic.missileFire16UsedFor || new Set()).has(name) ? 16 : 8;
    const half = steps / 2;
    const table = steps === 16 ? DIRECTION16_STEPS : [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
    // 0 straight along y, 255 straight along x, else bit 1 left and bit 3 up
    const entries = table.map(([xStep, yStep]) => (xStep && yStep) ? (xStep > 0 ? 1 : 3) | (yStep > 0 ? 4 : 12) : (xStep ? 255 : 0));
    const objectWidth = /^player/.test(name) ? 8 : 2;
    const l = (part) => `_bspr_${name}${spread ? `_r${spread.steps}${spread.hemisphere}` : ''}_${part}`;
    const max = steps - 1;
    // (the test that leaves a heading in the half alone, then the number the heading is taken from to mirror it)
    const halfTest = spread && {
      TOP: [`lda ${dirVar}`, 'clc', `adc #${steps / 4}`, `and #${max}`, `cmp #${half}`, `bcc ${l('done')}`, `lda #${half + steps}`],
      BOTTOM: [`lda ${dirVar}`, 'clc', `adc #${steps / 4}`, `and #${max}`, `cmp #${half}`, `bcs ${l('done')}`, `lda #${half + steps}`],
      LEFT: [`lda ${dirVar}`, `cmp #${half + 1}`, `bcs ${l('done')}`, `lda #${steps}`],
      RIGHT: [`lda ${dirVar}`, `cmp #${half}`, `bcc ${l('done')}`, `lda #${steps}`],
    }[spread.hemisphere];
    const spreadLines = !spread ? [] : [
      // turned by 0 to 2N steps from N back: the random byte over 256 / (2N + 1), by subtracting
      'pla', 'sta temp6', 'ldy #0',
      `@${l('div')}`, `cmp #${Math.ceil(256 / (2 * spread.steps + 1))}`, `bcc ${l('divd')}`, `sbc #${Math.ceil(256 / (2 * spread.steps + 1))}`, 'iny', `bne ${l('div')}`,
      `@${l('divd')}`, 'tya', 'clc', `adc ${dirVar}`, 'clc', `adc #${steps - spread.steps}`, `and #${max}`, `sta ${dirVar}`,
      // never straight up, down, left or right: one step either way (bit 0 of the random byte)
      `and #${steps / 4 - 1}`, `bne ${l('ok')}`, 'lda temp6', 'and #1', 'asl', 'clc', `adc ${dirVar}`, `adc #${max}`, `and #${max}`, `sta ${dirVar}`,
      `@${l('ok')}`,
      // the half it is kept in: a heading in the other half mirrored over the line between the halves
      ...(halfTest ? [...halfTest, 'sec', `sbc ${dirVar}`, `and #${max}`, `sta ${dirVar}`] : []),
    ];
    // (Only the accumulator and Y, and the branches short or by a jmp: the PXE kernel's compiler makes some instructions longer.)
    return [
      'asm',
      `lda ${stagePair.read}`, 'ora #64', `sta ${stagePair.write}`, 'and #48', `beq ${l('s1')}`, 'cmp #48', `bne ${l('s23')}`,
      // the fourth frame: the heading at the hit turned right round
      `lda ${stagePair.read}`, 'and #15', ...(spread ? ['clc', `adc #${half}`, `and #${max}`, `sta ${dirVar}`, `jmp ${l('done')}`] : [`jmp ${l('round')}`]),
      // the second and third: the next stage
      `@${l('s23')}`, `lda ${stagePair.read}`, 'clc', 'adc #16', `sta ${stagePair.write}`, `jmp ${l('done')}`,
      // the first: the heading at the hit kept, and the stage after it
      `@${l('s1')}`, ...(spread ? ['lda temp5', 'pha'] : []), `lda ${dirVar}`, 'and #15', 'ora #80', `sta ${stagePair.write}`,
      `lda ${dirVar}`, `cmp #${steps}`, `bcc ${l('dirok')}`, `jmp ${l('both')}`,
      `@${l('dirok')}`, `ldy ${dirVar}`, `lda ${l('tab')},y`, `bne ${l('notv')}`, `jmp ${l('flipy')}`,
      `@${l('notv')}`, `bpl ${l('diag')}`, `jmp ${l('flipx')}`,
      `@${l('diag')}`, 'sta temp5',
      // the width of the sprite's box (8, 16 at double width, 32 at quad width)
      'lda temp4', 'and #7', 'cmp #5', `bne ${l('w2')}`, 'lda #16', `bne ${l('wset')}`,
      `@${l('w2')}`, 'cmp #7', `bne ${l('w8')}`, 'lda #32', `bne ${l('wset')}`,
      `@${l('w8')}`, 'lda #8', `@${l('wset')}`, 'sta temp4',
      // how far into the box along x (temp6) and along y (A); a box it is not inside along an axis is 0 far
      'lda temp5', 'and #2', `bne ${l('xl')}`, `lda ${name}x`, 'clc', `adc #${objectWidth}`, 'sec', 'sbc temp1', `jmp ${l('xd')}`,
      `@${l('xl')}`, 'lda temp1', 'clc', 'adc temp4', 'sec', `sbc ${name}x`,
      `@${l('xd')}`, `bpl ${l('xp')}`, 'lda #0', `@${l('xp')}`, 'sta temp6',
      'lda temp5', 'and #8', `bne ${l('yu')}`, `lda ${name}y`, 'clc', `adc ${name}height`, 'sec', 'sbc temp2', `jmp ${l('yd')}`,
      `@${l('yu')}`, 'lda temp2', 'clc', 'adc temp3', 'sec', `sbc ${name}y`,
      `@${l('yd')}`, `bpl ${l('yp')}`, 'lda #0', `@${l('yp')}`, 'cmp temp6', `bne ${l('ne')}`, `jmp ${l('both')}`,
      `@${l('ne')}`, `bcs ${l('flipx')}`, `jmp ${l('flipy')}`,
      // flip x: steps - heading (0 stays 0)
      `@${l('flipx')}`, `lda #${steps}`, 'sec', `sbc ${dirVar}`, `cmp #${steps}`, `bne ${l('set')}`, 'lda #0', `beq ${l('set')}`,
      // flip y: half - heading, or steps + half - heading above half
      `@${l('flipy')}`, `lda ${dirVar}`, `cmp #${half + 1}`, `lda #${half}`, `bcc ${l('ysub')}`, `lda #${steps + half}`,
      `@${l('ysub')}`, 'sec', `sbc ${dirVar}`, `jmp ${l('set')}`,
      // both: turned right round
      `@${l('both')}`, `lda ${dirVar}`,
      `@${l('round')}`, 'clc', `adc #${half}`, `cmp #${steps}`, `bcc ${l('set')}`, `sbc #${steps}`,
      `@${l('set')}`, `sta ${dirVar}`, ...spreadLines, `jmp ${l('done')}`,
      `@${l('tab')}`, `.byte ${entries.join(',')}`,
      `@${l('done')}`,
      '@end',
    ].join('\n');
  };

  Blockly.BBasic['object_bounce'] = function(block) {
    const name = block.getFieldValue('OBJECT');
    const resolveVar = (canonicalName) =>
      Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const hasFire = (Blockly.BBasic.missileFireUsedFor || new Set()).has(name);
    const hasInertia = (Blockly.BBasic.inertiaUsedFor || new Set()).has(name);
    if (block.getFieldValue('EDGES') === 'TRUE') {
      return buildEdgeBounce(block, name, resolveVar, hasFire, hasInertia);
    }
    // stageVar/frameVar (and, when used, origDirVar/origVelocityX/Y below)
    // are routed through the Superchip r/w pool now - see
    // reserveMissileBounceDevVars' comment. {read, write} pair either way
    // (that pool's fallback returns the same symbol for both when
    // Superchip is off), so every access below has to pick whichever side
    // matches its position, same as any other reserveDevVarRW consumer.
    const stagePair = Blockly.BBasic.superchipRwPairs[missileBounceStageVarName(name)];
    // The stage code is the same for every Bounce block of an object, so it lives
    // once in a shared subroutine (see stageName below) and the labels are fixed.
    // Bouncing off a sprite (see bounceSpriteOf): the assembly routine (buildSpriteBounceAsm), or with Inertia or Gravity a separate bB reflect and stage code, which look at the box of the sprite instead of the playfield.
    // (A Bounce with a new angle sets the heading itself, so it keeps the playfield stage code it shares with the other Bounce blocks of the object.)
    const bounceSprite = block.getFieldValue('EDGES') === 'TRUE' || block.getFieldValue('MANUAL') === 'TRUE' ? null : bounceSpriteOf(block, name);
    const spriteSuffix = bounceSprite ? `_${bounceSprite}` : '';
    const bounceGravity = (Blockly.BBasic.objectGravityUsedFor || new Set()).has(name);
    const bounceAny = (Blockly.BBasic.missileFireAnyUsedFor || new Set()).has(name);
    if (bounceSprite && hasFire && !hasInertia && !bounceGravity && !bounceAny) {
      // The angle range in the routine when its steps are a number (one worked out at run time is done here, after the call, as before).
      const spreadOn = block.getFieldValue('SPREAD') === 'TRUE';
      const spreadStepsNumber = spreadOn ? literalNumber(Blockly.BBasic.valueToCode(block, 'SPREAD_STEPS', Blockly.BBasic.ORDER_NONE) || '1') : null;
      const spread = spreadStepsNumber === null ? null : {steps: Math.min(4, Math.max(1, Math.round(spreadStepsNumber))), hemisphere: block.getFieldValue('HEMISPHERE') || 'ALL'};
      const routine = `_bouncespr_${name}${spread ? `_r${spread.steps}${spread.hemisphere}` : ''}`;
      if (!Blockly.BBasic.subroutines[routine]) {
        Blockly.BBasic.subroutines[routine] = buildSpriteBounceAsm(Blockly, name, resolveVar(missileFireDirVarName(name)), stagePair, spread);
      }
      const routineSuffix = Blockly.BBasic.bankJumpSuffix(Blockly.BBasic.getCurrentBank(), Blockly.BBasic.getSubroutineBank(routine));
      const turnLines = spread ? [] : spreadTurnLines(block, name, resolveVar, hasFire);
      const skip = turnLines.length ? `_bouncespread_${name}_${Blockly.BBasic.blockNumbers.next(`bouncespread_${name}`)}_skip` : '';
      return [
        ` temp1 = ${bounceSprite}x`, ` temp2 = ${bounceSprite}y`, ` temp3 = ${bounceSprite}height`, ` temp4 = ${bounceSprite}size`,
        ...(spread ? [' temp5 = rand'] : []),
        ` gosub ${routine}${routineSuffix}`,
        ...(turnLines.length ? [` if (${stagePair.read} & 48) <> 16 then goto ${skip}`, ...turnLines, `@ ${skip}`] : []),
      ].join('\n') + '\n';
    }
    const stage1Label = `_bounce_${name}${spriteSuffix}_s1`;
    const stage2Label = `_bounce_${name}${spriteSuffix}_s2`;
    const stage3Label = `_bounce_${name}${spriteSuffix}_s3`;
    const stage4Label = `_bounce_${name}${spriteSuffix}_s4`;
    const doneLabel = `_bounce_${name}${spriteSuffix}_done`;

    const fireLines = {stage1: [], stage2: [], stage4: []};
    if (hasFire) {
      const dirVar = resolveVar(missileFireDirVarName(name));
      const steps = (Blockly.BBasic.missileFire16UsedFor || new Set()).has(name) ? 16 : 8;
      const half = steps / 2;
      // "Exact compass point" (N/E/S/W) is a multiple of steps/4 on this
      // 0..steps-1 scale - equivalently, its low log2(steps/4) bits are all
      // 0. Tested bit-by-bit (var{n} && var{n} ...) instead of a single
      // masked comparison (var & mask = 0) since this codebase has no
      // existing precedent for bitwise "&" mixed with a comparison inside
      // one bB expression, and bit-index reads are already this codebase's
      // established way to test individual bits (see e.g. background.js's
      // fade-flag checks).
      // Only the heading snapshot (for the give-up stage); the reflection itself
      // is buildPixelReflect's.
      // (An any direction heading is kept as the nearest of 16 directions, 4 bits, and given back as that direction turned right round.)
      fireLines.stage1 = bounceAny ? [` temp1 = ${dirVar} + 8`, ' temp1 = temp1 / 16', ` ${stagePair.write} = temp1 | 64`] : [
        ` ${stagePair.write} = (${dirVar} & 15) | 64`,
      ];
      fireLines.stage2 = [];
      fireLines.stage4 = bounceAny ? [` ${dirVar} = ${stagePair.read} & 15`, ` ${dirVar} = ${dirVar} * 16`, ` ${dirVar} = ${dirVar} + 128`] : [
        ` ${dirVar} = ${stagePair.read} & 15`,
        ` ${dirVar} = ${dirVar} + ${half}`,
        ` if ${dirVar} >= ${steps} then ${dirVar} = ${dirVar} - ${steps}`,
      ];
    }

    const inertiaLines = {stage1: [], stage2: [], stage4: []};
    if (hasInertia) {
      const velocityXVar = resolveVar(inertiaVelocityXVarName(name));
      const velocityYVar = resolveVar(inertiaVelocityYVarName(name));
      const origVelocityXPair = Blockly.BBasic.superchipRwPairs[missileBounceOrigVelocityXVarName(name)];
      const origVelocityYPair = Blockly.BBasic.superchipRwPairs[missileBounceOrigVelocityYVarName(name)];
      const isFine = (Blockly.BBasic.inertiaFineUsedFor || new Set()).has(name);
      if (!isFine) {
        inertiaLines.stage1 = [
          ` ${origVelocityXPair.write} = ${velocityXVar}`,
          ` ${origVelocityYPair.write} = ${velocityYVar}`,
        ];
        inertiaLines.stage2 = [];
        inertiaLines.stage4 = [
          ` ${velocityXVar} = 0 - ${origVelocityXPair.read}`,
          ` ${velocityYVar} = 0 - ${origVelocityYPair.read}`,
        ];
      } else {
        // Fine mode: velocity is a 16-bit [velocityXVar:velocityFracXVar]
        // fixed-point pair (see inertiaVelocityFracXVarName's comment) -
        // negating just the whole-pixel byte would leave the fractional
        // byte pointing the wrong way (e.g. -1.75 negated that way gives
        // +2.25, not +1.75), so this always negates the FULL pair via
        // build16BitNegateAsm. RW-pool vars (origVelocityXPair etc) can't
        // take part in a carry chain directly (different physical read/
        // write addresses - see build16BitNegateAsm's comment), so a
        // restore always copies the snapshot into the ordinary velocity
        // vars first, then negates those in place, rather than negating
        // straight out of the snapshot. The fractional snapshot
        // (origVelocityFracXPair etc) is genuinely required, not just a
        // nice-to-have: it's what lets a bounced object keep moving
        // slower than 1px/frame instead of snapping back up to
        // whole-pixel speed on every bounce.
        const velocityFracXVar = resolveVar(inertiaVelocityFracXVarName(name));
        const velocityFracYVar = resolveVar(inertiaVelocityFracYVarName(name));
        const origVelocityFracXPair = Blockly.BBasic.superchipRwPairs[missileBounceOrigVelocityFracXVarName(name)];
        const origVelocityFracYPair = Blockly.BBasic.superchipRwPairs[missileBounceOrigVelocityFracYVarName(name)];
        // "@end" (not a bare "end") to close each asm block here - this
        // whole generator (unlike generateInertiaChecks/build16BitNegateAsm's
        // other callers) is a normal per-block generator, so its return
        // value passes through Blockly.BBasic.normalizeIndents(), which
        // replaces EVERY line's leading whitespace with one fixed indent
        // string, not just adds to it - collapsing "asm"/"end"'s deliberate
        // 1-space-vs-0-space difference into two IDENTICALLY-indented lines.
        // 2600basic's asm-block parser needs "end" strictly less
        // indented than "asm" to recognize it as the close, so an
        // equally-indented "end" gets swallowed as if it were still raw
        // asm content - and everything bB-generated after it, for the rest
        // of the file, keeps being emitted as literal, untranslated text
        // instead of real bBasic, cascading into exactly this shape of
        // failure. "@end" survives normalizeIndents' special-case
        // handling (stripped straight to column 0, same as "@label"
        // definitions), matching the same fix already used for this exact
        // reason in generateRunOnceEdgeReset. Confirmed directly as the
        // real cause of a reported build failure ("Unknown Mnemonic 'sta
        // TextColor'" plus a long cascade, only when Fine mode is on):
        // reproduced via a standalone compile of the user's exact project,
        // and confirmed fixed by this exact change.
        inertiaLines.stage1 = [
          ` ${origVelocityXPair.write} = ${velocityXVar}`,
          ` ${origVelocityFracXPair.write} = ${velocityFracXVar}`,
          ` ${origVelocityYPair.write} = ${velocityYVar}`,
          ` ${origVelocityFracYPair.write} = ${velocityFracYVar}`,
        ];
        inertiaLines.stage2 = [];
        inertiaLines.stage4 = [
          ` ${velocityXVar} = ${origVelocityXPair.read}`,
          ` ${velocityFracXVar} = ${origVelocityFracXPair.read}`,
          ` ${velocityYVar} = ${origVelocityYPair.read}`,
          ` ${velocityFracYVar} = ${origVelocityFracYPair.read}`,
          ' asm',
          ...build16BitNegateAsm(velocityXVar, velocityFracXVar),
          ...build16BitNegateAsm(velocityYVar, velocityFracYVar),
          '@end',
        ];
      }
    }

    // The pixel-reflecting code is long, so it lives once per object in a
    // shared subroutine (relocatable like any other) and each Bounce block
    // just calls it - several Bounce blocks otherwise filled bank 1.
    const reflectName = `_bouncepix_${name}${spriteSuffix}`;
    // Under DPC+ the coprocessor does the whole stage code (function 100 of armprog.c: the same stages and the same reflect), for a Fire heading without Inertia on a
    // playfield with one row height that does not scroll: the 6502 hands it the object's numbers and takes the heading and the stage byte back.
    const bounceConfig = useConfigurationStorage().value || {};
    const bounceRowDivisor = Blockly.BBasic.rowDivisorText(bounceConfig, true);
    const bounceMaxRow = Blockly.BBasic.maxRowText(bounceConfig);
    const bounceDirVar = hasFire ? resolveVar(missileFireDirVarName(name)) : null;
    // The row increment the coprocessor is given (a line * it / 256 is the row): 256 / the lines of a row when that is a whole number, else the one the
    // kernel and the 6502's conversions use for rows of a number of lines that is not a whole number (null when there is none: rows that differ by background).
    const bounceFracInc = Blockly.BBasic.exactRowIncrement(bounceConfig, 1);
    // (Rows a whole number of lines that does not divide 256, 3 or 6 lines: the lines, and the coprocessor divides by them, see rowat in armprog.c.)
    const bounceRowDiv = /^\d+$/.test(String(bounceRowDivisor)) && 256 % Number(bounceRowDivisor) !== 0 && Number(bounceRowDivisor) < 256 && bounceFracInc === null;
    const bounceRowInc = /^\d+$/.test(String(bounceRowDivisor)) && 256 % Number(bounceRowDivisor) === 0 ? 256 / Number(bounceRowDivisor) :
      bounceRowDiv ? Number(bounceRowDivisor) : (typeof bounceFracInc === 'number' ? bounceFracInc : null);
    const bounceArm = !bounceAny && !bounceSprite && hasFire && !hasInertia && bounceConfig.kernel === 'dpcplus' && !bounceConfig.pxe && !Blockly.BBasic.dpcPlusGroupFracVars &&
      !pfScrollColumns(bounceConfig) && /^(ball|missile)/.test(name) && bounceRowInc !== null &&
      /^\d+$/.test(String(bounceMaxRow)) && /^[A-Za-z_]\w*$/.test(String(bounceDirVar)) && /^[A-Za-z_]\w*$/.test(String(stagePair.read)) &&
      /^[A-Za-z_]\w*$/.test(String(stagePair.write));
    const armGravity = bounceArm && (Blockly.BBasic.objectGravityUsedFor || new Set()).has(name) ? Blockly.BBasic.superchipRwPairs[objectGravitySpeedVarName(name)] : null;
    if (bounceArm) ensureArmProgram(Blockly, undefined, 'p');
    if (bounceArm) Blockly.BBasic.pfBoxArm = true;
    if (!bounceArm && !Blockly.BBasic.subroutines[reflectName]) {
      Blockly.BBasic.subroutines[reflectName] =
        buildPixelReflect({Blockly, name, resolveVar, hasFire, hasInertia, uid: bounceSprite ? `s_${bounceSprite}` : 'shared', sprite: bounceSprite})
            .map((line) => line.replace(/^ /, '')).join('\n');
    }
    // The stage subroutine can sit in a different bank than the Bounce block
    // calling it, so its call into the reflect routine is tagged relative to
    // the bank it is in (see stageBody below).
    const stageName = `_bouncestage_${name}${spriteSuffix}`;

    // Optional "new angle": replaces the reflected heading of a fired object on
    // the first frame of the bounce (clamped to the valid range).
    const manualAngleLines = [];
    const angleCode = block.getFieldValue('MANUAL') === 'TRUE' ?
      Blockly.BBasic.valueToCode(block, 'ANGLE', Blockly.BBasic.ORDER_NONE) : '';
    if (hasFire && angleCode) {
      const dirVar = resolveVar(missileFireDirVarName(name));
      const maxAngle = bounceAny ? 255 : (Blockly.BBasic.missileFire16UsedFor || new Set()).has(name) ? 15 : 7;
      const angleNumber = literalNumber(angleCode);
      if (angleNumber !== null) {
        manualAngleLines.push(` ${dirVar} = ${Math.min(angleNumber, maxAngle)}`);
      } else if (bounceAny) {
        manualAngleLines.push(` ${dirVar} = ${angleCode}`);
      } else {
        manualAngleLines.push(
            ` ${dirVar} = ${angleCode}`,
            ` if ${dirVar} > ${maxAngle} then ${dirVar} = ${maxAngle}`);
      }
    }

    // Optional random spread: turns the heading by 0 to N steps either way. Not worked out at all while its checkbox is off. With a manual angle it
    // follows that angle on every call (which sets it again each time); otherwise it runs on the first frame of the bounce only, so a bounce that
    // lasts a few frames is not turned again each frame.
    const spreadLines = [];
    const turn = spreadTurnLines(block, name, resolveVar, hasFire);
    if (turn.length) {
      if (manualAngleLines.length) spreadLines.push(...turn);
      else {
        const skip = `_bouncespread_${name}_${Blockly.BBasic.blockNumbers.next(`bouncespread_${name}`)}_skip`;
        spreadLines.push(` if (${stagePair.read} & 48) <> 16 then goto ${skip}`, ...turn, `@ ${skip}`);
      }
    }

    // With a Find playfield pixel collided with block of the object right after it (see bounceFindArgs in generators/bbasic/background.js): one call of the
    // coprocessor every frame does both (function 101 of armprog.c: bouncepix, every stage of it, then findpixel with the heading the bounce started from, the
    // one the Find block takes while a bounce goes on), in place of the stage code below and the Find block's call; one bank switch and one call less.
    const bounceSteps = (Blockly.BBasic.missileFire16UsedFor || new Set()).has(name) ? 16 : 8;
    const bounceFind = bounceArm && Blockly.BBasic.bounceFindArgs ? Blockly.BBasic.bounceFindArgs(block, name, bounceSteps === 16) : null;
    // (Only when the numbers the two share are the same: the x, the directions, the last row, the column offset and the row increment.)
    const sharedFindArgs = bounceFind && [bounceFind.args[0], bounceFind.args[5], bounceFind.args[6], bounceFind.args[7], bounceFind.args[8]].map((lines) => lines.join(' '));
    const sharedBounceArgs = [`lda ${name}x`, `lda #${bounceSteps | (bounceRowDiv ? 128 : 0)}`, `lda #${bounceMaxRow}`,
      `lda #${missileBallPfXOffset(bounceConfig, name)}`, `lda #${bounceRowInc & 255}`];
    if (bounceFind && sharedFindArgs.every((text, i) => text === sharedBounceArgs[i])) {
      Blockly.BBasic.bounceFindMerged.add(bounceFind.block.id);
      const findName = `_bouncefind_${name}`;
      if (!Blockly.BBasic.subroutines[findName]) {
        const topText = pfTopY(bounceConfig, name);
        const topLines = /\+ 1$/.test(topText) ? [`lda ${name}y`, 'clc', 'adc #1'] : /- 1$/.test(topText) ? [`lda ${name}y`, 'sec', 'sbc #1'] : [`lda ${name}y`];
        const callLines = buildPixArmCall({fn: ARM_FIND_PIXEL_FUNCTION.bounceFind, after: [bounceDirVar, stagePair.write, bounceFind.col.write, bounceFind.row.write],
          args: [[`lda ${name}x`], topLines, [`lda ${bounceDirVar}`], [`lda #${bounceSteps | (bounceRowDiv ? 128 : 0)}`], [`lda #${bounceMaxRow}`],
            [`lda #${missileBallPfXOffset(bounceConfig, name)}`], [`lda #${bounceRowInc & 255}`], [`lda ${stagePair.read}`],
            ...(armGravity ? [['lda #1'], [`lda ${armGravity.read}`]] : [['lda #0'], ['lda #0']]),
            // (The Find block's top line, height and size bits.)
            bounceFind.args[1], bounceFind.args[2], bounceFind.args[3]]}).split('\n').slice(1, -1);
        // (From the second frame of the bounce on, the same collision: the 6502 does the stage as the stage code below does, and nothing new was hit, the column
        // and the row 255, without the coprocessor's call; asked 2026-11-22.)
        const sl = (part) => `_bouncefind_${name}_${part}`;
        Blockly.BBasic.subroutines[findName] = [
          'asm',
          `lda ${stagePair.read}`, 'and #48', `beq ${sl('call')}`, 'cmp #48', `beq ${sl('back')}`,
          `lda ${stagePair.read}`, 'clc', 'adc #16', 'ora #64', `sta ${stagePair.write}`, `jmp ${sl('same')}`,
          `@${sl('back')}`,
          `lda ${stagePair.read}`, 'and #15', 'clc', `adc #${bounceSteps / 2}`, `cmp #${bounceSteps}`, `bcc ${sl('turned')}`, `sbc #${bounceSteps}`, `@${sl('turned')}`, `sta ${bounceDirVar}`,
          `lda ${stagePair.read}`, 'ora #112', `sta ${stagePair.write}`,
          `@${sl('same')}`,
          'lda #255', `sta ${bounceFind.col.write}`, `sta ${bounceFind.row.write}`, `jmp ${sl('end')}`,
          `@${sl('call')}`,
          ...callLines,
          ...(armGravity ? [`lda ${stagePair.read}`, `bpl _bouncefind_${name}_nograv`, 'and #127', `sta ${stagePair.write}`,
            ...buildGravityBounceAsm(Blockly, name, `_gravkeep_${name}_armf_`, '@'), `@_bouncefind_${name}_nograv`] : []),
          `@${sl('end')}`,
          '@end',
        ].join('\n');
      }
      const findSuffix = Blockly.BBasic.bankJumpSuffix(Blockly.BBasic.getCurrentBank(), Blockly.BBasic.getSubroutineBank(findName));
      return [` gosub ${findName}${findSuffix}`, ...manualAngleLines, ...spreadLines].join('\n') + '\n';
    }
    // Reached by every Bounce block through a gosub, not repeated in each one.
    // The stage code (tag: a part of its labels, for a copy of it in a Bounce and Find routine, see below; from: the routine it is in, for the bank of its call).
    const armStageBody = (tag) => {
      const topText = pfTopY(bounceConfig, name);
      const topLines = /\+ 1$/.test(topText) ? [`lda ${name}y`, 'clc', 'adc #1'] : /- 1$/.test(topText) ? [`lda ${name}y`, 'sec', 'sbc #1'] : [`lda ${name}y`];
      const steps = (Blockly.BBasic.missileFire16UsedFor || new Set()).has(name) ? 16 : 8;
      const label = (part) => `_bouncestage_${name}${tag}_${part}`;
      // (The call's lines without their asm and @end: the heading and the stage byte it gives back go straight to their bytes.)
      const callLines = buildPixArmCall({fn: ARM_FIND_PIXEL_FUNCTION.bounce, after: [bounceDirVar, stagePair.write], args: [[`lda ${name}x`], topLines, [`lda ${bounceDirVar}`],
        [`lda #${steps | (bounceRowDiv ? 128 : 0)}`], [`lda #${bounceMaxRow}`],
        [`lda #${missileBallPfXOffset(bounceConfig, name)}`], [`lda #${bounceRowInc & 255}`], [`lda ${stagePair.read}`],
        ...(armGravity ? [['lda #1'], [`lda ${armGravity.read}`]] : [['lda #0']])]}).split('\n').slice(1, -1);
      return [
        'asm',
        // Only the first frame of a bounce (stage 0, bits 4 and 5) looks at the playfield, on the coprocessor. The next ones are done here, as bouncepix in
        // armprog.c does them (about 25 cycles, where the call takes about 100): the second and third only go on to the next stage, with the mark of a Bounce frame
        // (bit 6) set and the heading kept; the fourth turns the heading the bounce started from (the low 4 bits) right round.
        `lda ${stagePair.read}`, 'and #48', `beq ${label('call')}`, 'cmp #48', `beq ${label('back')}`,
        // (The stage is 1 or 2 here: 16 more is the next one, with no carry out of bits 4 and 5.)
        `lda ${stagePair.read}`, 'clc', 'adc #16', 'ora #64', `sta ${stagePair.write}`, `jmp ${label('after')}`,
        `@${label('back')}`,
        `lda ${stagePair.read}`, 'and #15', 'clc', `adc #${steps / 2}`, `cmp #${steps}`, `bcc ${label('turned')}`, `sbc #${steps}`, `@${label('turned')}`, `sta ${bounceDirVar}`,
        `lda ${stagePair.read}`, 'ora #112', `sta ${stagePair.write}`, `jmp ${label('after')}`,
        `@${label('call')}`,
        ...callLines,
        `@${label('after')}`,
        // The coprocessor turned the vertical way of an object with Gravity (bit 7 of the stage byte): its fall speed is bounced here.
        ...(armGravity ? [`lda ${stagePair.read}`, `bpl _bouncestage_${name}${tag}_nograv`, 'and #127', `sta ${stagePair.write}`,
          ...buildGravityBounceAsm(Blockly, name, `_gravkeep_${name}${tag}_arm_`, '@'), `@_bouncestage_${name}${tag}_nograv`] : []),
        '@end',
      ].join('\n');
    };
    const stageBody = (tag, from) => {
      const [s1, s2, s3, s4, done] = [stage1Label, stage2Label, stage3Label, stage4Label, doneLabel].map((label) => label.replace(/_(s\d|done)$/, `${tag}_$1`));
      const call = [` gosub ${reflectName}${Blockly.BBasic.bankJumpSuffix(Blockly.BBasic.getSubroutineBank(from), Blockly.BBasic.getSubroutineBank(reflectName))}`];
      return [
        // "Still the same collision, one frame later" check - frameVar is
        // advanced to what it'd need to equal for a genuine one-frame gap
        // FIRST, compared, THEN overwritten with the real framecounter value
        // for next time - byte-wrapping (0/255 rollover) falls out of this
        // correctly for free, no special case needed.
        ` temp6 = ${stagePair.read} & 48`,
        // Mark this frame as a Bounce frame (see generateBounceStageChecks).
        ` ${stagePair.write} = ${stagePair.read} | 64`,
        ` if temp6 = 0 then goto ${s1}`,
        ` if temp6 = 16 then goto ${s2}`,
        ` if temp6 = 32 then goto ${s3}`,
        ` goto ${s4}`,
        `@ ${s1}`,
        ...fireLines.stage1,
        ...inertiaLines.stage1,
        ...call,
        ` ${stagePair.write} = (${stagePair.read} & 207) | 16`,
        ` goto ${done}`,
        `@ ${s2}`,
        ...fireLines.stage2,
        ...inertiaLines.stage2,
        ` ${stagePair.write} = (${stagePair.read} & 207) | 32`,
        ` goto ${done}`,
        // Combat's deliberate "do nothing" grace frame (MxPFcount=$02) -
        // gives the object one more frame to clear the wall on stage 2's
        // heading before stage 4 gives up on it.
        `@ ${s3}`,
        ` ${stagePair.write} = (${stagePair.read} & 207) | 48`,
        ` goto ${done}`,
        `@ ${s4}`,
        ...fireLines.stage4,
        ...inertiaLines.stage4,
        ` ${stagePair.write} = (${stagePair.read} & 207) | 48`,
        `@ ${done}`,
      ].map((line) => line.replace(/^ /, '')).join('\n');
    };
    // With a Find playfield pixel collided with block of the object right after it (see bounceFindOf in generators/bbasic/background.js), on any kernel and for any
    // object (one the coprocessor does in one call is above): one routine has the stage code and then calls the finder, with the Find block's direction worked out
    // between them, so the block makes one call (and one bank switch) where it made two. The routines of the pairs with the same direction are one.
    const bounceFindNext = Blockly.BBasic.bounceFindOf ? Blockly.BBasic.bounceFindOf(block, name) : null;
    if (bounceFindNext) {
      Blockly.BBasic.bounceFindMerged.add(bounceFindNext.block.id);
      const {name: findName, pre, post} = Blockly.BBasic.findPixelCallParts(bounceFindNext.block);
      const key = `${name}|${findName}|${bounceFindNext.fireAngle ? 'fire' : Blockly.BBasic.valueToCode(bounceFindNext.block, 'DIRECTION', Blockly.BBasic.ORDER_NONE)}`;
      const routines = Blockly.BBasic.bounceFindRoutines || (Blockly.BBasic.bounceFindRoutines = new Map());
      if (!routines.has(key)) routines.set(key, `_bouncefind_${name}_${routines.size + 1}`);
      const routine = routines.get(key);
      if (!Blockly.BBasic.subroutines[routine]) {
        const inner = (target) => Blockly.BBasic.bankJumpSuffix(Blockly.BBasic.getSubroutineBank(routine), Blockly.BBasic.getSubroutineBank(target));
        // (The stage code is in it, not called: a call more would take two more bytes of the stack, which has only ten on DPC+.)
        const tag = `_m${routines.size}`;
        Blockly.BBasic.subroutines[routine] = [bounceArm ? armStageBody(tag) : stageBody(tag, routine), ...pre, `gosub ${findName}${inner(findName)}`, ...post].join('\n');
      }
      const routineSuffix = Blockly.BBasic.bankJumpSuffix(Blockly.BBasic.getCurrentBank(), Blockly.BBasic.getSubroutineBank(routine));
      return [` gosub ${routine}${routineSuffix}`, ...manualAngleLines, ...spreadLines].join('\n') + '\n';
    }

    if (!Blockly.BBasic.subroutines[stageName]) Blockly.BBasic.subroutines[stageName] = bounceArm ? armStageBody('') : stageBody('', stageName);
    const stageSuffix = Blockly.BBasic.bankJumpSuffix(Blockly.BBasic.getCurrentBank(), Blockly.BBasic.getSubroutineBank(stageName));
    return [
      ` gosub ${stageName}${stageSuffix}`,
      // Set on every call, not just the first frame: while the object is still
      // touching what it hit, the give-up stage above would otherwise turn it
      // back around and replace this angle.
      ...manualAngleLines,
      ...spreadLines,
    ].join('\n') + '\n';
  };

  // Bit 2 of CTRLPF. Set through the bit-index syntax on the CTRLPF RAM
  // shadow (see reserveCtrlpfShadowDevVar's  comment - real CTRLPF can't
  // be safely read back), not a full assignment, so it doesn't clobber the
  // other bits sprite_ball_set already packs into the shadow (reflection,
  // ball width) - then flushed to the real CTRLPF right after.
  Blockly.BBasic['sprite_priority_set'] = function(block) {
    const value = block.getFieldValue('VALUE');
    const shadowVar = Blockly.BBasic.nameDB_.getName(ctrlpfShadowVarName(),
        Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    return `${shadowVar}{2} = ${value}\n` +
        `CTRLPF = ${shadowVar}\n`;
  };

  // Player 0/1's color fade trigger - same shared mechanism as Background's
  // "Fade color to" (see emitColorFadeTrigger in generators/bbasic/
  // background.js), just targeting player0realcolor/player1realcolor
  // (whichever the VAR dropdown picked) instead of COLUBK/COLUPF. This is
  // set up by background.js's  init(), which always runs before this file's
  // (see the registration order in generators/bbasic.js), so
  // Blockly.BBasic.emitColorFadeTrigger already exists by the time this runs.
  Blockly.BBasic['sprite_player_fade_to'] = function(block) {
    const rawVar = block.getFieldValue('VAR');
    const color = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_NONE) || '0';
    const frames = Blockly.BBasic.valueToCode(block, 'FRAMES', Blockly.BBasic.ORDER_NONE) || '1';
    // A DPC+ player is colored by a ROM table per color, so the target of a fade is noted (see colorSectionFor in
    // generators/bbasic.js); a target worked out while the game runs can not be shown.
    const literal = /^\s*(?:\$([0-9a-fA-F]{1,2})|(\d+))\s*$/.exec(color);
    const owner = rawVar.replace('realcolor', '');
    const fades = Blockly.BBasic.dpcPlusPlayerFades;
    if (literal && fades) {
      const byte = literal[1] ? parseInt(literal[1], 16) : Number(literal[2]);
      if (byte >= 0 && byte <= 255) (fades[owner] = fades[owner] || new Set()).add(byte & 0xFE);
    }
    return colorOverrideLines(Blockly, owner) + Blockly.BBasic.emitColorFadeTrigger(rawVar, color, frames);
  };

  // Player 0/1's  fade-finished watch - same shared mechanism as
  // Background's "When ... color has finished fading" (see
  // emitFadeFinishedWatch in generators/bbasic/background.js).
  Blockly.BBasic['sprite_player_fade_finished'] = function(block) {
    return Blockly.BBasic.emitFadeFinishedWatch(block, block.getFieldValue('VAR'));
  };

  // Player 0/1's  "animation has finished" watch - same check-and-clear
  // shape as emitFadeFinishedWatch (generators/bbasic/background.js), just
  // reading playerNsize{5} (a literal, not resolved through nameDB_ - a
  // real fixed kernel variable this app already writes directly in
  // bbasic.js's processAnimation, same as the pause bit sprite_player_
  // animation_playback's generator reads/writes) instead of
  // fadeFlagsVarName's dev var. No watches.has(...) guard needed here
  // (unlike emitFadeFinishedWatch) - this IS the one and only watch block
  // for this bit, so if it exists in the workspace at all, it's watching.
  Blockly.BBasic['sprite_player_animation_finished'] = function(block) {
    const name = playerNameOfValue(block.getFieldValue('PLAYER'));
    const code = Blockly.BBasic.statementToCode(block, 'DO').trim();
    const flagBit = `${name}size{5}`;
    const blockNumber = Blockly.BBasic.blockNumbers.next();
    const labelEnd = `_animfin_${blockNumber}_end`;
    return '\n' +
      [
        `if !${flagBit} then goto ${labelEnd}`,
        `${flagBit} = 0`,
        code,
        `@ ${labelEnd}`,
      ].join('\n') +
      '\n';
  };

  // Plain boolean read of the active bit - same shape as background_fade_
  // active's  generator (see generators/bbasic/background.js).
  Blockly.BBasic['sprite_player_fade_active'] = function(block) {
    const rawVar = block.getFieldValue('VAR');
    const resolveVar = (canonicalName) =>
      Blockly.BBasic.nameDB_.getName(canonicalName, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    const activeBit = `${resolveVar(fadeFlagsVarName(rawVar))}{${fadeActiveBit(rawVar)}}`;
    return [activeBit, Blockly.BBasic.ORDER_ATOMIC];
  };
};
