#!/usr/bin/env python3
"""
Generate CoraOS cross-platform application icons from pure Python (zero external dependencies)
plus sips/iconutil on macOS when available:
  - CrossHost/resources/icon.png (1024x1024 RGBA)
  - CrossHost/resources/icon.icns (macOS multi-res ICNS)
  - CrossHost/resources/icon.ico (Windows multi-res ICO: 256,128,64,48,32,16)
  - CrossHost/resources/icons/{512x512,256x256,128x128,64x64,48x48,32x32}.png (Linux hicolor)
"""

from __future__ import annotations

import math
import os
import shutil
import struct
import subprocess
import tempfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RES_DIR = ROOT / "CrossHost" / "resources"
LINUX_ICONS_DIR = RES_DIR / "icons"


def write_png(path: Path, width: int, height: int, rgba: bytes) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw_rows = bytearray()
    stride = width * 4
    for y in range(height):
        raw_rows.append(0)
        raw_rows.extend(rgba[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), 9)
    png_bytes = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", idat)
        + chunk(b"IEND", b"")
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png_bytes)


def clamp01(v: float) -> float:
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    t = clamp01((x - edge0) / (edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)


def sdf_rounded_box(px: float, py: float, cx: float, cy: float, hw: float, hh: float, r: float) -> float:
    qx = abs(px - cx) - (hw - r)
    qy = abs(py - cy) - (hh - r)
    dx = max(qx, 0.0)
    dy = max(qy, 0.0)
    return math.hypot(dx, dy) + min(max(qx, qy), 0.0) - r


def blend(dst: tuple[float, float, float, float], src: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    sr, sg, sb, sa = src
    dr, dg, db, da = dst
    out_a = sa + dr * 0.0 + da * (1.0 - sa)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    out_r = (sr * sa + dr * da * (1.0 - sa)) / out_a
    out_g = (sg * sa + dg * da * (1.0 - sa)) / out_a
    out_b = (sb * sa + db * da * (1.0 - sa)) / out_a
    return (out_r, out_g, out_b, out_a)


def render_coraos_icon(size: int) -> bytes:
    """Render CoraOS app icon matching RemoteWeb/icon.svg aesthetics at any resolution."""
    out = bytearray(size * size * 4)
    scale = 512.0 / size

    for y in range(size):
        py = (y + 0.5) * scale
        for x in range(size):
            px = (x + 0.5) * scale
            t_diag = clamp01((px + py) / 1024.0)

            # 1) Background squircle
            bg_d = sdf_rounded_box(px, py, 256.0, 256.0, 256.0, 256.0, 116.0)
            bg_a = 1.0 - smoothstep(-1.0, 1.0, bg_d)
            col = (0.0, 0.0, 0.0, 0.0)
            if bg_a > 0.0:
                r = 30.0 + (11.0 - 30.0) * t_diag
                g = 34.0 + (13.0 - 34.0) * t_diag
                b = 48.0 + (20.0 - 48.0) * t_diag
                col = blend(col, (r, g, b, bg_a))

            # 2) Subtle outer glow behind remote body
            glow_dist = math.hypot(px - 256.0, py - 210.0)
            if glow_dist < 220.0 and bg_a > 0.0:
                glow_k = (1.0 - glow_dist / 220.0) ** 2 * 0.22 * bg_a
                col = blend(
                    col,
                    (
                        56.0 + (251.0 - 56.0) * t_diag,
                        189.0 + (114.0 - 189.0) * t_diag,
                        248.0 + (153.0 - 248.0) * t_diag,
                        glow_k,
                    ),
                )

            # 3) Remote body pill: x=146..366, y=68..444 (cx=256, cy=256, hw=110, hh=188, r=64)
            body_d = sdf_rounded_box(px, py, 256.0, 256.0, 110.0, 188.0, 64.0)
            body_a = 1.0 - smoothstep(-1.0, 1.0, body_d)
            if body_a > 0.0:
                col = blend(col, (23.0, 26.0, 36.0, body_a))
            # Border (stroke-width=10 -> half 5)
            border_d = abs(body_d) - 5.0
            border_a = 1.0 - smoothstep(-1.0, 1.0, border_d)
            if border_a > 0.0:
                col = blend(col, (255.0, 255.0, 255.0, 0.22 * border_a))

            # 4) Clickwheel / D-pad ring: cx=256, cy=186, r=76, stroke=12
            wheel_d = math.hypot(px - 256.0, py - 186.0) - 76.0
            wheel_fill_a = 1.0 - smoothstep(-1.0, 1.0, wheel_d)
            if wheel_fill_a > 0.0:
                col = blend(col, (15.0, 18.0, 25.0, wheel_fill_a))
            ring_d = abs(wheel_d) - 6.0
            ring_a = 1.0 - smoothstep(-1.0, 1.0, ring_d)
            if ring_a > 0.0:
                rr = 56.0 + (251.0 - 56.0) * t_diag
                rg = 189.0 + (114.0 - 189.0) * t_diag
                rb = 248.0 + (153.0 - 248.0) * t_diag
                col = blend(col, (rr, rg, rb, ring_a))

            # 5) Center select button: cx=256, cy=186, r=22
            center_d = math.hypot(px - 256.0, py - 186.0) - 22.0
            center_a = 1.0 - smoothstep(-1.0, 1.0, center_d)
            if center_a > 0.0:
                col = blend(col, (248.0, 250.0, 252.0, center_a))

            # 6) 4 lower buttons (212,316), (300,316), (212,382), (300,382), r=22
            for bx, by in ((212.0, 316.0), (300.0, 316.0), (212.0, 382.0), (300.0, 382.0)):
                bd = math.hypot(px - bx, py - by) - 22.0
                ba = 1.0 - smoothstep(-1.0, 1.0, bd)
                if ba > 0.0:
                    col = blend(col, (255.0, 255.0, 255.0, 0.24 * ba))

            idx = (y * size + x) * 4
            out[idx] = int(round(clamp01(col[0] / 255.0) * 255.0))
            out[idx + 1] = int(round(clamp01(col[1] / 255.0) * 255.0))
            out[idx + 2] = int(round(clamp01(col[2] / 255.0) * 255.0))
            out[idx + 3] = int(round(clamp01(col[3]) * 255.0))
    return bytes(out)


def downsample_box(src_rgba: bytes, src_size: int, dst_size: int) -> bytes:
    """Fast area/box filter downsample from square power-of-2 RGBA buffer."""
    factor = src_size // dst_size
    if factor * dst_size != src_size or factor < 1:
        return render_coraos_icon(dst_size)
    if factor == 1:
        return src_rgba
    out = bytearray(dst_size * dst_size * 4)
    denom = float(factor * factor)
    for dy in range(dst_size):
        sy0 = dy * factor
        for dx in range(dst_size):
            sx0 = dx * factor
            sr = sg = sb = sa = 0.0
            for oy in range(factor):
                row_off = (sy0 + oy) * src_size
                for ox in range(factor):
                    i = (row_off + sx0 + ox) * 4
                    a = src_rgba[i + 3] / 255.0
                    sr += src_rgba[i] * a
                    sg += src_rgba[i + 1] * a
                    sb += src_rgba[i + 2] * a
                    sa += a
            sa /= denom
            o = (dy * dst_size + dx) * 4
            if sa > 1e-6:
                out[o] = int(round(min(255.0, (sr / denom) / sa)))
                out[o + 1] = int(round(min(255.0, (sg / denom) / sa)))
                out[o + 2] = int(round(min(255.0, (sb / denom) / sa)))
                out[o + 3] = int(round(min(255.0, sa * 255.0)))
    return bytes(out)


def write_ico(path: Path, png_frames: list[tuple[int, bytes]]) -> None:
    """Write Windows ICO embedding compressed PNG frames."""
    count = len(png_frames)
    header = struct.pack("<HHH", 0, 1, count)
    offset = 6 + 16 * count
    entries = bytearray()
    payload = bytearray()
    for sz, data in png_frames:
        dim = 0 if sz >= 256 else sz
        entries.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset))
        payload.extend(data)
        offset += len(data)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(header + bytes(entries) + bytes(payload))


