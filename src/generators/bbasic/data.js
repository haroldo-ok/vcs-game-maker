'use strict';

import {findDataTableById, dataTableSymbolName, processDataTablesStorageDefaults} from '../../blocks/data';
import {functionCallDiscardVarName} from '../../blocks/function';
import {useDataTablesStorage, useConfigurationStorage} from '../../hooks/project';
import {isPxe} from '../../utils/pxe';
import {isIdMode} from '../../blocks/name-or-id';

// Auto-generated bB function name (see registerDataDispatchFunction below) -
// resolved through nameDB_/PROCEDURE_CATEGORY_NAME the same way a real
// function_define's  name is (see generators/bbasic/function.js), so it
// can never collide with a user-authored subroutine/function of the same
// name (subroutine_define and function_define already share this one
// namespace on purpose - a real collision between the two caused a genuine
// reported crash before, confirmed unrelated to this dispatch mechanism
// itself - routing through nameDB_ here is what keeps this auto-generated
// name safe from that same class of bug too, not a coincidence).
const DATA_DISPATCH_FUNCTION_CANONICAL_NAME = '_dataElementDispatch';

// Shared, dev-var-pool-routed argument slots for the bank-tagged call
// wrappers below (registerDataDispatchCallWrapper/
// registerDataBitDispatchCallWrapper) - written once immediately before
// each "gosub", read back immediately inside the wrapper, never held across
// another nested Function call, same lifetime functionCallDiscardVarName's
// comment already documents for the RESULT side of this exact pattern
// (reused here rather than a dedicated result var).
// The names must not start with "data": the compiler then fails to read them as function-call arguments.
export const dataDispatchArg1VarName = () => 'tableLookupArg1';
export const dataDispatchArg2VarName = () => 'tableLookupArg2';
export const dataBitDispatchArg3VarName = () => 'tableLookupArg3';

