/**
 * The composer's model picker, as the owner approved it in prototype r29 (Track T W4): a rail of
 * tools, a search across every tool, one-line models with ⌘1-9, a Legacy group for models a
 * newer version has replaced, and an effort chip and an account chip under the list. A tool that cannot run says so
 * and offers "Sign in". Picking a model of ANOTHER tool opens a new chat there with a summary of
 * this one, after one confirm (the parent's `onCrossTool`).
 *
 * It replaces `ModelMenu` for every chat. A chat that cannot change tool (the Super Agent, an
 * agent's chat) passes `lock`: other tools stay on view but cannot be picked, and the line under
 * them offers a new chat there. The AI Team's temporary picker keeps `ModelMenu` (it passes a
 * head/foot of its own).
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useI18n } from '../../../../context/I18nContext';
import { effortLabel } from '../../../../lib/agentComposer';
import { OPENROUTER_RAIL, capacityFooter, findRuntimeTool, isDefaultTool, knownRuntimeTools, railOf, wireIdOf } from '../../../../lib/runtimeTools';
import { isPhoneSurface } from '../../../../lib/phoneSurface';
import type { AccountOption } from '../ComposerMenus';
import {
  activeRow, blockerFix, effortsFor, searchModels, shortcutFor, variantFor, variantMarked, variantOf,
  type PickerModel, type PickerTool, type PickerToolState,
} from './pickerModel';
import { CodexFix } from './CodexFix';
import { OpenRouterConnect, OpenRouterKeyField } from './OpenRouterConnect';
import './model-picker.css';

/** A Settings tab: Models, the default tool's Accounts, or another tool's (`accounts-<wire id>`). */
export type SettingsTarget = 'models' | 'accounts' | `accounts-${string}`;

/** The Accounts tab of a tool. */
export function accountsTarget(tool: PickerTool): SettingsTarget {
  return isDefaultTool(tool) ? 'accounts' : `accounts-${tool}`;
}

/**
 * Settings mode (the Settings window's model chip): the pick is a saved default, not this chat's
 * model. No "opens a new chat" note (a tool switch is just written), a locked tool's rail is
 * passive and says why, the effort list may be the job's own, and there is no account chip and
 * no "Models ›" (it is already Models).
 */
export interface PickerTarget {
  /** Tools this job cannot run on, with the one-line reason shown in their place. */
  lockedTools?: Partial<Record<PickerTool, string>>;
  /** The job's own effort levels (Sleep takes low, medium, high). Such a job sends no level to an
   *  OpenRouter model, so none is offered there. */
  efforts?: string[];
  /** The levels this job's setting can store: a model's other levels are not offered. */
  keeps?: readonly string[];
}

export interface ModelPickerProps {
  /** Rail order: Claude, then Codex (a tool the server does not offer is absent). */
  tools: PickerToolState[];
  currentTool: PickerTool;
  model: string;
  effort: string;
  onModelChange: (id: string) => void;
  onEffortChange: (level: string) => void;
  /** A model of another tool: the parent confirms, then opens the new chat there. */
  onCrossTool: (picked: PickerModel) => void;
  /** This chat stays on its tool: why, and the way to a new chat on another one. */
  lock?: { note: string; openLabel: string; onOpen?: (tool: PickerTool) => void };
  /** Tools this surface cannot run on, with the reason (their capability's `why`): shown in the
   *  rail, passive, never hidden (D16). The others stay pickable. */
  unavailable?: Partial<Record<PickerTool, string>>;
  /** This chat's tool's accounts; fewer than one draws no account chip. */
  accounts: AccountOption[];
  activeAccountId: string;
  onAccountChange?: (id: string) => void;
  /** The rail moved to another tool (the parent reads that tool's accounts). */
  onRailChange?: (tool: PickerTool) => void;
  /** The accounts of the tool the rail shows when it is not this chat's, and the one a new chat
   *  there starts on: the chip names THAT account, never this chat's (a Codex tab showing the
   *  Claude account read as if Codex had none). */
  railAccounts?: { accounts: AccountOption[]; startsId: string | null };
  /** The limit rule this chat's tool follows; `error` = the last change the server refused. */
  autoSwitch?: { enabled: boolean; onToggle: () => void; error?: string; /** The default tool's name when the switch is its (shared). */ shared?: string };
  /** "New chats: Opus · High": what a new chat starts with. */
  newChatsLine?: string;
  onSetDefault?: () => void;
  savedDefault?: boolean;
  onOpenSettings: (target: SettingsTarget) => void;
  close: () => void;
  target?: PickerTarget;
  /** The clock capacity marks are read against (tests). */
  now?: number;
}

