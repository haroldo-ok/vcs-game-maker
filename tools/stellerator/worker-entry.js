'use strict';

// The preview emulator's 6502.ts backend. 6502.ts (https://github.com/6502ts/6502.ts, MIT) is
// the TypeScript Atari 2600 emulator behind Stellerator; this worker runs its machine model and
// speaks the same messages as public/js/gopher2600-worker.js, so the page (public/index.html)
// drives either one the same way:
//
//   in:  {type: 'tick', timestamp}          one per display refresh; runs the frames that are due
//        {type: 'call', name, args}         loadRom, powerOn, setColorMode ... (see CALLS below)
//        {type: 'key', code, down}          a keyboard press or release, mapped by setKeyMapping
//        {type: 'setting', name, value}     cpuAccuracy (restarts the ROM); adaptiveFrameSkip is ignored
//   out: {type: 'ready'}, {type: 'tickDone'}, {type: 'blank', width, height},
//        {type: 'frame', width, height, pixels}      RGBA, 160 pixels wide
//        {type: 'audio', frequency, samples}         mono float32 in -1..1
//
// There is no keypad controller in 6502.ts, so the worker plays one (see installKeypadBus).
//
// Build: `npm run build:stellerator` (tools/stellerator/build.js).

const Board = require('6502.ts/lib/machine/stella/Board').default;
const Config = require('6502.ts/lib/machine/stella/Config').default;
const CartridgeFactory = require('6502.ts/lib/machine/stella/cartridge/CartridgeFactory').default;
const ArrayBufferSurface = require('6502.ts/lib/video/surface/ArrayBufferSurface').default;
const AudioOutputBuffer = require('6502.ts/lib/tools/AudioOutputBuffer').default;
const CpuFactory = require('6502.ts/lib/machine/cpu/Factory').default;
const palettes = require('6502.ts/lib/machine/stella/tia/palette');
const {matchDriverFractionalFetchers, cartridgeTypeOf} = require('./dpcplus-driver');
const {timeDpcPlusArm} = require('./dpcplus-arm-time');
const CartridgePXE = require('./pxe/CartridgePXE');
const CartridgeCDFJPlus = require('./cdf/CartridgeCDFJPlus');
const {createAtariVox} = require('./atarivox');

const FRAME_WIDTH = 160;
const MAX_FRAME_HEIGHT = 320;
const IDLE_WIDTH = 160;
const IDLE_HEIGHT = 220;
// gopher2600 shows 220 lines of an NTSC picture (also PAL60, which has NTSC timing), the first of them 6 lines above where 6502.ts
// starts a frame by default, so a ROM fills the screen the same way in both (6502.ts alone made a picture 212 lines tall, which is
// shown in a box of a different shape than gopher2600's, so everything in it looked taller). The frame manager counts lines from the end of VSYNC.
const NTSC_FRAME_START = 23;
const NTSC_PICTURE_LINES = 200; // plus the 20 lines the frame manager adds: 220 lines

// A refresh this early still counts as due (ordinary timing jitter on a 60 Hz display must not
// skip or double a frame), and after a stall only this many frames are run to catch up.
const TOLERANCE = 3;
const MAX_FRAMES_PER_TICK = 2;
const STALL_MS = 100;
// How many TIA color clocks one slice of emulation runs before the frame count is checked.
const SLICE_CLOCKS = 228 * 2;
const MAX_SLICES_PER_FRAME = 400;

