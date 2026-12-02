"""Generate the MirrorDeck application icons with only Python's standard library."""

import math
import struct
import zlib
from pathlib import Path


def rounded_distance(x, y, x1, y1, x2, y2, radius):
    dx = abs(x - (x1 + x2) / 2) - (x2 - x1) / 2 + radius
    dy = abs(y - (y1 + y2) / 2) - (y2 - y1) / 2 + radius
    return math.hypot(max(dx, 0), max(dy, 0)) + min(max(dx, dy), 0) - radius


def tray_alpha(x, y, size):
    monitor = max(
        rounded_distance(x, y, 16, 21, 100, 79, 8),
        -rounded_distance(x, y, 24, 29, 92, 71, 3),
        -rounded_distance(x, y, 66, 39, 114, 109, 8),
    )
    stand = rounded_distance(x, y, 32, 84, 62, 92, 3)
    phone = max(
        rounded_distance(x, y, 71, 44, 109, 104, 7),
        -rounded_distance(x, y, 79, 52, 101, 96, 3),
    )
    return round(max(0, min(1, 0.5 - min(monitor, stand, phone) * size / 128)) * 255)


def png(size, template_dpi=None):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    pixels = bytearray()
    for row in range(size):
        pixels.append(0)
        y = (row + 0.5) * 128 / size
        for column in range(size):
            x = (column + 0.5) * 128 / size
            if template_dpi:
                pixels.extend((0, 0, 0, tray_alpha(x, y, size)))
                continue
            outer = rounded_distance(x, y, 3, 3, 125, 125, 26)
            alpha = round(max(0, min(1, 0.5 - outer * size / 128)) * 255)
            color = (22 + round(y / 13), 55 + round(y / 13), 44 + round(y / 16))
            if rounded_distance(x, y, 21, 29, 99, 83, 9) <= 0:
                color = (226, 248, 232)
            if rounded_distance(x, y, 26, 34, 94, 78, 5) <= 0:
                color = (40, 87, 70)
            if rounded_distance(x, y, 42, 88, 77, 94, 3) <= 0:
                color = (226, 248, 232)
            if rounded_distance(x, y, 75, 53, 107, 105, 7) <= 0:
                color = (128, 214, 164)
            if rounded_distance(x, y, 79, 58, 103, 100, 4) <= 0:
                color = (28, 67, 53)
            if rounded_distance(x, y, 87, 94, 95, 96, 1) <= 0:
                color = (128, 214, 164)
            pixels.extend((*color, alpha))
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    density = b""
    if template_dpi:
        pixels_per_meter = round(template_dpi / 0.0254)
        density = chunk(b"pHYs", struct.pack(">IIB", pixels_per_meter, pixels_per_meter, 1))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + density + chunk(b"IDAT", zlib.compress(pixels, 9)) + chunk(b"IEND", b"")


build = Path(__file__).resolve().parents[1] / "build"
build.mkdir(exist_ok=True)
images = {size: png(size) for size in (16, 32, 48, 64, 128, 256, 512)}
(build / "icon.png").write_bytes(images[256])
(build / "trayTemplate.png").write_bytes(png(16, 72))
(build / "trayTemplate@2x.png").write_bytes(png(32, 144))

windows_sizes = [16, 32, 48, 64, 128, 256]
directory = bytearray(struct.pack("<HHH", 0, 1, len(windows_sizes)))
payload = bytearray()
for size in windows_sizes:
    binary = images[size]
    edge = size % 256
    directory.extend(struct.pack("<BBBBHHII", edge, edge, 0, 0, 1, 32, len(binary), 6 + 16 * len(windows_sizes) + len(payload)))
    payload.extend(binary)
(build / "icon.ico").write_bytes(directory + payload)

mac_images = {b"icp4": 16, b"icp5": 32, b"icp6": 64, b"ic07": 128, b"ic08": 256, b"ic09": 512}
mac = b"".join(tag + struct.pack(">I", len(images[size]) + 8) + images[size] for tag, size in mac_images.items())
(build / "icon.icns").write_bytes(b"icns" + struct.pack(">I", len(mac) + 8) + mac)