/** The marks the app draws itself (it ships no vendor artwork), keyed by a tool's registry id
 *  (and the id stored data holds, so a mark is right before the route first answers). */
const MARKS: Record<string, () => ReactElement> = {
  claude: () => (
    <svg className="mp-mark mp-mark--claude" viewBox="0 0 24 24" aria-hidden>
      {[0, 30, 60, 90, 120, 150].map((a) => <line key={a} x1="12" y1="2.5" x2="12" y2="21.5" transform={`rotate(${a} 12 12)`} />)}
    </svg>
  ),
  gemini: () => (
    <svg className="mp-mark" viewBox="0 0 24 24" aria-hidden>
      <path d="M12 3.5 21 20.5h-4.6L12 12l-4.4 8.5H3z" />
    </svg>
  ),
  codex: () => (
    <svg className="mp-mark" viewBox="0 0 24 24" aria-hidden>
      {[0, 60, 120].map((a) => <ellipse key={a} cx="12" cy="12" rx="4.6" ry="9.5" transform={`rotate(${a} 12 12)`} />)}
    </svg>
  ),
};
MARKS.antigravity = MARKS.gemini!;
MARKS[OPENROUTER_RAIL] = () => (
  <svg className="mp-mark" viewBox="0 0 24 24" aria-hidden>
    <circle cx="6" cy="12" r="2.6" /><circle cx="18" cy="6" r="2.6" /><circle cx="18" cy="18" r="2.6" />
    <path d="M8.4 11 15.6 7M8.4 13l7.2 4" />
  </svg>
);

/** Each tool's mark in the rail. A stored id finds its tool's mark; a tool with none drawn here
 *  (a newly registered adapter) gets its label's first letter in a ring. */
export function ToolMark({ tool }: { tool: PickerTool }) {
  const rt = findRuntimeTool(tool || null, knownRuntimeTools());
  const own = MARKS[rt?.id ?? tool] ?? (rt ? MARKS[wireIdOf(rt)] : undefined);
  if (own) return own();
  const letter = (rt?.label || tool || '?').charAt(0).toUpperCase();
  return (
    <svg className="mp-mark" viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="9" fill="none" />
      <text x="12" y="16" textAnchor="middle" fontSize="11" stroke="none" fill="currentColor">{letter}</text>
    </svg>
  );
}

/** The rail's word for a tool that cannot run: what to do, in place of an unlabelled dot. */
function blockerWord(t: PickerToolState): string {
  if (t.blocker === 'not-installed') return 'chat.modelPicker.state.install';
  if (t.blocker === 'needs-node') return 'chat.modelPicker.state.update';
  if (t.blocker === 'needs-codex') return 'chat.modelPicker.state.install';
  if (t.blocker === 'no-key') return 'chat.modelPicker.state.addKey';
  return 'chat.modelPicker.state.signIn';
}

function blockerLine(t: PickerToolState): string {
  if (t.blocker === 'not-installed') return `${t.label} is not installed`;
  if (t.blocker === 'wont-start') return `${t.label} is installed but does not start`;
  if (t.blocker === 'outdated') return `${t.label} needs an update`;
  if (t.blocker === 'needs-node') return `${t.label} needs Node 22.16 or newer`;
  // OpenRouter models run on a helper the app installs once; it is never named (D6).
  if (t.blocker === 'needs-codex') return 'OpenRouter models need a one-time helper install';
  if (t.blocker === 'no-key') return 'OpenRouter needs your key to run its models';
  return `${t.label} is not signed in`;
}

