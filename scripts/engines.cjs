'use strict';

const { mkdir, readFile, rename, rm, writeFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const version = '5.0.1';
const base = `https://github.com/Genymobile/scrcpy/releases/download/v${version}`;
const releases = {
  'win-x64': ['win64', 'zip', 'b12a2c4ee8be317422451fc7dcf8ee20a71b5ea7ef9ad73ddd825a25316227a5'],
  'win-arm64': ['winarm64', 'zip', '16c3fc2068df64946f670e3504b4752073ebae47a416a45b46e79a5ab19c689b'],
  'mac-x64': ['macos-x86_64', 'tar.gz', '31a5467a9e907f162b093267cbbab1276b15c6e709c2ea8159566a8d165beb50'],
  'mac-arm64': ['macos-aarch64', 'tar.gz', '33611e51977a8289e2e124b220f727895181ef2eb9060e0987a4dc2db9cf0d6b']
};

async function install(target) {
  if (!Object.hasOwn(releases, target)) throw new Error(`Unsupported scrcpy target ${target}.`);
  const [upstream, extension, sha256] = releases[target];
  const name = `scrcpy-${upstream}-v${version}.${extension}`;
  const cache = path.join(root, '.cache');
  const vendor = path.join(root, 'vendor');
  const archive = path.join(cache, name);
  const output = path.join(vendor, target);
  const staging = path.join(vendor, `${target}.tmp`);
  const hash = buffer => createHash('sha256').update(buffer).digest('hex');
  await Promise.all([mkdir(cache, { recursive: true }), mkdir(vendor, { recursive: true })]);

  let contents = await readFile(archive).catch(() => null);
  if (!contents || hash(contents) !== sha256) {
    const response = await fetch(`${base}/${name}`, { signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error(`Could not download ${name} (${response.status}).`);
    contents = Buffer.from(await response.arrayBuffer());
    if (hash(contents) !== sha256) throw new Error(`Checksum mismatch for ${name}.`);
    await writeFile(archive, contents);
  }

  await rm(staging, { recursive: true, force: true });
  await mkdir(staging);
  if (extension === 'zip' && process.platform !== 'win32') {
    execFileSync('unzip', ['-q', archive, '-d', staging], { stdio: 'inherit' });
    await rm(output, { recursive: true, force: true });
    await rename(path.join(staging, name.slice(0, -4)), output);
    await rm(staging, { recursive: true, force: true });
  } else {
    execFileSync('tar', ['-xf', archive, '-C', staging, '--strip-components', '1'], { stdio: 'inherit' });
    await rm(output, { recursive: true, force: true });
    await rename(staging, output);
  }
  if (target.startsWith('mac-')) await require('./third-party.cjs').installMacAdb(output);
  console.log(`Verified and staged ${name}`);
}

const defaultPlatform = { win32: 'win', darwin: 'mac' }[process.platform];
const targets = process.argv.slice(2);
Promise.all((targets.length ? targets : [`${defaultPlatform}-${process.arch}`]).map(install)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
