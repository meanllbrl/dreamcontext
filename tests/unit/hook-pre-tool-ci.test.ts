import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ciGateRefusal, superSessionOnDisk } from '../../src/cli/commands/hook.js';

/** The CI and Super gate of the PreToolUse hook (D6, AC4). */
describe('ciGateRefusal', () => {
  let dir: string;
  let brain: string;
  let outside: string;
  const SUPER = '11111111-2222-4333-8444-555555555555';
  const CHILD = '99999999-2222-4333-8444-555555555555';
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'ci-gate-')));
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'ci-gate-out-')));
    brain = join(dir, '_dream_context');
    mkdirSync(join(brain, 'state', '.super', 'members'), { recursive: true });
    writeFileSync(join(brain, 'state', '.super-agent.json'), JSON.stringify({ session: SUPER }));
    writeFileSync(join(brain, 'state', '.super', 'members', 'doc.json'), JSON.stringify({ session: 'member-session' }));
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });

  it.each(['gh run watch 123', 'gh pr checks --watch', 'while true; do gh run view 1; sleep 30; done'])('in a dreamcontext project or one of our children: %s becomes ci wait; elsewhere it is not ours', (cmd) => {
    expect(ciGateRefusal(cmd, dir, CHILD)).toMatch(/dreamcontext ci wait/);
    // A folder with no brain, not our child: the owner's own session (review r1, mac-wide-hook-scope).
    const prev = process.env.DREAMCONTEXT_CONTEXT_BY;
    delete process.env.DREAMCONTEXT_CONTEXT_BY;
    try {
      expect(ciGateRefusal(cmd, outside, '')).toBeNull();
      process.env.DREAMCONTEXT_CONTEXT_BY = 'super';
      expect(ciGateRefusal(cmd, outside, '')).toMatch(/dreamcontext ci wait/);
    } finally {
      if (prev === undefined) delete process.env.DREAMCONTEXT_CONTEXT_BY; else process.env.DREAMCONTEXT_CONTEXT_BY = prev;
    }
  });

  it('a child may run ci wait; the Super may not', () => {
    expect(ciGateRefusal('dreamcontext ci wait 123', dir, CHILD)).toBeNull();
    expect(ciGateRefusal('dreamcontext ci wait 123', dir, SUPER)).toMatch(/a Super does not wait on CI/);
  });

  it('a member Super is a Super too', () => {
    expect(superSessionOnDisk(brain, 'member-session')).toBe(true);
    expect(ciGateRefusal('dreamcontext shots http://localhost:5173', dir, 'member-session')).toMatch(/run a browser/);
  });

  it('a browser run in the Super is refused, through the lock too; a child\'s is not this gate\'s', () => {
    expect(ciGateRefusal('dreamcontext builder heavy -- node scripts/verify/look.mjs /x', dir, SUPER)).toMatch(/run a browser/);
    expect(ciGateRefusal('dreamcontext shots http://localhost:5173', dir, CHILD)).toBeNull();
  });

  it('ordinary lines pass', () => {
    expect(ciGateRefusal('git status', dir, SUPER)).toBeNull();
    expect(ciGateRefusal('gh run view 5 --json status', dir, SUPER)).toBeNull();
  });

  it.each([
    'until curl -sf https://staging.example.com | grep -q new-year; do sleep 15; done',
    'while ! curl -s -o /dev/null -w "%{http_code}" https://x.vercel.app | grep -q 200; do sleep 10; done',
    'while true; do npx vercel inspect abc; sleep 30; done',
    'while [ "$(curl -s -o /dev/null -w %{http_code} https://x.example.com)" != "200" ]; do sleep 10; done',
    'while true; do s=$(curl -s https://x.example.com); [ "$s" = 200 ] && break; sleep 10; done',
    'until [ "$(curl -s https://x.example.com/version)" = "v2" ]; do sleep 15; done',
    'while sleep 10; do curl -sf https://x.example.com && break; done',
    'until [ "`curl -s https://x.example.com`" = ok ]; do sleep 5; done',
  ])('an open deploy polling loop becomes ci wait --url: %s', (cmd) => {
    expect(ciGateRefusal(cmd, dir, CHILD)).toMatch(/ci wait --url/);
    expect(ciGateRefusal(cmd, dir, SUPER)).toMatch(/a Super does not wait on CI/);
  });

  it('bounded or local loops pass', () => {
    expect(ciGateRefusal('for i in 1 2 3; do curl -sf https://x.com && break; sleep 5; done', dir, CHILD)).toBeNull();
    expect(ciGateRefusal('until grep -q "Ready in" dev.log; do sleep 0.5; done', dir, CHILD)).toBeNull();
    expect(ciGateRefusal('curl -sf https://x.com', dir, CHILD)).toBeNull();
    expect(ciGateRefusal('git commit -m "until curl x; do sleep 5; done"', dir, CHILD)).toBeNull();
    expect(ciGateRefusal('until curl -s http://localhost:5173; do sleep 1; done', dir, CHILD)).toBeNull();
    expect(ciGateRefusal("echo '$(curl https://x.com)'; while true; do echo hi; sleep 1; done", dir, CHILD)).toBeNull();
  });
});
