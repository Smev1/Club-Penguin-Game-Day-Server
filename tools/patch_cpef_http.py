"""Patch a copy of the US Rev 2 Club Penguin: Elite Penguin Force ROM so the
Club Penguin console URL is plain HTTP instead of HTTPS.

Why: the game validates console.clubpenguin.com against public root CAs pinned
inside the game (Go Daddy Secure Certification Authority / GTE CyberTrust
Global Root), so a local server cannot present an acceptable certificate.
With an http:// URL the game uses its plain HTTP client to the same host, and
our DNS server points console.clubpenguin.com at the cpef-server HTTP listener.
(The CP-Chilled BPS patch does the same thing for all its URLs.)

Only overlay 0 is changed:  https://console.clubpenguin.com/submit_uk.php
                       ->  http://console.clubpenguin.com/submit_uk.php  (NUL padded)

Run: python tools/patch_cpef_http.py "<clean ROM>.nds" ["<out ROM>.nds"]
"""
import sys
from pathlib import Path

import ndspy.code
import ndspy.rom

OLD = b'https://console.clubpenguin.com/submit_uk.php\x00'
NEW = b'http://console.clubpenguin.com/submit_uk.php\x00'
OVERLAY0_SIZE = 0x13b1a0


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    src = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else src.with_name(src.stem + ' (server).nds')
    rom = ndspy.rom.NintendoDSRom.fromFile(str(src))
    if bytes(rom.idCode) != b'CLPE':
        raise SystemExit(f'not a CLPE ROM (id {bytes(rom.idCode)!r})')
    overlays = rom.loadArm9Overlays()
    ov0 = overlays[0]
    if len(ov0.data) != OVERLAY0_SIZE:
        raise SystemExit(f'unexpected overlay 0 size {len(ov0.data):#x}')
    buf = bytearray(ov0.data)
    if buf.count(OLD) != 1:
        raise SystemExit(f'expected one console URL in overlay 0, found {buf.count(OLD)}')
    i = buf.index(OLD)
    buf[i:i + len(OLD)] = NEW + b'\x00' * (len(OLD) - len(NEW))
    ov0.data = bytes(buf)
    rom.files[ov0.fileID] = ov0.save(compress=True)
    rom.arm9OverlayTable = ndspy.code.saveOverlayTable(overlays)
    rom.saveToFile(str(out))
    print('wrote', out)

    chk = ndspy.rom.NintendoDSRom.fromFile(str(out))
    ov = chk.loadArm9Overlays()[0]
    ok = len(ov.data) == OVERLAY0_SIZE and (NEW in ov.data) and (b'https://console.clubpenguin.com' not in ov.data)
    print('verify:', 'OK' if ok else 'FAILED', '| overlay 0 size', hex(len(ov.data)))
    if not ok:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
