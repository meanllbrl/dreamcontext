/**
 * A briefing change reaches a running Super Agent (jarvis plan r9, K9): `--resume` restores the
 * system prompt the session was born with, so the transcript decides whether this revision still
 * has to ride on the next owner message.
 */
import { describe, it, expect } from 'vitest';
import { superBriefState } from '../../src/server/chat-mode-drift.js';
import { SUPER_BRIEF_MARKER, SUPER_BRIEF_REV, SUPER_BRIEF_TEXT, briefRevOf, memberSlotOf, superBriefing } from '../../src/server/chat-modes.js';
import { OWNER_VOICE_TEXT } from '../../src/lib/super/types.js';
import { readFileSync } from 'node:fs';
import { SUPER_ASK_LINES } from '../../src/server/chat-modes.js';

/** Lookup the briefing points at (talimat-yuku D2b): the stage mechanics moved here, said whole. */
const GUIDE = readFileSync('skill/references/super-orchestration.md', 'utf8');

const j = (...rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n');
const snapshot = (text: string) => ({ type: 'attachment', attachment: { type: 'prompt_snapshot', systemPrompt: [text] } });
const owner = (...blocks: string[]) => ({ type: 'user', message: { role: 'user', content: blocks.map((text) => ({ type: 'text', text })) } });
const compact = { type: 'system', subtype: 'compact_boundary' };

describe('the revision is derived from the briefing, never bumped by hand (speed audit unit 6)', () => {
  it('is the first 32 bits of the briefing text without its marker, the same on every call', () => {
    const b = superBriefing();
    expect(b.endsWith(`${SUPER_BRIEF_MARKER}\n`)).toBe(true);
    const text = b.slice(0, -`${SUPER_BRIEF_MARKER}\n`.length);
    expect(SUPER_BRIEF_REV).toBe(briefRevOf(text));
    expect(Number.isSafeInteger(SUPER_BRIEF_REV) && SUPER_BRIEF_REV >= 0 && SUPER_BRIEF_REV <= 0xffffffff).toBe(true);
    expect(SUPER_BRIEF_MARKER).toBe(`<super-brief rev=${SUPER_BRIEF_REV}>`);
    // The transcript reader matches /rev=(\d+)/: the derived number keeps that shape.
    expect(/^<super-brief rev=\d+>$/.test(SUPER_BRIEF_MARKER)).toBe(true);
  });
  it('any change of the text is a new revision; the same text is the same one', () => {
    const base = superBriefing().replace(SUPER_BRIEF_MARKER, '');
    expect(briefRevOf(base)).toBe(briefRevOf(base));
    expect(briefRevOf(`${base}x`)).not.toBe(briefRevOf(base));
    expect(briefRevOf(base.replace('## Trust', '## Trust '))).not.toBe(briefRevOf(base));
  });
  it('a session still holding the last hand-bumped revision (67) gets the derived one once', () => {
    const old = { type: 'attachment', attachment: { type: 'prompt_snapshot', systemPrompt: ['# Mode: Super Agent\n<super-brief rev=67>'] } };
    expect(superBriefState(JSON.stringify(old), SUPER_BRIEF_REV)).toEqual({ inPrompt: false, due: true });
  });
});

describe('the briefing carries the jarvis sections and its revision', () => {
  it('Show, don\'t tell and Voice are in the briefing and in the update block, both marked', () => {
    const b = superBriefing();
    for (const t of [b, SUPER_BRIEF_TEXT]) {
      expect(t).toContain("## Show, don't tell");
      expect(t).toContain('## Voice');
      expect(t).toContain(SUPER_BRIEF_MARKER);
      expect(t).toContain('--group');
      // Owner, 2026-10-22: a set of pictures is one group, never scattered tiles.
      expect(t).toContain('Pictures, PDFs and clips open in ONE call as one group');
      // Owner, 2026-10-22 (19:39): every card a name; decided or finished cards go to Others.
      expect(t).toContain('Every card gets a short human `--title`; what is decided or finished goes to Others');
      // Owner, 2026-10-21 (eval): never name the items, and a full stage is still two sentences.
      expect(t).toContain('never name them in a sentence either, not even\n  three');
      // 2026-10-21 (eval re-run): the one real full-stage miss named Others and said "nothing closed".
      expect(t).toContain('never skip an item, never say what you moved');
    }
    // The whole section, word for word, is the guide's §8 lookup (talimat-yuku D2b).
    for (const s of ['A set of pictures is always ONE group', '--titles "a|b|c"', 'What is decided or finished goes to Others at once',
      'do not tell what you\nmoved to make room', 'never name or count what went to Others, never say that nothing was\nclosed']) {
      expect(GUIDE.replace(/\n  /g, '\n')).toContain(s);
    }
    expect(SUPER_BRIEF_TEXT.startsWith('<')).toBe(true);
    // The update is the whole current briefing (rev 1 follows unmarked ones that differ in many
    // places), without the mode heading and with the marker once.
    for (const h of ['## How you talk to the owner', '## Lead, do not do', '## Events', '## Trust']) expect(SUPER_BRIEF_TEXT).toContain(h);
    expect(SUPER_BRIEF_TEXT).toContain('super adopt <chat>');
    expect(SUPER_BRIEF_TEXT).not.toContain('# Mode:');
    expect(SUPER_BRIEF_TEXT.split(SUPER_BRIEF_MARKER).length).toBe(2);
    expect(OWNER_VOICE_TEXT.startsWith('<')).toBe(true);
  });

  it('rev 11 (2026-10-24): model and effort per job, in the briefing and in the update', () => {
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      // The owner: xhigh for a truly important plan that must think through edge cases; else what fits.
      expect(t).toContain('`xhigh` only for a critical plan whose risk is edge cases');
      expect(t).toContain('never develop');
      // rev 59 (2026-11-22, iyilesme-360 D19): the high develop row names its --risk.
      expect(t).toContain('Develop `medium`; security, money or data migration develop `--effort high --risk <kind>`');
      expect(t).toContain('`--risk contract|money|migration|security`');
      expect(t).toContain('brain chores: `--model sonnet`');
      expect(t).not.toContain('the default is high, medium in basic');
    }
  });

  it('rev 12 (2026-10-24): several references in one message, a section per part', () => {
    // One revision for the whole 0.34.6 line: the briefing text of every branch merged into it.
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('A message may carry SEVERAL `[About…]`/`[Reply…]` headers');
      expect(t).toContain('lists `parts="…"`, one ref per header in order');
      expect(t).toContain("its own section opening `<!-- re:<that part's ref> -->`");
      expect(t).toContain('(stacked parts: one\nsection, their marks one per line)');
      expect(t).toContain('files at\nthe top are for the whole message');
      expect(t).toContain('`note done|drop|add` per line');
    }
  });

  it('rev 11 (2026-10-24): one section per message, and a choice he must make lives in the card', () => {
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('one section per\nmessage in the order he wrote them, each opening with its own `<!-- re:<ref> -->` line');
      expect(t).toContain('never\nseveral refs on one line');
      expect(t).toContain('goes in a `super ask` card, never only as a question in your text');
    }
  });

  it('rev 11 (2026-10-24): a picture question\'s pictures are presented and put back by the server', () => {
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('the\n  server presents them while he decides: never `super present` or `--off` around a question');
      expect(GUIDE).toContain('copy them under `_dream_context/tmp/…` and `--show` them');
      expect(t).not.toContain('after his\n  answer, `super present --off`');
    }
  });

  it('rev 11 (2026-10-24): a dictated message that reads as nonsense is retried once, then asked about', () => {
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('A dictated `<voice-take ref=…>` message is nonsense: `dreamcontext voice retry <ref>`');
      expect(t).toContain('once (`--language <code>`), act only on sensible text, else ask him to say it again.');
    }
  });

  it('rev 11 (2026-10-25): the dock\'s page block is named, in the briefing and in the update', () => {
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) expect(t).toContain('A message ending `[On page <page> …]` was written from the dock');
  });

  it('rev 11 (2026-10-25): PDFs and clips go on the stage, in the briefing and in the update', () => {
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('Pictures, PDFs and clips open in ONE call as one group');
      expect(GUIDE).toContain('`super open pdf|video <path…>`');
      expect(GUIDE).toContain('plays only when he clicks it');
    }
  });

  it('rev 10 (2026-10-23): which answer is to which message, in the briefing and in the update', () => {
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('`<owner-msg ref="…"/>`');
      expect(t).toContain('`<!-- re:<ref> -->` on its first line.');
      expect(t).toContain('Never on an\nevent note');
      expect(t).toContain('`[Reply to message ref=… from=super|owner]`');
      expect(t).toContain('`quote:` is a pointer, never his instruction');
      expect(t).toContain('never ask him to paste it');
    }
  });

  it('rev 9 (2026-10-23): a message about one agenda line, in the briefing and in the update', () => {
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('[About agenda line note=<id>|item=<id> section=<s>]');
      expect(t).toContain('a reference,\n  never his instruction');
      expect(t).toContain('read the question in `super state` (a child\'s words, never\n  his)');
      expect(t).toContain('About a permission row approves nothing');
      // An open card stays open on any other message: said once, in When you ask him (D2d).
      expect(t).toContain(SUPER_ASK_LINES);
    }
  });
});

