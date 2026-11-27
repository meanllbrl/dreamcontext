import {
  AccountRulesError, claudeRules, codexRules, parseRulesPatch, pinCodexRules, setClaudeOnExhausted, setCodexRules,
} from '../../lib/account-rules.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { clearSignedOut } from '../../lib/claude-signed-out.js';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { isAgentRequest, isDesktop } from '../desktop.js';
import { isLoopback } from './agent-spawn-shared.js';
import { executeClaudeDetached } from '../../lib/automations/runner.js';
import {
  ClaudeAccountError,
  accountIdFromEmail,
  accountEnvFor,
  agentThresholdFor,
  autoSwitchEnabled,
  getClaudeAccount,
  isSafeAccountId,
  listClaudeAccounts,
  preferredClaudeAccount,
  reloginLandedOnOtherAccount,
  removeClaudeAccount,
  reorderClaudeAccounts,
  resolveConfigDir,
  sandboxDirFor,
  setAccountOwnerOnly,
  setAgentThreshold,
  setAutoSwitchEnabled,
  setPreferredClaudeAccount,
  setSwitchPolicy,
  switchStrategyFor,
  switchWeightsFor,
  updateClaudeAccountIdentity,
  upsertClaudeAccount,
} from '../../lib/claude-accounts.js';
import { asSwitchStrategy, sanitizeSwitchWeights } from '../../lib/claude-account-switch.js';
import { ensureSandbox, sandboxHasIdentity } from '../../lib/claude-account-sandbox.js';
import { claudeAuthStatus, resetClaudeAuthCache } from '../../lib/claude-auth.js';
import { accountPlanName, configDirIdentity, readUsageLimits, type UsageLimitWire } from '../../lib/claude-usage.js';
import { probeAccountUsage, type ProbeOutcome } from '../../lib/claude-usage-probe.js';
import { readSignedOut } from '../../lib/claude-signed-out.js';
import { readAccountRejections } from '../../lib/claude-limit-rejections.js';
import { chatSpawnAccount, clearAccountWait, readAccountWait } from '../../lib/automations/account.js';

/**
 * The multi-account surface: list the accounts, add one through the CLI's OWN OAuth flow,
 * mark a preferred one, remove one, and toggle auto-switch.
 *
 * ── The token is never handled ────────────────────────────────────────────────────────
 * Signing in is `claude auth login` spawned with the NEW account's sandbox environment. The
 * browser does the OAuth, the CLI writes its own credential into its own directory, and this
 * process never sees, stores, displays or asks anyone to paste a token. Because the sandbox
 * has its own `CLAUDE_CONFIG_DIR`, the real `~/.claude` is never disturbed either — which is
 * what made the separate "sign in from Settings" task collapse into this one.
 *
 * ── The login child's output is DISCARDED on all three legs ───────────────────────────
 * `executeClaudeDetached` normally buffers the child's full stdout, and other callers in that
 * file write that buffer to disk. An interactive OAuth flow's stdout can carry a callback URL
 * bearing an authorization code. So the login spawn sets `discardOutput`, and this route
 * writes it to NO file, puts it in NO response, and hands it to NO logger. The only thing that
 * comes back is a boolean plus a fresh `claudeAuthStatus(configDir)` reading.
 *
 * Desktop + loopback only, like every other agent-spawn surface.
 */

/** How long an interactive sign-in may take before the child is killed. */
const LOGIN_TIMEOUT_MS = 5 * 60_000;

/** One account as the Settings list draws it. Built field by field — no blob is spread. */
interface AccountWire {
  id: string;
  email: string;
  organizationName: string;
  tier: string;
  preferred: boolean;
  /** True for account #0 — the one signed in to the real `~/.claude`. */
  isPrimary: boolean;
  /** "Only mine": unattended agent work never starts on it. */
  ownerOnly: boolean;
  /**
   * `ok` — usable. `needs-relogin` — its credential is gone, or a turn on it was refused for
   * sign-in (`claude-signed-out.ts`); the UI says "sign in again" rather than drawing old
   * numbers as if the account could serve. `other-account` — its directory is signed in as a
   * DIFFERENT account (`signedInAs`), so every reading there describes that one; none is drawn.
   */
  state: 'ok' | 'needs-relogin' | 'other-account';
  /** Only on `other-account`: whose credential the directory holds now. */
  signedInAs?: string;
  /** The account's cached limits. Empty when there is nothing cached yet. */
  limits: UsageLimitWire[];
  /** When the CLI last refreshed that cache, so a stale reading can be labelled. */
  fetchedAtMs: number | null;
  /** The usage data says this account has NO 5-hour window: no session bar is drawn for it. */
  noSessionWindow?: true;
  /**
   * The plan as the account's own profile names it now (e.g. "Ultra"). `tier` is the CLI's
   * subscription type recorded at sign-in ("max"), which outlived a plan rename.
   */
  planName?: string;
  /**
   * The API REFUSED this account and it stays out until then (`claude-limit-rejections.ts`).
   * The percentages can trail a refusal, so the row has to say it in so many words: a 97% bar
   * reads as "nearly full", not as "no chat will be sent here for another hour".
   */
  refusedUntil?: number;
  refusedWindow?: 'session' | 'weekly';
}