def build_icns_from_png(master_png: Path, out_icns: Path) -> bool:
    sips = shutil.which("sips")
    iconutil = shutil.which("iconutil")
    if sips and iconutil:
        with tempfile.TemporaryDirectory() as tmp:
            iconset = Path(tmp) / "CoraOS.iconset"
            iconset.mkdir()
            specs = [
                (16, "icon_16x16.png"),
                (32, "icon_16x16@2x.png"),
                (32, "icon_32x32.png"),
                (64, "icon_32x32@2x.png"),
                (128, "icon_128x128.png"),
                (256, "icon_128x128@2x.png"),
                (256, "icon_256x256.png"),
                (512, "icon_256x256@2x.png"),
                (512, "icon_512x512.png"),
                (1024, "icon_512x512@2x.png"),
            ]
            for px, name in specs:
                subprocess.run(
                    [sips, "-z", str(px), str(px), str(master_png), "--out", str(iconset / name)],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            subprocess.run(
                [iconutil, "-c", "icns", str(iconset), "-o", str(out_icns)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return True
    return False


def main() -> None:
    RES_DIR.mkdir(parents=True, exist_ok=True)
    LINUX_ICONS_DIR.mkdir(parents=True, exist_ok=True)

    print("Rendering 1024x1024 master CoraOS icon...")
    rgba_1024 = render_coraos_icon(1024)
    master_png = RES_DIR / "icon.png"
    write_png(master_png, 1024, 1024, rgba_1024)

    sizes = [512, 256, 128, 64, 48, 32, 16]
    png_by_size: dict[int, bytes] = {}
    for sz in sizes:
        rgba = downsample_box(rgba_1024, 1024, sz)
        if sz >= 32:
            p = LINUX_ICONS_DIR / f"{sz}x{sz}.png"
            write_png(p, sz, sz, rgba)
            png_by_size[sz] = p.read_bytes()
        else:
            with tempfile.NamedTemporaryFile(suffix=".png") as tf:
                tp = Path(tf.name)
                write_png(tp, sz, sz, rgba)
                png_by_size[sz] = tp.read_bytes()

    ico_frames = [(sz, png_by_size[sz]) for sz in (256, 128, 64, 48, 32, 16)]
    write_ico(RES_DIR / "icon.ico", ico_frames)

    if not build_icns_from_png(master_png, RES_DIR / "icon.icns"):
        # Fallback pure-Python ICNS container using ic09 (512x512 PNG) + ic10 (1024x1024 PNG)
        ic10 = master_png.read_bytes()
        ic09 = png_by_size[512]
        ic08 = png_by_size[256]
        body = (
            b"ic10" + struct.pack(">I", len(ic10) + 8) + ic10
            + b"ic09" + struct.pack(">I", len(ic09) + 8) + ic09
            + b"ic08" + struct.pack(">I", len(ic08) + 8) + ic08
        )
        (RES_DIR / "icon.icns").write_bytes(b"icns" + struct.pack(">I", len(body) + 8) + body)

    print("Generated icons in", RES_DIR)


if __name__ == "__main__":
    main()
