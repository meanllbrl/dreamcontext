import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { RequestError } from '../../../api/client';
import { useAgent } from '../../../hooks/useAgents';
import { isConditionUnseen, useApproveAutomation, type AutomationDetail } from '../../../hooks/useAutomations';
import { useApproveAgent } from '../../../hooks/useAgents';
import { ConditionScript, conditionView } from '../../automations/ConditionScript';
import { pendingChangeLine } from '../../aiteam/teamModel';
import { approvePlan, copyTimes, copyVersions, type CopyRead, type SuperApproval } from './superApprovals';
import { appRequestAction, useTellShown } from '../chat/AppRequestCard';
import type { AppCard } from '../../assistant/ProposalList';
import type { AccessCardView } from '../../../api/access';
import { AccessCardBody, accessRowMeta } from '../../access/AccessCards';
import { phoneAllows } from '../../../lib/phoneSurface';
import { WaitingItem, WaitingTile, initialsOf, type WaitingIcon } from './WaitingRow';
import { WaitingDialog, useWaitingSheet, type WaitingGroup } from './WaitingDialog';
import { ReviewSummary } from './ReviewSummary';
import '../../../pages/AiTeamPage.css';
import './TaskStrip.css';

/**
 * WAITING FOR YOU, over the Super Agent's chat (owner 2026-11-06; redrawn 2026-12-18 as ONE item
 * and a dialog, onay-paneli popup-maket.html A/B/C): everything that waits on his word on this
 * Mac is one line over the chat ("5 waiting for your approval", what kinds, Review). Review opens
 * the dialog: the grouped list (a person's request or access card first, then app cards, AI Team
 * members, routines) and the chosen item's plain Review (what changed, the job, when, the
 * condition; every other approved field folded under Details), Decline and Approve. A decision
 * moves on to the next item; the last one closes the dialog. On the phone the dialog is a sheet
 * from the bottom: the list, then the chosen item.
 *
 * Approve grants only text that was read fresh and is on screen (each choice mounts its Review,
 * which re-reads; Approve is off until that read lands), never an item he never opened. There is
 * no "approve all" for that reason. Copies of one routine are ONE item (D6): its Review reads every
 * copy fresh, draws each distinct waiting text once under the times it belongs to, and Approve
 * sends one approval per copy with the hash of what was drawn for it (C3). Decline turns the item
 * off (a routine's approval is withdrawn too, a member's switch goes off), never deletes it. Both
 * decisions go through the owner's page only (`refuseUnlessOwnerPage` on the routes): the Super
 * Agent or a child calling them is refused `owner_page_only`. The super's own session rides along,
 * so it hears the decision as an `automation` event.
 *
 * APP CARDS: every app install, publish, update or logo waiting in this project, whoever asked.
 * The card itself opens as its own pop-up (`AppRequestPopup`), over the dialog: picking it in the
 * list opens it again, so a pop-up he closed without deciding is never lost.
 *
 * "Review here" (the agenda, the job bar) lands on the bar (`showApprovalRow`): the bar carries
 * every key it holds and opens the dialog on that item (`super-waiting-open`).
 */
