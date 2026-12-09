'use strict';

import {findSoundEffectById, processSoundEffectsStorageDefaults} from '../../blocks/soundfx';
import {useConfigurationStorage,
  useSoundEffectsStorage} from '../../hooks/project';
import {buildEnvelopeCurve, clampEnvelopeStages} from '../../utils/envelope';
import {buildPitchTable, buildDpcPitchOffsets, pitchTableByFramesLeft} from '../../utils/pitch-table';
import {buildVolumeStaircase} from '../../utils/staircase';
import {chipNoteRegister, isChipChannel} from './dpcplus-audio';
import {settingsForChannel} from '../../utils/chip-settings';

// The DIM toggle's default percentage, used until the user picks a value
// on the slider next to it.
export const DEFAULT_DIM_PERCENT = 25;

// A sound's volume at the DIM percentage. The Sound and Music tabs' previews use it; the
// emulator scales its output by the same percentage (public/index.html's
// playGopher2600AudioChunk), and the compiled ROM always keeps the full volume.
export const dimVolume = (audv, percent) =>
  Math.round(Number(audv) * (Number(percent) / 100));

// 255 is never a real envelope-config INDEX (a project has at most 255 distinct volume shapes, numbered 0 to 254 - see
// registerEnvelopeConfig below), so it is the "this channel's current sound has no envelope" value: seeing it lets the per-frame check
// (generateEnvelopeChecks) leave AUDV alone for ordinary, non-enveloped sounds sharing the same channel. Exported so
// generators/bbasic/music.js's  envelope-change marker can use the exact same value for "envelope off" on a music channel.
export const NO_ENVELOPE_SENTINEL = 255;

// Whether ANY sound effect preset on the SoundFX tab has its envelope
// enabled - checked directly against the tab's  stored data, rather than
// a flag set as a side effect of visiting some block during code
// generation, since block visitation order can't be relied on to see an
// envelope-enabled preset's  block before a plain one that happens to
// share its channel (see the per-sound-effect call site below, which needs
// this same answer for EVERY soundfx_play block, envelope-enabled or not,
// regardless of which one Blockly happens to generate first). Exported so
// generators/bbasic.js's  init() can gate the per-channel envelope-stage
// dev vars on the exact same condition.
export const anySoundEffectHasEnvelope = () => {
  try {
    // Muted soundfx_play calls never write a nonzero AUDV in the first
    // place (see the early return below), so there's nothing left for the
    // envelope system to ever act on - false here removes its  dev vars
    // and per-frame check from the compiled ROM too, not just the sounds
    // themselves.
    const configurationStorage = useConfigurationStorage();
    if (((configurationStorage && configurationStorage.value) || {}).muteAllAudio) return false;
    const data = processSoundEffectsStorageDefaults(useSoundEffectsStorage());
    // (Either chip's settings count: which chip plays a sound is known where it is played.)
    return data.soundEffects.some((soundEffect) => !!(soundEffect.envelope || soundEffect.staircase ||
      (soundEffect.arm && (soundEffect.arm.envelope || soundEffect.arm.staircase))));
  } catch (e) {
    return false;
  }
};

// Same idea, but for one SPECIFIC channel - unlike anySoundEffectHasEnvelope
// above (deliberately "any preset, anywhere," since that's what decides
// whether the shared envelopeConfig byte/per-frame check/data tables need to
// exist in the ROM AT ALL), this is for generators/bbasic.js's
// envelopeStage0/envelopeStage1 reservation, which needs to know PER CHANNEL
// whether it's actually needed. CHANNEL is a fixed dropdown field on
// soundfx_play (not a runtime expression - see blocks/soundfx.js), so which
// channel each trigger targets is fully known at compile time, the same way
// resolveProjectMusic's  per-channel channelHasEnvelope already is for
// Music tracks - this only differs by also requiring the block to actually
// reference a preset with Envelope on, not just exist.
export const soundEffectChannelHasEnvelope = (workspace, channel) => {
  try {
    const configurationStorage = useConfigurationStorage();
    if (((configurationStorage && configurationStorage.value) || {}).muteAllAudio) return false;
    const data = processSoundEffectsStorageDefaults(useSoundEffectsStorage());
    // A channel the DPC+ chip plays has the settings the chip has of a sound (see utils/chip-settings.js).
    const config = (configurationStorage && configurationStorage.value) || {};
    const chipChannel = config.kernel === 'dpcplus' && config.enableDpcPlusAudio !== false && isChipChannel(channel);
    return workspace.getAllBlocks(false).some((block) =>
      block.type === 'soundfx_play' && block.isEnabled() &&
      `${block.getFieldValue('CHANNEL')}` === `${channel}` &&
      data.soundEffects.some((card) => {
        const soundEffect = settingsForChannel(card, chipChannel);
        return `${soundEffect.id}` === `${block.getFieldValue('SOUNDFX')}` && !!(soundEffect.envelope || soundEffect.staircase);
      }));
  } catch (e) {
    return false;
  }
};

// Every DISTINCT (attack, decay, release, decayEndPercent,
// releaseStartPercent, peakVolume) envelope shape actually used anywhere in
// the project - one-shot sound
// effects (soundfx_play below) AND Music-tab notes (see
// generators/bbasic/music.js's  call site) both register into this same
// pool, so two different presets/notes that happen to resolve to the exact
// same clamped shape only ever cost ONE pair of data tables. Module-level
// (not Blockly.BBasic state) specifically so music.js's  note-flattening
// functions - which don't have Blockly in scope, several call layers away
// from anything that does - can register configs without threading it
// through every intermediate function signature. Reset per compile by
// resetEnvelopeConfigs, called from generators/bbasic.js's  init().
let envelopeConfigs = new Map();
// The shapes' tables laid one after the other in one table (see envelopeFlatOn): where the next one starts, and whether they no longer
// fit in the 256 places a one byte position can reach.
let envelopeFlatNext = 0;
let envelopeFlatOverflow = false;
export const resetEnvelopeConfigs = () => {
  envelopeConfigs = new Map();
  envelopeFlatNext = 0;
  envelopeFlatOverflow = false;
};
export const envelopeFlatOverflowed = () => envelopeFlatOverflow;
// Whether the channels count down through one table holding every shape (the position a channel is at is its one variable, so it needs
// no shape number and no choosing of the shape's table) instead of a countdown and a shape number for each channel. Used when all the
// shapes together fit in 256 bytes; the build is generated again without it when they do not (see workspaceToCode).
let envelopeFlatDisabled = false;
export const setEnvelopeFlatDisabled = (disabled) => {
  envelopeFlatDisabled = disabled;
};
export const envelopeFlatOn = () => !envelopeFlatDisabled;
// Where a channel's countdown starts for a shape: the end of its part of the table (0, nothing to play, for a shape with no frames).
export const envelopeStartPosition = (config) => (config.envelopeLength ? config.flatBase + config.envelopeLength : 0);

