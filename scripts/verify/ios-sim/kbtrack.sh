#!/bin/zsh
# kbtrack.sh <video> [x]: per frame (with its time), the first row (in points) from the top where
# the light keyboard starts, and the composer card's bottom edge, read off one pixel column.
V="$1"; X="${2:-900}"
W="${TMPDIR:-/tmp}/ios-sim-kbtrack"; rm -rf "$W"; mkdir -p "$W"
H=$(ffprobe -v error -select_streams v:0 -show_entries stream=height -of csv=p=0 "$V")
ffprobe -v error -select_streams v:0 -show_entries frame=pts_time -of csv=p=0 "$V" > "$W/times.txt"
ffmpeg -v error -y -i "$V" -vsync 0 -vf "format=gray,crop=2:${H}:${X}:0,scale=1:${H}" -f rawvideo "$W/cols.raw"
python3 -I "${0:A:h}/kbtrack.py" "$W/cols.raw" "$W/times.txt" "$H"
