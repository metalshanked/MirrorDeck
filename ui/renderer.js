'use strict';

const api = window.mirrorDeck;
const byId = id => document.getElementById(id);
const elements = Object.fromEntries([
  'status', 'minimize-to-tray', 'device-list', 'refresh', 'open-pair', 'open-connect', 'resolution-row', 'resolution',
  'close-to-tray-setting', 'close-to-tray', 'close-to-tray-label',
  'disconnect', 'start', 'stop', 'session-hint', 'notice', 'connection-dialog', 'connection-form',
  'dialog-title', 'dialog-description', 'address', 'code-row', 'code', 'dialog-error', 'cancel', 'submit',
  'open-notices', 'notices-dialog', 'notices-error', 'close-notices', 'notice-files',
  'qr-dialog', 'pairing-qr', 'qr-status', 'qr-error', 'qr-close', 'qr-code-option', 'qr-retry',
  'open-setup', 'qr-setup', 'setup-dialog', 'close-setup'
].map(id => [id, byId(id)]));
const modes = [...document.querySelectorAll('input[name="mode"]')];
const labels = { device: 'Ready', saved: 'Reconnect', discovered: 'Discovered', unauthorized: 'Approval needed', offline: 'Offline', 'no permissions': 'Access needed' };
let devices = [];
let selected;
let active = false;
let busy = false;
let refreshing = false;
let connectionAction;
let qrAttempt;
let qrCleanup = Promise.resolve();

function setNotice(message, error = false, element = elements.notice) {
  element.textContent = message || '';
  element.hidden = !message;
  element.classList.toggle('error', error);
}

function setStatus(kind, message) {
  elements.status.dataset.kind = kind;
  elements.status.querySelector('span').textContent = message;
}

function updateControls() {
  const desktop = modes.some(input => input.checked && input.value === 'desktop');
  const device = devices.find(item => item.id === selected);
  const usable = device && (device.transport === 'wifi' || device.state === 'device');
  elements['resolution-row'].hidden = !desktop;
  elements.start.disabled = busy || active || !usable;
  elements.start.hidden = active;
  elements.stop.hidden = !active;
  elements.stop.disabled = busy;
  elements['open-pair'].disabled = busy || active;
  elements['open-connect'].disabled = busy || active;
  elements['session-hint'].textContent = active ? 'Close the scrcpy window to end this session.' :
    device?.transport === 'usb' && !usable ? 'Approve USB debugging on your phone.' :
      usable ? (desktop ? 'Apps on the virtual display close with the session.' : 'The mirror opens in its own window.') : 'Select a device to begin.';
  for (const input of [...modes, elements.resolution, elements.disconnect]) input.disabled = busy || active;
  for (const button of elements['device-list'].querySelectorAll('button')) {
    button.disabled = busy || active;
    button.setAttribute('aria-pressed', String(button.dataset.id === selected));
  }
}

function showDevices(next) {
  const changed = JSON.stringify(next) !== JSON.stringify(devices);
  devices = next;
  if (!devices.some(device => device.id === selected)) {
    selected = (devices.find(device => device.state === 'device') || devices[0])?.id;
  }
  const list = elements['device-list'];
  if (changed || list.getAttribute('aria-busy') === 'true') {
    list.replaceChildren();
    if (!devices.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'No Android devices found. Plug in a phone or pair it over Wi‑Fi.';
      list.append(empty);
    }
    for (const device of devices) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'device';
      button.dataset.id = device.id;
      const name = document.createElement('strong');
      name.textContent = device.name;
      const details = document.createElement('small');
      const status = labels[device.state] || device.state;
      const address = device.state === 'discovered' && device.address ? ` · ${device.address}` : '';
      details.textContent = `${device.transport === 'wifi' ? 'Wi‑Fi' : 'USB'} · ${status}${address}`;
      button.append(name, details);
      button.addEventListener('click', () => { selected = device.id; updateControls(); });
      list.append(button);
    }
  }
  list.setAttribute('aria-busy', 'false');
  if (!active) setStatus(devices.length ? 'ready' : 'idle', devices.length ? `${devices.length} ${devices.length === 1 ? 'device' : 'devices'}` : 'Waiting for a device');
  updateControls();
}

async function unwrap(promise) {
  const result = await promise;
  if (!result.ok) throw new Error(result.message);
  return result.data;
}

