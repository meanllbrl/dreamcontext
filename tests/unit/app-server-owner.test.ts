// A second server on the same Mac (an agent's `dreamcontext dashboard`) never takes what exists once
// per Mac from the app: its address, its timed jobs, its Super's wakes, its bots, its clean-up.
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { isAppServer } from '../../src/server/desktop.js';

describe("which server is the app's own", () => {
  const env = { DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_PARENT_PID: '42' };
  it('the server the app started, and a trial home; never an inherited DREAMCONTEXT_DESKTOP', () => {
    expect(isAppServer(env, 42, '/Users/someone')).toBe(true);
    expect(isAppServer(env, 43, '/Users/someone')).toBe(false);
    expect(isAppServer({ DREAMCONTEXT_DESKTOP: '1' }, 43, '/Users/someone')).toBe(false);
    expect(isAppServer(env, 43, '/tmp/trial')).toBe(true);
    expect(isAppServer({}, 42, '/tmp/trial')).toBe(false);
  });

  it('every once-per-Mac starter in the server boot stands behind it', () => {
    const index = readFileSync(new URL('../../src/server/index.ts', import.meta.url), 'utf-8');
    expect(index).toContain('if (isAppServer()) void startTelegramHub()');
    expect(index).toContain('wireSuperWake({ wake: isAppServer() })');
    expect(index).toContain('repair: isAppServer()');
    const gate = index.indexOf('if (!isAppServer()) return;');
    expect(gate).toBeGreaterThan(0);
    for (const starter of ['armSuperOutbox();', 'startSuperAutoClean();', "trigger: 'start'", 'startSuperSchedule({', 'startResumeWaker({']) {
      expect(index.indexOf(starter), starter).toBeGreaterThan(gate);
      expect(index.split(starter), starter).toHaveLength(2);
    }
  });
});
