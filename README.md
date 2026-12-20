# MirrorDeck

MirrorDeck is a desktop app for controlling an Android phone over USB or Wi‑Fi. It uses the official Genymobile scrcpy and Android Debug Bridge tools under the hood.

## Start a session

1. On a Pixel, open **Settings → About phone** and tap **Build number** seven times. Enter your screen lock PIN if prompted, then find **Developer options** under **Settings → System**. MirrorDeck also shows these steps under **How to enable Developer options**.
2. To pair over Wi‑Fi, connect both devices to the same local network and enable **Wireless debugging** on the phone. In MirrorDeck, select **Pair over Wi‑Fi**. On the phone, tap **Pair device with QR code** and scan the code displayed in MirrorDeck. MirrorDeck discovers the phone’s address automatically.
3. For a USB connection, enable **USB debugging**, plug in a data cable, and approve the prompt on the phone.
4. Choose your device and select **Phone Mirror** for the phone's screen or **Android Desktop** for a separate landscape display. Click **Start mirroring**.

If QR discovery is unavailable, choose **Use pairing code** and enter the temporary address and six-digit code shown on the phone’s pairing screen. If the paired phone still doesn’t appear, choose **Enter address** and use the address and port from the main Wireless debugging screen. If that screen shows a VPN address, combine the port with the IP shown in the phone’s Wi‑Fi network details.

Close the scrcpy window to end the session. With **Disconnect Wi‑Fi when the session ends** selected, MirrorDeck disconnects that phone's current Wi‑Fi ADB transport. Switch modes by ending the session and selecting the other mode. Closing a virtual display also closes the apps on that display.

Use **Minimize to tray** on Windows or **Hide to menu bar** on macOS to hide the MirrorDeck launcher while mirroring continues. Open the MirrorDeck icon’s menu and choose **Show MirrorDeck** to return or **Quit MirrorDeck** to exit and end the session.

To hide the launcher when you close it, enable **Send launcher to tray when closed** on Windows or **Send launcher to menu bar when closed** on macOS. The setting starts off and is saved on this computer.

MirrorDeck runs its bundled ADB server on a private loopback port and uses that port for Wi‑Fi discovery, pairing, and mirroring. It stops its server on quit. The Windows uninstaller also handles a bundled ADB process left behind after an interrupted session. The stock Windows ADB binary stores its keys and known hosts in the signed-in Windows account’s Android directory.

MirrorDeck learns the last Wi‑Fi device identity and verified address locally. It tries ADB discovery and can query the last known address directly for a changed port. If discovery fails and the phone's address changes, use **Enter address** to update it. Some applications may display differently on Android's virtual display.

## Develop and package

Use Node.js 22.12 or later, npm, and Git. On Windows or macOS, run:

```sh
npm ci
npm run engines
npm test
npm start
```

The official scrcpy engine archive for each platform is downloaded from GitHub and checked against its pinned SHA‑256. The installer includes the compatible scrcpy and ADB binaries, the FFmpeg license texts, and checksum-verified FFmpeg and scrcpy source archives. Users can open these files from **Open-source notices** in the app.

- Windows NSIS installer on Windows: `npm run build:win -- x64` or `npm run build:win -- arm64`.
- macOS DMG on a Mac: `npm run build:mac -- arm64` or `npm run build:mac -- x64`.
- On Linux or WSL, `node scripts/package-mac-preview.mjs arm64 /path/to/rcodesign` builds an unsigned preview PKG. Use `x64` for Intel. Install the npm dependencies, run `node scripts/engines.cjs mac-arm64 mac-x64`, and place the matching official Electron Darwin ZIPs in `.cache/` first. The script checks the ZIPs against the Electron npm package's checksums and signs the app bundle ad hoc before packaging. Native macOS DMGs are the public release path.

Build products go into `release/`. `python scripts/make-icons.py` regenerates the checked-in application icons. The GitHub Actions workflow builds installer artifacts on demand after the repository is pushed to GitHub.

Local development builds use version `0.1.0` until the first public release is prepared.

### Windows installer smoke test

Run on a disposable Windows user profile with MirrorDeck and other ADB tools closed:

```powershell
./scripts/test-windows-installer.ps1 -Installer ./release/MirrorDeck-0.1.0-windows-x64-setup.exe
```

The script uses the real installer and registered uninstaller. It checks Start menu launch, normal quit, shortcuts, registration, bundled files and notices, plus orphaned ADB cleanup on default and alternate ports. It removes the test profile data it created and refuses to run over an existing MirrorDeck installation or profile.

### macOS preview verification

Both native DMG builds sign the app after Electron fuse changes and verify the finished disk image before returning success. Preview builds use an ad hoc signature. Downloaded previews may require first-open approval from macOS. Use the signed release workflow for Developer ID signing and notarization.

Mac builds pin the universal ADB from Platform Tools 36.0.2 because the 37.0.1 binary bundled with scrcpy 5.0.1 can crash during wireless discovery. Both DMG builds check that ADB runs and contains both Mac architectures. For a hardware smoke test, copy the app from the DMG to Applications, start it, pair an Android phone via Wireless debugging, start Phone Mirror, then quit and verify that the private ADB server exits.

### Signed release builds

Run **Build installers** with `signed` enabled and supply the signing identities as repository secrets. Use `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` for the Windows certificate. Use `MAC_CSC_LINK` and `MAC_CSC_KEY_PASSWORD` for the Apple Developer ID application certificate, and `APPLE_NOTARY_PRIVATE_KEY`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER` for the App Store Connect notarization key. The signed workflow checks the Windows installer signature and notarizes and staples the Mac disk images. Use `MIRRORDECK_REQUIRE_SIGNING=1` when invoking the build commands from a configured release machine.

## Release status

The desktop app and installers are a local preview. Before a public release, test on physical Windows and macOS devices, set up Windows code signing and Apple Developer ID signing and notarization, and choose a license for the MirrorDeck source. Read the [third-party notices](licenses/THIRD-PARTY.md) before redistributing engine binaries. MirrorDeck is unaffiliated with Genymobile and Google.
