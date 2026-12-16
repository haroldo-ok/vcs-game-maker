<template>
  <!-- The Playfield tab of an Atari 7800 project: a tile set and backgrounds painted with its tiles (see utils/tiles-7800.js). Laid out as the
       2600 tab (views/BackgroundEditor.vue): the toolbar, the Tiles section (collapsible, with its zoom, pinned under the toolbar), then the
       background cards. A click outside the cards deselects them. -->
  <div class="background-7800" @click="handleDeselectCards">
    <p class="v-messages theme--light v-messages__message background-intro-paragraph">
      Atari 7800: a background is a map of tiles. Draw the tiles in the Tiles section, click one, then paint the backgrounds below with it
      (Alt+click or right click picks the tile under the pointer). Set one as the active background with a "Playfield" block (Actions tab).
      A background wider or taller than the screen can be scrolled; the yellow frame is what the screen shows at the start.
    </p>

    <graphic-editor-toolbar
      ref="graphicToolbar"
      :active-editor="activeEditor"
      :card-columns.sync="cardColumns"
      card-columns-what="backgrounds"
      :show-color-swatch="false"
      :show-eyedropper="true"
    >
      <template v-slot:zoom>
        <editor-zoom v-model="zoom" />
      </template>
      <template v-slot:before-tools>
        <pixel-grid-toggle v-model="showPixelGrid" />
      </template>
      <template v-slot:below-tools>
        <!-- (The palettes of the Sprites tab too: a click on a card gives the selected tiles that palette.) -->
        <palettes-7800
          collapse-name="background-7800-palettes"
          :selected="paletteCardsSelected"
          :usable="paletteCardsUsable"
          :card-title="paletteCardTitle"
          :draw-colors="indexColors(activeTile)"
          :draw-value.sync="drawValue"
          @select="handleSelectPalette"
        />
      </template>
    </graphic-editor-toolbar>

    <div class="tiles-section" :style="{'--tiles-sticky-top': `${graphicToolbarHeight}px`}">
      <div class="option-section-header" @click="toggleTilesCollapsed(tilesEntry)">
        <v-btn
          icon
          small
          :title="isTilesCollapsed(tilesEntry) ? 'Expand this section' : 'Collapse this section'"
        >
          <v-icon>{{ isTilesCollapsed(tilesEntry) ? 'mdi-chevron-right' : 'mdi-chevron-down' }}</v-icon>
        </v-btn>
        <span class="text-subtitle-1">Tiles</span>
      </div>
      <div v-if="!isTilesCollapsed(tilesEntry)" class="option-section-content">
        <p class="v-messages theme--light v-messages__message">
          A tile is {{ bytes === 1 ? '1 byte' : '2 bytes' }} wide and as tall as a zone, in one of the palettes above (the Sprites tab's). The tile selected is the one the backgrounds are
          painted with; the Empty tile erases. Sprites stop at the tiles marked Solid.
          <!-- (MARIA's time for a line runs out after 64 characters of a byte: see the Double-wide tiles hint on the Options tab.) -->
          <template v-if="screenColumns > 64">
            A row has {{ screenColumns }} tiles across in this format, but the 7800 has time to draw only 64 tiles on a line: a full row shows 64.
          </template>
        </p>
        <div class="tiles-controls">
          <!-- The tiles' zoom, apart from the backgrounds' (the toolbar's). Below 100% the tiles are a sheet: no cards, IDs or buttons. -->
          <editor-zoom v-model="tileZoom" :levels="TILE_ZOOM_LEVELS" />
          <v-select
            class="tiles-7800-format"
            :value="format"
            :items="formatItems"
            label="Format"
            dense
            hide-details
            @change="handleSetFormat"
            @click.native.stop
          />
          <v-btn small text class="plain-btn" :disabled="tiles.length >= maxTiles" title="Add a tile" @click.stop="handleAddTile">
            <v-icon left small>mdi-plus</v-icon>Add tile
          </v-btn>
        </div>
        <!-- Cards as the 2600's tiles: click to select (Shift for a range, Ctrl to add one), drag the top strip to move them, the corner
             buttons delete (with the confirmation) and copy them. -->
        <div class="tiles-row" :class="{'tiles-sheet': tilesSheet}">
          <div
            class="tile-card"
            :class="{'tile-card-selected': isTileSelected(0)}"
            :style="tileCardStyle"
            title="The Empty tile: paints no tile (erases)"
            @click.stop="handleSelectTile(0, $event)"
          >
            <v-card outlined :ripple="false" class="tile-7800-empty-card">
              <v-card-text>
                <div v-if="!tilesSheet" class="tile-id-badge">Empty</div>
                <div class="editor-with-sidebar">
                  <div class="tile-7800-empty-picture">
                    <div class="tile-7800-empty-box" :style="{paddingBottom: `${100 / tileAspect}%`}" />
                  </div>
                </div>
                <div v-if="!tilesSheet" class="tile-7800-note">Paints no tile: erases.</div>
              </v-card-text>
            </v-card>
          </div>
          <div
            v-for="(tile, index) in tiles"
            :key="tile.id"
            class="tile-card"
            :class="[tileDragCardClass(index), {'tile-card-selected': isTileSelected(tile.id)}]"
            :style="tileCardStyle"
            :title="tilesSheet ? `Tile ${index + 1}` : undefined"
            v-on="tileDragTargetListeners(index)"
            @click.stop="handleSelectTile(tile.id, $event)"
          >
            <pixel-editor
              :ref="`tileEditor_${tile.id}`"
              :key="`${tile.id}-${tileWidth}`"
              :width="tileWidth"
              :height="zoneHeight"
              :aspectRatio="tileAspect"
              v-model="tile.pixels"
              :fgColor="drawColor(tile)"
              :indexColors="indexColors(tile)"
              :cellColors="cellColors(tile)"
              :cellColorsCover="true"
              :offChecker="true"
              :normalizePixels="normalizer"
              :allowChangingHeight="false"
              :showClearButton="!tilesSheet"
              :showGrid="showPixelGrid && tileZoom >= 0.5"
              :hideToolbar="true"
              :name="`tile${index + 1}`"
              @pick-value="(value) => { drawValue = value; }"
              @input="save"
              @activate="(editor) => handleActivate(editor, tile)"
            >
              <template v-slot:badge>
                <template v-if="!tilesSheet">
                  <div
                    class="background-drag-handle"
                    title="Drag to reorder"
                    v-bind="tileDragAttrs(index)"
                    v-on="tileDragHandleListeners(index)"
                  />
                  <div class="tile-id-badge" title="The number of this tile">ID:{{ index + 1 }}</div>
                  <div class="tile-corner-toolbar">
                    <confirm-delete-menu
                      v-if="tiles.length > 1"
                      :title="() => tileDeleteQuestion(tile)"
                      :selected="tile.id === selectedTileId && selectedTileIds.includes(tile.id)"
                      :activator-title="() => tileDeleteQuestion(tile).replace('?', ' (the backgrounds lose it too)')"
                      icon-btn-class="player-icon-btn-size"
                      @confirm="handleDeleteTile(tile)"
                    />
                    <v-btn
                      icon
                      small
                      :disabled="tiles.length >= maxTiles"
                      title="Duplicate this tile"
                      class="player-icon-btn-size"
                      @click.stop="handleDuplicateTile(tile)"
                    >
                      <v-icon>mdi-content-duplicate</v-icon>
                    </v-btn>
                  </div>
                </template>
              </template>
              <template v-slot:toolbar-end>
                <v-btn icon small title="Copy this tile's image" class="player-icon-btn-size" @click="handleCopyTile(tile)">
                  <v-icon>mdi-content-copy</v-icon>
                </v-btn>
                <v-btn
                  icon
                  small
                  :disabled="!copiedTilePixels"
                  title="Paste the copied image onto this tile"
                  class="player-icon-btn-size"
                  @click="handlePasteTile(tile)"
                >
                  <v-icon>mdi-content-paste</v-icon>
                </v-btn>
              </template>
              <template v-if="!tilesSheet" v-slot:below>
                <div class="tile-7800-controls">
                  <v-select
                    :value="tilePalette(tile)"
                    :items="paletteItems"
                    label="Palette"
                    dense
                    hide-details
                    @change="(palette) => handleSetTileField(tile, 'palette7800', palette)"
                  />
                  <v-checkbox
                    :input-value="tile.solid"
                    label="Solid"
                    dense
                    hide-details
                    title="Sprites stop at this tile, and the playfield collision blocks see it"
                    @change="(solid) => handleSetTileField(tile, 'solid', !!solid)"
                  />
                </div>
              </template>
            </pixel-editor>
          </div>
        </div>
      </div>
      <v-divider class="tiles-divider" />
    </div>

    <!-- The backgrounds: cards as the 2600's (select, collapse, ID, delete with the confirmation, duplicate, drag the top strip to move,
         in columns or one), numbered by their place for the Playfield blocks (utils/card-refs.js). -->
    <div class="background-list" :style="{gridTemplateColumns: cardColumns ? `repeat(auto-fill, ${mapCardWidth}px)` : '100%'}">
      <v-card
        v-for="(background, index) in backgrounds"
        :key="background.id"
        outlined
        :ripple="false"
        class="background-card"
        :class="[dragCardClass(index), {'background-card-selected': selectedMapIds.includes(background.id),
                                        'background-card-open': !isMapCollapsed(background)}]"
        v-on="dragTargetListeners(index)"
        @click.stop="selectMap(background.id, $event)"
      >
        <div
          class="background-drag-handle"
          title="Drag to reorder"
          v-bind="dragAttrs(index)"
          v-on="dragHandleListeners(index)"
        />
        <v-btn
          :title="isMapCollapsed(background) ? 'Expand this background' : 'Collapse this background'"
          icon
          small
          absolute
          top
          left
          class="background-collapse-btn"
          @click="toggleMapCollapsed(background)"
        >
          <v-icon>{{ isMapCollapsed(background) ? 'mdi-chevron-down' : 'mdi-chevron-up' }}</v-icon>
        </v-btn>
        <div class="background-id-badge" title="The number of this background for the Playfield blocks">ID:{{ background.id }}</div>
        <div class="background-corner-toolbar">
          <confirm-delete-menu
            v-if="backgrounds.length > 1"
            :title="() => mapDeleteQuestion(background.id, 'background', 1)"
            :selected="background.id === selectedMapId && selectedMapIds.includes(background.id)"
            :activator-title="() => mapDeleteQuestion(background.id, 'background', 1).replace('?', '')"
            icon-btn-class="player-icon-btn-size"
            @confirm="handleDeleteMap(background)"
          />
          <v-btn
            icon
            small
            title="Duplicate this background"
            class="player-icon-btn-size"
            @click.stop="handleDuplicateMap(background)"
          >
            <v-icon>mdi-content-duplicate</v-icon>
          </v-btn>
          <!-- Import of a Tiled map (utils/tmx-7800.js): into this background, or a new one after it (as the Sprites tab's frame import). -->
          <v-menu
            top
            :close-on-content-click="false"
            :value="importMenuOpenId === background.id"
            @input="(open) => { if (!open) importMenuOpenId = null; }"
          >
            <template v-slot:activator="{ attrs }">
              <v-btn
                icon
                small
                title="Import a Tiled map (.tmx) with its tileset images"
                class="player-icon-btn-size"
                v-bind="attrs"
                @click.stop="importMenuOpenId = background.id"
              >
                <v-icon>mdi-file-import-outline</v-icon>
              </v-btn>
            </template>
            <v-card @click.native.stop>
              <v-card-text class="import-tmx-menu">
                <v-btn
                  color="primary"
                  block
                  title="Select the .tmx together with its tileset images (.png) and any .tsx files it uses"
                  @click="() => { importMenuOpenId = null; handleImportTmx(background); }"
                >
                  Choose .tmx and images&hellip;
                </v-btn>
                <v-checkbox
                  v-model="replaceMapOnImport"
                  label="Replace this background"
                  hide-details
                />
              </v-card-text>
            </v-card>
          </v-menu>
          <!-- (A ROM of this background alone in the emulator, as the 2600 tab's: see buildBackgroundPreviewRom in hooks/rom.js.) -->
          <v-btn
            :title="testingId === background.id ? 'Building...' :
              buildInProgress ? 'Another build is already running - try again once it finishes' :
              'Test this background in the emulator'"
            icon
            small
            :disabled="buildInProgress && testingId !== background.id"
            :loading="testingId === background.id"
            class="player-icon-btn-size"
            @click.stop="handleTestBackground(background)"
          >
            <v-icon>mdi-play</v-icon>
          </v-btn>
        </div>
        <div class="background-name-row">
          <v-text-field
            class="background-name-field"
            :value="background.name"
            label="Background name"
            hide-details
            @change="(name) => handleSetBackgroundName(background, name)"
          />
          <v-text-field
            :key="`width-${background.id}-${sizeFieldsKey}`"
            class="background-name-field map-7800-size"
            :value="background.map7800.width"
            type="number"
            :min="screenColumns"
            :max="maxMapWidth"
            label="Width (tiles)"
            hide-details
            @focus="handleSizeFocus(background)"
            @input="(value) => handleSizeInput(background, value, background.map7800.height)"
            @change="(value) => handleResize(background, value, background.map7800.height)"
            @blur="handleSizeBlur"
          />
          <v-text-field
            :key="`height-${background.id}-${sizeFieldsKey}`"
            class="background-name-field map-7800-size"
            :value="background.map7800.height"
            type="number"
            min="1"
            :max="maxMapHeight"
            label="Height (tiles)"
            hide-details
            @focus="handleSizeFocus(background)"
            @input="(value) => handleSizeInput(background, background.map7800.width, value)"
            @change="(value) => handleResize(background, background.map7800.width, value)"
            @blur="handleSizeBlur"
          />
        </div>
        <div v-if="!isMapCollapsed(background)" class="map-7800-canvas">
          <tile-map-canvas
            :map="background.map7800"
            :tile-colors="tilePictures"
            :cell-width="tileBoxWidth"
            :cell-height="tileBoxHeight"
            :paint-tile="paintTileId"
            :screen-width="screenColumns"
            :screen-height="screenRows"
            :show-grid="showPixelGrid"
            @paint="(cell) => handlePaint(background, cell)"
            @pick="(cell) => handlePick(background, cell)"
            @stroke-end="strokeKey = null"
          />
        </div>
      </v-card>
    </div>
  </div>
</template>

<script>
import Vue from 'vue';
import {computed, defineComponent, getCurrentInstance, onBeforeUnmount, onMounted, ref, watch} from '@vue/composition-api';
import ConfirmDeleteMenu from './ConfirmDeleteMenu.vue';
import GraphicEditorToolbar from './GraphicEditorToolbar.vue';
import EditorZoom from './EditorZoom.vue';
import PixelEditor from './PixelEditor.vue';
import Palettes7800 from './Palettes7800.vue';
import PixelGridToggle from './PixelGridToggle.vue';
import TileMapCanvas from './TileMapCanvas.vue';
import {useBackgroundCardColumnsStorage, useBackgroundsStorage, useConfigurationStorage, useErrorStorage} from '../hooks/project';
import {beginCardDelete, recordCardDelete} from '../hooks/delete-history';
import {openFileDialogMultiple} from '../utils/file';
import {importTmx7800} from '../utils/tmx-7800';
import {useCardSelection} from '../hooks/card-selection';
import {useCollapsedIds} from '../hooks/collapse';
import {useDragReorder} from '../hooks/drag-reorder';
import {useEditorZoom} from '../hooks/zoom';
import {insertCardAfter, removeCards} from '../utils/card-refs';
import {options7800Of} from '../hooks/rom-7800';
import {buildBackgroundPreviewRom, useBuildInProgress} from '../hooks/rom';
import {processBackgroundStorageDefaults} from '../blocks/background';
import {recordFieldsChange} from '../utils/row-color-history';
import {CLOCK_ASPECT} from '../utils/pixel-aspect';
import {FORMATS_7800, FORMAT_DESCRIPTIONS_7800, cellColors7800Of, clampValue, formatsOfScreen, indexColors7800Of, palettes7800Of,
  palettesShownOf, palettesUsableOf, shownColor, shownCss} from '../utils/sprite-7800';
import {MAX_MAP_HEIGHT_7800, MAX_MAP_WIDTH_7800, MAX_TILES_7800, emptyMap, ensureTiles7800, fitTilePixels,
  mapRowsOf, resizeMap, scoreShown7800, screenTilesAcrossOf, solidBlockTile, tileClocksOf, tileFormatOf, tileWidthOf} from '../utils/tiles-7800';

// The Tiles section's zoom steps (the 2600 tab's): below 100% the tiles are a sheet.
const TILE_ZOOM_LEVELS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

export default defineComponent({
  name: 'Background7800Editor',
  components: {ConfirmDeleteMenu, GraphicEditorToolbar, EditorZoom, Palettes7800, PixelEditor, PixelGridToggle, TileMapCanvas},
  setup() {
    const instance = getCurrentInstance();
    const backgroundsStorage = useBackgroundsStorage();
    const configurationStorage = useConfigurationStorage();
    const config = computed(() => configurationStorage.value || {});
    const options = computed(() => options7800Of(config.value));
    const zoneHeight = computed(() => options.value.zoneHeight);
    const scoreShown = computed(() => scoreShown7800(config.value));

    // The storage's value with its 7800 parts made whole (saved when that changed it).
    const data = computed(() => backgroundsStorage.value);
    const save = () => {
      backgroundsStorage.value = data.value;
      instance.proxy.$forceUpdate();
    };
    const ensure = () => {
      const current = data.value && data.value.backgrounds && data.value.backgrounds.length ?
        data.value : processBackgroundStorageDefaults(backgroundsStorage);
      const before = JSON.stringify(current);
      ensureTiles7800(current, options.value, scoreShown.value);
      if (current !== data.value || JSON.stringify(current) !== before) backgroundsStorage.value = current;
    };
    ensure();
    watch(() => [options.value.zoneHeight, options.value.screenHeight, options.value.displayMode, options.value.charBytes, scoreShown.value], ensure);

    const tiles = computed(() => (data.value && data.value.tiles7800) || []);
    const backgrounds = computed(() => (data.value && data.value.backgrounds) || []);
    const format = computed(() => tileFormatOf(data.value, options.value.displayMode));
    const formatItems = computed(() => formatsOfScreen(options.value.displayMode)
        .map((value) => ({value, text: `${value}: ${FORMAT_DESCRIPTIONS_7800[value] || ''}`})));
    // (A character's bytes: 2, or 1 with Double-wide tiles off on the Options tab.)
    const bytes = computed(() => options.value.charBytes);
    const tileWidth = computed(() => tileWidthOf(format.value, bytes.value));
    const screenColumns = computed(() => screenTilesAcrossOf(format.value, bytes.value));
    const palettes = computed(() => palettes7800Of(config.value));
    const step = computed(() => FORMATS_7800[format.value].paletteStep);
    const paletteItems = computed(() => Array.from({length: 8 / step.value}, (_, i) => i * step.value)
        .map((palette) => ({value: palette, text: step.value > 1 ? `${palette} to ${palette + step.value - 1}` : String(palette)})));
    const tilePalette = (tile) => {
      const palette = Math.max(0, Math.min(7, Number(tile && tile.palette7800) || 0));
      return palette - (palette % step.value);
    };

    // On screen a tile is 8 color clocks wide, 4 in the formats of fewer pixels a byte (a clock is 1.82 times as wide as a line is tall:
    // utils/pixel-aspect.js) and a zone of lines tall; in the backgrounds a line is a CSS pixel at the zoom 1 (the toolbar's zoom,
    // remembered as the other tabs' are).
    const zoom = useEditorZoom('background-7800', 2);
    const tileAspect = computed(() => (tileClocksOf(format.value, bytes.value) * CLOCK_ASPECT) / zoneHeight.value);
    const tileBoxHeight = computed(() => zoneHeight.value * zoom.value);
    const tileBoxWidth = computed(() => Math.round(tileBoxHeight.value * tileAspect.value));
    // A background card in columns: the screen's width of the map (a wider map scrolls in it), with the card's padding and border.
    const mapCardWidth = computed(() => screenColumns.value * tileBoxWidth.value + 34);
    const cardColumns = useBackgroundCardColumnsStorage();
    // The Tiles section's zoom, apart from the backgrounds' (as the 2600 tab's). At 100% a clock is 8 CSS pixels wide (a tile of 8
    // clocks about as wide as a 2600 tile at 100%). From 100% up a tile is in a card at least as wide as its ID, corner buttons and
    // palette need (the picture in its middle); below it the tiles are a sheet: the pictures alone, side by side.
    const tileZoom = useEditorZoom('background-7800-tiles', 1, TILE_ZOOM_LEVELS);
    const tilesSheet = computed(() => tileZoom.value < 1);
    const tileCardStyle = computed(() => {
      const canvas = Math.max(8, Math.round(8 * tileClocksOf(format.value, bytes.value) * CLOCK_ASPECT * tileZoom.value));
      return {'width': `${tilesSheet.value ? canvas : Math.max(132, canvas + 34)}px`, '--tile-canvas-width': `${canvas}px`};
    });
    const showPixelGrid = ref(true);
    const {isCollapsed: isTilesCollapsed, toggleCollapsed: toggleTilesCollapsed} = useCollapsedIds('background-7800-tiles');

    // Drawing in the tiles: the number to draw with, its color in each tile; the tile being drawn in (for the toolbar).
    const drawValue = ref(1);
    const indexColors = (tile) => (tile ? indexColors7800Of(format.value, tilePalette(tile), palettes.value) : []);
    const drawColor = (tile) => {
      const colors = indexColors(tile);
      return colors[Math.min(colors.length, drawValue.value) - 1] || colors[0];
    };
    const cellColors = (tile) => cellColors7800Of(format.value, tilePalette(tile), palettes.value, tile.pixels);
    const normalizer = (after) => after.map((row) => row.map((value) => clampValue(format.value, value)));
    const activeTileId = ref(null);
    const activeEditor = ref(null);
    const activeTile = computed(() => tiles.value.find((tile) => tile.id === activeTileId.value) || tiles.value[0] || null);
    const handleActivate = (editor, tile) => {
      activeEditor.value = editor;
      activeTileId.value = tile.id;
    };

    // The tiles' pictures for the maps: what each pixel shows (utils/sprite-7800.js), null where it is see-through.
    const tilePictures = computed(() => {
      const pictures = {};
      tiles.value.forEach((tile) => {
        const palette = tilePalette(tile);
        pictures[tile.id] = (tile.pixels || []).map((row) => row.map((_, x) => {
          const shown = shownColor(format.value, palette, row, x);
          return shown && shown.color ? shownCss(shown, palettes.value) : null;
        }));
      });
      return pictures;
    });

    // The tile the maps are painted with (0: Empty): the tile selected last. The tile cards are selected as the 2600 tab's (Shift for a
    // range, Ctrl to add one: hooks/card-selection.js), the Empty tile first among them; a click outside the cards leaves the tile
    // painted with marked.
    const paintTileId = ref((tiles.value[0] || {}).id || 0);
    const selectedTileId = ref(null);
    const {selectedCardIds: selectedTileIds, selectCard: selectTile, deselectCard: deselectTile, idsToDelete: tileIdsToDelete} =
      useCardSelection(() => [0, ...tiles.value.map((tile) => tile.id)], selectedTileId);
    const handleSelectTile = (id, event) => {
      selectTile(id, event);
      if (selectedTileId.value !== null) paintTileId.value = selectedTileId.value;
    };
    const isTileSelected = (id) => paintTileId.value === id || selectedTileIds.value.includes(id);
    // The tiles a delete takes: the selected ones when this is one of them (never the Empty tile, and never every tile).
    const tilesToDelete = (tile) => {
      const doomed = tileIdsToDelete(tile.id).filter((id) => id !== 0);
      return doomed.length >= tiles.value.length ? doomed.filter((id) => id !== tiles.value[0].id) : doomed;
    };
    const tileDeleteQuestion = (tile) => {
      const count = tilesToDelete(tile).length;
      return count > 1 ? `Delete these ${count} tiles?` : 'Delete this tile?';
    };
    const {dragAttrs: tileDragAttrs, dragCardClass: tileDragCardClass, dragHandleListeners: tileDragHandleListeners,
      dragTargetListeners: tileDragTargetListeners} = useDragReorder(
        () => data.value.tiles7800,
        (items) => {
          data.value.tiles7800 = items;
          save();
        },
        () => tiles.value.map((tile, index) => (selectedTileIds.value.includes(tile.id) ? index : -1)).filter((index) => index >= 0),
        {sideBySide: true},
    );

    // The background cards: selected, collapsed and moved as the 2600 tab's, numbered by their place (utils/card-refs.js points the
    // blocks at a card's new number).
    const selectedMapId = ref(null);
    const {selectedCardIds: selectedMapIds, selectCard: selectMap, deselectCard: deselectMap, idsToDelete: mapIdsToDelete,
      deleteQuestion: mapDeleteQuestion, getSelectedIndices: getSelectedMapIndices, remapIds: remapSelectedMapIds} =
      useCardSelection(() => backgrounds.value.map((background) => background.id), selectedMapId);
    const {isCollapsed: isMapCollapsed, toggleCollapsed: toggleMapCollapsed, remapIds: remapCollapsedMapIds} =
      useCollapsedIds('background-7800');
    const renumbered = (idMap) => {
      remapSelectedMapIds(idMap);
      remapCollapsedMapIds(idMap);
    };
    const {dragAttrs, dragCardClass, dragHandleListeners, dragTargetListeners} = useDragReorder(
        () => data.value.backgrounds,
        (items) => {
          data.value.backgrounds = items;
          save();
        },
        getSelectedMapIndices,
        {sideBySide: () => cardColumns.value, renumber: {kind: 'background', onRenumbered: renumbered}},
    );
    const handleDeselectCards = () => {
      deselectMap();
      deselectTile();
    };

    // Every change can be undone (the toolbar's Undo): the fields it touches are copied before and after (see recordFieldsChange).
    const change = (targets, makeChange, key) => {
      recordFieldsChange(targets, makeChange, {key, afterChange: save});
      save();
    };
    const allMaps = () => backgrounds.value.map((background) => ({owner: background, fields: ['map7800']}));

    // The Play button of a background card: a ROM showing that background alone (one build at a time).
    const testingId = ref(null);
    const buildInProgress = useBuildInProgress();
    const handleTestBackground = async (background) => {
      if (buildInProgress.value) return;
      testingId.value = background.id;
      try {
        await buildBackgroundPreviewRom(background.id, background.name);
      } finally {
        testingId.value = null;
      }
    };

    // The toolbar's palettes (components/Palettes7800.vue), as the Sprites tab's: the tiles a card gives its palette are the selected
    // ones, or the tile last drawn in; the cards shown selected are the palettes the first of them takes its colors from.
    const paletteTiles = () => {
      const selected = tiles.value.filter((tile) => selectedTileIds.value.includes(tile.id));
      return selected.length ? selected : [activeTile.value].filter(Boolean);
    };
    const paletteCardsSelected = computed(() => {
      const tile = paletteTiles()[0];
      return tile ? palettesShownOf(format.value, tilePalette(tile)) : [];
    });
    const paletteCardsUsable = computed(() => palettesUsableOf(format.value));
    const paletteCardTitle = (palette) => (paletteCardsUsable.value.includes(palette) ?
      `Palette ${palette}: click to use it for the selected tiles` :
      `Palette ${palette}: a ${format.value} tile takes its colors from palette ${paletteCardsUsable.value.join(', ').replace(/, (\d)$/, ' or $1')} only`);
    const handleSelectPalette = (palette) => {
      const targets = paletteTiles();
      if (!targets.length) return;
      // (A card of a group picks the group: the tile keeps the group's first palette, as the Palette field does.)
      const value = palette - (palette % step.value);
      change(targets.map((tile) => ({owner: tile, fields: ['palette7800']})), () => targets.forEach((tile) => Vue.set(tile, 'palette7800', value)));
    };

    // (A format of narrower tiles has more across the screen: a map narrower than the screen gets empty columns on the right.)
    const handleSetFormat = (value) => change([{owner: data.value, fields: ['tileFormat7800', 'tiles7800']}, ...allMaps()], () => {
      Vue.set(data.value, 'tileFormat7800', value);
      const width = tileWidthOf(value, bytes.value);
      data.value.tiles7800.forEach((tile) => {
        tile.pixels = fitTilePixels(tile.pixels, width, zoneHeight.value).map((row) => row.map((pixel) => clampValue(value, pixel)));
        // (The part kept from a wider tile was in the other format's pixels: see utils/tiles-7800.js.)
        Vue.delete(tile, 'pixelsWide');
      });
      const across = screenTilesAcrossOf(value, bytes.value);
      backgrounds.value.forEach((background) => {
        if (background.map7800.width < across) Vue.set(background, 'map7800', resizeMap(background.map7800, across, background.map7800.height));
      });
    });
    const handleAddTile = () => change([{owner: data.value, fields: ['tiles7800']}], () => {
      const id = Math.max(0, ...tiles.value.map((tile) => tile.id)) + 1;
      const tile = solidBlockTile(id, format.value, zoneHeight.value, bytes.value);
      tile.pixels = tile.pixels.map((row) => row.map(() => 0));
      tile.solid = false;
      data.value.tiles7800.push(tile);
      handleSelectTile(id);
    });
    // A copy of the tile right after it.
    const handleDuplicateTile = (tile) => change([{owner: data.value, fields: ['tiles7800']}], () => {
      if (data.value.tiles7800.length >= MAX_TILES_7800) return;
      const id = Math.max(0, ...tiles.value.map((other) => other.id)) + 1;
      const copy = {...JSON.parse(JSON.stringify(tile)), id};
      data.value.tiles7800.splice(data.value.tiles7800.indexOf(tile) + 1, 0, copy);
      handleSelectTile(id);
    });
    // Deletes the tile, or all the selected tiles when it is one of them; the maps show nothing where they were.
    const handleDeleteTile = (tile) => {
      const doomed = tilesToDelete(tile);
      change([{owner: data.value, fields: ['tiles7800']}, ...allMaps()], () => {
        data.value.tiles7800 = data.value.tiles7800.filter((other) => !doomed.includes(other.id));
        backgrounds.value.forEach((background) => {
          background.map7800.cells = background.map7800.cells.map((row) => row.map((id) => (doomed.includes(id) ? 0 : id)));
        });
      });
      if (doomed.includes(paintTileId.value)) paintTileId.value = (data.value.tiles7800[0] || {}).id || 0;
      if (doomed.includes(activeTileId.value)) {
        activeTileId.value = null;
        activeEditor.value = null;
      }
      deselectTile();
    };
    // Copy and paste a tile's picture (cut or padded to the tile's size, in the values of the format).
    const copiedTilePixels = ref(null);
    const handleCopyTile = (tile) => {
      copiedTilePixels.value = JSON.parse(JSON.stringify(tile.pixels));
    };
    const handlePasteTile = (tile) => {
      if (!copiedTilePixels.value) return;
      change([{owner: tile, fields: ['pixels']}], () => {
        tile.pixels = normalizer(fitTilePixels(copiedTilePixels.value, tileWidth.value, zoneHeight.value));
      });
    };
    const handleSetTileField = (tile, field, value) => change([{owner: tile, fields: [field]}], () => Vue.set(tile, field, value));

    // Painting a map: one Undo step a stroke.
    const strokeKey = ref(null);
    const handlePaint = (background, {x, y}) => {
      const cells = background.map7800.cells;
      if (cells[y][x] === paintTileId.value) return;
      if (!strokeKey.value) strokeKey.value = {};
      change([{owner: background, fields: ['map7800']}], () => {
        Vue.set(cells[y], x, paintTileId.value);
      }, strokeKey.value);
    };
    const handlePick = (background, {x, y}) => {
      handleSelectTile(background.map7800.cells[y][x] || 0);
    };
    // The size fields change the map at each step (the arrows, or each digit typed that makes a size it can have), from the map as it
    // was when the field was clicked: a smaller size on the way to a larger one (1 on the way to 12) loses no cells. One Undo step a field.
    const sizeEdit = ref(null);
    const handleSizeFocus = (background) => {
      sizeEdit.value = {id: background.id, map: JSON.parse(JSON.stringify(background.map7800)), key: {}};
    };
    const handleSizeBlur = () => {
      sizeEdit.value = null;
    };
    const resizeTo = (background, w, h) => {
      if (w === background.map7800.width && h === background.map7800.height) return;
      const edit = sizeEdit.value && sizeEdit.value.id === background.id ? sizeEdit.value : null;
      change([{owner: background, fields: ['map7800']}], () => Vue.set(background, 'map7800', resizeMap(edit ? edit.map : background.map7800, w, h)),
          edit ? edit.key : undefined);
    };
    const handleSizeInput = (background, width, height) => {
      const w = Number(width);
      const h = Number(height);
      if (!Number.isInteger(w) || !Number.isInteger(h) || w < screenColumns.value || w > MAX_MAP_WIDTH_7800 || h < 1 || h > MAX_MAP_HEIGHT_7800) return;
      resizeTo(background, w, h);
    };
    // (Left or Enter: a size it can not have becomes the nearest it can, and the fields show it: made again, as a field keeps what was
    // typed when its value stays the same.)
    const sizeFieldsKey = ref(0);
    const handleResize = (background, width, height) => {
      const w = Math.max(screenColumns.value, Math.min(MAX_MAP_WIDTH_7800, Math.round(Number(width)) || screenColumns.value));
      const h = Math.max(1, Math.min(MAX_MAP_HEIGHT_7800, Math.round(Number(height)) || 1));
      resizeTo(background, w, h);
      if (String(w) !== String(width).trim() || String(h) !== String(height).trim()) sizeFieldsKey.value += 1;
    };
    const handleSetBackgroundName = (background, name) => change([{owner: background, fields: ['name']}], () => Vue.set(background, 'name', name));
    const handleAddMap = () => change([{owner: data.value, fields: ['backgrounds']}], () => {
      const id = Math.max(0, ...backgrounds.value.map((background) => background.id)) + 1;
      const template = processBackgroundStorageDefaults({value: null}).backgrounds[0];
      data.value.backgrounds.push({...template, id, name: 'Background',
        map7800: emptyMap(screenColumns.value, mapRowsOf(options.value, scoreShown.value), (tiles.value[0] || {}).id || 0)});
    });
    // Deletes the background, or all the selected ones when it is one of them (at least one is kept); the ones after are numbered again
    // (removeCards keeps the Undo step).
    const handleDeleteMap = (background) => {
      const doomed = mapIdsToDelete(background.id, 1);
      const {remaining, idMap} = removeCards('background', data.value.backgrounds, doomed);
      data.value.backgrounds = remaining;
      if (idMap) renumbered(idMap);
      if (doomed.length > 1) deselectMap();
      save();
    };
    // A copy of the background right after it (the ones after are numbered again), as the 2600 tab's.
    const handleDuplicateMap = (background) => {
      const copy = JSON.parse(JSON.stringify(background));
      copy.name = `${background.name || 'Background'} copy`;
      const idMap = insertCardAfter('background', data.value.backgrounds, background, copy);
      if (idMap) renumbered(idMap);
      save();
    };

    // Import of a Tiled map (utils/tmx-7800.js): the tiles it needs added to the tile set, its map in this background or a new one after it
    // (named after the file). One Undo step, as a card delete's (hooks/delete-history.js: a new card numbers the ones after it again).
    const errorStorage = useErrorStorage();
    const importMenuOpenId = ref(null);
    const replaceMapOnImport = ref(false);
    const handleImportTmx = async (background) => {
      const files = await openFileDialogMultiple('.tmx,.tsx,.png,.gif,.bmp,.jpg,.jpeg,.webp');
      if (!files || !files.length) return;
      let result;
      try {
        result = await importTmx7800(files, {format: format.value, tileWidth: tileWidth.value, tileHeight: zoneHeight.value,
          palettes: palettes.value, tiles: tiles.value, minWidth: screenColumns.value});
      } catch (err) {
        errorStorage.value = `Import .tmx: ${err.message}.`;
        return;
      }
      const before = beginCardDelete();
      data.value.tiles7800.push(...result.newTiles);
      if (replaceMapOnImport.value) {
        Vue.set(background, 'map7800', result.map);
      } else {
        const copy = {...JSON.parse(JSON.stringify(background)), name: result.name, map7800: result.map};
        const idMap = insertCardAfter('background', data.value.backgrounds, background, copy);
        if (idMap) renumbered(idMap);
      }
      save();
      recordCardDelete(before);
      if (result.notes.length) errorStorage.value = `Imported ${result.name}.tmx, with these changes:\n${result.notes.join('\n')}`;
    };

    onMounted(() => {
      paintTileId.value = (tiles.value[0] || {}).id || 0;
    });

    // How tall the toolbar is: the Tiles section sticks under it when the tab scrolls (as on the 2600 tab).
    const graphicToolbarHeight = ref(0);
    let graphicToolbarObserver = null;
    onMounted(() => {
      const toolbar = instance.proxy.$refs.graphicToolbar;
      const element = toolbar && toolbar.$el;
      if (!element || typeof ResizeObserver === 'undefined') return;
      graphicToolbarObserver = new ResizeObserver(() => {
        graphicToolbarHeight.value = Math.max(0, Math.floor(element.getBoundingClientRect().height) - 1);
      });
      graphicToolbarObserver.observe(element, {box: 'border-box'});
    });
    onBeforeUnmount(() => {
      if (graphicToolbarObserver) graphicToolbarObserver.disconnect();
    });

    return {
      paletteCardsSelected, paletteCardsUsable, paletteCardTitle, handleSelectPalette, testingId, buildInProgress, handleTestBackground,
      bytes, tiles, backgrounds, format, formatItems, tileWidth, zoneHeight, paletteItems, tilePalette, zoom, tileAspect, tileBoxWidth, tileBoxHeight,
      mapCardWidth, cardColumns, tileZoom, tilesSheet, tileCardStyle, TILE_ZOOM_LEVELS, isTilesCollapsed, toggleTilesCollapsed, tilesEntry: {id: 'tiles'},
      showPixelGrid, drawValue, indexColors, drawColor, cellColors, normalizer, activeTileId, activeEditor, activeTile, handleActivate,
      tilePictures, paintTileId, selectedTileId, selectedTileIds, handleSelectTile, isTileSelected, tileDeleteQuestion,
      tileDragAttrs, tileDragCardClass, tileDragHandleListeners, tileDragTargetListeners,
      selectedMapId, selectedMapIds, selectMap, mapDeleteQuestion, isMapCollapsed, toggleMapCollapsed,
      dragAttrs, dragCardClass, dragHandleListeners, dragTargetListeners, handleDeselectCards, graphicToolbarHeight,
      strokeKey, save, handleSetFormat, handleAddTile, handleDuplicateTile, handleDeleteTile, handleSetTileField, copiedTilePixels,
      handleCopyTile, handlePasteTile, handlePaint, handlePick, handleResize, sizeFieldsKey, handleSizeFocus, handleSizeInput, handleSizeBlur, handleSetBackgroundName, handleAddMap, handleDeleteMap,
      handleDuplicateMap, importMenuOpenId, replaceMapOnImport, handleImportTmx,
      maxTiles: MAX_TILES_7800, maxMapWidth: MAX_MAP_WIDTH_7800, maxMapHeight: MAX_MAP_HEIGHT_7800,
      screenColumns,
      screenRows: computed(() => mapRowsOf(options.value, scoreShown.value)),
    };
  },
});
</script>

<style scoped>
/* Laid out as the 2600 tab's (views/BackgroundEditor.vue: its rules of the same names; App.vue has the selected card's outline and the
   dark and subdued colors of the Tiles section). */

/* The Tiles section: pinned under the toolbar when the tab scrolls, across the tab's 16px of padding on both sides, its tiles scrolling
   inside it past a third of the window, so the tiles stay in view while the backgrounds are painted. */
.tiles-section {
  margin-top: 8px;
  margin-left: -16px;
  margin-right: -16px;
  padding: 0 16px;
  position: sticky;
  top: var(--tiles-sticky-top, 0px);
  z-index: 1;
  background-color: #fff;
}

/* The Import .tmx menu of a background card, as the Sprites tab's frame import menu. */
.import-tmx-menu {
  width: 300px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.import-tmx-menu >>> .v-input--selection-controls {
  margin-top: 0;
}

.desaturate-app-colors .tiles-section {
  background-color: #e1e1e1;
}

.option-section-header {
  display: flex;
  align-items: center;
  cursor: pointer;
  user-select: none;
}

/* (Its chevron and title under the Palettes header's, pinned above it in the toolbar: the space round the button put them 10 pixels further right.) */
.tiles-section > .option-section-header {
  margin-left: -8px;
}

.option-section-content {
  padding-left: 4px;
}

.tiles-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  margin: 8px 0 12px;
}

.tiles-7800-format {
  flex: 0 1 300px;
  margin-top: 0;
  padding-top: 0;
}

/* (The padding keeps a selected tile's outline, 2 pixels outside it, inside the scrolling row.) */
.tiles-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: flex-start;
  max-height: 33vh;
  overflow-y: auto;
  padding: 3px;
}

.tiles-divider {
  margin: 8px -16px;
  max-width: none;
}

/* A tile is the pixel editor's card (its width set from the Tiles zoom). */
.tile-card {
  position: relative;
  cursor: pointer;
}

.tile-card-selected {
  z-index: 1;
}

.tile-card-selected >>> .v-card {
  border-color: var(--v-primary-base, #1976d2) !important;
  outline: 2px solid var(--v-primary-base, #1976d2) !important;
}

.tile-id-badge {
  position: relative;
  text-align: left;
  font-size: 0.75rem;
  font-family: monospace;
  opacity: 0.75;
  margin-top: -8px;
  min-height: 18px;
  pointer-events: none;
}

.tile-corner-toolbar {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
}

/* The picture under the corner buttons, as wide as the zoom makes it (--tile-canvas-width), in the middle of the card. */
.tile-card >>> .editor-with-sidebar {
  margin-top: 6px;
  justify-content: center;
}

.tile-card >>> .proportion-wrapper {
  flex: 0 0 var(--tile-canvas-width);
}

/* The palette and Solid under the picture take the card's width. */
.tile-card >>> .editor-below .proportion-wrapper {
  flex: 1 1 auto;
}

.tile-7800-controls {
  margin-top: 12px;
}

.tile-7800-controls .v-input--checkbox {
  margin-top: 8px;
}

/* The Empty tile: a card like a tile's, the checkered box the size of a tile's picture. */
.tile-7800-empty-picture {
  flex: 0 0 var(--tile-canvas-width);
}

.tile-7800-empty-box {
  background: repeating-conic-gradient(#444 0% 25%, #222 0% 50%) 50% / 12px 12px;
}

.tile-7800-note {
  margin-top: 12px;
  font-size: 0.75rem;
  opacity: 0.6;
}

/* The tile sheet (the Tiles zoom below 100%): the pictures side by side, with no card, padding, ID or buttons. */
.tiles-row.tiles-sheet {
  gap: 0;
}

.tiles-sheet .tile-card >>> .v-card {
  border: none !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}

.tiles-sheet .tile-card >>> .v-card__text {
  padding: 0;
}

.tiles-sheet .tile-card >>> .editor-with-sidebar {
  margin-top: 0;
}

/* The background cards: in columns as wide as the screen's part of a map (or one), 8px apart. */
.background-list {
  display: grid;
  gap: 8px;
  align-items: start;
  margin-top: 4px;
}

.background-card {
  position: relative;
  width: 100%;
  min-width: 0;
  padding: 12px 16px;
}

.background-card-open {
  padding-bottom: 16px;
}

/* The top strip is the drag handle, behind the buttons and the ID. */
.background-drag-handle {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 32px;
  cursor: grab;
}

.drag-reorder-dragging {
  opacity: 0.4;
}

.drag-reorder-side-before {
  border-left: 3px solid var(--v-primary-base, #1976d2) !important;
}

.drag-reorder-side-after {
  border-right: 3px solid var(--v-primary-base, #1976d2) !important;
}

.background-collapse-btn {
  top: 2px !important;
  left: 4px !important;
  box-shadow: none !important;
}

.background-id-badge {
  position: absolute;
  top: 8px;
  left: 32px;
  font-size: 0.75rem;
  font-family: monospace;
  opacity: 0.6;
}

.background-corner-toolbar {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  gap: 4px;
}

/* The name and the size on one line, clear of the buttons in the corner above. */
.background-name-row {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 20px;
}

.background-name-row .background-name-field {
  margin-top: 0;
  padding-top: 12px;
}

.background-name-row .background-name-field:first-child {
  flex: 1 1 160px;
}

.map-7800-size {
  flex: 0 0 100px;
}

.map-7800-canvas {
  margin-top: 16px;
}

/* A thin frame, so a map's edge shows where its tiles are as light as the card. */
.map-7800-canvas >>> .tile-map-canvas {
  outline: 1px solid rgba(0, 0, 0, 0.24);
  outline-offset: -1px;
}
</style>
