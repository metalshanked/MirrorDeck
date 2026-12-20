'use strict';

const { chmod, copyFile, cp, mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const ffmpeg = {
  filename: 'ffmpeg-9.0.2.tar.xz',
  url: 'https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz',
  sha256: '8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e'
};
const scrcpy = {
  filename: 'scrcpy-source-v5.0.1.tar.gz',
  url: 'https://codeload.github.com/Genymobile/scrcpy/tar.gz/refs/tags/v5.0.1',
  sha256: 'a24b996ac23d0f674d3237c00b39a97829d8acbe9e1657a6c216fd51ea488ee5'
};

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function writeAtomically(filename, bytes) {
  const pending = `${filename}.${process.pid}.tmp`;
  await writeFile(pending, bytes);
  await rename(pending, filename);
}

async function sourceArchive(source, cache) {
  const filename = path.join(cache, source.filename);
  const existing = await readFile(filename).catch(() => null);
  if (existing && sha256(existing) === source.sha256) return filename;

  const response = await fetch(source.url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`Could not download ${source.filename} (${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== source.sha256) throw new Error(`Checksum mismatch for ${source.filename}.`);
  await writeAtomically(filename, bytes);
  return filename;
}

async function prepareNotices(output) {
  const cache = path.join(root, '.cache');
  const sources = path.join(output, 'source');
  await Promise.all([mkdir(cache, { recursive: true }), mkdir(sources, { recursive: true })]);
  const [ffmpegArchive, scrcpyArchive] = await Promise.all([sourceArchive(ffmpeg, cache), sourceArchive(scrcpy, cache)]);
  await Promise.all([
    cp(path.join(root, 'licenses'), output, { recursive: true }),
    copyFile(ffmpegArchive, path.join(sources, ffmpeg.filename)),
    copyFile(scrcpyArchive, path.join(sources, scrcpy.filename)),
    ...['COPYING.LGPLv2.1', 'COPYING.GPLv2', 'LICENSE.md'].map(name => {
      const text = execFileSync('tar', ['-xOf', ffmpegArchive, `ffmpeg-9.0.2/${name}`]);
      return writeAtomically(path.join(output, `FFmpeg-${name}`), text);
    })
  ]);
  return output;
}

// Both Mac architectures use the universal binary. ADB 37.0.1 from scrcpy
// aborts in libadbmdns_zero_config_driver during wireless discovery on macOS.
let toolsArchive;
async function installMacAdb(directory) {
  const cache = path.join(root, '.cache');
  await mkdir(cache, { recursive: true });
  const filename = 'platform-tools_r36.0.2-darwin.zip';
  toolsArchive ??= sourceArchive({
    filename,
    url: `https://dl.google.com/android/repository/${filename}`,
    sha256: '106a5d31fad8c1c0c5a180d06f5779767d129d7d5edbe629005c11a85eec5b4b'
  }, cache);
  const archive = await toolsArchive;
  for (const [entry, name] of [['adb', 'adb'], ['NOTICE.txt', 'ADB-NOTICE.txt']]) {
    const bytes = execFileSync('unzip', ['-p', archive, `platform-tools/${entry}`], { maxBuffer: 32 * 1024 * 1024 });
    await writeAtomically(path.join(directory, name), bytes);
  }
  await chmod(path.join(directory, 'adb'), 0o755);
}

module.exports = { prepareNotices, installMacAdb };