export function SuperApprovalBand({ items, appCards = [], accessCards = [], onOpenApp, superId, toast, onToast }: {
  items: SuperApproval[];
  /** Proposal ids of this project's waiting app cards (`useWaitingAppCards`). */
  appCards?: readonly string[];
  /** A person's access, draft or request card (slack-izin-profili C4), each one item here (D9). */
  accessCards?: readonly AccessCardView[];
  /** Opens a waiting app card's pop-up. */
  onOpenApp?: (id: string) => void;
  superId: string | null;
  /** The last decision's answer. Held by the stage, so it outlives the last item it answers. */
  toast: string;
  onToast: (msg: string) => void;
}) {
  const { t } = useI18n();
  const narrow = useWaitingSheet();
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [step, setStep] = useState<'list' | 'detail'>('list');
  // Decided here, not yet gone from the next read: hidden meanwhile so the list does not lag.
  const [gone, setGone] = useState<readonly string[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  const members = items.filter((it) => it.kind === 'agent' && !gone.includes(it.key));
  const routines = items.filter((it) => it.kind === 'routine' && !gone.includes(it.key));
  const access = accessCards.filter((c) => !gone.includes(`acc:${c.id}`));
  const apps = appCards.filter((id) => !gone.includes(`app:${id}`));
  const order = [...access.map((c) => `acc:${c.id}`), ...apps.map((id) => `app:${id}`), ...members.map((m) => m.key), ...routines.map((r) => r.key)];
  const count = order.length;
  const decidable = (k: string) => !k.startsWith('app:');
  // A hidden key comes back off the list once the next read no longer has it.
  useEffect(() => {
    const live = new Set([...accessCards.map((c) => `acc:${c.id}`), ...appCards.map((id) => `app:${id}`), ...items.map((it) => it.key)]);
    setGone((g) => (g.some((k) => !live.has(k)) ? g.filter((k) => live.has(k)) : g));
  }, [items, appCards, accessCards]);

  // The chosen item, only ever one he picked (or the dialog opened on, or a decision moved to): an
  // item that arrives or leaves meanwhile never swaps the Review under his cursor (reviewer M2).
  const current = sel && order.includes(sel) ? sel : null;
  const shownStep = narrow && step === 'detail' && current ? 'detail' : 'list';

  const firstDecidable = order.find(decidable) ?? null;
  const openAt = useCallback((key: string | null) => {
    // A wide window opens on an item at once (the list sits beside it); the sheet opens on the list.
    setSel(key ?? (narrow ? null : firstDecidable));
    setStep(key ? 'detail' : 'list');
    setOpen(true);
  }, [narrow, firstDecidable]);
  // "Review here" from the agenda or the job bar: open the dialog on the item holding that key.
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onOpenKey = (e: Event) => {
      const key = (e as CustomEvent<{ key: string }>).detail?.key;
      const hit = items.find((it) => it.keys.includes(key));
      openAt(hit?.key ?? (order.includes(key) ? key : null));
    };
    el.addEventListener('super-waiting-open', onOpenKey);
    return () => el.removeEventListener('super-waiting-open', onOpenKey);
  }, [items, order, openAt]);
  // Nothing left: the dialog goes with the last item.
  useEffect(() => { if (open && count === 0) setOpen(false); }, [open, count]);

  /** After a decision on `key`: the next item that can be decided here, else the dialog closes. */
  const advance = (key: string) => {
    setGone((g) => (g.includes(key) ? g : [...g, key]));
    const at = order.indexOf(key);
    const next = order.slice(at + 1).find(decidable) ?? order.slice(0, Math.max(at, 0)).reverse().find(decidable) ?? null;
    if (!next) { setOpen(false); return; }
    setSel(next);
    setStep('detail');
  };
  const pick = (key: string) => {
    if (key.startsWith('app:')) { onOpenApp?.(key.slice(4)); return; }
    setSel(key);
    setStep('detail');
  };

  if (count === 0 && !toast) return null;

  const kinds: WaitingIcon[] = [];
  if (access.length) kinds.push({ initials: initialsOf(access[0].personLabel) });
  if (members.length) kinds.push('member');
  if (routines.length) kinds.push('routine');
  if (apps.length) kinds.push('app');
  const counted = (kind: string, n: number) => (n ? t(`super.waiting.count.${kind}.${n === 1 ? 'one' : 'other'}`).replace('{n}', String(n)) : null);
  const summary = [counted('access', access.length), counted('member', members.length), counted('routine', routines.length), counted('app', apps.length)]
    .filter(Boolean).join(' · ');

  const groups: WaitingGroup[] = [];
  if (access.length) {
    groups.push({ id: 'access', label: t('super.waiting.group.access'), items: access.map((c) => (
      <WaitingItem key={c.id} icon={{ initials: initialsOf(c.personLabel) }} name={c.personLabel} meta={accessRowMeta(c, t).slice(1)}
        selected={current === `acc:${c.id}`} onPick={() => pick(`acc:${c.id}`)} testId={`acc-card-${c.id}`} />
    )) });
  }
  if (apps.length) {
    groups.push({ id: 'app', label: t('super.waiting.group.app'), items: apps.map((id) => <AppRequestItem key={id} id={id} onOpen={() => pick(`app:${id}`)} />) });
  }
  if (members.length) {
    groups.push({ id: 'member', label: t('super.waiting.group.member'), items: members.map((it) => (
      <WaitingItem key={it.key} icon="member" name={it.title} meta={[whatOf(it, t)]} selected={current === it.key} onPick={() => pick(it.key)}
        keys={it.keys} testId="super-approval-row" />
    )) });
  }
  if (routines.length) {
    groups.push({ id: 'routine', label: t('super.waiting.group.routine'), items: routines.map((it) => (
      <WaitingItem key={it.key} icon="routine" name={it.title} meta={[whenOf(it, t), whatOf(it, t)]} selected={current === it.key} onPick={() => pick(it.key)}
        keys={it.keys} testId="super-approval-row" />
    )) });
  }

  const chosenAccess = current?.startsWith('acc:') ? access.find((c) => `acc:${c.id}` === current) : undefined;
  const chosenItem = current ? items.find((it) => it.key === current) : undefined;
  let detail: ReactNode = <p className="super-wd-empty">{t('super.waiting.choose')}</p>;
  if (chosenAccess) {
    detail = (
      <div className="super-wd-det-in" key={current}>
        <DetailHead icon={{ initials: initialsOf(chosenAccess.personLabel) }} name={chosenAccess.personLabel} meta={accessRowMeta(chosenAccess, t).slice(0, 2)} />
        <div className="acc-card acc-card--row"><AccessCardBody card={chosenAccess} row /></div>
      </div>
    );
  } else if (chosenItem) {
    const what = whatOf(chosenItem, t);
    const props: ReviewProps = { item: chosenItem, what, superId, onClose: () => advance(chosenItem.key), onDone: onToast };
    detail = (
      <div className="super-wd-det-in" key={current}>
        <DetailHead
          icon={chosenItem.kind === 'routine' ? 'routine' : 'member'}
          name={chosenItem.title}
          meta={[
            t(chosenItem.kind === 'routine' ? 'super.waiting.kind.routine' : 'super.waiting.kind.member'),
            chosenItem.kind === 'routine' && chosenItem.memberTitle !== chosenItem.title ? chosenItem.memberTitle : null,
            chosenItem.keepsWorking ? t('super.waiting.keepsRunning')
              : chosenItem.running?.length ? t('super.waiting.someRunning').replace('{k}', String(chosenItem.running.length)).replace('{n}', String(chosenItem.slugs.length)) : null,
          ]}
        />
        {chosenItem.kind === 'agent' ? <AgentReview {...props} /> : <RoutineReview {...props} />}
      </div>
    );
  }

  return (
    <div ref={ref} className="super-wait" data-super-waiting data-testid="super-approvals" role="region" aria-label={t('super.approvals.title')}
      data-super-approval={[...access.map((c) => `acc:${c.id}`), ...apps.map((id) => `app:${id}`), ...members.flatMap((m) => m.keys), ...routines.flatMap((r) => r.keys)].join(' ') || undefined}>
      {count > 0 && (
        <div className="super-wait-bar" onClick={(e) => { if (!(e.target as Element).closest('button')) openAt(null); }}>
          <span className="super-wait-stack" aria-hidden="true">{kinds.slice(0, 3).map((k, i) => <WaitingTile key={i} icon={k} size="xs" />)}</span>
          <b className="super-wait-title" data-testid="super-approvals-count">
            {t(count === 1 ? 'super.waiting.bar.one' : 'super.waiting.bar.other').replace('{n}', String(count))}
          </b>
          <span className="super-wait-sum-line">{summary}</span>
          <button type="button" className="agent-btn super-wait-review" aria-haspopup="dialog" aria-expanded={open} onClick={() => openAt(null)} data-testid="super-approvals-open">
            {t('aiteam.approval.review')}
          </button>
        </div>
      )}
      {apps.map((id) => <AppShown key={id} id={id} />)}
      {toast && <p role="status" className="super-member-note super-wait-toast" data-testid="super-approvals-toast">{toast}</p>}
      {open && count > 0 && (
        <WaitingDialog
          count={count}
          groups={groups}
          detail={detail}
          step={shownStep}
          onBack={() => setStep('list')}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

/** What changed, in his words (the AI Team page's own). */
function whatOf(it: SuperApproval, t: (k: string) => string): string {
  return pendingChangeLine(it.change, t) ?? t(it.changed ? 'super.waiting.changed' : 'super.waiting.new');
}

/** When a routine runs: its cadence, or every copy's time when it is several. */
function whenOf(it: SuperApproval, t: (k: string) => string): string | null {
  if (it.kind !== 'routine') return null;
  return it.slugs.length > 1 ? t('super.waiting.copies').replace('{n}', String(it.slugs.length)).replace('{times}', copyTimes(it, it.slugs)) : it.cadence ?? null;
}

/** The chosen item's head: its tile, its name, what it is. */
function DetailHead({ icon, name, meta }: { icon: WaitingIcon; name: string; meta: readonly (string | null | undefined | false)[] }) {
  const parts = meta.filter((m): m is string => typeof m === 'string' && m.length > 0);
  return (
    <div className="super-wd-det-head">
      <WaitingTile icon={icon} size="lg" />
      <div className="super-wd-det-txt">
        <h3 className="super-wd-det-name">{name}</h3>
        {parts.length > 0 && <p className="super-wd-det-meta">{parts.join(' · ')}</p>}
      </div>
    </div>
  );
}

/** A waiting app card's own read (shared by the bar and the dialog's item through its cache). */
function useAppCard(id: string) {
  const api = useApi();
  const here = phoneAllows('GET', `/api/apps/requests/card/${encodeURIComponent(id)}`);
  return useQuery({
    enabled: here,
    queryKey: ['apps', 'request-card', id],
    queryFn: () => api.get<{ state: string; card: AppCard }>(`/apps/requests/card/${encodeURIComponent(id)}`),
    retry: false,
  });
}

/** The bar counts the card on the Super's screen, dialog open or not: the agent hears it is here. */
function AppShown({ id }: { id: string }) {
  const q = useAppCard(id);
  useTellShown(id, q.data?.state === 'pending', 'super');
  return null;
}

/** One waiting app card as one item: what it asks; picking it opens its own pop-up. It decides nothing itself. */
function AppRequestItem({ id, onOpen }: { id: string; onOpen: () => void }) {
  const { t } = useI18n();
  const card = useAppCard(id).data?.card;
  return (
    <WaitingItem
      icon="app"
      name={card?.appName || t('appreq.card')}
      meta={[card ? appRequestAction(card, t) : null]}
      selected={false}
      onPick={onOpen}
      testId="super-app-row"
      extra={{ 'data-app-request': id }}
    />
  );
}

type ReviewProps = { item: SuperApproval; what: string; superId: string | null; onClose: () => void; onDone: (msg: string) => void };

/** Why a decision did not go through, in his words. */
function failure(err: unknown, t: (k: string) => string): string {
  return t(err instanceof RequestError && err.code === 'owner_page_only' ? 'super.approvals.refused'
    : isConditionUnseen(err) ? 'chat.autocard.condition.unseen' : 'super.approvals.failed');
}

/** A member's Review: its fresh text, Approve (the shown hash) and, where it exists today, Decline. */
function AgentReview({ item, what, superId, onClose, onDone }: ReviewProps) {
  const { t } = useI18n();
  const api = useApi();
  const queryClient = useQueryClient();
  // Read only while open, and fresh: the text on screen is what the file says now.
  const detail = useAgent(item.slug, { fresh: true });
  const review = detail.data?.review;
  // The condition (kosullu-otomasyon C6), drawn whole above the review; one that cannot run is
  // never offered an approve. Approve sends the hash of what this opening drew.
  const condition = conditionView(detail.data);
  const shownHash = detail.data?.manifestHash;
  const approveAgent = useApproveAgent();
  // Proof of looking: Approve only once this opening's own read has landed.
  const ready = !!review && !detail.isFetching && detail.isFetchedAfterMount && !condition.conditionError;
  const [busy, setBusy] = useState<null | 'approved' | 'rejected'>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = async (decision: 'approved' | 'rejected') => {
    if (busy || (decision === 'approved' && !ready)) return;
    setBusy(decision);
    setError(null);
    const slug = encodeURIComponent(item.slug);
    const sessionId = superId ?? undefined;
    try {
      if (decision === 'approved') await approveAgent.mutateAsync({ slug: item.slug, shownHash, sessionId });
      else await api.post(`/agents/${slug}/enabled`, { enabled: false, sessionId });
      onClose();
      onDone(t(decision === 'approved' ? 'super.approvals.approved' : 'super.approvals.declined').replace('{name}', item.title));
      // A member's approval also lends its routines the right to run: re-read both lists.
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['agents'] }), queryClient.invalidateQueries({ queryKey: ['automations'] })]);
    } catch (err) {
      setError(failure(err, t));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <p className="super-wait-what" data-testid="super-approval-what"><b>{t('super.waiting.whatChanged')}</b> {what}</p>
      <ReviewSummary
        job={detail.data?.prompt}
        condition={<ConditionScript view={condition} label />}
        raw={review}
        loadingText={detail.isError ? t('agents.page.loadFailed') : t('agents.page.loading')}
      />
      <ReviewFoot item={item} busy={busy} ready={ready} error={error} onDecide={decide} />
    </>
  );
}

