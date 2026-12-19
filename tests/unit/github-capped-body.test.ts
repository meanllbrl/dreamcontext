import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { GitHubTaskBackend } from '../../src/lib/task-backend/github.js';
import { ApiAdapter } from '../../src/lib/task-backend/api-adapter.js';
import type { SetupConfig } from '../../src/lib/setup-config.js';
import { makeFakeGitHub, type FakeGitHub } from './github-fake.js';
import { CAPPED_BODY_MARKER, capIssueProse, isCappedIssueProse } from '../../src/lib/task-backend/github-map.js';

/**
 * A task longer than GitHub's 65,536-char issue body is never split to fit: the issue carries
 * a capped copy (first part + a marked footer naming the local file), and a pull never reads
 * that capped prose back over the full local body. Fixture vault: fictional.
 */

describe('capIssueProse', () => {
  it('fits the budget, cuts at a line end, closes an open fence and names the local file', () => {
    const prose = '## Why\n\n```\n' + 'lantern line\n'.repeat(5000);
    const out = capIssueProse(prose, 20_000, '_dream_context/state/lantern.md');
    expect(out.length).toBeLessThanOrEqual(20_000);
    expect(isCappedIssueProse(out)).toBe(true);
    expect(out).toContain('`_dream_context/state/lantern.md`');
    const kept = out.slice(0, out.indexOf('\n\n---\n'));
    expect(kept.split('\n').filter((l) => l.startsWith('```')).length % 2).toBe(0);
    expect(kept.endsWith('lantern line\n```')).toBe(true);
  });
});

const CONFIG: SetupConfig = {
  platforms: [],
  packs: [],
  multiProduct: false,
  setupVersion: '0.0.0',
  disableNativeMemory: true,
  taskBackend: 'github',
  cloudTaskManagement: true,
  github: { owner: 'acme', repo: 'orbit', changelogTarget: 'comments' },
};

let projectRoot: string;
let contextRoot: string;
let fake: FakeGitHub;
let backend: GitHubTaskBackend;
let localClock: number;

beforeEach(() => {
  delete process.env.DREAMCONTEXT_PERSON;
  const raw = join(tmpdir(), `dc-ghcap-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(raw, { recursive: true });
  projectRoot = realpathSync(raw);
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  localClock = 1000;
  fake = makeFakeGitHub();
  const now = () => (localClock += 7);
  const sleep = async () => { localClock += 1; };
  const adapter = new ApiAdapter({
    baseUrl: 'https://api.github.com',
    authHeaders: () => ({ Authorization: 'Bearer ghp_test' }),
    fetchImpl: fake.fetchImpl,
    now,
    sleep,
  });
  backend = new GitHubTaskBackend(contextRoot, CONFIG, { adapter, now, sleep });
});

afterEach(() => rmSync(projectRoot, { recursive: true, force: true }));

describe('github push of a body over the issue limit', () => {
  it('pushes a capped copy and a later pull keeps the full local body', async () => {
    await backend.create({ name: 'Long orbit plan', variant: 'cli' });
    const path = join(contextRoot, 'state', 'long-orbit-plan.md');
    const long = '\n## Notes\n\n' + 'The orbit tile stays square under every zoom level.\n'.repeat(2000);
    writeFileSync(path, readFileSync(path, 'utf-8') + long);
    const fullFile = readFileSync(path, 'utf-8');
    expect(fullFile.length).toBeGreaterThan(70_000);

    const report = await backend.sync('push');
    expect(report.errors).toEqual([]);
    const [num, issue] = [...fake.issues.entries()][0];
    expect(issue.body.length).toBeLessThanOrEqual(65_536);
    expect(issue.body).toContain(CAPPED_BODY_MARKER);
    expect(issue.body).toContain('_dream_context/state/long-orbit-plan.md');
    expect(report.warnings.some((w) => /issue shows the first part/.test(w))).toBe(true);

    // A remote edit elsewhere (title) makes the pull merge this issue: the capped prose must not win.
    fake.editIssue(num, { title: 'Long orbit plan, renamed' });
    await backend.sync('pull');
    const after = readFileSync(path, 'utf-8');
    expect(after).toContain('Long orbit plan, renamed');
    expect(after).not.toContain(CAPPED_BODY_MARKER);
    expect(after.split('The orbit tile stays square').length - 1).toBe(2000);
    expect(readdirConflicts()).toEqual([]);
  });

  it('a local prose edit on a capped task still pushes when the remote moved too', async () => {
    await backend.create({ name: 'Long orbit edit', variant: 'cli' });
    const path = join(contextRoot, 'state', 'long-orbit-edit.md');
    const body = '\n## Notes\n\nFIRST-LINE-OF-NOTES\n' + 'The orbit tile stays square under every zoom level.\n'.repeat(2000);
    writeFileSync(path, readFileSync(path, 'utf-8') + body);
    await backend.sync('push');
    const [num] = [...fake.issues.keys()];

    writeFileSync(path, readFileSync(path, 'utf-8').replace('FIRST-LINE-OF-NOTES', 'FIRST-LINE-EDITED-LOCALLY'));
    fake.editIssue(num, { title: 'Long orbit edit, renamed' });
    const report = await backend.sync('both');
    expect(report.errors).toEqual([]);
    expect(fake.issues.get(num)!.body).toContain('FIRST-LINE-EDITED-LOCALLY');
    expect(readFileSync(path, 'utf-8')).toContain('FIRST-LINE-EDITED-LOCALLY');
  });

  it('a line added under the footer on GitHub never shortens the full local file', async () => {
    await backend.create({ name: 'Long orbit note', variant: 'cli' });
    const path = join(contextRoot, 'state', 'long-orbit-note.md');
    const body = '\n## Notes\n\n' + 'The orbit tile stays square under every zoom level.\n'.repeat(2000);
    writeFileSync(path, readFileSync(path, 'utf-8') + body);
    await backend.sync('push');
    const [num, issue] = [...fake.issues.entries()][0];

    fake.editIssue(num, { body: issue.body + '\n\n## Added on GitHub\n\nnote' });
    await backend.sync('pull');
    expect(readFileSync(path, 'utf-8').split('The orbit tile stays square').length - 1).toBe(2000);
  });

  it('the ledger flag alone guards the pull, even with the marker gone from the remote', async () => {
    await backend.create({ name: 'Long orbit flag', variant: 'cli' });
    const path = join(contextRoot, 'state', 'long-orbit-flag.md');
    const body = '\n## Notes\n\n' + 'The orbit tile stays square under every zoom level.\n'.repeat(2000);
    writeFileSync(path, readFileSync(path, 'utf-8') + body);
    await backend.sync('push');
    const [num, issue] = [...fake.issues.entries()][0];
    expect(isCappedIssueProse(issue.body)).toBe(true);

    fake.editIssue(num, { body: issue.body.replace(CAPPED_BODY_MARKER, '') });
    await backend.sync('pull');
    expect(readFileSync(path, 'utf-8').split('The orbit tile stays square').length - 1).toBe(2000);
  });
});

function readdirConflicts(): string[] {
  try {
    return readdirSync(join(contextRoot, 'state', '.conflicts'));
  } catch {
    return [];
  }
}
