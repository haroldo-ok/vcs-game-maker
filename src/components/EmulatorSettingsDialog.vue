<template>
  <v-dialog v-model="open" width="520">
    <template v-slot:activator="{ on, attrs }">
      <v-btn
        icon
        small
        class="emulator-flat-icon-btn"
        title="Emulator Settings"
        v-bind="attrs"
        v-on="on"
      >
        <v-icon>mdi-cog-outline</v-icon>
      </v-btn>
    </template>
    <v-card>
      <v-card-title>Emulator Settings</v-card-title>
      <v-card-text class="emulator-settings-text">
        <v-select
          v-if="!js7800"
          :value="settings.backend"
          :items="backendItems"
          label="Emulator"
          :hint="backendNote"
          persistent-hint
          @change="(value) => update({backend: value})"
        />
        <v-select
          v-if="js7800"
          :value="settings.palette7800"
          :items="palette7800Items"
          label="Palette"
          hint="The colors the 7800 emulator shows. The editors keep the colors of ProSystem default."
          persistent-hint
          @change="(value) => update({palette7800: value})"
        />
        <v-select
          v-if="stellerator && !js7800"
          :value="settings.tvEmulation"
          :items="tvItems"
          label="TV signal"
          @change="(value) => update({tvEmulation: value})"
        />
        <v-slider
          v-if="effects"
          :value="Math.round(settings.phosphor * 100)"
          label="Phosphor glow"
          min="0"
          max="100"
          step="5"
          thumb-label
          hide-details
          class="emulator-settings-slider"
          @change="(value) => update({phosphor: value / 100})"
        >
          <template v-slot:append>{{ Math.round(settings.phosphor * 100) }}%</template>
        </v-slider>
        <v-slider
          v-if="effects"
          :value="Math.round(settings.scanlines * 100)"
          label="Scanlines"
          min="0"
          max="100"
          step="5"
          thumb-label
          hide-details
          class="emulator-settings-slider"
          @change="(value) => update({scanlines: value / 100})"
        >
          <template v-slot:append>{{ Math.round(settings.scanlines * 100) }}%</template>
        </v-slider>
        <v-slider
          v-if="effects"
          :value="settings.gamma"
          label="Gamma"
          min="0.5"
          max="2"
          step="0.05"
          thumb-label
          hide-details
          class="emulator-settings-slider"
          @change="(value) => update({gamma: value})"
        >
          <template v-slot:append>{{ settings.gamma.toFixed(2) }}</template>
        </v-slider>
        <v-select
          v-if="effects"
          :value="settings.scalingMode"
          :items="scalingItems"
          label="Scaling"
          hint="Effects are drawn on the GPU and cost nothing while all are off."
          persistent-hint
          @change="(value) => update({scalingMode: value})"
        />
        <v-select
          v-if="effects"
          :value="settings.fullscreenResolution"
          :items="fullscreenResolutionItems"
          label="Full screen resolution"
          hint="The tallest picture full screen draws. A lower one is lighter on the GPU and is scaled up to the display."
          persistent-hint
          @change="(value) => update({fullscreenResolution: value})"
        />
        <v-select
          v-if="effects"
          :value="settings.fullscreenScaling"
          :items="fullscreenScalingItems"
          label="Full screen scaling"
          hint="How the picture is scaled to the display in full screen."
          persistent-hint
          @change="(value) => update({fullscreenScaling: value})"
        />

        <v-select
          v-if="stellerator && !js7800"
          :value="settings.cpuAccuracy"
          :items="accuracyItems"
          label="CPU accuracy"
          hint="Changing the accuracy restarts the running ROM. Cycle exact models every bus access; Instruction is about 15% faster."
          persistent-hint
          @change="(value) => update({cpuAccuracy: value})"
        />
      </v-card-text>
      <v-card-actions class="emulator-settings-actions">
        <v-btn text @click="handleReset">Reset to defaults</v-btn>
        <v-spacer></v-spacer>
        <v-btn text @click="open = false">Close</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script>
'use strict';

