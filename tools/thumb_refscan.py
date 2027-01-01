"""Scan a decompressed Thumb/Thumb-2 overlay for references to target addresses.
Looks for literal words equal to target, and movw/movt pairs building the address."""
import sys, struct
from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB

path = sys.argv[1]; base = int(sys.argv[2], 16)
targets = set(int(x, 16) for x in sys.argv[3:])
data = open(path, 'rb').read()

def find_word(v):
    pat = struct.pack('<I', v)
    out = []; i = 0
    while True:
        i = data.find(pat, i)
        if i < 0: break
        out.append(i); i += 1
    return out

# 1. exact literal words
for t in targets:
    print('exact literal', hex(t), [hex(x) for x in find_word(t)])

# 2. thumb-2 ldr.w literal: F8DF imm12 / F85F imm12 (positive), F8DF with U=0? positive uses U=1 bit in first halfword
# encoding T3: 1111 1000 0101 1111 | 1101 1111 1111 1111 ... actually capstone disassembles; linear scan at even offsets for 32-bit insns
md = Cs(CS_ARCH_ARM, CS_MODE_THUMB); md.detail = True
hits = []
for p in range(0, len(data) - 4, 2):
    # quick prefilter for ldr.w literal / movw / movt
    hw = data[p] | (data[p+1] << 8)
    if hw not in (0xF8DF,) and (hw & 0xFBF0) != 0xF240 and (hw & 0xFBF0) != 0xF2C0:
        continue
    for ins in md.disasm(data[p:p+4], base + p):
        if ins.mnemonic == 'ldr.w' and '[pc' in ins.op_str:
            # compute target
            import re
            m = re.search(r'\[pc, #(-?\d+)\]', ins.op_str)
            if m:
                pc = (base + p + 4)
                addr = pc + int(m.group(1))
                off = addr - base
                if 0 <= off <= len(data) - 4:
                    v = struct.unpack_from('<I', data, off)[0]
                    if v in targets:
                        hits.append((base + p, v))
        break
print('ldr.w hits:', [(hex(a), hex(v)) for a, v in hits])

# 3. movw/movt pairs: collect movw imm into reg then movt same reg within next 6 insns
md2 = Cs(CS_ARCH_ARM, CS_MODE_THUMB)
found = []
window = []
for p in range(0, len(data) - 4, 2):
    insns = list(md2.disasm(data[p:p+4], base + p))
    if not insns: continue
    ins = insns[0]
    if ins.mnemonic == 'movw':
        reg = ins.op_str.split(',')[0].strip()
        try: imm = int(ins.op_str.split('#')[1].split(',')[0], 0)
        except: continue
        # look ahead up to 10 bytes for movt same reg
        for q in range(p+4, min(len(data)-4, p+20), 2):
            i2 = list(md2.disasm(data[q:q+4], base + q))
            if i2 and i2[0].mnemonic == 'movt' and i2[0].op_str.startswith(reg + ','):
                try: immhi = int(i2[0].op_str.split('#')[1], 0)
                except: continue
                val = (immhi << 16) | (imm & 0xFFFF)
                if val in targets:
                    found.append((base + p, val))
                break
print('movw/movt hits:', [(hex(a), hex(v)) for a, v in found])
