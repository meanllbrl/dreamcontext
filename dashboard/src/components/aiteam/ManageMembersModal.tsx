import {
  useCallback, useEffect, useMemo, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type CSSProperties, type ReactNode,
} from 'react';
import { useKeptDraft } from './member/windowEdit';
import { scrollMemberSection, useMemberEdit } from './member/MemberEditProvider';
import { TeamListColumn } from './TeamListColumn';
import { NewMemberPage, NEW_TARGET, newSeed } from './NewMemberPage';
import { OrgView } from './OrgChart';
import { buildRoster } from './teamModel';
import { teamTreeOf } from './teamTree';
import { clearDraft, getDraft, sameTarget } from './teamDrafts';
import {
  TEAM_LIST_COMPACT_W, TEAM_LIST_MAX, TEAM_LIST_W, draftDirty, escBelongsToLayer, filterGroups, hasModalOpen, keptDraftText, keptUnwritable,
  landTeamRequest, lastTeamKey, newMemberScope, nextAfterDelete, teamListDragWidth, teamListLayout, teamListStep, teamListWidthOf,
  teammateCount, unsavedSlug, windowGroups, withoutTeammates,
  type TeamLanding, type TeamSlot, type WindowGroups,
} from './teamWindowModel';
import { setTeamListInset } from './teamListInset';
import { useProjectEkip } from './useProjectEkip';
import { useCanMakeGlobal } from './canMakeGlobal';
import { memberRoutines, ownAutomation } from '../sleepy/super/MemberCardBody';
import { memberKey } from '../sleepy/super/memberDrafts';
import { setMemberPanelOpen, setMemberTab } from '../sleepy/super/memberTabs';
import { useVault } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { useAgents } from '../../hooks/useAgents';
import { useAgentFeed, useAutomations } from '../../hooks/useAutomations';
import { requestOpenAgents, type ManageMembersDetail } from '../../lib/openAgents';
import { readLayoutPrefs, writeLayoutPrefs } from '../../lib/launcherPrefs';
import '../../pages/AiTeamPage.css';
import './ManageMembersModal.css';

const TOAST_MS = 4200;
/** The narrow window's back rail (Decision 6: list and chat take turns, Telegram mobile): wide
 *  enough for its word ("‹ Team", "‹ Ekip"), never a bare icon. Its CSS column is the same 72px. */
const RAIL_W = 72;

/** The member last talked to here (Decision 8), as the provider wrote it. */
function readLast(vault: string): string | null {
  try { return window.localStorage.getItem(lastTeamKey(vault)); } catch { return null; }
}

/**
 * The Team window (plan ekip-penceresi-v2, C2; its file and export keep today's name so every pin
 * on the mount stays valid): Telegram's chat list, docked at the left of the chat area, and a
 * right slot. By default the slot is EMPTY on screen: the member's real chat (`AgentSurface`'s
 * stage, chat + panel) shows through it, pushed in by the list's width (`teamListInset`). A
 * request that asks for a page (new member, org chart, the empty and unknown states, a kept draft
 * that can no longer be saved) draws that page in the slot over the chat.
 *
 * Every request lands through ONE function (`landTeamRequest`); every edit passes the instance's
 * gate (`MemberEditProvider`), so Profile edits the same way with or without the list. A move
 * that replaces the form on screen asks first; closing the list asks nothing and keeps the text.
 */
