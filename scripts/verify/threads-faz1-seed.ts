/**
 * The fixtures of scripts/verify/threads-faz1.mjs, written through the app's own post store under
 * the scratch HOME (`tsx threads-faz1-seed.ts <verb> ...`). Invented projects (orchard, lighthouse)
 * and an invented member (scout) only. Prints ONE JSON line on stdout.
 *
 *   posts <orchardProj> <lighthouseProj>   every seeded post, older and newer, in both vaults
 *   cellar <cellarProj> <ref>              S6's project NOT on the phone: a Priority post with a file, a
 *                                          global agent's post (rover), an answer under orchard's <ref>
 *   reply <lighthouseProj> <ref>           E2E-FALLBACK only: lighthouse's answer as a reply post
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendPostEntry, type PostEntryInput } from '../../src/lib/automations/threads.js';
import { formatRef } from '../../src/lib/threads/ref.js';
import { recordAutomationSession } from '../../src/lib/automations/session-registry.js';
import { homedir } from 'node:os';

const [verb, ...args] = process.argv.slice(2);
const ctx = (proj: string): string => join(proj, '_dream_context');
const ago = (min: number): Date => new Date(Date.now() - min * 60_000);

function post(vault: string, proj: string, author: string, input: PostEntryInput): string {
  const e = appendPostEntry(ctx(proj), author, input) as unknown as { runId: string };
  return formatRef(vault, author, e.runId);
}

export const LIGHTHOUSE_ANSWER = 'Lighthouse answer: ran the same 40 questions, 64% hit.';

if (verb === 'posts') {
  const [orchard, lighthouse] = args;
  // The Super's release note carries a file: a brain-relative note inside orchard's own brain.
  mkdirSync(join(ctx(orchard), 'knowledge'), { recursive: true });
  writeFileSync(join(ctx(orchard), 'knowledge', 'release-0-9-notes.md'), '# Release 0.9\n\n- Offline sync for lists\n- Search answers in under 200 ms\n');
  const refs = {
    // Two days ago: a member's report in Design (marked read by the script: above the "New" line).
    member: post('orchard', orchard, 'scout', {
      title: 'Onboarding screens: three places people drop off', postKind: 'report', channel: 'design',
      text: 'Step 2 (pick a plan), step 4 (permissions) and the empty home screen lose the most people. Screens and numbers in the board.',
      now: ago(2 * 24 * 60),
    }),
    // Yesterday: lighthouse's Super, Engineering (read).
    lhReport: post('lighthouse', lighthouse, '_super', {
      title: 'Search quality check: 40 questions, 58% hit', postKind: 'report', channel: 'engineering',
      text: 'Ran the fixed 40-question set against the new index. **58%** of answers cite the right page; misses cluster on pricing questions.',
      now: ago(26 * 60),
    }),
    // Today: a Priority post in Growth, stored below as the retired question kind.
    oldQuestion: post('orchard', orchard, '_super', {
      title: 'Raise the trial price to 9.99 in two markets?', postKind: 'report', priority: 'priority', channel: 'growth',
      text: 'The test ran 14 days: conversion held (-0.4 pt), revenue per visitor +11%. Yes or no is on your agenda card.',
      now: ago(180),
    }),
    // Today: orchard's Super, the release note in Engineering with its file (the thread the walk opens).
    superPost: post('orchard', orchard, '_super', {
      title: 'Release 0.9 is out: offline sync and faster search', postKind: 'announcement', channel: 'engineering',
      text: 'Shipped to all users at 10:05. Offline sync for lists, search answers in under 200 ms. Notes attached.',
      files: ['knowledge/release-0-9-notes.md'],
      now: ago(40),
    }),
    // Today: lighthouse's Super, a short Growth announcement.
    lhGrowth: post('lighthouse', lighthouse, '_super', {
      title: 'Weekly signups up 6%', postKind: 'announcement', channel: 'growth',
      text: 'Most of it from the new landing page; the paid share did not move.',
      now: ago(20),
    }),
  };
  // As an older version wrote it: the feed must show it as an ordinary post.
  const dir = join(ctx(orchard), 'automations', 'posts', '_super');
  let old = 0;
  for (const f of readdirSync(dir)) {
    const raw = readFileSync(join(dir, f), 'utf-8');
    const next = raw.replace(/("postKind":\s*)"report"/g, (_m, k: string) => { old += 1; return `${k}"needs-yes"`; });
    writeFileSync(join(dir, f), next);
  }
  if (old !== 1) throw new Error(`expected one old question, wrote ${old}`);
  process.stdout.write(`${JSON.stringify(refs)}\n`);
} else if (verb === 'cellar') {
  const [cellar, ref] = args;
  mkdirSync(join(ctx(cellar), 'knowledge'), { recursive: true });
  writeFileSync(join(ctx(cellar), 'knowledge', 'cellar-notes.md'), '# CELLAR-SECRET file\n');
  process.stdout.write(`${JSON.stringify({
    post: post('cellar', cellar, '_super', { title: 'CELLAR-SECRET plan', priority: 'priority', channel: 'growth', text: 'CELLAR-SECRET body', files: ['knowledge/cellar-notes.md'] }),
    global: post('cellar', cellar, 'rover', { title: 'CELLAR-SECRET from a global agent', priority: 'priority', text: 'CELLAR-SECRET rover' }),
    reply: post('cellar', cellar, '_super', { text: 'CELLAR-SECRET answer', replyTo: ref }),
  })}\n`);
} else if (verb === 'reply') {
  const [lighthouse, ref] = args;
  const reply = post('lighthouse', lighthouse, '_super', { text: LIGHTHOUSE_ANSWER, replyTo: ref });
  process.stdout.write(`${JSON.stringify({ reply })}\n`);
} else if (verb === 'bind') {
  // threads-avatar-is.mjs: a finished run's session on this machine, so a reply under its post resumes it.
  const [slug, runId] = args;
  const ok = recordAutomationSession(slug, '00000000-0000-4000-8000-0000000000aa', homedir(), Date.now(), undefined, runId);
  process.stdout.write(`${JSON.stringify({ bound: ok })}\n`);
} else {
  process.stderr.write(`unknown verb "${verb}"\n`);
  process.exit(2);
}
