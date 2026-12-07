'use strict';

// The Options tab's "Optimize for speed": a multiply or divide by a number the compiler does not turn into shifts itself calls the routine
// (jsr mul8 / jsr div8, through a bank switch from another bank): about 130 cycles for a multiply, and a divide that subtracts once for each
// unit of the answer (about 600 cycles for 255 / 3), more on DPC+ with the bank switch. The compiler's "set optimization speed"
// changes nothing there (its one test of it, in checkmul, is only reached with odd numbers, where it never holds), so the build writes those
// out in place instead: a multiply by shifts and adds from the top bit of the number, a divide as a multiply by the reciprocal (the high byte
// of A times a magic number, a shift and an add for each bit of it, then shifts), each divisor's code checked against all 256 values of A.
// A in, A out and Y as the routines leave it; temp1 is the one byte used, which every version of the routines changes too.

// The cycles of each instruction the code is made of.
const CYCLES = {'sta temp1': 3, 'adc temp1': 3, 'asl': 2, 'lsr': 2, 'ror': 2, 'clc': 2, 'lda #0': 2};
// The bytes of each.
const BYTES = {'sta temp1': 2, 'adc temp1': 2, 'asl': 1, 'lsr': 1, 'ror': 1, 'clc': 1, 'lda #0': 2};

const cyclesOf = (ops) => ops.reduce((sum, op) => sum + CYCLES[op], 0);
const bytesOf = (ops) => ops.reduce((sum, op) => sum + BYTES[op], 0);

// What the code leaves in A for a value of A (and of the carry) at its start.
const run = (ops, a, carry) => {
  let A = a;
  let C = carry;
  let t = 0;
  ops.forEach((op) => {
    if (op === 'sta temp1') t = A;
    else if (op === 'lda #0') A = 0;
    else if (op === 'clc') C = 0;
    else if (op === 'asl') {
      C = A >> 7; A = (A << 1) & 255;
    } else if (op === 'lsr') {
      C = A & 1; A >>= 1;
    } else if (op === 'ror') {
      const out = A & 1; A = (A >> 1) | (C << 7); C = out;
    } else if (op === 'adc temp1') {
      const sum = A + t + C; A = sum & 255; C = sum > 255 ? 1 : 0;
    }
  });
  return A;
};

// Whether the code gives f(x) for every x, whatever the carry was.
const exact = (ops, f) => {
  for (let x = 0; x < 256; x++) {
    if (run(ops, x, 0) !== f(x) || run(ops, x, 1) !== f(x)) return false;
  }
  return true;
};

// A * k, the low byte (as mul8): from the top bit of k down, a shift for each bit and an add of A for each 1.
export const constMultiplyOps = (k) => {
  if (k === 0) return ['lda #0'];
  if (k === 1) return [];
  const ops = ['sta temp1'];
  k.toString(2).slice(1).split('').forEach((bit) => {
    ops.push('asl');
    if (bit === '1') ops.push('clc', 'adc temp1');
  });
  return exact(ops, (x) => (x * k) & 255) ? ops : null;
};

// The code for floor(A * m / 2^s): for each bit of m from its lowest 1 up, A + (A at the start, if the bit is 1) halved (the 9th bit of the
// sum comes back in with ror), then the shifts that are left.
const reciprocalOps = (m, s) => {
  const bits = m.toString(2).split('').reverse();
  const low = bits.indexOf('1');
  const ops = ['sta temp1', 'lsr'];
  for (let i = low + 1; i < bits.length; i++) ops.push(...(bits[i] === '1' ? ['clc', 'adc temp1', 'ror'] : ['lsr']));
  for (let i = bits.length; i < s; i++) ops.push('lsr');
  return ops;
};

// A / k for k from 2 to 255 (as div8). The magic numbers for 8 to 16 bits of shift are tried, and in each the clc's that the answer does not
// need (the carry the ror before left is then added in, and every value still comes out right) are taken away; the fastest is kept.
const divideCache = new Map();
export const constDivideOps = (k) => {
  if (k < 2 || k > 255) return null;
  if (divideCache.has(k)) return divideCache.get(k);
  const f = (x) => Math.floor(x / k);
  let best = null;
  for (let s = 8; s <= 16; s++) {
    const m = Math.ceil(2 ** s / k);
    if (m >= 2 ** s) continue;
    let ops = reciprocalOps(m, s);
    if (!exact(ops, f)) continue;
    for (let i = ops.length - 1; i >= 0; i--) {
      if (ops[i] !== 'clc') continue;
      const without = ops.slice(0, i).concat(ops.slice(i + 1));
      if (exact(without, f)) ops = without;
    }
    if (!best || cyclesOf(ops) < cyclesOf(best) || (cyclesOf(ops) === cyclesOf(best) && bytesOf(ops) < bytesOf(best))) best = ops;
  }
  divideCache.set(k, best);
  return best;
};

// The number of an LDY operand (#13, #$0D, #%1101), or null.
const immediateOf = (text) => {
  const match = /^#(\$[0-9a-f]+|%[01]+|\d+)$/i.exec(text.trim());
  if (!match) return null;
  const raw = match[1];
  const value = raw[0] === '$' ? parseInt(raw.slice(1), 16) : raw[0] === '%' ? parseInt(raw.slice(1), 2) : parseInt(raw, 10);
  return value >= 0 && value <= 255 ? value : null;
};

// The assembly with each "LDY #k" + call of mul8 or div8 (a jsr in the same bank, or the compiler's bank switching call from another one,
// ending at its ret_point label, which is kept) written out in place. Returns the assembly and how many were.
export const inlineConstantMath = (asm) => {
  let count = 0;
  const NL = '\\r?\\n';
  const bankCall = ` sta temp7${NL} lda #(?:>\\(ret_point\\d+-1\\)|\\(\\(\\(>\\(ret_point\\d+-1\\)\\) & \\$0F\\) \\| \\$[0-9a-f]0\\)) ?${NL} pha${NL}` +
    ` lda #<\\(ret_point\\d+-1\\)${NL} pha${NL} lda #>\\((mul8|div8)-1\\)${NL} pha${NL} lda #<\\(\\3-1\\)${NL} pha${NL}` +
    ` lda temp7${NL} pha${NL} txa${NL} pha${NL} ldx #\\d+${NL} jmp BS_jsr${NL}(ret_point\\d+)`;
  const pattern = new RegExp(`^[ \\t]+LDY[ \\t]+(#[^\\s;]+)[ \\t]*${NL}(?:[ \\t]+jsr[ \\t]+(mul8|div8)[ \\t]*|${bankCall})(?=\\r?\\n)`, 'gmi');
  const out = asm.replace(pattern, (all, operand, jsrName, bankName, retLabel) => {
    const k = immediateOf(operand);
    const name = (jsrName || bankName || '').toLowerCase();
    if (k === null) return all;
    const ops = name === 'mul8' ? constMultiplyOps(k) : constDivideOps(k);
    if (!ops) return all;
    count++;
    // (Y as the routine leaves it: the number multiplied by, or the answer of a divide, which also sets the flags as its tya did.)
    const body = name === 'mul8' ? [`LDY #${k}`, ...ops] : [...ops, 'tay'];
    return [`; ${name === 'mul8' ? 'times' : 'divided by'} ${k}, written out (Optimize for speed)`, ...body.map((op) => ` ${op}`),
      ...(retLabel ? [retLabel] : [])].join('\n');
  });
  return {asm: out, count};
};
