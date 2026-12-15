'use strict';

// The console a project is for (Options tab: Console): the Atari 2600, or the Atari 7800 (alpha), whose games are written in 7800basic
// (generators/b7800.js) and built by hooks/rom-7800.js. Here, apart from the build, so the blocks and the toolbox can ask too.
import {computed} from '@vue/composition-api';
import {useConfigurationStorage} from '../hooks/project';

export const CONSOLE_7800 = '7800';
// For now the Console choice is only in the development server (npm run serve): a production build hides the Options tab's Console
// select and treats every project as a 2600 one, whatever its saved configuration says (public/index.html checks the same).
export const CONSOLE_CHOICE_ENABLED = process.env.NODE_ENV === 'development';
export const is7800 = (config) => CONSOLE_CHOICE_ENABLED && !!config && config.console === CONSOLE_7800;
// The project in the editor.
export const projectIs7800 = () => {
  const storage = useConfigurationStorage();
  return is7800(storage && storage.value);
};

// The 7800's sprites: Player 0 up to this many (Options tab: Sprites), drawn every frame by the build (generators/b7800/sprites.js).
export const SPRITE_COUNTS_7800 = [2, 4, 8, 12, 16, 24, 32];
export const DEFAULT_SPRITE_COUNT_7800 = 8;

// The choices of the palette fields of a 7800 project (the Score tab's Score palette, the Text tab's Text palette) and of the
// Score tab's Score color (a color of the palette).
export const PALETTE_ITEMS_7800 = [0, 1, 2, 3, 4, 5, 6, 7].map((value) => ({value, text: `Palette ${value}`}));
export const PALETTE_COLOR_ITEMS_7800 = [1, 2, 3].map((value) => ({value, text: `Color ${value}`}));

// One setting of the stored configuration for a field to bind to (v-model): the stored value, or the fallback when there is none;
// a change is merged into the rest of the configuration.
export const configSetting = (storage, key, fallback) => computed({
  get: () => {
    const value = (storage.value || {})[key];
    return value === undefined ? fallback : value;
  },
  set: (value) => {
    storage.value = {...(storage.value || {}), [key]: value};
  },
});
export const spriteCount7800 = (config) => {
  const count = Number(config && config.sprites7800);
  return SPRITE_COUNTS_7800.includes(count) ? count : DEFAULT_SPRITE_COUNT_7800;
};
