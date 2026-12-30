/**
 * Routine results through the member's own bot (plan V, W4-W6, Y2-Y3, Z2-Z3, AA3; W2 lane A).
 *
 * Runs in the RUNNER's process (the launchd CLI or the server's job host), so it never imports
 * `src/server`, never polls (`getUpdates` stays the hub's), and works while the app is quit.
 *
 * What a member bot sends from a routine, and only for a SCHEDULED fire of a routine whose
 * manifest `agent` is that member, bound and hash-verified on this Mac (the shared binding reader):
 *  - `ok` + opted in (forward.json `{projectKey, slug, approvalHash}` equal to the routine's
 *    current manifest hash): the run's stamp-verified `agent` posts (format.ts, fences as one
 *    "Mac'te" line), their summary rows, the `result` line, and up to 4 files through the
 *    outbound rules;
 *  - a proposal or report waiting for his verdict + opted in: "✋ <başlık>: Mac'te kararını bekliyor";
 *  - `failed` / `timeout` (usage limit included): "Rutin çalışamadı: <neden>", opted in or not;
 *  - a run that stopped to ask him (a no-choice question): the question text, opted in or not;
 *  - a fire refused because its changed manifest waits for his approval, or because it was never
 *    approved (uye-bildirim K7): one line, opted in or not, once per fact (the runner keeps the
 *    marker on the fact's own history row), approved on the Mac with the change in view.
 * Nothing else. A run post counts only if the parent verified its stamp (HMAC with the run's own
 * key, never on disk), so a synced teammate entry, a forged `via:'runner'` entry or an unstamped
 * post is never sent. Nothing about the binding enters the routine's prompt or environment except
 * the per-run stamp key.
 *
 * Sending: built inside `finalize`, run AFTER the run lock is released; 15 s per request, 120 s per
 * send, 3 retries (1 s, 4 s, 10 s). A failure is one dispatcher-log line and never changes the run.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import { memberScope } from '../agents/scope.js';
import { projectKey } from '../local-store.js';
import { isContainedBrainRel, resolvesInsideBrain, threadEntryContentHash } from '../automations/threads.js';
import type { ThreadEntry } from '../automations/types.js';
import { bindingDir, readBinding, readForward, scopeOfContextRoot } from './config.js';
import { formatAskQuestionHtml } from './ask-format.js';
import { escapeHtml, redactSecrets, toTelegramMessages, wouldRedact } from './format.js';
import { readOutbound, onMacLine, refusalLine, type OutboundFile } from './files.js';
import { TelegramTransport, type FetchLike } from './transport.js';
import { both } from './both.js';
import type { RoomLang } from './room-lines.js';
import { ownerLangOf } from '../super/owner-lang.js';
import { superIdOfMember } from '../super/store.js';
import { RATE_PROMPT_LINE, TG_UPLOAD_MAX_BYTES, rateKeyboard } from './contract.js';

/** The env var the runner hands its child (Claude and Codex alike: Codex's default
 *  `shell_environment_policy` drops names containing KEY, Z3). */
export const RUN_POST_STAMP_ENV = 'DREAMCONTEXT_RUN_POST_STAMP';

/** A fresh 256-bit key for one run. Lives in the runner's memory and the child's env only. */
export function mintRunPostKey(): string {
  return randomBytes(32).toString('hex');
}

/** HMAC(key, id + content hash), hex. */
export function runPostStamp(key: string, id: string, contentHash: string): string {
  return createHmac('sha256', key).update(`${id}\n${contentHash}`).digest('hex');
}

/** The run's `agent` posts whose stamp the parent can verify (content re-hashed as read back). */
export function verifiedRunPosts(entries: readonly ThreadEntry[], runId: string, key: string | null): Set<string> {
  const out = new Set<string>();
  if (!key) return out;
  for (const e of entries) {
    if (e.runId !== runId || e.kind !== 'agent' || typeof e.stamp !== 'string') continue;
    if (e.stamp === runPostStamp(key, e.id, threadEntryContentHash(e))) out.add(e.id);
  }
  return out;
}

