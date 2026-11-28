/**
 * What a chat is told about its browser, and when its process must be replaced so the browser it
 * carries matches the owner's switch (plan uye-kendi-tarayicisi D4, D9, C4).
 *
 * ── Why a note on a message, not the system prompt ─────────────────────────────────────
 * A resumed session keeps the system prompt of its first spawn and ignores a new append file
 * (chat-mode-drift.ts has the measurement; pattern `surface-briefing-pattern`). So which browser
 * a session has rides the next owner message as a server-written block, exactly like the Super's
 * tools block: `<dc-browser variant=has|temp|off>`. The server reads which variant the transcript last
 * held (only from a block it wrote itself, at the start of a text block of a `user` message,
 * never from conversation text and never from a compaction summary) and owes the note whenever
 * the variant this spawn CARRIES differs: a first spawn, a respawn after the switch, a conversation
 * reopened after `on` or `off`, a compaction or a `/clear` that dropped it.
 *
 * ── The variant is what the spawn carries, never the switch alone (D9) ───────────────────
 *  - `has`: the spawn carries a `playwright` server on its identity's profile (the switch ON:
 *    the project's own server, or the built-in where it has none).
 *  - `temp`: the project's own server, the switch OFF: today's per-folder browser, logins not kept.
 *  - `temp` too: no Playwright server in the project, the switch OFF: the built-in on an isolated
 *    profile (owner 2026-11-28: every chat browses where he watches).
 *  - `off`: kept for transcripts that still hold it; no spawn carries it any more.
 *  - `none`: no identity, or a browser the owner set up himself (attached, or a name he took):
 *    no note at all.
 *
 * ── The one reconcile step (C4) ───────────────────────────────────────────────────────
 * Called before an owner frame reaches an idle process and at an idle turn end, the only two
 * moments a frame enters a process. `respawn` is owed only when the `playwright` server this
 * process carries no longer matches what D4 would give it now: a change in the resolution, or,
 * under `none` or `found`, in the switch (it decides the profile, or whether there is a browser).
 *
 * ── The commands it names ──────────────────────────────────────────────────────────────
 * The model runs `dreamcontext browser login|on …` itself: from a chat it opens nothing and
 * prints the `run` card to send, built by `browserVerbCommand` (every word quoted, the project
 * named by its root, so a card pressed in a child's worktree reaches this browser). The note
 * names the project root the same way, so even a hand-written card does.
 */
import { browserVerbCommand, type BrowserIdentity } from '../lib/browser-profiles.js';
import type { BrowserVariant, ResolvedPlaywright } from '../lib/browser-override.js';

/** The variant a note carries. `none` is never written. */
export type NotedVariant = Exclude<BrowserVariant, 'none'>;

const BLOCK_HEAD = '<dc-browser variant=';
const BLOCK_RE = /^<dc-browser variant=(has|temp|off|panel)>/;

/** A spawn's or the present moment's browser state, as `browserPlan` returns it. */
export interface BrowserState {
  resolution: ResolvedPlaywright['kind'];
  on: boolean;
  /** The main Super attaches to the panel browser (super-sag-panel C8): turning on respawns. */
  panel?: boolean;
}

/**
 * Which browser note a transcript last held, or null: none since its birth or its last
 * compaction. Cheap: only lines naming the block or a compaction are parsed.
 */
export function heldBrowserVariant(jsonl: string): NotedVariant | null {
  let held: NotedVariant | null = null;
  for (const line of jsonl.split('\n')) {
    if (!line.includes(BLOCK_HEAD) && !line.includes('compact_boundary')) continue;
    let o: { type?: string; subtype?: string; isCompactSummary?: boolean; message?: { content?: unknown } };
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'system' && o.subtype === 'compact_boundary') { held = null; continue; }
    if (o.isCompactSummary || o.type !== 'user') continue;
    const content = Array.isArray(o.message?.content) ? o.message.content as Array<{ type?: unknown; text?: unknown }> : [];
    for (const b of content) {
      if (b?.type !== 'text' || typeof b.text !== 'string') continue;
      const m = BLOCK_RE.exec(b.text);
      if (m) held = m[1] as NotedVariant;
    }
  }
  return held;
}

/** What `<who>` reads as in a sentence and on the command line. */
function names(identity: BrowserIdentity): { whose: string; arg: string } {
  return identity.kind === 'member'
    ? { whose: `your own (member \`${identity.slug}\`)`, arg: identity.slug }
    : { whose: "this project's own", arg: '--project' };
}

/** How the model gets the card: it runs the command, which prints the card to send as is. */
const CARD_HOW = 'Run it yourself with the address in single quotes: from a chat it opens nothing and prints the `run` card to send; send that card exactly as printed.';

/**
 * Why a browser is named at all: with a tool in hand a model still wrote its own headless
 * Playwright script and pasted a screenshot (owner 2026-11-28, "youtube'u aç browser'da"), so
 * the owner watched nothing. Every note that gives a browser says which one to use.
 */