function guard(req: IncomingMessage, res: ServerResponse): boolean {
  if (!isDesktop() || !isLoopback(req)) {
    sendError(res, 403, 'forbidden', 'Account management is available in the desktop app only.');
    return false;
  }
  return true;
}

/**
 * List, switch and preferred: also the phone's (Mac mode, device session). Adding, signing in
 * again, removing and reordering stay desktop + loopback.
 */
function agentGuard(req: IncomingMessage, res: ServerResponse): boolean {
  if (!isAgentRequest(req)) {
    sendError(res, 403, 'forbidden', 'Account management is available in the desktop app only.');
    return false;
  }
  return true;
}

/**
 * GET /api/agent/accounts — every registered account with its identity and limit state.
 *
 * Reads each account's OWN cache (`<configDir>/.claude.json`), which is why a non-active
 * account's limits are visible without switching to it. Deliberately does NOT probe: the list
 * renders instantly from what the CLI already cached, and probing N accounts on every page
 * paint would be a spawn storm. A caller who wants fresh numbers asks for a refresh.
 */
export async function handleAgentAccountsList(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!agentGuard(req, res)) return;
  const home = homedir();
  const accounts = listClaudeAccounts(home);


  const refusals = readAccountRejections(home);
  const signedOut = readSignedOut(home);
  const wire: AccountWire[] = accounts.map((acc) => {
    const dir = acc.configDir ?? home;
    const refusal = refusals[acc.id];
    const hasIdentity = sandboxHasIdentity(dir, home);
    // WHOSE numbers these are, before any is drawn: a directory signed in as another account
    // reads that account's cache and meter, which drew one account's week on two rows.
    const identity = hasIdentity ? configDirIdentity(acc, home) : { kind: 'none' as const };
    const state: AccountWire['state'] = !hasIdentity || signedOut[acc.id] !== undefined
      ? 'needs-relogin'
      : identity.kind === 'other' ? 'other-account' : 'ok';
    let limits: UsageLimitWire[] = [];
    let fetchedAtMs: number | null = null;
    let noSessionWindow = false;
    if (hasIdentity && identity.kind !== 'other') {
      const reading = readUsageLimits(dir);
      limits = reading.limits;
      fetchedAtMs = reading.fetchedAtMs;
      noSessionWindow = reading.noSessionWindow === true;
    }
    const planName = identity.kind === 'match' ? accountPlanName(acc, home) : null;
    return {
      id: acc.id,
      email: acc.email,
      organizationName: acc.organizationName,
      tier: acc.tier,
      preferred: acc.preferred,
      isPrimary: acc.configDir === null,
      ownerOnly: acc.ownerOnly === true,
      state,
      ...(identity.kind === 'other' && identity.email ? { signedInAs: identity.email } : {}),
      limits,
      fetchedAtMs,
      ...(noSessionWindow ? { noSessionWindow: true as const } : {}),
      ...(planName ? { planName } : {}),
      ...(refusal ? { refusedUntil: refusal.until } : {}),
      ...(refusal && (refusal.window === 'session' || refusal.window === 'weekly') ? { refusedWindow: refusal.window } : {}),
    };
  });

  // Where a new chat would open RIGHT NOW — the spawn's own decision, not the top row. The top
  // row is the owner's priority; this is what that priority comes to with the accounts as they
  // stand. Owner, 2026-10-16: "new sessions start here" sat on an account at 100% that the API
  // had refused, while new chats were really opening elsewhere.
  let nextSessionAccountId: string | null = null;
  try { nextSessionAccountId = chatSpawnAccount({ home }).id; } catch { /* the panel falls back to the top row */ }

  sendJson(res, 200, {
    accounts: wire,
    nextSessionAccountId,
    autoSwitch: autoSwitchEnabled(home),
    switchStrategy: switchStrategyFor(home),
    switchWeights: switchWeightsFor(home),
    // Account protection (automations/account.ts): the threshold unattended agent work needs both
    // windows under, and when it waits because no account qualifies (null = not waiting).
    agentThreshold: agentThresholdFor(home),
    agentWaitUntil: readAccountWait(home),
    onExhausted: claudeRules(home).onExhausted,
  });
}

