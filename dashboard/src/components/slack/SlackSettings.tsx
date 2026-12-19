import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useApi } from '../../context/VaultContext';
import { isDesktop, openExternalUrl } from '../../lib/desktop';
import { DELETE_ARM_MS } from '../../lib/agentDraft';
import { failureText } from '../../lib/failureText';
import { useAgents } from '../../hooks/useAgents';
import { AgentAvatar } from '../agents/AgentAvatar';
import { BrandMark } from '../brand/BrandMark';
import { VaultLogo } from '../layout/VaultLogo';
import { RequestError } from '../../api/client';
import {
  SLACK_APPS_PAGE, SUPER_TARGET, agentOf, slackRoutes, useInvalidateSlack, useSlackStatus,
  type SlackAgentStatus, type SlackHostView, type SlackStatusView,
} from '../../api/slack';
import '../layout/newshell/StatusMark.css';
import '../access/access.css';
import './slack.css';

/**
 * Settings › Connections › Slack (slack-uye-botlari, approved drawings a0 and a1).
 *
 * Not connected (a0): two steps, once per Mac. 1 opens Slack's app page where the owner generates
 * an App Configuration Token; 2 takes its two parts (sent once, dropped from state when the POST
 * answers). After that every agent (the Super and each AI Team member) joins Slack as its own app
 * with one "Add to Slack" press and one Allow in Slack.
 *
 * Connected (a1): the workspace, the Slack address and the agents with their state; renewing the
 * key and Disconnect (which deletes every agent's app).
 */
export function SlackSettings() {
  const { t } = useI18n();
  const status = useSlackStatus();
  const [renew, setRenew] = useState(false);

  if (!isDesktop()) return <p className="acc-hint" data-testid="slack-browser">{t('slack.browserOnly')}</p>;
  if (status.isLoading) return <p className="acc-hint">{t('slack.loading')}</p>;
  if (status.isError || !status.data) {
    return (
      <div className="acc-page">
        <p className="acc-error" role="alert">{t('slack.error.load')}</p>
        <button type="button" className="acc-btn" onClick={() => void status.refetch()}>{t('access.retry')}</button>
      </div>
    );
  }
  const s = status.data;
  return (
    <div className="acc-page slk-page" data-testid={s.connected ? 'slack-connected' : 'slack-setup'}>
      {s.tamper && <p className="acc-warn" role="alert">{t('slack.tamper')}</p>}
      {s.oldApp && <p className="acc-warn" data-testid="slack-old-app">{t('slack.oldApp')}</p>}
      {!s.connected || renew
        ? <SlackSetup status={s} renew={renew} onDone={() => setRenew(false)} />
        : <SlackConnected status={s} onRenew={() => setRenew(true)} />}
    </div>
  );
}

// ─── Setup (drawing a0) ─────────────────────────────────────────────────────

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="slk-step">
      <span className="slk-step-n" aria-hidden="true">{n}</span>
      <div className="slk-step-body">
        <h3 className="slk-step-title">{title}</h3>
        {children}
      </div>
    </li>
  );
}

function SlackSetup({ status: s, renew, onDone }: { status: SlackStatusView; renew: boolean; onDone: () => void }) {
  const { t } = useI18n();
  return (
    <>
      <p className="acc-hint">{t(renew ? 'slack.renew.lead' : 'slack.setup.lead')}</p>
      {!s.host.available && <p className="acc-warn" data-testid="slack-no-address">{t('slack.host.noAddress')}</p>}
      <ol className="slk-steps">
        <Step n={1} title={t('slack.step1.title')}>
          <p className="acc-hint">{t('slack.step1.body')}</p>
          <button type="button" className="acc-link slk-ext" onClick={() => void openExternalUrl(SLACK_APPS_PAGE)}>
            {t('slack.step1.link')} <span aria-hidden="true">↗</span>
          </button>
        </Step>
        <Step n={2} title={t('slack.step2.title')}>
          <ConfigForm canSave={s.host.available} onDone={onDone} />
        </Step>
      </ol>
      {renew && <div><button type="button" className="acc-btn" onClick={onDone}>{t('slack.renew.cancel')}</button></div>}
      <p className="acc-hint">{t('slack.keysStay')}</p>
    </>
  );
}