// Lazily builds (once per compile) a bB `function` that dispatches on a
// runtime table-id argument (temp1) and index argument (temp2), returning
// whichever table's [index] element - the one bB construct that can
// both branch internally AND be used as a plain inline value expression
// (see function_call's  ORDER_FUNCTION_CALL in generators/bbasic/
// function.js) - a raw "if/goto" dispatch chain has no such value-expression
// form (a value block can't inject a preceding statement - see
// bitCode's  comment below for the same constraint hit elsewhere). Only
// called when TABLE_ID actually needs it (see resolveTableIdLiteral below) -
// a project using only literal TABLE_ID values never pays for this at all.
//
// This was tried once before and reverted after a real, reproduced
// "auto: failed" emulator crash - root-caused, eventually, to TWO
// pre-existing, unrelated bugs in generateFunctions() itself (bbasic.js):
// every compiled bB function was missing its  required closing "end",
// and had no guaranteed exit (no fallback "return") when a function's
// body didn't reach a function_return block on every path - confirmed
// directly against the reference bB compiler's  source (endfunction()
// validates the "end" keyword; a function has no implicit exit the way a
// subroutine does). BOTH are now fixed at the source (generateFunctions()
// itself), so THIS mechanism - calling an auto-generated function as a
// value expression - is safe again; the earlier revert was never actually
// about this dispatch design being unsound.
//
// Every table in the project gets a branch, not just the ones some literal
// TABLE_ID elsewhere already references - a runtime id can't be narrowed at
// compile time, so any table could be the one actually picked. Each
// referenced table gets trackDataTableBank(table.id, 1) - this function is
// never relocated (bB functions are always bank 1, see this.functions'
// comment in bbasic.js's init(), and the crash-fix in hooks/rom.js's
// pickRelocationCandidate already keeps every CALLER of this function
// pinned to bank 1 too, for the same reason), so bank 1 is the only bank
// that ever needs a copy.
const registerDataDispatchFunction = (Blockly) => {
  const name = Blockly.BBasic.nameDB_.getName(
      DATA_DISPATCH_FUNCTION_CANONICAL_NAME, Blockly.PROCEDURE_CATEGORY_NAME);
  if (Blockly.BBasic.functions[name]) return name;
  const data = processDataTablesStorageDefaults(useDataTablesStorage());
  // Whichever bank this dispatch function's body ends up compiled into -
  // NOT hardcoded to 1, and NOT Blockly.BBasic.getCurrentBank() either (an
  // earlier version of this used getCurrentBank(), on the assumption that
  // WHICHEVER caller triggers this registration - a data_get_element (by ID)/
  // data_get_bit (by ID) block with a dynamic TABLE_ID - is always somewhere
  // inside this function's  eventual relocation family (see
  // computeFunctionFamilies in hooks/rom.js), so the caller's  current
  // bank would always match. That's true for a caller that's ITSELF a real
  // bB function (joins the same family, forced to move together) or a
  // function_call_statement wrapper subroutine - but false for an ordinary
  // user-authored subroutine that just happens to bare-call this function
  // directly: pickRelocationCandidate's  codeReferencesAnyFunction check
  // keeps that subroutine pinned to bank 1 forever, WITHOUT pulling it into
  // this function's  family, so it can easily end up calling from a
  // different bank than wherever this function's family actually lands.
  // Confirmed as a real reported bug this way: a project with a "Function"
  // and a plain "Subroutine" both calling this same dispatch (the subroutine
  // a near-duplicate of the function's  body, copy-pasted from one to the
  // other), the subroutine visited first in some builds - baking THIS
  // function's  table reads to bank 1 (the subroutine's home) while the
  // function itself (and this dispatch, as part of its family) actually
  // landed in bank 2, corrupting every real (function-side) call's  data
  // reads. getFunctionBank(name) - name is this dispatch function's
  // already-resolved symbol, from just above - reads back its  ACTUAL
  // relocation decision directly, unaffected by which caller happened to
  // trigger registration first. Data tables must be read from the exact same
  // bank they're declared in (confirmed directly against the language
  // reference: "If you try to access data in another bank, there will be no
  // errors, but the data you get will certainly be incorrect.").
  const bank = Blockly.BBasic.getFunctionBank(name);
  const lines = [];
  (data.dataTables || []).filter((table) => table.values && table.values.length).forEach((table, i) => {
    countDataTableRead(Blockly, table.id, bank);
    const label = `_datadispatch_${i}`;
    // (A far table: read where it is, through its subroutine when that is another bank: see registerFarDataTable.)
    const far = isFarDataTable(Blockly, table) ? registerFarDataTable(Blockly, table) : null;
    const home = far ? Blockly.BBasic.getSubroutineBank(far) : bank;
    if (far && home !== bank) {
      const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
      const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
      markFarDataTableCalled(Blockly, far);
      lines.push(` if temp1 <> ${table.id} then goto ${label}`, ` ${arg1.write} = temp2`,
          ` gosub ${far}${Blockly.BBasic.bankJumpSuffix(bank, home)}`, ` return ${result.read}`, `@${label}`);
      return;
    }
    if (!far) Blockly.BBasic.trackDataTableBank(table.id, bank);
    const tableName = dataTableSymbolName(table, home);
    lines.push(
        ` if temp1 <> ${table.id} then goto ${label}`,
        ` return ${tableName}[temp2]`,
        // "@" prefix - this whole body goes through normalizeIndents (see
        // generateFunctions in bbasic.js), which indents every line by
        // default; a label needs to land at column 0 to actually be
        // recognized as one (confirmed directly by a real build failure:
        // "Unknown keyword: _datadispatch_0" - the indented version wasn't
        // parsed as a label at all), same "@" convention
        // generateSubroutineBody's "@name" already uses.
        `@${label}`,
    );
  });
  // No trailing "return 0" needed here - generateFunctions() already
  // appends one unconditionally after every function's  body (see its
  // comment in bbasic.js), specifically as a guaranteed fallback exit
  // for exactly this "ran off the end of every branch" case. Adding one
  // here too would just be redundant dead code after that unreachable
  // point.
  Blockly.BBasic.functions[name] = lines.join('\n');
  return name;
};

