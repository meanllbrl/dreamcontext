/**
 * What a chat is told about its browser, and when its process must be replaced so the browser it
 * carries matches the owner's switch (plan uye-kendi-tarayicisi D4, D9, C4).
 *
 * ── Why a note on a message, not the system prompt ─────────────────────────────────────
 * A resumed session keeps the system prompt of its first spawn and ignores a new append file
 * (chat-mode-drift.ts has the measurement; pattern `surface-briefing-pattern`). So which browser
 * a session has rides the next owner message as a server-written block, exactly like the Super's
 * tools block: `<dc-browser variant=has|off>`. The server reads which variant the transcript last
 * held (only from a block it wrote itself, at the start of a text block of a `user` message,
 * never from conversation text and never from a compaction summary) and owes the note whenever
 * the variant this spawn CARRIES differs: a first spawn, a respawn after the switch, a conversation
 * reopened after `on` or `off`, a compaction that dropped it.
 *
 * ── The variant is what the spawn carries, never the switch alone (D9) ───────────────────
 *  - `has`: the spawn carries a `playwright` server on its identity's profile (the project's own
 *    server, ON or OFF, or the built-in with the switch ON).
 *  - `off`: an identity, no Playwright server in the project, the switch OFF.
 *  - `none`: no identity, or a browser the owner set up himself (attached, or a name he took):
 *    no note at all.
 *
 * ── The one reconcile step (C4) ───────────────────────────────────────────────────────
 * Called before an owner frame reaches an idle process and at an idle turn end, the only two
 * moments a frame enters a process. `respawn` is owed only when the `playwright` server this
 * process carries no longer matches what D4 would give it now: a change in the resolution, or,
 * under `none`, in the switch. A switch flipped under `found` changes nothing the process carries.
 */
import type { BrowserIdentity } from '../lib/browser-profiles.js';
import type { BrowserVariant, ResolvedPlaywright } from '../lib/browser-override.js';

/** The variant a note carries. `none` is never written. */
export type NotedVariant = Exclude<BrowserVariant, 'none'>;

const BLOCK_HEAD = '<dc-browser variant=';
const BLOCK_RE = /^<dc-browser variant=(has|off)>/;

/** A spawn's or the present moment's browser state, as `browserPlan` returns it. */
export interface BrowserState {
  resolution: ResolvedPlaywright['kind'];
  on: boolean;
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

/** The note for a variant. `none` has none. */
export function browserNote(variant: BrowserVariant, identity: BrowserIdentity | null): string | null {
  if (variant === 'none' || !identity) return null;
  const { whose, arg } = names(identity);
  if (variant === 'has') {
    return [
      `${BLOCK_HEAD}has>`,
      `Browser (this replaces any earlier browser note): your \`playwright\` tools drive ${whose} browser.`,
      'It runs hidden on this Mac, the owner watches it live in the chat, and its logins are kept between sessions.',
      `- A site asks you to log in: never type or ask for the owner's password. Close your browser first (\`browser_close\`), then send a \`run\` card with \`dreamcontext browser login ${arg} <url>\`; he logs in in a Chrome window and closes it, and the card's report is your signal to go on, logged in.`,
      '- "Browser is already in use": another session of this same browser has it open. Wait a minute and try again.',
      '</dc-browser>',
    ].join('\n');
  }
  return [
    `${BLOCK_HEAD}off>`,
    'Browser (this replaces any earlier browser note): you have no browser here.',
    `When the work needs one, ask the owner with a \`run\` card: \`dreamcontext browser login ${arg} <url>\` (turns your browser on and opens <url> for him to log in), or \`dreamcontext browser on ${arg}\` for sites that need no login. When the card's report arrives this chat has the browser.`,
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
  spawned: BrowserState;
  now: BrowserState | null;
  variant: BrowserVariant;
  held: NotedVariant | null;
}): { respawn: boolean; note: string | null } {
  if (!o.identity) return { respawn: false, note: null };
  const now = o.now;
  const respawn = !!now && (now.resolution !== o.spawned.resolution || (now.resolution === 'none' && now.on !== o.spawned.on));
  // A process about to be replaced owes no note: its successor tells what it carries.
  if (respawn) return { respawn, note: null };
  const note = o.variant !== 'none' && o.held !== o.variant ? browserNote(o.variant, o.identity) : null;
  return { respawn, note };
}
