# Tested commands for jobs outside the scripts

Tested with ffmpeg 9 (full build). `ENCODE` = the delivery standard in `_ff.mjs`. By hand, roughly:
`-c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart`.
Always start with `-nostdin`.

## Time

```bash
# Speed up 1.5x (picture + sound). atempo takes 0.5–2.0 per step; for 3x chain atempo=1.5,atempo=2
ffmpeg -nostdin -i in.mp4 -filter_complex "[0:v]setpts=PTS/1.5[v];[0:a]atempo=1.5[a]" -map "[v]" -map "[a]" ENCODE out.mp4

# Smooth 2x slow motion with interpolated frames (slow to process; short clips only)
ffmpeg -nostdin -i in.mp4 -vf "setpts=2*PTS,minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc" -an ENCODE out.mp4

# Reverse (whole clip is buffered in memory: short clips only)
ffmpeg -nostdin -i in.mp4 -vf reverse -af areverse ENCODE out.mp4

# Loop x3 without re-encoding
ffmpeg -nostdin -stream_loop 2 -i in.mp4 -c copy out.mp4

# Freeze the last frame for 2 s (breathing room before an end card)
ffmpeg -nostdin -i in.mp4 -vf "tpad=stop_mode=clone:stop_duration=2" -af "apad=pad_dur=2" ENCODE out.mp4
```

## Picture

```bash
# Rotate 90° clockwise (transpose=2: counter-clockwise)
ffmpeg -nostdin -i in.mp4 -vf "transpose=1" ENCODE out.mp4

# Trim a thin border some generators leave on the edges, then scale back up
ffmpeg -nostdin -i in.mp4 -vf "crop=iw-48:ih-84:24:42,scale=1080:1920,setsar=1" ENCODE out.mp4

# Lightly sharpen soft (AI-generated) footage
ffmpeg -nostdin -i in.mp4 -vf "unsharp=5:5:0.6" ENCODE out.mp4

# Light denoise for grainy generated faces
ffmpeg -nostdin -i in.mp4 -vf "hqdn3d=1.5:1.5:6:6" ENCODE out.mp4

# Bring a MOV / phone video to standard (rotation tag is baked into the pixels)
node <skill>/scripts/compress.mjs in.mov
```

## Transitions and effects

```bash
# White flash cut: a short burst between A and B. Screen blend must happen in RGB (gbrp); in YUV it tints magenta.
ffmpeg -nostdin -i a.mp4 -i b.mp4 -filter_complex "\
[0:v]fps=30,scale=1080:1920,format=gbrp[a];[1:v]fps=30,scale=1080:1920,format=gbrp[b];\
color=white:s=1080x1920:r=30:d=10,format=gbrp[w];\
[a][b]xfade=transition=fade:duration=0.001:offset=4.9[cut];\
[w]fade=t=in:st=4.75:d=0.15,fade=t=out:st=4.9:d=0.35,trim=0:10[fl];\
[cut][fl]blend=all_mode=screen:shortest=1,format=yuv420p[v]" -map "[v]" ENCODE out.mp4
# offset = A's duration − 0.1 · change color=white for another flash color (e.g. color=0xFF8A00)

# Punch-in zoom on a beat (1.0 → 1.15 over 0.3 s starting at t=2)
ffmpeg -nostdin -i in.mp4 -vf "scale=iw*2:-1,zoompan=z='if(between(it,2,2.3),1+(it-2)/0.3*0.15,if(gt(it,2.3),1.15,1))':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30" ENCODE out.mp4
```

`xfade` transition names (`concat.mjs --transition`): `fade` · `fadeblack` · `fadewhite` · `slideleft` ·
`slideright` · `slideup` · `slidedown` · `wipeleft` · `circleopen` · `circleclose` · `radial` ·
`smoothleft` · `zoomin` · `pixelize` · `dissolve`.

## Layers and alpha

```bash
# Key out a flat background color and export as an alpha webm (VP9 + yuva420p)
ffmpeg -nostdin -loop 1 -t 2 -i in.png -vf "colorkey=0xEFE5D8:0.18:0.08,format=yuva420p" -c:v libvpx-vp9 -pix_fmt yuva420p out.webm

# When READING an alpha webm, request the libvpx-vp9 decoder before the input; the default decoder drops alpha
ffmpeg -nostdin -i back.mp4 -c:v libvpx-vp9 -i alpha.webm -filter_complex "[0:v][1:v]overlay=0:0" ENCODE out.mp4
# (overlay.mjs --video x.webm does this for you)

# A required full-frame label PNG at the video's size, overlaid last
node <skill>/scripts/overlay.mjs video.mp4 --png label.png --full

# Same for a still image
ffmpeg -nostdin -y -i creative.png -i label.png -filter_complex overlay=0:0 creative-labeled.png
```

## Audio

```bash
# 0.5 s fade-in at the start, 0.5 s fade-out at the end (st = duration − 0.5)
ffmpeg -nostdin -i in.mp4 -af "afade=t=in:st=0:d=0.5,afade=t=out:st=14.5:d=0.5" -c:v copy out.mp4

# Delay audio by 4.4 s (let the music intro start before the VO)
ffmpeg -nostdin -i vo.mp3 -af "adelay=4400:all=1" out.mp3

# Find silences in speech (cut points; trimming dead air between words)
ffmpeg -nostdin -i vo.mp3 -af "silencedetect=noise=-35dB:d=0.4" -f null - 2>&1 | grep silence_

# Measure loudness (target −14…−16 LUFS)
ffmpeg -nostdin -i out.mp4 -af ebur128 -f null - 2>&1 | grep -A1 "Integrated loudness"
```

## Checks

```bash
# Compression quality: VMAF (≥93 invisible, 85–93 acceptable, <85 degraded). compress.mjs --target-mb prints it.
ffmpeg -nostdin -i compressed.mp4 -i original.mp4 -lavfi "[0:v]setpts=PTS-STARTPTS[d];[1:v]setpts=PTS-STARTPTS[r];[d][r]libvmaf=n_threads=8" -f null - 2>&1 | grep "VMAF score"

# Scene changes (cut points, analysing a reference edit's pacing)
ffmpeg -nostdin -i in.mp4 -vf "scdet=threshold=12,metadata=print" -f null - 2>&1 | grep scd.time

# Black frames (render failure suspicion)
ffmpeg -nostdin -i in.mp4 -vf "blackdetect=d=0.1:pix_th=0.1" -an -f null - 2>&1 | grep black_start

# Contact sheet every 0.5 s, to study a reference video's cuts
ffmpeg -nostdin -i ref.mp4 -vf "fps=2,scale=180:-1,tile=10x6" -frames:v 1 sheet.png
```
