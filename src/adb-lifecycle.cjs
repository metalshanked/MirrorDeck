'use strict';

const { execFile, spawn } = require('node:child_process');
const { createConnection, createServer, isIP } = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');

function localAdbEndpoint(environment = process.env, platform = process.platform) {
  const spec = environment.ADB_SERVER_SOCKET;
  if (spec?.startsWith('localfilesystem:') && platform !== 'win32') {
    const filename = spec.slice('localfilesystem:'.length);
    return path.isAbsolute(filename) ? { path: filename } : null;
  }

  let host = environment.ANDROID_ADB_SERVER_ADDRESS || 'localhost';
  let port = environment.ANDROID_ADB_SERVER_PORT || '5037';
  if (spec) {
    const match = /^tcp:(?:(\[[^\]]+\]|[^:]+):)?(\d+)$/.exec(spec);
    if (!match) return null;
    host = match[1] || 'localhost';
    port = match[2];
  }

  host = host.replace(/^\[|\]$/g, '').toLowerCase();
  const isLoopback = host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
  if (!isLoopback || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return null;
  return { host, port: Number(port) };
}

// Use ADB's local smart socket so checking ownership cannot start or replace a daemon.
function request(endpoint, service, hasPayload) {
  return new Promise(resolve => {
    const socket = createConnection(endpoint);
    let received = Buffer.alloc(0);
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 1200);
    socket.once('error', () => finish(null));
    socket.once('close', () => finish(null));
    socket.once('connect', () => socket.write(Buffer.byteLength(service).toString(16).padStart(4, '0') + service));
    socket.on('data', chunk => {
      received = Buffer.concat([received, chunk]);
      if (received.length < 4) return;
      if (received.toString('ascii', 0, 4) !== 'OKAY') return finish(null);
      if (!hasPayload) return finish(Buffer.alloc(0));
      if (received.length < 8) return;
      const length = received.toString('ascii', 4, 8);
      if (!/^[\da-f]{4}$/i.test(length)) return finish(null);
      const end = 8 + Number.parseInt(length, 16);
      if (received.length >= end) finish(received.subarray(8, end));
    });
  });
}

function serverExecutable(payload) {
  if (!payload) return null;
  let offset = 0;
  function readVarint() {
    let value = 0;
    for (let step = 0; step < 10 && offset < payload.length; step++) {
      const byte = payload[offset++];
      value += (byte & 0x7f) * 128 ** step;
      if (!(byte & 0x80)) return value;
    }
    throw new RangeError('Invalid protobuf varint');
  }

  try {
    while (offset < payload.length) {
      const tag = readVarint();
      const type = tag & 7;
      if (type === 0) readVarint();
      else if (type === 1) offset += 8;
      else if (type === 5) offset += 4;
      else if (type === 2) {
        const length = readVarint();
        const end = offset + length;
        if (end > payload.length) return null;
        // Field 7 in AOSP proto/adb_host.proto is executable_absolute_path.
        if (tag >>> 3 === 7) return payload.toString('utf8', offset, end);
        offset = end;
      } else return null;
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  return null;
}

function sameExecutable(actual, expected) {
  const normalize = value => process.platform === 'win32' ? path.normalize(value).toLowerCase() : path.normalize(value);
  return Boolean(actual && normalize(actual) === normalize(expected));
}

async function readOwner(endpoint) {
  return serverExecutable(await request(endpoint, 'host:server-status', true));
}

async function startBundledAdb(executable, environment) {
  const host = '127.0.0.1';
  for (let attempt = 0; attempt < 3; attempt++) {
    const reservation = createServer();
    await new Promise((resolve, reject) => reservation.once('error', reject).listen(0, host, resolve));
    const { port } = reservation.address();
    await new Promise(resolve => reservation.close(resolve));

    const socket = `tcp:${host}:${port}`;
    // Launch the server directly. ADB clients pointed at this numeric address will not start or replace a server.
    const child = spawn(executable, ['-L', `tcp:localhost:${port}`, 'server', 'nodaemon'], {
      cwd: path.dirname(executable), env: { ...environment, ADB_SERVER_SOCKET: socket },
      windowsHide: true, stdio: 'ignore'
    });
    let stopped = false;
    child.once('error', () => { stopped = true; });
    const closed = new Promise(resolve => child.once('close', () => { stopped = true; resolve(); }));
    for (let check = 0; check < 20 && !stopped; check++) {
      const owner = await readOwner({ host, port });
      if (stopped) break;
      if (sameExecutable(owner, executable)) return { child, socket, closed };
      if (owner) break;
      await delay(100);
    }
    if (!stopped) child.kill();
    await closed;
  }
  throw new Error('MirrorDeck could not start its local Android debugging server.');
}

async function stopBundledAdb(executable, environment = process.env) {
  const endpoint = localAdbEndpoint(environment);
  if (!endpoint) return;
  const isOwnedServer = async () => sameExecutable(await readOwner(endpoint), executable);
  if (!await isOwnedServer()) return;
  await request(endpoint, 'host:kill', false);
  for (let attempt = 0; attempt < 12; attempt++) {
    if (!await isOwnedServer()) return;
    await delay(100);
  }
  throw new Error('The bundled Android debugging server is still running.');
}

async function stopInstalledAdb(executable) {
  // An uninstaller launched later may inherit a different socket from an orphaned daemon.
  // Check exact process paths to clean up owned Windows binaries on any local port.
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$expected = [IO.Path]::GetFullPath($env:MIRRORDECK_INSTALLED_ADB)
foreach ($owned in @(Get-Process -Name adb -ErrorAction SilentlyContinue | Where-Object Path -eq $expected)) {
  try {
    if (-not $owned.HasExited) { $owned.Kill() }
  } catch {
    if (-not $owned.HasExited) { throw }
  }
  if (-not $owned.WaitForExit(3000)) { throw 'A bundled Android debugging process is still running.' }
}
exit 0
`;
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const environment = { ...process.env, MIRRORDECK_INSTALLED_ADB: executable };
  const command = Buffer.from(script, 'utf16le').toString('base64');
  await promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
    env: environment, timeout: 10000, windowsHide: true
  });
}

module.exports = { localAdbEndpoint, serverExecutable, startBundledAdb, stopBundledAdb, stopInstalledAdb };
