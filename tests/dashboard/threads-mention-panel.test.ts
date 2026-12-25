/** The `@` list of Threads under headings (owner-approved drawing, 2026-12-24). */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { filterPeerMentions, groupPeerMentions, mentionListFit, type PeerMention } from '../../dashboard/src/lib/agentComposer.js';
import { mentionRows, nameAndJob, rowsAsPeerMentions, type ThreadTarget } from '../../dashboard/src/components/threads/threadsModel.js';

const src = (rel: string) => readFileSync(join(__dirname, '../../dashboard/src', rel), 'utf8');
const EN: Record<string, string> = { 'threads.from.global': 'Global team', 'threads.mention.group.thread': 'In this thread', 'threads.mention.group.recent': 'Recent' };
const t = (k: string) => EN[k] ?? k;

const member = (project: string, slug: string, name: string, group: ThreadTarget['group'] = 'team'): ThreadTarget =>
  ({ target: `member:${project}/${slug}`, kind: 'member', name, project, group, available: true });
const sup = (project: string, group: ThreadTarget['group'] = 'super'): ThreadTarget =>
  ({ target: `super:${project}`, kind: 'super', name: 'Super Agent', project, group, available: true });
const targets: ThreadTarget[] = [
  sup('Lighthouse'), member('Lighthouse', 'ledger', 'Ledger'),
  sup('Orchard', 'thread'), member('Orchard', 'fisher', 'Fisher · Test referee'), member('Orchard', 'gantt', 'Gantt - Planner'),
  { target: 'global:quill', kind: 'global', name: 'Quill · Writer', project: 'Orchard', group: 'global', available: true },
  { target: 'global:brian', kind: 'global', name: 'Brian · Pricing', project: 'Orchard', group: 'global', available: true },
];
const near = { project: 'Orchard', recent: ['global:quill', 'super:Orchard'] };
const listed = (peers: PeerMention[]) => groupPeerMentions(peers).map((p) => `${p.group} / ${p.agent}`);

describe('the @ list under headings', () => {
  it('In this thread, Recent, the post\'s project, the others by name, Global team; each agent once', () => {
    expect(listed(rowsAsPeerMentions(mentionRows(targets, t, near)))).toEqual([
      'In this thread / super:Orchard',
      'Recent / global:quill',
      'Orchard / member:Orchard/fisher',
      'Orchard / member:Orchard/gantt',
      'Lighthouse / super:Lighthouse',
      'Lighthouse / member:Lighthouse/ledger',
      'Global team / global:brian',
    ]);
  });

  it('a row is the name and its job; the project only where the heading does not say it', () => {
    const rows = new Map(mentionRows(targets, t, near).map((r) => [r.target, `${r.short} | ${r.beside}`]));
    expect(rows.get('super:Orchard')).toBe('Super Agent | Orchard');
    expect(rows.get('super:Lighthouse')).toBe('Super Agent | Lighthouse');
    expect(rows.get('global:quill')).toBe('Quill | Global team');
    expect(rows.get('member:Orchard/fisher')).toBe('Fisher | Test referee');
    expect(rows.get('member:Orchard/gantt')).toBe('Gantt | Planner');
    expect(rows.get('member:Lighthouse/ledger')).toBe('Ledger | ');
    expect(nameAndJob('Mary-Ann · A - B')).toEqual({ short: 'Mary-Ann', job: 'A - B' });
    // What is written into the message does not change.
    expect(mentionRows(targets, t, near).find((r) => r.target === 'member:Orchard/fisher')?.token).toBe('Fisher--Test-referee');
  });

  it('typing filters, and the best match stays on top with its group in one piece', () => {
    const peers = rowsAsPeerMentions(mentionRows(targets, t, near));
    expect(listed(filterPeerMentions(peers, 'led'))).toEqual(['Lighthouse / member:Lighthouse/ledger']);
    const groups = groupPeerMentions(filterPeerMentions(peers, 'r')).map((p) => p.group);
    expect(groups.filter((g, i) => g !== groups[i - 1])).toEqual([...new Set(groups)]);
  });

  it('a list with no groups (the chat\'s own @ menu) is the very same list', () => {
    const plain: PeerMention[] = [{ vault: 'b', agent: 'peer-b', whatItIs: '' }, { vault: 'a', agent: 'peer-a', whatItIs: '' }];
    expect(groupPeerMentions(plain)).toBe(plain);
  });

  it('never ends in half a row: cut at the last whole one, with room for the line under it', () => {
    const rows = [68, 136, 176, 216, 284, 324];
    expect(mentionListFit(rows, 324, 400, 37)).toEqual({ height: 324, more: false });
    expect(mentionListFit(rows, 324, 300, 37)).toEqual({ height: 216, more: true });
    expect(mentionListFit(rows, 324, 40, 37)).toEqual({ height: 68, more: true });
  });

  it('headings are not options, so the arrows and Enter never land on one', () => {
    const composer = src('components/sleepy/chat/Composer.tsx');
    expect(composer).toContain('<div className="chat-cmp-mention-group" role="presentation">');
    expect(composer).toContain('acceptMention(mentionMatches[mentionIndex].vault);');
    expect(composer).toContain('groupPeerMentions(filterPeerMentions(peers, mentionQuery))');
  });
});
