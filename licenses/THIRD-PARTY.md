# Third-party components

MirrorDeck launches the official Genymobile scrcpy binaries as a separate process. The packages include scrcpy 5.0.1 under the Apache License 2.0, along with ADB and the other components in the upstream scrcpy distributions. The scrcpy license is in the bundled `engine` directory.

On macOS, MirrorDeck replaces the upstream ADB executable with the universal binary from [Google Android SDK Platform Tools 36.0.2](https://dl.google.com/android/repository/platform-tools_r36.0.2-darwin.zip). Its notices are included in `engine/ADB-NOTICE.txt`.

## FFmpeg used by scrcpy

scrcpy 5.0.1 uses FFmpeg 9.0.2 under the GNU Lesser General Public License, version 2.1 or later. The Windows binaries use separate FFmpeg DLLs. The macOS scrcpy builds link FFmpeg into the scrcpy executable.

- `FFmpeg-COPYING.LGPLv2.1`, `FFmpeg-COPYING.GPLv2`, and `FFmpeg-LICENSE.md` are taken from the exact FFmpeg source archive used by the upstream build recipe.
- `source/ffmpeg-9.0.2.tar.xz` contains that source archive. SHA-256 `8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e`.
- `source/scrcpy-source-v5.0.1.tar.gz` contains the scrcpy source and the upstream dependency and release recipes. SHA-256 `a24b996ac23d0f674d3237c00b39a97829d8acbe9e1657a6c216fd51ea488ee5`.
- The scrcpy source archive includes `app/deps/ffmpeg.sh`, which records the configure flags and chooses shared or static builds. The platform packaging scripts are under `release/`. These recipes are the starting point for rebuilding and relinking the macOS binary with a modified FFmpeg.

The FFmpeg license and corresponding source links are also available from the app’s Open-source notices dialog. Electron includes its own runtime notices for its bundled components.

MirrorDeck generates pairing codes with [QR Code Generator 2.0.4](https://github.com/kazuhikoarase/qrcode-generator), copyright 2009 Kazuhiko Arase. Its MIT license is included as `QRCode-Generator-LICENSE.txt`.

- [scrcpy 5.0.1 release and checksums](https://github.com/Genymobile/scrcpy/releases/tag/v5.0.1)
- [scrcpy source, build recipes, and license](https://github.com/Genymobile/scrcpy/tree/v5.0.1)
- [Android Debug Bridge source and notices](https://android.googlesource.com/platform/packages/modules/adb/)
- [FFmpeg 9.0.2 source](https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz) and [FFmpeg license information](https://ffmpeg.org/legal.html)
- [SDL source and license](https://github.com/libsdl-org/SDL/blob/main/LICENSE.txt)
- [Electron license](https://github.com/electron/electron/blob/main/LICENSE) and the Electron/Chromium notices that ship with the runtime

This is a separate application with its own name and icon. It is unaffiliated with Genymobile or Google. Before public distribution, verify the obligations and source availability for the exact versions and configurations of all bundled third-party components.
