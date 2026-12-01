import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useApi, useVault } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { useAgentCapabilities } from '../../hooks/useAgentCapabilities';
import { requestClaudeSignIn } from '../../lib/claudeAuth';
import {
  useClaudeAccounts,
  type ClaudeAccountWire,
  type SwitchStrategy,
  type SwitchWeights,
} from '../../hooks/useAgentCapabilities';
import { SettingRow, Toggle } from './SettingRow';
import { AccountSwitchPolicy, DEFAULT_WEIGHTS } from './AccountSwitchPolicy';
import { AccountModelsLine } from './AccountModelsLine';
import './ClaudeAccounts.css';

/**
 * Connected Claude accounts — the Settings surface for multi-account.
 *
 * ── The token is never shown, stored, or pasted ───────────────────────────────────────
 * "Add an account" runs the CLI's OWN `claude auth login` inside that account's sandbox: the
 * browser does the OAuth, the CLI writes its own credential into its own directory, and this
 * UI only ever learns an email and an org. There is no field to paste a token into, because
 * there is no token to paste.
 *
 * ── Each row shows a NON-ACTIVE account's real limits ─────────────────────────────────
 * That is the whole point of the design: each account's usage lives in its own
 * `<configDir>/.claude.json`, written by the CLI, so the numbers here are read WITHOUT
 * switching to the account they describe.
 *
 * ── Both windows are ALWAYS drawn (that the account HAS) ──────────────────────────────
 * Exception, 2026-11-03: an account whose usage data has no 5-hour window at all (the plan its
 * profile calls "Ultra") draws the weekly row only — see `noSessionWindow`.
 *
 * Owner, 2026-09-05, looking at two accounts side by side: one drew two bars, the other a
 * sentence saying nothing was cached. Two accounts you cannot compare are the one thing this
 * panel exists to make possible, so every account now draws a 5-hour row and a weekly row.
 * A missing reading is an EMPTY, hatched track labelled "not measured" — never a 0% bar,
 * which would read as "nothing used", and never prose, which costs the comparison.
 *
 * ── A reading always carries its age, and goes stale on its own ───────────────────────
 * Owner, 2026-09-05: "why is usage not shown on the normal account?" — it WAS shown, it was
 * just old. The list route deliberately never probes (N spawns on every paint), so the
 * numbers are only as new as whenever the CLI last happened to write them, and the panel
 * printed them with nothing saying so: a two-hour-old 0% looked exactly like a true 0%.
 *
 * Three things follow. Every account states when it was read. A reading past STALE_AFTER_MS
 * says so in warning tone rather than passing itself off as current. And opening this panel
 * with a stale reading probes ONCE — the one moment the user is actually looking at these
 * numbers is the one moment worth spending the spawns on, and it cannot storm because it is
 * gated on staleness and fires once per mount.
 *
 * ── Why "not measured" used to be on every row (2026-09-07) ───────────────────────────
 * The panel was telling the truth about a probe that was asking the wrong question. It
 * treated "Claude rewrote its usage cache" as the definition of a successful reading, and the
 * CLI throttles that write to once per 5 minutes — so any account read in the last five
 * minutes answered with fresh numbers on stdout and left the file untouched, and every row
 * said "not measured" while the toolbar said "Nothing could be re-read". The probe now reads
 * the report itself (claude-usage-report.ts), so a refresh that cannot measure an account is
 * genuinely unusual — and when it happens the row still SAYS SO, per account, because a
 * generic "1 could not be read" leaves the question it was meant to answer: which one, and why?
 *
 * ── Order is the priority, all the way down ───────────────────────────────────────────
 * The top account is the one new sessions start on (position 0 IS `preferred`, server-side in
 * `reorderClaudeAccounts`, so the order and the flag can never disagree the way they did when
 * a "Make preferred" button sat beside a list with its own unrelated order).
 *
 * Below the top it still means something: `chooseAccount` breaks a tie by register position
 * (`orderedIds`), where it used to fall back to alphabetical id — which quietly decided which
 * account got the work whenever two were equally free. Numbers still win first; order only
 * decides between accounts that are equally free.
 *
 * NO PAGE TITLE — owner preference. The section it sits in already says where you are.
 */

/** Past this, a reading is labelled stale and the panel offers to re-read it on open. */
const STALE_AFTER_MS = 10 * 60 * 1000;

