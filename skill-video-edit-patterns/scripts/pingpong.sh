#!/usr/bin/env bash
# Turn an N-second clip into a seamless 2N-second loop (forward, then reversed), silent, 1080x1920 @ 30.
# Usage: pingpong.sh <in.mp4> <out.mp4>
set -euo pipefail
[ $# -eq 2 ] || { echo "usage: pingpong.sh <in.mp4> <out.mp4>"; exit 1; }
ffmpeg -nostdin -y -i "${1}" -filter_complex \
  "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1:a=0,format=yuv420p[v]" \
  -map "[v]" -an -c:v libx264 -preset medium -crf 18 -color_primaries bt709 -color_trc bt709 -colorspace bt709 \
  -movflags +faststart "${2}"
