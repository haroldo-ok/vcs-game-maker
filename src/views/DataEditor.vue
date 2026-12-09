<template>
  <div>
    <v-card class="editor-container" :ripple="false" :style="{'--sticky-toolbar-offset': `${folderToolbarHeight}px`}" @click="deselectCard">
      <v-card-title>Data</v-card-title>
      <v-card-text class="tab-intro-section">
        <p class="v-messages theme--light v-messages__message data-intro-paragraph">
          Define read-only lookup tables here (0-255 byte values each), then read them at
          runtime with the "Data table ID at index" block - useful for anything indexed by a
          runtime variable, like per-scene stats or animation lookups. Each value can be typed
          as plain decimal, binary, or hex, or toggled to a color/background/animation/sound/
          song/text/data table picker instead for convenience - the byte actually stored is the same
          either way.
        </p>

        <!-- Acts on whichever card is currently selected (selectedTable) -
             same "shared toolbar, not one copy per card" pattern as
             GraphicEditorToolbar.vue's activeEditor and MusicEditor.vue's
             activeSong(). Always rendered, buttons disabled rather than the
             whole bar hidden when nothing's selected - a real reported case
             of hiding it outright being wrong ("the toolbar isn't showing
             until a card is open, that's incorrect"), and matches
             GraphicEditorToolbar.vue's behaviour exactly (that bar never
             hides itself either, just disables each tool while
             !activeEditor). @click.stop for the same reason
             GraphicEditorToolbar.vue's root div has it: .editor-container's
             "click anywhere to deselect" handler would otherwise fire on
             every click in here too, deselecting the very card these tools
             are supposed to act on. -->
        <!-- The folders are pinned above the toolbar (which sticks just under them), as on the Sprite, Sound and Text tabs. -->
        <div ref="folderToolbar" class="data-folder-toolbar" :class="{'folder-toolbar-pinned': folderToolbarPinned}">
          <card-folder-bar
            :folders="foldersOf()"
            :current="openFolderId()"
            root-label="Data"
            noun="table"
            :accept="draggingCardIndex !== null"
            @update:current="openFolder"
            @change="refresh"
            @add-folder="handleAddFolder"
            @delete-folder="handleDeleteFolder"
            @drop-cards="handleDropCards"
          />
        </div>
        <div
          class="data-toolbar"
          :class="{'data-toolbar-scrolled': isDataToolbarScrolled}"
          @click.stop
        >
          <div class="data-toolbar-row">
            <pixel-grid-toggle
              v-model="dataColumns"
              icon="mdi-view-column"
              tall
              title-on="Show the tables in one column"
              title-off="Show the tables in several columns"
            />
            <v-divider class="data-toolbar-divider data-toolbar-outer-divider" vertical />
            <v-btn
              icon
              small
              :title="UNDO_TITLE"
              class="data-flat-icon-btn data-icon-btn-size"
              :disabled="!(selectedTable && canUndoTable(selectedTable)) && !reorderCanUndo"
              @click="() => handleUndoTable(selectedTable)"
            >
              <v-icon>mdi-undo</v-icon>
            </v-btn>
            <v-btn
              icon
              small
              :title="REDO_TITLE"
              class="data-flat-icon-btn data-icon-btn-size"
              :disabled="!(selectedTable && canRedoTable(selectedTable)) && !reorderCanRedo"
              @click="() => handleRedoTable(selectedTable)"
            >
              <v-icon>mdi-redo</v-icon>
            </v-btn>
            <v-divider class="data-toolbar-divider" vertical />
            <v-btn
              icon
              small
              title="Export to .CSV"
              class="data-flat-icon-btn data-icon-btn-size"
              :disabled="!selectedTable"
              @click="() => handleExportCsv(selectedTable)"
            >
              <v-icon>mdi-export</v-icon>
            </v-btn>
            <v-btn
              icon
              small
              title="Import from .CSV"
              class="data-flat-icon-btn data-icon-btn-size"
              :disabled="!selectedTable"
              @click="() => handleImportCsv(selectedTable)"
            >
              <v-icon>mdi-import</v-icon>
            </v-btn>
            <v-divider class="data-toolbar-divider" vertical />
            <v-btn
              icon
              small
              title="Duplicate this table"
              class="data-flat-icon-btn data-icon-btn-size"
              :disabled="!selectedTable"
              @click="() => handleDuplicateTable(selectedTable)"
            >
              <v-icon>mdi-content-duplicate</v-icon>
            </v-btn>
            <v-btn
              icon
              small
              title="Copy this table's contents (values, columns, value formats, and value notes)"
              class="data-flat-icon-btn data-icon-btn-size"
              :disabled="!selectedTable"
              @click="() => handleCopyTable(selectedTable)"
            >
              <v-icon>mdi-content-copy</v-icon>
            </v-btn>
            <v-btn
              icon
              small
              :disabled="!selectedTable || !copiedTableData"
              title="Paste copied contents onto this table"
              class="data-flat-icon-btn data-icon-btn-size"
              @click="() => handlePasteTable(selectedTable)"
            >
              <v-icon>mdi-content-paste</v-icon>
            </v-btn>
          </div>
          <v-divider class="data-divider" />
        </div>

        <v-list class="data-list" :class="{'data-list--single-column': !dataColumns}">
          <v-list-item class="entry-list-item" v-for="{card: table, index} in visibleEntries()" v-bind:key="table.id">
            <v-list-item-content>
              <v-card
                outlined
                :ripple="false"
                class="data-card"
                :class="[dragCardClass(index), {'data-card-selected': selectedCardIds.includes(table.id)}]"
                v-on="dragTargetListeners(index)"
                @click.stop="(event) => handleCardClick(table, event)"
              >
                <div
                  class="data-drag-handle"
                  title="Drag to reorder"
                  v-bind="dragAttrs(index)"
                  v-on="cardHandleListeners(index)"
                />
                <v-btn
                  :title="isCollapsed(table) ? 'Expand this table' : 'Collapse this table'"
                  icon
                  small
                  absolute
                  top
                  left
                  class="data-collapse-btn"
                  @click="() => toggleCollapsed(table)"
                >
                  <v-icon>{{ isCollapsed(table) ? 'mdi-chevron-down' : 'mdi-chevron-up' }}</v-icon>
                </v-btn>
                <div class="data-id-badge">ID:{{ table.id }}<graphic-bytes :measured="measuredGraphicBytes.data[table.id]" :graphic="table"
                  :estimate="dataTableBytesEstimate(table)" what="table" :estimate-title="DATA_BYTES_ESTIMATE_TITLE" /></div>

                <div class="data-toolbar-top-right">
                  <confirm-delete-menu
                    v-if="state.dataTables.length > 1"
                    :title="deleteQuestion(table.id, 'table')"
                    :selected="table.id === selectedCardId && selectedCardIds.includes(table.id)"
                    :activator-title="deleteQuestion(table.id, 'table').replace('?', '')"
                    icon-btn-class="data-icon-btn-size"
                    @confirm="handleDeleteTable(table)"
                  />
                </div>

                <v-card-text class="data-name-section">
                  <div class="data-name-row">
                    <v-text-field
                      class="data-name-field"
                      label="Table name"
                      v-model="table.name"
                      @focus="() => handleClearSelectedValue(table)"
                      @change="handleChildChange"
                    />
                    <v-text-field
                      :value="tableColumns(table)"
                      @input="(v) => handleColumnsInput(table, v)"
                      @change="() => handleColumnsChange(table)"
                      @focus="() => handleClearSelectedValue(table)"
                      type="number"
                      min="1"
                      :max="maxColumns"
                      dense
                      hide-details
                      label="Columns"
                      title="The most value fields to show per row before wrapping to a new one - fewer show automatically if the window's too narrow to fit this many at a legible width"
                      class="data-columns-field"
                    />
                  </div>
                </v-card-text>

                <v-card-text v-if="!isCollapsed(table)" class="data-notes-section">
                  <v-textarea
                    :value="noteText(table)"
                    @input="(v) => handleNotesInput(table, v)"
                    @change="handleChildChange"
                    :label="noteLabel(table)"
                    title="Shows the note for the value cell you last clicked (outlined in blue below); with no cell selected it is a note for the whole table"
                    outlined
                    rows="2"
                    hide-details
                    class="data-notes-field"
                  />
                </v-card-text>

                <v-card-text v-if="!isCollapsed(table)" class="data-values-section">
                  <div class="data-caption-row">
                    <div class="data-caption">
                      {{ table.values.length }} / {{ maxValues }} values (0-255 each)
                    </div>
                  </div>

                  <div class="data-values" :style="{gridTemplateColumns:
                    `repeat(auto-fit, minmax(max(calc((100% - ${tableColumns(table) - 1 + DATA_VALUES_EXTRA_SLACK_PX}px) / ${tableColumns(table)}), ${DATA_VALUE_CELL_MIN_PX}px), 1fr))`}">
                    <div
                      v-for="(value, index) in table.values"
                      v-bind:key="index"
                      class="data-value-row"
                      :class="[valueDragClass(table, index), {'data-value-row-selected': noteTargetIndex(table) === index}]"
                      v-on="valueRowListeners(table, index)"
                      @click="() => handleSelectValue(table, index)"
                    >
                      <span
                        class="data-value-index"
                        :class="{'data-value-index-has-note': hasValueNote(table, index)}"
                        draggable="true"
                        :title="valueIndexTitle(table, index)"
                        v-on="valueHandleListeners(table, index)"
                        @click.stop="() => handleToggleSelectValue(table, index)"
                      >{{ index }}</span>
                      <color-swatch-picker
                        v-if="valueFormat(table, index) === 'color'"
                        class="data-value-color-picker"
                        :value="table.values[index]"
                        :allow-clear="false"
                        title="Click to change this value's color"
                        @input="(byte) => handleColorValueInput(table, index, byte)"
                      />
                      <v-select
                        v-else-if="dropdownOptionsFor(valueFormat(table, index))"
                        :value="table.values[index]"
                        :items="dropdownOptionsFor(valueFormat(table, index)).value"
                        item-text="text"
                        item-value="value"
                        dense
                        hide-details
                        class="data-value-field data-value-dropdown-select"
                        @change="(value) => handleDropdownValueInput(table, index, value)"
                        @focus="() => handleSelectValue(table, index)"
                      />
                      <v-text-field
                        v-else
                        :value="displayValue(table, index)"
                        @input="(v) => handleValueInput(table, index, v)"
                        :type="valueFormat(table, index) === 'dec' ? 'number' : 'text'"
                        :min="valueFormat(table, index) === 'dec' ? 0 : undefined"
                        :max="valueFormat(table, index) === 'dec' ? 255 : undefined"
                        :maxlength="valueFormat(table, index) === 'bin' ? 8 : valueFormat(table, index) === 'hex' ? 2 : undefined"
                        dense
                        hide-details
                        @change="() => handleValueChange(table, index)"
                        @focus="() => handleSelectValue(table, index)"
                        class="data-value-field"
                        :class="{'data-value-field-binary': valueFormat(table, index) !== 'dec'}"
                      />
                      <v-menu offset-y content-class="data-format-menu">
                        <template v-slot:activator="{on, attrs}">
                          <v-btn
                            icon
                            :title="`${FORMAT_LABELS[valueFormat(table, index)]} entry - click to choose another`"
                            class="data-format-toggle-btn data-flat-icon-btn"
                            v-bind="attrs"
                            v-on="on"
                          >
                            <v-icon
                              size="22"
                              :class="{
                                'data-format-icon-background': valueFormat(table, index) === 'background',
                                'data-format-icon-titlescreen': valueFormat(table, index) === 'titlescreen',
                                'data-format-icon-player0': valueFormat(table, index) === 'player0',
                                'data-format-icon-sound': valueFormat(table, index) === 'sound',
                                'data-format-icon-text': valueFormat(table, index) === 'text',
                              }"
                            >{{ FORMAT_ICONS[valueFormat(table, index)] }}</v-icon>
                          </v-btn>
                        </template>
                        <v-list dense>
                          <v-list-item
                            v-for="format in FORMAT_CYCLE"
                            :key="format"
                            :input-value="valueFormat(table, index) === format"
                            @click="() => setValueFormat(table, index, format)"
                          >
                            <v-list-item-icon>
                              <v-icon>{{ FORMAT_ICONS[format] }}</v-icon>
                            </v-list-item-icon>
                            <v-list-item-title>{{ FORMAT_LABELS[format] }}</v-list-item-title>
                          </v-list-item>
                        </v-list>
                      </v-menu>
                      <v-btn
                        icon
                        small
                        title="Remove this value"
                        :disabled="table.values.length <= 1"
                        @click="() => handleDeleteValue(table, index)"
                      >
                        <v-icon small>mdi-close</v-icon>
                      </v-btn>
                    </div>
                  </div>

                  <v-btn
                    text
                    small
                    class="plain-btn"
                    title="Removes the value cell last clicked into, or the table's last value if none has been"
                    :disabled="table.values.length <= 1"
                    @click="() => handleSubtractValue(table)"
                  >
                    <v-icon left small>mdi-minus</v-icon>
                    Subtract value
                  </v-btn>
                  <v-btn
                    text
                    small
                    class="plain-btn"
                    :disabled="table.values.length >= maxValues"
                    @click="() => handleAddValue(table)"
                  >
                    <v-icon left small>mdi-plus</v-icon>
                    Add value
                  </v-btn>
                </v-card-text>
              </v-card>
            </v-list-item-content>
          </v-list-item>
        </v-list>
      </v-card-text>
    </v-card>

    <v-btn
      class="add-data-button"
      color="primary"
      title="Add data table"
      dark
      absolute
      right
      fab
      @click="handleAddTable"
    >
      <v-icon>mdi-plus</v-icon>
    </v-btn>
  </div>
