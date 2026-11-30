/**
 * Every window that can hold a project's chats is never suspended while hidden (field
 * 2026-11-30: a hidden window read the server's `delegate`, `park` and `answer` frames only when
 * WebKit woke its page, 36 s to 284 s late). The Rust `main` window and the windows the dashboard
 * builds itself carry the same policy; this guards the two from drifting apart.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf-8');

describe('hidden project windows are never suspended', () => {
  it('the Launcher lib.rs builds disables background throttling', () => {
    const lib = read('desktop/src-tauri/src/lib.rs');
    const fn = lib.slice(lib.indexOf('pub(crate) fn launcher_builder'), lib.indexOf('fn first_run_no_projects'));
    expect(fn).toMatch(/\.background_throttling\(tauri::utils::config::BackgroundThrottlingPolicy::Disabled\)/);
  });

  it('every project window and the rebuilt Launcher take the shared shell, which disables it', () => {
    const src = read('dashboard/src/lib/desktop.ts');
    expect(src).toMatch(/const PROJECT_WINDOW_SHELL = \{[^}]*backgroundThrottling: 'disabled'/);
    for (const fn of ['export async function openVaultWindow', 'export async function openLauncherHome']) {
      const at = src.indexOf(fn);
      expect(at, fn).toBeGreaterThan(-1);
      const body = src.slice(at, src.indexOf('\n}\n', at));
      expect(body, fn).toMatch(/new WebviewWindow\(/);
      expect(body, fn).toContain('...PROJECT_WINDOW_SHELL,');
    }
  });
});
