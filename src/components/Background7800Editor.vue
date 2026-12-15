<template>
  <!-- The Playfield tab of an Atari 7800 project: a tile set and maps painted with its tiles (see utils/tiles-7800.js). -->
  <div class="background-7800">
    <p class="v-messages theme--light v-messages__message background-intro-paragraph">
      Atari 7800: a background is a map of tiles. Draw the tiles here (each 2 bytes wide, as tall as a zone, in a palette of the Sprites
      tab), mark the ones sprites stop at as Solid, then click a tile and paint the maps with it (Alt+click or right click picks the tile
      under the pointer; the Empty tile erases). Set one as the active background with a "Playfield" block (Actions tab). A map wider or
      taller than the screen can be scrolled; the yellow frame is what the screen shows at the start.
    </p>

    <graphic-editor-toolbar
      :active-editor="activeEditor"
      card-columns-what="tiles"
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
        <div class="draw-values-7800" title="The color to draw with">
          <span class="palette-7800-label">Draw</span>
          <div
            v-for="(css, v) in indexColors(activeTile)"
            :key="v"
            class="draw-value-7800"
            :class="{'draw-value-7800-selected': v + 1 === drawValue}"
            :style="{backgroundColor: css}"
            :title="`Color ${v + 1}`"
            @click="drawValue = v + 1"
          />
        </div>
      </template>
    </graphic-editor-toolbar>

    <div class="section-7800-header">
      <span class="text-subtitle-1 section-7800-title">Tiles</span>
      <v-select
        class="tiles-7800-format"
        :value="format"
        :items="formatItems"
        label="Format"
        dense
        hide-details
        @change="handleSetFormat"
      />
      <v-btn small :disabled="tiles.length >= maxTiles" @click="handleAddTile">
        <v-icon small left>mdi-plus</v-icon>Add tile
      </v-btn>
    </div>
    <div class="tiles-7800" :style="{gridTemplateColumns: `repeat(auto-fill, ${tileCardWidth}px)`}">
      <v-card
        outlined
        :ripple="false"
        class="tile-7800-card"
        :class="{'tile-7800-selected': paintTileId === 0}"
        title="The Empty tile: paints no tile (erases)"
        @click="paintTileId = 0"
      >
        <div class="tile-7800-header">
          <span class="tile-7800-label">Empty</span>
        </div>
        <!-- (Framed as a tile's editor is, so the Empty tile is the size of the others.) -->
        <v-sheet outlined rounded class="tile-7800-empty-frame" :style="{width: `${tileEditorWidth}px`}">
          <div class="tile-7800-empty-box" :style="{paddingBottom: `${100 * tileBoxHeight / tileBoxWidth}%`}" />
        </v-sheet>
        <div class="tile-7800-note">Paints no tile: erases.</div>
      </v-card>
      <v-card
        v-for="(tile, index) in tiles"
        :key="tile.id"
        outlined
        :ripple="false"
        class="tile-7800-card"
        :class="{'tile-7800-selected': paintTileId === tile.id}"
        @click="paintTileId = tile.id"
      >
        <div class="tile-7800-header">
          <span class="tile-7800-label">Tile {{ index + 1 }}</span>
          <v-btn
            v-if="tiles.length > 1"
            icon
            small
            title="Delete this tile (the maps lose it too)"
            @click.stop="handleDeleteTile(tile)"
          >
            <v-icon small>mdi-delete</v-icon>
          </v-btn>
        </div>
        <div class="tile-7800-editor" :style="{width: `${tileEditorWidth}px`}">
          <pixel-editor
            :ref="`tileEditor_${tile.id}`"
            :width="tileWidth"
            :height="zoneHeight"
            :aspectRatio="tileAspect"
            v-model="tile.pixels"
            :fgColor="drawColor(tile)"
            :indexColors="indexColors(tile)"
            :cellColors="cellColors(tile)"
            :cellColorsCover="true"
            :normalizePixels="normalizer"
            :allowChangingHeight="false"
            :showGrid="showPixelGrid"
            :hideToolbar="true"
            :name="`tile${index + 1}`"
            @pick-value="(value) => { drawValue = value; }"
            @input="save"
            @activate="(editor) => handleActivate(editor, tile)"
          />
        </div>
        <div class="tile-7800-controls" @click.stop>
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
      </v-card>
    </div>

    <div class="section-7800-header maps-7800-header">
      <span class="text-subtitle-1 section-7800-title">Maps</span>
      <v-btn small @click="handleAddMap">
        <v-icon small left>mdi-plus</v-icon>Add map
      </v-btn>
    </div>
    <v-card v-for="background in backgrounds" :key="background.id" outlined :ripple="false" class="map-7800-card">
      <div class="map-7800-controls">
        <v-text-field
          class="map-7800-name"
          :value="background.name"
          label="Name"
          dense
          hide-details
          @change="(name) => handleSetBackgroundName(background, name)"
        />
        <v-text-field
          class="map-7800-size"
          :value="background.map7800.width"
          type="number"
          :min="screenColumns"
          :max="maxMapWidth"
          label="Width (tiles)"
          dense
          hide-details
          @change="(value) => handleResize(background, value, background.map7800.height)"
        />
        <v-text-field
          class="map-7800-size"
          :value="background.map7800.height"
          type="number"
          min="1"
          :max="maxMapHeight"
          label="Height (tiles)"
          dense
          hide-details
          @change="(value) => handleResize(background, background.map7800.width, value)"
        />
        <v-spacer />
        <v-btn
          v-if="backgrounds.length > 1"
          icon
          small
          title="Delete this map"
          @click="handleDeleteMap(background)"
        >
          <v-icon small>mdi-delete</v-icon>
        </v-btn>
      </div>
      <div class="map-7800-canvas">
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
</template>

<script>
import Vue from 'vue';
import {computed, defineComponent, getCurrentInstance, onMounted, ref, watch} from '@vue/composition-api';
import GraphicEditorToolbar from './GraphicEditorToolbar.vue';
import EditorZoom from './EditorZoom.vue';
import PixelEditor from './PixelEditor.vue';
import PixelGridToggle from './PixelGridToggle.vue';
import TileMapCanvas from './TileMapCanvas.vue';
import {useBackgroundsStorage, useConfigurationStorage} from '../hooks/project';
import {options7800Of} from '../hooks/rom-7800';
import {processBackgroundStorageDefaults} from '../blocks/background';
import {recordFieldsChange} from '../utils/row-color-history';
import {CLOCK_ASPECT} from '../utils/pixel-aspect';
import {FORMATS_7800, FORMAT_DESCRIPTIONS_7800, cellColors7800Of, clampValue, formatsOfScreen, indexColors7800Of, palettes7800Of,
  shownColor, shownCss} from '../utils/sprite-7800';
import {MAX_MAP_HEIGHT_7800, MAX_MAP_WIDTH_7800, MAX_TILES_7800, emptyMap, ensureTiles7800, fitTilePixels,
  mapRowsOf, resizeMap, scoreShown7800, screenTilesAcrossOf, solidBlockTile, tileClocksOf, tileFormatOf, tileWidthOf} from '../utils/tiles-7800';

export default defineComponent({
  name: 'Background7800Editor',
  components: {GraphicEditorToolbar, EditorZoom, PixelEditor, PixelGridToggle, TileMapCanvas},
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
    watch(() => [options.value.zoneHeight, options.value.screenHeight, options.value.displayMode, scoreShown.value], ensure);

    const tiles = computed(() => (data.value && data.value.tiles7800) || []);
    const backgrounds = computed(() => (data.value && data.value.backgrounds) || []);
    const format = computed(() => tileFormatOf(data.value, options.value.displayMode));
    const formatItems = computed(() => formatsOfScreen(options.value.displayMode)
        .map((value) => ({value, text: `${value}: ${FORMAT_DESCRIPTIONS_7800[value] || ''}`})));
    const tileWidth = computed(() => tileWidthOf(format.value));
    const screenColumns = computed(() => screenTilesAcrossOf(format.value));
    const palettes = computed(() => palettes7800Of(config.value));
    const step = computed(() => FORMATS_7800[format.value].paletteStep);
    const paletteItems = computed(() => Array.from({length: 8 / step.value}, (_, i) => i * step.value)
        .map((palette) => ({value: palette, text: step.value > 1 ? `${palette} to ${palette + step.value - 1}` : String(palette)})));
    const tilePalette = (tile) => {
      const palette = Math.max(0, Math.min(7, Number(tile && tile.palette7800) || 0));
      return palette - (palette % step.value);
    };

    // On screen a tile is 8 color clocks wide, 4 in the formats of fewer pixels a byte (a clock is 1.82 times as wide as a line is tall:
    // utils/pixel-aspect.js) and a zone of lines tall; in the maps a line is a CSS pixel at the zoom 1, the tile editors are 4 times as
    // big.
    const zoom = ref(2);
    const tileAspect = computed(() => (tileClocksOf(format.value) * CLOCK_ASPECT) / zoneHeight.value);
    const tileBoxHeight = computed(() => zoneHeight.value * zoom.value);
    const tileBoxWidth = computed(() => Math.round(tileBoxHeight.value * tileAspect.value));
    const tileEditorWidth = computed(() => tileBoxWidth.value * 4);
    // A tile card: as wide as the tile's editor, at least as wide as its controls, with the card's padding (12px each side).
    const tileCardWidth = computed(() => Math.max(tileEditorWidth.value, 132) + 24);
    const showPixelGrid = ref(true);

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

    // The tile the maps are painted with (0: Empty).
    const paintTileId = ref((tiles.value[0] || {}).id || 0);

    // Every change can be undone (the toolbar's Undo): the fields it touches are copied before and after (see recordFieldsChange).
    const change = (targets, makeChange, key) => {
      recordFieldsChange(targets, makeChange, {key, afterChange: save});
      save();
    };
    const allMaps = () => backgrounds.value.map((background) => ({owner: background, fields: ['map7800']}));

    // (A format of narrower tiles has more across the screen: a map narrower than the screen gets empty columns on the right.)
    const handleSetFormat = (value) => change([{owner: data.value, fields: ['tileFormat7800', 'tiles7800']}, ...allMaps()], () => {
      Vue.set(data.value, 'tileFormat7800', value);
      const width = tileWidthOf(value);
      data.value.tiles7800.forEach((tile) => {
        tile.pixels = fitTilePixels(tile.pixels, width, zoneHeight.value).map((row) => row.map((pixel) => clampValue(value, pixel)));
      });
      const across = screenTilesAcrossOf(value);
      backgrounds.value.forEach((background) => {
        if (background.map7800.width < across) Vue.set(background, 'map7800', resizeMap(background.map7800, across, background.map7800.height));
      });
    });
    const handleAddTile = () => change([{owner: data.value, fields: ['tiles7800']}], () => {
      const id = Math.max(0, ...tiles.value.map((tile) => tile.id)) + 1;
      const tile = solidBlockTile(id, format.value, zoneHeight.value);
      tile.pixels = tile.pixels.map((row) => row.map(() => 0));
      tile.solid = false;
      data.value.tiles7800.push(tile);
      paintTileId.value = id;
    });
    const handleDeleteTile = (tile) => change([{owner: data.value, fields: ['tiles7800']}, ...allMaps()], () => {
      data.value.tiles7800 = data.value.tiles7800.filter((other) => other.id !== tile.id);
      backgrounds.value.forEach((background) => {
        background.map7800.cells = background.map7800.cells.map((row) => row.map((id) => (id === tile.id ? 0 : id)));
      });
      if (paintTileId.value === tile.id) paintTileId.value = (data.value.tiles7800[0] || {}).id || 0;
      if (activeTileId.value === tile.id) {
        activeTileId.value = null;
        activeEditor.value = null;
      }
    });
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
      paintTileId.value = background.map7800.cells[y][x] || 0;
    };
    const handleResize = (background, width, height) => {
      const w = Math.max(screenColumns.value, Math.min(MAX_MAP_WIDTH_7800, Math.round(Number(width)) || screenColumns.value));
      const h = Math.max(1, Math.min(MAX_MAP_HEIGHT_7800, Math.round(Number(height)) || 1));
      if (w === background.map7800.width && h === background.map7800.height) return;
      change([{owner: background, fields: ['map7800']}], () => Vue.set(background, 'map7800', resizeMap(background.map7800, w, h)));
    };
    const handleSetBackgroundName = (background, name) => change([{owner: background, fields: ['name']}], () => Vue.set(background, 'name', name));
    const handleAddMap = () => change([{owner: data.value, fields: ['backgrounds']}], () => {
      const id = Math.max(0, ...backgrounds.value.map((background) => background.id)) + 1;
      const template = processBackgroundStorageDefaults({value: null}).backgrounds[0];
      data.value.backgrounds.push({...template, id, name: 'Background',
        map7800: emptyMap(screenColumns.value, mapRowsOf(options.value, scoreShown.value), (tiles.value[0] || {}).id || 0)});
    });
    const handleDeleteMap = (background) => change([{owner: data.value, fields: ['backgrounds']}], () => {
      data.value.backgrounds = data.value.backgrounds.filter((other) => other.id !== background.id);
    });

    onMounted(() => {
      paintTileId.value = (tiles.value[0] || {}).id || 0;
    });

    return {
      tiles, backgrounds, format, formatItems, tileWidth, zoneHeight, paletteItems, tilePalette, zoom, tileAspect, tileBoxWidth, tileBoxHeight, tileEditorWidth, tileCardWidth,
      showPixelGrid, drawValue, indexColors, drawColor, cellColors, normalizer, activeTileId, activeEditor, activeTile, handleActivate,
      tilePictures, paintTileId, strokeKey, save, handleSetFormat, handleAddTile, handleDeleteTile, handleSetTileField, handlePaint,
      handlePick, handleResize, handleSetBackgroundName, handleAddMap, handleDeleteMap,
      maxTiles: MAX_TILES_7800, maxMapWidth: MAX_MAP_WIDTH_7800, maxMapHeight: MAX_MAP_HEIGHT_7800,
      screenColumns,
      screenRows: computed(() => mapRowsOf(options.value, scoreShown.value)),
    };
  },
});
</script>

