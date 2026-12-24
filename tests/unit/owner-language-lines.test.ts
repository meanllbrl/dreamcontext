/**
 * What the OWNER reads on Telegram follows his language: a Turkish owner today's words, an English
 * one English, an unknown one English. A press means what its card showed, whatever his language
 * is by then: it goes by its place, never by its label.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { ownerLangOf, setLiveOwnerLanguage } from '../../src/lib/super/owner-lang.js';
import { SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { langOf } from '../../src/server/rooms/owner-lang.js';
import { both, isLine } from '../../src/lib/telegram/both.js';
import { posesAsSystem } from '../../src/lib/telegram/urls.js';
import { permissionHtml, statusLineHtml } from '../../src/lib/telegram/system-lines.js';
import { formatAskQuestionHtml } from '../../src/lib/telegram/ask-format.js';
import { allowRows } from '../../src/server/telegram/asks.js';
import { pickLine, sizeLine } from '../../src/server/telegram/member-picks.js';
import { appCardIn } from '../../src/lib/apps/share/app-card-words.js';
import { openAppRequest, resetAppRequests, appRequestStatus, type ActionPlan } from '../../src/lib/apps/share/app-request.js';
import { resetAppGrants } from '../../src/lib/apps/share/app-grant.js';
import { APP_LINES, resetTelegramAppRequests, wireTelegramAppRequests, type AppRequestHub } from '../../src/server/telegram/app-requests.js';
import { learnDrop, learnEdit, learnUndo, type LearnContext } from '../../src/cli/commands/learn.js';
import { amendedReceipt } from '../../src/cli/commands/agents.js';
import { newEventId, newRuleId, personalStoreRef, writeStore } from '../../src/lib/rules-store.js';
import { TelegramHub, type ActiveBinding } from '../../src/server/telegram/hub.js';
import { ownerLanguageRule } from '../../src/lib/super/owner-language-rule.js';
import { turkishRule } from '../helpers/owner-rule.js';
import { GRANT_WHY, grantLineIn } from '../../src/lib/grants/words.js';
import { notCheckedLine } from '../../src/lib/super/inbox.js';
import { endedBody } from '../../src/lib/handsfree/mac/session.js';
import { HF_MAC } from '../../src/lib/handsfree/mac/words.js';
import { handsfreeLine, phoneLine } from '../../src/cli/commands/handsfree-mac.js';
import type { ButtonRecord } from '../../src/lib/telegram/contract.js';
import type { RoomLang } from '../../src/lib/telegram/room-lines.js';

const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;

describe('his language is picked in one place', () => {
  let root: string; let home: string; let oldHome: string | undefined;
  const says = (ownerLanguage?: 'Turkish' | 'English') => {
    mkdirSync(dirname(join(root, SUPER_STATE_REL)), { recursive: true });
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), ...(ownerLanguage ? { ownerLanguage } : {}) }));
  };
  beforeEach(() => {
    root = join(mkdtempSync(join(tmpdir(), 'owner-lang-')), '_dream_context');
    home = mkdtempSync(join(tmpdir(), 'owner-lang-home-'));
    oldHome = process.env.HOME; process.env.HOME = home; // no language rule of the Mac that runs this
    setLiveOwnerLanguage(null);
  });
  afterEach(() => {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    rmSync(home, { recursive: true, force: true }); rmSync(dirname(root), { recursive: true, force: true });
  });

  it('Turkish, English, and English when nothing is known', () => {
    expect(ownerLangOf({ root, id: 'main' })).toBe('en');
    says(); expect(ownerLangOf({ root, id: 'main' })).toBe('en');
    says('Turkish'); expect(ownerLangOf({ root, id: 'main' })).toBe('tr');
    says('English'); expect(ownerLangOf({ root, id: 'main' })).toBe('en');
    expect(ownerLangOf(null)).toBe('en');
  });

  it('the receipts of undo, drop, edit and a change a member made to itself speak it', () => {
    const at = '2026-11-02T09:00:00.000Z'; const text = 'Run the linter before every push';
    const seed = (status: 'active' | 'proposed' = 'active'): string => {
      const id = newRuleId();
      writeStore(personalStoreRef(home), { version: 1, rules: [{ id, scope: 'me', created: { at, by: 'owner', person: '' }, events: [{ eid: newEventId(), at, op: 'create', by: 'owner', conversation: 'c1', status, headline: text, text, quotes: [{ text: 'run the linter first', turn: 't1', via: 'composer', occasion: 'o1' }] }] }] });
      return id;
    };
    const ctx: LearnContext = { contextRoot: root, home, env: {} };
    const lines = (): string[] => {
      const change = (waits?: true) => amendedReceipt(root, 'nobody', { changes: [{ before: 'a', after: '' }], ...(waits ? { waits } : {}) });
      return [learnUndo(seed(), ctx).lines[1], learnDrop(seed('proposed'), ctx).lines[1], learnEdit(seed(), { when: 'on Fridays' }, ctx).lines[1], change(), change(true)];
    };
    says('Turkish');
    expect(lines()).toEqual([`Geri alındı: "${text}"`, `Atıldı: "${text}"`, `Güncellendi: "${text}" · ne zaman geçerli olduğu değişti`,
      'Talimatım güncellendi: "bir satır çıkarıldı" · bu projede · yanlışsa "geri al" de', 'Talimat değişikliği onayını bekliyor: "bir satır çıkarıldı" · bu projede · kartı onaylarsan geçerli olur']);
    for (const l of ['English', undefined] as const) {
      says(l);
      expect(lines()).toEqual([`Undone: "${text}"`, `Dropped: "${text}"`, `Updated: "${text}" · changed: when it applies`,
        'My instructions were updated: "a line was removed" · in this project · if it is wrong, say "undo"', 'A change to my instructions waits for your approval: "a line was removed" · in this project · it applies once you approve the card']);
    }
  });

  it('no project at hand: his own language rule speaks', () => {
    turkishRule(home);
    expect(ownerLanguageRule(null)).toBe('Turkish');
    expect(ownerLangOf(null)).toBe('tr');
    expect(langOf({ target: 'galileo', contextRoot: null } as unknown as ActiveBinding)).toBe('tr');
  });

  it('a bot whose project is gone speaks the language another project of his knows', () => {
    says('Turkish');
    const hub = new TelegramHub({ home, vaults: () => [{ name: 'acme', contextRoot: root }] });
    expect(hub.anyLang()).toBe('tr');
    const none = new TelegramHub({ home, vaults: () => [] });
    expect(none.anyLang()).toBe('en');
  });

  it("a member's bot takes the project's language", () => {
    says('Turkish');
    expect(langOf({ target: 'galileo', contextRoot: root } as unknown as ActiveBinding)).toBe('tr');
    expect(langOf({ target: 'galileo', contextRoot: null } as unknown as ActiveBinding)).toBe('en');
  });
});

describe('the cards and lines in each language', () => {
  it('a command permission', () => {
    expect(permissionHtml('Bash', 'npm test', 'Ödeme testleri', 'en')).toContain('<pre>npm test</pre>');
    expect(permissionHtml('Bash', 'npm test', 'Ödeme testleri', 'en')).toContain('<i>Ödeme testleri</i>'); // his job's name as written
    expect(permissionHtml('Bash', 'npm test', undefined, 'en')).not.toMatch(TURKISH);
    const tr = allowRows(['once', 'job', 'member'], 'Rota Planner', 'deny', 'tr');
    const en = allowRows(['once', 'job', 'member'], 'Rota Planner', 'deny', 'en');
    expect(tr.rows.flat()).toEqual(['İzin ver (bir kez)', 'Bu iş için hep', 'Rota Planner için hep', 'Reddet']);
    expect(en.rows.flat().join(' ')).not.toMatch(TURKISH);
    // A press is the button's place: both languages carry the same choices in the same places.
    expect(en.choices).toEqual(tr.choices);
    expect(en.rows.map((r) => r.length)).toEqual(tr.rows.map((r) => r.length));
    expect(pickLine({ ok: true, outcome: 'allowed' }, sizeLine('once', 'en'), 'en')).not.toMatch(TURKISH);
  });

  it('a question: its frame in his language, the asker\'s words as written', () => {
    const q = { question: 'Hangi renk?', description: 'Uzun açıklama.', options: [{ label: 'Yeşil' }] };
    const words = (html: string) => html.replace('Hangi renk?', '').replace('Uzun açıklama.', '').replace('Yeşil', '');
    expect(formatAskQuestionHtml(q, { lang: 'en' })).toContain('Hangi renk?');
    expect(words(formatAskQuestionHtml(q, { lang: 'en' }))).not.toMatch(TURKISH);
    expect(formatAskQuestionHtml({ question: '' }, { lang: 'tr' })).toContain('Bir sorum var');
    expect(formatAskQuestionHtml({ question: '' }, { lang: 'en' })).toContain('I have a question');
  });

  it('a job\'s status line', () => {
    expect(statusLineHtml('done', 'Paywall', undefined, 'tr')).toBe('✅ <i>Paywall</i> · bitti');
    expect(statusLineHtml('done', 'Paywall', undefined, 'en')).not.toContain('bitti');
  });
});

describe('an app request', () => {
  const said: Record<'lang', RoomLang> = { lang: 'tr' };
  const AB = { key: 'k', projectName: 'Yayinci', lang: () => said.lang } as unknown as ActiveBinding;
  const plan = (): ActionPlan => ({
    vault: 'yayinci', projectRoot: '/p', key: 'tahmin', appName: 'Tahmin', title: 'Herkese açık yayınla',
    lines: [{ label: 'Görünürlük', value: 'Herkese açık', tone: 'bad' }, { label: 'Ne değişti', value: 'Yeni ekran' }],
    warn: 'Herkese açık yayın geri alınamaz.',
    body: { action: 'publish', slug: 'tahmin', visibility: 'public', target: 'yayinci/tahmin-app', repoName: null, invite: [], approvals: [], note: null, catalog: true, digest: 'd', date: '2026-11-09', login: 'yayinci' },
  });
  function fakeHub() {
    const sent: { html: string; labels: string[][]; rec: Partial<ButtonRecord>; data?: Record<string, unknown> }[] = [];
    const h = {
      sent, awayFlushers: new Set<(ab: ActiveBinding) => Promise<void>>(), extraButton: null as AppRequestHub['extraButton'],
      superBindingOfVault: () => AB, ownerAway: () => true,
      async sendButtons(_ab: ActiveBinding, html: string, labels: string[][], rec: Partial<ButtonRecord>, data?: Record<string, unknown>) { sent.push({ html, labels, rec, data }); return 'id'; },
      tap: (idx: number) => h.extraButton!(AB, { id: 'x', botId: 1, chatId: 1, messageId: 1, textHash: '', options: 2, kind: sent[0].rec.kind as ButtonRecord['kind'], singleUse: true, data: sent[0].data }, idx),
    };
    return h;
  }
  let off: (() => void) | null = null;
  beforeEach(() => { said.lang = 'tr'; resetAppRequests(); resetAppGrants(); resetTelegramAppRequests(); });
  afterEach(() => { off?.(); off = null; resetAppRequests(); });

  it('an English owner reads it in English, with the note as it was written', async () => {
    said.lang = 'en';
    const hub = fakeHub();
    off = wireTelegramAppRequests(hub as unknown as AppRequestHub);
    openAppRequest({ plan: plan(), stillFresh: async () => true });
    await new Promise((r) => setImmediate(r));
    expect(hub.sent[0].labels).toEqual([['Approve', 'Reject']]);
    expect(hub.sent[0].html).toContain('What changed: Yeni ekran');
    expect(hub.sent[0].html).toContain('A public publish cannot be undone.');
    expect(hub.sent[0].html).not.toMatch(TURKISH);
  });

  it('a card sent in Turkish keeps its meaning after his language changed', async () => {
    const hub = fakeHub();
    off = wireTelegramAppRequests(hub as unknown as AppRequestHub);
    const r = openAppRequest({ plan: plan(), stillFresh: async () => true });
    await new Promise((res) => setImmediate(res));
    expect(hub.sent[0].labels).toEqual([['Onayla', 'Reddet']]);
    said.lang = 'en';
    expect(await hub.tap(1)).toBe(APP_LINES.en.rejected);
    expect(appRequestStatus(r.id).state).toBe('rejected');
  });

  it("every fixed Turkish word of a plan (app-plan.ts) has its English", () => {
    const file = join(__dirname, '..', '..', 'src', 'lib', 'apps', 'share', 'app-plan.ts');
    const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    /** The sentences an expression can end as; a filled-in part becomes a figure. */
    const texts = (e: ts.Expression): string[] => {
      if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
      if (ts.isParenthesizedExpression(e)) return texts(e.expression);
      if (ts.isConditionalExpression(e)) return [...texts(e.whenTrue), ...texts(e.whenFalse)];
      if (ts.isTemplateExpression(e)) {
        return [e.head.text + e.templateSpans.map((s) => (s.expression.getText() === 'UNKNOWN_INVITER_TR' ? 'tanımadığın bir GitHub hesabı' : /publisherSince/.test(s.expression.getText()) ? '2024' : '7') + s.literal.text).join('')];
      }
      return [];
    };
    const hits = { title: 0, warn: 0, label: 0, value: 0 };
    const missing: string[] = [];
    const base = { action: 'install' as const, appName: 'x', vault: 'v', hash: 'h' };
    const visit = (n: ts.Node): void => {
      if (ts.isObjectLiteralExpression(n)) {
        const get = (k: string) => n.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === k)?.initializer;
        for (const k of ['title', 'warn'] as const) for (const t of get(k) ? texts(get(k)!) : []) {
          hits[k]++;
          const out = appCardIn({ ...base, title: '', lines: [], [k]: t }, 'en')[k];
          if (out === t) missing.push(`${k}: ${t}`);
        }
        const label = get('label'); const value = get('value');
        if (label && value) for (const l of texts(label)) {
          hits.label++;
          if (appCardIn({ ...base, title: '', lines: [{ label: l, value: '' }] }, 'en').lines[0].label === l) missing.push(`label: ${l}`);
          // The licence's words stand in their own table (`tr:`).
          const vals = l === 'Lisans' ? [...src.text.matchAll(/ tr: '([^']+)'/g)].map((m) => m[1]).concat(texts(value)) : texts(value);
          for (const v of vals.filter((x) => /\p{L}{2,}/u.test(x.replace(/\b(?:KB|PNG|JPEG)\b/g, '')))) {
            hits.value++;
            if (appCardIn({ ...base, title: '', lines: [{ label: l, value: v }] }, 'en').lines[0].value === v) missing.push(`${l}: ${v}`);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
    expect(missing).toEqual([]);
    // The reading itself works: it saw the plan's words.
    expect(hits.title).toBeGreaterThan(5); expect(hits.label).toBeGreaterThan(25); expect(hits.value).toBeGreaterThan(10); expect(hits.warn).toBeGreaterThan(1);
  });
});