// Same idea as registerDataDispatchFunction above, but a SINGLE function for
// every dynamic-TABLE_ID data_get_bit (by ID) block regardless of which bit
// each one checks - one call, taking the bit index as a genuine 3rd runtime
// argument (temp3), rather than one whole function per distinct bit value.
// An earlier version registered one function per bit (each duplicating the
// full table-iteration chain), then a second version kept one-per-bit but
// at least shared the table lookup via registerDataDispatchFunction - both
// still multiplied total code size by however many distinct bits a project
// actually checks. This version pays a fixed, small cost exactly once,
// however many bits/tables exist: a single call into
// registerDataDispatchFunction's  shared element-lookup, followed by a
// runtime right-shift loop (repeatedly halving via integer division, the
// same "no bitwise operator" floor-division trick bitCode's  comment
// below already documents, just looped a runtime-variable number of times
// instead of a single compile-time-constant divisor) to bring the requested
// bit down to position 0, then the same "mod 2" isolate-the-low-bit step
// bitCode itself uses.
//
// Calling one function from inside another here is safe specifically
// because temp1/temp2 (this function's first two arguments) are never
// needed again after that call - they're passed straight through as-is, and
// nothing here reads them back afterward (contrast function_param_get's
// comment on why that's normally risky: it only matters if the CALLER still
// needs its  temp1-6 preserved past the call, which this function does
// not). temp3 (this function's  3rd argument, the bit index) IS read
// again after the call - by the shift loop - but that's fine too: the call
// only clobbers temp1/temp2 (its  2 arguments), never temp3+.
//
// bitCode's  compound expression (see its  comment below) can't be
// handed to "return" directly - confirmed by a real build failure ("Syntax
// Error ''" from a mangled "LDY #(" line): unlike a plain assignment,
// "return <value>" compiles to a single immediate-mode load
// ("LDY #(value)"), which only accepts a SIMPLE value (a literal, a
// variable, a single table read - same class of constraint this codebase
// has hit before for table indices), not a multi-operator arithmetic
// expression. Broken into separate single-operation statements instead,
// ending in a plain "return temp4" - each one (a division, a
// multiplication, a subtraction) is exactly the "one operator" shape
// already proven safe everywhere else in this codebase.
const DATA_BIT_DISPATCH_FUNCTION_CANONICAL_NAME = '_dataBitDispatch';
const registerDataBitDispatchFunction = (Blockly) => {
  const name = Blockly.BBasic.nameDB_.getName(
      DATA_BIT_DISPATCH_FUNCTION_CANONICAL_NAME, Blockly.PROCEDURE_CATEGORY_NAME);
  if (Blockly.BBasic.functions[name]) return name;
  const elementDispatchName = registerDataDispatchFunction(Blockly);
  // No trailing "return 0" needed - generateFunctions() already appends one
  // unconditionally after every function's  body (see its  comment in
  // bbasic.js), but this function's  last real line is already a
  // "return" on every path anyway, so that fallback is unreachable dead
  // code here regardless, same as it would be for any function whose
  // blocks already guarantee a return.
  Blockly.BBasic.functions[name] = [
    // temp3 (this function's  3rd argument, the bit index) has to survive
    // PAST the call below to be usable by the shift loop afterward - but
    // temp1-temp6 aren't preserved across a nested function call (confirmed
    // as a real reported bug elsewhere: createScene's "Function
    // argument" reads, similarly read straight out of a raw temp slot,
    // silently went bad after the first of several nested data-table calls
    // - see functionParamVarName's  comment in blocks/function.js for the
    // full story). Snapshotted into temp6 (untouched by anything else in
    // this function until the very end, well after the last read of it
    // here) before the call has any chance to clobber it, same fix shape.
    ` temp6 = temp3`,
    ` temp4 = ${elementDispatchName}(temp1, temp2)`,
    // Shift temp4 right by temp6 (the bit index, snapshotted above) places -
    // "if temp6 = 0" (not "<> 0") so a bit-0 request (the common case) skips
    // the loop body entirely rather than looping zero times the long way
    // round.
    `@_dbd_shift`,
    ` if temp6 = 0 then goto _dbd_shift_done`,
    ` temp4 = temp4 / 2`,
    ` temp6 = temp6 - 1`,
    ` goto _dbd_shift`,
    `@_dbd_shift_done`,
    ` temp5 = (temp4 / 2) * 2`,
    ` temp4 = temp4 - temp5`,
    ` return temp4`,
  ].join('\n');
  return name;
};

// Wraps registerDataDispatchFunction's  bare call in a real gosub-able
// subroutine, so ANY caller - not just one that's already guaranteed to be
// part of _dataElementDispatch's  relocation family - can reach it
// safely from any bank. A bB function-call expression ("name(args)") has no
// bank-tag syntax (see getFunctionBank's  comment above), so
// a bare call only ever worked from code guaranteed to always land in the
// exact same bank as the function itself (another real Function, or one of
// these wrapper subroutines) - an ordinary user-authored subroutine had no
// safe way to reach it at all once the function's  family relocated off
// bank 1. Confirmed as a real reported bug this way: an ordinary subroutine
// bare-calling this exact dispatch worked fine right up until its family
// got relocated off bank 1 for unrelated reasons, then crashed the
// emulator ("Auto: failed") the instant it ran, since the call jumped into
// whatever happened to be paged in at the function's old address instead.
//
// The wrapper's  call site (data_get_element (by ID) below) needs to
// smuggle its "write args, gosub, read result" preamble ahead of its real
// expression the same way data_get_bit (by ID) already does just below - see
// Blockly.BBasic.scrub_'s  top comment in generators/bbasic.js for how
// that's now handled centrally for EVERY consumer (a plain assignment, an
// if condition, deeply nested inside another expression, ...), not just
// the handful that used to be taught this convention by hand.
//
// Registered into functionCallWrapperNames the same way
// registerFunctionCallWrapper (generators/bbasic/function.js) already
// registers _call_<FunctionName> for function_call_statement - that's what
// makes computeFunctionFamilies'  union-find (hooks/rom.js) correctly
// pull THIS wrapper into the exact same family as _dataElementDispatch
// (its  body references it by name, the same "calls" edge any other
// family member creates), so both always relocate together, keeping the
// bare call inside safe no matter which bank that turns out to be.
// The PXE compiler has no functions ("function ... end" gives "extraneous end statement"), and the PXE kernel has no banks: the dispatches are plain subroutines that
// work the same way, the table the id names read into the result with the same chain of tests. `into` is what the element goes to, and `tag` makes the labels
// different from those of another dispatch.
const pxeElementLines = (Blockly, into, tag) => {
  const data = processDataTablesStorageDefaults(useDataTablesStorage());
  // (The bank the tables of the project are put in, the one the code is: the primary bank, which is not bank 1 on every kernel.)
  const bank = Blockly.BBasic.primaryBank();
  const lines = [];
  (data.dataTables || []).filter((table) => table.values && table.values.length).forEach((table, i) => {
    Blockly.BBasic.trackDataTableBank(table.id, bank);
    lines.push(` if temp1 <> ${table.id} then goto _pxedata_${tag}_${i}`, ` ${into} = ${dataTableSymbolName(table, bank)}[temp2]`, ` goto _pxedata_${tag}_end`, `@_pxedata_${tag}_${i}`);
  });
  lines.push(` ${into} = 0`, `@_pxedata_${tag}_end`);
  return lines;
};
const usesPxe = () => isPxe((useConfigurationStorage() || {}).value || {});

