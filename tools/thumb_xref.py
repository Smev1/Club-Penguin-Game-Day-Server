"""Find Thumb LDR-literal references to a value and disassemble around them."""
import sys, struct
from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB

path = sys.argv[1]
base = int(sys.argv[2], 16)
targets = [int(x, 16) for x in sys.argv[3:]]
data = open(path, 'rb').read()
md = Cs(CS_ARCH_ARM, CS_MODE_THUMB)

for t in targets:
    pat = struct.pack('<I', t)
    loffs = []
    i = 0
    while True:
        i = data.find(pat, i)
        if i < 0: break
        loffs.append(i); i += 1
    print(f'== target {t:#x}: literal occurrences at', [hex(x) for x in loffs])
    for L in loffs:
        litslot = L & ~3
        # find 16-bit LDR Rd,[PC,#imm] instructions whose target == litslot
        hits = []
        for p in range(max(0, litslot - 1024 - 4), litslot + 1, 2):
            ins = data[p] | (data[p + 1] << 8)
            if (ins & 0xF800) == 0x4800:
                pc = (base + p + 4) & ~3
                if pc + ((ins & 0xFF) * 4) == base + litslot:
                    hits.append(p)
        for p in hits:
            print(f'  ref at {base+p:#x} (off {p:#x})')
            start = p - 64
            for idx in range(start, p + 32, 2):
                if idx < 0 or idx + 1 >= len(data): continue
                for instr in md.disasm(data[idx:idx+2], base + idx):
                    mark = ' <<<' if idx == p else ''
                    print(f'    {instr.address:#010x} {instr.bytes.hex():8s} {instr.mnemonic} {instr.op_str}{mark}')
                    break
