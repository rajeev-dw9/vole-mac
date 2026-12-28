#!/usr/bin/env python3
"""Join thin Mach-O executables into one universal ("fat") binary, like
`lipo -create`, so the bundle can be assembled on a machine without Xcode.

Usage: fatbin.py <out> <thin> <thin> [...]
       fatbin.py --info <file>      print the architectures and minimum macOS

Each slice is copied byte for byte, so a slice's own (ad-hoc) code signature
stays valid: signatures cover one architecture's bytes, not the container.
"""
import struct
import sys

FAT_MAGIC = 0xCAFEBABE
MH_MAGIC_64 = 0xFEEDFACF
CPU = {0x01000007: "x86_64", 0x0100000C: "arm64"}
ALIGN = 14  # 16 KiB, the page size on Apple silicon; lipo uses it for both
LC_BUILD_VERSION = 0x32
LC_VERSION_MIN_MACOSX = 0x24


def thin_header(data: bytes):
    magic, cputype, cpusubtype, filetype, ncmds, sizeofcmds, _flags, _res = struct.unpack_from("<IiiIIIII", data, 0)
    if magic != MH_MAGIC_64:
        raise ValueError("not a 64-bit little-endian Mach-O file")
    return cputype & 0xFFFFFFFF, cpusubtype & 0xFFFFFFFF, filetype, ncmds


def min_macos(data: bytes) -> str:
    _c, _s, _f, ncmds = thin_header(data)
    off = 32
    for _ in range(ncmds):
        cmd, size = struct.unpack_from("<II", data, off)
        if cmd == LC_BUILD_VERSION:
            platform, minos = struct.unpack_from("<II", data, off + 8)
            if platform == 1:
                return f"{minos >> 16}.{(minos >> 8) & 0xFF}"
        elif cmd == LC_VERSION_MIN_MACOSX:
            (minos,) = struct.unpack_from("<I", data, off + 8)
            return f"{minos >> 16}.{(minos >> 8) & 0xFF}"
        off += size
    return ""


def slices(data: bytes):
    """[(arch name, bytes)] for a thin or fat file."""
    if struct.unpack_from(">I", data, 0)[0] == FAT_MAGIC:
        (n,) = struct.unpack_from(">I", data, 4)
        out = []
        for i in range(n):
            cputype, _sub, offset, size, _align = struct.unpack_from(">IIIII", data, 8 + i * 20)
            out.append((CPU.get(cputype, hex(cputype)), data[offset : offset + size]))
        return out
    cputype, _sub, _ft, _n = thin_header(data)
    return [(CPU.get(cputype, hex(cputype)), data)]


def join(thin: list) -> bytes:
    """One fat file from the bytes of several thin executables."""
    parts = []
    seen = set()
    for data in thin:
        cputype, cpusubtype, filetype, _n = thin_header(data)
        arch = CPU.get(cputype, hex(cputype))
        if filetype != 2:
            raise ValueError(f"{arch}: not an executable")
        if cputype in seen:
            raise ValueError(f"{arch}: architecture given twice")
        seen.add(cputype)
        parts.append((cputype, cpusubtype, data))
    header = struct.pack(">II", FAT_MAGIC, len(parts))
    offset = 8 + 20 * len(parts)
    table, body = b"", b""
    for cputype, cpusubtype, data in parts:
        aligned = (offset + (1 << ALIGN) - 1) & ~((1 << ALIGN) - 1)
        body += b"\0" * (aligned - offset) + data
        table += struct.pack(">IIIII", cputype, cpusubtype, aligned, len(data), ALIGN)
        offset = aligned + len(data)
    return header + table + body


def create(out: str, inputs: list[str]):
    thin = []
    for path in inputs:
        with open(path, "rb") as f:
            thin.append(f.read())
    with open(out, "wb") as f:
        f.write(join(thin))


def main(argv: list[str]) -> int:
    if len(argv) == 3 and argv[1] == "--info":
        for arch, data in slices(open(argv[2], "rb").read()):
            print(f"{arch} macOS>={min_macos(data) or '?'} {len(data)} bytes")
        return 0
    if len(argv) < 4:
        print(__doc__, file=sys.stderr)
        return 2
    create(argv[1], argv[2:])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
