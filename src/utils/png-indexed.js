'use strict';

// Writes an indexed-color PNG (color type 3, 8 bits a pixel, or 4 for a palette of more than 4 colors) - the kind of picture 7800basic's
// incgraphic reads: each pixel is an index into the PNG's palette, and 7800basic takes the index
// as the color number of the graphic (0 is see-through; 7800basic takes no more than 4 colors at 8 bits a pixel). The image data is stored without
// compression (deflate "stored" blocks), which keeps the encoder a few lines long; the graphics
// are small, and the PNG only goes to the compiler.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const adler32 = (bytes) => {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
};

const u32 = (value) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];

const chunk = (type, data) => {
  const typeAndData = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i++) typeAndData[i] = type.charCodeAt(i);
  typeAndData.set(data, 4);
  return [...u32(data.length), ...typeAndData, ...u32(crc32(typeAndData))];
};

// A zlib stream of stored blocks (at most 65535 bytes each).
const storedZlib = (raw) => {
  const out = [0x78, 0x01];
  for (let at = 0; at < raw.length || at === 0; at += 65535) {
    const length = Math.min(65535, raw.length - at);
    const last = at + length >= raw.length ? 1 : 0;
    out.push(last, length & 0xff, length >> 8, ~length & 0xff, (~length >> 8) & 0xff);
    for (let i = 0; i < length; i++) out.push(raw[at + i]);
    if (last) break;
  }
  out.push(...u32(adler32(raw)));
  return out;
};

/**
 * @param {number} width Pixels across.
 * @param {number} height Pixels down.
 * @param {ArrayLike<number>} pixels width * height palette indexes, row by row.
 * @param {Array<Array<number>>} palette [r, g, b] for each index used.
 * @return {Uint8Array} The PNG file.
 */
export const encodeIndexedPng = (width, height, pixels, palette) => {
  const depth = palette.length > 4 ? 4 : 8;
  const header = [...u32(width), ...u32(height), depth, 3, 0, 0, 0];
  const rowBytes = depth === 4 ? Math.ceil(width / 2) : width;
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    // Filter type 0 (none) at the start of each row.
    const start = y * (rowBytes + 1) + 1;
    raw[start - 1] = 0;
    for (let x = 0; x < width; x++) {
      const index = pixels[y * width + x];
      // (At 4 bits two pixels a byte, the first in the high half.)
      if (depth === 4) raw[start + (x >> 1)] |= (index & 15) << ((x & 1) ? 0 : 4);
      else raw[start + x] = index;
    }
  }
  const bytes = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', header),
    ...chunk('PLTE', palette.flatMap((rgb) => [rgb[0] & 0xff, rgb[1] & 0xff, rgb[2] & 0xff])),
    ...chunk('IDAT', storedZlib(raw)),
    ...chunk('IEND', []),
  ];
  return Uint8Array.from(bytes);
};
