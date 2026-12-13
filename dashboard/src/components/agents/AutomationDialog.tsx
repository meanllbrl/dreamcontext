import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rowOf, useTelegramStatus } from '../../api/telegram';
import { TelegramBindSheet } from '../telegram/TelegramBindSheet';
import { useRoutineTargets } from '../../api/slack';
import { routinePlaces, type OtherPlaceState } from '../../lib/routinePlaces';
import type { AutomationDraft, AutomationMode, AutomationSummary, Weekday } from '../../hooks/useAutomations';
import {
  useAutomation,
  useCreateAgent,
  useDeleteAgent,
  useUpdateAgent,
  useUploadAgentPhoto,
} from '../../hooks/useAutomations';
import { findAgent, useAgents } from '../../hooks/useAgents';
import { useAgentModelConfig, useAgentTools, useRuntimeTools, useToolAccounts, type AgentToolInfo } from '../../hooks/useAgentCapabilities';
import { servedModelChoices } from '../../lib/agentComposer';
import { defaultToolId, isDefaultTool, sameTool, toolLabel, type RuntimeTool } from '../../lib/runtimeTools';
import { runsSurface } from '../../hooks/usePickerTools';
import { RequestError } from '../../api/client';
import { requestOpenAgents } from '../../lib/openAgents';
import { useI18n } from '../../context/I18nContext';
import { PHOTO_PRESETS, renderPreset } from '../../lib/agentPhotoPresets';
import {
  DELETE_ARM_MS,
  deleteAction,
  initialSlotRows,
  nameFromDescription,
  newSlotRow,
  shouldPrefill,
  slotFromRow,
  slotsFromRows,
  timeFromDescription,
  withCadence,
  type SlotCadence,
  type SlotRow,
} from '../../lib/agentDraft';
import { formatSchedule } from '../../../../src/lib/automations/schedule.js';
import { AgentAvatar, initialsFor } from './AgentAvatar';
import './AutomationDialog.css';

/** English fallbacks of a ticked place not drawn as a choice (automations.where.<state>). */
const OTHER_PLACE_EN: Record<OtherPlaceState, string> = {
  unchecked: 'A place that could not be checked right now',
  otherBot: 'A Telegram group of another bot; this routine cannot post there',
  goneGroup: 'A Telegram group the bot left',
  goneChannel: 'A Slack channel the app left',
};

/** The model list the composer offers, mirrored (the dashboard has no import
 *  path into the CLI's model registry). A closed dropdown, not a chip rail —
 *  K92: this is a VALUE axis, it does not change the shape of the form below
 *  it, so it must not cost a row of height that grows as the dialog narrows. */
const MODELS = ['opus', 'sonnet', 'fable', 'haiku'] as const;
const EFFORTS = ['low', 'medium', 'high'] as const;
/** What a Claude alias reads as on Codex: its account's own default. */
const CODEX_DEFAULT = '';

/**
 * The tools this dialog pins an account for: the run goes out on the picked account, '' = per
 * run (Track T W4, `automations/codex-account.ts`). Any other tool sends '' and its own pick
 * decides. A tool joins here when this dialog draws its account select.
 */
export const PINNED_ACCOUNT_TOOLS: readonly string[] = ['codex'];
export const pinsAccount = (tool: string): boolean => PINNED_ACCOUNT_TOOLS.includes(tool);

export interface AutomationToolOption { value: string; label: string; disabled: boolean }

/**
 * The Tool select's options, as data (plan gemini-esitlik W3): the default tool first, then every
 * tool `/api/agent/tools` lists whose `automation` capability (`/api/agent-runtime/tools`) is
 * declared and not `no`, by its registry label, disabled with "(sign in first)" while not ready.
 * Values are wire ids (a stored `antigravity` selects the Gemini row). Before the tool list
 * arrives only the default tool is offered, plus the automation's own stored tool so an edit
 * never shows a value its select lacks.
 */
export function automationToolOptions(current: string, agentTools: readonly AgentToolInfo[] | undefined, runtime: readonly RuntimeTool[]): AutomationToolOption[] {
  const out: AutomationToolOption[] = [{ value: defaultToolId(runtime), label: toolLabel('', runtime), disabled: false }];
  const row = (tool: string, info: AgentToolInfo | undefined): AutomationToolOption => {
    const name = toolLabel(tool, runtime);
    return { value: tool, label: info?.ready ? name : `${name} (sign in first)`, disabled: !info?.ready };
  };
  for (const x of agentTools ?? []) {
    if (isDefaultTool(x.tool, runtime) || !runsSurface(x.tool, 'automation', runtime)) continue;
    out.push(row(x.tool, x));
  }
  if (current && !isDefaultTool(current, runtime) && !out.some((o) => sameTool(o.value, current, runtime))) {
    out.push(row(current, (agentTools ?? []).find((x) => sameTool(x.tool, current, runtime))));
  }
  return out;
}

/** Day chips, in the order a week is read. Short labels so seven fit one row
 *  at every dialog width. */
const DAYS: { key: Weekday; label: string }[] = [
  { key: 'mon', label: 'Mo' },
  { key: 'tue', label: 'Tu' },
  { key: 'wed', label: 'We' },
  { key: 'thu', label: 'Th' },
  { key: 'fri', label: 'Fr' },
  { key: 'sat', label: 'Sa' },
  { key: 'sun', label: 'Su' },
];

/** The cadence a row can take — a closed dropdown (K92: it is a value on the
 *  row, and every choice keeps the row one line high). */
const CADENCES: { key: SlotCadence; label: string }[] = [
  { key: 'weekly', label: 'Every week' },
  { key: 'weeks', label: 'Every few weeks' },
  { key: 'monthdays', label: 'Days of the month' },
  { key: 'nth', label: 'A weekday of the month' },
  { key: 'cron', label: 'Cron' },
];

