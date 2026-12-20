# One-time machine setup (macOS)

Done **once** per machine. Takes about 15 minutes, mostly downloads.

## 1. Homebrew

If `brew -v` works, skip this. Otherwise run the one-line installer from <https://brew.sh>, then run the
two "Next steps" lines it prints (PATH setup).

## 2. Node (LTS) and ffmpeg

```
brew install node@22 ffmpeg
brew link --overwrite node@22
node -v      # v22.x
ffprobe -version
```

- Node must be an **LTS** (even-numbered) release. Odd releases (23, 25) usually work but are the first
  suspect when something breaks.
- On Apple Silicon, `node -p process.arch` must print `arm64`. If it prints `x64`, Node runs under
  Rosetta: open the terminal without Rosetta and reinstall Node.
- Remotion bundles its own ffmpeg. The system `ffmpeg`/`ffprobe` is only needed for output checks
  (`check-output.mjs`) and asset preparation.

## 3. Install this skill

Copy the `video-remotion` folder to `~/.claude/skills/video-remotion/` and make the scripts executable:

```
chmod +x ~/.claude/skills/video-remotion/scripts/*.mjs
```

## 4. Project folder

```
mkdir -p ~/remotion
```

Don't use Desktop or Documents. If System Settings → Apple Account → iCloud → **iCloud Drive → "Desktop &
Documents Folders"** is on, every file in those two folders is synced, which breaks Studio's hot reload.

## 5. First project and smoke test

```
node ~/.claude/skills/video-remotion/scripts/new-project.mjs smoke-test
cd ~/remotion/smoke-test
node ~/.claude/skills/video-remotion/scripts/doctor.mjs .
node ~/.claude/skills/video-remotion/scripts/render.mjs --out out/smoke-test.mp4
node ~/.claude/skills/video-remotion/scripts/check-output.mjs out/smoke-test.mp4
```

If all four print ✓, setup is complete. The first render takes 20–60 s because Remotion downloads its own
browser (Chrome Headless Shell) the first time. `new-project.mjs` also installs the official Remotion
agent skills into the project's `.claude/skills/`. Start the agent **from the project folder** so it sees
both skills.

## Secrets

If a workflow needs an API key (a TTS or generation service), put it in `~/.zshrc` as an environment
variable and refer to it by name. Never paste it into chat, code, `content.json` or the skill. If one was
pasted, revoke it and issue a new one.
