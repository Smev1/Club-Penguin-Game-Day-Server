"""Annotated Thumb disassembly: node tools/dis_anno.py start_va end_va"""
import sys, struct, re
from capstone import CS_ARCH_ARM, CS_MODE_THUMB, Cs
path = 'extract-cpef/decomp/overlay_0000.bin'
base = 0x020767a0
data = open(path, 'rb').read()
md = Cs(CS_ARCH_ARM, CS_MODE_THUMB)
a = int(sys.argv[1], 16); b = int(sys.argv[2], 16)
for ins in md.disasm(data[a - base:b - base], a):
    extra = ''
    if 'pc' in ins.op_str and ins.mnemonic.startswith('ldr'):
        m = re.search(r'#(-?(?:0x)?[0-9a-fA-F]+)\]', ins.op_str)
        if m:
            slot = ((ins.address + 4) & ~3) + int(m.group(1), 0)
            o = slot - base
            if 0 <= o <= len(data) - 4:
                v = struct.unpack_from('<I', data, o)[0]
                extra = ' ; %08x' % v
                oo = v - base
                if 0 <= oo < len(data) - 4:
                    raw = data[oo:oo + 48].split(b'\x00')[0]
                    if raw and len(raw) >= 2 and all(32 <= c < 127 for c in raw):
                        extra += ' "' + raw.decode('latin1') + '"'
    print('%08x %-7s %-30s%s' % (ins.address, ins.mnemonic, ins.op_str, extra))
