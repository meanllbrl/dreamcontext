/**
 * Today > Working (owner 26 Nov: "one row spins, the others look stopped"): every row that is
 * really working wears the same live orb, whether or not its job keeps a to-do list or is newborn.
 * Only a question (waiting on him) and a member's photo differ.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { jobMarkKind, JobRing } from '../../dashboard/src/components/sleepy/super/TodayJobs';

describe('Today row mark', () => {
  it('maps state to mark', () => {
    expect(jobMarkKind({})).toBe('live');
    expect(jobMarkKind({ asking: false })).toBe('live');
    expect(jobMarkKind({ asking: true })).toBe('ask');
    expect(jobMarkKind({ member: { slug: 'doc' } })).toBe('member');
    expect(jobMarkKind({ member: { slug: 'doc' }, asking: true })).toBe('member');
  });

  it('the live mark is the orb strip, never a static ring', () => {
    for (const small of [false, true]) {
      const html = renderToStaticMarkup(createElement(JobRing, { small }));
      expect(html).toContain('dc-orb-strip--breathing');
      expect(html).not.toContain('today-ring');
    }
  });
});
