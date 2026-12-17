/**
 * Plan hafiza-v2-ayar, lane C: About › How sleep works, the How-it-works drawing and the RemSleep
 * card on both memories. V1 is 8a99127b4's text on the same drawing; V2 is the current one.
 * The section is rendered with react-dom/server (root vitest has no DOM), the version and the
 * sleep payload mocked.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from '../../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../../dashboard/node_modules/react-dom/server.node.js';

const state = vi.hoisted(() => ({ version: 1 as 1 | 2 | undefined }));

vi.mock('../../../dashboard/src/hooks/useMemoryVersion.js', () => ({
  useMemoryVersion: () => ({ data: state.version === undefined ? undefined : { version: state.version } }),
}));
vi.mock('../../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ t: (k: string) => k, locale: 'en', setLocale: () => {} }),
}));
vi.mock('../../../dashboard/src/hooks/useSleep.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useSleep: () => ({ data: undefined }),
}));

const {
  SLEEP_FLOW_SPEC, SLEEP_FLOW_SPEC_V1, HOW_IT_WORKS_SPEC, HOW_IT_WORKS_SPEC_V1, howItWorksSpec, sleepFlowSpec,
} = await import('../../../dashboard/src/components/about/flow-specs');
const { FEATURES, FEATURES_V1, featuresFor } = await import('../../../dashboard/src/components/about/features.data');
const { SleepFlowSection } = await import('../../../dashboard/src/components/about/SleepFlowSection');

const titleOf = (spec: typeof SLEEP_FLOW_SPEC, id: string) => spec.nodes.find((n) => n.id === id);
const geometry = (spec: typeof SLEEP_FLOW_SPEC) => ({
  viewBox: spec.viewBox,
  nodes: spec.nodes.map(({ id, x, y, w, h, variant }) => ({ id, x, y, w, h, variant })),
  edges: spec.edges,
});
const render = (version: 1 | 2 | undefined): string => {
  state.version = version;
  return renderToStaticMarkup(createElement(SleepFlowSection));
};

describe('the sleep-flow drawing', () => {
  it('V1 names the three specialists and the debt, as 8a99127b4 did', () => {
    expect(titleOf(SLEEP_FLOW_SPEC_V1, 'sleep-tasks')).toMatchObject({ title: 'sleep-tasks', sub: 'state/*.md tasks' });
    expect(titleOf(SLEEP_FLOW_SPEC_V1, 'sleep-state')).toMatchObject({ title: 'sleep-state', sub: 'soul · user · memory · core 3-6 · data-structures · changelog · releases' });
    expect(titleOf(SLEEP_FLOW_SPEC_V1, 'sleep-product')).toMatchObject({ title: 'sleep-product', sub: 'knowledge/ + features/ · conditional' });
    expect(titleOf(SLEEP_FLOW_SPEC_V1, 'debt')).toMatchObject({ title: 'Sessions accumulate → sleep debt', sub: 'Alert · Drowsy · Sleepy · Must Sleep' });
    expect(titleOf(SLEEP_FLOW_SPEC_V1, 'sleep-start')?.sub).toBe('pins the epoch');
    expect(titleOf(SLEEP_FLOW_SPEC_V1, 'converge')?.sub).toBe('reports stitched into one summary');
    expect(titleOf(SLEEP_FLOW_SPEC_V1, 'sleep-done')?.sub).toBe('debt reset');
    expect(SLEEP_FLOW_SPEC_V1.ariaLabel).toContain('fans out to three parallel specialists');
  });

  it('V2 keeps the one agent\'s sections', () => {
    expect(titleOf(SLEEP_FLOW_SPEC, 'sleep-tasks')?.title).toBe('Tasks');
    expect(titleOf(SLEEP_FLOW_SPEC, 'debt')?.title).toBe('New work → sleep score');
  });

  it('only the words differ: same nodes, places and edges', () => {
    expect(geometry(SLEEP_FLOW_SPEC_V1)).toEqual(geometry(SLEEP_FLOW_SPEC));
    expect(geometry(HOW_IT_WORKS_SPEC_V1)).toEqual(geometry(HOW_IT_WORKS_SPEC));
  });

  it('How it works: V1 says parallel specialists, V2 one sleep agent', () => {
    expect(titleOf(HOW_IT_WORKS_SPEC_V1, 'rem')).toMatchObject({ title: 'RemSleep — parallel specialists', sub: 'multi-agent consolidation' });
    expect(titleOf(HOW_IT_WORKS_SPEC, 'rem')).toMatchObject({ title: 'RemSleep: one sleep agent', sub: 'background consolidation' });
    expect(HOW_IT_WORKS_SPEC_V1.ariaLabel).toContain('RemSleep parallel specialists consolidate');
  });

  it('the pickers choose by version', () => {
    expect(sleepFlowSpec(1)).toBe(SLEEP_FLOW_SPEC_V1);
    expect(sleepFlowSpec(2)).toBe(SLEEP_FLOW_SPEC);
    expect(howItWorksSpec(1)).toBe(HOW_IT_WORKS_SPEC_V1);
    expect(howItWorksSpec(2)).toBe(HOW_IT_WORKS_SPEC);
  });
});

describe('the RemSleep feature card', () => {
  const rem = (list: typeof FEATURES) => list.find((f) => f.id === 'rem-sleep')!;

  it('V1 is 8a99127b4\'s card', () => {
    expect(rem(FEATURES_V1).tagline).toBe('It sleeps to remember — multi-agent consolidation, like REM.');
    expect(rem(FEATURES_V1).body).toBe('Sessions accumulate sleep debt; when it builds up, one command fans out to three parallel specialists that fold what changed back into the brain, then resets the meter. Knowledge compounds instead of decaying.');
    expect(rem(FEATURES_V1).flow?.nodes.map((n) => n.title)).toEqual(['sleep debt', 'sleep-tasks', 'sleep-state', 'sleep-product']);
    expect(rem(FEATURES_V1).flow?.nodes[0].sub).toBe('crosses threshold');
  });

  it('V2 keeps the current card, and every other card is the same on both', () => {
    expect(rem(FEATURES).tagline).toBe('It sleeps to remember, like REM: one agent, in the background.');
    expect(FEATURES_V1.filter((f) => f.id !== 'rem-sleep')).toEqual(FEATURES.filter((f) => f.id !== 'rem-sleep'));
    expect(FEATURES_V1.map((f) => f.id)).toEqual(FEATURES.map((f) => f.id));
    expect(featuresFor(1)).toBe(FEATURES_V1);
    expect(featuresFor(2)).toBe(FEATURES);
  });
});

describe('the How sleep works section', () => {
  it('a V1 project sees 8a99127b4\'s section', () => {
    const html = render(1);
    expect(html).toContain('Specialists run in parallel');
    expect(html).toContain('Debt accumulates across sessions');
    expect(html).toContain('sleep-tasks');
    expect(html).toContain('always fires');
    expect(html).not.toContain('One agent, no questions');
  });

  it('a V2 project sees the one-agent section', () => {
    const html = render(2);
    expect(html).toContain('One agent, no questions');
    expect(html).toContain('The score counts unreviewed work');
    expect(html).not.toContain('Specialists run in parallel');
  });

  it('before the version is known, the project counts as V1', () => {
    expect(render(undefined)).toContain('Specialists run in parallel');
  });
});
