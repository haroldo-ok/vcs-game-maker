'use strict';

// The time the ARM of a DPC+ cartridge takes. 6502.ts runs a CALLFN (the ARM code a DPC+ ROM calls, batari Basic's drawscreen among
// them) at once, between two cycles of the 6507, where the hardware keeps the 6507 waiting until the ARM is done: about 400 cycles, five
// and a half lines, for a drawscreen. So a frame of 6502.ts had that much more time for the game code than one of the hardware, and a
// game whose frames only just fit showed no long frames where the hardware (and gopher2600) has them.
//
// Like gopher2600 (hardware/memory/cartridge/arm/callfn), the cartridge now keeps the 6507 busy for the time the ARM takes, then lets it
// go on with the instruction after the one that started it. It is kept at that instruction with two branches back to it (a BCC to itself,
// then a BCS to the BCC: one of them is taken whatever the carry), not with NOPs and a JMP back: the cartridge only sees 13 bits of the
// address, and a JMP to them would take the 6507 to the copy of the code at $1000-$1FFF, where a gosub then pushes a return address of
// that copy and the bank check of batari Basic's return goes to BS_return (a Playfield transition's step after a drawscreen started the
// program again). The ARM cycles: thumbulator, the ARM of 6502.ts, counts no cycles, and gopher2600 counts
// them from the memory each instruction reads (flash 4 cycles at 70 MHz, its MAM, SRAM 1). Its numbers come out, for every CALLFN of the
// DPC+ ROMs tried (tests/emulator/dpcarmtime.cjs against tools/gopher2600-wasm/armtime), as about 8.23 cycles for each read of the ROM
// that is not the halfword after the one before (a jump, or data) and 1.88 for each read or write of the RAM: the wait in 6507 cycles
// the same as gopher2600's, or 1 off, for nearly all of them (at most 7 off, the first call after power on).

const NOP = 0xea;
const BCC = 0x90;
const BCS = 0xb0;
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
  // While the ARM runs: the 6507 time it is done at and the time it started.
  let busyUntil = -1;
  let started = 0;
  // The address after the last one the 6507 read (13 bits): the instruction after a CALLFN, where the 6507 waits.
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
    timing.armCycles = armCycles;
  };

  // The wait: at the instruction after the CALLFN (read only as an opcode in the loop) BCC to itself, after it BCS back to it; once the
  // time is up, the next read of it is the instruction itself. (The other reads, the ones a taken branch makes, get a NOP.)
  const read = cart.read.bind(cart);
  cart.read = (address) => {
    if (busyUntil < 0) {
      resume = (address + 1) & 0x1fff;
      return read(address);
    }
    const at = (address - resume) & 0x1fff;
    if (at === 0) {
      const now = cpuTime();
      if (now < busyUntil) return BCC;
      busyUntil = -1;
      if (timing.onCall) timing.onCall(timing.armCycles, Math.round((now - started) * NTSC_CPU_HZ));
      resume = (address + 1) & 0x1fff;
      return read(address);
    }
    if (at === 1) return 0xfe;
    if (at === 2) return BCS;
    if (at === 3) return 0xfc;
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