// Builds (and registers, deduped - see registerEnvelopeConfig below) the
// one data table one distinct envelope SHAPE needs. Unlike before
// `loopSustain` existed, attack/decay/sustainLength/release here are the
// RAW, unclamped values straight from the instrument preset, not already
// clamped to this specific play's duration - clamping now happens INSIDE
// this function (via clampEnvelopeStages/buildEnvelopeCurve, both passed
// the real totalFrames and loopSustain directly) rather than by the caller
// beforehand, so that buildEnvelopeCurve's Sustain-loop logic can still
// tell "the length the preset configured" apart from "the length Sustain
// actually got extended to" - a distinction a caller that pre-clamped
// before calling this would otherwise erase. The dedup key (see
// registerEnvelopeConfig below) includes totalFrames and loopSustain for
// exactly that reason - this function's result now genuinely depends on
// them, not just on the four stage shapes.
//
// A SINGLE combined table spanning attack+decay+sustain+release together
// (not split attack/decay vs. release the way this used to be, back when
// Sustain had no length and Release always ended exactly on the
// sound/note's last frame - that split let Release reuse
// channnel{N}duration directly as its countdown, needing no table
// entries for the Sustain gap at all). Now that Sustain has a real,
// independent length and Release starts right after it instead of at a
// fixed end point, there's no longer a "remaining time until the note ends"
// value that reliably marks Release's position - so this folds
// everything into ONE table read by ONE countdown instead, costing one real
// byte per Sustain frame it didn't used to need, in exchange for a simpler
// single-countdown runtime mechanism (see generateEnvelopeChecks below).
//
// Deliberately built REVERSED, indexed by a live COUNTDOWN value rather
// than by elapsed-frames-since-start, so the per-frame check never needs a
// runtime subtraction: table[k] for k=1..envelopeLength holds the value at
// elapsed frame (envelopeLength-k) - a per-channel countdown var is set to
// envelopeLength when the sound starts and decremented every frame, so it
// can index this table DIRECTLY every frame it's nonzero. Index 0 is unused
// padding (the countdown value that means "envelope is over", never
// actually read - AUDV just stays wherever the last real write left it,
// same "leave it alone" convention Sustain's gap already relied on).
const buildEnvelopeConfigTables = ({attack, decay, sustainLength, release, decayEndPercent, releaseStartPercent,
  peakVolume, totalFrames, loopSustain, staircase = null, attackEndPercent = 100}) => {
  // A staircase volume is a table of the volume of each frame, used as it is.
  if (staircase) {
    return {envelopeLength: staircase.length, envelopeTable: [0, ...staircase.slice().reverse()]};
  }
  const {attack: a, decay: d, sustainLength: s, release: r} =
    clampEnvelopeStages({attack, decay, sustainLength, release, totalFrames, loopSustain});
  const envelopeLength = a + d + s + r;
  const curve = buildEnvelopeCurve({
    attack, decay, decayEndPercent, sustainLength, releaseStartPercent, release, peakVolume, totalFrames,
    loopSustain, attackEndPercent,
  });
  const envelopeTable = envelopeLength ?
    Array.from({length: envelopeLength + 1}, (_, k) => k === 0 ? 0 : curve[envelopeLength - k]) : null;
  return {envelopeLength, envelopeTable};
};

// Registers (deduped by exact clamped shape) one envelope config into the
// shared pool above, returning its project-wide index (0-based, a byte per
// channel - see soundfx_play below/generateEnvelopeChecks).
// Index 0-254 only - 255 is NO_ENVELOPE_SENTINEL, reserved - so a project
// mixing enough distinct (attack, decay, release, sustain, peakVolume)
// shapes across every Sound Effect AND Music instrument combined (Music
// notes register one PER DISTINCT VOLUME they're played at on a given
// instrument - see music.js's  eventsToPages - so this is far easier to
// hit than it ever was with Sound Effects alone) would otherwise silently
// wrap/collide in that byte, corrupting playback for whichever
// sound loses the collision. Caught here instead, at compile time.
export const registerEnvelopeConfig = ({attack, decay, sustainLength, release, decayEndPercent, releaseStartPercent,
  peakVolume, totalFrames, loopSustain = false, staircase = null, attackEndPercent = 100}) => {
  const key = staircase ? `staircase:${staircase.join(',')}` : `${attack}:${decay}:${sustainLength}:${release}:${decayEndPercent}:` +
    `${releaseStartPercent}:${peakVolume}:${totalFrames}:${loopSustain}` + (attackEndPercent === 100 ? '' : `:a${attackEndPercent}`);
  if (envelopeConfigs.has(key)) return envelopeConfigs.get(key).index;
  if (envelopeConfigs.size >= NO_ENVELOPE_SENTINEL) {
    throw new Error(`This project uses ${envelopeConfigs.size + 1} distinct envelope shapes (combinations of ` +
      'Attack/Decay/Sustain/Release and peak volume) across its Sound Effects and Music instruments combined, ' +
      `but only ${NO_ENVELOPE_SENTINEL} are supported at once - try using fewer distinct volumes on ` +
      'envelope-enabled Music instruments, or sharing the same envelope settings across more Sound Effects.');
  }
  const index = envelopeConfigs.size;
  const built = buildEnvelopeConfigTables({attack, decay, sustainLength, release,
    decayEndPercent, releaseStartPercent, peakVolume, totalFrames, loopSustain, staircase, attackEndPercent});
  const flatBase = envelopeFlatNext;
  if (built.envelopeTable) {
    envelopeFlatNext += built.envelopeTable.length;
    if (flatBase + built.envelopeLength > 255) envelopeFlatOverflow = true;
  }
  envelopeConfigs.set(key, {index, key, flatBase, ...built});
  return index;
};

