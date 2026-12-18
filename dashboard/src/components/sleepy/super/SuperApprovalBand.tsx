import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi, useVaultId } from '../../../context/VaultContext';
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
import { WaitingRow, initialsOf } from './WaitingRow';
import '../../../pages/AiTeamPage.css';
import './TaskStrip.css';

/**
 * WAITING FOR YOU, over the Super Agent's chat (owner 2026-11-06; redrawn as one compact list,
 * onay-paneli option A, 2026-12-18): everything that waits on his word on this Mac, one line each,
 * in one band: a person's request or access card first (someone is waiting), then app cards, AI
 * Team members, routines (D11). Each line opens its Review inline: what changed, the text, the
 * actions. The band folds to its heading, remembered per project (D10).
 *
 * Approve lives inside Review, as on the AI Team page: it grants only text that was read fresh and
 * is on screen (re-read on every opening, off until that read lands), never a row he never opened.
 * Copies of one routine are ONE row (D6): its Review reads every copy fresh, draws each distinct
 * waiting text once under the times it belongs to, and Approve sends one approval per copy with
 * the hash of what was drawn for it (C3). Decline turns the item off (a routine's approval is
 * withdrawn too, a member's switch goes off), never deletes it. Both decisions go through the
 * owner's page only (`refuseUnlessOwnerPage` on the routes): the Super Agent or a child calling
 * them is refused `owner_page_only`. The super's own session rides along, so it hears the
 * decision as an `automation` event.
 *
 * APP CARDS: every app install, publish, update or logo waiting in this project, whoever asked.
 * The card itself opens as a pop-up (`AppRequestPopup`); its row's Review opens it again, so a
 * pop-up he closed without deciding is never lost.
 */
export function SuperApprovalBand({ items, appCards = [], accessCards = [], onOpenApp, superId, toast, onToast }: {
  items: SuperApproval[];
  /** Proposal ids of this project's waiting app cards (`useWaitingAppCards`). */
  appCards?: readonly string[];
  /** A person's access, draft or request card (slack-izin-profili C4), each one row here (D9). */
  accessCards?: readonly AccessCardView[];
  /** Opens a waiting app card's pop-up. */
  onOpenApp?: (id: string) => void;
  superId: string | null;
  /** The last decision's answer. Held by the stage, so it outlives the last row it answers. */
  toast: string;
  onToast: (msg: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState<string | null>(null);
  const [folded, setFolded] = useFolded();
  const ref = useRef<HTMLDivElement>(null);
  const count = items.length + appCards.length + accessCards.length;
  const drawn = count > 0 || !!toast;
  // "Review here" from the agenda or the job bar lands on a row: a folded band opens for it (D12).
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const unfold = () => setFolded(false);
    el.addEventListener('super-waiting-unfold', unfold);
    return () => el.removeEventListener('super-waiting-unfold', unfold);
  }, [setFolded, drawn]);
  if (count === 0 && !toast) return null;
  const toggle = (key: string) => setOpen((o) => (o === key ? null : key));
  return (
    <div
      ref={ref}
      className="super-wait"
      data-super-waiting
      data-folded={folded ? 'true' : undefined}
      data-testid="super-approvals"
      role="region"
      aria-label={t('super.approvals.title')}
    >
      {count > 0 && (
        <button type="button" className="super-wait-head" aria-expanded={!folded} onClick={() => setFolded(!folded)} data-testid="super-approvals-fold">
          <span className="super-wait-title">{t('super.approvals.title')}</span>
          <span className="super-approvals-n">{count}</span>
          <svg className="super-wait-chev" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 10l4-4 4 4" /></svg>
        </button>
      )}
      {count > 0 && (
        <div className="super-wait-list" hidden={folded}>
          {accessCards.map((c) => (
            <WaitingRow
              key={`acc:${c.id}`}
              icon={{ initials: initialsOf(c.personLabel) }}
              name={c.personLabel}
              meta={accessRowMeta(c, t)}
              open={open === `acc:${c.id}`}
              onToggle={() => toggle(`acc:${c.id}`)}
              testId={`acc-card-${c.id}`}
            >
              <div className="acc-card acc-card--row"><AccessCardBody card={c} row /></div>
            </WaitingRow>
          ))}
          {appCards.map((id) => <AppRequestRow key={`app:${id}`} id={id} onOpen={() => onOpenApp?.(id)} />)}
          {items.map((it) => (
            <ApprovalRow
              key={it.key}
              item={it}
              superId={superId}
              open={open === it.key}
              onOpen={(on) => setOpen(on ? it.key : null)}
              onDone={onToast}
            />
          ))}
        </div>
      )}
      {toast && <p role="status" className="super-member-note super-wait-toast" data-testid="super-approvals-toast">{toast}</p>}
    </div>
  );
}

