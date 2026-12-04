'use strict';

// A physical bank is always 4096 bytes on the standard kernel, regardless of
// the selected ROM size - larger sizes just add more of them. A
// non-bankswitched build (2k/4k) is a single bank the size of the whole
// binary instead (2048 or 4096 bytes).
const BANK_SIZE = 4096;

// Unprogrammed/unused ROM reads back as $FF, and DASM pads with that value,
// so a run of trailing $FF bytes just before the reserved footer is free
// space - this mirrors the technique batari Basic programmers commonly use
// by hand (echo-ing "scoretable - *" at compile time), computed here instead
// from the already-assembled binary and its symbol table.
//
// "scoretable" (the score-font/footer table) turns out to mark this boundary
// correctly in *every* bank, not just the one bank standard kernel does
// (which is why it needed a fresh look): its address modulo the bank size
// gives the same relative offset everywhere, confirmed directly against the
// compiler by placing a known amount of real content in a non-primary bank
// and finding the measured free space matched an independent byte-by-byte
// scan exactly. (An earlier version of this used "begin_bscode" - the
// bankswitch trampoline - for bank 1 specifically, on the theory that
// scoretable's *absolute* address only usefully located the one bank holding
// the real font data; that reasoning was wrong in a way that didn't matter
// for bank 1 alone, but gave a badly wrong answer for every other bank -
// scoretable's relative offset was the one that generalizes.)
const countTrailingFree = (bin, bankStart, boundaryOffset, padding = 0xFF) => {
  let freeBytes = 0;
  let p = bankStart + boundaryOffset - 1;
  while (p >= bankStart && bin[p] === padding) {
    freeBytes++;
    p--;
  }
  return freeBytes;
};

// A DPC+ ROM is 32K of eight 4K regions: the six banks, the coprocessor's program (not space a project can use) and the display
// data's region at the end. Every bank ends with the same bank switching code, which starts at begin_bscode, so that offset is
// where the space a bank can hold stops (the score table's offset, which the other kernels use, is only right for bank 1 there).
const DPC_PLUS_REGIONS = [0, 1, 2, 3, 4, 5, 7];
const DPC_PLUS_BANK_SWITCH_OFFSET = 4096 - 0x40;
// The room the assembler reports for each bank ("N bytes of ROM space left in bank B"; the last line of a bank wins), by bank number.
const reportedFree = (stdout) => {
  const free = {};
  [...(stdout || '').matchAll(/(-?\d+) bytes of ROM space left in bank (\d+)/g)].forEach((match) => {
    free[Number(match[2])] = Number(match[1]);
  });
  return free;
};
const computeDpcPlusCapacity = (bin, symbolmap, primaryBankIndex, stdout) => {
  const fromSymbol = symbolmap['begin_bscode'] == null ? NaN : symbolmap['begin_bscode'] % BANK_SIZE;
  const boundaryOffset = fromSymbol > BANK_SIZE / 2 ? fromSymbol : DPC_PLUS_BANK_SWITCH_OFFSET;
  // The room of a bank is between the end of its code and the tables batari Basic puts at the end of the bank, not at the very end: what the
  // assembler reports for banks 1 to 6 when it is there (the bytes at the end of a bank are its tables, so counting the $FF bytes before
  // the bank switching code found 0 in every bank, and the build never saw the room it had to bring code that runs every frame back).
  const reported = reportedFree(stdout);
  const perBank = DPC_PLUS_REGIONS.filter((region) => (region + 1) * BANK_SIZE <= bin.length).map((region) => ({
    // (The display data's region is padded with zeros, the banks with $FF.)
    freeBytes: region < 6 && reported[region + 1] !== undefined ? Math.max(0, reported[region + 1]) :
      countTrailingFree(bin, region * BANK_SIZE, boundaryOffset, region === 7 ? 0 : 0xFF), usableBytes: boundaryOffset}));
  if (!perBank.length) return null;
  return {
    bank1: perBank[primaryBankIndex || 0],
    perBank,
    total: {
      freeBytes: perBank.reduce((sum, b) => sum + b.freeBytes, 0),
      usableBytes: perBank.reduce((sum, b) => sum + b.usableBytes, 0),
    },
  };
};

// A PXE ROM is the kernel's ARM code, then one 6502 space (marked "PXE-ROM" at its start, ROM_START) whose game code runs from $1080 up to
// the vectors at $FFFC, then more ARM code. That space is one bank: its room is the run of $FF bytes before the vectors.
const PXE_CODE_START = 0x1080;
const PXE_VECTORS = 0xfffc;
const PXE_MARK = [...'PXE-ROM'].map((c) => c.charCodeAt(0));
const findPxeRomStart = (bin) => {
  for (let i = 0; i + PXE_MARK.length <= bin.length; i++) {
    if (PXE_MARK.every((byte, j) => bin[i + j] === byte)) return i;
  }
  return -1;
};
const computePxeCapacity = (bin, symbolmap) => {
  const romStart = symbolmap['ROM_START'] != null ? symbolmap['ROM_START'] : findPxeRomStart(bin);
  if (romStart < 0 || romStart + PXE_VECTORS > bin.length) return null;
  const usableBytes = PXE_VECTORS - PXE_CODE_START;
  const bank = {freeBytes: countTrailingFree(bin, romStart + PXE_CODE_START, usableBytes), usableBytes};
  return {bank1: bank, perBank: [bank], total: {freeBytes: bank.freeBytes, usableBytes}};
};

// bank1: free space in the single bank that always holds the project's main
// per-frame body (see generators/bbasic.js's RELOCATABLE_EVENT_NAMES) - the
// number that matters for "is my unrelocatable content getting tight". Keyed
// by primaryBankIndex (0-based physical bank index, default 0 = the first
// physical bank) rather than hardcoded to perBank[0] - DPC+ moves that
// unrelocatable body into physical bank 2 instead (see
// generateDpcPlusBankPreamble's own comment in generators/bbasic.js: DPC+'s
// own header/score-table/startup/kernel driver already consume nearly all of
// physical bank 1 before this project's own code ever starts), so callers
// pass primaryBankIndex 1 there - see hooks/rom.js's own primaryBankIndexFor.
// total: the same measurement summed across every bank the compiled binary
// actually has - grows with ROM size, reflecting genuine total capacity
// (including banks the automatic allocator hasn't put anything in yet).
export const computeRomCapacity = ({output, symbolmap, stdout}, primaryBankIndex, isDpcPlus, pxe = false) => {
  const bin = output;
  if (pxe) return computePxeCapacity(bin, symbolmap);
  if (isDpcPlus) return computeDpcPlusCapacity(bin, symbolmap, primaryBankIndex, stdout);
  const scoretable = symbolmap['scoretable'];
  if (scoretable == null) return null;

  const bankSize = Math.min(BANK_SIZE, bin.length);
  const boundaryOffset = scoretable % bankSize;
  if (boundaryOffset < 0 || boundaryOffset > bankSize) return null;

  const totalBanks = Math.max(1, Math.floor(bin.length / bankSize));
  const perBank = [];
  for (let i = 0; i < totalBanks; i++) {
    perBank.push({freeBytes: countTrailingFree(bin, i * bankSize, boundaryOffset), usableBytes: boundaryOffset});
  }

  return {
    bank1: perBank[primaryBankIndex || 0],
    perBank,
    total: {
      freeBytes: perBank.reduce((sum, b) => sum + b.freeBytes, 0),
      usableBytes: perBank.reduce((sum, b) => sum + b.usableBytes, 0),
    },
  };
};