/** How often an open panel re-reads the accounts that have gone stale. */
const AUTO_REFRESH_MS = 5 * 60 * 1000;

/** How old a reading is, in the shortest form that is still exact enough to act on. */
export function ageLabel(fetchedAtMs: number | null): { text: string; stale: boolean } {
  if (!fetchedAtMs) return { text: 'never read', stale: true };
  const ms = Date.now() - fetchedAtMs;
  const stale = ms > STALE_AFTER_MS;
  if (ms < 60_000) return { text: 'read just now', stale: false };
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return { text: `read ${mins} min ago`, stale };
  const hours = Math.round(mins / 60);
  if (hours < 24) return { text: `read ${hours}h ago`, stale };
  return { text: `read ${Math.round(hours / 24)}d ago`, stale };
}

/** Personal accounts carry a UUID as their "organization name". Showing it is noise. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "max" → "Max". A plan is a proper noun on screen, not a database value. */
function planLabel(tier: string): string {
  const t = tier.trim();
  if (!t) return '';
  if (/^max$/i.test(t)) return 'Max';
  if (/^pro$/i.test(t)) return 'Pro';
  if (/^team$/i.test(t)) return 'Team';
  if (/^enterprise$/i.test(t)) return 'Enterprise';
  if (/^free$/i.test(t)) return 'Free';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function resetLabel(resetsAt: number): string {
  if (!resetsAt) return '';
  const d = new Date(resetsAt);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay ? `resets ${time}` : `resets ${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/**
 * "3h 22m" / "12m" / "6d" — how much of this window is still ahead.
 *
 * The CLOCK was here first and it is the wrong unit for the question being asked. Owner,
 * 2026-09-13, reading four accounts side by side: "resets 05:40" and "resets Tue 07:00" are
 * both just times, and one of them is three hours away while the other is two days. What a
 * percentage costs depends entirely on that difference — it is the same thing the chooser now
 * scores (`claude-account-switch.ts`, the time discount), said in the panel that made the
 * comparison possible. The exact time stays available in the tooltip.
 *
 * Coarse on purpose: the reading it labels is a cached percentage, so minute precision past
 * the first hour would imply an accuracy the number does not have.
 */
export function fmtLeft(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const m = mins % 60;
    return m === 0 ? `${hours}h` : `${hours}h ${m}m`;
  }
  const days = Math.floor(hours / 24);
  const h = hours % 24;
  return h === 0 ? `${days}d` : `${days}d ${h}h`;
}

/**
 * One usage window. `percent === null` means "no reading" and draws an empty hatched track —
 * present, comparable, and honestly blank.
 *
 * ── A window whose reset has PASSED draws no percentage ───────────────────────────────
 * Not staleness in the "old file" sense — the file can be seconds old. It is arithmetic: the
 * counter restarted at the reset, so the number cannot still describe the window in front of
 * us. Observed 2026-09-13 on this very panel: "52% · resets 01:10" drawn at 02:18, i.e. a
 * percentage for a window that had reopened an hour earlier, sitting beside a warning that the
 * reading was two hours old — two different complaints about the same fact, and only the reset
 * time can reveal it. The bar says WHEN it rolled over instead, because "not measured" alone
 * would send the reader looking for a broken probe.
 */
export function Bar({ label, percent, resetsAt, locked, now }: {
  label: string;
  percent: number | null;
  resetsAt: number;
  locked?: string;
  now: number;
}) {
  const rolledOver = !locked && percent !== null && resetsAt > 0 && resetsAt <= now;
  const unknown = percent === null || rolledOver;
  const pct = unknown ? 0 : Math.min(100, Math.max(0, percent));
  const tone = locked ? 'is-locked' : pct >= 90 ? 'is-hot' : pct >= 70 ? 'is-warm' : '';
  const value = locked
    ? 'limit reached'
    : rolledOver
      ? `reset ${fmtLeft(now - resetsAt)} ago`
      : percent === null
        ? 'not measured'
        // The LIFE of the window, not the clock: what a percentage costs depends on how much
        // of its window is still ahead of it.
        // A FULL window has no time "left" to spend: "100% · 5h 11m left" read as quota still
        // to use beside a "limit hit" pill. It says when it comes back instead.
        : pct >= 100
          ? `full${resetsAt > now ? ` · back in ${fmtLeft(resetsAt - now)}` : ''}`
          : `${Math.round(pct)}%${resetsAt > now ? ` · ${fmtLeft(resetsAt - now)} left` : ''}`;
  return (
    <div className="dc-acct-bar">
      <div className="dc-acct-bar-head">
        <span className="dc-acct-bar-label">{label}</span>
        <span
          className={`dc-acct-bar-value${unknown ? ' is-unknown' : ''}`}
          title={resetsAt ? resetLabel(resetsAt) : undefined}
        >
          {value}
        </span>
      </div>
      <div className={`dc-acct-bar-track${unknown ? ' is-unknown' : ''}`}>
        {/* A MEASURED window always draws something. At 0% a zero-width fill is
            indistinguishable from the empty track of an unread account, which is the
            confusion this panel was rebuilt to remove — so a real reading keeps a
            minimum stub. `is-zero` marks it as a floor, not a measurement. */}
        {!unknown && (
          <span
            className={`dc-acct-bar-fill ${tone}${pct < 1.5 ? ' is-zero' : ''}`}
            style={{ width: `${Math.max(pct, 1.5)}%` }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * `policy={false}` (the Settings window): the limit rules are drawn per tool by `ToolRules`
 * under the list, so this panel shows the accounts alone. Classic passes nothing.
 */
export function ClaudeAccounts({ policy = true }: { policy?: boolean } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  const { bus } = useVault();
  const { data: caps } = useAgentCapabilities();
  // The machine's own account signs in through a terminal pane, which needs the embedded
  // terminal and the CLI — same gate as the System doctor's Sign in.
  const canSignInPrimary = !!(caps?.embeddedTerminal && caps?.claudeCli);
  const { data, isLoading, dataUpdatedAt } = useClaudeAccounts(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [addEmail, setAddEmail] = useState('');
  const [adding, setAdding] = useState(false);
  /** Accounts whose re-read is still out. Each row clears on its OWN answer. */
  const [reading, setReading] = useState<ReadonlySet<string>>(() => new Set());
  const refreshing = reading.size > 0;
  const [refreshNote, setRefreshNote] = useState('');
  /** Why the last refresh could not move an account, keyed by id. */
  const [probeNotes, setProbeNotes] = useState<Record<string, string>>({});
  /** The order the user is arranging, held locally so rows move under the cursor. */
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

  const serverAccounts = data?.accounts ?? [];
  // Where a new chat really opens now. An older server does not say; then it is the top row.
  const startsHereId = data?.nextSessionAccountId ?? serverAccounts[0]?.id ?? null;
  const autoSwitch = data?.autoSwitch ?? true;
  const strategy: SwitchStrategy = data?.switchStrategy ?? 'score';
  const savedWeights: SwitchWeights = data?.switchWeights ?? DEFAULT_WEIGHTS;
  const { t, locale } = useI18n();
  const agentThreshold = data?.agentThreshold ?? 80;
  const agentWaitUntil = data?.agentWaitUntil ?? null;
  const [thresholdDraft, setThresholdDraft] = useState(String(agentThreshold));
  useEffect(() => { setThresholdDraft(String(agentThreshold)); }, [agentThreshold]);

  // A local order wins while it matches the server's SET of accounts; reconciling on the id
  // list rather than the objects means a background refetch cannot fight a row mid-drag, but
  // an account added or removed elsewhere still drops the stale arrangement.
  const accounts: ClaudeAccountWire[] = order
    ? order.map((id) => serverAccounts.find((a) => a.id === id)).filter((a): a is ClaudeAccountWire => !!a)
    : serverAccounts;
  // Every account kept for the owner's chats: no routine or background job can start anywhere.
  const noneOpen = accounts.length > 0 && accounts.every((a) => a.ownerOnly === true);

  useEffect(() => {
    if (!order) return;
    const same = order.length === serverAccounts.length && order.every((id) => serverAccounts.some((a) => a.id === id));
    if (!same) setOrder(null);
  }, [order, serverAccounts]);

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['agent-claude-accounts'] });
  }, [qc]);

  /** Every mutation reports its own failure in place. A silent no-op on a row that manages
   *  credentials is the wrong way to fail. */
  /**
   * Run one mutation with the page's busy/error plumbing. RETURNS whether it worked, because
   * a caller holding optimistic state has to be able to put it back: a control that shows a
   * value the server refused is a lie about what is on disk.
   */
  const run = useCallback(async (tag: string, fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(tag);
    setError('');
    try {
      await fn();
      refresh();
      return true;
    } catch (e) {
      setError((e as Error)?.message || 'That did not work.');
      // Re-read even on failure. The server is the truth about what was stored, and a caller
      // that guessed wrong needs the real answer to come back rather than nothing at all.
      refresh();
      return false;
    } finally {
      setBusy('');
    }
  }, [refresh]);

  const saveStrategy = useCallback((next: SwitchStrategy) => {
    if (next === strategy) return;
    void run('strategy', () => api.post('/agent/accounts/switch-policy', { strategy: next }));
  }, [api, run, strategy]);

  /** Only the coefficients that CHANGED — the route takes a partial patch. */
  const saveWeights = useCallback(
    (patch: Partial<SwitchWeights>) => run('weights', () => api.post('/agent/accounts/switch-policy', { weights: patch })),
    [api, run],
  );

  const addAccount = useCallback(async () => {
    const email = addEmail.trim();
    if (!email) return;
    // The browser handles the OAuth; this request just waits for the CLI's child to finish.
    await run('add', async () => {
      await api.post('/agent/accounts/login', { email });
      setAddEmail('');
      setAdding(false);
    });
  }, [addEmail, api, run]);

  /**
   * Ask for fresh numbers, ONE REQUEST PER ACCOUNT, all at once. Each row updates when its own
   * answer lands, so one slow account never holds the others on "Refreshing…" (observed
   * 2026-11-03: the whole list waited 85s on five accounts read one after another). An id
   * already being read is not asked again.
   */
  const [refreshTotal, setRefreshTotal] = useState(0);
  const inFlight = useRef<Set<string>>(new Set());
  const refreshUsage = useCallback(async (ids: string[]) => {
    const fresh = ids.filter((id) => !inFlight.current.has(id));
    if (fresh.length === 0) return;
    const wasIdle = inFlight.current.size === 0;
    for (const id of fresh) inFlight.current.add(id);
    setReading(new Set(inFlight.current));
    // "2 of 5" counts the whole run, also when an automatic re-read joins one already going.
    setRefreshTotal((t) => (wasIdle ? fresh.length : t + fresh.length));
    setError('');
    setRefreshNote('');
    let updated = 0;
    let failedCount = 0;
    await Promise.all(fresh.map(async (id) => {
      try {
        const res = await api.post<{ refreshed: string[]; failed: { id: string; why: string }[] }>(
          '/agent/accounts/refresh', { id },
        );
        const why = res.failed.find((f) => f.id === id)?.why;
        // Per ACCOUNT, not a count: "1 could not be read" leaves you asking which one and why.
        setProbeNotes((prev) => {
          const { [id]: _dropped, ...rest } = prev;
          return why ? { ...rest, [id]: why } : rest;
        });
        if (why) failedCount += 1; else updated += 1;
      } catch {
        failedCount += 1;
        setProbeNotes((prev) => ({ ...prev, [id]: 'unknown' }));
      } finally {
        inFlight.current.delete(id);
        setReading(new Set(inFlight.current));
        refresh();
      }
    }));
    setRefreshNote(
      updated > 0
        ? `Updated ${updated} account${updated === 1 ? '' : 's'}${failedCount > 0 ? `, ${failedCount} could not be read` : ''}.`
        : 'Nothing could be re-read.',
    );
  }, [api, refresh]);

  /**
   * The panel keeps ITSELF current while it is open. The list already re-reads the files every
   * 30s (a chat turn writes its account's usage there); on top of that, any account whose
   * reading is older than STALE_AFTER_MS is re-read on open and then every AUTO_REFRESH_MS
   * while the window is visible. Only the stale ones: a fresh reading costs nothing to keep, a
   * probe costs a spawn.
   */
  const accountsRef = useRef(serverAccounts);
  accountsRef.current = serverAccounts;
  const reReadStale = useCallback(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const cutoff = Date.now() - STALE_AFTER_MS;
    const stale = accountsRef.current
      .filter((a) => a.state === 'ok' && (a.fetchedAtMs ?? 0) < cutoff)
      .map((a) => a.id);
    if (stale.length > 0) void refreshUsage(stale);
  }, [refreshUsage]);
  const autoProbed = useRef(false);
  const hasAccounts = serverAccounts.length > 0;
  useEffect(() => {
    if (!hasAccounts) return;
    if (!autoProbed.current) {
      autoProbed.current = true;
      reReadStale();
    }
    const timer = setInterval(reReadStale, AUTO_REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') reReadStale(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [hasAccounts, reReadStale]);

  /**
   * What a probe outcome means for the person reading the row.
   *
   * `hasReading` is not decoration. A failed re-read leaves the PREVIOUS numbers on screen,
   * and the note used to be written as though the row were blank: observed 2026-09-13, a row
   * drawing 52% and 91% carried the sentence "Claude answered without any usage percentages
   * for it" directly underneath. Both halves were true of different moments, and together
   * they read as a contradiction. Every sentence below is now about the RE-READ, and says
   * where the numbers above it came from when there are any.
   */
  const probeExplanation = (why: string, hasReading: boolean): string => {
    const tail = hasReading ? ' The numbers above are the last reading that did come back.' : '';
    if (why === 'healthy-unmeasured') {
      // The claim stays at what was actually observed: signed in, asked, no percentage in the
      // answer. Not "Claude never publishes this for you" — one silent answer is not a rule.
      return `This account is signed in, but Claude answered without any usage percentages just now.${tail}`;
    }
    if (why === 'needs-relogin') return 'Signed out — sign in again to read its usage.';
    if (why === 'stale' || why === 'other-account') return 'That account folder is signed in as a different account, so the reading was discarded.';
    return `Its usage could not be re-read just now.${tail}`;
  };

  const commitOrder = useCallback(async (ids: string[]) => {
    setOrder(ids);
    await run('order', () => api.post('/agent/accounts/reorder', { ids }));
  }, [api, run]);

  const moveTo = (ids: string[], from: number, to: number) => {
    if (from < 0 || to < 0 || from === to || to >= ids.length) return null;
    const next = ids.slice();
    next.splice(to, 0, next.splice(from, 1)[0]!);
    return next;
  };

  const onDrop = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    const ids = accounts.map((a) => a.id);
    const next = moveTo(ids, ids.indexOf(dragId), ids.indexOf(targetId));
    if (next) void commitOrder(next);
  };

  /** Keyboard parity for the drag — a reorder that only works with a mouse is not a control. */
  const nudge = (id: string, delta: -1 | 1) => {
    const ids = accounts.map((a) => a.id);
    const from = ids.indexOf(id);
    const next = moveTo(ids, from, from + delta);
    if (next) void commitOrder(next);
  };

  if (isLoading) return <p className="settings-field-hint">Loading accounts…</p>;

  // ONE clock for the whole paint, so two rows can never disagree about how much of their
  // windows is left — the comparison between rows is what this panel is for. Read with
  // `dataUpdatedAt`, which moves on every refetch even when the numbers did not: without it an
  // unchanged answer repaints nothing, and "back in 1h 5m" stands still for an hour.
  /** Save the threshold when it is a whole percent that changed; anything else snaps back. */
  const saveThreshold = (): void => {
    const n = Number(thresholdDraft);
    if (!Number.isInteger(n) || n < 1 || n > 100) { setThresholdDraft(String(agentThreshold)); return; }
    if (n === agentThreshold) return;
    void run('threshold', () => api.post('/agent/accounts/agent-threshold', { percent: n }));
  };
  const now = Math.max(Date.now(), dataUpdatedAt);

  return (
    <div className="dc-accts">
      {accounts.length === 0 ? (
        <p className="settings-field-hint">
          No accounts are connected yet. Add the one this machine is already signed in to, then
          connect a second — both stay signed in at the same time, so switching needs no
          sign-out.
        </p>
      ) : (
        <>
          {noneOpen && (
            <div className="dc-acct-noneopen" role="alert" data-none-open>
              <span>{t('accounts.noneOpen')}</span>
              <button
                type="button"
                className="btn btn--sm btn--secondary"
                disabled={busy !== ''}
                onClick={() => void run(`only-${accounts[0].id}`, () => api.post('/agent/accounts/owner-only', { id: accounts[0].id, ownerOnly: false }))}
              >
                {t('accounts.noneOpen.fix')}
              </button>
            </div>
          )}
          <div className="dc-acct-toolbar">
            <span className="dc-acct-toolbar-note">
              Drag to set the order. A new chat opens on the highest account that has room. A chat
              moves to another account only when it hits a limit, and moves back up the list while it
              is still short.
            </span>
            <div className="dc-acct-toolbar-right">
              {refreshNote && <span className="dc-acct-refresh-note">{refreshNote}</span>}
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={refreshing || busy !== ''}
                onClick={() => void refreshUsage(serverAccounts.map((a) => a.id))}
                title="Re-read every account's usage from Claude"
              >
                {refreshing ? `Refreshing… ${refreshTotal - reading.size} of ${refreshTotal}` : '↻ Refresh usage'}
              </button>
            </div>
          </div>

          <ol className="dc-acct-list">
            {accounts.map((a, i) => {
              const session = a.limits.find((l) => l.key === 'session');
              const weekly = a.limits.find((l) => l.key === 'weekly');
              const stale = a.state === 'needs-relogin';
              // Signed in as SOMEONE ELSE: whatever its folder says is that account's usage.
              const elsewhere = a.state === 'other-account';
              const blank = stale || elsewhere;
              const rowReading = reading.has(a.id);
              const refused = Boolean(a.refusedUntil && a.refusedUntil > now);
              const org = a.organizationName && !UUID_RE.test(a.organizationName) ? a.organizationName : '';
              return (
                <li
                  key={a.id}
                  className={`dc-acct${blank ? ' is-stale' : ''}${a.id === startsHereId && !refused ? ' is-top' : ''}${dragId === a.id ? ' is-dragging' : ''}`}
                  draggable
                  onDragStart={() => setDragId(a.id)}
                  onDragEnd={() => setDragId(null)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); onDrop(a.id); setDragId(null); }}
                >
                  <span className="dc-acct-grip" aria-hidden="true">⠿</span>

                  <div className="dc-acct-main">
                    <div className="dc-acct-head">
                      <span className="dc-acct-rank" aria-hidden="true">{i + 1}</span>
                      <span className="dc-acct-who">{a.email || a.id}</span>
                      {/* The plan as the account's OWN profile names it now ("Ultra"); the type
                          recorded at sign-in ("max") outlived a rename and is only the fallback. */}
                      {(a.planName || a.tier) && <span className="dc-acct-plan">Claude {a.planName || planLabel(a.tier)}</span>}
                      {/* Never beside "limit hit": when no account has room the spawn still has to
                          name one, but a refused account is not where a chat can start. */}
                      {a.id === startsHereId && !refused && <span className="dc-acct-tag dc-acct-tag--top">new chats start here</span>}
                      {/* The API's own refusal, said in words: the bar beside it can trail it, and
                          "97%" does not say "no chat goes here for another hour". */}
                      {refused && a.refusedUntil && (
                        <span
                          className="dc-acct-tag dc-acct-tag--refused"
                          title={`Claude refused this account on its ${a.refusedWindow === 'weekly' ? 'weekly limit' : a.refusedWindow === 'session' ? '5-hour limit' : 'limit'}. No chat is sent here before ${resetLabel(a.refusedUntil).replace(/^resets /, '')}.`}
                        >
                          {/* WHICH limit: "limit hit" over an empty 5-hour bar read as a contradiction
                              when it was the week that was full. */}
                          {a.refusedWindow === 'weekly' ? 'weekly limit hit' : a.refusedWindow === 'session' ? '5-hour limit hit' : 'limit hit'} · back in {fmtLeft(a.refusedUntil - now)}
                        </span>
                      )}
                      {a.isPrimary && <span className="dc-acct-tag">this machine</span>}
                      {org && <span className="dc-acct-tag">{org}</span>}
                    </div>

                    {/* Says what it does, with the consequence in sight, on one line of the
                        account itself: "Only mine" alone left the owner with every account ticked
                        and no routine able to start (2026-11-03). */}
                    <div className="dc-acct-onlymine-row">
                      <label className="dc-acct-onlymine" title={t('accounts.onlyMine.hint')}>
                        <input
                          type="checkbox"
                          checked={a.ownerOnly === true}
                          disabled={busy !== ''}
                          data-only-mine={a.id}
                          aria-describedby={`only-hint-${a.id}`}
                          onChange={() => void run(`only-${a.id}`, () => api.post('/agent/accounts/owner-only', { id: a.id, ownerOnly: !a.ownerOnly }))}
                        />
                        <span>{t('accounts.onlyMine')}</span>
                      </label>
                      <span className="dc-acct-onlymine-hint" id={`only-hint-${a.id}`}>{t('accounts.onlyMine.hint')}</span>
                    </div>

                    {stale && <p className="dc-acct-warn">Signed out — sign in again to use this account.</p>}
                    {elsewhere && (
                      <p className="dc-acct-warn">
                        {a.isPrimary ? 'This machine' : 'This account folder'} is signed in as {a.signedInAs || 'a different account'} now, so its usage is not this account's and is not shown.
                      </p>
                    )}

                    {/* BOTH windows, always. See the header note. */}
                    <div className={`dc-acct-bars${rowReading ? ' is-refreshing' : ''}`}>
                      {/* An account whose usage data has NO 5-hour window gets no 5-hour row: a
                          hatched "not measured" track there would claim a limit that does not
                          exist. Decided by the data (`noSessionWindow`), never by the plan. */}
                      {!(a.noSessionWindow && !blank) && <Bar
                        label="5-hour session"
                        percent={blank || !session ? null : session.percent}
                        resetsAt={session?.resetsAt ?? 0}
                        locked={session?.lockedReason}
                        now={now}
                      />}
                      <Bar
                        label="Weekly"
                        percent={blank || !weekly ? null : weekly.percent}
                        resetsAt={weekly?.resetsAt ?? 0}
                        locked={weekly?.lockedReason}
                        now={now}
                      />
                    </div>

                    {/* WHEN these numbers were read. Without it a two-hour-old 0% and a true
                        0% are the same pixel, which is what sent the owner looking for a bug
                        in a panel that was merely showing an old truth. */}
                    {!blank && (() => {
                      const age = ageLabel(a.fetchedAtMs);
                      const why = probeNotes[a.id];
                      return (
                        <>
                          <p className={`dc-acct-age${age.stale ? ' is-stale' : ''}`}>
                            {rowReading ? `Reading usage… (${age.text})` : age.text}
                          </p>
                          {!rowReading && why && (
                            <p className="dc-acct-probe-note">
                              {probeExplanation(why, Boolean(a.fetchedAtMs) && Boolean(session || weekly))}
                            </p>
                          )}
                        </>
                      );
                    })()}
                    {!blank && <AccountModelsLine tool="claude" accountId={a.id} />}
                  </div>

                  <div className="dc-acct-side">
                    <div className="dc-acct-move">
                      <button
                        type="button"
                        className="dc-acct-move-btn"
                        disabled={i === 0 || busy !== ''}
                        aria-label={`Move ${a.email || a.id} up`}
                        onClick={() => nudge(a.id, -1)}
                      >↑</button>
                      <button
                        type="button"
                        className="dc-acct-move-btn"
                        disabled={i === accounts.length - 1 || busy !== ''}
                        aria-label={`Move ${a.email || a.id} down`}
                        onClick={() => nudge(a.id, 1)}
                      >↓</button>
                    </div>
                    {/* A connected account whose credential expired has to be able to come
                        back without being removed and re-added. The machine's own account
                        has no sandbox to sign into (the server refuses it as
                        `primary_account`), so its button opens the System doctor's terminal
                        flow instead — the CLI's login-method picker on screen. */}
                    {a.isPrimary && canSignInPrimary && (stale || probeNotes[a.id] === 'needs-relogin') && (
                      <button
                        type="button"
                        className="btn btn--sm btn--primary"
                        disabled={busy !== ''}
                        title="Opens a terminal tab that runs Claude's sign-in"
                        onClick={() => requestClaudeSignIn(bus)}
                      >
                        Sign in again
                      </button>
                    )}
                    {/* Only on a row that needs it. Drawn on every row, a healthy account read as
                        one asking to be signed in (owner, 2026-10-16). A token that lapsed without
                        the folder knowing shows up as `needs-relogin` on the next refresh. */}
                    {!a.isPrimary && (stale || probeNotes[a.id] === 'needs-relogin') && (
                      <button
                        type="button"
                        className="btn btn--sm btn--primary"
                        disabled={busy !== ''}
                        onClick={() => void run(`relogin-${a.id}`, async () => {
                          await api.post('/agent/accounts/relogin', { id: a.id });
                          setProbeNotes(({ [a.id]: _dropped, ...rest }) => rest);
                        })}
                      >
                        {busy === `relogin-${a.id}` ? 'Waiting for the browser…' : 'Sign in again'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn--danger-ghost btn--sm"
                      disabled={busy !== '' || accounts.length === 1}
                      title={accounts.length === 1 ? 'The last account cannot be removed.' : ''}
                      onClick={() => void run(`rm-${a.id}`, () => api.post('/agent/accounts/remove', { id: a.id }))}
                    >
                      {busy === `rm-${a.id}` ? 'Removing…' : 'Remove'}
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}

      <div className="dc-acct-foot">
        {adding ? (
          <div className="dc-acct-add">
            <input
              type="email"
              className="settings-text-input"
              placeholder="name@example.com"
              value={addEmail}
              disabled={busy !== ''}
              onChange={(e) => setAddEmail(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void addAccount(); }}
              autoFocus
            />
            <button type="button" className="btn btn--secondary" disabled={busy !== '' || !addEmail.trim()} onClick={() => void addAccount()}>
              {busy === 'add' ? 'Waiting for the browser…' : 'Sign in'}
            </button>
            <button type="button" className="btn btn--secondary" disabled={busy !== ''} onClick={() => { setAdding(false); setAddEmail(''); }}>
              Cancel
            </button>
            <p className="settings-field-hint">
              Claude Code opens its own sign-in in your browser. dreamcontext never sees the token.
            </p>
          </div>
        ) : (
          <div className="dc-acct-add-row">
            <button type="button" className="btn btn--secondary" disabled={busy !== ''} onClick={() => setAdding(true)}>
              Add an account
            </button>
            {accounts.length === 0 && (
              <button
                type="button"
                className="btn btn--secondary"
                disabled={busy !== ''}
                onClick={() => void run('adopt', () => api.post('/agent/accounts/adopt', {}))}
              >
                {busy === 'adopt' ? 'Adding…' : 'Add the one already signed in'}
              </button>
            )}
          </div>
        )}

        {/* The one SETTING that belongs to the accounts themselves. It sits with them
            rather than in the panels below, because it is a policy ABOUT this list —
            but it is written in the page's row grammar so it reads as a setting, not
            as another piece of account state. */}
        {policy && (
        <div className="setting-rows dc-acct-policy">
          <SettingRow
            title="Auto-switch accounts near a limit"
            hint="When the account in use is about to hit its window, the message moves to a freer one."
            more="The account it moves to is always named, so the billed account never changes silently. With this off, a message about to hit a limit is NOT moved: you are told the window is nearly gone and nothing else changes."
            control={
              <Toggle
                label="Auto-switch accounts near a limit"
                checked={autoSwitch}
                disabled={busy !== ''}
                onChange={() => void run('auto', () => api.post('/agent/accounts/auto-switch', { enabled: !autoSwitch }))}
              />
            }
          />

          {/* ACCOUNT PROTECTION for unattended agent work (routines, task jobs): the threshold both
              windows must be under, and when that work is waiting for an account. */}
          <SettingRow
            title={t('accounts.threshold.title')}
            hint={t('accounts.threshold.hint')}
            control={
              <span className="dc-acct-threshold">
                <input
                  type="number"
                  className="settings-text-input dc-acct-threshold-input"
                  min={1}
                  max={100}
                  step={1}
                  aria-label={t('accounts.threshold.title')}
                  value={thresholdDraft}
                  disabled={busy !== ''}
                  onChange={(e) => setThresholdDraft(e.target.value)}
                  onBlur={saveThreshold}
                  onKeyDown={(e) => { if (e.key === 'Enter') saveThreshold(); }}
                />
                <span aria-hidden="true">%</span>
              </span>
            }
          />
          {/* With every account closed the warning above says why; a wake time would be a promise. */}
          {!noneOpen && agentWaitUntil && agentWaitUntil > now && (
            <p className="dc-acct-waiting" data-agent-wait>
              {t('accounts.waiting').replace('{time}', waitWords(agentWaitUntil, locale))}
            </p>
          )}

          {/* The MODE. Only drawn when auto-switch is on and there is something to switch
              between — a rule for picking among accounts is not a setting on a machine with
              one account, and it is not a setting at all when nothing switches. */}
          {autoSwitch && accounts.length > 1 && (
            <AccountSwitchPolicy
              strategy={strategy}
              savedWeights={savedWeights}
              busy={busy}
              onSaveStrategy={saveStrategy}
              onSaveWeights={saveWeights}
            />
          )}
        </div>
        )}

        {error && <p className="dc-acct-warn">{error}</p>}
      </div>
    </div>
  );
}

/** When the wait ends: the time today, else the day and the time (a weekly reset can be days away). */
function waitWords(at: number, locale: string): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}
