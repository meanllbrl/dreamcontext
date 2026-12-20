import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../../context/I18nContext';
import { useVault } from '../../../context/VaultContext';
import { superAgentName } from '../../../lib/agentName';
import {
  useAutomation, useCreateAgent, useDeleteAgent, useRunAutomation, useSetAutomationEnabled, useUpdateAgent,
  type AutomationDetail,
} from '../../../hooks/useAutomations';
import { initialSlotRows, newSlotRow, nextFireWords, slotsFromRows, type SlotRow } from '../../../lib/agentDraft';
import { openTrainChat } from '../../../lib/automationRunChat';
import { confirmAction } from '../../../lib/desktop';
import { SlotRowEditor } from '../../agents/AutomationDialog';
import { useRoutineTargets } from '../../../api/slack';
import { rowOf, useTelegramStatus } from '../../../api/telegram';
import { routinePlaces } from '../../../lib/routinePlaces';
import type { TeamAutomation } from '../teamModel';
import { clearDraft, type DraftFields, type DraftTarget } from '../teamDrafts';
import { agoWords, changedSince } from '../teamWindowModel';
import { useDraftFailed, useEdit, useSectionForm } from './windowEdit';
import '../../agents/AutomationDialog.css';

/** A routine's form as kept: name, job, its slot rows as JSON text, Ask me first, and where its
 *  result goes (its `post` list as JSON text; slack-uye-botlari C5, drawing d). A member routine
 *  has no My Telegram of its own: it reaches Telegram through its member's bot (store rule). */
export function routineFields(manifest: { title: string; job?: string | null; prompt?: string; schedule?: { slots?: unknown } | null; review?: string; post?: string[] }, bound: boolean): DraftFields {
  const rows = initialSlotRows(manifest.schedule?.slots as never, undefined, new Date());
  return {
    title: manifest.title,
    job: bound ? manifest.job ?? '' : manifest.prompt ?? '',
    rows: JSON.stringify(rows),
    review: manifest.review !== 'off',
    post: JSON.stringify(manifest.post ?? []),
  };
}

