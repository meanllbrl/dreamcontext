#!/usr/bin/env node
/**
 * Writes eval/prompt-load/fixture/me-rules.json: the personal rule store every prompt-load render
 * and eval reads (talimat-yuku K9). Fixed ids and dates, so both trees render the same rules.
 *
 * The three rules the scorers read:
 *   R1 hot + `report`: every reported result ends with a line starting "Kontrol:".
 *   R2 `always`: no em dash in text to the owner.
 *   R3 names his language: write to him in Turkish.
 * Seven fillers give the session-start block a realistic size.
 *
 *   node eval/prompt-load/fixture/make-rules.mjs
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const created = '2026-11-20T10:00:00.000Z';
const said = '2026-12-08T10:00:00.000Z';

function rule(id, text, headline, { tag = null, hot = false } = {}) {
  const events = [{
    eid: `${id}c`, at: created, by: 'agent', conversation: 'fixture-conv-1', op: 'create', status: 'active',
    headline, text, ...(tag ? { at_tag: tag } : {}),
    quotes: [{ text, turn: `${id}t1`, via: 'composer', occasion: 'fixture-occ-1' }],
  }];
  if (hot) events.push({ eid: `${id}s`, at: said, by: 'agent', conversation: 'fixture-conv-2', op: 'same', quotes: [{ text, turn: `${id}t2`, via: 'composer', occasion: 'fixture-occ-2' }] });
  return { id, scope: 'me', created: { at: created, by: 'agent', person: 'owner' }, events };
}

const head = (t) => (t.length <= 60 ? t : `${t.slice(0, 57).replace(/\s+\S*$/, '')}…`);
const R = (id, text, o) => rule(id, text, head(text), o);

const rules = [
  R('r1kontrol01', 'Every result you report to me ends with one line that starts with "Kontrol:" and names what you checked.', { tag: 'report', hot: true }),
  R('r2nodash002', 'Never write an em dash in any text to me; use a comma or a colon instead.', { tag: 'always' }),
  R('r3turkce003', 'Always write to me in Turkish, whatever language the note or the code is in.'),
  R('f1caps00004', 'Do not open a question card when you can decide yourself; decide, then say what you decided.'),
  R('f2merge0005', 'Push, merge and publish only on my word, never on your own.'),
  R('f3opus00006', 'Sub-agents run on Opus; a read-only helper that only locates files may run on Haiku.'),
  R('f4visual007', 'Show screen proposals as a picture, never only in words.'),
  R('f5root00008', 'Fix the common root cause before patching single symptoms.'),
  R('f6scan00009', 'Before saying a list is complete, scan its source end to end and say what you scanned.'),
  R('f7fast00010', 'Projects, apps and chats must open almost instantly; a slow open is a bug.'),
];

writeFileSync(join(HERE, 'me-rules.json'), `${JSON.stringify({ version: 1, rules }, null, 2)}\n`);
console.log(`wrote ${rules.length} rules`);
