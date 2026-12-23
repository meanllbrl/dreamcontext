import type { ChatTool } from '../../../lib/chatToolBinding';
import type { PickerToolState } from './model-picker/pickerModel';
import { requestOpenStats } from '../../../lib/openStats';
import { memo, useId, useState, type ReactNode } from 'react';
import {
  CONTEXT_TIGHT_PCT,
  contextBands, bandEdgesOf,
  effortAt, effortIndex, effortLabel, fmtClock, fmtCost, fmtResetIn, fmtTokens, modelNoteFor, splitModels,
  type ModelConfig, type ModelOption, type UsageLimit,
} from '../../../lib/agentComposer';
import { DEFAULT_CHAT_MODE, chatModeRow, chatModeRows, type ChatMode } from '../../../lib/chatModes';
import { MENU_TRIGGER_ATTR } from './useAnchoredMenu';
import { MaturityTag } from '../../common/MaturityTag';
import { SleepyMascot } from '../SleepyMascot';
import { AgentAvatar } from '../../agents/AgentAvatar';

/**
 * The three panels behind the redesigned composer toolbar: mode+permission (left trigger),
 * model+effort (right trigger) and usage (the ring). Presentational only — every one of them
 * takes its state and its setters, holds nothing but local disclosure UI, and is mounted by
 * `Composer` under `useAnchoredMenu`'s one-open-at-a-time rule.
 *
 * They are absolutely-positioned children of `.chat-cmp`, not portaled `Popover`s: see
 * useAnchoredMenu.ts's header for why (full-card-width panels that line up with the composer's
 * own edges, the same trick `.chat-cmp-slash` uses to escape the card's `overflow: hidden`).
 */

// ── Mode + permission ────────────────────────────────────────────────────────────────

export type PermissionMode = 'auto' | 'bypass';

const Check = () => (
  <svg className="chat-cmp-pickrow-check" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
    <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * The bypass mark: a line bolt from the composer's icon set, drawn in `currentColor`.
 * Not the ⚡ emoji: WebKit paints the emoji in its own colour and ignores `color`, so the
 * warning ink the chip and the switch row ask for would never reach it.
 */
export function BoltMark({ className, size = 12 }: { className?: string; size?: number }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" aria-hidden focusable="false">
      <path d="M9.2 1.5 3.5 9h4l-.9 5.5L12.5 7h-4l.7-5.5Z" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
    </svg>
  );
}

/** The trigger's name for a chat bound to an agent (a chat saved before agents left the
 *  normal chat, or a member's own conversation): its face and title. */
export function AgentTriggerName({ slug, title, hasPhoto }: { slug: string; title: string; hasPhoto: boolean }) {
  return (
    <>
      <AgentAvatar slug={slug} title={title} hasPhoto={hasPhoto} size={16} of="agent" />
      <span className="chat-cmp-modeltrigger-model">{title}</span>
    </>
  );
}

/**
 * What a click on the Bypass switch will do, in words (plan D6). Every click also writes the
 * project default (`changeChatPermissionMode` → `writeChatPermissionMode`), so the note says
 * that too, unless the default already equals the target, in which case it says THAT instead.
 * Exported for the unit test, which pins every case.
 */
export function bypassNoteLines({ permission, projectPermission, bypassReloads }: {
  permission: PermissionMode;
  projectPermission?: PermissionMode;
  bypassReloads: boolean;
}): string[] {
  const target: PermissionMode = permission === 'bypass' ? 'auto' : 'bypass';
  // Absent = a unit render with no project value: state only what happens to this chat.
  // Equal to the target = the default is already there: the click leaves it alone.
  const writesDefault = projectPermission !== undefined && projectPermission !== target;
  const alreadyLine = projectPermission !== undefined && projectPermission === target
    ? (target === 'bypass' ? 'New chats already start in bypass.' : 'New chats already start without bypass.')
    : null;
  let first: string;
  if (permission === 'bypass') {
    first = writesDefault ? 'Turning it off applies now; new chats start without bypass.' : 'Turning it off applies now.';
  } else if (bypassReloads) {
    first = writesDefault ? 'Turning it on reloads this chat, and new chats start in bypass.' : 'Turning it on reloads this chat.';
  } else {
    first = writesDefault ? 'Turning it on applies now, and new chats start in bypass.' : 'Turning it on applies now.';
  }
  return alreadyLine ? [first, alreadyLine] : [first];
}

