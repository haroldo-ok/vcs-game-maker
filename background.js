const {app, BrowserWindow, Menu, MenuItem, dialog, ipcMain, screen, shell} = require('electron/main');
const path = require('path');
const fs = require('fs');
const os = require('os');
const {execFile} = require('child_process');

// Electron doesn't show a right-click context menu on its own - build one
// per-click from the params Electron already computes (isEditable/selection
// text/editFlags) rather than a fixed one, so it only offers actions that
// are actually valid for whatever the user right-clicked.
const showContextMenu = (win, params) => {
  const menu = new Menu();
  if (params.isEditable) {
    menu.append(new MenuItem({role: 'cut', enabled: params.editFlags.canCut}));
    menu.append(new MenuItem({role: 'copy', enabled: params.editFlags.canCopy}));
    menu.append(new MenuItem({role: 'paste', enabled: params.editFlags.canPaste}));
    menu.append(new MenuItem({role: 'selectAll'}));
  } else if (params.selectionText) {
    menu.append(new MenuItem({role: 'copy'}));
  }
  if (menu.items.length) menu.popup({window: win});
};

const createWindow = () => {
  const win = new BrowserWindow({
    width: 800,
    height: 600,
    // The window/taskbar icon on Linux (Windows and macOS take theirs from
    // the packaged app).
    icon: path.join(__dirname, 'build', 'icons', '512x512.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  win.removeMenu();
  win.setMenuBarVisibility(false);

  // A link or window.open() to a web page (the About tab's links, for one)
  // opens in the system's browser rather than a new Electron window.
  win.webContents.setWindowOpenHandler(({url}) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return {action: 'deny'};
  });

  // The emulator's Write ROM button talks to a Harmony Cart over Web Serial (src/utils/harmony-serial.js). Electron shows no
  // serial ports to the page until it is told it may: navigator.serial.getPorts() lists the ports this handler allows, and a
  // requestPort() takes a USB serial chip a Harmony Cart may use (FTDI, WCH CH340/CH341, Silicon Labs), else the first port, as there is no
  // chooser of Chrome's here.
  const serialSession = win.webContents.session;
  serialSession.setDevicePermissionHandler((details) => details.deviceType === 'serial');
  serialSession.on('select-serial-port', (event, portList, webContents, callback) => {
    event.preventDefault();
    // (vendorId is the USB vendor number as a decimal string.)
    const likely = portList.find((port) => [0x0403, 0x1A86, 0x10C4].includes(Number(port.vendorId)));
    const port = likely || portList[0];
    callback(port ? port.portId : '');
  });

  // A hidden key combination, Ctrl+Shift+Alt+1 (Cmd+Shift+Option+1 on macOS), makes the page in the window exactly 1920x1080 screen
  // pixels (for screenshots and recordings at 1080p); full screen and maximized are left first, as a maximized window keeps its size. Not
  // shown anywhere in the app. (The key is told by its place, Digit1, so Shift does not turn it into "!".) The window's size is set in
  // the display's scaled pixels, so 1920x1080 is divided by its scaling: 1280x720 at 150%. (At a scaling that does not divide them, 175%,
  // it is the nearest, a pixel or so off.)
  win.webContents.on('before-input-event', (event, input) => {
    const command = process.platform === 'darwin' ? input.meta : input.control;
    if (input.type !== 'keyDown' || !command || !input.shift || !input.alt || input.code !== 'Digit1') return;
    event.preventDefault();
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor || 1;
    win.setContentSize(Math.round(1920 / scale), Math.round(1080 / scale));
  });

  win.loadFile('dist/index.html');
  win.webContents.on('context-menu', (event, params) => showContextMenu(win, params));
};

// "Browse..." on the Options tab's Stella field - a plain native file picker,
// filtered to executables on Windows (Stella.exe) and left unfiltered
// elsewhere (macOS/Linux Stella builds aren't a single, predictable
// extension the way Windows .exe is - an app bundle on macOS is itself a
// directory, and a Linux build might be a plain extensionless binary or an
// AppImage). Returns null (not '') when the user cancels, so the renderer
// can tell "cancelled" apart from "cleared the field" without a separate
// flag.
ipcMain.handle('stella:pick-path', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const filters = process.platform === 'win32' ?
    [{name: 'Programs', extensions: ['exe']}, {name: 'All Files', extensions: ['*']}] :
    [{name: 'All Files', extensions: ['*']}];
  const result = await dialog.showOpenDialog(win, {
    title: 'Locate the Stella executable',
    properties: ['openFile'],
    filters,
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

// "Test in Stella" (App.vue) - writes the just-compiled ROM bytes to a temp
// file (Stella, like every standalone 2600 emulator, only takes a ROM as a
// file path argument, not piped/inline data), then launches Stella pointed
// at it with its own default settings (no extra CLI flags - "automatically
// open the ROM with default settings" was the explicit request, and Stella
// already remembers whatever the user last configured in its own UI across
// runs). One fixed temp filename (not a fresh one per launch) so repeated
// "Test in Stella" clicks don't leave an ever-growing pile of stale ROMs
// behind in the OS temp directory. execFile (not exec) - the ROM path is
// passed as its own argv entry, never interpolated into a shell string, so
// a path containing spaces or shell-meaningful characters can't break the
// invocation or be interpreted as shell syntax. Detached and unref'd so
// Stella keeps running (and this app doesn't wait on it) after this handler
// returns - matches how a real "launch an external app" action should
// behave, not a blocking subprocess call.
ipcMain.handle('stella:launch', async (event, {stellaPath, romBytes}) => {
  if (!stellaPath) return {success: false, error: 'No Stella path configured.'};
  const romPath = path.join(os.tmpdir(), 'vcs-game-maker-preview.bin');
  try {
    fs.writeFileSync(romPath, Buffer.from(romBytes));
  } catch (err) {
    return {success: false, error: `Couldn't write the ROM to a temp file: ${err.message}`};
  }
  return new Promise((resolve) => {
    const child = execFile(stellaPath, [romPath], (err) => {
      // ENOENT here specifically means the STELLA PATH itself doesn't exist/
      // isn't executable (execFile's own spawn failure, not anything Stella
      // did after starting) - the one failure mode worth a specific message
      // for, since it's directly actionable ("check the path on the Options
      // tab"). Any other error surfaces via its own message rather than a
      // second hardcoded string, since there's no other single common case
      // worth special-casing here.
      if (!err) return;
      if (err.code === 'ENOENT') {
        resolve({success: false, error: `No executable found at "${stellaPath}".`});
      } else {
        resolve({success: false, error: err.message});
      }
    });
    child.unref();
    // Resolve success immediately once the process has actually spawned,
    // rather than waiting for it to exit (Stella is a long-running GUI app -
    // waiting for exit would mean the button just spins until the user
    // closes Stella again).
    child.once('spawn', () => resolve({success: true}));
  });
});

// Project.vue's own "Save"/"Save As"/"Open Project" - the renderer's
// SUPPORTS_FILE_SYSTEM_ACCESS check (window.showSaveFilePicker/
// showOpenFilePicker) is always false in this Electron build (that API
// isn't exposed to Electron renderers the way it is in Chrome), so without
// these, "Save" silently fell all the way back to "Save As..." behavior
// (a picker on every click) - a real reported bug, not the intended
// browsers-only fallback that check's own comment describes. These give
// the desktop build its own equivalent: a real native save/open dialog
// backed by Node's fs, with the resulting absolute path handed back to the
// renderer to remember for later silent "Save" calls (see
// utils/file-handle-storage.js's own persistActiveFilePath).
ipcMain.handle('project:save-as', async (event, {content, suggestedName}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(win, {
    title: 'Save VCS Game Maker Project',
    defaultPath: suggestedName,
    filters: [{name: 'VCS Game Maker Project', extensions: ['vcsgm']}],
  });
  if (result.canceled || !result.filePath) return null;
  fs.writeFileSync(result.filePath, content, 'utf8');
  return {path: result.filePath, name: path.basename(result.filePath)};
});

ipcMain.handle('project:save', async (event, {filePath, content}) => {
  try {
    fs.writeFileSync(filePath, content, 'utf8');
    return true;
  } catch (err) {
    console.error('Error while saving project file', err);
    return false;
  }
});

ipcMain.handle('project:open', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: 'Open VCS Game Maker Project',
    properties: ['openFile'],
    filters: [{name: 'VCS Game Maker Project', extensions: ['vcsgm']}],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const filePath = result.filePaths[0];
  const content = fs.readFileSync(filePath, 'utf8');
  return {path: filePath, name: path.basename(filePath), content};
});

// Used to double-check a path restored from a previous session (see
// utils/file-handle-storage.js's own loadPersistedFilePath) still points
// at a real file before trusting it as a silent "Save" target - the file
// may have been moved/deleted since, the Electron-side equivalent of the
// browser path's own queryPermission() === 'denied' check.
ipcMain.handle('project:path-exists', async (event, filePath) => {
  try {
    return fs.existsSync(filePath);
  } catch (err) {
    return false;
  }
});

// The Harmony popup's SD card choice (src/utils/harmony-sd.js): pick the SD card's folder, list the ROMs on it, save a file onto it.
// The folder is the one picked in the dialog (the renderer keeps its path for next time); files are only listed and written in it.
ipcMain.handle('harmony:pick-sd-folder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: 'Pick the Harmony Cart\'s SD card',
    properties: ['openDirectory'],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

// The ROM files under the folder (the extensions the HarmonyCart program opens as ROMs), as paths from it with their sizes; at most
// 5 folders deep and 5000 files, leaving out hidden and system folders.
const SD_ROM_EXTENSIONS = new Set(['a26', 'bin', 'rom', '2k', '4k', 'f4', 'f4s', 'f6', 'f6s', 'f8', 'f8s', 'fa', 'fe', '3f', '3e',
  'e0', 'e7', 'cv', 'ua', 'ar', 'dpc', '084', 'cu']);
ipcMain.handle('harmony:list-sd', async (event, folder) => {
  const roms = [];
  const walk = (dir, prefix, depth) => {
    if (depth > 5 || roms.length >= 5000) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, {withFileTypes: true});
    } catch (err) {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'System Volume Information') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, `${prefix}${entry.name}/`, depth + 1);
      else if (SD_ROM_EXTENSIONS.has(path.extname(entry.name).slice(1).toLowerCase())) {
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch (err) {
          // (Size unknown.)
        }
        roms.push({path: `${prefix}${entry.name}`, size});
      }
    }
  };
  if (!folder || !fs.existsSync(folder)) return null;
  walk(folder, '', 0);
  return roms;
});

ipcMain.handle('harmony:write-sd', async (event, {folder, name, bytes}) => {
  // Only a plain file name goes in the picked folder.
  if (!folder || !name || name !== path.basename(name)) return {success: false, error: 'Not a file name.'};
  try {
    fs.writeFileSync(path.join(folder, name), Buffer.from(bytes));
    return {success: true};
  } catch (err) {
    return {success: false, error: err.message};
  }
});

// The app has no menu bar. Windows and Linux get none at all (their text fields handle Ctrl+C, Ctrl+V and the other
// editing shortcuts without one). macOS always has a system menu bar and takes its Cmd+C, Cmd+V and Cmd+A from an Edit
// menu, so there it is kept but hidden (visible: false hides it from the menu bar while its accelerators stay
// registered, since Electron only stops firing an item's accelerator when the item is removed).
if (process.platform === 'darwin') {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Edit',
      visible: false,
      submenu: [
        {role: 'cut'},
        {role: 'copy'},
        {role: 'paste'},
        {role: 'selectAll'},
      ],
    },
  ]));
} else {
  Menu.setApplicationMenu(null);
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
