'use strict';

// The Text Minikernel's  static-region byte layout - shared between
// generators/bbasic/text-minikernel.js (which reads/writes this region
// directly) and generators/bbasic/text-scroll.js (whose scroll append
// region starts right after it - see staticMessageRegionEnd below). Split
// into its  file rather than living in text-minikernel.js itself (which
// already imports FROM text-scroll.js for the scroll-related helpers its
// "Show text" generators call) specifically to avoid a circular import
// between the two - text-scroll.js needs this same layout too, and a
// module cycle is easy to get wrong across a bundler even when (as here)
// every use is safely deferred to inside a function body.
import {TEXT_MESSAGE_LENGTH, listTextStringsForBuild, resolveTextMaxDisplayWidth} from '../../blocks/text-strings';

// Splits a "Wrap to line 2" message's text into its  separate rows - one
// row per explicit line break (the Text tab's  multi-line field), each
// used verbatim (no further auto-wrap within it - encodeTextMessage's
// truncation still caps any one line at maxWidth, same as a plain message).
// Only when the text has NO explicit break at all does this fall back to
// ordinary word-wrap (breaking at the last space that still fits, or hard
// at maxWidth if there's no space to break on) - repeated until the whole
// remainder fits, so a message needing 3+ lines (revealed via "Scroll text
// lines up/down", not just "Wrap to line 2"'s  2-line display) gets a
// real row per wrapped line instead of everything past the first break
// getting dumped, unwrapped, into one oversized final line - a real
// reported gap ("auto line-break works without scrolling, not with it").
// Exported (not local to text-minikernel.js) so getStaticMessageLayout below
// can size each entry by its  real line count, not just "1 or 2".
export const splitMessageLines = (text, maxWidth) => {
  const raw = String(text || '');
  if (raw.includes('\n')) return raw.split('\n').map((line) => line.toUpperCase());
  let remaining = raw.toUpperCase();
  const lines = [];
  while (remaining.length > maxWidth) {
    const window = remaining.slice(0, maxWidth + 1);
    const lastSpace = window.lastIndexOf(' ');
    if (lastSpace <= 0) {
      lines.push(remaining.slice(0, maxWidth));
      remaining = remaining.slice(maxWidth).trimStart();
    } else {
      lines.push(remaining.slice(0, lastSpace));
      remaining = remaining.slice(lastSpace + 1);
    }
  }
  lines.push(remaining);
  return lines;
};

