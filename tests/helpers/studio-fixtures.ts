/**
 * A scratch project for Studio tests (plan studio-video): `<tmp>/proj/_dream_context`, a fake home
 * with `~/remotion/<project>`, and real tiny media made with ffmpeg's own generators (a PNG with a
 * blue box, a two-second mp4), so the frame, strip and crop code runs for real.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findFfmpeg } from '../../src/lib/voice/transcribe.js';

export const FFMPEG = process.env.DREAMCONTEXT_FFMPEG_BIN || findFfmpeg();

export interface StudioWorld {
  base: string;
  project: string;
  root: string;
  home: string;
  /** A real PNG (w x h) with a coloured box. */
  png(name: string, w?: number, h?: number, color?: string): string;
  /** A real mp4 of `secs` seconds (test pattern). */
  mp4(name: string, secs?: number): string;
  /** A Remotion-looking project under the fake `~/remotion/<dir>`. */
  remotion(dir: string): string;
  cleanup(): void;
}

function ff(args: string[]): void {
  if (!FFMPEG) throw new Error('ffmpeg is needed for Studio tests');
  execFileSync(FFMPEG, ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'ignore', timeout: 60_000 });
}

export function studioWorld(): StudioWorld {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dc-studio-')));
  const project = join(base, 'proj');
  const root = join(project, '_dream_context');
  const home = join(base, 'home');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(root, 'whiteboards'), { recursive: true });
  mkdirSync(home, { recursive: true });
  const files = join(base, 'files');
  mkdirSync(files, { recursive: true });
  return {
    base, project, root, home,
    png(name, w = 320, h = 200, color = 'blue') {
      const out = join(files, name);
      ff(['-f', 'lavfi', '-i', `color=c=white:s=${w}x${h}`, '-vf', `drawbox=x=20:y=20:w=80:h=60:color=${color}:t=fill`, '-frames:v', '1', '-y', out]);
      return out;
    },
    mp4(name, secs = 2) {
      const out = join(files, name);
      ff(['-f', 'lavfi', '-i', `testsrc=size=320x240:rate=15:duration=${secs}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${secs}`, '-shortest', '-pix_fmt', 'yuv420p', '-y', out]);
      return out;
    },
    remotion(dir) {
      const p = join(home, 'remotion', dir);
      mkdirSync(join(p, 'src'), { recursive: true });
      mkdirSync(join(p, 'public'), { recursive: true });
      writeFileSync(join(p, 'src', 'index.ts'), '// entry\n');
      return p;
    },
    cleanup() { rmSync(base, { recursive: true, force: true }); },
  };
}
