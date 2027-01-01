"""Find lis+addi(/ori) refs to target VAs in main.dol and disassemble around them.
Usage: python tools/xref_scan.py <hex_va> [<hex_va> ...] [--ctx N]
"""
import struct
import sys
from capstone import *

DOL = 'extract/sys/main.dol'


def sections(d):
    h = struct.unpack('>57I', d[:0xE4])
    to, do = h[0:7], h[7:18]
    ta, da = h[18:25], h[25:36]
    ts, ds = h[36:43], h[43:54]
    return [(to[i], ta[i], ts[i]) for i in range(7) if ts[i]] + [(do[i], da[i], ds[i]) for i in range(11) if ds[i]]


def file_to_va(secs, off):
    for f, a, s in secs:
        if f <= off < f + s:
            return a + (off - f)
    return None


def main():
    d = open(DOL, 'rb').read()
    secs = sections(d)
    ctx = 40
    args = sys.argv[1:]
    if '--ctx' in args:
        i = args.index('--ctx')
        ctx = int(args[i + 1])
        args = args[:i] + args[i + 2:]
    targets = []
    for a in args:
        if a.startswith('s:'):
            off = d.find(a[2:].encode())
            if off < 0:
                print('not found', a)
                continue
            targets.append(file_to_va(secs, off))
        else:
            targets.append(int(a, 16))
    for f, a, s in secs:
        code = d[f:f + s]
        md = Cs(CS_ARCH_PPC, CS_MODE_32 | CS_MODE_BIG_ENDIAN)
        insns = list(md.disasm(code, a))
        for t in targets:
            print('=== target', hex(t), 'section', hex(a), hex(s))
            for i, ins in enumerate(insns):
                if ins.mnemonic != 'lis':
                    continue
                parts = [p.strip() for p in ins.op_str.split(',')]
                if len(parts) != 2:
                    continue
                try:
                    hi = int(parts[1], 0)
                except ValueError:
                    continue
                reg = parts[0]
                for j in range(i + 1, min(i + 6, len(insns))):
                    ins2 = insns[j]
                    if ins2.mnemonic in ('addi', 'ori', 'addis'):
                        p2 = [p.strip() for p in ins2.op_str.split(',')]
                        if len(p2) != 3 or p2[1] != reg:
                            continue
                        try:
                            lo = int(p2[2], 0)
                        except ValueError:
                            continue
                        if ins2.mnemonic == 'addi' and (lo & 0x8000):
                            lo -= 0x10000
                        val = ((hi << 16) + lo) & 0xffffffff
                        if val == t:
                            print('ref at', hex(ins.address), ins.mnemonic, ins.op_str, '/', ins2.mnemonic, ins2.op_str)
                            idx = max(0, i - ctx)
                            for k in range(idx, min(len(insns), j + ctx)):
                                x = insns[k]
                                mark = '>>' if k in (i, j) else '  '
                                print(mark, hex(x.address), x.mnemonic, x.op_str)
                            print()


if __name__ == '__main__':
    main()
