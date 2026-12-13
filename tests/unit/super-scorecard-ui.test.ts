/**
 * The Super's Scorecard in the window (plan super-yildiz D8, D9, C7):
 *  - the full card for subject `super` has no "What good looks like" and no goal (his lasting
 *    rules live in `learn`), a lesson held against one of his rules quotes that rule, and one that
 *    only repeats a rule reads "Already one of your rules, nothing added." with no Use it or Undo;
 *  - a member's card is unchanged (criteria and goal add still there);
 *  - the head chip with an opener opens the card, not its ratings list;
 *  - the phone's Stage tab: main's sheet lists the Scorecard first and opens it in place;
 *  - main's stage keeps the Super's Scorecard alone, in Others (the window's mirror of the store).
 *
 * Rendered to static markup with the dashboard's own React, its English I18n and a seeded query
 * cache (no network).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import type { ScorecardData, ScoreRun } from '../../dashboard/src/lib/scorecardModel.js';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}), post: async () => ({}) }),
  useVaultId: () => 'v',
  useVault: () => ({ id: 'v' }),
}));
vi.mock('../../dashboard/src/components/aiteam/RunDocumentTile.js', () => ({ RunDocumentTile: () => null }));

const { ScorecardCard } = await import('../../dashboard/src/components/sleepy/super/ScorecardCard.js');
const { SuperScoreEntry, SuperScoreInPlace, scoreEntryLine } = await import('../../dashboard/src/components/sleepy/super/SuperScoreEntry.js');
const { ruleFlagOf } = await import('../../dashboard/src/lib/scorecardModel.js');
const { I18nProvider } = await import('../../dashboard/src/context/I18nContext.js');
const { QueryClient, QueryClientProvider } = await import('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js');
const { MEMBER_CARD_IDS, missingMemberCards } = await import('../../dashboard/src/lib/superTypes.js');
const server = await import('../../src/lib/super/types.js');

const NOW = new Date();
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString();
const KEY = `chat:5a9e0c1d-aaaa-4bbb-8ccc-0123456789ab#${Date.parse(iso(0))}`;

function data(slug: string): ScorecardData {
  const run: ScoreRun = {
    key: KEY, runKey: KEY, title: 'Telefonda denedin mi şimdi?', startedAt: iso(0), lastAt: iso(0), status: 'ok',
    rating: { stars: 2, at: iso(0), runAt: iso(0), note: 'Soruyu sormadan önce bulguyu göstermedin.' } as ScoreRun['rating'], check: null, lessons: [], subject: 'chat',
  } as ScoreRun;
  return {
    card: {
      criteria: [], checks: {},
      ratings: { [KEY]: run.rating! } as ScorecardData['card']['ratings'],
      lessons: [
        { id: 'le-a', text: 'Kararı sormadan ver, soru kartı hiç açma.', run: KEY, noteFold: 'x', at: iso(0), status: 'held', flags: ['rule:r1'] },
        { id: 'le-b', text: 'Bulguyu önce göster.', run: 'general:x', noteFold: 'y', at: iso(1), status: 'held', flags: ['dup:r2'] },
      ],
    },
    runs: [run], nextBefore: null,
    trend: { average: 3.6, before: 2.9, bars: [4, 3, 5, 1, 4, 5, 2, 4], count: 4 },
    ownerBlockChars: 0, blockWarnChars: 4000, goal: null, candidates: [], phone: false,
    ...(slug === 'super' ? { rules: { r1: 'kart yalnız işi gerçekten durduran karar için', r2: 'bulgu önce' } } : {}),
  };
}

function render(slug: string, el: ReturnType<typeof createElement>): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['scorecard', slug], data(slug));
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nProvider, null, el)));
}

describe('the Super\'s Scorecard card', () => {
  it('has no criteria and no goal; a held lesson quotes his rule; a repeat adds nothing', () => {
    const html = render('super', createElement(ScorecardCard, { slug: 'super', variant: 'full', name: 'Super Agent' }));
    expect(html).toContain('data-testid="sc-full"');
    expect(html).not.toContain('data-testid="sc-criteria"');
    expect(html).not.toContain('data-testid="sc-goal-add"');
    expect(html).toContain('it goes against your rule «kart yalnız işi gerçekten durduran karar için»');
    // The repeat is not in the Learned list (nothing was added) and offers neither Use it nor Undo.
    expect(html).not.toContain('Bulguyu önce göster.');
    expect(html.split('data-testid="sc-lesson-use"').length - 1).toBe(1);
  });

  it('a member\'s card keeps its criteria and goal add', () => {
    const html = render('conor', createElement(ScorecardCard, { slug: 'conor', variant: 'full', name: 'Conor' }));
    expect(html).toContain('data-testid="sc-criteria"');
    expect(html).toContain('data-testid="sc-goal-add"');
    expect(html).not.toContain('against your rule');
  });

  it('the head chip with an opener is a plain button that opens the card', () => {
    const html = render('super', createElement(ScorecardCard, { slug: 'super', variant: 'headline', onOpen: () => {} }));
    expect(html).toContain('data-testid="sc-headline"');
    expect(html).toContain('3.6');
    expect(html).not.toContain('aria-expanded');
  });

  it('reads the rule flags', () => {
    expect(ruleFlagOf({ flags: ['risk:x', 'dup:abc'] })).toEqual({ kind: 'dup', id: 'abc' });
    expect(ruleFlagOf({ flags: ['rule:r9'] })).toEqual({ kind: 'rule', id: 'r9' });
    expect(ruleFlagOf({ flags: ['risk:x'] })).toBeNull();
  });
});

describe('under a rated reply (drawing oy-super-yanit)', () => {
  it('a rated Super reply draws its stars, "You rated" and his note; an unrated one draws nothing', async () => {
    const { ReplyStars } = await import('../../dashboard/src/components/sleepy/super/ChatReplyRate.js');
    const at = Number(KEY.slice(KEY.indexOf('#') + 1));
    const rated = render('super', createElement(ReplyStars, { session: { mode: 'super' }, ts: at }));
    expect(rated).toContain('data-testid="run-stars"');
    expect(rated).toContain(`data-run="${KEY}"`);
    expect(rated).toContain('data-testid="run-stars-rated"');
    expect(rated).toContain('Soruyu sormadan önce bulguyu göstermedin.');
    expect(rated).toContain('Kararı sormadan ver, soru kartı hiç açma.');
    expect(render('super', createElement(ReplyStars, { session: { mode: 'super' }, ts: at + 1 }))).toBe('');
    // A chat that speaks as nobody of the team draws nothing.
    expect(render('super', createElement(ReplyStars, { session: { mode: 'chat' }, ts: at }))).toBe('');
  });

  it('finds the key by the reply\'s transcript time, or by the key the Rate window was answered with', async () => {
    const { chatRatingKeyAt } = await import('../../dashboard/src/lib/scorecardModel.js');
    const ratings = { 'acme/chat:p#5': {}, 'acme/general:x': {} };
    expect(chatRatingKeyAt(ratings, 'acme/', 5)).toBe('chat:p#5');
    expect(chatRatingKeyAt(ratings, 'acme/', 6)).toBeNull();
    // A live reply carries the client's clock: the window's answer names it.
    expect(chatRatingKeyAt(ratings, 'acme/', 999, 'acme/chat:p#5')).toBe('chat:p#5');
    expect(chatRatingKeyAt(ratings, 'acme/', 999, 'acme/general:x')).toBeNull();
  });

  it('the head chip that opens a panel does not announce a dialog', () => {
    const html = render('super', createElement(ScorecardCard, { slug: 'super', variant: 'headline', onOpen: () => {} }));
    expect(html).not.toContain('aria-haspopup');
  });
});

describe('main\'s stage keeps the Super\'s Scorecard alone (D8, mirror of the store)', () => {
  it('the window and the server add the same one card, in Others, and never twice', () => {
    const empty = { containers: [], groups: [] };
    const win = missingMemberCards(empty, true);
    const srv = server.missingMemberCards(empty, true);
    expect(win).toEqual(srv);
    expect(win.map((c) => [c.id, c.ref, c.place])).toEqual([[MEMBER_CARD_IDS.scorecard, 'scorecard', 'others']]);
    expect(missingMemberCards({ containers: win, groups: [] }, true)).toEqual([]);
    // A member's stage still gets all four.
    expect(missingMemberCards(empty).map((c) => c.ref)).toEqual(['routines', 'instructions', 'settings', 'scorecard']);
  });
});

describe('the Super\'s Scorecard from Today, no new tab (owner 13 Dec)', () => {
  it('Today\'s row says the average and how many, or that there are none yet', () => {
    const rated = (n: string) => `${n} rated`;
    expect(scoreEntryLine(4.25, 5, rated, 'No ratings yet')).toBe('★ 4.3 · 5 rated');
    expect(scoreEntryLine(null, 0, rated, 'No ratings yet')).toBe('No ratings yet');
    const html = render('super', createElement(SuperScoreEntry, { onOpen: () => {} }));
    expect(html).toContain('data-testid="today-scorecard-entry"');
    expect(html).toContain('class="today-job-btn"');
    expect(html).toContain('>Scorecard<');
    expect(html).toContain('★ 3.6 · 4 rated');
  });

  it('opens the card in Today\'s place with a back row to Today', () => {
    const html = render('super', createElement(SuperScoreInPlace, { name: 'Super Agent', onBack: () => {} }));
    expect(html).toContain('data-testid="today-scorecard-back"');
    expect(html).toContain('Today</button>');
    expect(html).not.toContain('sc-criteria');
  });

  it('the Mac: the head chip and the row open it in Today, never as a panel tab', () => {
    const surface = readFileSync(new URL('../../dashboard/src/components/sleepy/super/SuperSurface.tsx', import.meta.url), 'utf8');
    expect(surface).toContain("props.mainScorecard?.('headline', { onOpen: openTodayScore })");
    expect(surface).not.toContain('openMemberCard(MAIN_MEMBER_CARD_REF)');
    expect(surface).toContain("only: <SuperScoreInPlace name={t('super.centre.name')} onBack={() => setTodayScore(false)} />");
    expect(surface).toContain('beforeWork: <SuperScoreEntry onOpen={openTodayScore} />');
    const open = surface.slice(surface.indexOf('const openTodayScore = '), surface.indexOf('const scoreHere = '));
    for (const call of ['setTodayScore(true)', 'termLeave()', 'leaveBrowser()', "ptabs.pick('today')", "setPageSide('panel')"]) expect(open).toContain(call);
    // Off the page (the phone's screen of the Mac) the chip still opens the card, on the stage.
    expect(open).toMatch(/if \(!props\.page\) \{[\s\S]*onLayout\(\{ cards: \[\{ id, place: 'float' \}\], view: \{ mode: 'half', card: id \} \}\)/);
  });

  it('the phone: main\'s Agenda tab has the same row and opens the card in place', () => {
    const src = readFileSync(new URL('../../dashboard/src/components/phone/PhoneSuperDoors.tsx', import.meta.url), 'utf8');
    expect(src).toContain('scorecard={scorecard ? title : undefined} />');
    expect(src).toContain('only: <SuperScoreInPlace name={scorecard} phone onBack={() => setScoreOpen(false)} />');
    expect(src).toContain('beforeWork: <SuperScoreEntry onOpen={() => setScoreOpen(true)} />');
  });
});
