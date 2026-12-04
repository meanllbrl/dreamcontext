/**
 * The member Scorecard in the window (plan uye-karnesi W2, D1, D17, D18; empty state = the
 * owner-approved "Jakob hâli", 22 Nov):
 *  - the pure math (bars, trend word, unrated count, goal direction, change and per-run move);
 *  - the stage tile: empty = "No ratings yet", the latest run with grey stars and "Rate it",
 *    never "0.0" and never bars; rated = the average and ten bars;
 *  - the full card: empty (dashed goal line, criteria add + example, the empty lesson line, ten
 *    4px baselines, the first unrated run as the one accent row), rated (avg, trend word, stars,
 *    note, lesson with Undo, checks), goal here / elsewhere / gone, held lesson, failed check,
 *    damaged file, the length line;
 *  - the phone sheet: one column, rating and Undo only (no criteria add, goal, Use it, Check);
 *  - the stars under a finished run in the member's chat (RunFoot);
 *  - a stage record that predates the card draws it at its default without moving the others.
 *
 * Rendered to static markup with the dashboard's own React, its English I18n and a seeded
 * query cache (no network).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import {
  barTone, checksMet, goalChange, goalMoveForRun, latestRateable, lowerIsBetter, nextVerdict, trendWord, unratedCount,
  type ScorecardData, type ScoreRun,
} from '../../dashboard/src/lib/scorecardModel.js';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}), post: async () => ({}) }),
  useVaultId: () => 'v',
  useVault: () => ({ id: 'v' }),
}));

// The document tile under a run pulls the chat's message UI (xterm, not loadable in Node); the
// stars are what these tests read.
vi.mock('../../dashboard/src/components/aiteam/RunDocumentTile.js', () => ({ RunDocumentTile: () => null }));

const { ScorecardCard, MemberRateHead, RunStars, runDay, ratingRows, parseAmount, toRate, workRuns, rowLessons, WORK_FILTERS } = await import('../../dashboard/src/components/sleepy/super/ScorecardCard.js');
const { RunFoot } = await import('../../dashboard/src/components/aiteam/RunFoot.js');
const { I18nProvider } = await import('../../dashboard/src/context/I18nContext.js');
const { QueryClient, QueryClientProvider } = await import('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js');
const { memberPlaceholderState, withMissingMemberCards } = await import('../../dashboard/src/components/sleepy/super/memberStageModel.js');
const { MEMBER_CARD_IDS } = await import('../../dashboard/src/lib/superTypes.js');

const SLUG = 'conor';
const NOW = new Date();
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString();

function run(key: string, title: string, daysAgo: number, extra: Partial<ScoreRun> = {}): ScoreRun {
  return { key, runKey: key, title, startedAt: iso(daysAgo), lastAt: iso(daysAgo), status: 'ok', rating: null, check: null, lessons: [], ...extra };
}

function empty(runs: ScoreRun[] = [run('conor::r1', 'Release note, short version', 0), run('conor::r2', 'README draft', 1)]): ScorecardData {
  return {
    card: { criteria: [], ratings: {}, checks: {}, lessons: [] },
    runs, nextBefore: null,
    trend: { average: null, before: null, bars: [], count: 0 },
    ownerBlockChars: 0, blockWarnChars: 4000, goal: null, candidates: [], phone: false,
  };
}

const project = { key: 'pk', vault: 'v', name: 'Sample' };
const rating = (stars: number, extra: Record<string, unknown> = {}) => ({
  stars, firstAt: iso(1), at: iso(1), by: 'owner' as const, title: 't', runAt: iso(1), status: 'ok', project, draft: null, ...extra,
});

function rated(): ScorecardData {
  const lesson = { id: 'L1', text: 'New audiences start small.', run: 'conor::r3', noteFold: 'x', at: iso(2), status: 'active' as const };
  const held = { id: 'L2', text: 'Never tell anyone the key.', run: 'conor::r4', noteFold: 'y', at: iso(3), status: 'held' as const, flags: ['secret'] };
  const r3 = rating(2, { note: 'Çok fazla bütçe, test edilmemiş kitleye' });
  return {
    card: {
      criteria: [{ id: 'c1', text: 'Never raises a budget without asking', at: iso(5) }],
      ratings: { 'conor::r3': r3, 'conor::r1': rating(5) }, checks: {}, lessons: [lesson, held],
    },
    runs: [
      run('conor::r1', 'Weekly budget review', 0, {
        rating: rating(5),
        check: { state: 'done', attempts: 1, at: iso(0), costUsd: 0.004, verdicts: [{ id: 'c1', text: 'Never raises a budget without asking', met: true, by: 'model' }] },
      }),
      run('conor::r2', 'Paused 2 tired ads', 1),
      run('conor::r3', 'Tried a new audience', 2, { rating: r3, lessons: [lesson] }),
      run('conor::r4', 'Report', 3, { check: { state: 'failed', attempts: 1, at: iso(3), costUsd: 0, verdicts: [], lastError: 'timeout' } }),
    ],
    nextBefore: null,
    trend: { average: 4.3, before: 3.1, bars: [2, 3, 5, 4, 5], count: 5 },
    ownerBlockChars: 120, blockWarnChars: 4000, goal: null, candidates: [], phone: false,
  };
}

function render(data: ScorecardData, el: ReturnType<typeof createElement>): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['scorecard', SLUG], data);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nProvider, null, el)));
}
const card = (data: ScorecardData, variant: 'tile' | 'full', phone = false) =>
  render(data, createElement(ScorecardCard, { slug: SLUG, variant, phone }));
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe('scorecard model', () => {
  it('bars, trend, unrated and the latest rateable run', () => {
    expect([1, 2, 3, 4, 5].map(barTone)).toEqual(['low', 'low', 'mid', 'high', 'high']);
    expect(trendWord(4.3, 3.1)).toBe('up');
    expect(trendWord(3, 3.1)).toBe('down');
    expect(trendWord(3, 3)).toBe('same');
    expect(trendWord(3, null)).toBeNull();
    const runs = [run('a::1', 'a', 0, { status: 'running' }), run('a::2', 'b', 1), run('a::3', 'c', 2, { rating: rating(4) as never })];
    expect(unratedCount(runs)).toBe(1);
    expect(latestRateable(runs)?.key).toBe('a::2');
  });

  it('goal direction, change and the per-run move (daily points only, both sides needed)', () => {
    const g = { insight: 'cac', project, here: true, baseline: 50, target: 35, latest: 41, points: [] };
    expect(lowerIsBetter(g)).toBe(true);
    const ch = goalChange(g)!;
    expect(ch.good).toBe(true);
    expect(Math.round(ch.pct!)).toBe(-18);
    expect(goalChange({ ...g, baseline: 0 })!.pct).toBeNull();
    const pts = [{ t: '2026-11-01', v: 45 }, { t: '2026-11-03', v: 44.1 }];
    const mv = goalMoveForRun(pts, '2026-11-02T12:00:00', true)!;
    expect(mv.good).toBe(true);
    expect(mv.delta).toBeCloseTo(-0.9);
    expect(goalMoveForRun(pts, '2026-11-04T12:00:00', true)).toBeNull();
    expect(goalMoveForRun([{ t: '2026-11-01T00:00', v: 1 }, ...pts], '2026-11-02T12:00:00', true)).toBeNull();
  });

  it('checks met counts known verdicts; a chip cycles met, not met, unset', () => {
    expect(checksMet(null)).toBeNull();
    expect(checksMet({ state: 'done', attempts: 1, at: '', costUsd: 0, verdicts: [
      { id: 'a', text: 'a', met: true, by: 'model' }, { id: 'b', text: 'b', met: false, by: 'model' }, { id: 'c', text: 'c', met: null, by: 'model' },
    ] })).toEqual({ met: 1, total: 2 });
    expect([nextVerdict(true), nextVerdict(false), nextVerdict(null)]).toEqual([false, null, true]);
  });

  it('a run day reads Today, Yesterday, else a short date', () => {
    const t = (k: string) => k;
    expect(runDay(NOW.toISOString(), 'en', t, NOW)).toBe('scorecard.today');
    expect(runDay(iso(1), 'en', t, NOW)).toBe('scorecard.yesterday');
    expect(runDay('2026-11-15T12:00:00', 'en', t, new Date('2026-11-22T12:00:00'))).toBe('Nov 15');
  });
});

describe('the scorecard tile', () => {
  it('while the read is on its way: a skeleton, never "No ratings yet" (r1 state-tells-the-truth)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nProvider, null,
      createElement(ScorecardCard, { slug: 'nobody-read-yet', variant: 'tile' }))));
    expect(html).toContain('data-testid="sc-pending"');
    expect(html).not.toContain('No ratings yet');
  });


  it('empty: "No ratings yet", the latest run, grey stars and Rate it; no 0.0 and no bars', () => {
    const html = card(empty(), 'tile');
    expect(html).toContain('No ratings yet');
    expect(html).toContain('Release note, short version');
    expect(html).toContain('Rate it');
    expect(count(html, 'data-testid="sc-star-')).toBe(5);
    // Empty stars are outlines: on and off differ by shape, never by hue alone.
    expect(count(html, '>☆<')).toBe(5);
    expect(count(html, '>★<')).toBe(0);
    expect(html).not.toContain('0.0');
    expect(html).not.toContain('sc-bars');
  });

  it('empty with no runs says where to rate', () => {
    const html = card(empty([]), 'tile');
    expect(html).toContain('Rate a run under it in the chat');
    expect(html).not.toContain('sc-star');
  });

  it('rated: the average, ten bar slots, and no unrated count (owner r6: ratings never pile up)', () => {
    const html = card(rated(), 'tile');
    expect(html).toContain('4.3 ★');
    expect(count(html, 'class="sc-bar ')).toBe(10);
    expect(html).not.toContain('to rate');
  });
});

describe('the full scorecard', () => {
  it('a goal amount reads a dot or a Turkish comma', () => {
    expect(parseAmount('12,5')).toBe(12.5);
    expect(parseAmount('12.5')).toBe(12.5);
    expect(parseAmount(' 35 ')).toBe(35);
    expect(parseAmount('')).toBeNaN();
    expect(parseAmount('1,2,3')).toBeNaN();
  });

  it('every write says its failure where he tapped; typed words leave only once saved (r1 write-failure-is-silent)', () => {
    const src = readFileSync(fileURLToPath(new URL('../../dashboard/src/components/sleepy/super/ScorecardCard.tsx', import.meta.url)), 'utf-8');
    // One write helper: no bare mutate anywhere else in the card.
    expect(src.match(/write\.mutate\(/g)).toHaveLength(1);
    expect(src).toMatch(/onSuccess: \(\) => onOk\?\.\(\)/);
    // The goal form closes, the criterion field empties and the note form closes only on success.
    expect(src).toMatch(/w\.send\(\{ kind: 'goal'[^\n]*\}, onDone\);/);
    expect(src).toMatch(/w\.send\(\{ kind: 'criteria', op: 'add', text: v \}, \(\) => setText\(''\)\);/);
    expect(src).toMatch(/note: note\.trim\(\) \}, \(\) => \{ setNoting\(false\); setNote\(''\); \}\)/);
    // Clearing a rating offers Undo with the stars and note it had (r1 destructive-action-without-undo).
    expect(src.match(/<ClearedUndo /g)).toHaveLength(2);
  });

  it('lays out by its own width: one column under the two-column minimum (r1 full-card-fits-its-container)', () => {
    const src = readFileSync(fileURLToPath(new URL('../../dashboard/src/components/sleepy/super/ScorecardCard.tsx', import.meta.url)), 'utf-8');
    expect(src).toMatch(/const oneColumn = phone \|\| \(width !== null && width < TWO_COLUMN_MIN_PX\);/);
    const css = readFileSync(fileURLToPath(new URL('../../dashboard/src/components/sleepy/super/ScorecardCard.css', import.meta.url)), 'utf-8');
    expect(css).toMatch(/\.sc-full \{[^}]*container-type: inline-size;/);
    expect(css).toMatch(/@container \(max-width: 620px\)/);
    // Stars: a 24px hit area on a pointer, 44px on touch; the empty star and the 3-star bar are not the 1.2:1 border grey.
    expect(css).toMatch(/@media \(pointer: coarse\) \{ \.sc-star \{ min-width: 44px; min-height: 44px; \} \}/);
    expect(css).not.toMatch(/\.sc-star \{[^}]*color: var\(--color-border\)/);
    expect(css).not.toMatch(/\.sc-bar\.is-mid \{ background: var\(--color-bg-tertiary\)/);
  });


  it('empty: goal line, criteria add + example, empty lessons line, ten 4px baselines, no lead row (r6)', () => {
    const html = card(empty(), 'full');
    expect(html).toContain('data-testid="sc-goal-add"');
    expect(html).toContain('Add what good looks like');
    expect(html).toContain('For example: &quot;Only shipped features are claimed&quot;');
    expect(html).toContain('A note on a rating becomes a lesson here, with Undo.');
    expect(html).toContain('No ratings yet');
    expect(html).toContain('Your first rating starts the bars.');
    expect(count(html, 'sc-bar is-empty')).toBe(10);
    expect(html).not.toContain('0.0');
    expect(count(html, 'sc-run is-lead')).toBe(0);
    expect(html).not.toContain('Rate this run · add a note');
    expect(count(html, 'sc-stars sc-stars--big')).toBe(0);
  });

  it('empty with no runs says so', () => {
    expect(card(empty([]), 'full')).toContain('No runs yet');
  });

  it('rated: average, trend word, criteria, the Turkish note byte for byte, lesson with Undo, checks met, failed check', () => {
    const html = card(rated(), 'full');
    expect(html).toContain('4.3 ★');
    expect(html).toContain('up from 3.1 two weeks ago');
    expect(html).toContain('Never raises a budget without asking');
    expect(html).toContain('Çok fazla bütçe, test edilmemiş kitleye');
    expect(html).toContain('New audiences start small.');
    expect(html).toMatch(/data-run="conor::r3"[^]*?Your note:[^]*?New audiences start small.[^]*?sc-lesson-undo/);
    expect(html).toContain('data-testid="sc-lesson-undo"');
    expect(html).toMatch(/sc-wrow-checks is-good" data-testid="sc-wrow-checks">1\/1</);
    expect(html).toContain('data-testid="sc-check-failed"');
    expect(html).toContain('Try again');
    // No unrated run is pushed at him (r6); the low-rated one is tinted.
    expect(html).not.toContain('is-lead');
    expect(html).toMatch(/data-testid="sc-run" data-run="conor::r2"/);
    expect(html).toMatch(/sc-run sc-wrow-item is-low" data-testid="sc-run" data-run="conor::r3"/);
  });

  it('a held lesson names its flag and offers Use it', () => {
    const html = card(rated(), 'full');
    // His words, not the filter's codes (those stay in the row's tooltip).
    expect(html).toMatch(/data-status="held" title="secret"[\s\S]*Held: it looked risky/);
    expect(html).toContain('data-testid="sc-lesson-use"');
  });

  it('the goal band here, elsewhere and gone', () => {
    const d = rated();
    d.goal = { insight: 'cac', project, here: true, baseline: 50, target: 35, latest: 41.2, unit: '$', title: 'Meta CAC', points: [{ t: '2026-11-01', v: 50 }, { t: '2026-11-20', v: 41.2 }] };
    let html = card(d, 'full');
    expect(html).toContain('$41.2');
    expect(html).toMatch(/sc-move is-good[^>]*>▼ 18%/);
    expect(html).toContain('target $35');
    expect(html).toContain('data-testid="sc-goal-line"');
    expect(html).toContain('data-testid="sc-goal-remove"');
    d.goal = { insight: 'cac', project: { ...project, name: 'Other' }, here: false };
    html = card(d, 'full');
    expect(html).toContain('Goal set in Other');
    expect(html).not.toContain('$41.2');
    d.goal = { insight: 'cac', project, here: true, baseline: 50, target: 35, gone: true };
    expect(card(d, 'full')).toContain('Lab card gone');
  });

  it('a damaged file offers Start fresh; a long block shows the length line', () => {
    const d = rated();
    d.damaged = '/x/agent-scorecards.json.damaged';
    d.ownerBlockChars = 4100;
    const html = card(d, 'full');
    expect(html).toContain('data-testid="sc-damaged"');
    expect(html).toContain('Start fresh');
    expect(html).toContain('The member reads 4100 characters');
  });

  it('phone: one column, rating and Undo stay; criteria add, goal, Use it and Check are absent', () => {
    const d = rated();
    d.phone = true;
    const html = card(d, 'full', true);
    expect(html).toContain('data-phone="true"');
    expect(html).not.toContain('sc-cols');
    expect(html).not.toContain('data-testid="sc-crit-new"');
    expect(html).not.toContain('data-testid="sc-goal');
    expect(html).not.toContain('data-testid="sc-lesson-use"');
    expect(html).not.toContain('Try again');
    expect(html).toContain('data-testid="sc-lesson-undo"');
    expect(html).toContain('data-testid="sc-star-1"');
    // Order: the rating head, the filters, the runs (criteria and the goal live in the head).
    const at = (id: string) => html.indexOf(`data-testid="${id}"`);
    expect(at('sc-trend')).toBeLessThan(at('sc-runs'));
    expect(at('sc-filters')).toBeLessThan(at('sc-runs'));
    expect(at('sc-trend')).toBeLessThan(at('sc-filters'));
  });
});

describe('stars under a run in the member\'s chat', () => {
  const meta = (key: string) => ({
    sessionKey: key, sessionKind: 'run' as const, title: 't', status: 'ok' as const, source: 'conor', newestId: null, runId: 'r',
    startedAt: iso(0), lastAt: iso(0), durationMs: 1, unread: false,
  });
  const open = { eligible: true, endedAt: iso(0) };
  it('an unrated run whose request is open gets grey stars; a rated one its stars, note and lesson with Undo', () => {
    const d = rated();
    let html = render(d, createElement(RunFoot, { meta: { ...meta('conor::r2'), request: open } as never, member: SLUG }));
    expect(html).toContain('data-testid="run-stars"');
    expect(html).toContain('data-ask="open"');
    expect(html).toContain('Rate this run');
    html = render(d, createElement(RunStars, { member: SLUG, sessionKey: 'conor::r3' }));
    expect(html).toMatch(/data-value="2"/);
    expect(html.match(/>★</g)?.length).toBe(2);
    expect(html.match(/>☆</g)?.length).toBe(3);
    expect(html).toContain('Çok fazla bütçe, test edilmemiş kitleye');
    expect(html).toContain('New audiences start small.');
    expect(html).toContain('Undo');
  });
  it('no member, a talk, or an unknown run: nothing', () => {
    const d = rated();
    expect(render(d, createElement(RunFoot, { meta: meta('conor::r2') as never }))).toBe('');
    expect(render(d, createElement(RunFoot, { meta: { ...meta('talk::x'), sessionKind: 'talk' } as never, member: SLUG }))).toBe('');
    expect(render(d, createElement(RunStars, { member: SLUG, sessionKey: 'conor::nope' }))).toBe('');
  });
  it('r6: quiet stars past the old window (no words, no 72h); none for a run that asks nothing or with no request facts; a rating stays at any age, "from Telegram" when it came from there', () => {
    const d = rated();
    const past = { eligible: true, endedAt: iso(3.1) };
    const quiet = render(d, createElement(RunFoot, { meta: { ...meta('conor::r2'), request: past } as never, member: SLUG }));
    expect(quiet).toContain('sc-runstars--quiet');
    expect(quiet).not.toContain('>Rate this run<');
    // Nothing drawn (the empty foot is hidden by `.run-foot:empty`).
    const none = (m: object) => expect(render(d, createElement(RunFoot, { meta: m as never, member: SLUG }))).not.toContain('run-stars');
    none({ ...meta('conor::r2'), request: { eligible: false, endedAt: iso(0) } });
    none(meta('conor::r2'));
    // A run older than the card's run list still draws its rating (read by key from the card).
    d.card.ratings['conor::old'] = rating(4, { via: 'telegram' }) as never;
    const html = render(d, createElement(RunStars, { member: SLUG, sessionKey: 'conor::old', request: past }));
    expect(html).toContain('data-ask="rated"');
    expect(html).toContain('You rated 4 · from Telegram');
  });
  it('W3: a judged rating in the chat row is the Super\'s, never "You rated"; a correction on it keeps the Super\'s stars', () => {
    const d = rated();
    d.card.ratings['conor::jd'] = rating(2, {
      by: 'super', via: 'super', judged: true, quote: 'bütçeyi bana sormadan artırmamalıydı',
      corrections: [{ id: 'co9', note: 'kitleyi de daraltmamalıydı', quoteTurn: 't9', at: iso(1) }],
    }) as never;
    const html = render(d, createElement(RunStars, { member: SLUG, sessionKey: 'conor::jd', request: { eligible: true, endedAt: iso(0) } }));
    expect(html).not.toContain('You rated');
    expect(html).toContain('Super&#x27;s rating 2, from your words · tap a star to make it yours');
    expect(html).toContain('aria-label="Super&#x27;s rating"');
    expect(html).toContain('sc-stars--judged');
    const cardHtml = card(empty([run('conor::jd', 'Budget raise', 1, { rating: d.card.ratings['conor::jd'] })]), 'full');
    expect(cardHtml).toContain('Super&#x27;s 2★ kept');
    expect(cardHtml).not.toContain('your 2★ kept');
  });
  it('W3: a global member\'s card keys its runs with the project prefix', () => {
    const d = rated();
    d.prefix = '0123456789abcdef/';
    d.card.ratings = { '0123456789abcdef/conor::r9': rating(3) as never };
    const html = render(d, createElement(RunStars, { member: SLUG, sessionKey: 'conor::r9' }));
    expect(html).toMatch(/data-value="3"/);
  });
});

describe('W3 on the card: Not rated, Super\'s job, the Super\'s judged rating, corrections', () => {
  it('a past-window unrated run reads Not rated and can still be rated; an open one leads', () => {
    const d = empty([run('conor::a', 'Open run', 0, { ask: 'open' }), run('conor::b', 'Old run', 4, { ask: 'none' })]);
    const html = card(d, 'full');
    expect(count(html, 'data-testid="sc-not-rated"')).toBe(1);
    expect(html).toContain('Not rated');
    expect(count(html, 'data-testid="sc-star-1"')).toBe(2);
  });
  it('the tile never counts unrated runs, whatever the server says asks now (r6)', () => {
    const d = rated();
    d.toRate = 30;
    expect(card(d, 'tile')).not.toContain('to rate');
  });
  it('a Super\'s job rated from his words; a judged rating in violet with Change; a correction under his own note', () => {
    const d = empty([
      run('conor::s', 'Weekly budget plan', 0, { viaSuper: true, rating: rating(3, { by: 'super', via: 'super', viaSuper: true, quote: 'Üç, yeni kitleye fazla para ayırmış.' }) as never }),
      run('conor::j', 'Budget raise', 1, { rating: rating(2, { by: 'super', via: 'super', judged: true, quote: 'bütçeyi bana sormadan artırmamalıydı' }) as never }),
      run('conor::c', 'Audience test', 2, {
        rating: rating(3, { note: 'CTA eksikti', corrections: [{ id: 'co1', note: 'bütçeyi sormadan artırmamalıydı', quoteTurn: 't', at: iso(1), draft: { state: 'failed', attempts: 1 } }] }) as never,
      }),
    ]);
    const html = card(d, 'full');
    expect(html).toContain('data-testid="sc-run-super"');
    expect(html).toContain('Super&#x27;s job');
    expect(html).toContain('From your words: «Üç, yeni kitleye fazla para ayırmış.»');
    expect(html).toMatch(/data-judged="true"[^>]*data-testid="sc-stars"|data-testid="sc-stars"[^>]*data-judged="true"/);
    expect(html).toContain('sc-stars--judged');
    expect(html).toContain('data-testid="sc-judged"');
    expect(html).toContain('from your words: «bütçeyi bana sormadan artırmamalıydı»');
    expect(html).toContain('data-testid="sc-judged-change"');
    expect(html).toContain('data-testid="sc-correction"');
    expect(html).toContain('Super noted from your words:');
    expect(html).toContain('«bütçeyi sormadan artırmamalıydı»');
    expect(html).toContain('your 3★ kept');
    expect(html).toContain('“CTA eksikti”');
    expect(html).toContain('data-testid="sc-correction-failed"');
  });
});

describe('a stage record that predates the scorecard', () => {
  it('draws it at its default (medium, floating) and leaves the others where they stood', () => {
    const others = [
      { id: 'm-r', kind: 'member', ref: 'routines', shape: 'square', place: 'float', x: 10 },
      { id: 'm-i', kind: 'member', ref: 'instructions', shape: 'square', size: 'large', place: 'others' },
      { id: 'm-s', kind: 'member', ref: 'settings', shape: 'square', place: 'float' },
    ];
    const view = { containers: others, groups: [] } as never;
    const out = withMissingMemberCards(view, true)!;
    const sc = out.containers.find((c: { ref: string }) => c.ref === 'scorecard') as Record<string, unknown>;
    expect(sc).toMatchObject({ id: MEMBER_CARD_IDS.scorecard, size: 'medium', place: 'float' });
    expect(out.containers.slice(0, 3)).toEqual(others);
    expect(withMissingMemberCards(view, false)).toBe(view);
  });
  it('the off or unborn member placeholder carries it too', () => {
    const st = memberPlaceholderState('v', null)!;
    expect(st.containers.map((c: { ref: string }) => c.ref).sort()).toEqual(['instructions', 'routines', 'scorecard', 'settings']);
  });
});

describe('All work: filter chips and the row lessons (plan ai-team-alt-ekranlar, Decision 10)', () => {
  const runs = [
    run('conor::a', 'Asked job, open', 0, { ask: 'open' }),
    run('conor::b', 'Asked job, rated', 1, { ask: 'rated', rating: rating(4) as never }),
    run('daily-brief::c', 'Routine run, open', 2, { ask: 'open' }),
    run('weekly::d', 'Routine run, no ask', 3, { ask: 'none' }),
    run('conor::e', 'Still running', 0, { status: 'running', ask: 'open' }),
    run('conor::f', 'Handed by the Super', 4, { viaSuper: true, ask: 'open' } as Partial<ScoreRun>),
  ];

  it('To rate = unrated with its ask open; running jobs are never listed', () => {
    expect(WORK_FILTERS).toEqual(['all', 'rate', 'routine', 'you', 'chat', 'general']);
    expect(toRate({ rating: null, ask: 'open' })).toBe(true);
    expect(toRate({ rating: null, ask: 'none' })).toBe(false);
    expect(toRate({ rating: rating(3) as never, ask: 'open' })).toBe(false);
    expect(workRuns(runs, SLUG, 'all').map((r) => r.key)).toEqual(['conor::a', 'conor::b', 'daily-brief::c', 'weekly::d', 'conor::f']);
    expect(workRuns(runs, SLUG, 'rate').map((r) => r.key)).toEqual(['conor::a', 'daily-brief::c', 'conor::f']);
  });

  it('Routine and For you split by where the job came from; the Super\'s job is in neither', () => {
    expect(workRuns(runs, SLUG, 'routine').map((r) => r.key)).toEqual(['daily-brief::c', 'weekly::d']);
    expect(workRuns(runs, SLUG, 'you').map((r) => r.key)).toEqual(['conor::a', 'conor::b']);
  });

  it('an empty view is empty (the card then says "No work in this view.")', () => {
    expect(workRuns([runs[1]], SLUG, 'rate')).toEqual([]);
    expect(workRuns([runs[0]], SLUG, 'routine')).toEqual([]);
    const src = readFileSync(fileURLToPath(new URL('../../dashboard/src/components/sleepy/super/ScorecardCard.tsx', import.meta.url)), 'utf8');
    expect(src).toMatch(/done\.length > 0 && shown\.length === 0 && <p[^>]*data-testid="sc-work-none"/);
  });

  it('the chips carry their counts on the rendered card', () => {
    const d = rated();
    d.runs = runs;
    const html = card(d, 'full');
    expect(html).toContain('data-testid="sc-filter-all"');
    expect(html).toMatch(/data-testid="sc-filter-all"[^>]*>All 5</);
    expect(html).toMatch(/data-testid="sc-filter-rate"[^>]*>To rate 3</);
    expect(html).toMatch(/data-testid="sc-filter-all"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-testid="sc-filter-all"/);
  });

  it('a lesson sits under its own row once, with Undo; a retired one is not shown', () => {
    const active = { id: 'L1', text: 'Start small.', run: 'conor::b', noteFold: 'x', at: iso(1), status: 'active' as const };
    const retired = { id: 'L9', text: 'Old.', run: 'conor::b', noteFold: 'z', at: iso(5), status: 'undone' as never };
    const r = { ...runs[1], lessons: [active] };
    const data = { card: { criteria: [], ratings: {}, checks: {}, lessons: [active, retired] }, prefix: undefined } as never;
    expect(rowLessons(r, data).map((l: { id: string }) => l.id)).toEqual(['L1']);
    const d = rated();
    d.runs = [{ ...runs[1], lessons: [active] }];
    d.card.lessons = [active];
    const html = card(d, 'full');
    expect(html).toMatch(/data-run="conor::b"[^]*?Start small\.[^]*?data-testid="sc-lesson-undo"/);
    expect(count(html, 'Start small.')).toBe(1);
  });
});

describe('ratingRows (the head chip list)', () => {
  it('lists every rating of the card, newest first, even one with no run in the list', () => {
    const rows = ratingRows({
      a: { stars: 3, at: '2026-11-01T10:00:00Z' }, b: { stars: 5, at: '2026-11-05T10:00:00Z' }, c: { stars: 2, at: 'bad' },
    } as never);
    expect(rows.map((r) => r.key)).toEqual(['b', 'a', 'c']);
    expect(ratingRows({})).toEqual([]);
  });
});

describe('the free Rate entry on every member surface (owner 3 Dec: the panel had no Rate at all)', () => {
  const variant = (data: ScorecardData, v: 'notebox' | 'full', phone = false) =>
    render(data, createElement(ScorecardCard, { slug: SLUG, variant: v, phone, name: 'Conor' }));

  it('Overview (the note box corner) draws the Rate row even with no jobs to list', () => {
    const html = variant(empty([]), 'notebox');
    expect(html).toContain('data-testid="sc-rate-row"');
    expect(count(html, 'data-testid="sc-rate-open"')).toBe(1);
    expect(html).toContain('How is Conor doing?');
    expect(html).toContain('data-testid="sc-note-box"');
  });

  it('on the phone the Rate row stays though the note box does not', () => {
    const html = variant(empty([]), 'notebox', true);
    expect(html).toContain('data-testid="sc-rate-open"');
    expect(html).not.toContain('data-testid="sc-note-box"');
  });

  it('a damaged card offers no Rate; the full card keeps its one Rate in the head', () => {
    expect(variant({ ...empty([]), damaged: true } as ScorecardData, 'notebox')).not.toContain('sc-rate-open');
    expect(count(variant(rated(), 'full'), 'data-testid="sc-rate-open"')).toBe(1);
  });

  it('the panel Overview and the Learned tab are wired to it', () => {
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');
    expect(read('dashboard/src/components/sleepy/super/MemberPanel.tsx')).toMatch(/extra: info\.card\?\.\('scorecard', 'notebox'\)/);
    expect(read('dashboard/src/components/aiteam/member/MemberLearned.tsx')).toMatch(/<RateRow slug=\{slug\} name=\{firstName\(name\)\} data=\{l\.score\} phone=\{phone\} \/>/);
    // The phone's member chat head (a mirror draws no score area) carries the same Rate.
    expect(read('dashboard/src/components/sleepy/AgentSurface.tsx')).toMatch(/\{mobileMemberSlug && <MemberRateHead key=\{mobileMemberSlug\} slug=\{mobileMemberSlug\} name=\{mobileMemberName\} \/>\}/);
  });

  it('the phone head\'s Rate draws once the card is read, as a sheet', () => {
    const html = render(empty([]), createElement(MemberRateHead, { slug: SLUG, name: 'Conor' }));
    expect(count(html, 'data-testid="sc-rate-head"')).toBe(1);
  });

  it('on the glass phone head it is one of the head\'s round glass buttons, named for the member (kesim F)', () => {
    const html = render(empty([]), createElement(MemberRateHead, { slug: SLUG, name: 'Conor', glass: true }));
    expect(count(html, 'data-testid="sc-rate-head"')).toBe(1);
    expect(html).toMatch(/class="pg-glass-btn pg-glass-btn--glass"[^>]*aria-label="Rate Conor"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="false"/);
    expect(html).toContain('sc-rate-anchor--glass');
    expect(html).not.toContain('sc-rate-btn');
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');
    expect(read('dashboard/src/components/sleepy/AgentSurface.tsx')).toMatch(/action=\{mobileMemberSlug \? <MemberRateHead key=\{mobileMemberSlug\} slug=\{mobileMemberSlug\} name=\{mobileMemberName\} glass \/> : null\}/);
  });
});
