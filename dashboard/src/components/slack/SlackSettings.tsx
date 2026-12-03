import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useApi } from '../../context/VaultContext';
import { isDesktop, openExternalUrl } from '../../lib/desktop';
import { copyPreservingUnicode } from '../../lib/clipboard';
import { DELETE_ARM_MS } from '../../lib/agentDraft';
import { RequestError } from '../../api/client';
import { useAgents } from '../../hooks/useAgents';
import {
  SUPER_TARGET, ownerOfChannel, slackRoutes, useInvalidateSlack, useSlackStatus,
  type SlackPairingPreview, type SlackPairingStart, type SlackState, type SlackStatus,
} from '../../api/slack';
import { Toggle } from '../settings/SettingRow';
import '../access/access.css';
import './slack.css';

/**
 * Settings › Connections › Slack (slack-izin-profili C3, approved drawings 1 and 1b).
 *
 * Not connected (or not paired yet): three steps. 1 opens Slack's create-from-manifest link,
 * 2 takes the two keys (sent once, dropped from state when the POST answers), 3 shows a single-use
 * code the owner DMs to the app and asks "Is this you?" for whoever sent it.
 *
 * Connected: the workspace and the socket's state, the paired owner, the Super's switch and its
 * channels, and Disconnect. Each AI Team member picks its own channels on its own page
 * ({@link SlackMemberSection}). The drawing's "Direct messages to the app" switch is left out:
 * DMs from other people are outside v1 (a DM carries only the pairing code).
 */
export function SlackSettings() {
  const { t } = useI18n();
  const status = useSlackStatus(SUPER_TARGET);
  const [repair, setRepair] = useState(false);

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
  if (!s.app || !s.app.ownerUserId) return <SlackSetup status={s} />;
  if (repair) return <PairAgain status={s} onDone={() => setRepair(false)} />;
  return <SlackConnected status={s} onRepair={() => setRepair(true)} />;
}

/** "Pair again": only step 3; the current owner stays until the new one is confirmed. */
function PairAgain({ status: s, onDone }: { status: SlackStatus; onDone: () => void }) {
  const { t } = useI18n();
  return (
    <div className="acc-page slk-page" data-testid="slack-repair">
      <h3 className="slk-step-title">{t('slack.pairAgain')}</h3>
      <PairingStep appName={s.appName} onDone={onDone} />
      <div><button type="button" className="acc-btn" onClick={onDone}>{t('slack.repair.cancel')}</button></div>
    </div>
  );
}

/** The refusal Slack or the server gave, in its own words; a generic line otherwise. */
function errorText(e: unknown, fallback: string): string {
  return e instanceof RequestError && e.message ? e.message : fallback;
}

// ─── Setup (drawing 1b) ─────────────────────────────────────────────────────

function Step({ n, done, title, children }: { n: number; done: boolean; title: string; children: ReactNode }) {
  return (
    <li className="slk-step" data-done={done || undefined}>
      <span className={`slk-step-n${done ? ' is-done' : ''}`} aria-hidden="true">{done ? '✓' : n}</span>
      <div className="slk-step-body">
        <h3 className="slk-step-title">{title}</h3>
        {children}
      </div>
    </li>
  );
}

function SlackSetup({ status: s }: { status: SlackStatus }) {
  const invalidate = useInvalidateSlack();
  const { t } = useI18n();
  const saved = !!s.app;
  return (
    <div className="acc-page slk-page" data-testid="slack-setup">
      <p className="acc-hint">{t('slack.setup.lead')}</p>
      {s.tamper && <p className="acc-warn" role="alert">{t('slack.tamper')}</p>}
      <ol className="slk-steps">
        <Step n={1} done={saved} title={t('slack.step1.title')}>
          <p className="acc-hint">{t('slack.step1.body')}</p>
          <button type="button" className="acc-link slk-ext" onClick={() => void openExternalUrl(s.manifestLink)}>
            {t('slack.step1.link')} <span aria-hidden="true">↗</span>
          </button>
        </Step>
        <Step n={2} done={saved} title={t('slack.step2.title')}>
          {saved
            ? <p className="acc-hint" data-testid="slack-keys-saved">{t('slack.step2.saved').replace('{team}', s.app!.teamName)}</p>
            : <KeysForm />}
        </Step>
        <Step n={3} done={false} title={t('slack.step3.title')}>
          {saved
            ? <PairingStep appName={s.appName} onDone={invalidate} />
            : <p className="acc-hint">{t('slack.step3.wait')}</p>}
        </Step>
      </ol>
      <p className="acc-hint">{t('slack.keysStay')}</p>
    </div>
  );
}

