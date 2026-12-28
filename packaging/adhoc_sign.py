#!/usr/bin/env python3
"""Ad-hoc sign Vole.app without Apple's codesign, so a bundle put together on
Linux is sealed like one from a Mac.

Usage: adhoc_sign.py <Vole.app>            sign the programs, then the bundle
       adhoc_sign.py --verify <Vole.app>   recompute every hash; exit 1 on a mismatch

Why: Go's linker signs only the arm64 slice, and only that file. macOS reads a
downloaded app in that state as damaged and offers no way to open it. A sealed
ad-hoc bundle gets the ordinary "not verified" question instead, which the
read-me explains. Ad-hoc means there is no identity in it: it proves the bundle
is unchanged since it was built, not who built it.

What it writes, the same as `codesign --sign -`:
  * Contents/_CodeSignature/CodeResources: the hashes of every file in the
    bundle except the main program, Info.plist and PkgInfo;
  * in each architecture slice of each program, an LC_CODE_SIGNATURE holding a
    CodeDirectory (SHA-256 of every 4 KiB page, plus hashes of Info.plist and
    CodeResources for the main program), an empty requirement set and an empty
    CMS blob.

Programs under Contents/Resources (the engine's helpers) are sealed as plain
files, so they are signed before CodeResources is made. Nothing in the bundle
may change after signing. Only the standard library is needed.
"""
import hashlib
import os
import plistlib
import re
import struct
import sys

sys.dont_write_bytecode = True  # no __pycache__ in the checkout
import fatbin  # noqa: E402

MACHO_MAGICS = (b"\xca\xfe\xba\xbe", b"\xcf\xfa\xed\xfe")
LC_SEGMENT_64 = 0x19
LC_CODE_SIGNATURE = 0x1D
MAGIC_SIGNATURE = 0xFADE0CC0
MAGIC_DIRECTORY = 0xFADE0C02
SLOT_DIRECTORY, SLOT_REQUIREMENTS, SLOT_CMS = 0, 2, 0x10000
FLAG_ADHOC = 0x2
FLAG_LINKER_SIGNED = 0x20000
EXEC_MAIN_BINARY = 0x1
PAGE_BITS = 12
# magic, length, version, flags, hashOffset, identOffset, nSpecialSlots,
# nCodeSlots, codeLimit, hashSize, hashType, platform, pageSize, spare2,
# scatterOffset, teamOffset, spare3, codeLimit64, execSegBase, execSegLimit,
# execSegFlags (version 0x20400, all big-endian)
DIRECTORY = ">9I4B4I4Q"
VERSION = 0x20400
REQUIREMENTS = struct.pack(">III", 0xFADE0C01, 12, 0)
EMPTY_CMS = struct.pack(">II", 0xFADE0B01, 8)

# codesign's default resource rules, kept complete although this bundle has no
# frameworks: `codesign --verify --strict` rejects a seal with unusual ones.
RULES = {
    "^Resources/": True,
    "^Resources/.*\\.lproj/": {"optional": True, "weight": 1000.0},
    "^Resources/.*\\.lproj/locversion.plist$": {"omit": True, "weight": 1100.0},
    "^Resources/Base\\.lproj/": {"weight": 1010.0},
    "^version.plist$": True,
}
RULES2 = {
    ".*\\.dSYM($|/)": {"weight": 11.0},
    "^(.*/)?\\.DS_Store$": {"omit": True, "weight": 2000.0},
    "^(Frameworks|SharedFrameworks|PlugIns|Plug-ins|XPCServices|Helpers|MacOS|"
    "Library/(Automator|Spotlight|LoginItems))/": {"nested": True, "weight": 10.0},
    "^.*": True,
    "^Info\\.plist$": {"omit": True, "weight": 20.0},
    "^PkgInfo$": {"omit": True, "weight": 20.0},
    "^Resources/": {"weight": 20.0},
    "^Resources/.*\\.lproj/": {"optional": True, "weight": 1000.0},
    "^Resources/.*\\.lproj/locversion.plist$": {"omit": True, "weight": 1100.0},
    "^Resources/Base\\.lproj/": {"weight": 1010.0},
    "^[^/]+$": {"nested": True, "weight": 10.0},
    "^embedded\\.provisionprofile$": {"weight": 20.0},
    "^version\\.plist$": {"weight": 20.0},
}