// Far reads: a table read from code in more than one bank, or (when the main bank does not fit) from the main bank, is kept once, in the bank of a
// subroutine for it alone, _dtfar_<id>, which the bank planner places like any other unit (hooks/rom.js); its bytes are written right after that
// subroutine's return (subroutineTrailers, see generateSubroutineBody in generators/bbasic.js), so the planner measures the two as one unit. Code in that
// bank reads the table directly; code in any other bank puts the index in tableLookupArg1 and calls the subroutine with a bank switch (a few dozen cycles),
// which leaves the element in the result variable of the Function calls (functionCallDiscardVarName). Which tables are read this way, and the bank each
// starts in (the one with the most reads), is planned between passes of the generator (planFarDataTables in generators/bbasic.js). Not on PXE (no banks).
export const dataTableFarName = (Blockly, id) => Blockly.BBasic.nameDB_.getName(`_dtfar_${id}`, Blockly.PROCEDURE_CATEGORY_NAME);
export const isFarDataTable = (Blockly, table) => !usesPxe() && !!Blockly.BBasic.dataTableFarSet && Blockly.BBasic.dataTableFarSet.has(String(table.id));
// The reads of each table by the bank of the code that reads it, for the plan.
const countDataTableRead = (Blockly, tableId, bank) => {
  const counts = Blockly.BBasic.dataTableReadCounts || (Blockly.BBasic.dataTableReadCounts = {});
  const perBank = counts[tableId] || (counts[tableId] = {});
  perBank[bank] = (perBank[bank] || 0) + 1;
};
// A table's values as the assembler writes them (decimal, %binary or $hex, as the Data tab shows each), shared with generateDataTables.
export const formatDataTableValues = (table) => table.values.map((value, i) => {
  const clamped = Math.max(0, Math.min(255, Math.round(Number(value) || 0)));
  const format = (table.valueFormats && table.valueFormats[i]) || 'dec';
  if (format === 'bin') return `%${clamped.toString(2).padStart(8, '0')}`;
  if (format === 'hex') return `$${clamped.toString(16).padStart(2, '0').toUpperCase()}`;
  return `${clamped}`;
});
// The far subroutines some read calls (one only read where its table is keeps its label, return and table, without the read: see generateSubroutineBody).
const markFarDataTableCalled = (Blockly, name) => {
  (Blockly.BBasic.farDataTablesCalled || (Blockly.BBasic.farDataTablesCalled = new Set())).add(name);
};
// The subroutine of a far table (registered once a compile): the element of the table at tableLookupArg1 into the result variable; the table's bytes after its
// return. Returns its name; its bank is the table's.
const registerFarDataTable = (Blockly, table) => {
  const name = dataTableFarName(Blockly, table.id);
  if (Blockly.BBasic.subroutines[name]) return name;
  const home = Blockly.BBasic.getSubroutineBank(name);
  Blockly.BBasic.trackDataTableBank(table.id, home);
  const label = dataTableSymbolName(table, home);
  const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
  const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
  Blockly.BBasic.subroutines[name] = `${result.write} = ${label}[${arg1.read}]`;
  const values = formatDataTableValues(table);
  const rows = [];
  for (let i = 0; i < values.length; i += 16) rows.push(`.byte ${values.slice(i, i + 16).join(', ')}`);
  Blockly.BBasic.subroutineTrailers = Blockly.BBasic.subroutineTrailers || {};
  Blockly.BBasic.subroutineTrailers[name] = ['asm', `@${label}`, ...rows, '@end'].join('\n');
  return name;
};