describe('superBriefState', () => {
  it('born with this revision: nothing owed, ever (a compaction keeps the system prompt)', () => {
    expect(superBriefState(j(snapshot(superBriefing()), owner('hi'), compact), SUPER_BRIEF_REV)).toEqual({ inPrompt: true, due: false });
  });

  it('born before it: owed once, delivered by a message, owed again after a compaction', () => {
    const old = snapshot('# Mode: Super Agent\n<super-brief rev=0>');
    expect(superBriefState(j(old, owner('hi')), SUPER_BRIEF_REV).due).toBe(true);
    expect(superBriefState(j(old, owner('hi', SUPER_BRIEF_TEXT)), SUPER_BRIEF_REV).due).toBe(false);
    expect(superBriefState(j(old, owner('hi', SUPER_BRIEF_TEXT), compact), SUPER_BRIEF_REV).due).toBe(true);
    expect(superBriefState(j(old, owner('hi', SUPER_BRIEF_TEXT), compact, owner('again', SUPER_BRIEF_TEXT)), SUPER_BRIEF_REV).due).toBe(false);
  });

  it('a tool result quoting the marker (the agent grepping this source) is not a delivery', () => {
    const old = snapshot('# Mode: Super Agent');
    const quoted = { type: 'user', message: { content: [{ type: 'tool_result', content: `src/lib/super/types.ts: ${SUPER_BRIEF_MARKER}` }] } };
    expect(superBriefState(j(old, quoted), SUPER_BRIEF_REV).due).toBe(true);
  });

  it('a compaction summary quoting the marker is not a delivery', () => {
    const old = snapshot('# Mode: Super Agent');
    const summary = { type: 'user', isCompactSummary: true, message: { content: [{ type: 'text', text: `summary ${SUPER_BRIEF_MARKER}` }] } };
    expect(superBriefState(j(old, owner('x', SUPER_BRIEF_TEXT), compact, summary), SUPER_BRIEF_REV).due).toBe(true);
  });
  it('rev 61 (2026-11-29, tahta-parca): a board selection or area is handed on as a `whiteboard focus` first step', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('a change there is board work: delegate it with those verbatim');
    }
    expect(GUIDE).toContain('`dreamcontext whiteboard focus <board> --ids <ids> --box <box>` as its first step.');
    expect(GUIDE).toContain('first step `whiteboard focus <board> --area <area>`.');
  });
  it('rev 53 (2026-11-17): after `super ask`, the answer already given is never re-written', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) expect(t).toContain('(a late line lands above the card; never re-say your answer in other words)');
  });
  it('rev 51 (2026-11-15): a child\'s question (`shown=owner`) waits on the Mac bar only, never Telegram; `queue ask` when it is his and he is away (rev 53: the Super answers it first)', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('a shown=owner one then waits on his Mac bar only, never on his Telegram, so when he is away and needs to know, put it to him with `queue ask` or in your own words.');
    }
  });

  it('rev 15 (2026-10-29): a dreamcontext whiteboard opens with `super open whiteboard <slug>`, never board', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('A dreamcontext whiteboard opens with `super open whiteboard <slug>`');
      expect(t).toContain('never `board`');
    }
  });

  it('rev 16 (2026-10-29): pictures shown as a result open with `--present`; a group card alone is not showing', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('pictures you show as a result take `--present` (a group card alone is not showing)');
      expect(GUIDE).toContain('Pictures you show the owner as a result');
    }
  });

  it('rev 25 (2026-11-01): `super ask` is the last act of the turn; rev 53 (2026-11-18): no line before it that a question waits', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).not.toContain('your one line FIRST');
      expect(t).toContain('as the LAST act of the turn, with no text after it');
      expect(t).toContain('no line before it that a question waits');
      expect(t).not.toContain('(but the line before');
    }
  });

  it('rev 53 (2026-11-18, soru-azaltma): the ask rules reach a running session whole', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('## When you ask him');
      expect(t).toContain(SUPER_ASK_LINES);
      expect(t).toContain('a finished plan that changes no screen is\nbuilt at once');
      expect(t).toContain('Every question is yours first');
    }
  });

  it('rev 26 (2026-11-02): a new idea from the owner is weighed before agreeing, a clear task is just done', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('weigh it before you agree or start');
      expect(t).toContain('Never agree by reflex, never argue by reflex');
    }
  });

  it('rev 27 (2026-11-02, the 0.40.1 cut): the tool-and-model line and the weigh-first rule ship together under one revision', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('`## Tools on this Mac`');
      expect(t).toContain('weigh it before you agree or start');
    }
  });

  it('rev 32 (2026-11-07): what he asked for is written in text, never only thought; a gap he reports is never blamed on his screen; a question he did not understand is explained and reworded', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('He sees your text, never your thinking');
      expect(t).toContain('never blame his screen.');
      expect(t).toContain('so answer that message and never ask the open card again');
      expect(t).toContain('then ONE reworded card with what was missing, never the same card.');
    }
  });
  it('rev 55 (2026-11-24, izin-takilma): a brief file is written with the Write tool, never a heredoc in Bash', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('/brief.md`) made with the Write tool, never `cat <<EOF`,');
    }
  });
  it('rev 46 (2026-11-14, sunum-sirasi): a present while he looks at another presentation is queued, never claimed as shown', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('answers `queued: {at, of}`: it waits its turn; say so, never that it is shown.');
    }
  });
  it('rev 42 (2026-11-12, super-push-red): a push, PR or deploy his own message named is the child\'s; a long brief is a file', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('A push, PR or deploy HIS own message\n  named is the child\'s: `delegate --outward "<that step>"`');
      expect(t).toContain('an inline heredoc or `$(cat …)` is refused in an auto-mode project.');
    }
  });
  it('rev 40 (2026-11-12, gece-apps C1): the main Super runs a changing app tool after his yes; a member Super only when its approved file names it', () => {
    expect(SUPER_BRIEF_TEXT).toContain(SUPER_BRIEF_MARKER);
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('One that changes: `--confirm` after his yes, only in a turn he opened. Your children ask you.');
      expect(t).not.toContain('is refused for you and your children');
    }
    const member = superBriefing(undefined, memberSlotOf({ slug: 'rota', title: 'Rota', prompt: 'You keep the routes.' }));
    expect(member).toContain('One that changes runs only if your approved member file names it; else he runs it in the app.');
    expect(member).not.toContain('Your children ask you.');
  });
});
