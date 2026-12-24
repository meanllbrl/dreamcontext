/**
 * The phone's All list (plan pwa-liquid-glass C2, D6, D7, D11): newest activity first across every
 * chosen project, a tab matched to a Mac live chat takes its time and last line, members are chats
 * (on All and on their project tab), undated rows after every dated one, the strip's waiting counts
 * and the header search.
 */
import { describe, expect, it } from 'vitest';
import {
  activityRows, homeRows, memberName, phoneRowNote, phoneRowTitle, projectWaiting, rowsOf, searchRows, type PhoneRow,
} from '../../dashboard/src/components/sleepy/phoneHome.js';
import type { LiveChatWire, LiveChatsWire } from '../../dashboard/src/components/handsfree/macContract.js';
import type { StackTab } from '../../dashboard/src/components/sleepy/phoneStack.js';
import { memberAgentName, superAgentName } from '../../dashboard/src/lib/agentName.js';

const live = (conversationId: string, vault: string, state: LiveChatWire['state'], updatedAt: number | null, lastLine = `${conversationId} line`): LiveChatWire => ({
  conversationId, vault, title: conversationId, busy: state === 'working', state, lastLine, updatedAt,
});
const tab = (id: string, claudeId: string | undefined, kind = 'ready'): StackTab => ({
  id, paneId: 'p1', title: `tab ${id}`, ...(claudeId ? { claudeId } : {}), attention: false, info: { kind, label: kind } as StackTab['info'],
});

const keys = (rows: readonly PhoneRow[]) => rows.map((r) => r.key);

describe('activityRows (D6)', () => {
  const LIVE: LiveChatsWire = {
    chats: [
      live('a-old', 'acme', 'idle', 100),
      live('b-new', 'beta', 'working', 900),
      live('a-held', 'acme', 'idle', 500, 'what the Mac said last'),
    ],
    draining: [],
  };
  const base = homeRows({ vault: 'acme', tabs: [tab('t1', 'a-held'), tab('t2', undefined)], projects: ['acme', 'beta'], live: LIVE });

  it('newest activity first across projects; a tab holding a Mac chat takes its time and last line', () => {
    const rows = activityRows(base, LIVE);
    expect(keys(rows)).toEqual(['beta:mac:b-new', 'acme:tab:t1', 'acme:mac:a-old', 'acme:tab:t2']);
    const held = rows.find((r) => r.key === 'acme:tab:t1')!;
    expect(held.updatedAt).toBe(500);
    expect(held.line).toBe('what the Mac said last');
    expect(held.title).toBe('tab t1');
  });

  it('an untitled tab holding a Mac chat says that chat\'s title', () => {
    const rows = homeRows({ vault: 'acme', tabs: [{ ...tab('t1', 'a-held'), title: '' }], projects: ['acme'], live: LIVE });
    const held = activityRows(rows, LIVE).find((r) => r.key === 'acme:tab:t1')!;
    expect(held.title).toBe('a-held');
  });

  it('a row with no time anywhere sorts after every dated row, in its old order', () => {
    const undated = homeRows({ vault: 'acme', tabs: [tab('x', undefined), tab('y', undefined)], projects: ['acme'], live: { chats: [live('d', 'acme', 'idle', 5)], draining: [] } });
    expect(keys(activityRows(undated, { chats: [live('d', 'acme', 'idle', 5)] }))).toEqual(['acme:mac:d', 'acme:tab:x', 'acme:tab:y']);
  });

  it('ties keep their old order', () => {
    const tie: LiveChatsWire = { chats: [live('p', 'acme', 'idle', 7), live('q', 'acme', 'idle', 7)], draining: [] };
    const rows = homeRows({ vault: 'acme', tabs: [], projects: ['acme'], live: tie });
    expect(keys(activityRows(rows, tie))).toEqual(keys(rows));
  });

  it('a chat closed on the Mac (gone from the read) leaves the held tab undated, never dropped', () => {
    const gone = activityRows(base, { chats: [] });
    expect(gone.find((r) => r.key === 'acme:tab:t1')?.updatedAt).toBeNull();
  });

  it('members are chats: on All and on their project tab, dated by lastAt, with unread', () => {
    const rows = activityRows(base, LIVE, [{
      vault: 'beta',
      members: [
        { slug: 'pr-lead', title: 'Conor', lastAt: 1000, lastLine: 'Draft is ready', unread: 2, asking: true },
        { slug: 'off-one', enabled: false, lastAt: 2000 },
        { slug: 'super-only', superOnly: true, lastAt: 0 },
      ],
    }]);
    expect(rows[0]).toMatchObject({ kind: 'member', vault: 'beta', name: 'Conor', unread: 2, state: 'asking', section: 'waiting', line: 'Draft is ready' });
    expect(rows.some((r) => r.key.includes('off-one') || r.key.includes('super-only'))).toBe(false);
    expect(keys(rowsOf(rows, 'beta'))).toEqual(['member:beta:pr-lead', 'beta:mac:b-new']);
    expect(rowsOf(rows, null).length).toBe(rows.length);
  });

  it('a member with no roster name shows its slug as words', () => {
    expect(memberName({ slug: 'growth-lead' })).toBe('Growth lead');
  });
});

describe('projectWaiting (D7)', () => {
  it('counts each project\'s rows waiting on the owner; zero is absent', () => {
    const L: LiveChatsWire = { chats: [live('a', 'acme', 'asking', 1), live('b', 'beta', 'idle', 2)], draining: [] };
    const rows = activityRows(homeRows({ vault: 'acme', tabs: [], projects: ['acme', 'beta'], live: L }), L,
      [{ vault: 'acme', members: [{ slug: 'm', asking: true, lastAt: 3 }] }]);
    expect(projectWaiting(rows)).toEqual({ acme: 2 });
  });
});

