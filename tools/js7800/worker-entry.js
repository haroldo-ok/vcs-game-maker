// The preview emulator's Atari 7800 backend. JS7800 (https://github.com/raz0red/js7800, GPL v2)
// is a JavaScript port of the ProSystem emulator; this worker runs its core (the prosystem
// modules, without the page, control bar or cartridge screen of its site) and speaks the same
// messages as public/js/stellerator-worker.js, so the page (public/index.html) drives it the
// same way as the 2600 emulators:
//
//   in:  {type: 'tick', timestamp}          one per display refresh; runs the frames that are due
//        {type: 'call', name, args}         loadRom, powerOn, pressReset ... (see CALLS below)
//        {type: 'key', code, down}          a keyboard press or release, mapped by setKeyMapping
//        {type: 'setting', name, value}     palette7800: which of JS7800's palettes the picture is in (0 to 6, see
//                                           Region.js: 0 ProSystem's, 1 to 3 Cool, Warm and Hot dark, 4 to 6 light)
//   out: {type: 'ready'}, {type: 'tickDone'}, {type: 'blank', width, height, aspect},
//        {type: 'frame', width, height, aspect, pixels}   RGBA, 320 pixels wide
//        {type: 'audio', frequency, samples}              mono float32 in -1..1
//        {type: 'auxaudio', frequency, samples}           the AtariVox's speech, as the 2600 workers send it
//        {type: 'peek', id, values}                       the bytes a peek call asked for
//
// aspect is how wide a pixel is shown, over how tall: a 7800 pixel (320 to a line) is half a TIA
// color clock, so it is one NTSC pixel, 0.91 as wide as tall.
//
// Build: `npm run build:js7800 -- <path of a js7800 checkout>` (tools/js7800/build.js).
//
// Copyright (C) the VCS Game Maker contributors. This file is built into one program with JS7800,
// so it is under the same license: the GNU General Public License, version 2 or (at your option)
// any later version. See public/js7800/LICENSE.

import * as Events from 'js7800/events.js';
import * as ProSystem from 'js7800/prosystem/ProSystem.js';
import * as Cartridge from 'js7800/prosystem/Cartridge.js';
import * as Database from 'js7800/prosystem/Database.js';
import * as Region from 'js7800/prosystem/Region.js';
import * as Maria from 'js7800/prosystem/Maria.js';
import * as Sound from 'js7800/prosystem/Sound.js';
import * as Memory from 'js7800/prosystem/Memory.js';
import * as Riot from 'js7800/prosystem/Riot.js';
import * as Tia from 'js7800/prosystem/Tia.js';
import {hooks as audioHooks} from './stubs/audio.js';
import {createAtariVox} from '../stellerator/atarivox.js';

const WIDTH = 320;
const HEIGHT = 240;
// The rows of Maria's surface the picture starts at (as JS7800's web/video.js shows them).
const TOP_ROW = {ntsc: 2, pal: 26};
const SURFACE_ROWS = 300;
const PIXEL_ASPECT = 0.91;
// The palette the picture starts in, until the page says otherwise (setting palette7800): ProSystem's, the colors the app's editors
// show (src/utils/palette-7800.js). JS7800 itself starts at 3 (Hot, dark).
const PALETTE_DEFAULT = 0;
Region.setPaletteIndex(PALETTE_DEFAULT);

// A refresh this early still counts as due, and after a stall only this many frames are run to
// catch up (as the 6502.ts worker does).
const TOLERANCE = 3;
const MAX_FRAMES_PER_TICK = 2;
const STALL_MS = 100;

// JS7800's input array: 0-5 are the left joystick (right, left, down, up, button 1, button 2),
// 6-11 the right one, then reset, select, pause, and the two difficulty switches (set is B).
const INPUT = {
  right: 0, left: 1, down: 2, up: 3, fire: 4, fire2: 5,
  reset: 12, select: 13, pause: 14, leftDifficulty: 15, rightDifficulty: 16,
};
const PORT_OFFSET = {left: 0, right: 6};
// A bit at 19200 baud in the CPU cycles the core counts (its RIOT's clock, 1.79 MHz): 7800basic's speech driver waits 1.5 times as long as
// the 2600's for its 62 cycles a bit.
const ATARIVOX_CYCLES_PER_BIT = 1789772.5 / 19200;

const state = {
  rom: null,
  poweredOn: true,
  running: false,
  input: new Array(17).fill(false),
  keyMapping: [],
  difficultyPro: {left: true, right: true},
  framePeriod: 1000 / 60,
  accumulator: 0,
  lastTimestamp: null,
  sampleRate: 31440,
  audio: [],
  audioLength: 0,
  // The two high-pass filter values that take the DC offset out of the unipolar samples.
  hpIn: 0,
  hpOut: 0,
  palette: new Uint32Array(256),
  topRow: TOP_ROW.ntsc,
  // The AtariVox (tools/stellerator/atarivox.js): whether one is plugged into the right port, and the one of the console that runs.
  atariVoxPlugged: false,
  atariVox: null,
};

