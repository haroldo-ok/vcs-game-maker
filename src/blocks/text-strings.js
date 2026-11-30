'use strict';

import Vue from 'vue';

import {useConfigurationStorage, useTextStringsStorage} from '../hooks/project';
import {cardOptions} from '../utils/card-refs';
import {DEFAULT_VOICE_ID, newVoice, voiceControlValue, VOICE_CONTROLS} from '../utils/speakjet';

// Matches text12b.asm's TextPointersLoop, which always reads exactly 12
// bytes starting at TextIndex, unconditionally - a hard hardware ceiling
// baked into that hand-tuned, cycle-counted routine, not something this app
// can raise. Every message's  STORED row is still exactly this wide
// regardless of the project's  configured max display width below (a
// narrower setting only blanks out the unused tail, it never shrinks
// storage - see encodeTextMessage in generators/bbasic/text-minikernel.js).
export const TEXT_MESSAGE_LENGTH = 12;

// A hard per-card cap on raw typed length (before word-wrap/justify), not
// just a recommendation - the Text Minikernel's  static "data text_strings"
// table (see getStaticMessageLayout in generators/bbasic/text-minikernel-
// layout.js) packs every card's  row offset into a single BYTE (0-255)
// throughout the generator/asm chain, so the table as a whole can never
// exceed 256 bytes - a real assembler failure ("Value must be <$100") once
// it does, confirmed directly against a real project. 240 characters (20
// wrapped rows of TEXT_MESSAGE_LENGTH each = 240 bytes) leaves the 12-byte
// reserved guard row still comfortably inside that 256-byte ceiling for a
// SINGLE card at this cap; a project with multiple such maxed-out cards can
// still overflow the table as a whole (this only bounds one card at a time,
// not the project's full total), but it turns an unbounded, silently-failing
// paragraph into a visible, enforced limit instead.
export const TEXT_CARD_MAX_LENGTH = 240;

// How many of TEXT_MESSAGE_LENGTH's  12 positions a project actually
// wants to USE at once - a project-wide, compile-time-only setting (see
// TextEditor.vue's  dropdown), never runtime-adjustable: letting it
// change at runtime would mean a message's  padding/justification could
// no longer be baked in at compile time the way it is now, and would need
// an extra RAM scratch buffer + per-display reformatting instead of
// reading straight from ROM - real added cost for a feature nobody asked
// for once "just clip statically" covered the actual need. Positions from
// this value up to TEXT_MESSAGE_LENGTH-1 are always left blank, in every
// message, regardless of that message's  justify setting - "only the
// first N slots are ever used" applies literally, not just to where the
// text happens to sit within them.
export const TEXT_MAX_DISPLAY_WIDTH_OPTIONS =
  Array.from({length: TEXT_MESSAGE_LENGTH}, (_, i) => i + 1);
export const DEFAULT_TEXT_MAX_DISPLAY_WIDTH = TEXT_MESSAGE_LENGTH;

// How a message's  padding (see encodeTextMessage in
// generators/bbasic/text-minikernel.js) is split across the 12-character
// row - 'left' (all padding on the right, the original/default behavior),
// 'center' (padding split across both sides), or 'right' (all padding on
// the left).
export const TEXT_JUSTIFY_OPTIONS = ['left', 'center', 'right'];
export const DEFAULT_TEXT_JUSTIFY = 'left';

// Read fresh every call (same reasoning as listTextStrings below - a
// computed over localStorage isn't reactive) rather than cached. Clamped to
// 1..TEXT_MESSAGE_LENGTH so a corrupt/out-of-range stored value (or one from
// a hypothetical future version with a wider option list) can never produce
// a negative pad count or blank out the whole row.
export const resolveTextMaxDisplayWidth = () => {
  try {
    const value = Number((useConfigurationStorage().value || {}).textMaxDisplayWidth);
    if (!Number.isFinite(value)) return DEFAULT_TEXT_MAX_DISPLAY_WIDTH;
    return Math.max(1, Math.min(TEXT_MESSAGE_LENGTH, Math.round(value)));
  } catch (e) {
    console.error('Error loading configuration from local storage', e);
    return DEFAULT_TEXT_MAX_DISPLAY_WIDTH;
  }
};