describe('the lines beside the cards', () => {
  it('why a call is once only, and what an always-choice does not check, in his language', () => {
    for (const k of Object.keys(GRANT_WHY.en) as (keyof typeof GRANT_WHY.en)[]) {
      expect(grantLineIn(GRANT_WHY.en[k], 'tr'), k).toBe(GRANT_WHY.tr[k]);
      expect(grantLineIn(GRANT_WHY.en[k], 'en'), k).toBe(GRANT_WHY.en[k]);
    }
    expect(grantLineIn(notCheckedLine('/p/tools/a.mjs', ['/p']), 'tr')).toBe('Her argümanla. tools/ klasöründen yüklediği şeyler denetlenmedi.');
    expect(grantLineIn(notCheckedLine('/p/a.mjs', ['/p']), 'tr')).toBe('Her argümanla. Projeden yüklediği şeyler denetlenmedi.');
    expect(grantLineIn('something else', 'tr')).toBe('something else');
  });

  it('hands-free: the end banner and the terminal lines', () => {
    const tr = endedBody(HF_MAC.tr.closedWhileOn, { revoked: true, powerRestored: false }, 'tr');
    expect(tr).toBe('Mac modu açıkken dreamcontext kapandı. Bütün telefonların oturumu kapatıldı. Ama uyku henüz serbest bırakılamadı: dreamcontext bir sonraki açılışında yeniden dener.');
    expect(phoneLine({ phone: undefined } as never, 'tr')).toBe('Telefon: bağlı değil');
    expect(handsfreeLine({ phase: 'on' }, 'tr')).toBe('Eller serbest: açık');
    expect(handsfreeLine({ phase: 'off' }, 'en')).toBe('Hands-free: off');
  });

  it("a bot's command menu is set again each time his language changes, also back", async () => {
    let lang: RoomLang = 'tr';
    const sent: string[] = [];
    const home = mkdtempSync(join(tmpdir(), 'owner-lang-bot-'));
    const hub = new TelegramHub({ home, vaults: () => [] });
    const ab = {
      key: 'k', target: 'super', scope: 's', contextRoot: null, projectName: 'p', lang: () => lang,
      binding: { botId: 1, botUsername: 'b', token: 't' },
      transport: { setMyCommands: async (c: readonly { description: string }[]) => { sent.push(c[0].description); }, call: async () => ({}), upload: async () => ({}) },
    } as unknown as ActiveBinding;
    hub.active.set('k' as never, ab);
    try {
      await hub.syncProfile(ab);
      for (const next of ['en', 'tr'] as const) {
        lang = next;
        hub.syncProfileLanguages();
        await hub.syncProfile(ab);
      }
      hub.syncProfileLanguages();
      expect(sent).toHaveLength(3);
      expect(sent[2]).toBe(sent[0]);
      expect(sent[1]).not.toBe(sent[0]);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe('small guards', () => {
  it('a line is told apart in either language', () => {
    const T = both({ tr: { stale: 'Zaten cevaplandı', other: 'x' }, en: { stale: 'Already answered', other: 'y' } });
    expect(isLine(T, 'stale', 'Zaten cevaplandı')).toBe(true);
    expect(isLine(T, 'stale', 'Already answered')).toBe(true);
    expect(isLine(T, 'stale', 'x')).toBe(false);
  });

  it("an agent's link may not carry a label of the hub's own buttons, in either language", () => {
    for (const l of ['Şifreyi gir', 'Enter the password', 'APPROVE THIS', 'Onayla', '🔐 Allow', 'deny', 'Run']) expect(posesAsSystem(l), l).toBe(true);
    for (const l of ['Run report', 'Send feedback form', 'Docs', 'Undo history guide', 'Rapor']) expect(posesAsSystem(l), l).toBe(false);
  });
});
