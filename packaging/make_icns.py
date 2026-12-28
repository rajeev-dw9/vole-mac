#!/usr/bin/python3
"""Render an SVG to a macOS .icns file. Needs PyGObject (Rsvg) and pycairo,
which come with a GNOME desktop's system Python.

Usage: make_icns.py <in.svg> <out.icns>

The build does not run this: it copies the committed vole.icns, so a package
made on a Mac (whose Python has neither module) has the icon too. Run it by
hand when vole-mark.svg changes, and commit both files:

    /usr/bin/python3 packaging/make_icns.py packaging/vole-mark.svg packaging/vole.icns

An .icns file is a list of typed chunks; modern macOS reads PNG data from the
ic07..ic14 types, so no legacy bitmap encodings are needed.
"""
import io
import struct
import sys

import cairo
import gi

gi.require_version("Rsvg", "2.0")
from gi.repository import Rsvg  # noqa: E402

# type -> pixel size (ic11..ic14 are the @2x variants of 16, 32, 128, 256)
TYPES = [
    (b"icp4", 16), (b"icp5", 32), (b"icp6", 64), (b"ic07", 128), (b"ic08", 256),
    (b"ic09", 512), (b"ic10", 1024), (b"ic11", 32), (b"ic12", 64), (b"ic13", 256), (b"ic14", 512),
]

# macOS icons do not fill their canvas: the tile is 824 of 1024 units, and a
# full-bleed one looks oversized beside every other app.
MARGIN = 100 / 1024


def render(handle, size: int) -> bytes:
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    ctx = cairo.Context(surface)
    rect = Rsvg.Rectangle()
    edge = size * MARGIN
    rect.x, rect.y, rect.width, rect.height = edge, edge, size - 2 * edge, size - 2 * edge
    handle.render_document(ctx, rect)
    buf = io.BytesIO()
    surface.write_to_png(buf)
    return buf.getvalue()


def main(src: str, dst: str):
    handle = Rsvg.Handle.new_from_file(src)
    cache: dict[int, bytes] = {}
    chunks = b""
    for kind, size in TYPES:
        png = cache.setdefault(size, render(handle, size))
        chunks += kind + struct.pack(">I", len(png) + 8) + png
    with open(dst, "wb") as f:
        f.write(b"icns" + struct.pack(">I", len(chunks) + 8) + chunks)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
