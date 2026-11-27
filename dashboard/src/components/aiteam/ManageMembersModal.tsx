import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MemberPage } from './member/MemberPage';
import { DeleteDialog } from './member/DeleteDialog';
import { EditContext, useKeptDraft, type EditApi, type WindowEditing } from './member/windowEdit';
import { TeamWindowList } from './TeamWindowList';
import { NewMemberPage, NEW_TARGET, newSeed } from './NewMemberPage';
import { GlobalTeamPage } from './GlobalTeamPage';
import { AllWorkPage } from './AllWorkPage';
import { OrgView } from './OrgChart';
import { buildRoster, messagesOf, pendingApprovals, type TeamAgent } from './teamModel';
import { teamTreeOf } from './teamTree';
import {
  beginDraft, clearDraft, flushDraft, getDraft, hydrateDrafts, isDraftsHydrated, putDraft, sameTarget,
  type DraftFields, type DraftTarget,
} from './teamDrafts';
import {
  escBelongsToLayer, filterGroups, hasModalOpen, keptDraftText, keptUnwritable, newMemberScope, leaveAsks, nextAfterDelete, planRequest, sectionWord, startStep, unsavedSlug, windowGroups,
  type WindowView,
} from './teamWindowModel';
import { useProjectEkip } from './useProjectEkip';
import { useCanMakeGlobal } from './canMakeGlobal';
import { memberRoutines, ownAutomation } from '../sleepy/super/MemberCardBody';
import { BrainFileViewer } from '../agents/BrainFileViewer';
import { useApi, useVault } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { useAgents } from '../../hooks/useAgents';
import { useAgentFeed, useAutomations } from '../../hooks/useAutomations';
import { confirmAction } from '../../lib/desktop';
import { requestOpenAgents, type ManageMembersDetail } from '../../lib/openAgents';
import '../../pages/AiTeamPage.css';
import './ManageMembersModal.css';

const TOAST_MS = 4200;

/**
 * The Team window (plan ai-team-alt-ekranlar, Decision 2; its file and export keep today's name
 * so every pin on the mount stays valid). A page-like layer over the instance's content area:
 * no scrim, no focus trap; the side menu and the title bar stay live, and any navigation closes
 * it (`ProjectInstance`'s closer, C10). Left: `TeamWindowList`; right: ONE page.
 *
 * Unsaved text never lives here: it is the draft store's (`teamDrafts`, C9), so it outlives the
 * window by every path. Every edit start passes `startEdit` (the gate, Decision 5c) and every
 * in-window move passes `leave` (Decision 5a).
 */
