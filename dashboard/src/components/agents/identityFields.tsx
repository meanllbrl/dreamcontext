import { useState } from 'react';
import { RequestError } from '../../api/client';
import { useI18n } from '../../context/I18nContext';
import type { AgentAutonomy, AgentEffort, AgentIdentityPatch, AgentSummary } from '../../hooks/useAgents';
import { memberLevel } from '../../lib/memberLevel';
import { useWhiteboardList } from '../../hooks/useWhiteboards';
import { useAgentModelConfig, useAgentTools, useRuntimeTools, useToolAccounts } from '../../hooks/useAgentCapabilities';
import { servedModelChoices } from '../../lib/agentComposer';
import { BOOT_DEFAULT_TOOL, defaultToolId, isDefaultTool, sameTool, toolLabel } from '../../lib/runtimeTools';
import { SOUL_MAX_CHARS, SOUL_TEMPLATES, normalizeSoul, soulProblem, soulTemplate, type SoulTemplateId } from '../../generated/soul-templates';
import { tx } from './AgentRosterCard';

/**
 * The identity fields of a member, ONE implementation each (plan ai-team-alt-ekranlar, C6):
 * the Team window's sections, its new-member page and the remaining `AgentIdentityDialog`
 * (launcher, autonomy chip) all draw these. The pure form rules live here too.
 */

/** The model list, mirrored like every composer in the dashboard (no import path into the CLI's
 *  registry). `''` is "no model of its own": the agent runs on Claude's default. */
export const MODELS = ['opus', 'sonnet', 'fable', 'haiku'] as const;
export const EFFORTS: readonly AgentEffort[] = ['low', 'medium', 'high'];
export const AUTONOMY_LEVELS: readonly AgentAutonomy[] = ['balanced', 'free'];

/** What the form holds. Strings for the selects, `''` meaning "none / the default". */
export interface IdentityForm {
  title: string;
  prompt: string;
  model: string;
  /** The tool's wire id (`/api/agent-runtime/tools`). */
  tool: string;
  account: string;
  effort: '' | AgentEffort;
  whiteboard: string;
  /** Limit it to its home board (`scope: board`). Only meaningful with a board. */
  boardOnly: boolean;
  learning: boolean;
  /** How it works, free text. `''` is no soul (the default); a template only fills this. */
  soul: string;
  /** How much it decides alone; sets the permission mode of its sessions. Edit only. */
  autonomy: AgentAutonomy;
}

/** A new agent's form: blank, and learning on (the store's own default for a new agent). */
export const EMPTY_IDENTITY_FORM: IdentityForm = {
  title: '', prompt: '', model: '', tool: BOOT_DEFAULT_TOOL, account: '', effort: '', whiteboard: '', boardOnly: false, learning: true, soul: '', autonomy: 'balanced',
};

/** A new agent's form, with its home board preset when the create was asked for from a board. */
export function createForm(whiteboard?: string | null): IdentityForm {
  return whiteboard ? { ...EMPTY_IDENTITY_FORM, whiteboard } : EMPTY_IDENTITY_FORM;
}

/** The form an edit starts from: exactly what the agent is now. `soul` is the FULL soul from the
 *  detail read (`AgentDetail.soul`), never the roster's `soulExcerpt`: writing back a preview
 *  would cut the soul short. */
export function formFromAgent(agent: AgentSummary, prompt: string, learning: boolean, soul = ''): IdentityForm {
  return {
    title: agent.title,
    prompt,
    model: agent.model ?? '',
    tool: agent.tool ?? defaultToolId(),
    account: agent.account ?? '',
    effort: agent.effort ?? '',
    whiteboard: agent.whiteboard ?? '',
    boardOnly: !!agent.whiteboard && agent.boardOnly === true,
    learning,
    soul,
    autonomy: memberLevel(agent.autonomy),
  };
}

/** The first thing stopping a save, as an i18n key, or null when the form can be saved. */
export function identityFormError(form: IdentityForm): string | null {
  if (!form.title.trim()) return 'agents.identity.nameRequired';
  if (!form.prompt.trim()) return 'agents.identity.promptRequired';
  // The one rule the CLI and the API apply too (the mirrored `soulProblem`).
  const soul = soulProblem(form.soul);
  if (soul === 'too-long') return 'agents.identity.soulTooLong';
  if (soul === 'heading-line') return 'agents.identity.soulHeadingLine';
  return null;
}

