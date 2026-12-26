/**
 * Unit tests for the Chat view's "draw the board, don't link to it" server half:
 *
 *   • `GET /api/agent/board-assets` — the images an Excalidraw board embeds by wikilink.
 *     Without it a board drawn in the transcript renders with every screenshot blank, so the
 *     load-bearing behaviors are that it RESOLVES the board's own links and that it does not
 *     become a second, wider file reader (the containment + images-only rules).
 *   • `isShellSafePath` — the guard on the one argv element of the chat spawn that isn't a
 *     fixed literal or a whitelist-sanitized token (the briefing file's tmpdir path).
 *   • `CHAT_SURFACE_BRIEFING` — the briefing is what makes the agent USE any of this, and it
 *     is only correct while it names the shapes the client actually parses.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { handleAgentBoardAssets, isShellSafePath } from '../../src/server/routes/agent-chat.js';
import { CHAT_SURFACE_BRIEFING } from '../../src/server/chat-surface.js';
import { fileURLToPath } from 'node:url';

/** A 1×1 PNG — real bytes, so `sharp` (when present) has something valid to re-encode. */
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function board(fileId: string, link: string): string {
  return [
    '# Board', '', '## Embedded Files', `${fileId}: [[${link}]]`, '', '%%', '## Drawing',
    '```json', '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}', '```',
  ].join('\n');
}

function makeRes(): { res: ServerResponse; status: () => number; body: () => any } {
  let statusCode = 0;
  const chunks: Buffer[] = [];
  const res = {
    setHeader() { /* not asserted here */ },
    writeHead(code: number) { statusCode = code; return res; },
    end(chunk?: Buffer | string) { if (chunk) chunks.push(Buffer.from(chunk)); },
    on() { return res; },
    destroy() { /* noop */ },
  } as unknown as ServerResponse;
  return {
    res,
    status: () => statusCode,
    body: () => {
      if (!chunks.length) return undefined;
      const text = Buffer.concat(chunks).toString('utf-8');
      try { return JSON.parse(text); } catch { return text; }
    },
  };
}

function makeGet(path: string): IncomingMessage {
  return { url: `/api/agent/board-assets?path=${encodeURIComponent(path)}`, headers: {} } as unknown as IncomingMessage;
}

const noParams: Record<string, string> = {};

let projectRoot: string;
let contextRoot: string;
let outsideRoot: string;

beforeEach(() => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  projectRoot = join(tmpdir(), `dc-board-assets-${stamp}`);
  outsideRoot = join(tmpdir(), `dc-board-outside-${stamp}`);
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  mkdirSync(join(projectRoot, 'boards', 'assets'), { recursive: true });
  mkdirSync(outsideRoot, { recursive: true });
  writeFileSync(join(projectRoot, 'boards', 'assets', 'shot.png'), PNG_1PX);
  writeFileSync(join(projectRoot, 'boards', 'notes.txt'), 'not an image\n', 'utf-8');
  writeFileSync(join(outsideRoot, 'secret.png'), PNG_1PX);
  process.env.DREAMCONTEXT_DESKTOP = '1';
});

afterEach(() => {
  delete process.env.DREAMCONTEXT_DESKTOP;
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(outsideRoot, { recursive: true, force: true });
});