// Every registered config's {index, envelopeLength} (plus its table,
// unused by this accessor's  callers) - exported so generators/bbasic/
// music.js's  buildEnvelopeMarkerSubroutine can build a compile-time
// compare chain mapping a marker's  runtime INDEX to its envelopeLength,
// entirely inline in the RELOCATABLE musicEngine bank.
// Deliberately NOT a ROM data table read (an earlier version of this tried
// a shared `_envelopeAdLen[index]` table instead): _envelopeAd{n}/
// _envelopeRel{n} are only ever read from generateEnvelopeChecks, which -
// like the tables themselves - is always pinned to bank 1, so that
// cross-reference is safe; musicEngine's  per-channel code, in
// contrast, can get RELOCATED to a different bank entirely (see
// generateMusicChecks'  comment on this), and a ROM data table is
// bank-specific - reading one from a bank it doesn't live in fails to
// assemble. A compile-time if-chain has no such restriction, since it
// costs no cross-bank data reference at all.
export const getEnvelopeConfigs = () => [...envelopeConfigs.values()];

// The sounds that loop or change pitch. Each channel that has such a sound has one variable (soundId0, soundId1, ...), the one these
// features share: a sound is started with the number of its description put in it (0 for a sound that does neither). The description
// is the code that starts the sound over when its duration runs out, if it loops (assembly: the registers it writes are renamed for
// the DPC+ sound chip like the rest of the generated code), and the number of the pitch table it plays, if its pitch changes.
// generateChannelDurationChecks (generators/bbasic.js) and generateEnvelopeChecks look the number up. A sound used by several
// blocks is one number.
let soundDescriptions = [];
export const resetSoundDescriptions = () => {
  soundDescriptions = [];
};
// envelopeConfig is the number of the shape the sound plays, on a channel that has no separate variable for it (see
// envelopeMergedChannels in generators/bbasic.js): the sound's number then says which shape the envelope check plays.
export const registerSoundDescription = (channel, {loopLines = null, pitchTableId = 0, envelopeConfig = null}) => {
  if (!loopLines && !pitchTableId && envelopeConfig === null) return 0;
  const key = `${channel}|${pitchTableId}|${envelopeConfig}|${loopLines ? loopLines.join('\n') : ''}`;
  const found = soundDescriptions.find((description) => description.key === key);
  if (found) return found.id;
  const id = soundDescriptions.length + 1;
  soundDescriptions.push({id, key, channel: `${channel}`, loopLines, pitchTableId, envelopeConfig});
  return id;
};
export const getSoundDescriptions = () => soundDescriptions;

// The tables of sounds whose pitch changes (see utils/pitch-table.js), numbered from 1, one for each different table (two sounds
// with the same pitch every frame share one). A sound started with a table sets its channel's pitch variable to the number.
let pitchTables = [];
export const resetPitchTables = () => {
  pitchTables = [];
};
export const registerPitchTable = (values) => {
  const key = values.join(',');
  const found = pitchTables.find((table) => table.key === key);
  if (found) return found.id;
  const id = pitchTables.length + 1;
  pitchTables.push({id, key, values});
  return id;
};
export const getPitchTables = () => pitchTables;

// The pitch of each frame of a sound whose pitch changes (a sweep, a frequency envelope, an arpeggio), null for one whose pitch stays put:
// the AUDF of each frame, or for a channel the DPC+ chip plays (dpcPlan is the plan of the DPC+ sound engine, else null) the entry of
// the chip's frequency table. startHz is the frequency of the note on the Music tab, for a sound of the chip.
export const soundPitchValues = (soundEffect, dpcPlan, {arpeggioFrames = 0, startHz = null} = {}) => {
  if (!dpcPlan) return buildPitchTable(soundEffect, {arpeggioFrames});
  const hz = startHz || dpcPlan.soundFrequency(soundEffect);
  const offsets = buildDpcPitchOffsets(soundEffect, hz, {arpeggioFrames});
  return offsets ? dpcPlan.pitchIdsForOffsets(hz, offsets) : null;
};

// The channels where a sound from a block has a changing pitch (a sweep, a frequency envelope or an arpeggio), which each get a
// pitch variable. The DPC+ chip's channels are left out: their pitch is an entry of the chip's frequency table.
export const soundPitchChannels = (workspace, dpcAudioPlan) => {
  const channels = new Set();
  try {
    const configurationStorage = useConfigurationStorage();
    if (((configurationStorage && configurationStorage.value) || {}).muteAllAudio) return channels;
    const data = processSoundEffectsStorageDefaults(useSoundEffectsStorage());
    workspace.getAllBlocks(false).forEach((block) => {
      if (block.type !== 'soundfx_play' || !block.isEnabled()) return;
      const channel = `${block.getFieldValue('CHANNEL')}`;
      const soundEffect = data.soundEffects.find(({id}) => `${id}` === `${block.getFieldValue('SOUNDFX')}`);
      const plan = dpcAudioPlan && dpcAudioPlan.isChannel(channel) ? dpcAudioPlan : null;
      if (soundEffect && soundPitchValues(settingsForChannel(soundEffect, !!plan), plan)) channels.add(`${Number(channel)}`);
    });
  } catch (e) {
    return channels;
  }
  return channels;
};

// The instructions that keep the volume in the accumulator at or under the loudest allowed one (15 minus soundVolumeCut), with
// the result in X; X is also what the lines after it should store. labelBase makes the branch label private to the call site.
export const volumeLimitAsm = (cutVar, labelBase) => [
  '       tax',
  '       clc',
  `       adc ${cutVar}`,
  '       cmp #16',
  `       bcc ${labelBase}_ok`,
  '       lda #15',
  '       sec',
  `       sbc ${cutVar}`,
  '       tax',
  `${labelBase}_ok`,
];

