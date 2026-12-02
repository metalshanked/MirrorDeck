'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, session, shell, Tray } = require('electron');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { MirrorEngine } = require('./engine.cjs');
const { stopInstalledAdb } = require('./adb-lifecycle.cjs');

const defaults = { mode: 'mirror', resolution: '1920x1080/240', disconnect: true, closeToTray: false, device: null };
const isMac = process.platform === 'darwin';
const trayLabel = isMac ? 'Hide to menu bar' : 'Minimize to tray';
const closeToTrayLabel = isMac ? 'Send launcher to menu bar when closed' : 'Send launcher to tray when closed';
const origin = 'mirrordeck://app';
const localUrl = `${origin}/index.html`;
const assets = new Map([
  ['/index.html', 'ui/index.html'],
  ['/renderer.js', 'ui/renderer.js'],
  ['/styles.css', 'ui/styles.css'],
  ['/build/icon.png', 'build/icon.png']
].map(([url, file]) => [origin + url, pathToFileURL(path.join(__dirname, '..', file)).href]));

protocol.registerSchemesAsPrivileged([{ scheme: 'mirrordeck', privileges: { standard: true, secure: true } }]);
let window;
let tray;
let engine;
let quitting = false;
let preferences = { ...defaults };
let pendingCloseToTray;
const pending = new Set();

function createWindow() {
  window = new BrowserWindow({
    width: 1020, height: 734, minWidth: 710, minHeight: 668,
    title: 'MirrorDeck', backgroundColor: '#f0f3ed',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('close', event => {
    const closeToTray = pendingCloseToTray?.value ?? (preferences.closeToTray === true);
    if (quitting || !closeToTray) return;
    event.preventDefault();
    try { minimizeToTray(); }
    catch (error) { dialog.showErrorBox('MirrorDeck', error.message); }
  });
  window.on('closed', () => { window = null; });
  window.loadURL(localUrl);
}

function showWindow() {
  if (!window || quitting) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function minimizeToTray() {
  if (!tray) {
    const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'build', isMac ? 'trayTemplate.png' : 'icon.ico'));
    if (icon.isEmpty()) throw new Error('MirrorDeck could not load its notification area icon.');
    tray = new Tray(icon);
    tray.setToolTip('MirrorDeck');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show MirrorDeck', click: showWindow },
      { type: 'separator' },
      { label: 'Quit MirrorDeck', click: () => app.quit() }
    ]));
    if (!isMac) tray.on('click', showWindow);
  }
  window?.hide();
}

function register(channel, handler) {
  ipcMain.handle(`mirror:${channel}`, async (event, ...args) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== localUrl) {
      throw new Error('This action is only available in MirrorDeck.');
    }
    if (quitting) return { ok: false, message: 'MirrorDeck is closing.' };
    const operation = Promise.resolve().then(() => handler(...args));
    pending.add(operation);
    try { return { ok: true, data: await operation }; }
    catch (error) { return { ok: false, message: error.message }; }
    finally { pending.delete(operation); }
  });
}

async function initialize() {
  protocol.handle('mirrordeck', request => {
    const asset = assets.get(request.url);
    return asset && request.method === 'GET' ? net.fetch(asset) : new Response(null, { status: 404 });
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  const userData = app.getPath('userData');
  const file = path.join(userData, 'preferences.json');
  try { preferences = { ...preferences, ...JSON.parse(await readFile(file, 'utf8')) }; }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) console.warn('Preferences could not be read.'); }

  let preferenceWrites = Promise.resolve();
  function savePreferences(changes) {
    const save = preferenceWrites.then(async () => {
      const next = { ...preferences, ...changes };
      await mkdir(userData, { recursive: true });
      await writeFile(`${file}.tmp`, JSON.stringify(next, null, 2));
      await rename(`${file}.tmp`, file);
      preferences = next;
    });
    preferenceWrites = save.catch(() => {});
    return save;
  }

  const target = `${{ win32: 'win', darwin: 'mac' }[process.platform]}-${process.arch}`;
  const directory = app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.join(__dirname, '..', 'vendor', target);
  engine = new MirrorEngine({
    directory,
    getPreferences: () => preferences,
    savePreferences,
    notify: state => window?.webContents.send('mirror:state', state)
  });

  register('preferences', () => ({
    mode: preferences.mode,
    resolution: preferences.resolution,
    disconnect: preferences.disconnect,
    trayLabel,
    closeToTray: preferences.closeToTray === true,
    closeToTrayLabel
  }));
  register('minimize-to-tray', minimizeToTray);
  register('set-close-to-tray', async value => {
    if (typeof value !== 'boolean') throw new Error('Choose whether to hide the launcher when it closes.');
    const update = { value };
    pendingCloseToTray = update;
    try { await savePreferences({ closeToTray: value }); }
    catch { throw new Error('MirrorDeck could not save the launcher close setting.'); }
    finally { if (pendingCloseToTray === update) pendingCloseToTray = null; }
  });
  register('list', () => engine.list());
  register('pair', (address, code) => engine.pair(address, code));
  register('qr-begin', () => engine.beginQrPairing());
  register('qr-wait', id => engine.waitQrPairing(id));
  register('qr-cancel', id => engine.cancelQrPairing(id));
  register('connect', address => engine.connect(address));
  register('start', (device, options) => engine.start(device, options || {}));
  register('stop', () => engine.stop());
  register('notices', async () => {
    const folder = app.isPackaged ? path.join(process.resourcesPath, 'licenses') : path.join(__dirname, '..', 'licenses');
    const error = await shell.openPath(folder);
    if (error) throw new Error('Could not open the licenses folder.');
  });
  if (isMac) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else {
    Menu.setApplicationMenu(null);
  }
  createWindow();
}

if (process.platform === 'win32' && app.isPackaged && process.argv.includes('--stop-bundled-adb')) {
  const executable = path.join(process.resourcesPath, 'engine', 'adb.exe');
  app.whenReady().then(() => stopInstalledAdb(executable)).then(() => app.exit(0), () => app.exit(1));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(initialize);
  app.on('activate', () => {
    if (!engine || quitting) return;
    if (window) showWindow();
    else createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (quitting || !engine) return;
    event.preventDefault();
    quitting = true;
    Promise.allSettled([engine.cancelQrPairing(), ...pending])
      .then(() => engine.stop())
      .finally(() => engine.stopAdb())
      .catch(error => console.warn(error.message))
      .finally(() => app.quit());
  });
  app.on('will-quit', () => tray?.destroy());
}