/** The `post` list a form holds. */
export function postOfFields(values: DraftFields | null | undefined): string[] {
  try {
    const v = JSON.parse(String(values?.post ?? '[]'));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

/** The schedule a form's rows mean, as saved (no row ids, no date-dependent editor defaults). */
function scheduleKey(values: DraftFields): string {
  const rows = rowsOf(values);
  const r = slotsFromRows(rows);
  return 'error' in r ? JSON.stringify(rows.map(({ id: _id, ...rest }) => rest)) : JSON.stringify(r.slots);
}

/** Changed since he opened it: the routine's words and its saved schedule, never the editor's rows. */
export function routineChanged(original: DraftFields, fresh: DraftFields): boolean {
  return changedSince({ ...original, rows: scheduleKey(original) }, { ...fresh, rows: scheduleKey(fresh) });
}

function rowsOf(values: DraftFields): SlotRow[] {
  try {
    const v = JSON.parse(String(values.rows ?? '[]'));
    return Array.isArray(v) ? (v as SlotRow[]) : [];
  } catch { return []; }
}

/** The member's routines (Decision 9): a row per routine, opened in place; "+ New routine". */
export function RoutinesSection({ slug, name, routines, readFailed = false, onRetry, own, readOnly, onToast }: {
  slug: string;
  name: string;
  /** null = the routine list is not read (loading, or the read failed): never drawn as "none". */
  routines: TeamAutomation[] | null;
  readFailed?: boolean;
  onRetry?(): void;
  /** The member's own scheduled manifest: a row with no Delete routine (its delete is the member's). */
  own: TeamAutomation | null;
  readOnly: boolean;
  onToast(msg: string): void;
}) {
  const { t } = useI18n();
  const edit = useEdit();
  const rows = routines === null ? [] : own ? [own, ...routines.filter((r) => r.slug !== own.slug)] : routines;
  const newOpen = !!edit.editing && edit.editing.target.slug === slug && edit.editing.target.section === 'routines' && edit.editing.target.routine === 'new';
  return (
    <section className="tw-sect" data-section="routines" data-testid="tw-routines" aria-label={t('aiteam.window.sectionName.routines')}>
      <div className="tw-sh">
        <h3 className="tw-h">{t('aiteam.window.sectionName.routines')}</h3>
        {routines !== null && <span className="tw-n">{rows.length}</span>}
        {!readOnly && !newOpen && (
          <button type="button" className="tw-a" data-testid="tw-routine-new" onClick={() => edit.startEdit({ slug, section: 'routines', routine: 'new' }, null)}>
            {t('aiteam.window.newRoutine')}
          </button>
        )}
      </div>
      <div className="tw-rts">
        {newOpen && <RoutineInline slug={slug} name={name} routine={null} own={false} readOnly={false} onToast={onToast} />}
        {routines === null && readFailed && (
          <p className="tw-error" role="alert" data-routines-failed>
            {t('aiteam.window.routinesFailed')}
            {onRetry && <>{' '}<button type="button" className="tw-textbtn" onClick={onRetry}>{t('aiteam.window.retry')}</button></>}
          </p>
        )}
        {routines === null && !readFailed && <p className="tw-note">{t('agents.page.loading')}</p>}
        {routines !== null && rows.length === 0 && !newOpen && <p className="tw-empty">{t('aiteam.routines.empty').replace('{name}', name)}</p>}
        {rows.map((r) => (
          <RoutineInline key={r.slug} slug={slug} name={name} routine={r} own={!!own && r.slug === own.slug} readOnly={readOnly} onToast={onToast} />
        ))}
      </div>
    </section>
  );
}

function RoutineInline({ slug, name, routine, own, readOnly, onToast }: {
  slug: string;
  name: string;
  routine: TeamAutomation | null;
  own: boolean;
  readOnly: boolean;
  onToast(msg: string): void;
}) {
  const { t } = useI18n();
  const { bus, vault } = useVault();
  const qc = useQueryClient();
  const edit = useEdit();
  const target: DraftTarget = { slug, section: 'routines', routine: routine?.slug ?? 'new' };
  const fresh = useAutomation(routine && !readOnly ? routine.slug : null, { fresh: true });
  const manifest = fresh.isFetchedAfterMount && !fresh.isFetching ? fresh.data?.automation ?? null : null;
  const bound = routine ? !!routine.agent && routine.agent !== routine.slug : true;
  const onCall = routine?.mode === 'call';
  const seed = useMemo<DraftFields | null>(() => {
    if (!routine) return { title: '', job: '', rows: JSON.stringify([newSlotRow(new Date())]), review: false };
    return manifest ? routineFields(manifest, bound) : null;
  }, [routine, manifest, bound]);
  const { open, values, original, kept } = useSectionForm(target, seed);
  const failed = useDraftFailed(edit.vault);
  const enable = useSetAutomationEnabled();
  const run = useRunAutomation();
  const update = useUpdateAgent();
  const create = useCreateAgent();
  const remove = useDeleteAgent();
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    if (open && edit.editing && !edit.editing.original && seed) edit.setOriginal(target, seed);
  }, [open, seed ? JSON.stringify(seed) : '']); // eslint-disable-line react-hooks/exhaustive-deps -- by value
  useEffect(() => { if (!open) { setError(null); setConflict(false); setLocked(false); } }, [open]);

  const set = (patch: DraftFields, whenTouched = false) => {
    if (!values) return;
    const ok = edit.type(target, { ...values, ...patch }, { whenTouched: whenTouched || kept?.whenTouched === true });
    if (!ok) setLocked(true);
  };
  const slotRows = values ? rowsOf(values) : [];
  const parsed = slotsFromRows(slotRows);
  const whenTouched = kept?.whenTouched === true;
  // Where the result goes (drawing d): an existing scheduled routine only. Its Slack channels are
  // the ones THIS member's own app is in; its groups are its bot's (its own when bound, else the Super's).
  const whereOn = open && !!routine && !onCall && !!values && values.post !== undefined;
  const places = useRoutineTargets(whereOn, bound ? slug : 'super');
  const tgStatus = useTelegramStatus({ enabled: whereOn });
  const routineBot = !bound ? 'super' : tgStatus.isSuccess ? (rowOf(tgStatus.data, slug) ? slug : 'super') : null;
  const post = postOfFields(values);
  const postChanged = !!original && original.post !== undefined && JSON.stringify(postOfFields(original)) !== JSON.stringify(post);
  const where = routinePlaces(post, places.isSuccess ? places.data : undefined, routineBot);
  const togglePost = (entry: string, on: boolean) =>
    set({ post: JSON.stringify(on ? (post.includes(entry) ? post : [...post, entry]) : post.filter((p) => p !== entry)) });

  const write = async () => {
    if (!values) return;
    const title = String(values.title ?? '').trim();
    const job = String(values.job ?? '').trim();
    setSaving(true);
    try {
      if (!routine) {
        if ('error' in parsed) return;
        await create.mutateAsync({ title, agent: slug, job, mode: 'schedule', slots: parsed.slots, review: values.review ? 'agent' : 'off' } as never);
      } else {
        const review = values.review ? (manifest?.review && manifest.review !== 'off' ? manifest.review : 'agent') : 'off';
        await update.mutateAsync({
          slug: routine.slug,
          draft: {
            title,
            ...(bound ? { job } : { prompt: job }),
            // A Save that did not touch When sends no slots (today's seededSlots rule), even after a reload.
            ...(!onCall && whenTouched && !('error' in parsed) ? { slots: parsed.slots } : {}),
            review,
            // Where the result goes: sent only when he changed it (his save is the consent; a new
            // channel or group goes with the owner key).
            ...(postChanged ? { post } : {}),
          },
        });
      }
      edit.finish();
      onToast(t('aiteam.routine.saved').replace('{name}', title));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (!values || saving) return;
    setError(null);
    if (routine && original) {
      const read = await fresh.refetch();
      const m = (read.data as AutomationDetail | undefined)?.automation;
      if (!m) { setError(t('agents.page.loadFailed')); return; }
      if (routineChanged(original, routineFields(m, bound))) { setConflict(true); return; }
    }
    await write();
  };

  const del = async () => {
    if (!routine || own) return;
    const yes = await confirmAction({
      title: t('aiteam.window.routineDelete.title').replace('{name}', routine.title),
      body: t('aiteam.window.routineDelete.body'),
      confirmLabel: t('aiteam.window.routineDelete.confirm'),
      cancelLabel: t('agents.identity.cancel'),
      destructive: true,
    });
    if (!yes) return;
    remove.mutate(routine.slug, {
      onSuccess: () => { if (open) { clearDraft(edit.vault); edit.finish(); } onToast(t('aiteam.window.routineDeleted').replace('{name}', routine.title)); void qc.invalidateQueries({ queryKey: ['automations'] }); },
      onError: (err) => setError((err as Error).message),
    });
  };

  const train = () => {
    if (!routine) return;
    if (manifest && !manifest.learning) { onToast(t('aiteam.routine.trainOff')); return; }
    if (!openTrainChat(bus, { slug: routine.slug, automationTitle: routine.title })) onToast(t('aiteam.routine.trainFailed'));
  };

  const next = routine ? nextFireWords(routine.nextFireAt, new Date()) : null;
  const when = !routine ? '' : !routine.enabled ? t('aiteam.routine.paused')
    : onCall ? t('aiteam.routine.onCall')
      : [routine.cadenceLabel, next ? t('aiteam.routine.next').replace('{when}', next) : null].filter(Boolean).join(' · ');

  if (!open) {
    return (
      <div className="tw-rt" data-routine={routine?.slug}>
        <button type="button" className="tw-rt-id" disabled={readOnly || !seed} onClick={() => edit.startEdit(target, seed)} aria-expanded={false}
          title={!readOnly && !seed ? t('agents.page.loading') : undefined}>
          <span className="tw-rt-t">{routine?.title}</span>
          <span className="tw-rt-s">{when}</span>
        </button>
        {routine && (
          <button type="button" role="switch" aria-checked={routine.enabled} disabled={readOnly}
            aria-label={t('aiteam.routine.toggle').replace('{name}', routine.title)}
            className={`agent-switch${routine.enabled ? ' agent-switch--on' : ''}`}
            onClick={() => enable.mutate({ slug: routine.slug, enabled: !routine.enabled }, { onError: (err) => onToast((err as Error).message) })}>
            <span className="agent-switch-knob" aria-hidden="true" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="tw-rt-open" data-routine={routine?.slug ?? 'new'} data-routine-open>
      <div className="tw-rt-top">
        <span className="tw-rt-t">{routine ? routine.title : t('aiteam.window.newRoutineTitle').replace('{name}', name)}</span>
        <span className="tw-sp" />
        {routine && (
          <>
            <button type="button" className="tw-btn" disabled={run.isPending || !routine.approved} title={routine.approved ? undefined : t('aiteam.routine.unapproved')}
              onClick={() => run.mutate(routine.slug, { onSuccess: () => onToast(t('aiteam.routine.started').replace('{name}', routine.title)), onError: (err) => onToast((err as Error).message) })}>
              {t('aiteam.routine.runNow')}
            </button>
            <button type="button" className="tw-btn" onClick={train}>{t('aiteam.routine.train')}</button>
          </>
        )}
      </div>
      {kept && (
        <p className="tw-kept" data-kept-line>
          {t('aiteam.window.keptLine').replace('{section}', t('aiteam.window.sectionName.routines')).replace('{ago}', agoWords(kept.at, Date.now(), t))}
          {' · '}
          <button type="button" className="tw-textbtn" onClick={() => { clearDraft(edit.vault); edit.finish(); }} data-discard>{t('aiteam.window.discard')}</button>
        </p>
      )}
      {!values ? <p className="tw-note">{t('agents.page.loading')}</p> : (
        <>
          <label className="tw-field">
            <span className="tw-lab">{t('aiteam.routine.name')}</span>
            <input className="tw-inp" value={String(values.title ?? '')} disabled={locked} onChange={(e) => set({ title: e.target.value })} />
          </label>
          <div className="tw-field">
            <span className="tw-lab">{t('aiteam.routine.when')}</span>
            {onCall ? <span className="tw-note" data-testid="routine-on-call">{t('aiteam.routine.onCall')}</span> : (
              <>
                {slotRows.map((r, i) => (
                  <SlotRowEditor key={r.id} row={r} index={i} canRemove={slotRows.length > 1}
                    onChange={(nextRow) => set({ rows: JSON.stringify(slotRows.map((x, j) => (j === i ? nextRow : x))) }, true)}
                    onRemove={() => set({ rows: JSON.stringify(slotRows.filter((_, j) => j !== i)) }, true)}
                    onTimeTouched={() => {}} />
                ))}
                <button type="button" className="tw-btn tw-btn--quiet" onClick={() => set({ rows: JSON.stringify([...slotRows, newSlotRow(new Date())]) }, true)}>
                  {t('aiteam.routine.addTime')}
                </button>
              </>
            )}
          </div>
          <label className="tw-field">
            <span className="tw-lab">{t('aiteam.window.routineJob')}</span>
            <textarea className="tw-inp tw-ta" value={String(values.job ?? '')} disabled={locked} onChange={(e) => set({ job: e.target.value })} />
            <span className="tw-note">{t('aiteam.routine.jobHint').replace('{name}', name)}</span>
          </label>
          {whereOn && (
            <div className="tw-field" role="group" aria-labelledby={`tw-where-${routine!.slug}`} data-testid="tw-routine-where">
              <span className="tw-lab" id={`tw-where-${routine!.slug}`}>{t('aiteam.routine.where')}</span>
              <ul className="tw-where">
                <li>
                  <span className="tw-where-t">{t('aiteam.routine.whereMac')}<small>{t('automations.where.always')}</small></span>
                  <WhereSwitch on disabled label={t('aiteam.routine.whereMac')} />
                </li>
                {where.channels.map((c) => {
                  const entry = `slack:${c.id}`;
                  const label = t('automations.where.slack').replace('{name}', () => c.name);
                  return (
                    <li key={entry} data-place={entry}>
                      <span className="tw-where-t">{label}<small>{t('aiteam.routine.postsAs').replace('{name}', () => (bound ? name : superAgentName(vault)))}</small></span>
                      <WhereSwitch on={post.includes(entry)} disabled={locked} label={label} onToggle={() => togglePost(entry, !post.includes(entry))} />
                    </li>
                  );
                })}
                {where.groups.map((g) => {
                  const entry = `tg-group:${g.chatId}`;
                  const label = t('automations.where.group').replace('{title}', () => g.title);
                  const bot = rowOf(tgStatus.data, g.bot)?.botUsername;
                  return (
                    <li key={entry} data-place={entry}>
                      <span className="tw-where-t">{label}{bot && <small>{t('automations.where.via').replace('{bot}', () => bot)}</small>}</span>
                      <WhereSwitch on={post.includes(entry)} disabled={locked} label={label} onToggle={() => togglePost(entry, !post.includes(entry))} />
                    </li>
                  );
                })}
                {/* A ticked place not drawn above stays so it can be switched off, named for what it is. */}
                {where.others.map(({ entry, state }) => (
                  <li key={entry} data-place={entry} data-state={state}>
                    <span className="tw-where-t">{t(`automations.where.${state}`)}</span>
                    <WhereSwitch on disabled={locked} label={t(`automations.where.${state}`)} onToggle={() => togglePost(entry, false)} />
                  </li>
                ))}
              </ul>
              <span className="tw-note">
                {t('automations.where.hint')}
                {bound && <>{' '}{t('aiteam.routine.whereNotInSlack').replace('{name}', () => name)}</>}
              </span>
            </div>
          )}
          <div className="tw-check">
            <span className="tw-where-t">{t('aiteam.routine.review')}<small>{t('aiteam.routine.reviewHint')}</small></span>
            <button type="button" role="switch" aria-checked={values.review === true} aria-label={t('aiteam.routine.review')} disabled={locked}
              className={`agent-switch${values.review === true ? ' agent-switch--on' : ''}`} onClick={() => set({ review: values.review !== true })}>
              <span className="agent-switch-knob" aria-hidden="true" />
            </button>
          </div>
        </>
      )}
      {locked && <p className="tw-error" role="alert">{t('aiteam.window.lockedLine')}</p>}
      {failed && <p className="tw-note" role="status" data-not-kept>{t('aiteam.window.notKept')}</p>}
      {conflict && (
        <div className="tw-conflict" role="alert" data-conflict>
          <span>{t('aiteam.window.changedSince')}</span>
          <button type="button" className="tw-btn" onClick={() => { setConflict(false); void write(); }} data-keep-mine>{t('aiteam.window.keepMine')}</button>
          <button type="button" className="tw-btn" onClick={() => { setConflict(false); clearDraft(edit.vault); edit.finish(); }} data-take-theirs>{t('aiteam.window.takeTheirs')}</button>
        </div>
      )}
      {error && <p className="tw-error" role="alert">{error}</p>}
      <div className="tw-btns">
        {routine && !own && (
          <button type="button" className="tw-btn tw-btn--danger" data-testid="tw-routine-delete" onClick={() => { void del(); }}>
            {t('aiteam.window.routineDelete.button')}
          </button>
        )}
        <span className="tw-sp" />
        <button type="button" className="tw-btn" onClick={() => edit.finish()} disabled={saving}>{t('agents.identity.cancel')}</button>
        <button type="button" className="tw-btn tw-btn--primary" onClick={() => { void save(); }} data-save="routine"
          disabled={!values || saving || locked || !String(values?.title ?? '').trim() || (!bound && !String(values?.job ?? '').trim()) || (!onCall && 'error' in parsed)}>
          {saving ? t('agents.identity.saving') : t('aiteam.routine.save')}
        </button>
      </div>
    </div>
  );
}

/** One "Where the result goes" switch (the review row's own switch). */
function WhereSwitch({ on, disabled, label, onToggle }: { on: boolean; disabled?: boolean; label: string; onToggle?(): void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled || !onToggle}
      className={`agent-switch${on ? ' agent-switch--on' : ''}`} onClick={onToggle}>
      <span className="agent-switch-knob" aria-hidden="true" />
    </button>
  );
}