describe('searchRows (D11)', () => {
  const L: LiveChatsWire = { chats: [live('İstanbul plan', 'acme', 'idle', 2, 'fiyat sayfası'), live('other', 'beta', 'idle', 1)], draining: [] };
  const rows = activityRows(homeRows({ vault: 'acme', tabs: [], projects: ['acme', 'beta'], live: L }), L);

  it('every word must appear, Turkish-folded, across title, last line and project', () => {
    expect(keys(searchRows(rows, 'istanbul FİYAT'))).toEqual(['acme:mac:İstanbul plan']);
    expect(keys(searchRows(rows, 'beta'))).toEqual(['beta:mac:other']);
    expect(searchRows(rows, 'nothing-like-this')).toEqual([]);
  });

  it('an empty query keeps every row', () => {
    expect(searchRows(rows, '  ').length).toBe(rows.length);
  });
});

describe('the project\'s main agent is named by its project (owner 2026-12-13, lib/agentName.ts)', () => {
  const superRow = { key: 'super:lantern', vault: 'lantern', section: 'idle', title: '', line: 'Release notes are ready', updatedAt: 1, kind: 'super', row: { conversationId: 's1', vault: 'lantern', live: true } } as unknown as PhoneRow;
  it('its row is titled with the project, never "Super Agent"', () => {
    expect(phoneRowTitle(superRow)).toBe('lantern');
    expect(superAgentName('  ')).toBe('dreamcontext');
    expect(memberAgentName('  ', 'rota')).toBe('rota');
  });
  it('search finds it by the project\'s name', () => {
    expect(keys(searchRows([superRow], 'lantern'))).toEqual(['super:lantern']);
    expect(searchRows([superRow], 'super')).toEqual([]);
  });
});

describe('no row is a name alone (2026-12-23)', () => {
  const tails = { 'esen-hoca': { lastLine: 'Ders ekleme düzeldi.', updatedAt: 700 }, fresh: { lastLine: null, updatedAt: null } };
  const liveNow: LiveChatsWire = { chats: [live('running', 'pusula', 'idle', 900), live('older', 'pusula', 'idle', 100)], draining: [], tails };
  const rowsOfPusula = (l: LiveChatsWire, tabs: StackTab[], members: Parameters<typeof activityRows>[2] = []) =>
    activityRows(homeRows({ vault: 'pusula', tabs, projects: ['pusula'], live: l }), l, members);

  it('an open tab the Mac does not run takes its transcript\'s last line and time, and its place', () => {
    const rows = rowsOfPusula(liveNow, [tab('t1', 'esen-hoca')]);
    expect(keys(rows)).toEqual(['pusula:mac:running', 'pusula:tab:t1', 'pusula:mac:older']);
    expect(rows[1]).toMatchObject({ line: 'Ders ekleme düzeldi.', updatedAt: 700 });
    expect(phoneRowNote(rows[1], liveNow)).toBeNull();
  });

  it('once the Mac runs it, the running chat\'s own line wins', () => {
    const l = { ...liveNow, chats: [live('esen-hoca', 'pusula', 'working', 950, 'now')] };
    expect(rowsOfPusula(l, [tab('t1', 'esen-hoca')])[0]).toMatchObject({ line: 'now', updatedAt: 950 });
  });

  it('a member he never talked to: its routine\'s last run and time, else the quiet line', () => {
    const rows = rowsOfPusula(liveNow, [], [{ vault: 'pusula', members: [
      { slug: 'deneme', lastAt: 0 }, { slug: 'paddle', lastAt: 0, lastRun: { at: 800, ok: true } },
      { slug: 'broken', lastAt: 0, lastRun: { at: 750, ok: false } }, { slug: 'pam', lastAt: 600, lastLine: 'Metin uygunsa yaz.', lastRun: { at: 990, ok: true } },
    ] }]);
    const by = (slug: string) => rows.find((r) => r.key === `member:pusula:${slug}`)!;
    expect(by('paddle').updatedAt).toBe(800);
    expect(phoneRowNote(by('paddle'), liveNow)).toBe('run-finished');
    expect(phoneRowNote(by('broken'), liveNow)).toBe('run-failed');
    expect(phoneRowNote(by('deneme'), liveNow)).toBe('none');
    expect(by('pam').updatedAt).toBe(600);
    expect(phoneRowNote(by('pam'), liveNow)).toBeNull();
    expect(rows[rows.length - 1].key).toBe('member:pusula:deneme');
  });

  it('a tab with nothing said yet says so; one an older Mac says nothing of claims nothing', () => {
    const [fresh] = rowsOfPusula({ chats: [], draining: [], tails }, [tab('t1', 'fresh')]);
    expect(phoneRowNote(fresh, liveNow)).toBe('none');
    const [unknown] = rowsOfPusula({ chats: [], draining: [] }, [tab('t1', 'esen-hoca')]);
    expect(phoneRowNote(unknown, { })).toBeNull();
    // A new chat the Mac runs, nothing sent yet; the same row from an older Mac claims nothing.
    const l: LiveChatsWire = { chats: [live('just-opened', 'pusula', 'idle', null, '')], draining: [], tails: {} };
    for (const tabs of [[tab('t1', 'just-opened')], []]) {
      const [opened] = rowsOfPusula(l, tabs);
      expect(phoneRowNote(opened, l)).toBe('none');
      expect(phoneRowNote(opened, { chats: l.chats })).toBeNull();
    }
    const [working] = rowsOfPusula({ chats: [], draining: [] }, [tab('t1', undefined, 'working')]);
    expect(phoneRowNote(working, liveNow)).toBeNull();
  });
});