</template>
<script>
import {computed, defineComponent, getCurrentInstance, onBeforeUnmount, onMounted, ref} from '@vue/composition-api';
import {watchDeep} from '../hooks/watch-deep';
import {max} from 'lodash';
import {saveAs} from 'file-saver';

import {useCollapsedIds} from '../hooks/collapse';
import {insertCardAfter, remapKeyed, removeCards} from '../utils/card-refs';
import {recordReorder, sameItems} from '../hooks/reorder-history';
import {newestSteps} from '../hooks/undo-limit';
import {canRedoReorder, canUndoReorder, noteEdit, settleEdits, tryRedoReorder, tryUndoReorder} from '../hooks/reorder-history';
import {useDragReorder, CSS_CLASS_DRAGGING} from '../hooks/drag-reorder';
import {useCardFolders} from '../hooks/card-folders';
import CardFolderBar from '../components/CardFolderBar.vue';
import {useCardSelection} from '../hooks/card-selection';
import {useBackgroundsStorage, useDataTablesStorage, usePlayerAnimationsStorage,
  useSoundEffectsStorage, useSongsStorage, useTextStringsStorage, useTitleScreenStorage,
  useDataColumnsStorage} from '../hooks/project';
import {DEFAULT_DATA_TABLES, DEFAULT_DATA_TABLE_COLUMNS, MAX_DATA_TABLE_VALUES,
  processDataTablesStorageDefaults} from '../blocks/data';
import {processBackgroundStorageDefaults} from '../blocks/background';
import {processPlayerAnimationsStorageDefaults} from '../generators/bbasic/sprites';
import {processSoundEffectsStorageDefaults} from '../blocks/soundfx';
import {processSongsStorageDefaults} from '../blocks/music';
import {processTextStringsStorageDefaults} from '../blocks/text-strings';
import {processTitleScreenStorageDefaults} from '../blocks/titlescreen';
import {getDateInfix} from '../utils/date';
import {openFileDialog} from '../utils/file';
import ColorSwatchPicker from '../components/ColorSwatchPicker.vue';
import PixelGridToggle from '../components/PixelGridToggle.vue';
import ConfirmDeleteMenu from '../components/ConfirmDeleteMenu.vue';
import GraphicBytes from '../components/GraphicBytes.vue';
import {dataTableBytesEstimate, DATA_BYTES_ESTIMATE_TITLE, useMeasuredGraphicBytes} from '../utils/graphic-bytes';
import {REDO_TITLE, UNDO_TITLE, undoRedoKind} from '../utils/undo-hotkey';

// A data table is just a flat array of 0-255 bytes (see blocks/data.js), so
// its CSV form is a single row of comma-separated integers - no header, no
// columns, matching the table's  in-memory shape exactly.
const valueToCsvNumber = (value) => Math.min(255, Math.max(0, Math.round(value)));

// Purely a UI display cap (see table.columns/tableColumns) - past this many,
// each value field would need to shrink well past being usably clickable to
// keep them all fitting on screen without horizontal scrolling.
const MAX_DATA_TABLE_COLUMNS_DISPLAY = 8;

// The narrowest a single value cell (index label + field + format toggle +
// delete button) can get before it stops being usable - matches
// .data-value-field's  min-width (46px) plus its neighbors/gaps/padding,
// with a little headroom. Used as the grid's  auto-fit floor (see
// .data-values' inline gridTemplateColumns below): each column's
// minimum width is max(its fair share at the table's  Columns setting,
// this floor) - on a wide enough window, "fair share" is already bigger
// than this floor, so auto-fit still lands on exactly Columns tracks
// (nothing else fits, since each one's already sized to fill its  equal
// share); once the window's too narrow for that fair share to clear this
// floor, this floor wins instead, and auto-fit settles on however many
// FEWER columns actually fit at that width, wrapping the rest onto
// additional rows - never letting any cell (not just however many happen
// to overflow the last row) get squeezed narrower than this.
// min() instead of max() here was tried first and was actually backwards:
// on a wide window, "fair share at Columns" is the LARGER number, so min()
// picked this floor instead - a value smaller than fair share, which let
// auto-fit fit MORE than Columns-many tracks into a wide row and only
// wrapped whatever didn't divide evenly onto its  final row, confirmed
// directly as the cause of a real "only the last cell wraps oddly" bug.
// "Fair share" itself is calc((100% - (Columns-1)*1px) / Columns), not a
// plain 100%/Columns - a plain percentage split leaves NO room for the
// (Columns-1) 1px column-gaps between tracks (see .data-values'
// column-gap), so Columns tracks at exactly 100%/Columns each need
// (Columns-1)px MORE than the container actually has once gaps are added
// in - auto-fit correctly (if confusingly) responds by dropping to
// Columns-1 tracks instead. Confirmed directly: Columns set to 2/3/8
// rendered as 1/2/7 actual columns, always exactly one short, until this
// calc() started subtracting the gap total before dividing.
// DATA_VALUES_EXTRA_SLACK_PX below folds in the SAME reasoning for two more
// things this original fix didn't yet account for: .data-values'  1px
// border on each side (2px total, inside the same 100% this percentage is
// measured against), and ordinary floating-point rounding in the percentage
// division itself (100%/3, .../7, etc. don't divide evenly) - either one on
// its  can still tip an exact-fit row back into the same "one column
// short" symptom this comment already fixed once, just by a sub-pixel
// margin this time rather than a whole gap's worth. Reproduced directly:
// Columns tracks still rendering as Columns-1 at specific window widths
// even with the gap subtraction above already in place.
const DATA_VALUES_EXTRA_SLACK_PX = 3;
const DATA_VALUE_CELL_MIN_PX = 120;

// Module-scope (not a ref inside setup()) - same reasoning as
// BackgroundEditor.vue's  copiedBackgroundData/copiedBackgroundRowColors:
// keeps the clipboard alive across navigating away from and back to this
// tab (Vue Router destroys and recreates this component each time).
const copiedTableData = ref(null);