// Maps each supported character to the glyph constant name declared in
// text12a.asm/text12b.asm's left_text/right_text tables. Anything not
// listed here (lowercase letters get upper-cased first) falls back to a
// blank space rather than failing the build. Lives here (not in
// generators/bbasic/text-minikernel.js, where every OTHER encoding
// function using it does) so generators/bbasic/text-scroll.js can share it
// too without an import cycle between those two generator files.
export const CHAR_TO_GLYPH = {
  'A': '__A', 'B': '__B', 'C': '__C', 'D': '__D', 'E': '__E', 'F': '__F',
  'G': '__G', 'H': '__H', 'I': '__I', 'J': '__J', 'K': '__K', 'L': '__L',
  'M': '__M', 'N': '__N', 'O': '__O', 'P': '__P', 'Q': '__Q', 'R': '__R',
  'S': '__S', 'T': '__T', 'U': '__U', 'V': '__V', 'W': '__W', 'X': '__X',
  'Y': '__Y', 'Z': '__Z',
  '0': '__0', '1': '__1', '2': '__2', '3': '__3', '4': '__4',
  '5': '__5', '6': '__6', '7': '__7', '8': '__8', '9': '__9',
  ' ': '_sp', '.': '_pd', '?': '_qu', '!': '_ex', ',': '_cm', '-': '_hy',
  '+': '_pl', '\'': '_ap', '(': '_lp', ')': '_rp', ':': '_co', '/': '_sl',
  '=': '_eq', '"': '_qt', '#': '_po',
};

export const DEFAULT_VOICE_PREVIEW = 'Have you played with VCS Game Maker today?';
// (The message the Vox tab started with, replaced by the new one where it was never changed.)
const FIRST_VOICE_PREVIEW = 'HELLO. I AM THE VOICE OF THE ATARIVOX.';

export const DEFAULT_TEXT_STRINGS = {
  textStrings: [
    {
      id: 1,
      name: 'Example message',
      text: 'HELLO WORLD!',
      justify: DEFAULT_TEXT_JUSTIFY,
      wrapToLine2: false,
    },
  ],
  // The voices of the AtariVox (see utils/speakjet.js): the speech blocks say with one.
  voices: [newVoice(DEFAULT_VOICE_ID, 'Default')],
  voicePreview: DEFAULT_VOICE_PREVIEW,
};

export const processTextStringsStorageDefaults = (textStringsStorage) => {
  const textStrings = textStringsStorage.value;
  if (!textStrings || !textStrings.textStrings || !textStrings.textStrings.length) {
    return structuredClone(DEFAULT_TEXT_STRINGS);
  }
  // Entries saved before Justify existed won't have it yet - including ones
  // saved with the short-lived boolean "Center" checkbox this replaced,
  // which never shipped as a release so isn't worth its  migration path.
  textStrings.textStrings.forEach((entry) => {
    if (!TEXT_JUSTIFY_OPTIONS.includes(entry.justify)) entry.justify = DEFAULT_TEXT_JUSTIFY;
    // Entries saved before "Wrap to line 2" existed won't have this field -
    // defaults to off, matching every message's  pre-existing single-row
    // behavior exactly (see encodeTextMessageLines in
    // generators/bbasic/text-minikernel.js). Vue.set, not a plain
    // assignment: `entry` here is very often the SAME object useLocalStorage
    // has already made reactive (see hooks/storage.js's shared, memoized
    // ref) from an EXISTING saved project's JSON, which never had this key
    // at all - Vue 2's reactivity can't detect a brand new property added to
    // an already-observed object via plain assignment (the classic "Vue
    // cannot detect property addition" caveat), so TextEditor.vue's
    // ":counter" binding (which reads entry.wrapToLine2) silently never
    // updated on toggle - confirmed as a real reported bug ("it should
    // update the character count without selecting another text card").
    // Vue.set is safe here even when `entry` isn't reactive yet (a brand
    // new project's freshly-cloned DEFAULT_TEXT_STRINGS, still plain JS at
    // this point) - it just falls back to a plain assignment in that case.
    if (typeof entry.wrapToLine2 !== 'boolean') Vue.set(entry, 'wrapToLine2', false);
    // The SpeakJet words the AtariVox says for the message instead of what the rules make of its text (empty: the rules).
    if (typeof entry.speech !== 'string') Vue.set(entry, 'speech', '');
  });
  // The project's pronunciations (see utils/speakjet-text.js).
  if (typeof textStrings.pronunciations !== 'string') Vue.set(textStrings, 'pronunciations', '');
  // The words of the dictionary files imported on the Vox tab: a line for each, WORD = SpeakJet words (see utils/speakjet-dictionary.js).
  if (typeof textStrings.dictionary !== 'string') Vue.set(textStrings, 'dictionary', '');
  // The message the play button of a voice speaks (Vox tab).
  if (typeof textStrings.voicePreview !== 'string' || textStrings.voicePreview === FIRST_VOICE_PREVIEW) Vue.set(textStrings, 'voicePreview', DEFAULT_VOICE_PREVIEW);
  // The voices (they are picked by the speech blocks, not by the messages): there is always at least one.
  if (!Array.isArray(textStrings.voices) || !textStrings.voices.length) Vue.set(textStrings, 'voices', [newVoice(DEFAULT_VOICE_ID, 'Default')]);
  textStrings.voices.forEach((voice, index) => {
    if (!Number.isFinite(Number(voice.id))) Vue.set(voice, 'id', index + 1);
    if (typeof voice.name !== 'string') Vue.set(voice, 'name', `Voice ${voice.id}`);
    VOICE_CONTROLS.forEach((control) => {
      if (voice[control] !== voiceControlValue(voice, control)) Vue.set(voice, control, voiceControlValue(voice, control));
    });
  });

  return textStrings;
};

