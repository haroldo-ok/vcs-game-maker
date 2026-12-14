'use strict';

// The console a project is for (Options tab: Console): the Atari 2600, or the Atari 7800 (alpha), whose games are written in 7800basic
// (generators/b7800.js) and built by hooks/rom-7800.js. Here, apart from the build, so the blocks and the toolbox can ask too.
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