class Invalid(Exception):
    """The signature is missing or does not match the files."""


def sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def read(path: str) -> bytes:
    with open(path, "rb") as f:
        return f.read()


def write(path: str, data: bytes):
    """Replace a file's content; its mode stays."""
    with open(path, "wb") as f:
        f.write(data)


def pages(data: bytes, size: int) -> list:
    return [sha256(data[i : i + size]) for i in range(0, len(data), size)]


def align(n: int, to: int) -> int:
    return (n + to - 1) // to * to


# ---- one Mach-O slice -------------------------------------------------------


def commands(data: bytes):
    """(command, offset, size) of every load command."""
    _cpu, _sub, _type, count = fatbin.thin_header(data)
    offset = 32
    for _ in range(count):
        cmd, size = struct.unpack_from("<II", data, offset)
        yield cmd, offset, size
        offset += size


def layout(data: bytes):
    """What signing needs: segments, the signature command, and the first
    byte after the header that is in use."""
    segments, signature, first_used = {}, None, len(data)
    for cmd, offset, _size in commands(data):
        if cmd == LC_CODE_SIGNATURE:
            signature = offset
        elif cmd == LC_SEGMENT_64:
            name = data[offset + 8 : offset + 24].rstrip(b"\0").decode()
            segments[name] = offset
            (count,) = struct.unpack_from("<I", data, offset + 64)
            for i in range(count):
                (at,) = struct.unpack_from("<I", data, offset + 72 + i * 80 + 48)
                if at:
                    first_used = min(first_used, at)
    if "__TEXT" not in segments or "__LINKEDIT" not in segments:
        raise ValueError("no __TEXT or __LINKEDIT segment")
    return segments, signature, first_used


def directory(code: bytes, identifier: str, special: list, text_size: int) -> bytes:
    """A CodeDirectory. `special` holds the hashes of slots 1, 2, 3, …"""
    ident = identifier.encode() + b"\0"
    code_hashes = pages(code, 1 << PAGE_BITS)
    ident_at = struct.calcsize(DIRECTORY)
    hashes_at = ident_at + len(ident) + 32 * len(special)
    header = struct.pack(
        DIRECTORY, MAGIC_DIRECTORY, hashes_at + 32 * len(code_hashes), VERSION, FLAG_ADHOC,
        hashes_at, ident_at, len(special), len(code_hashes), len(code),
        32, 2, 0, PAGE_BITS, 0, 0, 0, 0, 0, 0, text_size, EXEC_MAIN_BINARY)
    # Special slots are stored backwards, ending where the page hashes start.
    return header + ident + b"".join(reversed(special)) + b"".join(code_hashes)


def sign_slice(data: bytes, identifier: str, special: list) -> bytes:
    """The slice with a new ad-hoc signature in place of any old one."""
    segments, signature, first_used = layout(data)
    out = bytearray(data)
    if signature is None:
        _cpu, _sub, _type, count = fatbin.thin_header(data)
        (size,) = struct.unpack_from("<I", data, 20)
        signature = 32 + size
        if signature + 16 > first_used or any(data[signature : signature + 16]):
            raise ValueError("no room for a signature load command")
        struct.pack_into("<II", out, 16, count + 1, size + 16)
        out += bytes(align(len(out), 16) - len(out))
    else:
        (start, _size) = struct.unpack_from("<II", data, signature + 8)
        del out[start:]
    limit = len(out)

    linkedit = segments["__LINKEDIT"]
    (vm_size, file_offset) = struct.unpack_from("<QQ", data, linkedit + 32)
    (text_size,) = struct.unpack_from("<Q", data, segments["__TEXT"] + 48)

    # The load commands are covered by the page hashes, so the signature's size
    # goes in first; only the number of pages decides it.
    head = 12 + 3 * 8
    length = head + len(directory(bytes(limit), identifier, special, text_size)) + len(REQUIREMENTS) + len(EMPTY_CMS)
    reserved = align(length, 16)
    struct.pack_into("<IIII", out, signature, LC_CODE_SIGNATURE, 16, limit, reserved)
    file_size = limit + reserved - file_offset
    struct.pack_into("<QQQ", out, linkedit + 32, max(vm_size, align(file_size, 1 << 14)), file_offset, file_size)

    blobs = [
        (SLOT_DIRECTORY, directory(bytes(out), identifier, special, text_size)),
        (SLOT_REQUIREMENTS, REQUIREMENTS),
        (SLOT_CMS, EMPTY_CMS),
    ]
    index, body = b"", b""
    for slot, blob in blobs:
        index += struct.pack(">II", slot, head + len(body))
        body += blob
    signed = struct.pack(">III", MAGIC_SIGNATURE, length, len(blobs)) + index + body
    return bytes(out) + signed + bytes(reserved - length)


