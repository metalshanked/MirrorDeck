'use strict';

const { build, Arch, Platform } = require('electron-builder');
const { existsSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { electronFuses } = require('./electron-hardening.cjs');
const { prepareNotices } = require('./third-party.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  const target = process.argv[2];
  const arch = process.argv[3] || process.arch;
  if (!['x64', 'arm64'].includes(arch) || !['win', 'mac'].includes(target)) throw new Error('Use package.cjs win|mac x64|arm64.');
  if (target === 'mac' && process.platform !== 'darwin') throw new Error('Build a DMG on macOS, or use the Linux preview PKG script.');
  const windows = target === 'win';
  const requireSigning = process.env.MIRRORDECK_REQUIRE_SIGNING === '1';
  if (requireSigning && !windows && !(
    process.env.APPLE_KEYCHAIN_PROFILE ||
    (process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER) ||
    (process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID)
  )) throw new Error('Signed macOS builds require configured Apple notarization credentials.');
  const engine = path.join(root, 'vendor', `${target}-${arch}`);
  // Re-stage Mac builds even if vendor/ still contains a previous ADB.
  if (!windows || !existsSync(path.join(engine, 'scrcpy.exe'))) {
    execFileSync(process.execPath, [path.join(__dirname, 'engines.cjs'), `${target}-${arch}`], { stdio: 'inherit' });
  }
  const notices = await prepareNotices(path.join(root, 'vendor', 'notices'));
  await build({
    projectDir: root,
    targets: (windows ? Platform.WINDOWS : Platform.MAC).createTarget(windows ? 'nsis' : 'dmg', Arch[arch]),
    publish: 'never',
    config: {
      appId: 'org.mirrordeck.app',
      electronVersion: require('../package.json').devDependencies.electron,
      files: ['src/**', 'ui/**', 'build/icon.png', ...(windows ? ['build/icon.ico'] : ['build/trayTemplate*.png']), 'package.json'],
      directories: { output: 'release' },
      npmRebuild: false,
      forceCodeSigning: requireSigning,
      electronFuses,
      extraResources: [{ from: engine, to: 'engine' }, { from: notices, to: 'licenses' }],
      win: { icon: 'build/icon.ico', artifactName: 'MirrorDeck-${version}-windows-${arch}-setup.${ext}' },
      nsis: {
        include: 'build/installer.nsh',
        oneClick: false,
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        installerIcon: 'build/icon.ico',
        uninstallerIcon: 'build/icon.ico',
        shortcutName: 'MirrorDeck'
      },
      mac: {
        // Electron Builder signs after flipping fuses. Preserve Google's signed ADB in previews.
        ...(!requireSigning && { identity: '-', hardenedRuntime: false, signIgnore: ['/engine/adb$'] }),
        icon: 'build/icon.icns',
        category: 'public.app-category.utilities',
        artifactName: 'MirrorDeck-${version}-macos-${arch}.${ext}',
        extendInfo: {
          NSLocalNetworkUsageDescription: 'MirrorDeck discovers and connects to your Android device over Wi-Fi.',
          NSBonjourServices: ['_adb-tls-connect._tcp', '_adb-tls-pairing._tcp', '_adb._tcp']
        }
      }
    }
  });
  if (!windows) {
    const version = require('../package.json').version;
    const dmg = path.join(root, 'release', `MirrorDeck-${version}-macos-${arch}.dmg`);
    execFileSync('bash', [path.join(__dirname, 'verify-mac.sh'), dmg], { stdio: 'inherit' });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