const state = {
  debug: false,
  // The keypad controllers: whether one is plugged into a port, and the key held on it.
  keypad: {left: {mode: false, key: null}, right: {mode: false, key: null}},
  swcha: 0xff,
  // The AtariVox (see atarivox.js): whether one is plugged into the right port, and the one of the current board.
  atariVoxPlugged: false,
  atariVox: null,
  debugWatch: [],
  // The row of the frame where the picture begins (the first line drawn with VBLANK off), of the last whole frame.
  pictureTop: 0,
  pictureTopNow: -1,
  debugLastCpuCycles: 0,
  debugLastBusyCycles: 0,
  busyCycles: 0,
  board: null,
  rom: null,
  tvSpec: 'NTSC',
  // PAL60: NTSC timing with the PAL colors (a PAL console's color signal at 60 Hz).
  pal60: false,
  poweredOn: true,
  loading: false,
  pendingTicks: [],
  cpuAccuracy: 'cycle',
  framePeriod: 1000 / 60,
  accumulator: 0,
  lastTimestamp: null,
  frames: 0,
  lastSurface: null,
  audioChunks: [],
  // The two high-pass filter values that take the DC offset out of the unipolar PCM output.
  hpIn: 0,
  hpOut: 0,
  keyMapping: [],
  // The front panel, kept here so a new board (power cycle, new ROM) gets the same switches.
  colorMode: true,
  difficultyPro: {left: true, right: true},
};

const post = (message, transfer) => self.postMessage(message, transfer || []);

const blank = () => post({type: 'blank', width: IDLE_WIDTH, height: IDLE_HEIGHT});

const applyPanel = () => {
  if (!state.board) return;
  const panel = state.board.getControlPanel();
  // The switches read as "pressed" when true: the color switch is B&W and a difficulty switch
  // is B (amateur) when set.
  panel.getColorSwitch().toggle(!state.colorMode);
  panel.getDifficultySwitchP0().toggle(!state.difficultyPro.left);
  panel.getDifficultySwitchP1().toggle(!state.difficultyPro.right);
};

const destroyBoard = () => {
  if (state.board) state.board.suspend();
  state.board = null;
  state.lastSurface = null;
  state.audioChunks = [];
  state.hpIn = state.hpOut = 0;
};

