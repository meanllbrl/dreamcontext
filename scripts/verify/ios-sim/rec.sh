#!/bin/zsh
# rec.sh <out.mp4> <seconds> -- <command...>: record the Simulator while a command runs
# (an idb tap or swipe, an ev.sh call). Device: $SIM_UDID, else the booted "iPhone 17".
# recordVideo writes a frame only when the screen changes, so it starts 1.5 s early.
U="${SIM_UDID:-$(xcrun simctl list devices booted | sed -n 's/^ *iPhone 17 (\([0-9A-F-]*\)) (Booted).*/\1/p' | head -1)}"
OUT="$1"; SECS="$2"; shift 3
xcrun simctl io "$U" recordVideo --codec=h264 --force "$OUT" > /dev/null 2>&1 &
RP=$!
sleep 1.5
"$@"
sleep "$SECS"
kill -INT $RP
wait $RP 2>/dev/null
ls -la "$OUT" | awk '{print $5, $9}'
