"""Scan Thumb code for PC-relative literal loads and report literal values near a target range."""
import sys, struct
path = sys.argv[1]; base = int(sys.argv[2], 16)
lo = int(sys.argv[3], 16); hi = int(sys.argv[4], 16)
data = open(path, 'rb').read()
vals = {}
for p in range(0, len(data) - 2, 2):
    ins = data[p] | (data[p + 1] << 8)
    if (ins & 0xF800) == 0x4800:
        pc = (base + p + 4) & ~3
        lit = pc + (ins & 0xFF) * 4
        off = lit - base
        if 0 <= off <= len(data) - 4:
            v = struct.unpack_from('<I', data, off)[0]
            if lo <= v <= hi:
                vals.setdefault(v, []).append(base + p)
for v in sorted(vals):
    print(hex(v), [hex(x) for x in vals[v][:6]])
print('total', len(vals))
