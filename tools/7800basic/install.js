'use strict';

// Copies the 7800basic toolchain the app builds 7800 games with into public/7800basic, from the
// wasm release of 7800basic (https://github.com/7800-devtools/7800basic/releases, the
// 7800basic-<version>-wasm.zip file), unzipped:
//
//   npm run install:7800basic -- <folder of the unzipped release>
//
// It takes the WASI tools the steps of 7800basic.sh run (hooks/7800-compiler.js runs them the
// same way), the license texts, and the includes folder, which goes into includes-manifest.json
// (one file the app fetches, as public/bb19's is for batari Basic). The tools are GPL v2 (dasm,
// 7800basic) and LGPL v2 (7800sign); their license texts go with them, and SOURCE.txt says where
// their source is.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const release = path.resolve(process.argv[2] || '');
const outDir = path.join(root, 'public', '7800basic');

const TOOLS = [
  '7800preprocess', '7800basic', '7800postprocess', '7800optimize', 'dasm', '7800filter',
  'banksetsymbols', '7800sign', '7800header',
];
const TEXTS = ['LICENSE.txt', 'dasm.LICENSE.txt', 'lzsa.LICENSE.txt', 'README.txt'];

if (!fs.existsSync(path.join(release, '7800basic.wasm'))) {
  console.error('7800basic.wasm not found in ' + release + ' (pass the folder of the unzipped wasm release)');
  process.exit(1);
}

// The version 7800basic reports (7800basic.wasm -v needs a WASI runtime, so it is read from the
// README of the release instead, or given as a second argument).
const version = process.argv[3] || 'unknown';

fs.mkdirSync(outDir, {recursive: true});
TOOLS.forEach((name) => fs.copyFileSync(path.join(release, name + '.wasm'), path.join(outDir, name + '.wasm')));
TEXTS.forEach((name) => fs.copyFileSync(path.join(release, name), path.join(outDir, name)));

// {"includes/<name>": <the file as a byte string, one character a byte>}, sorted by name.
const manifest = {};
const addFolder = (folder, prefix) => {
  fs.readdirSync(folder).sort().forEach((name) => {
    const full = path.join(folder, name);
    const key = prefix + '/' + name;
    if (fs.statSync(full).isDirectory()) addFolder(full, key);
    else manifest[key] = fs.readFileSync(full).toString('latin1');
  });
};
addFolder(path.join(release, 'includes'), 'includes');
fs.writeFileSync(path.join(outDir, 'includes-manifest.json'), JSON.stringify(manifest));

fs.writeFileSync(path.join(outDir, 'SOURCE.txt'), [
  'The .wasm tools and includes-manifest.json in this folder are 7800basic ' + version + ' as released',
  'at https://github.com/7800-devtools/7800basic/releases (the wasm zip), copied by',
  'tools/7800basic/install.js of the VCS Game Maker repository.',
  '',
  'Licenses: LICENSE.txt (7800basic: GPL v2 for the compiler, CC0 for the 6502 assembly it',
  'includes and makes; 7800sign: LGPL v2), dasm.LICENSE.txt (dasm: GPL v2), lzsa.LICENSE.txt.',
  '',
  'Source code: 7800basic at https://github.com/7800-devtools/7800basic (tag ' + version + '), dasm at',
  'https://github.com/dasm-assembler/dasm.',
  '',
].join('\n'));

console.log('7800basic ' + version + ': ' + TOOLS.length + ' tools, ' + Object.keys(manifest).length +
  ' include files -> ' + path.relative(root, outDir));
