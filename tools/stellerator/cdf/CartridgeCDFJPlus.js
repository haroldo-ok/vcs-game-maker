'use strict';

/* eslint-disable require-jsdoc */

// A CDFJ+ cartridge for 6502.ts (its CartridgeCDF runs CDF0, CDF1 and CDFJ, and only 32K images). Written from gopher2600's CDF cartridge
// (hardware/memory/cartridge/cdf: version.go, cdf.go, streams.go, static.go), which runs the same boards:
//
// - The ROM: a 2K driver, then the 6507's banks of 4K (CDFJ+: right after the driver, bank 0 first; CDFJ: after the 2K of custom code that
//   follows the driver, bank 6 first), then the ARM program and its data, up to 512K. The ARM reads it all from $00000000.
// - The RAM of the ARM at $40000000: the driver's 2K (a copy of the driver ROM, where the data stream pointers and increments are), then the
//   data the streams read (CDFJ+: up to the end of 32K; CDFJ: 4K, then 2K of variables).
// - Data streams: a pointer and an increment of 32 bits in the driver's RAM. CDFJ+ pointers are 16.16 (the byte is pointer >> 16, an
//   increment adds increment << 8); CDFJ ones are 12.20.
// - Fast fetch (SETMODE): the operand of an "lda #" (and of "ldx #" and "ldy #" when the driver has them) is a stream number, read from the
//   stream (CDFJ+ drivers may move the numbers up by an offset, read from the driver). Operand 35 (plus the offset) is the audio amplitude: the
//   sum of the three waveforms, or a 4 bit sample. "jmp $0000" and "jmp $0001" jump to the address read from stream 33 or 34.
// - CALLFN ($1FF3) runs the ARM program from its entry (CDFJ+: the addresses at $17F4 and $17F8 of the ROM give the stack and the entry); the
//   driver's music routines ($0752 to $075E) are done here, as the ARM calls them.
// - Bank switching: CDFJ+ $1FF4 to $1FFA select banks 0 to 6; CDFJ $1FF5 to $1FFB.
//
// The speed of the ARM is not modelled: CALLFN runs the program to its end at once. A run that has not returned after RUN_BUDGET
// instructions stops the game with a message, as gopher2600 stops one of more than 20,000 cycles a MHz (1.4M at 70 MHz; about 1.75
// cycles an instruction, as measured for CartridgePXE). thumbulator runs Thumb-1 code only (Harmony's ARM7TDMI): a CDFJ+ ROM built for
// a Cortex-M board (Thumb-2) stops at its first Thumb-2 instruction.

const Thumbulator = require('thumbulator.ts').default;
const AbstractCartridge = require('6502.ts/lib/machine/stella/cartridge/AbstractCartridge').default;
const CartridgeInfo = require('6502.ts/lib/machine/stella/cartridge/CartridgeInfo').default;

const FLASH = 0x00000000;
const SRAM = 0x40000000;
const STOP_ADDRESS = 0x0f000000;
const RUN_BUDGET = 800000;
const DRIVER_SIZE = 0x0800;
const BANK_SIZE = 0x1000;
const BANKS = 7;
const DSCOMM = 32;
const DSJMP = 33;
const MAMCR = 0xe01fc000;

const JMP_ABSOLUTE = 0x4c;
const LDA_IMMEDIATE = 0xa9;
const LDX_IMMEDIATE = 0xa2;
const LDY_IMMEDIATE = 0xa0;

const contains = (data, limit, bytes) => indexOf(data, limit, bytes) >= 0;
const indexOf = (data, limit, bytes) => {
  const end = Math.min(limit, data.length) - bytes.length;
  for (let i = 0; i <= end; i++) {
    let k = 0;
    while (k < bytes.length && data[i + k] === bytes[k]) k++;
    if (k === bytes.length) return i;
  }
  return -1;
};
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));
const word = (data, at) => (data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24)) >>> 0;

