'use strict';

// The code of the blocks an Atari 7800 project can use, for the 7800basic generator (generators/b7800.js): logic, loops, math,
// variables, bits, decimal counters, lists, random numbers, the joysticks, console switches and keypads, the events, Run once, Wait,
// labels, subroutines, functions and data tables. They do what the batari Basic generator's do (generators/bbasic/*.js); the
// differences are 7800basic's: the modulus is //, the joystick has two buttons (Fire and Fire 2), the console has a Pause button and no
// Color switch, and everything is in plain RAM (no Superchip, display memory or flag pools to work round).
import {findDataTableById} from '../../blocks/data';
import {isIdMode} from '../../blocks/name-or-id';
import {nibbleNumber, bitPairNumber, bitFieldNumber} from '../../blocks/bit';
import {formatDataTableValues} from '../bbasic/data';
import {useDataTablesStorage} from '../../hooks/project';
import {processDataTablesStorageDefaults} from '../../blocks/data';

const MAX_FUNCTION_ARGS = 6;

// The keys of the keypad in the order of the keypad blocks' key values (1 to 12: * is 10, 0 is 11, # is 12), as 7800basic names them.
export const KEYPAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 's', '0', 'h'];

// A number as 7800basic takes it: $hex and %binary as they are typed (0x and 0b written that way), a decimal one as a byte (a negative
// one is 256 less it, as the 6502 holds it).
export const numberCode = (raw) => {
  const text = String(raw).trim();
  if (/^\$[0-9a-fA-F]+$/.test(text)) return text;
  if (/^0[xX][0-9a-fA-F]+$/.test(text)) return '$' + text.slice(2);
  if (/^%[01]+$/.test(text)) return text;
  if (/^0[bB][01]+$/.test(text)) return '%' + text.slice(2);
  const n = Math.round(Number(text)) || 0;
  return String(n < 0 ? (n % 256 + 256) % 256 : n);
};

// The value of a number in code, or null when it is not a plain number.
const literalOf = (code) => {
  const text = String(code).trim();
  if (/^\d+$/.test(text)) return Number(text);
  if (/^\$[0-9a-fA-F]+$/.test(text)) return parseInt(text.slice(1), 16);
  if (/^%[01]+$/.test(text)) return parseInt(text.slice(1), 2);
  return null;
};

const COMPARISON_INVERSES = {'=': '<>', '<>': '=', '<': '>=', '>': '<=', '<=': '>', '>=': '<'};