export default defineComponent({
  components: {CardFolderBar, ColorSwatchPicker, ConfirmDeleteMenu, GraphicBytes, PixelGridToggle},
  setup() {
    const dataTablesStorage = useDataTablesStorage();
    const dataColumns = useDataColumnsStorage();
    const backgroundsStorage = useBackgroundsStorage();
    // {text, value} pairs for the 'background' format's dropdown (see
    // valueFormat/FORMAT_CYCLE below) - same {id, name} source
    // blocks/background.js's  buildBackgroundOptions reads for the
    // Blockly "Background:" field dropdown, just as a plain reactive
    // computed instead of a FieldDropdown options-generator function.
    const backgroundOptions = computed(() =>
      processBackgroundStorageDefaults(backgroundsStorage).backgrounds
          .map(({id, name}) => ({text: name || `Unnamed ${id}`, value: id})));
    const playerAnimationsStorage = usePlayerAnimationsStorage();
    // Same {text, value} shape as backgroundOptions above, but the VALUE is
    // each animation's  INDEX in the shared pool, not an id - matching
    // blocks/sprites.js's  buildAnimationOptions exactly (see its
    // comment: the generated code dispatches on "player0animation = N"
    // against the animation's position in the list, not any stored id, so
    // that's what a data table value needs to hold too for this to mean
    // anything once read back by a Data block). Both hardware players share
    // the exact same list (see hooks/project.js's
    // usePlayerAnimationsStorage), so a cell has just the one "Sprite
    // animation" format (stored as 'player0'; valueFormat below maps the
    // older 'player1' to it).
    const playerOptions = computed(() =>
      processPlayerAnimationsStorageDefaults(playerAnimationsStorage).animations
          .map((animation, index) => ({text: animation.name || `Unnamed ${index + 1}`, value: index})));
    // Same {id, name} -> {text, value} shape as backgroundOptions - sound
    // effects/songs/text strings are all referenced by their  stored id
    // (not a list position, unlike player animations above), matching
    // buildSoundEffectOptions/buildSongOptions/buildTextStringOptions'
    // dropdowns in blocks/soundfx.js, blocks/music.js, and
    // blocks/text-strings.js respectively.
    const soundEffectsStorage = useSoundEffectsStorage();
    const soundOptions = computed(() =>
      processSoundEffectsStorageDefaults(soundEffectsStorage).soundEffects
          .map(({id, name}) => ({text: name || `Unnamed ${id}`, value: id})));
    const songsStorage = useSongsStorage();
    const musicOptions = computed(() =>
      processSongsStorageDefaults(songsStorage).songs
          .map(({id, name}) => ({text: name || `Unnamed ${id}`, value: id})));
    // Data tables are referenced by their stored id too, like the Data blocks' table dropdown
    // (blocks/data.js's buildDataTableOptions).
    const dataTableOptions = computed(() =>
      state.value.dataTables.map(({id, name}) => ({text: name || `Unnamed ${id}`, value: Number(id)})));
    const textStringsStorage = useTextStringsStorage();
    // Under a heading for each folder of the Text tab they are in (the folders in the order of their list, a folder inside another named with
    // the one it is in, "Outer / Inner"); the messages at the top level first, with no heading. A message whose folder is gone is at the top level.
    const textOptions = computed(() => {
      const data = processTextStringsStorageDefaults(textStringsStorage);
      const folders = Array.isArray(data.folders) ? data.folders : [];
      const byId = new Map(folders.map((folder) => [folder.id, folder]));
      const pathOf = (folder) => {
        const names = [];
        for (let at = folder, guard = 0; at && guard < 64; at = byId.get(at.parent), guard++) names.unshift(at.name || 'Folder');
        return names.join(' / ');
      };
      const option = ({id, name}) => ({text: name || `Unnamed ${id}`, value: id});
      const folderOf = (text) => (byId.has(text.folder) ? text.folder : null);
      const items = data.textStrings.filter((text) => folderOf(text) === null).map(option);
      folders.forEach((folder) => {
        const inside = data.textStrings.filter((text) => folderOf(text) === folder.id);
        if (inside.length) items.push({header: pathOf(folder)}, ...inside.map(option));
      });
      return items;
    });
    // Title screens are referenced by their stored id, like the "Draw title
    // screen" block's dropdown (blocks/titlescreen.js).
    const titleScreenStorage = useTitleScreenStorage();
    const titleScreenOptions = computed(() =>
      processTitleScreenStorageDefaults(titleScreenStorage).screens
          .map(({id, name}) => ({text: name || `Title Screen ${id}`, value: id})));
    // Purely a visual "which card am I looking at" marker - same
    // selectCard/selectedCardId/deselectCard pattern as MusicEditor.vue's
    // song cards and SoundFXEditor.vue/TextEditor.vue's  cards (see
    // MusicEditor.vue's  comment for the full reasoning): plain local
    // component state, not persisted, not wired into anything else.
    // Shift+click selects a range, Ctrl/Cmd+click adds or removes a card (see hooks/card-selection.js): deleting or
    // dragging one of several selected cards does it to all of them.
    const selectedCardId = ref(null);
    const {selectedCardIds, selectCard, deselectCard, idsToDelete, deleteQuestion, remapIds: remapSelectedIds} =
      useCardSelection(
          () => visibleEntries().map(({card}) => card.id), selectedCardId);
    // The indices, in the whole list, of the selected cards (dragging one of them moves them all).
    const getSelectedFullIndices = () => state.value.dataTables
        .map((table, index) => (selectedCardIds.value.includes(table.id) ? index : -1)).filter((index) => index >= 0);
    // The table the shared toolbar below acts on - whichever card is
    // currently selected, same pattern as MusicEditor.vue's activeSong()
    // and GraphicEditorToolbar.vue's activeEditor driving each toolbar.
    const selectedTable = computed(() =>
      state.value.dataTables.find(({id}) => id === selectedCardId.value) || null);

    const state = computed({
      get() {
        try {
          return processDataTablesStorageDefaults(dataTablesStorage);
        } catch (e) {
          console.error('Error loading data tables from local storage', e);
          return DEFAULT_DATA_TABLES;
        }
      },

      set(newState) {
        dataTablesStorage.value = newState;
      },
    });

    const handleChildChange = () => {
      state.value = state.value;
    };

    // Every card starts collapsed on every visit to this tab (see
    // collapseAll's  comment in hooks/collapse.js), not just ones never
    // expanded before.
    const {isCollapsed, toggleCollapsed, collapseAll, remapIds: remapCollapsedIds} = useCollapsedIds('data', true);
    collapseAll();

    // Undo/redo for a whole table's  content (name/columns/values/
    // valueFormats - everything but its id), one stack pair per table id -
    // same shape as MusicEditor.vue's  pattern undo/redo
    // (patternUndoStacks/patternRedoStacks/patternLastSnapshot), scoped to a
    // whole table here (rather than just a few fiddly-to-drag fields, the
    // way SoundFXEditor.vue's  envelope undo/redo narrows to just
    // Attack/Decay/Sustain/Release) since every field on a table - a typo'd
    // name, an accidental Columns change, a batch CSV import gone wrong - is
    // equally easy to want to step back from here.
    const DATA_HISTORY_KEYS = ['name', 'columns', 'values', 'valueFormats', 'notes', 'valueNotes'];
    const snapshotTable = (table) => JSON.stringify(
        DATA_HISTORY_KEYS.reduce((acc, key) => {
          acc[key] = table[key]; return acc;
        }, {}));
    const tableUndoStacks = ref({});
    const tableRedoStacks = ref({});
    const tableLastSnapshot = {};
    // Seeded once, synchronously, for every table already on disk when this
    // component mounts - same reasoning as MusicEditor.vue's  identical
    // seeding loop: without this, the reactive watcher below (which only
    // ever fires AFTER a mutation has already happened) would have no true
    // pre-edit baseline to offer the very first edit's  Undo.
    state.value.dataTables.forEach((table) => {
      tableLastSnapshot[table.id] = snapshotTable(table);
    });
    // Debounced (not one push per keystroke) - typing a table name or
    // repeatedly toggling a value's format fires this watcher many times in
    // a row, and coalescing those into one undo step per PAUSE in editing
    // (not one per underlying mutation) matches how a typical undo history
    // actually reads to a user - same 500ms debounce MusicEditor.vue/
    // SoundFXEditor.vue's  history watchers already use.
    let tableHistoryDebounce = null;
    watchDeep(() => state.value.dataTables, () => {
      clearTimeout(tableHistoryDebounce);
      tableHistoryDebounce = setTimeout(() => {
        state.value.dataTables.forEach((table) => {
          const snapshot = snapshotTable(table);
          const last = tableLastSnapshot[table.id];
          if (last !== undefined && last !== snapshot) {
            const stack = tableUndoStacks.value[table.id] || [];
            noteEdit();
            tableUndoStacks.value = {...tableUndoStacks.value, [table.id]: newestSteps([...stack, last])};
            // A fresh edit invalidates whatever redo history existed from an
            // earlier undo - same convention as any standard undo/redo stack.
            if ((tableRedoStacks.value[table.id] || []).length) {
              tableRedoStacks.value = {...tableRedoStacks.value, [table.id]: []};
            }
          }
          tableLastSnapshot[table.id] = snapshot;
        });
      }, 500);
    });

    const applyTableSnapshot = (table, snapshotJson) => {
      const data = JSON.parse(snapshotJson);
      table.name = data.name;
      // $set for columns/valueFormats - same reason as handleColumnsInput's
      // comment above: a table snapshotted before either field existed
      // can't pick up a brand new property through a plain assignment, Vue 2
      // never notices it.
      instance.proxy.$set(table, 'columns', data.columns);
      table.values = data.values;
      instance.proxy.$set(table, 'valueFormats', data.valueFormats);
      // Same $set reasoning - a table snapshotted before this field existed.
      instance.proxy.$set(table, 'notes', data.notes);
      instance.proxy.$set(table, 'valueNotes', data.valueNotes);
      // Written directly (not through the watcher above) so restoring a
      // snapshot is never itself mistaken for a new edit worth recording.
      tableLastSnapshot[table.id] = snapshotJson;
      handleChildChange();
      instance.proxy.$forceUpdate();
    };
    const canUndoTable = (table) => (tableUndoStacks.value[table.id] || []).length > 0;
    const canRedoTable = (table) => (tableRedoStacks.value[table.id] || []).length > 0;
    const reorderCanUndo = computed(() => canUndoReorder());
    const reorderCanRedo = computed(() => canRedoReorder());
    const handleUndoTable = (table) => {
      if (tryUndoReorder()) return;
      if (!table) return;
      const stack = tableUndoStacks.value[table.id] || [];
      if (!stack.length) return;
      const redoStack = tableRedoStacks.value[table.id] || [];
      tableRedoStacks.value = {...tableRedoStacks.value, [table.id]: newestSteps([...redoStack, snapshotTable(table)])};
      tableUndoStacks.value = {...tableUndoStacks.value, [table.id]: stack.slice(0, -1)};
      applyTableSnapshot(table, stack[stack.length - 1]);
      settleEdits();
    };
    const handleRedoTable = (table) => {
      if (tryRedoReorder()) return;
      if (!table) return;
      const stack = tableRedoStacks.value[table.id] || [];
      if (!stack.length) return;
      const undoStack = tableUndoStacks.value[table.id] || [];
      tableUndoStacks.value = {...tableUndoStacks.value, [table.id]: newestSteps([...undoStack, snapshotTable(table)])};
      tableRedoStacks.value = {...tableRedoStacks.value, [table.id]: stack.slice(0, -1)};
      applyTableSnapshot(table, stack[stack.length - 1]);
    };

    // The tables are numbered by their place (see utils/card-refs.js): after a move, a delete or a copy each keeps what it holds by
    // number (undo history, the value selected, collapsed, selected), under its new number.
    const renumbered = (idMap) => {
      remapSelectedIds(idMap);
      remapCollapsedIds(idMap);
      tableUndoStacks.value = remapKeyed(tableUndoStacks.value, idMap);
      tableRedoStacks.value = remapKeyed(tableRedoStacks.value, idMap);
      const snapshots = remapKeyed(tableLastSnapshot, idMap);
      Object.keys(tableLastSnapshot).forEach((key) => delete tableLastSnapshot[key]);
      Object.assign(tableLastSnapshot, snapshots);
      selectedValueIndex.value = remapKeyed(selectedValueIndex.value, idMap);
    };

    // Card reordering (see hooks/drag-reorder.js and TextEditor.vue/
    // SoundFXEditor.vue/MusicEditor.vue's  uses of this same hook): the tables get the numbers of their new places, and the blocks
    // and data table cells that name a table follow.
    const {dragAttrs, dragCardClass, dragHandleListeners, dragTargetListeners: rawDragTargetListeners} =
      useDragReorder(
          () => state.value.dataTables,
          (items) => {
            state.value.dataTables = items;
            handleChildChange();
          },
          getSelectedFullIndices,
          {renumber: {kind: 'datatable', onRenumbered: renumbered}},
      );

    const instance = getCurrentInstance();

    // How tall the pinned folders are: the toolbar of the tables sticks under them, not behind them.
    const folderToolbar = ref(null);
    const folderToolbarHeight = ref(0);
    // Whether the folders are pinned at the top of the tab (scrolled): they get room above them then.
    const folderToolbarPinned = ref(false);
    let pinnedContainer = null;
    const updatePinned = () => {
      const element = folderToolbar.value;
      if (!element || !pinnedContainer) return;
      folderToolbarPinned.value = element.getBoundingClientRect().top <= pinnedContainer.getBoundingClientRect().top + 1;
      // (Pinned, it has more room above, so it is taller: the toolbar under it sticks after that.)
      folderToolbarHeight.value = pinnedHeight(element);
    };
    // (One pixel less than it is, rounded down: the toolbar under it overlaps its edge instead of leaving a gap that shows what is behind.)
    const pinnedHeight = (element) => Math.max(0, Math.floor(element.getBoundingClientRect().height) - 1);
    let folderToolbarObserver = null;
    onMounted(() => {
      const element = folderToolbar.value;
      if (!element) return;
      folderToolbarHeight.value = pinnedHeight(element);
      pinnedContainer = element.closest('.editor-container');
      if (pinnedContainer) {
        pinnedContainer.addEventListener('scroll', updatePinned);
        updatePinned();
      }
      if (typeof ResizeObserver !== 'undefined') {
        folderToolbarObserver = new ResizeObserver(() => {
          folderToolbarHeight.value = pinnedHeight(element);
        });
        folderToolbarObserver.observe(element, {box: 'border-box'});
      }
    });
    onBeforeUnmount(() => {
      if (folderToolbarObserver) folderToolbarObserver.disconnect();
      if (pinnedContainer) pinnedContainer.removeEventListener('scroll', updatePinned);
    });

    // Folders for the cards (see hooks/card-folders.js and components/CardFolderBar.vue): the tables keep their numbers and their place in the
    // one list, a folder is only for looking after them. The folders are `folders` of the storage, the folder a table is in its `folder`.
    const foldersOf = () => {
      const data = state.value;
      if (!Array.isArray(data.folders)) data.folders = [];
      return data.folders;
    };
    const refresh = () => {
      handleChildChange();
      instance.proxy.$forceUpdate();
    };
    const {openFolderId, visibleEntries, openFolder, newCardFolder, handleAddFolder, handleDeleteFolder, draggingCardIndex, wrapHandleListeners,
      handleDropCards} = useCardFolders({
      getCards: () => state.value.dataTables,
      getFolders: foldersOf,
      setFolders: (folders) => {
        state.value.folders = folders;
      },
      refresh,
      getSelectedIndices: getSelectedFullIndices,
      deselectCard,
      tab: 'data',
    });
    const cardHandleListeners = wrapHandleListeners(dragHandleListeners);

    // Same "growing padding + a bottom border once actually scrolled"
    // treatment as GraphicEditorToolbar.vue's .graphic-editor-toolbar/
    // isScrolled and MusicEditor.vue's .music-toolbar/
    // isMusicToolbarScrolled (Composition API version, same reasoning as
    // that file's comment on why this searches for .editor-container
    // rather than reading $el directly).
    const isDataToolbarScrolled = ref(false);
    let dataToolbarScrollContainer = null;
    const handleDataToolbarScroll = (event) => {
      isDataToolbarScrolled.value = event.target.scrollTop > 0;
    };
    onMounted(() => {
      dataToolbarScrollContainer = instance.proxy.$el.querySelector('.editor-container');
      if (dataToolbarScrollContainer) {
        dataToolbarScrollContainer.addEventListener('scroll', handleDataToolbarScroll);
      }
    });
    const handleHistoryHotkey = (event) => {
      const history = undoRedoKind(event);
      const table = selectedTable.value;
      if (!history) return;
      const can = history === 'undo' ?
        reorderCanUndo.value || (table && canUndoTable(table)) :
        reorderCanRedo.value || (table && canRedoTable(table));
      if (can) {
        event.preventDefault();
        (history === 'undo' ? handleUndoTable : handleRedoTable)(table);
      }
    };
    onMounted(() => window.addEventListener('keydown', handleHistoryHotkey));
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', handleHistoryHotkey);
      if (dataToolbarScrollContainer) {
        dataToolbarScrollContainer.removeEventListener('scroll', handleDataToolbarScroll);
      }
    });

    const handleAddTable = () => {
      const dataTables = state.value.dataTables;
      const maxId = max(dataTables.map((o) => o.id)) || 0;
      const newTable = {
        id: maxId + 1,
        ...newCardFolder(),
        name: `Table ${maxId + 1}`,
        values: [0],
        columns: DEFAULT_DATA_TABLE_COLUMNS,
      };

      state.value.dataTables.push(newTable);

      handleChildChange();
      instance.proxy.$forceUpdate();
    };

    const handleDeleteTable = (table) => {
      // (At least one table is kept: the ids are of the cards listed, so the whole list is counted here.)
      let doomed = idsToDelete(table.id);
      if (doomed.length >= state.value.dataTables.length) doomed = doomed.slice(1);
      const {remaining, idMap} = removeCards('datatable', state.value.dataTables, doomed);
      state.value.dataTables = remaining;
      if (idMap) renumbered(idMap);
      if (doomed.length > 1) deselectCard();
      handleChildChange();
      instance.proxy.$forceUpdate();
    };

    // Inserted right after the source table (not just appended to the end)
    // so the copy shows up exactly where a user would expect it, next to
    // the table they just duplicated - matches handleDuplicatePattern's
    // placement convention in MusicEditor.vue. structuredClone (not a
    // shallow spread) since values/columns are the table's  real data,
    // not just a reference the copy should keep sharing with the original.
    const handleDuplicateTable = (table) => {
      const newTable = {
        ...structuredClone(table),
        name: `${table.name || 'Table'} copy`,
      };
      const idMap = insertCardAfter('datatable', state.value.dataTables, table, newTable);
      if (idMap) renumbered(idMap);
      handleChildChange();
      instance.proxy.$forceUpdate();
    };

    // Copy/paste the full contents (values/columns/valueFormats/per-value notes) of one
    // table onto a DIFFERENT existing one - unlike handleDuplicateTable
    // above (which always creates a brand new table), this overwrites
    // whatever table you paste it onto, id/name left alone, same "copy the
    // real content, not the identity" split BackgroundEditor.vue's
    // handleCopyBackground/handlePasteBackground already establishes for an
    // identical copy-onto-an-existing-entry use case.
    const handleCopyTable = (table) => {
      copiedTableData.value = {
        columns: structuredClone(table.columns),
        values: structuredClone(table.values),
        valueFormats: structuredClone(table.valueFormats || null),
        valueNotes: structuredClone(table.valueNotes || null),
      };
    };
    // $set (not plain assignment) for columns/valueFormats - same reason as
    // handleColumnsInput's  comment just below: a table saved before
    // either field existed can't pick up a brand new property through a
    // plain assignment, Vue 2 never notices it. values is already always a
    // real property on every table (see DEFAULT_DATA_TABLES/
    // processDataTablesStorageDefaults in blocks/data.js), so a plain
    // reassignment of it is fine.
    const handlePasteTable = (table) => {
      if (!copiedTableData.value) return;
      table.values = structuredClone(copiedTableData.value.values);
      instance.proxy.$set(table, 'columns', structuredClone(copiedTableData.value.columns));
      instance.proxy.$set(table, 'valueFormats', structuredClone(copiedTableData.value.valueFormats));
      instance.proxy.$set(table, 'valueNotes', structuredClone(copiedTableData.value.valueNotes));
      handleChildChange();
      instance.proxy.$forceUpdate();
    };

    // Falls back to the shared default for a table saved before this feature
    // existed (no "columns" of its  yet) - same reasoning as
    // buildSongOptions/DEFAULT_FADE_LENGTH elsewhere in this app.
    const tableColumns = (table) => {
      const value = Number(table.columns);
      return Number.isInteger(value) && value >= 1 ? Math.min(value, MAX_DATA_TABLE_COLUMNS_DISPLAY) :
        DEFAULT_DATA_TABLE_COLUMNS;
    };

    // Plain assignment (table.columns = ...) doesn't work for a table saved
    // before this feature existed - Vue 2 can't detect a brand new property
    // being added to an already-reactive object that way, so the grid's
    // :style binding (which reads table.columns via tableColumns above)
    // never re-evaluates. $set (same fix every other structural change in
    // this file already uses - see handleAddValue/handleDeleteValue/
    // handleAddTable) plus $forceUpdate is what actually makes the change
    // visible immediately, confirmed directly as the cause of "changing the
    // Columns field doesn't update the table."
    const handleColumnsInput = (table, rawValue) => {
      instance.proxy.$set(table, 'columns', rawValue);
      instance.proxy.$forceUpdate();
    };

    // $set - same reasoning as handleColumnsInput above: a table saved before
    // this field existed can't pick up a brand new property through a plain
    // assignment, Vue 2 never notices it.
    // The notes field is for whichever value cell is selected (see
    // selectedValueIndex) and for the whole table when none is: the table's
    // note is table.notes, a cell's note is table.valueNotes[index].
    // valueNotes is rewritten as a whole array (not one index set on a
    // possibly-missing/short array), so a new note never leaves holes that
    // would be saved as null.
    const handleNotesInput = (table, rawValue) => {
      const index = noteTargetIndex(table);
      if (index === null) {
        instance.proxy.$set(table, 'notes', rawValue);
        return;
      }
      const notes = table.values.map((_, i) => (table.valueNotes && table.valueNotes[i]) || '');
      notes[index] = rawValue;
      instance.proxy.$set(table, 'valueNotes', notes);
    };
    const noteText = (table) => {
      const index = noteTargetIndex(table);
      return index === null ? (table.notes || '') : ((table.valueNotes && table.valueNotes[index]) || '');
    };
    const noteLabel = (table) => {
      const index = noteTargetIndex(table);
      return index === null ? 'Table notes' : `Note for value ${index}`;
    };
    const hasValueNote = (table, index) => !!(table.valueNotes && table.valueNotes[index]);
    const valueIndexTitle = (table, index) => hasValueNote(table, index) ?
      `Note: ${table.valueNotes[index]} (click to select, drag to reorder)` :
      'Click to select this value, drag to reorder';

    const handleColumnsChange = (table) => {
      const value = Number(table.columns);
      const clamped = Number.isFinite(value) && value >= 1 ?
        Math.min(Math.round(value), MAX_DATA_TABLE_COLUMNS_DISPLAY) : DEFAULT_DATA_TABLE_COLUMNS;
      instance.proxy.$set(table, 'columns', clamped);
      handleChildChange();
      instance.proxy.$forceUpdate();
    };

    const handleAddValue = (table) => {
      if (table.values.length >= MAX_DATA_TABLE_VALUES) return;
      table.values.push(0);
      handleChildChange();
      instance.proxy.$forceUpdate();
    };

    const handleDeleteValue = (table, index) => {
      if (table.values.length <= 1) return;
      table.values.splice(index, 1);
      // Kept aligned with values above - same reasoning as the drag-reorder
      // drop handler's  identical splice.
      if (table.valueFormats) table.valueFormats.splice(index, 1);
      if (table.valueNotes) table.valueNotes.splice(index, 1);
      handleChildChange();
      instance.proxy.$forceUpdate();
    };

    // Which value cell (by index) was last clicked into, per table (keyed by
    // table.id, a page-local UI-only concern, not project data) - what the
    // "- Subtract value" button below deletes, so it acts on whichever cell
    // the user was just working with rather than always the last one. Set
    // on focus (see the value field's @focus in the template) - simply
    // clicking into a field to edit it is enough to "select" it here, no
    // separate selection affordance needed.
    const selectedValueIndex = ref({});
    const handleSelectValue = (table, index) => {
      instance.proxy.$set(selectedValueIndex.value, table.id, index);
    };
    // The cell the notes field is showing/editing and the one outlined in the
    // grid: the selected one, if it still exists, otherwise none (the notes
    // field is then the whole table's).
    const noteTargetIndex = (table) => {
      const selected = selectedValueIndex.value[table.id];
      return Number.isInteger(selected) && selected >= 0 && selected < table.values.length ? selected : null;
    };
    // A click on the card selects it (for the toolbar) and, unless it landed
    // on a value cell or in the notes field, lets go of the selected value
    // cell, so the notes field goes back to the whole table's note.
    const handleCardClick = (table, event) => {
      selectCard(table.id, event);
      const target = event && event.target;
      if (!(target && target.closest && target.closest('.data-value-row, .data-notes-section'))) {
        handleClearSelectedValue(table);
      }
    };
    const handleClearSelectedValue = (table) => {
      if (table.id in selectedValueIndex.value) instance.proxy.$delete(selectedValueIndex.value, table.id);
    };
    // Clicking the selected cell's number again lets go of it.
    const handleToggleSelectValue = (table, index) => {
      if (noteTargetIndex(table) === index) handleClearSelectedValue(table);
      else handleSelectValue(table, index);
    };
    // Deletes whichever cell was last focused in THIS table (see
    // selectedValueIndex above), or the table's  last value if nothing's
    // been focused yet (or the previously-selected index no longer exists -
    // e.g. it was already removed some other way) - reuses handleDeleteValue
    // itself, so this shares its exact same "never delete the last
    // remaining value" guard and valueFormats bookkeeping.
    const handleSubtractValue = (table) => {
      const selected = selectedValueIndex.value[table.id];
      const index = Number.isInteger(selected) && selected < table.values.length ?
        selected : table.values.length - 1;
      handleDeleteValue(table, index);
    };

    const handleValueChange = (table, index) => {
      const value = Number(table.values[index]);
      table.values[index] = Number.isFinite(value) ? Math.min(255, Math.max(0, Math.round(value))) : 0;
      handleChildChange();
    };

    // Per-value display/entry format - 'dec' (default, including any table
    // saved before this existed), 'bin' (an 8-digit 0/1 string), or 'hex' (a
    // 2-digit 0-F string). Purely a UI/generator-output concern: the
    // underlying value (table.values[index]) is always the same 0-255 number
    // either way, this only changes how it's typed/shown and which literal
    // form generateDataTables (bbasic.js) emits for it - confirmed directly
    // that batari Basic's "data" statement accepts a plain %-prefixed
    // binary literal mixed freely with decimal ones in the same table
    // (compiled a real ROM with both in one row before building this); $-
    // prefixed hex literals are DASM's  standard numeric-literal syntax
    // (the same one math_number's  hex support already relies on - see
    // generators/bbasic/math.js), so the same "data" statement accepts those
    // too.
    // mdi-binary doesn't actually exist in this app's bundled MDI icon set
    // (confirmed directly - it rendered as a blank glyph) - these three use
    // the same "boxed letter" icon language as the Music tab's Mute/Solo
    // toggles instead (mdi-alpha-*-box), which does exist.
    // 'color' reuses the same TIA color BYTE convention as every other color
    // picker in this app (see utils/palette.js's  comment) - the stored
    // value is still a plain 0-255 number, this only swaps the text field
    // for a ColorSwatchPicker (see the template) and skips straight to a
    // valid byte on click rather than typing digits.
    // 'background' is the same idea applied to a background's  numeric id
    // (see backgroundOptions above and blocks/background.js's
    // buildBackgroundOptions, which this reads the exact same {id, name}
    // list from) - a dropdown of every background in the project instead of
    // a color swatch, storing whichever id is picked.
    // 'player0' is the same idea as 'background', applied to the sprite
    // animation list (see playerOptions above) - stores whichever animation
    // INDEX is picked.
    const FORMAT_CYCLE = ['dec', 'bin', 'hex', 'color', 'titlescreen', 'player0', 'background',
      'sound', 'music', 'text', 'datatable'];
    const FORMAT_ICONS = {
      dec: 'mdi-alpha-d-box', bin: 'mdi-alpha-b-box', hex: 'mdi-alpha-h-box', color: 'mdi-palette', titlescreen: 'mdi-image-frame',
      background: 'mdi-map', player0: 'mdi-human-handsup',
      sound: 'mdi-waveform', music: 'mdi-music-note', text: 'mdi-card-text-outline',
      datatable: 'mdi-table',
    };
    // The name of each entry mode, as listed in the cell's mode menu.
    const FORMAT_LABELS = {
      dec: 'Decimal',
      bin: 'Binary (8-bit)',
      hex: 'Hex',
      color: 'Color swatch',
      background: 'Background',
      titlescreen: 'Title screen',
      player0: 'Sprite animation',
      sound: 'Sound effect',
      music: 'Song',
      text: 'Text string',
      datatable: 'Data table',
    };
    const valueFormat = (table, index) => {
      const format = (table.valueFormats && table.valueFormats[index]) || 'dec';
      return format === 'player1' ? 'player0' : format;
    };
    // $set (not plain assignment) for the same reason handleColumnsInput's
    // comment gives - valueFormats doesn't exist at all on a table saved
    // before this feature existed, and Vue 2 can't detect a brand new
    // property being added to an already-reactive object any other way.
    // Which dropdown-backed format each of these three shares - keyed here
    // once so setValueFormat's  defaulting below (and
    // dropdownOptionsFor, used by the template) don't have to repeat the
    // same three-way branch.
    const DROPDOWN_OPTIONS_BY_FORMAT = {
      background: backgroundOptions,
      titlescreen: titleScreenOptions,
      player0: playerOptions,
      sound: soundOptions,
      music: musicOptions,
      text: textOptions,
      datatable: dataTableOptions,
    };
    const dropdownOptionsFor = (format) => DROPDOWN_OPTIONS_BY_FORMAT[format];
    const setValueFormat = (table, index, next) => {
      if (valueFormat(table, index) === next) return;
      if (!table.valueFormats) instance.proxy.$set(table, 'valueFormats', []);
      instance.proxy.$set(table.valueFormats, index, next);
      // Whatever this cell's value happened to be before (a decimal digit,
      // a color byte, ...) is unlikely to also be a valid option in
      // whichever dropdown it's about to switch to - defaults to that
      // dropdown's first entry instead of leaving it on a value nothing in
      // its  options actually matches (which Vuetify's  v-select just
      // renders blank). Left alone if the value already IS a real option
      // (e.g. toggling away from 'background' and back), so a deliberate
      // choice isn't clobbered.
      // (The first option, not a heading of the list: see textOptions.)
      const options = dropdownOptionsFor(next);
      const choices = options ? options.value.filter((option) => !option.header) : [];
      if (choices.length && !choices.some((option) => option.value === table.values[index])) {
        instance.proxy.$set(table.values, index, choices[0].value);
      }
      handleChildChange();
      instance.proxy.$forceUpdate();
    };

    // What the value field itself actually displays - a plain decimal
    // number, or that same number's  8-digit binary/2-digit hex form,
    // per valueFormat above.
    const displayValue = (table, index) => {
      const raw = Number(table.values[index]) || 0;
      const clamped = Math.min(255, Math.max(0, Math.round(raw)));
      const format = valueFormat(table, index);
      if (format === 'bin') return clamped.toString(2).padStart(8, '0');
      if (format === 'hex') return clamped.toString(16).padStart(2, '0').toUpperCase();
      return clamped;
    };

    // Parses whatever the field's  current format expects - lenient the
    // same way handleValueChange already is (a stray non-numeric/non-binary/
    // non-hex entry falls back to 0 rather than rejecting the keystroke
    // outright), since this fires on every keystroke (see the template's
    // @input), not just on blur/change.
    const handleValueInput = (table, index, rawInput) => {
      const format = valueFormat(table, index);
      if (format === 'bin') {
        // Strips anything that isn't a literal 0/1 (a pasted "0b..." prefix,
        // stray whitespace, etc.) before parsing, and caps at 8 digits (a
        // 9th+ digit would silently overflow a byte) - maxlength on the
        // field itself (see the template) already stops most of this at
        // input time, this is the belt-and-suspenders parse-time guard.
        const bits = String(rawInput).replace(/[^01]/g, '').slice(0, 8);
        instance.proxy.$set(table.values, index, bits ? parseInt(bits, 2) : 0);
      } else if (format === 'hex') {
        // Same belt-and-suspenders shape as binary above - strips anything
        // that isn't 0-9/A-F (a pasted "0x"/"$" prefix, stray whitespace,
        // lowercase letters) and caps at 2 digits (a byte's  max).
        const digits = String(rawInput).replace(/[^0-9a-fA-F]/g, '').slice(0, 2);
        instance.proxy.$set(table.values, index, digits ? parseInt(digits, 16) : 0);
      } else {
        const value = Number(rawInput);
        instance.proxy.$set(table.values, index, Number.isFinite(value) ? value : 0);
      }
    };

    // ColorSwatchPicker's @input already hands back a valid TIA color
    // byte (an even 0-254 number, see utils/palette.js) picked straight from
    // the palette grid - no parsing/clamping needed the way the typed
    // formats above need, this can go straight into the table.
    const handleColorValueInput = (table, index, byte) => {
      instance.proxy.$set(table.values, index, byte);
      handleValueChange(table, index);
    };

    // Same shape as handleColorValueInput above - shared by all three
    // dropdown-backed formats (background/player0/titlescreen, see the
    // template), whose v-select already hands back a valid id/index
    // straight from its  options list, so no parsing is needed here
    // either.
    const handleDropdownValueInput = (table, index, value) => {
      instance.proxy.$set(table.values, index, value);
      handleValueChange(table, index);
    };

    // Drag-and-drop reordering for one table's  value fields - not built
    // on hooks/drag-reorder.js's  useDragReorder (already used above for
    // reordering whole TABLES), since that hook's draggedIndex/dragOverIndex
    // refs assume exactly one reorderable list exists at a time. Every table
    // on this tab has its independent values array, so the dragged/
    // drag-over state here is keyed by table id as well as index, to keep
    // dragging a value in one table from being misread as a drag-over hit
    // in a different table's identically-indexed value - same reasoning
    // MusicEditor.vue's  sequenceChipListeners already documents for its
    // near-identical per-song drag state. [index] (not the value itself) is
    // the drag handle, not the whole row - matches this file's
    // .data-drag-handle convention for table cards, and keeps the number
    // field's  click-and-drag text selection working.
    const draggedValue = ref(null);
    // Wraps each of the table CARD's  drop-target handlers (not just
    // conditionally swapping the whole listeners object the way a naive
    // guard might) so the real "is a value drag in progress" check happens
    // synchronously at the moment an event actually fires, not only after
    // Vue's (batched, async) re-render has had a chance to re-evaluate
    // this v-on binding. Confirmed directly as a real bug otherwise, the
    // exact same class MusicEditor.vue's  dragTargetListeners wrapper
    // documents for its identical chip-vs-card conflict: dragging a value
    // sets draggedValue synchronously, but the browser can still dispatch a
    // dragover (or even drop) on the table CARD before Vue's next tick
    // actually detaches its old listeners, since HTML5 drag events aren't
    // batched the way Vue's  reactivity is - letting the card's
    // reorder highlight/drop briefly fire mid-value-drag despite
    // stopPropagation on the value row's  handlers (stopPropagation only
    // stops BUBBLED events from reaching the card, not a dragover the
    // browser dispatches DIRECTLY on the card whenever the pointer crosses
    // any part of its  bounding box that isn't precisely covered by a
    // child's  listener, e.g. the gaps between value cells).
    const dragTargetListeners = (index) => {
      const raw = rawDragTargetListeners(index);
      const guarded = {};
      Object.keys(raw).forEach((eventName) => {
        guarded[eventName] = (event) => {
          if (draggedValue.value) return;
          raw[eventName](event);
        };
      });
      return guarded;
    };
    // {tableId, index, side} - side is 'before' or 'after', which HALF of
    // cell `index` the pointer is currently over (see dragOverSideFor
    // below). Unlike a single-column list (see hooks/drag-reorder.js's
    // top-border convention), this grid wraps into multiple COLUMNS per
    // row, so the meaningful drop-target edge is left/right (which cell
    // this lands before/after in reading order), not top/bottom.
    const dragOverValue = ref(null);
    const isValueDragging = (table, index) =>
      !!draggedValue.value && draggedValue.value.tableId === table.id && draggedValue.value.index === index;
    const isValueDragOver = (table, index) =>
      !!dragOverValue.value && dragOverValue.value.tableId === table.id && dragOverValue.value.index === index &&
      !isValueDragging(table, index);
    const valueDragOverSide = (table, index) =>
      isValueDragOver(table, index) ? dragOverValue.value.side : null;
    const valueDragClass = (table, index) => ({
      [CSS_CLASS_DRAGGING]: isValueDragging(table, index),
      'data-value-drag-over-before': valueDragOverSide(table, index) === 'before',
      'data-value-drag-over-after': valueDragOverSide(table, index) === 'after',
    });
    // Left half of the cell's  bounding box means "insert before it",
    // right half means "insert after it" - same halfway-point convention
    // MusicEditor.vue's  dragOverSideFor uses for its horizontal
    // sequence chip list.
    const dragOverSideFor = (event) => {
      const rect = event.currentTarget.getBoundingClientRect();
      return (event.clientX - rect.left) < rect.width / 2 ? 'before' : 'after';
    };
    const valueHandleListeners = (table, index) => ({
      dragstart: (event) => {
        // Stops this drag from ALSO being seen by the table card's
        // dragTargetListeners (see dragAttrs/dragHandleListeners above,
        // bound to the whole .data-card every value row sits inside) -
        // without this, dragging a value would also trigger the CARD's
        // "drag a table here" reorder highlight, since it has no way to
        // tell a bubbled value-drag apart from an actual table-card drag.
        event.stopPropagation();
        draggedValue.value = {tableId: table.id, index};
        event.dataTransfer.effectAllowed = 'move';
        // Same Firefox requirement as hooks/drag-reorder.js's
        // dragHandleListeners - the value itself is never read back.
        event.dataTransfer.setData('text/plain', String(index));
      },
      dragend: (event) => {
        event.stopPropagation();
        draggedValue.value = null;
        dragOverValue.value = null;
      },
    });
    const valueRowListeners = (table, index) => ({
      dragover: (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        const side = dragOverSideFor(event);
        const current = dragOverValue.value;
        if (!current || current.tableId !== table.id || current.index !== index || current.side !== side) {
          dragOverValue.value = {tableId: table.id, index, side};
        }
      },
      dragleave: (event) => {
        event.stopPropagation();
        if (event.currentTarget.contains(event.relatedTarget)) return;
        if (isValueDragOver(table, index) || isValueDragging(table, index)) dragOverValue.value = null;
      },
      drop: (event) => {
        event.preventDefault();
        event.stopPropagation();
        const from = draggedValue.value;
        draggedValue.value = null;
        dragOverValue.value = null;
        if (!from || from.tableId !== table.id || from.index === index) return;
        // Computed fresh off the actual drop event's  pointer position
        // (not read back off dragOverValue) so the drop always matches
        // exactly what the highlight it lands on last showed - see
        // MusicEditor.vue's  sequenceChipListeners drop handler for the
        // identical reasoning.
        const side = dragOverSideFor(event);
        let insertAt = side === 'after' ? index + 1 : index;
        if (from.index < insertAt) insertAt--;
        if (insertAt === from.index) return;
        const valuesBefore = {
          values: table.values.slice(),
          valueFormats: table.valueFormats ? table.valueFormats.slice() : null,
          valueNotes: table.valueNotes ? table.valueNotes.slice() : null,
        };
        const values = table.values.slice();
        const [moved] = values.splice(from.index, 1);
        values.splice(insertAt, 0, moved);
        table.values = values;
        // Kept aligned with the reordered values above - without this, a
        // reordered value would silently pick up whatever format (decimal/
        // binary) used to belong to a DIFFERENT value now sitting at its old
        // index, rather than following the value it's actually attached to.
        if (table.valueFormats) {
          const formats = table.valueFormats.slice();
          const [movedFormat] = formats.splice(from.index, 1);
          formats.splice(insertAt, 0, movedFormat);
          table.valueFormats = formats;
        }
        // Notes follow their values too.
        if (table.valueNotes) {
          const notes = table.valueNotes.slice();
          const [movedNote] = notes.splice(from.index, 1);
          notes.splice(insertAt, 0, movedNote);
          table.valueNotes = notes;
        }
        handleChildChange();
        const valuesAfter = {
          values: table.values.slice(),
          valueFormats: table.valueFormats ? table.valueFormats.slice() : null,
          valueNotes: table.valueNotes ? table.valueNotes.slice() : null,
        };
        const restore = (saved) => {
          Object.keys(saved).forEach((key) => {
            if (saved[key]) table[key] = saved[key].slice();
          });
          handleChildChange();
        };
        recordReorder({
          undo: () => restore(valuesBefore),
          redo: () => restore(valuesAfter),
          isCurrent: () => sameItems(table.values, valuesAfter.values),
        });
      },
    });

    const handleExportCsv = (table) => {
      const csv = table.values.map(valueToCsvNumber).join(',') + '\n';
      const blob = new Blob([csv], {type: 'text/csv'});
      const filename = (table.name || `table-${table.id}`).replace(/[^A-Za-z0-9]+/g, '_');
      saveAs(blob, `${filename}-${getDateInfix()}.csv`);
    };

    const handleImportCsv = (table) => {
      openFileDialog('.csv,text/csv')
          .then((file) => file.text())
          .then((text) => {
            // Lenient the same way handleValueChange is: a stray non-numeric
            // cell becomes 0 rather than aborting the whole import, since a
            // single bad value shouldn't force the user to fix the file
            // externally and re-import from scratch.
            const values = text.split(/[,\s]+/)
                .map((cell) => cell.trim())
                .filter((cell) => cell.length > 0)
                .slice(0, MAX_DATA_TABLE_VALUES)
                .map((cell) => {
                  const value = Number(cell);
                  return Number.isFinite(value) ? valueToCsvNumber(value) : 0;
                });
            if (!values.length) return;
            table.values = values;
            // Notes stay with their index; any past the new end are dropped.
            if (table.valueNotes) instance.proxy.$set(table, 'valueNotes', table.valueNotes.slice(0, values.length));
            handleChildChange();
            instance.proxy.$forceUpdate();
          })
          .catch((e) => console.error('Failed to import CSV', e));
    };

    // The ROM bytes of each table (see utils/graphic-bytes.js), beside its ID.
    const measuredGraphicBytes = useMeasuredGraphicBytes();
    return {
      measuredGraphicBytes, dataTableBytesEstimate, DATA_BYTES_ESTIMATE_TITLE,
      dataColumns,
      selectedCardId, selectedCardIds, selectCard, deselectCard, deleteQuestion, selectedTable, isDataToolbarScrolled,
      state, handleChildChange, handleAddTable, handleDeleteTable, handleDuplicateTable,
      copiedTableData, handleCopyTable, handlePasteTable,
      handleAddValue, handleDeleteValue, handleValueChange, handleSelectValue, handleSubtractValue,
      noteTargetIndex, handleCardClick, handleClearSelectedValue, handleToggleSelectValue, noteText, noteLabel, hasValueNote,
      valueIndexTitle,
      valueFormat, setValueFormat, displayValue, handleValueInput, handleColorValueInput,
      handleDropdownValueInput, dropdownOptionsFor,
      FORMAT_ICONS, FORMAT_LABELS, FORMAT_CYCLE,
      handleExportCsv, handleImportCsv,
      tableColumns, handleColumnsInput, handleColumnsChange, handleNotesInput,
      isCollapsed, toggleCollapsed,
      canUndoTable, canRedoTable, handleUndoTable, handleRedoTable, reorderCanUndo, reorderCanRedo, UNDO_TITLE, REDO_TITLE,
      maxValues: MAX_DATA_TABLE_VALUES,
      DATA_VALUE_CELL_MIN_PX,
      DATA_VALUES_EXTRA_SLACK_PX,
      maxColumns: MAX_DATA_TABLE_COLUMNS_DISPLAY,
      dragAttrs, dragCardClass, dragHandleListeners, dragTargetListeners,
      visibleEntries, foldersOf, openFolderId, openFolder, refresh, handleAddFolder, handleDeleteFolder, handleDropCards, draggingCardIndex,
      cardHandleListeners, folderToolbar, folderToolbarHeight, folderToolbarPinned,
      valueDragClass, valueHandleListeners, valueRowListeners,
    };
  },
});
</script>
<style scoped>
.editor-container {
  position: absolute;
  overflow: auto;
  top: 0;
  bottom: 0;
  width: 100%;
}