export interface ForwardInput {
  contextRoot: string;
  slug: string;
  title: string;
  /** The routine's member (manifest `agent`); none = the project's Super bot (super-rutin). */
  agent: string | null | undefined;
  /** A plain automation's approved `reply:` (only `telegram` opts it in). Ignored for a member,
   *  whose opt-in is its bot's `forward.json`. */
  reply?: string | null;
  /** Whether he is away from the Mac (`ownerAwayNow`): a plain automation's question goes to the
   *  Super bot only then (owner 2026-11-09). Absent = at the Mac. */
  away?: () => boolean;
  /** The routine's current manifest hash (its approval entry's `manifestSha256`). */
  approvalHash: string;
  status: string;
  error: string | null;
  /** A proposal / report waiting for his verdict (plan W4, Y2). */
  reviewPending: boolean;
  /** A run that stopped to ask him: the question's text. */
  question?: string | null;
  /** The published document's headline, from the runner's memory (never the thread file). */
  resultText?: string | null;
  /** A fire refused until he approves (K7): a changed manifest, or one never approved. */
  approvalNeeded?: ApprovalNeeded;
  /** A fire deferred for an account (runner Step 4.6). Sent like a failure: always, opted in or
   *  not (he must hear it did not run). `runsLater`: it is still owed when the wait ends. */
  accountWait?: { until: number; kind: 'full' | 'none-open' | 'unknown'; runsLater: boolean };
  /** Only scheduled fires forward (Y2): never an ask, an app, a task, a board, a light job. */
  scheduled: boolean;
  runId: string;
  entries: readonly ThreadEntry[];
  verified: ReadonlySet<string>;
  home?: string;
  fetchImpl?: FetchLike;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

const REQUEST_MS = 15_000;
const BUDGET_MS = 120_000;
const BACKOFF = [1_000, 4_000, 10_000];

/** Plain one-line text for a title or a reason: control characters out, capped, redacted. */
function line(raw: string, max = 300): string {
  return redactSecrets(String(raw).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max);
}

const MEDIA = /\.(png|jpe?g|gif|webp)$/i;
const VIDEO = /\.(mp4|mov|m4v|webm)$/i;
const TEXT_DOC = /\.(md|txt|csv|json|html?)$/i;

/**
 * The send for one finished run, or null when nothing goes. Pure up to reading the binding and
 * forward.json (both through the shared, symlink-refusing reader).
 */
type RouteInput = Pick<ForwardInput, 'contextRoot' | 'slug' | 'agent' | 'reply' | 'approvalHash'>;

/** Which bot a routine's results go to, and whether its results are opted in there: its member's
 *  own bot (forward.json, native confirm), else the project's Super bot (an approved `reply:
 *  telegram`). The one reading `buildRoutineForward` and `routineReachesPhone` share. */
function forwardRoute(input: RouteInput, home: string): { scope: string; target: string; viaSuper: boolean; optedIn: boolean } {
  let scope = scopeOfContextRoot(input.contextRoot);
  let target = 'super';
  let viaSuper = true;
  if (input.agent) {
    const where = memberScope(input.contextRoot, input.agent, home);
    const memberScopeKey = where === 'global' ? 'global' : scopeOfContextRoot(input.contextRoot);
    const own = where ? readBinding(memberScopeKey, input.agent, home) : null;
    if (own && (own.ok || own.reason !== 'absent')) {
      scope = memberScopeKey;
      target = input.agent;
      viaSuper = false;
    }
  }
  const optedIn = viaSuper
    ? input.reply === 'telegram'
    : readForward(bindingDir(scope, target, home), home).routines.some((r) => r.projectKey === projectKey(dirname(input.contextRoot)) && r.slug === input.slug && r.approvalHash === input.approvalHash);
  return { scope, target, viaSuper, optedIn };
}

/** True when this routine's scheduled results reach his phone (a bound bot, opted in): its run is
 *  then told the one Telegram writing rule (writing.ts), like the Super and every member. */
export function routineReachesPhone(input: RouteInput & { home?: string }): boolean {
  try {
    const home = input.home ?? homedir();
    const r = forwardRoute(input, home);
    return r.optedIn && readBinding(r.scope, r.target, home).ok;
  } catch { return false; }
}

/** "17 Kasım Salı 07:00" in this Mac's zone (no case suffix to get wrong): when a waiting routine may start. */
export function waitWhen(until: number, lang: RoomLang): string {
  const d = new Date(until);
  const day = d.toLocaleDateString(lang === 'tr' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'long', weekday: 'long' });
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${day} ${hm}`;
}

/** Why a fire waits for his yes: a change it asks about (`awaiting-approval`), a change refused
 *  until he approves it again (`changed`), or no approval at all (`not-approved`). */
export type ApprovalNeeded = 'awaiting-approval' | 'changed' | 'not-approved';

/** The reason a `not approved (<reason>)` refusal names, as the notice tells it. PURE. */
export function approvalNeededOf(error: string | null): Exclude<ApprovalNeeded, 'awaiting-approval'> {
  return /\((manifest-changed|payload-format-changed)\)/.test(error ?? '') ? 'changed' : 'not-approved';
}

/** What the notice of a routine's run says, after its bold title. `approveSuper` / `approveMember`:
 *  where he approves one that did not run (owner 2026-11-19). The notice itself is sent by the
 *  scheduler, which cannot carry the hub's buttons: the member's own bot sends the card with Onayla
 *  when asked (its `automation` block, automation-approvals.ts); through the Super bot, the Mac. */
export const FORWARD_LINES = both({
  tr: {
    noAccount: "çalışmadı, çünkü her hesap yalnız senin sohbetlerine ayrılmış. Mac'te Ayarlar > Claude hesaplarında birini rutinlere açarsın.",
    noAccountRuns: "çalışmadı, çünkü şu an hiçbir hesap rutin çalıştıramıyor (oturum kapalı ya da girişin yenilenmesi gerekiyor). Mac'te Ayarlar > Claude hesaplarına bakarsın.",
    accountsFull: (when: string, runsLater: boolean) => `çalışmadı, bütün hesaplar kullanım sınırına yakın. Bekleme bitişi: ${when}. ${runsLater ? 'Sonra kendiliğinden çalışır.' : 'Bu çalıştırma atlanır, sonraki saatinde çalışır.'}`,
    awaitingApproval: 'talimatı değişti, çalışmadan önce onayını bekliyor.',
    changed: 'onaydan sonra değişti, yeniden onaylayana kadar çalışmaz.',
    notApproved: 'onaylanmadığı için çalışmadı.',
    approveSuper: "Mac'te AI Team sayfasında, rutinin kartından onaylarsın.",
    approveMember: "Bana \"onay kartını gönder\" yaz, Onayla düğmesiyle buradan onaylarsın; ya da Mac'te AI Team sayfasında.",
    failed: 'Rutin çalışamadı',
    unclear: "Rutin bitti ama işin yapılıp yapılmadığını bildirmedi. Raporuna Mac'te bak.",
    answerOnMac: "Cevabı Mac'te, Agents sayfasında verirsin.",
    review: "Mac'te kararını bekliyor",
    secretInside: 'gizli bilgi içeriyor, gönderilmez',
  },
  en: {
    noAccount: 'did not run, because every account is kept for your own chats. On the Mac, open one to routines in Settings > Claude accounts.',
    noAccountRuns: 'did not run, because no account can run a routine right now (signed out, or the sign-in needs renewing). On the Mac, check Settings > Claude accounts.',
    accountsFull: (when: string, runsLater: boolean) => `did not run, all accounts are close to their usage limit. The wait ends: ${when}. ${runsLater ? 'Then it runs by itself.' : 'This run is skipped, it runs at its next time.'}`,
    awaitingApproval: 'its instructions changed, it waits for your approval before it runs.',
    changed: 'it changed after your approval and will not run until you approve it again.',
    notApproved: 'did not run, because it is not approved.',
    approveSuper: "Approve it on the Mac, on the AI Team page, from the routine's card.",
    approveMember: 'Write "send the approval card" to me and approve it here with the Approve button; or on the Mac, on the AI Team page.',
    failed: 'The routine could not run',
    unclear: 'The routine ended but did not say whether the job was done. Check its report on the Mac.',
    answerOnMac: 'Answer it on the Mac, on the Agents page.',
    review: 'waiting for your decision on the Mac',
    secretInside: 'holds secret information, not sent',
  },
});

export function buildRoutineForward(input: ForwardInput): (() => Promise<void>) | null {
  if (!input.scheduled) return null;
  const home = input.home ?? homedir();
  // A member with its own bot: that bot, opted in by forward.json (native confirm). Anything else,
  // a plain automation or a member with no bot (super-rutin): the project's Super bot, its results
  // opted in by an approved `reply: telegram` (approval with the owner's consent,
  // `ApprovalEntry.consent`), its failures always. One sender for both.
  const { scope, target, viaSuper, optedIn } = forwardRoute(input, home);
  const failed = input.status === 'failed' || input.status === 'timeout';
  const approval = input.approvalNeeded ?? null;
  const wait = input.accountWait ?? null;
  const asked = !approval && !!input.question && input.status.startsWith('awaiting');
  // Through the Super bot a question goes only while he is away (owner 2026-11-09); failures always.
  if (viaSuper && !failed && asked && !(input.away?.() ?? false)) return null;
  const b = readBinding(scope, target, home);
  if (!b.ok) {
    if (b.reason === 'tamper') input.log?.(`telegram forward ${input.slug}: binding not written by the hub; nothing sent`);
    else if (viaSuper && optedIn) input.log?.(`telegram forward ${input.slug}: Telegram'a gitmedi: bu projenin Super botu bağlı değil`);
    return null;
  }
  const binding = b.binding;
  const title = line(input.title || input.slug, 120);
  const lang = ownerLangOf({ root: input.contextRoot, id: viaSuper ? 'main' : superIdOfMember(target) });
  const F = FORWARD_LINES[lang];

  const messages: string[] = [];
  const files: OutboundFile[] = [];
  // W3 C11: an `ok` result of a member's run carries its stars on its last part. The body is split
  // twice (with and without the line), so a refused ask sends exactly what it sent before.
  let rated: { plain: string[]; asking: string[]; at: number } | null = null;
  if (wait) {
    const why = wait.kind === 'none-open' ? F.noAccount : wait.kind === 'unknown' ? F.noAccountRuns : F.accountsFull(escapeHtml(waitWhen(wait.until, lang)), wait.runsLater);
    messages.push(`⏳ <b>${escapeHtml(title)}</b>: ${why}`);
  } else if (approval) {
    const what = approval === 'awaiting-approval' ? F.awaitingApproval : approval === 'changed' ? F.changed : F.notApproved;
    messages.push(`✋ <b>${escapeHtml(title)}</b>: ${what} ${viaSuper ? F.approveSuper : F.approveMember}`);
  } else if (failed) {
    messages.push(`⚠ <b>${escapeHtml(title)}</b>: ${F.failed}: ${escapeHtml(line(input.error ?? input.status))}`);
  } else if (input.status === 'unclear') {
    // Like a failure, it always goes (otomasyon-durum): the run ended but never said whether its job
    // worked, and that is the one thing he has to look at. Its headline rides under it.
    const result = input.resultText?.trim() ? line(input.resultText, 300) : null;
    messages.push(`❔ <b>${escapeHtml(title)}</b>: ${F.unclear}${result ? `\n<i>${escapeHtml(result)}</i>` : ''}`);
  } else if (asked) {
    messages.push(formatAskQuestionHtml({ question: line(input.question!, 1500) }, { title, lang }));
    if (viaSuper) messages.push(escapeHtml(F.answerOnMac));
  } else if (input.reviewPending) {
    if (!optedIn) return null;
    messages.push(`✋ <b>${escapeHtml(title)}</b>: ${F.review}`);
  } else if (input.status === 'ok') {
    if (!optedIn) return null;
    const posts = input.entries.filter((e) => e.runId === input.runId && e.kind === 'agent' && input.verified.has(e.id));
    const result = input.resultText?.trim() ? line(input.resultText, 300) : null;
    if (!posts.length && !result) return null;
    const body: string[] = [`**${title}**`];
    for (const p of posts) {
      if (p.text.trim()) body.push(p.text);
      for (const row of p.summary ?? []) body.push(`- ${row.key}: ${row.value}`);
    }
    if (result) body.push(`_${result}_`);
    const plain = toTelegramMessages(body.join('\n\n'), { codeFences: 'mac', fold: true, lang });
    if (input.agent) rated = { plain, asking: toTelegramMessages([...body, RATE_PROMPT_LINE[lang]].join('\n\n'), { codeFences: 'mac', fold: true, lang }), at: messages.length };
    messages.push(...plain);
    const projectRoot = dirname(input.contextRoot);
    const paths = posts.flatMap((p) => p.files ?? []).slice(0, 4);
    for (const rel of paths) {
      const name = rel.split('/').pop() ?? rel;
      // Re-checked at send time: inside the brain (global member: its own folder), then the outbound rules.
      if (isAbsolute(rel) || !isContainedBrainRel(input.contextRoot, rel)) { messages.push(escapeHtml(refusalLine(name, 'outside_root', lang))); continue; }
      const abs = resolve(input.contextRoot, rel);
      if (!resolvesInsideBrain(input.contextRoot, abs)) { messages.push(escapeHtml(refusalLine(name, 'outside_root', lang))); continue; }
      const r = readOutbound(abs, { roots: [projectRoot], projectRoot, maxBytes: TG_UPLOAD_MAX_BYTES });
      if (!r.ok) { messages.push(escapeHtml(refusalLine(name, r.reason, lang, r.entry))); continue; }
      if (TEXT_DOC.test(name) && wouldRedact(r.file.data.toString('utf-8'))) { messages.push(escapeHtml(onMacLine(name, F.secretInside, lang))); continue; }
      files.push(r.file);
    }
  } else {
    return null;
  }

  return async () => {
    const t = new TelegramTransport({ token: binding.token, fetchImpl: input.fetchImpl, timeoutMs: REQUEST_MS });
    const started = Date.now();
    const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => { const h = setTimeout(r, ms); h.unref?.(); }));
    let last: unknown = null;
    const attempt = async (fn: () => Promise<unknown>): Promise<boolean> => {
      for (let i = 0; i <= BACKOFF.length; i++) {
        if (Date.now() - started > BUDGET_MS) return false;
        try { last = await fn(); return true; } catch (err) {
          if (i === BACKOFF.length) { input.log?.(`telegram forward ${input.slug}: ${line((err as Error).message, 200)}`); return false; }
          await sleep(BACKOFF[i]);
        }
      }
      return false;
    };
    // The request is read here: the run's terminal entry is written before this deferred send.
    const ask = rated && input.agent ? await attachAsk(input, binding, home) : null;
    const out = ask && rated ? [...messages.slice(0, rated.at), ...rated.asking, ...messages.slice(rated.at + rated.plain.length)] : messages;
    const starsAt = ask && rated ? rated.at + rated.asking.length - 1 : -1;
    for (let i = 0; i < out.length; i++) {
      const extra = i === starsAt ? { reply_markup: { inline_keyboard: rateKeyboard(ask!.askId, null, lang) } } : {};
      if (!(await attempt(() => t.sendMessage(binding.chatId, out[i], extra)))) return;
      if (i === starsAt) {
        const mid = Number((last as { message_id?: unknown } | null)?.message_id);
        if (Number.isSafeInteger(mid)) {
          const stars = await markSent(input, ask!.runKey, mid, home);
          // Rated on the Mac before this landed: drawn now.
          if (stars !== null) await t.editMessageReplyMarkup(binding.chatId, mid, rateKeyboard(ask!.askId, stars, lang)).catch(() => {});
        }
      }
    }
    for (const f of files) {
      const upload = { name: f.name, data: f.data };
      await attempt(() => (MEDIA.test(f.name) ? t.sendPhoto(binding.chatId, upload) : VIDEO.test(f.name) ? t.sendVideo(binding.chatId, upload) : t.sendDocument(binding.chatId, upload)));
    }
  };
}

/** W3 C10 through a dynamic import: the scorecard store loads only for a result that may ask. */
async function attachAsk(input: ForwardInput, binding: { botId: number; chatId: number }, home: string): Promise<{ askId: string; runKey: string } | null> {
  try {
    const { attachTelegramAsk } = await import('../agents/scorecard-ops.js');
    return attachTelegramAsk(dirname(input.contextRoot), input.agent!, `${input.slug}::${input.runId}`, { botId: binding.botId, chatId: binding.chatId }, { home });
  } catch { return null; }
}

async function markSent(input: ForwardInput, runKey: string, messageId: number, home: string): Promise<number | null> {
  try {
    const { setTelegramMessage } = await import('../agents/scorecard-ops.js');
    return setTelegramMessage(dirname(input.contextRoot), input.agent!, runKey, messageId, home);
  } catch { return null; }
}

/** Where a test or the server can find a binding's forward list. */
export function forwardDirOf(contextRoot: string, agent: string, home: string = homedir()): string | null {
  const where = memberScope(contextRoot, agent, home);
  if (!where) return null;
  return bindingDir(where === 'global' ? 'global' : scopeOfContextRoot(contextRoot), agent, home);
}