const surface = new Array(WIDTH * SURFACE_ROWS).fill(0);

const post = (message, transfer) => self.postMessage(message, transfer || []);

const blank = () => post({type: 'blank', width: WIDTH, height: HEIGHT, aspect: PIXEL_ASPECT});

// ---- The core's page hooks -----------------------------------------------------------------------
audioHooks.onReinit = (rate) => {
  state.sampleRate = rate;
  Sound.SetSampleRate(rate);
};

Sound.SetStoreSoundCallback((samples, ym, length) => {
  const chunk = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    // As JS7800's web/audio.js mixes them: TIA and POKEY are 0..255, the YM2151 is signed.
    const level = ym ? ((samples[i] / 255) + (ym[i] / 128)) / 2 : samples[i] / 255;
    // A first-order high-pass (about 20 Hz) so silence sits at 0 and not at a DC level.
    const out = 0.996 * (state.hpOut + level - state.hpIn);
    state.hpIn = level;
    state.hpOut = out;
    chunk[i] = out;
  }
  state.audio.push(chunk);
  state.audioLength += length;
});

Maria.SetSurface(surface);

// Cartridge, Riot and Sound finish setting up on JS7800's "init" event; Cartridge reads the
// region constants from it.
Events.fireEvent('init', {Region, keyboardData: state.input});

// There is no high score cartridge: a game that asks for one goes on without it.
Events.fireEvent('highScoreCallbackChanged', {
  getRom: () => null,
  loadSram: (callback) => callback(null),
  write: () => {},
});

// ---- Picture and sound -----------------------------------------------------------------------------
const loadPalette = () => {
  const pal = Cartridge.GetRegion() === Region.REGION_PAL;
  const colors = pal ? Region.getPalPalette() : Region.getNtscPalette();
  for (let i = 0; i < 256; i++) {
    const r = colors[i * 3] & 0xff;
    const g = colors[i * 3 + 1] & 0xff;
    const b = colors[i * 3 + 2] & 0xff;
    // RGBA bytes in a little-endian Uint32.
    state.palette[i] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
  }
  state.topRow = pal ? TOP_ROW.pal : TOP_ROW.ntsc;
};

const postFrame = () => {
  const pixels = new Uint32Array(WIDTH * HEIGHT);
  const palette = state.palette;
  let src = state.topRow * WIDTH;
  for (let i = 0; i < pixels.length; i++) pixels[i] = palette[surface[src++] & 0xff];
  post({type: 'frame', width: WIDTH, height: HEIGHT, aspect: PIXEL_ASPECT, pixels: pixels.buffer}, [pixels.buffer]);
};

const postAudio = () => {
  if (!state.audioLength) return;
  const samples = new Float32Array(state.audioLength);
  let at = 0;
  state.audio.forEach((chunk) => {
    samples.set(chunk, at);
    at += chunk.length;
  });
  state.audio = [];
  state.audioLength = 0;
  post({type: 'audio', frequency: state.sampleRate, samples: samples.buffer}, [samples.buffer]);
};

// ---- AtariVox ----------------------------------------------------------------------------------------
// The program's writes to SWCHA and CTLSWA are the serial line to the speech chip and the memory's bus, and a read of SWCHA shows the chip's
// READY line on bit 1 and the memory's data line on bit 2 (see tools/js7800/build.js, which has the core call the hook).
Memory.SetPortHook({
  write: (register, value, cycle) => {
    if (state.atariVox) state.atariVox.write(register, value, cycle);
  },
  read: (value) => (state.atariVox ? state.atariVox.read(value) : value),
});

// A new AtariVox for the console that has just started (the chip loads in the background; what the program sends meanwhile waits). Its
// memory is kept for as long as the worker lives.
const plugAtariVox = () => {
  // (The chip's files are the 2600 workers', in public/js.)
  const vox = createAtariVox({cyclesPerBit: ATARIVOX_CYCLES_PER_BIT, chipBase: '../js/'});
  state.atariVox = vox;
  vox.attach().then(() => {
    if (state.atariVox === vox) vox.state.chip.reset();
  }).catch((error) => console.error('JS7800 worker: ' + (error && error.message ? error.message : error)));
};

// The speech of the frame just run goes to the page as the same auxiliary audio the 2600 workers send.
const postAtariVox = () => {
  const vox = state.atariVox;
  if (!vox) return;
  vox.flush(Riot.GetCycles());
  const samples = vox.render(state.framePeriod);
  if (samples) post({type: 'auxaudio', frequency: vox.sampleRate, samples: samples.buffer}, [samples.buffer]);
};

// ---- Running -----------------------------------------------------------------------------------------
const applySwitches = () => {
  state.input[INPUT.leftDifficulty] = !state.difficultyPro.left;
  state.input[INPUT.rightDifficulty] = !state.difficultyPro.right;
};

const stop = () => {
  if (ProSystem.IsActive()) ProSystem.Close();
  state.running = false;
  state.audio = [];
  state.audioLength = 0;
};