/* v-list-item's  default 0 16px padding stacks on top of v-card-text's,
   pushing the data table card in further than the Score tab's, which sits
   directly in a v-card-text with no list-item wrapper. Zeroing both sides
   (not just left, as this used to) keeps the card's right edge from sitting
   16px further in than its left edge. */
.entry-list-item {
  padding-left: 0;
  padding-right: 0;
}

/* Same fix, and matching 8px/12px values, as BackgroundEditor.vue's
   .background-list/.entry-list-item rules - v-list-item__content's default
   12px top/bottom padding was adding extra space between cards beyond
   anything explicitly set (there was no explicit gap here at all before),
   so this tab's card spacing didn't match the Background tab's.
   margin-top puts back the space above the FIRST card that zeroing
   v-list-item__content's padding would otherwise have also removed.
   Multi-column grid by default now (see the "Columns" switch above, same
   SoundFXEditor.vue/TextEditor.vue .soundfx-list/.text-list pattern) -
   .data-list--single-column below switches back to one full-width column,
   for a table with enough columns that squeezing it into a grid
   cell would cramp it. */
.data-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: 8px;
  /* 4px, not the 12px this used to be - matches GraphicEditorToolbar.vue's
     measured 4px gap below its toolbar exactly, now that .data-toolbar
     no longer uses a negative margin-bottom to reach that same number (see
     that comment for why that was wrong - this is the safe way to
     close the same gap instead, since it reduces this element's margin
     rather than pulling the sticky bar above it down over this one's top
     edge). */
  margin-top: 4px;
  /* Grid items stretch to fill their row's height by default (same fix as
     SoundFXEditor.vue's .soundfx-list) - a collapsed card next to an
     expanded one (or just a shorter table next to a longer one) in the
     same row would otherwise stretch tall to match it, instead of sitting
     flush at the top like its content actually sizes to. */
  align-items: start;
}