describe('handleAgentBoardAssets — gates', () => {
  it('403s when not in the desktop app', async () => {
    delete process.env.DREAMCONTEXT_DESKTOP;
    const { res, status } = makeRes();
    await handleAgentBoardAssets(makeGet('boards/b.excalidraw.md'), res, noParams, contextRoot);
    expect(status()).toBe(403);
  });

  it('400s with no path', async () => {
    const { res, status } = makeRes();
    const req = { url: '/api/agent/board-assets', headers: {} } as unknown as IncomingMessage;
    await handleAgentBoardAssets(req, res, noParams, contextRoot);
    expect(status()).toBe(400);
  });

  // The FILE decides, not the notation: a traversal reference names the same thing as its
  // absolute twin, so it gets the same answer as the test below — asked for, never read.
  it('never reads outside the project on a traversal attempt — it asks for consent instead', async () => {
    const { res, status, body } = makeRes();
    await handleAgentBoardAssets(makeGet('../../../etc/passwd'), res, noParams, contextRoot);
    expect(status()).toBe(403);
    expect(body()?.error).toBe('needs_grant');
    expect(body()?.files).toBeUndefined();
  });

  it('asks for consent (403 needs_grant) for a board outside the project', async () => {
    writeFileSync(join(outsideRoot, 'b.excalidraw.md'), board('aaaaaaaa11', 'secret.png'), 'utf-8');
    const { res, status, body } = makeRes();
    await handleAgentBoardAssets(makeGet(join(outsideRoot, 'b.excalidraw.md')), res, noParams, contextRoot);
    expect(status()).toBe(403);
    expect(body()?.error).toBe('needs_grant');
  });

  it('404s a board that is not there', async () => {
    const { res, status } = makeRes();
    await handleAgentBoardAssets(makeGet('boards/missing.excalidraw.md'), res, noParams, contextRoot);
    expect(status()).toBe(404);
  });

  it('404s a directory rather than trying to read it as a board', async () => {
    const { res, status } = makeRes();
    await handleAgentBoardAssets(makeGet('boards'), res, noParams, contextRoot);
    expect(status()).toBe(404);
  });
});

describe('handleAgentBoardAssets — resolution', () => {
  it('resolves a bare wikilink against the board folder’s assets/ subfolder', async () => {
    writeFileSync(join(projectRoot, 'boards', 'b.excalidraw.md'), board('abc123def456', 'shot.png'), 'utf-8');
    const { res, status, body } = makeRes();
    await handleAgentBoardAssets(makeGet('boards/b.excalidraw.md'), res, noParams, contextRoot);
    expect(status()).toBe(200);
    const files = body().files;
    expect(Object.keys(files)).toEqual(['abc123def456']);
    expect(files.abc123def456.dataURL).toMatch(/^data:image\/(webp|png);base64,/);
  });

  it('resolves a project-root-relative wikilink', async () => {
    writeFileSync(
      join(projectRoot, 'boards', 'b.excalidraw.md'),
      board('abc123def456', 'boards/assets/shot.png'),
      'utf-8',
    );
    const { res, body } = makeRes();
    await handleAgentBoardAssets(makeGet('boards/b.excalidraw.md'), res, noParams, contextRoot);
    expect(Object.keys(body().files)).toEqual(['abc123def456']);
  });

  it('returns an empty map for a board that embeds nothing — not an error', async () => {
    writeFileSync(join(projectRoot, 'boards', 'b.excalidraw.md'), '# Board\n\n## Embedded Files\n', 'utf-8');
    const { res, status, body } = makeRes();
    await handleAgentBoardAssets(makeGet('boards/b.excalidraw.md'), res, noParams, contextRoot);
    expect(status()).toBe(200);
    expect(body().files).toEqual({});
  });

  it('serves images ONLY — a non-image wikilink is skipped, not read', async () => {
    writeFileSync(join(projectRoot, 'boards', 'b.excalidraw.md'), board('abc123def456', 'notes.txt'), 'utf-8');
    const { res, body } = makeRes();
    await handleAgentBoardAssets(makeGet('boards/b.excalidraw.md'), res, noParams, contextRoot);
    expect(body().files).toEqual({});
  });

  it('will not follow a wikilink out of the project, even from a board inside it', async () => {
    writeFileSync(
      join(projectRoot, 'boards', 'b.excalidraw.md'),
      board('abc123def456', '../../../../../../etc/hosts'),
      'utf-8',
    );
    const { res, status, body } = makeRes();
    await handleAgentBoardAssets(makeGet('boards/b.excalidraw.md'), res, noParams, contextRoot);
    expect(status()).toBe(200);
    expect(body().files).toEqual({});
  });
});

describe('isShellSafePath', () => {
  it('accepts a real temp path', () => {
    expect(isShellSafePath('/var/folders/ab/T/dreamcontext-chat-surface-1234.md')).toBe(true);
    expect(isShellSafePath('/tmp/dc_x-1.md')).toBe(true);
  });

  it('rejects anything a shell would interpret', () => {
    for (const bad of [
      '/tmp/a b.md', '/tmp/a"b.md', "/tmp/a'b.md", '/tmp/$(id).md', '/tmp/a`id`.md',
      '/tmp/a;id.md', '/tmp/a|id.md', '/tmp/a\\b.md', '/tmp/a\nb.md', '',
    ]) {
      expect(isShellSafePath(bad), bad).toBe(false);
    }
  });
});

