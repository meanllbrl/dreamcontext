import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useApi } from '../../context/VaultContext';
import { isDesktop } from '../../lib/desktop';
import { DELETE_ARM_MS } from '../../lib/agentDraft';
import { failureText } from '../../lib/failureText';
import { GRANT_ROWS, grantRow, rowFrom, teamState, tickedToolState } from '../../lib/accessRules';
import { andList } from '../../lib/andList';
import {
  accessRoutes, useAccessPeople, useAccessTools, useInvalidateAccess, widens,
  type AccessChange, type AccessLine, type AccessPeople, type AccessPerson, type AccessScope, type AccessTeam, type DomainState, type GrantId, type ServerTools,
} from '../../api/access';
import './access.css';

/**
 * Settings › Agents › People & permissions (slack-izin-profili, approved drawing A): who the
 * agents answer besides the owner and what each may get. Every line is the owner's own words
 * (from a card, typed, or added here) with where it came from and when; agents never write one.
 * Below, the data tools the room agent may read with when it answers a person. A change that
 * lets more be shared goes with the owner key; one that narrows needs only the page.
 *
 * Each person has a Domains list (plans izin-domain C7, izin-genis C4): "Everything about the work"
 * on top, then Ask me / Always / Never per catalog domain (Revenue and Spend under Data), then the
 * files nobody can look into. Their older lines stay under "Your own words"; a line
 * saved from a card is by construction from before domains (cards no longer write lines).
 *
 * On top, when an agent of the list is in a Slack workspace, the START every full member of it gets
 * (izin-varsayilan C11, approved drawing): the same rows, off until he sets one. A person's rows are
 * drawn as the server resolved them; what he chose for one person wins, and "Use team setting"
 * takes it back. Somebody with no choice of their own is one short row.
 */
export function PeopleAccess() {
  const { t } = useI18n();
  const desktop = isDesktop();
  const project = useAccessPeople('project');
  const global = useAccessPeople('global');

  if (!desktop) return <p className="acc-hint" data-testid="acc-browser">{t('access.browserOnly')}</p>;
  if (project.isLoading) return <p className="acc-hint">{t('access.loading')}</p>;
  if (project.isError || !project.data) {
    return (
      <div className="acc-page">
        <p className="acc-error" role="alert">{t('access.error.load')}</p>
        <button type="button" className="acc-btn" onClick={() => void project.refetch()}>{t('access.retry')}</button>
      </div>
    );
  }
  const globalPeople = global.data?.people ?? [];
  return (
    <div className="acc-page" data-testid="acc-page">
      {project.data.tamper && <p className="acc-warn" role="alert" data-testid="acc-tamper">{t('access.tamper')}</p>}
      {project.data.team && <TeamStart team={project.data.team} scope="project" data={project.data} />}
      {project.data.people.length === 0 ? (
        <p className="acc-empty" data-testid="acc-empty">{t('access.empty')}</p>
      ) : (
        <ul className="acc-people" aria-label={t('shell.sw.page.people')}>
          {project.data.people.map((p) => <PersonCard key={p.id} person={p} scope="project" data={project.data} />)}
        </ul>
      )}
      {globalPeople.length > 0 && global.data && (
        <section className="acc-section" aria-labelledby="acc-global-h">
          <h3 id="acc-global-h" className="acc-section-title">{t('access.global.title')}</h3>
          <p className="acc-hint">{t('access.global.note')}</p>
          {global.data.team && <TeamStart team={global.data.team} scope="global" data={global.data} />}
          <ul className="acc-people">
            {globalPeople.map((p) => <PersonCard key={p.id} person={p} scope="global" data={global.data!} />)}
          </ul>
        </section>
      )}
      <DataTools data={project.data} />
    </div>
  );
}

/** A day as the owner reads it ("3 Dec" / "3 Ara"). */
function day(at: number, locale: string): string {
  try { return new Date(at).toLocaleDateString(locale === 'tr' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'short' }); } catch { return ''; }
}

