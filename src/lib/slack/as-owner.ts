/**
 * Sending in the owner's name (owner 2026-12-23): the owner's own Slack connector (an MCP tool)
 * writes from the OWNER's account. An agent that has its own Slack app reached for it to post to
 * another channel, and the message went out in the owner's name. So a connector call that writes is
 * stopped before it runs, unless the owner asked for their own name in their own words.
 *
 * What counts as those words is never the agent's claim: the server reads every turn of a chat, and
 * only text it proved the owner typed (`settleOwnerTurnSource`, the owner-words check) that asks for
 * their own name leaves the mark below for that conversation. Any other turn (somebody else's
 * request, a server turn, the owner's next message about something else) takes it away. A routine's
 * run has no such turn: its approved prompt is read the same way ({@link SLACK_AS_OWNER_ENV}).
 *
 * Light: the PreToolUse gate loads this on every call. No store, no network.
 */
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { foldTr } from '../model-facts.js';

/** Set by the runner on a routine whose approved prompt asks for the owner's own name. */
export const SLACK_AS_OWNER_ENV = 'DREAMCONTEXT_SLACK_AS_OWNER';
/** `~/.dreamcontext/<this>/<conversation>.json`: an owner store, no agent may write it (`member-file-guard.ts`). */
export const SLACK_AS_OWNER_DIR = 'slack-as-owner';
/** The mark dies with the next turn; this only bounds one long turn (and a server that stopped). */
export const SLACK_AS_OWNER_MS = 2 * 60 * 60 * 1000;
const KEY_RE = /^[A-Za-z0-9_-]{6,80}$/;

const OWN_NAME_TR = new RegExp([
  String.raw`\b(?:benim|kendi) (?:slack )?(?:adima|adimla|adimdan|ismimle|ismimden|hesabimdan|hesabimla|agzimdan)\b`,
  String.raw`\b(?:adimla|adima|hesabimdan|benden) (?:gonder|yaz|at|yolla|paylas|ilet|gitsin)`,
  String.raw`\bben (?:yazmisim|gondermisim|atmisim) gibi\b`,
].join('|'));
const OWN_NAME_EN = /\b(?:as me|as myself|on my behalf|(?:in|under|with) my (?:own )?name|(?:from|with|using) my (?:own )?(?:slack )?account)\b/;
/** The sentence sends something: "toplantıya benim adıma Can katılacak" or "same role as me" does not. */
const SENDS_RE = /\b(?:gonder|yaz(?!il)|yolla|paylas|ilet(?!is)|duyur|cevapla|git(?:sin|meli)|send|post|write|message|reply|share|schedule|publish|dm\b)/;
/** Turkish "at" (send) is also an English word, so it counts only beside the Turkish patterns. */
const AT_RE = /\bat(?:ar|arsin|sana|ip|iver|abilir)?\b/;
/** The same words said to forbid it, to ask about it, or to complain that it happened. */
const NOT_ASKING_RE = new RegExp([
  String.raw`\b(?:degil|sakin|asla|yerine|olmasin|olmadan|neden|niye|nicin|mi|mu)\b`,
  String.raw`\b(?:gonder|yaz|at|yolla|paylas|ilet|git|kullan)(?:il|in)?m(?:a|e|asin|esin|ayin|eyin|iyor|uyor)\b`,
  String.raw`\b(?:gitti|gitmis|gidiyor|gonderdin|gondermis|gonderilmis|yazdin|yazmissin|attin|atmissin|yolladin)\b`,
  String.raw`\b(?:not|never|don'?t|no longer|without|instead|why|did|was|went|sent|posted|wrote)\b`,
].join('|'));

