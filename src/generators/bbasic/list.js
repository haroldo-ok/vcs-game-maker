'use strict';

// Lists (see blocks/list.js): a row of bytes side by side, an item reached by an index in X. Where the bytes are is worked out in init() in
// generators/bbasic.js (listPlacements, by the name of the list):
//   pxe: the Display RAM of PXE (its extended RAM from $0400), reached directly: lda $0400+start,x;
//   dpc: the Display RAM of DPC+ (the upper halves of the six tables), reached through data fetcher 6 pointed at the item;
//   ram: variables side by side (reserveDevVarBlock; names, a name for each byte), on the standard kernel, and on DPC+ when Display RAM is
//     not there or full.
// A list in Display RAM is in one area (128 bytes), so an index of 0 to 127 stays in that area's upper half on DPC+. The index is not checked.

const DISPLAY_RAM_TABLES = ['PF1L', 'PF2L', 'PF1R', 'PF2R', 'PFCOLS', 'BKCOLS'];
const AREA_BYTES = 128;
const AREAS = 6;

// The List blocks that a list block of the project names, enabled, with their item counts (1 to 128); the first List block of a name counts.
export const listDefinitions = (blocks) => {
  const enabled = blocks.filter((block) => block.isEnabled());
  const named = new Set(enabled.filter((block) => /^list_(set|change|get|length)$/.test(block.type)).map((block) => block.getFieldValue('LIST')));
  const lists = new Map();
  enabled.filter((block) => block.type === 'list_define').forEach((block) => {
    const name = block.getFieldValue('NAME');
    if (!name || lists.has(name) || !named.has(name)) return;
    lists.set(name, Math.min(AREA_BYTES, Math.max(1, Math.round(Number(block.getFieldValue('COUNT')) || 1))));
  });
  return [...lists].map(([name, count]) => ({name, count}));
};

// Where the lists go in Display RAM: by position (area * 128 + byte, 0 to 767), each list inside one area, from the bottom up so that the bytes
// taken from the top down (the PXE Draw queue and offset bytes, the DPC+ variables that did not fit) keep as much room as they can. The largest
// list first. `used` is the set of positions the Display RAM blocks of the project use. Returns a Map of name to start position; a list with no
// room is not in it.
export const displayRamListPlacement = (lists, used) => {
  const taken = new Set(used);
  const places = new Map();
  [...lists].sort((a, b) => b.count - a.count).forEach(({name, count}) => {
    for (let area = 0; area < AREAS; area++) {
      let run = 0;
      for (let byte = 0; byte < AREA_BYTES; byte++) {
        run = taken.has(area * AREA_BYTES + byte) ? 0 : run + 1;
        if (run === count) {
          const start = area * AREA_BYTES + byte - count + 1;
          for (let k = 0; k < count; k++) taken.add(start + k);
          places.set(name, start);
          return;
        }
      }
    }
  });
  return places;
};