/** "asked Atlas and the Super": the agents the person wrote to, as one list in the owner's language. */
function askedText(p: AccessPerson, t: (k: string) => string, locale: string): string {
  const names = (p.asked ?? []).map((a) => a.name ?? t('access.askedSuper'));
  if (!names.length) return '';
  return t('access.asked').replace('{agents}', andList(names, locale));
}

function initials(label: string): string {
  const parts = label.replace(/^@/, '').trim().split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] ?? '?').slice(0, 2);
  return s.toUpperCase();
}

/** One change, sent with the owner key when it lets more be shared; refusals shown in words. */
function useChange(scope: AccessScope, data: AccessPeople) {
  const api = useApi();
  const invalidate = useInvalidateAccess();
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async (c: AccessChange): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await accessRoutes(api).change(scope, c, widens(c, data));
      // Busy until the new state is read back, so a quick second tick builds on the first.
      await invalidate();
      return true;
    } catch (e) {
      setError(failureText(e, t, t('access.error.save')));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { send, error, busy };
}

const STATUS_CHIP: Record<AccessPerson['status'], { key: string; tone: string }> = {
  allowed: { key: 'access.status.allowed', tone: 'good' },
  asked: { key: 'access.status.asked', tone: 'wait' },
  silent: { key: 'access.status.silent', tone: 'off' },
};

function PersonCard({ person: p, scope, data }: { person: AccessPerson; scope: AccessScope; data: AccessPeople }) {
  const { t, locale } = useI18n();
  const { send, error, busy } = useChange(scope, data);
  const [adding, setAdding] = useState(false);
  const [armed, setArmed] = useState(false);
  // With the team's start set, a row opens and closes; one that only follows it starts closed.
  const team = teamState(data.team) !== 'off';
  const follows = team && !!p.follows;
  const [opened, setOpened] = useState<boolean | null>(null);
  const open = !team || (opened ?? !follows);
  /** A row he acts in stays as he sees it: "Use team setting" on the last own row never shuts it. */
  const act = (c: AccessChange): Promise<boolean> => { if (team) setOpened(open); return send(c); };
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), DELETE_ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  const chip = follows ? { key: 'access.team.follows', tone: 'off' } : STATUS_CHIP[p.answers ?? p.status] ?? STATUS_CHIP.asked;
  const where = [p.seen[0], askedText(p, t, locale), p.otherTeam ? t('access.otherTeam') : '', t('access.since').replace('{day}', day(p.since, locale))].filter(Boolean).join(' · ');
  const forget = () => {
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    void act({ op: 'delete', person: p.id });
  };
  return (
    <li className="acc-person" data-testid={`acc-person-${p.id}`}>
      <RowHead icon={initials(p.label)} name={p.label} tag={t(`access.carrier.${p.carrier}`)} sub={where} chip={{ text: t(chip.key), tone: chip.tone }}
        {...(team ? { open, onToggle: () => setOpened(!open) } : {})} />
      {open && <>
      <DomainRows id={p.id} name={p.label} rows={p.now ?? p.domains} teamed={!!p.teammate && team} pins={!!p.teammate && !!data.team} disabled={busy}
        onSet={(domain, state) => void act({ op: 'domain', person: p.id, domain, state })} />
      {p.lines.length > 0 && (
        <>
          <p className="acc-sub-h">{t('access.ownWords')}</p>
          <ul className="acc-lines">
            {p.lines.map((l) => <LineRow key={l.id} line={l} disabled={busy} onRemove={() => void act({ op: 'remove-line', person: p.id, line: l.id })} />)}
          </ul>
        </>
      )}
      {adding ? (
        <AddLine busy={busy} onCancel={() => setAdding(false)} onSave={async (kind, text) => { if (await act({ op: 'add-line', person: p.id, kind, text })) setAdding(false); }} />
      ) : (
        <div className="acc-actions">
          <button type="button" className="acc-link" onClick={() => setAdding(true)} data-testid="acc-add-line">{t('access.addLine')}</button>
          <span className="acc-actions-end">
            {p.status === 'silent'
              ? <button type="button" className="acc-link" disabled={busy} onClick={() => void act({ op: 'status', person: p.id, status: 'asked' })}>{t(teamState(data.team) === 'on' && p.teammate ? 'access.answerAgain' : 'access.askAgain')}</button>
              : <button type="button" className="acc-link" disabled={busy} onClick={() => void act({ op: 'status', person: p.id, status: 'silent' })}>{t('access.silence')}</button>}
            <button type="button" className={`acc-link acc-link--danger${armed ? ' is-armed' : ''}`} disabled={busy} onClick={forget} data-testid="acc-forget">
              {armed ? t('access.forget.confirm') : t('access.forget')}
            </button>
          </span>
        </div>
      )}
      </>}
      {error && <p className="acc-error" role="alert">{error}</p>}
    </li>
  );
}