export function ManageMembersModal({ focus, onClose }: {
  focus: ManageMembersDetail & { nonce: number };
  onClose(): void;
}) {
  const { t, locale } = useI18n();
  const vault = useVault().vault ?? '';
  const api = useApi();
  const agentsQ = useAgents();
  const automationsQ = useAutomations();
  const { data: feed } = useAgentFeed();
  const ekip = useProjectEkip();
  const canMakeGlobal = useCanMakeGlobal();
  const agents: TeamAgent[] = useMemo(() => agentsQ.data ?? [], [agentsQ.data]);
  const automations = useMemo(() => automationsQ.data ?? [], [automationsQ.data]);
  const rows = useMemo(() => buildRoster(agents, automations, feed), [agents, automations, feed]);
  const groups = useMemo(() => windowGroups(ekip, rows), [ekip, rows]);
  const members = useMemo(() => (agentsQ.data ? [...groups.project, ...groups.global] : null), [agentsQ.data, groups]);
  const [query, setQuery] = useState('');
  const shown = useMemo(() => filterGroups(groups, query, locale), [groups, query, locale]);
  const band = useMemo(() => rows.filter((r) => r.global).map((r) => r.slug), [rows]);
  const chartTree = useMemo(() => {
    const inBand = new Set(band);
    return teamTreeOf(rows.filter((r) => !inBand.has(r.slug)), (agentsQ.data ?? []).filter((a) => !inBand.has(a.slug)));
  }, [rows, band, agentsQ.data]);

  const [hydrated, setHydrated] = useState(() => isDraftsHydrated(vault));
  const [view, setView] = useState<WindowView | null>(null);
  const [editing, setEditing] = useState<WindowEditing | null>(null);
  const [deleteFor, setDeleteFor] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const kept = useKeptDraft(vault);
  const editingRef = useRef(editing);
  editingRef.current = editing;

  // The draft store is read once per app run, before any kept line or gate answer.
  useEffect(() => {
    let live = true;
    void hydrateDrafts(vault, {
      load: () => api.get<{ settings: unknown }>('/team-draft').then((r) => r.settings),
      save: (values) => api.put('/team-draft', { settings: values }),
    }).finally(() => { if (live) setHydrated(true); });
    return () => { live = false; void flushDraft(vault); };
  }, [vault]); // eslint-disable-line react-hooks/exhaustive-deps -- once per project

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const viewOf = (target: DraftTarget, fallbackGlobal = false): WindowView => (
    target.slug === 'new' ? { kind: 'new', global: getDraft(vault)?.draft.scope === 'global' || fallbackGlobal } : { kind: 'member', slug: target.slug }
  );

  /** "Discard changes to <section>?": Keep editing (false) or Discard (true). */
  const askDiscard = useCallback(async (target: DraftTarget) => confirmAction({
    title: t('aiteam.window.leaveTitle').replace('{section}', sectionWord(target, t)),
    body: t('aiteam.window.leaveBody'),
    confirmLabel: t('aiteam.window.discard'),
    cancelLabel: t('aiteam.window.keepEditing'),
    destructive: true,
  }), [t]);

  /** Every edit start (Decision 5c): start, bring the kept form back, or land on it and ask. */
  const startEdit = useCallback(async (target: DraftTarget, original: DraftFields | null = null, global = false) => {
    const answer = beginDraft(vault, target);
    const held = getDraft(vault);
    const step = startStep(answer, held);
    if (step.do === 'resume' && held) {
      setView(viewOf(target, global));
      setEditing({ target: held.target, original: held.original });
      return;
    }
    if (step.do === 'ask' && held) {
      setView(viewOf(held.target));
      setEditing({ target: held.target, original: held.original });
      if (!(await askDiscard(held.target))) return;
    }
    if (answer !== 'free') clearDraft(vault);
    setView(viewOf(target, global));
    setEditing({ target, original });
  }, [vault, askDiscard]); // eslint-disable-line react-hooks/exhaustive-deps -- viewOf reads the store

  /** Every in-window move (Decision 5a): asks first while a section holds unsaved text. */
  const leave = useCallback(async (next: WindowView, then: () => void) => {
    const held = getDraft(vault);
    const cur = editingRef.current;
    // Only the form on screen holds anything to lose: a draft kept for another member waits,
    // with its "Unsaved" mark, and going back to it is no loss.
    const onScreen = !!held && !!cur && sameTarget(held.target, cur.target);
    if (onScreen && leaveAsks(held, next, cur.target)) {
      if (!(await askDiscard(held!.target))) return;
      clearDraft(vault);
      setEditing(null);
    } else if (editingRef.current && !(next.kind === 'member' && next.slug === editingRef.current.target.slug)) {
      // A form with nothing typed is no draft: it closes as he moves on.
      if (held && sameTarget(held.target, editingRef.current.target)) clearDraft(vault);
      setEditing(null);
    }
    then();
  }, [vault, askDiscard]);

  const go = useCallback((next: WindowView) => { void leave(next, () => setView(next)); }, [leave]);

  const editApi: EditApi = useMemo(() => ({
    vault,
    editing,
    startEdit: (target, original) => { void startEdit(target, original ?? null); },
    setOriginal: (target, original) => {
      setEditing((cur) => (cur && sameTarget(cur.target, target) && !cur.original ? { target, original } : cur));
    },
    type: (target, draft, extra) => {
      const cur = editingRef.current;
      if (!cur || !sameTarget(cur.target, target)) { void startEdit(target); return false; }
      const prev = getDraft(vault);
      const ok = putDraft(vault, {
        target,
        draft,
        original: cur.original ?? prev?.original ?? draft,
        ...(extra?.whenTouched || prev?.whenTouched ? { whenTouched: true } : {}),
        at: Date.now(),
      });
      if (!ok) void startEdit(target);
      return ok;
    },
    finish: () => { clearDraft(vault); setEditing(null); },
  }), [vault, editing, startEdit]);

  // An open request (the first, and each new nonce): once drafts and the roster are in, it lands
  // where it asks, through the guard when the window is already open.
  const handled = useRef<number | null>(null);
  useEffect(() => {
    if (!hydrated || handled.current === focus.nonce) return;
    const plan = planRequest(focus, members, getDraft(vault));
    if (!plan) return;
    const first = handled.current === null;
    handled.current = focus.nonce;
    const land = () => {
      if (plan.edit) {
        const seed = plan.edit.slug === 'new' ? newSeed(focus.global === true, focus.whiteboard) : null;
        void startEdit(plan.edit, seed, focus.global === true);
      } else setView(plan.view);
    };
    if (first) land();
    else void leave(plan.view, land);
  }, [hydrated, focus, members]); // eslint-disable-line react-hooks/exhaustive-deps -- by nonce

  // The member on screen as the kept-draft rule reads it (null = removed, once the list has loaded).
  const viewSlug = view?.kind === 'member' ? view.slug : null;
  const keptBlock = useMemo(() => {
    if (!viewSlug || !agentsQ.data) return null;
    const a = agentsQ.data.find((x) => x.slug === viewSlug) ?? null;
    const own = a ? ownAutomation(automations, a.slug, a.implicit) : null;
    const routines = !automationsQ.data ? null : a ? [...memberRoutines(automations, a.slug, a.implicit).map((r) => r.slug), ...(own ? [own.slug] : [])] : [];
    return keptUnwritable(kept, viewSlug, a ? { readOnly: a.readOnly === true, routines } : null);
  }, [viewSlug, agentsQ.data, automationsQ.data, automations, kept]);

  // Landing on the member that holds the kept draft brings its form back with the kept line.
  useEffect(() => {
    if (!view || editing || !kept || keptBlock) return;
    if ((view.kind === 'member' && kept.target.slug === view.slug) || (view.kind === 'new' && kept.target.slug === 'new')) {
      setEditing({ target: kept.target, original: kept.original });
    }
  }, [view, editing, kept, keptBlock]);

  // Focus moves into the window when it opens; Tab leaves it as on any page (no trap).
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    rootRef.current?.querySelector<HTMLElement>('input, button')?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);

  // Esc: the innermost layer first. A menu, a picker, an expanded trigger or a field with its own
  // Esc keeps it; a modal dialog over the window (the delete dialog, an in-app confirm) takes its
  // own; a file closes; else the window closes (the draft stays: closing never asks and never loses).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = e.target instanceof Element ? e.target : null;
      const root = rootRef.current;
      if (escBelongsToLayer({
        defaultPrevented: e.defaultPrevented,
        inPopover: !!target?.closest('[role="menu"], [role="listbox"], [data-popover]'),
        expandedTrigger: !!root?.querySelector('[aria-expanded="true"][aria-haspopup]'),
        ownEscField: !!target?.closest('[data-own-esc]'),
        modalAbove: hasModalOpen(document, root),
      })) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (openFile) setOpenFile(null);
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [openFile, onClose]);

  const openChat = useCallback((slug: string) => {
    void leave({ kind: 'empty' }, () => { onClose(); requestOpenAgents({ slug }); });
  }, [leave, onClose]);
  const newMember = (global: boolean) => {
    void leave({ kind: 'new', global }, () => { void startEdit(NEW_TARGET, newSeed(global), global); });
  };

  const current = view?.kind === 'member' ? rows.find((r) => r.slug === view.slug) ?? null : null;
  const agent = current ? (agentsQ.data ?? []).find((a) => a.slug === current.slug) ?? null : null;
  const messages = useMemo(() => (current ? messagesOf(current.slug, automations, feed?.messages ?? []) : []), [current, automations, feed]);
  const pending = useMemo(() => (agent && current ? pendingApprovals(agent, current.routines) : []), [agent, current]);
  const draftNew = kept?.target.slug === 'new' ? newMemberScope(kept.draft.scope, canMakeGlobal).scope : null;

  let page: ReactNode = null;
  if (!view || !hydrated) {
    page = <p className="tw-note tw-pad">{agentsQ.error ? t('agents.page.loadFailed') : t('agents.page.loading')}</p>;
  } else if (view.kind === 'member' && kept && keptBlock) {
    // The kept draft's target can no longer be written: the text stays readable, Save is gone.
    const line = keptBlock === 'removed' ? 'aiteam.window.removed' : keptBlock === 'readOnly' ? 'aiteam.window.keptReadOnly' : 'aiteam.window.keptRoutineGone';
    page = (
      <div className="tw-tr" data-testid="tw-removed" data-block={keptBlock}>
        <div className="tw-tbody"><div className="tw-col">
          <p className="tw-error" role="alert">{t(line).replace('{name}', current?.title ?? view.slug)}</p>
          <textarea className="tw-inp tw-inp--area" readOnly rows={12} value={keptDraftText(kept.draft)} data-kept-text />
          <div className="tw-btns"><span className="tw-sp" /><button type="button" className="tw-btn" onClick={() => { clearDraft(vault); setEditing(null); if (keptBlock === 'removed') setView({ kind: 'empty' }); }}>{t('aiteam.window.discard')}</button></div>
        </div></div>
      </div>
    );
  } else if (view.kind === 'member' && current && agent) {
    page = (
      <MemberPage key={agent.slug} agent={agent} automations={automations}
        routinesRead={automationsQ.data ? 'ok' : automationsQ.error ? 'failed' : 'loading'}
        onRetryRoutines={() => { void automationsQ.refetch(); }}
        pending={pending} messages={messages}
        onOpenChat={() => openChat(agent.slug)}
        onDelete={() => { void leave({ kind: 'empty' }, () => setDeleteFor(agent.slug)); }}
        onClose={onClose}
        onSelect={(slug) => go({ kind: 'member', slug })}
        onAllWork={() => go({ kind: 'work', slug: agent.slug })}
        onOpenFile={setOpenFile}
        onToast={setToast} />
    );
  } else if (view.kind === 'member' && agentsQ.data) {
    page = <p className="tw-note tw-pad" data-testid="tw-unknown">{t('aiteam.window.unknown')}</p>;
  } else if (view.kind === 'work') {
    const who = rows.find((r) => r.slug === view.slug);
    page = who ? (
      <AllWorkPage slug={who.slug} name={who.title} vault={vault} onBack={() => go({ kind: 'member', slug: who.slug })} onClose={onClose} />
    ) : agentsQ.data ? <p className="tw-note tw-pad" data-testid="tw-unknown">{t('aiteam.window.unknown')}</p> : null;
  } else if (view.kind === 'unknown') {
    page = <p className="tw-note tw-pad" data-testid="tw-unknown">{t('aiteam.window.unknown')}</p>;
  } else if (view.kind === 'new') {
    page = (
      <NewMemberPage global={view.global} whiteboard={view.whiteboard ?? focus.whiteboard}
        onCancel={() => { clearDraft(vault); setEditing(null); setView(groups.project[0] ? { kind: 'member', slug: groups.project[0].slug } : { kind: 'empty' }); }}
        onCreated={(slug, message) => { setView({ kind: 'member', slug }); setToast(message); }}
        onClose={onClose} />
    );
  } else if (view.kind === 'global') {
    page = <GlobalTeamPage members={groups.global} onSelect={(slug) => go({ kind: 'member', slug })} onNew={() => newMember(true)} onClose={onClose} />;
  } else if (view.kind === 'org') {
    page = (
      <div className="tw-tr tw-tr--org">
        <OrgView headless tree={chartTree} rows={rows} band={band} selected={null}
          onSelect={(slug) => go({ kind: 'member', slug })} onTalk={openChat} onConversations={() => go(groups.project[0] ? { kind: 'member', slug: groups.project[0].slug } : { kind: 'empty' })}
          onNew={() => newMember(false)} onToast={setToast} nextRun="" />
      </div>
    );
  } else {
    page = (
      <div className="tw-tr tw-empty-page" data-testid="tw-empty">
        <p className="tw-empty">{t('aiteam.window.noMembers')}</p>
        <button type="button" className="tw-btn tw-btn--primary" onClick={() => newMember(false)}>{t('aiteam.newTeammate')}</button>
      </div>
    );
  }

  return (
    <EditContext.Provider value={editApi}>
      <div ref={rootRef} className="tw-window" role="region" aria-label={t('aiteam.window.title')} data-testid="manage-members-modal">
        <TeamWindowList project={vault} groups={shown} query={query} onQuery={setQuery} view={view ?? { kind: 'empty' }}
          unsaved={unsavedSlug(kept)} draftNew={draftNew}
          onSelect={(slug) => go({ kind: 'member', slug })}
          onNew={newMember}
          onGlobal={() => go({ kind: 'global' })}
          onOrg={() => go({ kind: 'org' })}
          onToast={setToast} />
        {page}
        {deleteFor && (
          <DeleteDialog slug={deleteFor} onClose={() => setDeleteFor(null)} onToast={setToast}
            onDeleted={(plan) => {
              const group = plan.global ? groups.global : groups.project;
              const next = nextAfterDelete(group, plan.slug);
              setDeleteFor(null);
              setView(next ? { kind: 'member', slug: next } : { kind: 'empty' });
            }} />
        )}
        {openFile && <BrainFileViewer path={openFile} onClose={() => setOpenFile(null)} onOpenPath={setOpenFile} />}
        {toast && <div className="aiteam-toast" role="status" onClick={() => setToast(null)}>{toast}</div>}
      </div>
    </EditContext.Provider>
  );
}