def sign_program(path: str, identifier: str, info: bytes = b"", resources: bytes = b""):
    """Sign every slice of a program. The bundle's main program passes the
    contents of Info.plist and CodeResources, which its signature then covers."""
    special = [sha256(info) if info else bytes(32), sha256(REQUIREMENTS)]
    if resources:
        special.append(sha256(resources))
    data = read(path)
    signed = [sign_slice(part, identifier, special) for _arch, part in fatbin.slices(data)]
    write(path, signed[0] if data[:4] == MACHO_MAGICS[1] else fatbin.join(signed))


def check_slice(data: bytes) -> dict:
    """Recompute a slice's signature from its bytes alone. Returns what it
    states; raises Invalid when something does not match."""
    segments, signature, _first = layout(data)
    if signature is None:
        raise Invalid("not signed")
    start, size = struct.unpack_from("<II", data, signature + 8)
    vm_size, file_offset, file_size = struct.unpack_from("<QQQ", data, segments["__LINKEDIT"] + 32)
    if start % 16 or start + size != len(data) or file_offset + file_size != len(data) or vm_size < file_size:
        raise Invalid("the signature is not at the end of __LINKEDIT")
    blob = data[start : start + size]
    magic, length, count = struct.unpack_from(">III", blob, 0)
    if magic != MAGIC_SIGNATURE or length > size:
        raise Invalid("bad signature header")
    parts = {}
    for i in range(count):
        slot, at = struct.unpack_from(">II", blob, 12 + i * 8)
        (part_length,) = struct.unpack_from(">I", blob, at + 4)
        if at + part_length > length:
            raise Invalid("a signature part runs past the end")
        parts[slot] = blob[at : at + part_length]
    cd = parts.get(SLOT_DIRECTORY, b"")
    if len(cd) < struct.calcsize(DIRECTORY):
        raise Invalid("no CodeDirectory")
    (magic, _len, version, flags, hashes_at, ident_at, n_special, n_code, limit,
     hash_size, hash_type, _platform, page_bits) = struct.unpack_from(">9I4B", cd, 0)
    if magic != MAGIC_DIRECTORY or version < VERSION or (hash_size, hash_type) != (32, 2):
        raise Invalid("not a SHA-256 CodeDirectory")
    if limit != start:
        raise Invalid("the signature does not cover the whole program")
    want = pages(data[:limit], 1 << page_bits)
    have = [cd[hashes_at + 32 * i : hashes_at + 32 * (i + 1)] for i in range(n_code)]
    if have != want:
        raise Invalid("the program's code does not match its signature")
    special = {i: cd[hashes_at - 32 * i : hashes_at - 32 * (i - 1)] for i in range(1, n_special + 1)}
    if SLOT_REQUIREMENTS in special and special[SLOT_REQUIREMENTS] != sha256(parts.get(SLOT_REQUIREMENTS, b"")):
        raise Invalid("the requirement set does not match its signature")
    return {
        "identifier": cd[ident_at : cd.index(b"\0", ident_at)].decode(),
        "adhoc": bool(flags & FLAG_ADHOC),
        "linker_signed": bool(flags & FLAG_LINKER_SIGNED),
        "special": special,
    }


# ---- the bundle -------------------------------------------------------------


def rule_for(path: str, rules: dict) -> dict:
    """The heaviest matching rule, as codesign picks it."""
    best, weight = {"omit": True}, 0.0
    for pattern, rule in rules.items():
        rule = {} if rule is True else rule
        if re.search(pattern, path) and rule.get("weight", 1.0) > weight:
            best, weight = rule, rule.get("weight", 1.0)
    return best


