'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MirrorEngine } = require('../src/engine.cjs');

const target = '192.0.2.12:37100';

test('reports an ADB disconnect failure even when the subprocess started', async () => {
  const engine = new MirrorEngine({ directory: '.' });
  engine.adb = async () => ({ code: 1, output: 'disconnect failed' });
  await assert.rejects(engine.disconnectDevice(target), /could not disconnect/);
});

test('confirms the selected transport left ADB before reporting success', async () => {
  const engine = new MirrorEngine({ directory: '.' });
  const results = [
    { code: 0, output: '' },
    { code: 0, output: `${target} device` },
    { code: 0, output: '192.0.2.13:37100 device' }
  ];
  engine.adb = async () => results.shift();
  await engine.disconnectDevice(target);
  assert.equal(results.length, 0);
});

test('reports a transport still listed after disconnect', async () => {
  const engine = new MirrorEngine({ directory: '.' });
  engine.adb = async args => ({ code: 0, output: args[0] === 'devices' ? `${target} device` : 'disconnected' });
  await assert.rejects(engine.disconnectDevice(target), /did not confirm/);
});