async function refresh(showError = true) {
  if (refreshing || busy || active || elements['connection-dialog'].open || elements['qr-dialog'].open) return;
  refreshing = true;
  elements.refresh.disabled = true;
  try { showDevices(await unwrap(api.devices())); }
  catch (error) {
    showDevices([]);
    setStatus('error', 'Device check failed');
    if (showError) setNotice(error.message, true);
  } finally {
    refreshing = false;
    elements.refresh.disabled = false;
  }
}

function applySession(state) {
  active = state.active;
  setStatus(active ? 'active' : state.error ? 'error' : 'ready', active ? 'Session active' : state.error ? 'Session issue' : 'Ready');
  setNotice(state.message, state.error);
  updateControls();
  if (!active) void refresh(false);
}

function openConnection(kind) {
  connectionAction = kind;
  const pairing = kind === 'pair';
  elements['dialog-title'].textContent = pairing ? 'Pair with a six-digit code' : 'Connect by address';
  elements['dialog-description'].textContent = pairing
    ? 'On your phone, open Developer options → Wireless debugging → Pair device with pairing code. Copy the address, port and code from that screen, and leave it open.'
    : 'Use the port from the main Wireless debugging screen. If that screen shows a VPN address, use the IP from your phone’s Wi‑Fi network details with that port. Pair the phone first if this is a new computer.';
  elements.submit.textContent = pairing ? 'Pair device' : 'Connect';
  elements['code-row'].hidden = !pairing;
  elements.code.required = pairing;
  elements['connection-form'].reset();
  setNotice('', false, elements['dialog-error']);
  elements['connection-dialog'].showModal();
  elements.address.focus();
}

function drawQrCode(modules) {
  const canvas = elements['pairing-qr'];
  const cell = 5;
  const border = 4;
  canvas.width = canvas.height = (modules.length + border * 2) * cell;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  for (const [row, cells] of modules.entries()) {
    for (const [col, dark] of cells.entries()) {
      if (dark) context.fillRect((col + border) * cell, (row + border) * cell, cell, cell);
    }
  }
  canvas.hidden = false;
}

function closeQrPairing() {
  const attempt = qrAttempt;
  qrAttempt = null;
  if (attempt) {
    qrCleanup = attempt.then(({ id }) => unwrap(api.cancelQrPairing(id))).catch(() => {});
  }
  elements['pairing-qr'].width = 0;
  elements['qr-dialog'].close();
}

async function showQrPairing() {
  const attempt = qrCleanup.then(() => unwrap(api.beginQrPairing()));
  qrAttempt = attempt;
  elements['pairing-qr'].hidden = elements['qr-retry'].hidden = true;
  setNotice('', false, elements['qr-error']);
  elements['qr-status'].textContent = 'Creating a pairing code…';
  if (!elements['qr-dialog'].open) elements['qr-dialog'].showModal();
  try {
    const { id, modules } = await attempt;
    if (qrAttempt !== attempt) return;
    drawQrCode(modules);
    elements['qr-status'].textContent = 'Waiting for the phone’s pairing connection…';
    const result = await unwrap(api.waitQrPairing(id));
    if (qrAttempt !== attempt) return;
    if (!result) throw new Error('Pairing ended before the phone connected. Create a new QR code to try again.');
    qrAttempt = null;
    closeQrPairing();
    if (result.devices) {
      if (result.deviceId) selected = result.deviceId;
      showDevices(result.devices);
    }
    if (result.deviceId) setNotice('Paired. Choose a display mode and start mirroring.');
    else {
      setNotice('Paired. If your phone doesn’t appear, select Refresh or use Enter address with the port from the main Wireless debugging screen.');
      void refresh(false);
    }
  } catch (error) {
    if (qrAttempt !== attempt) return;
    elements['pairing-qr'].hidden = true;
    elements['qr-status'].textContent = '';
    setNotice(error.message, true, elements['qr-error']);
    elements['qr-retry'].hidden = false;
  }
}