/**
 * A routine's Review, for one copy or several (D6): every copy is read fresh; each distinct waiting
 * text is drawn once, under the times of the copies it belongs to; Approve approves every copy
 * with the hash of the text drawn for it (`approvePlan`), and stays off until every read landed.
 */
function RoutineReview({ item, what, superId, onClose, onDone }: ReviewProps) {
  const { t } = useI18n();
  const api = useApi();
  const queryClient = useQueryClient();
  const approveRoutine = useApproveAutomation();
  const results = useQueries({
    queries: item.slugs.map((s) => ({
      queryKey: ['automations', s],
      queryFn: () => api.get<AutomationDetail>(`/automations/${encodeURIComponent(s)}`),
      retry: 0,
      refetchOnMount: 'always' as const,
    })),
  });
  const reads: Record<string, CopyRead> = {};
  const conditions: Record<string, ReturnType<typeof conditionView>> = {};
  const jobs: Record<string, string> = {};
  item.slugs.forEach((s, i) => {
    const r = results[i];
    const a = r.data?.automation;
    jobs[s] = [a?.job, a?.prompt].filter((x) => x && x.trim()).join('\n\n');
    const condition = conditionView(r.data?.automation);
    conditions[s] = condition;
    reads[s] = {
      review: r.data?.review,
      manifestHash: r.data?.manifestHash,
      conditionError: !!condition.conditionError,
      ready: !!r.data?.review && !r.isFetching && r.isFetchedAfterMount,
    };
  });
  const versions = copyVersions(item.slugs, reads);
  const plan = approvePlan(item.slugs, reads);
  const ready = plan !== null;
  const failed = results.some((r) => r.isError);
  const [busy, setBusy] = useState<null | 'approved' | 'rejected'>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = async (decision: 'approved' | 'rejected') => {
    if (busy || (decision === 'approved' && !plan)) return;
    setBusy(decision);
    setError(null);
    const sessionId = superId ?? undefined;
    let done = 0;
    try {
      if (decision === 'approved') {
        // THE approve every door uses, once per copy, each with the hash of what was shown for it.
        for (const p of plan!) { await approveRoutine.mutateAsync({ slug: p.slug, shownHash: p.shownHash, sessionId }); done += 1; }
      } else {
        // Never a copy that keeps running on its approved version (owner 2026-11-08): only the rest.
        const running = new Set(item.running ?? []);
        for (const s of item.slugs) { if (running.has(s)) continue; await api.post(`/automations/${encodeURIComponent(s)}/reject`, { sessionId }); done += 1; }
      }
      onClose();
      onDone(t(decision === 'approved' ? 'super.approvals.approved' : 'super.approvals.declined').replace('{name}', item.title));
    } catch (err) {
      // Some copies went through: still one row, and it says how many (D6).
      setError(done > 0 && decision === 'approved'
        ? t('super.waiting.partial').replace('{done}', String(done)).replace('{n}', String(item.slugs.length))
        : failure(err, t));
    } finally {
      setBusy(null);
      // A routine's approval also lends its member the right to talk: re-read both lists.
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['agents'] }), queryClient.invalidateQueries({ queryKey: ['automations'] })]);
    }
  };
  const several = versions.length > 1;
  return (
    <>
      <p className="super-wait-what" data-testid="super-approval-what"><b>{t('super.waiting.whatChanged')}</b> {what}</p>
      {versions.length === 0 && <pre className="aiteam-approval-pre super-wait-pre">{failed ? t('agents.page.loadFailed') : t('agents.page.loading')}</pre>}
      {versions.map((v) => (
        <div key={v.slugs.join(' ')} className="super-wait-version" data-testid="super-approval-version">
          {several && <p className="super-wait-at">{t('super.waiting.versionAt').replace('{times}', copyTimes(item, v.slugs))}</p>}
          <ReviewSummary
            job={jobs[v.slugs[0]]}
            // One text for several copies: every copy's time; several texts say theirs above each.
            when={several ? null : v.slugs.length > 1 ? t('super.waiting.versionAt').replace('{times}', copyTimes(item, v.slugs)) : item.cadence}
            condition={<ConditionScript view={conditions[v.slugs[0]]} label />}
            raw={v.review}
            loadingText=""
          />
        </div>
      ))}
      <ReviewFoot item={item} busy={busy} ready={ready} error={error} onDecide={decide} />
    </>
  );
}