// Every Text tab entry's  byte offset, row count, and "Wrap to line 2"
// flag within the STATIC region of the "data text_strings" table (see
// generateTextMinikernel in text-minikernel.js) - position 0 is the reserved
// blank guard row, always exactly TEXT_MESSAGE_LENGTH bytes. Row count comes
// from splitMessageLines UNCONDITIONALLY now, regardless of "Wrap to line
// 2" - a message longer than maxWidth always gets split into real, separate
// rows (an explicit line break always splits, and even a plain overlong
// message word-wraps into a second row) rather than silently truncating
// its overflow the moment "Wrap to line 2" happens to be off. That toggle's
// remaining, narrower job (see namedMessageWrapToLine2's  comment in
// text-minikernel.js) is only "does row 2 draw automatically, alongside row
// 1, with no scrolling needed" - "Scroll text lines up/down" can reveal a
// message's 2nd+ rows one at a time either way, moving TextIndex a whole row
// at a time (only the FIRST row is ever on screen for a non-wrapping entry,
// same as text12b.asm's "textkernel2ndrow" block only ever draws row 2
// from TextIndex+TEXT_MESSAGE_LENGTH when told to).
// The text of a project can be more than the 256 bytes one byte reaches (see isTextPaged): the table is then pages of 256 bytes, each starting
// with a blank row (offset 0 of the page: what Clear text and an unused second row read, as in the table) and ending with the kernel's fill of
// row 1 from that page (TEXTFILLPAGE in text12b.asm and text12DPCplus.asm, at TEXT_FILL_AT). The kernel's pointer to the table (TextDataPtr) has
// the page of the message shown as its high byte, written where the message is chosen (textPageLines), and row 1 jumps through it to the
// page's fill; TextIndex is the offset in the page. Nothing a message needs at once crosses into the fill or the next page: its rows, or every
// character a scrolling one shows (an indexed read that crosses a page takes a cycle more, and the row is drawn cycle by cycle). Set by the
// generator's init when the project can need more than one page.
let textPaged = false;
export const setTextPaged = (on) => {
  textPaged = !!on;
};
export const isTextPaged = () => textPaged;
const TEXT_PAGE_BYTES = 256;
// Where the fill of row 1 starts in each page: 12 loads and stores of 5 bytes and a jump, 63 bytes, which end the page.
export const TEXT_FILL_AT = TEXT_PAGE_BYTES - 63;
// The most pages: 3KB, about what a bank has room for beside the kernel (180 one-line messages, 15 a page).
export const TEXT_MAX_PAGES = 12;
// Where a span of the table that starts at cursor (or after it) goes: the same place unless the text is in pages and it would cross into the
// page's fill, or start on a page's blank row; then the next page, after its blank row.
export const placeTextSpan = (cursor, length) => {
  if (!textPaged) return cursor;
  if (length > TEXT_FILL_AT - TEXT_MESSAGE_LENGTH) {
    throw new Error(`A scrolling message of ${length} characters is longer than a page of the text table can hold (${TEXT_FILL_AT - TEXT_MESSAGE_LENGTH}).`);
  }
  let at = cursor;
  if (at >= TEXT_PAGE_BYTES && at % TEXT_PAGE_BYTES < TEXT_MESSAGE_LENGTH) at = at - (at % TEXT_PAGE_BYTES) + TEXT_MESSAGE_LENGTH;
  if (at % TEXT_PAGE_BYTES + length > TEXT_FILL_AT) at = at - (at % TEXT_PAGE_BYTES) + TEXT_PAGE_BYTES + TEXT_MESSAGE_LENGTH;
  return at;
};
// The lines of a block's code (normalizeIndents in bbasic.js indents them; "@end" stays at the start) that make the page of a message the one
// the kernel reads, the high byte of TextDataPtr: page is a number, or an expression (a table read) read into temp1 first.
export const textPageLines = (page) => (typeof page === 'number' ?
  ['asm', `lda #>[text_strings+${page}*256]`, 'sta TextDataPtr+1', '@end'] :
  [`temp1 = ${page}`, 'asm', 'clc', 'adc #>text_strings', 'sta TextDataPtr+1', '@end']);
// The same, leaving temp1 0 when the page is already the one the kernel reads (and something else when not).
export const textPageSameLines = (page) => (typeof page === 'number' ?
  ['asm', `lda #>[text_strings+${page}*256]`, 'eor TextDataPtr+1', 'sta temp1', '@end'] :
  [`temp1 = ${page}`, 'asm', 'clc', 'adc #>text_strings', 'eor TextDataPtr+1', 'sta temp1', '@end']);
// The values of a data table as its lines, 16 to a line (batari Basic stops a data line that is too long), each line after the first indented as the first is.
export const dataValueLines = (values) => {
  const lines = [];
  for (let i = 0; i < values.length; i += 16) lines.push(values.slice(i, i + 16).join(', '));
  return lines.join('\n  ');
};
// The low byte (TextIndex) and the page (the high byte of the kernel's pointer, see textPageLines) of an offset of the table.
export const textOffsetLow = (offset) => offset % TEXT_PAGE_BYTES;
export const textOffsetPage = (offset) => Math.floor(offset / TEXT_PAGE_BYTES);

export const getStaticMessageLayout = () => {
  const entries = listTextStringsForBuild();
  const maxWidth = resolveTextMaxDisplayWidth();
  const layout = [{offset: 0, lineCount: 1, wrapToLine2: false}];
  let offset = TEXT_MESSAGE_LENGTH;
  entries.forEach(({text, wrapToLine2}) => {
    const lineCount = Math.max(1, splitMessageLines(text, maxWidth).length);
    // (Every row of a message in one page: see placeTextSpan.)
    offset = placeTextSpan(offset, lineCount * TEXT_MESSAGE_LENGTH);
    layout.push({offset, lineCount, wrapToLine2: !!wrapToLine2});
    offset += lineCount * TEXT_MESSAGE_LENGTH;
  });
  return layout;
};

// The first byte offset PAST the static region - where free-typed messages
// (registerFreeTypedMessage in text-minikernel.js) and the scroll append
// region (getNamedScrollLayout in text-scroll.js) both start.
export const staticMessageRegionEnd = () => {
  const layout = getStaticMessageLayout();
  const last = layout[layout.length - 1];
  return last.offset + last.lineCount * TEXT_MESSAGE_LENGTH;
};
