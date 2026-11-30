# Sleep-wake measurement (W0)

Answers one question before any sleep-wake code is written: with the lid closed,
does a scheduled `pmset relative wake` bring the Mac up long enough for node to
run and reach the network, and what does it cost on battery?

## Run

1. Quit hands-free first (it keeps the Mac awake and would spoil the result).
2. On the charger: `sudo node scripts/spikes/sleep-wake/sleep-wake.mjs`
   (`pmset relative wake` needs root). Close the lid for 30 minutes, then open it.
3. Unplug and close the lid for another 30 minutes, then open it.
4. Ctrl+C, then `node scripts/spikes/sleep-wake/sleep-wake.mjs --report`.

`--every <seconds>` (60 to 3600, default 600) sets the wake interval;
`--log <path>` the log (default `/tmp/dreamcontext-sleep-wake.jsonl`).

## What the report decides (plan D8)

- Works on battery at 1 % per hour or less: sleep-wake on by default.
- Works only on the charger: on only while charging.
- Does not work: off, and the panel says the phone opens hands-free only while
  the Mac is awake.

"Works" means at least one wake with the lid closed that reached the network.
