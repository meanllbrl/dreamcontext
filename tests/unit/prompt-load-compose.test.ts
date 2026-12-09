/**
 * The prompt-load composer (talimat-yuku K9, K10): every turn kind renders from this tree, a render
 * is deterministic, and the diff refuses a cut its gate cannot see.
 */
import { describe, expect, it } from 'vitest';
import { composeAll, diffParts } from '../../scripts/prompt-load/compose-turn.js';

describe('compose-turn', () => {
  it('renders the system prompts, every event scenario, the recaps and the owner turns', async () => {
    const p = await composeAll({ cli: null, hooks: false });
    for (const name of ['sys/surface', 'sys/super', 'sys/develop', 'events/done-awaited', 'events/done-silent', 'events/owed', 'events/recap-220', 'events/handover-220', 'events/fresh-220', 'events/recap-small', 'owner/owner-phone']) {
      expect(p.get(name), name).toBeTruthy();
    }
    expect(p.get('events/done-awaited')).toContain('awaited=owner');
    expect(p.get('events/recap-220')).toMatch(/^\[super recap\] item=q-recap children=220/);
    expect(p.get('owner/owner-phone')).toContain('via="telegram"');
  });

  it('is deterministic: two renders of the same tree do not differ', async () => {
    const a = await composeAll({ cli: null, hooks: false });
    const b = await composeAll({ cli: null, hooks: false });
    expect(diffParts(a, b)).toEqual([]);
  });

  it('the diff names changed parts under the given prefixes only', () => {
    const a = new Map([['events/x', '1'], ['hook/y', '1']]);
    const b = new Map([['events/x', '2'], ['hook/y', '1']]);
    expect(diffParts(a, b)).toEqual(['events/x']);
    expect(diffParts(a, b, ['hook/'])).toEqual([]);
  });
});
