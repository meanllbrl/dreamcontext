/**
 * onay-paneli (dashboard lane): copies of one routine are ONE item, ONE Review and ONE approval in
 * every state; every item is the same compact atom; access, request and draft cards are items of the
 * same dialog with the app's English labels; the waiting band is ONE line that opens a dialog
 * (popup-maket.html), and a key from the agenda opens the dialog on its item.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}), post: async () => ({}), ownerPost: async () => ({}) }),
  useVaultId: () => ({ vault: 'v', instanceId: 'i', bus: new EventTarget() }),
  useVault: () => ({ vault: 'v', isActive: true }),
}));

const { superApprovals, copyVersions, approvePlan, copyTimes, agendaApprovals } = await import('../../dashboard/src/components/sleepy/super/superApprovals.js');
const { WaitingItem, initialsOf } = await import('../../dashboard/src/components/sleepy/super/WaitingRow.js');
const { accessRowMeta } = await import('../../dashboard/src/components/access/AccessCards.js');
const { I18nProvider } = await import('../../dashboard/src/context/I18nContext.js');

const src = (p: string) => readFileSync(new URL(`../../dashboard/src/${p}`, import.meta.url), 'utf-8');
const slot = (at: string) => ({ kind: 'weekly' as const, days: 'daily' as const, at });
const copy = (slug: string, at: string, extra: Record<string, unknown> = {}) => ({
  slug, title: 'Postdoc inbox check', agent: undefined, approved: true, approvalReason: null, enabled: true, runKind: 'automation' as const,
  changeWaits: true, cadenceLabel: `Every day at ${at}`, schedule: { slots: [slot(at)] }, twinGroup: 'super-is-0000-aaaaaa', ...extra,
});

describe('criterion 5: copies are one row, one Review, one approval', () => {
  const four = [copy('super-is-0000-aaaaaa', '00:00'), copy('super-is-0400-bbbbbb', '04:00'), copy('super-is-0800-cccccc', '08:00'), copy('super-is-1200-dddddd', '12:00')];

  it('four copies of one job are one row with every key, slug and time', () => {
    const rows = superApprovals([], [...four, copy('super-is-0900-eeeeee', '09:00', { title: 'Key metrics', twinGroup: null })] as never);
    expect(rows).toHaveLength(2);
    const [row] = rows;
    expect(row.key).toBe('routine:super-is-0000-aaaaaa');
    expect(row.slugs).toEqual(four.map((c) => c.slug));
    expect(row.keys).toEqual(four.map((c) => `routine:${c.slug}`));
    expect(row.keepsWorking).toBe(true);
    expect(copyTimes(row, row.slugs)).toBe('00:00 · 04:00 · 08:00 · 12:00');
  });

  it('one copy new and three waiting a change: still one row, said as changed, not running meanwhile', () => {
    const mixed = [copy('super-is-0000-aaaaaa', '00:00', { approved: false, approvalReason: 'never-approved', changeWaits: false }), ...four.slice(1)];
    const rows = superApprovals([], mixed as never);
    expect(rows).toHaveLength(1);
    expect(rows[0].changed).toBe(true);
    expect(rows[0].keepsWorking).toBeUndefined();
    // Decline never reaches the three that keep running (owner 2026-11-08).
    expect(rows[0].running).toEqual(four.slice(1).map((c) => c.slug));
  });

  it('Decline on a folded row skips every copy that keeps running, and the row says how many run', () => {
    const band = src('components/sleepy/super/SuperApprovalBand.tsx');
    expect(band).toMatch(/const running = new Set\(item\.running \?\? \[\]\);\s*for \(const s of item\.slugs\) \{ if \(running\.has\(s\)\) continue;/);
    expect(band).toContain("t('super.waiting.someRunning')");
  });

  it('after a partial approve (a refetch lists fewer copies) the rest are still one row', () => {
    const rows = superApprovals([], four.slice(2) as never);
    expect(rows.map((r) => r.slugs)).toEqual([['super-is-0800-cccccc', 'super-is-1200-dddddd']]);
    expect(rows[0].key).toBe('routine:super-is-0800-cccccc');
  });

  it('equal texts draw once; differing texts draw each under its copies', () => {
    const slugs = four.map((c) => c.slug);
    const same = Object.fromEntries(slugs.map((s) => [s, { review: 'job: check', manifestHash: `h-${s}`, ready: true }]));
    expect(copyVersions(slugs, same)).toEqual([{ review: 'job: check', slugs }]);
    const diff = { ...same, [slugs[3]]: { review: 'job: check\ncondition: x', manifestHash: 'h-x', ready: true } };
    expect(copyVersions(slugs, diff)).toEqual([{ review: 'job: check', slugs: slugs.slice(0, 3) }, { review: 'job: check\ncondition: x', slugs: [slugs[3]] }]);
  });

  it('Approve stays off until every copy\'s fresh read landed, then sends each copy\'s own shown hash', () => {
    const slugs = four.map((c) => c.slug);
    const reads: Record<string, { review?: string; manifestHash?: string; ready: boolean; conditionError?: boolean }> = Object.fromEntries(slugs.map((s) => [s, { review: 'job', manifestHash: `h-${s}`, ready: true }]));
    expect(approvePlan(slugs, reads)).toEqual(slugs.map((s) => ({ slug: s, shownHash: `h-${s}` })));
    expect(approvePlan(slugs, { ...reads, [slugs[2]]: { ready: false } })).toBeNull();
    expect(approvePlan(slugs, { ...reads, [slugs[1]]: undefined as never })).toBeNull();
    expect(approvePlan(slugs, { ...reads, [slugs[0]]: { ...reads[slugs[0]], conditionError: true } })).toBeNull();
    expect(approvePlan(slugs, { ...reads, [slugs[3]]: { review: 'job', ready: true } })).toBeNull();
  });

  it('the band approves through the plan, one call per copy, and reads every copy fresh', () => {
    const band = src('components/sleepy/super/SuperApprovalBand.tsx');
    expect(band).toMatch(/for \(const p of plan!\) \{ await approveRoutine\.mutateAsync\(\{ slug: p\.slug, shownHash: p\.shownHash, sessionId \}\)/);
    expect(band).toMatch(/queries: item\.slugs\.map\(\(s\) => \(\{[\s\S]*?refetchOnMount: 'always' as const/);
    expect(band).toMatch(/isFetchedAfterMount/);
    expect(band).toContain("t('super.waiting.partial')");
  });

  it('the agenda still lists the folded row once', () => {
    const rows = superApprovals([], four as never);
    expect(agendaApprovals(rows, [])).toHaveLength(1);
  });
});

describe('criterion 6: one compact item atom', () => {
  const html = (selected: boolean) => renderToStaticMarkup(createElement(I18nProvider, null, createElement(WaitingItem, {
    icon: 'routine', name: 'Postdoc inbox check', meta: ['4 copies, 00:00 · 04:00', null, 'its text changed'], selected, onPick: () => {},
    keys: ['routine:a', 'routine:b'], testId: 'super-approval-row',
  })));

  it('an option of the list: icon tile, name, meta joined by dots; no tint, no check icon', () => {
    const h = html(false);
    expect(h).toContain('role="option"');
    expect(h).toContain('aria-selected="false"');
    expect(h).toContain('class="super-wait-tile super-wait-tile--sm"');
    expect(h).toContain('<b class="super-wd-item-name">Postdoc inbox check</b>');
    expect(h).toContain('4 copies, 00:00 · 04:00 · its text changed');
    expect(h).toContain('data-super-approval="routine:a routine:b"');
    expect(h).not.toMatch(/warning|✓|aiteam-approval-mark/);
  });

  it('the chosen item says so (the shared haptics engine ticks a pick through aria-selected)', () => {
    expect(html(true)).toContain('aria-selected="true"');
  });

  it('Approve is the only filled button in a Review; no warning tint left in the band', () => {
    const band = src('components/sleepy/super/SuperApprovalBand.tsx');
    expect(band.match(/agent-btn--primary/g)).toHaveLength(1);
    const css = src('components/sleepy/super/TaskStrip.css');
    const block = css.slice(css.indexOf('/* ── Waiting for you'));
    expect(block).not.toMatch(/--color-warning/);
    expect(initialsOf('Alper Caymaz')).toBe('AC');
  });

  it('there is no approve-all: each Approve is the one in the chosen item\'s own Review', () => {
    const band = src('components/sleepy/super/SuperApprovalBand.tsx');
    expect(band).not.toMatch(/approveAll|'super\.waiting\.approveAll'/);
    expect(src('context/I18nContext.tsx')).not.toMatch(/'super\.waiting\.approveAll'/);
  });
});

describe('criterion 7: access, request and draft cards are rows with English labels', () => {
  const t = (k: string) => ({ 'access.carrier.slack': 'Slack', 'access.card.request': 'Request', 'access.card.draft': 'Draft', 'super.waiting.kind.access': 'Wants an answer' } as Record<string, string>)[k] ?? k;
  const base = { id: 'c1', scope: 'project', target: 't', roomTitle: '#dreamco-pod', carrier: 'slack', person: 'p', personLabel: 'Alper Caymaz', isNew: false, firstInRoom: false, words: ['niş bazlı retention'], topic: '', at: 0, grants: [], refuses: [], about: [], choices: [] } as const;

  it('a request row says what it is, where, and the summary', () => {
    expect(accessRowMeta({ ...base, card: 'request', summary: 'retention tablosu' } as never, t)).toEqual(['Request', 'Slack #dreamco-pod', 'retention tablosu']);
    expect(accessRowMeta({ ...base, card: 'draft' } as never, t)[0]).toBe('Draft');
  });

  it('request and draft buttons use the app\'s words, never the server\'s Turkish labels', () => {
    const cards = src('components/access/AccessCards.tsx');
    expect(cards).toMatch(/send: 'access\.choice\.send', drop: 'access\.choice\.drop', cancel: 'access\.choice\.cancel', approve: 'access\.choice\.approve', reject: 'access\.choice\.reject'/);
    expect(cards).not.toMatch(/if \(!access\) return c\.label;/);
    const i18n = src('context/I18nContext.tsx');
    for (const [k, v] of [['send', 'Send'], ['drop', "Don\\'t send"], ['cancel', 'Cancel'], ['approve', 'Approve'], ['reject', 'Decline']]) {
      expect(i18n).toContain(`'access.choice.${k}': '${v}'`);
    }
  });

  it('an access card alone draws the band (one band, not a sibling list)', () => {
    const surface = src('components/sleepy/super/SuperSurface.tsx');
    // Beta draws the one band; stable keeps the pre-redesign band and its sibling list (stable cut 2026-12-21).
    expect(surface).toMatch(/betaFeatures\s*\?\s*<SuperApprovalBand items=\{approvals\} appCards=\{appCards\} accessCards=\{accessCards\}/);
    expect(surface).toContain('accessCards={accessCards}');
    expect(surface).toMatch(/approvalsTop = !member && \(approvals\.length > 0 \|\| appCards\.length > 0 \|\| approvalNote !== '' \|\| accessCards\.length > 0\)/);
  });
});

describe('criterion 8: one line over the chat, a dialog, and a key lands on its item', () => {
  it('the band is one bar; Review opens the dialog, which a narrow window draws as a sheet', () => {
    const band = src('components/sleepy/super/SuperApprovalBand.tsx');
    expect(band).toContain('className="super-wait-bar"');
    expect(band).toContain('<WaitingDialog');
    expect(band).not.toContain('dc.super.waiting.folded');
    const dialog = src('components/sleepy/super/WaitingDialog.tsx');
    expect(dialog).toContain('aria-modal="true"');
    expect(dialog).toContain("export const WAITING_SHEET_QUERY = '(max-width: 640px)'");
    const css = src('components/sleepy/super/TaskStrip.css');
    expect(css).toMatch(/@media \(max-width: 640px\) \{\s*[\s\S]*?\.super-wd-scrim \{ align-items: flex-end;/);
    expect(css).toMatch(/\.super-wd\[data-step='list'\] \.super-wd-det, \.super-wd\[data-step='detail'\] \.super-wd-list \{ display: none; \}/);
  });

  it('the chosen item is only ever one he picked: an item arriving never swaps the Review', () => {
    const band = src('components/sleepy/super/SuperApprovalBand.tsx');
    expect(band).toContain('const current = sel && order.includes(sel) ? sel : null;');
    expect(band).toContain('setSel(key ?? (narrow ? null : firstDecidable));');
  });

  it('the list is always what the server says waits: nothing decided is hidden by the screen', () => {
    // A Decline that skips a running copy leaves the item waiting under the same key: it must stay.
    const band = src('components/sleepy/super/SuperApprovalBand.tsx');
    expect(band).not.toMatch(/setGone|const \[gone/);
    expect(band).toContain("const routines = items.filter((it) => it.kind === 'routine');");
  });

  it('a decision moves on to the next item, and the last one closes the dialog', () => {
    const band = src('components/sleepy/super/SuperApprovalBand.tsx');
    expect(band).toMatch(/const next = order\.slice\(at \+ 1\)\.find\(decidable\)/);
    expect(band).toContain('if (!next) { setOpen(false); return; }');
    // A decision that lands after he picked another item leaves his pick alone.
    expect(band).toContain('if (selRef.current !== key) return;');
    expect(band).toContain('onClose: () => advance(chosenItem.key)');
  });

  it('the Super\'s own Esc stands back while the dialog is open', () => {
    expect(src('components/sleepy/super/StageParts.tsx')).toMatch(/PRESENT_KEY_OWNERS = '[^']*\.super-wd-scrim'/);
    // The classic shell's fold and the filtered chat's Esc owners too (reviewer M1).
    const surface = src('components/sleepy/AgentSurface.tsx');
    expect(src('components/sleepy/escOwners.ts')).toMatch(/const ESC_OWNERS = \[[\s\S]*?'\.super-wd-scrim'/);
    expect(surface).toContain(".app-popup-scrim, .super-wd-scrim')) return;");
  });

  it('showApprovalRow finds a key on the bar and opens the dialog on it', () => {
    const model = src('components/sleepy/super/superApprovals.ts');
    expect(model).toContain('[data-super-approval~="${CSS.escape(key)}"][data-super-waiting]');
    expect(model).toContain("new CustomEvent('super-waiting-open', { detail: { key } })");
    expect(src('components/sleepy/super/SuperApprovalBand.tsx')).toContain("addEventListener('super-waiting-open'");
    expect(src('components/sleepy/super/SuperSurface.tsx')).toContain('approvals.find((a) => a.keys.includes(key))');
  });
});
