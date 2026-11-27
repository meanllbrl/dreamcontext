/**
 * C2 kinds (plan hafiza-en-iyi): each kind is a pure predicate on the case; a case carries every kind
 * that holds; a card answer is an owner turn, never `machine`. Fictional project acme-shop only.
 */
import { describe, expect, it } from 'vitest';
import { isCardAnswer, isFiller, isMachineRaw, isPhoneTurn, kindsOf, ownerText } from '../../scripts/memory-eval/bench/kinds.js';
import type { Case, ExpectFile } from '../../scripts/memory-eval/bench/schema.js';

type C = Omit<Case, 'sha' | 'kinds'>;
const base = (over: Partial<C> = {}): C => ({
  id: 'k1', half: 'train', vault: 'acme-shop', host: 'claude', surface: 'owner', at: '2026-11-10T09:00:00.000Z',
  session: 's1', turnIndex: 2, raw: 'how does the checkout flow work?', prior: [], env: 'owner',
  expect: { files: [], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } },
  evidence: [], headline: true, ...over,
});
const file = (over: Partial<ExpectFile> = {}): ExpectFile => ({ rel: 'knowledge/checkout.md', vault: 'acme-shop', grade: 2, source: 'trace', state: 'exact', deliveredLive: null, ...over });

describe('kinds', () => {
  it('always carries all, the surface and the host', () => {
    expect(kindsOf(base())).toEqual(expect.arrayContaining(['all', 'owner', 'claude', 'en']));
    expect(kindsOf(base({ host: 'codex', surface: 'child' }))).toEqual(expect.arrayContaining(['codex', 'child']));
  });

  it('reads the app headers', () => {
    expect(kindsOf(base({ raw: '[About agenda line note=n1 section=now]\nline: "Promo video"\n\nis it ready?' }))).toContain('agenda');
    expect(kindsOf(base({ raw: '[Reply to message ref=abc123 from=super]\nquote: "I can ship it"\n\nyes do it' }))).toContain('quote');
    expect(kindsOf(base({ raw: '[About task promo-video]\n\nwhere is it?' }))).toContain('task-ref');
    expect(kindsOf(base({ raw: '[About card @card:c1]\nquote: "Blue or green"\n\nblue' }))).toContain('card');
    expect(kindsOf(base({ raw: 'check the stock\n\n<owner-msg ref="a1b2c3" via="telegram"/>' }))).toContain('telegram');
    expect(kindsOf(base({ raw: '<voice-take id="v1">\nwhat did we decide on shipping' }))).toContain('voice');
  });

  it('a card answer is an owner turn with the card kind, never machine', () => {
    const raw = '[super answer] item=q1\nThe owner answered the child\'s question you escalated (child c1): "answer"="Use the blue theme" notes: "match the logo". Pass it on with `dreamcontext super answer`.';
    expect(isCardAnswer(raw)).toBe(true);
    expect(isMachineRaw(raw)).toBe(false);
    expect(ownerText(raw)).toBe('Use the blue theme match the logo');
    const k = kindsOf(base({ raw }));
    expect(k).toContain('card');
    expect(k).not.toContain('machine');
  });

  it('machine turns: a task notification, a Super event, an automation fire', () => {
    expect(isMachineRaw('<task-notification>\n<status>completed</status>\n</task-notification>')).toBe(true);
    expect(isMachineRaw('[super event] batch\nthree children finished')).toBe(true);
    expect(isMachineRaw('You are scheduled dreamcontext automation "acme-nightly"')).toBe(true);
    expect(isMachineRaw('what changed in the checkout?')).toBe(false);
    const k = kindsOf(base({ surface: 'machine', raw: '<task-notification>done</task-notification>', expect: { ...base().expect, never: { modelCall: true, peerFiles: true } } }));
    expect(k).toContain('machine');
    expect(k).not.toContain('short');
    expect(k).not.toContain('en');
  });

  it('short, entity and the phone-number turn', () => {
    expect(kindsOf(base({ raw: 'ok' }))).toContain('short');
    expect(isPhoneTurn('+1 202 555 0143')).toBe(true);
    // A number and a short ask is still a phone-subject turn (at most six other words); a long sentence is not.
    expect(isPhoneTurn('+1 202 555 0143\nkontrol eder misin')).toBe(true);
    expect(isPhoneTurn('call +1 202 555 0143 tomorrow about the parcel')).toBe(true);
    expect(isPhoneTurn('please call +1 202 555 0143 tomorrow morning about the late parcel')).toBe(false);
    expect(kindsOf(base({ raw: '+1 202 555 0143\nkontrol eder misin' }))).toContain('entity');
    expect(kindsOf(base({ raw: 'please call +1 202 555 0143 tomorrow morning about the late parcel and the refund' }))).not.toContain('entity');
    // Numbers on two lines are not joined into one.
    expect(isPhoneTurn('order 12345\n67890 boxes')).toBe(false);
    expect(kindsOf(base({ raw: '+1 202 555 0143' }))).toContain('entity');
    expect(kindsOf(base({ raw: 'what about Kerem' }))).toContain('entity');
    expect(kindsOf(base({ raw: 'how does the checkout flow work today for every customer?' }))).not.toContain('entity');
  });

  it('languages: tr with Turkish letters, tr-ascii without, en', () => {
    expect(kindsOf(base({ raw: 'ödeme akışını nasıl değiştirdik bunu bir kontrol et' }))).toEqual(expect.arrayContaining(['tr']));
    const ascii = kindsOf(base({ raw: 'odeme akisini nasil degistirdik bunu bir kontrol et' }));
    expect(ascii).toEqual(expect.arrayContaining(['tr', 'tr-ascii']));
    expect(ascii).not.toContain('en');
    expect(kindsOf(base({ raw: 'what is the refund policy for late parcels' }))).toContain('en');
  });

  it('expectation kinds: skill, rule, silence, peer, agent-search', () => {
    expect(kindsOf(base({ expect: { ...base().expect, skills: [{ name: 'acme-deploy', source: 'trace' }] } }))).toContain('skill');
    expect(kindsOf(base({ expect: { ...base().expect, rules: [{ id: 'r1', source: 'incident' }] } }))).toContain('rule');
    expect(kindsOf(base({ raw: 'ok', expect: { ...base().expect, silence: true } }))).toContain('silence');
    expect(kindsOf(base({ expect: { ...base().expect, files: [file({ vault: 'acme-app' })] } }))).toContain('peer');
    expect(kindsOf(base({ raw: 'what does acme-app say about refunds' }), { peerNames: ['acme-app'] })).toContain('peer');
    expect(kindsOf(base({ raw: 'what does acme say about refunds' }), { peerNames: ['acme-app'] })).not.toContain('peer');
    expect(kindsOf(base({ evidence: [{ source: 'trace', kind: 'agent-search', ref: 'x' }] }))).toContain('agent-search');
  });

  it('picture and long-session come from the context or the turn', () => {
    expect(kindsOf(base(), { images: true })).toContain('picture');
    expect(kindsOf(base({ raw: '[Image #1] what is wrong here' }))).toContain('picture');
    expect(kindsOf(base({ turnIndex: 30 }))).toContain('long-session');
    expect(kindsOf(base(), { sessionStartedAt: '2026-11-08T08:00:00.000Z' })).toContain('long-session');
    expect(kindsOf(base({ turnIndex: 3 }), { sessionStartedAt: '2026-11-10T08:00:00.000Z' })).not.toContain('long-session');
  });

  it('fillers', () => {
    for (const f of ['ok', 'Tamam.', 'devam et', 'thanks!', '👍']) expect(isFiller(f), f).toBe(true);
    for (const f of ['ok but change the colour', 'thanks for the summary, let\'s pause here', '']) expect(isFiller(f), f).toBe(false);
  });
});
