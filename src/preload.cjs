'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const invoke = (channel, ...params) => ipcRenderer.invoke(`mirror:${channel}`, ...params);

contextBridge.exposeInMainWorld('mirrorDeck', {
  preferences: () => invoke('preferences'),
  minimizeToTray: () => invoke('minimize-to-tray'),
  setCloseToTray: value => invoke('set-close-to-tray', value),
  devices: () => invoke('list'),
  pair: (address, code) => invoke('pair', address, code),
  beginQrPairing: () => invoke('qr-begin'),
  waitQrPairing: id => invoke('qr-wait', id),
  cancelQrPairing: id => invoke('qr-cancel', id),
  connect: address => invoke('connect', address),
  start: (device, options) => invoke('start', device, options),
  stop: () => invoke('stop'),
  notices: () => invoke('notices'),
  onSession: callback => { ipcRenderer.on('mirror:state', (_event, state) => callback(state)); }
});
