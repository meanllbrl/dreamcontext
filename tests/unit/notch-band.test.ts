/**
 * The notch speaks like the Dynamic Island (owner chose "A: soru kartı", 2026-11-27; plan
 * centik-soru-dynamic r3): WHO + the action in the camera row, WHAT on up to two lines, WHERE
 * small and grey, always 440 px wide. A few one-liners stay a symmetric one-row band.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  BAND_MAX_W, CARD_W, LIST_W, askerWho, bandSpec, cardSpec, compactWidth, logosOf, peekFrameSize, peekShape, peekTone,
} from '../../dashboard/src/components/assistant/notchBand.js';
import type { PeekItem } from '../../dashboard/src/components/assistant/NotchPeek.js';
import type { Asker, AutomationPost, Handoff } from '../../dashboard/src/components/assistant/notchModel.js';

const post = (o: Partial<AutomationPost>): PeekItem => ({
  kind: 'post',
  post: {
    key: 'k', vault: 'dreamcontext', slug: 'darwin-gece', title: 'darwin-gece', hasPhoto: false, runId: 'r1', at: '2026-11-27T10:00:00Z',
    status: 'ok', textFrom: 'post', text: 'TIMEOUT: automation exceeded its 60-minute timeout', needsYou: false, asked: false, newestId: 'e1',
    ...o,
  },
});
const SUPER: Asker = { kind: 'super', name: 'Super', logo: true, logoStamp: 7 };
const ask = (kind: 'permission' | 'question', o: { text?: string; tool?: string; asker?: Asker; title?: string; vault?: string } = {}): PeekItem => ({
  kind,
  chat: {
    sessionId: 's1', vault: o.vault ?? 'tilki', since: 1000, title: o.title ?? '',
    ask: { id: 'a1', kind, tool: o.tool ?? (kind === 'permission' ? 'Bash' : 'AskUserQuestion'), text: o.text ?? 'npm test' },
    ...(o.asker ? { asker: o.asker } : {}),
  },
});

describe('peekShape: cards, a few one-row bands, the hover list', () => {
  it('maps each peek kind', () => {
    expect(peekShape(ask('permission'))).toBe('card');
    expect(peekShape(ask('question'))).toBe('card');
    expect(peekShape(post({}))).toBe('card');
    expect(peekShape({ kind: 'notice', notice: { id: 'n', kind: 'finished', at: 0, vault: 'tilki', sessionId: 's', mode: '', title: 'x', lastText: '' } })).toBe('card');
    expect(peekShape({ kind: 'progress', text: 'x', name: 'A', avatar: null })).toBe('band');
    expect(peekShape({ kind: 'notice', notice: { id: 'n', kind: 'app', at: 0, vault: 'v', slug: 'a', name: 'App', body: '' } })).toBe('band');
    expect(peekShape({ kind: 'summary', chats: [], handoffs: [] })).toBe('list');
  });
});

describe('cardSpec: every row of Decision 4', () => {
  it('the owner\'s case: a main-Super question shows the project face + "Super", the question, the project in full', () => {
    const q = 'Kampanya özeti hafta sonu da ekip kanalına gitsin mi, yoksa yalnız hafta içi mi?';
    const s = cardSpec(ask('question', { text: q, asker: SUPER, vault: 'acme-storefront-knowledge-base' }))!;
    expect(s).toMatchObject({
      tone: 'ask', action: 'answer', whatLines: 2, what: { text: q },
      who: { name: 'Super', ring: true, face: { kind: 'project', vault: 'acme-storefront-knowledge-base', logo: true, logoStamp: 7 } },
      where: { vault: 'acme-storefront-knowledge-base', since: 1000 },
    });
    expect(s.tool).toBeUndefined();
  });

  it('a member Super shows that member\'s photo and name; a plain chat "Claude"; no asker draws as a plain chat', () => {
    const m = cardSpec(ask('question', { asker: { kind: 'member', name: 'Doc', slug: 'darwin', hasPhoto: true } }))!;
    expect(m.who).toMatchObject({ name: 'Doc', face: { kind: 'member', slug: 'darwin', hasPhoto: true, vault: 'tilki' } });
    expect(cardSpec(ask('question', { asker: { kind: 'chat', name: 'Claude', logo: false } }))!.who).toMatchObject({ name: 'Claude', face: { kind: 'project', logo: false } });
    expect(cardSpec(ask('question'))!.who).toMatchObject({ name: 'Claude', face: { kind: 'project', vault: 'tilki', logo: false } });
  });

  it('an empty question falls back to the chat title, else "soru soruyor": never an empty WHAT', () => {
    expect(cardSpec(ask('question', { text: '  ', title: 'ajanda düzeni' }))!.what).toEqual({ text: 'ajanda düzeni' });
    expect(cardSpec(ask('question', { text: '' }))!.what).toEqual({ key: 'notch.card.asks', name: '' });
  });

  it('a Super permission held behind a question arrives as a question with the command as its text', () => {
    const s = cardSpec(ask('question', { text: 'rm -rf build', tool: 'Bash', asker: SUPER }))!;
    expect(s).toMatchObject({ action: 'answer', what: { text: 'rm -rf build' } });
  });

  it('a permission: the tool in the wing, the command in mono on 2 lines, the verb by tool, Reddet / İzin ver', () => {
    const s = cardSpec(ask('permission', { text: 'npm run test -- tests/unit/notch-band.test.ts' }))!;
    expect(s).toMatchObject({
      tone: 'ask', tool: 'Bash', mono: true, whatLines: 2, action: 'allow-deny',
      what: { text: 'npm run test -- tests/unit/notch-band.test.ts' }, where: { vault: 'tilki', verbKey: 'notch.card.wantsRun' },
    });
    expect(cardSpec(ask('permission', { tool: 'mcp__claude_ai_Notion__notion-create-pages', text: '{}' }))!.where.verbKey).toBe('notch.card.wantsPermission');
    // A tool with no command is the WHAT itself: its name is never said twice.
    const bare = cardSpec(ask('permission', { tool: 'mcp__acme__sync', text: '' }))!;
    expect(bare.tool).toBeUndefined();
    expect(bare.what).toEqual({ text: 'mcp__acme__sync' });
  });

  it('a finished chat: ✓ on the project face, "Claude" / Aç, its title on one line, project · bitti · time', () => {
    const s = cardSpec({ kind: 'notice', notice: { id: 'n', kind: 'finished', at: 5, vault: 'tilki', sessionId: 's', mode: '', title: 'Sepet ekranları yapıldı', lastText: 'a long reply' } }, new Map([['tilki', { logo: true }]]))!;
    expect(s).toMatchObject({
      tone: 'ok', action: 'open', whatLines: 1, what: { text: 'Sepet ekranları yapıldı' },
      who: { name: 'Claude', badge: 'ok', face: { kind: 'project', vault: 'tilki', logo: true } },
      where: { vault: 'tilki', verbKey: 'notch.card.done', since: 5 },
    });
  });

  it('a finished hand-off reads the same; a closed one says closed; a vault no ask row names still tries its logo, a known logo-less one gets the disc', () => {
    const h = { sessionId: 's', vault: 'tilki', activity: 'idle', startedAt: 0, endedAt: null, brief: '', lastText: '', ask: null } as Handoff;
    expect(cardSpec({ kind: 'finished', handoff: h })).toMatchObject({ tone: 'ok', action: 'open', who: { badge: 'ok', face: { logo: true } }, what: { key: 'notch.band.finished', name: 'tilki' } });
    expect(cardSpec({ kind: 'finished', handoff: h }, new Map([['tilki', { logo: false }]]))!.who.face).toMatchObject({ logo: false });
    expect(cardSpec({ kind: 'finished', handoff: { ...h, activity: 'gone', endedAt: 9 } })!.where.verbKey).toBe('notch.card.closed');
  });

  it('a stopped run: ✕ on the automation face, "Otomasyon", "<title> durdu", Retry only when it did not answer the owner', () => {
    expect(cardSpec(post({ status: 'failed' }))).toMatchObject({
      tone: 'fail', action: 'retry', whatLines: 1, what: { key: 'notch.band.stopped', name: 'darwin-gece' },
      who: { nameKey: 'notch.card.automation', badge: 'fail', face: { kind: 'automation', slug: 'darwin-gece' } },
    });
    expect(cardSpec(post({ status: 'timeout' }))!.action).toBe('retry');
    expect(cardSpec(post({ status: 'failed', asked: true }))!.action).toBe('open');
  });

  it('a reply to read: "Otomasyon" / Aç, "<title> cevap verdi"', () => {
    expect(cardSpec(post({ status: 'ok' }))).toMatchObject({ tone: 'neutral', action: 'open', what: { key: 'notch.band.replied', name: 'darwin-gece' }, who: { nameKey: 'notch.card.automation' } });
  });

  it('the one-row bands: an account limit (no button), an app notice (Open), the hover list has neither', () => {
    const account: PeekItem = { kind: 'notice', notice: { id: 'n', kind: 'account', at: 0, account: 'a', toAccount: null, window: 'weekly', until: null, exhausted: true, vault: null, sessionId: null } };
    expect(cardSpec(account)).toBeNull();
    expect(bandSpec(account)).toMatchObject({ tone: 'warn', mark: 'warn', action: null });
    expect(bandSpec({ kind: 'notice', notice: { id: 'n', kind: 'app', at: 0, vault: 'v', slug: 'a', name: 'App', body: '' } })).toMatchObject({ mark: 'app', action: 'open' });
    expect(bandSpec({ kind: 'summary', chats: [], handoffs: [] })).toBeNull();
    expect(cardSpec({ kind: 'summary', chats: [], handoffs: [] })).toBeNull();
    expect(peekTone(account)).toBe('warn');
    expect(peekTone(ask('question'))).toBe('ask');
  });

  it('a state never shows an empty face: every face names something to draw an initial from', () => {
    const items: PeekItem[] = [ask('question'), ask('permission', { text: '' }), post({}), post({ status: 'failed', title: '' })];
    for (const it of items) {
      const f = cardSpec(it)!.who.face;
      const label = f.kind === 'project' ? f.vault : f.title || f.slug;
      expect(label.length).toBeGreaterThan(0);
    }
  });
});

describe('askerWho and logosOf: the compact and the finished cards use the same faces', () => {
  it('askerWho: member → its photo, anything else → the project', () => {
    expect(askerWho('v', { kind: 'member', name: 'Doc', slug: 'darwin', hasPhoto: false }).face).toMatchObject({ kind: 'member', slug: 'darwin' });
    expect(askerWho('v', undefined)).toMatchObject({ name: 'Claude', face: { kind: 'project', vault: 'v', logo: false } });
  });

  it('logosOf: each vault\'s logo flags from its ask rows, a member row carries none', () => {
    const m = logosOf([
      { vault: 'a', asker: { kind: 'member', name: 'Doc', slug: 'darwin' } },
      { vault: 'a', asker: { kind: 'super', name: 'Super', logo: true, logoStamp: 3 } },
      { vault: 'b' },
    ]);
    expect(m.get('a')).toEqual({ logo: true, logoStamp: 3 });
    expect(m.has('b')).toBe(false);
  });
});

describe('peekFrameSize: the width never depends on the text', () => {
  const pill = { width: 200, height: 37 };

  it('a card is always 440 wide, as tall as it laid out', () => {
    expect(peekFrameSize('card', { width: 300, height: 103.2 }, pill)).toEqual({ width: CARD_W, height: 104 });
    expect(peekFrameSize('card', { width: 900, height: 85 }, pill)).toEqual({ width: 440, height: 85 });
  });

  it('a band is symmetric, at most a card, never narrower than the pill', () => {
    expect(BAND_MAX_W).toBe(440);
    expect(peekFrameSize('band', { width: 900, height: 37 }, pill).width).toBe(440);
    expect(peekFrameSize('band', { width: 120, height: 37 }, pill).width).toBe(200);
  });

  it('the compact is the housing plus two 44 px ears (288 on a 200 px housing)', () => {
    expect(compactWidth(200)).toBe(288);
    expect(compactWidth(24)).toBe(112);
  });

  it('the hover list still grows down out of the pill', () => {
    expect(peekFrameSize('list', { width: 300, height: 120 }, pill)).toEqual({ width: LIST_W, height: 157 });
  });
});

describe('notch.css: the card\'s grammar', () => {
  const css = readFileSync(new URL('../../dashboard/src/components/assistant/notch.css', import.meta.url), 'utf-8');

  it('hides the pill row (avatar, ears) whenever a card or band shows', () => {
    expect(css).toMatch(/\.dc-notch--band \.dc-notch__pill \{ visibility: hidden; \}/);
  });

  it('the card is 440 px, its camera row a grid around the housing; the band at most 440', () => {
    expect(css).toMatch(/\.dc-card \{[^}]*width: 440px/);
    expect(css).toMatch(/\.dc-card__row \{[^}]*grid-template-columns: minmax\(0, 1fr\) var\(--band-gap, 24px\) minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.dc-band \{[^}]*max-width: 440px/);
    expect(css).not.toMatch(/max-width: 560px/);
  });

  it('the WHAT wraps to two lines (an ellipsis only after the last), the WHERE ellipsizes', () => {
    expect(css).toMatch(/\.dc-card__what \{[^}]*-webkit-line-clamp: 2/);
    expect(css).toMatch(/\.dc-card__where \{[^}]*text-overflow: ellipsis/);
  });
});
