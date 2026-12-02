'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findPairingAddress, parsePairingDiscovery } = require('../src/discovery.cjs');
const { MirrorEngine } = require('../src/engine.cjs');

test('uses only the pairing service whose instance matches the current QR code', () => {
  const output = [
    'studio-other _adb-tls-pairing._tcp 192.0.2.12:39999',
    'studio-current _adb-tls-connect._tcp 192.0.2.21:41100',
    'studio-current _adb-tls-pairing._tcp 192.0.2.21:0',
    'STUDIO-CURRENT _adb-tls-pairing._tcp. 192.0.2.21:41221'
  ].join('\r\n');
  assert.equal(findPairingAddress(output, 'studio-current'), '192.0.2.21:41221');
  assert.equal(findPairingAddress(output, 'studio-stale'), null);
});

test('direct discovery accepts the current QR instance and rejects other QR and connection records', () => {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(1, 6);
  const recordFor = name => {
    const labels = name.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
    const service = Buffer.from([0, 0, 33, 0, 1, 0, 0, 0, 120, 0, 7, 0, 0, 0, 0, 0xaa, 0x15, 0]);
    return Buffer.concat([header, ...labels, service]);
  };
  const packet = recordFor('studio-current._adb-tls-pairing._tcp.local');
  assert.deepEqual(parsePairingDiscovery(packet, 'STUDIO-CURRENT'), { port: 43541 });
  assert.equal(parsePairingDiscovery(packet, 'studio-old').port, undefined);
  assert.equal(parsePairingDiscovery(recordFor('studio-current._adb-tls-connect._tcp.local'), 'studio-current').port, undefined);
});

test('pairs the QR device and selects the Wi-Fi transport for the returned identity', async () => {
  const engine = new MirrorEngine({ directory: '.', getPreferences: () => ({}) });
  engine.assertInstalled = async () => {};
  let commands = [];
  const pairing = engine.beginQrPairing();
  assert.match(pairing.id, /^studio-[a-f0-9]{20}$/);
  assert.ok(pairing.modules.length >= 21);
  assert.ok(pairing.modules.every(row => row.length === pairing.modules.length && row.every(cell => typeof cell === 'boolean')));
  engine.adb = async (args, input) => {
    commands.push(args);
    if (args[0] === 'mdns') {
      return { code: 0, output: `${pairing.id} _adb-tls-pairing._tcp 192.0.2.21:41221` };
    }
    assert.match(input, /^[A-Za-z0-9_-]{16}$/);
    return { code: 0, output: 'Successfully paired to 192.0.2.21:41221 [guid=adb-PHONE123-abcdef]' };
  };
  const devices = [
    { id: 'other', transport: 'wifi', state: 'device', serial: 'OTHER' },
    { id: 'usb', transport: 'usb', state: 'device', serial: 'PHONE123' },
    { id: 'paired', transport: 'wifi', state: 'device', serial: 'PHONE123' }
  ];
  engine.list = async () => devices;
  assert.deepEqual(await engine.waitQrPairing(pairing.id), { devices, deviceId: 'paired' });
  assert.deepEqual(commands, [['mdns', 'services'], ['pair', '192.0.2.21:41221']]);
});

test('cancels discovery and allows a new QR code without using the old instance', async () => {
  const engine = new MirrorEngine({ directory: '.', getPreferences: () => ({}) });
  engine.assertInstalled = async () => {};
  engine.adb = async args => {
    assert.deepEqual(args, ['mdns', 'services']);
    return { code: 0, output: '' };
  };
  const first = engine.beginQrPairing();
  const result = engine.waitQrPairing(first.id);
  await engine.cancelQrPairing(first.id);
  assert.equal(await result, null);
  const second = engine.beginQrPairing();
  assert.notEqual(second.id, first.id);
  await engine.cancelQrPairing(first.id);
  assert.equal(engine.busy, true);
  await engine.cancelQrPairing(second.id);
  assert.equal(engine.busy, false);
});
