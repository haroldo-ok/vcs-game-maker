'use strict';

// Runs a WASI command-line tool (a .wasm built for wasi_snapshot_preview1) in the browser with
// @bjorn3/browser_wasi_shim: the batari Basic toolchain (hooks/bb-compiler.js) and the 7800basic
// one (hooks/7800-compiler.js) both go through runWasi below.
import {WASI, File, Directory, OpenFile, PreopenDirectory} from '@bjorn3/browser_wasi_shim';


const wasmCache = {};
const fetchWasm = async (path) => {
  if (wasmCache[path]) return wasmCache[path];
  const buf = await fetch(path).then((r) => r.arrayBuffer());
  wasmCache[path] = await WebAssembly.compile(buf);
  return wasmCache[path];
};

// Encodes a "byte string" (one JS char code 0-255 per original file byte -
// how includes-manifest.json's content, and every real file on disk read
// via a byte-preserving codec, represents itself once loaded into memory)
// back into the exact original bytes. NOT the same as `TextEncoder`, which
// assumes `content` is real Unicode text and UTF-8-encodes it - lossy for
// anything that isn't valid UTF-8, which binary includes like DPCplus.arm
// or custom2.bin (arbitrary ARM machine code) generally aren't. Every
// include this app ships is either plain ASCII (where the two encoders
// agree byte-for-byte) or one of these binary files, so this is safe
// everywhere `buildTree` uses it.
const toBytes = (content) => {
  const bytes = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) bytes[i] = content.charCodeAt(i) & 0xFF;
  return bytes;
};

// Builds a nested Directory tree from a flat {"a/b/c.asm": content} map -
// paths containing "/" need real intermediate Directory inodes for
// path_open to walk them the way 2600basic.wasm/dasm.wasm expect.
const buildTree = (files) => {
  const root = new Map();
  Object.entries(files).forEach(([relPath, content]) => {
    const parts = relPath.split('/');
    let level = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let sub = level.get(parts[i]);
      if (!sub) {
        sub = new Directory(new Map());
        level.set(parts[i], sub);
      }
      level = sub.contents;
    }
    level.set(parts[parts.length - 1], new File(toBytes(content)));
  });
  return root;
};

// Runs a WASI "command" module to completion. `preopens` maps a preopen name
// (e.g. "." or "/bbinc") to a flat {relativePath: contentString} map.
// `log`, if given, is called once with the equivalent CLI invocation right
// before it runs - lets the caller (hooks/rom.js's buildRom()) surface the
// real batari Basic toolchain commands live in the error console, the same
// way running the actual CLI locally would show them.
// Returns {exitCode, stdout, stderr, dirs, rawFiles, elapsedMs} - `dirs`
// mirrors every preopen's final text contents (for chaining into the next
// stage, matching how the real CLI pipeline shares one physical directory
// across all four tool invocations), `rawFiles` gives the same content as
// raw bytes (needed for main.bin, which isn't valid UTF-8), `elapsedMs` is
// how long the wasm module itself took to run (excludes fetchWasm - cached
// after the first call anyway, see wasmCache above).
// The shim's file write makes a new array of the whole file each time a write makes it longer, and the tools write their output (the assembly, several
// hundred KB) a little at a time: every write copied all of it so far (about a tenth of a build). A file that grows keeps room to spare (twice what it
// needs) and its data is a view of it; runWasi gives the caller an exact copy at the end.
OpenFile.prototype.fd_write = function(data) {
  if (this.file.readonly) return {ret: 8, nwritten: 0};
  const at = Number(this.file_pos);
  const end = at + data.byteLength;
  const file = this.file;
  if (end > file.data.byteLength) {
    // (A new store when the data is not a view of the one kept: the shim's truncate and resize give the file a new array.)
    if (!file.store || file.data.buffer !== file.store.buffer || end > file.store.length) {
      const store = new Uint8Array(Math.max(end, 2 * file.data.byteLength, 4096));
      store.set(file.data);
      file.store = store;
    }
    file.data = file.store.subarray(0, end);
  }
  file.data.set(data, at);
  this.file_pos += BigInt(data.byteLength);
  return {ret: 0, nwritten: data.byteLength};
};