/* Single full-width column instead of the grid .data-list defaults to (see
   that rule's comment) - toggled via the "Columns" switch above. No
   max-width on .data-card either way (see its comment) - a table with
   many columns needs the full width of whichever container it lands in,
   single column or grid cell, to keep them all visible without shrinking
   each one down too far. */
.data-list--single-column {
  display: flex;
  flex-direction: column;
}

/* Same reasoning as SoundFXEditor.vue's  identical rule - Vuetify's
   v-list-item (.entry-list-item) doesn't stretch to its flex container's
   full width by itself, leaving .data-card's width: 100% only filling
   100% of that un-stretched item instead of the whole row. */
.data-list--single-column .entry-list-item {
  width: 100%;
}

/* overflow: visible added alongside the padding reset (see MusicEditor.vue's
   identical fix) - stops this element's default "overflow: hidden" from
   clipping a selected card's 2px outline - min-width: 0 has to come
   with it (same comment there for the full explanation): overflow: visible
   silently undoes a flex item's default 0 min-width, letting it refuse
   to shrink below its widest content (a wide table) instead of the
   tab's width. */
.entry-list-item >>> .v-list-item__content {
  padding: 0;
  overflow: visible;
  min-width: 0;
}

/* No max-width (used to cap at 640px) - a table with many columns needs the
   full width of the data area to keep them all visible at once without
   shrinking each one down too far (see .data-values/.data-value-field). */