// Read the text strings afresh rather than through the module level storage:
// that is a computed over localStorage, which is not reactive, so it caches
// the first value it ever read and would keep serving stale names.
export const buildTextStringOptions = () => {
  try {
    const data = processTextStringsStorageDefaults(useTextStringsStorage());
    if (!data.textStrings.length) return [['(none defined - add one on the Text tab)', '0']];
    return data.textStrings.map(({id, name}) => [name || `Unnamed ${id}`, `${id}`]);
  } catch (e) {
    console.error('Failed to list text string options', e);
    return [['Error', '0']];
  }
};

cardOptions('text', buildTextStringOptions);

// Looks up one stored text string by id, or null if it can't be found (e.g.
// a block still references one that was since deleted).
export const findTextStringById = (id) => {
  try {
    const data = processTextStringsStorageDefaults(useTextStringsStorage());
    return data.textStrings.find((entry) => `${entry.id}` === `${id}`) || null;
  } catch (e) {
    console.error('Failed to load text string', e);
    return null;
  }
};

// Every stored text string, sorted by its  permanent id - NOT the order
// shown on the Text tab (see TextEditor.vue's  drag-reorder, which only
// ever touches display order, reading state.textStrings directly rather
// than through this function). "Show text with ID"'s runtime number counts
// positions in THIS id-sorted order (see generators/bbasic/
// text-minikernel.js, both for the compiled data table's  row order and
// namedMessagePosition's lookup), so a raw compile-time reference
// (dropdown) and a runtime one (a variable holding a typed-in number)
// always agree on which message a given position means, and neither one
// shifts just because a card got dragged to a new spot in the editor.
export const listTextStrings = () => {
  try {
    return processTextStringsStorageDefaults(useTextStringsStorage())
        .textStrings.slice().sort((a, b) => a.id - b.id);
  } catch (e) {
    console.error('Failed to list text strings', e);
    return [];
  }
};

// The messages the code being built can show (ids as strings), or null for every message: set by the generator's init (see
// generators/bbasic.js). A block that picks a message by a number (its place in the list of every message, from 1) adds the messages of
// the places it can pick; null when one can pick any.
let builtTextStringIds = null;
export const setBuiltTextStringIds = (ids) => {
  builtTextStringIds = ids ? new Set([...ids].map(String)) : null;
};

// The messages as they are built: the ones some block or title text card shows, in the same order as listTextStrings (the Text tab and
// the dropdowns still see every message).
export const listTextStringsForBuild = () => {
  const entries = listTextStrings();
  return builtTextStringIds ? entries.filter((entry) => builtTextStringIds.has(String(entry.id))) : entries;
};
// Whether the build leaves messages out (then a message's place in the list of every message is not its position among the built ones).
export const isTextListFiltered = () => !!builtTextStringIds;
// The number of places a block that picks a message by a number can name: 0 (the blank row) and one for each message.
export const textPlaceCount = () => listTextStrings().length + 1;
// The position among the built messages (from 1; 0 the blank row) of the message at a place of the list of every message (0 when it is not built).
export const builtPositionOfPlace = (place) => {
  const entry = place > 0 ? listTextStrings()[place - 1] : null;
  if (!entry) return 0;
  const index = listTextStringsForBuild().findIndex((candidate) => String(candidate.id) === String(entry.id));
  return index === -1 ? 0 : index + 1;
};
// A list in the order of the built messages (its first item the blank row's) as one for every place, the blank row's item for a place whose
// message is not built: what a table read by a number holds.
export const byTextPlace = (list) => Array.from({length: textPlaceCount()}, (_, place) => list[builtPositionOfPlace(place)] ?? list[0]);
