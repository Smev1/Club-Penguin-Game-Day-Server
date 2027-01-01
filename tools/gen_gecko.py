"""Build a Dolphin Gecko code that changes the game's NAS URLs from https to http.

The URLs live at fixed addresses in main.dol. Each is rewritten in place to
start with "http://" so the game sends plain HTTP to our capture server.
"""
import re
import struct

DOL = 'extract/sys/main.dol'
PATTERN = rb'https://naswii[^\x00]*'


def sections(d):
    h = struct.unpack('>57I', d[:0xE4])
    to, do = h[0:7], h[7:18]
    ta, da = h[18:25], h[25:36]
    ts, ds = h[36:43], h[43:54]
    return [(to[i], ta[i], ts[i]) for i in range(7)] + [(do[i], da[i], ds[i]) for i in range(11)]


def main():
    d = open(DOL, 'rb').read()
    secs = sections(d)

    def va(fo):
        for f, a, s in secs:
            if s and f <= fo < f + s:
                return a + (fo - f)
        raise ValueError(hex(fo))

    lines = ['$CPGD capture: NAS over HTTP']
    for m in re.finditer(PATTERN, d):
        old = m.group()
        new = old.replace(b'https://', b'http://', 1)
        new = new.ljust(len(old), b'\x00')
        addr = va(m.start())
        for i in range(0, len(new), 4):
            word = new[i:i + 4].ljust(4, b'\x00')
            val = struct.unpack('>I', word)[0]
            lines.append('04%06X %08X' % (addr + i - 0x80000000, val))
        print('patched', hex(addr), old.decode(), '->', new.rstrip(b'\x00').decode())
    lines.append('E0000000 80008000')
    out = '\n'.join(lines) + '\n'
    open('cpgd-server/gecko_capture.txt', 'w').write(out)
    print(out)


if __name__ == '__main__':
    main()
