// Stands in for JS7800's src/js/web/mouse.js in the worker build (tools/js7800/build.js). The
// real module tracks the mouse on the page's canvas for light gun games; the worker has no page,
// and the app's 7800 games use joysticks, so the light gun never fires.
//
// Part of the JS7800 build: GNU General Public License, version 2 or later (see
// public/js7800/LICENSE).

export function enableMouseTracking() {}

export function isLeftButtonDown() {
  return false;
}

export function getLightGunScanline() {
  return 0;
}

export function getLightGunCycle() {
  return 0;
}