export function ModelPicker(p: ModelPickerProps) {
  const { t: tx } = useI18n();
  // The rail this chat sits in: a Codex chat on an OpenRouter id is in OpenRouter's (D6).
  const cur = railOf(p.currentTool, p.model);
  const [rail, setRail] = useState<PickerTool>(cur);
  const [query, setQuery] = useState('');
  const own = p.tools.find((t) => t.tool === cur) ?? null;
  const running = own ? activeRow(own, p.model) : null;
  // A chat on an older version opens with its row on view.
  const [legacyOpen, setLegacyOpen] = useState(() => !!running && !!own?.legacy.includes(running));
  const [panel, setPanel] = useState<'' | 'effort' | 'account' | 'key'>('');
  // OpenRouter's "Connect a model" search, in place of the rail and list (drawing state 2).
  const [connecting, setConnecting] = useState(false);
  // The phone never connects a model or takes a key: those routes are the Mac's (route policy).
  const phone = isPhoneSurface();
  const tool = p.tools.find((t) => t.tool === rail) ?? null;
  // The running row is on view when the list opens, however far down Legacy it sits.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { listRef.current?.querySelector('.mp-row.is-active')?.scrollIntoView({ block: 'nearest' }); }, []);
  // Settings mode: a tool this job cannot run on says why; the job may carry its own effort levels.
  const toolLockedWhy = (t: PickerTool): string | undefined => p.target?.lockedTools?.[t] ?? p.unavailable?.[t];
  const ownEfforts = (own?.openRouter && p.target?.efforts ? [] : p.target?.efforts ?? (own ? effortsFor(own, p.model) : []))
    .filter((lvl) => !p.target?.keeps || p.target.keeps.includes(lvl));

  // A grouped row (one per model, its efforts as chips) sends the id of the chip picked; the chat's
  // effort is the one its current id carries.
  const now = p.now ?? Date.now();
  const runningVariant = running ? variantOf(running, p.model) : null;
  const curEffort = runningVariant?.effort || p.effort;
  const noteOf = (m: PickerModel): string | undefined => (m.variants
    ? (variantMarked(variantFor(m, curEffort, now), now) ? tx('runtime.capacity.note') : undefined)
    : m.note);
  const groupedFooter = ((): string | undefined => {
    for (const m of tool ? [...tool.current, ...tool.legacy] : []) {
      const v = m.variants ? variantFor(m, curEffort, now) : null;
      if (v && variantMarked(v, now)) return capacityFooter(m.label, v.until!, tx, now);
    }
    return undefined;
  })();
  const footer = groupedFooter ?? tool?.footer;

  const rows = useMemo<PickerModel[]>(() => {
    if (query.trim()) return searchModels(p.tools, query);
    if (!tool) return [];
    return legacyOpen ? [...tool.current, ...tool.legacy] : tool.current;
  }, [query, tool, legacyOpen, p.tools]);

  const locked = (m: PickerModel): boolean => !!p.lock && m.tool !== cur;
  const usable = (m: PickerModel): boolean => !locked(m) && !toolLockedWhy(m.tool) && (p.tools.find((t) => t.tool === m.tool)?.ready ?? false);
  const pick = (m: PickerModel): void => {
    if (!usable(m)) return;
    const id = m.variants ? variantFor(m, curEffort, now)?.id ?? m.id : m.id;
    if (m.tool === cur) p.onModelChange(id);
    else p.onCrossTool({ ...m, id });
    p.close();
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (!(e.metaKey || e.ctrlKey) || !/^[1-9]$/.test(e.key)) return;
    const m = rows[Number(e.key) - 1];
    if (m) { e.preventDefault(); pick(m); }
  };

  // The chip follows the rail: this chat's account on its own tool, else where a new chat starts.
  const ownChip = rail === cur;
  const chipAccounts = ownChip ? p.accounts : (p.railAccounts?.accounts ?? []);
  const chipActiveId = ownChip ? p.activeAccountId : (p.railAccounts?.startsId ?? chipAccounts[0]?.id ?? '');
  const active = chipAccounts.find((a) => a.id === chipActiveId) ?? null;
  const pct = (n: number | null): string => (n == null ? '—' : `${n}%`);
  const searching = !!query.trim();
  // "New chats: Opus · High": the value is what the eye looks for (r29).
  const at = p.newChatsLine?.indexOf(': ') ?? -1;
  const newChats = at > 0 ? [p.newChatsLine!.slice(0, at), p.newChatsLine!.slice(at + 2)] as const : null;
  // The tool the lock's line is about: the rail's, or in a search the first locked row's.
  const lockedTool = !p.lock ? null : searching
    ? p.tools.find((t) => rows.some((m) => m.tool === t.tool && locked(m))) ?? null
    : tool && tool.tool !== cur ? tool : null;
  const showLegacyRow = !searching && !!tool && tool.legacy.length > 0;

  const row = (m: PickerModel, i: number) => {
    const isActive = m === running;
    // A row has room for one thing at its end: a note ("şu an kapasite yok") takes the shortcut's place.
    const short = shortcutFor(i);
    const note = noteOf(m);
    return (
      <div key={`${m.tool}:${m.id}`} className={`mp-row${isActive ? ' is-active' : ''}${usable(m) ? '' : ' is-off'}`}>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={isActive}
          className="mp-row-pick"
          disabled={!usable(m)}
          onClick={() => pick(m)}
        >
          {searching && <span className="mp-row-icon"><ToolMark tool={m.tool} /></span>}
          <span className="mp-row-name">{m.label}</span>
          {note && <span className="mp-row-note" data-testid="model-picker-row-note">{note}</span>}
        </button>
        {short && !note && <kbd className="mp-kbd" title={tx('chat.modelPicker.shortcut').replace('{key}', short)}>{short}</kbd>}
        {isActive && <span className="mp-check" aria-hidden>✓</span>}
      </div>
    );
  };

  const effortChip = ownEfforts.length > 0 ? (
    <button type="button" className={`mp-chip${panel === 'effort' ? ' is-on' : ''}`} aria-expanded={panel === 'effort'} onClick={() => setPanel((x) => (x === 'effort' ? '' : 'effort'))}>
      <span className="mp-chip-label">Effort</span> {effortLabel(p.effort)}
    </button>
  ) : null;

  return (
    <div className="chat-cmp-modelmenu mp" role="menu" aria-label="Model and reasoning effort" onKeyDown={onKey} data-testid="model-picker">
      {connecting ? <OpenRouterConnect onBack={() => setConnecting(false)} /> : (
      <div className="mp-body">
        <nav className="mp-rail" aria-label="Tools">
          {p.tools.map((t) => (
            <button
              key={t.tool}
              type="button"
              className={`mp-tool${rail === t.tool ? ' is-on' : ''}${t.tool === cur ? ' is-current' : ''}`}
              aria-label={toolLockedWhy(t.tool) ? `${t.label} (${toolLockedWhy(t.tool)})` : t.ready ? t.label : `${t.label} (${blockerLine(t)})`}
              aria-disabled={toolLockedWhy(t.tool) ? true : undefined}
              title={toolLockedWhy(t.tool) ?? (t.ready ? t.label : blockerLine(t))}
              aria-pressed={rail === t.tool}
              data-tool={t.tool}
              onClick={() => { setRail(t.tool); p.onRailChange?.(t.tool); setQuery(''); setLegacyOpen(false); setPanel(''); }}
            >
              <ToolMark tool={t.tool} />
              <span className="mp-tool-name">{t.label}</span>
              {!t.ready && !toolLockedWhy(t.tool) && <span className="mp-tool-state">{tx(blockerWord(t))}</span>}
            </button>
          ))}
        </nav>
        <div className="mp-main">
          <label className="mp-search">
            <svg className="mp-search-icon" viewBox="0 0 16 16" aria-hidden><circle cx="7" cy="7" r="4.5" /><line x1="10.4" y1="10.4" x2="14" y2="14" /></svg>
            <input
              type="text"
              placeholder="Search models..."
              value={query}
              aria-label="Search models"
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </label>
          <div className="mp-list" ref={listRef}>
            {!searching && tool && toolLockedWhy(tool.tool) && (
              <p className="mp-note mp-note--warn" data-testid="model-picker-locked">{toolLockedWhy(tool.tool)}</p>
            )}
            {!searching && tool?.openRouter && tool.blocker === 'no-key' && !toolLockedWhy(tool.tool) && (phone
              ? <p className="mp-note mp-note--warn" data-testid="model-picker-signin">Add your OpenRouter key on your Mac</p>
              : <OpenRouterKeyField />)}
            {!searching && tool && !tool.ready && !toolLockedWhy(tool.tool) && !(tool.openRouter && tool.blocker === 'no-key') && (
              <p className="mp-note mp-note--warn" data-testid="model-picker-signin">
                {blockerLine(tool)}
                {!isDefaultTool(tool.tool) && blockerFix(tool.blocker, tool.tool) && <CodexFix fix={blockerFix(tool.blocker, tool.tool)!} {...(tool.openRouter ? { working: 'Installing the helper…' } : {})} />}
                {isDefaultTool(tool.tool) && tool.blocker === 'signed-out' && (
                  <> · <button type="button" className="mp-link" onClick={() => { p.onOpenSettings('accounts'); p.close(); }}>Sign in</button></>
                )}
              </p>
            )}
            {!p.target && !searching && tool && tool.ready && tool.tool !== cur && !p.lock && (
              <p className="mp-note">Opens a new {tool.label} chat with a summary of this one</p>
            )}
            {lockedTool && (
              <p className="mp-note" data-testid="model-picker-lock">
                {p.lock!.note}
                {lockedTool.ready && p.lock!.onOpen && (
                  <> <button type="button" className="mp-link" onClick={() => { p.lock!.onOpen!(lockedTool.tool); p.close(); }}>{p.lock!.openLabel.replace('{tool}', lockedTool.label)}</button></>
                )}
              </p>
            )}
            {searching && rows.length === 0 && <p className="mp-note">No model matches “{query.trim()}”.</p>}
            {rows.filter((m) => searching || !(tool && tool.legacy.includes(m))).map((m) => row(m, rows.indexOf(m)))}
            {showLegacyRow && (
              <button type="button" className="mp-legacy" aria-expanded={legacyOpen} onClick={() => setLegacyOpen((v) => !v)}>
                <span className="mp-legacy-text">
                  <span>Legacy models</span>
                  <span className="mp-legacy-count">{tool!.legacy.length} {tool!.legacy.length === 1 ? 'model' : 'models'}</span>
                </span>
                <span className="mp-chevron" aria-hidden>{legacyOpen ? '⌄' : '›'}</span>
              </button>
            )}
            {showLegacyRow && legacyOpen && tool!.legacy.map((m) => row(m, rows.indexOf(m)))}
            {!searching && tool?.openRouter && tool.ready && !phone && !toolLockedWhy(tool.tool) && (
              <button type="button" className="mp-row mp-or-add" data-testid="openrouter-add" onClick={() => setConnecting(true)}>
                <span className="mp-or-plus" aria-hidden>+</span><span>Connect a model</span>
              </button>
            )}
          </div>

          {!searching && running?.variants && tool?.tool === cur && (
            <div className="mp-efforts mp-variants" role="radiogroup" aria-label="Reasoning effort" data-testid="model-picker-variants">
              {running.variants.map((v) => {
                const marked = variantMarked(v, now);
                return (
                  <button
                    key={v.id}
                    type="button"
                    role="radio"
                    aria-checked={v.id === p.model}
                    className={`mp-effort${v.id === p.model ? ' is-on' : ''}${marked ? ' is-marked' : ''}`}
                    title={marked ? tx('runtime.capacity.note') : undefined}
                    data-variant={v.id}
                    onClick={() => p.onModelChange(v.id)}
                  >
                    {v.effort}
                  </button>
                );
              })}
            </div>
          )}
          {panel === 'effort' && ownEfforts.length > 0 && (
            <div className="mp-efforts" role="radiogroup" aria-label="Reasoning effort">
              {ownEfforts.map((lvl) => (
                <button key={lvl} type="button" role="radio" aria-checked={lvl === p.effort} className={`mp-effort${lvl === p.effort ? ' is-on' : ''}`} onClick={() => p.onEffortChange(lvl)}>
                  {effortLabel(lvl)}
                </button>
              ))}
            </div>
          )}
          {panel === 'account' && (
            <div className="mp-accounts" data-testid="model-picker-accounts">
              {chipAccounts.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`mp-acct${a.id === chipActiveId ? ' is-on' : ''}`}
                  disabled={!ownChip || !p.onAccountChange || a.id === chipActiveId}
                  onClick={() => { p.onAccountChange?.(a.id); p.close(); }}
                >
                  <span className="mp-acct-email">{a.email}</span>
                  <span className={`mp-acct-pct${(a.sessionPercent ?? 0) >= 80 ? ' is-warn' : ''}`}>{a.state === 'needs-relogin' ? 'Sign in' : pct(a.sessionPercent)}</span>
                  {a.id === chipActiveId && <span className="mp-check" aria-hidden>✓</span>}
                </button>
              ))}
              <div className="mp-acct-foot">
                {ownChip && p.autoSwitch && (
                  <label className="mp-switch">
                    <input type="checkbox" checked={p.autoSwitch.enabled} onChange={p.autoSwitch.onToggle} />
                    <span>Auto-switch near a limit{p.autoSwitch.shared ? ` ${tx('chat.autoSwitch.sharedNote').replace('{tool}', p.autoSwitch.shared)}` : ''}</span>
                  </label>
                )}
                {ownChip && p.autoSwitch?.error && <span className="mp-switch-error" role="alert" data-testid="model-picker-autoswitch-error">{p.autoSwitch.error}</span>}
                <button type="button" className="mp-link mp-link--quiet" onClick={() => { p.onOpenSettings(accountsTarget(rail)); p.close(); }}>Add ›</button>
              </div>
            </div>
          )}

          {panel === 'key' && tool?.openRouter && <OpenRouterKeyField replace />}
          {tool?.openRouter && !searching ? (
            <div className="mp-chips mp-or-chips">
              {rail === cur && effortChip}
              {/* Beside the effort chip the line is the short one: the row stays one line high. */}
              <span className="mp-or-line">{rail === cur && effortChip ? 'Pay per use on your key' : 'Pay per use on your OpenRouter key'}</span>
              {!phone && tool.blocker !== 'no-key' && (
                <button type="button" className="mp-link mp-link--quiet" aria-expanded={panel === 'key'} onClick={() => setPanel((x) => (x === 'key' ? '' : 'key'))}>Key ›</button>
              )}
            </div>
          ) : (
          <div className="mp-chips">
            {effortChip ?? <span />}
            {active && !p.target && !(ownChip && own?.openRouter) && (
              <button type="button" className={`mp-chip${panel === 'account' ? ' is-on' : ''}`} aria-expanded={panel === 'account'} onClick={() => setPanel((x) => (x === 'account' ? '' : 'account'))} data-testid="model-picker-account-chip">
                <span className={`mp-dot${active.state === 'ok' ? '' : ' is-warn'}`} title={tx(active.state === 'ok' ? 'chat.modelPicker.signedIn' : 'chat.modelPicker.needsSignIn')} />
                <span className="mp-chip-email">{active.email}</span>
                <span className="mp-chip-pct" title={tx('chat.modelPicker.sessionUsed')}>{pct(active.sessionPercent)}</span>
              </button>
            )}
          </div>
          )}
        </div>
      </div>
      )}
      {footer && !searching && !connecting && (
        <div className="mp-capacity-foot" data-testid="model-picker-capacity-foot">{footer}</div>
      )}
      {!p.target && (
        <div className="mp-foot">
          <span className="mp-foot-line">
            {newChats && <span>{newChats[0]}: <strong>{newChats[1]}</strong></span>}
            {p.onSetDefault && (
              <button type="button" className="mp-link mp-link--quiet" onClick={p.onSetDefault}>{p.savedDefault ? 'Saved as default' : 'Set as default'}</button>
            )}
          </span>
          <button type="button" className="mp-link mp-link--quiet" onClick={() => { p.onOpenSettings('models'); p.close(); }}>Models ›</button>
        </div>
      )}
    </div>
  );
}
