'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { endpoint, parseDevices, parseServices, parseDiscovery } = require('../src/discovery.cjs');
const { displayArgs } = require('../src/engine.cjs');

test('accepts IPv4, bracketed IPv6, and local hostnames with a real port', () => {
  assert.equal(endpoint('192.0.2.12:37100').address, '192.0.2.12:37100');
  assert.equal(endpoint('[fe80::55%7]:37100').family, 6);
  assert.equal(endpoint('Android_Example.local:49111').host, 'Android_Example.local');
  for (const invalid of ['192.0.2.12', '192.0.2.12:66000', '-s:55', '192.0.2.12:55 --help', 'https://example.com:443']) {
    assert.equal(endpoint(invalid), null);
  }
});

test('distinguishes USB and Wi-Fi and preserves Android authorization states', () => {
  const rows = parseDevices('List of devices attached\r\nUSB123 unauthorized\r\nadb-PHONE123-ABCD._adb-tls-connect._tcp device product:test model:Example_Phone\r\n192.0.2.12:41234 offline\r\n');
  assert.deepEqual(rows.map(row => [row.transport, row.state, row.serial, row.name]), [
    ['usb', 'unauthorized', 'USB123', 'Android device'],
    ['wifi', 'device', 'PHONE123', 'Example Phone'],
    ['wifi', 'offline', null, 'Android device']
  ]);
});

test('keeps the connection service separate from the pairing service', () => {
  const rows = parseServices('adb-PHONE123-ABCD\t_adb-tls-pairing._tcp\t192.0.2.12:39999\nadb-PHONE123-ABCD\t_adb-tls-connect._tcp\t192.0.2.12:41000\n');
  assert.deepEqual(rows.map(row => [row.address, row.serial]), [['192.0.2.12:41000', 'PHONE123']]);
});

test('direct discovery takes the new port only from the selected device service', () => {
  const name = 'adb-PHONE123-A1B2._adb-tls-connect._tcp.local';
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(1, 6);
  const labels = name.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
  const record = Buffer.from([0, 0, 33, 0, 1, 0, 0, 0, 120, 0, 7, 0, 0, 0, 0, 0xaa, 0x15, 0]);
  const packet = Buffer.concat([header, ...labels, record]);
  assert.deepEqual(parseDiscovery(packet, 'PHONE123'), { port: 43541 });
  assert.equal(parseDiscovery(packet, 'OTHER').port, undefined);
  assert.deepEqual(parseDiscovery(packet.subarray(0, packet.length - 1), 'PHONE123'), {});
});

test('selects the physical screen and the requested virtual display separately', () => {
  assert.deepEqual(displayArgs({ mode: 'mirror' }), ['--display-id=0']);
  assert.deepEqual(displayArgs({ mode: 'desktop', resolution: '2880x1800/400' }), ['--new-display=2880x1800/400']);
  assert.throws(() => displayArgs({ mode: 'desktop', resolution: '8000x8000' }));
});
