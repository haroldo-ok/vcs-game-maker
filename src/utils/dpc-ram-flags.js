'use strict';

// DPC+ keeps 4K of display RAM that the 6502 only reaches through the coprocessor's data fetchers, and the last 256 bytes of it
// (page $0F) lie past the end of the stack, free in every build. A byte kept there needs no variable slot. The price is cycles: a
// read or write goes through a fetcher (set its address, then read DFxDATA or write DFxWRITE; each access moves the address on by
// one), which is fine for a flag looked at once a frame and no use for anything the kernel needs.
//
// The "Run once" flags live there. Two fetchers do the work, so a byte is read through DF0 and written back through DF1 without the
// address being set again in between. The kernel sets every fetcher up again when it draws, and the flags are only used between
// frames, where fast fetch is off (so the immediate loads below are safe).
const PAGE = '$0F';

// Both fetchers pointing at the flag byte at this offset.
const aim = (offset) => [`lda #${offset}`, 'sta DF0LOW', 'sta DF1LOW', `lda #${PAGE}`, 'sta DF0HI', 'sta DF1HI'];

// A "Run once" block's entry: marks its instance touched this frame and fired, leaving whether it had fired already in temp2
// (non-zero: it had, so the block's blocks are skipped). Ends in an asm block the caller follows with the jump.
export const runOnceEnterLines = (offset, touchedBit, firedBit) => [
  'asm',
  ...aim(offset),
  'lda DF0DATA',
  `ora #${1 << touchedBit}`,
  'sta temp1',
  `and #${1 << firedBit}`,
  'sta temp2',
  'lda temp1',
  `ora #${1 << firedBit}`,
  'sta DF1WRITE',
  '@end',
];

// The per-frame reset body, as the lines of an asm block (see generateRunOnceEdgeReset): for each of the count bytes, a fired bit
// stays only if its touched bit is set, and the touched bits clear for the next frame to mark again.
export const runOnceResetLines = (count) => [
  'asm',
  // (DF0 reads the bytes one after the other; DF1, which writes one back, is aimed at it only when it changes: a byte that is 0, which is the case on
  // most frames, stays 0 with nothing written.)
  'lda #0', 'sta DF0LOW', `lda #${PAGE}`, 'sta DF0HI',
  ...Array.from({length: count}).flatMap((_, index) => [
    'lda DF0DATA',
    `beq _runonce_reset_${index}_done`,
    // (The fired bits shifted down have 0 above them: ANDed with the whole byte, only the ones with their touched bit stay.)
    'sta temp1',
    'lsr',
    'lsr',
    'lsr',
    'lsr',
    'and temp1',
    'asl',
    'asl',
    'asl',
    'asl',
    `ldx #${index}`,
    'stx DF1LOW',
    `ldx #${PAGE}`,
    'stx DF1HI',
    'sta DF1WRITE',
    `@_runonce_reset_${index}_done`,
  ]),
  '@end',
];

// What a Wait block does after each frame of its wait: the instances that have fired are marked touched again (the reset clears the touched bits, and an
// instance untouched for a frame would fire again after the wait). keepId: a number of the Wait block's, so the labels of two Wait blocks differ.
export const runOnceKeepLines = (count, keepId = 0) => [
  'asm',
  'lda #0', 'sta DF0LOW', `lda #${PAGE}`, 'sta DF0HI',
  ...Array.from({length: count}).flatMap((_, index) => [
    'lda DF0DATA',
    `beq _runonce_keep_${keepId}_${index}_done`,
    'sta temp1', 'lsr', 'lsr', 'lsr', 'lsr', 'ora temp1',
    `ldx #${index}`, 'stx DF1LOW', `ldx #${PAGE}`, 'stx DF1HI', 'sta DF1WRITE',
    `@_runonce_keep_${keepId}_${index}_done`,
  ]),
  '@end',
];

// Clears both bits of the first pairs instances (the ones a title screen and the gameplay take turns with).
export const runOnceClearLines = (pairs) => {
  const bytes = [];
  for (let byte = 0; byte * 4 < pairs; byte++) {
    const used = Math.min(4, pairs - byte * 4);
    const mask = ((1 << used) - 1) * 0x11;
    bytes.push(['lda DF0DATA', `and #${(~mask) & 0xFF}`, 'sta DF1WRITE']);
  }
  return ['asm', ...aim(0), ...bytes.flat(), '@end'];
};

// Zeroes the flag bytes when the program starts (display RAM holds whatever it did at power-on).
export const runOnceStartupLines = (count) => [
  'asm',
  'lda #0',
  'sta DF1LOW',
  `lda #${PAGE}`,
  'sta DF1HI',
  'lda #0',
  ...Array.from({length: count}).map(() => 'sta DF1WRITE'),
  '@end',
];
