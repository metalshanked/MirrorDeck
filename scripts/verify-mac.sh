#!/bin/bash
# Test the actual DMG, including cross-builds where Electron cannot run locally.
set -euo pipefail
mount=$(mktemp -d)
trap 'rmdir "$mount"' EXIT
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$1"
trap 'hdiutil detach "$mount" && rmdir "$mount"' EXIT
app="$mount/MirrorDeck.app"
engine="$app/Contents/Resources/engine"
codesign --verify --deep --strict --all-architectures "$app"
test -x "$engine/scrcpy"
test -s "$engine/ADB-NOTICE.txt"
lipo "$engine/adb" -verify_arch arm64
lipo "$engine/adb" -verify_arch x86_64
"$engine/adb" version | grep -F 'Version 36.0.2-'