.data-card {
  position: relative;
  width: 100%;
}

/* Same reasoning/placement as TextEditor.vue's .text-drag-handle (see
   hooks/drag-reorder.js's comment) - only this top strip is actually
   draggable, so click-and-drag still selects text everywhere else in the
   card. */
.data-drag-handle {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 32px;
  cursor: grab;
}

/* Same two classes/reasoning as hooks/drag-reorder.js's  comment and
   TextEditor.vue's identical rules (its first use of this hook). */
.drag-reorder-dragging {
  opacity: 0.4;
}

.drag-reorder-over {
  border-top: 3px solid var(--v-primary-base, #1976d2) !important;
}

/* Same placement/style as the Text tab's "ID: N" badge (TextEditor.vue's
   .text-id-badge) - data tables are referenced by this same numeric id
   (see dataTableSymbolName in blocks/data.js). Shifted right to clear
   .data-collapse-btn, which sits in the same row to its left. */
.data-id-badge {
  position: absolute;
  top: 10px;
  left: 32px;
  font-size: 0.75rem;
  font-family: monospace;
  opacity: 0.6;
}

/* Same top-edge fix as .data-delete-btn, positioned at the opposite corner -
   a smaller top offset than .data-delete-btn's, since this one has to line
   up against .data-id-badge's text baseline right next to it, not just
   sit inside the card. */
.data-collapse-btn {
  top: 2px !important;
  left: 4px !important;
  box-shadow: none !important;
}

/* Same 20px reserved below the badge as the SoundFX tab's
   .soundfx-name-field - was 12px, visibly tighter than that reference
   spacing once actually compared side by side. */
.data-name-field {
  margin-top: 20px;
  flex: 1 1 auto;
}

/* Columns sits on the SAME row as Table name (rather than down with the
   values grid it actually controls) - keeps the card's header
   compact, and matches .data-caption-row's flex-end alignment so
   both fields' input boxes line up evenly regardless of Table name's
   floated label pushing it taller. */
.data-name-row {
  display: flex;
  align-items: flex-end;
  gap: 16px;
}

/* Split from the rest of the card's content (data-values-section) so the
   name field can stay visible while collapsed - v-card-text's default
   padding-bottom would otherwise open a gap between them that the original,
   single v-card-text never had. */
.data-name-section {
  padding-bottom: 0;
  /* 20px under the name when the card is collapsed (and the notes below are pulled up by the same amount) */
  margin-bottom: -3px;
}

/* Same top/bottom padding removal as .data-name-section/.data-values-section
   above - without it, this section's default v-card-text padding stacks
   on top of .data-name-section's already-zeroed bottom, reopening the same
   gap that fix closed. */
.data-notes-section {
  padding-top: 0;
  padding-bottom: 8px;
  /* 32px under the name: the note box is outlined, and its label sits on its top edge, so it needs more room under the name than the
     20px of the other cards' fields (asked 2026-11-29: it was too close) */
  margin-top: -5px;
}

/* No margin above/below the field itself (Vuetify's  default input
   spacing) - lets the zeroed section padding above/below actually bring the
   field close to the name row and the values grid instead of leaving its
   gaps on both sides. */
.data-notes-field {
  margin-top: 0;
  margin-bottom: 0;
}

.data-values-section {
  padding-top: 0;
}

/* Same visual treatment/sticky behaviour as GraphicEditorToolbar.vue's
   .graphic-editor-toolbar and MusicEditor.vue's .music-toolbar (that
   component itself isn't reused here - it's built entirely around a
   PixelEditor instance's tools, nothing this tab has - but the visual
   treatment is copied so it reads as the same kind of toolbar). Sticks to
   the top of the tab's scrolling ancestor (.editor-container) as the card
   list scrolls past underneath it. */
/* The folders stay at the top of the tab when it scrolls, across its full width like the toolbars of the other tabs (the tab's 16px of padding is
   cancelled and put back); the toolbar of the tables sticks just under them. */
.data-folder-toolbar {
  position: sticky;
  top: 0;
  z-index: 3;
  background-color: #fff;
  /* Close under the intro text while it is not pinned (the toolbar under it no longer has this margin). */
  margin-top: -10px;
  margin-left: -16px;
  margin-right: -16px;
  /* 2px above the folders (in padding: a margin of the bar would run into the negative margin above), so they are as far under the label of the tab as
     the toolbar of the Playfield tab is. */
  padding: 2px 16px 0;
  --toolbar-bleed: 16px;
}

.data-folder-toolbar >>> .card-folder-bar {
  margin-top: 0;
}

/* Room above the folders when they are pinned: as far from the top of the tab as the Text tab's are. Not before, so they are as far under the label
   of the tab as the toolbar of the Playfield tab is. */
.data-folder-toolbar.folder-toolbar-pinned {
  padding-top: 10px;
}

/* As far from the line of the folders to the icons under it as from the icons to the line under them: the room is in the padding of the toolbar
   under the folders, not a margin between the two (a margin let what scrolls behind show between them while they are pinned). */
.data-folder-toolbar + .data-toolbar {
  padding-top: 8px;
}
/* Pinned: the toolbar overlaps the folders by a pixel, so it has that pixel more above the icons: as far above them as below. */
.data-folder-toolbar + .data-toolbar.data-toolbar-scrolled {
  padding-top: 11px;
}

.desaturate-app-colors .data-folder-toolbar {
  background-color: #e1e1e1;
}

.data-toolbar {
  position: sticky;
  top: var(--sticky-toolbar-offset, 0px);
  z-index: 2;
  background-color: #fff;
  padding-top: 4px;
  padding-bottom: 4px;
  transition: padding 0.15s ease;
  /* For the line inside it (see the Sprite tab's toolbar). */
  --toolbar-bleed: 16px;
  /* Matches GraphicEditorToolbar.vue's 16px gap above exactly (measured
     live against its padding plus its neighbours' margins, not guessed) -
     a real reported case of this not already matching ("the spacing seems
     wrong under the columns tab, match spacing similar to graphics editor
     toolbar above/below"). The intro paragraph (directly above) is a
     different element than that toolbar's neighbour, so copying its
     padding alone (already matched above) didn't reproduce the same gap -
     margin here instead. The gap BELOW is fixed on .data-list's margin-top
     instead of a negative margin-bottom here - a negative margin on this
     element specifically caused a real reported bug (a selected card's top
     border rendering hidden): this toolbar is position: sticky with a
     raised z-index so it stays above the scrolled-under list, and a
     negative margin-bottom pulls its box (that z-index layer included)
     down over the list's top edge, painting over whatever's there rather
     than just reducing visual distance the way a negative margin normally
     reads. */
  /* Same "full-bleed" trick as GraphicEditorToolbar.vue's bleedStyle
     (margin cancels the parent v-card-text's 16px side padding so this
     bar's background spans the full window width, padding re-adds the
     same 16px so the icons inside still line up with everything else on
     the tab) - a real reported case of this not happening here
     ("the data tab toolbar show[uld] span the full width of the window...
     right now it looks like there's padding on the left/right"). A plain
     static 16px, not a prop-driven bleedStyle - this tab only ever sits in
     one single 16px-padded v-card-text, unlike that shared component,
     which has to support whatever padding each different caller's
     container happens to use. */
  margin-left: -16px;
  margin-right: -16px;
  padding-left: 16px;
  padding-right: 16px;
}

.data-divider {
  margin: 8px -16px 0;
  max-width: none;
}

/* The columns button (the 4px the toggle has on its left is for a toggle after another button) starts at the left edge, where the first icon of the other tabs does. */
.data-toolbar-row >>> .pixel-grid-toggle-btn:first-child {
  margin-left: 0;
}

.data-toolbar-row {
  display: flex;
  align-items: center;
  gap: 4px;
  /* The graphic editor toolbar's row is 28px tall (its outer divider sets
     that), which puts its icons 1px lower in the same 4px of padding. */
  min-height: 28px;
}

/* Zeroes .data-icon-btn-size's margin: 0 1px (needed elsewhere on this
   tab, where there's no shared flex gap doing the spacing) - same reasoning
   as MusicEditor.vue's .music-toolbar-row >>> .music-icon-btn-size. */
.data-toolbar-row >>> .data-icon-btn-size {
  margin: 0;
}

/* The wider gap the graphic editor toolbar leaves after its first group of controls. */
.data-toolbar-outer-divider {
  /* The same space either side as the other dividers of the row (its gap). */
  margin: 0 !important;
}

.data-toolbar-divider {
  margin: 0;
  /* Same 26px as the icon buttons (the graphic editor toolbar's inner
     dividers), not stretched to the 28px row. */
  align-self: center;
  height: 26px;
}

/* The same icon states as GraphicEditorToolbar.vue's .get-tools: the shared
   rest color, a dimmer color when disabled (Vuetify's default disabled color was
   a visibly stronger grey), darker on hover only while enabled, and the same
   small press-in. */
.data-toolbar-row >>> .v-btn:not(.pixel-grid-toggle-btn) .v-icon {
  color: var(--editor-icon-rest-color, rgba(0, 0, 0, 0.38)) !important;
  transition: color 0.15s ease, transform 0.08s ease;
}

.data-toolbar-row >>> .v-btn--disabled:not(.pixel-grid-toggle-btn) .v-icon {
  color: rgba(0, 0, 0, 0.18) !important;
}

.data-toolbar-row >>> .v-btn:not(.v-btn--disabled):not(.pixel-grid-toggle-btn):hover .v-icon {
  color: rgba(0, 0, 0, 0.87) !important;
}

.data-toolbar-row >>> .v-btn:not(.v-btn--disabled):not(.pixel-grid-toggle-btn):active .v-icon {
  transform: scale(0.82);
}

/* Same "grows + gains a bottom border once actually scrolled" treatment as
   GraphicEditorToolbar.vue's .graphic-editor-toolbar-scrolled. */
/* The line at the bottom of the pinned toolbar takes the place of its last divider (no double line). */
.data-toolbar-scrolled .data-divider {
  display: none;
}

.data-toolbar-scrolled {
  border-bottom: 1px solid rgba(0, 0, 0, 0.24);
  padding-top: 10px;
  padding-bottom: 10px;
}

/* "Soft Colors" (see App.vue's desaturate-app-colors class/comment) -
   matches the darker .editor-container this bar is pinned inside of once
   that's on, instead of staying the plain white every other surface swaps
   away from. */
.desaturate-app-colors .data-toolbar {
  background-color: #e1e1e1;
}

/* Groups just Delete into the card's top-right corner now (Undo/Redo/
   Duplicate/Copy/Paste/Export/Import all moved into the shared toolbar
   above, acting on whichever card is selected - a real reported request,
   "move the buttons on data cards up into a unified toolbar... leave the
   delete buttons on the cards"), same corner (and offset) .data-collapse-btn
   uses for the top-left. */
.data-toolbar-top-right {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  align-items: center;
  z-index: 1;
}

/* .data-icon-btn-size's size/icon-font-size rules - see App.vue's
   shared, unscoped copy (moved there once confirmed byte-identical to
   SoundFXEditor.vue's .soundfx-icon-btn-size/MusicEditor.vue's
   .music-icon-btn-size). Split out from .data-flat-icon-btn below so it can
   also apply to the Delete button without pulling in that class's hover
   colour, which would override .delete-icon-btn's red-on-hover convention. */

/* Same flat icon-button treatment as the Player Sprite tab's Export/Import
   image buttons (PixelEditor.vue's .pixel-editor-tools rules): no grey box,
   no elevation, dim at rest and darker on hover instead of Vuetify's default
   hover circle. Use this same treatment for any new (non-delete) icon
   buttons added elsewhere going forward. */
.data-flat-icon-btn {
  background-color: transparent !important;
  box-shadow: none !important;
  border: none !important;
}

.data-flat-icon-btn::before {
  display: none;
}

.data-flat-icon-btn >>> .v-icon {
  color: rgba(0, 0, 0, 0.38) !important;
  transition: color 0.15s ease;
}

.data-flat-icon-btn:hover >>> .v-icon {
  color: rgba(0, 0, 0, 0.87) !important;
}

/* Same red/blue/orange App.vue's .player-item/.background-item
   sidebar tabs use for their identical icons - overrides
   .data-flat-icon-btn's dim grey above (both rest and hover) so this
   toggle button's icon reads as "Sprite animation"/"Background" by color
   the same way the sidebar already does, not just by title text on hover.
   Dimmed via opacity at rest, same as every other format icon here dims via
   a lower rgba alpha (.data-flat-icon-btn's 0.38 rest / 0.87 hover,
   above) - opacity is used instead of another rgba tint (which would just
   fade toward white/grey, not this icon's color) so it fades toward
   transparent instead, dimming without ever losing that color identity.
   Selectors deliberately repeat .data-flat-icon-btn's full prefix
   (rather than a shorter, more "obvious" selector) so each stays a strict
   superset of - and so always wins specificity over - the plain .v-icon
   rules above, regardless of source order. A shorter selector here was
   tried first and confirmed to lose that fight, leaving these stuck on
   .data-flat-icon-btn's dim grey no matter what color was set. */
.data-flat-icon-btn >>> .v-icon.data-format-icon-background,
.data-flat-icon-btn >>> .v-icon.data-format-icon-titlescreen,
.data-flat-icon-btn >>> .v-icon.data-format-icon-player0,
.data-flat-icon-btn >>> .v-icon.data-format-icon-sound,
.data-flat-icon-btn >>> .v-icon.data-format-icon-text {
  opacity: 0.4;
  color: rgb(244, 67, 54) !important;
}

.data-flat-icon-btn >>> .v-icon.data-format-icon-titlescreen {
  color: rgb(103, 58, 183) !important;
}

.data-flat-icon-btn >>> .v-icon.data-format-icon-background {
  color: rgb(255, 152, 0) !important;
}

.data-flat-icon-btn >>> .v-icon.data-format-icon-sound {
  color: rgb(156, 39, 176) !important;
}

.data-flat-icon-btn >>> .v-icon.data-format-icon-text {
  color: rgb(233, 30, 99) !important;
}

.data-flat-icon-btn:hover >>> .v-icon.data-format-icon-background,
.data-flat-icon-btn:hover >>> .v-icon.data-format-icon-titlescreen,
.data-flat-icon-btn:hover >>> .v-icon.data-format-icon-player0,
.data-flat-icon-btn:hover >>> .v-icon.data-format-icon-sound,
.data-flat-icon-btn:hover >>> .v-icon.data-format-icon-text {
  opacity: 1;
  color: rgb(244, 67, 54) !important;
}

.data-flat-icon-btn:hover >>> .v-icon.data-format-icon-titlescreen {
  color: rgb(103, 58, 183) !important;
}

.data-flat-icon-btn:hover >>> .v-icon.data-format-icon-background {
  color: rgb(255, 152, 0) !important;
}

.data-flat-icon-btn:hover >>> .v-icon.data-format-icon-sound {
  color: rgb(156, 39, 176) !important;
}

.data-flat-icon-btn:hover >>> .v-icon.data-format-icon-text {
  color: rgb(233, 30, 99) !important;
}

/* This whole per-format color palette (red/orange/blue/purple/pink above)
   isn't reachable through any single shared class/variable the way the
   app's "active" blue or "delete" red accents are (see App.vue's
   --v-primary-base/--destructive-color comment) - five genuinely different
   colors, not one repeated concept - so it gets the same catch-all filter
   treatment as any other one-off multi-color group under Subdued Palette
   (e.g. App.vue's sidebar tab icon rule), confirmed directly as a real
   reported gap ("check the full app for elements that may not be getting
   updated colors"). */
.desaturate-app-colors .data-flat-icon-btn >>> .v-icon.data-format-icon-background,
.desaturate-app-colors .data-flat-icon-btn >>> .v-icon.data-format-icon-titlescreen,
.desaturate-app-colors .data-flat-icon-btn >>> .v-icon.data-format-icon-player0,
.desaturate-app-colors .data-flat-icon-btn >>> .v-icon.data-format-icon-sound,
.desaturate-app-colors .data-flat-icon-btn >>> .v-icon.data-format-icon-text {
  filter: saturate(50%) brightness(0.85);
}

.data-caption-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
}

