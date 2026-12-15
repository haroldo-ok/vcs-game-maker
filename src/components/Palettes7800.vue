<template>
  <!-- The 8 palettes of an Atari 7800 project (3 colors each, P0C1 to P7C3), in the toolbar of the Sprites and Playfield tabs. A click
       on a card picks that palette (the tab gives it to what is selected); a click on a color changes the color for the whole project.
       The section folds away like the Quick colors of a 2600 project (components/QuickColorPalette.vue). -->
  <div class="palettes-7800-root" :class="{'palettes-7800-collapsed': collapsed}">
    <div class="palettes-7800-label-row">
      <v-btn
        icon
        x-small
        :title="collapsed ? 'Show palettes' : 'Hide palettes'"
        class="palettes-7800-collapse-btn"
        @click="toggle"
      >
        <v-icon small>{{ collapsed ? 'mdi-chevron-right' : 'mdi-chevron-down' }}</v-icon>
      </v-btn>
      <div class="palettes-7800-section-label">Palettes</div>
    </div>
    <div v-if="!collapsed" class="palettes-7800">
      <div
        v-for="(colors, palette) in palettes"
        :key="palette"
        class="palette-7800"
        :class="{'palette-7800-selected': selected.includes(palette), 'palette-7800-unusable': !usable.includes(palette)}"
        :title="cardTitle(palette)"
        @click="$emit('select', palette)"
      >
        <span class="palette-7800-label">P{{ palette }}</span>
        <span v-for="(color, c) in colors" :key="c" class="palette-7800-color" @click.stop>
          <color-swatch-picker
            :value="color"
            atari7800
            square
            :allow-clear="false"
            :title="`P${palette}C${c + 1}: click to change`"
            @input="(byte) => setColor(palette, c, byte)"
          />
        </span>
      </div>
    </div>
    <!-- The colors to draw with (of what is worked on), shown when the palettes are folded too. -->
    <div v-if="drawColors" class="draw-values-7800" title="The color to draw with">
      <span class="palette-7800-label">Draw</span>
      <div
        v-for="(css, v) in drawColors"
        :key="v"
        class="draw-value-7800"
        :class="{'draw-value-7800-selected': v + 1 === drawValue}"
        :style="{backgroundColor: css}"
        :title="`Color ${v + 1}`"
        @click="$emit('update:drawValue', v + 1)"
      />
    </div>
  </div>
</template>

<script>
import {computed, defineComponent} from '@vue/composition-api';

import ColorSwatchPicker from './ColorSwatchPicker.vue';
import {useConfigurationStorage} from '../hooks/project';
import {useCollapsedIds} from '../hooks/collapse';
import {palettes7800Of} from '../utils/sprite-7800';

// (The folded state is kept in the tab's view storage, under a fixed id just for it.)
const ENTRY = {id: 'palettes-7800'};

export default defineComponent({
  name: 'Palettes7800',
  components: {ColorSwatchPicker},
  props: {
    // The palettes shown selected (the ones the colors of what is worked on come from).
    selected: {type: Array, default: () => []},
    // The palettes what is worked on can take colors from; the others are dimmed.
    usable: {type: Array, default: () => [0, 1, 2, 3, 4, 5, 6, 7]},
    cardTitle: {type: Function, default: (palette) => `Palette ${palette}`},
    // The view storage name the folded state is kept under.
    collapseName: {type: String, required: true},
    // The colors to draw with (CSS colors, value 1 first) and the one picked (update:drawValue); no Draw row without them.
    drawColors: {type: Array, default: null},
    drawValue: {type: Number, default: 1},
  },
  setup(props) {
    const configurationStorage = useConfigurationStorage();
    const palettes = computed(() => palettes7800Of(configurationStorage.value || {}));
    const {isCollapsed, toggleCollapsed} = useCollapsedIds(props.collapseName);
    const collapsed = computed(() => isCollapsed(ENTRY));
    const toggle = () => toggleCollapsed(ENTRY);
    const setColor = (palette, c, byte) => {
      if (byte == null) return;
      const config = configurationStorage.value || {};
      const next = palettes7800Of(config).map((colors) => colors.slice());
      next[palette][c] = byte;
      configurationStorage.value = {...config, palettes7800: next};
    };
    return {palettes, collapsed, toggle, setColor};
  },
});
</script>

<style scoped>
/* The chevron and label, the same look as the Quick colors of components/QuickColorPalette.vue. */
.palettes-7800-root {
  padding-top: 6px;
}

.palettes-7800-label-row {
  display: flex;
  align-items: center;
  gap: 2px;
}

.palettes-7800-collapse-btn {
  margin-left: -4px;
  margin-top: -6px;
  min-width: 0;
  height: 16px !important;
  width: 16px !important;
}

.palettes-7800-section-label {
  font-size: 12px;
  color: rgba(0, 0, 0, 0.6);
  margin-top: -2px;
  margin-bottom: 2px;
  transform: translateY(-2px);
}

.palettes-7800-collapsed .palettes-7800-section-label {
  margin-bottom: 0;
}

.palettes-7800-collapsed {
  margin-bottom: -4px;
}

.palettes-7800 {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  margin-top: 4px;
}

/* A palette is a card, outlined like the frame worked on when it is that frame's palette. */
.palette-7800 {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px 6px 3px 4px;
  border: 1px solid rgba(0, 0, 0, 0.24);
  border-radius: 4px;
  cursor: pointer;
}

.palette-7800-selected {
  border-color: var(--v-primary-base, #1976d2);
  outline: 2px solid var(--v-primary-base, #1976d2);
}

.palette-7800-unusable {
  opacity: 0.45;
  border-style: dashed;
}

.palette-7800-color {
  display: inline-flex;
}

.palette-7800-label {
  font-size: 12px;
  margin-right: 2px;
}

/* The Draw row: as far under the cards as the cards are apart, its squares the size of the cards' colors. */
.draw-values-7800 {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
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