/**
 * Start the soul from a template: REPLACES the text with the template's, and hands back what was
 * there so the form can offer Undo. Nothing records the pick; the template is only text.
 */
export function applySoulTemplate(form: IdentityForm, id: SoulTemplateId): { form: IdentityForm; previous: string } {
  const template = soulTemplate(id);
  if (!template) return { form, previous: form.soul };
  return { form: { ...form, soul: template.text }, previous: form.soul };
}

/**
 * Only what the owner CHANGED. An edit that sends a field it did not touch would re-write it, and
 * re-writing an unchanged prompt is how a stale copy overwrites a newer one; a field left out is
 * never blanked (`AgentIdentityPatch`).
 */
export function identityPatch(before: IdentityForm, after: IdentityForm): AgentIdentityPatch {
  const patch: AgentIdentityPatch = {};
  if (after.title.trim() !== before.title.trim()) patch.title = after.title.trim();
  if (after.prompt.trim() !== before.prompt.trim()) patch.prompt = after.prompt.trim();
  if (after.model !== before.model) patch.model = after.model || null;
  if (after.tool !== before.tool) patch.tool = after.tool;
  if (after.account !== before.account) patch.account = after.account || null;
  if (after.effort !== before.effort) patch.effort = after.effort || null;
  if (after.whiteboard !== before.whiteboard) patch.whiteboard = after.whiteboard || null;
  // No board, no limit: the store drops it with the board, so only a board's own limit is sent.
  const limitAfter = !!after.whiteboard && after.boardOnly;
  const limitBefore = !!before.whiteboard && before.boardOnly;
  if (limitAfter !== limitBefore && after.whiteboard) patch.boardOnly = limitAfter;
  if (after.learning !== before.learning) patch.learning = after.learning;
  if (after.soul.trim() !== before.soul.trim()) patch.soul = after.soul.trim();
  if (after.autonomy !== before.autonomy) patch.autonomy = after.autonomy;
  return patch;
}

/** A save failure in the owner's words: the truncation refusal gets its own sentence. */
export function identityErrorKey(err: unknown): 'agents.identity.truncated' | 'agents.identity.failed' {
  return err instanceof RequestError && err.code === 'prompt_truncated'
    ? 'agents.identity.truncated'
    : 'agents.identity.failed';
}

/** The soul's own refusal (as an i18n key), whatever else blocks the save. */
export function soulErrorOf(soul: string): string | null {
  return identityFormError({ ...EMPTY_IDENTITY_FORM, title: 'x', prompt: 'x', soul });
}

/**
 * HOW IT WORKS: the soul, with template chips. A template only fills the text (with Undo); no
 * chip stays selected and nothing about the pick is sent or stored. Empty is the default.
 */
export function SoulField({ value, onChange, disabled = false, id = 'aid-soul', label = true }: {
  value: string;
  onChange(next: string): void;
  disabled?: boolean;
  id?: string;
  /** Draw the field's own label (a section's head names it already). */
  label?: boolean;
}) {
  const { t } = useI18n();
  const [undo, setUndo] = useState<{ previous: string; name: string } | null>(null);
  const length = normalizeSoul(value).length;
  const error = soulErrorOf(value);
  const pick = (tplId: SoulTemplateId, name: string) => {
    const template = soulTemplate(tplId);
    if (!template) return;
    const previous = value;
    onChange(template.text);
    setUndo(previous.trim() && previous !== template.text ? { previous, name } : null);
  };
  return (
    <div className="aid-field" data-soul-field>
      {label && <label className="aid-label" htmlFor={id}>{t('agents.identity.soul')}</label>}
      <div className="aid-soul-start" role="group" aria-label={t('agents.identity.soulStartFrom')}>
        <span className="aid-note">{t('agents.identity.soulStartFrom')}</span>
        {SOUL_TEMPLATES.map((tpl) => {
          const name = tx(t, `agents.soul.template.${tpl.id}`, tpl.label);
          return (
            <button key={tpl.id} type="button" className="aid-chip" onClick={() => pick(tpl.id, name)} disabled={disabled} data-soul-template={tpl.id}>
              {name}
            </button>
          );
        })}
      </div>
      <textarea id={id} className="aid-textarea" value={value} aria-label={label ? undefined : t('agents.identity.soul')}
        onChange={(e) => { setUndo(null); onChange(e.target.value); }}
        placeholder={disabled ? t('agents.page.loading') : t('agents.identity.soulPlaceholder')}
        readOnly={disabled} data-soul-input />
      <div className="aid-soul-foot">
        {undo ? (
          <span className="aid-note aid-soul-undo" role="status">
            {t('agents.identity.soulReplaced').replace('{name}', undo.name)}
            <button type="button" className="aid-textbtn" onClick={() => { onChange(undo.previous); setUndo(null); }} data-soul-undo>
              {t('agents.identity.soulUndo')}
            </button>
          </span>
        ) : (
          <span className="aid-note">{t('agents.identity.soulHint')}</span>
        )}
        <span className={`aid-note aid-count${length > SOUL_MAX_CHARS ? ' aid-count--over' : ''}`} data-soul-count>{length}/{SOUL_MAX_CHARS}</span>
      </div>
      {error && <p className="aid-error" role="alert" data-soul-error>{t(error)}</p>}
    </div>
  );
}

