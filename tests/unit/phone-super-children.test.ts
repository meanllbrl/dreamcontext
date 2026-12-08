/**
 * The phone's chat list hides every conversation the Super Agent owns, not only the ones still
 * running (owner 2026-12-08: "bu diğer chat gözükenler super'in sessionları olabilir ki onların
 * gözükmemesi lazım"). The rule is the wire's `childIds` (the record's children and its pruned
 * `formerChildren`, minus an adopted chat the Super ended), the same set the Mac's chat window
 * and the phone's History read; the Super row itself stays, and the owner's chats stay.
 */
import { describe, it, expect } from 'vitest';
import { homeRows } from '../../dashboard/src/components/sleepy/phoneHome.js';
import { phoneLiveChats } from '../../src/lib/super/phone-mirror.js';
import type { LiveChatWire, LiveChatsWire, SuperChatWire } from '../../dashboard/src/components/handsfree/macContract.js';
import type { StackTab } from '../../dashboard/src/components/sleepy/phoneStack.js';

const chat = (conversationId: string, vault = 'dc', title = conversationId): LiveChatWire => ({
  conversationId, vault, title, busy: false, state: 'idle', lastLine: `${title} line`, updatedAt: 1,
});
const tab = (id: string, claudeId: string): StackTab => ({
  id, paneId: 'p1', title: `tab ${id}`, claudeId, attention: false, info: { kind: 'ready', label: 'ready' } as StackTab['info'],
});
const superRow = (o: Partial<SuperChatWire> = {}): SuperChatWire => ({
  ...chat('sup'), live: true, jobs: [], runningIds: [], childIds: [], ...o,
});

describe('a Super child on the phone list', () => {
  it('an ended or pruned child is no row: neither a tab of this phone nor a chat the Mac still runs', () => {
    const live: LiveChatsWire = {
      chats: [chat('owner-chat'), chat('former-child')], draining: [],
      supers: [superRow({ runningIds: ['running-child'], childIds: ['running-child', 'ended-child', 'former-child'] })],
    };
    const rows = homeRows({
      vault: 'dc', projects: ['dc'], live,
      tabs: [tab('t1', 'ended-child'), tab('t2', 'running-child'), tab('t3', 'my-tab')],
    });
    const ids = rows.map((r) => (r.kind === 'super' ? 'SUPER' : r.row.kind === 'tab' ? r.row.id : r.row.id));
    expect(ids).toContain('SUPER');
    expect(ids).toContain('t3');
    expect(ids).toContain('owner-chat');
    expect(ids).not.toContain('t1');
    expect(ids).not.toContain('t2');
    expect(ids).not.toContain('former-child');
  });

  it('only the Super of THAT project hides its children; another project keeps a same-id chat', () => {
    const live: LiveChatsWire = {
      chats: [chat('x', 'other')], draining: [],
      supers: [superRow({ childIds: ['x'] })],
    };
    const rows = homeRows({ vault: 'dc', projects: ['dc', 'other'], live, tabs: [] });
    expect(rows.some((r) => r.kind === 'open' && r.row.id === 'x' && r.vault === 'other')).toBe(true);
  });

  it('an adopted chat the Super ended is the owner\'s again and lists; one it still runs does not', () => {
    const records = new Map([['dc', {
      session: 'sup', enabled: true, former: ['pruned'],
      children: [
        { id: 'adopted-ended', title: 'a', startedAt: 1, endedAt: 2, adopted: true },
        { id: 'adopted-live', title: 'b', startedAt: 1, adopted: true },
        { id: 'plain-ended', title: 'c', startedAt: 1, endedAt: 2 },
      ],
    }]]);
    const wire = phoneLiveChats([chat('sup'), chat('adopted-ended'), chat('plain-ended'), chat('pruned')], records);
    const live: LiveChatsWire = { chats: wire.chats, draining: [], supers: wire.supers };
    const rows = homeRows({ vault: 'dc', projects: ['dc'], live, tabs: [tab('t1', 'adopted-live')] });
    const ids = rows.filter((r) => r.kind === 'open').map((r) => r.row.id);
    expect(ids).toEqual(['adopted-ended']);
    expect(rows.filter((r) => r.kind === 'super')).toHaveLength(1);
  });

  it('a Mac that sends no childIds (older build) still hides the running children', () => {
    const old = { ...superRow({ runningIds: ['r'] }) } as Partial<SuperChatWire>;
    delete old.childIds;
    const rows = homeRows({ vault: 'dc', projects: ['dc'], live: { chats: [], draining: [], supers: [old as SuperChatWire] }, tabs: [tab('t1', 'r')] });
    expect(rows.some((r) => r.kind === 'open')).toBe(false);
  });
});
