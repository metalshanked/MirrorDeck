import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPackage, getRawHeader } from '@electron/asar';
import { flat } from '@electron/osx-sign';
import electronHardening from './electron-hardening.cjs';
import thirdParty from './third-party.cjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const [, , arch, signingTool = 'rcodesign'] = process.argv;
if (process.platform === 'win32' || !['arm64', 'x64'].includes(arch)) {
  throw new Error('Run on Linux or macOS with architecture arm64 or x64 and rcodesign on PATH.');
}

const cache = path.join(root, '.cache');
const staging = await mkdtemp(path.join(tmpdir(), 'mirrordeck-mac-'));
const scratch = path.join(staging, 'app');
const version = manifest.devDependencies.electron;
const filename = `electron-v${version}-darwin-${arch}.zip`;
const electronZip = path.join(cache, filename);
const suffix = arch === 'arm64' ? 'aarch64' : 'x86_64';
const upstream = path.join(cache, `scrcpy-macos-${suffix}-v5.0.1.tar.gz`);

async function verify(file, expected) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (!expected || hash.digest('hex') !== expected) throw new Error(`Checksum mismatch for ${path.basename(file)}.`);
}

try {
  const checksums = JSON.parse(await readFile(path.join(root, 'node_modules', 'electron', 'checksums.json'), 'utf8'));
  await verify(electronZip, checksums[filename]);
  await verify(upstream, arch === 'arm64'
    ? '33611e51977a8289e2e124b220f727895181ef2eb9060e0987a4dc2db9cf0d6b'
    : '31a5467a9e907f162b093267cbbab1276b15c6e709c2ea8159566a8d165beb50');

  await mkdir(path.join(scratch, 'build'), { recursive: true });
  for (const entry of ['src', 'ui', 'package.json', 'build/icon.png', 'build/trayTemplate.png', 'build/trayTemplate@2x.png']) {
    await cp(path.join(root, entry), path.join(scratch, entry), { recursive: true });
  }
  const qrModule = path.join('node_modules', 'qrcode-generator');
  for (const entry of ['package.json', 'dist/qrcode.js']) {
    await cp(path.join(root, qrModule, entry), path.join(scratch, qrModule, entry));
  }
  const archive = path.join(staging, 'app.asar');
  await createPackage(scratch, archive);
  const headerHash = createHash('sha256').update(getRawHeader(archive).headerString).digest('hex');
  const notices = await thirdParty.prepareNotices(path.join(staging, 'notices'));
  execFileSync('python3', [path.join(root, 'scripts', 'assemble-mac.py'), electronZip, upstream, archive,
    path.join(root, 'build', 'icon.icns'), notices, staging, manifest.version, headerHash], { stdio: 'inherit' });
  const app = path.join(staging, 'MirrorDeck.app');
  await thirdParty.installMacAdb(path.join(app, 'Contents', 'Resources', 'engine'));
  await electronHardening.hardenPreview(app);
  execFileSync(signingTool, ['sign', app], { stdio: 'inherit' });
  const release = path.join(root, 'release');
  await mkdir(release, { recursive: true });
  const pkg = path.join(release, `MirrorDeck-${manifest.version}-macos-${arch}.pkg`);
  await flat({ app, pkg, install: '/Applications', implementation: 'js', identity: null });
  console.log(`Created ${pkg}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
