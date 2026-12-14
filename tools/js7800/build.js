'use strict';

// Bundles the JS7800 emulator core and tools/js7800/worker-entry.js into public/js7800 (committed,
// like the 6502.ts worker, so a normal build needs no extra step). The JS7800 source is not part
// of this repository: clone https://github.com/raz0red/js7800 at the commit in
// public/js7800/SOURCE.txt and pass its folder:
//
//   npm run build:js7800 -- ../js7800
//
// Only the emulator core (src/js/prosystem and the event bus) goes in. Three modules that need a
// page or a generated file are replaced by tools/js7800/stubs (the mouse for the light gun, the
// AudioContext, and the database of released games). The license texts are copied next to the
// worker, which is GPL v2 like JS7800.
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..', '..');
const source = path.resolve(process.argv[2] || process.env.JS7800_SRC || path.join(root, '..', 'js7800'));
const sourceJs = path.join(source, 'src', 'js');
if (!fs.existsSync(path.join(sourceJs, 'prosystem', 'ProSystem.js'))) {
  console.error('JS7800 source not found at ' + source + ' (pass the folder of a js7800 checkout)');
  process.exit(1);
}
const outDir = path.join(root, 'public', 'js7800');

const STUBS = [
  {match: /[\\/]web[\\/]mouse\.js$/, file: 'mouse.js'},
  {match: /[\\/]web[\\/]audio\.js$/, file: 'audio.js'},
  {match: /[\\/]prosystem[\\/]ProSystemDat\.js$/, file: 'ProSystemDat.js'},
];

const js7800Plugin = {
  name: 'js7800',
  setup(build) {
    // 'js7800/...' is a file of the checkout's src/js.
    build.onResolve({filter: /^js7800\//}, (args) => ({path: path.join(sourceJs, args.path.slice('js7800/'.length))}));
    // The page modules the core imports are swapped for the stubs.
    build.onResolve({filter: /\.js$/}, (args) => {
      if (!args.importer || args.importer.startsWith(__dirname)) return undefined;
      const full = path.resolve(args.resolveDir, args.path);
      const stub = STUBS.find((entry) => entry.match.test(full));
      return stub ? {path: path.join(__dirname, 'stubs', stub.file)} : undefined;
    });
    // The palettes are imported as data URLs (Palette.FromBase64 reads what follows the comma).
    build.onLoad({filter: /\.pal$/}, (args) => ({
      contents: 'export default ' + JSON.stringify('data:application/octet-stream;base64,' +
        fs.readFileSync(args.path).toString('base64')) + ';',
      loader: 'js',
    }));
  },
};

const commit = (() => {
  try {
    return require('child_process').execFileSync('git', ['-C', source, 'rev-parse', 'HEAD']).toString().trim();
  } catch (error) {
    return 'unknown';
  }
})();

fs.mkdirSync(outDir, {recursive: true});
esbuild.build({
  entryPoints: [path.join(__dirname, 'worker-entry.js')],
  outfile: path.join(outDir, 'js7800-worker.js'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  minify: true,
  logLevel: 'info',
  // The core's bupchip code (only for BupChip cartridges) is written for a page.
  define: {window: 'self'},
  // ProSystem's progress messages (dozens for each cartridge) are left out; errors stay.
  pure: ['console.log'],
  plugins: [js7800Plugin],
  banner: {js: '/* JS7800 (GPL v2, https://github.com/raz0red/js7800, commit ' + commit + ') with ' +
    'tools/js7800/worker-entry.js - built by tools/js7800/build.js. Licenses: LICENSE and ' +
    'LICENSE-third-party in this folder. */'},
}).then(() => {
  fs.copyFileSync(path.join(source, 'LICENSE'), path.join(outDir, 'LICENSE'));
  fs.copyFileSync(path.join(source, 'LICENSE-third-party'), path.join(outDir, 'LICENSE-third-party'));
  fs.writeFileSync(path.join(outDir, 'SOURCE.txt'), [
    'js7800-worker.js is JS7800 (https://github.com/raz0red/js7800), commit ' + commit + ',',
    'built together with tools/js7800/worker-entry.js and tools/js7800/stubs of the VCS Game Maker',
    'repository by tools/js7800/build.js. It is under the GNU General Public License, version 2 or',
    'later (LICENSE); the parts JS7800 is made from are listed in LICENSE-third-party.',
    '',
    'To build it again: clone https://github.com/raz0red/js7800, check out the commit above, and',
    'run `npm run build:js7800 -- <folder of the clone>` in the VCS Game Maker repository.',
    '',
  ].join('\n'));
}).catch(() => process.exit(1));
