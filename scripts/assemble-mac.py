"""Stage a verified Electron distribution on a filesystem that supports symlinks."""

from pathlib import Path
import os
import plistlib
import shutil
import stat
import sys
import tarfile
import zipfile


electron, engine, archive, icon, licenses, stage = map(Path, sys.argv[1:7])
version = sys.argv[7]
asar_hash = sys.argv[8]
with zipfile.ZipFile(electron) as package:
    for member in package.infolist():
        destination = stage / member.filename
        mode = member.external_attr >> 16
        destination.parent.mkdir(parents=True, exist_ok=True)
        if stat.S_ISLNK(mode):
            destination.symlink_to(package.read(member).decode())
        elif member.is_dir():
            destination.mkdir(exist_ok=True)
        else:
            with package.open(member) as source, destination.open("wb") as target:
                shutil.copyfileobj(source, target)
            if mode:
                destination.chmod(stat.S_IMODE(mode))

app = stage / "MirrorDeck.app"
(stage / "Electron.app").rename(app)
contents = app / "Contents"
resources = contents / "Resources"
resources.mkdir(exist_ok=True)
metadata = contents / "Info.plist"
info = plistlib.loads(metadata.read_bytes())
info.update({
    "CFBundleIdentifier": "org.mirrordeck.app",
    "CFBundleDisplayName": "MirrorDeck",
    "CFBundleName": "MirrorDeck",
    "CFBundleShortVersionString": version,
    "CFBundleVersion": version,
    "CFBundleIconFile": "MirrorDeck.icns",
    "ElectronAsarIntegrity": {"Resources/app.asar": {"algorithm": "SHA256", "hash": asar_hash}},
    "LSApplicationCategoryType": "public.app-category.utilities",
    "NSLocalNetworkUsageDescription": "MirrorDeck discovers and connects to your Android device over Wi-Fi.",
    "NSBonjourServices": ["_adb-tls-connect._tcp", "_adb-tls-pairing._tcp", "_adb._tcp"],
})
metadata.write_bytes(plistlib.dumps(info))
shutil.copyfile(icon, resources / "MirrorDeck.icns")
shutil.copyfile(archive, resources / "app.asar")
shutil.copytree(licenses, resources / "licenses")
for notice in stage.glob("LICENSE*"):
    if notice.is_file():
        shutil.copyfile(notice, resources / "licenses" / f"Electron-{notice.name}")

engine_folder = resources / "engine"
engine_folder.mkdir()
with tarfile.open(engine, "r:gz") as package:
    for member in package.getmembers():
        name = Path(member.name).name
        if not member.isfile() or not name:
            continue
        with package.extractfile(member) as source, (engine_folder / name).open("wb") as target:
            shutil.copyfileobj(source, target)
        os.chmod(engine_folder / name, stat.S_IMODE(member.mode))
