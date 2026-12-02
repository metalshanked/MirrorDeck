'use strict';

const dgram = require('node:dgram');
const { isIP } = require('node:net');

const SERVICE = '_adb-tls-connect._tcp.local';
const PAIRING_SERVICE = '_adb-tls-pairing._tcp.local';

function endpoint(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\[[^\]]+\]|[^:\s]+):(\d{1,5})$/);
  if (!match) return null;
  const host = match[1].replace(/^\[|\]$/g, '');
  const port = Number(match[2]);
  const family = isIP(host);
  const localName = /^[a-z\d_](?:[a-z\d_-]{0,62})\.local\.?$/i.test(host);
  if ((!family && !localName) || !port || port > 65535) return null;
  return { host, port, family, address: family === 6 ? `[${host}]:${port}` : `${host}:${port}` };
}

function serviceIdentity(name) {
  return /^adb-(.+)-[a-z\d]+(?:\._adb-tls-connect\._tcp(?:\.local)?)?\.?$/i.exec(name)?.[1] ?? null;
}

function parseDevices(output) {
  return output.split(/\r?\n/).flatMap(line => {
    const match = /^(\S+)\s+(device|offline|unauthorized|no permissions)(?:\s|$)/.exec(line);
    if (!match) return [];
    const [, id, state] = match;
    const address = endpoint(id)?.address;
    const advertisedSerial = serviceIdentity(id);
    const transport = address || advertisedSerial ? 'wifi' : 'usb';
    const product = /\bmodel:(\S+)/.exec(line)?.[1]?.replaceAll('_', ' ');
    return [{ id, address, transport, state, name: product || 'Android device', serial: advertisedSerial || (transport === 'usb' ? id : null) }];
  });
}

function parseServices(output) {
  return output.split(/\r?\n/).flatMap(line => {
    const [instance, type, value] = line.trim().split(/\s+/);
    if (type?.replace(/\.$/, '') !== '_adb-tls-connect._tcp') return [];
    const address = endpoint(value)?.address;
    const serial = serviceIdentity(instance);
    return address && serial ? [{ id: address, address, serial, state: 'discovered', name: 'Android device', transport: 'wifi' }] : [];
  });
}

function findPairingAddress(output, serviceName) {
  const name = serviceName.toLowerCase();
  for (const line of output.split(/\r?\n/)) {
    const [instance, type, value] = line.trim().split(/\s+/);
    if (instance.toLowerCase() !== name || type?.replace(/\.$/, '') !== '_adb-tls-pairing._tcp') continue;
    const address = endpoint(value)?.address;
    if (address) return address;
  }
  return null;
}

function readName(packet, offset) {
  const labels = [];
  let end;
  for (let step = 0; step < 128 && offset < packet.length; step++) {
    const size = packet[offset++];
    if (!size) return { name: labels.join('.'), end: end ?? offset };
    if ((size & 0xc0) === 0xc0 && offset < packet.length) {
      end ??= offset + 1;
      offset = ((size & 0x3f) << 8) | packet[offset];
      continue;
    }
    if (size > 63 || offset + size > packet.length) break;
    labels.push(packet.toString('ascii', offset, offset + size));
    offset += size;
  }
  throw new RangeError('Invalid DNS name');
}

function parseService(packet, service, isTarget) {
  try {
    if (!(packet.readUInt16BE(2) & 0x8000)) return {};
    const questions = packet.readUInt16BE(4);
    const records = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
    let offset = 12;
    let instance;
    for (let i = 0; i < questions; i++) offset = readName(packet, offset).end + 4;
    for (let i = 0; i < records; i++) {
      const owner = readName(packet, offset);
      const type = packet.readUInt16BE(owner.end);
      const ttl = packet.readUInt32BE(owner.end + 4);
      const length = packet.readUInt16BE(owner.end + 8);
      const start = owner.end + 10;
      offset = start + length;
      if (offset > packet.length) return {};
      if (ttl && type === 33 && length >= 7 && isTarget(owner.name.toLowerCase())) {
        const port = packet.readUInt16BE(start + 4);
        if (port) return { port };
      }
      if (ttl && type === 12 && owner.name.toLowerCase() === service) {
        const target = readName(packet, start);
        if (target.end <= offset && isTarget(target.name.toLowerCase())) instance = target.name;
      }
    }
    return { instance };
  } catch (error) {
    if (error instanceof RangeError) return {};
    throw error;
  }
}

function parseDiscovery(packet, serial) {
  const prefix = `adb-${serial}-`.toLowerCase();
  return parseService(packet, SERVICE, name => name.startsWith(prefix) && name.endsWith(`.${SERVICE}`));
}

function parsePairingDiscovery(packet, instance) {
  const expected = `${instance}.${PAIRING_SERVICE}`.toLowerCase();
  return parseService(packet, PAIRING_SERVICE, name => name === expected);
}

function question(name, type) {
  const labels = name.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label, 'ascii')]));
  return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...labels, Buffer.from([0, 0, type, 0x80, 1])]);
}

function queryServiceAt(previous, service, parseReply) {
  const target = endpoint(previous);
  if (!target?.family) return Promise.resolve(null);
  return new Promise(resolve => {
    const socket = dgram.createSocket(target.family === 6 ? 'udp6' : 'udp4');
    let askedInstance = false;
    let finished = false;
    const timer = setTimeout(() => finish(null), 1400);

    function finish(value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.close();
      resolve(value);
    }

    socket.on('error', () => finish(null));
    socket.on('message', packet => {
      const { port, instance } = parseReply(packet);
      if (port) finish(endpoint(target.family === 6 ? `[${target.host}]:${port}` : `${target.host}:${port}`).address);
      else if (instance && !askedInstance) {
        askedInstance = true;
        socket.send(question(instance, 33));
      }
    });
    socket.connect(5353, target.host, () => {
      if (!finished) socket.send(question(service, 12));
    });
  });
}

function discoverAt(previous, serial) {
  if (!serial) return Promise.resolve(null);
  return queryServiceAt(previous, SERVICE, packet => parseDiscovery(packet, serial));
}

function discoverPairingAt(previous, instance) {
  return queryServiceAt(previous, PAIRING_SERVICE, packet => parsePairingDiscovery(packet, instance));
}

module.exports = { endpoint, parseDevices, parseServices, findPairingAddress, serviceIdentity, parseDiscovery, parsePairingDiscovery, discoverAt, discoverPairingAt };