import {
  EMULATOR_SETTINGS_DEFAULTS,
  getEmulatorInfo,
  saveEmulatorSettings,
  useEmulatorSettings,
} from '../hooks/emulator-settings';

export default {
  name: 'EmulatorSettingsDialog',
  data() {
    return {
      open: false,
      // What is running (a keypad ROM runs on gopher2600 whatever is chosen); read when the
      // dialog opens and after each change.
      info: null,
      backendItems: [
        {text: '6502.ts (fast, screen effects)', value: 'stellerator'},
        {text: 'gopher2600 (cycle-exact WebAssembly)', value: 'gopher2600'},
      ],
      // JS7800's palettes (see tools/js7800/worker-entry.js).
      palette7800Items: [
        {text: 'ProSystem default', value: 0},
        {header: 'Dark'},
        {text: 'Cool (dark)', value: 1},
        {text: 'Warm (dark)', value: 2},
        {text: 'Hot (dark)', value: 3},
        {header: 'Light'},
        {text: 'Cool (light)', value: 4},
        {text: 'Warm (light)', value: 5},
        {text: 'Hot (light)', value: 6},
      ],
      tvItems: [
        {text: 'Off (raw pixels)', value: 'none'},
        {text: 'Composite', value: 'composite'},
        {text: 'S-Video', value: 'svideo'},
      ],
      scalingItems: [
        {text: 'Sharp pixels', value: 'none'},
        {text: 'Smooth', value: 'bilinear'},
        {text: 'Quasi-integer (sharp, even pixels)', value: 'qis'},
      ],
      fullscreenScalingItems: [
        {text: 'Same as the window', value: 'same'},
        {text: 'Sharp pixels', value: 'none'},
        {text: 'Smooth', value: 'bilinear'},
        {text: 'Quasi-integer (sharp, even pixels)', value: 'qis'},
      ],
      fullscreenResolutionItems: [
        {text: 'Native (display resolution)', value: 'native'},
        {text: '2160p (4K)', value: '2160'},
        {text: '1440p', value: '1440'},
        {text: '1080p', value: '1080'},
        {text: '720p', value: '720'},
      ],
      accuracyItems: [
        {text: 'Cycle exact', value: 'cycle'},
        {text: 'Instruction (faster)', value: 'instruction'},
      ],
    };
  },
  computed: {
    settings() {
      return useEmulatorSettings().value;
    },
    // The effects and accuracy belong to 6502.ts.
    stellerator() {
      return this.settings.backend === 'stellerator';
    },
    // The open project is a 7800 one: the 7800 emulator runs (there is no choice of emulator), with its palette and the effects but
    // the TV signal (see public/index.html). The dialog shows only the settings of the emulator running.
    js7800() {
      return !!this.info && this.info.console === '7800';
    },
    effects() {
      return this.stellerator || this.js7800;
    },
    backendNote() {
      return this.stellerator ?
        '6502.ts is fast and has screen effects and the debug info.' :
        'gopher2600 emulates every clock of the console. It is slower, and has no screen effects.';
    },
  },
  watch: {
    open(isOpen) {
      if (isOpen) this.refreshInfo();
    },
  },
  methods: {
    refreshInfo() {
      this.info = getEmulatorInfo();
    },
    update(change) {
      saveEmulatorSettings({...this.settings, ...change});
      this.refreshInfo();
    },
    handleReset() {
      saveEmulatorSettings({...EMULATOR_SETTINGS_DEFAULTS});
      this.refreshInfo();
    },
  },
};
</script>

<style scoped>
/* The settings in a column, one gap between each, whatever is shown (each version of the dialog shows others): a field's hint
   ends its field, so the gap comes after it. */
.emulator-settings-text {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding-top: 8px !important;
  padding-bottom: 12px !important;
}

.emulator-settings-text > .v-input {
  flex: 0 0 auto;
  margin-top: 0;
  padding-top: 0;
}

/* The sliders: their label in line with the slider, as tall as a select's text. */
.emulator-settings-slider {
  min-height: 32px;
}

.emulator-settings-actions {
  padding-top: 6px !important;
}
</style>
