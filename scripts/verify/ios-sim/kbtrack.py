import sys
raw, times, h = sys.argv[1], sys.argv[2], int(sys.argv[3])
d = open(raw, 'rb').read()
ts = [float(x.strip().split(',')[0]) for x in open(times) if x.strip()]
n = len(d) // h
prev = None
for i in range(n):
    col = d[i * h:(i + 1) * h]
    # keyboard: first run of >= 30 rows with gray > 150 below 40% of the screen
    kb = -1
    run = 0
    for y in range(int(h * 0.3), h):
        if col[y] > 150:
            run += 1
            if run >= 30:
                kb = y - 29
                break
        else:
            run = 0
    line = (round(kb / 3) if kb >= 0 else -1)
    if line != prev:
        print(f"{ts[i] if i < len(ts) else -1:.3f} kbTop={line}")
    prev = line