// The save data of a PXE game (see CartridgePXE's nvStores) is kept in the browser's IndexedDB, under the game's key, so it is still there after
// a reload of the page (a new build of the project is a new game).
const SAVE_DB = 'vcsgm-pxe-save';
const openSaveDb = () => new Promise((resolve, reject) => {
  if (typeof indexedDB === 'undefined') {
    reject(new Error('no IndexedDB'));
    return;
  }
  const request = indexedDB.open(SAVE_DB, 1);
  request.onupgradeneeded = () => request.result.createObjectStore('saves');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const restoreSavedData = async (key) => {
  if (CartridgePXE.nvStores.has(key)) return;
  try {
    const db = await openSaveDb();
    const slots = await new Promise((resolve, reject) => {
      const request = db.transaction('saves').objectStore('saves').get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (Array.isArray(slots)) CartridgePXE.nvStores.set(key, slots.map((slot) => (slot ? Uint8Array.from(slot) : slot)));
  } catch (error) {
    // (No saved data, or no way to keep it: the game starts fresh.)
  }
};
CartridgePXE.nvSink = (key, slots) => {
  openSaveDb().then((db) => {
    db.transaction('saves', 'readwrite').objectStore('saves').put(slots.map((slot) => (slot ? Array.from(slot) : slot)), key);
  }).catch(() => {});
};

const createBoard = async () => {
  destroyBoard();
  if (!state.rom || !state.poweredOn) return;
  const pal = state.tvSpec === 'PAL';
  const config = Config.create({
    tvMode: pal ? 1 : 0, // Config.TvMode.pal and .ntsc (a const enum, gone at run time)
    enableAudio: true,
    pcmAudio: true,
    emulatePaddles: false,
    randomSeed: (Math.random() * 0x7fffffff) | 0,
    frameStart: pal ? -1 : NTSC_FRAME_START,
    cpuType: state.cpuAccuracy === 'instruction' ? CpuFactory.Type.batchedAccess : CpuFactory.Type.stateMachine,
  });
  // A PXE ROM is an ARM ELF file, run by CartridgePXE (see pxe/CartridgePXE.js), a CDFJ+ ROM by CartridgeCDFJPlus; the others are cartridges of 6502.ts.
  let cartridge;
  if (CartridgePXE.matchesBuffer(state.rom)) {
    await restoreSavedData(CartridgePXE.keyOf(state.rom));
    cartridge = new CartridgePXE(state.rom, {tvSpec: state.pal60 ? 'PAL60' : state.tvSpec === 'PAL' ? 'PAL' : 'NTSC'});
    await cartridge.init();
    // A frame whose game code takes longer than a cartridge gives it goes to the page, for the build log.
    cartridge.onOverrun = (message) => post({type: 'pxeOverrun', message});
  } else if (CartridgeCDFJPlus.matchesBuffer(state.rom)) {
    // A CDFJ+ ROM (6502.ts's CartridgeCDF runs CDF0, CDF1 and CDFJ of 32K only): see cdf/CartridgeCDFJPlus.js.
    cartridge = new CartridgeCDFJPlus(state.rom);
    await cartridge.init();
  } else {
    // (The type is given for a DPC+ ROM: see cartridgeTypeOf.)
    cartridge = await new CartridgeFactory().createCartridge(state.rom, cartridgeTypeOf(state.rom));
    // (The fractional fetchers of a DPC+ cartridge count the rows of the playfield; see dpcplus-driver.js.)
    matchDriverFractionalFetchers(cartridge, state.rom);
    // (The ARM of a DPC+ cartridge keeps the 6507 waiting while it runs, as on the hardware: see dpcplus-arm-time.js.)
    timeDpcPlusArm(cartridge);
  }
  const board = new Board(config, cartridge);
  // The field is private to 6502.ts (like the palette below); the frame is this many lines plus 20.
  if (!pal && board._tia && board._tia._frameManager) board._tia._frameManager._kernelLines = NTSC_PICTURE_LINES;
  // Notes the row where VBLANK goes off (the frame manager is private to 6502.ts, like the field above); a frame ends at its VSYNC.
  const frameManager = board._tia && board._tia._frameManager;
  if (frameManager) {
    const nextLine = frameManager.nextLine.bind(frameManager);
    const setVsync = frameManager.setVsync.bind(frameManager);
    let blankAtLineStart = true;
    frameManager.nextLine = () => {
      if (!blankAtLineStart && state.pictureTopNow < 0 && frameManager.isRendering()) state.pictureTopNow = frameManager.getCurrentLine();
      blankAtLineStart = frameManager.vblank;
      nextLine();
    };
    frameManager.setVsync = (vsync) => {
      if (vsync && !frameManager._vsync) {
        state.pictureTop = Math.max(0, state.pictureTopNow);
        state.pictureTopNow = -1;
      }
      setVsync(vsync);
    };
  }
  board.getVideoOutput().setSurfaceFactory(() =>
    ArrayBufferSurface.createFromArrayBuffer(FRAME_WIDTH, MAX_FRAME_HEIGHT,
        new ArrayBuffer(FRAME_WIDTH * MAX_FRAME_HEIGHT * 4)));
  board.getVideoOutput().newFrame.addHandler((surface) => {
    state.frames++;
    state.lastSurface = surface;
  });
  const pcm = board.getPCMChannel();
  pcm.setFrameBufferFactory(() => new AudioOutputBuffer(new Float32Array(pcm.getFrameSize()), pcm.getSampleRate()));
  pcm.newFrame.addHandler((buffer) => {
    state.audioChunks.push({rate: buffer.getSampleRate(), content: buffer.getContent().slice(0, buffer.getLength())});
  });
  // The TIA picks its palette from the TV mode, which also sets the timing; PAL60 wants the PAL
  // palette at NTSC timing, so it is swapped in (the field is private to 6502.ts).
  if (state.pal60 && board._tia) board._tia._palette = palettes.PAL;
  board.setAudioEnabled(true);
  board.reset();
  state.board = board;
  state.swcha = 0xff;
  if (state.keypad.left.mode || state.keypad.right.mode) installKeypadBus();
  state.atariVox = null;
  if (state.atariVoxPlugged) plugAtariVox();
  state.busyCycles = 0;
  state.debugLastBusyCycles = 0;
  state.debugLastCpuCycles = 0;
  if (state.debug) installCycleCounter();
  state.frames = 0;
  state.accumulator = 0;
  state.lastTimestamp = null;
  state.framePeriod = pal ? 20 : 1000 / 60;
  applyPanel();
};

// Counts the CPU cycles in which the 6507 actually ran, as opposed to the ones it spent halted by
// WSYNC (waiting for the end of a scanline). 6502.ts calls the CPU's cycle() once per CPU cycle, so
// wrapping it on this board is enough; the wrapper only exists while the overlay is on. With
// "Instruction" accuracy a call runs a whole instruction, so the count is only exact in "Cycle exact".
const installCycleCounter = () => {
  const cpu = state.board && state.board.getCpu();
  if (!cpu || cpu.__cycleCounter) return;
  const cycle = cpu.cycle.bind(cpu);
  cpu.cycle = () => {
    if (!cpu.isHalt()) state.busyCycles++;
    return cycle();
  };
  cpu.__cycleCounter = true;
};

// How many scanlines of the picture the kernel drew: down to the last line that is not a single color (the picture of a project with a
// color for every row is made of such lines where nothing is drawn). The line before the picture is the first row of the frame.
const drawnLines = () => {
  const surface = state.lastSurface;
  if (!surface) return 0;
  const pixels = surface.getBuffer();
  const rows = Math.min(Math.floor(pixels.length / FRAME_WIDTH), MAX_FRAME_HEIGHT, 240);
  let last = -1;
  for (let row = rows - 1; row >= 0 && last < 0; row--) {
    const start = row * FRAME_WIDTH;
    const first = pixels[start];
    for (let x = 1; x < FRAME_WIDTH; x++) {
      if (pixels[start + x] !== first) {
        last = row;
        break;
      }
    }
  }
  return Math.max(0, last + 1 - state.pictureTop);
};

// The debug overlay's numbers (App.vue shows them): registers, the program counter, and how long the
// frame was, in scanlines and CPU cycles. Only sent while the overlay is on.
const postDebug = () => {
  const board = state.board;
  if (!state.debug || !board) return;
  const cpu = board.getCpu();
  const {a, x, y, s, flags} = cpu.state;
  const cpuCycles = board._cpuCycles;
  post({
    type: 'debug',
    pc: cpu.getLastInstructionPointer(),
    a, x, y, s, flags,
    scanlines: board.getVideoOutput().getHeight(),
    kernelLines: drawnLines(),
    cpuCycles: cpuCycles - state.debugLastCpuCycles,
    busyCycles: state.cpuAccuracy === 'instruction' ? null : state.busyCycles - state.debugLastBusyCycles,
    frame: state.frames,
    variables: state.debugWatch.map(({name, address}) => {
      // A DPC+ display memory byte (see DISPLAY_RAM_BASE in src/hooks/debug-symbols.js) is read from the cartridge's memory.
      if (address >= 0x10000) {
        const ram = board._cartridge && board._cartridge._imageRam;
        return [name, ram ? ram[address - 0x10000] : 0];
      }
      // Superchip RAM is written at $1000-$107F and read back from $1080-$10FF.
      const readAddress = (address & 0x1F80) === 0x1000 ? address + 0x80 : address;
      return [name, board.getBus().peek(readAddress)];
    }),
  });
  state.debugLastCpuCycles = cpuCycles;
  state.debugLastBusyCycles = state.busyCycles;
};

const postFrame = () => {
  const surface = state.lastSurface;
  if (!surface || !state.board) return;
  const height = Math.min(state.board.getVideoOutput().getHeight(), MAX_FRAME_HEIGHT);
  const pixels = new Uint32Array(FRAME_WIDTH * height);
  pixels.set(surface.getBuffer().subarray(0, pixels.length));
  post({type: 'frame', width: FRAME_WIDTH, height, pixels: pixels.buffer}, [pixels.buffer]);
};

// The PCM output is unipolar (0..1); a one-pole high-pass filter centers it so the speaker is
// not pushed by a constant level and the start and end of a sound do not click.
const postAudio = () => {
  const chunks = state.audioChunks;
  state.audioChunks = [];
  if (!chunks.length) return;
  let length = 0;
  chunks.forEach((chunk) => (length += chunk.content.length));
  const samples = new Float32Array(length);
  let index = 0;
  let hpIn = state.hpIn;
  let hpOut = state.hpOut;
  chunks.forEach((chunk) => {
    for (let i = 0; i < chunk.content.length; i++) {
      const input = chunk.content[i];
      hpOut = input - hpIn + 0.995 * hpOut;
      hpIn = input;
      samples[index++] = hpOut;
    }
  });
  state.hpIn = hpIn;
  state.hpOut = hpOut;
  post({type: 'audio', frequency: chunks[0].rate, samples: samples.buffer}, [samples.buffer]);
};

// Emulates until the board has produced one more frame.
const stepFrame = () => {
  const board = state.board;
  const target = state.frames + 1;
  for (let i = 0; state.frames < target && i < MAX_SLICES_PER_FRAME; i++) board.tick(SLICE_CLOCKS);
};

const runTick = (timestamp) => {
  if (!state.board) return;
  let elapsed = state.lastTimestamp === null ? state.framePeriod : timestamp - state.lastTimestamp;
  state.lastTimestamp = timestamp;
  if (elapsed > STALL_MS || elapsed < 0) elapsed = state.framePeriod;
  state.accumulator += elapsed;
  let ran = 0;
  while (state.accumulator >= state.framePeriod - TOLERANCE && ran < MAX_FRAMES_PER_TICK) {
    state.accumulator -= state.framePeriod;
    stepFrame();
    ran++;
  }
  if (state.accumulator > state.framePeriod) state.accumulator = state.framePeriod;
  if (ran) {
    postFrame();
    postAudio();
    postAtariVox();
    postDebug();
  }
};

const portFrom = (name) => (name === 'right' ? 1 : 0);

const joystickFor = (port) => (port === 1 ? state.board.getJoystick1() : state.board.getJoystick0());

// ---- Keypad controllers ------------------------------------------------------------------------
// 6502.ts has no keypad, so the worker plays one. The program picks a row by writing a 0 to one of
// the four joystick direction lines of SWCHA (the upper nibble for the left port, the lower for the
// right), and reads which column the held key is in from three input bits: INPT0, INPT1 and INPT4
// for the left port, INPT2, INPT3 and INPT5 for the right (bit 7 is 0 for the pressed column). This
// follows gopher2600's keypad.
const KEYPAD_ROW = {'1': 0, '2': 0, '3': 0, '4': 1, '5': 1, '6': 1, '7': 2, '8': 2, '9': 2, '*': 3, '0': 3, '#': 3};
const KEYPAD_COLUMN = {'1': 0, '4': 0, '7': 0, '*': 0, '2': 1, '5': 1, '8': 1, '0': 1, '3': 2, '6': 2, '9': 2, '#': 2};
const KEYPAD_ROW_MASK = [0xe0, 0xd0, 0xb0, 0x70];

// The column (0-2) the held key of a port shows on right now, or -1.
const keypadColumn = (port) => {
  const keypad = state.keypad[port];
  if (!keypad.mode || keypad.key === null) return -1;
  const lines = port === 'left' ? state.swcha & 0xf0 : (state.swcha & 0x0f) << 4;
  const row = KEYPAD_ROW[keypad.key];
  return (lines & KEYPAD_ROW_MASK[row]) === lines ? KEYPAD_COLUMN[keypad.key] : -1;
};

// Wraps the board's bus once: remembers what the program writes to SWCHA, and answers the input
// registers of a port with a keypad plugged in from its keys instead of the joystick.
const installKeypadBus = () => {
  const bus = state.board && state.board.getBus();
  if (!bus || bus.__keypadInstalled) return;
  const read = bus.read.bind(bus);
  const write = bus.write.bind(bus);
  bus.read = (address) => {
    const value = read(address);
    if (!state.keypad.left.mode && !state.keypad.right.mode) return value;
    const masked = address & 0x1fff;
    if (masked & 0x1080) return value;
    const register = masked & 0x0f;
    // INPT0, INPT1, INPT4 are the left port's columns; INPT2, INPT3, INPT5 the right's.
    const left = {8: 0, 9: 1, 12: 2}[register];
    const right = {10: 0, 11: 1, 13: 2}[register];
    const port = left !== undefined ? 'left' : right !== undefined ? 'right' : null;
    if (!port || !state.keypad[port].mode) return value;
    const column = port === 'left' ? left : right;
    return (value & 0x7f) | (keypadColumn(port) === column ? 0 : 0x80);
  };
  bus.write = (address, value) => {
    const masked = address & 0x1fff;
    // SWCHA: not the cartridge (A12), RIOT (A7), I/O not timer (A9 set, A2 clear), register 0.
    if (!(masked & 0x1000) && (masked & 0x80) && (masked & 0x200) && !(masked & 0x4) && (masked & 3) === 0) {
      state.swcha = value & 0xff;
    }
    write(address, value);
  };
  bus.__keypadInstalled = true;
};

// ---- AtariVox ------------------------------------------------------------------------------------
// The program's writes to SWCHA and SWACNT are the serial line to the speech chip, and a read of SWCHA shows the chip's READY line on
// bit 1 (see atarivox.js). Wraps the board's bus once, like the keypad above.
const installAtariVoxBus = () => {
  const bus = state.board && state.board.getBus();
  if (!bus || bus.__atariVoxInstalled) return;
  const read = bus.read.bind(bus);
  const write = bus.write.bind(bus);
  // Register 0 (SWCHA) and 1 (SWACNT) of the RIOT's I/O: not the cartridge (A12), RIOT (A7), I/O not timer (A9 set, A2 clear).
  const riotRegister = (address) => {
    const masked = address & 0x1fff;
    if ((masked & 0x1000) || !(masked & 0x80) || !(masked & 0x200) || (masked & 0x4)) return -1;
    return masked & 3;
  };
  bus.read = (address) => {
    const value = read(address);
    if (state.atariVox && riotRegister(address) === 0) return state.atariVox.read(value);
    return value;
  };
  bus.write = (address, value) => {
    if (state.atariVox) {
      const register = riotRegister(address);
      if (register === 0 || register === 1) state.atariVox.write(register, value & 0xff, state.board._cpuCycles);
    }
    write(address, value);
  };
  bus.__atariVoxInstalled = true;
};

// Plugs an AtariVox into the right port of the current board (the chip loads in the background; what the program sends meanwhile waits).
const plugAtariVox = () => {
  if (!state.board) return;
  installAtariVoxBus();
  const vox = createAtariVox();
  state.atariVox = vox;
  vox.attach().then(() => {
    if (state.atariVox === vox) vox.state.chip.reset();
  }).catch((error) => console.error('6502.ts worker: ' + (error && error.message ? error.message : error)));
};

// The speech of the frame just run goes to the page as the same auxiliary audio gopher2600 sends.
const postAtariVox = () => {
  const vox = state.atariVox;
  if (!vox) return;
  vox.flush(state.board._cpuCycles);
  const samples = vox.render(state.framePeriod);
  if (samples) post({type: 'auxaudio', frequency: vox.sampleRate, samples: samples.buffer}, [samples.buffer]);
};

const handleKey = (code, down) => {
  if (!state.board) return;
  // A key is a keypad key while its port has a keypad plugged in, and a joystick control otherwise.
  const binding = state.keyMapping.find((entry) => entry.code === code &&
    (entry.kind === 'keypad') === state.keypad[entry.port === 'right' ? 'right' : 'left'].mode);
  if (!binding) return;
  if (binding.kind === 'keypad') {
    const keypad = state.keypad[binding.port === 'right' ? 'right' : 'left'];
    if (down) keypad.key = binding.control;
    else if (keypad.key === binding.control) keypad.key = null;
    return;
  }
  const joystick = joystickFor(portFrom(binding.port));
  switch (binding.control) {
    case 'up': joystick.getUp().toggle(down); break;
    case 'down': joystick.getDown().toggle(down); break;
    case 'left': joystick.getLeft().toggle(down); break;
    case 'right': joystick.getRight().toggle(down); break;
    case 'fire': joystick.getFire().toggle(down); break;
  }
};

const panelSwitch = (pick, down) => {
  if (state.board) pick(state.board.getControlPanel()).toggle(down);
};

const CALLS = {
  loadRom: async (bytes, spec) => {
    state.rom = new Uint8Array(bytes);
    state.tvSpec = spec === 'PAL' ? 'PAL' : 'NTSC';
    state.pal60 = spec === 'PAL60';
    await createBoard();
  },
  powerOn: async () => {
    state.poweredOn = true;
    await createBoard();
  },
  powerOff: () => {
    state.poweredOn = false;
    destroyBoard();
    blank();
  },
  clearRom: () => {
    state.rom = null;
    destroyBoard();
    blank();
  },
  pressReset: () => panelSwitch((panel) => panel.getResetButton(), true),
  releaseReset: () => panelSwitch((panel) => panel.getResetButton(), false),
  pressSelect: () => panelSwitch((panel) => panel.getSelectSwitch(), true),
  releaseSelect: () => panelSwitch((panel) => panel.getSelectSwitch(), false),
  setColorMode: (color) => {
    state.colorMode = !!color;
    applyPanel();
  },
  setDifficulty: (port, pro) => {
    state.difficultyPro[port === 'right' ? 'right' : 'left'] = !!pro;
    applyPanel();
  },
  setKeypadMode: (port, enabled) => {
    const keypad = state.keypad[port === 'right' ? 'right' : 'left'];
    keypad.mode = !!enabled;
    keypad.key = null;
    if (keypad.mode) installKeypadBus();
  },
  setAtariVox: (enabled) => {
    state.atariVoxPlugged = !!enabled;
    if (!enabled) state.atariVox = null;
    else if (state.board && !state.atariVox) plugAtariVox();
  },
  setKeyMapping: (mapping) => {
    state.keyMapping = Array.isArray(mapping) ? mapping : [];
  },
};

// Messages are handled one at a time: loading a ROM is asynchronous, and a tick or a key that
// arrives meanwhile waits for it.
let queue = Promise.resolve();
const handle = async (message) => {
  switch (message.type) {
    case 'tick':
      runTick(message.timestamp);
      post({type: 'tickDone'});
      break;
    case 'call': {
      const fn = CALLS[message.name];
      if (typeof fn !== 'function') break;
      const args = message.args.map((arg) => (arg instanceof ArrayBuffer ? new Uint8Array(arg) : arg));
      await fn(...args);
      break;
    }
    case 'key':
      handleKey(message.code, message.down);
      break;
    case 'setting':
      if (message.name === 'debugWatch') {
        state.debugWatch = Array.isArray(message.value) ? message.value : [];
      }
      if (message.name === 'debugOverlay') {
        state.debug = !!message.value;
        state.debugLastCpuCycles = state.board ? state.board._cpuCycles : 0;
        state.debugLastBusyCycles = state.busyCycles;
        if (state.debug) installCycleCounter();
      }
      if (message.name === 'cpuAccuracy' && message.value !== state.cpuAccuracy) {
        state.cpuAccuracy = message.value === 'instruction' ? 'instruction' : 'cycle';
        if (state.rom) await createBoard();
      }
      break;
  }
};

self.onmessage = (event) => {
  queue = queue.then(() => handle(event.data)).catch((error) => {
    console.error('6502.ts worker:', error);
    post({type: 'crashed', message: String((error && error.message) || error)});
  });
};

blank();
post({type: 'ready'});
