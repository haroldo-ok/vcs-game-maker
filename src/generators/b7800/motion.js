'use strict';

// The behaviors of the sprites of an Atari 7800 project (generators/b7800.js): Lock, Move to (seek), Fire, Inertia (accelerate and
// decelerate), Gravity and Bounce, on the sprite table of b7800/sprites.js.
//
// A sprite that moves by itself has a velocity: two bytes an axis in 256ths of a pixel a frame (_vxl and _vxh, _vyl and _vyh, signed),
// and the 256ths of a pixel it has gone past its place (_fx, _fy); gravity keeps a second velocity beside it (_gxl ... _gyh), so
// stopping the gravity does not stop a shot. These are arrays of the sprite table (a byte a sprite), so the routines take the sprite in X.
// A direction is a pair of numbers from a table, the x and y of a step of 64 (-64 to 64): 8 directions (a diagonal is 64 and 64, or 45
// and 45 with "same speed at every angle"), 16 directions (the extra ones 64 on the axis they lean to and 32 on the other) or any
// direction (0 to 255 a full turn, 64 times the sine and the cosine). A velocity is the step times a speed times 4.
//
// The work of every frame (motionProgram, in commongamelogic before the sprites are drawn): the velocities move toward Inertia's and
// Gravity's targets, the sprites move by their velocities, a fired object that has gone off the screen stops, the seeks step, and the
// locked sprites are put by the sprites they are locked to.
import {resolveEnclosingFrameInterval} from '../bbasic/sprites';

// The steps of a mode's directions: [x, y] by direction.
const directionsOf = (mode) => {
  const even = mode.endsWith('e');
  const count = mode.startsWith('16') ? 16 : mode === 'any' ? 256 : 8;
  return Array.from({length: count}, (_, a) => {
    if (count === 256) {
      const turn = (a / 256) * 2 * Math.PI;
      return [Math.round(64 * Math.sin(turn)), Math.round(-64 * Math.cos(turn))];
    }
    // (The 8 directions of the 16 at the even places; an odd one leans to the axis of the direction before or after it.)
    const eighth = count === 16 ? a / 2 : a;
    const main = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
    let step;
    if (Number.isInteger(eighth)) step = main[eighth].map((d) => d * 64);
    else {
      const [before, after] = [main[Math.floor(eighth)], main[Math.ceil(eighth) % 8]];
      // (The straight one of the two is the axis it leans to.)
      const straight = before[0] === 0 || before[1] === 0 ? before : after;
      const other = straight === before ? after : before;
      step = straight.map((d, k) => (d ? d * 64 : other[k] * 32));
    }
    if (!even) return step;
    const length = Math.hypot(step[0], step[1]);
    return step.map((d) => Math.round((d * 64) / length));
  });
};
const MODE_COUNT = {'8': 8, '8e': 8, '16': 16, '16e': 16, 'any': 256};