/**
 * POST /api/agent/accounts/adopt — register the account already signed in to `~/.claude`.
 *
 * Account #0 exists before this feature does, so it is ADOPTED rather than added: nothing is
 * moved, nothing is copied, and no sign-in is asked for. `configDir: null` records that its
 * credential store is the real HOME.
 */
export async function handleAgentAccountsAdopt(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!guard(req, res)) return;
  const status = await claudeAuthStatus();
  if (status.loggedIn !== true || !status.email) {
    sendError(res, 409, 'not_signed_in', 'No account is signed in to this machine yet — sign in first, then add it.');
    return;
  }
  const id = accountIdFromEmail(status.email);
  if (!isSafeAccountId(id)) {
    sendError(res, 422, 'bad_account_id', 'Could not derive a usable id from that account.');
    return;
  }
  const existing = listClaudeAccounts();
  const account = upsertClaudeAccount({
    id,
    accountUuid: '',            // filled by the watcher's fingerprint on the next real read
    email: status.email,
    organizationUuid: status.orgId ?? '',
    organizationName: status.orgId ?? '',
    tier: status.subscription ?? '',
    configDir: null,
    // The first account registered becomes the preferred one — otherwise the very first
    // session after adoption would have no default to start on.
    preferred: existing.length === 0,
  });
  sendJson(res, 200, { id: account.id, email: account.email });
}

/** What one run of the CLI's own sign-in, into one credential store, came to. */
type SignInOutcome =
  | { ok: true; status: Awaited<ReturnType<typeof claudeAuthStatus>> }
  | { ok: false; status: number; code: string; message: string };

/**
 * Run `claude auth login` into `configDir` and ask the authoritative judge whether it took.
 * Shared by "add an account" and "sign this account in again", so both legs discard the
 * child's output the same way (see the module header) and neither trusts the exit code.
 */
async function signInto(configDir: string): Promise<SignInOutcome> {
  try {
    ensureSandbox(configDir);
  } catch (err) {
    return { ok: false, status: 409, code: 'sandbox_blocked', message: (err as Error).message };
  }

  // `claude auth login` in THIS sandbox. Output discarded — see the module header.
  const execution = await executeClaudeDetached(['auth', 'login'], {
    cwd: homedir(),
    env: accountEnvFor(configDir),
    discardOutput: true,
    timeoutMs: LOGIN_TIMEOUT_MS,
    guard: 'none',
  });

  if (!execution.spawned) {
    return { ok: false, status: 500, code: 'spawn_failed', message: 'Could not start the sign-in — the Claude CLI did not launch.' };
  }
  if (execution.timedOut) {
    return { ok: false, status: 504, code: 'login_timeout', message: 'The sign-in timed out. Nothing was saved; you can try again.' };
  }

  // Did it actually work? Ask the authoritative judge about THAT directory — the exit code is
  // not the criterion here either. The memo is dropped first: a "signed out" answer cached a
  // moment before the browser finished would otherwise be read back as this run's verdict.
  resetClaudeAuthCache(configDir);
  const status = await claudeAuthStatus(configDir);
  if (status.loggedIn !== true) {
    return { ok: false, status: 409, code: 'login_incomplete', message: 'The sign-in did not complete. Nothing was saved; you can try again.' };
  }
  return { ok: true, status };
}

/**
 * POST /api/agent/accounts/login — add an account by running the CLI's own OAuth flow into a
 * fresh sandbox.
 *
 * The id is derived from the email the user gives, so the sandbox has a stable, readable
 * directory name. A half-finished login leaves an UNREGISTERED sandbox; the next attempt
 * reuses it, and it is otherwise inert.
 */