function KeysForm() {
  const { t } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateSlack();
  const [bot, setBot] = useState('');
  const [app, setApp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const botOk = /^xoxb-\S{20,}$/.test(bot.trim());
  const appOk = /^xapp-\S{20,}$/.test(app.trim());
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!botOk || !appOk || busy) return;
    setBusy(true);
    setError(null);
    try {
      await slackRoutes(api).saveKeys(bot.trim(), app.trim());
      // The keys leave the page's memory as soon as the server kept them.
      setBot('');
      setApp('');
      invalidate();
    } catch (err) {
      setError(errorText(err, t('slack.error.save')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="slk-form" onSubmit={(e) => void submit(e)}>
      <p className="acc-hint">{t('slack.step2.body')}</p>
      <label className="slk-field">
        <span className="acc-field-label">{t('slack.step2.bot')}</span>
        <input className="acc-input slk-mono" type="password" autoComplete="off" spellCheck={false} placeholder="xoxb-…" value={bot} onChange={(e) => setBot(e.target.value)} data-testid="slack-bot-token" />
      </label>
      <label className="slk-field">
        <span className="acc-field-label">{t('slack.step2.app')}</span>
        <input className="acc-input slk-mono" type="password" autoComplete="off" spellCheck={false} placeholder="xapp-…" value={app} onChange={(e) => setApp(e.target.value)} data-testid="slack-app-token" />
      </label>
      {error && <p className="acc-error" role="alert">{error}</p>}
      <button type="submit" className="acc-btn acc-btn--primary" disabled={!botOk || !appOk || busy}>
        {busy ? t('slack.step2.checking') : t('slack.step2.save')}
      </button>
    </form>
  );
}

/** Step 3 and "Pair again": mint a code, wait for the DM, ask "Is this you?". */
function PairingStep({ appName, onDone }: { appName: string; onDone: () => void }) {
  const { t } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateSlack();
  const [code, setCode] = useState<SlackPairingStart | null>(null);
  const [preview, setPreview] = useState<SlackPairingPreview | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mint = async () => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try { setCode(await slackRoutes(api).mintPairing()); } catch (e) { setError(errorText(e, t('slack.error.generic'))); } finally { setBusy(false); }
  };
  // A code is made when the step opens; a new one voids the last (single use, 10 minutes).
  useEffect(() => { void mint(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  useEffect(() => {
    if (!code || preview?.pending) return;
    let stop = false;
    const tick = async () => {
      try {
        const p = await slackRoutes(api).pairing(code.pairingId);
        if (!stop) setPreview(p);
      } catch { /* the next tick tries again */ }
    };
    void tick();
    const timer = setInterval(() => void tick(), 2_000);
    return () => { stop = true; clearInterval(timer); };
  }, [api, code, preview?.pending]);

  const confirm = async () => {
    if (!code || !preview?.pending || busy) return;
    setBusy(true);
    setError(null);
    try {
      await slackRoutes(api).confirmPairing(code.pairingId, preview.pending.userId);
      invalidate();
      onDone();
    } catch (e) {
      setError(errorText(e, t('slack.error.generic')));
    } finally {
      setBusy(false);
    }
  };

  const line = code ? `bagla ${code.code}` : '';
  const copy = () => { void copyPreservingUnicode(line).then((ok) => { setCopied(ok); if (ok) setTimeout(() => setCopied(false), 2_000); }); };
  const expired = !!code && !!preview && !preview.live && !preview.pending;

  return (
    <div className="slk-form" data-testid="slack-pairing">
      <p className="acc-hint">{t('slack.step3.body').replace('{app}', appName)}</p>
      {code && !expired && (
        <div className="slk-code">
          <code className="slk-mono" data-testid="slack-code">{line}</code>
          <button type="button" className="acc-link" onClick={copy}>{copied ? t('slack.copied') : t('slack.copy')}</button>
        </div>
      )}
      {expired && (
        <div className="acc-actions">
          <p className="acc-hint">{t('slack.step3.expired')}</p>
          <button type="button" className="acc-btn" onClick={() => void mint()} disabled={busy}>{t('slack.step3.newCode')}</button>
        </div>
      )}
      {code && !expired && !preview?.pending && <p className="acc-hint slk-waiting" aria-live="polite">{t('slack.step3.waiting')}</p>}
      {preview?.pending && (
        <div className="slk-confirm" role="group" aria-labelledby="slk-confirm-h" data-testid="slack-confirm">
          <h4 id="slk-confirm-h" className="slk-confirm-title">{t('slack.confirm.title')}</h4>
          <p className="acc-hint slk-confirm-body">
            {t('slack.confirm.body').replace('{name}', preview.pending.label).replace('{team}', preview.pending.teamName)}
          </p>
          <div className="slk-confirm-actions">
            <button type="button" className="acc-btn" onClick={() => void mint()} disabled={busy}>{t('slack.confirm.no')}</button>
            <button type="button" className="acc-btn acc-btn--primary" onClick={() => void confirm()} disabled={busy}>{t('slack.confirm.yes')}</button>
          </div>
        </div>
      )}
      {error && <p className="acc-error" role="alert">{error}</p>}
    </div>
  );
}

// ─── Connected (drawing 1) ──────────────────────────────────────────────────

const STATE_CHIP: Record<SlackState, { key: string; tone: '' | 'good' | 'wait' | 'bad' }> = {
  open: { key: 'slack.state.open', tone: 'good' },
  connecting: { key: 'slack.state.connecting', tone: 'wait' },
  down: { key: 'slack.state.connecting', tone: 'wait' },
  idle: { key: 'slack.state.connecting', tone: 'wait' },
  disabled: { key: 'slack.state.disabled', tone: 'bad' },
  bad_token: { key: 'slack.state.badToken', tone: 'bad' },
  stopped: { key: 'slack.state.stopped', tone: '' },
};

export function SlackStateChip({ state }: { state: SlackState }) {
  const { t } = useI18n();
  const chip = STATE_CHIP[state] ?? STATE_CHIP.stopped;
  return <span className={`acc-chip${chip.tone ? ` slk-chip--${chip.tone}` : ''}`} data-testid="slack-state">{t(chip.key)}</span>;
}

function SlackConnected({ status: s, onRepair }: { status: SlackStatus; onRepair: () => void }) {
  const { t } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateSlack();
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), DELETE_ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  const app = s.app!;
  const disconnect = () => {
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    slackRoutes(api).disconnect().then(invalidate).catch((e) => setError(errorText(e, t('slack.error.generic'))));
  };
  return (
    <div className="acc-page slk-page" data-testid="slack-connected">
      {s.tamper && <p className="acc-warn" role="alert">{t('slack.tamper')}</p>}
      <div className="slk-facts">
        <p className="slk-fact">
          <span className="slk-fact-label">{t('slack.workspace')}</span>
          <strong>{app.teamName}</strong>
          <span className="slk-muted">@{s.appName}</span>
          <span className="slk-fact-end"><SlackStateChip state={s.state} /></span>
        </p>
        {s.state === 'disabled' && <p className="acc-warn" role="alert">{t('slack.state.disabled.why')}</p>}
        {s.state === 'bad_token' && <p className="acc-warn" role="alert">{t('slack.state.badToken.why')}</p>}
        <p className="slk-fact">
          <span className="slk-fact-label">{t('slack.owner')}</span>
          <span>{app.ownerLabel ?? app.ownerUserId}</span>
          <span className="slk-fact-end"><button type="button" className="acc-link" onClick={onRepair}>{t('slack.pairAgain')}</button></span>
        </p>
      </div>
      <SlackAgentBlock status={s} target={SUPER_TARGET} name={t('slack.super')} variant="card" />
      <p className="acc-hint">{t('slack.invite').replace('{app}', s.appName)}</p>
      {error && <p className="acc-error" role="alert">{error}</p>}
      <div>
        <button type="button" className={`acc-link acc-link--danger${armed ? ' is-armed' : ''}`} onClick={disconnect} data-testid="slack-disconnect">
          {armed ? t('slack.disconnect.confirm') : t('slack.disconnect')}
        </button>
      </div>
    </div>
  );
}

// ─── One agent's switch and channels (drawings 1 and 2) ─────────────────────

/** Slug → the name people see ("Atlas"); the Super is "Super". */
function useAgentNames(): (target: string) => string {
  const { t } = useI18n();
  const agents = useAgents();
  const map = useMemo(() => new Map((agents.data ?? []).map((a) => [a.slug, a.title || a.slug])), [agents.data]);
  return (target) => (target === SUPER_TARGET ? t('slack.super.short') : map.get(target) ?? target);
}

/**
 * The switch and the channel ticks of one agent. ON and a tick go with the owner key; OFF and an
 * untick do not. A channel another agent holds shows that agent's name and cannot be ticked; with
 * no Telegram bot (or no paired owner) the switch is off with its reason beside it.
 */
export function SlackAgentBlock({ status: s, target, name, variant, footer }: {
  status: SlackStatus;
  target: string;
  name: string;
  /** `card`: a bordered block with its own title (Settings); `section`: the profile's section head. */
  variant: 'card' | 'section';
  footer?: ReactNode;
}) {
  const { t } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateSlack();
  const nameOf = useAgentNames();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const app = s.app!;
  const mine = app.agents[target] ?? { on: false, channels: [] };
  const noBot = s.bot === false;
  const noOwner = !app.ownerUserId;
  const switchBlocked = !mine.on && (noBot || noOwner);
  // The channels the app is in, plus any this agent holds that Slack no longer lists.
  const listed = s.channels ?? [];
  const channels = [...listed, ...mine.channels.filter((c) => !listed.some((l) => l.id === c.id))];

  const run = async (key: string, call: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try { await call(); invalidate(); } catch (e) { setError(errorText(e, t('slack.error.generic'))); } finally { setBusy(null); }
  };
  const flip = (on: boolean) => void run('switch', () => slackRoutes(api).switchAgent(target, on));
  const tick = (channel: string, on: boolean) => void run(channel, () => slackRoutes(api).tickChannel(target, channel, on));

  const head = variant === 'card'
    ? <h3 className="slk-agent-title">{name}</h3>
    : <h3 className="agp-h">{t('slack.member.title')}</h3>;

  return (
    <div className={`slk-agent slk-agent--${variant}`} data-testid={`slack-agent-${target}`}>
      <div className="slk-agent-head">
        {head}
        <Toggle label={t('slack.switch').replace('{name}', name)} checked={mine.on} disabled={switchBlocked || busy === 'switch'} onChange={flip} />
      </div>
      <p className="acc-hint">
        {variant === 'card'
          ? t('slack.agent.desc').replace('{app}', s.appName)
          : t('slack.member.desc').replace(/\{name\}/g, name).replace('{app}', s.appName)}
      </p>
      {switchBlocked && <p className="acc-hint slk-why" data-testid="slack-why">{noBot ? t('slack.why.noBot') : t('slack.why.noOwner')}</p>}
      {channels.length === 0 ? (
        <p className="acc-hint slk-none">{s.channels === null ? t('slack.channels.unknown') : t('slack.channels.none').replace('{app}', s.appName)}</p>
      ) : (
        <ul className="slk-channels" aria-label={t('slack.channels')}>
          {channels.map((c) => {
            const owner = ownerOfChannel(app, c.id);
            const taken = !!owner && owner !== target;
            const checked = owner === target;
            const gone = !listed.some((l) => l.id === c.id);
            return (
              <li key={c.id}>
                <label className={`slk-channel${taken ? ' is-taken' : ''}`}>
                  <input type="checkbox" className="acc-check" checked={checked} disabled={taken || busy === c.id || (gone && !checked)} onChange={(e) => tick(c.id, e.target.checked)} />
                  <span className="slk-channel-name">#{c.name}</span>
                  {taken && <span className="acc-chip">{nameOf(owner)}</span>}
                  {gone && checked && <span className="acc-chip acc-chip--wait">{t('slack.channels.gone')}</span>}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {error && <p className="acc-error" role="alert">{error}</p>}
      {footer}
    </div>
  );
}