/** The Review's last line: what happens meanwhile, Decline where it exists, Approve (the one filled button). */
function ReviewFoot({ item, busy, ready, error, onDecide }: {
  item: SuperApproval;
  busy: null | 'approved' | 'rejected';
  ready: boolean;
  error: string | null;
  onDecide: (d: 'approved' | 'rejected') => Promise<void>;
}) {
  const { t } = useI18n();
  return (
    <>
      <div className="super-wait-foot">
        <span className="super-wait-note">{t(item.keepsWorking || item.running?.length ? 'super.waiting.runsOnApproved' : 'super.waiting.nothingRuns')}</span>
        {/* Declining switches the member off or takes its approval back: never on one that keeps
            working while a newer version waits (owner 2026-11-08). Review and approve only. */}
        {!item.keepsWorking && (
          <button type="button" className="agent-btn" disabled={busy !== null} onClick={() => { void onDecide('rejected'); }} data-testid="super-approval-decline">
            {t(busy === 'rejected' ? 'super.approvals.declining' : 'super.approvals.decline')}
          </button>
        )}
        <button type="button" className="agent-btn agent-btn--primary" disabled={busy !== null || !ready} onClick={() => { void onDecide('approved'); }} data-testid="super-approval-approve">
          {t(busy === 'approved' ? 'agents.approval.approving' : 'agents.approval.approve')}
        </button>
      </div>
      {error && <p className="agp-error super-approval-error" role="alert">{error}</p>}
    </>
  );
}