/** The band's fold, per project on this Mac (D10): folded stays folded on reopen. */
function useFolded(): [boolean, (v: boolean) => void] {
  const { vault } = useVaultId();
  const key = `dc.super.waiting.folded:${vault ?? '-'}`;
  const [folded, set] = useState<boolean>(() => {
    try { return window.localStorage.getItem(key) === '1'; } catch { return false; }
  });
  const setFolded = useCallback((v: boolean) => {
    set(v);
    try { if (v) window.localStorage.setItem(key, '1'); else window.localStorage.removeItem(key); } catch { /* private mode */ }
  }, [key]);
  return [folded, setFolded];
}

/** One waiting app card as one row: what it asks; Review opens its pop-up. It decides nothing itself. */
function AppRequestRow({ id, onOpen }: { id: string; onOpen: () => void }) {
  const { t } = useI18n();
  const api = useApi();
  const here = phoneAllows('GET', `/api/apps/requests/card/${encodeURIComponent(id)}`);
  const q = useQuery({
    enabled: here,
    queryKey: ['apps', 'request-card', id],
    queryFn: () => api.get<{ state: string; card: AppCard }>(`/apps/requests/card/${encodeURIComponent(id)}`),
    retry: false,
  });
  const card = q.data?.card;
  // The row is the card drawn on the Super's screen, pop-up or not: the agent hears it is here.
  useTellShown(id, q.data?.state === 'pending', 'super');
  return (
    <WaitingRow
      icon="app"
      name={card?.appName || t('appreq.card')}
      meta={[t('super.waiting.kind.app'), card ? appRequestAction(card, t) : null]}
      open={false}
      onToggle={onOpen}
      testId="super-app-row"
      reviewTestId="super-app-row-open"
      extra={{ 'data-app-request': id }}
    />
  );
}

function ApprovalRow({ item, superId, open, onOpen, onDone }: {
  item: SuperApproval;
  superId: string | null;
  open: boolean;
  onOpen: (open: boolean) => void;
  onDone: (msg: string) => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const copies = item.slugs.length;
  const changeLine = pendingChangeLine(item.change, t);
  const what = changeLine ?? t(item.changed ? 'super.waiting.changed' : 'super.waiting.new');
  const when = item.kind === 'routine'
    ? (copies > 1 ? t('super.waiting.copies').replace('{n}', String(copies)).replace('{times}', copyTimes(item, item.slugs)) : item.cadence ?? null)
    : null;
  const meta = [
    t(item.kind === 'routine' ? 'super.waiting.kind.routine' : 'super.waiting.kind.member'),
    when,
    item.kind === 'routine' && item.memberTitle !== item.title ? item.memberTitle : null,
    what,
    item.keepsWorking ? t('super.waiting.keepsRunning')
      : item.running?.length ? t('super.waiting.someRunning').replace('{k}', String(item.running.length)).replace('{n}', String(copies)) : null,
  ];
  const toggle = () => {
    // Every opening re-reads: the row stays mounted between openings, so a cached copy would show.
    if (!open) {
      for (const s of item.slugs) {
        void queryClient.invalidateQueries({ queryKey: item.kind === 'agent' ? ['agents', s] : ['automations', s], exact: true });
      }
    }
    onOpen(!open);
  };
  return (
    <WaitingRow
      icon={item.kind === 'routine' ? 'routine' : 'member'}
      name={item.title}
      meta={meta}
      open={open}
      onToggle={toggle}
      keys={item.keys}
      testId="super-approval-row"
      reviewTestId="super-approval-review"
    >
      {item.kind === 'agent'
        ? <AgentReview item={item} what={what} superId={superId} onClose={() => onOpen(false)} onDone={onDone} />
        : <RoutineReview item={item} what={what} superId={superId} onClose={() => onOpen(false)} onDone={onDone} />}
    </WaitingRow>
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
      <p className="super-wait-what"><b>{t('super.waiting.whatChanged')}</b> {what}</p>
      {review && <ConditionScript view={condition} label />}
      <pre className="aiteam-approval-pre super-wait-pre">{review ?? (detail.isError ? t('agents.page.loadFailed') : t('agents.page.loading'))}</pre>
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
  item.slugs.forEach((s, i) => {
    const r = results[i];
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
      <p className="super-wait-what"><b>{t('super.waiting.whatChanged')}</b> {what}</p>
      {versions.length === 0 && <pre className="aiteam-approval-pre super-wait-pre">{failed ? t('agents.page.loadFailed') : t('agents.page.loading')}</pre>}
      {versions.map((v) => (
        <div key={v.slugs.join(' ')} className="super-wait-version" data-testid="super-approval-version">
          {several && <p className="super-wait-at">{t('super.waiting.versionAt').replace('{times}', copyTimes(item, v.slugs))}</p>}
          <ConditionScript view={conditions[v.slugs[0]]} label />
          <pre className="aiteam-approval-pre super-wait-pre">{v.review}</pre>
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
        <span className="super-wait-note">{item.keepsWorking || item.running?.length ? t('super.waiting.runsOnApproved') : ''}</span>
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