def bundle(app: str):
    """(Contents folder, main program's path inside it, bundle identifier, Info.plist bytes)"""
    contents = os.path.join(app, "Contents")
    info = read(os.path.join(contents, "Info.plist"))
    plist = plistlib.loads(info)
    return contents, "MacOS/" + plist["CFBundleExecutable"], plist["CFBundleIdentifier"], info


def content_files(contents: str, main: str) -> list:
    """Every file CodeResources has to consider, relative to Contents."""
    found = []
    for folder, dirs, names in os.walk(contents):
        for name in dirs + names:
            path = os.path.join(folder, name)
            rel = os.path.relpath(path, contents)
            if os.path.islink(path):
                raise ValueError(f"{rel}: symbolic links are not supported in the bundle")
            if not rel.isascii():
                raise ValueError(f"{rel}: only plain ASCII file names are supported in the bundle")
            if os.path.isfile(path) and rel != main and not rel.startswith("_CodeSignature/"):
                found.append(rel)
    return sorted(found)


def is_program(path: str) -> bool:
    with open(path, "rb") as f:
        return f.read(4) in MACHO_MAGICS


def seal(contents: str, main: str) -> bytes:
    """The CodeResources property list."""
    files, files2 = {}, {}
    for rel in content_files(contents, main):
        data = read(os.path.join(contents, rel))
        old, new = rule_for(rel, RULES), rule_for(rel, RULES2)
        if new.get("nested"):
            raise ValueError(f"{rel}: only the main program may be here; put other files in Resources")
        if not old.get("omit"):
            digest = hashlib.sha1(data).digest()
            files[rel] = {"hash": digest, "optional": True} if old.get("optional") else digest
        if not new.get("omit"):
            files2[rel] = {"hash2": sha256(data)}
            if new.get("optional"):
                files2[rel]["optional"] = True
    return plistlib.dumps({"files": files, "files2": files2, "rules": RULES, "rules2": RULES2})


def helpers(contents: str, main: str) -> list:
    return [rel for rel in content_files(contents, main) if is_program(os.path.join(contents, rel))]


def sign(app: str):
    contents, main, identifier, info = bundle(app)
    for rel in helpers(contents, main):
        sign_program(os.path.join(contents, rel), f"{identifier}.{os.path.basename(rel)}")
    resources = seal(contents, main)
    os.makedirs(os.path.join(contents, "_CodeSignature"), exist_ok=True)
    write(os.path.join(contents, "_CodeSignature", "CodeResources"), resources)
    sign_program(os.path.join(contents, main), identifier, info, resources)


def verify(app: str):
    contents, main, identifier, info = bundle(app)
    try:
        resources = read(os.path.join(contents, "_CodeSignature", "CodeResources"))
    except FileNotFoundError:
        raise Invalid("the bundle has no seal (Contents/_CodeSignature/CodeResources)") from None
    if plistlib.loads(resources) != plistlib.loads(seal(contents, main)):
        raise Invalid("a file in the bundle was added, removed or changed after it was sealed")
    programs = {main: identifier}
    for rel in helpers(contents, main):
        programs[rel] = f"{identifier}.{os.path.basename(rel)}"
    for rel, name in programs.items():
        for arch, part in fatbin.slices(read(os.path.join(contents, rel))):
            try:
                stated = check_slice(part)
            except Invalid as problem:
                raise Invalid(f"{rel} ({arch}): {problem}") from None
            if not stated["adhoc"] or stated["linker_signed"] or stated["identifier"] != name:
                raise Invalid(f"{rel} ({arch}): signed by the linker or under another name")
            if rel == main and (stated["special"].get(1), stated["special"].get(3)) != (sha256(info), sha256(resources)):
                raise Invalid(f"{rel} ({arch}): does not cover Info.plist and CodeResources")


def main(argv: list) -> int:
    args = argv[1:]
    checking = args[:1] == ["--verify"]
    if checking:
        args = args[1:]
    if len(args) != 1 or args[0].startswith("-"):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        if not checking:
            sign(args[0])
        verify(args[0])
    except (Invalid, ValueError, OSError) as problem:
        print(f"adhoc_sign: {problem}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
