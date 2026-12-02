'use strict';

const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { access } = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');
const qrCode = require('qrcode-generator');
const { startBundledAdb, stopBundledAdb } = require('./adb-lifecycle.cjs');
const { endpoint, parseDevices, parseServices, findPairingAddress, serviceIdentity, discoverAt, discoverPairingAt } = require('./discovery.cjs');

const resolutions = new Set(['1920x1080/240', '2560x1440/320', '2880x1800/400', '3840x2160/480']);
const connectionBusy = 'Finish or stop the current session before starting another connection.';
const adbOverrides = new Set(['ADB', 'ADB_SERVER_SOCKET', 'ANDROID_ADB_SERVER_ADDRESS', 'ANDROID_ADB_SERVER_PORT',
  'ADB_VENDOR_KEYS', 'ANDROID_SERIAL', 'SCRCPY_SERVER_PATH']);

function displayArgs(options) {
  if (options.mode === 'mirror') return ['--display-id=0'];
  if (options.mode === 'desktop' && resolutions.has(options.resolution)) return [`--new-display=${options.resolution}`];
  throw new Error('Choose a supported display mode and resolution.');
}

class MirrorEngine {
  constructor({ directory, getPreferences, savePreferences, notify }) {
    const suffix = process.platform === 'win32' ? '.exe' : '';
    this.directory = directory;
    this.adbPath = path.join(directory, `adb${suffix}`);
    this.scrcpyPath = path.join(directory, `scrcpy${suffix}`);
    this.environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !adbOverrides.has(name.toUpperCase())));
    this.environment.ADB = this.adbPath;
    this.environment.SCRCPY_SERVER_PATH = path.join(directory, 'scrcpy-server');
    this.getPreferences = getPreferences;
    this.savePreferences = savePreferences;
    this.notify = notify;
    this.devices = new Map();
    this.session = null;
    this.qrPairing = null;
    this.adbStartup = null;
    this.busy = false;
  }

  async assertInstalled() {
    try {
      await Promise.all([access(this.adbPath), access(this.scrcpyPath), access(this.environment.SCRCPY_SERVER_PATH)]);
    } catch {
      throw new Error('The Android tools are missing. Reinstall MirrorDeck or run npm run engines for a source checkout.');
    }
    this.adbStartup ??= startBundledAdb(this.adbPath, this.environment).then(server => {
      this.environment.ADB_SERVER_SOCKET = server.socket;
      void server.closed.then(() => {
        this.adbStartup = null;
        delete this.environment.ADB_SERVER_SOCKET;
      });
      return server;
    }).catch(error => {
      this.adbStartup = null;
      throw error;
    });
    await this.adbStartup;
  }

  async stopAdb() {
    const server = await this.adbStartup?.catch(() => null);
    if (!server) return;
    try { await stopBundledAdb(this.adbPath, { ADB_SERVER_SOCKET: server.socket }); }
    finally {
      // The tracked child belongs to this app even if it stopped responding on its socket.
      if (server.child.exitCode === null && server.child.signalCode === null) server.child.kill();
      await server.closed;
    }
  }

  adb(args, input, timeout = 8500, signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      if (!this.environment.ADB_SERVER_SOCKET) throw new Error('MirrorDeck’s Android debugging server is unavailable. Refresh and try again.');
      const child = spawn(this.adbPath, args, {
        cwd: this.directory, env: this.environment, windowsHide: true, signal,
        stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe']
      });
      let output = '';
      const add = chunk => { output = (output + chunk.toString()).slice(-128 * 1024); };
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('Android debugging did not respond. Check the phone and try again.'));
      }, timeout);
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      child.on('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', code => {
        clearTimeout(timer);
        resolve({ code, output });
      });
      if (input) {
        child.stdin.on('error', () => {});
        child.stdin.end(`${input}\n`);
      }
    });
  }

  async exclusive(operation) {
    if (this.busy || this.session) throw new Error(connectionBusy);
    this.busy = true;
    try { return await operation(); } finally { this.busy = false; }
  }

  async list(signal) {
    await this.assertInstalled();
    const connected = await this.adb(['devices', '-l'], undefined, undefined, signal);
    if (connected.code !== 0) throw new Error('Could not start Android debugging tools.');
    const devices = parseDevices(connected.output);
    const mdns = await this.adb(['mdns', 'services'], undefined, undefined, signal).catch(() => ({ output: '' }));
    signal?.throwIfAborted();
    const services = parseServices(mdns.output);
    const last = this.getPreferences().device;
    for (const service of services) {
      const sameDevice = devices.find(device => device.transport === 'wifi' && (device.serial === service.serial || device.address === service.address));
      if (sameDevice) {
        sameDevice.serial ??= service.serial;
        sameDevice.address ??= service.address;
      } else {
        if (last?.serial === service.serial) service.name = last.name;
        devices.push(service);
      }
    }
    if (last && !devices.some(device => device.transport === 'wifi' && (last.address === device.address || (last.serial && last.serial === device.serial)))) {
      devices.push({ ...last, id: 'last-wifi', state: 'saved', transport: 'wifi' });
    }
    this.devices = new Map(devices.map(device => [device.id, device]));
    return devices;
  }

  async pair(rawAddress, code) {
    return this.exclusive(async () => {
      await this.assertInstalled();
      const target = endpoint(rawAddress);
      if (!target || typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new Error('Enter the phone’s pairing address and six-digit code.');
      const result = await this.adb(['pair', target.address], code, 15000);
      if (result.code !== 0 || !/Successfully paired/i.test(result.output)) {
        throw new Error('Pairing failed. Leave the pairing screen open on the phone and enter its current address and code.');
      }
      return this.list();
    });
  }

  beginQrPairing() {
    if (this.busy || this.session) throw new Error(connectionBusy);
    // Android advertises this instance only after scanning the matching QR code.
    const serviceName = `studio-${randomBytes(10).toString('hex')}`;
    const password = randomBytes(12).toString('base64url');
    const code = qrCode(0, 'M');
    code.addData(`WIFI:T:ADB;S:${serviceName};P:${password};;`);
    code.make();
    const size = code.getModuleCount();
    const modules = Array.from({ length: size }, (_, row) =>
      Array.from({ length: size }, (_, col) => code.isDark(row, col)));
    const controller = new AbortController();
    const expires = AbortSignal.timeout(120_000);
    const result = this.exclusive(async () => {
      try { return await this.pairQr(serviceName, password, controller.signal, expires); }
      catch (error) {
        if (controller.signal.aborted) return null;
        if (expires.aborted) throw new Error('MirrorDeck could not find the pairing connection before the QR code expired. Check that both devices are on the same local network, or use a pairing code.');
        throw error;
      }
    });
    // A pairing can finish before the renderer asks for its result.
    void result.catch(() => {});
    this.qrPairing = { id: serviceName, controller, result };
    return { id: serviceName, modules };
  }

  async waitQrPairing(id) {
    const pairing = this.qrPairing;
    if (!pairing || id !== pairing.id) return null;
    try { return await pairing.result; }
    finally { if (this.qrPairing === pairing) this.qrPairing = null; }
  }

  async cancelQrPairing(id = this.qrPairing?.id) {
    const pairing = this.qrPairing;
    if (!pairing || id !== pairing.id) return;
    pairing.controller.abort();
    await pairing.result.catch(() => {});
    if (this.qrPairing === pairing) this.qrPairing = null;
  }

  async pairQr(serviceName, password, cancelled, expires) {
    const signal = AbortSignal.any([cancelled, expires]);
    await this.assertInstalled();
    const savedAddress = this.getPreferences().device?.address;
    let address;
    while (!address) {
      const mdns = await this.adb(['mdns', 'services'], undefined, undefined, signal);
      address = findPairingAddress(mdns.output, serviceName) || await discoverPairingAt(savedAddress, serviceName);
      signal.throwIfAborted();
      if (!address && mdns.code !== 0 && !savedAddress) throw new Error('Android discovery could not start. Try again or use a pairing code.');
      if (!address) await delay(500, undefined, { signal });
    }
    const result = await this.adb(['pair', address], password, 15000, signal);
    if (result.code !== 0 || !/Successfully paired/i.test(result.output)) {
      throw new Error('The phone could not complete QR pairing. Create a new code and scan it again.');
    }
    const guid = /\[guid=([^\]\s]+)\]/i.exec(result.output)?.[1];
    const serial = guid && serviceIdentity(guid);
    let devices;
    let device;
    for (let attempt = 0; attempt < 4; attempt++) {
      devices = await this.list(cancelled).catch(() => null);
      cancelled.throwIfAborted();
      device = devices?.find(item => item.transport === 'wifi' &&
        (item.state === 'device' || item.state === 'discovered') && serial && item.serial === serial);
      if (device || !devices || !serial) break;
      if (attempt < 3) await delay(700, undefined, { signal: cancelled });
    }
    if (!device && serial) {
      const connection = await discoverAt(address, serial);
      cancelled.throwIfAborted();
      const connected = connection && await this.connectTarget(connection, serial, cancelled).catch(() => null);
      cancelled.throwIfAborted();
      if (connected) {
        devices = await this.list(cancelled).catch(() => null);
        cancelled.throwIfAborted();
        device = devices?.find(item => item.id === connected.id);
      }
    }
    return { devices, deviceId: device?.id };
  }

  async connect(rawAddress) {
    return this.exclusive(async () => {
      await this.assertInstalled();
      const target = endpoint(rawAddress);
      if (!target) throw new Error('Enter an IP address or .local name followed by the Wireless debugging port.');
      const transport = await this.connectTarget(target.address);
      if (!transport) throw new Error('Could not connect. Use the address and port from the main Wireless debugging screen.');
      const serial = await this.readSerial(transport.id);
      await this.savePreferences({ device: { address: target.address, serial, name: transport.name } });
      return this.list();
    });
  }

  async connectTarget(address, expectedSerial, signal) {
    const connect = await this.adb(['connect', address], undefined, undefined, signal);
    const devices = await this.adb(['devices', '-l'], undefined, undefined, signal);
    const found = parseDevices(devices.output).find(device => device.id === address && device.state === 'device');
    if (!found) return null;
    if (!expectedSerial || await this.readSerial(found.id, signal) === expectedSerial) return found;
    if (/^connected to /im.test(connect.output)) await this.adb(['disconnect', found.id]);
    return null;
  }

  async readSerial(transport, signal) {
    const result = await this.adb(['-s', transport, 'shell', 'getprop', 'ro.serialno'], undefined, undefined, signal);
    const value = result.output.trim();
    return result.code === 0 && /^[a-z\d_-]+$/i.test(value) ? value : null;
  }

  async resolveDevice(device) {
    if (device.state === 'device') return device;
    if (device.transport === 'usb') throw new Error('Unlock your phone and allow USB debugging, then refresh the device list.');
    const refreshed = device.state === 'saved' ? await discoverAt(device.address, device.serial) : null;
    for (const address of new Set([refreshed, device.address].filter(Boolean))) {
      const found = await this.connectTarget(address, device.serial);
      if (found) return found;
    }
    throw new Error('This device could not be reached. Try Wi-Fi pairing, or enter the phone’s Wi-Fi IP and current debugging port.');
  }

  async disconnectDevice(transport) {
    const result = await this.adb(['disconnect', transport]);
    if (result.code !== 0) throw new Error('ADB could not disconnect the selected device.');

    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = await this.adb(['devices', '-l']);
      if (remaining.code !== 0) break;
      if (!parseDevices(remaining.output).some(device => device.id === transport)) return;
      if (attempt < 2) await delay(150);
    }
    throw new Error('ADB did not confirm disconnection.');
  }

  async start(id, options) {
    return this.exclusive(async () => {
      await this.assertInstalled();
      const args = displayArgs(options);
      const device = this.devices.get(id);
      if (!device) throw new Error('Select an Android device first.');
      const target = await this.resolveDevice(device);
      const disconnect = target.transport === 'wifi' && options.disconnect === true;
      try {
        if (target.transport === 'wifi' && (target.address || device.address)) {
          const serial = target.serial || device.serial || await this.readSerial(target.id);
          await this.savePreferences({ device: { address: target.address || device.address, serial, name: target.name } });
        }
        await this.savePreferences({ mode: options.mode, resolution: options.resolution, disconnect: options.disconnect === true });
        const child = spawn(this.scrcpyPath, ['--serial', target.id, ...args], {
          cwd: this.directory, env: this.environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
        });
        let log = '';
        const add = chunk => { log = (log + chunk.toString()).slice(-8192); };
        child.stdout.on('data', add);
        child.stderr.on('data', add);
        await new Promise((resolve, reject) => {
          child.once('spawn', resolve);
          child.once('error', reject);
        });
        const session = { child, disconnect, transport: target.id, stopped: false };
        this.session = session;
        session.done = new Promise(resolve => child.once('close', async code => {
          let cleanupError;
          try { if (disconnect) await this.disconnectDevice(target.id); } catch { cleanupError = 'Could not confirm Wi-Fi disconnection.'; }
          this.session = null;
          const detail = log.split(/\r?\n/).findLast(line => /\bERROR:/.test(line));
          this.notify({ active: false, message: cleanupError || (!session.stopped && code === 1 ? detail || 'scrcpy exited before the session could start.' : 'Session ended.'), error: Boolean(cleanupError || (!session.stopped && code === 1)) });
          resolve();
        }));
        const state = { active: true, message: `${options.mode === 'desktop' ? 'Android Desktop' : 'Phone Mirror'} is running.`, error: false };
        this.notify(state);
        return state;
      } catch (error) {
        if (disconnect) await this.adb(['disconnect', target.id]).catch(() => {});
        throw error;
      }
    });
  }

  async stop() {
    const session = this.session;
    if (!session) return;
    session.stopped = true;
    session.child.kill();
    await session.done;
  }
}

module.exports = { MirrorEngine, displayArgs };
