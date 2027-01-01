"""Disassemble main.dol around file offsets or VAs.
Usage: python tools/dol_dis.py <hexva_or_fo:...> [count]
"""
import sys
from capstone import *

sys.path.insert(0, 'tools')
import dol

d, secs = dol.load()


def dis_at(va, n=120, before=0):
    start = va - before * 4
    off = dol.va_to_off(secs, start)
    if off is None:
        print('no section for', hex(va))
        return
    md = Cs(CS_ARCH_PPC, CS_MODE_32 | CS_MODE_BIG_ENDIAN)
    code = d[off:off + (n + before) * 4]
    for ins in md.disasm(code, start):
        print('%08x  %-8s %s' % (ins.address, ins.mnemonic, ins.op_str))


if __name__ == '__main__':
    arg = sys.argv[1]
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 120
    before = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    if arg.startswith('fo:'):
        off = int(arg[3:], 16)
        va = dol.off_to_va(secs, off)
        print('file offset', hex(off), '-> va', hex(va))
    else:
        va = int(arg, 16)
    dis_at(va, n, before)