elements.refresh.addEventListener('click', () => refresh());
elements['minimize-to-tray'].addEventListener('click', async () => {
  try { await unwrap(api.minimizeToTray()); }
  catch (error) { setNotice(error.message, true); }
});
elements['close-to-tray'].addEventListener('change', async ({ currentTarget: setting }) => {
  const enabled = setting.checked;
  setting.disabled = true;
  try { await unwrap(api.setCloseToTray(enabled)); }
  catch (error) {
    setting.checked = !enabled;
    setNotice(error.message, true);
  } finally {
    setting.disabled = false;
  }
});
elements['open-pair'].addEventListener('click', showQrPairing);
elements['qr-retry'].addEventListener('click', showQrPairing);
elements['qr-close'].addEventListener('click', closeQrPairing);
elements['qr-dialog'].addEventListener('cancel', event => {
  event.preventDefault();
  closeQrPairing();
});
elements['qr-code-option'].addEventListener('click', () => {
  closeQrPairing();
  openConnection('pair');
});
for (const id of ['open-setup', 'qr-setup']) {
  elements[id].addEventListener('click', () => elements['setup-dialog'].showModal());
}
elements['close-setup'].addEventListener('click', () => elements['setup-dialog'].close());
elements['open-connect'].addEventListener('click', () => openConnection('connect'));
elements.cancel.addEventListener('click', () => elements['connection-dialog'].close());
elements['open-notices'].addEventListener('click', () => {
  setNotice('', false, elements['notices-error']);
  elements['notices-dialog'].showModal();
});
elements['close-notices'].addEventListener('click', () => elements['notices-dialog'].close());
elements['notice-files'].addEventListener('click', async () => {
  try { await unwrap(api.notices()); }
  catch (error) { setNotice(error.message, true, elements['notices-error']); }
});
elements['connection-dialog'].addEventListener('cancel', event => { if (busy) event.preventDefault(); });
elements['connection-form'].addEventListener('submit', async event => {
  event.preventDefault();
  busy = true;
  elements.submit.disabled = elements.cancel.disabled = true;
  setNotice('', false, elements['dialog-error']);
  updateControls();
  try {
    await qrCleanup;
    const address = elements.address.value.trim();
    const next = connectionAction === 'pair'
      ? await unwrap(api.pair(address, elements.code.value.trim()))
      : await unwrap(api.connect(address));
    if (connectionAction === 'connect') {
      selected = next.find(device => device.address?.toLowerCase() === address.toLowerCase())?.id
        || next.find(device => device.transport === 'wifi' && device.state === 'device')?.id;
    }
    showDevices(next);
    elements['connection-dialog'].close();
    setNotice(connectionAction === 'pair' ? (next.length ? 'Paired. Select your device to begin.' : 'Paired. If discovery is unavailable, use Enter address with the phone’s Wi‑Fi IP and current debugging port.') : 'Connected. Select a display mode to begin.');
  } catch (error) { setNotice(error.message, true, elements['dialog-error']); }
  finally {
    elements.code.value = '';
    elements.submit.disabled = elements.cancel.disabled = false;
    busy = false;
    updateControls();
  }
});

for (const mode of modes) mode.addEventListener('change', updateControls);
elements.start.addEventListener('click', async () => {
  busy = true;
  updateControls();
  setNotice('Connecting to Android…');
  try {
    await unwrap(api.start(selected, {
      mode: modes.find(input => input.checked).value,
      resolution: elements.resolution.value,
      disconnect: elements.disconnect.checked
    }));
  } catch (error) { setNotice(error.message, true); }
  finally { busy = false; updateControls(); }
});
elements.stop.addEventListener('click', async () => {
  busy = true;
  updateControls();
  try { await unwrap(api.stop()); }
  catch (error) { setNotice(error.message, true); }
  finally { busy = false; updateControls(); void refresh(false); }
});
api.onSession(applySession);

async function initialize() {
  try {
    const prefs = await unwrap(api.preferences());
    const mode = modes.find(input => input.value === prefs.mode);
    if (mode) mode.checked = true;
    if ([...elements.resolution.options].some(option => option.value === prefs.resolution)) elements.resolution.value = prefs.resolution;
    elements.disconnect.checked = prefs.disconnect;
    elements['minimize-to-tray'].textContent = prefs.trayLabel;
    elements['minimize-to-tray'].hidden = false;
    elements['close-to-tray'].checked = prefs.closeToTray;
    elements['close-to-tray-label'].textContent = prefs.closeToTrayLabel;
    elements['close-to-tray-setting'].hidden = false;
  } catch (error) { setNotice(error.message, true); }
  updateControls();
  await refresh();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(false); });
  setInterval(() => { if (!document.hidden) void refresh(false); }, 5500);
}
void initialize();