.data-caption {
  font-size: 0.8em;
  opacity: 0.7;
  margin-bottom: 8px;
}

/* How many value fields to show per row before wrapping - see tableColumns.
   Deliberately narrow: this is a display preference, not a value itself.
   margin-bottom compensates for hide-details/dense (no reserved hint-line
   space below its input, unlike Table name's plain v-text-field) -
   without this, .data-name-row's align-items: flex-end lines up the
   two fields' OUTER boxes, but Table name's reserved (empty) hint-line
   space below its visible input pushes that input's bottom edge
   noticeably higher than this field's, leaving the two input boxes
   visibly misaligned despite the row itself being bottom-aligned. */
.data-columns-field {
  flex: 0 0 72px;
  margin-bottom: 22px;
}

/* grid-template-columns is set inline per table (see tableColumns) since the
   column count is a per-table preference, not fixed - grid wraps extra
   values onto new rows by itself once a row's column count is full,
   the same way flex-wrap would, but keeps every column's width aligned
   across rows instead of each row sizing independently. Each column is
   minmax(0, 1fr), not auto - auto lets a row's natural content width
   push the grid wider than its container (forcing horizontal scrolling once
   there are enough columns); 1fr instead divides whatever width IS
   available evenly and lets .data-value-row's children (below) shrink
   to fit, so every column - however many there are - stays visible without
   scrolling sideways (see the card's width, uncapped for the same
   reason).
   No max-height/internal scroll either (used to cap at 320px) - a table
   with several rows should grow the card tall enough to show all of them
   at once instead of hiding rows behind their separate scrollbar;
   .editor-container's page-level scroll still applies once the whole
   page is taller than the window.
   Divider lines between cells are drawn without knowing the column count:
   the grid's background shows through a 1px gap as a line between
   every cell, on all four sides at once, rather than needing to
   conditionally border just the cells that aren't in the last row/column
   (not straightforward in pure CSS when the column count itself is set via
   an inline style, not a fixed class). */