/** Do these words ask for a message in the owner's own name or from their own account? */
export function asksOwnName(text: string): boolean {
  return text.split(/\n|(?<=[.!?;])\s+/).some((s) => {
    const f = foldTr(s).replace(/[’`]/g, "'").replace(/\s+/g, ' ');
    const asks = OWN_NAME_TR.test(f) ? SENDS_RE.test(f) || AT_RE.test(f) : OWN_NAME_EN.test(f) && SENDS_RE.test(f);
    return asks && !NOT_ASKING_RE.test(f);
  });
}

/** A bare go-ahead ("evet, gönder"): it continues what was said before, so the mark stays. */
const GO_RE = /^(?:evet|tamam|olur|onayliyorum|ok|okay|yes|yep|sure|go|go ahead|send|send it|gonder|yolla|at|yap)(?:[\s,.!]+(?:evet|tamam|olur|gonder|yolla|at|yap|gitsin|hemen|lutfen|send|send it|go|please))*[\s.!]*$/;

const fileOf = (key: string, home: string): string => join(home, '.dreamcontext', SLACK_AS_OWNER_DIR, `${key}.json`);

/**
 * One turn of a conversation: `own` is what the server proved the owner typed, or null for every
 * other turn. Never throws: a mark that cannot be written only leaves the connector stopped.
 */
export function noteSlackAsOwner(keys: readonly string[], own: string | null, home: string = homedir(), now: number = Date.now()): void {
  const asked = own !== null && asksOwnName(own);
  if (own !== null && !asked && GO_RE.test(foldTr(own).trim())) return;
  for (const key of new Set(keys)) {
    if (!KEY_RE.test(key)) continue;
    try {
      rmSync(fileOf(key, home), { force: true });
      if (!asked) continue;
      mkdirSync(join(home, '.dreamcontext', SLACK_AS_OWNER_DIR), { recursive: true, mode: 0o700 });
      writeFileSync(fileOf(key, home), `${JSON.stringify({ at: now })}\n`, { mode: 0o600, flag: 'wx' });
    } catch { /* stays stopped */ }
  }
}

/** Did the owner ask for their own name in the running turn of one of these conversations? */
export function slackAsOwner(keys: readonly string[], home: string = homedir(), now: number = Date.now()): boolean {
  return keys.some((key) => {
    if (!KEY_RE.test(key)) return false;
    try {
      if (!lstatSync(fileOf(key, home)).isFile()) return false;
      const at = (JSON.parse(readFileSync(fileOf(key, home), 'utf-8')) as { at?: unknown }).at;
      return typeof at === 'number' && at <= now + 60_000 && now - at < SLACK_AS_OWNER_MS;
    } catch { return false; }
  });
}

const READS = new Set(['get', 'list', 'read', 'search', 'find', 'fetch', 'lookup', 'view', 'download', 'info', 'history']);
const WRITES = new Set([
  'send', 'post', 'schedule', 'publish', 'reply', 'broadcast', 'forward', 'share', 'create', 'update', 'edit', 'delete', 'remove',
  'add', 'upload', 'invite', 'kick', 'join', 'leave', 'open', 'archive', 'unarchive', 'rename', 'set', 'pin', 'unpin', 'react', 'write', 'complete',
]);
const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Is this an MCP tool that WRITES to Slack? By its name (`mcp__<server>__<tool>` in Claude and
 * Codex, `mcp_<server>_<tool>` in Gemini): a Slack server or tool whose first known verb writes
 * (`slack_send_message`, `chat_postMessage`). Reads, searches and a draft that is not sent are
 * free, and so is a name with no verb known here.
 */
export function slackWriteTool(toolName: string): boolean {
  if (!/^mcp_/i.test(toolName) || !/slack/i.test(toolName)) return false;
  // The tool's own part: after the server in the double form, after the last "slack" in Gemini's.
  const all = wordsOf(toolName);
  const tool = /^mcp__.+?__./i.test(toolName) ? wordsOf(toolName.replace(/^mcp__.+?__/i, '')) : all.slice(all.lastIndexOf('slack') + 1);
  const verb = tool.find((w) => READS.has(w) || WRITES.has(w));
  if (!verb || READS.has(verb)) return false;
  // A draft waits in Slack until the owner sends it; sending or scheduling one (`send_draft`) is a send.
  if (tool.includes('draft') && (tool.includes('message') || !['send', 'post', 'schedule', 'publish'].includes(verb))) return false;
  return true;
}

/** The refusal: what to do instead, and how to go on when the owner did ask for their own name. */
export function slackAsOwnerRefusal(o: { tool: string; app: string; who: 'agent' | 'child' | 'routine' }): string {
  const lead = `Not sent: \`${o.tool}\` writes from the owner's own Slack account, in the owner's name, and you have your own Slack app ("${o.app}").`;
  const post = '`dreamcontext super room post <#channel> "<text>"`';
  const instead = o.who === 'child'
    ? `Put the finished text, the channel and any file in your report: the Super Agent that gave you this job posts it with ${post}.`
    : o.who === 'routine'
      ? `Your result goes to a channel through your own app: \`dreamcontext automations edit <routine> --post slack:<channel id>\` (the owner approves it once). A one-time post to another channel is ${post}, on the owner's own request in your chat, not from a run.`
      : `Write to a channel as yourself, when the owner asks for it: ${post} (\`--file <path>\` for a file). The answer to a channel request goes with \`dreamcontext super room say\`.`;
  const his = o.who === 'routine'
    ? 'If the owner wants it sent in their own name, this routine\'s approved prompt has to say so ("send it in my name").'
    : 'If the owner did ask for their own name, a message they typed in this chat has to say so ("send it in my name", "benim adımla gönder"): ask them once, in one line, and after that answer this tool goes through.';
  return [lead, instead, his, 'Reading, searching and an unsent draft stay open.'].join(' ');
}
