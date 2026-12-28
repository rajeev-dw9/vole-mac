#!/usr/bin/env python3
"""Tests of adhoc_sign.py. Needs Go, to make real macOS programs to sign.

Usage: python3 packaging/adhoc_sign_test.py

The hashes are recomputed here with separate code that reads the files at the
offsets Apple's cs_blobs.h gives, so a mistake shared by signing and --verify
still shows.
"""
import base64
import hashlib
import os
import plistlib
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
import adhoc_sign  # noqa: E402
import fatbin  # noqa: E402

# SHA-256 of an empty requirement set, the value codesign prints for one.
EMPTY_REQUIREMENTS = "987920904eab650e75788c054aa0b0524e6a80bfc71aa32df8d237a61743f986"
IDENTIFIER = "io.example.Demo"


def u32(data, at):
    return struct.unpack_from(">I", data, at)[0]


def sha(data):
    return hashlib.sha256(data).digest()


def fat_slices(data):
    """Slices of a universal file, by hand."""
    assert u32(data, 0) == 0xCAFEBABE
    out = []
    for i in range(u32(data, 4)):
        entry = 8 + 20 * i
        offset, size, align = u32(data, entry + 8), u32(data, entry + 12), u32(data, entry + 16)
        assert offset % (1 << align) == 0
        out.append(data[offset : offset + size])
    return out


def signature_of(part):
    """(offset, size) from LC_CODE_SIGNATURE, or None."""
    at = 32
    for _ in range(struct.unpack_from("<I", part, 16)[0]):
        cmd, size = struct.unpack_from("<II", part, at)
        if cmd == 0x1D:
            return struct.unpack_from("<II", part, at + 8)
        at += size
    return None