const registerDataDispatchCallWrapper = (Blockly) => {
  const wrapperName = Blockly.BBasic.nameDB_.getName('_call_dataElementDispatch', Blockly.PROCEDURE_CATEGORY_NAME);
  if (usesPxe()) {
    if (Blockly.BBasic.subroutines[wrapperName]) return wrapperName;
    const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
    const arg2 = Blockly.BBasic.superchipRwPairs[dataDispatchArg2VarName()];
    const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
    Blockly.BBasic.subroutines[wrapperName] = [` temp1 = ${arg1.read}`, ` temp2 = ${arg2.read}`, ...pxeElementLines(Blockly, result.write, 'element')].join('\n');
    return wrapperName;
  }
  const dispatchName = registerDataDispatchFunction(Blockly);
  if (Blockly.BBasic.subroutines[wrapperName]) return wrapperName;
  const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
  const arg2 = Blockly.BBasic.superchipRwPairs[dataDispatchArg2VarName()];
  const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
  Blockly.BBasic.subroutines[wrapperName] = `${result.write} = ${dispatchName}(${arg1.read}, ${arg2.read})`;
  Blockly.BBasic.functionCallWrapperNames.add(wrapperName);
  return wrapperName;
};

// Same idea, for registerDataBitDispatchFunction's  bare call - see
// registerDataDispatchCallWrapper's  comment just above for why this
// exists and how it ends up in the right relocation family.
const registerDataBitDispatchCallWrapper = (Blockly) => {
  const wrapperName = Blockly.BBasic.nameDB_.getName('_call_dataBitDispatch', Blockly.PROCEDURE_CATEGORY_NAME);
  if (usesPxe()) {
    if (Blockly.BBasic.subroutines[wrapperName]) return wrapperName;
    const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
    const arg2 = Blockly.BBasic.superchipRwPairs[dataDispatchArg2VarName()];
    const arg3 = Blockly.BBasic.superchipRwPairs[dataBitDispatchArg3VarName()];
    const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
    // (The element goes to temp4 and the shift of the bit down to place 0 is the loop of registerDataBitDispatchFunction.)
    Blockly.BBasic.subroutines[wrapperName] = [` temp6 = ${arg3.read}`, ` temp1 = ${arg1.read}`, ` temp2 = ${arg2.read}`, ...pxeElementLines(Blockly, 'temp4', 'bit'),
      '@_pxedata_bitshift', ' if temp6 = 0 then goto _pxedata_bitdone', ' temp4 = temp4 / 2', ' temp6 = temp6 - 1', ' goto _pxedata_bitshift', '@_pxedata_bitdone',
      ' temp5 = (temp4 / 2) * 2', ' temp4 = temp4 - temp5', ` ${result.write} = temp4`].join('\n');
    return wrapperName;
  }
  const dispatchName = registerDataBitDispatchFunction(Blockly);
  if (Blockly.BBasic.subroutines[wrapperName]) return wrapperName;
  const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
  const arg2 = Blockly.BBasic.superchipRwPairs[dataDispatchArg2VarName()];
  const arg3 = Blockly.BBasic.superchipRwPairs[dataBitDispatchArg3VarName()];
  const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
  Blockly.BBasic.subroutines[wrapperName] =
    `${result.write} = ${dispatchName}(${arg1.read}, ${arg2.read}, ${arg3.read})`;
  Blockly.BBasic.functionCallWrapperNames.add(wrapperName);
  return wrapperName;
};

// The sizes of the tables for a size-of-table block whose table id is only known while the game runs: a
// function that returns the size of the table whose id it is given. The sizes are constants, so the tables
// themselves do not have to be in ROM for it.
const DATA_SIZE_DISPATCH_FUNCTION_CANONICAL_NAME = '_dataSizeDispatch';
const registerDataSizeDispatchCallWrapper = (Blockly) => {
  const name = Blockly.BBasic.nameDB_.getName(
      DATA_SIZE_DISPATCH_FUNCTION_CANONICAL_NAME, Blockly.PROCEDURE_CATEGORY_NAME);
  const wrapperName = Blockly.BBasic.nameDB_.getName('_call_dataSizeDispatch', Blockly.PROCEDURE_CATEGORY_NAME);
  if (Blockly.BBasic.subroutines[wrapperName]) return wrapperName;
  if (usesPxe()) {
    const tables = (processDataTablesStorageDefaults(useDataTablesStorage()).dataTables || []).filter((table) => table.values && table.values.length);
    const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
    const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
    Blockly.BBasic.subroutines[wrapperName] = [` temp1 = ${arg1.read}`, ` ${result.write} = 0`,
      ...tables.flatMap((table, i) => [` if temp1 <> ${table.id} then goto _pxedata_size_${i}`, ` ${result.write} = ${Math.min(255, table.values.length)}`, ` goto _pxedata_size_end`, `@_pxedata_size_${i}`]),
      '@_pxedata_size_end'].join('\n');
    return wrapperName;
  }
  const data = processDataTablesStorageDefaults(useDataTablesStorage());
  const lines = [];
  (data.dataTables || []).filter((table) => table.values && table.values.length).forEach((table, i) => {
    const label = `_datasizedispatch_${i}`;
    lines.push(
        ` if temp1 <> ${table.id} then goto ${label}`,
        // A byte holds at most 255, so a table of 256 values reports 255.
        ` return ${Math.min(255, table.values.length)}`,
        `@${label}`);
  });
  Blockly.BBasic.functions[name] = lines.join('\n');
  const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
  const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
  Blockly.BBasic.subroutines[wrapperName] = `${result.write} = ${name}(${arg1.read})`;
  Blockly.BBasic.functionCallWrapperNames.add(wrapperName);
  return wrapperName;
};