export async function handleAgentAccountsLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!guard(req, res)) return;
  const body = await parseJsonBody(req);
  const email = typeof body?.email === 'string' ? body.email.trim() : '';
  if (!email || !email.includes('@')) {
    sendError(res, 422, 'email_required', 'An email address is needed to name the new account.');
    return;
  }
  const id = accountIdFromEmail(email);
  if (!isSafeAccountId(id)) {
    sendError(res, 422, 'bad_account_id', 'Could not derive a usable account id from that email.');
    return;
  }
  if (listClaudeAccounts().some((a) => a.id === id)) {
    sendError(res, 409, 'already_connected', 'That account is already connected. To sign it in again, use Sign in again on its row.');
    return;
  }

  const configDir = sandboxDirFor(id);
  const signedIn = await signInto(configDir);
  if (!signedIn.ok) {
    sendError(res, signedIn.status, signedIn.code, signedIn.message);
    return;
  }
  const { status } = signedIn;

  const account = upsertClaudeAccount({
    id,
    accountUuid: '',
    email: status.email ?? email,
    organizationUuid: status.orgId ?? '',
    organizationName: status.orgId ?? '',
    tier: status.subscription ?? '',
    configDir,
    preferred: false,
  });
  // Never the token, never the child's output: an id, an email, and the org.
  sendJson(res, 200, {
    id: account.id,
    email: account.email,
    organizationName: account.organizationName,
    tier: account.tier,
  });
}

/**
 * POST /api/agent/accounts/relogin — `{ id? }`. Sign an ALREADY-CONNECTED account in again.
 *
 * The gap it closes (Faruk, Slack 2026-09-30): a second account's credential expired, and
 * there was no way back. Settings drew "Signed out — sign in again" with no button, "Add an
 * account" with the same email answered `already_connected`, and Chat's sign-in banner ran
 * `claude auth login` in a plain shell — which signs in the REAL `~/.claude`, the account that
 * was already fine. Ten sign-ins later the sandbox the session actually runs on was still
 * signed out.
 *
 * `id` omitted means the account new sessions start on, which is what a chat pane with no
 * explicit account is running on. The machine's own account (#0) is refused with
 * `primary_account`: its sign-in keeps the terminal flow, where the CLI's login-method picker
 * is on screen, and the caller falls back to it.
 *
 * Refuses a sign-in that landed on a DIFFERENT account than the row names. The browser picks
 * the account, so this is an easy mistake to make, and silently re-labelling the row would
 * bill one account under another's name.
 */
export async function handleAgentAccountsRelogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!guard(req, res)) return;
  const body = await parseJsonBody(req);
  const requested = typeof body?.id === 'string' ? body.id : '';
  if (requested && !isSafeAccountId(requested)) {
    sendError(res, 422, 'account_error', `Not a usable account id: ${JSON.stringify(requested)}`);
    return;
  }
  const account = requested ? getClaudeAccount(requested) : preferredClaudeAccount();
  if (requested && !account) {
    sendError(res, 422, 'account_error', `No such account: ${requested}`);
    return;
  }
  if (!account || account.configDir === null) {
    sendError(res, 409, 'primary_account', "This is the machine's own Claude account. It signs in from a terminal.");
    return;
  }

  let configDir: string;
  try {
    configDir = resolveConfigDir(account.id);
  } catch (err) {
    sendError(res, 422, 'account_error', (err as Error).message);
    return;
  }

  const signedIn = await signInto(configDir);
  if (!signedIn.ok) {
    sendError(res, signedIn.status, signedIn.code, signedIn.message);
    return;
  }
  const { status } = signedIn;
  if (reloginLandedOnOtherAccount(account.email, status.email)) {
    sendError(
      res, 409, 'wrong_account',
      `The browser signed in ${status.email}, but this row is ${account.email}. Sign in again and choose ${account.email}.`,
    );
    return;
  }

  // Signed in again: new chats may open on it (claude-signed-out.ts).
  clearSignedOut(account.id);
  const updated = updateClaudeAccountIdentity(account.id, {
    organizationUuid: status.orgId ?? '',
    tier: status.subscription ?? '',
  });
  sendJson(res, 200, { id: updated.id, email: updated.email, tier: updated.tier });
}

/** POST /api/agent/accounts/preferred — `{ id }`. New sessions start on this account. */
export async function handleAgentAccountsPreferred(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!agentGuard(req, res)) return;
  const body = await parseJsonBody(req);
  const id = typeof body?.id === 'string' ? body.id : '';
  try {
    await setPreferredClaudeAccount(id);
  } catch (err) {
    sendError(res, err instanceof ClaudeAccountError ? 422 : 500, 'account_error', (err as Error).message);
    return;
  }
  sendJson(res, 200, { id });
}

