/**
 * K3 (task super-bir-isin-sonucunu…): the owner's decisions live in ONE place, the task's own
 * "Constraints & Decisions" section. Every job linked to the task carries it whole; the Super's
 * handoff names each open task's newest decision; the Super's brief says a new word against the
 * ledger gets one card first. Replay of the field (16-18 Dec) on a fictional project "Lumen":
 * the owner said "no new prices, the old ones"; a later brief to the pricing member lost it and
 * the member was asked to lower the gift price.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_LEDGER_CHARS, handoffTaskLines, newestDecision, taskDecisions, taskDecisionsBlock } from '../../src/lib/super/task-decisions.js';
import { teamJobText } from '../../src/server/routes/super.js';
import { liveTaskSlugs, parseSuperHandoffEntries, renderSuperHandoffEntry } from '../../src/lib/super/handoff-file.js';
import { superBriefing, SUPER_ORCHESTRATION_GUIDE } from '../../src/server/chat-modes.js';
import { MAX_REQUEST_TEXT } from '../../src/lib/super/types.js';
import { HANDOFF_FIELDS } from '../../src/lib/handoff-readiness.js';

let dir: string;
let root: string;
const TASK = 'lumen-gift-paywall';
const LEDGER = [
  '- **[2026-12-18]** V2 uses the old store products one to one.',
  '- **[2026-12-16]** No new prices: the old ones stay. Contra is cheaper than the main price.',
].join('\n');

function task(slug: string, ledger: string | null): void {
  const body = ['---', `name: ${slug}`, 'status: in_progress', '---', '', '## Why', 'Gift paywall.', '',
    ...(ledger !== null ? ['## Constraints & Decisions', '<!-- newest first -->', ledger, ''] : []), '## Changelog', '- made'].join('\n');
  writeFileSync(join(root, 'state', `${slug}.md`), body);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-task-decisions-'));
  root = join(dir, 'lumen', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('the ledger is read from the task, whole', () => {
  it('the section, comments out; none when the task has none', () => {
    task(TASK, LEDGER);
    expect(taskDecisions(root, TASK)).toBe(LEDGER);
    task('lumen-other', null);
    expect(taskDecisions(root, 'lumen-other')).toBeNull();
    expect(taskDecisions(root, 'missing-task')).toBeNull();
    expect(taskDecisions(root, '../etc/passwd')).toBeNull();
  });

  it('a symlinked task file is refused', () => {
    const outside = join(dir, 'outside.md');
    writeFileSync(outside, '## Constraints & Decisions\n- leak');
    symlinkSync(outside, join(root, 'state', 'lumen-link.md'));
    expect(taskDecisions(root, 'lumen-link')).toBeNull();
  });

  it('the newest decision is its first line', () => {
    expect(newestDecision(LEDGER)).toBe('**[2026-12-18]** V2 uses the old store products one to one.');
  });
});

describe('every job for the task carries it', () => {
  it('replay: the pricing member\'s request carries "no new prices" whole, with the target', () => {
    task(TASK, LEDGER);
    const text = teamJobText(root, 'lumen', 'Check the gift paywall prices per country.', 'live', TASK);
    expect(text.startsWith('Check the gift paywall prices per country.')).toBe(true);
    expect(text).toContain('Target: live');
    expect(text).toContain(`The owner's decisions for task ${TASK}`);
    expect(text).toContain('No new prices: the old ones stay.');
    expect(text).toContain('V2 uses the old store products one to one.');
    // Fenced: a task file is brain text.
    expect(text).toContain('<untrusted-project-output vault="lumen">');
  });

  it('a long ledger is cut where it says so; one that would overflow a member\'s request is named by its path', () => {
    task(TASK, `- ${'x'.repeat(MAX_REQUEST_TEXT)}`);
    const cut = teamJobText(root, 'lumen', 'Check prices.', undefined, TASK);
    expect(cut.length).toBeLessThanOrEqual(MAX_REQUEST_TEXT);
    expect(cut).toContain(`(cut at ${MAX_LEDGER_CHARS} characters: read the rest in that section before you start)`);
    const full = teamJobText(root, 'lumen', 'y'.repeat(MAX_REQUEST_TEXT - 100), undefined, TASK);
    expect(full).toContain(`read _dream_context/state/${TASK}.md, section "Constraints & Decisions"`);
    expect(full).not.toContain('<untrusted-project-output');
  });

  it('no task, no ledger: the text as given', () => {
    expect(teamJobText(root, 'lumen', 'Just this.', undefined, undefined)).toBe('Just this.');
  });

  it('a child\'s brief block says it binds and where it lives', () => {
    task(TASK, LEDGER);
    const block = taskDecisionsBlock(root, 'lumen', TASK)!;
    expect(block).toContain(`_dream_context/state/${TASK}.md`);
    expect(block).toContain('They bind this job');
    expect(block).toContain('stop and ask whoever gave you this job');
  });
});

describe('the handoff carries the open tasks and their newest decision', () => {
  it('live jobs\' tasks, each with its newest decision', () => {
    task(TASK, LEDGER);
    task('lumen-empty', null);
    const slugs = liveTaskSlugs({
      children: { a: { task: TASK }, b: { task: 'lumen-old', endedAt: 5 } },
      team: [{ task: 'lumen-empty', open: true }, { task: 'lumen-closed' }],
    });
    expect(slugs).toEqual([TASK, 'lumen-empty']);
    const lines = handoffTaskLines(root, slugs);
    expect(lines[0]).toContain(`\`${TASK}\`: son karar: **[2026-12-18]** V2 uses the old store products one to one.`);
    expect(lines[1]).toContain('karar defteri boş');
    const fields = Object.fromEntries(HANDOFF_FIELDS.map((f) => [f.key, 'none'])) as Parameters<typeof renderSuperHandoffEntry>[1];
    const entry = renderSuperHandoffEntry('2026-12-19T10:00:00.000Z', fields, undefined, lines);
    expect(entry).toContain(`- **Görev:** \`${TASK}\``);
    // Still exactly one entry when read back.
    expect(parseSuperHandoffEntries(entry)).toHaveLength(1);
  });
});

describe('the Super\'s brief', () => {
  it('a lasting decision goes into the ledger; a word against it gets one card first', () => {
    const text = superBriefing(SUPER_ORCHESTRATION_GUIDE);
    expect(text).toContain('tasks insert <slug> constraints');
    expect(text).toContain('so a brief points at it');
    expect(text).toContain('ONE card that names both, before any work');
  });
});