const USE_IT = '- Whenever the owner asks to open, search or look at something in a browser (or the work needs a web page), use THESE tools: he watches them. Never a browser of your own (a Playwright or Puppeteer script, the project\'s own browser script or Chrome debugging port, headless Chrome, a screenshot tool through Bash, any of them through `builder heavy`) unless the owner, or your own instructions, name that tool for that exact job; a screenshot in your reply is only an extra, never the way. Your sub-agents share this one browser and its one selected tab: give browser work to one sub-agent at a time (parallel browsing belongs to separate chats or Super children, each of which has its own browser).';

/** The note for a variant. `none` has none. `projectRoot` is the project the chat runs in. */
export function browserNote(variant: BrowserVariant, identity: BrowserIdentity | null, projectRoot: string): string | null {
  if (variant === 'none' || !identity) return null;
  if (variant === 'panel') {
    // C9: the panel's Chrome is his and stays open; no close advice, no login command.
    return [
      `${BLOCK_HEAD}panel>`,
      "Browser (this replaces any earlier browser note): the owner's Browser tab in your panel is your Playwright browser: a page he opens there is the one browser_snapshot reads. Never close it. His logins live in it: never buy, send, post or delete on a site without asking him first.",
      USE_IT,
      '</dc-browser>',
    ].join('\n');
  }
  const { whose } = names(identity);
  const login = `\`${browserVerbCommand('login', identity, projectRoot, { placeholder: "'<url>'" })}\``;
  const loginLine = `- A site asks you to log in: never type or ask for the owner's password. Close your browser first (\`browser_close\`), then ${login}. ${CARD_HOW} He logs in in a Chrome window and closes it; the card's report is your signal to go on, logged in.`;
  if (variant === 'has') {
    return [
      `${BLOCK_HEAD}has>`,
      `Browser (this replaces any earlier browser note): your \`playwright\` tools drive ${whose} browser.`,
      'It runs hidden on this Mac, the owner watches it live in the chat, and its logins are kept between sessions: never buy, send, post or delete on a site without asking him first.',
      USE_IT,
      loginLine,
      '- It is one browser for every session of yours: close it (`browser_close`) as soon as a step no longer needs it.',
      '- "Browser is already in use": another session of yours has it open. It is free once that session closes it, or 10 minutes after its last use; do other work meanwhile and try again, never a second browser.',
      '</dc-browser>',
    ].join('\n');
  }
  if (variant === 'temp') {
    return [
      `${BLOCK_HEAD}temp>`,
      "Browser (this replaces any earlier browser note): your `playwright` tools drive this chat's browser. It runs hidden on this Mac and the owner watches it live in the chat, but its logins are not kept for you.",
      USE_IT,
      loginLine.replace('logged in.', `logged in, in ${whose} browser, which keeps the login.`),
      '</dc-browser>',
    ].join('\n');
  }
  const on = `\`${browserVerbCommand('on', identity, projectRoot)}\``;
  return [
    `${BLOCK_HEAD}off>`,
    'Browser (this replaces any earlier browser note): you have no browser here.',
    `When the work needs one, ask the owner for one: ${login} (turns your browser on and opens the address for him to log in), or ${on} for sites that need no login. ${CARD_HOW} When the card's report arrives this chat has the browser.`,
    "Never ask to use the owner's own browser or its debugging port.",
    '</dc-browser>',
  ].join('\n');
}

/**
 * What a live session owes now (C4). `spawned` is what the process carries, `now` what D4 would
 * give it, `variant` what the spawn carries (D9), `held` what the transcript last held.
 */
export function reconcileBrowser(o: {
  identity: BrowserIdentity | null;
  projectRoot: string;
  spawned: BrowserState;
  now: BrowserState | null;
  variant: BrowserVariant;
  held: NotedVariant | null;
}): { respawn: boolean; note: string | null } {
  if (!o.identity) return { respawn: false, note: null };
  const now = o.now;
  // The switch decides the browser under `none` (whether there is one) and under `found` (whose
  // profile), unless the owner's own definition chose the profile (`variant` none): then nothing.
  const switchMatters = !!now && (now.resolution === 'none' || (now.resolution === 'found' && o.variant !== 'none'));
  const respawn = !!now && (
    // The panel attach decides the browser by itself: it turning on or off is a respawn, and
    // while it holds, the project switch and resolution no longer change what the Super carries.
    !!now.panel !== !!o.spawned.panel
    || (!now.panel && (now.resolution !== o.spawned.resolution || (switchMatters && now.on !== o.spawned.on))));
  // A process about to be replaced owes no note: its successor tells what it carries.
  if (respawn) return { respawn, note: null };
  const note = o.variant !== 'none' && o.held !== o.variant ? browserNote(o.variant, o.identity, o.projectRoot) : null;
  return { respawn, note };
}