// Loads the ROM into a fresh console and switches it on, as JS7800's startEmu does. Returns
// whether the cartridge was accepted.
const start = () => {
  stop();
  if (!state.rom || !state.poweredOn) {
    blank();
    return false;
  }
  const data = Array.from(state.rom);
  if (Cartridge.Load(data, data.length) === false || !Cartridge.IsLoaded()) {
    console.error('JS7800 worker: the cartridge was not accepted');
    blank();
    return false;
  }
  Database.Load(Cartridge.GetDigest());
  Events.fireEvent('onCartridgeLoaded', Cartridge);
  state.input.fill(false);
  applySwitches();
  state.hpIn = state.hpOut = 0;
  surface.fill(0);
  // (The console's cycle count starts again at 0: so does the AtariVox's line.)
  state.atariVox = null;
  if (state.atariVoxPlugged) plugAtariVox();
  ProSystem.Reset(() => {
    state.running = true;
  });
  loadPalette();
  state.framePeriod = 1000 / (ProSystem.GetFrequency() || 60);
  state.accumulator = 0;
  state.lastTimestamp = null;
  return true;
};

const stepFrame = () => {
  ProSystem.ExecuteFrame(state.input);
  Sound.Store();
  postAtariVox();
};

const runTick = (timestamp) => {
  if (!state.running || !ProSystem.IsActive()) return;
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
  }
};

const handleKey = (code, down) => {
  const binding = state.keyMapping.find((entry) => entry.code === code && entry.kind !== 'keypad');
  if (!binding) return;
  const index = INPUT[binding.control];
  if (index === undefined || index > INPUT.fire2) return;
  state.input[index + PORT_OFFSET[binding.port === 'right' ? 'right' : 'left']] = !!down;
};

const CALLS = {
  loadRom: (bytes) => {
    state.rom = new Uint8Array(bytes);
    start();
  },
  powerOn: () => {
    state.poweredOn = true;
    start();
  },
  powerOff: () => {
    state.poweredOn = false;
    stop();
    blank();
  },
  clearRom: () => {
    state.rom = null;
    stop();
    blank();
  },
  pressReset: () => {
    state.input[INPUT.reset] = true;
  },
  releaseReset: () => {
    state.input[INPUT.reset] = false;
  },
  pressSelect: () => {
    state.input[INPUT.select] = true;
  },
  releaseSelect: () => {
    state.input[INPUT.select] = false;
  },
  pressPause: () => {
    state.input[INPUT.pause] = true;
  },
  releasePause: () => {
    state.input[INPUT.pause] = false;
  },
  // The 7800 has no color switch (its place on the console is the pause button).
  setColorMode: () => {},
  setDifficulty: (port, pro) => {
    state.difficultyPro[port === 'right' ? 'right' : 'left'] = !!pro;
    applySwitches();
  },
  // No keypad on the 7800 backend yet.
  setKeypadMode: () => {},
  setAtariVox: (enabled) => {
    state.atariVoxPlugged = !!enabled;
    if (!enabled) state.atariVox = null;
    else if (state.running && !state.atariVox) plugAtariVox();
  },
  setKeyMapping: (mapping) => {
    state.keyMapping = Array.isArray(mapping) ? mapping : [];
  },
  // The bytes at the addresses (the 7800's memory map, as the 6502 reads it: RAM, its mirrors, the cartridge), posted back
  // with the id; for a watch of a game's variables by symbol (tests/js7800/ramwatch.cjs).
  peek: (addresses, id) => {
    post({type: 'peek', id, values: (Array.isArray(addresses) ? addresses : []).map((address) => Memory.Read(address & 0xFFFF) & 0xFF)});
  },
  // For the tests: the TIA's sound registers as last written (AUDC0, AUDC1, AUDF0, AUDF1, AUDV0, AUDV1; they cannot be read by the
  // program), and the bytes the AtariVox's speech chip has been sent (the last 128).
  tiaSound: (id) => {
    post({type: 'peek', id, values: Tia.GetSoundRegisters()});
  },
  atariVoxSent: (id) => {
    post({type: 'peek', id, values: state.atariVox ? state.atariVox.state.sent.slice() : []});
  },
};

const handle = (message) => {
  switch (message.type) {
    case 'tick':
      runTick(message.timestamp);
      post({type: 'tickDone'});
      break;
    case 'call': {
      const fn = CALLS[message.name];
      if (typeof fn !== 'function') break;
      const args = (message.args || []).map((arg) => (arg instanceof ArrayBuffer ? new Uint8Array(arg) : arg));
      fn(...args);
      break;
    }
    case 'key':
      handleKey(message.code, message.down);
      break;
    case 'setting':
      if (message.name === 'palette7800') {
        const index = Number(message.value);
        Region.setPaletteIndex(Number.isInteger(index) && index >= 0 && index <= 6 ? index : PALETTE_DEFAULT);
        loadPalette();
      }
      break;
  }
};

self.onmessage = (event) => {
  try {
    handle(event.data);
  } catch (error) {
    console.error('JS7800 worker:', error);
    post({type: 'crashed', message: String((error && error.message) || error)});
  }
};

blank();
post({type: 'ready'});
