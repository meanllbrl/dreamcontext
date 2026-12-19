import { useEmbed } from '../../embed/embedMode';
import { Orb } from '../../core/Orb';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { useQueryClient } from '@tanstack/react-query';
import { BotMark } from '../AgentSetup';
import { useClaudeAccounts, useRuntimeTools, type ClaudeAccountWire } from '../../../hooks/useAgentCapabilities';
import { fallbackLine, type FallbackWire } from '../../../lib/runtimeTools';
import { useToolRule } from '../../../lib/toolRules';
import { useApi } from '../../../context/VaultContext';
import { setMirrorWake, useMirrorWake } from '../superWake';
import { fmtTokens } from '../../../lib/agentComposer';
import type { HandoffProgress } from '../../../lib/chatProtocol';
import {
  Notice, NoticeRow, NoticeButton, NoticeChip, TokenDrop, ContextShrink, Steps, AccountAvatar,
  UsageMeter, Glyph, accountShortName, type StepState,
} from './Notice';

/** The banner states one sentence: what broke, then the reassurance. Keeps the CLI's own
 *  wording, adds the period it usually lacks. */
function reasonSentence(message: string): string {
  const m = message.trim();
  if (!m) return 'The connection dropped mid-response.';
  return /[.!?]$/.test(m) ? m : `${m}.`;
}

/**
 * Empty state (1), working indicator, stream-error (12), reconnecting chip (12),
 * session-ended (12). No "idle" status word anywhere (redesign rule 6).
 */

/** What a host puts in a new chat's empty state instead of today's (the main Super stage, C13). */
export interface EmptyHero {
  title: string;
  /** Replaces the sub-line; absent keeps today's. */
  sub?: ReactNode;
  /** Short messages, each sent as typed when clicked; drawn only while the chat is empty. */
  chips?: readonly string[];
  /** Replaces the ">_" mark. */
  mark?: ReactNode;
  /** Quiet secondary ways in, under the chips (the Chat page's landing: terminal, past chats). */
  more?: ReactNode;
}

export function EmptyState({ hero, onChip }: { hero?: EmptyHero; onChip?: (text: string) => void } = {}) {
  const { t } = useI18n();
  const chips = hero?.chips && onChip ? hero.chips : [];
  return (
    <div className={`chat-banner-empty${hero ? ' chat-banner-empty--hero' : ''}`}>
      {hero?.mark ?? <BotMark />}
      <h3 className="chat-banner-empty-title" title={hero ? hero.title : undefined}>{hero?.title ?? t('chat.empty.title')}</h3>
      <div className="chat-banner-empty-sub">{hero?.sub ?? t('chat.empty.sub')}</div>
      {chips.length > 0 && (
        <div className="chat-banner-chips" data-testid="chat-empty-chips">
          {chips.map((c) => (
            <button key={c} type="button" className="chat-banner-chip" title={c} onClick={() => onChip?.(c)}>{c}</button>
          ))}
        </div>
      )}
      {hero?.more && <div className="chat-banner-more">{hero.more}</div>}
    </div>
  );
}

/**
 * The turn is running but has nothing on screen yet — the gap between sending a message and
 * the CLI's first frame (process spawn + SessionStart brain preload: seconds on the first
 * turn), and every later gap between a tool result and the next block. Without it the pane
 * looks idle while it is working, which is how a live session reads as a hung one.
 *
 * The elapsed clock is the point: it is the difference between "waiting" and "stuck". Ticks
 * only while mounted, and mounts only during those gaps.
 */