const ACCESS_RE = /^xoxe\.xoxp-\S{20,}$/;
const REFRESH_RE = /^xoxe-\S{20,}$/;

function ConfigForm({ canSave, onDone }: { canSave: boolean; onDone: () => void }) {
  const { t } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateSlack();
  const [access, setAccess] = useState('');
  const [refresh, setRefresh] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = ACCESS_RE.test(access.trim()) && REFRESH_RE.test(refresh.trim());
  // Connect stays off only with a reason beside it: a field that is not its token, or the two swapped.
  const swapped = REFRESH_RE.test(access.trim()) && ACCESS_RE.test(refresh.trim());
  const accessWhy = !swapped && access.trim() && !ACCESS_RE.test(access.trim()) ? t('err.bad_config_token') : null;
  const refreshWhy = !swapped && refresh.trim() && !REFRESH_RE.test(refresh.trim()) ? t('err.bad_refresh_token') : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ok || busy || !canSave) return;
    setBusy(true);
    setError(null);
    try {
      await slackRoutes(api).saveConfig(access.trim(), refresh.trim());
      // The token leaves the page's memory as soon as the server kept it.
      setAccess('');
      setRefresh('');
      await invalidate();
      onDone();
    } catch (err) {
      setError(failureText(err, t, t('slack.error.save')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="slk-form" onSubmit={(e) => void submit(e)}>
      <label className="slk-field">
        <span className="acc-field-label">{t('slack.step2.access')}</span>
        <input className="acc-input slk-mono" type="password" autoComplete="off" spellCheck={false} placeholder="xoxe.xoxp-…" value={access} onChange={(e) => setAccess(e.target.value)} data-testid="slack-access-token"
          aria-invalid={accessWhy || swapped ? true : undefined} />
        {accessWhy && <span className="acc-warn" data-testid="slack-access-why">{accessWhy}</span>}
      </label>
      <label className="slk-field">
        <span className="acc-field-label">{t('slack.step2.refresh')}</span>
        <input className="acc-input slk-mono" type="password" autoComplete="off" spellCheck={false} placeholder="xoxe-…" value={refresh} onChange={(e) => setRefresh(e.target.value)} data-testid="slack-refresh-token"
          aria-invalid={refreshWhy || swapped ? true : undefined} />
        {refreshWhy && <span className="acc-warn" data-testid="slack-refresh-why">{refreshWhy}</span>}
      </label>
      {swapped && <p className="acc-warn" role="status" data-testid="slack-swapped">{t('slack.step2.swapped')}</p>}
      {error && <p className="acc-error" role="alert">{error}</p>}
      <div>
        <button type="submit" className="acc-btn acc-btn--primary" disabled={!ok || busy || !canSave} data-testid="slack-connect">
          {busy ? t('slack.step2.checking') : t('slack.step2.save')}
        </button>
      </div>
    </form>
  );
}

// ─── Connected (drawing a1) ─────────────────────────────────────────────────

/** The Slack address's state as a chip: up, starting (with the shared spinner), or why it is not. */
function HostChip({ s }: { s: SlackStatusView }) {
  const { t } = useI18n();
  const h = s.host;
  const [key, tone] = h.up ? ['slack.host.up', 'good']
    : h.why === 'refused' ? ['slack.host.refused', 'bad']
    : h.why === 'no_address' ? ['slack.host.none', 'bad']
    : h.why === 'failed' ? ['slack.host.failed', 'bad']
    : ['slack.host.starting', 'wait'];
  return (
    <span className={`acc-chip slk-chip--${tone}`} data-testid="slack-host">
      {tone === 'wait' && <span className="ns-mark-spin slk-chip-spin" aria-hidden="true" />}
      {t(key)}
    </span>
  );
}

const HOST_STEPS = ['address', 'tunnel', 'check'] as const;

/** The step a start is on, 1-based (a failure with no step stops at the first). */
function stepIndex(h: SlackHostView): number {
  const i = h.step ? HOST_STEPS.indexOf(h.step) : 0;
  return i < 0 ? 0 : i;
}

/** "2 min", "40 s": how long this start has run. */
function elapsed(since: number, now: number): string {
  const s = Math.max(0, Math.round((now - since) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`;
}

/**
 * The Slack address on its way (owner 2026-12-13: "progress, retry, loading"): its three steps
 * with the one in progress spinning, how long it has run, and, when it cannot finish, the reason
 * in plain words and Try again. Never "Starting" with nothing else: a start past its budget says so.
 */
function HostProgress({ s }: { s: SlackStatusView }) {
  const { t } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateSlack();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const h = s.host;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (h.up || !h.available || h.why === 'refused') return null;
  const failed = h.why === 'failed';
  const at = stepIndex(h);
  const retry = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    slackRoutes(api).retryHost().then(invalidate).catch((e) => setError(failureText(e, t, t('slack.error.generic')))).finally(() => setBusy(false));
  };
  return (
    <div className="slk-progress" data-testid="slack-host-progress" role="status" aria-live="polite">
      <ol className="slk-psteps">
        {HOST_STEPS.map((k, i) => {
          const state = i < at ? 'done' : i > at ? 'todo' : failed ? 'bad' : 'now';
          return (
            <li key={k} className={`slk-pstep slk-pstep--${state}`} data-testid={`slack-host-step-${k}`} data-state={state}>
              <span className="slk-pstep-mark" aria-hidden="true">
                {state === 'done' ? '✓' : state === 'bad' ? '!' : state === 'now' ? <span className="ns-mark-spin" /> : i + 1}
              </span>
              <span className="slk-pstep-text">{t(`slack.host.step.${k}`)}</span>
            </li>
          );
        })}
      </ol>
      {failed ? (
        <>
          <p className="acc-error" data-testid="slack-host-why">{t(`slack.host.err.${h.error ?? 'other'}`)}</p>
          <p className="acc-hint">{t(h.error === 'no_room' ? 'slack.host.err.noRoomHint' : 'slack.host.keepsTrying')}</p>
        </>
      ) : (
        <p className="acc-hint" data-testid="slack-host-elapsed">
          {h.since ? t('slack.host.running').replace('{time}', elapsed(h.since, now)) : t('slack.host.usually')}
        </p>
      )}
      {error && <p className="acc-error" role="alert">{error}</p>}
      {failed && (
        <div>
          <button type="button" className="acc-btn" onClick={retry} disabled={busy} data-testid="slack-host-retry">
            {busy ? t('slack.host.retrying') : t('access.retry')}
          </button>
        </div>
      )}
    </div>
  );
}

/** Why Add to Slack waits, in the address's real state (an agent row and a member's page). */
export function hostWhy(h: SlackHostView, t: (k: string) => string): string | null {
  if (h.up) return null;
  if (!h.available) return t('slack.host.noAddress');
  if (h.why === 'refused') return t('slack.host.refused.why');
  if (h.why === 'failed') return t('slack.add.hostFailed');
  return t('slack.add.hostStarting').replace('{n}', String(stepIndex(h) + 1));
}

function SlackConnected({ status: s, onRenew }: { status: SlackStatusView; onRenew: () => void }) {
  const { t } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateSlack();
  const agents = useAgents();
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), DELETE_ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  const disconnect = () => {
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    setBusy(true);
    slackRoutes(api).disconnect().then(invalidate).catch((e) => setError(failureText(e, t, t('slack.error.generic')))).finally(() => setBusy(false));
  };
  // No workspace name until the first Allow: the hints then say "your Slack workspace", never the
  // empty-state line inside a sentence.
  const workspace = s.workspace ?? t('slack.workspace.yours');
  const members = (agents.data ?? []).map((a) => ({ target: a.slug, name: a.title || a.slug, hasPhoto: a.hasPhoto }));
  return (
    <>
      <div className="slk-facts">
        <p className="slk-fact">
          <span className="slk-fact-label">{t('slack.workspace')}</span>
          {s.workspace ? <strong>{s.workspace}</strong> : <span className="slk-muted" data-testid="slack-workspace-unknown">{t('slack.workspace.unknown')}</span>}
          {s.ownerLabel && <span className="slk-muted">{t('slack.youAre').replace('{name}', s.ownerLabel.split(/\s+/)[0])}</span>}
          <span className="slk-fact-end"><span className="acc-chip slk-chip--good" data-testid="slack-connected-chip">{t('slack.connected')}</span></span>
        </p>
        <p className="slk-fact">
          <span className="slk-muted">{t('slack.host.line')}</span>
          <span className="slk-fact-end"><HostChip s={s} /><span className="acc-chip">{t('slack.host.signed')}</span></span>
        </p>
        {s.host.why === 'refused' && <p className="acc-warn" role="alert">{t('slack.host.refused.why')}</p>}
        <HostProgress s={s} />
      </div>
      <h3 className="slk-h">{t('slack.agents')}</h3>
      <ul className="slk-agents" aria-label={t('slack.agents')}>
        <AgentRow status={s} target={SUPER_TARGET} name={s.project.name} face={<ProjectFace project={s.project} />} />
        {members.map((m) => (
          <AgentRow key={m.target} status={s} target={m.target} name={m.name}
            face={<AgentAvatar of="agent" slug={m.target} title={m.name} hasPhoto={m.hasPhoto} size={32} />} />
        ))}
      </ul>
      <p className="acc-hint">{t('slack.add.hint').replace('{workspace}', workspace)}</p>
      <p className="acc-hint">{t('slack.invite')}</p>
      {error && <p className="acc-error" role="alert">{error}</p>}
      <div className="slk-foot">
        <button type="button" className="acc-link" onClick={onRenew} data-testid="slack-renew">{t('slack.renew')}</button>
        <button type="button" className={`acc-link acc-link--danger${armed ? ' is-armed' : ''}`} onClick={disconnect} disabled={busy} data-testid="slack-disconnect">
          {armed ? t('slack.disconnect.confirm') : t('slack.disconnect')}
        </button>
      </div>
      <p className="acc-hint">{t('slack.disconnect.hint').replace('{workspace}', workspace)}</p>
    </>
  );
}

/** The project's main agent's face: the project's logo (as Slack shows it), else the gem. */
function ProjectFace({ project }: { project: SlackStatusView['project'] }) {
  return project.logo
    ? <VaultLogo name={project.name} hasLogo stamp={project.logoStamp} size={32} />
    : <BrandMark size={28} />;
}

/** One agent's row: its face, its Slack name and channels, and its state or its Add button. */
function AgentRow({ status: s, target, name, face }: { status: SlackStatusView; target: string; name: string; face: ReactNode }) {
  const { t } = useI18n();
  const a = agentOf(s, target);
  return (
    <li className="slk-row" data-testid={`slack-agent-${target}`}>
      <span className="slk-row-face" aria-hidden="true">{face}</span>
      <div className="slk-row-body">
        <p className="slk-row-title"><strong>{name}</strong>{a && a.state !== 'created' && <span className="slk-muted"> @{a.name}</span>}</p>
        <AgentLine a={a} />
      </div>
      <div className="slk-row-end"><AgentAction status={s} target={target} a={a} /></div>
      {a?.state === 'url-set' && <AllowAgain target={target} className="slk-row-again" label={t('slack.allow.again')} />}
    </li>
  );
}

/** The line under an agent's name: its channels, or what it is waiting for. */
export function AgentLine({ a }: { a: SlackAgentStatus | null }) {
  const { t } = useI18n();
  if (!a || a.state === 'created') return <p className="slk-row-sub">{t('slack.agent.notIn')}</p>;
  if (a.state === 'url-set') return <p className="slk-row-sub">{t('slack.agent.waitAllow')}</p>;
  if (a.missingScopes?.length) return <p className="slk-row-sub" data-testid="slack-rescope">{t('slack.agent.rescope')}</p>;
  if (a.channels === null) return <p className="slk-row-sub">{t('slack.channels.unknown')}</p>;
  if (!a.channels.length) return <p className="slk-row-sub">{t('slack.channels.none').replace('{name}', a.name)}</p>;
  return <p className="slk-row-sub">{a.channels.map((c) => `#${c.name}`).join(', ')}</p>;
}

/** The row's end: "In Slack", "Waiting on you", or the Add to Slack button. */
export function AgentAction({ status: s, target, a }: { status: SlackStatusView; target: string; a: SlackAgentStatus | null }) {
  const { t } = useI18n();
  if (a?.state === 'installed' && a.missingScopes?.length) return <ReAddButton target={target} disabledWhy={hostWhy(s.host, t)} />;
  if (a?.state === 'installed') return <span className="acc-chip slk-chip--good">{t('slack.agent.in')}</span>;
  if (a?.state === 'url-set') return <span className="acc-chip slk-chip--wait">{t('slack.agent.waiting')}</span>;
  return <AddButton target={target} disabledWhy={hostWhy(s.host, t)} />;
}

/**
 * "Add to Slack": the server creates the agent's app (or picks up where it stopped), points it at
 * this Mac's Slack address and answers with Slack's Allow page, opened in the browser.
 */
export function AddButton({ target, disabledWhy }: { target: string; disabledWhy: string | null }) {
  const { t } = useI18n();
  const { busy, error, run } = useAdd(target);
  return (
    <div className="slk-add">
      <button type="button" className="acc-btn acc-btn--primary" onClick={() => void run()} disabled={busy || !!disabledWhy} data-testid={`slack-add-${target}`}>
        {busy ? t('slack.add.busy') : t('slack.add')}
      </button>
      {disabledWhy && <p className="acc-hint slk-why">{disabledWhy}</p>}
      {error && <p className="acc-error" role="alert">{error}</p>}
    </div>
  );
}

/**
 * "Add to Slack again": an installed app made before some scopes joined the manifest. The same
 * press as Add (today's manifest pushed, then Slack's Allow), which grants the missing scopes.
 */
export function ReAddButton({ target, disabledWhy }: { target: string; disabledWhy: string | null }) {
  const { t } = useI18n();
  const { busy, error, run } = useAdd(target);
  return (
    <div className="slk-add">
      <button type="button" className="acc-btn acc-btn--primary" onClick={() => void run()} disabled={busy || !!disabledWhy} data-testid={`slack-readd-${target}`}>
        {busy ? t('slack.add.busy') : t('slack.add.again')}
      </button>
      {disabledWhy && <p className="acc-hint slk-why">{disabledWhy}</p>}
      {error && <p className="acc-error" role="alert">{error}</p>}
    </div>
  );
}

/** "Open Slack again": the Allow page anew (a fresh state; the last one may have expired). */
export function AllowAgain({ target, className, label }: { target: string; className?: string; label: string }) {
  const { busy, error, run } = useAdd(target);
  return (
    <span className={className}>
      <button type="button" className="acc-link" onClick={() => void run()} disabled={busy}>{label}</button>
      {error && <span className="acc-error" role="alert"> {error}</span>}
    </span>
  );
}

function useAdd(target: string): { busy: boolean; error: string | null; run: () => Promise<void> } {
  const { t } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateSlack();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await slackRoutes(api).add(target);
      await openExternalUrl(r.url);
      await invalidate();
    } catch (e) {
      setError(addFailureText(e, t));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}


/**
 * Why Add to Slack stopped: a known code in the owner's words, else Slack's own code with what to
 * do next. Never the bare "That did not work" (owner 2026-12-14: "çalışmıyor neden").
 */
export function addFailureText(e: unknown, t: (k: string) => string): string {
  const generic = t('slack.error.generic');
  const text = failureText(e, t, generic);
  if (text !== generic || !(e instanceof RequestError) || !e.code) return text;
  return t('slack.error.refused').replace('{code}', () => e.code!.replace(/_/g, ' ').replace(':', ': '));
}