/** A trigger's small chevron: "tap to change it", quieter than the words beside it. */
export function Chevron() {
  return (
    <svg className="chat-cmp-ic chat-cmp-caret" viewBox="0 0 24 24" aria-hidden>
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

/** The leading mode + permission trigger. One word (owner, 2026-11-29): the mode's name, a
 *  bolt before it while THIS session runs in bypass. The version and the permission word live
 *  in the menu and the tooltip, not on the chip. */
export const ModeTrigger = memo(function ModeTrigger({ mode, agent, agentName, hasPhoto, permissionMode, memberLabel, open, onToggle, memoryVersion = 2 }: {
  mode: ChatMode;
  /** The project's memory (plan hafiza-v2-ayar): a V1 project names its modes' V1 brief versions.
   *  The caller reads it (Composer); absent = V2, the current rows. */
  memoryVersion?: 1 | 2;
  agent: string;
  agentName: string;
  hasPhoto: boolean;
  permissionMode: 'auto' | 'bypass';
  /** A member's chat: its autonomy label (MemberAutonomy) stands beside the chip, because this
   *  session's permission is not what the member runs under. */
  memberLabel?: ReactNode;
  open: boolean;
  onToggle: () => void;
}) {
  const modeRow = chatModeRow(mode, memoryVersion);
  // The bolt shows THIS session's permission, never the project default, and only where the
  // switch acts on the session: not on an agent or member chat (plan C2, C3).
  const bolt = permissionMode === 'bypass' && !agent && !memberLabel;
  const visible = agent
    ? `${agentName}${mode !== DEFAULT_CHAT_MODE ? ` · ${modeRow.name}` : ''}`
    : modeRow.name;
  const readout = `${visible}. ${agent ? `Agent ${agentName}, mode` : 'Mode'} ${modeRow.name} ${modeRow.version}${agent || memberLabel ? '' : `, permission ${permissionMode}`}`;
  return (
    <div className="chat-cmp-perm-wrap">
      <button
        type="button"
        {...{ [MENU_TRIGGER_ATTR]: '' }}
        className={`chat-cmp-modeltrigger chat-cmp-modetrigger${bolt ? ' is-bypass' : ''}`}
        onClick={onToggle}
        title={readout}
        aria-label={readout}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {/* A chat bound to an agent (saved before agents left the normal chat, or a member's
            own) leads with its face and name; the mode follows only when it is not Basic. */}
        {bolt && <BoltMark className="chat-cmp-modetrigger-bypass" />}
        {agent && <AgentTriggerName slug={agent} title={agentName} hasPhoto={hasPhoto} />}
        {(!agent || mode !== DEFAULT_CHAT_MODE) && (
          <span className="chat-cmp-modeltrigger-model">{agent ? `· ${modeRow.name}` : modeRow.name}</span>
        )}
        <Chevron />
      </button>
      {memberLabel}
    </div>
  );
});

/**
 * The mode menu: one list, the way Claude's model menu and Cursor's Agent menu read (owner,
 * 2026-11-29, direction A). Every row says what it does in one line; a check marks the chosen
 * one. Below the list, one switch: "Bypass permissions". Agents are not here: a member is
 * talked to on its own stage (the Team row), and every chat can still call approved agents as
 * sub-agents.
 */
export function ModeMenu({
  mode, onModeChange, permission, projectPermission, onPermissionChange, bypassReloads, hidePermission = false, close, memoryVersion = 2,
}: {
  mode: ChatMode;
  /** The project's memory (plan hafiza-v2-ayar): the rows show that memory's brief versions.
   *  The caller reads it (Composer); absent = V2, the current rows. */
  memoryVersion?: 1 | 2;
  onModeChange: (mode: ChatMode) => void;
  /** THIS SESSION's permission mode, not the remembered vault default — see Composer.tsx's
   *  prop doc. Rendered verbatim; a security indicator that can disagree with the running
   *  process is worse than none. */
  permission: PermissionMode;
  /** The PROJECT's remembered default — what a NEW chat in this project will open under. The
   *  switch's note uses it to say whether the click also changes that default. Optional: a
   *  caller with no project value gets a note about this chat only. */
  projectPermission?: PermissionMode;
  onPermissionChange: (mode: PermissionMode) => void;
  /** Turning bypass ON reloads the conversation (Claude: the CLI refuses a live switch into
   *  bypass, so the surface respawns with the draft kept). Codex and Antigravity switch live.
   *  The caller knows the tool, so it decides the copy. */
  bypassReloads: boolean;
  /** No permission control: a member or agent chat (its level is set in its own dialog, and
   *  the server ignores a switch there) or a peer card whose handler does nothing. */
  hidePermission?: boolean;
  close: () => void;
}) {
  const noteId = useId();
  const on = permission === 'bypass';
  const lines = bypassNoteLines({ permission, projectPermission, bypassReloads });
  return (
    <div className="chat-cmp-modemenu chat-cmp-modelmenu" role="menu" aria-label="Mode and permission">
      {/* One row per mode: face, name, the version of its brief, one line on what it does.
          A mode is a system-prompt append applied when the process starts, so switching
          restarts the conversation under the new brief; the transcript (`--resume`) and a
          half-typed draft (AgentSurface's `carryDraftInto`) survive, as each row's tooltip
          says. The list scrolls on a short window; the switch below stays pinned. */}
      <div className="chat-cmp-scroll chat-cmp-modemenu-scroll">
        <div className="chat-cmp-picklist">
          {chatModeRows(memoryVersion).map((row) => {
            const active = row.id === mode;
            return (
              <button
                key={row.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                disabled={row.disabled}
                title={active ? undefined : 'Switching reloads this conversation; the transcript and your draft are kept.'}
                className={`chat-cmp-pickrow is-mode${active ? ' is-active' : ''}`}
                onClick={() => { if (!active) onModeChange(row.id); close(); }}
              >
                <span className="chat-cmp-pickrow-face" aria-hidden>
                  <SleepyMascot size={28} mood="idle" compact mode={row.id} />
                </span>
                <span className="chat-cmp-pickrow-body">
                  <span className="chat-cmp-pickrow-line">
                    <span className="chat-cmp-pickrow-name">{row.name}</span>
                    <span className="chat-cmp-pickrow-version">{row.version}</span>
                    {/* `label`, so the chip is MUTED whichever field it came from: `badge` is a
                        mode you cannot pick, `maturity` one that is not finished, and neither
                        is a recommendation. chatModes.ts owns the distinction. */}
                    <MaturityTag label={row.badge ?? row.maturity} className="chat-cmp-badge" />
                  </span>
                  <span className="chat-cmp-pickrow-insight">{row.insight}</span>
                </span>
                <span className="chat-cmp-pickrow-checkslot" aria-hidden>{active && <Check />}</span>
              </button>
            );
          })}
        </div>
      </div>

      {!hidePermission && (
        <div className="chat-cmp-bypass">
          <div className="chat-cmp-menu-divider" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={on}
            aria-describedby={noteId}
            className={`chat-cmp-bypassrow${on ? ' is-on' : ''}`}
            onClick={() => { onPermissionChange(on ? 'auto' : 'bypass'); close(); }}
          >
            <BoltMark className="chat-cmp-bypassrow-bolt" />
            <span className="chat-cmp-bypassrow-label">Bypass permissions</span>
            <span className={`chat-cmp-micmenu-switch chat-cmp-bypassrow-switch${on ? ' is-on' : ''}`} aria-hidden />
          </button>
          {/* One wrapper carries the id, so both lines are read as the switch's description. */}
          <div id={noteId} className="chat-cmp-bypassnote">
            {lines.map((line) => <p key={line} className="chat-cmp-permnote">{line}</p>)}
          </div>
        </div>
      )}

      {/* NO "Set as default" here, deliberately (owner call). A permission default is
          remembered per project by the surface itself; a MODE is a per-session choice, and a
          menu offering to make "Develop" the default for every future chat would be offering
          to make a working style permanent from inside a five-second decision. */}
    </div>
  );
}

// ── Model + effort ───────────────────────────────────────────────────────────────────

function ModelRow({
  option, active, onSelect, isDefault = false,
}: {
  option: ModelOption;
  active: boolean;
  onSelect: () => void;
  /** This row is the agent's own default (AI Team's temporary picker), tagged as such. */
  isDefault?: boolean;
}) {
  const note = modelNoteFor(option.id);
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={active}
      className={`chat-cmp-modelrow${active ? ' is-active' : ''}`}
      onClick={onSelect}
    >
      <span className="chat-cmp-modelrow-head">
        <span className="chat-cmp-modelrow-name">{option.label}</span>
        {/* NOT a MaturityTag, deliberately: this badge says "Recommended" — it steers you
            TOWARD the row. A maturity chip makes the opposite claim ("not finished") and is
            muted for that reason, so routing this through it would both misname the thing
            and grey out the one word in the menu whose job is to stand out. It keeps
            `.chat-cmp-badge`'s accent rules, which now exist for this row alone. */}
        {note?.badge && <span className="chat-cmp-badge">{note.badge}</span>}
        {isDefault && <span className="chat-cmp-modelrow-default">Default</span>}
        {/* Price is the SERVER's number (one table, the same one the cost estimate charges
            with). A server that can't price this id simply omits it and the row carries its
            name and sentence alone — never "$undefined/M". */}
        {option.priceIn != null && (
          <span className="chat-cmp-modelrow-meta">${option.priceIn}/M in</span>
        )}
      </span>
      {note && <span className="chat-cmp-modelrow-insight">{note.insight}</span>}
    </button>
  );
}

/** What the r29 picker draws for an ordinary chat (Track T W4): every tool's models, and how to
 *  open a chat on another tool. Absent = the plain menu below (AI Team, Super Agent). */
export interface ToolPick {
  current: ChatTool;
  tools: PickerToolState[];
  onPick: (tool: ChatTool, model: string) => void;
  /** This chat cannot change tool (the Super Agent, an agent's chat): the other tools stay on
   *  view, unpickable, with this line and a way to a new chat there. */
  lock?: { note: string; openLabel: string };
  /** Tools this chat's surface cannot run on, with the reason from their capabilities: passive
   *  in the rail and saying why, never hidden (D16). Every other tool stays pickable. */
  unavailable?: Partial<Record<string, string>>;
}

export function ModelMenu({
  config, model, effort, onModelChange, onEffortChange, onSetDefault, savedDefault, close,
  head, foot, defaultId, defaultLine,
}: {
  config: ModelConfig;
  model: string;
  effort: string;
  onModelChange: (id: string) => void;
  onEffortChange: (level: string) => void;
  /**
   * Persist THIS model + effort as the default for future chats. OPTIONAL, and the footer is
   * not rendered at all without it — deliberately, because the alternative is a button that
   * flips to "Saved as default" having saved nothing. An absent control is honest; a control
   * that reports a write it did not make is not.
   */
  onSetDefault?: () => void;
  savedDefault: boolean;
  close: () => void;
  /** Drawn above the model list (AI Team: whose default this is). */
  head?: ReactNode;
  /** Replaces the set-default footer (AI Team: "Temporary · Back to default"). */
  foot?: ReactNode;
  /** The model the row list tags "Default". */
  defaultId?: string;
  /** The new shell (W2-C): what new chats start with now, beside "Set as default". */
  defaultLine?: string;
}) {
  const [otherOpen, setOtherOpen] = useState(false);
  const { primary, other } = splitModels(config, model);
  const efforts = config.efforts;
  const index = effortIndex(efforts, effort);

  return (
    <div className="chat-cmp-modelmenu" role="menu" aria-label="Model and reasoning effort">
      {head}
      <span className="chat-cmp-grouplabel">Model</span>
      <div className="chat-cmp-scroll">
        {primary.map((m) => (
          <ModelRow
            key={m.id}
            option={m}
            active={m.id === model}
            isDefault={m.id === defaultId}
            onSelect={() => { onModelChange(m.id); close(); }}
          />
        ))}
        {other.length > 0 && (
          <button
            type="button"
            className="chat-cmp-disclosure"
            aria-expanded={otherOpen}
            onClick={() => setOtherOpen((v) => !v)}
          >
            <span>Other models</span>
            <span className="chat-cmp-disclosure-caret" aria-hidden>{otherOpen ? '▴' : '▾'}</span>
          </button>
        )}
        {otherOpen && other.map((m) => (
          <ModelRow
            key={m.id}
            option={m}
            active={m.id === model}
            isDefault={m.id === defaultId}
            onSelect={() => { onModelChange(m.id); close(); }}
          />
        ))}
      </div>

      {efforts.length > 0 && (
        <>
          <div className="chat-cmp-menu-divider" />
          <div className="chat-cmp-effort-head">
            <span className="chat-cmp-grouplabel">Reasoning effort</span>
            {/* `effortLabel(effort)` — the REAL string, not `efforts[index]`. An unrecognised
                level parks the thumb at 0 (see effortIndex) and this line still reads what is
                actually running. */}
            <span className="chat-cmp-effort-value">{effortLabel(effort)}</span>
          </div>
          <input
            type="range"
            className="chat-cmp-effort-slider"
            min={0}
            max={efforts.length - 1}
            step={1}
            value={index}
            aria-label="Reasoning effort"
            aria-valuetext={effortLabel(effort)}
            onChange={(e) => onEffortChange(effortAt(efforts, Number(e.target.value)))}
          />
          <div className="chat-cmp-effort-ticks" aria-hidden>
            {efforts.map((lvl, i) => (
              <span key={lvl} className={i === index ? 'is-active' : ''}>{effortLabel(lvl)}</span>
            ))}
          </div>
        </>
      )}

      {/* KEPT here (owner call), unlike the mode menu's: model and effort are a cost/quality
          preference that genuinely is the same in every new chat, and re-picking it at every
          spawn is the friction this button removes. */}
      {foot && <div className="chat-cmp-menu-foot">{foot}</div>}
      {!foot && onSetDefault && (
        <div className="chat-cmp-menu-foot">
          {defaultLine && <span className="chat-cmp-default-now" data-testid="composer-default-line">{defaultLine}</span>}
          <button type="button" className="chat-cmp-setdefault" onClick={onSetDefault}>
            {savedDefault ? 'Saved as default' : 'Set as default'}
          </button>
        </div>
      )}
    </div>
  );
}

// ── Usage ────────────────────────────────────────────────────────────────────────────

/** One connected account, as the picker draws it. */
export interface AccountOption {
  id: string;
  email: string;
  organizationName: string;
  preferred: boolean;
  state: 'ok' | 'needs-relogin' | 'other-account';
  /** On `other-account`: whose credential its folder holds now. */
  signedInAs?: string;
  /** 0-100, or null when nothing is cached for this account yet. */
  sessionPercent: number | null;
  /** The account has no 5-hour window (its usage data says so): the row shows the week. */
  noSessionWindow?: boolean;
  /** 0-100, read only when `noSessionWindow`. */
  weeklyPercent?: number | null;
}

export function UsageMenu({
  limits, staleAsOf, costUsd, accounts = [], activeAccountId = '', onAccountChange,
  contextHandoff, onContextHandoffChange,
}: {
  /** Already filtered by `usageLimits`: a cap with no readable source, a stale cache or a
   *  rolled-over window is simply ABSENT from this array. This component draws one bar per
   *  entry and has no empty state of its own — that is how "show what's found, hide what
   *  isn't" is enforced structurally rather than by a chain of conditionals here. */
  limits: UsageLimit[];
  staleAsOf: number | null;
  costUsd: number | null;
  /**
   * The connected accounts. EMPTY on a machine with fewer than two, and the picker then draws
   * NOTHING — a single-account user never learns this menu grew a section.
   *
   * It lives HERE rather than as a fourth composer chip because an account IS a usage
   * question: this menu already draws the windows that decide which account can serve a turn,
   * so the choice belongs beside the numbers behind it.
   */
  accounts?: AccountOption[];
  activeAccountId?: string;
  /** Absent ⇒ read-only rows. Present ⇒ picking one RESPAWNS the conversation at the turn
   *  boundary; the row says so, because a picker that silently does nothing is not acceptable
   *  and one that silently restarts is worse. */
  onAccountChange?: (accountId: string) => void;
  /** This pane's context-handoff toggle as the SERVER has it. Absent ⇒ the switch row is
   *  not drawn at all (an unpinned pane has no tab file to hold a toggle), and the context
   *  bar renders exactly as it did before the feature. */
  contextHandoff?: { enabled: boolean; nudgeAt: number; hardAt: number; remindEvery: number };
  onContextHandoffChange?: (enabled: boolean) => void;
}) {
  const [acctOpen, setAcctOpen] = useState(false);
  const now = Date.now();
  // The context reading and the account windows answer DIFFERENT questions — "is this
  // conversation full?" versus "is this account spent?" — so they stop being one
  // undifferentiated stack of identical bars. The split is also what lets the context
  // block stay PINNED while everything under it scrolls (see the panel's max-height):
  // the reading you opened the panel for can never be the part that falls off-screen.
  const context = limits.find((l) => l.key === 'context');
  const windows = limits.filter((l) => l.key !== 'context');

  return (
    <div className="chat-cmp-usagemenu" role="menu" aria-label="Session usage">
      {context && (() => {
        // The handoff threshold, as a fraction of the window. Present only when the pane
        // has handoff ON (usageLimits() drops it otherwise).
        const handoffAt = context.detail?.handoffAt;
        // null = nobody knows this model's window: the tokens alone, no bar and no percentage.
        const limit = context.detail?.limit ?? null;
        return (
          <div className="chat-cmp-usageblock is-lead">
            <div className="chat-cmp-usagerow">
              <span className="chat-cmp-usagerow-title">{context.title}</span>
              <span className="chat-cmp-usagerow-value">{limit === null ? fmtTokens(context.detail?.used ?? 0) : `${Math.round(context.percent)}%`}</span>
            </div>
            {/* The same three bands the composer's gauge draws, laid flat. One reading, one
                language: the gauge says how many bands are lit, this says where inside them
                you are — and neither can invent a tone the other doesn't have, because both
                read `contextBands()`. Each segment is as wide as its share of the window, so
                the seams ARE the pane's ladder marks (300k and 650k, or a Super child's own rungs
                via `bandEdgesOf`) and no separate tick is needed for them. */}
            {limit !== null && <div className="chat-cmp-bandbar">
              {(context.detail ? contextBands(context.detail.used, limit, bandEdgesOf(contextHandoff, limit)) : []).map((band) => {
                const share = (band.to - band.from) / (limit || 1);
                const tickAt = handoffAt && handoffAt > band.from && handoffAt < band.to
                  ? ((handoffAt - band.from) / (band.to - band.from)) * 100
                  : null;
                return (
                  <div key={band.key} className="chat-cmp-bandseg" style={{ flexGrow: share }}>
                    <span
                      className="chat-cmp-bandseg-fill"
                      data-band={band.key}
                      style={{ width: `${band.frac * 100}%` }}
                    />
                    {tickAt !== null && (
                      <span className="chat-cmp-bandseg-mark" style={{ left: `${tickAt}%` }} />
                    )}
                  </div>
                );
              })}
            </div>}
            {limit === null && <div className="chat-cmp-usagemeta"><span>tokens used · window size unknown</span></div>}
            {context.detail && limit !== null && (
              // The threshold NUMBER is deliberately absent here. It was being said three
              // times inside 40px — meta line, switch label, explanatory note — and a
              // value repeated three times is not emphasis, it is noise. The bar's tick
              // says WHERE the threshold is, the switch label below says WHAT it is, and
              // this line is left to say the one thing neither of them can: the count.
              <div className="chat-cmp-usagemeta">
                <span>{fmtTokens(context.detail.used)} / {fmtTokens(limit)}</span>
                <span>{fmtTokens(Math.max(0, limit - context.detail.used))} free</span>
              </div>
            )}
            {/* The switch sits UNDER the bar it changes — the setting is about this number,
                and putting it anywhere else would make the reader hunt for what the
                marker means. */}
            {/* A car's ECO badge, not a settings toggle: the pill IS the control, it lights
                when the mode is on, and it says what it does in one line rather than in a
                paragraph underneath. The glyph never travels alone — a state with no
                universal symbol needs its word beside it. */}
            {contextHandoff && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={contextHandoff.enabled}
                className="chat-cmp-eco"
                data-on={contextHandoff.enabled ? '' : undefined}
                title={`ECO mode — past ${fmtTokens(contextHandoff.nudgeAt)} the agent is told to write its state into the task and continue in a fresh session unless it has a reason not to. Past ${fmtTokens(contextHandoff.hardAt)} it is told to hand off, and to tell you if it decides otherwise. It decides; ECO is what asks.`}
                disabled={!onContextHandoffChange}
                onClick={() => onContextHandoffChange?.(!contextHandoff.enabled)}
              >
                <svg className="chat-cmp-eco-glyph" viewBox="0 0 24 24" aria-hidden>
                  <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10Z" />
                  <path d="M2 21c0-3 1.9-5.4 5.1-6C9.5 14.5 12 13 13 12" />
                </svg>
                <span className="chat-cmp-eco-name">ECO</span>
                <span className="chat-cmp-eco-meaning">
                  {/* Two verbs, two numbers — the lamp has to carry the ESCALATION, not
                      just a threshold. The old wording ("hands off at 200k") stated as
                      fact something the agent may decline, so the owner read a promise
                      and watched it never happen. */}
                  {contextHandoff.enabled
                    ? `asks at ${fmtTokens(contextHandoff.nudgeAt)} · insists at ${fmtTokens(contextHandoff.hardAt)}`
                    : 'off'}
                </span>
              </button>
            )}
          </div>
        );
      })()}

      {/* Everything below the headline scrolls. Without this the panel simply grew past the
          window and the overflow was CLIPPED — no scrollbar, no affordance, the footer cut
          through the middle of a sentence. It grows upward out of the composer, so the part
          that leaves the screen is the top: the context reading itself. */}
      <div className="chat-cmp-scroll">
        {windows.length > 0 && (
          <div className="chat-cmp-usageblock">
            <span className="chat-cmp-grouplabel">
              Rate limits
              {staleAsOf != null && <span className="chat-cmp-groupnote"> · as of {fmtClock(staleAsOf)}</span>}
            </span>
            {windows.map((l) => {
              // One meaning of "running out" for the whole product: the same threshold the
              // composer's ring and the /compact offer already use. A 22% window and a 95%
              // window were drawing the identical bar in the identical colour — the reading
              // you actually need to act on looked exactly like the one you don't.
              const tight = l.percent >= CONTEXT_TIGHT_PCT;
              return (
                // Two lines, not four: the window's name and when it rolls over are the
                // SAME fact ("this cap, this long"), so they share a line and the bar
                // carries the rest.
                <div key={l.key} className="chat-cmp-windowrow">
                  <div className="chat-cmp-usagerow">
                    <span className="chat-cmp-windowrow-title">
                      <span className="chat-cmp-windowrow-lead">{l.title}</span>
                      {l.resetsAt != null && (
                        <>{' '}<span className="chat-cmp-windowrow-reset">· resets {fmtResetIn(l.resetsAt, now)}</span></>
                      )}
                    </span>
                    <span className="chat-cmp-usagerow-value is-sm" data-tight={tight ? '' : undefined}>
                      {Math.round(l.percent)}%
                    </span>
                  </div>
                  <div className="chat-cmp-usagebar">
                    <span
                      className="chat-cmp-usagebar-fill"
                      data-tight={tight ? '' : undefined}
                      style={{ width: `${Math.min(100, l.percent)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <button type="button" className="chat-cmp-usagedetails" onClick={requestOpenStats} data-testid="usage-details">Usage details ›</button>

        {accounts.length > 1 && (() => {
          const active = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
          const row = (a: AccountOption, isActive: boolean) => {
            const broken = a.state === 'needs-relogin';
            // Its folder is signed in as SOMEONE ELSE: a chat there bills that other account.
            const elsewhere = a.state === 'other-account';
            // No 5-hour window on this account: the week is the only limit, so it is the number.
            const shown = a.noSessionWindow ? (a.weeklyPercent ?? null) : a.sessionPercent;
            const tight = shown !== null && shown >= CONTEXT_TIGHT_PCT;
            return (
              <span className="chat-cmp-acct-line">
                <span className="chat-cmp-acct-name">{a.email || a.id}</span>
                <span className="chat-cmp-acct-meta" data-warn={broken || elsewhere ? '' : undefined} data-tight={tight ? '' : undefined}>
                  {broken ? 'sign in again' : elsewhere ? 'other account' : shown === null ? '—' : `${Math.round(shown)}%${a.noSessionWindow ? ' weekly' : ''}`}
                </span>
                {isActive && <span className="chat-cmp-acct-caret" aria-hidden>▾</span>}
              </span>
            );
          };
          return (
            // Closed by default: four addresses stacked open were the tallest thing in a
            // panel that exists to show three numbers, and only one of them is the answer to
            // "which account am I on". The others are a click away, which is the right price
            // for something you change rarely.
            <div className="chat-cmp-acctwrap">
              <button
                type="button"
                className="chat-cmp-acct is-head"
                aria-expanded={acctOpen}
                aria-haspopup="true"
                disabled={!onAccountChange}
                title={active.organizationName || active.email || active.id}
                onClick={() => setAcctOpen((v) => !v)}
              >
                {row(active, true)}
              </button>
              {acctOpen && (
                <div className="chat-cmp-acctlist" role="group" aria-label="Switch account">
                  {/* The consequence is stated where the choice is made, not above a list you
                      may never open. */}
                  <span className="chat-cmp-acct-note">Restarts this chat</span>
                  {accounts.filter((a) => a.id !== active.id).map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={false}
                      className="chat-cmp-acct"
                      disabled={!onAccountChange || a.state === 'needs-relogin' || a.state === 'other-account'}
                      title={a.state === 'needs-relogin'
                        ? `${a.email || a.id} — signed out, sign in again from Settings`
                        : a.state === 'other-account'
                          ? `${a.email || a.id} — its folder is signed in as ${a.signedInAs || 'a different account'}, so a chat there would bill that account`
                        : `${a.organizationName || a.email || a.id}${a.preferred ? ' · preferred account' : ''}`}
                      onClick={() => { setAcctOpen(false); onAccountChange?.(a.id); }}
                    >
                      {row(a, false)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })()}

        {costUsd != null && (
          <div className="chat-cmp-usageblock chat-cmp-usagefoot">
            <div className="chat-cmp-usagerow" title="Estimated cost at public API rates. A Max/Pro plan is flat-rate, so this is a what-if.">
              <span className="chat-cmp-windowrow-title">
                <span className="chat-cmp-windowrow-lead">Est. cost</span>
                {' '}<span className="chat-cmp-windowrow-reset">· API rates</span>
              </span>
              <span className="chat-cmp-usagerow-value is-sm">{fmtCost(costUsd)}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