/** RUNS ON, MODEL, EFFORT, ACCOUNT: the picked tool's own model list. */
export function ModelFields({ form, onChange, disabled = false }: {
  form: Pick<IdentityForm, 'tool' | 'model' | 'effort' | 'account' | 'whiteboard'>;
  onChange(patch: Partial<IdentityForm>): void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  // Every tool the machine offers, as data (`/api/agent/tools` readiness, names from the registry).
  const tools = useAgentTools().data;
  const runtime = useRuntimeTools().data ?? undefined;
  const onDefault = isDefaultTool(form.tool, runtime);
  // D11: the default tool's choices are the served list (the constant is first paint only); a saved model stays.
  const claudeModels = servedModelChoices(useAgentModelConfig().data, MODELS, onDefault ? form.model : '');
  const others = (tools ?? []).filter((x) => !isDefaultTool(x.tool, runtime));
  const ownInfo = onDefault ? undefined : others.find((x) => sameTool(x.tool, form.tool, runtime));
  const ownAccounts = (useToolAccounts(form.tool, !onDefault).data?.accounts ?? []).filter((a) => !a.isPrimary);
  const signInFirst = (name: string): string => t('agents.identity.toolSignInAny').replace('{tool}', name);
  return (
    <div className="aid-row">
      {(others.length > 0 || !onDefault) && !form.whiteboard && (
        <label className="aid-field">
          <span className="aid-label">{t('agents.identity.tool')}</span>
          <select className="aid-select" value={form.tool} disabled={disabled} data-testid="agent-tool"
            onChange={(e) => onChange({ tool: e.target.value, account: '', model: '' })}>
            <option value={defaultToolId(runtime)}>{toolLabel('', runtime)}</option>
            {others.map((x) => (
              <option key={x.tool} value={x.tool} disabled={!x.ready}>{x.ready ? toolLabel(x.tool, runtime) : signInFirst(toolLabel(x.tool, runtime))}</option>
            ))}
            {!onDefault && !ownInfo && <option value={form.tool}>{toolLabel(form.tool, runtime)}</option>}
          </select>
        </label>
      )}
      {!onDefault && ownAccounts.length > 0 && (
        <label className="aid-field">
          <span className="aid-label">{t('agents.identity.account')}</span>
          <select className="aid-select" value={form.account} disabled={disabled} onChange={(e) => onChange({ account: e.target.value })}>
            <option value="">{t('agents.identity.accountAuto')}</option>
            {ownAccounts.map((a) => <option key={a.id} value={a.id}>{a.email || a.id}</option>)}
          </select>
        </label>
      )}
      <label className="aid-field">
        <span className="aid-label">{t('agents.identity.model')}</span>
        <select className="aid-select" value={form.model} onChange={(e) => onChange({ model: e.target.value })} disabled={disabled}>
          <option value="">{t('agents.profile.modelDefault')}</option>
          {!onDefault
            ? (ownInfo?.models ?? []).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)
            : claudeModels.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </label>
      <label className="aid-field">
        <span className="aid-label">{t('agents.identity.effort')}</span>
        <select className="aid-select" value={form.effort} onChange={(e) => onChange({ effort: e.target.value as IdentityForm['effort'] })} disabled={disabled}>
          <option value="">{t('agents.profile.effortDefault')}</option>
          {EFFORTS.map((e) => <option key={e} value={e}>{e}</option>)}
        </select>
      </label>
    </div>
  );
}

/** DECIDES ALONE: the autonomy level, one control (the radio pattern, one Tab stop). */
export function AutonomyField({ value, onChange, disabled = false, implicit = false }: {
  value: AgentAutonomy;
  onChange(next: AgentAutonomy): void;
  disabled?: boolean;
  /** An old member still in its automation file cannot hold a level: Balanced, read-only. */
  implicit?: boolean;
}) {
  const { t } = useI18n();
  return (
    <fieldset className="aid-autonomy" disabled={disabled || implicit} title={implicit ? t('aiteam.autonomy.implicit') : undefined}>
      <legend className="aid-label" id="aid-autonomy-legend">{t('aiteam.autonomy.title')}</legend>
      <div className="aid-segmented" role="radiogroup" aria-labelledby="aid-autonomy-legend"
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const at = AUTONOMY_LEVELS.indexOf(value);
          const next = AUTONOMY_LEVELS[(at + (e.key === 'ArrowRight' ? 1 : AUTONOMY_LEVELS.length - 1)) % AUTONOMY_LEVELS.length];
          onChange(next);
          (e.currentTarget.querySelector(`[data-autonomy="${next}"]`) as HTMLButtonElement | null)?.focus();
        }}>
        {AUTONOMY_LEVELS.map((level) => (
          <button key={level} type="button" role="radio" aria-checked={value === level} tabIndex={value === level ? 0 : -1}
            className={`aid-segment${value === level ? ' is-on' : ''}`} onClick={() => onChange(level)} data-autonomy={level}>
            {t(`aiteam.autonomy.${level}`)}
          </button>
        ))}
      </div>
      <ul className="aid-autonomy-lines">
        {AUTONOMY_LEVELS.map((level) => (
          <li key={level} className={value === level ? 'is-on' : undefined}>
            <b>{t(`aiteam.autonomy.${level}`)}</b> {t(`aiteam.autonomy.${level}.desc`)}
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

/** HOME BOARD and its "only this board" limit. A global member has no board (one project's). */
export function BoardFields({ form, onChange, disabled = false, boardQuestionHeld = false, boardsEnabled = true }: {
  form: Pick<IdentityForm, 'whiteboard' | 'boardOnly'>;
  onChange(patch: Partial<IdentityForm>): void;
  disabled?: boolean;
  /** An old board agent with its offer open: the screen says it already works by its autonomy. */
  boardQuestionHeld?: boolean;
  boardsEnabled?: boolean;
}) {
  const { t } = useI18n();
  const boards = useWhiteboardList({ enabled: boardsEnabled });
  const list = boards.data ?? [];
  const missing = form.whiteboard && !list.some((b) => b.slug === form.whiteboard);
  return (
    <>
      <label className="aid-field">
        <span className="aid-label">{t('agents.identity.board')}</span>
        <select className="aid-select" value={form.whiteboard} onChange={(e) => onChange({ whiteboard: e.target.value })} disabled={disabled}>
          <option value="">{t('agents.identity.noBoard')}</option>
          {list.filter((b) => !b.corrupt).map((b) => <option key={b.slug} value={b.slug}>{b.name}</option>)}
          {missing && <option value={form.whiteboard}>{form.whiteboard}</option>}
        </select>
      </label>
      {form.whiteboard && (
        <label className="aid-check aid-check--top" data-board-only>
          <input type="checkbox" checked={form.boardOnly} onChange={(e) => onChange({ boardOnly: e.target.checked })} disabled={disabled} />
          <span>
            {t('agents.identity.boardOnly')}
            <span className="aid-hint"> {t(form.boardOnly ? 'agents.identity.boardOnlyOn' : boardQuestionHeld ? 'agents.identity.boardOnlyHeld' : 'agents.identity.boardOnlyOff')}</span>
          </span>
        </label>
      )}
    </>
  );
}