export default (Blockly) => {
  // data_get_element (by ID)/data_get_bit (by ID)'s  TABLE_ID is a plain
  // Number value SOCKET (see its  comment in blocks/data.js), not a
  // typed-in field. A literal (a bare math_number) resolves to a real
  // compile-time table, the same fast, zero-cost way TABLE's  dropdown
  // choice already does. Anything else (a variable, a computed expression)
  // routes through registerDataDispatchFunction/registerDataBitDispatchFunction
  // above instead - a real runtime table id, resolved at runtime via an
  // auto-generated bB function.
  const resolveTableIdLiteral = (block) => {
    const target = block.getInputTargetBlock('TABLE_ID');
    return target && target.type === 'math_number' ? target.getFieldValue('NUM') : null;
  };

  // Shared by every data_get_* variant below (looked up either by name via
  // a TABLE dropdown field, or by a resolved TABLE_ID literal - see
  // resolveTableIdLiteral above - the two read identically once the table
  // itself is found, findDataTableById takes either kind of value as-is).
  // Returns null if the table can't be found, so each block's  generator
  // can fall back to its "0"/"false" default.
  // @return {?{preamble: string, value: string}} The table's  element: value an expression, e.g. "_dt_1_Title[0]", with no preamble; or, for a far
  //     table read from another bank (see registerFarDataTable), the lines that call its subroutine and the variable the element is left in. Null when
  //     there is no such table.
  const elementCode = (block, tableId) => {
    const table = findDataTableById(tableId);
    if (!table) return null;
    const bank = Blockly.BBasic.getCurrentBank();
    countDataTableRead(Blockly, table.id, bank);
    // ORDER_NONE: the index sits inside the table's "[...]" brackets,
    // which already provide grouping, so it never needs extra parens.
    const index = Blockly.BBasic.valueToCode(block, 'INDEX', Blockly.BBasic.ORDER_NONE) || '0';
    if (isFarDataTable(Blockly, table)) {
      const far = registerFarDataTable(Blockly, table);
      const home = Blockly.BBasic.getSubroutineBank(far);
      if (home !== bank) {
        const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
        const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
        markFarDataTableCalled(Blockly, far);
        return {preamble: `${arg1.write} = ${index}\ngosub ${far}${Blockly.BBasic.bankJumpSuffix(bank, home)}`, value: result.read};
      }
      return {preamble: '', value: `${dataTableSymbolName(table, home)}[${index}]`};
    }
    // A table must be read from the same bank it's declared in, so
    // generateDataTables() needs to know every bank this table is actually
    // read from, to emit a copy into each one (see dataTableSymbolName).
    Blockly.BBasic.trackDataTableBank(table.id, bank);
    return {preamble: '', value: `${dataTableSymbolName(table, bank)}[${index}]`};
  };
  // An element as a block's value (wrap: the expression made of it, ORDER_ATOMIC; without, the element itself, ORDER_MEMBER): with a preamble, its
  // lines ahead of the value (see Blockly.BBasic.scrub_ in generators/bbasic.js).
  const elementValue = (element, wrap = null) => {
    const value = wrap ? wrap(element.value) : element.value;
    if (element.preamble) return [`${element.preamble}\n${value}`, Blockly.BBasic.ORDER_ATOMIC];
    return [value, wrap ? Blockly.BBasic.ORDER_ATOMIC : Blockly.BBasic.ORDER_MEMBER];
  };

  Blockly.BBasic['data_table_size'] = function(block) {
    if (isIdMode(block)) return tableSizeById(block);
    const table = findDataTableById(block.getFieldValue('TABLE'));
    const size = table && Array.isArray(table.values) ? table.values.length : 0;
    return [String(size), Blockly.BBasic.ORDER_ATOMIC];
  };

  // The size of a table chosen by its id: a plain number when the id is a literal, otherwise looked up
  // while the game runs (registerDataSizeDispatchCallWrapper above).
  const tableSizeById = function(block) {
    const literalId = resolveTableIdLiteral(block);
    if (literalId != null) {
      const table = findDataTableById(literalId);
      return [String(table && Array.isArray(table.values) ? table.values.length : 0), Blockly.BBasic.ORDER_ATOMIC];
    }
    if (!block.getInputTargetBlock('TABLE_ID')) return ['0', Blockly.BBasic.ORDER_ATOMIC];
    const wrapperName = registerDataSizeDispatchCallWrapper(Blockly);
    const tableIdCode = Blockly.BBasic.valueToCode(block, 'TABLE_ID', Blockly.BBasic.ORDER_NONE) || '0';
    const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
    const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
    const suffix = Blockly.BBasic.bankJumpSuffix(
        Blockly.BBasic.getCurrentBank(), Blockly.BBasic.getSubroutineBank(wrapperName));
    return [`${arg1.write} = ${tableIdCode}
gosub ${wrapperName}${suffix}
${result.read}`, Blockly.BBasic.ORDER_ATOMIC];
  };

  Blockly.BBasic['data_get_element'] = function(block) {
    if (isIdMode(block)) return elementById(block);
    const element = elementCode(block, block.getFieldValue('TABLE'));
    return element ? elementValue(element) : ['0', Blockly.BBasic.ORDER_ATOMIC];
  };

  // Same lookup as data_get_element above, just keyed off TABLE_ID instead
  // of a TABLE dropdown field. A literal still resolves the fast, zero-cost
  // way - direct table[index], no function-call overhead. Anything else (a
  // variable, an expression) routes through registerDataDispatchCallWrapper's
  // bank-tagged "gosub" instead - safe from any bank, unlike a bare
  // function call (see that function's  comment for the real "Auto:
  // failed" crash this fixes). Captured into shared args first, as a
  // newline-joined preamble ahead of the real value - see
  // Blockly.BBasic.scrub_'s  top comment in generators/bbasic.js for how
  // that preamble reaches whichever statement actually consumes this value,
  // however deeply nested this block itself ends up.
  const elementById = function(block) {
    const literalId = resolveTableIdLiteral(block);
    if (literalId != null) {
      const element = elementCode(block, literalId);
      return element ? elementValue(element) : ['0', Blockly.BBasic.ORDER_ATOMIC];
    }
    if (!block.getInputTargetBlock('TABLE_ID')) return ['0', Blockly.BBasic.ORDER_ATOMIC];
    const wrapperName = registerDataDispatchCallWrapper(Blockly);
    const tableIdCode = Blockly.BBasic.valueToCode(block, 'TABLE_ID', Blockly.BBasic.ORDER_NONE) || '0';
    const indexCode = Blockly.BBasic.valueToCode(block, 'INDEX', Blockly.BBasic.ORDER_NONE) || '0';
    const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
    const arg2 = Blockly.BBasic.superchipRwPairs[dataDispatchArg2VarName()];
    const result = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
    const suffix = Blockly.BBasic.bankJumpSuffix(
        Blockly.BBasic.getCurrentBank(), Blockly.BBasic.getSubroutineBank(wrapperName));
    return [
      `${arg1.write} = ${tableIdCode}\n${arg2.write} = ${indexCode}\ngosub ${wrapperName}${suffix}\n${result.read}`,
      Blockly.BBasic.ORDER_ATOMIC,
    ];
  };

  // batari Basic's "{n}" bit-index syntax (same one bit_get uses, see
  // generators/bbasic/bit.js) only works on a plain variable - chaining it
  // straight onto an array read ("table[index]{n}") isn't valid syntax; a
  // real compile confirmed it (the assembler choked on a mangled
  // "LDX #0]{0" line). Pure arithmetic sidesteps that entirely: bit N of a
  // byte V equals floor(V / 2^N) - floor(V / 2^(N+1)) * 2 (the low bit of
  // V's  value shifted N places down, extracted via a floor-division
  // trick instead of a bitwise AND, which batari Basic doesn't expose as
  // an operator at all). Division by a compile-time power of 2 compiles to
  // a cheap shift (see math.js's  comment on this), and every operand
  // here is a non-negative byte, so plain integer division already floors
  // exactly like this needs.
  //
  // The one real cost: since this has to stay a single self-contained
  // expression (a value block can't inject a preceding temp-variable
  // assignment the way a statement can), the table lookup itself
  // (elementCode's  return value) appears twice in the generated code -
  // one extra array read's worth of bytes/cycles versus reading it once,
  // but no behavior difference (a data table read has no side effects).
  const bitCode = (element, bit) => {
    const divisorLow = 1 << bit;
    const divisorHigh = divisorLow * 2;
    return `((${element} / ${divisorLow}) - ((${element} / ${divisorHigh}) * 2))`;
  };

  // The BIT dropdown numbers bits left-to-right as a human reads a "%"
  // binary literal in the Data tab (0 = the first/leftmost digit, 7 = the
  // last/rightmost) - confirmed as a real reported mismatch: bitCode/
  // registerDataBitDispatchFunction both extract bits counting up from the
  // LEAST significant (rightmost) bit, the standard convention for "bit N"
  // in code, but the OPPOSITE of how someone reads the digits of a literal
  // like "%10010000" they just typed into a table cell. Flipped once here,
  // at the one spot every data_get_bit*/BIT read funnels through, rather
  // than in the arithmetic itself, so bitCode and the dispatch function's
  // shift count both stay in their natural "counts up from the LSB"
  // shape.
  const humanBitIndex = (block) => 7 - Number(block.getFieldValue('BIT'));

  Blockly.BBasic['data_get_bit'] = function(block) {
    if (isIdMode(block)) return bitById(block);
    const element = elementCode(block, block.getFieldValue('TABLE'));
    if (!element) return ['0', Blockly.BBasic.ORDER_ATOMIC];
    return elementValue(element, (value) => bitCode(value, humanBitIndex(block)));
  };

  // Same bit-check as data_get_bit above, just keyed off TABLE_ID instead of
  // a TABLE dropdown field - same literal-fast-path/dispatch-fallback split
  // as data_get_element (by ID) above, EXCEPT the dynamic path calls
  // registerDataBitDispatchFunction (not registerDataDispatchFunction +
  // bitCode) - see that function's  comment for why: bitCode wrapping a
  // function call in arithmetic is illegal bB (confirmed against the
  // reference compiler's  source), so the dynamic path always returns a
  // bare function call, never a compound expression built around one.
  const bitById = function(block) {
    const literalId = resolveTableIdLiteral(block);
    const bit = humanBitIndex(block);
    if (literalId != null) {
      const element = elementCode(block, literalId);
      if (!element) return ['0', Blockly.BBasic.ORDER_ATOMIC];
      return elementValue(element, (value) => bitCode(value, bit));
    }
    if (!block.getInputTargetBlock('TABLE_ID')) return ['0', Blockly.BBasic.ORDER_ATOMIC];
    // One shared function regardless of which bit this specific block
    // checks - bit is passed as a genuine 3rd runtime argument, a plain
    // compile-time literal here (BIT is a fixed field, not a socket) but
    // read back at runtime by the dispatch function's  shift loop
    // either way.
    //
    // Routed through registerDataBitDispatchCallWrapper's  bank-tagged
    // "gosub" (see its  comment) instead of a bare function call - safe
    // from any bank. Captured into shared args + a result var first, as a
    // newline-joined preamble ahead of the real value - see
    // Blockly.BBasic.scrub_'s  top comment in generators/bbasic.js for
    // how that preamble reaches whichever statement actually consumes this
    // value. The result reuses function_call_statement's
    // discarded-result var (functionCallDiscardVarName, see its comment in
    // blocks/function.js) rather than reserving a second dedicated one -
    // both hold nothing but a just-returned value, written and then
    // immediately consumed, so there's no lifetime conflict sharing the one
    // slot between them.
    const wrapperName = registerDataBitDispatchCallWrapper(Blockly);
    const tableIdCode = Blockly.BBasic.valueToCode(block, 'TABLE_ID', Blockly.BBasic.ORDER_NONE) || '0';
    const indexCode = Blockly.BBasic.valueToCode(block, 'INDEX', Blockly.BBasic.ORDER_NONE) || '0';
    const arg1 = Blockly.BBasic.superchipRwPairs[dataDispatchArg1VarName()];
    const arg2 = Blockly.BBasic.superchipRwPairs[dataDispatchArg2VarName()];
    const arg3 = Blockly.BBasic.superchipRwPairs[dataBitDispatchArg3VarName()];
    const resultPair = Blockly.BBasic.superchipRwPairs[functionCallDiscardVarName()];
    const suffix = Blockly.BBasic.bankJumpSuffix(
        Blockly.BBasic.getCurrentBank(), Blockly.BBasic.getSubroutineBank(wrapperName));
    return [
      `${arg1.write} = ${tableIdCode}\n${arg2.write} = ${indexCode}\n${arg3.write} = ${bit}\n` +
      `gosub ${wrapperName}${suffix}\n${resultPair.read}`,
      Blockly.BBasic.ORDER_ATOMIC,
    ];
  };
};