class AdhocSign(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="vole-sign-test.")
        cls.addClassCleanup(shutil.rmtree, cls.tmp)
        with open(os.path.join(cls.tmp, "main.go"), "w") as f:
            f.write('package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("demo") }\n')
        cls.thin = {}
        for arch in ("amd64", "arm64"):
            path = os.path.join(cls.tmp, arch)
            env = dict(os.environ, CGO_ENABLED="0", GOOS="darwin", GOARCH=arch, GO111MODULE="off")
            subprocess.run(["go", "build", "-trimpath", "-ldflags", "-s -w", "-o", path, "main.go"],
                           cwd=cls.tmp, env=env, check=True)
            cls.thin[arch] = path

    def setUp(self):
        self.app = os.path.join(tempfile.mkdtemp(dir=self.tmp), "Demo.app")
        self.contents = os.path.join(self.app, "Contents")
        os.makedirs(self.path("MacOS"))
        os.makedirs(self.path("Resources/engine/bin"))
        info = {"CFBundleExecutable": "Demo", "CFBundleIdentifier": IDENTIFIER}
        self.put("Info.plist", plistlib.dumps(info))
        self.put("PkgInfo", b"APPL????")
        self.put("Resources/engine/run", b"#!/bin/bash\n")
        os.chmod(self.path("Resources/engine/run"), 0o755)
        for rel in ("MacOS/Demo", "Resources/engine/bin/tool"):
            fatbin.create(self.path(rel), [self.thin["amd64"], self.thin["arm64"]])
            os.chmod(self.path(rel), 0o755)

    def path(self, rel):
        return os.path.join(self.contents, rel)

    def put(self, rel, data):
        with open(self.path(rel), "wb") as f:
            f.write(data)

    def get(self, rel):
        with open(self.path(rel), "rb") as f:
            return f.read()

    def assertBroken(self, words):
        with self.assertRaisesRegex(adhoc_sign.Invalid, words):
            adhoc_sign.verify(self.app)

    def test_every_hash_in_each_slice(self):
        adhoc_sign.sign(self.app)
        info, resources = self.get("Info.plist"), self.get("_CodeSignature/CodeResources")
        for rel, name, extra in (
            ("MacOS/Demo", IDENTIFIER, [sha(resources), bytes.fromhex(EMPTY_REQUIREMENTS), sha(info)]),
            ("Resources/engine/bin/tool", IDENTIFIER + ".tool", [bytes.fromhex(EMPTY_REQUIREMENTS), bytes(32)]),
        ):
            parts = fat_slices(self.get(rel))
            self.assertEqual(len(parts), 2)
            for part in parts:
                start, size = signature_of(part)
                self.assertEqual(start % 16, 0)
                self.assertEqual(start + size, len(part))
                blob = part[start:]
                self.assertEqual(u32(blob, 0), 0xFADE0CC0)
                slots = {u32(blob, 12 + 8 * i): u32(blob, 16 + 8 * i) for i in range(u32(blob, 8))}
                self.assertEqual(sorted(slots), [0, 2, 0x10000])
                requirements = blob[slots[2] : slots[2] + 12]
                self.assertEqual(hashlib.sha256(requirements).hexdigest(), EMPTY_REQUIREMENTS)
                self.assertEqual(blob[slots[0x10000] :][:8], bytes.fromhex("fade0b0100000008"))

                cd = blob[slots[0] : slots[0] + u32(blob, slots[0] + 4)]
                self.assertEqual(u32(cd, 0), 0xFADE0C02)
                self.assertEqual(u32(cd, 8), 0x20400)
                self.assertEqual(u32(cd, 12), 0x2, "ad-hoc, and not marked as linker-signed")
                hashes, ident = u32(cd, 16), u32(cd, 20)
                self.assertEqual(cd[ident : cd.index(b"\0", ident)].decode(), name)
                self.assertEqual(u32(cd, 24), len(extra))
                self.assertEqual(u32(cd, 32), start, "everything before the signature is covered")
                self.assertEqual(tuple(cd[36:40]), (32, 2, 0, 12))
                self.assertEqual(cd[hashes - 32 * len(extra) : hashes], b"".join(extra))
                want = b"".join(sha(part[i : min(i + 4096, start)]) for i in range(0, start, 4096))
                self.assertEqual(cd[hashes:], want)
                self.assertEqual(u32(cd, 28), len(want) // 32)

    def test_slices_stay_loadable(self):
        """The segments of a signed slice are the old ones, but for __LINKEDIT."""
        def segments(part):
            at, out = 32, {}
            for _ in range(struct.unpack_from("<I", part, 16)[0]):
                cmd, size = struct.unpack_from("<II", part, at)
                if cmd == 0x19:
                    out[part[at + 8 : at + 24].rstrip(b"\0")] = struct.unpack_from("<QQQQ", part, at + 24)
                at += size
            assert at == 32 + struct.unpack_from("<I", part, 20)[0]
            return out

        before = [segments(p) for p in fat_slices(self.get("MacOS/Demo"))]
        adhoc_sign.sign(self.app)
        for old, part in zip(before, fat_slices(self.get("MacOS/Demo"))):
            new = segments(part)
            address, memory, offset, size = new.pop(b"__LINKEDIT")
            self.assertEqual((address, offset), (old[b"__LINKEDIT"][0], old[b"__LINKEDIT"][2]))
            self.assertEqual(offset + size, len(part))
            self.assertGreaterEqual(memory, size)
            self.assertEqual(memory % 4096, 0)
            del old[b"__LINKEDIT"]
            self.assertEqual(new, old)

    def test_code_resources_lists_every_file(self):
        adhoc_sign.sign(self.app)
        seal = plistlib.loads(self.get("_CodeSignature/CodeResources"))
        want = ["Resources/engine/bin/tool", "Resources/engine/run"]
        self.assertEqual(sorted(seal["files"]), want)
        self.assertEqual(sorted(seal["files2"]), want)
        for rel in want:
            self.assertEqual(seal["files"][rel], hashlib.sha1(self.get(rel)).digest())
            self.assertEqual(seal["files2"][rel], {"hash2": sha(self.get(rel))})
        self.assertEqual((len(seal["rules"]), len(seal["rules2"])), (5, 13))
        self.assertIn(base64.b64encode(sha(self.get(want[1]))), self.get("_CodeSignature/CodeResources"))
        self.assertEqual(os.stat(self.path("Resources/engine/run")).st_mode & 0o777, 0o755)
        self.assertEqual(os.stat(self.path("MacOS/Demo")).st_mode & 0o777, 0o755)

    def test_the_checker_accepts_what_go_signs(self):
        """Go's linker signs arm64 on its own: a signature made by other code."""
        with open(self.thin["arm64"], "rb") as f:
            stated = adhoc_sign.check_slice(f.read())
        self.assertTrue(stated["linker_signed"])
        with open(self.thin["amd64"], "rb") as f, self.assertRaisesRegex(adhoc_sign.Invalid, "not signed"):
            adhoc_sign.check_slice(f.read())

    def test_signing_again_changes_nothing(self):
        adhoc_sign.sign(self.app)
        first = {rel: self.get(rel) for rel in ("MacOS/Demo", "Resources/engine/bin/tool", "_CodeSignature/CodeResources")}
        adhoc_sign.sign(self.app)
        self.assertEqual(first, {rel: self.get(rel) for rel in first})

    def test_verify_notices_changes(self):
        self.assertBroken("no seal")
        adhoc_sign.sign(self.app)
        adhoc_sign.verify(self.app)

        original = self.get("Resources/engine/run")
        self.put("Resources/engine/run", original + b"#")
        self.assertBroken("added, removed or changed")
        self.put("Resources/engine/run", original)

        self.put("Resources/new", b"")
        self.assertBroken("added, removed or changed")
        os.unlink(self.path("Resources/new"))

        original = self.get("Info.plist")
        self.put("Info.plist", original + b"\n")
        self.assertBroken("does not cover Info.plist")
        self.put("Info.plist", original)

        program = bytearray(self.get("MacOS/Demo"))
        program[u32(program, 16) + 0x3000] ^= 1  # one bit of the first slice's code
        self.put("MacOS/Demo", program)
        self.assertBroken("code does not match")

    def test_refuses_what_it_cannot_seal(self):
        os.symlink("run", self.path("Resources/engine/link"))
        with self.assertRaisesRegex(ValueError, "symbolic links"):
            adhoc_sign.sign(self.app)
        os.unlink(self.path("Resources/engine/link"))
        self.put("MacOS/other", b"x")
        with self.assertRaisesRegex(ValueError, "only the main program"):
            adhoc_sign.sign(self.app)


if __name__ == "__main__":
    unittest.main()