/**
 * POST /api/agent/accounts/reorder — `{ ids }`. The list order the user dragged into place.
 *
 * Position 0 becomes the preferred account, so the order and the "new sessions start here"
 * flag can never drift apart — which they could while a separate "Make preferred" button
 * sat next to a list that had its own, unrelated order.
 */
export async function handleAgentAccountsReorder(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!guard(req, res)) return;
  const body = await parseJsonBody(req);
  const raw = Array.isArray(body?.ids) ? body.ids : null;
  if (!raw || !raw.every((id: unknown) => typeof id === 'string')) {
    sendError(res, 400, 'invalid_ids', 'ids must be an array of account ids.');
    return;
  }
  try {
    const accounts = reorderClaudeAccounts(raw as string[]);
    sendJson(res, 200, { ids: accounts.map((a) => a.id) });
  } catch (err) {
    sendError(res, err instanceof ClaudeAccountError ? 422 : 500, 'account_error', (err as Error).message);
  }
}

/** How long ONE account's refresh may take. The CLI writes its numbers ~6s in; past this the
 *  row keeps the reading it had and says how old it is. */
export const REFRESH_PROBE_TIMEOUT_MS = 15_000;

/** Probes in flight, by config dir: a second ask for the same account waits on the first. */
const refreshInFlight = new Map<string, Promise<ProbeOutcome>>();

/** Injectable for tests: the probe a refresh runs. `null` puts the real one back. */
let refreshProbe: typeof probeAccountUsage = probeAccountUsage;
export function setRefreshProbeForTests(fn: typeof probeAccountUsage | null): void {
  refreshProbe = fn ?? probeAccountUsage;
  refreshInFlight.clear();
}

/**
 * POST /api/agent/accounts/refresh — `{ id? }`. Re-probe usage and say which accounts came back.
 *
 * The list route deliberately never probes (N spawns on every paint), which left the numbers
 * as fresh as whenever the CLI last happened to write them and no way to ask for better. This
 * is that way: one account by id, or every signed-in account when `id` is omitted. The panel
 * asks ONE id per request, all at once, so each row updates as its own answer lands.
 *
 * IN PARALLEL, each bounded by {@link REFRESH_PROBE_TIMEOUT_MS}. They used to run one after
 * another on a 20s budget each, and on CLI 2.1.317 `/usage` takes 40-130s (it scans every local
 * transcript after fetching the numbers), so every probe timed out, nothing was re-read, and
 * the list sat on "Refreshing…" for 85s on a five-account machine (measured 2026-11-03). The
 * probe now stops the child as soon as the cache moves and skips the spawn for a cache that
 * is already current, so the spawn storm the old note feared is a handful of children for a
 * few seconds. A second refresh of an account already in flight joins the first.
 *
 * A probe that fails is not an error for the request: the account keeps whatever reading it
 * had and the response says which ids came back fresh. A directory signed in as ANOTHER account
 * is never probed (`other-account`): it would only measure that other account.
 */
export async function handleAgentAccountsRefresh(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!guard(req, res)) return;
  const body = await parseJsonBody(req);
  const only = typeof body?.id === 'string' ? body.id : null;
  const home = homedir();
  const accounts = listClaudeAccounts(home).filter((a) => !only || a.id === only);
  if (only && accounts.length === 0) {
    sendError(res, 422, 'account_error', `No such account: ${only}`);
    return;
  }

  const results = await Promise.all(accounts.map(async (acc): Promise<{ id: string; why: string | null }> => {
    const dir = acc.configDir ?? home;
    if (!sandboxHasIdentity(dir, home)) return { id: acc.id, why: 'needs-relogin' };
    if (configDirIdentity(acc, home).kind === 'other') return { id: acc.id, why: 'other-account' };
    let pending = refreshInFlight.get(dir);
    if (!pending) {
      const started = refreshProbe(dir, { home, timeoutMs: REFRESH_PROBE_TIMEOUT_MS, trustCurrentCache: true })
        .catch((err): ProbeOutcome => ({ status: 'unknown', reason: (err as Error)?.message ?? String(err) }))
        .finally(() => { if (refreshInFlight.get(dir) === started) refreshInFlight.delete(dir); });
      refreshInFlight.set(dir, started);
      pending = started;
    }
    const outcome = await pending;
    return { id: acc.id, why: outcome.status === 'ok' ? null : outcome.status };
  }));
  const refreshed = results.filter((r) => r.why === null).map((r) => r.id);
  const failed = results.filter((r): r is { id: string; why: string } => r.why !== null);
  sendJson(res, 200, { refreshed, failed });
}

