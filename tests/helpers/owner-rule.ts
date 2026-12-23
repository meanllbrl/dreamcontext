/** Gives the owner of this fake home one personal rule: he is written to in Turkish. */
import { newEventId, newRuleId, personalStoreRef, writeStore } from '../../src/lib/rules-store.js';

export function turkishRule(home: string): void {
  const text = 'The owner is always answered in Turkish, never in English';
  const at = '2026-11-02T09:00:00.000Z';
  writeStore(personalStoreRef(home), { version: 1, rules: [{
    id: newRuleId(), scope: 'me', created: { at, by: 'owner', person: '' },
    events: [{ eid: newEventId(), at, op: 'create', by: 'owner', conversation: 'c1', status: 'active', headline: text, text, quotes: [{ text: 'always write to me in Turkish', turn: 't1', via: 'composer', occasion: 'o1' }] }],
  }] });
}