export function WorkingIndicator({ label, startedAt }: { label: string; startedAt?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // No `startedAt` (a turn that was already running when this view attached) → the clock
  // starts from mount rather than showing a number that would be a guess.
  const [base] = useState(() => startedAt ?? Date.now());
  const seconds = Math.max(0, Math.floor((now - (startedAt ?? base)) / 1000));

  return (
    <div className="chat-working" role="status" aria-live="polite">
      <Orb className="chat-working-orb" />
      <span className="chat-working-label">{label}</span>
      {seconds > 0 && <span className="chat-working-elapsed">{seconds}s</span>}
    </div>
  );
}

/** `m:ss` since `since`, ticking while mounted. */
function useElapsed(since: number, live: boolean): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** `in 2h 14m` / `in 9m` — how long until a reset, read once at render. */
function untilText(at: number): string {
  const m = Math.max(0, Math.round((at - Date.now()) / 60_000));
  if (m < 1) return 'now';
  return m < 60 ? `in ${m}m` : `in ${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** `onRetry` absent: a turn has already gone out after this error, so retrying would resend a
 *  message the conversation has moved past. The card stays as the record; the button goes. */
export function StreamErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const reason = reasonSentence(message);
  return (
    <Notice
      tone="bad"
      slim
      role="alert"
      icon={<Glyph.unplug />}
      title="Stream interrupted"
      detail={`${reason} Your message is safe.`}
      meta={<NoticeChip tone="good"><Glyph.check />message safe</NoticeChip>}
      actions={onRetry ? <NoticeButton primary onClick={onRetry}>Retry</NoticeButton> : undefined}
    >
      <NoticeRow><span className="chat-notice-meta chat-notice-reason">{reason}</span></NoticeRow>
    </Notice>
  );
}

/**
 * What the fresh-session branch guard did to the working tree, or declined to do
 * (src/lib/session-start-branch.ts).
 *
 * A notice rather than a transcript item because it is a property of how the session STARTED,
 * not a turn in it. It heads that session in the transcript (ChatPane anchors it at the item
 * count it arrived at, 0 on a fresh session), so it is the first thing read there and the turns
 * flow in below it instead of it riding the tail. `warn` is the refusal ("staying on feat/x, the tree is
 * dirty"), which is the arm that leaves the session somewhere the user was told new sessions
 * would not start; `info` is a move that was made. Dismissable, because it reports a one-time
 * event: once read, it is history.
 */
export function BranchStartBanner({ tone, message, onDismiss }: {
  tone: 'info' | 'warn';
  message: string;
  onDismiss: () => void;
}) {
  return (
    <Notice
      tone={tone}
      slim
      icon={<Glyph.branch />}
      title={message.replace(/\.$/, '')}
      onDismiss={onDismiss}
    />
  );
}

/**
 * The context handoff, drawn WHILE it happens (server: src/lib/handoff-progress.ts). It is the
 * biggest thing the chat does on its own — the agent's state goes into the task, a digest is
 * written, the conversation is cleared and a fresh session picks the task up — and it used to
 * appear only afterwards, as one grey line (owner, 2026-10-07). Running: a ringed card whose
 * steps tick over, the old context hatched behind a sweep. Done: a receipt with the drop as
 * the big number. Failed: one line, the reason on hover.
 */
export function HandoffCard({ run, onDismiss, onOpenTask }: {
  run: HandoffProgress;
  onDismiss: () => void;
  onOpenTask?: (slug: string) => void;
}) {
  const running = run.stage === 'clearing' || run.stage === 'resuming';
  const elapsed = useElapsed(run.id, running);
  const from = run.contextTokens;

  if (run.stage === 'failed') {
    return (
      <Notice
        tone="bad"
        slim
        icon={<Glyph.leaf />}
        title="Handoff didn't happen — still on this session"
        detail={run.message}
        onDismiss={onDismiss}
        testId="handoff-card"
      />
    );
  }

  // The Super Agent's handoff goes into its own file, never a task: no task chip, file wording.
  const superRun = run.kind === 'super';
  const taskChip = run.task && !superRun ? (
    <button type="button" className="chat-notice-chip is-task" onClick={() => onOpenTask?.(run.task)} title="Open the task">
      <Glyph.task /><span className="chat-notice-chip-name">{run.title || run.task}</span>
    </button>
  ) : null;

  if (running) {
    const clearing: StepState = run.stage === 'clearing' ? 'run' : 'done';
    const resuming: StepState = run.stage === 'resuming' ? 'run' : 'todo';
    return (
      <Notice
        hero
        icon={<Glyph.leaf />}
        title={<span className="chat-notice-live">Moving to a fresh session…</span>}
        meta={<span className="chat-notice-meta">{elapsed}</span>}
        testId="handoff-card"
      >
        <Steps steps={[
          { label: superRun ? 'Handoff written to the file' : 'State saved to task', state: 'done' },
          { label: 'Digest written', state: 'done' },
          { label: from ? `Clearing ${fmtTokens(from)}` : 'Clearing context', state: clearing },
          { label: superRun ? 'Opening a fresh session' : 'Resuming task', state: resuming },
        ]} />
        {from !== undefined && (
          <ContextShrink from={from} left="context" right={<><b>{fmtTokens(from)}</b> → …</>} />
        )}
        {taskChip && <NoticeRow>{taskChip}</NoticeRow>}
      </Notice>
    );
  }

  const drop = from !== undefined && run.postTokens !== undefined
    ? Math.round((1 - run.postTokens / from) * 100)
    : null;
  return (
    <Notice
      tone="good"
      icon={<Glyph.leaf />}
      title="Fresh session"
      meta={from !== undefined ? <TokenDrop from={from} to={run.postTokens} /> : undefined}
      onDismiss={onDismiss}
      testId="handoff-card"
    >
      {from !== undefined && run.postTokens !== undefined && (
        <ContextShrink
          from={from}
          to={run.postTokens}
          left={drop !== null && drop > 0 ? `−${drop}% context` : 'context'}
          right="ECO"
        />
      )}
      <NoticeRow>
        {taskChip}
        <NoticeChip tone="good"><Glyph.check />picked up</NoticeChip>
      </NoticeRow>
    </Notice>
  );
}

// ─── Accounts ────────────────────────────────────────────────────────────────────────

/** Re-signs a CONNECTED account in the browser, into its own sandbox. The machine's own
 *  account has no such route (the server answers `primary_account`), so it is never offered. */
function useRelogin() {
  const api = useApi();
  const qc = useQueryClient();
  const [busy, setBusy] = useState('');
  const relogin = (id: string) => {
    setBusy(id);
    api.post('/agent/accounts/relogin', { id })
      .catch(() => { /* the browser flow reports its own failure; the row stays signed out */ })
      .finally(() => {
        setBusy('');
        void qc.invalidateQueries({ queryKey: ['agent-claude-accounts'] });
      });
  };
  return { busy, relogin };
}

function labelFor(id: string, accounts: ClaudeAccountWire[], email?: string): { email: string; short: string; account?: ClaudeAccountWire } {
  const account = accounts.find((a) => a.id === id);
  const e = email || account?.email || id;
  return { email: e, short: e.includes('@') ? accountShortName(e) : e, account };
}

/** One rejected account, from the server's reason sentence to a state a chip can draw. */
function rejectedState(why: string): { tone?: 'bad' | 'warn'; icon?: ReactNode; label: string; signIn?: boolean; session?: number; weekly?: number } {
  const s = /session usage is at (\d+)%/.exec(why);
  if (s) return { label: '', session: Number(s[1]) };
  const w = /weekly usage is at (\d+)%/.exec(why);
  if (w) return { label: '', weekly: Number(w[1]) };
  if (/sign in again/.test(why)) return { tone: 'warn', icon: <Glyph.key />, label: 'signed out', signIn: true };
  if (/refused|locked/.test(why)) return { tone: 'bad', icon: <Glyph.lock />, label: /weekly/.test(why) ? 'weekly limit' : 'limit' };
  return { label: 'usage unknown' };
}

/** When a full account serves again: the time today, the weekday and time beyond a day. */
function backAt(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return ms - Date.now() > 20 * 3_600_000 ? `${d.toLocaleDateString([], { weekday: 'short' })} ${time}` : time;
}

function OtherAccounts({ rejected, exclude, accounts }: {
  rejected: Array<{ id: string; why: string; until?: number }>;
  exclude: string[];
  accounts: ClaudeAccountWire[];
}) {
  const { busy, relogin } = useRelogin();
  const embedded = !!useEmbed();
  const rows = rejected.filter((r) => !exclude.includes(r.id));
  if (rows.length === 0) return null;
  return (
    <NoticeRow>
      {rows.map((r) => {
        const who = labelFor(r.id, accounts);
        const st = rejectedState(r.why);
        const canSignIn = !embedded && st.signIn && who.account && !who.account.isPrimary;
        const chip = (
          <NoticeChip tone={st.tone} title={`${who.email}: ${r.why}`}>
            <AccountAvatar email={who.email} off={st.tone !== undefined} />
            <span className="chat-notice-chip-name">{who.short}</span>
            {st.icon}
            {st.session !== undefined && <UsageMeter label="5h" percent={st.session} />}
            {st.weekly !== undefined && <UsageMeter label="wk" percent={st.weekly} />}
            {st.label && !st.icon && <span>· {st.label}</span>}
            {r.until !== undefined && r.until > Date.now() && <span>· back {backAt(r.until)}</span>}
          </NoticeChip>
        );
        return canSignIn ? (
          <button
            key={r.id}
            type="button"
            className="chat-notice-chipbtn"
            disabled={busy !== ''}
            onClick={() => relogin(r.id)}
            title={`Sign ${who.email} in again`}
          >
            {chip}
            <span className="chat-notice-chipbtn-cta">{busy === r.id ? 'Waiting…' : 'Sign in'}</span>
          </button>
        ) : <Fragment key={r.id}>{chip}</Fragment>;
      })}
    </NoticeRow>
  );
}

type AccountMove = {
  switched: boolean;
  reason: 'limit_near' | 'limit_hit' | 'limit_known' | 'needs_relogin' | 'all_exhausted'
    | 'stayed_put' | 'switch_stalled' | 'auto_switch_disabled' | 'come_home' | 'resumed_at_reset' | 'all_near';
  accountId: string;
  fromAccountId?: string;
  email?: string;
  sessionPercent?: number;
  weeklyPercent?: number;
  earliestResetAt?: number;
  unmeasured?: boolean;
  rejected?: Array<{ id: string; why: string; until?: number }>;
};

/** The full sentence for a move — kept as the card's hover `detail`, so the honest long form
 *  is one hover away while the card itself stays a picture. */
function moveSentence(move: AccountMove, who: string, when: string): string {
  const windows = [
    move.sessionPercent === undefined ? '' : `5-hour ${Math.round(move.sessionPercent)}%`,
    move.weeklyPercent === undefined ? '' : `weekly ${Math.round(move.weeklyPercent)}%`,
  ].filter(Boolean).join(' · ');
  const landed = move.unmeasured
    ? ' · its usage could not be read, so this is a best available choice'
    : windows === '' ? '' : ` · ${windows}`;
  if (move.switched) {
    if (move.reason === 'needs_relogin') return `Moved to ${who} — the previous account needs to sign in again.`;
    if (move.reason === 'limit_hit') return `That message hit the limit on the previous account. Resending it on ${who}${landed}.`;
    if (move.reason === 'come_home') return `Back on ${who}, higher in your list${landed}. This chat is still short, so moving it costs little.`;
    if (move.reason === 'limit_known') return `The previous account is still at its limit${when ? ` until ${when}` : ''}, so this went to ${who}${landed}.`;
    return `Moved to ${who}${landed}.`;
  }
  if (move.reason === 'all_exhausted') {
    return when
      ? `Every account is at its limit. The first one frees up at ${when} — this message went out on the current account, so you will see its own limit error if it lands.`
      : 'Every account is at its limit. This message went out on the current account.';
  }
  if (move.reason === 'all_near') {
    return `No account is under 90%, so work stays on ${who}${landed}. It still has room; new work moves as soon as another account opens up.`;
  }
  if (move.reason === 'stayed_put') return `This account hit its limit and no other account is in better shape${when ? `, so work resumes at ${when}` : ''}.`;
  if (move.reason === 'resumed_at_reset') return 'The usage limit reset, so this chat went on by itself (Settings → Models → Limit rules → Continue at reset).';
  if (move.reason === 'switch_stalled') return 'This chat could not be moved to another account, so your messages went out on this one. Open a new chat to start on another account.';
  if (move.reason === 'auto_switch_disabled' && when) return `This account is at its limit until ${when}. Auto-switch is off, so nothing was changed.`;
  return 'This account is close to its limit. Auto-switch is off, so nothing was changed.';
}

/**
 * The account move, SHOWN. The billed account never changes silently — that is a constraint of
 * this feature, not a nicety — so every automatic switch is drawn and NAMES the account it
 * moved to. Drawn, not written (owner, 2026-10-07): the move is a from → to track with the
 * destination's two usage windows as meters, every other account a chip with its state, and
 * the full sentence on hover. Each reason still reads differently, because each means
 * something different:
 *   • limit_hit    — the API had ALREADY refused the turn; the headline says it is being RESENT.
 *   • limit_known  — an EARLIER turn was refused, so this one moved before trying. It must not
 *                    borrow limit_hit's headline: this message did not fail.
 *   • limit_near / other switched — moved ahead of the limit.
 *   • come_home    — nothing forced it: a higher account serves again and the chat is small.
 *   • needs_relogin — the old account is signed out; offers to sign it back in.
 *   • unmeasured   — a last-resort pick: the destination says "usage unknown", never meters.
 *   • all_exhausted / stayed_put — nowhere to go: WHEN work resumes is the big number.
 *   • all_near     — nothing under the switch line, but this account still serves: says so.
 *   • switch_stalled — a move was announced and never performed.
 *   • auto_switch_disabled — reporting without acting, plus the switch that would act.
 */
export function AccountSwitchBanner({ move, onDismiss, tool = '' }: {
  move: AccountMove;
  onDismiss: () => void;
  /** The pane's tool wire id ('' = the default tool). Its "Turn on auto-switch" is the rule the
   *  server applies to that tool (lib/toolRules.ts). */
  tool?: string;
}) {
  const accountsQ = useClaudeAccounts(true);
  const accounts = accountsQ.data?.accounts ?? [];
  const { busy, relogin } = useRelogin();
  const to = labelFor(move.accountId, accounts, move.email);
  const when = move.earliestResetAt
    ? new Date(move.earliestResetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';
  const detail = moveSentence(move, to.email, when);
  const rejected = move.rejected ?? [];

  if (move.switched) {
    const fromId = move.fromAccountId;
    const from = fromId ? labelFor(fromId, accounts) : null;
    const title = move.reason === 'limit_hit' ? 'Limit hit — resending on another account'
      : move.reason === 'limit_known' ? 'Still at limit — sent on another account'
      : move.reason === 'needs_relogin' ? 'Signed out — moved to another account'
      : move.reason === 'limit_near' ? 'Moved before the limit'
      : move.reason === 'come_home' ? 'Moved back up your account order'
      : 'Moved to another account';
    const fromState = move.reason === 'needs_relogin' ? 'signed out'
      : move.reason === 'limit_near' ? 'near its limit'
      : move.reason === 'come_home' ? 'lower in your order'
      : when ? `at limit · back ${when}` : 'at its limit';
    const canReloginFrom = move.reason === 'needs_relogin' && from?.account && !from.account.isPrimary;
    return (
      <Notice
        icon={<Glyph.swap />}
        title={title}
        detail={detail}
        actions={canReloginFrom ? (
          <NoticeButton disabled={busy !== ''} onClick={() => relogin(fromId!)}>
            {busy === fromId ? 'Waiting for the browser…' : 'Sign in back'}
          </NoticeButton>
        ) : undefined}
        onDismiss={onDismiss}
        testId="account-switch"
      >
        <div className="chat-notice-move">
          {from && (
            <>
              <div className="chat-notice-node is-off">
                <AccountAvatar email={from.email} size="lg" off />
                <div><div className="chat-notice-who">{from.short}</div><div className="chat-notice-st">{fromState}</div></div>
              </div>
              <span className="chat-notice-wire" aria-hidden />
            </>
          )}
          <div className="chat-notice-node">
            <AccountAvatar email={to.email} size="lg" />
            <div>
              <div className="chat-notice-who">{to.short}</div>
              {move.unmeasured ? (
                <div className="chat-notice-st">usage unknown</div>
              ) : (move.sessionPercent !== undefined || move.weeklyPercent !== undefined) && (
                <div className="chat-notice-meters">
                  {move.sessionPercent !== undefined && <UsageMeter label="5h" percent={move.sessionPercent} />}
                  {move.weeklyPercent !== undefined && <UsageMeter label="wk" percent={move.weeklyPercent} />}
                </div>
              )}
            </div>
          </div>
        </div>
        <OtherAccounts rejected={rejected} exclude={[move.accountId, ...(fromId ? [fromId] : [])]} accounts={accounts} />
      </Notice>
    );
  }

  // Nearly full is not full (owner, 2026-11-29): no account is under the switch line, but this
  // one still serves. The card says where the work runs and how full it is; the other accounts
  // keep their own state, a full one with the time it comes back.
  if (move.reason === 'all_near') {
    return (
      <Notice
        tone="warn"
        icon={<Glyph.clock />}
        title="Staying on a nearly full account"
        detail={detail}
        onDismiss={onDismiss}
        testId="account-switch"
      >
        <div className="chat-notice-move">
          <div className="chat-notice-node">
            <AccountAvatar email={to.email} size="lg" />
            <div>
              <div className="chat-notice-who">{to.short}</div>
              <div className="chat-notice-st">still working here</div>
              {(move.sessionPercent !== undefined || move.weeklyPercent !== undefined) && (
                <div className="chat-notice-meters">
                  {move.sessionPercent !== undefined && <UsageMeter label="5h" percent={move.sessionPercent} showValue />}
                  {move.weeklyPercent !== undefined && <UsageMeter label="wk" percent={move.weeklyPercent} showValue />}
                </div>
              )}
            </div>
          </div>
        </div>
        <OtherAccounts rejected={rejected} exclude={[move.accountId]} accounts={accounts} />
      </Notice>
    );
  }

  if (move.reason === 'all_exhausted' || move.reason === 'stayed_put') {
    return (
      <Notice
        tone="warn"
        icon={<Glyph.clock />}
        title={move.reason === 'all_exhausted' ? 'All accounts at limit' : 'No better account to move to'}
        detail={detail}
        meta={move.earliestResetAt ? (
          <span className="chat-notice-big">{when}<span className="chat-notice-meta">{untilText(move.earliestResetAt)}</span></span>
        ) : undefined}
        onDismiss={onDismiss}
        testId="account-switch"
      >
        <OtherAccounts rejected={rejected} exclude={[]} accounts={accounts} />
      </Notice>
    );
  }

  if (move.reason === 'resumed_at_reset') {
    return (
      <Notice
        tone="good"
        slim
        icon={<Glyph.check />}
        title="Went on at the reset"
        detail={detail}
        onDismiss={onDismiss}
        testId="account-switch"
      />
    );
  }

  if (move.reason === 'switch_stalled') {
    return (
      <Notice
        tone="warn"
        slim
        icon={<Glyph.swap />}
        title="Couldn't move this chat — sent on this account"
        detail={detail}
        onDismiss={onDismiss}
        testId="account-switch"
      />
    );
  }

  return <AutoSwitchOffNotice move={move} detail={detail} when={when} onDismiss={onDismiss} tool={tool} />;
}

/**
 * auto_switch_disabled: the limit is close (or hit) and the setting is OFF. Reporting without
 * acting is what "off" means, so the card carries the switch that would act: the rule the server
 * applies to this pane's tool (lib/toolRules.ts): its own entry when it has one (Codex), else the
 * default tool's (Gemini today). A Codex chat never flips Claude's rule, and a refused write says so.
 */
function AutoSwitchOffNotice({ move, detail, when, onDismiss, tool }: {
  move: AccountMove;
  detail: string;
  when: string;
  onDismiss: () => void;
  tool: string;
}) {
  const { t } = useI18n();
  const rule = useToolRule(tool);
  const autoOn = rule.on === true && rule.count > 0;
  // A pane that follows the default tool's switch says that turning it on reaches those chats too.
  const onLabel = rule.shared ? t('chat.autoSwitch.onShared').replace('{tool}', rule.shared) : 'auto-switch on';
  const enable = () => { void rule.set(true); };
  return (
    <Notice
      tone="warn"
      slim
      icon={<Glyph.clock />}
      title={when ? `At the limit until ${when}` : 'Near the limit'}
      detail={detail}
      meta={move.sessionPercent !== undefined ? <UsageMeter label="5h" percent={move.sessionPercent} showValue /> : undefined}
      actions={rule.owner.kind !== 'unknown' && rule.count > 1 ? (
        autoOn
          ? <NoticeChip tone="good"><Glyph.check />{onLabel}</NoticeChip>
          : <NoticeButton primary disabled={rule.busy} onClick={enable}>{rule.error ? 'Try again' : 'Turn on auto-switch'}</NoticeButton>
      ) : undefined}
      onDismiss={onDismiss}
      testId="account-switch"
    >
      {rule.error && <NoticeRow className="chat-notice-error"><span role="alert" data-testid="account-switch-error">{rule.error}</span></NoticeRow>}
    </Notice>
  );
}

/** The account this pane started on is signed in as someone else: the picker names the row,
 *  the CLI runs on the credential underneath. Drawn as the two identities side by side, with
 *  the sign-in that fixes it when the picked account is a connected one. */
export function AccountMismatchBanner({ accountId, email, signedInAs, onDismiss }: {
  accountId?: string;
  email: string;
  signedInAs: string;
  onDismiss: () => void;
}) {
  const accounts = useClaudeAccounts(true).data?.accounts ?? [];
  const { busy, relogin } = useRelogin();
  const picked = labelFor(accountId ?? '', accounts, email || undefined);
  const runs = labelFor('', accounts, signedInAs);
  const canFix = accountId && picked.account && !picked.account.isPrimary;
  return (
    <Notice
      tone="warn"
      icon={<Glyph.user />}
      title="Running as a different account"
      detail={`This session runs as ${signedInAs}, not ${email || 'the account you picked'} — that account folder is signed in as someone else. Sign in again from Settings → Agents.`}
      actions={canFix ? (
        <NoticeButton primary disabled={busy !== ''} onClick={() => relogin(accountId!)}>
          {busy ? 'Waiting for the browser…' : 'Fix sign-in'}
        </NoticeButton>
      ) : undefined}
      onDismiss={onDismiss}
      testId="account-mismatch"
    >
      <div className="chat-notice-move">
        <div className="chat-notice-node is-off">
          <AccountAvatar email={picked.email} off />
          <div className="chat-notice-who">{email ? picked.short : 'picked account'}</div>
        </div>
        <span className="chat-notice-meta">runs as</span>
        <div className="chat-notice-node">
          <AccountAvatar email={runs.email} />
          <div className="chat-notice-who">{runs.short}</div>
        </div>
      </div>
    </Notice>
  );
}

export { RECONNECT_CHIP_DELAY_MS, reconnectChipDue } from './reconnectChip';

/** Floats over the transcript (`.chat-transcript` is its positioning context) and takes no
 *  layout: as a flex child above the transcript it shrank the viewport by its own height on
 *  every drop, and the chat jumped with each reconnect (2026-10-23). */
/**
 * The phone's Super mirror while it is not connected (owner 2026-12-05): the Super is starting or
 * coming back, said at once and in its own words, never "Reconnecting…" nor the empty Chat page.
 * A start the Mac refused says why, with a tap that asks again. Gone once the mirror is open.
 */
export function MirrorStartLine({ connecting, claudeId, fallback }: { connecting: boolean; claudeId: string; fallback: ReactNode }) {
  const { t } = useI18n();
  const wake = useMirrorWake(claudeId);
  useEffect(() => { if (!connecting && wake) setMirrorWake(claudeId, null); }, [connecting, wake, claudeId]);
  if (!connecting) return null;
  // Starting is said only while a start is under way; with none recorded, the ordinary reconnect chip.
  if (!wake) return <>{fallback}</>;
  if (wake.state !== 'starting') {
    const line = wake.state === 'off' ? 'super.mirror.off' : wake.state === 'closed' ? 'super.mirror.closed' : 'super.mirror.failed';
    return (
      <div className="chat-banner-reconnecting chat-banner-mirror-refused" role="status" data-testid="mirror-start-refused" data-state={wake.state}>
        <span>{t(line)}</span>
        {wake.retry && wake.state !== 'off' && (
          <button type="button" className="chat-banner-mirror-retry" data-testid="mirror-start-retry" onClick={wake.retry}>{t(wake.state === 'closed' ? 'super.mirror.start' : 'super.mirror.retry')}</button>
        )}
      </div>
    );
  }
  return (
    <div className="chat-banner-reconnecting chat-banner-mirror-starting" role="status" data-testid="mirror-starting">
      <span className="chat-banner-reconnecting-dot" aria-hidden />
      {t('super.mirror.starting')}
    </div>
  );
}

export function ReconnectingChip() {
  return (
    <div className="chat-banner-reconnecting" role="status">
      <span className="chat-banner-reconnecting-dot" aria-hidden />
      Reconnecting…
    </div>
  );
}
/**
 * The CLI has no usable credentials (chatProtocol's `auth-required`). Replaces the composer,
 * because every message typed into an unauthenticated session comes straight back as the same
 * notice — and because the fix is not on this surface: the headless engine answers `/login`
 * with "/login isn't available in this environment.", so the OAuth flow can only run in the
 * interactive TUI. `canSignInInApp` is whether that TUI can run in-app at all (node-pty + the
 * CLI); without it the honest answer is the command to run in a real terminal, not a button
 * that would open a pane that can't start.
 *
 * "Retry" respawns this same conversation (`--resume`), which is the recovery path whether the
 * CLI stayed alive after the failed turn or exited — a signed-in respawn picks the transcript
 * up where it stopped.
 */
export function SignInBanner({ canSignInInApp, command, accountId, onSignIn, onRetry }: {
  canSignInInApp: boolean;
  /** The sign-in command the INSTALLED CLI actually has (`claude auth login` on 2.1.x; plain
   *  `claude` on one too old for the subcommand). Server-probed rather than hardcoded, so this
   *  text can never name a command this machine doesn't have. */
  command: string;
  /** The account this conversation runs on (`''` = the one new sessions start on). A connected
   *  second account signs in again in the browser, into ITS OWN sandbox; a terminal running
   *  `claude auth login` would sign in the machine's own account instead and leave this one
   *  signed out. */
  accountId: string;
  /** Resolves once the terminal is open, or the account is signed in and the chat resumed. */
  onSignIn: () => Promise<void>;
  onRetry: () => void;
}) {
  const accounts = useClaudeAccounts(true).data?.accounts ?? [];
  const account = accountId ? accounts.find((a) => a.id === accountId) : (accounts.find((a) => a.preferred) ?? accounts[0]);
  const connected = account && !account.isPrimary ? account : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const signIn = () => {
    setBusy(true);
    setError('');
    onSignIn()
      .catch((e: unknown) => setError((e as Error)?.message || 'The sign-in did not complete.'))
      .finally(() => setBusy(false));
  };
  const who = connected ? (connected.email || connected.id) : '';
  return (
    // In the COMPOSER's slot (an unauthenticated session has nothing to send), docked like the
    // composer it replaces. Warning-toned, not error-toned: nothing is broken and nothing was
    // lost — a credential is missing, and the next two clicks fix it.
    <Notice
      tone="warn"
      role="alert"
      className="is-dock chat-banner-signin"
      icon={<Glyph.key />}
      title={connected
        ? <><NoticeChip><AccountAvatar email={who} />{accountShortName(who)}</NoticeChip> is signed out</>
        : 'Not signed in to Claude'}
      detail={connected
        ? 'This chat runs on that account. Sign in again opens Claude’s sign-in in your browser, then the chat picks up where it stopped.'
        : canSignInInApp
          ? `Chat runs Claude headlessly, and the sign-in flow needs a real terminal. Opening one here runs ${command} — Claude Code takes it from there.`
          : 'The in-app terminal isn’t available on this machine, so sign in from a real terminal.'}
    >
      {!connected && !canSignInInApp && <code className="chat-notice-cmd">{command}</code>}
      {error && <p className="chat-notice-error">{error}</p>}
      <NoticeRow>
        {(connected || canSignInInApp) && (
          <NoticeButton primary disabled={busy} onClick={signIn}>
            {connected ? (busy ? 'Waiting for the browser…' : 'Sign in again') : 'Sign in in Terminal'}
          </NoticeButton>
        )}
        <NoticeButton disabled={busy} onClick={onRetry}>Signed in — retry</NoticeButton>
        {(connected || canSignInInApp) && (
          <span className="chat-notice-meta">{connected ? 'opens your browser' : `runs ${command}`}</span>
        )}
      </NoticeRow>
    </Notice>
  );
}

/**
 * Hands-free Mac mode: another screen holds this live chat (the server closed this socket 4409).
 * Nothing ended — the same process keeps running there — so this is not "Session ended": it
 * offers "Buraya al", the one explicit open that takes the chat back.
 */
export function TakenOverBanner({ onPhone, onTakeBack, writeTakes = false }: {
  onPhone: boolean;
  onTakeBack: () => void;
  /** A remote screen's tab with its composer kept (hands-free sekmeler W2): writing takes it. */
  writeTakes?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Notice
      slim
      className={`chat-banner-taken${writeTakes ? ' chat-banner-taken--write' : ' is-dock'}`}
      icon={<Glyph.moon />}
      title={<span className="chat-banner-taken-title">{t(writeTakes ? 'handsfree.mac.takenWrite' : onPhone ? 'handsfree.mac.takenPhone' : 'handsfree.mac.takenDesktop')}</span>}
      detail={t('handsfree.mac.takenDetail')}
      actions={<NoticeButton primary onClick={onTakeBack}>{t('handsfree.mac.takeBack')}</NoticeButton>}
    />
  );
}

/**
 * Hands-free: this chat is a Super Agent child of a handed-over project (the server closed this
 * socket 4403, or joined it as a watch-only mirror). A remote screen only watches it; writing to
 * it and answering it go through the Super Agent. No "Buraya al": that would reopen into 4403.
 */
export function HandedOverBanner() {
  const { t } = useI18n();
  return (
    <Notice
      slim
      className="is-dock chat-banner-taken chat-banner-handed-over"
      icon={<Glyph.moon />}
      title={<span className="chat-banner-taken-title">{t('handsfree.mac.handedOver')}</span>}
      detail={t('handsfree.mac.handedOverDetail')}
    />
  );
}

export function SessionEndedBanner({ onResume }: { onResume: () => void }) {
  return (
    <Notice
      slim
      className="is-dock chat-banner-ended"
      icon={<Glyph.moon />}
      title={<span className="chat-banner-ended-title">Session ended</span>}
      detail="The process behind this chat exited. Your conversation is saved — resume it any time."
      meta={<NoticeChip><Glyph.check />saved</NoticeChip>}
      actions={<NoticeButton primary onClick={onResume}>Resume session</NoticeButton>}
    />
  );
}

/**
 * The grey line of a Super whose tool cannot lead one (plan codex-her-yerde D12): it started on
 * Claude. The same quiet line as the fallback below, never a card.
 */
/** `member`: a member's Super (its own tool could not lead); else the main Super (its saved tool could not). */
export function SuperToolLine({ member }: { member: boolean }) {
  const { t } = useI18n();
  return (
    <div className="chat-fallback-line" role="note" data-testid="chat-super-tool-line">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M3.5 8a4.5 4.5 0 1 0 1.4-3.3" />
        <path d="M3.2 2.6v2.6h2.6" />
      </svg>
      <span>{t(member ? 'chat.superTool.cannotLead' : 'chat.superTool.mainCannotLead')}</span>
    </div>
  );
}

/**
 * The grey fallback line (plan gemini-esitlik C5, D6; approved drawing 3): where a turn moved to
 * another model because the vendor had no capacity, or to another account at a limit, or where
 * that move stopped. One quiet line, never a card: the answer under it is the news. The words come
 * from the frame when the adapter wrote them, else from the tool's own facts (its name, its
 * vendor, its models' labels) on `/api/agent-runtime/tools`.
 */
export function FallbackLine({ frame, tool }: { frame: FallbackWire; tool: string }) {
  const { t } = useI18n();
  const runtime = useRuntimeTools().data;
  const text = fallbackLine(frame, tool, t, runtime ?? undefined);
  return (
    <div className="chat-fallback-line" role="note" data-testid="chat-fallback-line" data-reason={frame.reason}>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M3.5 8a4.5 4.5 0 1 0 1.4-3.3" />
        <path d="M3.2 2.6v2.6h2.6" />
      </svg>
      <span>{text}</span>
    </div>
  );
}