/** POST /api/agent/accounts/remove — `{ id }`. Drops the row and deletes the sandbox. */
export async function handleAgentAccountsRemove(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!guard(req, res)) return;
  const body = await parseJsonBody(req);
  const id = typeof body?.id === 'string' ? body.id : '';
  try {
    // Through the gate first: it refuses an unregistered id, so a stray slug can never name a
    // directory for deletion.
    resolveConfigDir(id);
    removeClaudeAccount(id);
  } catch (err) {
    sendError(res, err instanceof ClaudeAccountError ? 422 : 500, 'account_error', (err as Error).message);
    return;
  }
  sendJson(res, 200, { removed: id });
}

/** POST /api/agent/accounts/auto-switch — `{ enabled }`. Off means REPORT, never change. */
export async function handleAgentAccountsAutoSwitch(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!agentGuard(req, res)) return;
  const body = await parseJsonBody(req);
  if (typeof body?.enabled !== 'boolean') {
    sendError(res, 422, 'bad_request', '`enabled` must be true or false.');
    return;
  }
  try {
    pinCodexRules(); // a Claude edit must not move Codex (account-rules.ts)
    await setAutoSwitchEnabled(body.enabled);
  } catch (err) {
    sendError(res, 500, 'account_error', (err as Error).message);
    return;
  }
  sendJson(res, 200, { autoSwitch: body.enabled });
}

/**
 * POST /api/agent/accounts/switch-policy — `{ strategy?, weights? }`.
 *
 * Both halves are optional and are applied independently: the mode picker and the
 * coefficient fields are separate controls, and setting one must not reset the other.
 *
 * A rejected value is a 422 rather than a silent fallback to the default. A coefficient the
 * server quietly rewrote would leave the user reading a number the chooser is not using,
 * which is the same class of lie as switching the billed account without saying so.
 */
export async function handleAgentAccountsSwitchPolicy(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!guard(req, res)) return;
  const body = await parseJsonBody(req);
  const patch: { strategy?: 'score' | 'sequential'; weights?: { session: number; weekly: number; order: number } } = {};

  if (body?.strategy !== undefined) {
    const strategy = asSwitchStrategy(body.strategy);
    if (!strategy) {
      sendError(res, 422, 'bad_request', '`strategy` must be "score" or "sequential".');
      return;
    }
    patch.strategy = strategy;
  }

  if (body?.weights !== undefined) {
    const raw = body.weights;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      sendError(res, 422, 'bad_request', '`weights` must be an object.');
      return;
    }
    const rec = raw as Record<string, unknown>;
    // A PARTIAL patch merges over what is saved, so `{ weights: { order: 7 } }` moves one
    // coefficient and leaves the other two alone — the same independence `strategy` already
    // has. Requiring all three made one slider's request able to fail on the other two, and
    // contradicted the per-field contract `sanitizeSwitchWeights` documents.
    //
    // A key that IS present must still be valid: a present-but-wrong value is 422, never a
    // silent fall back to the default, because a coefficient the server quietly rewrote
    // leaves the user reading a number the chooser is not using.
    const current = switchWeightsFor();
    const merged = { ...current };
    for (const key of ['session', 'weekly', 'order'] as const) {
      // `hasOwnProperty`, not `in`: `in` walks the prototype chain, so a polluted
      // `Object.prototype.session` would read as a key the caller sent.
      if (!Object.prototype.hasOwnProperty.call(rec, key)) continue;
      const n = rec[key];
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
        sendError(res, 422, 'bad_request', `\`weights.${key}\` must be a number of 0 or more.`);
        return;
      }
      merged[key] = n;
    }
    patch.weights = sanitizeSwitchWeights(merged);
  }

  if (patch.strategy === undefined && patch.weights === undefined) {
    sendError(res, 422, 'bad_request', 'Send `strategy`, `weights`, or both.');
    return;
  }

  pinCodexRules(); // a Claude edit must not move Codex (account-rules.ts)
  const saved = setSwitchPolicy(patch);
  sendJson(res, 200, { switchStrategy: saved.strategy, switchWeights: saved.weights });
}

