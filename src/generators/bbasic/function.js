'use strict';

import {MAX_FUNCTION_ARGS, functionCallDiscardVarName, functionCallArgVarName,
  functionParamVarName, functionCallResultVarName, functionCallsOfStatement, statementOfValueBlock} from '../../blocks/function';
import {useConfigurationStorage} from '../../hooks/project';

export default (Blockly) => {
  // functionCallDiscardVarName/functionCallArgVarName/functionParamVarName
  // all route through reserveDevVarRW (generators/bbasic.js's  init()) -
  // Superchip's  r/w pool when available, the ordinary letter/var12-43
  // pool otherwise (see that function's  comment) - so every use of one
  // of these three has to pick .read or .write explicitly instead of a
  // single resolveVar() name. Already reserved by the time any generator
  // here runs (init() always runs first), so this is a plain lookup, not a
  // fresh reservation.
  const resolveRW = (canonicalName) => Blockly.BBasic.superchipRwPairs[canonicalName];

  // On PXE (the compiler there has no functions, Blockly.BBasic.functionCallsAsSubroutines) a Function is a plain subroutine: a call puts the arguments in temp1 to
  // temp6 (where a Function finds them on every kernel), goes to it with gosub, and reads the value it left in functionCallDiscardVarName. The lines that set the
  // arguments and call it: an argument that is a plain number or name goes straight to its scratch byte; the others are worked out first into the bytes of a
  // bare statement call (working one out can use the scratch bytes: a multiply or divide uses temp1 and temp2).
  const asSubroutines = () => !!Blockly.BBasic.functionCallsAsSubroutines;
  // A call made inside a Function that reads its arguments again keeps that Function's argument bytes on the 6502 stack while the one it calls runs (it uses
  // the same bytes): pushed after the arguments are set, taken back after the call. (On DPC+ the Function itself saves them with push and pull, the coprocessor's
  // stack, which PXE does not have.)
  const subroutineCallLines = (name, args, block) => {
    const plain = (code) => /^\s*(\d+|\$[0-9a-fA-F]+|%[01]+|[A-Za-z_]\w*)\s*$/.test(code);
    const worked = args.map((code, i) => (plain(code) ? null : `${resolveRW(functionCallArgVarName(i + 1)).write} = ${code}`)).filter(Boolean);
    const loads = args.map((code, i) => `temp${i + 1} = ${plain(code) ? code.trim() : resolveRW(functionCallArgVarName(i + 1)).read}`);
    let owner = block;
    while (owner && owner.type !== 'function_define') owner = owner.getSurroundParent ? owner.getSurroundParent() : owner.getParent();
    const ownerBody = owner && owner.getInputTargetBlock('DO');
    const saves = ownerBody ? [...new Set(ownerBody.getDescendants(false).filter((b) => b.type === 'function_param_get')
        .map((b) => Number(b.getFieldValue('INDEX'))))].sort((a, b) => a - b) : [];
    const save = saves.length ? [' asm', ...saves.flatMap((i) => [` lda ${resolveRW(functionParamVarName(i)).read}`, ' pha']), '@end'] : [];
    const restore = saves.length ? [' asm', ...saves.slice().reverse().flatMap((i) => [' pla', ` sta ${resolveRW(functionParamVarName(i)).write}`]), '@end'] : [];
    return [...worked, ...loads, ...save, `gosub ${name}`, ...restore];
  };

  // Lazily builds (once per compile, per distinct target function) a tiny bB
  // subroutine that does nothing but forward function_call_statement's
  // pre-stashed arguments (see functionCallArgVarName's  comment in
  // blocks/function.js) into a real call to the function itself, then
  // discards the result the same way an inline call would. Registered into
  // Blockly.BBasic.subroutines - the exact same map subroutine_define itself
  // populates - so it participates in the normal "@name ... return" wrapping
  // (see generateSubroutines in generators/bbasic.js) like any other
  // subroutine.
  //
  // This subroutine itself still calls the function directly, so it's still
  // pinned to bank 1 the same way any function-caller is (see
  // codeReferencesAnyFunction's  comment in generators/bbasic.js) - but
  // it's only ever a single line, not however much unrelated code happened to
  // share a statement stack with the original inline call. THAT surrounding
  // code now reaches it via "gosub" instead (see function_call_statement
  // below), which - unlike a bare function call - does carry a bank tag, so
  // the event/subroutine containing it is free to relocate normally again.
  const registerFunctionCallWrapper = (targetName) => {
    const wrapperName = Blockly.BBasic.nameDB_.getName(
        `_call_${targetName}`, Blockly.PROCEDURE_CATEGORY_NAME);
    if (Blockly.BBasic.subroutines[wrapperName]) return wrapperName;
    // (With functionCallArgsDirect the calls put the arguments in temp1 to temp4 themselves.)
    const args = Array.from({length: Blockly.BBasic.functionCallArgCount},
        (_, i) => (Blockly.BBasic.functionCallArgsDirect ? `temp${i + 1}` : resolveRW(functionCallArgVarName(i + 1)).read));
    Blockly.BBasic.subroutines[wrapperName] =
      `${resolveRW(functionCallDiscardVarName()).write} = ${targetName}(${args.join(', ')})`;
    // Tracked so hooks/rom.js's computeFunctionFamilies can recognize this
    // subroutine as a function-call wrapper (its  body is a plain
    // value-form function call, so it has to join that function's
    // relocation family) rather than an ordinary user-authored subroutine
    // (independently relocatable by itself, via a bank-taggable "gosub").
    Blockly.BBasic.functionCallWrapperNames.add(wrapperName);
    return wrapperName;
  };

  // Doesn't emit inline where it's dropped on the canvas - like
  // subroutine_define, its body is collected here and spliced into its
  // never-fallen-into spot (see generateFunctions in bbasic.js), with a real
  // "function <name>" header wrapped around it there.
  //
  // currentEventName is set to "function_<name>" - a DISTINCT prefix from
  // subroutine_define's "subroutine_<name>" - so getCurrentBank()
  // resolves any bank-crossing code generated INSIDE this function's
  // body (a subroutine_call, a data table read, a nested function call)
  // through getFunctionBank(name) instead, which reflects wherever THIS
  // function's  relocation family (see computeFunctionFamilies in
  // hooks/rom.js) actually ends up - not always bank 1.
  Blockly.BBasic['function_define'] = function(block) {
    const name = Blockly.BBasic.nameDB_.getName(
        block.getFieldValue('NAME'), Blockly.PROCEDURE_CATEGORY_NAME);
    const previousEventName = Blockly.BBasic.currentEventName;
    Blockly.BBasic.currentEventName = `function_${name}`;

    // Snapshots every temp1-temp6 slot this function's  body actually
    // reads (via function_param_get) into a dedicated var BEFORE any of that
    // body runs - see functionParamVarName's  comment in blocks/
    // function.js for the real bug this prevents: temp1-temp6 are shared,
    // unprotected scratch space, so any OTHER function call this body goes
    // on to make (a nested "Call function", a dynamic data table read's
    // dispatch helper, ...) can freely clobber them, silently corrupting an
    // argument this function still needs to read again later. Scanning the
    // DO block's  descendants (rather than unconditionally snapshotting
    // all 6) keeps a function that never re-reads an argument after its
    // first use - the common case - from paying for dev vars it doesn't
    // need.
    const doBlock = block.getInputTargetBlock('DO');
    const usedIndices = doBlock ?
      [...new Set(doBlock.getDescendants(false)
          .filter((b) => b.type === 'function_param_get')
          .map((b) => Number(b.getFieldValue('INDEX'))))].sort((a, b) => a - b) :
      [];
    // The snapshot variables are the same bytes for every function, so a function that calls another one (or itself) and then reads its argument
    // again would find the argument of the one it called. On DPC+ a function that reads arguments puts the old values of the snapshot bytes it is about to
    // overwrite on the stack when it starts, and takes them off again before each return, when some function body anywhere calls a function.
    const config = (useConfigurationStorage() && useConfigurationStorage().value) || {};
    const callsInsideFunctions = config.kernel === 'dpcplus' && !asSubroutines() && usedIndices.length > 0 && !!Blockly.BBasic.functionCallsInsideFunctions;
    Blockly.BBasic.functionParamSaves = Blockly.BBasic.functionParamSaves || {};
    Blockly.BBasic.functionParamSaves[name] = callsInsideFunctions ? usedIndices : [];
    const saveLines = callsInsideFunctions ? usedIndices.map((i) => `push ${resolveRW(functionParamVarName(i)).read}`).join('\n') : '';
    const snapshot = [saveLines, ...usedIndices.map((i) => `${resolveRW(functionParamVarName(i)).write} = temp${i}`)]
        .filter(Boolean).join('\n');

    let code = Blockly.BBasic.statementToCode(block, 'DO').trim();
    Blockly.BBasic.currentEventName = previousEventName;
    // A way out of the function that has no Return block would leave what it put on the stack there: they are taken off at the end of the body too, unless the body
    // ends in a Return, which takes them off itself.
    const lastLine = code.split('\n').filter((line) => line.trim() !== '').pop() || '';
    if (callsInsideFunctions && !/^\s*return\b/.test(lastLine)) {
      code += '\n' + usedIndices.slice().reverse().map((i) => `pull ${resolveRW(functionParamVarName(i)).write}`).join('\n');
    }
    if (asSubroutines()) {
      // (A body that ends without a Return gives 0, as the "return 0" every Function ends with on the other kernels.)
      Blockly.BBasic.subroutines[name] = [snapshot, code, `${resolveRW(functionCallDiscardVarName()).write} = 0`].filter(Boolean).join('\n');
      return '';
    }
    Blockly.BBasic.functions[name] = snapshot ? `${snapshot}\n${code}` : code;
    return '';
  };

  // Reads back this function's  argument from the dedicated snapshot var
  // function_define's  generator above copies it into at function entry -
  // NOT the raw temp1-temp6 slot batari Basic's calling convention actually
  // delivers it in, which any OTHER function call made later in this same
  // function's body is free to clobber (see functionParamVarName's
  // comment in blocks/function.js).
  Blockly.BBasic['function_param_get'] = function(block) {
    const index = block.getFieldValue('INDEX');
    return [resolveRW(functionParamVarName(index)).read, Blockly.BBasic.ORDER_ATOMIC];
  };

  // "return <value>" only accepts a SIMPLE value (a literal, a variable, a
  // single table read) - confirmed by a real build failure ("Syntax Error
  // ''" from a mangled "LDY #(" line): unlike a plain assignment, it
  // compiles to a single immediate-mode load ("LDY #(value)"), which can't
  // hold a genuine multi-operator compound expression (e.g. data_get_bit's
  // division/subtraction formula, or any math_arithmetic chain) the way
  // "var = <expression>" can. Captured into temp6 first (an ordinary
  // statement, always legal for ANY expression) rather than risking that
  // same failure for every possible VALUE input - safe to reuse
  // unconditionally regardless of whether this function itself already uses
  // temp6 as its  6th argument, since "return" ends the function's
  // execution immediately: nothing after this line ever runs, so nothing
  // ever needs temp6's PRE-return-statement value again either way.
  Blockly.BBasic['function_return'] = function(block) {
    const value = Blockly.BBasic.valueToCode(block, 'VALUE', Blockly.BBasic.ORDER_NONE) || '0';
    // The snapshot bytes the function put on the stack when it started go back before it returns (see function_define; the value is in temp6 by then).
    let owner = block.getParent();
    while (owner && owner.type !== 'function_define') owner = owner.getParent();
    const ownerName = owner ? Blockly.BBasic.nameDB_.getName(owner.getFieldValue('NAME'), Blockly.PROCEDURE_CATEGORY_NAME) : null;
    const saved = (ownerName && Blockly.BBasic.functionParamSaves && Blockly.BBasic.functionParamSaves[ownerName]) || [];
    const restore = saved.slice().reverse().map((i) => `pull ${resolveRW(functionParamVarName(i)).write}\n`).join('');
    if (asSubroutines()) return `temp6 = ${value}\n${restore}${resolveRW(functionCallDiscardVarName()).write} = temp6\nreturn\n`;
    return `temp6 = ${value}\n${restore}return temp6\n`;
  };

  // Shared by function_call and function_call_statement below - resolves
  // which function this call block actually targets (with the same
  // dropdown-can-be-stale safety net as subroutine_call's  generator in
  // generators/bbasic/subroutine.js - see its comment for the full
  // explanation) and builds the "name(arg1, arg2, ...)" call expression
  // itself.
  // Always emits all MAX_FUNCTION_ARGS positions, "0" for any slot the user
  // hasn't plugged something into (rather than trimming the call to however
  // many are actually connected) - with the call block's  ARG inputs now
  // starting hidden past whatever's connected (see blocks/function.js's
  // updateFunctionCallArgVisibility), a called function reading further
  // arguments than the caller happened to show/fill in would otherwise read
  // whatever stale value temp1-temp6 last held, not a predictable 0.
  const resolveFunctionCallTarget = (block) => {
    let fieldValue = block.getFieldValue('NAME');
    if (block.workspace) {
      const definedNames = [...new Set(
          block.workspace.getBlocksByType('function_define', false)
              .map((defineBlock) => defineBlock.getFieldValue('NAME'))
              .filter(Boolean),
      )];
      if (definedNames.length && !definedNames.includes(fieldValue)) {
        fieldValue = definedNames[0];
      }
    }
    const name = Blockly.BBasic.nameDB_.getName(
        fieldValue, Blockly.PROCEDURE_CATEGORY_NAME);
    const args = [];
    // As many arguments as a call or a Function uses anywhere (see functionCallArgCount in init); the others are left off.
    const highest = Math.max(0, ...Array.from({length: MAX_FUNCTION_ARGS}, (_, i) => i + 1)
        .filter((i) => block.getInputTargetBlock(`ARG${i}`)), ...(Blockly.BBasic.functionParamIndicesUsed || []));
    const count = block.type === 'function_call_statement' ? Blockly.BBasic.functionCallArgCount : highest;
    for (let i = 1; i <= count; i++) {
      args.push(Blockly.BBasic.valueToCode(block, `ARG${i}`, Blockly.BBasic.ORDER_NONE) || '0');
    }
    return {name, args};
  };

  // Compiles straight to batari Basic's  real function-call syntax -
  // "name(arg1, arg2, ...)" - used directly as a value expression, unlike
  // subroutine_call's "gosub" (a statement). Always inline (never routed
  // through registerFunctionCallWrapper below): a value block can't inject a
  // preceding "gosub" statement (same constraint documented on
  // data_get_element (by ID)'s dynamic path in generators/bbasic/data.js), so
  // there's no way to relocate the surrounding code out from under a call
  // used this way regardless - only function_call_statement's standalone
  // call needs (or can use) the wrapper.
  Blockly.BBasic['function_call'] = function(block) {
    const {name, args} = resolveFunctionCallTarget(block);
    if (asSubroutines()) {
      // The lines go in front of the statement the call is in (see Blockly.BBasic.scrub_). When that statement calls more than one Function, each value is kept in a
      // separate byte (the next call writes over the one they all leave it in).
      const calls = functionCallsOfStatement(statementOfValueBlock(block));
      const slot = calls.length > 1 && calls.indexOf(block) >= 0 ? resolveRW(functionCallResultVarName(calls.indexOf(block) + 1)) : null;
      const value = resolveRW(functionCallDiscardVarName());
      return [[...subroutineCallLines(name, args, block), ...(slot ? [`${slot.write} = ${value.read}`] : []), (slot || value).read].join('\n'), Blockly.BBasic.ORDER_ATOMIC];
    }
    return [`${name}(${args.join(', ')})`, Blockly.BBasic.ORDER_FUNCTION_CALL];
  };

  // Same call as function_call above, but as a standalone statement (see
  // blocks/function.js's  comment on function_call_statement). Routed
  // through a tiny per-function wrapper subroutine (registerFunctionCallWrapper
  // above) rather than calling the function inline here: unlike a bare
  // function call, "gosub" DOES carry a bank tag, so stashing the arguments
  // into dedicated dev vars (functionCallArgVarName - NOT temp1-temp6, which
  // are ALSO argument storage for whichever function this statement might
  // itself be sitting inside, see function_param_get's  comment above) and
  // gosub-ing to the wrapper keeps the event/subroutine THIS statement lives
  // in free to relocate normally, instead of being dragged permanently into
  // bank 1 alongside the function itself (confirmed as a real reported
  // ROM-capacity overflow once enough unrelated code shared a statement stack
  // with a single inline function call).
  Blockly.BBasic['function_call_statement'] = function(block) {
    const {name, args} = resolveFunctionCallTarget(block);
    if (asSubroutines()) return subroutineCallLines(name, args, block).join('\n') + '\n';
    const wrapperName = registerFunctionCallWrapper(name);
    // (Arguments of plain values only, see functionCallArgsDirect in init(): straight into temp1 to temp4, where the Function finds them.)
    const assignments = args
        .map((argCode, i) => `${Blockly.BBasic.functionCallArgsDirect ? `temp${i + 1}` : resolveRW(functionCallArgVarName(i + 1)).write} = ${argCode}`)
        .join('\n');
    const suffix = Blockly.BBasic.bankJumpSuffix(
        Blockly.BBasic.getCurrentBank(), Blockly.BBasic.getSubroutineBank(wrapperName));
    return `${assignments}\ngosub ${wrapperName}${suffix}\n`;
  };
};
