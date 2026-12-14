// Stands in for JS7800's src/js/web/audio.js in the worker build (tools/js7800/build.js). The
// real module plays the sound through an AudioContext of the page; in the worker the samples go
// to the page as messages instead (see worker-entry.js), so all that is left is the sample rate
// Region.Reset asks for (two samples a scanline).
//
// Part of the JS7800 build: GNU General Public License, version 2 or later (see
// public/js7800/LICENSE).

export const hooks = {onReinit: null};

export function reinit(rate) {
  if (hooks.onReinit) hooks.onReinit(rate);
}
