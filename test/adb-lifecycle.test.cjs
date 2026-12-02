'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:net');
const path = require('node:path');
const { localAdbEndpoint, serverExecutable, stopBundledAdb } = require('../src/adb-lifecycle.cjs');

test('reads the bundled executable field without treating another status field as its path', () => {
  const executable = Buffer.from('C:\\Programs\\MirrorDeck\\resources\\engine\\adb.exe');
  const unrelated = Buffer.from('C:\\Other\\adb.log');
  const status = Buffer.concat([Buffer.from([0x08, 1, 0x42, unrelated.length]), unrelated,
    Buffer.from([0x3a, executable.length]), executable]);
  assert.equal(serverExecutable(status), executable.toString());
  assert.equal(serverExecutable(status.subarray(0, status.length - 1)), null);
  assert.equal(serverExecutable(status.subarray(0, 4 + unrelated.length)), null);
  assert.equal(serverExecutable(Buffer.from([0xff])), null);
});

test('uses the configured local ADB socket and skips remote endpoints', () => {
  assert.deepEqual(localAdbEndpoint({}), { host: 'localhost', port: 5037 });
  assert.deepEqual(localAdbEndpoint({ ANDROID_ADB_SERVER_PORT: '6200' }), { host: 'localhost', port: 6200 });
  assert.deepEqual(localAdbEndpoint({ ADB_SERVER_SOCKET: 'tcp:127.0.0.2:6600', ANDROID_ADB_SERVER_PORT: '6200' }),
    { host: '127.0.0.2', port: 6600 });
  assert.deepEqual(localAdbEndpoint({ ADB_SERVER_SOCKET: 'tcp:[::1]:6600' }), { host: '::1', port: 6600 });
  assert.equal(localAdbEndpoint({ ADB_SERVER_SOCKET: 'tcp:192.0.2.2:6600' }), null);
});

test('stops its own daemon at the configured port and leaves another owner running', async t => {
  const owned = path.resolve('vendor', 'adb');
  const filename = Buffer.from(owned);
  const status = Buffer.concat([Buffer.from([0x3a, filename.length]), filename]);
  let kills = 0;
  const socket = createServer(connection => {
    connection.once('data', message => {
      const service = message.toString().slice(4);
      if (service === 'host:server-status') {
        connection.end(Buffer.concat([Buffer.from(`OKAY${status.length.toString(16).padStart(4, '0')}`), status]));
      } else if (service === 'host:kill') {
        kills++;
        connection.end('OKAY');
        socket.close();
      }
    });
  });
  t.after(() => { if (socket.listening) socket.close(); });
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const environment = { ADB_SERVER_SOCKET: `tcp:127.0.0.1:${socket.address().port}` };
  await stopBundledAdb(path.resolve('external', 'adb'), environment);
  assert.equal(kills, 0);
  await stopBundledAdb(owned, environment);
  assert.equal(kills, 1);
});
