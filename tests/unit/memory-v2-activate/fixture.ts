/**
 * A fictional V1 brain for the memory V2 activation tests (plan hafiza-v2-ayar criterion 2): untagged
 * rules and bullets the tagging pass can tag, people with one owner, a synced config carrying the four
 * sleep specialists' pins, and a fake HOME. Nothing here is real data.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { clearMemoryVersionCache } from '../../../src/lib/memory-version.js';
import { backupRoot } from '../../../src/migrations/0.50.4-memory-v2.js';

export const OWNER = 'fixture-owner';

const SOUL = `---
name: soul
---

## Core Principles

- **Never push on Friday**: releases wait until Monday.
- Keep the screens calm and readable for every user.
`;

const MEMORY = `## Technical Decisions

- **Reports lead with the number** (2026-01-02)
- **Run the checks before a push**
`;

const KNOWLEDGE = `---
name: release-notes
---

Release notes: how we deploy and publish.
`;

function rule(id: string, headline: string): Record<string, unknown> {
  return {
    id, scope: 'project',
    created: { at: '2026-01-01T00:00:00.000Z', by: 'owner', person: OWNER },
    events: [{
      eid: `${id}zz`, at: '2026-01-01T00:00:00.000Z', op: 'create', by: 'owner', conversation: '', status: 'active',
      headline, text: headline, quotes: [{ text: 'sonucu önce söyle', turn: '', via: 'chat', occasion: '' }],
    }],
  };
}

const RULES = { version: 1, rules: [rule('aaaaaaaaaa', 'Run the checks before a push'), rule('bbbbbbbbbb', 'Answer him with the result first'), rule('cccccccccc', 'Use token colors on every screen')] };

/** The synced config: the four sleep specialists pinned, no Sleep line of its own (D6.7 maps them). */
export const CONFIG = {
  setupVersion: '0.50.5',
  sleep: {
    specialists: {
      'sleep-tasks': { model: 'claude-sonnet-4-5', effort: 'medium' },
      'sleep-state': { model: 'claude-opus-4-1', effort: 'high' },
    },
  },
};

export interface Fixture {
  tmp: string;
  home: string;
  project: string;
  root: string;
  done: () => void;
}

const prevPerson = process.env.DREAMCONTEXT_PERSON;

export function makeFixture(): Fixture {
  clearMemoryVersionCache();
  const tmp = mkdtempSync(join(tmpdir(), 'mv2-activate-'));
  const home = join(tmp, 'home');
  mkdirSync(join(home, '.dreamcontext', 'me'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'me', 'me.json'), JSON.stringify({ emails: ['owner@example.test'] }));
  process.env.DREAMCONTEXT_PERSON = OWNER;
  const project = join(tmp, 'lantern');
  const root = join(project, '_dream_context');
  for (const d of ['core', 'knowledge', 'people', 'state']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'core', '0.soul.md'), SOUL);
  writeFileSync(join(root, 'core', '2.memory.md'), MEMORY);
  writeFileSync(join(root, 'core', 'RULES.json'), `${JSON.stringify(RULES, null, 2)}\n`);
  writeFileSync(join(root, 'core', 'CHANGELOG.json'), '[]\n');
  writeFileSync(join(root, 'knowledge', 'release-notes.md'), KNOWLEDGE);
  writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({ version: 1, people: { [OWNER]: { name: 'Fixture Owner', emails: ['owner@example.test'], role: 'owner' } } }, null, 2));
  writeFileSync(join(root, 'state', '.config.json'), `${JSON.stringify(CONFIG, null, 2)}\n`);
  return {
    tmp, home, project, root,
    done: () => {
      if (prevPerson === undefined) delete process.env.DREAMCONTEXT_PERSON; else process.env.DREAMCONTEXT_PERSON = prevPerson;
      rmSync(tmp, { recursive: true, force: true });
      clearMemoryVersionCache();
    },
  };
}

/** Every regular file under `dir` with its text, keyed by relative path. */
export function tree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string): void => {
    if (!existsSync(d)) return;
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(dir, p), readFileSync(p, 'utf-8'));
    }
  };
  walk(dir);
  return out;
}

/** The brain's own content (core, knowledge, people): what a press may change. */
export const brainOf = (root: string): Map<string, string> => new Map([...tree(root)].filter(([k]) => /^(core|knowledge|people)\//.test(k)));

/** The press backup folders on this fake Mac. */
export const backupsOf = (home: string): string[] => (existsSync(backupRoot(home)) ? readdirSync(backupRoot(home)) : []);
