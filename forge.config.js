const {FusesPlugin} = require('@electron-forge/plugin-fuses');
const {FuseV1Options, FuseVersion} = require('@electron/fuses');
const path = require('path');

// The processor of the Windows installer: arm64 when the Windows ARM build says so (WIX_ARCH, see .github/workflows/build.yml), else
// the one the app is built for here (forge packages for the machine's processor): x64, or x86 on a 32-bit Node.
const WIX_ARCH = process.env.WIX_ARCH || ({arm64: 'arm64', ia32: 'x86'})[process.arch] || 'x64';

module.exports = {
  packagerConfig: {
    asar: true,
    // The AppImage maker and the VCS portable build look for the program under the package name, but the packager names it after the
    // product name (with spaces) unless told otherwise. Only Linux needs this; Windows and macOS keep the product name.
    ...(process.platform === 'linux' ? {executableName: 'vcs-game-maker'} : {}),
    // Without the extension: the packager adds .ico on Windows and .icns on
    // macOS (the AppImage gets its icon from its maker below).
    icon: 'build/icons/icon',
  },
  rebuildConfig: {},
  hooks: {
    // The fuses plugin below changes the program after Electron's own signature was made, and on Apple Silicon a program with a broken
    // signature is refused as damaged ("the package is corrupted"). Every macOS app is signed again here, ad hoc (no developer
    // account): macOS then opens it as an app from an unidentified developer (right click, Open) instead of calling it damaged.
    postPackage: async (forgeConfig, {platform, outputPaths}) => {
      if (platform !== 'darwin') return;
      const {execFileSync} = require('child_process');
      const fs = require('fs');
      outputPaths.forEach((outputPath) => {
        fs.readdirSync(outputPath).filter((name) => name.endsWith('.app')).forEach((name) => {
          execFileSync('codesign', ['--force', '--deep', '--sign', '-', path.join(outputPath, name)], {stdio: 'inherit'});
        });
      });
    },
  },
  makers: [
    {
      // A Windows Installer (.msi) package: it installs for all users into Program Files and adds a Start Menu shortcut.
      name: '@electron-forge/maker-wix',
      config: {
        name: 'VCS Game Maker',
        manufacturer: 'AbstractPolygon',
        // The Start Menu folder is named after the manufacturer unless this says otherwise.
        shortcutFolderName: 'VCS Game Maker',
        // The ID Windows gives the app's shortcuts. The maker makes it from the name, with spaces in it, which Windows does not allow and
        // some Start menus (Start11) then leave the app out of their list.
        appUserModelId: 'com.abstractpolygon.vcsgamemaker',
        // The same code in every version: Windows Installer takes it as the same product, and installing a newer version removes the older
        // one first (without it the maker makes a new code for each build and the versions pile up side by side). A version built
        // before this was set has another code, so it has to be uninstalled once by hand. The ARM installer is a separate product.
        upgradeCode: WIX_ARCH === 'arm64' ? 'e5e59324-8177-4021-9847-6e0d5e012a8b' : '307cfdc8-5650-4361-9e78-0956887f9a33',
        icon: 'build/icons/icon.ico',
        defaultInstallMode: 'perMachine',
        // The package's processor (see WIX_ARCH above): without it the maker makes a 32-bit (x86) package that installs into Program Files
        // (x86), as the x64 installer was up to 0.55.5.
        arch: WIX_ARCH,
        // Shows the installer's Customize page, where the Desktop shortcut can be ticked or not (the Start Menu one is always added).
        // The pictures of the installer: the strip across the top of its screens (493 x 58) and the picture on its first and last screens
        // (493 x 312), both 24-bit BMPs.
        ui: {
          chooser: false,
          images: {
            banner: path.resolve(__dirname, 'build/installer/banner.bmp'),
            background: path.resolve(__dirname, 'build/installer/background.bmp'),
          },
        },
        beforeCreate: (creator) => {
          const template = creator.wixTemplate.replace(/\r\n/g, '\n');
          const ref = /^[ \t]*<ComponentRef Id="DesktopShortcut" \/>\n/m;
          const marker = '<!-- {{AutoLaunchFeature}} -->';
          if (!ref.test(template) || !template.includes(marker)) {
            throw new Error('The WiX template changed: the Desktop shortcut can no longer be made a separate choice.');
          }
          // The template names the package "VCS Game Maker (Machine - MSI)", which is what the installer's title shows.
          const productName = /Name = "\{\{ApplicationName\}\} \(Machine - MSI\)"/;
          if (!productName.test(template)) {
            throw new Error('The WiX template changed: the installer name can no longer be set without "(Machine - MSI)".');
          }
          creator.wixTemplate = template.replace(ref, '').replace(productName, 'Name = "{{ApplicationName}}"').replace(marker,
              '<Feature Id="DesktopShortcutFeature" Title="Desktop shortcut" Level="1" ' +
              'Description="Puts a shortcut to the app on the desktop.">\n' +
              '        <ComponentRef Id="DesktopShortcut" />\n      </Feature>\n' + marker);
        },
      },
    },
    {
      name: '@electron-forge/maker-dmg',
      platforms: ['darwin'],
      config: {
        icon: 'build/icons/icon.icns',
      },
    },
    {
      // One file that runs on any Linux distribution, with no install (needs mksquashfs when it is made).
      name: '@reforged/maker-appimage',
      platforms: ['linux'],
      config: {
        options: {
          icon: 'build/icons/512x512.png',
          categories: ['Development', 'Game'],
        },
      },
    },
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-auto-unpack-natives',
      config: {},
    },
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};