/**
 * One "when" row: cadence, its inputs, a time, and Remove when there is more
 * than one. Stateless — the dialog owns the rows, so the summary sentence and
 * the Save gate read the same list this draws.
 */
export function SlotRowEditor({
  row,
  index,
  canRemove,
  onChange,
  onRemove,
  onTimeTouched,
}: {
  row: SlotRow;
  index: number;
  canRemove: boolean;
  onChange: (next: SlotRow) => void;
  onRemove: () => void;
  onTimeTouched: () => void;
}) {
  const set = (patch: Partial<SlotRow>) => onChange({ ...row, ...patch });
  const parsed = slotFromRow(row);
  const weekly = row.cadence === 'weekly' || row.cadence === 'weeks';
  const n = index + 1;
  return (
    <div className="agent-slot">
      <div className="agent-sched-row">
        <select
          className="agent-select agent-cadence"
          value={row.cadence}
          onChange={(e) => onChange(withCadence(row, e.target.value as SlotCadence, new Date()))}
          aria-label={`How time ${n} repeats`}
        >
          {CADENCES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
        {row.cadence === 'weeks' && (
          <span className="agent-inline">
            every
            <input
              className="agent-input agent-num"
              type="number"
              min={2}
              max={52}
              value={row.everyWeeks}
              onChange={(e) => set({ everyWeeks: Number(e.target.value) })}
              aria-label={`Weeks between fires, time ${n}`}
            />
            weeks, from
            <input
              className="agent-input agent-date"
              type="date"
              value={row.anchor}
              onChange={(e) => set({ anchor: e.target.value })}
              aria-label={`A day in the first week time ${n} fires`}
            />
          </span>
        )}
        {row.cadence === 'monthdays' && (
          <input
            className="agent-input agent-slot-text"
            value={row.monthText}
            onChange={(e) => set({ monthText: e.target.value })}
            placeholder="1, 15, last"
            aria-label={`Days of the month, time ${n}`}
          />
        )}
        {row.cadence === 'nth' && (
          <input
            className="agent-input agent-slot-text"
            value={row.nthText}
            onChange={(e) => set({ nthText: e.target.value })}
            placeholder="1st mon, last fri"
            aria-label={`Weekday of the month, time ${n}`}
          />
        )}
        {row.cadence === 'cron' && (
          <input
            className="agent-input agent-slot-text agent-slot-cron"
            value={row.cron}
            onChange={(e) => set({ cron: e.target.value })}
            placeholder="30 9 * * 1"
            aria-label={`Cron expression, time ${n} (minute hour day month weekday, local time)`}
          />
        )}
        {row.cadence !== 'cron' && (
          <input
            className="agent-input agent-time"
            type="time"
            value={row.at}
            onChange={(e) => { onTimeTouched(); set({ at: e.target.value }); }}
            aria-label={`Time of day, time ${n}`}
          />
        )}
        {canRemove && (
          <button type="button" className="agent-btn agent-slot-remove" onClick={onRemove} aria-label={`Remove time ${n}`}>
            Remove
          </button>
        )}
      </div>
      {weekly && (
        <div className="agent-chips agent-slot-days">
          {DAYS.map((d) => (
            <button
              key={d.key}
              type="button"
              className={`agent-chip agent-chip--day${row.days.includes(d.key) ? ' agent-chip--on' : ''}`}
              onClick={() => set({ days: row.days.includes(d.key) ? row.days.filter((x) => x !== d.key) : [...row.days, d.key] })}
              aria-pressed={row.days.includes(d.key)}
            >
              {d.label}
            </button>
          ))}
        </div>
      )}
      {'error' in parsed && <p className="agent-slot-error">{parsed.error}</p>}
    </div>
  );
}

/**
 * The picker's "describe a new one here" choice: the legacy self-contained create, where the
 * automation carries its own prompt and the server keeps it as an implicit agent. Not a slug
 * (a slug is lowercase words and dashes), so it can never collide with a real agent.
 */
export const OWN_AGENT = '__own__';

/**
 * What a create opens WITH: one of the first run's starter agents (C9). Name, prompt, mode and
 * schedule arrive filled in; the owner reads them, changes what they like, and approves.
 */
export interface AutomationDialogInitial {
  title: string;
  description: string;
  mode: AutomationMode;
  days?: Weekday[];
  at?: string;
  /** The home board, when the create starts from a whiteboard ("New agent" on its canvas).
   *  Sent with the create and never shown as a field: the board the dialog was opened on IS
   *  the answer, and an edit never changes it. */
  whiteboard?: string;
  /** A member's stage makes a routine FOR that member (plan r4 R3.1): the picker is hidden and
   *  the create is bound to it; the server still refuses one the member is not approved for. */
  agent?: string;
}

/**
 * New automation / Edit automation.
 *
 * ONE dialog for both, because they are the same form with two verbs — a
 * separate Edit dialog is how the two drift until a field exists in one and
 * not the other. `automation === null` is create; anything else is edit.
 *
 * A CREATE PICKS AN AGENT. An agent is who does the work (its own page holds its
 * name, face, prompt and model); an automation is when it runs and what it is
 * asked to do there (`job`). So a create with an agent picked shows only Name,
 * Job and the schedule, and sends `agent` + `job`; the server refuses with 409
 * `agent_unapproved` while that agent is not approved here for conversation,
 * and the refusal is shown in place with a way to that agent's profile. The
 * picker's last choice, "a new agent, described here" (`OWN_AGENT`), keeps the
 * self-contained form a starter or a whiteboard opens with; a create started
 * from a whiteboard never shows the picker at all (its home board is the
 * answer). An EDIT is the form it always was, for legacy and bound alike.
 *
 * Larkspur rules this implements, and where:
 *  - K2  — every field is one 40px row, and Name · Model · Effort share a
 *          single row rather than stacking three.
 *  - K5  — the notes are 14px body size and one sentence, with the load-
 *          bearing words semibold. No 11px grey footnotes.
 *  - K8  — the accent appears on exactly three things: the primary button, an
 *          on switch, and the focus ring. A selected chip and a selected tab
 *          are a NEUTRAL surface with a strong border, never a tinted fill.
 *  - K15 — labels are sentence case at 14px semibold. No uppercase, no icons
 *          standing in for headings.
 *  - K18 — the schedule/on-call reveal animates height + opacity over 220ms
 *          in, 180ms out, and collapses to a plain fade under
 *          `prefers-reduced-motion`.
 *  - K92 — Model and Effort are closed dropdowns (values); mode and days are
 *          chips (they change what the form shows).
 */

/** The slug a new agent will most likely get from its name (the server's own rule: lowercase,
 *  accents dropped, runs of other characters to one dash), so the create preview shows the figure
 *  it will wear. A taken pair still moves it to the next free one when it is created. */
function previewSlug(title: string): string {
  return title.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'new-agent';
}

export function AutomationDialog({
  automation: agent,
  onClose,
  onToast,
  onCreated,
  initial,
  noDelete,
}: {
  /** null ⇒ create. */
  automation: AutomationSummary | null;
  onClose: () => void;
  onToast: (msg: string) => void;
  /** Fired after a CREATE lands (never after an edit), so the surface that
   *  opened this can show the owner the automation they just made rather than
   *  leaving them where they were. */
  onCreated?: (slug: string) => void;
  /** A create's starting values (a starter). Ignored on an edit. */
  initial?: AutomationDialogInitial;
  /** No "Delete automation": the automation is a member's own manifest, deleted only through the member's delete. */
  noDelete?: boolean;
}) {
  const { t } = useI18n();
  const tx = (key: string, fallback: string) => (t(key) === key ? fallback : t(key));
  const editing = agent !== null;
  const start = editing ? undefined : initial;

  /** Only a plain create picks an agent: an edit keeps what it runs as, and a whiteboard's
   *  create makes that board's own agent. */
  const preset = !editing ? start?.agent : undefined;
  const pickable = !editing && !start?.whiteboard && !preset;
  const rosterQ = useAgents({ enabled: pickable || !!preset });
  // Only agents this machine owns take a routine (B1-4: a routine is a write to its agent).
  const roster = useMemo(() => ({ ...rosterQ, data: rosterQ.data?.filter((a) => !a.readOnly) }), [rosterQ]);
  // A starter arrives with its own description, so it opens on the self-contained form.
  const [choice, setChoice] = useState<string>(preset ?? (start ? OWN_AGENT : ''));
  const bound = (pickable || !!preset) && choice !== OWN_AGENT;
  const pickedAgent = bound ? findAgent(roster.data, choice) : null;
  /** The agent the server just refused (409 `agent_unapproved`), so the notice can stay up
   *  even when the roster still says otherwise. Cleared by picking again. */
  const [refusedSlug, setRefusedSlug] = useState<string | null>(null);
  const [job, setJob] = useState('');
  // Nothing to pick from: the only way forward in the dialog is the self-contained form.
  useEffect(() => {
    if (pickable && roster.isSuccess && (roster.data ?? []).length === 0 && choice === '') setChoice(OWN_AGENT);
  }, [pickable, roster.isSuccess, roster.data, choice]);
  const unapprovedAgent = bound && choice
    ? (pickedAgent && !pickedAgent.approvedForChat) || refusedSlug === choice
      ? { slug: choice, title: pickedAgent?.title ?? choice }
      : null
    : null;

  const [title, setTitle] = useState(agent?.title ?? start?.title ?? '');
  // NEVER seeded from `agent.description` on an edit. That field is the list's 600-character
  // PREVIEW of the prompt, and seeding the field with it made "Save and re-approve" write the
  // preview back as the prompt: a 7,000-character manifest cut mid-word and approved as such
  // (2026-09-30, `tarif-korpus-haftalik`). An edit reads the manifest's full prompt from the
  // detail route and cannot be saved until it has.
  const [prompt, setPrompt] = useState(editing ? '' : start?.description ?? '');
  const detail = useAutomation(editing ? agent.slug : null, { fresh: true });
  // Fetched after THIS dialog mounted, never a cached copy: a manifest edited on disk since the
  // last read would otherwise be overwritten with the older prompt on save.
  const fullPrompt = detail.isFetchedAfterMount ? detail.data?.automation.prompt : undefined;
  const promptSeeded = useRef(!editing);
  useEffect(() => {
    if (promptSeeded.current || fullPrompt === undefined) return;
    promptSeeded.current = true;
    setPrompt(fullPrompt);
  }, [fullPrompt]);
  const promptReady = !editing || promptSeeded.current || fullPrompt !== undefined;
  // An edited automation that picks an agent edits its Job here (its identity is the agent's,
  // edited on the AI Team page). Seeded from the same fresh read as the prompt, and sent only
  // when it changed, so a save that never touched it never rewrites the section.
  const fullJob = detail.isFetchedAfterMount ? detail.data?.automation.job ?? '' : undefined;
  const editsJob = editing && fullJob !== undefined
    && ((!!agent.agent && agent.agent !== agent.slug) || fullJob.trim() !== '');
  const jobSeed = useRef<string | null>(null);
  useEffect(() => {
    if (!editing || jobSeed.current !== null || fullJob === undefined) return;
    jobSeed.current = fullJob;
    setJob(fullJob);
  }, [editing, fullJob]);
  // "Telegram'a da gelsin" (super-rutin AC1-AC2): an edit of his own automation only, seeded from
  // the same fresh read and sent only when he changed it. Failures reach Telegram either way.
  const fullReply = detail.isFetchedAfterMount ? detail.data?.automation.reply ?? '' : undefined;
  const superTarget = detail.data?.automation.target === 'super';
  const replySeed = useRef<boolean | null>(null);
  const [tgReply, setTgReply] = useState(false);
  useEffect(() => {
    if (!editing || replySeed.current !== null || fullReply === undefined) return;
    replySeed.current = fullReply === 'telegram';
    setTgReply(fullReply === 'telegram');
  }, [editing, fullReply]);
  const tgStatus = useTelegramStatus({ enabled: editing });
  const superBotBound = rowOf(tgStatus.data, 'super')?.state === 'active';
  const [bindSuper, setBindSuper] = useState(false);
  // "Where should the result go?" (slack-izin-profili C5, drawing 6): the groups and channels the
  // ok summary is also posted to. Edit only, seeded from the same fresh read, sent only when changed.
  // A Super routine's places too (slack-uye-botlari C5): the Super sends its result there once per
  // fire through `automations post`; its reply stays the Super schedule's own (no My Telegram row).
  const fullPost = detail.isFetchedAfterMount ? detail.data?.automation.post ?? [] : undefined;
  const postSeed = useRef<string[] | null>(null);
  const [post, setPost] = useState<string[]>([]);
  useEffect(() => {
    if (!editing || postSeed.current !== null || fullPost === undefined) return;
    postSeed.current = fullPost;
    setPost(fullPost);
  }, [editing, fullPost]);
  const placesOn = editing && postSeed.current !== null;
  // The plain routine's and the Super's places are the Super app's channels (the server's default).
  const places = useRoutineTargets(placesOn, 'super');
  const member = agent?.agent && agent.agent !== agent.slug ? agent.agent : null;
  // The routine's bot (as the server picks it): its member's own when bound, else the Super's;
  // null while a member routine's Telegram status is not in (its groups are not drawn yet).
  const routineBot = !member ? 'super' : tgStatus.isSuccess ? (rowOf(tgStatus.data, member) ? member : 'super') : null;
  const where = routinePlaces(post, places.isSuccess ? places.data : undefined, routineBot);
  const postChanged = postSeed.current !== null
    && (post.length !== postSeed.current.length || post.some((p, i) => p !== postSeed.current![i]));
  const togglePost = (entry: string, on: boolean) =>
    setPost((cur) => (on ? (cur.includes(entry) ? cur : [...cur, entry]) : cur.filter((p) => p !== entry)));
  const [mode, setMode] = useState<AutomationMode>(agent?.mode ?? start?.mode ?? 'sched');
  const [rows, setRows] = useState<SlotRow[]>(() =>
    initialSlotRows(agent?.schedule?.slots, agent ? undefined : start, new Date()));
  const [model, setModel] = useState(agent?.model ?? 'opus');
  // `agent.tool` is a wire id (string): a stored `antigravity` is the Gemini row.
  const [tool, setTool] = useState<string>(() => agent?.tool || defaultToolId());
  const [account, setAccount] = useState(agent?.account ?? '');
  // A home board's read denies stay on Claude (Track T W4), and a Codex run cannot hold them.
  const hasBoard = !!(start?.whiteboard || agent?.whiteboard);
  const tools = useAgentTools().data;
  const runtime = useRuntimeTools().data ?? [];
  const onDefault = isDefaultTool(tool, runtime);
  const toolOptions = automationToolOptions(tool, tools, runtime);
  // D11: the default tool's choices are the served list (the constant is first paint only); a saved model stays.
  const claudeModels = servedModelChoices(useAgentModelConfig().data, MODELS, onDefault ? model : '');
  // The model list is the picked tool's own; a default-tool model never goes to another vendor.
  const toolInfo = onDefault ? undefined : tools?.find((t) => sameTool(t.tool, tool, runtime));
  const pinned = pinsAccount(tool);
  const toolAccounts = useToolAccounts(tool, pinned).data?.accounts ?? [];
  const pickTool = (next: string) => {
    setTool(next);
    setAccount('');
    setModel(isDefaultTool(next, runtime) ? 'opus' : CODEX_DEFAULT);
  };
  const [effort, setEffort] = useState<string>(agent?.effort ?? 'medium');

  /** The photo bytes waiting to be uploaded once the slug exists, and a local
   *  object URL to preview them. `null` on an edit means "leave the existing
   *  photo alone" — not "clear it". */
  const [pendingPhoto, setPendingPhoto] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [pickedPreset, setPickedPreset] = useState<number | null>(null);

  /**
   * Has the owner touched Name (or the time) themselves?
   *
   * The dialog pre-fills both from the plain-language description ONCE, then
   * stops — the task's "pre-filled from it once, never overwritten after the
   * owner edits". A field that keeps re-deriving itself is a field that eats
   * what you typed the moment you go back to fix a typo in the description.
   */
  // A starter's name and time were chosen for it, so they count as the owner's: editing its
  // description must not rename it to the description's first clause. An empty starting name
  // (the whiteboard's "New agent") was chosen by nobody, so Name still follows the description.
  const titleTouched = useRef(editing || !!start?.title.trim());
  const atTouched = useRef(editing || !!start?.at);

  const [armedDelete, setArmedDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createAgent = useCreateAgent();
  const updateAgent = useUpdateAgent();
  const deleteAgent = useDeleteAgent();
  const uploadPhoto = useUploadAgentPhoto();
  const busy = createAgent.isPending || updateAgent.isPending || uploadPhoto.isPending || deleteAgent.isPending;

  const fileRef = useRef<HTMLInputElement>(null);

  // A primed Delete disarms itself — an armed destructive button must never
  // outlive the glance that armed it.
  useEffect(() => {
    if (!armedDelete) return;
    const t = setTimeout(() => setArmedDelete(false), DELETE_ARM_MS);
    return () => clearTimeout(t);
  }, [armedDelete]);

  // Object URLs are revoked on replacement and on unmount — a dialog opened
  // and closed a dozen times must not leak a dozen blobs.
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const initials = initialsFor(title || 'New agent');

  const setPhotoBlob = useCallback((blob: Blob, presetId: number | null) => {
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(blob);
    });
    setPendingPhoto(blob);
    setPickedPreset(presetId);
  }, []);

  /**
   * Derive Name and time from the description — but only for fields the owner
   * has not taken over, and only while creating. See `titleTouched`.
   */
  const handleDescription = (value: string) => {
    setPrompt(value);
    prefillFrom(value);
  };

  /** The Job is the bound form's description: it names the automation and finds its time the
   *  same way, under the same touched rules. */
  const handleJob = (value: string) => {
    setJob(value);
    prefillFrom(value);
  };

  const prefillFrom = (value: string) => {
    if (shouldPrefill({ touched: atTouched.current, editing })) {
      const found = timeFromDescription(value);
      if (found) setRows((cur) => cur.map((r, i) => (i === 0 ? { ...r, at: found } : r)));
    }
    if (shouldPrefill({ touched: titleTouched.current, editing })) {
      setTitle(nameFromDescription(value));
    }
  };

  const pickFile = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Pick a PNG, JPEG, GIF or WebP image.');
      return;
    }
    setError(null);
    setPhotoBlob(file, null);
  };

  const pickPreset = (id: number) => {
    const preset = PHOTO_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    void renderPreset(preset, initials)
      .then((blob) => { setError(null); setPhotoBlob(blob, id); })
      .catch((err: Error) => setError(err.message));
  };

  /** Every row as a slot — the one list the summary, the Save gate and the
   *  draft all read, validated by the backend's own `parseSlot`. */
  const parsedSlots = useMemo(() => slotsFromRows(rows), [rows]);

  /** The one 14px sentence under the form — K5. Says what will actually
   *  happen, including that nothing runs until it is approved here. */
  const summary = useMemo(() => {
    const name = title.trim() || 'this agent';
    if (bound) {
      const when = 'error' in parsedSlots ? 'at no valid time yet' : formatSchedule({ slots: parsedSlots.slots });
      return pickedAgent ? (
        <>
          Runs <b>{when}</b> as <b>{pickedAgent.title}</b>, and is approved on this Mac the moment you save.
        </>
      ) : <>Pick the agent this automation runs as.</>;
    }
    if (mode === 'call') {
      return (
        <>
          Runs only when you call it, as <b>{model}</b> at <b>{effort}</b> effort, and is approved on this Mac
          the moment you save.
        </>
      );
    }
    const when = 'error' in parsedSlots ? 'at no valid time yet' : formatSchedule({ slots: parsedSlots.slots });
    return (
      <>
        Runs <b>{when}</b> as <b>{model}</b> at <b>{effort}</b> effort, and nothing fires
        until {name} is approved on this Mac.
      </>
    );
  }, [bound, pickedAgent, mode, parsedSlots, model, effort, title]);

  const canSave = bound
    // A bound create: an agent that may speak here, a name, and a valid schedule. The agent's
    // prompt is its own, so there is no prompt to wait for.
    ? !!pickedAgent && pickedAgent.approvedForChat
      && title.trim().length > 0
      && !('error' in parsedSlots)
    : promptReady
      && title.trim().length > 0
      && prompt.trim().length > 0
      && (mode === 'call' || !('error' in parsedSlots));

  const draft: AutomationDraft = bound
    // Identity fields are the agent's (edited on the AI Team page), so none travel here; a bound
    // automation always runs on a schedule (an agent you only call IS the agent).
    ? {
      title: title.trim(),
      agent: choice,
      job: job.trim(),
      mode: 'sched',
      ...(!('error' in parsedSlots) ? { slots: parsedSlots.slots } : {}),
    }
    : {
      title: title.trim(),
      prompt: prompt.trim(),
      mode,
      ...(mode === 'sched' && !('error' in parsedSlots) ? { slots: parsedSlots.slots } : {}),
      model,
      tool,
      account: pinsAccount(tool) ? account : '',
      effort: effort as AutomationDraft['effort'],
      // Edit only: a changed Job ('' removes it). The server re-approves the edit like any other.
      ...(editsJob && job.trim() !== (jobSeed.current ?? '').trim() ? { job: job.trim() } : {}),
      // Edit only: his tick changed (his save on this page is the consent it needs).
      ...(editing && replySeed.current !== null && tgReply !== replySeed.current ? { reply: tgReply ? 'telegram' as const : 'mac' as const } : {}),
      // Edit only: his ticks of groups and channels changed (a new one goes with the owner key).
      ...(placesOn && mode === 'sched' && postChanged ? { post } : {}),
      // Create only: `start` is undefined on an edit, and the server never moves a home board.
      ...(start?.whiteboard ? { whiteboard: start.whiteboard } : {}),
    };

  /** A create refusal that names the agent, not the form: shown in place with a way to it. */
  const onCreateError = (err: unknown) => {
    if (bound && err instanceof RequestError && err.code === 'agent_unapproved') {
      setRefusedSlug(choice);
      void roster.refetch();
      return;
    }
    setError((err as Error).message);
  };

  /** Leave for the Agents page (its create flow, or one agent's profile). The dialog closes so
   *  the page that opens is not sitting under a scrim. */
  const openAgents = (focus: { slug?: string; create?: boolean }) => {
    requestOpenAgents(focus);
    onClose();
  };

  /**
   * Save, then upload the photo.
   *
   * Strictly in that order and never the reverse: the photo is stored as
   * `<slug>.<ext>`, and on a create the slug does not exist until the manifest
   * does. A photo failure is reported but does NOT undo the save — an agent
   * with initials is a working agent, and rolling back a manifest the owner
   * just wrote because a picture would not encode is the wrong trade.
   */
  const save = () => {
    if (!canSave || busy) return;
    setError(null);
    const done = (saved: AutomationSummary, msg: string) => {
      onToast(msg);
      if (!editing) onCreated?.(saved.slug);
      onClose();
    };
    const savedMsg = (saved: AutomationSummary) =>
      editing ? `${saved.title}: saved and re-approved on this Mac.` : `${saved.title} joined your ${start?.whiteboard ? 'agents' : 'automations'}.`;

    const afterSave = (saved: AutomationSummary) => {
      if (!pendingPhoto) {
        done(saved, savedMsg(saved));
        return;
      }
      uploadPhoto.mutate({ slug: saved.slug, bytes: pendingPhoto }, {
        onSuccess: () => done(saved, savedMsg(saved)),
        // The agent IS saved — only its picture is not. Saying so and moving
        // on beats rolling back a manifest the owner just wrote.
        onError: (err) => done(saved, `${saved.title} was saved, but the photo did not upload. ${(err as Error).message}`),
      });
    };

    if (editing && agent) {
      // His save is his approval (nothing made on this Mac asks): no confirm step.
      updateAgent.mutate({ slug: agent.slug, draft }, {
        onSuccess: afterSave,
        onError: (err) => setError((err as Error).message),
      });
    } else {
      createAgent.mutate(draft, {
        onSuccess: afterSave,
        onError: onCreateError,
      });
    }
  };

  const remove = () => {
    if (!agent || busy) return;
    if (deleteAction(armedDelete) === 'arm') { setArmedDelete(true); return; }
    deleteAgent.mutate(agent.slug, {
      onSuccess: () => { onToast(`${agent.title} was deleted.`); onClose(); },
      onError: (err) => { setArmedDelete(false); setError((err as Error).message); },
    });
  };

  /** A bound automation always runs on a schedule, so its form never shows the on-call pane
   *  (an agent you only call is the agent itself, made on the AI Team page). */
  const shownMode: AutomationMode = bound ? 'sched' : mode;
  const heading = editing
    ? `Edit ${agent?.title}`
    : start?.whiteboard ? t('automations.newAgent') : tx('automations.new', 'New automation');
  /** The agent an edited automation runs as, when that is not the automation itself (an
   *  unsplit file, or an older backend that sends no `agent`). */
  const runsAs = agent?.agent && agent.agent !== agent.slug
    ? { slug: agent.agent, title: agent.agentTitle ?? agent.agent }
    : null;

  return (
    <div className="agent-scrim" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="agent-modal" role="dialog" aria-modal="true" aria-label={heading}>
        {/* K1: one title. The verb lives on the primary button, not in a
            second heading repeating it. */}
        <h2 className="agent-modal-title">{heading}</h2>

        {pickable && (
          <div className="agent-field">
            <span className="agent-label" id="automation-agent-label">{t('automations.pickAgent')}</span>
            <div className="automation-agent-row">
              {pickedAgent && (
                <AgentAvatar
                  slug={pickedAgent.slug}
                  title={pickedAgent.title}
                  hasPhoto={pickedAgent.hasPhoto}
                  size={40}
                  of="agent"
                />
              )}
              <select
                className="agent-select automation-agent-select"
                value={choice}
                onChange={(e) => { setChoice(e.target.value); setRefusedSlug(null); setError(null); }}
                aria-labelledby="automation-agent-label"
                autoFocus
              >
                <option value="" disabled>{t('automations.pickAgentPlaceholder')}</option>
                {(roster.data ?? []).map((a) => (
                  /* The approval state rides on the option itself: a native select draws no
                     badges, and a choice that cannot be saved must say so before it is picked. */
                  <option key={a.slug} value={a.slug}>
                    {a.approvedForChat ? a.title : `${a.title} · ${t('agents.picker.unapproved')}`}
                  </option>
                ))}
                <option value={OWN_AGENT}>{tx('automations.pickAgentOwn', 'A new agent, described here')}</option>
              </select>
              <button type="button" className="agent-btn" onClick={() => openAgents({ create: true })}>
                {t('automations.newAgent')}
              </button>
            </div>
            <span className="agent-note">
              {roster.isSuccess && (roster.data ?? []).length === 0 ? t('automations.pickAgentNone') : t('automations.pickAgentHint')}
            </span>
            {unapprovedAgent && (
              /* The 409 `agent_unapproved`, in place: what is wrong and the one way to fix it. */
              <p className="automation-agent-refused" role="alert">
                <span>{t('automations.agentUnapproved').replace('{name}', unapprovedAgent.title)}</span>
                <button
                  type="button"
                  className="automation-agent-link"
                  onClick={() => openAgents({ slug: unapprovedAgent.slug })}
                >
                  {t('automations.openAgent').replace('{name}', unapprovedAgent.title)}
                </button>
              </p>
            )}
          </div>
        )}

        {editing && runsAs && (
          /* A bound automation's identity is its agent's: say whose, and how to get there. */
          <p className="agent-note automation-runs-as">
            <AgentAvatar slug={runsAs.slug} title={runsAs.title} hasPhoto={!!agent?.hasPhoto} size={20} of="agent" />
            <span>{t('automations.runsAs').replace('{name}', runsAs.title)}</span>
            <button type="button" className="automation-agent-link" onClick={() => openAgents({ slug: runsAs.slug })}>
              {t('automations.openAgent').replace('{name}', runsAs.title)}
            </button>
          </p>
        )}

        {bound ? (
          <>
            <label className="agent-field">
              <span className="agent-label">Name</span>
              <input
                className="agent-input"
                value={title}
                onChange={(e) => { titleTouched.current = true; setTitle(e.target.value); }}
                placeholder="Daily insight digest"
              />
            </label>
            <label className="agent-field">
              <span className="agent-label">{t('automations.job')}</span>
              <textarea
                className="agent-textarea"
                value={job}
                onChange={(e) => handleJob(e.target.value)}
                placeholder={t('automations.jobPlaceholder')}
              />
              <span className="agent-note">{t('automations.jobHint')}</span>
            </label>
          </>
        ) : (
        <>
        <div className="agent-photo-row">
          {preview
            ? <span className="agent-av agent-photo-preview"><img src={preview} alt="" /></span>
            : <AgentAvatar slug={agent?.slug ?? previewSlug(title)} title={title || 'New agent'} hasPhoto={!!agent?.hasPhoto} size={56} />}
          <div className="agent-photo-side">
            <div className="agent-photo-controls">
              <button type="button" className="agent-btn" onClick={() => fileRef.current?.click()}>Upload photo</button>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                hidden
                onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ''; }}
              />
              <span className="agent-presets">
                {PHOTO_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`agent-preset${pickedPreset === p.id ? ' agent-preset--on' : ''}`}
                    style={{ background: p.bg, color: p.fg }}
                    onClick={() => pickPreset(p.id)}
                    aria-label={`Preset photo ${p.id + 1}`}
                    aria-pressed={pickedPreset === p.id}
                  >
                    {initials}
                  </button>
                ))}
              </span>
            </div>
            <p className="agent-note">The photo is how you recognise this agent in the list.</p>
          </div>
        </div>

        <label className="agent-field">
          <span className="agent-label">Describe it in plain language</span>
          <textarea
            className="agent-textarea"
            value={prompt}
            onChange={(e) => handleDescription(e.target.value)}
            readOnly={!promptReady}
            placeholder={promptReady
              ? "Her sabah 09:00'da dünkü PostHog insight'larını oku, 3 maddelik özet çıkar; düşüş varsa nedenini araştır."
              : detail.isError ? 'The prompt could not be read, so this agent cannot be saved from here.' : 'Reading the prompt…'}
            autoFocus={!editing && !pickable}
          />
          <span className="agent-note">This becomes the prompt the run actually sends.</span>
        </label>

        {editsJob && (
          <label className="agent-field">
            <span className="agent-label">{t('automations.job')}</span>
            <textarea
              className="agent-textarea"
              value={job}
              onChange={(e) => setJob(e.target.value)}
              placeholder={t('automations.jobPlaceholder')}
            />
            <span className="agent-note">{t('automations.jobHint')}</span>
          </label>
        )}

        {/* K2: three short fields, one 40px row — not three stacked rows.
            K92: Model and Effort are values, so they are closed dropdowns. */}
        <div className="agent-row3">
          <label className="agent-field">
            <span className="agent-label">Name</span>
            <input
              className="agent-input"
              value={title}
              onChange={(e) => { titleTouched.current = true; setTitle(e.target.value); }}
              placeholder="Daily insight digest"
            />
          </label>
          <label className="agent-field">
            <span className="agent-label">Model</span>
            <select className="agent-select" value={model} onChange={(e) => setModel(e.target.value)}>
              {!onDefault
                ? <><option value={CODEX_DEFAULT}>Account default</option>{(toolInfo?.models ?? []).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</>
                : claudeModels.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          {(toolOptions.length > 1 || !onDefault) && !hasBoard && !bound && (
            <label className="agent-field">
              <span className="agent-label">Tool</span>
              <select className="agent-select" value={tool} onChange={(e) => pickTool(e.target.value)} data-testid="automation-tool">
                {toolOptions.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
              </select>
            </label>
          )}
          {pinned && (
            <label className="agent-field">
              <span className="agent-label">Account</span>
              <select className="agent-select" value={account} onChange={(e) => setAccount(e.target.value)} data-testid="automation-account">
                <option value="">Picked per run</option>
                {toolAccounts.filter((a) => !a.isPrimary).map((a) => <option key={a.id} value={a.id}>{a.email || a.id}</option>)}
              </select>
            </label>
          )}
          <label className="agent-field">
            <span className="agent-label">Effort</span>
            <select className="agent-select" value={effort} onChange={(e) => setEffort(e.target.value)}>
              {EFFORTS.map((e) => <option key={e} value={e}>{e}</option>)}
            </select>
          </label>
        </div>

        </>
        )}

        <div className="agent-field">
          <span className="agent-label">When does it run?</span>
          {/* K92: mode IS a mode — picking it changes the shape of the form
              below, so it stays two visible chips rather than a dropdown. */}
          {!bound && (
          <div className="agent-chips">
            <button
              type="button"
              className={`agent-chip${mode === 'sched' ? ' agent-chip--on' : ''}`}
              onClick={() => setMode('sched')}
              aria-pressed={mode === 'sched'}
            >
              On a schedule
            </button>
            <button
              type="button"
              className={`agent-chip${mode === 'call' ? ' agent-chip--on' : ''}`}
              onClick={() => setMode('call')}
              aria-pressed={mode === 'call'}
            >
              Only when I call it
            </button>
          </div>
          )}

          {/* K18: height + opacity, 220ms in / 180ms out, fade only under
              reduced motion. Both panes are always mounted so the transition
              has something to animate between. */}
          {/* `aria-hidden` + `inert` on the collapsed pane, not just the CSS
              clip: a 0fr grid row still leaves its contents in the tab order
              and in the accessibility tree, so a keyboard user would tab
              through seven day chips that are not on screen. */}
          <div
            className={`agent-reveal${shownMode === 'sched' ? ' agent-reveal--on' : ''}`}
            aria-hidden={shownMode !== 'sched'}
            inert={shownMode !== 'sched' ? true : undefined}
          >
            <div>
              {/* Several rows = several times; the agent fires at every one
                  of them (a union), and one agent keeps one prompt, one
                  thread and one lesson ledger across all of them. */}
              {rows.map((row, i) => (
                <SlotRowEditor
                  key={row.id}
                  row={row}
                  index={i}
                  canRemove={rows.length > 1}
                  onChange={(next) => setRows((cur) => cur.map((r) => (r.id === row.id ? next : r)))}
                  onRemove={() => setRows((cur) => cur.filter((r) => r.id !== row.id))}
                  onTimeTouched={() => { atTouched.current = true; }}
                />
              ))}
              <button
                type="button"
                className="agent-btn agent-slot-add"
                onClick={() => setRows((cur) => [...cur, newSlotRow(new Date(), { at: cur[cur.length - 1]?.at ?? '09:00' })])}
              >
                Add another time
              </button>
            </div>
          </div>

          <div
            className={`agent-reveal${shownMode === 'call' ? ' agent-reveal--on' : ''}`}
            aria-hidden={shownMode !== 'call'}
            inert={shownMode !== 'call' ? true : undefined}
          >
            <div>
              <p className="agent-note agent-note--reveal">
                It stays quiet until you run it yourself: <b>no schedule, and nothing fires it on its own</b>.
              </p>
            </div>
          </div>
        </div>

        {editing && !bound && mode === 'sched' && replySeed.current !== null && postSeed.current !== null && (
          <div className="agent-field" data-testid="automation-where" role="group" aria-labelledby="automation-where-label">
            <span className="agent-label" id="automation-where-label">{tx('automations.where', 'Where should the result go?')}</span>
            <ul className="automation-where">
              <li>
                <label className="agent-check automation-where-fixed">
                  <input type="checkbox" checked disabled />
                  <span>{tx('automations.where.mac', 'Mac')}</span>
                  <span className="automation-where-meta">{tx('automations.where.always', 'always')}</span>
                </label>
              </li>
              {!superTarget && (
                <li data-testid="automation-telegram-reply">
                  <label className="agent-check">
                    <input type="checkbox" checked={tgReply} onChange={(e) => setTgReply(e.target.checked)} />
                    <span>{tx('automations.where.myTelegram', 'My Telegram')}</span>
                  </label>
                </li>
              )}
              {where.groups.map((g) => {
                const entry = `tg-group:${g.chatId}`;
                const bot = rowOf(tgStatus.data, g.bot)?.botUsername;
                return (
                  <li key={entry}>
                    <label className="agent-check">
                      <input type="checkbox" checked={post.includes(entry)} onChange={(e) => togglePost(entry, e.target.checked)} />
                      <span>{tx('automations.where.group', 'Telegram group · {title}').replace('{title}', g.title)}</span>
                      {bot && <span className="automation-where-meta">{tx('automations.where.via', 'via @{bot}').replace('{bot}', bot)}</span>}
                    </label>
                  </li>
                );
              })}
              {where.channels.map((c) => {
                const entry = `slack:${c.id}`;
                return (
                  <li key={entry}>
                    <label className="agent-check">
                      <input type="checkbox" checked={post.includes(entry)} onChange={(e) => togglePost(entry, e.target.checked)} />
                      <span>{tx('automations.where.slack', 'Slack · #{name}').replace('{name}', c.name)}</span>
                      {agent?.agentTitle && member && <span className="automation-where-meta">{tx('automations.where.as', 'as {name}').replace('{name}', agent.agentTitle)}</span>}
                    </label>
                  </li>
                );
              })}
              {/* Every ticked place not drawn above stays visible so it can be unticked, named for what it is. */}
              {where.others.map(({ entry, state }) => (
                <li key={entry} data-testid={`automation-where-other-${state}`}>
                  <label className="agent-check">
                    <input type="checkbox" checked onChange={() => togglePost(entry, false)} />
                    <span>{tx(`automations.where.${state}`, OTHER_PLACE_EN[state])}</span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="agent-note">
              {!superTarget && <>{tx('automations.telegramReplyHint', 'Failures always come to Telegram; questions only while you are away.')}{' '}</>}
              {tx('automations.where.hint', 'Only the result goes to a group or channel. Failures and questions stay with you.')}
            </p>
            {!superTarget && tgStatus.isSuccess && !superBotBound && (
              <p className="agent-note" data-testid="automation-telegram-unbound">
                {tx('automations.telegramReplyUnbound', "Super's bot is not connected")}
                {' · '}
                <button type="button" className="automation-agent-link" onClick={() => setBindSuper(true)}>
                  {tx('automations.telegramReplyBind', 'Connect')}
                </button>
              </p>
            )}
          </div>
        )}

        <p className="agent-summary">{summary}</p>

        {error && <p className="agent-error">{error}</p>}

        <div className="agent-modal-foot">
          {editing && !noDelete && (
            /* The `inline-two-click-confirm` pattern: first click relabels and
               arms, second commits, 5s disarms. No native confirm(), and the
               row never vanishes before the second click — the destructive
               control stays exactly where the finger already is. */
            <button
              type="button"
              className={`agent-btn agent-btn--danger${armedDelete ? ' agent-btn--armed' : ''}`}
              onClick={remove}
              disabled={busy}
            >
              {armedDelete ? 'Click again to delete' : 'Delete automation'}
            </button>
          )}
          <span className="agent-modal-spacer" />
          <button type="button" className="agent-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="agent-btn agent-btn--primary" onClick={save} disabled={!canSave || busy}>
            {busy
              ? 'Saving…'
              : editing ? 'Save and re-approve on this Mac' : 'Create and approve on this Mac'}
          </button>
        </div>
      </div>
      {bindSuper && <TelegramBindSheet target="super" name={null} onClose={() => { setBindSuper(false); void tgStatus.refetch(); }} />}
    </div>
  );
}
