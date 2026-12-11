"""Genera le icone dell'app (pallone su sfondo arancione) senza librerie esterne."""
import math
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def png(path, n):
    rows = []
    for y in range(n):
        row = bytearray([0])
        for x in range(n):
            t = x / n
            # sfondo: sfumatura arancione -> rosso
            r, g, b = int(255 - 23 * t), int(122 - 84 * t), int(24 + 19 * t)
            cx, cy, rad = x - n / 2, y - n / 2, n * 0.33
            d = math.hypot(cx, cy)
            if d < rad:
                r, g, b = 24, 24, 24  # pallone scuro
                lw = n * 0.022
                # cuciture: verticale, orizzontale e due archi
                arc = abs(math.hypot(cx - rad * 1.25, cy) - rad * 0.95)
                arc2 = abs(math.hypot(cx + rad * 1.25, cy) - rad * 0.95)
                if abs(cx) < lw or abs(cy) < lw or arc < lw or arc2 < lw:
                    r, g, b = 255, 140, 40
            elif d < rad + n * 0.02:
                r, g, b = 24, 24, 24
            row += bytes((r, g, b))
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", n, n, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", raw) + chunk(b"IEND", b""))


for size in (180, 512):
    png(os.path.join(ROOT, "app", f"icon-{size}.png"), size)
print("icone create")
