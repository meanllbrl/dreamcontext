/**
 * The prompt hook's diet (overnight audit B1: MM-1, MM-3, MM-4, MM-7, MM-13): it searches on the
 * owner's words only, prints its long fixed blocks once per session, never cuts a hit's path, shows
 * a peer only when it earns it, and prints each hit's size.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RELAUNCH_FIRST_LEAD, RELAUNCH_PREFIX, SERVER_NOTE_PREFIX, TELEGRAM_QUOTED_LABELS, promptOwnerText, recallQuery, recallTurn } from '../../src/lib/agents/team-roster.js';
import { browserNote } from '../../src/server/chat-browser-note.js';
import { newWorkLead } from '../../src/lib/super/send-rotation.js';
import { defaultToolId } from '../../src/lib/agent-runtime/index.js';
import { cleanTurn } from '../../src/lib/owner-turn-text.js';
import { promptSurface } from '../../src/lib/rules-delivery.js';
import { refusedCallsText } from '../../src/lib/assistant/chat-registry.js';
import { HEREDOC_WRITE_TURN_HEAD } from '../../src/lib/heredoc-write.js';
import { ALLOW_TURN_HEAD, REWRITE_TURN_HEAD, rewriteTurnText } from '../../src/lib/super/inbox.js';
import { allowTurnText } from '../../src/lib/super/answer.js';
import { REVIEW_RERUN_TEXT } from '../../src/lib/super/review-gate.js';
import { isServerContinuationText } from '../../src/lib/usage-readers.js';
import { FIRST_PROMPT_LEAD, REASK_TEXT, RESUME_TEXT } from '../../src/lib/super/outbox.js';
import { inboundTurnText } from '../../src/lib/telegram/inbound.js';
import { readFileSync } from 'node:fs';
import { firstInSession, resetSessionOnce } from '../../src/lib/hook-delivery.js';
import {
  CONTEXT_GATE_REMINDER, PATTERN_BANNER_REMINDER, SUBAGENT_DISPATCH_REMINDER, hitSize, peerNamed, renderRecallBlock,
} from '../../src/cli/commands/hook.js';
import type { CorpusDoc, RecallHit } from '../../src/lib/recall.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmpHome = () => { const d = mkdtempSync(join(tmpdir(), 'dc-diet-')); dirs.push(d); return d; };

describe('recallQuery: the owner words, nothing a machine wrote (MM-1)', () => {
  it('a task notification is no query at all', () => {
    const n = '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent "Review the diff" completed</summary>\n<result>PASS: no Critical or Major findings in src/lib/x.ts</result>\n</task-notification>';
    expect(recallQuery(n)).toBeNull();
    expect(promptOwnerText(n)).toBeNull();
  });

  it('a Super event and a handoff turn are no query', () => {
    expect(recallQuery('[super events] child b1 finished: green, 3 commits')).toBeNull();
    expect(recallQuery('Handoff: continue the checkout work from the task')).toBeNull();
  });
  it('a relaunch continue or re-ask turn is no query; a lost first job keeps its job', () => {
    expect(recallQuery(RESUME_TEXT)).toBeNull();
    expect(recallQuery(REASK_TEXT)).toBeNull();
    expect(promptOwnerText(RESUME_TEXT)).toBeNull();
    expect(recallQuery(`${FIRST_PROMPT_LEAD}Fix the login bug on the checkout page.`)).toBe('Fix the login bug on the checkout page.');
  });
  it('the mirrored relaunch texts match the outbox (drift)', () => {
    expect(FIRST_PROMPT_LEAD).toBe(RELAUNCH_FIRST_LEAD);
    for (const t of [RESUME_TEXT, REASK_TEXT, FIRST_PROMPT_LEAD]) expect(t.startsWith(RELAUNCH_PREFIX)).toBe(true);
  });
  it('a server note into a running session is no query, and the rules still ride', () => {
    const notes = [
      refusedCallsText([{ tool: 'Bash', text: 'rm -rf /tmp/x', boundary: null }]),
      allowTurnText('Bash', 'npm run build'),
      rewriteTurnText('Bash', 'rm -rf "$ROOT/home"'),
      REVIEW_RERUN_TEXT,
      `${HEREDOC_WRITE_TURN_HEAD} into /tmp/notes.md.`,
    ];
    for (const t of notes) {
      expect(t.startsWith(SERVER_NOTE_PREFIX)).toBe(true);
      expect(isServerContinuationText(t)).toBe(true);
      expect(recallQuery(t)).toBeNull();
      expect(promptOwnerText(`${t}\n<owner-language> He writes Turkish. </owner-language>`)).toBeNull();
      expect(promptSurface(t)).toBe('finished');
    }
    for (const h of [ALLOW_TURN_HEAD, REWRITE_TURN_HEAD, HEREDOC_WRITE_TURN_HEAD]) expect(h.startsWith(SERVER_NOTE_PREFIX)).toBe(true);
    // His own words that merely mention the server's tag still search.
    expect(recallQuery('why did the [dreamcontext server] note refuse my build?')).not.toBeNull();
  });
  it("the app's browser note on a message is not searched, in every variant (21% of 4 days of searches ran on it)", () => {
    const id = { kind: 'project' as const, name: 'Harbor' };
    for (const variant of ['has', 'temp', 'panel'] as const) {
      const note = browserNote(variant, id as unknown as Parameters<typeof browserNote>[1], '/Users/me/harbor');
      expect(note).toMatch(/^<dc-browser variant=/);
      expect(recallQuery(`why is the checkout slow?\n${note}`)).toBe('why is the checkout slow?');
      expect(recallTurn(`why is the checkout slow?\n${note}`)?.search).toBe('why is the checkout slow?');
      // Nothing of his beside it: no search at all.
      expect(recallQuery(note!)).toBeNull();
      expect(peerNamed(recallQuery(`fix the refund screen ${note}`)!, ['dreamcontext'])).toBe(false);
    }
  });
  it('the hook and the sleep packet leave out the same app blocks (one list)', () => {
    for (const tag of ['dc-browser variant=has', 'dreamcontext-instructions', 'super-models', 'owner-language']) {
      const text = `fix the refund screen <${tag}>app text here</${tag.split(' ')[0]}> today`;
      expect(recallQuery(text)).toBe('fix the refund screen today');
      expect(cleanTurn(text)).toMatchObject({ text: expect.not.stringContaining('app text') });
    }
    // His own words about a tag, and an unclosed one, stay.
    expect(recallQuery('what does the <dc-browser> note do')).toContain('note do');
    // Also with the app's real block after his mention.
    const real = '\n<dc-browser variant=has>\napp text\n</dc-browser>';
    expect(recallQuery(`what does the <dc-browser> note do in search${real}`)).toMatch(/note do in search$/);
    expect(recallQuery(`the <dc-browser note is searched, fix that${real}`)).toMatch(/fix that$/);
    const first = `<dc-browser> note is searched, fix that${real}`;
    expect(promptOwnerText(first)).toContain('note is searched, fix that');
    expect(promptOwnerText(first)).not.toContain('app text');
    expect(promptSurface(first)).toBe('owner');
  });
  it('the full-session lead ahead of new work is not searched; the work is (drift)', () => {
    const ladder = { nudgeAt: 200_000 } as unknown as Parameters<typeof newWorkLead>[0]['ladder'];
    const input = { enabled: true, ctx: 281_000, ladder, keep: false, tool: defaultToolId(), record: null } as unknown as Parameters<typeof newWorkLead>[0];
    for (const task of ['refund-screen', null]) {
      const lead = newWorkLead({ ...input, task });
      expect(lead).toMatch(/^\[dreamcontext\] This session is at/);
      expect(recallQuery(`${lead}\n\nFix the login bug on the checkout page.`)).toBe('Fix the login bug on the checkout page.');
    }
  });
  it('a sub-agent or teammate message is not the owner speaking', () => {
    const report = 'Another Claude session sent a message:\n<agent-message from="a1b2c3">\n[Subagent hand-back] The report follows:\n  REVIEW: the checkout flow in src/lib/pay.ts has two Major findings, retry loop and refund race\n</agent-message>\n\nThat "other Claude session" is an agent working inside this same session, so this was not typed by your user.';
    expect(recallQuery(report)).toBeNull();
    expect(recallQuery('<agent-message from="t9">still running the payment tests</agent-message>')).toBeNull();
    expect(recallQuery(report + '\nwhy is the checkout slow?')).toBe('why is the checkout slow?');
  });

  it('the server\'s hidden card-feedback turn is no query (it used to search on its own tag)', () => {
    const gate = '<dreamcontext-card-feedback>\n<owner-text-gate>\nYour last answer to him was not in Turkish. Write that same answer again, in Turkish only.\nDo not mention this note itself.\n</owner-text-gate>\n</dreamcontext-card-feedback>\n[owner language] The owner writes Turkish.';
    const skipped = '<dreamcontext-card-feedback>\nThe chat did NOT draw part of your last answer. The owner sees only this note where the card should be:\n- A run card spans two lines.\n</dreamcontext-card-feedback>';
    expect(recallQuery(gate)).toBeNull();
    expect(promptOwnerText(gate)).toBeNull();
    expect(recallQuery(skipped)).toBeNull();
    expect(recallQuery('  ' + skipped)).toBeNull();
  });

  it('a child kickoff keeps the job, drops the dev-server line and the brief path', () => {
    const p = 'If you start a dev server, pin its url (a `dream-view` pin) so the owner sees the site. Your job is B1. Read and follow /Users/me/brain/_dream_context/tmp/super-prompts/gece/brief.md';
    const q = recallQuery(p);
    expect(q).toBe('Your job is B1. Read and follow');
    expect(promptOwnerText(p)).toContain('/Users/me/brain/_dream_context/tmp/super-prompts/gece/brief.md');
  });

  it('the dock page header and a dictation tag are not searched', () => {
    expect(recallQuery('why is the checkout slow?\n\n[On page tasks view="board" filters=2]')).toBe('why is the checkout slow?');
    expect(recallQuery('<voice-take ref="v1" lang="tr" quality="ok"/>\nödeme ekranını düzelt')).toBe('ödeme ekranını düzelt');
  });

  it('drops the worktree preamble a child is born with', () => {
    const p = 'You work in your own git worktree: /Users/me/.claude-worktrees/x (branch super/x, repo /Users/me/r). cd there first, then work and commit only there. Never push and never merge into another branch. Fix the login bug.';
    expect(recallQuery(p)).toBe('Fix the login bug.');
  });

  it('a bare wrapper or a lone path is under 8 chars: null', () => {
    expect(recallQuery('/Users/me/projects/app/src/index.ts')).toBeNull();
    expect(recallQuery('ok')).toBeNull();
    expect(recallQuery('[On page tasks]')).toBeNull();
  });

  it('a Telegram reply searches on his words, not the Super message it replies to', () => {
    const superMsg = 'Kestrel build is ready. Should the Lumen voiceover be generated now? About 400 credits.\nSay go or wait.';
    const turn = inboundTurnText({ text: 'go, with music', reply_to_message: { text: superMsg } });
    expect(turn).toContain('Yanıtlanan mesaj: "');
    expect(recallQuery(turn)).toBe('go, with music');
    const quoted = inboundTurnText({ text: 'fix this line please', quote: { text: 'Lumen voiceover is 400 credits' } });
    expect(recallQuery(quoted)).toBe('fix this line please');
    // The header form the hub adds in front keeps working.
    const withHeader = `[Reply to message ref=abc123 from=super]\nquote: "Kestrel build is ready."\n\n${turn}`;
    expect(recallQuery(withHeader)).toBe('go, with music');
  });

  it('a forwarded Telegram message is what he brings: it stays searchable', () => {
    const fwd = inboundTurnText({ text: 'Lumen invoice for March is overdue', forward_origin: { type: 'user', sender_user_name: 'Mira' } });
    expect(recallQuery(fwd)).toContain('Lumen invoice for March is overdue');
  });

  it('the quoted-data labels mirror telegram/inbound.ts', () => {
    const src = readFileSync(new URL('../../src/lib/telegram/inbound.ts', import.meta.url), 'utf8');
    for (const label of TELEGRAM_QUOTED_LABELS) expect(src).toContain(`quotedData('${label}'`);
  });

  it('a plain owner prompt passes through, whitespace folded', () => {
    expect(recallQuery('how does   the\ncheckout work')).toBe('how does the checkout work');
  });

  it('keeps a relative path and a url (those name things he means)', () => {
    expect(recallQuery('look at src/lib/recall.ts and https://example.com/docs')).toBe('look at src/lib/recall.ts and https://example.com/docs');
  });
});

describe('firstInSession: the long blocks once, then one line (MM-3)', () => {
  it('true once per key, false after, true again after a SessionStart reset', () => {
    const home = tmpHome();
    expect(firstInSession('sess-1', 'authorization', home)).toBe(true);
    expect(firstInSession('sess-1', 'authorization', home)).toBe(false);
    expect(firstInSession('sess-1', 'gate', home)).toBe(true);
    expect(firstInSession('sess-2', 'authorization', home)).toBe(true);
    resetSessionOnce('sess-1', home);
    expect(firstInSession('sess-1', 'authorization', home)).toBe(true);
    expect(firstInSession('sess-2', 'authorization', home)).toBe(false);
  });

  it('no session id: always the full block', () => {
    const home = tmpHome();
    expect(firstInSession('', 'gate', home)).toBe(true);
    expect(firstInSession('', 'gate', home)).toBe(true);
  });

  it('the one-line forms together stay under 300 chars and keep their meaning', () => {
    const fixed = [SUBAGENT_DISPATCH_REMINDER, CONTEXT_GATE_REMINDER, PATTERN_BANNER_REMINDER].join('\n');
    // 300 → 340 (2026-11-20, hafiza-konu-skill): the gate's one line names skills again, so the skill
    // reminder reaches every turn it fits, not only the session's first.
    // 340 → 500 (2026-12-19, talimat-yuku C5): the gate's line replaces the whole multi-line gate on
    // every turn and carries the read-by-section command (owner rule 7wdrmcbi2l), so it is longer alone.
    expect(fixed.length).toBeLessThan(500);
    expect(SUBAGENT_DISPATCH_REMINDER).toMatch(/pre-authorized by the user/i);
    expect(SUBAGENT_DISPATCH_REMINDER).toMatch(/nothing ad-hoc/);
    expect(PATTERN_BANNER_REMINDER).toMatch(/update that file/);
    expect(CONTEXT_GATE_REMINDER).toMatch(/--sections/);
    expect(CONTEXT_GATE_REMINDER).toMatch(/skill/);
  });
});

describe('peerNamed (MM-7)', () => {
  it('a named peer is a mention, in any case and with a suffix', () => {
    expect(peerNamed('what did harbor decide about payments', ['harbor'])).toBe(true);
    expect(peerNamed("Harbor'un ödeme kararı", ['Harbor'])).toBe(true);
    expect(peerNamed('check the lighthouse app', ['harbor', 'Lighthouse'])).toBe(true);
  });
  it('an unnamed peer is never shown, however its files score', () => {
    expect(peerNamed('payments flow, wave map, fan-out agents', ['harbor'])).toBe(false);
  });
  it('a name inside another word is not a mention, and a too-short name never is', () => {
    expect(peerNamed('the harbored doubt', ['harbor'])).toBe(false);
    expect(peerNamed('go ab now', ['ab'])).toBe(false);
  });
  it("the CLI's own name used as the tool is no mention of a peer vault carrying that name", () => {
    const peers = ['dreamcontext'];
    expect(peerNamed('when done: dreamcontext tasks log invoice-fix "shipped"', peers)).toBe(false);
    expect(peerNamed('Run a full dreamcontext memory consolidation, then `dreamcontext sleep done`', peers)).toBe(false);
    expect(peerNamed('[dreamcontext] This session is at ~300k context tokens', peers)).toBe(false);
    expect(peerNamed('slot in $DREAMCONTEXT_AUTOMATION_SLOT; use the dreamcontext CLI as needed', peers)).toBe(false);
    expect(peerNamed('open the harbor-dreamcontext folder and ask dreamcontext-explore', peers)).toBe(false);
  });
  it('the CLI name as the project, beside a command line, still counts', () => {
    const peers = ['dreamcontext'];
    expect(peerNamed("dreamcontext'te bu nasıl çalışıyordu", peers)).toBe(true);
    expect(peerNamed('ask dreamcontext about its recall judge', peers)).toBe(true);
    expect(peerNamed('run dreamcontext builder heavy, then check how dreamcontext ranks files', peers)).toBe(true);
    // Any other peer name keeps the plain rule: a command word after it is no exception.
    expect(peerNamed('harbor tasks are late', ['harbor'])).toBe(true);
  });
});

describe('recall render: sizes and capped snippets (MM-4, MM-13)', () => {
  const hit = (slug: string, body: string, snippet: string): RecallHit => ({
    doc: { type: 'knowledge', path: `/v/${slug}.md`, relPath: `knowledge/${slug}.md`, slug, title: slug, description: '', tags: [], body } as unknown as CorpusDoc,
    score: 5, rankScore: 5, snippet,
  });
  it('prints each hit with its size and caps a long Why line', () => {
    const lines = renderRecallBlock([hit('big', 'x'.repeat(24_400), 'y'.repeat(900))], 'BM25');
    expect(lines[2]).toBe('  [knowledge] knowledge/big.md  (24k chars)');
    expect(lines[3]!.length).toBeLessThanOrEqual('    Why: '.length + 200);
    expect(hitSize('abc')).toBe('3 chars');
  });
});