.data-values {
  display: grid;
  column-gap: 1px;
  row-gap: 1px;
  background-color: rgba(0, 0, 0, 0.12);
  border: 1px solid rgba(0, 0, 0, 0.12);
  margin-bottom: 8px;
}

/* min-width: 0 overrides flex's  default (min-width: auto), which would
   otherwise refuse to shrink this row below its children's natural combined
   width - exactly the overflow .data-values' 1fr columns are trying to
   avoid. Its background covers the grid's (the divider-line colour)
   everywhere except the 1px gap between cells, which is what actually draws
   the lines. */
.data-value-row {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  background-color: white;
  padding: 1px 2px;
}

/* "Soft Colors" (see App.vue's desaturate-app-colors class/comment) - this
   plain white cell background isn't covered by any of App.vue's blanket
   rules (not a .v-card/.v-btn/etc, just a bare div), so it stayed the one
   bright white surface left on this tab even with Soft Colors on. Matches
   the app chrome/background tier's color (App.vue's .desaturate-app-
   colors.v-application rule) rather than introducing a fourth shade. */
.desaturate-app-colors .data-value-row {
  background-color: #e1e1e1;
}

/* Which side of THIS cell a dragged value would land on (see
   valueDragOverSide/dragOverSideFor) - left/right, not hooks/
   drag-reorder.js's top-border convention, since this grid wraps into
   multiple columns per row, and left/right is what actually reflects
   reading-order position within it. */
.data-value-drag-over-before {
  border-left: 3px solid var(--v-primary-base, #1976d2);
}

.data-value-drag-over-after {
  border-right: 3px solid var(--v-primary-base, #1976d2);
}

/* The drag handle for reordering this value within its  table (see
   valueHandleListeners) - cursor: grab signals that, same as
   .data-drag-handle does for a whole table card. */
/* The cell the notes field is showing (see noteTargetIndex), outlined in the
   app's primary blue - the same blue as the other "on"/focus states. */
.data-value-row-selected {
  outline: 2px solid var(--v-primary-base, #1976d2);
  outline-offset: -2px;
}

.data-value-index {
  flex: 0 0 auto;
  font-family: monospace;
  /* Matches .data-id-badge's  font-size (the "ID: N" badge on each data
     table card) rather than this row's relative 0.7em, which came out
     visibly smaller. */
  font-size: 0.75rem;
  opacity: 0.7;
  text-align: right;
  cursor: grab;
  /* Nudged down 1px - .data-value-row's  align-items: center still left
     this sitting a pixel too high next to the value field beside it, likely
     the monospace font's metrics not centering quite the same as the
     field's text. */
  position: relative;
  top: 1px;
  margin-left: 5px;
}

/* A value that has a note: its number is no longer faded. */
.data-value-index.data-value-index-has-note {
  opacity: 1;
}

/* One shared sizing rule for every format (decimal, binary, hex) - it used
   to be a fixed 58px for decimal but a separately shrinkable 92px basis for
   binary/hex (see .data-value-field-binary below, which now only handles
   font styling), so toggling format changed this field's rendered
   width, which visibly shifted the delete button next to it (that button's
   margin-left: auto repositions it based on how much space this field
   is actually taking up) - confirmed directly as a real bug. Same
   flex-basis/min-width for every format fixes that at the root, rather than
   trying to compensate for the width change elsewhere. min-width (46px, not
   0) keeps at least most of an 8-digit binary/2-digit hex value legible -
   safe against ever overflowing into the next cell now that .data-values'
   grid (see its inline gridTemplateColumns) guarantees each cell at
   least DATA_VALUE_CELL_MIN_PX (120px) of real room, wrapping extra columns
   onto new rows instead of ever squeezing a cell smaller than that. A
   hard-coded min-width here WITHOUT that grid-level floor previously let
   this field's minimum genuinely exceed a many-column table's actual
   per-cell width, spilling into the neighboring cell - confirmed directly
   as a real bug, fixed at the grid level rather than by removing this
   field's min-width again. The deep selectors below strip
   Vuetify's default input padding/alignment, which otherwise dominates
   the field's width far more than the (up to 3-digit decimal/8-digit
   binary/2-digit hex) value itself does. */
.data-value-field {
  flex: 1 1 84px;
  min-width: 46px;
  margin-left: 4px;
}

/* Vuetify's v-menu renders its activator slot content as a SIBLING of its
   (empty, zero-size) root element, not nested inside it (same gotcha
   SoundFXEditor.vue's .soundfx-name-row >>> .color-swatch-picker-dot
   documents) - a class on <color-swatch-picker> itself lands on that
   invisible marker, so the actual visible swatch (.color-swatch-picker-dot)
   is its separate flex item in this row, styled directly here instead.
   Same flex-basis/min-width/margin as .data-value-field so the toggle/
   delete buttons next to it don't shift position switching in/out of color
   mode, stretched wider (overriding its default 14x14 dot size) to
   actually fill that space rather than sitting small inside it. */
.data-value-row >>> .color-swatch-picker-dot {
  flex: 1 1 84px;
  min-width: 46px;
  margin-left: 4px;
  width: auto;
  /* Matches the toggle/delete buttons'  26px height (see
     .data-value-row .v-btn.v-btn--icon below) - this was 24px, a leftover
     mismatch from before those two were unified, which could still grow a
     row when a color-format cell shared a grid row with one of the other
     dropdown formats. */
  height: 26px;
  border-radius: 4px;
}

/* A plain (not solo/filled/outlined) v-select still shares .data-value-
   field's >>> .v-input__slot rule above (underline/box-shadow removal),
   since this reuses that same class - only the extra bits specific to a
   select (rather than a bare <input>, which that rule's padding/margin
   tuning targets) need overriding here: the selection text's vertical
   offset and the dropdown arrow icon, both trimmed down so this row isn't
   any taller than a plain number cell next to it. */
.data-value-dropdown-select >>> .v-select__selection {
  /* No explicit font-size - matches .data-value-field's  decimal input,
     which also leaves this at Vuetify's default rather than overriding it,
     so the two read as the same size next to each other. */
  margin: 0;
  /* .v-select__selections is already centered via flex align-items (below),
     but the text itself still reads slightly low next to it - the dropdown
     arrow (.v-input__append-inner), not affected by this rule, is already
     correctly placed. */
  position: relative;
  top: -2px;
  /* A background/sound effect/song/text string with a long enough name
     otherwise wraps onto a second line inside this narrow a cell, growing
     ITS row - and since every row in .data-values' grid stretches to
     match its tallest cell, that one long name was enough to grow the
     WHOLE grid, not just the row it's actually in (same class of bug the
     dropdown arrow icon's height caused above, confirmed directly the
     same way: reproduced only with a long enough name, hence "sometimes").
     Truncated with an ellipsis instead of ever wrapping. */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  /* A flex item's default min-width is "auto" (its  natural content
     width), which overrides max-width/overflow above and lets it keep
     forcing its flex container wider instead of ever actually truncating -
     same fix .data-value-row itself already needed for the same reason
     (see that rule's min-width: 0). */
  min-width: 0;
}

/* The dropdown arrow icon's  default size (24px) is taller than this
   row's 28px height minus .data-value-row's vertical padding leaves
   room for - since .data-value-row sizes itself to fit its tallest
   child (a plain flex row, height: auto), that alone was enough to grow
   EVERY row in the whole grid by 4px the moment any ONE cell anywhere used
   this format, not just the row the select itself sits in (confirmed
   directly: all 8 rows read 28px with no select present anywhere, 32px the
   moment even one cell switched to 'background'). Capped to font-size (the
   same 16px .v-select__selection is already left at) so the icon can never
   be the tallest thing in the row again. */
.data-value-dropdown-select >>> .v-input__append-inner {
  margin-top: 0 !important;
  padding-left: 0 !important;
  height: 16px;
  min-width: 16px;
}

.data-value-dropdown-select >>> .v-input__append-inner .v-icon {
  font-size: 16px !important;
}

.data-value-dropdown-select >>> .v-input__control,
.data-value-dropdown-select >>> .v-input__slot {
  min-height: 0 !important;
}

/* Vuetify's  v-select__selections (a plain block-level div, unlike a
   bare <input>) doesn't otherwise center its text against this row's
   other compact content - collapsing to min-height above left it sitting
   noticeably low, so it's made its flex row here to center vertically
   the same way .data-value-row centers everything else in it. */
.data-value-dropdown-select >>> .v-select__selections {
  display: flex;
  align-items: center;
  min-height: 0 !important;
}

/* Monospace keeps every digit a consistent width instead of drifting as
   0s/1s (or hex digits) are typed/deleted - sizing itself is shared with
   plain decimal now (see .data-value-field's comment on why). */
.data-value-field-binary {
  /* Empty on purpose (was width) - kept as its  class since the
     template still needs somewhere to hang the font-family override
     below, scoped to binary/hex only (a 3-digit decimal value reads fine
     in the default font). */
}

.data-value-field-binary >>> input {
  font-family: monospace;
}

.data-value-field >>> input {
  padding: 0;
  text-align: center;
  /* Nudged up slightly - Vuetify's  default line-height/padding leaves
     the digits sitting a little low relative to the row's other
     content ([index] label, delete button), once the underline below is
     gone and there's no floating label pushing it down to make room for. */
  margin-top: -5px;
}

.data-value-field >>> .v-input__slot {
  padding: 0 2px !important;
  /* Removes Vuetify's  default underline (the ::before/::after border
     pair below) - this field has no label and sits in a dense grid of
     bare number boxes, where a full-width line under every single cell
     reads as visual noise rather than a real field boundary indicator. */
  box-shadow: none !important;
  /* Matches every other format's  26px height (the toggle/delete
     buttons, the color swatch, the dropdown select below) - left
     unspecified before, this plain text field's natural height (21px) was
     the one holdout still shorter than the rest, so a row could still grow
     switching between a typed format and a dropdown/color one even after
     every OTHER element in this row was unified to 26px. */
  height: 26px;
}

.data-value-field >>> .v-input__slot::before,
.data-value-field >>> .v-input__slot::after {
  border: none !important;
}

/* Same size/flat treatment as .data-icon-btn-size elsewhere in this app,
   just without that class's hover colour override (this button's
   default red-on-hover, from the "delete" styling below, should stay).
   Pushed to the right edge of the row (margin-left: auto) - the [index]
   label and value field stay left-aligned together as one group, with
   the delete button visually separated at the opposite end rather than
   sitting right up against the value field. */
/* 26x26 (not the smaller 20x20 this row's icon buttons started at) -
   matches .data-format-toggle-btn's explicit override below, which
   needs the extra room for its "D"/"B"/"H"/etc glyphs (see FORMAT_ICONS) to
   stay legible. Sized the SAME here, rather than leaving the delete button
   smaller, so every row's natural height is identical regardless of
   which format is active anywhere in it - a mismatched delete button was
   confirmed directly as the real cause of rows growing specifically when a
   dropdown/color format was in play: CSS Grid stretches every row in a
   shared physical grid row to match its tallest cell, and the (bigger)
   toggle button was that tallest cell the whole time, not anything actually
   format-specific. */
.data-value-row .v-btn.v-btn--icon {
  min-width: 0;
  height: 26px;
  width: 26px;
  flex: 0 0 auto;
  margin-left: auto;
}

.data-value-row .v-btn.v-btn--icon >>> .v-icon {
  font-size: 16px !important;
}

/* The button itself is now sized the same 26x26 as every other icon button
   in this row (see .data-value-row .v-btn.v-btn--icon above) - only the
   icon GLYPH inside needs its bigger override, since the blanket
   16px font-size above still reads too small for this one's "D"/"B"/"H"/
   etc letters (see FORMAT_ICONS). */
.data-value-row .v-btn.v-btn--icon.data-format-toggle-btn >>> .v-icon {
  font-size: 22px !important;
}

.add-data-button {
  bottom: 8px;
}
</style>