// The layout of each version (version.go).
const versionOf = (rom) => {
  if (contains(rom, DRIVER_SIZE, ascii('PLUSCDFJ'))) {
    const offsetAt = indexOf(rom, DRIVER_SIZE, [0x20, 0x42, 0xe2]);
    return {
      name: 'CDFJ+', fetcherBase: 0x0098, incrementBase: 0x0124, musicBase: 0x01b0, fastJmpMask: 0xfe, amplitude: 35,
      fetcherShift: 16, incrementShift: 8, musicShift: 12, fetcherMask: 0xff000000, ramSize: 0x8000, firstBank: 0x0800, resetBank: 0,
      entrySP: word(rom, 0x17f4), entryPC: word(rom, 0x17f8) & ~1,
      fastLdx: contains(rom, DRIVER_SIZE, [LDX_IMMEDIATE, 0x00, 0x52, 0x13]),
      fastLdy: contains(rom, DRIVER_SIZE, [LDY_IMMEDIATE, 0x00, 0x52, 0x13]),
      datastreamOffset: offsetAt > 1 ? rom[offsetAt - 1] : 0,
    };
  }
  if (contains(rom, DRIVER_SIZE, ascii('CDFJ'))) {
    return {
      name: 'CDFJ', fetcherBase: 0x0098, incrementBase: 0x0124, musicBase: 0x01b0, fastJmpMask: 0xfe, amplitude: 35,
      fetcherShift: 20, incrementShift: 12, musicShift: 20, fetcherMask: 0xf0000000, ramSize: 0x2000, firstBank: 0x1000, resetBank: 6,
      entrySP: SRAM | 0x1fdc, entryPC: FLASH | 0x0808, fastLdx: false, fastLdy: false, datastreamOffset: 0,
    };
  }
  return null;
};

class CartridgeCDFJPlus extends AbstractCartridge {
  // A ROM of CDFJ+ (CDFJ only when asked for: 6502.ts's CartridgeCDF runs those; the two are compared in the tests).
  static matchesBuffer(buffer, {cdfj = false} = {}) {
    const version = buffer && buffer.length >= 0x8000 ? versionOf(buffer) : null;
    return !!version && (version.name === 'CDFJ+' || cdfj);
  }

  constructor(buffer) {
    super();
    this._version = versionOf(buffer);
    if (!this._version) throw new Error('not a CDFJ or CDFJ+ image');
    const v = this._version;
    if (buffer.length < v.firstBank + BANKS * BANK_SIZE) throw new Error(`not a ${v.name} image: ${buffer.length} bytes`);
    // (The ROM is kept in 32 bit words too, for the ARM's reads.)
    this._romBuffer = new ArrayBuffer((buffer.length + 3) & ~3);
    this._rom = new Uint8Array(this._romBuffer);
    this._rom.set(buffer);
    this._rom16 = new Uint16Array(this._romBuffer);
    this._rom32 = new Uint32Array(this._romBuffer);
    this._ramBuffer = new ArrayBuffer(v.ramSize);
    this._ram = new Uint8Array(this._ramBuffer);
    this._ram16 = new Uint16Array(this._ramBuffer);
    this._ram32 = new Uint32Array(this._ramBuffer);
    this._banks = [];
    for (let i = 0; i < BANKS; i++) this._banks.push(new Uint8Array(this._romBuffer, v.firstBank + i * BANK_SIZE, BANK_SIZE));
    this._mamcr = 0;
    this._bus = null;
    this._cpuTimeProvider = null;
    this._musicStreams = [0, 1, 2].map(() => ({count: 0, frequency: 0, waveform: 27}));
    this._thumb = new Thumbulator({
      read16: (address) => this._read16(address >>> 0),
      read32: (address) => this._read32(address >>> 0),
      write16: (address, value) => this._write16(address >>> 0, value),
      write32: (address, value) => this._write32(address >>> 0, value),
    }, {stopAddress: STOP_ADDRESS, trapOnBx32: (address) => this._driverCall(address)});
    this.reset();
  }

  async init() {
    await this._thumb.init();
  }

  reset() {
    // (The driver's RAM is a copy of the driver ROM; the data RAM is cleared.)
    this._ram.fill(0);
    this._ram.set(this._rom.subarray(0, DRIVER_SIZE));
    this._bank = this._banks[this._version.resetBank];
    this._fastFetch = false;
    this._sampleMode = false;
    this._fastJumpCountdown = 0;
    this._jmpOperandAddress = 0;
    this._jumpStream = 0;
    this._fastFetchPending = false;
    this._loadOperandAddress = 0;
    this._musicStreams.forEach((stream) => Object.assign(stream, {count: 0, frequency: 0, waveform: 27}));
    this._lastCpuTime = 0;
    this._clockAccumulator = 0;
  }

  getType() {
    return CartridgeInfo.CartridgeType.bankswitch_cdf;
  }

  setBus(bus) {
    this._bus = bus;
    return this;
  }

  setCpuTimeProvider(provider) {
    this._cpuTimeProvider = provider;
    return this;
  }

  read(address) {
    return this._access(address, this._bus.getLastDataBusValue());
  }

  peek(address) {
    return this._bank[address & 0x0fff];
  }

  write(address, value) {
    this._access(address, value);
  }

