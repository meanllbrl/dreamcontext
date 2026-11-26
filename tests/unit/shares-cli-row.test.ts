// `dreamcontext shares list` rows (src/cli/commands/shares.ts, Yetki K8 + K12): a board row says its
// level and its connected guests by name, each with the guest label, as plain text; never a link,
// token or password; a guest name cannot carry control or direction characters into the terminal.
import { describe, expect, it } from 'vitest';
import { formatShareRow, type ShareRow } from '../../src/cli/commands/shares.js';

// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');
const row = (over: Partial<ShareRow> = {}): ShareRow => ({
  id: 'b1', kind: 'board', vault: 'acme', slug: 'launch', name: 'Launch plan', state: 'open', stage: null,
  people: 2, password: false, ai: false, openedAt: '2026-11-25T10:00:00.000Z', access: 'edit', guests: ['Ayşe', 'Can'], ...over,
});

describe('shares list row', () => {
  it('an open board link shows its level and each guest with the guest label', () => {
    const out = plain(formatShareRow(row()));
    expect(out).toContain('board Launch plan (acme/launch)');
    expect(out).toContain('[open]');
    expect(out).toContain('edit, 2 connected, Ayşe (misafir / guest), Can (misafir / guest), no password');
    expect(plain(formatShareRow(row({ access: 'view', guests: [], people: 0 })))).toContain('view only, 0 connected, no password');
  });

  it('a guest naming himself like the owner still carries the label; control and bidi characters are dropped; 40 code points at most', () => {
    const out = plain(formatShareRow(row({ guests: ['Mehmet‮\u0007', '😀'.repeat(50)] })));
    expect(out).toContain('Mehmet (misafir / guest)');
    expect(out).not.toMatch(/[\u0007‮]/);
    expect(out).toContain(`${'😀'.repeat(40)} (misafir / guest)`);
    expect(out).not.toContain('😀'.repeat(41));
  });

  it('names only while open; an app row names its own level (app-link-salt-okur); never a link or token', () => {
    expect(plain(formatShareRow(row({ state: 'starting', stage: 'tunnel' })))).not.toContain('Ayşe');
    const app = plain(formatShareRow(row({ kind: 'app', access: 'view', guests: [] })));
    expect(app).toContain('view only');
    expect(plain(formatShareRow(row({ kind: 'app', access: 'edit', guests: [] })))).toContain('can use');
    expect(app).not.toMatch(/https?:|trycloudflare|\/k\//);
  });
});
