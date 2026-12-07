'use strict';

// The time the ARM of a DPC+ cartridge takes. 6502.ts runs a CALLFN (the ARM code a DPC+ ROM calls, batari Basic's drawscreen among
// them) at once, between two cycles of the 6507, where the hardware keeps the 6507 waiting until the ARM is done: about 400 cycles, five
// and a half lines, for a drawscreen. So a frame of 6502.ts had that much more time for the game code than one of the hardware, and a
// game whose frames only just fit showed no long frames where the hardware (and gopher2600) has them.
//
// Like gopher2600 (hardware/memory/cartridge/arm/callfn), the cartridge now gives the 6507 NOPs for the time the ARM takes, then a JMP to
// the instruction after the one that started it. The ARM cycles: thumbulator, the ARM of 6502.ts, counts no cycles, and gopher2600 counts
// them from the memory each instruction reads (flash 4 cycles at 70 MHz, its MAM, SRAM 1). Its numbers come out, for every CALLFN of the
// DPC+ ROMs tried (tests/emulator/dpcarmtime.cjs against tools/gopher2600-wasm/armtime), as about 8.23 cycles for each read of the ROM
// that is not the halfword after the one before (a jump, or data) and 1.88 for each read or write of the RAM: the wait in 6507 cycles
// the same as gopher2600's, or 1 off, for nearly all of them (at most 7 off, the first call after power on).

const NOP = 0xea;
const JMP = 0x4c;
const ARM_HZ = 70e6;
// (For the 6507 cycles onCall reports.)
const NTSC_CPU_HZ = 1193182;
const CYCLES_PER_JUMP = 8.229;
const CYCLES_PER_RAM_ACCESS = 1.884;

// Times the ARM of a 6502.ts DPC+ cartridge (a no-op for other cartridges); returns the timing, whose onCall(armCycles, waited) is
// called after each CALLFN with the ARM cycles and the 6507 cycles waited. Only the first call for a cartridge sets it up.
const timeDpcPlusArm = (cart) => {
  if (!cart || !cart._soc || typeof cart._dispatchFunction !== 'function') return null;
  if (cart._armTime) return cart._armTime;
  const timing = {onCall: null};
  cart._armTime = timing;
  const soc = cart._soc;

  // Counts the ROM reads that do not follow the one before and the RAM reads and writes of a run of the ARM.
  let jumps = 0;
  let ram = 0;
  let lastRom = -2;
  const getRom16 = soc.getRom16;
  soc.getRom16 = (address) => {
    if (address !== lastRom + 2) jumps++;
    lastRom = address;
    return getRom16(address);
  };
  ['getRam16', 'getRam32', 'setRam16', 'setRam32'].forEach((name) => {
    const access = soc[name];
    soc[name] = (address, value) => {
      ram++;
      return access(address, value);
    };
  });

  const cpuTime = () => (cart._cpuTimeProvider ? cart._cpuTimeProvider() : 0);
  // While the ARM runs: the 6507 time it is done at, the time it started, and, once it is done, the address the JMP is read from.
  let busyUntil = -1;
  let started = 0;
  let jmpAt = -1;
  // The address after the last one the 6507 read: where a CALLFN's JMP goes back to.
  let resume = 0;

  const run = soc.run.bind(soc);
  soc.run = (entry) => {
    jumps = 0;
    ram = 0;
    lastRom = -2;
    run(entry);
    const armCycles = jumps * CYCLES_PER_JUMP + ram * CYCLES_PER_RAM_ACCESS;
    started = cpuTime();
    busyUntil = started + armCycles / ARM_HZ;
    jmpAt = -1;
    timing.armCycles = armCycles;
  };

  const read = cart.read.bind(cart);
  cart.read = (address) => {
    if (busyUntil < 0) {
      resume = (address + 1) & 0xffff;
      return read(address);
    }
    if (jmpAt < 0) {
      const now = cpuTime();
      if (now < busyUntil) return NOP;
      // Done. This read may be an opcode or the one the 6507 makes after an opcode of one byte (a NOP's second cycle), which reads the
      // next address again; the JMP is put at the address after this one, which the next opcode is read from either way.
      jmpAt = (address + 1) & 0xffff;
      if (timing.onCall) timing.onCall(timing.armCycles, Math.round((now - started) * NTSC_CPU_HZ));
      return NOP;
    }
    const at = (address - jmpAt) & 0xffff;
    if (at === 0) return JMP;
    if (at === 1) return resume & 0xff;
    if (at === 2) {
      busyUntil = -1;
      return resume >> 8;
    }
    return NOP;
  };
  // (A reset of the console in the middle of a wait ends it.)
  const reset = cart.reset.bind(cart);
  cart.reset = () => {
    busyUntil = -1;
    return reset();
  };
  // (The 6507 writes nothing while it runs NOPs; a write then would be one of the hardware's bus, which the cartridge does not see.)
  const write = cart.write.bind(cart);
  cart.write = (address, value) => {
    if (busyUntil < 0) write(address, value);
  };
  // (Whether the 6507 is being kept waiting.)
  timing.isBusy = () => busyUntil >= 0;
  return timing;
};

module.exports = {timeDpcPlusArm};