export const runWasi = async (wasmPath, args, stdinText, preopens, log) => {
  // The shim passes `args` straight through as argv with no synthesized
  // argv[0] - these are clang/wasi-sdk C binaries expecting a real program
  // name in argv[0] (argument parsing starts at argv[1]), so omitting it
  // silently shifts every flag out of place (e.g. "-i" lands in the
  // program-name slot and is never seen as a flag at all).
  const argv = ['program', ...(args || [])];
  const commandName = wasmPath.split('/').pop().replace(/\.wasm$/, '');
  if (log) log(`$ ${[commandName, ...(args || [])].join(' ')}`.trim());
  const mod = await fetchWasm(wasmPath);
  // (Chunks, not one array of numbers: a program's output can be megabytes, which as numbers in an array takes eight times that.)
  const stdoutBytes = [];
  const stderrBytes = [];

  const dirObjs = {};
  const fds = [
    new OpenFile(new File(new TextEncoder().encode(stdinText || ''))),
    {
      fd_write: (data) => {
        stdoutBytes.push(Uint8Array.from(data));
        return {ret: 0, nwritten: data.length};
      },
      fd_fdstat_get: () => ({ret: 0, fdstat: null}),
    },
    {
      fd_write: (data) => {
        stderrBytes.push(Uint8Array.from(data));
        return {ret: 0, nwritten: data.length};
      },
      fd_fdstat_get: () => ({ret: 0, fdstat: null}),
    },
  ];

  Object.entries(preopens || {}).forEach(([name, files]) => {
    const contents = buildTree(files);
    dirObjs[name] = new Directory(contents);
    fds.push(new PreopenDirectory(name, contents));
  });

  const wasi = new WASI(argv, [], fds);
  const inst = await WebAssembly.instantiate(mod, {wasi_snapshot_preview1: wasi.wasiImport});
  let exitCode = 0;
  const startedAt = performance.now();
  try {
    exitCode = wasi.start(inst);
  } catch (e) {
    exitCode = (e && e.code !== undefined) ? e.code : -1;
  }
  const elapsedMs = performance.now() - startedAt;
  const joinChunks = (chunks) => {
    const joined = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let at = 0;
    chunks.forEach((chunk) => {
      joined.set(chunk, at);
      at += chunk.length;
    });
    return joined;
  };
  const stdout = new TextDecoder().decode(joinChunks(stdoutBytes));
  const stderr = new TextDecoder().decode(joinChunks(stderrBytes));

  const dirs = {};
  const rawFiles = {};
  Object.entries(dirObjs).forEach(([name, dir]) => {
    dirs[name] = {};
    const collect = (d, prefix) => {
      d.contents.forEach((inode, entryName) => {
        const path = prefix ? prefix + '/' + entryName : entryName;
        // (A file that grew is a view of a bigger array, see fd_write above: an exact copy, so its buffer is the file.)
        if (inode.data && inode.store) {
          inode.data = inode.data.slice();
          inode.store = null;
        }
        if (inode.data) {
          // A file the caller put there and the tool left alone goes back as it came (a byte string): decoding it as text would
          // lose the bytes that are not valid UTF-8, which for a binary file like the DPC+ coprocessor program (custom2.bin) changes
          // it, and the next tool in the chain gets the damaged copy.
          const original = preopens && preopens[name] ? preopens[name][path] : undefined;
          const unchanged = typeof original === 'string' && original.length === inode.data.length &&
            inode.data.every((byte, i) => (original.charCodeAt(i) & 0xFF) === byte);
          dirs[name][path] = unchanged ? original : new TextDecoder().decode(inode.data);
          rawFiles[name + '/' + path] = inode.data;
        } else if (inode.contents) {
          collect(inode, path);
        }
      });
    };
    collect(dir, '');
  });

  return {exitCode, stdout, stderr, dirs, rawFiles, elapsedMs};
};