describe('CHAT_SURFACE_BRIEFING', () => {
  it('names every render shape the client actually parses', () => {
    // A capability named here but not rendered is a promise the UI breaks; one rendered but
    // not named is unreachable. Both directions are the point of this marker test.
    expect(CHAT_SURFACE_BRIEFING).toContain('dream-actions');
    expect(CHAT_SURFACE_BRIEFING).toContain('.excalidraw.md');
    for (const kind of ['task', 'knowledge', 'core', 'file', 'board', 'reveal', 'ask']) {
      expect(CHAT_SURFACE_BRIEFING, kind).toContain(`\`${kind}\``);
    }
  });

  /**
   * A BUDGET, not a technical limit — the briefing is appended to the system prompt of every
   * chat turn, so every character is paid for on every turn. Raised 3000 → 3400 on 2026-08-02
   * when the highlighter (`==phrase==`, plus the `!`/`+` pens) was added: the ceiling had been
   * sitting at 2992/3000, so the next capability was always going to move it. Moving it is
   * allowed; moving it SILENTLY is what this test exists to prevent. Spend the headroom on a
   * capability, not on prose — and compress the prose before raising the number again.
   *
   * Raised 3400 → 4300 on 2026-08-23 for the shelf's two `dream-view` types (`pin` +
   * `progress`), which cost 695 characters INCLUDING both fenced examples — the
   * chat-surface-lockstep test requires one worked example per `VIEW_TYPES` member, so an
   * example is not prose and cannot be cut. The prose around them was compressed from 963 to
   * 695 before this number moved, per the rule above.
   *
   * AND a correction the raise turned up: the briefing had ALREADY drifted to 3491 — over the
   * 3400 ceiling — before this change, so this assertion was red on `main` and the drift that
   * put it there went in without moving the number. That is exactly the silent creep this
   * test exists to catch, which means it was not being run (or not being read) at the moment
   * it fired. The 4300 below covers 4186 actual; the next capability should compress before
   * it spends the remaining ~114.
   *
   * Raised 4300 → 4600 on 2026-08-25 for the pin DROP — the shelf's only retirement path, and
   * the fix for a tag line that filled up with conditions the session had long since resolved
   * (owner report, same day). It cost 313 characters: 57 for the fenced example, which the
   * chat-surface-lockstep test now requires and which is therefore not prose, and 256 for the
   * rule that stops a stale pin being created in the first place. Compression came first, per
   * the rule above: the shelf paragraph was rewritten from 1020 characters to 734 in the same
   * edit — the update sentence and "pin what only you know" were folded into the new one
   * rather than left to say the same thing twice. The 4600 covers 4499 actual.
   *
   * Raised 4600 → 8000 on 2026-08-26, and this one is a STEP CHANGE rather than another
   * capability's rent, so it deserves more than a line. The typed `chart` and `page` payloads
   * retired that day and `dream-html` replaced them: the agent now AUTHORS the presentation
   * instead of naming a widget the app validates. That moved two things into this file that
   * had lived in code. The `dc-` CLASS VOCABULARY (~1.2KB) is one — it is the schema now, and
   * an agent that has to guess class names emits unstyled markup, which is precisely the
   * broken promise the lockstep rule forbids; it is no more prose than a fenced example is.
   * The STEERING (~0.9KB: draw complex structure, render a decision's options rather than
   * describing them) is the other, and it is the owner's actual ask — "düz ve uzun yazıları
   * okumak yoruyor", "iki tasarım arasında seçim yaptıracaksa iki html göstersin" — which no
   * validator can enforce from the client side. Retiring chart/page paid back ~700 characters
   * and two trim passes took the draft from 8035 to 7512 before this number moved. The 8000
   * covers 7512 actual. The rule above is unchanged and now matters more: compress prose
   * before raising this again, and if the class list is what grows, ask first whether the KIT
   * should shrink.
   *
   * Raised 8000 → 8200 on 2026-08-26 (same day, second pass) for two owner rules the first
   * draft left unsaid, both traced to one real block: a 15KB static wall the owner opened and
   * said "interactive değil" to. (1) INTERACTION IS THE DEFAULT WHEN THERE ARE TWO VIEWS —
   * the old line ("use them when interaction helps, not for decoration") read as a hedge and
   * the agent stacked every cut down one page instead of letting the reader switch. (2) "IN A
   * NUTSHELL, NOT A REPORT" — there was no length ceiling at all, so a 15KB block was within
   * spec. They are one rule from two sides: switching is what makes a block short. The prose
   * was compressed FIRST, per the rule above — six passes (the intro, the decision bullet,
   * the copy/click bullet, the kit paragraph, the sandbox paragraph, the closing line) paid
   * back ~250 characters before this number moved. The 8200 covered 7960 actual.
   *
   * Raised 8200 → 8600 on 2026-08-28 for a FIFTH view type, `checkout` — the channel an agent
   * corrects the shelf's branch chip on when its work lives in a checkout it is not standing
   * in (a split brain: cwd in the brain repo, edits in a linked repo's worktree). Undocumented
   * it would be a capability nothing reaches, which is this project's own recorded failure
   * mode. Same order as last time: the prose was compressed first — the OUT-of-it lead-in, the
   * nutshell paragraph, and a third `dream-actions` example that only restated a kind the
   * prose beneath it already names — paying back ~200 of the 550 the section cost. The 8600
   * covers 8529 actual.
   *
   * Raised 8600 → 8900 on 2026-09-02 for the SUB-AGENT REPORT rule. Not a new capability this
   * time but a CONTRADICTION that has to be stated: the Agent tool's own description tells the
   * model "the agent's final report is not shown to the user", which is why a reviewer's whole
   * report was re-typed into the chat column as flat prose (owner report 09-02). Now that a
   * landed run renders as its own expandable report card that sentence is false here — and a
   * briefing that stays silent leaves the wrong instruction as the only one in context. Same
   * order as the last two raises: the prose was compressed first — the nutshell paragraph, the
   * dc-kit paragraph, and the rule's own first draft (six lines cut to four) — paying back
   * ~250 of the 511 it cost. That put the briefing at 8850.
   *
   * The number here is 9700 rather than 8900 because a SECOND change landed in the same
   * working tree while this one was being written: the "Tone is MEANING, not decoration" /
   * "Fit the box to the content" paragraph and its `dc-doc--hug` / `dc-table-wrap` /
   * `dc-flow-node--*` class additions (~795 chars). Its own accounting belongs to whoever
   * ships it; recorded here so the jump from 8850 to 9645 actual is explainable rather than
   * looking like one rule that cost 1100 characters. The 9700 covers 9645 actual.
   *
   * 9700 -> 9800 on 2026-09-02, for 77 characters: how a `dc-tabs` tablist maps to its
   * panels ("tab N opens panel N"). That line is not decoration — the previous wording said
   * only "`dc-tabs` … need none", an author wrote the obvious button tablist, and the block
   * rendered as a tab bar over an EMPTY BOX (owner screenshot; the kit and the host tab
   * script now cover the markup, and this says which panel a tab opens). Actual 9670, so
   * the next rule has room without a third bump.
   *
   * 2026-09-11: the bound stays at 9800 and the briefing got SHORTER (9764 → 9383) while
   * inverting its default. The "Draw it, don't narrate it" section — which sent every
   * structured answer into a block and produced seven owner screenshots of blocks harder
   * to read than the prose they replaced — became "Prose first. Draw only what prose cannot
   * hold": three things earn a block (a diagram, an interactive view, a deck), a named list
   * of what never does, and a dc-graph (nodes + edges the kit lays out and draws) as the one
   * example. Paid for by retiring the dc-flow vocabulary and the decision-on-screen bullet.
   *
   * 9800 -> 11200 on 2026-09-19, and this one is a RAISE, not a saving — the only one on
   * this list where prose was not found to cut. The surface gained two capabilities whose
   * entire delivery mechanism is this file: the `secret` card (a credential reaches disk
   * without passing through the agent) and the `run` card (an interactive command runs in a
   * PTY inside the transcript, and reports its exit back). Both were asked for as the two
   * things that still forced the user out of the session. Each is a paragraph plus one
   * example, compressed twice before this number moved; ~1,600 characters for two capability
   * grants, against a briefing whose remaining prose is one rule per sentence, most of them
   * bought with a regression. The standing instruction is to cut prose before raising the
   * bound — the cut was attempted, and every candidate turned out to be a rule that would
   * re-open something. Deleting one of those to save ~400 tokens a turn is the worse trade,
   * and saying so here is the price of moving the number. Actual 10,992.
   *
   * 11200 -> 11400 on 2026-09-22, for the EIGHTH `dream-view` type: `agent-thread`, a run's
   * channel drawn from disk (the agent names its own agent, the app draws the thread — the
   * same bargain `insight` and `progress` strike, and the reason a retyped exchange cannot
   * fork the file the Agents page reads). One sentence plus one example, 156 characters.
   *
   * The cut was attempted first, as the rule requires, and ONE candidate was found: the
   * closing "Nothing else about how you do the work changes." (47 chars) — a reassurance,
   * not a rule, and the only sentence in the file that isn't one. It is gone. Three others
   * were examined and REJECTED, recorded here so the next person does not re-derive them:
   *   • the `secret` section (~700) — the 9800->11200 raise above was BOUGHT for the secret
   *     and run cards; cutting one re-opens exactly what was paid for;
   *   • the `pin` drop + `checkout` reset example fences (~94) — the prose says WHEN to drop
   *     ("drop it once there is none left"), never HOW, and the validator drops an unknown
   *     key with a notice, so an agent guessing `{"remove":true}` gets a silent no-op;
   *   • the `dc-` class vocabulary — the kit-lockstep test below pins it as the schema an
   *     agent writes against, so cutting a class removes a capability.
   * That left 156 in and 47 out against 71 characters of headroom, so this is a RAISE and is
   * paid for in the form this docstring requires. Actual 11,237; 11,400 leaves ~160 so the
   * next small addition is not a crisis, and is close enough that it still binds.
   *
   * 11400 -> 12600 on 2026-09-26, a RAISE for a new section, "Asking — a card read cold"
   * (1,191 characters). The owner runs several sessions at once and reaches an
   * AskUserQuestion card from a notification: questions written for someone who just read
   * the turn arrived unreadable ("soruyu tam olarak anlayamıyor"). The card can now lead
   * with a `title` and a `description`, draw options with a `preview` as an A/B/C board, and
   * run two-way questions as a swipe deck — and, as with `secret`/`run`, this file is the
   * ONLY way an agent learns any of it (the CLI's own tool text says nothing about the
   * board, the swipe deck, native media or the deny that "Unclear" sends). Compressed to
   * one rule per bullet before the number moved; nothing elsewhere was found to cut that is
   * not itself a rule bought with a regression. Actual 12,428; 12,600 keeps ~170 of headroom.
   *
   * 12600 -> 12900 on 2026-09-26, a RAISE for the ninth `dream-view` type, `title` (311
   * characters with its example fence). The Haiku side-call that named tabs from the first
   * message was removed; the chat's own agent names its tab now, and this file is the only
   * way it learns the block exists. Written as four rules (when, how long, which language,
   * when to re-send) and nothing else. Actual 12,739; 12,900 keeps ~160 of headroom.
   *
   * 12,739 -> 12,774 on 2026-09-27, no raise: the title rule now says "plain words ... spaced
   * like a sentence, never a slug or hyphens" (owner: tab names drowned in dashes).
   *
   * 12,774 -> 12,865 on 2026-10-08, no raise: one line saying a project's Playwright MCP runs
   * headless and the user watches it live above the composer (chat/BrowserLive.tsx), so the
   * agent stops sending the owner to a Chrome window that no longer exists. Written as one
   * clause after a 230-character draft would have needed a raise.
   *
   * 12900 -> 13300 on 2026-10-12, a RAISE for "Your window" (247 characters): the chat's own
   * agent can drive the surface it is drawn in (`dreamcontext window`: open a chat beside this
   * one, split, switch a tab's mode or model). Owner-asked, and this file is the only way a
   * chat agent learns its window answers to it. Cut from a 600-character first draft to one
   * sentence of verbs plus `--help`; the rules (deferred self restart, --force) live in the
   * verbs' own answers and help text. Actual 13,112; 13,300 keeps ~190 of headroom.
   *
   * 13300 -> 13750 on 2026-10-17, a RAISE for 'Claude Code's tools vs dreamcontext' (491
   * characters), owner-asked: a Basic chat answered 'planla' with Claude's native plan mode;
   * the deny flag removes the tool, this section says where the request goes instead.
   * Actual 13,605; 13,750 keeps ~145 of headroom.
   *
   * 13750 -> 14150 on 2026-10-24, a RAISE for 'A dictated message' (402 characters), owner-asked
   * (task sesli-giris-bozuk…, D5): a dictated message carries `<voice-take ref>`, and an agent
   * that finds it garbled retries the SAME audio once (`dreamcontext voice retry`), then asks.
   * This file is the only way a chat agent learns the verb exists. Actual 14,007; 14,150 keeps
   * ~140 of headroom.
   *
   * 14150 -> 14500 on 2026-10-27, a RAISE for the `mcp` card (325 characters), owner-asked (task
   * mcp-management). Then -> 14800 the same day for 'Pictures in a message' (284 characters),
   * owner-asked (task composer-photos-are-inline-chips…): each picture goes out as
   * `[Picture N: <path>]` with his words after it, and the agent has to know those words are
   * about that picture. Both rules kept in one briefing.
   * 2026-11-01: +231 for the `automation` approval card (owner: "onay sohbette kart olarak
   * gelsin"), one worked example as the lockstep test requires; still under 14800.
   * 2026-11-03: +94 for the one-line `dc-kv` shape (dt/dd pairs, or a div per row opening
   * with a dc-label), owner screenshot of a report whose kv rows crushed to a letter a line.
   * Actual 14,743; still under 14800.
   * 2026-11-03: -> 15100 for +304, owner ("Kuralı düzelt", a plan report of grey boxes and a
   * 13-chip journey): a product mockup copies that product's real look (the kit rule is the
   * page's), a sequence past 2-4 steps is a dc-graph never a chip row, mixed node tones get a
   * legend. Actual 15,047.
   * 2026-11-03: +46 for the run card's one-line rule said plainly (Gemini and Codex both wrote
   * `"command":"ls\npwd"`, a card the chat drops). Merged in 0.40.5 with the rule above: actual 15,093 (to be checked); still under 15100.
   * 2026-11-06: -> 15300, a RAISE for +184, a "## Scripts" section (owner 2026-11-05: a Bypass
   * chat still asked him for a heredoc script, Claude Code's own parse check, and hands-free he
   * could not answer). Written to a file, the same script asks nothing. Actual 15,277.
   * 2026-11-07: -> 15400, +102 for the `app-install` button (app-araclari §5: an app the project
   * has and this Mac does not, shared with this account). Actual 15,379.
   * 2026-11-08: -> 15500, +67 for one sentence sending a drawing that is KEPT to the core `draw`
   * skill (draw-skill plan, owner decision 1: a passing sketch stays a dc-graph). Actual 15,446.
   * 2026-11-08: -> 15620, +217 for the Asking line "What it points at is ON the card" (owner:
   * a card said "örnekteki gibi" and carried no example; the server now hands such a card back,
   * card-standalone.ts, and this line is the half the agent reads first). Actual 15,596.
   * 2026-11-08 (0.41.6 cut): both lines merged, ceiling -> 15700; actual 15,662.
   * 2026-11-12 (gece-duzeltme B7, IN-8): the dream-html grammar and dc- kit list (~4,900) moved to the
   * `draw` skill's references/chat-html.md behind a pointer; the prose-first rule stays. Ceiling -> 11000;
   * actual 10,778.
   * 2026-11-13 (0.41.20 cut, ogrenme-dongusu-w1): his rules, `dreamcontext learn` and its `learned`
   * receipt card, one paragraph everywhere. Ceiling -> 11500; actual 11,464.
   * 2026-11-13 (0.41.21 cut, app-kurulum-claude-2): the `app-request` card an app action that waits
   * for the owner's yes is pasted as (and the dream-view heading counts eleven). Ceiling -> 12000;
   * actual 11,807.
   * 2026-11-14 (zaten-cevapladim): +117 for the Already-answered line (read his last messages before
   * asking; the denial sends you back to his words). Ceiling stays 12000; actual ~11,924.
   * 2026-11-15 (bekleyen-kapanmaz): the run card paragraph says a later card of the same kind
   * replaces the earlier open one, so what the agent needs now goes in ONE message. Actual 11,952.
   * 2026-11-18 (soru-azaltma, owner "daha az soru kartı"): +1,162 for the short ask rules that open
   * the Asking section (`ASK_RULES_SHORT`, lib/ask-rules.ts: a card only when the work is truly
   * blocked, the two kind lists word for word). No briefing line said when NOT to ask, and plain
   * chats asked half as many cards again as the Super. Ceiling 12,400 → 13,500; actual 13,443. 2026-11-25 cut: the Write-tool scripts rule (izin-takilma) and the Telegram file-link line (tg-dosya-linki) → 13,700; actual 13,640. Merged cut (guvenlik-yeniden-yaz names the mapfile, $(cat) and array-expansion forms) → 14,070. 2026-11-27 cut: the `<dc-browser>` note line (uye-tarayici) → 14,250; actual 14,189. 2026-11-28 cut: the present-in-the-right-panel line (chat-sunum-tarayici-yapim) → 14,800; actual 14,753. 2026-11-29 (giris-panelde, owner "neden dışarda açıyorsun browser'u"): +34 on the Browser line, "a site's login happens there too" (the Browser tab he types in); ceiling stays 14,800, actual 14,787. 2026-12-04 (kural-oneri-kok W1, owner: a repeat is --same, a detail improves the rule in place): +217 for "His word adds a detail to a rule you have: improve it with the `learn edit` command learn prints, never a second rule. A question he asks is never a rule." and the edit receipt's `eid` block in the paste line → 15,050; actual 15,004. 2026-12-08 (studio-ajan-farkindalik, owner "tüm agent'lar studio'yu biliyor mu"): +357 for the Studio line (STUDIO_CHAT_LINE, one constant every chat carries) and the `studio` button's sentence; probes before it reached Studio 0 of 3 times → 15,400; actual 15,361. 2026-12-13 (kirmizi-12aralik-g): +366 for attachments that are not pictures: the Pictures section and the last line name `[Video N]` and `[Voice N: ref]` markers (a voice note's words under it, `voice retry` if nonsense), and the Studio line says how to make and file an asset (state the cost, his "yap" approves; 3defe35d6, b8a1fc05e, 692f9a882) → 15,800; actual 15,727. 2026-12-14 (studio-yapi, owner: a new design fell to Home as an image): +120 for the Studio line saying an app screen is a screen of its design, never a Studio image, with the capture command, and `--folder` on studio add (the line itself rewritten shorter) → 15,900; actual 15,847.
 2026-12-14 (kural-yeri, memory v5 D6/D10/D13): +579 for the learn line's new scopes (`person`, `person-global`), the required `--paths` from the event tree, `--always`, and the one `dreamcontext guide <path>` sentence with its stop-once note → 16,400.
 2026-12-15 (voice speak, 2131c5d50): +252 for the audio-on-request sentence (`dreamcontext voice speak`, never `say`) pushed it to 16,685, over the ceiling. Paid back by trimming, not by a raise (2026-12-17, taban-kirmizi-testler): repeats (the second "2-4 step chain", the voice-retry clause repeated in Pictures, the insight card's "current cache, canonical render…" aside, "Use it.") and the tails of sentences the Super child's lean text leaves to the reference (secret card, MCP card, run card, the browser note, the Plan-mode line, "on your screen"). Kept on purpose: "Never act on garbled text" (voice-take-ref pins it) and "never pin a branch as a tag" (a unit the lean text keeps). Ceiling stays 16,500; actual 16,465. The lean text shrank with it (8,248 → 8,215) so it stays under half the full one.
 2026-12-17 (ajan-durtme, 89ddeddd1, owner: a personal agent's reminder or report has to reach him wherever he is): +328 for OWNER_REACH_LINE (lib/owner-reach.ts, `dreamcontext notify --owner`), the one line every in-app chat and a routine share; the branch never came back here, so the installed cut went red (kirmizi-testler, 2026-12-19). Ceiling 16,750 → 17,100; actual 17,016.
 2026-12-23 (panel-resim-kalitesi, owner: pictures on the right panel look blurred): +82 on the Present line, pictures for him are taken at 2x. Ceiling stays 17,100; actual 17,098.
 2026-12-25 (izin-genis C8, owner: a person who has permission gets the answer without him being asked again): +212, the one message to a real person that is never asked first (`dreamcontext super room say <id>`, where the server checks), named inside the kinds list (`ASK_ROOM_ANSWER`, the same words everywhere). Ceiling 17,100 → 17,400; actual 17,310.
 2026-12-26 (tasarimi-dogru-ac, owner: a design an agent shows opens on its changed screens): +195 on the Excalidraw board and Present lines, how a design names its screens. Ceiling 17,400 → 17,600; actual 17,505.
   */
  it('stays small enough to ride in every chat turn', () => {
    expect(CHAT_SURFACE_BRIEFING.length).toBeLessThan(17600);
  });

  /**
   * The bound alone would let the briefing drift 160 characters at a time with nobody
   * noticing until it next binds. This pins the MEASURED length instead, so any edit has to
   * come back here and say what it changed — which is the whole mechanism the docstring
   * above depends on. The band is ±20: a wording tweak is not a regression, a new paragraph
   * is.
   */
  it('is the length its docstring claims — within a wording tweak', () => {
    expect(Math.abs(CHAT_SURFACE_BRIEFING.length - 17505)).toBeLessThanOrEqual(20);
  });

  /**
   * 2026-10-17: "planla" in a Basic tab opened Claude Code's own plan mode. The spawn denies
   * EnterPlanMode/ExitPlanMode; this section is what tells the agent where a plan, a schedule,
   * lasting work and a fact go instead. Without it the deny leaves the agent with no route.
   */
  it("says where Claude Code's built-ins go instead (plan, schedules, memory)", () => {
    expect(CHAT_SURFACE_BRIEFING).toContain("## Claude Code's tools vs dreamcontext");
    expect(CHAT_SURFACE_BRIEFING).toContain('dreamcontext window mode plan');
    expect(CHAT_SURFACE_BRIEFING).toContain('dreamcontext automations');
    expect(CHAT_SURFACE_BRIEFING).toContain("Claude's own memory files");
    // modeFromSystemPrompt reads line-start `# Mode:` headings; the section must never fake one.
    expect(CHAT_SURFACE_BRIEFING).not.toMatch(/^# Mode:/m);
  });

  /**
   * The class list in the briefing IS the schema an agent writes against, so a name that the
   * kit doesn't define is a promise the render breaks — the agent writes `dc-timeline`,
   * the iframe draws an unstyled div, and nothing anywhere fails. Pinned by parsing both
   * sides: every `dc-` token the briefing names must appear as a selector in the kit CSS.
   */
  it('names no dc- class the kit does not define', () => {
    const kit = readFileSync(
      join(fileURLToPath(new URL('../../', import.meta.url)),
        'dashboard/src/components/sleepy/chat/chat-html-kit.css'), 'utf-8');
    // `dc-f1..8` in the briefing is shorthand for the eight numbered classes; expand it the
    // same way a reader would before checking each one exists.
    // B7 (2026-11-12): the class list moved to the draw skill's chat-html reference; check both.
    const grammar = readFileSync(
      join(fileURLToPath(new URL('../../', import.meta.url)), 'skill-draw/references/chat-html.md'), 'utf-8');
    const expanded = `${CHAT_SURFACE_BRIEFING}\n${grammar}`.replace(
      /dc-([fs]|bg)1\.\.8/g,
      (_m, p: string) => Array.from({ length: 8 }, (_x, i) => `dc-${p}${i + 1}`).join(' '),
    );
    const named = new Set(expanded.match(/dc-[a-z0-9]+(?:-[a-z0-9]+)*(?:--[a-z]+)?/g) ?? []);
    // `dc-mode` is the host's data attribute, not a class the agent writes.
    named.delete('dc-mode');
    // `<dc-browser>` is the host's note tag on a message, not a class either.
    named.delete('dc-browser');
    const missing = [...named].filter((cls) => !kit.includes(`.${cls}`));
    expect(missing, `briefing names dc- classes the kit does not define: ${missing.join(', ')}`).toEqual([]);
  });
});
