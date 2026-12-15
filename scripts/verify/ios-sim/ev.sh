#!/bin/zsh
# Run JS (an async function body; `return` a value) in the Simulator page that
# `bar.mjs --serve` keeps open:  ev.sh 'return innerHeight'   or   ev.sh -f file.js
# The page is the real iOS WebKit page (its eval bridge), never desktop Chromium.
PORT="${SIM_EVAL_PORT:-5299}"
if [[ "$1" == "-f" ]]; then CODE="$(cat "$2")"; else CODE="$1"; fi
curl -s -X POST --data-binary "$CODE" "http://127.0.0.1:$PORT/"
echo