export function ManageMembersModal({ focus, onClose, scope = 'project' }: {
  focus: ManageMembersDetail & { nonce: number };
  onClose(): void;
  /** A project's Team, or the Global team window (C6: global members only, no org chart). */
  scope?: 'project' | 'global';
}) {
  const { t, locale } = useI18n();
  const vault = useVault().vault ?? '';
  const edit = useMemberEdit();
  if (!edit) throw new Error('ManageMembersModal outside MemberEditProvider');
  const agentsQ = useAgents();
  const automationsQ = useAutomations();
  const { data: feed } = useAgentFeed();
  const ekip = useProjectEkip();
  const canMakeGlobal = useCanMakeGlobal();
  const automations = useMemo(() => automationsQ.data ?? [], [automationsQ.data]);
  const rows = useMemo(() => buildRoster(agentsQ.data ?? [], automations, feed), [agentsQ.data, automations, feed]);
  const groups = useMemo(() => {
    const all = windowGroups(ekip, rows);
    return scope === 'global' ? { ...all, project: [] } : all;
  }, [ekip, rows, scope]);
  const members = useMemo(() => (agentsQ.data ? [...groups.project, ...groups.global] : null), [agentsQ.data, groups]);
  const [query, setQuery] = useState('');
  // "Hide teammates' members": this Mac's view of this project, kept in the app's layout file.
  const [hideMates, setHideMates] = useState(() => readLayoutPrefs().teamHideTeammates.includes(vault));
  const mates = useMemo(() => teammateCount(groups), [groups]);
  const visible = useMemo(() => withoutTeammates(groups, hideMates), [groups, hideMates]);
  const shown = useMemo(() => filterGroups(visible, query, locale), [visible, query, locale]);
  /** Where a bare open lands: never on a hidden member while a shown one exists. */
  const landable = useCallback((all: NonNullable<typeof members>) => {
    const left = hideMates ? all.filter((m) => !m.readOnly) : all;
    return left.length ? left : all;
  }, [hideMates]);
  const band = useMemo(() => rows.filter((r) => r.global).map((r) => r.slug), [rows]);
  const chartTree = useMemo(() => {
    const inBand = new Set(band);
    return teamTreeOf(rows.filter((r) => !inBand.has(r.slug)), (agentsQ.data ?? []).filter((a) => !inBand.has(a.slug)));
  }, [rows, band, agentsQ.data]);

  const [slot, setSlot] = useState<TeamSlot | null>(null);
  const slotRef = useRef(slot);
  slotRef.current = slot;
  const [hostW, setHostW] = useState<number | null>(null);
  const [storedW, setStoredW] = useState<number | null>(() => readLayoutPrefs().teamListWidth);
  const [turn, setTurn] = useState<'list' | 'chat'>('chat');
  const [toast, setToast] = useState<string | null>(null);
  const kept = useKeptDraft(vault);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  // Decision 6: the list sits beside the chat only while the stage keeps its two-column width.
  useEffect(() => {
    const host = rootRef.current?.parentElement;
    if (!host) return undefined;
    const measure = () => setHostW(host.clientWidth - 32);
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(host);
    return () => ro?.disconnect();
  }, []);
  // The list's width is his (uye-listesi-daralt): dragged on its right edge, folded to photos
  // under the snap, kept in the app's layout file so a relaunch draws it the same.
  const { width: listW, compact, fits: docks } = hostW === null
    ? { width: teamListWidthOf(storedW), compact: teamListWidthOf(storedW) === TEAM_LIST_COMPACT_W, fits: true }
    : teamListLayout(hostW, storedW);
  // The magnifier on a window too narrow for the open list: the list takes its turn over the chat
  // (as on a narrow window) until a member is picked; the folded dock comes back with the chat.
  const [peek, setPeek] = useState(false);
  useEffect(() => { if (turn === 'chat') setPeek(false); }, [turn]);
  const fits = docks && !peek;
  const lastWide = useRef(compact ? TEAM_LIST_W : teamListWidthOf(storedW));
  if (!compact) lastWide.current = teamListWidthOf(storedW);
  // A folded list never filters by a search it no longer shows (a fold, or a window widened
  // back into the dock with photos only).
  useEffect(() => { if (fits && compact) setQuery(''); }, [fits, compact]);
  /** The ONE way the width changes (drag, arrow keys, magnifier). A width that would undock the
   *  list (the window too narrow for the open list beside the stage) is refused, so the edge and
   *  the photos stay; false = refused. */
  const setListWidth = useCallback((w: number, keep: boolean): boolean => {
    if (hostW !== null && !teamListLayout(hostW, w).fits) return false;
    setStoredW(w);
    if (keep) writeLayoutPrefs({ teamListWidth: w });
    return true;
  }, [hostW]);
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const left = rootRef.current?.getBoundingClientRect().left ?? 0;
    let w: number | null = null;
    const move = (ev: PointerEvent) => {
      const next = teamListDragWidth(ev.clientX - left);
      if (setListWidth(next, false)) w = next;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('tw-resizing');
      if (w !== null) setListWidth(w, true);
    };
    document.body.classList.add('tw-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const onEdgeKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setListWidth(teamListStep(listW, e.key === 'ArrowLeft' ? -1 : 1), true);
  };
  /** Photos only: the magnifier opens the list at its last width, its search focused. A window
   *  too narrow for the open list shows the list in its turn instead (its search focused there). */
  const openSearch = () => {
    if (!setListWidth(lastWide.current, true)) { setPeek(true); setTurn('list'); return; }
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>('.tw-find')?.focus());
  };

  // The ONE value the chat reads to start where the list ends (0 while the list covers it).
  const inset = fits ? listW : turn === 'chat' ? RAIL_W : 0;
  useEffect(() => { setTeamListInset(vault, inset); }, [vault, inset]);
  useEffect(() => () => setTeamListInset(vault, 0), [vault]);

  /** Leaving the new-member form in place: asks when it holds text, else it just closes.
   *  `show` puts the next view up in the SAME tick the form closes: a form closed while the new
   *  page is still drawn would start its draft again and take the slot back (its open effect). */
  const leaveNew = useCallback(async (show: () => void) => {
    const cur = edit.current();
    if (!cur || cur.target.slug !== 'new') { show(); return true; }
    const held = getDraft(vault);
    const mine = !!held && sameTarget(held.target, cur.target);
    if (mine && draftDirty(held)) {
      if (!(await edit.askDiscard(held!.target))) return false;
      show();
      edit.finish();
      return true;
    }
    if (mine) clearDraft(vault);
    show();
    edit.closeForm();
    return true;
  }, [edit, vault]);

  /** Every in-window move (Decision 4): a move that replaces the form on screen asks first. */
  const go = useCallback(async (next: TeamSlot, panel?: TeamLanding['panel']) => {
    const cur = slotRef.current;
    let shown = false;
    const show = () => { shown = true; setSlot(next); setTurn('chat'); };
    if (cur?.kind === 'new' && next.kind !== 'new') {
      if (!(await leaveNew(show))) return;
    } else if (next.kind !== 'stage' && (!cur || cur.kind === 'stage')) {
      if (!(await edit.guardAway())) return;
    }
    if (!shown) show();
    if (next.kind !== 'stage') return;
    if (panel) {
      setMemberTab(memberKey(vault, next.slug), panel.tab);
      setMemberPanelOpen(true);
      if (panel.section) scrollMemberSection(panel.section);
    }
    // The stage's one funnel asks before it replaces a form for another member.
    requestOpenAgents({ slug: next.slug, from: 'team-list' });
  }, [edit, vault, leaveNew]);

  const newMember = useCallback((global: boolean) => {
    void (async () => {
      const cur = slotRef.current;
      if ((!cur || cur.kind === 'stage') && !(await edit.guardAway())) return;
      setTurn('chat');
      await edit.start(NEW_TARGET, newSeed(global), global);
    })();
  }, [edit]);

  // The gate's landings while the window is open: a new-member draft lands in the slot; a member's
  // marks the slot and leaves the stage, the tab and the scroll to the provider.
  const register = edit.registerLander;
  useEffect(() => register((target, global) => {
    setTurn('chat');
    if (target.slug === 'new') {
      setSlot({ kind: 'new', global: getDraft(vault)?.draft.scope === 'global' || global });
      return true;
    }
    setSlot({ kind: 'stage', slug: target.slug });
    return false;
  }), [register, vault]);

  // An open request (the first, and each new nonce): once drafts and the roster are in, it lands
  // where C2's table says.
  const handled = useRef<number | null>(null);
  useEffect(() => {
    if (!edit.hydrated || handled.current === focus.nonce) return;
    const landing = landTeamRequest(focus, members && !focus.slug ? landable(members) : members, readLast(vault));
    if (!landing) return;
    handled.current = focus.nonce;
    if (landing.edit) {
      const seed = landing.edit.slug === 'new' ? newSeed(focus.global === true, focus.whiteboard) : null;
      if (landing.slot.kind === 'new') setSlot(landing.slot);
      void edit.start(landing.edit, seed, focus.global === true);
      return;
    }
    void go(landing.slot, landing.panel);
  }, [edit.hydrated, focus, members]); // eslint-disable-line react-hooks/exhaustive-deps -- by nonce

  // The member on screen deleted (its Profile's Delete): the next one in its group, else empty.
  const prevGroups = useRef<WindowGroups>(groups);
  useEffect(() => {
    const prev = prevGroups.current;
    prevGroups.current = groups;
    const s = slotRef.current;
    if (s?.kind !== 'stage' || !members || members.some((m) => m.slug === s.slug)) return;
    if (kept && kept.target.slug === s.slug) return; // its kept text shows instead
    const group = prev.global.some((m) => m.slug === s.slug) ? prev.global : prev.project.some((m) => m.slug === s.slug) ? prev.project : null;
    if (!group) return; // never listed (just made): the roster has not caught up yet
    const next = nextAfterDelete(group.filter((m) => members.some((x) => x.slug === m.slug) || m.slug === s.slug), s.slug);
    void go(next ? { kind: 'stage', slug: next } : { kind: 'empty' });
  }, [groups]); // eslint-disable-line react-hooks/exhaustive-deps -- on a roster change only

  // A kept draft for the member in the slot that can no longer be saved: its text, readable.
  const slotSlug = slot?.kind === 'stage' ? slot.slug : null;
  const keptBlock = useMemo(() => {
    if (!slotSlug || !agentsQ.data) return null;
    const a = agentsQ.data.find((x) => x.slug === slotSlug) ?? null;
    const own = a ? ownAutomation(automations, a.slug, a.implicit) : null;
    const routines = !automationsQ.data ? null : a ? [...memberRoutines(automations, a.slug, a.implicit).map((r) => r.slug), ...(own ? [own.slug] : [])] : [];
    return keptUnwritable(kept, slotSlug, a ? { readOnly: a.readOnly === true, routines } : null);
  }, [slotSlug, agentsQ.data, automationsQ.data, automations, kept]);

  // Esc: the innermost layer first; inside the chat it is the chat's. Else the window closes (the
  // draft stays: closing never asks and never loses).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = e.target instanceof Element ? e.target : null;
      const root = rootRef.current;
      if (target && target !== document.body && !root?.contains(target)) return;
      if (escBelongsToLayer({
        defaultPrevented: e.defaultPrevented,
        inPopover: !!target?.closest('[role="menu"], [role="listbox"], [data-popover]'),
        expandedTrigger: !!root?.querySelector('[aria-expanded="true"][aria-haspopup]'),
        ownEscField: !!target?.closest('[data-own-esc]'),
        modalAbove: hasModalOpen(document, root),
      })) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  // The narrow window's list turn: focus goes to its search.
  useEffect(() => {
    if (!fits && turn === 'list') rootRef.current?.querySelector<HTMLElement>('.tw-find')?.focus();
  }, [fits, turn]);

  const landing = () => {
    const slug = members ? landTeamRequest({}, landable(members), readLast(vault))?.slot : null;
    return slug ?? { kind: 'empty' as const };
  };
  /** Hiding the member whose chat is on screen moves the stage to a shown one. */
  const toggleMates = () => {
    const hide = !hideMates;
    setHideMates(hide);
    const others = readLayoutPrefs().teamHideTeammates.filter((v) => v !== vault);
    writeLayoutPrefs({ teamHideTeammates: hide ? [...others, vault] : others });
    const cur = slotRef.current;
    if (!hide || cur?.kind !== 'stage' || !members?.find((m) => m.slug === cur.slug)?.readOnly) return;
    const own = members.filter((m) => !m.readOnly);
    const next = landTeamRequest({}, own, readLast(vault))?.slot;
    if (next?.kind === 'stage') void go(next);
  };
  const draftNew = kept?.target.slug === 'new' ? newMemberScope(kept.draft.scope, canMakeGlobal).scope : null;
  const current = slotSlug ? rows.find((r) => r.slug === slotSlug) ?? null : null;

  let page: ReactNode = null;
  if (!slot) {
    page = edit.hydrated && !agentsQ.error ? null : <div className="tw-tr"><p className="tw-note tw-pad">{agentsQ.error ? t('agents.page.loadFailed') : t('agents.page.loading')}</p></div>;
  } else if (slot.kind === 'stage') {
    if (kept && keptBlock) {
      // The kept draft's target can no longer be written: the text stays readable, Save is gone.
      const line = keptBlock === 'removed' ? 'aiteam.window.removed' : keptBlock === 'readOnly' ? 'aiteam.window.keptReadOnly' : 'aiteam.window.keptRoutineGone';
      page = (
        <div className="tw-tr" data-testid="tw-removed" data-block={keptBlock}>
          <div className="tw-tbody tw-tbody--alone"><div className="tw-col">
            <p className="tw-error" role="alert">{t(line).replace('{name}', current?.title ?? slot.slug)}</p>
            <textarea className="tw-inp tw-inp--area" readOnly rows={12} value={keptDraftText(kept.draft)} data-kept-text />
            <div className="tw-btns"><span className="tw-sp" /><button type="button" className="tw-btn" onClick={() => {
              clearDraft(vault);
              edit.closeForm();
              if (keptBlock === 'removed') setSlot(landing());
            }}>{t('aiteam.window.discard')}</button></div>
          </div></div>
        </div>
      );
    }
  } else if (slot.kind === 'unknown') {
    page = <div className="tw-tr"><p className="tw-note tw-pad" data-testid="tw-unknown">{t('aiteam.window.unknown')}</p></div>;
  } else if (slot.kind === 'new') {
    const back = () => { const prev = landing(); setSlot(prev); if (prev.kind === 'stage') requestOpenAgents({ slug: prev.slug, from: 'team-list' }); };
    page = (
      <NewMemberPage global={slot.global} whiteboard={slot.whiteboard ?? focus.whiteboard}
        onCancel={() => { clearDraft(vault); edit.closeForm(); back(); }}
        onCreated={(slug, message) => { setSlot({ kind: 'stage', slug }); requestOpenAgents({ slug, from: 'team-list' }); setToast(message); }}
        onClose={onClose} />
    );
  } else if (slot.kind === 'global') {
    // The Global team is its own window (C6): ProjectInstance hands this request to it first.
    page = null;
  } else if (slot.kind === 'org') {
    page = (
      <div className="tw-tr tw-tr--org">
        <OrgView headless tree={chartTree} rows={rows} band={band} selected={null}
          onSelect={(slug) => { void go({ kind: 'stage', slug }); }}
          onTalk={(slug) => { void go({ kind: 'stage', slug }); }}
          onConversations={() => { void go(landing()); }}
          onNew={() => newMember(false)} onToast={setToast} nextRun="" />
      </div>
    );
  } else {
    page = (
      <div className="tw-tr tw-empty-page" data-testid="tw-empty">
        <p className="tw-empty">{t(scope === 'global' ? 'aiteam.window.globalEmpty' : 'aiteam.window.noMembers')}</p>
        <button type="button" className="tw-btn tw-btn--primary" onClick={() => newMember(scope === 'global')}>
          {t(scope === 'global' ? 'aiteam.window.globalNew' : 'aiteam.newTeammate')}
        </button>
      </div>
    );
  }

  const listShown = fits || turn === 'list';
  return (
    <div ref={rootRef} className="tw-window tw-dock" role="region" aria-label={t('aiteam.window.title')} data-testid="manage-members-modal"
      data-fits={fits ? 'true' : 'false'} data-turn={turn} data-slot={slot?.kind ?? 'none'}
      data-compact={fits && compact ? 'true' : undefined} style={{ '--tw-list-w': `${listW}px` } as CSSProperties}>
      {listShown && (
        <TeamListColumn scope={scope} project={vault} groups={shown} query={query} onQuery={setQuery}
          selected={slot?.kind === 'stage' ? edit.stage : null}
          newOn={slot?.kind === 'new'} orgOn={slot?.kind === 'org'}
          unsaved={unsavedSlug(kept)} draftNew={draftNew}
          onSelect={(slug) => { void go({ kind: 'stage', slug }); }}
          onNew={newMember}
          onOrg={() => { void go({ kind: 'org' }); }}
          compact={fits && compact} onOpenSearch={openSearch}
          onToast={setToast} teammates={mates} hidingTeammates={hideMates} onToggleTeammates={toggleMates} />
      )}
      {fits && (
        <div className="tw-edge" role="separator" aria-orientation="vertical" tabIndex={0} aria-label={t('aiteam.window.resize')}
          aria-valuemin={TEAM_LIST_COMPACT_W} aria-valuemax={TEAM_LIST_MAX} aria-valuenow={listW}
          style={{ left: listW }} onPointerDown={startResize} onKeyDown={onEdgeKey} data-testid="tw-edge" />
      )}
      {!fits && turn === 'chat' && (
        <div className="tw-rail">
          <button type="button" className="tw-back" title={t('aiteam.window.backToTeam')}
            onClick={() => setTurn('list')} data-testid="tw-back"><span aria-hidden="true">‹</span>{t('aiteam.window.backWord')}</button>
        </div>
      )}
      {page && (fits || turn === 'chat') && <div className="tw-slot" data-testid="tw-slot">{page}</div>}
      {toast && <div className="aiteam-toast" role="status" onClick={() => setToast(null)}>{toast}</div>}
    </div>
  );
}