export default (Blockly, B) => {
  const forBlock = B.forBlock;
  const value = (block, name, order) => B.valueToCode(block, name, order === undefined ? B.ORDER_NONE : order);
  const statements = (block, name) => B.statementToCode(block, name);
  const variableOf = (block, field = 'VAR') => B.variableName(block.getFieldValue(field));

  // ---------------------------------------------------------------- Conditions
  // A condition as lines that jump: jumpIf(block, label, when) leaves the lines that go to label when the condition is `when` (true or
  // false) and go on to the next line otherwise. And, or and not are worked out here, a test at a time, so 7800basic's rule of one kind
  // of && or || in an if does not matter, and a test that is not a plain comparison (a joystick direction, a bit) is used as it is.
  const atomOf = (block) => {
    if (!block) return null;
    if (block.type === 'input_joystick_get') {
      const parts = joystickParts(block);
      return parts.length === 1 ? parts[0] : null;
    }
    const result = B.blockToCode(block);
    return Array.isArray(result) ? result[0] : result;
  };
  const invertAtom = (atom) => {
    let depth = 0;
    let found = null;
    for (let i = 0; i < atom.length; i++) {
      const c = atom[i];
      if (c === '(' || c === '{' || c === '[') depth++;
      else if (c === ')' || c === '}' || c === ']') depth--;
      else if (depth === 0 && (c === '<' || c === '>' || c === '=')) {
        const pair = atom.slice(i, i + 2);
        const op = (pair === '<>' || pair === '<=' || pair === '>=') ? pair : c;
        if (found) return null;
        found = {op, index: i};
        i += op.length - 1;
      }
    }
    if (found) return `${atom.slice(0, found.index).trim()} ${COMPARISON_INVERSES[found.op]} ${atom.slice(found.index + found.op.length).trim()}`;
    if (/^!\s*[A-Za-z_]\w*(\{\d\})?$/.test(atom)) return atom.replace(/^!\s*/, '');
    if (/^[A-Za-z_]\w*(\{\d\})?$/.test(atom)) return `!${atom}`;
    return null;
  };
  // A value that is not a test (a number, a sum) as a test: not 0.
  const asTest = (code) => {
    const text = String(code).trim();
    if (/^!?\s*[A-Za-z_]\w*(\{\d\})?$/.test(text)) return text;
    if (/[<>=]/.test(text.replace(/\([^()]*\)/g, ''))) return text;
    const literal = literalOf(text);
    if (literal !== null) return literal ? 'TRUE' : 'FALSE';
    return `${text} <> 0`;
  };
  // (A block that gives a number as well, as Player get does, is a number.)
  const isBooleanBlock = (block) => !!block && (block.type.startsWith('logic_') || block.outputConnection.getCheck() &&
    block.outputConnection.getCheck().includes('Boolean') && !block.outputConnection.getCheck().includes('Number'));
  const jumpIf = (block, label, when, lines) => {
    if (!block) {
      // (No condition is false, as on the 2600.)
      if (!when) lines.push(`goto ${label}`);
      return;
    }
    if (block.type === 'logic_boolean') {
      if ((block.getFieldValue('BOOL') === 'TRUE') === when) lines.push(`goto ${label}`);
      return;
    }
    if (block.type === 'logic_negate') {
      const inner = block.getInputTargetBlock('BOOL');
      if (!inner) {
        if (!when) lines.push(`goto ${label}`);
        return;
      }
      jumpIf(inner, label, !when, lines);
      return;
    }
    const pair = (a, b, and) => {
      // A missing side of and is true, of or false (both missing: false).
      const defaultValue = and;
      const sideA = a ? {block: a} : {constant: b ? defaultValue : false};
      const sideB = b ? {block: b} : {constant: a ? defaultValue : false};
      const jumpSide = (side, target, sideWhen) => {
        if (side.block) jumpIf(side.block, target, sideWhen, lines);
        else if (side.constant === sideWhen) lines.push(`goto ${target}`);
      };
      if (and === !when) {
        // and, jumping when false (or or, jumping when true): either side does it.
        jumpSide(sideA, label, when);
        jumpSide(sideB, label, when);
      } else {
        const skip = B.newLabel('cond');
        jumpSide(sideA, skip, !when);
        jumpSide(sideB, label, when);
        lines.push(`@${skip}`);
      }
    };
    if (block.type === 'logic_operation') {
      pair(block.getInputTargetBlock('A'), block.getInputTargetBlock('B'), block.getFieldValue('OP') === 'AND');
      return;
    }
    if (block.type === 'input_joystick_get') {
      const parts = joystickParts(block);
      if (parts.length > 1) {
        // A diagonal: both of its directions.
        const tests = parts.map((part) => ({atom: part}));
        if (!when) tests.forEach(({atom}) => lines.push(`if ${invertAtom(atom)} then goto ${label}`));
        else {
          const skip = B.newLabel('cond');
          lines.push(`if ${invertAtom(parts[0])} then goto ${skip}`, `if ${parts[1]} then goto ${label}`, `@${skip}`);
        }
        return;
      }
    }
    let atom = asTest(atomOf(block) || '0');
    lines.push(...B.takePreamble());
    if (atom === 'TRUE' || atom === 'FALSE') {
      if ((atom === 'TRUE') === when) lines.push(`goto ${label}`);
      return;
    }
    // (7800basic's if reads rand without making a new number; rerand makes one, as a block's random value is new each time.)
    if (/\brand\b/.test(atom)) lines.push('rerand');
    if (!when) {
      const inverse = invertAtom(atom);
      if (inverse) {
        lines.push(`if ${inverse} then goto ${label}`);
        return;
      }
      const skip = B.newLabel('cond');
      lines.push(`if ${atom} then goto ${skip}`, `goto ${label}`, `@${skip}`);
      return;
    }
    atom = atom.trim();
    lines.push(`if ${atom} then goto ${label}`);
  };
  B.jumpIf = jumpIf;

  // Sets a variable (or a bit) to a condition's value, 1 or 0.
  const assignTest = (target, block) => {
    const lines = [`${target} = 0`];
    const skip = B.newLabel('test');
    jumpIf(block, skip, false, lines);
    lines.push(`${target} = 1`, `@${skip}`);
    return lines.join('\n') + '\n';
  };
  // (For the other block files: generators/b7800/sprites.js.)
  Object.assign(B, {assignTest, isBooleanBlock, literalOf});

  // ---------------------------------------------------------------- Logic
  forBlock['controls_if'] = function(block) {
    let count = 0;
    while (block.getInput(`IF${count}`)) count++;
    const end = B.newLabel('if');
    const hasElse = !!block.getInput('ELSE');
    const elseLabel = `${end}_else`;
    const lines = [];
    for (let n = 0; n < count; n++) {
      const next = n === count - 1 ? (hasElse ? elseLabel : `${end}_end`) : `${end}_check${n + 1}`;
      if (n > 0) lines.push(`@${end}_check${n}`);
      jumpIf(block.getInputTargetBlock(`IF${n}`), next, false, lines);
      lines.push(statements(block, `DO${n}`));
      if (n < count - 1 || hasElse) lines.push(`goto ${end}_end`);
    }
    if (hasElse) lines.push(`@${elseLabel}`, statements(block, 'ELSE'));
    lines.push(`@${end}_end`);
    return lines.join('\n') + '\n';
  };
  forBlock['controls_ifelse'] = forBlock['controls_if'];

  forBlock['logic_compare'] = function(block) {
    const OPERATORS = {EQ: '=', NEQ: '<>', LT: '<', LTE: '<=', GT: '>', GTE: '>='};
    const a = value(block, 'A', B.ORDER_RELATIONAL) || '0';
    const b = value(block, 'B', B.ORDER_RELATIONAL) || '0';
    return [`${a} ${OPERATORS[block.getFieldValue('OP')]} ${b}`, B.ORDER_RELATIONAL];
  };
  // (And, or, not and true / false are worked out by jumpIf where they are tested; as a number they are 1 or 0, see variables_set.)
  forBlock['logic_operation'] = function() {
    return ['0', B.ORDER_ATOMIC];
  };
  forBlock['logic_negate'] = forBlock['logic_operation'];
  forBlock['logic_boolean'] = function(block) {
    return [block.getFieldValue('BOOL') === 'TRUE' ? '1' : '0', B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- Loops
  // Repeat: a counter for each loop inside another (the loops share them by how deep they are).
  forBlock['controls_repeat_ext'] = function(block) {
    const times = block.getField('TIMES') ? numberCode(block.getFieldValue('TIMES')) : (value(block, 'TIMES', B.ORDER_ASSIGNMENT) || '0');
    const depth = B.repeatDepth++;
    const counter = B.devVar(`_repeat${depth}`);
    const preamble = B.takePreamble();
    const body = statements(block, 'DO');
    B.repeatDepth--;
    const loop = B.newLabel('repeat');
    const lines = [...preamble];
    const literal = literalOf(times);
    if (literal === 0) return lines.join('\n') + '\n';
    // (Counted down to 0: the number of times is worked out once; 0 times runs none.)
    lines.push(`${counter} = ${times}`);
    if (literal === null) lines.push(`if ${counter} = 0 then goto ${loop}_end`);
    lines.push(`@${loop}`, body, `${counter} = ${counter} - 1`, `if ${counter} <> 0 then goto ${loop}`, `@${loop}_end`);
    return lines.join('\n') + '\n';
  };
  forBlock['controls_repeat'] = forBlock['controls_repeat_ext'];

  forBlock['controls_whileUntil'] = function(block) {
    const loop = B.newLabel('while');
    const until = block.getFieldValue('MODE') === 'UNTIL';
    const lines = [`@${loop}`];
    jumpIf(block.getInputTargetBlock('BOOL'), `${loop}_end`, until, lines);
    lines.push(statements(block, 'DO'), `goto ${loop}`, `@${loop}_end`);
    return lines.join('\n') + '\n';
  };

  // Wait: the frames go by as in the main loop (the work of every frame, then the frame drawn); a Run once block around it stays fired.
  forBlock['wait_frames'] = function(block) {
    const frames = value(block, 'FRAMES', B.ORDER_ASSIGNMENT) || '1';
    const counter = B.devVar('_wait');
    const loop = B.newLabel('wait');
    const keep = [];
    for (let byte = 0; byte < Math.ceil(B.runOnceTotal / 4); byte++) {
      const name = B.devVar(`_runonce${byte}`);
      keep.push('asm', `lda ${name}`, 'lsr', 'lsr', 'lsr', 'lsr', `ora ${name}`, `sta ${name}`, 'end');
    }
    return [`${counter} = ${frames}`, `if ${counter} = 0 then goto ${loop}_end`, `@${loop}`, ...B.frameLines(), ...keep,
      `${counter} = ${counter} - 1`, `if ${counter} <> 0 then goto ${loop}`, `@${loop}_end`].join('\n') + '\n';
  };

  // ---------------------------------------------------------------- Color
  // The Color block: a 7800 color byte (its grid is the 7800's colors in a 7800 project, see blocks/color.js).
  forBlock['color_get'] = function(block) {
    return [String(Math.max(0, Math.min(255, Number(block.getFieldValue('COLOR')) || 0))), B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- Math
  forBlock['math_number'] = function(block) {
    return [numberCode(block.getFieldValue('NUM')), B.ORDER_ATOMIC];
  };

  const ARITHMETIC = {
    ADD: [' + ', B.ORDER_ADDITION, (a, b) => a + b],
    MINUS: [' - ', B.ORDER_SUBTRACTION, (a, b) => a - b],
    MULTIPLY: [' * ', B.ORDER_MULTIPLICATION, (a, b) => a * b],
    DIVIDE: [' / ', B.ORDER_DIVISION, (a, b) => (b ? Math.floor(a / b) : 0)],
    MODULO: [' // ', B.ORDER_MODULUS, (a, b) => (b ? a % b : 0)],
    BITAND: [' & ', B.ORDER_BITWISE, (a, b) => a & b],
    BITOR: [' | ', B.ORDER_BITWISE, (a, b) => a | b],
    BITXOR: [' ^ ', B.ORDER_BITWISE, (a, b) => a ^ b],
  };
  forBlock['math_arithmetic'] = function(block) {
    const [operator, order, fold] = ARITHMETIC[block.getFieldValue('OP')] || ARITHMETIC.ADD;
    const a = value(block, 'A', order) || '0';
    const b = value(block, 'B', order) || '0';
    // (Two numbers are worked out here: 7800basic would put the whole sum into one byte load, and past 255 that does not assemble.)
    const la = literalOf(a);
    const lb = literalOf(b);
    if (la !== null && lb !== null) return [String(((fold(la, lb) % 256) + 256) % 256), B.ORDER_ATOMIC];
    return [a + operator + b, order];
  };
  // The remainder: of two numbers worked out here; by a power of two a mask; otherwise 7800basic's // (it divides and leaves the remainder
  // in temp1, taken on the next line).
  forBlock['math_modulo'] = function(block) {
    const divisorBlock = block.getInputTargetBlock('DIVISOR');
    const divisor = divisorBlock && divisorBlock.type === 'math_number' ? Number(divisorBlock.getFieldValue('NUM')) : null;
    if (divisor !== null && divisor >= 1 && divisor <= 256 && Number.isInteger(divisor) && (divisor & (divisor - 1)) === 0) {
      const a = value(block, 'DIVIDEND', B.ORDER_BITWISE) || '0';
      const la = literalOf(a);
      if (la !== null) return [String(la % divisor), B.ORDER_ATOMIC];
      return [divisor === 256 ? a : `${a} & ${divisor - 1}`, B.ORDER_BITWISE];
    }
    // (In brackets when an expression: // goes before + and -.)
    const a = value(block, 'DIVIDEND', B.ORDER_MODULUS) || '0';
    const b = value(block, 'DIVISOR', B.ORDER_MODULUS) || '0';
    const la = literalOf(a);
    const lb = literalOf(b);
    // (By 0: 0, as nothing divides by 0.)
    if (lb === 0) return ['0', B.ORDER_ATOMIC];
    if (la !== null && lb !== null) return [String(la % lb), B.ORDER_ATOMIC];
    const held = B.preambleResult();
    return [`${held} = ${a} // ${b}\n${held} = temp1\n${held}`, B.ORDER_ATOMIC];
  };

  const SINGLE = {
    ABS: Math.abs, ROOT: Math.sqrt, LN: Math.log, EXP: Math.exp, POW10: (n) => Math.pow(10, n), ROUND: Math.round, ROUNDUP: Math.ceil,
    ROUNDDOWN: Math.floor, SIN: (n) => Math.sin(n / 180 * Math.PI), COS: (n) => Math.cos(n / 180 * Math.PI),
    TAN: (n) => Math.tan(n / 180 * Math.PI), LOG10: (n) => Math.log(n) / Math.log(10), ASIN: (n) => Math.asin(n) / Math.PI * 180,
    ACOS: (n) => Math.acos(n) / Math.PI * 180, ATAN: (n) => Math.atan(n) / Math.PI * 180,
  };
  forBlock['math_single'] = function(block) {
    const op = block.getFieldValue('OP');
    if (op === 'NEG') return [`0 - ${value(block, 'NUM', B.ORDER_SUBTRACTION) || '0'}`, B.ORDER_SUBTRACTION];
    const literal = literalOf(value(block, 'NUM') || '0');
    if (literal !== null) return [numberCode(Math.round(SINGLE[op](literal))), B.ORDER_ATOMIC];
    throw new Error(`The "${op}" math block works on a typed-in number only on the Atari 7800 (no floating point or trig).` +
      (op === 'ABS' ? ' Use the "Set [Variable] to Absolute value of [Value]" block for a variable.' : ''));
  };
  forBlock['math_round'] = forBlock['math_single'];
  forBlock['math_trig'] = forBlock['math_single'];

  forBlock['math_abs_set'] = function(block) {
    const name = variableOf(block);
    const done = B.newLabel('abs');
    return [`${name} = ${value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0'}`, `if ${name} < 128 then goto ${done}`,
      `${name} = 0 - ${name}`, `@${done}`].join('\n') + '\n';
  };

  forBlock['math_constrain'] = function(block) {
    const name = B.preambleResult();
    const low = value(block, 'LOW', B.ORDER_ASSIGNMENT) || '0';
    const high = value(block, 'HIGH', B.ORDER_ASSIGNMENT) || '255';
    return [[`${name} = ${value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0'}`, `if ${name} < ${low} then ${name} = ${low}`,
      `if ${name} > ${high} then ${name} = ${high}`, name].join('\n'), B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- Variables
  forBlock['variables_get'] = function(block) {
    return [variableOf(block), B.ORDER_ATOMIC];
  };
  forBlock['variables_set'] = function(block) {
    const name = variableOf(block);
    const target = block.getInputTargetBlock('VALUE');
    if (isBooleanBlock(target)) return assignTest(name, target);
    return `${name} = ${value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0'}\n`;
  };
  forBlock['math_change'] = function(block) {
    const name = variableOf(block);
    const delta = value(block, 'DELTA', B.ORDER_ADDITION) || '0';
    const literal = literalOf(delta);
    if (literal === 0) return '';
    if (literal === 1) return `${name} = ${name} + 1\n`;
    return `${name} = ${name} + ${delta}\n`;
  };

  // The variable of a bit block's dropdown: a project variable by its id, or a system variable by its name.
  const SYSTEM_VARIABLES_7800 = {framecounter: () => B.devVar('_frame'), SWCHA: () => 'SWCHA', SWCHB: () => 'SWCHB'};
  const bitVariable = (block) => {
    const id = block.getFieldValue('VAR');
    const variable = id && block.workspace && block.workspace.getVariableById ? block.workspace.getVariableById(id) : null;
    if (variable) return B.variableName(variable.getId());
    if (SYSTEM_VARIABLES_7800[id]) return SYSTEM_VARIABLES_7800[id]();
    return null;
  };
  forBlock['system_variable_get'] = function(block) {
    const name = SYSTEM_VARIABLES_7800[block.getFieldValue('VAR')];
    return [name ? name() : '0', B.ORDER_ATOMIC];
  };
  forBlock['bit_get'] = function(block) {
    const name = bitVariable(block);
    return [name ? `${name}{${block.getFieldValue('BIT')}}` : '0', B.ORDER_ATOMIC];
  };
  forBlock['bit_set'] = function(block) {
    const name = bitVariable(block);
    if (!name) return '';
    const target = `${name}{${block.getFieldValue('BIT')}}`;
    const input = block.getInputTargetBlock('VALUE');
    if (!input) return `${target} = 1\n`;
    if (isBooleanBlock(input)) return assignTest(target, input);
    const code = (value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0').trim();
    const literal = literalOf(code);
    if (literal !== null) return `${target} = ${literal ? 1 : 0}\n`;
    return `if ${code} <> 0 then ${target} = 1 else ${target} = 0\n`;
  };
  forBlock['variable_negative'] = function(block) {
    return [`${variableOf(block)}{7}`, B.ORDER_ATOMIC];
  };

  // Nibbles and bit pairs: the other bits kept by a mask (as generators/bbasic/bit.js; a number as the block keeps it).
  forBlock['nibble_get'] = function(block) {
    const name = bitVariable(block) || '0';
    if (block.getFieldValue('HALF') === 'LAST') return [`${name} / 16`, B.ORDER_DIVISION];
    return [`${name} & 15`, B.ORDER_BITWISE];
  };
  forBlock['nibble_set'] = function(block) {
    const name = bitVariable(block);
    if (!name) return '';
    const code = (value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0').trim();
    const target = block.getInputTargetBlock('VALUE');
    const literal = target && target.type === 'math_number' ? nibbleNumber(target.getFieldValue('NUM')) : (/^\d+$/.test(code) ? nibbleNumber(code) : null);
    const held = B.devVar('_nibble');
    const lines = literal !== null ? [] : [`${held} = ${code}`, `if ${held} > 15 then ${held} = 15`];
    if (block.getFieldValue('HALF') === 'LAST') {
      lines.push(`${name} = (${name} & 15) | ${literal !== null ? literal * 16 : `(${held} * 16)`}`);
    } else {
      lines.push(`${name} = (${name} & $F0) | ${literal !== null ? literal : held}`);
    }
    return lines.join('\n') + '\n';
  };
  forBlock['bitpair_get'] = function(block) {
    const name = bitVariable(block) || '0';
    const low = Number(block.getFieldValue('PAIR')) || 0;
    if (low === 0) return [`${name} & 3`, B.ORDER_BITWISE];
    if (low === 6) return [`${name} / 64`, B.ORDER_DIVISION];
    return [`(${name} / ${1 << low}) & 3`, B.ORDER_BITWISE];
  };
  forBlock['bitpair_set'] = function(block) {
    const name = bitVariable(block);
    if (!name) return '';
    const low = Number(block.getFieldValue('PAIR')) || 0;
    const code = (value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0').trim();
    const hex = (n) => `$${n.toString(16).toUpperCase().padStart(2, '0')}`;
    const mask = hex(255 & ~(3 << low));
    const target = block.getInputTargetBlock('VALUE');
    const literal = target && target.type === 'math_number' ? bitPairNumber(target.getFieldValue('NUM')) : (/^\d+$/.test(code) ? bitPairNumber(code) : null);
    if (literal === 0) return `${name} = ${name} & ${mask}\n`;
    if (literal === 3) return `${name} = ${name} | ${hex(3 << low)}\n`;
    if (literal !== null) return `${name} = (${name} & ${mask}) | ${literal << low}\n`;
    const held = B.devVar('_nibble');
    return [`${held} = ${code}`, `if ${held} > 3 then ${held} = 3`,
      `${name} = (${name} & ${mask}) | ${low ? `(${held} * ${1 << low})` : held}`].join('\n') + '\n';
  };

  // Add or subtract with a wrap (and with an overflow, the variable read as -128 to 127): the blocks inside run when it wrapped. As
  // generators/bbasic/bit.js does it: a compare after the change.
  const carryGenerator = (subtract, signed) => function(block) {
    const name = variableOf(block);
    const code = (value(block, 'VALUE', B.ORDER_ADDITION) || '0').trim();
    const preamble = B.takePreamble();
    const body = statements(block, 'DO').trim();
    const bits = signed ? 7 : 8;
    const target = block.getInputTargetBlock('VALUE');
    const literal = target && target.type === 'math_number' ? bitFieldNumber(target.getFieldValue('NUM'), bits) :
      (/^\d+$/.test(code) ? bitFieldNumber(code, bits) : null);
    const sign = subtract ? '-' : '+';
    const lines = [...preamble];
    if (literal === 0) return lines.join('\n') + (lines.length ? '\n' : '');
    const t1 = B.devVar('_carry1');
    const t2 = B.devVar('_carry2');
    if (literal !== null) {
      lines.push(`${name} = ${name} ${sign} ${literal}`);
    } else {
      lines.push(`${t1} = ${code}`);
      if ((subtract || signed) && body) lines.push(`${t2} = ${name}`);
      lines.push(`${name} = ${name} ${sign} ${t1}`);
    }
    if (body) {
      const end = B.newLabel(signed ? 'overflow' : 'carry');
      let noWrap;
      if (!signed) {
        noWrap = [literal !== null ? (subtract ? `${name} < ${256 - literal}` : `${name} >= ${literal}`) :
          (subtract ? `${name} <= ${t2}` : `${name} >= ${t1}`)];
      } else if (literal !== null) {
        noWrap = subtract ? [`${name} >= 128`, `${name} < ${128 - literal}`] : [`${name} < 128`, `${name} >= ${128 + literal}`];
      } else {
        lines.push(...(subtract ? [`${t1} = ${t1} ^ ${t2}`, `${t2} = ${t2} ^ ${name}`] : [`${t2} = ${t2} ^ ${name}`, `${t1} = ${t1} ^ ${name}`]),
            `${t1} = ${t1} & ${t2}`);
        noWrap = [`${t1} < 128`];
      }
      lines.push(...noWrap.map((test) => `if ${test} then goto ${end}`), body, `@${end}`);
    }
    return lines.join('\n') + '\n';
  };
  forBlock['carry_add'] = carryGenerator(false, false);
  forBlock['carry_subtract'] = carryGenerator(true, false);
  forBlock['overflow_add'] = carryGenerator(false, true);
  forBlock['overflow_subtract'] = carryGenerator(true, true);

  // Decimal counters: two digits a byte (42 kept as $42), the add in the 6502's decimal mode; its carry says whether it wrapped.
  // Subtracting n is adding 100 - n (the carry clear when it went below 00).
  const decimalNumber = (block) => Math.max(0, Math.min(99, Math.round(Number(block.getFieldValue('NUM')) || 0)));
  const asDigits = (n) => `$${String(n).padStart(2, '0')}`;
  const decimalStep = (subtract) => function(block) {
    const name = variableOf(block);
    const n = decimalNumber(block);
    const body = statements(block, 'DO').trim();
    if (n === 0) return '';
    const lines = ['asm', 'sed', 'clc', `lda ${name}`, `adc #${asDigits(subtract ? 100 - n : n)}`, `sta ${name}`, 'cld'];
    if (!body) return [...lines, 'end'].join('\n') + '\n';
    const label = B.newLabel('decimal');
    lines.push(`${subtract ? 'bcc' : 'bcs'} ${label}_go`, `jmp .${label}_end`, `@${label}_go`, 'end');
    return [...lines, body, `@${label}_end`].join('\n') + '\n';
  };
  forBlock['decimal_add'] = decimalStep(false);
  forBlock['decimal_subtract'] = decimalStep(true);
  forBlock['decimal_set'] = function(block) {
    return `${variableOf(block)} = ${asDigits(decimalNumber(block))}\n`;
  };
  forBlock['decimal_get'] = function(block) {
    const name = variableOf(block);
    return [`${name} - ((${name} / 4) & $3C) - ((${name} / 8) & $1E)`, B.ORDER_SUBTRACTION];
  };

  // ---------------------------------------------------------------- Lists
  // A list is a run of bytes in the RAM from $2200 (see variableDims), an item read and written as name[index]. The first List block
  // of a name gives its count (1 to 128).
  const listOf = (block) => {
    const name = block.getFieldValue('LIST');
    if (!name) return null;
    if (!B.lists.has(name)) {
      const define = B.enabledBlocks.find((other) => other.type === 'list_define' && other.getFieldValue('NAME') === name);
      if (!define) return null;
      const count = Math.min(128, Math.max(1, Math.round(Number(define.getFieldValue('COUNT')) || 1)));
      B.lists.set(name, {name: B.nameDB_.getName(`_list_${name}`, Blockly.Names.DEVELOPER_VARIABLE_TYPE), count});
    }
    return B.lists.get(name);
  };
  forBlock['list_define'] = function() {
    return '';
  };
  // (7800basic takes a number or a variable as an index, not an expression or another list's item: one of those is worked out first.)
  const plainIndex = (index) => literalOf(index) !== null || /^[A-Za-z_]\w*$/.test(index);
  forBlock['list_set'] = function(block) {
    const list = listOf(block);
    if (!list) return `rem set list item: no List block named ${block.getFieldValue('LIST') || '(none)'}\n`;
    const index = value(block, 'INDEX') || '0';
    const item = value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0';
    if (plainIndex(index)) return `${list.name}[${index}] = ${item}\n`;
    const held = B.devVar('_listindex');
    return `${held} = ${index}\n${list.name}[${held}] = ${item}\n`;
  };
  forBlock['list_change'] = function(block) {
    const list = listOf(block);
    if (!list) return `rem change list item: no List block named ${block.getFieldValue('LIST') || '(none)'}\n`;
    const index = value(block, 'INDEX') || '0';
    const delta = value(block, 'VALUE', B.ORDER_ADDITION) || '0';
    // (A worked out index is worked out once.)
    if (plainIndex(index)) return `${list.name}[${index}] = ${list.name}[${index}] + ${delta}\n`;
    const held = B.devVar('_listindex');
    return `${held} = ${index}\n${list.name}[${held}] = ${list.name}[${held}] + ${delta}\n`;
  };
  forBlock['list_get'] = function(block) {
    const list = listOf(block);
    if (!list) return ['0', B.ORDER_ATOMIC];
    const index = value(block, 'INDEX') || '0';
    if (plainIndex(index)) return [`${list.name}[${index}]`, B.ORDER_MEMBER];
    const held = B.preambleResult();
    return [`${held} = ${index}\n${list.name}[${held}]`, B.ORDER_MEMBER];
  };
  forBlock['list_length'] = function(block) {
    const list = listOf(block);
    return [String(list ? list.count : 0), B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- Random
  forBlock['random_get'] = function() {
    return ['rand', B.ORDER_ATOMIC];
  };
  forBlock['random_range_get'] = function(block) {
    return [block.getFieldValue('RAND_CODE'), B.ORDER_ATOMIC];
  };
  // From MIN to MAX, each as likely: rand masked to the span's bits, tried again when past it (as generators/bbasic/random.js).
  forBlock['random_between_get'] = function(block) {
    const min = value(block, 'MIN', B.ORDER_ASSIGNMENT) || '0';
    const max = value(block, 'MAX', B.ORDER_ASSIGNMENT) || '0';
    const result = B.preambleResult();
    const [low, high, span, mask] = ['_rnd1', '_rnd2', '_rnd3', '_rnd4'].map((name) => B.devVar(name));
    const retry = B.newLabel('random');
    return [[
      `${low} = ${min}`, `${high} = ${max}`,
      `if ${low} > ${high} then ${span} = ${low} : ${low} = ${high} : ${high} = ${span}`,
      `${span} = ${high} - ${low}`, `${mask} = ${span}`, `${mask} = ${mask} | (${mask} / 2)`, `${mask} = ${mask} | (${mask} / 4)`,
      `${mask} = ${mask} | (${mask} / 16)`,
      `@${retry}`, `${result} = rand & ${mask}`, `if ${result} > ${span} then goto ${retry}`, `${result} = ${result} + ${low}`, result,
    ].join('\n'), B.ORDER_ATOMIC];
  };
  forBlock['random_seed_set'] = function(block) {
    const seed = value(block, 'SEED', B.ORDER_ASSIGNMENT) || '0';
    const held = B.devVar('_seed');
    // (0 would stop the generator: it is made 1.)
    return [`${held} = ${seed}`, `if ${held} = 0 then ${held} = 1`, `rand = ${held}`].join('\n') + '\n';
  };

  // ---------------------------------------------------------------- Input
  const joystickOf = (block) => (block.getFieldValue('JOYSTICK') === '1' ? 'joy1' : 'joy0');
  // The tests of a joystick block's choice: a direction is one, a diagonal two; Fire is the button a 2600 joystick has too (joy0fire),
  // Fire 2 the other button of a 7800 joystick; the difficulty switches as on the 2600 (switchleftb is B).
  const joystickParts = (block) => {
    const choice = String(block.getFieldValue('VAR') || '');
    const joy = joystickOf(block);
    const m = /^joy[0-3](.*)$/.exec(choice);
    const what = m ? m[1] : choice;
    const diagonal = /^(up|down)(left|right)$/.exec(what);
    if (diagonal) return [`${joy}${diagonal[1]}`, `${joy}${diagonal[2]}`];
    if (['up', 'down', 'left', 'right', 'fire'].includes(what)) return [`${joy}${what}`];
    if (what === 'fire2') return [`${joy}fire0`];
    const switchName = joy === 'joy1' ? 'switchrightb' : 'switchleftb';
    if (/^not switch(left|right)b$/.test(choice)) return [`!${switchName}`];
    if (/^switch(left|right)b$/.test(choice)) return [switchName];
    return ['0'];
  };
  forBlock['input_joystick_get'] = function(block) {
    const parts = joystickParts(block);
    return [parts.join(' && '), parts.length > 1 ? B.ORDER_LOGICAL_AND : B.ORDER_ATOMIC];
  };
  forBlock['input_joystick_direction8'] = function(block) {
    const joy = joystickOf(block);
    B.direction8.add(joy);
    return [B.devVar(`_${joy}dir8`), B.ORDER_ATOMIC];
  };
  forBlock['input_joystick_fire_pattern'] = function(block) {
    const joy = joystickOf(block);
    const mode = block.getFieldValue('MODE');
    const frames = Math.max(1, Math.min(255, Math.round(Number(block.getFieldValue('FRAMES')) || 20)));
    B.firePatterns.set(joy, true);
    const held = B.devVar(`_${joy}held`);
    if (mode === 'RELEASED') return [B.flagBit('fire', `${joy}_released`), B.ORDER_ATOMIC];
    if (mode === 'HOLD') return [`${held} >= ${frames}`, B.ORDER_RELATIONAL];
    if (mode === 'DOUBLE_TAP') {
      let entry = B.doubleTaps.find((tap) => tap.block === block.id);
      if (!entry) {
        entry = {block: block.id, joy, frames, index: B.doubleTaps.length};
        B.doubleTaps.push(entry);
      }
      B.flagBit('fire', `${joy}_released`);
      return [B.flagBit('fire', `dtap${entry.index}`), B.ORDER_ATOMIC];
    }
    // Tapped: the first frame it is held.
    return [`${held} = 1`, B.ORDER_EQUALITY];
  };

  // The console's Reset, Select and Pause buttons (the 7800 has no Color / B&W switch: those are never on).
  const SWITCHES_7800 = {switchreset: 'switchreset', switchselect: 'switchselect', switchpause: 'switchpause'};
  forBlock['input_console_switch_get'] = function(block) {
    const name = SWITCHES_7800[block.getFieldValue('SWITCH')];
    if (!name) return ['0', B.ORDER_ATOMIC];
    if (block.getFieldValue('MODE') === 'ONCE') {
      B.switchEdges.add(name);
      return [B.flagBit('edge', `${name}_just`), B.ORDER_ATOMIC];
    }
    return [name, B.ORDER_ATOMIC];
  };

  // The keypads (a 2600 keypad in a joystick port: changecontrol in finish()). Keys 1 to 12 as the keypad blocks number them.
  const keypadOf = (block) => (block.getFieldValue('KEYPAD') === '1' ? '1' : '0');
  forBlock['input_keypad_get'] = function(block) {
    const port = keypadOf(block);
    B.keypadsUsed.add(port);
    const key = KEYPAD_KEYS[(Number(block.getFieldValue('KEY')) || 1) - 1] || '1';
    return [`keypad${port}key${key}`, B.ORDER_ATOMIC];
  };
  forBlock['input_keypad_any_pressed'] = function(block) {
    const port = keypadOf(block);
    B.keypadsUsed.add(port);
    B.keypadIds.add(port);
    return [`${B.devVar(`_keypad${port}`)} <> 0`, B.ORDER_EQUALITY];
  };
  forBlock['input_keypad_id_get'] = function(block) {
    const port = keypadOf(block);
    B.keypadsUsed.add(port);
    B.keypadIds.add(port);
    return [B.devVar(`_keypad${port}`), B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- Screen
  // Draw screen: one more frame drawn there, as the main loop draws one (its work of the frame too: the sprites' animations and
  // behaviors, the sound), by a subroutine made at the end (B7800.finish: what a frame draws is known once every block is made); the
  // score is left out on the title screen, as the title loop leaves it out.
  forBlock['draw_screen'] = function(block) {
    let owner = block.getParent();
    while (owner && owner.type !== 'event_block') owner = owner.getParent();
    const game = !(owner && /^title_/.test(owner.getFieldValue('EVENT')));
    B.drawFrames.add(game);
    return `gosub ${game ? '_drawframe' : '_drawframetitle'}\n`;
  };
  // Shake screen for n frames (at most 127, as on the 2600): the frames left in _shake, counted down every frame, the picture moved a
  // few lines on every other frame with 7800basic's shakescreen (see commonGameLogic).
  forBlock['screen_shake'] = function(block) {
    B.shakeUsed = true;
    const shake = B.devVar('_shake');
    const frames = (value(block, 'FRAMES', B.ORDER_ASSIGNMENT) || '0').trim();
    const literal = literalOf(frames);
    if (literal !== null) return `${shake} = ${Math.min(literal, 127)}\n`;
    return `${shake} = ${frames}\nif ${shake} > 127 then ${shake} = 127\n`;
  };
  forBlock['palette_is_pal'] = function() {
    return ['paldetected', B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- The stack
  // DPC+'s variable stack, in RAM: 256 bytes (_stack) and the place of the last value pushed (_stackpos). A push moves one place toward
  // 0, a pull one back; the first push goes to place 255.
  const stackAt = () => `${B.devVar('_stack', 256)}[${B.devVar('_stackpos')}]`;
  const pushLines = (name) => [`${B.devVar('_stackpos')} = ${B.devVar('_stackpos')} - 1`, `${stackAt()} = ${name}`];
  const pullLines = (name) => [`${name} = ${stackAt()}`, `${B.devVar('_stackpos')} = ${B.devVar('_stackpos')} + 1`];
  forBlock['variables_push'] = function(block) {
    return pushLines(variableOf(block)).join('\n') + '\n';
  };
  forBlock['variables_pull'] = function(block) {
    return pullLines(variableOf(block)).join('\n') + '\n';
  };
  forBlock['variables_keep_safe'] = function(block) {
    const name = variableOf(block);
    return [...pushLines(name), statements(block, 'DO'), ...pullLines(name)].join('\n') + '\n';
  };
  forBlock['variables_stack_position'] = function(block) {
    const position = Math.min(255, Math.max(0, Math.round(Number(block.getFieldValue('POSITION')) || 0)));
    B.devVar('_stack', 256);
    return `${B.devVar('_stackpos')} = ${position}\n`;
  };

  // ---------------------------------------------------------------- Events
  forBlock['event_block'] = function(block) {
    B.addGameEvent(block.getFieldValue('EVENT'), statements(block, 'DO'));
    return '';
  };
  forBlock['event_change_state'] = function(block) {
    const target = `${block.getFieldValue('STATE')}_start`;
    // (The start event of a state changing to that state would start itself again and again: it does nothing there.)
    let owner = block.getParent();
    while (owner && owner.type !== 'event_block') owner = owner.getParent();
    if (owner && owner.getFieldValue('EVENT') === target) return `rem Change to ${block.getFieldValue('STATE')}: ${target} already leads there\n`;
    return `goto ${target}_begin\n`;
  };
  // The frame counter (_frame, counted at the start of commongamelogic, so the first frame a block runs in sees 1): even and odd
  // frames, every n frames from the dropdown (the "- 1" of the 2600's block: it runs on the first frame and then every n).
  forBlock['event_frame_even_odd'] = function(block) {
    const frame = B.devVar('_frame');
    const odd = B.newLabel('frame');
    return [`if ${frame}{0} then goto ${odd}`, statements(block, 'DO_EVEN'), `goto ${odd}_end`, `@${odd}`, statements(block, 'DO_ODD'),
      `@${odd}_end`].join('\n') + '\n';
  };
  forBlock['event_frame_every_n'] = function(block) {
    const frame = B.devVar('_frame');
    const held = B.devVar('_everyn');
    const end = B.newLabel('every');
    const offset = (Number(block.getFieldValue('DELTA')) - 1) & 255;
    return [`${held} = ${offset ? `${frame} + ${offset}` : frame}`, `${held} = ${held} & ${block.getFieldValue('MASK')}`,
      `if ${held} then goto ${end}`, statements(block, 'DO'), `@${end}`].join('\n') + '\n';
  };
  // Every x frames: x a power of two as a number is the frame counter masked; any other x counts down in a byte kept for the block.
  forBlock['event_frame_every_x'] = function(block) {
    const end = B.newLabel('every');
    const target = block.getInputTargetBlock('X');
    const n = target && target.type === 'math_number' ? Math.round(Number(target.getFieldValue('NUM'))) : null;
    const body = statements(block, 'DO');
    if ([1, 2, 4, 8, 16, 32, 64, 128].includes(n)) {
      const held = B.devVar('_everyn');
      return [`${held} = ${B.devVar('_frame')} + 255`, `${held} = ${held} & ${n - 1}`, `if ${held} then goto ${end}`, body, `@${end}`]
          .join('\n') + '\n';
    }
    if (!B.everyCounters.has(block.id)) B.everyCounters.set(block.id, B.everyCounters.size);
    const counter = B.devVar(`_everyx${B.everyCounters.get(block.id)}`);
    const x = value(block, 'X', B.ORDER_ASSIGNMENT) || '1';
    const wait = `${end}_wait`;
    const held = B.devVar('_everyn');
    return [`if ${counter} then goto ${wait}`, ...B.takePreamble(), `${held} = ${x}`, `if ${held} = 0 then ${held} = 1`,
      `${counter} = ${held} - 1`, body, `goto ${end}`, `@${wait}`, `${counter} = ${counter} - 1`, `@${end}`].join('\n') + '\n';
  };
  // Run once each time whatever holds it starts being reached (see commonGameLogic in generators/b7800.js): a touched and a fired bit,
  // four blocks a byte.
  forBlock['event_run_once'] = function(block) {
    const index = B.runOnceCount++;
    const byte = B.devVar(`_runonce${Math.floor(index / 4)}`);
    const touched = index % 4;
    const end = B.newLabel('runonce');
    return [`${byte}{${touched}} = 1`, `if ${byte}{${touched + 4}} then goto ${end}`, `${byte}{${touched + 4}} = 1`,
      statements(block, 'DO'), `@${end}`].join('\n') + '\n';
  };
  const commentLines = (text) => String(text || '').replace(/\r/g, '').split('\n').map((line) => `rem ${line}`).join('\n') + '\n';
  forBlock['event_comment'] = function(block) {
    return commentLines(block.getFieldValue('TEXT'));
  };
  forBlock['event_comment_wrapper'] = function(block) {
    return commentLines(block.getFieldValue('TEXT')) + statements(block, 'DO');
  };

  // ---------------------------------------------------------------- Labels, subroutines, functions
  const labelName = (name) => B.nameDB_.getName(`label_${name}`, Blockly.Names.NameType.PROCEDURE);
  forBlock['label_define'] = function(block) {
    return `@${labelName(block.getFieldValue('NAME'))}\n` + statements(block, 'DO');
  };
  forBlock['label_goto'] = function(block) {
    let name = block.getFieldValue('NAME');
    const defined = [...new Set(B.enabledBlocks.filter((other) => other.type === 'label_define').map((other) => other.getFieldValue('NAME')).filter(Boolean))];
    if (!defined.length) return 'rem Go to label needs a Label block\n';
    if (!defined.includes(name)) name = defined[0];
    return `goto ${labelName(name)}\n`;
  };

  // A call's target: the name in the dropdown, or the first one defined when the dropdown has not caught up.
  const definedName = (block, defineType) => {
    const value = block.getFieldValue('NAME');
    const defined = [...new Set(B.enabledBlocks.filter((other) => other.type === defineType).map((other) => other.getFieldValue('NAME')).filter(Boolean))];
    if (defined.length && !defined.includes(value)) return defined[0];
    return value;
  };
  const procedureName = (name) => B.nameDB_.getName(name, Blockly.Names.NameType.PROCEDURE);
  forBlock['subroutine_define'] = function(block) {
    B.subroutines.set(procedureName(block.getFieldValue('NAME')), statements(block, 'DO'));
    return '';
  };
  forBlock['subroutine_return'] = function() {
    return 'return\n';
  };
  forBlock['subroutine_call'] = function(block) {
    return `gosub ${procedureName(definedName(block, 'subroutine_define'))}\n`;
  };

  // Functions are subroutines: a call puts its arguments in _arg1 to _arg6 and goes to the function, which copies the ones it reads into
  // bytes kept for it (a function it calls cannot change them) and leaves its result in _fnresult.
  const functionParam = (name, index) => B.devVar(`_${name}_p${index}`);
  forBlock['function_define'] = function(block) {
    const name = procedureName(block.getFieldValue('NAME'));
    const used = [...new Set((block.getInputTargetBlock('DO') ? block.getInputTargetBlock('DO').getDescendants(false) : [])
        .filter((inner) => inner.type === 'function_param_get').map((inner) => Number(inner.getFieldValue('INDEX'))))].sort();
    const copies = used.map((index) => `${functionParam(name, index)} = ${B.devVar(`_arg${index}`)}`);
    const body = statements(block, 'DO');
    B.functions.set(name, [`@${name}`, ...copies, body, `${B.devVar('_fnresult')} = 0`, 'return'].join('\n'));
    return '';
  };
  forBlock['function_param_get'] = function(block) {
    let owner = block.getParent();
    while (owner && owner.type !== 'function_define') owner = owner.getParent();
    if (!owner) return ['0', B.ORDER_ATOMIC];
    return [functionParam(procedureName(owner.getFieldValue('NAME')), Number(block.getFieldValue('INDEX'))), B.ORDER_ATOMIC];
  };
  forBlock['function_return'] = function(block) {
    return `${B.devVar('_fnresult')} = ${value(block, 'VALUE', B.ORDER_ASSIGNMENT) || '0'}\nreturn\n`;
  };
  const callLines = (block) => {
    const name = procedureName(definedName(block, 'function_define'));
    const lines = [];
    for (let i = 1; i <= MAX_FUNCTION_ARGS; i++) {
      if (!block.getInput(`ARG${i}`)) continue;
      const code = value(block, `ARG${i}`, B.ORDER_ASSIGNMENT);
      if (code || block.getInputTargetBlock(`ARG${i}`)) lines.push(`${B.devVar(`_arg${i}`)} = ${code || '0'}`);
    }
    lines.push(`gosub ${name}`);
    return lines;
  };
  forBlock['function_call'] = function(block) {
    const lines = callLines(block);
    const result = B.preambleResult();
    return [[...lines, `${result} = ${B.devVar('_fnresult')}`, result].join('\n'), B.ORDER_ATOMIC];
  };
  forBlock['function_call_statement'] = function(block) {
    return callLines(block).join('\n') + '\n';
  };

  // ---------------------------------------------------------------- Data tables
  // A table read by a block goes in once (data _dt_<id>_<name> ... end, after the code); an element is table[index].
  const tableUsed = (table) => {
    const sanitized = (table.name || '').replace(/[^A-Za-z0-9]/g, '_');
    const name = `_dt_${table.id}_${sanitized}`.replace(/_+$/, '');
    if (!B.dataTablesUsed.has(table.id)) B.dataTablesUsed.set(table.id, {name, values: formatDataTableValues(table)});
    return name;
  };
  const allTables = () => {
    try {
      return processDataTablesStorageDefaults(useDataTablesStorage()).dataTables.filter((table) => table.values && table.values.length);
    } catch (e) {
      return [];
    }
  };
  const literalId = (block) => {
    const target = block.getInputTargetBlock('TABLE_ID');
    return target && target.type === 'math_number' ? target.getFieldValue('NUM') : null;
  };
  // An element by a worked out table id: every table is tried in turn (a subroutine, made once).
  const dispatch = (kind) => {
    const name = B.nameDB_.getName(`_data_${kind}`, Blockly.Names.NameType.PROCEDURE);
    if (!B.subroutines.has(name)) {
      const id = B.devVar('_dataid');
      const index = B.devVar('_dataindex');
      const result = B.devVar('_dataresult');
      const lines = [`${result} = 0`];
      allTables().forEach((table) => {
        const read = kind === 'size' ? String(table.values.length) : `${tableUsed(table)}[${index}]`;
        lines.push(`if ${id} = ${table.id} then ${result} = ${read} : return`);
      });
      B.subroutines.set(name, lines.join('\n'));
    }
    return name;
  };
  const elementOf = (block) => {
    const index = value(block, 'INDEX') || '0';
    if (isIdMode(block)) {
      const id = literalId(block);
      if (id === null) {
        if (!block.getInputTargetBlock('TABLE_ID')) return null;
        const name = dispatch('element');
        const result = B.preambleResult();
        return {preamble: [`${B.devVar('_dataid')} = ${value(block, 'TABLE_ID', B.ORDER_ASSIGNMENT) || '0'}`,
          `${B.devVar('_dataindex')} = ${index}`, `gosub ${name}`, `${result} = ${B.devVar('_dataresult')}`], value: result};
      }
      const table = findDataTableById(id);
      return table ? {preamble: [], value: `${tableUsed(table)}[${index}]`} : null;
    }
    const table = findDataTableById(block.getFieldValue('TABLE'));
    return table ? {preamble: [], value: `${tableUsed(table)}[${index}]`} : null;
  };
  const withPreamble = (element, code) => (element.preamble.length ? `${element.preamble.join('\n')}\n${code}` : code);
  forBlock['data_get_element'] = function(block) {
    const element = elementOf(block);
    if (!element) return ['0', B.ORDER_ATOMIC];
    return [withPreamble(element, element.value), element.preamble.length ? B.ORDER_ATOMIC : B.ORDER_MEMBER];
  };
  // The bit as the Data tab shows it (0 is the leftmost digit of a %binary value).
  forBlock['data_get_bit'] = function(block) {
    const element = elementOf(block);
    if (!element) return ['0', B.ORDER_ATOMIC];
    const bit = 7 - Number(block.getFieldValue('BIT'));
    const shifted = bit ? `(${element.value} / ${1 << bit})` : element.value;
    return [withPreamble(element, `${shifted} & 1`), B.ORDER_BITWISE];
  };
  forBlock['data_table_size'] = function(block) {
    if (isIdMode(block)) {
      const id = literalId(block);
      if (id !== null) {
        const table = findDataTableById(id);
        return [String(table && table.values ? table.values.length : 0), B.ORDER_ATOMIC];
      }
      if (!block.getInputTargetBlock('TABLE_ID')) return ['0', B.ORDER_ATOMIC];
      const name = dispatch('size');
      const result = B.preambleResult();
      return [[`${B.devVar('_dataid')} = ${value(block, 'TABLE_ID', B.ORDER_ASSIGNMENT) || '0'}`, `gosub ${name}`,
        `${result} = ${B.devVar('_dataresult')}`, result].join('\n'), B.ORDER_ATOMIC];
    }
    const table = findDataTableById(block.getFieldValue('TABLE'));
    return [String(table && table.values ? table.values.length : 0), B.ORDER_ATOMIC];
  };
};