export default (Blockly) => {
  const placementOf = (block) => {
    const name = block.getFieldValue('LIST');
    return (name && Blockly.BBasic.listPlacements && Blockly.BBasic.listPlacements.get(name)) || null;
  };
  const constant = (code) => (/^\d+$/.test(String(code).trim()) ? Number(String(code).trim()) & 255 : null);
  const hex = (n) => '$' + n.toString(16).toUpperCase().padStart(4, '0');
  // The DPC+ address of a list's byte (a constant offset from its start).
  const dpcAddress = (place, offset) => {
    const position = place.position + offset;
    return `${DISPLAY_RAM_TABLES[Math.floor(position / AREA_BYTES) % AREAS]}+${AREA_BYTES + (position % AREA_BYTES)}`;
  };
  // The lines that reach the item `index` (a constant, or null for the index in temp1): `access(operand)` gives the lines for an operand that
  // reaches the byte (an absolute address, indexed by X when the index is not a constant); on DPC+ the fetcher is pointed at the byte and the
  // operand is unused (the dpc lines read DF6DATA and write DF6WRITE / DF6PUSH themselves).
  const reach = (place, index) => {
    if (place.kind === 'dpc') {
      const base = dpcAddress(place, 0);
      return index === null ?
        ['lda temp1', 'clc', `adc #<(${base})`, 'sta DF6LOW', `lda #(>(${base})) & $0F`, 'adc #0', 'sta DF6HI'] :
        [`lda #<(${dpcAddress(place, index)})`, 'sta DF6LOW', `lda #(>(${dpcAddress(place, index)})) & $0F`, 'sta DF6HI'];
    }
    return index === null ? ['ldx temp1'] : [];
  };
  const operand = (place, index) => {
    if (place.kind === 'pxe') return index === null ? `${hex(0x400 + place.position)},x` : hex(0x400 + place.position + index);
    if (index === null) return `${place.names[0]},x`;
    return index < place.names.length ? place.names[index] : `${place.names[0]}+${index}`;
  };
  const asm = (lines) => ['asm', ...lines, '@end'].join('\n') + '\n';

  Blockly.BBasic['list_define'] = function() {
    return '';
  };

  Blockly.BBasic['list_set'] = function(block) {
    const place = placementOf(block);
    if (!place) return ` rem set list item: no List block named ${block.getFieldValue('LIST') || '(none)'}\n`;
    const indexCode = Blockly.BBasic.valueToCode(block, 'INDEX', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const valueCode = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const index = constant(indexCode);
    const value = constant(valueCode);
    const setup = (value === null ? ` temp2 = ${valueCode}\n` : '') + (index === null ? ` temp1 = ${indexCode}\n` : '');
    const load = value === null ? 'lda temp2' : `lda #${value}`;
    if (place.kind === 'dpc') return setup + asm([...reach(place, index), load, 'sta DF6WRITE']);
    return setup + asm([...reach(place, index), load, `sta ${operand(place, index)}`]);
  };

  Blockly.BBasic['list_change'] = function(block) {
    const place = placementOf(block);
    if (!place) return ` rem change list item: no List block named ${block.getFieldValue('LIST') || '(none)'}\n`;
    const indexCode = Blockly.BBasic.valueToCode(block, 'INDEX', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const valueCode = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const index = constant(indexCode);
    const value = constant(valueCode);
    const setup = (value === null ? ` temp2 = ${valueCode}\n` : '') + (index === null ? ` temp1 = ${indexCode}\n` : '');
    const add = value === null ? 'adc temp2' : `adc #${value}`;
    // (DPC+: the read moves the pointer one byte on and the push moves it back one before it writes, so the sum goes back where it was read.)
    if (place.kind === 'dpc') return setup + asm([...reach(place, index), 'lda DF6DATA', 'clc', add, 'sta DF6PUSH']);
    const at = operand(place, index);
    // (A change by 1 of a byte the 6502 can reach directly is an inc: zero page or absolute, indexed by X or not.)
    if (value === 1) return setup + asm([...reach(place, index), `inc ${at}`]);
    return setup + asm([...reach(place, index), `lda ${at}`, 'clc', add, `sta ${at}`]);
  };

  // The item read into a scratch byte, as a Display RAM get is (see freeReadScratch in generators/bbasic/variables.js).
  Blockly.BBasic['list_get'] = function(block) {
    const place = placementOf(block);
    if (!place) return ['0', Blockly.BBasic.ORDER_ATOMIC];
    const indexCode = Blockly.BBasic.valueToCode(block, 'INDEX', Blockly.BBasic.ORDER_ASSIGNMENT) || '0';
    const index = constant(indexCode);
    // A variable list item at a constant index is a plain variable: no scratch byte.
    if (place.kind === 'ram' && index !== null && index < place.names.length) return [place.names[index], Blockly.BBasic.ORDER_ATOMIC];
    const result = Blockly.BBasic.freeReadScratch();
    const setup = index === null ? ` temp1 = ${indexCode}\n` : '';
    const read = place.kind === 'dpc' ? 'lda DF6DATA' : `lda ${operand(place, index)}`;
    return [`${setup}${['asm', ...reach(place, index), read, `sta ${result}`, '@end'].join('\n')}\n${result}`, Blockly.BBasic.ORDER_ATOMIC];
  };

  Blockly.BBasic['list_length'] = function(block) {
    const place = placementOf(block);
    return [String(place ? place.count : 0), Blockly.BBasic.ORDER_ATOMIC];
  };
};

// The lines that set every list in Display RAM to 0 as the program starts (the memory powers up with random contents); the lists in variables are
// cleared with the variables.
export const listClearLines = (placements) => {
  const lines = [];
  [...(placements || new Map()).values()].forEach((place, step) => {
    if (place.kind === 'pxe') {
      lines.push(' asm', ' lda #0', ` ldx #${place.count}`, `_listclear_${step}`, ` sta ${'$' + (0x400 + place.position - 1).toString(16).toUpperCase()},x`,
          ' dex', ` bne _listclear_${step}`, 'end');
    } else if (place.kind === 'dpc') {
      const area = Math.floor(place.position / AREA_BYTES);
      const address = `${DISPLAY_RAM_TABLES[area]}+${AREA_BYTES + (place.position % AREA_BYTES)}`;
      lines.push(' asm', ` lda #<(${address})`, ' sta DF6LOW', ` lda #(>(${address})) & $0F`, ' sta DF6HI', ' lda #0',
          ` ldx #${place.count}`, `_listclear_${step}`, ' sta DF6WRITE', ' dex', ` bne _listclear_${step}`, 'end');
    }
  });
  return lines.length ? lines.join('\n') + '\n' : '';
};