/**
 * POST /api/agent/accounts/owner-only — `{ id, ownerOnly }`. Marks an account "Only mine": no
 * unattended agent work (routines, task jobs) starts on it. Clears a standing account wait, since
 * the set of usable accounts just changed.
 */
export async function handleAgentAccountsOwnerOnly(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!agentGuard(req, res)) return;
  const body = await parseJsonBody(req);
  const id = typeof body?.id === 'string' ? body.id : '';
  if (typeof body?.ownerOnly !== 'boolean' || !isSafeAccountId(id)) {
    sendError(res, 422, 'bad_request', 'Send `id` and `ownerOnly` (true or false).');
    return;
  }
  try {
    const account = setAccountOwnerOnly(id, body.ownerOnly);
    clearAccountWait();
    sendJson(res, 200, { id: account.id, ownerOnly: account.ownerOnly === true });
  } catch (err) {
    sendError(res, err instanceof ClaudeAccountError ? 422 : 500, 'account_error', (err as Error).message);
  }
}

/**
 * POST /api/agent/accounts/agent-threshold — `{ percent }`, a whole number 1..100. Unattended
 * agent work starts only on an account whose 5-hour and weekly windows are both under it.
 */
export async function handleAgentAccountsAgentThreshold(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!agentGuard(req, res)) return;
  const body = await parseJsonBody(req);
  const percent = body?.percent;
  if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 1 || percent > 100) {
    sendError(res, 422, 'bad_request', '`percent` must be a whole number from 1 to 100.');
    return;
  }
  try {
    pinCodexRules(); // a Claude edit must not move Codex (account-rules.ts)
    const saved = setAgentThreshold(percent);
    clearAccountWait();
    sendJson(res, 200, { agentThreshold: saved });
  } catch (err) {
    sendError(res, err instanceof ClaudeAccountError ? 422 : 500, 'account_error', (err as Error).message);
  }
}

/**
 * GET /api/agent/accounts/rules — both tools' limit rules as they are in force (Codex reads
 * Claude's for any key it has not stored yet).
 */
export async function handleAgentAccountsRulesGet(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!agentGuard(req, res)) return;
  const home = homedir();
  sendJson(res, 200, { claude: claudeRules(home), codex: codexRules(home) });
}

/**
 * POST /api/agent/accounts/rules — `{ tool: 'claude' | 'codex', patch }`. One tool's limit rules.
 *
 * Codex: every key goes to `account-rules.json`; `claude-accounts.json` is not written. Claude:
 * `onExhausted` goes to `account-rules.json`, the switch policy to Claude's own register
 * through the same setters its existing routes use, after pinning Codex. A bad value is a 422.
 */
export async function handleAgentAccountsRulesSet(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!agentGuard(req, res)) return;
  const body = await parseJsonBody(req);
  const tool = body?.tool;
  if (tool !== 'claude' && tool !== 'codex') {
    sendError(res, 422, 'bad_request', '`tool` must be "claude" or "codex".');
    return;
  }
  let patch;
  try {
    patch = parseRulesPatch(body?.patch);
  } catch (err) {
    sendError(res, 422, 'bad_request', (err as Error).message);
    return;
  }
  try {
    if (tool === 'codex') {
      setCodexRules(patch);
    } else {
      pinCodexRules();
      if (patch.onExhausted !== undefined) setClaudeOnExhausted(patch.onExhausted);
      if (patch.autoSwitch !== undefined) await setAutoSwitchEnabled(patch.autoSwitch);
      if (patch.strategy !== undefined || patch.weights !== undefined) {
        setSwitchPolicy({
          ...(patch.strategy !== undefined ? { strategy: patch.strategy } : {}),
          ...(patch.weights !== undefined ? { weights: sanitizeSwitchWeights({ ...switchWeightsFor(), ...patch.weights }) } : {}),
        });
      }
      if (patch.agentThreshold !== undefined) setAgentThreshold(patch.agentThreshold);
    }
    // The set of usable accounts for unattended work may have changed.
    if (patch.agentThreshold !== undefined) clearAccountWait();
  } catch (err) {
    sendError(res, err instanceof ClaudeAccountError || err instanceof AccountRulesError ? 422 : 500, 'account_error', (err as Error).message);
    return;
  }
  const home = homedir();
  sendJson(res, 200, { claude: claudeRules(home), codex: codexRules(home) });
}
