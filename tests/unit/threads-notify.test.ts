/**
 * Threads C8: a Priority post rings once on the desktop and once on the phone, naming the author
 * and "Priority" only, and only when the server's post verb writes it. Invented project
 * ("orchard"), scratch HOME; the real macOS banner is stubbed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/threads-notify-home-`);
});

const banners = vi.hoisted(() => [] as Array<{ title: string; body: string }>);
vi.mock('../../src/lib/automations/notifier.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/automations/notifier.js')>();
  return {
    ...real,
    notifyViaBundle: (title: string, body: string) => { banners.push({ title, body }); return true; },
  };
});

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetHandoffEvents, threadPostVerb } from '../../src/lib/threads/handoff.js';
import { notifyPriorityPost, setThreadPrioritySink, type ThreadPriorityPush } from '../../src/lib/threads/notify.js';
import { appendPostEntry } from '../../src/lib/automations/threads.js';

const HOME = homedir();
let projects: string;
let pushes: ThreadPriorityPush[];

function orchard(): string {
  const root = join(projects, 'orchard', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-orchard', enabled: true }));
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'orchard', path: join(projects, 'orchard') }] }));
  return root;
}

beforeEach(() => {
  resetSuperIndex();
  _resetSuperInbox();
  _resetHandoffEvents();
  banners.length = 0;
  pushes = [];
  setThreadPrioritySink((p) => { pushes.push(p); return 1; });
  projects = join(HOME, `projects-${Math.random().toString(36).slice(2)}`);
  mkdirSync(projects, { recursive: true });
});
afterEach(() => {
  setThreadPrioritySink(null);
  rmSync(projects, { recursive: true, force: true });
});

describe('Priority push (C8)', () => {
  it('one banner and one phone push, the author and "Priority" only', () => {
    const out = notifyPriorityPost({ vault: 'orchard', author: 'Super\u0007 Agent' });
    expect(out).toEqual({ banner: true, phone: 1 });
    expect(banners).toEqual([{ title: 'Super Agent', body: 'Priority' }]);
    expect(pushes).toEqual([{ vault: 'orchard', author: 'Super Agent' }]);
  });

  it('a Priority post through the server verb rings once and never carries its title or body', async () => {
    const root = orchard();
    const c = { who: { vault: 'orchard', contextRoot: root }, superId: 'main' as const, state: emptySuperState() };
    const res = await threadPostVerb(c, { title: 'Raise the trial price?', body: 'Secret numbers inside', priority: true });
    expect(res).toMatchObject({ ok: true });
    expect(banners).toHaveLength(1);
    expect(pushes).toHaveLength(1);
    expect(pushes[0].vault).toBe('orchard');
    const said = JSON.stringify({ banners, pushes });
    expect(said).not.toContain('Raise the trial price');
    expect(said).not.toContain('Secret numbers');
  });

  it('a normal post, and a Priority post file written any other way, never ring', async () => {
    const root = orchard();
    const c = { who: { vault: 'orchard', contextRoot: root }, superId: 'main' as const, state: emptySuperState() };
    expect(await threadPostVerb(c, { title: 'Weekly numbers' })).toMatchObject({ ok: true });
    appendPostEntry(root, '_super', { role: 'agent', text: 'x', title: 'Written straight to disk', priority: 'priority' });
    expect(banners).toHaveLength(0);
    expect(pushes).toHaveLength(0);
  });
});
