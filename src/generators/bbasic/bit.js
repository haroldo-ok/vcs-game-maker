'use strict';
import {nibbleNumber, bitPairNumber, bitFieldNumber} from '../../blocks/bit';

export default (Blockly) => {
  // The variable dropdown mixes the user's  variables, which are listed by
  // id, with built-in batari Basic names, which are listed literally.
  const resolveVariable = (block) => {
    const value = block.getFieldValue('VAR');
    if (!value) return 'temp1';
    const workspace = block.workspace;
    const variable = workspace && workspace.getVariableById ?
      workspace.getVariableById(value) : null;
    return Blockly.BBasic.nameDB_.getName(
        variable ? variable.getId() : value, Blockly.VARIABLE_CATEGORY_NAME);
  };

  Blockly.BBasic['bit_get'] = function(block) {
    const varName = resolveVariable(block);
    const bit = block.getFieldValue('BIT');
    const code = `${varName}{${bit}}`;
    return [code, Blockly.BBasic.ORDER_ATOMIC];
  };

  // A literal can be assigned straight to the bit; anything else has to be
  // branched on, since a batari Basic condition is not a value.
  const BIT_LITERALS = {'true': '1', '1': '1', 'false': '0', '0': '0'};

  Blockly.BBasic['nibble_get'] = function(block) {
    const varName = resolveVariable(block);
    if (block.getFieldValue('HALF') === 'LAST') {
      return [`${varName} / 16`, Blockly.BBasic.ORDER_DIVISION];
    }
    return [`${varName} & 15`, Blockly.BBasic.ORDER_BITWISE_AND];
  };

  Blockly.BBasic['nibble_set'] = function(block) {
    const varName = resolveVariable(block);
    const value = (Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_BITWISE_AND) || '0').trim();
    // A plain number as the block keeps it (four 0s and 1s are the bits, above 15 is 15, see nibbleNumber); a worked out one is held to 15 in temp1.
    // (A number block is read from what is typed in it: its code drops the 0 in front of 0101.)
    const target = block.getInputTargetBlock('VALUE');
    const literal = target && target.type === 'math_number' ? nibbleNumber(target.getFieldValue('NUM')) : (/^\d+$/.test(value) ? nibbleNumber(value) : null);
    const held = literal !== null ? '' : `temp1 = ${value}\nif temp1 > 15 then temp1 = 15\n`;
    if (block.getFieldValue('HALF') === 'LAST') {
      return `${held}${varName} = (${varName} & 15) | ${literal !== null ? literal * 16 : '(temp1 * 16)'}\n`;
    }
    return `${held}${varName} = (${varName} & $F0) | ${literal !== null ? literal : 'temp1'}\n`;
  };

  // Two bits side by side as 0 to 3 (see BIT_PAIR_OPTIONS in blocks/bit.js: the field is the lower bit).
  Blockly.BBasic['bitpair_get'] = function(block) {
    const varName = resolveVariable(block);
    const low = Number(block.getFieldValue('PAIR')) || 0;
    if (low === 0) return [`${varName} & 3`, Blockly.BBasic.ORDER_BITWISE_AND];
    if (low === 6) return [`${varName} / 64`, Blockly.BBasic.ORDER_DIVISION];
    return [`(${varName} / ${1 << low}) & 3`, Blockly.BBasic.ORDER_BITWISE_AND];
  };

  Blockly.BBasic['bitpair_set'] = function(block) {
    const varName = resolveVariable(block);
    const low = Number(block.getFieldValue('PAIR')) || 0;
    const value = (Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_BITWISE_AND) || '0').trim();
    // The other bits are kept by the mask; a plain number as the block keeps it (two 0s and 1s are the bits, above 3 is 3, see bitPairNumber).
    const hex = (n) => `$${n.toString(16).toUpperCase().padStart(2, '0')}`;
    const mask = hex(255 & ~(3 << low));
    const target = block.getInputTargetBlock('VALUE');
    const literal = target && target.type === 'math_number' ? bitPairNumber(target.getFieldValue('NUM')) : (/^\d+$/.test(value) ? bitPairNumber(value) : null);
    if (literal === 0) return `${varName} = ${varName} & ${mask}\n`;
    if (literal === 3) return `${varName} = ${varName} | ${hex(3 << low)}\n`;
    if (literal !== null) return `${varName} = (${varName} & ${mask}) | ${literal << low}\n`;
    // A worked out number is held to 3 in temp1.
    return `temp1 = ${value}\nif temp1 > 3 then temp1 = 3\n${varName} = (${varName} & ${mask}) | ${low ? `(temp1 * ${1 << low})` : 'temp1'}\n`;
  };

  // Add to or subtract from a variable and run the blocks inside when it wraps (see carry_add in blocks/bit.js). The wrap is told by a compare
  // after the change, not by reading the carry in asm: the same few cycles, and the variable can be anywhere batari Basic can reach it
  // (every kernel, Superchip, PXE). A plain number N: past 255 when the sum is below N, below 0 when the difference is above 255 - N. A worked
  // out one goes in temp1 (and, to subtract, the variable before in temp2).
  // The overflow blocks (overflow_add) are the same with the variable read as -128 to 127, the number held to 0 to 127. A plain number N: past
  // 127 when the sum is 128 to 127 + N, below -128 when the difference is 128 - N to 127 (two compares). A worked out one is read as -128 to
  // 127 too, and the 6502's overflow rule is worked out: it is bit 7 of (before ^ after) & (number ^ after) for an add, of
  // (before ^ number) & (before ^ after) for a subtract (temp1 and temp2).
  const carryGenerator = (subtract, signed = false) => function(block) {
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'), Blockly.VARIABLE_CATEGORY_NAME);
    const value = (Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_ADDITION) || '0').trim();
    // (A value block's set up lines go before this block's code, not inside its body: see controls_if.)
    const preamble = Blockly.BBasic.pendingPreambleLines;
    Blockly.BBasic.pendingPreambleLines = [];
    const body = Blockly.BBasic.statementToCode(block, 'DO').trim();
    const bits = signed ? 7 : 8;
    const target = block.getInputTargetBlock('VALUE');
    const literal = target && target.type === 'math_number' ? bitFieldNumber(target.getFieldValue('NUM'), bits) :
      (/^\d+$/.test(value) ? bitFieldNumber(value, bits) : null);
    const sign = subtract ? '-' : '+';
    const lines = preamble.map((line) => `  ${line}`);
    if (literal === 0) return lines.join('\n') + (lines.length ? '\n' : '');
    if (literal !== null) {
      lines.push(`  ${varName} = ${varName} ${sign} ${literal}`);
    } else {
      lines.push(`  temp1 = ${value}`);
      if ((subtract || signed) && body) lines.push(`  temp2 = ${varName}`);
      lines.push(`  ${varName} = ${varName} ${sign} temp1`);
    }
    if (body) {
      const end = `_${signed ? 'overflow' : 'carry'}_${Blockly.BBasic.blockNumbers.next()}_end`;
      let noWrap;
      if (!signed) {
        noWrap = [literal !== null ?
          (subtract ? `${varName} < ${256 - literal}` : `${varName} >= ${literal}`) :
          (subtract ? `${varName} <= temp2` : `${varName} >= temp1`)];
      } else if (literal !== null) {
        noWrap = subtract ? [`${varName} >= 128`, `${varName} < ${128 - literal}`] : [`${varName} < 128`, `${varName} >= ${128 + literal}`];
      } else {
        lines.push(...(subtract ?
          ['  temp1 = temp1 ^ temp2', `  temp2 = temp2 ^ ${varName}`] :
          [`  temp2 = temp2 ^ ${varName}`, `  temp1 = temp1 ^ ${varName}`]), '  temp1 = temp1 & temp2');
        noWrap = ['temp1 < 128'];
      }
      lines.push(...noWrap.map((test) => `  if ${test} then goto ${end}`), body, `@ ${end}`);
    }
    return lines.join('\n') + '\n';
  };
  Blockly.BBasic['carry_add'] = carryGenerator(false);
  Blockly.BBasic['carry_subtract'] = carryGenerator(true);
  Blockly.BBasic['overflow_add'] = carryGenerator(false, true);
  Blockly.BBasic['overflow_subtract'] = carryGenerator(true, true);

  // Bit 7, as bit_get reads a bit: the variable read as -128 to 127 is below 0.
  Blockly.BBasic['variable_negative'] = function(block) {
    const varName = Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'), Blockly.VARIABLE_CATEGORY_NAME);
    return [`${varName}{7}`, Blockly.BBasic.ORDER_ATOMIC];
  };

  // Decimal counters (see decimal_add in blocks/bit.js): two digits a byte, 42 kept as $42.
  const decimalNumber = (block) => Math.max(0, Math.min(99, Math.round(Number(block.getFieldValue('NUM')) || 0)));
  const asDigits = (n) => `$${String(n).padStart(2, '0')}`;
  const varNameOf = (block) => Blockly.BBasic.nameDB_.getName(block.getFieldValue('VAR'), Blockly.VARIABLE_CATEGORY_NAME);

  // The add in the 6502's decimal mode (on just for it); the carry it leaves says whether it wrapped. Subtracting n is adding 100 - n, which
  // leaves the same digits, the carry clear when it went below 00 (set past 99 for an add). The blocks inside are jumped over when it did not
  // wrap. (Not SBC: PXE's 6502 gets the digits of a decimal subtract that goes below 00 wrong, 03 - 05 is 58 there; its decimal add is right.
  // Checked 2026-12-07 with tests/projects/decimal_pxe and an asm probe.)
  const decimalStepGenerator = (subtract) => function(block) {
    const varName = varNameOf(block);
    const n = decimalNumber(block);
    const body = Blockly.BBasic.statementToCode(block, 'DO').trim();
    if (n === 0) return '';
    const asm = ['asm', 'sed', 'clc', `lda ${varName}`, `adc #${asDigits(subtract ? 100 - n : n)}`, `sta ${varName}`, 'cld'];
    if (!body) return [...asm, '@end'].join('\n') + '\n';
    const label = `_decimal_${Blockly.BBasic.blockNumbers.next()}`;
    asm.push(`${subtract ? 'bcc' : 'bcs'} ${label}_go`, `jmp .${label}_end`, `@${label}_go`, '@end');
    return [...asm, body, `@ ${label}_end`].join('\n') + '\n';
  };
  Blockly.BBasic['decimal_add'] = decimalStepGenerator(false);
  Blockly.BBasic['decimal_subtract'] = decimalStepGenerator(true);

  Blockly.BBasic['decimal_set'] = function(block) {
    return `${varNameOf(block)} = ${asDigits(decimalNumber(block))}\n`;
  };

  // The digits as a number: tens * 16 + ones less tens * 6 (tens * 4 and tens * 2, both shifts, no multiply).
  Blockly.BBasic['decimal_get'] = function(block) {
    const varName = varNameOf(block);
    return [`${varName} - ((${varName} / 4) & $3C) - ((${varName} / 8) & $1E)`, Blockly.BBasic.ORDER_SUBTRACTION];
  };

  // Just the plain built-in name - it's already a real, directly-readable
  // batari Basic variable, no lookup/resolution needed the way bit_get's
  // combined user-variable-or-built-in dropdown does.
  Blockly.BBasic['system_variable_get'] = function(block) {
    const code = block.getFieldValue('VAR');
    return [code, Blockly.BBasic.ORDER_ATOMIC];
  };

  Blockly.BBasic['bit_set'] = function(block) {
    const varName = resolveVariable(block);
    const bit = block.getFieldValue('BIT');
    const argument0 = Blockly.BBasic.valueToCode(block, 'VALUE',
        Blockly.BBasic.ORDER_ASSIGNMENT) || 'true';
    const target = `${varName}{${bit}}`;
    const literal = BIT_LITERALS[argument0.trim()];
    if (literal) {
      return `${target} = ${literal}\n`;
    }
    return `if ${argument0} then ${target} = 1 else ${target} = 0\n`;
  };
};