  // A read or write of the 6507 (cdf.go Access and AccessVolatile).
  _access(address, value) {
    const v = this._version;
    address &= 0x0fff;
    const romValue = this._bank[address];
    // (The two operand bytes of a fast jump come from the jump stream.)
    if (this._fastJumpCountdown-- > 0 && address === this._jmpOperandAddress) {
      this._jmpOperandAddress = (this._jmpOperandAddress + 1) & 0x0fff;
      return this._streamRead(this._jumpStream, 1 << v.fetcherShift, true);
    }
    if (this._fastFetch && romValue === JMP_ABSOLUTE && (this._bank[(address + 1) & 0x0fff] & v.fastJmpMask) === 0 &&
        this._bank[(address + 2) & 0x0fff] === 0) {
      this._fastJumpCountdown = 2;
      this._jmpOperandAddress = (address + 1) & 0x0fff;
      this._jumpStream = DSJMP + this._bank[(address + 1) & 0x0fff];
      return romValue;
    }
    this._fastJumpCountdown = 0;
    // (The operand of a fast "lda #", "ldx #" or "ldy #".)
    if (this._fastFetch && this._fastFetchPending && this._loadOperandAddress === address) {
      this._fastFetchPending = false;
      const stream = romValue - v.datastreamOffset;
      if (stream >= 0 && stream <= DSCOMM) return this._streamRead(stream);
      if (stream === v.amplitude) return this._amplitude();
    }
    this._fastFetchPending = false;
    if (address >= 0x0ff0 && address <= 0x0ffb) {
      // (CDFJ+ banks are at $FF4 to $FFA; CDFJ ones at $FF5 to $FFB, $FF4 also selecting bank 6, as gopher2600 has it.)
      if (address >= 0x0ff4) {
        const bank = v.name === 'CDFJ+' ? address - 0x0ff4 : address === 0x0ff4 ? 6 : address - 0x0ff5;
        if (bank < BANKS) this._bank = this._banks[bank];
        return romValue;
      }
      switch (address) {
        case 0x0ff0: {
          const pointer = this._streamPointer(DSCOMM);
          this._dataWrite(pointer >>> v.fetcherShift, value);
          this._setStreamPointer(DSCOMM, pointer + (1 << v.fetcherShift));
          break;
        }
        case 0x0ff1: {
          let pointer = (this._streamPointer(DSCOMM) << 8) & v.fetcherMask;
          pointer |= value << v.fetcherShift;
          this._setStreamPointer(DSCOMM, pointer);
          break;
        }
        case 0x0ff2:
          this._fastFetch = (value & 0x0f) !== 0x0f;
          this._sampleMode = (value & 0xf0) !== 0xf0;
          if (!this._fastFetch) {
            this._fastFetchPending = false;
            this._fastJumpCountdown = 0;
          }
          break;
        case 0x0ff3:
          if (value === 0xfe || value === 0xff) this._runArm();
          break;
      }
    }
    if (this._fastFetch && (romValue === LDA_IMMEDIATE || (romValue === LDX_IMMEDIATE && v.fastLdx) || (romValue === LDY_IMMEDIATE && v.fastLdy))) {
      this._fastFetchPending = true;
      this._loadOperandAddress = (address + 1) & 0x0fff;
    }
    return romValue;
  }

  // The data RAM (after the driver's 2K): what the streams read and write.
  _dataRead(index) {
    const at = DRIVER_SIZE + index;
    return at < this._ram.length ? this._ram[at] : 0;
  }

  _dataWrite(index, value) {
    const at = DRIVER_SIZE + index;
    if (at < this._ram.length) this._ram[at] = value;
  }

  _streamPointer(stream) {
    return this._ram32[(this._version.fetcherBase >>> 2) + stream] >>> 0;
  }

  _setStreamPointer(stream, value) {
    this._ram32[(this._version.fetcherBase >>> 2) + stream] = value >>> 0;
  }

  _streamIncrement(stream) {
    return this._ram32[(this._version.incrementBase >>> 2) + stream] >>> 0;
  }

  // The byte a stream points at; the pointer moves on by its increment (or by the step given).
  _streamRead(stream, step, given) {
    const v = this._version;
    const pointer = this._streamPointer(stream);
    const value = this._dataRead(pointer >>> v.fetcherShift);
    this._setStreamPointer(stream, pointer + (given ? step : this._streamIncrement(stream) << v.incrementShift));
    return value;
  }

  // The audio amplitude: a 4 bit sample in sample mode, otherwise the sum of the three waveforms at their counters.
  _amplitude() {
    const v = this._version;
    this._clockMusicStreams();
    const fetcher = (i) => this._ram32[(v.musicBase >>> 2) + i] >>> 0;
    if (this._sampleMode) {
      const count = this._musicStreams[0].count >>> 0;
      let sample = this._read8((fetcher(0) + (count >>> (v.musicShift + 1))) >>> 0);
      if ((count & (1 << v.musicShift)) === 0) sample >>>= 4;
      return sample & 0x0f;
    }
    let sum = 0;
    for (let i = 0; i < 3; i++) {
      const stream = this._musicStreams[i];
      sum += this._read8((fetcher(i) + ((stream.count >>> 0) >>> stream.waveform)) >>> 0);
    }
    return sum & 0xff;
  }