export default (Blockly) => {
  // Stops what a channel plays: the sound ends, a Loop with it, and music on the channel carries on with its next note.
  Blockly.BBasic['soundfx_stop'] = function(block) {
    const configurationStorage = useConfigurationStorage();
    if (((configurationStorage && configurationStorage.value) || {}).muteAllAudio) return 'rem Sound muted\n';
    const channel = Blockly.BBasic.normalizeChannel(block.getFieldValue('CHANNEL'));
    const name = (canonical) => Blockly.BBasic.nameDB_.getName(canonical, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    let code = `AUDV${channel}=0\n${name(`channnel${channel}duration`)}=0\n`;
    if (Blockly.BBasic[`envelopeStage${channel}Used`]) code += `${name(`envelopeStage${channel}`)}=0\n`;
    return code;
  };

  // Sets the loudest volume a sound or a music note may play at (the writes of the volume look at it).
  Blockly.BBasic['soundfx_max_volume'] = function(block) {
    const configurationStorage = useConfigurationStorage();
    if (((configurationStorage && configurationStorage.value) || {}).muteAllAudio) return 'rem Sound muted\n';
    const value = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_NONE) || '15';
    const cut = Blockly.BBasic.nameDB_.getName('soundVolumeCut', Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    return `temp1 = ${value}\nif temp1 > 15 then temp1 = 15\n${cut} = 15 - temp1\n`;
  };

  Blockly.BBasic['soundfx_play'] = function(block) {
    const channel = Blockly.BBasic.normalizeChannel(block.getFieldValue('CHANNEL'));
    const foundSoundEffect = findSoundEffectById(block.getFieldValue('SOUNDFX'));
    if (!foundSoundEffect) {
      return `rem Sound effect not found\n`;
    }
    // On a channel the DPC+ chip plays, the settings the chip has of the sound (see utils/chip-settings.js): only what is played on the chip
    // or on the TIA is used, so a sound played on one of them has nothing of the other in the ROM.
    const soundEffect = settingsForChannel(foundSoundEffect,
        !!(Blockly.BBasic.dpcAudioPlan && Blockly.BBasic.dpcAudioPlan.isChannel(channel)));

    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    // Omitted outright, same reasoning as simple_sound_set's  identical
    // guard in generators/bbasic/sound.js - AUDV is real, unbuffered TIA
    // hardware, so still generating this code and relying on
    // generateMuteAudio's later, per-frame "AUDV = 0" override alone would
    // let this sound's  nonzero write briefly, audibly reach the speaker
    // first. Never generating it at all has no such gap, and costs nothing
    // in the compiled ROM.
    if (config.muteAllAudio) return 'rem Sound muted\n';
    // A sound card of the AtariVox kind (the VOX button of the card) is said by the AtariVox's chip, not played by the console: its effect goes in the
    // queue of the speech (see avoxPlayLines in speech.js), nothing when the AtariVox is off.
    if (foundSoundEffect.isAtariVox) return Blockly.BBasic.avoxPlayLines ? Blockly.BBasic.avoxPlayLines(foundSoundEffect.id) : '';

    const {audc, audf, audv, envelopeAttack, envelopeDecay, envelopeDecayEnd,
      envelopeReleaseStart, envelopeSustainLength, envelopeRelease, envelopeAttackEnd} = soundEffect;
    // The frames a sound has left are one byte, so a longer sound is cut at 255 frames (the Duration field stops there too).
    const duration = Math.min(255, Number(soundEffect.duration) || 0);
    // A staircase volume (the volume of each frame) is played through the same table as an envelope, and takes its place.
    const staircase = buildVolumeStaircase(soundEffect);
    const envelope = !!(soundEffect.envelope || staircase);
    // App-wide preference (see useDimSoundFxStorage's  comment), not part
    // of this project's  saved configuration.
    const effectiveAudv = audv;

    // Every soundfx_play - envelope-enabled or not - has to (re)set its
    // channel's  envelope-config nibble (and its  attack/decay
    // countdown, right below) as long as an envelope is used ANYWHERE in
    // the project: this sound's channel might previously have been playing
    // an enveloped sound, and without this, this plain sound would inherit
    // that stale envelope config once its  duration counts down far
    // enough to match it.
    let envelopeLines = '';
    // The same envelope setup as assembly, for the code that starts a looping sound over (see registerSoundLoop).
    let envelopeAsm = [];
    // The shape this sound plays, when the channel's variable for its number is the sound's number (see envelopeMergedChannels).
    let mergedConfig = null;
    // The per-channel envelope state (the stage countdown, and the check that
    // reads it every frame) only exists when generators/bbasic.js reserved it for
    // this channel, which needs a sound or music note on that channel that has an
    // envelope. A plain sound on a channel that has none, in a project where some
    // other preset has an envelope, has nothing to reset and must not write the
    // stage variable (it was never declared: "Unknown Mnemonic").
    const stageReserved = !!Blockly.BBasic[`envelopeStage${channel}Used`];
    if (anySoundEffectHasEnvelope() && stageReserved) {
      // Blockly.BBasic.nameDB_, not this.nameDB_ - a block generator like
      // this one is invoked as "func.call(block, block)" by Blockly's
      // blockToCode (see node_modules/blockly/core/generator.js), so `this`
      // here is the BLOCK being visited, not the generator instance - it has
      // no nameDB_. durationVar just below already resolves
      // through the correct Blockly.BBasic.nameDB_ path; this one didn't,
      // a real reported crash ("Cannot read properties of undefined
      // (reading 'getName')") the moment a project actually had an
      // envelope-enabled Sound FX preset - the only case that reaches this
      // branch at all.
      const stageVar = Blockly.BBasic.nameDB_.getName(
          `envelopeStage${channel}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      // The number of the shape the channel plays: a separate byte, 255 for no envelope.
      const merged = !!(Blockly.BBasic.envelopeMergedChannels && Blockly.BBasic.envelopeMergedChannels.has(`${channel}`));
      const flat = envelopeFlatOn();
      const configVar = (flat || merged) ? null : Blockly.BBasic.nameDB_.getName(
          `envelopeConfig${channel}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      if (envelope) {
        // Still clamped here (not just left to registerEnvelopeConfig's
        // internal clamp) because this needs the resulting stage lengths
        // directly, for stageVar's countdown below - loopSustain omitted
        // (defaults false) since Sound Effects never loop Sustain to fill a
        // too-short Duration (see utils/envelope.js's comment on
        // clampEnvelopeStages), the same default registerEnvelopeConfig
        // itself uses, so both calls agree.
        let configIndex;
        let stageLength;
        if (staircase) {
          configIndex = registerEnvelopeConfig({staircase});
          stageLength = staircase.length;
        } else {
          const {attack, decay, sustainLength, release} = clampEnvelopeStages({
            attack: envelopeAttack, decay: envelopeDecay, sustainLength: envelopeSustainLength,
            release: envelopeRelease, totalFrames: duration,
          });
          configIndex = registerEnvelopeConfig({
            attack: envelopeAttack, decay: envelopeDecay, sustainLength: envelopeSustainLength,
            release: envelopeRelease, decayEndPercent: envelopeDecayEnd, releaseStartPercent: envelopeReleaseStart,
            peakVolume: effectiveAudv, totalFrames: duration, attackEndPercent: envelopeAttackEnd,
          });
          stageLength = attack + decay + sustainLength + release;
        }
        if (flat) {
          const start = envelopeStartPosition(getEnvelopeConfigs()[configIndex]);
          envelopeLines = `${stageVar} = ${start}\n`;
          envelopeAsm = [`       lda #${start}`, `       sta ${stageVar}`];
        } else if (merged) {
          mergedConfig = configIndex;
          envelopeLines = `${stageVar} = ${stageLength}\n`;
          envelopeAsm = [`       lda #${stageLength}`, `       sta ${stageVar}`];
        } else {
          envelopeLines = `${configVar} = ${configIndex}\n${stageVar} = ${stageLength}\n`;
          envelopeAsm = [`       lda #${configIndex}`, `       sta ${configVar}`,
            `       lda #${stageLength}`, `       sta ${stageVar}`];
        }
      } else if (flat || merged) {
        envelopeLines = `${stageVar} = 0\n`;
        envelopeAsm = ['       lda #0', `       sta ${stageVar}`];
      } else {
        envelopeLines = `${configVar} = ${NO_ENVELOPE_SENTINEL}\n${stageVar} = 0\n`;
        envelopeAsm = [`       lda #${NO_ENVELOPE_SENTINEL}`, `       sta ${configVar}`,
          '       lda #0', `       sta ${stageVar}`];
      }
    }

    // channnel0duration/channnel1duration are only conditionally reserved
    // now (see this.channelDurationUsed's  pre-scan in
    // generators/bbasic.js's init()) - resolved through nameDB_ here rather
    // than left as a literal identifier, same as every other conditionally-
    // reserved dev var, so this always agrees with whatever letter/var that
    // pre-scan actually reserved.
    const durationVar = Blockly.BBasic.nameDB_.getName(
        `channnel${channel}duration`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
    // Under DPC+ the waveform and the pitch of the sound (see generators/bbasic/dpcplus-audio.js).
    // The chip's channels are played by the chip; channel 1 stays on the TIA with the sound's Standard type and frequency.
    const dpcPlan = Blockly.BBasic.dpcAudioPlan && Blockly.BBasic.dpcAudioPlan.isChannel(channel) ?
      Blockly.BBasic.dpcAudioPlan : null;
    const audcValue = dpcPlan ? dpcPlan.waveIdForSound(soundEffect) : audc;
    // A sound whose pitch changes (a sweep, a frequency envelope or an arpeggio) starts on the first entry of its table; the check that
    // runs every frame (see generateEnvelopeChecks) plays the rest. Not on the DPC+ chip's channels.
    const pitchTable = soundPitchValues(soundEffect, dpcPlan);
    const audfValue = pitchTable ? pitchTable[0] : (dpcPlan ? dpcPlan.pitchIdForSound(soundEffect) : audf);
    const cutVar = Blockly.BBasic.soundMaxVolumeUsed ?
      Blockly.BBasic.nameDB_.getName('soundVolumeCut', Blockly.Names.DEVELOPER_VARIABLE_TYPE) : null;
    // A channel that has a looping sound or one that changes pitch has the one variable for both: every sound started on it sets it
    // to the number of its description, 0 for a sound that does neither.
    let idLines = '';
    // A sound that loops counts one frame more: the frame its duration runs out is the first frame of the next time round, so the
    // sound plays all of its frames every time.
    const loops = block.getFieldValue('LOOP') === 'TRUE';
    const loopDuration = Math.min(255, Number(duration) + 1);
    if (Blockly.BBasic.soundIdChannels && Blockly.BBasic.soundIdChannels.has(`${Number(channel)}`)) {
      const idVar = Blockly.BBasic.nameDB_.getName(`soundId${channel}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      const id = registerSoundDescription(channel, {
        pitchTableId: pitchTable ? registerPitchTable(pitchTableByFramesLeft(pitchTable, loops)) : 0,
        envelopeConfig: mergedConfig,
        loopLines: !loops ? null : [
          '       lda #0', `       sta AUDV${channel}`,
          `       lda #${audcValue}`, `       sta AUDC${channel}`,
          `       lda #${audfValue}`, `       sta AUDF${channel}`,
          `       lda #${effectiveAudv}`,
          ...(cutVar ? [...volumeLimitAsm(cutVar, `_soundloop${channel}_@@ID@@`), `       stx AUDV${channel}`] :
            [`       sta AUDV${channel}`]),
          `       lda #${loopDuration}`, `       sta ${durationVar}`,
          ...envelopeAsm,
        ],
      });
      idLines = `${idVar}=${id}\n`;
    }
    const volumeLines = cutVar ?
      `asm\nlda #15\nsec\nsbc ${cutVar}\ncmp #${effectiveAudv}\nbcc *+4\nlda #${effectiveAudv}\nsta AUDV${channel}\n@end\n` :
      `AUDV${channel}=${effectiveAudv}\n`;
    // (Labels around the block's code, no bytes: a build measures the sound's code by them, the Sound tab's sizes, see utils/graphic-bytes.js.)
    Blockly.BBasic.soundPlayLabelCount = (Blockly.BBasic.soundPlayLabelCount || 0) + 1;
    const bytesLabel = `_sfxbytes_${foundSoundEffect.id}_${Blockly.BBasic.soundPlayLabelCount}`;
    return `@${bytesLabel}_s\n` +
      `AUDV${channel}=0\n` +
      `AUDC${channel}=${audcValue}\n` +
      `AUDF${channel}=${audfValue}\n` +
      volumeLines +
      `${durationVar}=${loops ? loopDuration : duration}\n` +
      idLines +
      envelopeLines +
      `@${bytesLabel}_e\n`;
  };

  // Dim for the shared envelope-config byte (see anySoundEffectHasEnvelope
  // above) - only emitted when at least one SoundFX preset actually has its
  // envelope on. var47 is the last of the four "var" slots that are safe
  // regardless of Superchip (see generateCollisionBoxDims's old reasoning,
  // or generateTextMinikernelDims's - var0-43 is the standard kernel's
  // playfield buffer, var44 is TextIndex) - it can double as TextDataPtr's
  // high byte when the Text Minikernel's score-bar integration is also on,
  // which this would collide with in that specific combination; there is no
  // further safe slot to fall back to within the same 4-byte margin.
  // (The number of the shape each channel plays is a separate variable now, envelopeConfig0 to envelopeConfig3, reserved with the
  // channel's envelope countdown: nothing is dimmed here any more.)
  Blockly.BBasic.generateEnvelopeDims = function() {
    return '';
  };

  // Every distinct envelope config's single combined data table (see
  // registerEnvelopeConfig/buildEnvelopeConfigTables) - folded directly into
  // generateEnvelopeChecks' relocatable payload below (see that
  // function's  comment on why), not spliced separately into bbasic.bb.hbs's
  // fixed data-tables section the way Data-tab tables are - these are read
  // via absolute addressing ("lda _envelope0,y") from the check code itself,
  // so they have to physically travel wherever that code ends up, exactly
  // the same "data table follows its  relocatable code" reasoning
  // generateMusicChecks'  _envelopeAdLen table already establishes (see
  // its  comment in generators/bbasic/music.js).
  const buildEnvelopeDataTables = () => {
    const configs = [...envelopeConfigs.values()];
    if (!configs.length) return '';
    if (envelopeFlatOn()) {
      // One table with the part of every shape after the other. The first place of each part (never played) holds 255, which a channel
      // reads when its countdown has run through the shape, and so knows the shape is over.
      const all = configs.flatMap(({envelopeTable}) => (envelopeTable ? [255, ...envelopeTable.slice(1)] : []));
      if (!all.length) return '';
      const rows = [];
      for (let i = 0; i < all.length; i += 16) rows.push(`  ${all.slice(i, i + 16).join(', ')}`);
      return `\n data _envelopeall\n${rows.join('\n')}\nend`;
    }
    const configurationStorage = useConfigurationStorage();
    const config = (configurationStorage && configurationStorage.value) || {};
    const showVariableComments = config.showVariableComments ?? false;
    return configs.map(({index, envelopeTable}) => {
      if (!envelopeTable) return '';
      const comment = showVariableComments ?
        `\n rem ; envelope config ${index}: attack+decay+sustain+release curve` : '';
      // 16 values to a line: batari Basic refuses a data line much longer than that ("Maximum line length exceeded in
      // data statement"), which a long Sustain made.
      const lines = [];
      for (let i = 0; i < envelopeTable.length; i += 16) lines.push(`  ${envelopeTable.slice(i, i + 16).join(', ')}`);
      return `${comment}\n data _envelope${index}\n${lines.join('\n')}\nend`;
    }).filter(Boolean).join('\n\n');
  };

  // Spliced into commongamelogic right after the existing per-frame sound
  // duration handling (see bbasic.bb.hbs) - channel 0's envelope-config
  // index lives in the low nibble, channel 1's in the high nibble (see
  // soundfx_play above). The per-frame TRIGGER here has to stay bank-1-fixed
  // (commongamelogic runs every frame via plain fallthrough, not goto/gosub,
  // so it can't itself move) - but the asm BODY below (plus its  data
  // tables, see buildEnvelopeDataTables above) is wrapped via
  // wrapRelocatableGraphics at the very end of this function, the exact same
  // "code + its  data table, one combined payload" pattern
  // generateMusicChecks/wrapRelocatableMusic already use for the music
  // engine - a goto-entry/return-bank1 trampoline replaces this whole block
  // in commongamelogic once it's actually relocated, same as any other
  // graphics/music unit. Every branch target inside this asm block is
  // private to it (confirmed directly: nothing anywhere else in this
  // codebase goto/gosub/jmps into any label it defines), so relocating the
  // whole thing as one contiguous unit is safe - only cross-unit jumps ever
  // needed the far-branch/trampoline treatment to begin with.
  //
  // Hand-written 6502, following generateSoundFadeChecks'  retired
  // dispatch shape (X register holds the unpacked index; a compare-chain
  // falls through to whichever config actually matches, same
  // "no compare needed for the last option" trick), generalized from "look
  // up one frame count" to "look up one config's combined table,
  // plus its  envelopeLength" per index. Each channel's envelope
  // countdown (envelopeStage{N}, now covering attack+decay+sustain+release
  // together, not just attack+decay - see buildEnvelopeConfigTables'
  // comment) is read/decremented directly, needing no runtime subtraction
  // and no separate release-timing mechanism at all - since Sustain used to
  // have no length and Release always ended exactly on the
  // sound/note's last frame, release used to be able to piggyback on
  // channnel{N}duration directly instead of needing its countdown; now
  // that Release starts right after an independently-lengthed Sustain
  // instead, that shortcut no longer applies, so this is simpler than it
  // used to be in a different way - one countdown, one table, no separate
  // release branch or remaining-duration lookup.
  Blockly.BBasic.generateEnvelopeChecks = function() {
    const configs = [...envelopeConfigs.values()];
    const pitchTables = getPitchTables();
    // The sound's duration checks with loops (see generateChannelDurationChecks) run first, in the same unit.
    const durationAsm = this.channelDurationAsm || '';
    if (!configs.length && !pitchTables.length) return durationAsm ? Blockly.BBasic.wrapRelocatableGraphics('soundfxEnvelopeChecks', durationAsm) : '';
    // Lazy (not resolved up front) - resolveVar/nameDB_.getName allocates a
    // real letter the first time it's called, independent of whether
    // generators/bbasic.js's  reservation gate (envelopeStage0Used/
    // envelopeStage1Used) actually reserved it, so these can only be called
    // from inside each channel's  section below, guarded by that exact
    // same flag - same hazard/fix shape as buildTextScrollSetupLines'
    // comment in text-scroll.js.

    // One channel's  full dispatch: for every registered config, try it
    // against X (the unpacked index); the matching config's  block reads
    // its  combined table while this channel's  countdown is still
    // nonzero.
    // From this many shapes up, the shape's table is found through a table of pointers (about 35 cycles whatever the number of
    // shapes, and no code for each shape) instead of by comparing the number with each shape's (5 cycles a shape).
    const POINTER_DISPATCH_FROM = 4;
    const tabled = configs.filter(({envelopeLength}) => envelopeLength);
    const usePointers = !envelopeFlatOn() && tabled.length >= POINTER_DISPATCH_FROM;
    const pointerCount = Math.max(...configs.map(({index}) => index), 0) + 1;
    const limitedWrite = (audvReg, label) => (this.soundMaxVolumeUsed ?
      [...volumeLimitAsm(this.nameDB_.getName('soundVolumeCut', Blockly.Names.DEVELOPER_VARIABLE_TYPE), label + '_vol'),
        '       stx AUDV' + audvReg] :
      ['       sta AUDV' + audvReg]);

    const buildChannelDispatch = (tag, audvReg, stageVar) => {
      const lines = [];
      if (usePointers) {
        // temp1 and temp2 (next to each other, free between statements) hold the table's address for the indirect read.
        lines.push(
            '       lda ' + stageVar,
            `       beq _envelope${tag}_done`,
            '       tay',
            '       lda _envelopeptrlo,x',
            '       sta temp1',
            '       lda _envelopeptrhi,x',
            '       sta temp2',
            '       lda (temp1),y',
            ...limitedWrite(audvReg, `_envelope${tag}_ptr`),
            '       dec ' + stageVar,
        );
        lines.push('_envelope' + tag + '_done');
        return lines;
      }
      configs.forEach(({index, envelopeLength}, i) => {
        const isLast = i === configs.length - 1;
        const label = `_envelope${tag}_cfg${index}`;
        if (!isLast) lines.push('       cpx #' + index, '       bne ' + label + '_skip');
        if (envelopeLength) {
          lines.push(
              '       lda ' + stageVar,
              '       beq ' + label + '_done',
              '       tay',
              '       lda _envelope' + index + ',y',
              // With a "Set max sound volume" in the project the volume is held to it before it is written.
              ...limitedWrite(audvReg, label),
              '       dec ' + stageVar,
              label + '_done',
          );
        }
        if (!isLast) {
          lines.push('       jmp _envelope' + tag + '_done', label + '_skip');
        }
      });
      lines.push('_envelope' + tag + '_done');
      return lines;
    };

    // The address of each shape's table, low bytes then high bytes, numbered like the shapes (a number with no table points at the
    // first table, which is never read: its countdown is 0).
    const pointerTables = () => {
      if (!usePointers) return '';
      const byIndex = new Map(tabled.map(({index}) => [index, index]));
      const label = (i) => `_envelope${byIndex.has(i) ? i : tabled[0].index}`;
      const row = (prefix) => Array.from({length: pointerCount}, (_, i) => `${prefix}${label(i)}`);
      const rows = (prefix) => {
        const out = [];
        const all = row(prefix);
        for (let i = 0; i < all.length; i += 6) out.push(` .byte ${all.slice(i, i + 6).join(', ')}`);
        return out;
      };
      return [' asm', '       jmp _envelopeptr_over', '_envelopeptrlo', ...rows('<'), '_envelopeptrhi', ...rows('>'),
        '_envelopeptr_over', 'end'].join('\n');
    };

    // Each channel's  section (the runtime "is this channel's  nibble
    // actually a real config, or NO_ENVELOPE_SENTINEL" guard, plus its
    // dispatch) is only built at all - and so only ever resolves that
    // channel's  stage var - when generators/bbasic.js's  pre-scan
    // (envelopeStage0Used/envelopeStage1Used) found it genuinely needed;
    // omitted entirely otherwise, so a project using envelope on only one
    // channel never references (or reserves) the other channel's  var.
    // One channel's section. Channels 0 and 1 share envelopeConfig (low and high nibble) and channels 2 and 3 (the DPC+
    // chip's second and third voices) share envelopeConfigB.
    const mergedPointerTables = [];
    const channelSection = (channel) => {
      if (!this[`envelopeStage${channel}Used`]) return [];
      if (envelopeFlatOn()) {
        // The countdown is the place in the one table of every shape: read it, write it as the volume, count down. A 255 is the end of
        // the shape: the countdown stops, the volume stays where the shape left it.
        const stageVar = this.nameDB_.getName(`envelopeStage${channel}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
        return configs.some(({envelopeLength}) => envelopeLength) ? [
          `       ldy ${stageVar}`,
          `       bne _envelope${channel}_on`,
          `       jmp _envelope${channel}_done`,
          `_envelope${channel}_on`,
          '       lda _envelopeall,y',
          '       cmp #255',
          `       bne _envelope${channel}_play`,
          '       lda #0',
          `       sta ${stageVar}`,
          `       jmp _envelope${channel}_done`,
          `_envelope${channel}_play`,
          ...(this.soundMaxVolumeUsed ?
            [...volumeLimitAsm(this.nameDB_.getName('soundVolumeCut', Blockly.Names.DEVELOPER_VARIABLE_TYPE),
                `_envelope${channel}_vol`), `       stx AUDV${channel}`] :
            [`       sta AUDV${channel}`]),
          `       dec ${stageVar}`,
          `_envelope${channel}_done`,
        ] : [];
      }
      if (this.envelopeMergedChannels && this.envelopeMergedChannels.has(`${channel}`)) {
        // The channel has no variable for the shape: the number of the sound playing (soundId) says which shape it is, so the shape is
        // looked for among the sounds of the channel that have one.
        const stageVar = this.nameDB_.getName(`envelopeStage${channel}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
        const idVar = this.nameDB_.getName(`soundId${channel}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
        const shaped = getSoundDescriptions().filter((description) => description.channel === `${channel}` &&
          description.envelopeConfig !== null && configs[description.envelopeConfig] && configs[description.envelopeConfig].envelopeLength);
        if (!shaped.length) return [];
        const write = this.soundMaxVolumeUsed ?
          [...volumeLimitAsm(this.nameDB_.getName('soundVolumeCut', Blockly.Names.DEVELOPER_VARIABLE_TYPE),
              `_envelope${channel}_vol`), `       stx AUDV${channel}`] : [`       sta AUDV${channel}`];
        const lines = [
          `       ldx ${idVar}`,
          `       bne _envelope${channel}_hasid`,
          `       jmp _envelope${channel}_done`,
          `_envelope${channel}_hasid`,
          `       lda ${stageVar}`,
          `       bne _envelope${channel}_hasstage`,
          `       jmp _envelope${channel}_done`,
          `_envelope${channel}_hasstage`,
          '       tay',
        ];
        if (shaped.length >= POINTER_DISPATCH_FROM) {
          // From four sounds up the shape's table is found through a table of addresses indexed by the sound's number.
          lines.push(`       lda _envelopeid${channel}lo,x`, '       sta temp1', `       lda _envelopeid${channel}hi,x`, '       sta temp2',
              '       lda (temp1),y', ...write, `       dec ${stageVar}`);
          const size = Math.max(...shaped.map(({id}) => id)) + 1;
          const tableOf = new Map(shaped.map(({id, envelopeConfig}) => [id, envelopeConfig]));
          const label = (i) => `_envelope${tableOf.has(i) ? tableOf.get(i) : configs[shaped[0].envelopeConfig].index}`;
          const rows = (prefix) => {
            const all = Array.from({length: size}, (_, i) => `${prefix}${label(i)}`);
            const out = [];
            for (let i = 0; i < all.length; i += 6) out.push(` .byte ${all.slice(i, i + 6).join(', ')}`);
            return out;
          };
          mergedPointerTables.push([' asm', `       jmp _envelopeid${channel}_over`, `_envelopeid${channel}lo`, ...rows('<'),
            `_envelopeid${channel}hi`, ...rows('>'), `_envelopeid${channel}_over`, 'end'].join('\n'));
        } else {
          shaped.forEach(({id, envelopeConfig}) => {
            lines.push(`       cpx #${id}`, `       bne _envelope${channel}_id${id}_next`,
                `       lda _envelope${envelopeConfig},y`, ...write, `       dec ${stageVar}`,
                `       jmp _envelope${channel}_done`, `_envelope${channel}_id${id}_next`);
          });
        }
        lines.push(`_envelope${channel}_done`);
        return lines;
      }
      const configVar = this.nameDB_.getName(`envelopeConfig${channel}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      return [
        // X holds the shape's number from here through buildChannelDispatch below.
        `       ldx ${configVar}`,
        '       cpx #' + NO_ENVELOPE_SENTINEL,
        // A plain BEQ over the dispatch used to run out of range once a project registered enough configs ("Branch
        // out of range"): the inverted branch over a JMP has no such limit.
        `       bne _envelope${channel}_hasconfig`,
        `       jmp _envelope${channel}_done`,
        `_envelope${channel}_hasconfig`,
        ...buildChannelDispatch(`${channel}`, `${channel}`,
            this.nameDB_.getName(`envelopeStage${channel}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE)),
      ];
    };

    // A sound whose pitch changes (a sweep, a frequency envelope, an arpeggio) sets its channel's variable to the number of its
    // description (see registerSoundDescription), which has the number of its pitch table; while it plays, each frame the pitch is the
    // table's entry for the frames it has left, read with the duration counter as the index (this runs after the countdown of that
    // frame, so a sound that starts with a duration D reads entries D-1, D-2, ... 1).
    // From four sounds with a pitch table up, the table is found through a table of addresses indexed by the sound's number, as for the
    // envelopes (about 35 cycles whatever the number of sounds), instead of by comparing with each sound's number.
    const pitchDescriptions = getSoundDescriptions().filter((description) => description.pitchTableId);
    const pitchPointers = pitchDescriptions.length >= POINTER_DISPATCH_FROM;
    const pitchPointerTables = () => {
      if (!pitchPointers) return '';
      const size = Math.max(...pitchDescriptions.map(({id}) => id)) + 1;
      const tableOf = new Map(pitchDescriptions.map(({id, pitchTableId}) => [id, pitchTableId]));
      const label = (i) => `_soundpitch${tableOf.get(i) || pitchDescriptions[0].pitchTableId}`;
      const rows = (prefix) => {
        const all = Array.from({length: size}, (_, i) => `${prefix}${label(i)}`);
        const out = [];
        for (let i = 0; i < all.length; i += 6) out.push(` .byte ${all.slice(i, i + 6).join(', ')}`);
        return out;
      };
      return [' asm', '       jmp _soundpitchptr_over', '_soundpitchptrlo', ...rows('<'), '_soundpitchptrhi', ...rows('>'),
        '_soundpitchptr_over', 'end'].join('\n');
    };
    const pitchSection = (channel) => {
      const described = getSoundDescriptions().filter((description) =>
        description.channel === `${channel}` && description.pitchTableId);
      if (!described.length) return [];
      const idVar = this.nameDB_.getName(`soundId${channel}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      const durationVar = this.nameDB_.getName(`channnel${channel}duration`, Blockly.Names.DEVELOPER_VARIABLE_TYPE);
      // The pitch of a chip channel goes to the chip's note register (written here by name: this unit may sit in a bank the register
      // renaming of the main code does not reach).
      const pitchRegister = this.dpcAudioPlan && this.dpcAudioPlan.isChannel(channel) ? chipNoteRegister(channel) : `AUDF${channel}`;
      const lines = [
        `       lda ${idVar}`,
        `       bne _soundpitch${channel}_on`,
        `       jmp _soundpitch${channel}_done`,
        `_soundpitch${channel}_on`,
        '       tax',
        `       ldy ${durationVar}`,
        `       bne _soundpitch${channel}_has`,
        `       jmp _soundpitch${channel}_done`,
        `_soundpitch${channel}_has`,
      ];
      if (pitchPointers) {
        lines.push(
            `       lda _soundpitchptrlo,x`, '       sta temp1',
            `       lda _soundpitchptrhi,x`, '       sta temp2',
            '       lda (temp1),y', `       sta ${pitchRegister}`,
        );
        lines.push(`_soundpitch${channel}_done`);
        return lines;
      }
      described.forEach(({id, pitchTableId}, i) => {
        const isLast = i === described.length - 1;
        if (!isLast) lines.push(`       cpx #${id}`, `       bne _soundpitch${channel}_d${id}_next`);
        lines.push(`       lda _soundpitch${pitchTableId},y`, `       sta ${pitchRegister}`);
        if (!isLast) lines.push(`       jmp _soundpitch${channel}_done`, `_soundpitch${channel}_d${id}_next`);
      });
      lines.push(`_soundpitch${channel}_done`);
      return lines;
    };

    const asmBlock = [
      ' asm',
      ...[0, 1, 2, 3].flatMap(channelSection),
      ...[0, 1, 2, 3].flatMap(pitchSection),
      'end',
    ].join('\n');
    // One combined payload (code + its  data tables) wrapped as a single
    // relocatable unit - see this function's  top comment for why. Reuses
    // the graphics pool (not a new one, and not music's  separate pool -
    // this is a single small unit, not something that needs its
    // reserved bank the way music's  per-project engine does).
    const pitchData = pitchTables.map(({id, values}) => {
      const lines = [];
      for (let i = 0; i < values.length; i += 16) lines.push(`  ${values.slice(i, i + 16).join(', ')}`);
      return `\n data _soundpitch${id}\n${lines.join('\n')}\nend`;
    }).join('\n');
    const payload = [durationAsm, asmBlock, buildEnvelopeDataTables(), pointerTables(), ...mergedPointerTables, pitchPointerTables(), pitchData].filter(Boolean).join('\n\n');
    return Blockly.BBasic.wrapRelocatableGraphics('soundfxEnvelopeChecks', payload);
  };
};
