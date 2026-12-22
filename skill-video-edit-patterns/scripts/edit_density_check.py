#!/usr/bin/env python3
"""Edit-density quality floor for short-form video.

Usage: python3 edit_density_check.py <timeline.json>

timeline.json:
{
  "end": 51.8,                                  # video length in seconds (end card excluded if you like)
  "events": [[0.0, "hook"], [1.2, "big_word"], [3.4, "broll"], ...],   # [time_s, technique]
  "sfx":    [[1.25, "impact"], [3.4, "whoosh"], ...],                   # [time_s, name]
  "broll_count": 6
}
Exit 1 if any threshold fails: don't render, add events, measure again.
"""
import json, sys

if len(sys.argv) != 2:
    sys.exit(__doc__)
t = json.load(open(sys.argv[1], encoding="utf-8"))
end = float(t["end"])
events = [e for e in t.get("events", []) if e[0] < end]
sfx = [s for s in t.get("sfx", []) if s[0] < end]

times = sorted({round(e[0], 1) for e in events} | {0.0, end})
gap = max(b - a for a, b in zip(times, times[1:]))
techniques = {e[1] for e in events} - {"cut", "card_out", "motion"}
first_hit = min((e[0] for e in events), default=end)
first_card = min((e[0] for e in events if e[1] in ("card", "cut", "broll", "split")), default=end)

checks = [
    ("visual events / 10 s (>= 5)", len(events) / end * 10, 5, ">="),
    ("longest event-free stretch, s (<= 3.5)", gap, 3.5, "<="),
    ("sound effects / 10 s (>= 4)", len(sfx) / end * 10, 4, ">="),
    ("distinct techniques (>= 8)", len(techniques), 8, ">="),
    ("B-roll count (>= 5)", t.get("broll_count", 0), 5, ">="),
    ("first event, s (<= 1.5)", first_hit, 1.5, "<="),
    ("first card/cut, s (<= 5)", first_card, 5, "<="),
]
bad = 0
for name, value, limit, op in checks:
    ok = value >= limit if op == ">=" else value <= limit
    bad += not ok
    print(("✓" if ok else "✗"), name, "=", round(value, 2))
print("techniques:", ", ".join(sorted(techniques)) or "-")
sys.exit(1 if bad else 0)