  // The music counters go up at about 20 kHz (gopher2600: every 59 cycles of the 6507).
  _clockMusicStreams() {
    const cpuTime = this._cpuTimeProvider ? this._cpuTimeProvider() : 0;
    this._clockAccumulator += (cpuTime - this._lastCpuTime) * 20000;
    this._lastCpuTime = cpuTime;
    const clocks = Math.floor(this._clockAccumulator);
    this._clockAccumulator -= clocks;
    if (clocks) {
      this._musicStreams.forEach((stream) => {
        stream.count = (stream.count + clocks * stream.frequency) | 0;
      });
    }
  }

  // The driver's routines the ARM program calls (cdf.go ARMinterrupt): r2 is the music stream, r3 the value. 0: done here; 3: not one of them.
  _driverCall(address) {
    const r2 = this._thumb.readRegister(2);
    const r3 = this._thumb.readRegister(3);
    const stream = this._musicStreams[r2 % 3];
    switch (address) {
      case 0x0752: stream.frequency = r3; return 0;
      case 0x0756: stream.count = 0; return 0;
      case 0x075a: this._thumb.writeRegister(2, stream.count); return 0;
      case 0x075e: stream.waveform = r3; return 0;
    }
    return 3;
  }

  _runArm() {
    const v = this._version;
    this._thumb.reset();
    this._thumb.enableDebug(false);
    for (let i = 0; i <= 12; i++) this._thumb.writeRegister(i, 0);
    this._thumb.writeRegister(13, v.entrySP);
    this._thumb.writeRegister(14, STOP_ADDRESS + 1);
    // (thumbulator runs the instruction 2 bytes before r15, with the Thumb bit set: the entry plus 3.)
    this._thumb.writeRegister(15, v.entryPC + 3);
    this._mamcr = 0;
    const result = this._thumb.run(RUN_BUDGET);
    if (result !== 20 && result !== 10) this._fault(`ARM program did not return (${result})`);
  }

  _fault(message) {
    this._thumb.abort();
    this.triggerTrap(2, `${this._version.name}: ${message}`);
  }

  // The ARM's memory: the ROM (flash), the RAM, and of the peripherals the memory accelerator's mode (MAMCR); the timer reads 0 and the
  // other registers take writes and read 0.
  _read8(address) {
    if (address < this._rom.length) return this._rom[address];
    if (address >= SRAM && address - SRAM < this._ram.length) return this._ram[address - SRAM];
    return 0;
  }

  _read16(address) {
    if (address & 1) return this._fault(`unaligned 16 bit read of ${address.toString(16)}`), 0;
    if (address < this._rom.length) return this._rom16[address >>> 1];
    if (address >= SRAM && address - SRAM < this._ram.length) return this._ram16[(address - SRAM) >>> 1];
    if (address >>> 28 === 0xe) return address === MAMCR ? this._mamcr & 0xffff : 0;
    this._fault(`16 bit read of ${address.toString(16)}`);
    return 0;
  }

  _read32(address) {
    if (address & 3) return this._fault(`unaligned 32 bit read of ${address.toString(16)}`), 0;
    if (address < this._rom.length) return this._rom32[address >>> 2];
    if (address >= SRAM && address - SRAM < this._ram.length) return this._ram32[(address - SRAM) >>> 2];
    if (address >>> 28 === 0xe) return address === MAMCR ? this._mamcr : 0;
    this._fault(`32 bit read of ${address.toString(16)}`);
    return 0;
  }

  _write16(address, value) {
    if (address & 1) return this._fault(`unaligned 16 bit write of ${address.toString(16)}`);
    if (address >= SRAM && address - SRAM < this._ram.length) {
      this._ram16[(address - SRAM) >>> 1] = value & 0xffff;
      return;
    }
    if (address >>> 28 === 0xe) {
      if (address === MAMCR) this._mamcr = value & 0xffff;
      return;
    }
    this._fault(`16 bit write of ${address.toString(16)}`);
  }

  _write32(address, value) {
    if (address & 3) return this._fault(`unaligned 32 bit write of ${address.toString(16)}`);
    if (address >= SRAM && address - SRAM < this._ram.length) {
      this._ram32[(address - SRAM) >>> 2] = value >>> 0;
      return;
    }
    if (address >>> 28 === 0xe) {
      if (address === MAMCR) this._mamcr = value >>> 0;
      return;
    }
    this._fault(`32 bit write of ${address.toString(16)}`);
  }
}

module.exports = CartridgeCDFJPlus;