/** The head of a row of the page: who, in one line what matters, the state; a button when it opens. */
function RowHead({ icon, name, tag, sub, chip, open, onToggle }: { icon: ReactNode; name: string; tag?: string; sub: string; chip: { text: string; tone: string }; open?: boolean; onToggle?: () => void }) {
  const body = (
    <>
      <span className="acc-avatar" aria-hidden>{icon}</span>
      <span className="acc-person-text">
        <span className="acc-name">{name}{tag && <span className="acc-chip acc-chip--off">{tag}</span>}</span>
        <span className="acc-where">{sub}</span>
      </span>
      <span className={`acc-chip acc-chip--${chip.tone}`}>{chip.text}</span>
    </>
  );
  if (!onToggle) return <div className="acc-person-top">{body}</div>;
  return (
    <button type="button" className="acc-person-top acc-person-toggle" aria-expanded={!!open} onClick={onToggle}>
      {body}
      <svg className="acc-chevron" viewBox="0 0 16 16" width="16" height="16" aria-hidden><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  );
}

const FOLLOWERS_NAMED = 5;
const TEAM_TONE = { on: 'good', never: 'wait', off: 'off' } as const;

/** "Everyone in your Slack team": the start of the page's list, off until he sets a row. */
function TeamStart({ team, scope, data }: { team: AccessTeam; scope: AccessScope; data: AccessPeople }) {
  const { t, locale } = useI18n();
  const { send, error, busy } = useChange(scope, data);
  const state = teamState(team);
  const [opened, setOpened] = useState<boolean | null>(null);
  const open = opened ?? state !== 'off';
  const names = data.people.filter((p) => p.follows).map((p) => p.label.split(/\s+/)[0] || p.label);
  const named = names.length > FOLLOWERS_NAMED ? [...names.slice(0, FOLLOWERS_NAMED), t('access.team.more').replace('{n}', String(names.length - FOLLOWERS_NAMED))] : names;
  return (
    <div className="acc-person" data-testid={`acc-team-${scope}`}>
      <RowHead name={t('access.team.name')} sub={t(`access.team.${state}.note`)} chip={{ text: t(`access.team.${state}`), tone: TEAM_TONE[state] }}
        icon={<svg viewBox="0 0 20 20" width="18" height="18"><path d="M7.5 9.5a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5ZM2.5 16c0-2.6 2-4.25 5-4.25s5 1.65 5 4.25M13 4.4a2.6 2.6 0 0 1 0 4.8M14.5 12c1.9.5 3 1.9 3 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>}
        open={open} onToggle={() => setOpened(!open)} />
      {open && (
        <>
          <DomainRows id={team.id} name={t('access.team.name')} rows={team.domains} disabled={busy} onSet={(domain, choice) => { setOpened(true); void send({ op: 'domain', person: team.id, domain, state: choice }); }} />
          <p className="acc-where">{`${state !== 'off' && named.length ? `${t('access.team.followed').replace('{names}', andList(named, locale))} ` : ''}${t('access.team.wins')}`}</p>
        </>
      )}
      {error && <p className="acc-error" role="alert">{error}</p>}
    </div>
  );
}

/** One segmented choice per row (sub-domains indented), `grantRow` says which; under it where the
 *  choice comes from. `teamed`: the team's start reaches this person, so an own choice can go back to it;
 *  `pins`: a start can be set, so the choice a row shows already may be made this person's own. */
function DomainRows({ id, name: whose, rows, teamed = false, pins = false, disabled, onSet }: { id: string; name: string; rows: AccessPerson['now']; teamed?: boolean; pins?: boolean; disabled: boolean; onSet: (domain: GrantId, state: DomainState | 'follow') => void }) {
  const { t, locale } = useI18n();
  return (
    <>
      <p className="acc-sub-h">{t('access.domains.title')}</p>
      <ul className="acc-domains" data-testid={`acc-domains-${id}`}>
        {GRANT_ROWS.map((d) => {
          const entry = rows?.[d.id];
          const from = rowFrom(d.id, rows);
          const { options, state } = grantRow(d.id, rows);
          const name = t(`access.domain.${d.id}.name`);
          return (
            <li key={d.id} className={`acc-domain${d.parent ? ' acc-domain--sub' : ''}`} data-testid={`acc-domain-${d.id}`}>
              <span className="acc-domain-text">
                <span className="acc-domain-name">{name}</span>
                <span className="acc-domain-desc">{t(`access.domain.${d.id}.desc`)}</span>
                {from === 'team' && <span className="acc-domain-meta">{t('access.team.from')}</span>}
                {from === 'own' && entry && (entry.state !== 'ask' || pins) && <span className="acc-domain-meta">{t(`access.source.${entry.source}`).replace('{day}', day(entry.at, locale))}</span>}
                {from === 'own' && teamed && <button type="button" className="acc-link acc-link--small" disabled={disabled} aria-label={`${t('access.team.use')}: ${name}`} onClick={() => onSet(d.id, 'follow')} data-testid={`acc-follow-${d.id}`}>{t('access.team.use')}</button>}
              </span>
              <span className="acc-seg" role="radiogroup" aria-label={t('access.domains.choose').replace('{domain}', name).replace('{name}', whose)}>
                {options.map((s) => (
                  <button key={s} type="button" role="radio" aria-checked={state === s} disabled={disabled}
                    className={`acc-seg-btn is-${s}`} data-testid={`acc-domain-${d.id}-${s}`}
                    onClick={() => { if (state !== s || (pins && from !== 'own')) onSet(d.id, s); }}>
                    {t(d.id === 'all' && s === 'ask' ? 'access.domains.byDomain' : `access.domains.${s}`)}
                  </button>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function LineRow({ line, disabled, onRemove }: { line: AccessLine; disabled: boolean; onRemove: () => void }) {
  const { t, locale } = useI18n();
  // A line saved from a card can only be from before domains (cards no longer write lines).
  const meta = t(`access.source.${line.source}`).replace('{day}', day(line.at, locale)) + (line.source === 'card' ? ` · ${t('access.source.beforeDomains')}` : '');
  return (
    <li className={`acc-line acc-line--${line.kind}`}>
      <span className="acc-line-text">
        {line.kind === 'refusal' && <b className="acc-line-no">{t('access.notGiven')} </b>}
        <q>{line.text}</q>
        <span className="acc-line-meta">{meta}</span>
      </span>
      <button type="button" className="acc-icon-btn" disabled={disabled} onClick={onRemove} aria-label={t('access.removeLine').replace('{line}', line.text)}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      </button>
    </li>
  );
}

function AddLine({ busy, onSave, onCancel }: { busy: boolean; onSave: (kind: 'grant' | 'refusal', text: string) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<'grant' | 'refusal'>('grant');
  const [text, setText] = useState('');
  const submit = (e: FormEvent) => { e.preventDefault(); if (text.trim()) onSave(kind, text.trim()); };
  return (
    <form className="acc-add" onSubmit={submit}>
      <div className="acc-seg" role="radiogroup" aria-label={t('access.add.kind')}>
        {(['grant', 'refusal'] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className="acc-seg-btn" onClick={() => setKind(k)}>
            {t(`access.add.${k}`)}
          </button>
        ))}
      </div>
      <label className="acc-field-label" htmlFor="acc-add-text">{t(kind === 'grant' ? 'access.add.grantLabel' : 'access.add.refusalLabel')}</label>
      <input id="acc-add-text" className="acc-input" value={text} maxLength={300} autoFocus onChange={(e) => setText(e.target.value)}
        placeholder={t(kind === 'grant' ? 'access.add.grantPh' : 'access.add.refusalPh')} />
      <div className="acc-actions">
        <button type="button" className="acc-btn" onClick={onCancel}>{t('access.cancel')}</button>
        <button type="submit" className="acc-btn acc-btn--primary" disabled={busy || !text.trim()}>{t('access.save')}</button>
      </div>
    </form>
  );
}

/** The data tools: each server's tools, ticked by the owner; a server that did not list says so. */
function DataTools({ data }: { data: AccessPeople }) {
  const { t } = useI18n();
  const tools = useAccessTools();
  const { send, error, busy } = useChange('project', data);
  const ticked = new Set(data.tools);
  const listed = new Set((tools.data?.servers ?? []).flatMap((s) => (s.ok ? s.tools.map((x) => x.full) : [])));
  // A ticked tool missing from the listing stays visible, so it can be unticked; it is called
  // gone only when a finished listing says so (tickedToolState), never while it is unchecked.
  const orphanServers = tools.isSuccess ? tools.data?.servers : undefined;
  const orphans = data.tools.filter((x) => !listed.has(x)).map((full) => ({ full, state: tickedToolState(full, orphanServers) }));
  const toggle = (full: string, on: boolean) => {
    const next = on ? [...data.tools, full] : data.tools.filter((x) => x !== full);
    void send({ op: 'tools', tools: [...new Set(next)] });
  };
  const servers: ServerTools[] = tools.data?.servers ?? [];
  return (
    <section className="acc-section" aria-labelledby="acc-tools-h" data-testid="acc-tools">
      <h3 id="acc-tools-h" className="acc-section-title">{t('access.tools.title')}</h3>
      <p className="acc-hint">{t('access.tools.note')}</p>
      {tools.isLoading && <p className="acc-hint">{t('access.tools.loading')}</p>}
      {tools.isError && <p className="acc-error" role="alert">{t('access.tools.error')}</p>}
      {!tools.isLoading && !tools.isError && servers.length === 0 && orphans.length === 0 && <p className="acc-hint" data-testid="acc-tools-none">{t('access.tools.none')}</p>}
      <ul className="acc-tools">
        {servers.map((s) => (s.ok ? s.tools.map((x) => (
          <li key={x.full}>
            <label className="acc-tool">
              <input type="checkbox" className="acc-check" checked={ticked.has(x.full)} disabled={busy} onChange={(e) => toggle(x.full, e.target.checked)} />
              <span className="acc-tool-text">
                <span className="acc-tool-name">{s.server} · {x.name}</span>
                {x.description && <span className="acc-tool-desc">{x.description}</span>}
              </span>
            </label>
          </li>
        )) : (
          <li key={s.server} className="acc-tool acc-tool--failed" data-testid={`acc-tools-failed-${s.server}`}>
            <span className="acc-tool-name">{s.server}</span>
            <span className="acc-chip acc-chip--off">{t('access.tools.unlisted')}</span>
          </li>
        )))}
        {orphans.map(({ full, state }) => (
          <li key={full}>
            <label className="acc-tool" data-testid={`acc-tool-orphan-${state}`}>
              <input type="checkbox" className="acc-check" checked disabled={busy} onChange={() => toggle(full, false)} />
              <span className="acc-tool-text">
                <span className="acc-tool-name">{full.replace(/^mcp__/, '').replace('__', ' · ')}</span>
                <span className="acc-tool-desc">{t(`access.tools.${state}`)}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {error && <p className="acc-error" role="alert">{error}</p>}
    </section>
  );
}
