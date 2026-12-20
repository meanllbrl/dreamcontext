import { describe, it, expect } from 'vitest';
import { hookPhaseTimer } from '../../src/cli/commands/hook.js';

// Task: dreamcontext slowness audit (2026-12-05), Unit 3. `DREAMCONTEXT_HOOK_TIMING=1` prints a hook's
// time per phase once, at exit; off, it costs nothing and registers nothing.
describe('hookPhaseTimer', () => {
  it('off: a no-op that adds no exit listener', () => {
    const before = process.listenerCount('exit');
    const t = hookPhaseTimer('session-start', {});
    t.mark('stdin');
    expect(process.listenerCount('exit')).toBe(before);
  });

  it('on: one exit listener, removed again here so the test run never prints it', () => {
    const before = process.listenerCount('exit');
    const t = hookPhaseTimer('session-start', { DREAMCONTEXT_HOOK_TIMING: '1' });
    t.mark('stdin');
    t.mark('stdin');
    const added = process.listeners('exit').slice(before);
    expect(added).toHaveLength(1);
    process.removeListener('exit', added[0] as (code: number) => void);
  });
});