<style scoped>
/* The headers of the Tiles and Maps sections: the title, then its controls, on one line. */
.section-7800-header {
  display: flex;
  align-items: flex-end;
  gap: 16px;
  margin: 16px 0 12px;
}

.section-7800-title {
  min-width: 48px;
  line-height: 32px;
}

.tiles-7800-format {
  flex: 0 1 320px;
}

.maps-7800-header {
  margin-top: 24px;
}

/* The tiles: cards of one size, in rows. */
.tiles-7800 {
  display: grid;
  gap: 12px;
}

.tile-7800-card {
  display: flex;
  flex-direction: column;
  padding: 8px 12px 12px;
  cursor: pointer;
}

.tile-7800-card.tile-7800-selected {
  border-color: var(--v-primary-base, #1976d2);
  box-shadow: 0 0 0 1px var(--v-primary-base, #1976d2);
}

.tile-7800-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 28px;
  margin-bottom: 4px;
}

.tile-7800-label {
  font-size: 0.75rem;
  font-family: monospace;
  opacity: 0.75;
}

.tile-7800-editor {
  margin: 0 auto;
}

/* The pixel editor's card: 16px of padding at the sides and top, 8px at the bottom. */
.tile-7800-empty-frame {
  margin: 0 auto;
  padding: 16px 16px 8px;
}

.tile-7800-empty-box {
  background: repeating-conic-gradient(#444 0% 25%, #222 0% 50%) 50% / 12px 12px;
}

.tile-7800-note {
  margin-top: 12px;
  font-size: 0.75rem;
  opacity: 0.6;
}

.tile-7800-controls {
  margin-top: 16px;
}

.tile-7800-controls .v-input--checkbox {
  margin-top: 8px;
}

/* A map: its name and size on one line, the delete button at the end, then the map. */
.map-7800-card {
  padding: 12px 16px 16px;
  margin-bottom: 16px;
}

.map-7800-controls {
  display: flex;
  align-items: flex-end;
  gap: 16px;
  margin-bottom: 12px;
}

.map-7800-name {
  flex: 0 1 240px;
}

.map-7800-size {
  flex: 0 0 110px;
}

.map-7800-canvas {
  overflow-x: auto;
}

.draw-values-7800 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
}

.palette-7800-label {
  font-size: 0.75rem;
  margin-right: 4px;
}

.draw-value-7800 {
  width: 20px;
  height: 20px;
  border: 1px solid rgba(0, 0, 0, 0.4);
  border-radius: 2px;
  cursor: pointer;
}

.draw-value-7800-selected {
  outline: 2px solid var(--v-primary-base, #1976d2);
  outline-offset: 1px;
}
</style>