export default (Blockly, B) => {
  const {forBlock} = B;
  const value = (block, name, order) => B.valueToCode(block, name, order === undefined ? B.ORDER_NONE : order);
  const v = (name) => B.devVar(name);
  const bit = (key) => B.flagBit('motion', key);
  const notYet = (block, what) => new Error(`"${block.toString(40)}": ${what} is not on the Atari 7800 yet`);
  // The scratch bytes of the motion routines (in this order: see temps()).
  const TEMP_NAMES = ['_mvu', '_mvms', '_mvp', '_mvq', '_mvrl', '_mvrh', '_mvtl', '_mvth', '_mvsl', '_mvsh', '_mvdl', '_mvdh', '_mvmx',
    '_mvrt', '_mvk'];
  const temps = () => {
    const [U, MS, P, Q, RL, RH, TL, TH, SL, SH, DL, DH, MX, RT, K] = TEMP_NAMES.map(v);
    // (And the sprite routines' bytes, free while these run.)
    const [A, Bb, C] = ['_sprfr', '_sprtm', '_spran'].map(v);
    return {U, MS, P, Q, RL, RH, TL, TH, SL, SH, DL, DH, MX, RT, K, A, B: Bb, C};
  };

  // The object a block's field names: missile0, missile1, ball or playerN (the Fire block's field has 0 and 1 for the missiles).
  const nameOfValue = (raw) => (raw === '0' || raw === '1' ? `missile${raw}` : String(raw));
  const nameOf = (block, field) => {
    const name = nameOfValue(block.getFieldValue(field));
    if (/^(player\d+|missile[01]|ball)$/.test(name)) return name;
    throw notYet(block, name === 'colliding' ? 'The colliding sprite' : 'The pool sprite');
  };
  const slotOf = (block, name) => B.slotOfName(block, name);
  const at = (table, slot) => `${v(table)}[${slot}]`;
  const motion = () => B.motion;
  const useVelocity = (name, slot) => motion().velocity.set(name, slot);
  // A direction table of a mode (its name).
  const table = (axis, mode) => {
    motion().modes.add(mode);
    return `_dir${axis}${mode === 'any' ? 'any' : mode}`;
  };
  const modeOf = (block) => {
    if (!block) return '8';
    const directions = block.getFieldValue('DIRECTIONS16');
    if (directions === 'ANY') return 'any';
    const even = !!block.getField('EVENSPEED') && block.getFieldValue('EVENSPEED') === 'TRUE';
    return (directions === 'TRUE' ? '16' : '8') + (even ? 'e' : '');
  };
  // The mode of an object's Fire blocks (the first one's: the angle a Bounce turns, and Fire angle of, are in it).
  const fireModeOf = (name) => modeOf(B.workspace.getAllBlocks(false).find((block) => block.type === 'sprite_missile_fire' &&
    block.isEnabled() && nameOfValue(block.getFieldValue('MISSILE')) === name));
  // The interval of the "every X frames" block a block with "throttle movement" ticked is directly in (1 when not).
  const throttleOf = (block) => (block.getFieldValue('THROTTLE') === 'TRUE' ? resolveEnclosingFrameInterval(block) || 1 : 1);

  // A fired object's velocity from its angle (in _sprfr) and a speed: the lines.
  const fireVelocityLines = (name, slot, mode, speedCode) => {
    const t = temps();
    motion().fireVelocity = true;
    return [`${t.U} = ${table('x', mode)}[${t.A}]`, `${t.MS} = ${speedCode}`, `if ${t.MS} > 63 then ${t.MS} = 63`,
      `${t.P} = ${table('y', mode)}[${t.A}]`, 'asm', `ldx #${slot}`, 'jsr mvfirevel', 'end'];
  };

  // ---------------------------------------------------------------- Lock
  forBlock['sprite_lock'] = function(block) {
    const child = nameOf(block, 'CHILD');
    const parent = nameOf(block, 'PARENT');
    if (child === parent) return '';
    const slot = slotOf(block, child);
    motion().lock.set(child, slot);
    const x = value(block, 'X', B.ORDER_ASSIGNMENT) || '0';
    const y = value(block, 'Y', B.ORDER_ASSIGNMENT) || '0';
    return [`${v(`_lkx${child}`)} = ${x}`, `${v(`_lky${child}`)} = ${y}`, `${v(`_lkp${child}`)} = ${slotOf(block, parent)} + 1`].join('\n') + '\n';
  };
  forBlock['sprite_unlock'] = function(block) {
    const child = nameOf(block, 'CHILD');
    motion().lock.set(child, slotOf(block, child));
    return `${v(`_lkp${child}`)} = 0\n`;
  };

  // ---------------------------------------------------------------- Move to (seek)
  forBlock['object_seek_to'] = function(block) {
    const name = nameOf(block, 'OBJECT');
    const slot = slotOf(block, name);
    const entry = motion().seek.get(name) || {slot, throttle: 1};
    entry.throttle = Math.max(entry.throttle, throttleOf(block));
    motion().seek.set(name, entry);
    const lines = [`${v(`_skx${name}`)} = ${value(block, 'X', B.ORDER_ASSIGNMENT) || '0'}`,
      `${v(`_sky${name}`)} = ${value(block, 'Y', B.ORDER_ASSIGNMENT) || '0'}`,
      `${v(`_sks${name}`)} = ${value(block, 'SPEED', B.ORDER_ASSIGNMENT) || '1'}`,
      `${bit(`seek_${name}`)} = 1`, `${bit(`arrived_${name}`)} = 0`, `${bit(`seekmoved_${name}`)} = 0`,
      `${bit(`axis_${name}`)} = ${block.getFieldValue('AXIS') === 'TRUE' ? 1 : 0}`];
    return lines.join('\n') + '\n';
  };
  forBlock['object_seek_arrived'] = function(block) {
    const name = nameOf(block, 'OBJECT');
    return [bit(`arrived_${name}`), B.ORDER_ATOMIC];
  };

  // ---------------------------------------------------------------- Fire
  forBlock['sprite_missile_fire'] = function(block) {
    const name = nameOf(block, 'MISSILE');
    const slot = slotOf(block, name);
    // (Check playfield while moving: it moves a pixel at a time, stopping in the first solid tile; see b7800/solid.js.)
    if (block.getFieldValue('PFCHECK') === 'TRUE') {
      motion().pfcheck.add(name);
      B.useSolid();
    }
    const mode = modeOf(block);
    const count = MODE_COUNT[mode];
    const entry = motion().fire.get(name) || {slot, throttle: 1, mode: fireModeOf(name)};
    entry.throttle = Math.max(entry.throttle, throttleOf(block));
    motion().fire.set(name, entry);
    useVelocity(name, slot);
    const t = temps();
    const fallback = (Number(block.getFieldValue('DEFAULT_ANGLE')) || 0) & (count - 1);
    const lines = [`${at('_sprx', slot)} = ${value(block, 'X', B.ORDER_ASSIGNMENT) || '0'}`,
      `${at('_spry', slot)} = ${value(block, 'Y', B.ORDER_ASSIGNMENT) || '0'}`,
      `${t.A} = ${value(block, 'ANGLE', B.ORDER_ASSIGNMENT) || '0'}`];
    // (Out of the range of 8 or 16 directions, a centered joystick say: the default.)
    if (count < 256) lines.push(`if ${t.A} >= ${count} then ${t.A} = ${fallback}`);
    lines.push(`${v(`_fang${name}`)} = ${t.A}`, `${v(`_fspd${name}`)} = ${value(block, 'SPEED', B.ORDER_ASSIGNMENT) || '1'}`,
        ...fireVelocityLines(name, slot, mode, v(`_fspd${name}`)), `${bit(`fired_${name}`)} = 1`, `${bit(`off_${name}`)} = 0`);
    return lines.join('\n') + '\n';
  };
  // (Its velocity 0: an object with Inertia stops too, as it does on the 2600 when its velocity is the Fire's.)
  const stopLines = (slot) => ['asm', `ldx #${slot}`, 'lda #0', `sta ${v('_vxl')},x`, `sta ${v('_vxh')},x`, `sta ${v('_vyl')},x`,
    `sta ${v('_vyh')},x`, 'end'];
  forBlock['object_fire_stop'] = function(block) {
    const name = nameOf(block, 'OBJECT');
    if (!motion().fire.has(name) && !B.workspace.getAllBlocks(false).some((other) => other.type === 'sprite_missile_fire' &&
      other.isEnabled() && nameOfValue(other.getFieldValue('MISSILE')) === name)) return '';
    const slot = slotOf(block, name);
    useVelocity(name, slot);
    const skip = B.newLabel('firestop');
    return [`if !${bit(`fired_${name}`)} then goto ${skip}`, `${bit(`fired_${name}`)} = 0`, ...stopLines(slot), `@${skip}`].join('\n') + '\n';
  };
  forBlock['object_fire_offscreen'] = function(block) {
    return [bit(`off_${nameOf(block, 'OBJECT')}`), B.ORDER_ATOMIC];
  };
  forBlock['sprite_fire_angle_get'] = function(block) {
    return [v(`_fang${nameOf(block, 'MISSILE')}`), B.ORDER_ATOMIC];
  };
  forBlock['sprite_fire_speed_set'] = function(block) {
    const name = nameOf(block, 'MISSILE');
    const slot = slotOf(block, name);
    useVelocity(name, slot);
    const skip = B.newLabel('firespeed');
    return [`if !${bit(`fired_${name}`)} then goto ${skip}`, `${v(`_fspd${name}`)} = ${value(block, 'SPEED', B.ORDER_ASSIGNMENT) || '1'}`,
      `${temps().A} = ${v(`_fang${name}`)}`, ...fireVelocityLines(name, slot, fireModeOf(name), v(`_fspd${name}`)), `@${skip}`].join('\n') + '\n';
  };

  // ---------------------------------------------------------------- Inertia
  forBlock['sprite_inertia_accelerate'] = function(block) {
    const name = nameOf(block, 'OBJECT');
    if (block.getFieldValue('ACTION') === 'stop') return `${bit(`accel_${name}`)} = 0\n`;
    const slot = slotOf(block, name);
    useVelocity(name, slot);
    const mode = {TRUE: '16', ANY: 'any'}[block.getFieldValue('DIRECTIONS16')] || '8';
    if (!motion().accel.has(name)) motion().accel.set(name, {slot, mode, fine: block.getFieldValue('FINE') === 'TRUE' || mode === 'any'});
    return [`${v(`_iadir${name}`)} = ${value(block, 'DIRECTION', B.ORDER_ASSIGNMENT) || '0'}`,
      `${v(`_iart${name}`)} = ${value(block, 'RATE', B.ORDER_ASSIGNMENT) || '1'}`,
      `${v(`_iamx${name}`)} = ${value(block, 'MAXSPEED', B.ORDER_ASSIGNMENT) || '127'}`, `${bit(`accel_${name}`)} = 1`].join('\n') + '\n';
  };
  forBlock['sprite_inertia_decelerate'] = function(block) {
    const name = nameOf(block, 'OBJECT');
    if (block.getFieldValue('ACTION') === 'stop') return `${bit(`decel_${name}`)} = 0\n`;
    const slot = slotOf(block, name);
    useVelocity(name, slot);
    if (!motion().decel.has(name)) motion().decel.set(name, {slot, fine: block.getFieldValue('FINE') === 'TRUE'});
    return [`${v(`_dcrt${name}`)} = ${value(block, 'RATE', B.ORDER_ASSIGNMENT) || '1'}`, `${bit(`decel_${name}`)} = 1`].join('\n') + '\n';
  };

  // ---------------------------------------------------------------- Gravity
  // Each Gravity block sets the numbers; the gravity starts when it was off (a block that runs every frame starts it once).
  const gravityStopLines = (name, slot) => [`${bit(`grav_${name}`)} = 0`, 'asm', `ldx #${slot}`, 'lda #0', `sta ${v('_gxl')},x`,
    `sta ${v('_gxh')},x`, `sta ${v('_gyl')},x`, `sta ${v('_gyh')},x`, 'end'];
  forBlock['object_gravity'] = function(block) {
    const name = nameOf(block, 'OBJECT');
    const slot = slotOf(block, name);
    motion().gravity.set(name, slot);
    // (Stop at playfield: see the work of the frame.)
    if (block.getFieldValue('LAND') === 'TRUE' && block.getFieldValue('ACTION') !== 'stop') {
      motion().land.set(name, slot);
      B.useSolid();
    }
    if (block.getFieldValue('ACTION') === 'stop') return gravityStopLines(name, slot).join('\n') + '\n';
    return [`${v(`_gpl${name}`)} = ((${value(block, 'PULL', B.ORDER_ASSIGNMENT) || '3'}) - 1 & 15) + 1`,
      `${v(`_gmx${name}`)} = ${value(block, 'MAXFALL', B.ORDER_ASSIGNMENT) || '4'}`,
      `${v(`_gkp${name}`)} = ${Number(block.getFieldValue('BOUNCE')) || 0}`,
      `${v(`_gang${name}`)} = ${value(block, 'ANGLE', B.ORDER_ASSIGNMENT) || '128'}`, `${bit(`grav_${name}`)} = 1`].join('\n') + '\n';
  };
  forBlock['object_gravity_control'] = function(block) {
    const name = nameOf(block, 'OBJECT');
    if (!B.workspace.getAllBlocks(false).some((other) => other.type === 'object_gravity' && other.isEnabled() &&
      other.getFieldValue('OBJECT') === name)) return '';
    const slot = slotOf(block, name);
    motion().gravity.set(name, slot);
    if (block.getFieldValue('ACTION') === 'stop') return gravityStopLines(name, slot).join('\n') + '\n';
    const skip = B.newLabel('gravstart');
    return [`if ${bit(`grav_${name}`)} then goto ${skip}`, ...gravityStopLines(name, slot), `${bit(`grav_${name}`)} = 1`, `@${skip}`]
        .join('\n') + '\n';
  };

  // ---------------------------------------------------------------- Bounce
  // The angle of a fired object turned as the velocity was: mirrored left to right (x) or top to bottom (y), in its mode.
  const mirrorLines = (name, axis) => {
    if (!motion().fire.has(name) && !fireModeUsed(name)) return [];
    const count = MODE_COUNT[fireModeOf(name)];
    const angle = v(`_fang${name}`);
    return [`${angle} = ${axis === 'x' ? 0 : count / 2} - ${angle}`, ...(count < 256 ? [`${angle} = ${angle} & ${count - 1}`] : [])];
  };
  const fireModeUsed = (name) => B.workspace.getAllBlocks(false).some((block) => block.type === 'sprite_missile_fire' && block.isEnabled() &&
    nameOfValue(block.getFieldValue('MISSILE')) === name);
  // Turns an axis of the velocities round (the gravity's keeps what the Gravity block says): `how` is 'flip', 'plus' (made to point
  // to the right or down, when it does not) or 'minus'. The lines leave 1 in _sprtm when it turned.
  const turnLines = (name, slot, axis, how) => {
    const t = temps();
    const lines = [`${t.B} = 0`, 'asm', `ldx #${slot}`];
    if (motion().velocity.has(name)) lines.push(`jsr mv${how}v${axis}`);
    if (motion().gravity.has(name)) lines.push(`lda ${v(`_gkp${name}`)}`, `sta ${t.K}`, `jsr mv${how}g${axis}`);
    motion().turns.add(how);
    lines.push('end');
    const done = B.newLabel('turned');
    const mirror = mirrorLines(name, axis);
    if (mirror.length) lines.push(`if !${t.B} then goto ${done}`, ...mirror, `@${done}`);
    return lines;
  };
  // The angle of a fired object, turned by a random number of steps (up to `steps` either way) and kept in a half of the circle, then
  // its velocity from it.
  const spreadLines = (block, name, slot) => {
    if (!fireModeUsed(name)) return [];
    const t = temps();
    const mode = fireModeOf(name);
    const count = MODE_COUNT[mode];
    const angle = v(`_fang${name}`);
    const lines = [];
    if (block.getFieldValue('SPREAD') === 'TRUE') {
      const steps = Math.max(1, Math.min(4, Math.round(Number(B.literalOf(value(block, 'SPREAD_STEPS') || '1')) || 1)));
      const size = count === 256 ? 16 : 1;
      const again = B.newLabel('spread');
      // (0 to 2 steps + 1 from a random number, less the steps: -steps to steps.)
      lines.push(`${t.A} = rand & 15`, `@${again}`, `if ${t.A} >= ${2 * steps + 1} then ${t.A} = ${t.A} - ${2 * steps + 1} : goto ${again}`,
          `${angle} = ${angle} + ${t.A} * ${size} - ${steps * size}`, ...(count < 256 ? [`${angle} = ${angle} & ${count - 1}`] : []));
      const half = block.getFieldValue('HEMISPHERE');
      const quarter = count / 4;
      const mirrorY = [`${angle} = ${count / 2} - ${angle}`, ...(count < 256 ? [`${angle} = ${angle} & ${count - 1}`] : [])];
      const mirrorX = [`${angle} = 0 - ${angle}`, ...(count < 256 ? [`${angle} = ${angle} & ${count - 1}`] : [])];
      const keep = B.newLabel('half');
      if (half === 'TOP') {
        lines.push(`if ${angle} <= ${quarter} then goto ${keep}`, `if ${angle} >= ${3 * quarter} then goto ${keep}`, ...mirrorY, `@${keep}`);
      } else if (half === 'BOTTOM') {
        const flip = B.newLabel('half');
        lines.push(`if ${angle} < ${quarter} then goto ${flip}`, `if ${angle} <= ${3 * quarter} then goto ${keep}`, `@${flip}`, ...mirrorY,
            `@${keep}`);
      } else if (half === 'LEFT') {
        lines.push(`if ${angle} = 0 then goto ${keep}`, `if ${angle} >= ${count / 2} then goto ${keep}`, ...mirrorX, `@${keep}`);
      } else if (half === 'RIGHT') {
        lines.push(`if ${angle} <= ${count / 2} then goto ${keep}`, ...mirrorX, `@${keep}`);
      }
    }
    if (!lines.length && block.getFieldValue('MANUAL') !== 'TRUE') return [];
    return [...lines, `${t.A} = ${angle}`, ...fireVelocityLines(name, slot, mode, v(`_fspd${name}`))];
  };
  forBlock['object_bounce'] = function(block) {
    const name = nameOf(block, 'OBJECT');
    const slot = slotOf(block, name);
    const t = temps();
    if (!motion().velocity.has(name) && !motion().gravity.has(name) && !fireModeUsed(name) &&
      !B.workspace.getAllBlocks(false).some((other) => /^(sprite_inertia_|object_gravity$)/.test(other.type) && other.isEnabled() &&
        other.getFieldValue('OBJECT') === name)) return '';
    if (B.workspace.getAllBlocks(false).some((other) => /^sprite_inertia_/.test(other.type) && other.getFieldValue('OBJECT') === name) ||
      fireModeUsed(name)) useVelocity(name, slot);
    if (B.workspace.getAllBlocks(false).some((other) => other.type === 'object_gravity' && other.getFieldValue('OBJECT') === name)) {
      motion().gravity.set(name, slot);
    }
    const fired = fireModeUsed(name);
    const end = B.newLabel('bounced');
    const lines = [];
    if (block.getFieldValue('EDGES') === 'TRUE') {
      // Off an edge (past 0 is 208 and up), it is put on the edge and its velocity turned to point back in.
      motion().edges.add(name);
      B.boxTablesUsed = true;
      // (_mvsl: whether it turned, free here.)
      const turned = t.SL;
      const [right, bottom, ydo, ydone] = ['edge', 'edge', 'edge', 'edge'].map((kind) => B.newLabel(kind));
      lines.push(`${turned} = 0`,
          `${t.C} = ${at('_spra', slot)}`, `${t.C} = _animstart[${t.C}]`, `${t.C} = ${t.C} + ${at('_sprf', slot)}`,
          `${t.U} = _framewid[${t.C}]`, `${t.U} = 160 - ${t.U}`, `${t.MS} = _framehgt[${t.C}]`, `${t.MS} = ${B.options.screenHeight} - ${t.MS}`,
          `${t.A} = ${at('_sprx', slot)}`,
          `if ${t.A} < 208 then goto ${right}`, `${at('_sprx', slot)} = 0`, ...turnLines(name, slot, 'x', 'plus'),
          `${turned} = ${turned} | ${t.B}`, `goto ${ydo}`,
          `@${right}`, `if ${t.A} <= ${t.U} then goto ${ydo}`, `${at('_sprx', slot)} = ${t.U}`, ...turnLines(name, slot, 'x', 'minus'),
          `${turned} = ${turned} | ${t.B}`,
          `@${ydo}`, `${t.A} = ${at('_spry', slot)}`,
          `if ${t.A} < 208 then goto ${bottom}`, `${at('_spry', slot)} = 0`, ...turnLines(name, slot, 'y', 'plus'),
          `${turned} = ${turned} | ${t.B}`, `goto ${ydone}`,
          `@${bottom}`, `if ${t.A} <= ${t.MS} then goto ${ydone}`, `${at('_spry', slot)} = ${t.MS}`, ...turnLines(name, slot, 'y', 'minus'),
          `${turned} = ${turned} | ${t.B}`,
          `@${ydone}`);
      if (fired && block.getFieldValue('SPREAD') === 'TRUE') {
        lines.push(`if !${turned} then goto ${end}`, `if !${bit(`fired_${name}`)} then goto ${end}`, ...spreadLines(block, name, slot));
      }
    } else {
      // Stuck in what it hit: the first frame it bounces as off a wall at its side (x turned), the next frame as off a floor or a
      // ceiling (x turned back, y turned), the one after as off a corner (both turned); a frame without a bounce starts again.
      const last = v(`_bnf${name}`);
      const stuck = v(`_bnc${name}`);
      const [second, third, turnedDone] = ['bounce', 'bounce', 'bounce'].map((kind) => B.newLabel(kind));
      lines.push(`${t.A} = ${last} + 1`, `if ${t.A} <> ${v('_frame')} then ${stuck} = 0`, `${last} = ${v('_frame')}`,
          `if ${stuck} >= 3 then goto ${turnedDone}`, `${stuck} = ${stuck} + 1`,
          `if ${stuck} = 2 then goto ${second}`, `if ${stuck} = 3 then goto ${third}`,
          ...turnLines(name, slot, 'x', 'flip'), `goto ${turnedDone}`,
          `@${second}`, ...turnLines(name, slot, 'x', 'flip'), ...turnLines(name, slot, 'y', 'flip'), `goto ${turnedDone}`,
          `@${third}`, ...turnLines(name, slot, 'x', 'flip'),
          `@${turnedDone}`);
      if (fired) {
        const spread = spreadLines(block, name, slot);
        if (spread.length) {
          const manual = block.getFieldValue('MANUAL') === 'TRUE' ?
            [`${v(`_fang${name}`)} = ${value(block, 'ANGLE', B.ORDER_ASSIGNMENT) || '0'}`,
              ...(MODE_COUNT[fireModeOf(name)] < 256 ? [`${v(`_fang${name}`)} = ${v(`_fang${name}`)} & ${MODE_COUNT[fireModeOf(name)] - 1}`] : [])] : [];
          lines.push(`if !${bit(`fired_${name}`)} then goto ${end}`, ...manual, ...spread);
        }
      }
    }
    lines.push(`@${end}`);
    return lines.join('\n') + '\n';
  };

  // ---------------------------------------------------------------- The program's part
  // {common, subroutines, tables}, or null when no behavior block is used; `count` is the number of sprites in the table.
  B.motionProgram = function(count) {
    const m = this.motion;
    const used = m.velocity.size || m.gravity.size || m.seek.size || m.lock.size;
    if (!used) return null;
    const t = temps();
    const arrays = [...(m.velocity.size ? ['_vxl', '_vxh', '_vyl', '_vyh', '_fx', '_fy'] : []),
      ...(m.gravity.size ? ['_gxl', '_gxh', '_gyl', '_gyh', ...(m.velocity.size ? [] : ['_fx', '_fy'])] : [])];
    arrays.forEach((name) => {
      v(name);
      this.devVars.get(v(name)).bytes = count;
    });
    const common = [];
    const asmLines = [];
    const frameMasked = (interval, skip) => (interval > 1 ? [`${t.A} = ${v('_frame')} & ${interval - 1}`, `if ${t.A} then goto ${skip}`] : []);
    // Inertia: the velocity toward the direction times the max speed, by the rate (a step of 1, or 256ths with Fine) an axis.
    m.accel.forEach(({slot, mode, fine}, name) => {
      const skip = this.newLabel('accel');
      const index = mode === 'any' ? v(`_iadir${name}`) : `${v(`_iadir${name}`)} & ${MODE_COUNT[mode] - 1}`;
      common.push(`if !${bit(`accel_${name}`)} then goto ${skip}`, `${t.MX} = ${v(`_iamx${name}`)}`, `if ${t.MX} > 63 then ${t.MX} = 63`,
          `${t.RT} = ${v(`_iart${name}`)}`, `${t.K} = ${fine ? 8 : 0}`, `${t.A} = ${index}`, `${t.C} = ${table('x', mode)}[${t.A}]`,
          `${t.A} = ${table('y', mode)}[${t.A}]`, 'asm', `ldx #${slot}`, `lda ${t.C}`, 'jsr mvaxisvx', `lda ${t.A}`, 'jsr mvaxisvy', 'end',
          `@${skip}`);
      m.axes.add('v');
    });
    // Decelerate: toward 0 by the rate; off once it is 0.
    m.decel.forEach(({slot, fine}, name) => {
      const skip = this.newLabel('decel');
      common.push(`if !${bit(`decel_${name}`)} then goto ${skip}`, `${t.RT} = ${v(`_dcrt${name}`)}`, `${t.K} = ${fine ? 8 : 0}`,
          'asm', `ldx #${slot}`, 'jsr mvdecel', 'end', `if !${t.A} then ${bit(`decel_${name}`)} = 0`, `@${skip}`);
      m.decelUsed = true;
      m.axes.add('v');
    });
    // Gravity: its velocity toward its direction times the max fall speed, by the pull in eighths of a pixel.
    m.gravity.forEach((slot, name) => {
      const skip = this.newLabel('grav');
      common.push(`if !${bit(`grav_${name}`)} then goto ${skip}`, `${t.MX} = ${v(`_gmx${name}`)}`, `if ${t.MX} > 63 then ${t.MX} = 63`,
          `${t.RT} = ${v(`_gpl${name}`)}`, `${t.K} = 3`, `${t.A} = ${v(`_gang${name}`)}`, `${t.C} = ${table('x', 'any')}[${t.A}]`,
          `${t.A} = ${table('y', 'any')}[${t.A}]`, 'asm', `ldx #${slot}`, `lda ${t.C}`, 'jsr mvaxisgx', `lda ${t.A}`, 'jsr mvaxisgy', 'end',
          `@${skip}`);
      m.axes.add('g');
    });
    // The sprites move by their velocities (a throttled Fire every so many frames).
    const movers = new Map([...m.velocity, ...m.gravity]);
    movers.forEach((slot, name) => {
      const skip = this.newLabel('move');
      const fire = m.fire.get(name);
      const add = (fraction, position, lo, hi) => [`lda ${v(fraction)},x`, 'clc', `adc ${v(lo)},x`, `sta ${v(fraction)},x`,
        `lda ${v(position)},x`, `adc ${v(hi)},x`, `sta ${v(position)},x`];
      // (Check playfield while moving: from where it was, a pixel at a time, see _bgstep in b7800/solid.js.)
      const stepped = m.pfcheck.has(name);
      common.push(...frameMasked(fire ? fire.throttle : 1, skip), 'asm', `ldx #${slot}`,
          ...(stepped ? [`lda ${v('_sprx')},x`, `sta ${v('_sbox')}`, `lda ${v('_spry')},x`, `sta ${v('_sboy')}`] : []),
          ...(m.velocity.has(name) ? [...add('_fx', '_sprx', '_vxl', '_vxh'), ...add('_fy', '_spry', '_vyl', '_vyh')] : []),
          ...(m.gravity.has(name) ? [...add('_fx', '_sprx', '_gxl', '_gxh'), ...add('_fy', '_spry', '_gyl', '_gyh')] : []),
          ...(stepped ? ['jsr _bgstep'] : []),
          'end', `@${skip}`);
    });
    // Gravity's "stop at playfield": an object pulled down (its gravity's y velocity not going up) with a solid tile in its box is put on
    // top of the first solid row in it (at most 16 pixels up), and its gravity stops.
    m.land.forEach((slot, name) => {
      const [go, done, top, high, keep] = ['land', 'land', 'land', 'land', 'land'].map((kind) => this.newLabel(kind));
      const [, byte, index] = /^(.*)\{(\d)\}$/.exec(bit(`grav_${name}`));
      const mask = 1 << Number(index);
      // (All assembly: its labels are not the program's. The new y in temp1: the row's top less the height, or 16 up when that is less.)
      common.push('asm', `lda ${byte}`, `and #${mask}`, `beq ${done}`, `ldx #${slot}`, `lda ${v('_gyh')},x`, `bmi ${done}`, 'jsr _sprbox',
          'jsr _bgsolid', `bne ${go}`, `jmp ${done}`,
          `@${go}`, `lda ${v('_sbrow')}`, ...Array(Math.log2(this.options.zoneHeight)).fill('asl'), 'sec', `sbc ${v('_sbh')}`, `bcs ${top}`,
          'lda #0', `@${top}`, 'sta temp1', `ldx #${slot}`, `lda ${v('_spry')},x`, 'sec', 'sbc #16', `bcs ${high}`, 'lda #0', `@${high}`,
          'cmp temp1', `bcc ${keep}`, 'sta temp1', `@${keep}`, 'lda temp1', `sta ${v('_spry')},x`,
          // (Its gravity stops, as the Stop block does.)
          `lda ${byte}`, `and #${255 ^ mask}`, `sta ${byte}`, 'lda #0', `sta ${v('_gxl')},x`, `sta ${v('_gxh')},x`, `sta ${v('_gyl')},x`,
          `sta ${v('_gyh')},x`, `@${done}`, 'end');
    });
    // A fired object off the screen (past 0 is 160 and up) stops, put at the top left corner, unless a Bounce keeps it in.
    m.fire.forEach(({slot}, name) => {
      if (m.edges.has(name)) return;
      const [skip, off] = [this.newLabel('fired'), this.newLabel('fired')];
      common.push(`if !${bit(`fired_${name}`)} then goto ${skip}`, `${t.A} = ${at('_sprx', slot)}`, `if ${t.A} >= 160 then goto ${off}`,
          `${t.A} = ${at('_spry', slot)}`, `if ${t.A} < ${this.options.screenHeight} then goto ${skip}`, `@${off}`,
          `${bit(`fired_${name}`)} = 0`, `${bit(`off_${name}`)} = 1`, ...stopLines(slot), `${at('_sprx', slot)} = 0`, `${at('_spry', slot)} = 0`,
          `@${skip}`);
    });
    // Move to: up to the speed an axis toward the target (x first, then y, with "one axis at a time"); arrived once there, when it moved
    // since its target was set (a bit kept for it).
    m.seek.forEach(({slot, throttle}, name) => {
      const [skip, xdone, xless, xset, ydone, yless, yset] = Array.from({length: 7}, () => this.newLabel('seek'));
      const [tx, ty, speed] = ['_skx', '_sky', '_sks'].map((prefix) => v(`${prefix}${name}`));
      const axis = (position, target, done, less, set) => [`${t.A} = ${at(position, slot)}`, `if ${t.A} = ${target} then goto ${done}`,
        `${bit(`seekmoved_${name}`)} = 1`, `if ${t.A} > ${target} then goto ${less}`, `${t.B} = ${target} - ${t.A}`, `if ${t.B} > ${speed} then ${t.B} = ${speed}`,
        `${t.A} = ${t.A} + ${t.B}`, `goto ${set}`, `@${less}`, `${t.B} = ${t.A} - ${target}`, `if ${t.B} > ${speed} then ${t.B} = ${speed}`,
        `${t.A} = ${t.A} - ${t.B}`, `@${set}`, `${at(position, slot)} = ${t.A}`];
      common.push(`if !${bit(`seek_${name}`)} then goto ${skip}`, ...frameMasked(throttle, skip),
          ...axis('_sprx', tx, xdone, xless, xset), `if ${bit(`axis_${name}`)} then goto ${skip}`, `@${xdone}`,
          ...axis('_spry', ty, ydone, yless, yset), `@${ydone}`,
          `${t.A} = ${at('_sprx', slot)}`, `if ${t.A} <> ${tx} then goto ${skip}`, `${t.A} = ${at('_spry', slot)}`,
          `if ${t.A} <> ${ty} then goto ${skip}`, `${bit(`seek_${name}`)} = 0`, `if ${bit(`seekmoved_${name}`)} then ${bit(`arrived_${name}`)} = 1`, `@${skip}`);
    });
    // Lock: at the sprite it is locked to, the offsets away (last, once everything else has moved).
    m.lock.forEach((slot, name) => {
      const skip = this.newLabel('lock');
      const parent = v(`_lkp${name}`);
      common.push(`if !${parent} then goto ${skip}`, `${t.A} = ${parent} - 1`,
          `${t.B} = ${at('_sprx', t.A)}`, `${at('_sprx', slot)} = ${t.B} + ${v(`_lkx${name}`)}`,
          `${t.B} = ${at('_spry', t.A)}`, `${at('_spry', slot)} = ${t.B} + ${v(`_lky${name}`)}`, `@${skip}`);
    });

    // The routines (assembly; X is the sprite).
    // mvmul: A (signed) times _mvms times 4, in _mvrl and _mvrh.
    asmLines.push('@mvmul', `sta ${t.Q}`, 'bpl mvmul1', 'eor #$FF', 'clc', 'adc #1', '@mvmul1', `sta ${t.P}`, 'lda #0', 'ldy #8',
        `lsr ${t.P}`, '@mvmul2', 'bcc mvmul3', 'clc', `adc ${t.MS}`, '@mvmul3', 'ror', `ror ${t.P}`, 'dey', 'bne mvmul2',
        `sta ${t.RH}`, `lda ${t.P}`, 'asl', `rol ${t.RH}`, 'asl', `rol ${t.RH}`, `sta ${t.RL}`, `lda ${t.Q}`, 'bpl mvmul4',
        'lda #0', 'sec', `sbc ${t.RL}`, `sta ${t.RL}`, 'lda #0', `sbc ${t.RH}`, `sta ${t.RH}`, '@mvmul4', 'rts');
    if (m.fireVelocity) {
      // mvfirevel: the velocity of the steps _mvu (x) and _mvp (y) times the speed _mvms, from the start of a pixel.
      asmLines.push('@mvfirevel', `lda ${t.P}`, `sta ${t.DL}`, `lda ${t.U}`, 'jsr mvmul', `lda ${t.RL}`, `sta ${v('_vxl')},x`,
          `lda ${t.RH}`, `sta ${v('_vxh')},x`, `lda ${t.DL}`, 'jsr mvmul', `lda ${t.RL}`, `sta ${v('_vyl')},x`, `lda ${t.RH}`,
          `sta ${v('_vyh')},x`, 'lda #0', `sta ${v('_fx')},x`, `sta ${v('_fy')},x`, 'rts');
    }
    const toward = (axis) => {
      const [lo, hi] = [v(`_${axis}l`), v(`_${axis}h`)];
      const n = `mvto${axis}`;
      // The velocity toward _mvtl/_mvth by up to _mvsl/_mvsh.
      return [`@${n}`, 'sec', `lda ${t.TL}`, `sbc ${lo},x`, `sta ${t.DL}`, `lda ${t.TH}`, `sbc ${hi},x`, `sta ${t.DH}`, `bmi ${n}n`,
        `ora ${t.DL}`, `beq ${n}d`, `lda ${t.SL}`, `cmp ${t.DL}`, `lda ${t.SH}`, `sbc ${t.DH}`, `bcs ${n}t`, 'clc', `lda ${lo},x`,
        `adc ${t.SL}`, `sta ${lo},x`, `lda ${hi},x`, `adc ${t.SH}`, `sta ${hi},x`, 'rts',
        `@${n}n`, 'lda #0', 'sec', `sbc ${t.DL}`, `sta ${t.DL}`, 'lda #0', `sbc ${t.DH}`, `sta ${t.DH}`, `lda ${t.SL}`, `cmp ${t.DL}`,
        `lda ${t.SH}`, `sbc ${t.DH}`, `bcs ${n}t`, 'sec', `lda ${lo},x`, `sbc ${t.SL}`, `sta ${lo},x`, `lda ${hi},x`, `sbc ${t.SH}`,
        `sta ${hi},x`, 'rts',
        `@${n}t`, `lda ${t.TL}`, `sta ${lo},x`, `lda ${t.TH}`, `sta ${hi},x`, `@${n}d`, 'rts'];
    };
    // The step of a rate (_mvrt) along a unit (A): |A| times the rate times 4, shifted right _mvk times.
    const stepOf = (n) => ['bpl ' + n + 'p', 'eor #$FF', 'clc', 'adc #1', `@${n}p`, 'jsr mvmul', `ldy ${t.K}`, `beq ${n}s`, `@${n}l`,
      `lsr ${t.RH}`, `ror ${t.RL}`, 'dey', `bne ${n}l`, `@${n}s`, `lda ${t.RL}`, `sta ${t.SL}`, `lda ${t.RH}`, `sta ${t.SH}`];
    const axisRoutine = (axis) => {
      const n = `mvaxis${axis}`;
      // A step of the unit A (0: the axis is left as it is): the target the unit times the max, the step the unit times the rate.
      return [`@${n}`, 'cmp #0', `bne ${n}1`, 'rts', `@${n}1`, `sta ${t.U}`, `lda ${t.MX}`, `sta ${t.MS}`, `lda ${t.U}`, 'jsr mvmul',
        `lda ${t.RL}`, `sta ${t.TL}`, `lda ${t.RH}`, `sta ${t.TH}`, `lda ${t.RT}`, `sta ${t.MS}`, `lda ${t.U}`, ...stepOf(n), `jmp mvto${axis}`];
    };
    const axesUsed = new Set([...(m.velocity.size ? ['vx', 'vy'] : []), ...(m.gravity.size ? ['gx', 'gy'] : [])]);
    axesUsed.forEach((axis) => asmLines.push(...toward(axis)));
    m.axes.forEach((kind) => ['x', 'y'].forEach((axis) => asmLines.push(...axisRoutine(`${kind}${axis}`))));
    if (m.decelUsed) {
      // mvdecel: both axes toward 0 by the rate; A (and _sprfr) 0 once both are 0.
      asmLines.push('@mvdecel', 'lda #0', `sta ${t.TL}`, `sta ${t.TH}`, `lda ${t.RT}`, `sta ${t.MS}`, 'lda #64', ...stepOf('mvdec'),
          'jsr mvtovx', 'jsr mvtovy', `lda ${v('_vxl')},x`, `ora ${v('_vxh')},x`, `ora ${v('_vyl')},x`, `ora ${v('_vyh')},x`,
          `sta ${t.A}`, 'rts');
    }
    // The turns of Bounce: flip (the other way), plus (to the right or down when it points the other way) and minus; a gravity velocity
    // keeps _mvk quarters of itself. _sprtm is 1 when it turned.
    m.turns.forEach((how) => ['v', 'g'].filter((kind) => (kind === 'v' ? m.velocity.size : m.gravity.size)).forEach((kind) => {
      ['x', 'y'].forEach((axis) => {
        const [lo, hi] = [v(`_${kind}${axis}l`), v(`_${kind}${axis}h`)];
        const n = `mv${how}${kind}${axis}`;
        const test = how === 'flip' ? [] : [`lda ${hi},x`, how === 'plus' ? `bpl ${n}d` : `bmi ${n}d`, `ora ${lo},x`, `beq ${n}d`];
        asmLines.push(`@${n}`, ...test, 'lda #0', 'sec', `sbc ${lo},x`, `sta ${lo},x`, 'lda #0', `sbc ${hi},x`, `sta ${hi},x`,
            'lda #1', `sta ${t.B}`, ...(kind === 'g' ? ['jsr mvkeep' + axis] : []), `@${n}d`, 'rts');
      });
    }));
    if (m.turns.size && m.gravity.size) {
      ['x', 'y'].forEach((axis) => {
        const [lo, hi] = [v(`_g${axis}l`), v(`_g${axis}h`)];
        const n = `mvkeep${axis}`;
        // (4 keeps all, 0 none; else the halves and quarters it is made of, kept in _mvrl/_mvrh then put back.)
        asmLines.push(`@${n}`, `lda ${t.K}`, 'cmp #4', `bcc ${n}1`, 'rts', `@${n}1`, 'lda #0', `sta ${t.RL}`, `sta ${t.RH}`,
            `lda ${hi},x`, 'cmp #$80', 'ror', `sta ${t.TH}`, `lda ${lo},x`, 'ror', `sta ${t.TL}`,
            `lda ${t.K}`, 'and #2', `beq ${n}2`, `lda ${t.TL}`, `sta ${t.RL}`, `lda ${t.TH}`, `sta ${t.RH}`, `@${n}2`,
            `lda ${t.TH}`, 'cmp #$80', 'ror', `sta ${t.TH}`, `ror ${t.TL}`, `lda ${t.K}`, 'and #1', `beq ${n}3`, 'clc', `lda ${t.RL}`,
            `adc ${t.TL}`, `sta ${t.RL}`, `lda ${t.RH}`, `adc ${t.TH}`, `sta ${t.RH}`, `@${n}3`, `lda ${t.RL}`, `sta ${lo},x`, `lda ${t.RH}`,
            `sta ${hi},x`, 'rts');
      });
    }
    const subroutines = asmLines.length ? ['rem The routines of the behaviors.', 'asm', ...asmLines, 'end'] : [];
    const tables = [...m.modes].sort().flatMap((mode) => {
      const steps = directionsOf(mode);
      return [[`_dirx${mode}`, steps.map(([x]) => x & 255)], [`_diry${mode}`, steps.map(([, y]) => y & 255)]];
    });
    return {common, subroutines, tables};
  };
};
