import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApi, useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { confirmAction } from '../../../lib/desktop';
import { requestManageMembers, requestOpenAgents } from '../../../lib/openAgents';
import { memberKey } from '../../sleepy/super/memberDrafts';
import { setMemberPanelOpen, setMemberTab, type MemberTab } from '../../sleepy/super/memberTabs';
import {
  beginDraft, clearDraft, flushDraft, getDraft, hydrateDrafts, isDraftsHydrated, putDraft, sameTarget,
  type DraftFields, type DraftTarget,
} from '../teamDrafts';
import { draftDirty, lastTeamKey, sectionWord, startStep } from '../teamWindowModel';
import { EditContext, useKeptDraft, type EditApi, type WindowEditing } from './windowEdit';

/**
 * The member edit gate, once per instance (plan ekip-penceresi-v2, Decision 4): mounted ABOVE
 * both the chat surface and the Team list, so a member's Profile edits the same way whether its
 * chat was opened from the list, the Super page, a notification or a link.
 *
 * It owns the ONE form open in the instance (`editing`), the edit start (`start`: start, bring
 * the kept form back, or land on it and ask) and the one rule for moves: a move that REPLACES the
 * form on screen in place asks first ("Discard changes to <section>?"); a move AWAY asks nothing
 * and keeps the text (the list shows "Unsaved"). The text itself lives in `teamDrafts` only.
 *
 * The chat surface reports which member its stage shows (`setStage`); a form is "on screen" only
 * while the stage shows its member.
 */

/** Lands on a draft's place. True = handled (the Team window showing it in its slot). */
export type EditLander = (target: DraftTarget, global: boolean) => boolean;

export interface MemberEditApi extends EditApi {
  /** The draft store was read (once per app run per project). */
  hydrated: boolean;
  askDiscard(target: DraftTarget): Promise<boolean>;
  /** Every edit start (the gate). */
  start(target: DraftTarget, original?: DraftFields | null, global?: boolean): Promise<void>;
  /** The stage switches to `to`: asks when that replaces a form with unsaved text. False = he kept editing. */
  guardMember(to: string): Promise<boolean>;
  /** A move that replaces the form on screen in place (a panel tab, the slot): same question. */
  guardAway(): Promise<boolean>;
  /** The chat surface says which member its stage shows (null = none). */
  setStage(slug: string | null): void;
  /** The member the stage shows now (null = none): the Team list's selected row follows it, so a
   *  switch he refused never highlights the wrong member. */
  stage: string | null;
  /** The Team window takes landings while it shows a slot (C2); returns its release. */
  registerLander(fn: EditLander): () => void;
  /** Close the form without touching the store (a move away keeps the text). */
  closeForm(): void;
  /** The form open now (a ref read: never stale inside an await). */
  current(): WindowEditing | null;
}

const MemberEditContext = createContext<MemberEditApi | null>(null);

export function useMemberEdit(): MemberEditApi | null {
  return useContext(MemberEditContext);
}

/** The panel tab a draft's section lives on (C3). */
export function tabOfSection(section: DraftTarget['section']): MemberTab {
  return section === 'routines' ? 'routines' : 'profile';
}

/** The section a draft scrolls in to: its `data-section` in Profile or Routines. */
function sectionAnchor(target: DraftTarget): string {
  return target.section === 'head' ? 'instructions' : target.section;
}

/** Scroll a panel section in once it is drawn (the panel mounts a frame or two after the stage). */
export function scrollMemberSection(section: string, tries = 30): void {
  if (typeof window === 'undefined') return;
  const el = document.querySelector<HTMLElement>(`#member-tabpanel [data-section="${section}"]`);
  if (el) { el.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
  if (tries > 0) window.requestAnimationFrame(() => scrollMemberSection(section, tries - 1));
}

export function MemberEditProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const vault = useVault().vault ?? '';
  const api = useApi();
  const [hydrated, setHydrated] = useState(() => isDraftsHydrated(vault));
  const [editing, setEditing] = useState<WindowEditing | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const stageRef = useRef<string | null>(null);
  const [stage, setStageState] = useState<string | null>(null);
  const landers = useRef<EditLander[]>([]);
  const kept = useKeptDraft(vault);

  // The draft store is read once per app run, before any kept line or gate answer.
  useEffect(() => {
    let live = true;
    void hydrateDrafts(vault, {
      load: () => api.get<{ settings: unknown }>('/team-draft').then((r) => r.settings),
      save: (values) => api.put('/team-draft', { settings: values }),
    }).finally(() => { if (live) setHydrated(true); });
    return () => { live = false; void flushDraft(vault); };
  }, [vault]); // eslint-disable-line react-hooks/exhaustive-deps -- once per project

  /** "Discard changes to <section>?": Keep editing (false) or Discard (true). */
  const askDiscard = useCallback(async (target: DraftTarget) => confirmAction({
    title: t('aiteam.window.leaveTitle').replace('{section}', sectionWord(target, t)),
    body: t('aiteam.window.leaveBody'),
    confirmLabel: t('aiteam.window.discard'),
    cancelLabel: t('aiteam.window.keepEditing'),
    destructive: true,
  }), [t]);

  /** Land on a draft's place: the Team window's slot when it takes it, else the member's stage
   *  with its panel open on the section's tab and the section scrolled in. */
  const land = useCallback((target: DraftTarget, global = false) => {
    for (const l of [...landers.current].reverse()) if (l(target, global)) return;
    if (target.slug === 'new') { requestManageMembers({ create: true, ...(global ? { global: true } : {}) }); return; }
    setMemberTab(memberKey(vault, target.slug), tabOfSection(target.section));
    setMemberPanelOpen(true);
    if (stageRef.current !== target.slug) requestOpenAgents({ slug: target.slug, from: 'team-list' });
    scrollMemberSection(sectionAnchor(target));
  }, [vault]);

  const start = useCallback(async (target: DraftTarget, original: DraftFields | null = null, global = false) => {
    const answer = beginDraft(vault, target);
    const held = getDraft(vault);
    const step = startStep(answer, held);
    if (step.do === 'resume' && held) {
      land(target, global);
      setEditing({ target: held.target, original: held.original });
      return;
    }
    if (step.do === 'ask' && held) {
      land(held.target);
      setEditing({ target: held.target, original: held.original });
      if (!(await askDiscard(held.target))) return;
    }
    if (answer !== 'free') clearDraft(vault);
    land(target, global);
    setEditing({ target, original });
  }, [vault, askDiscard, land]);

  const guardAway = useCallback(async () => {
    const cur = editingRef.current;
    if (!cur || cur.target.slug !== stageRef.current) return true;
    const held = getDraft(vault);
    const mine = !!held && sameTarget(held.target, cur.target);
    if (mine && draftDirty(held)) {
      if (!(await askDiscard(held!.target))) return false;
      clearDraft(vault);
      setEditing(null);
      return true;
    }
    // A form with nothing typed is no draft: it closes as he moves on.
    if (mine) clearDraft(vault);
    setEditing(null);
    return true;
  }, [vault, askDiscard]);

  const guardMember = useCallback(async (to: string) => {
    if (stageRef.current === to) return true;
    return guardAway();
  }, [guardAway]);

  const setStage = useCallback((slug: string | null) => {
    stageRef.current = slug;
    setStageState(slug);
    // The member last talked to here (Decision 8): the Team row lands on it next time.
    if (slug && vault) {
      try { window.localStorage.setItem(lastTeamKey(vault), slug); } catch { /* a refused storage only loses the landing */ }
    }
  }, [vault]);

  // Coming back to the member that holds the kept draft brings its form back.
  useEffect(() => {
    if (!hydrated || editing || !kept || !stage || kept.target.slug !== stage) return;
    setEditing({ target: kept.target, original: kept.original });
  }, [hydrated, editing, kept, stage]);

  const value: MemberEditApi = useMemo(() => ({
    vault,
    editing,
    hydrated,
    askDiscard,
    start,
    guardMember,
    guardAway,
    setStage,
    stage,
    current: () => editingRef.current,
    closeForm: () => setEditing(null),
    registerLander: (fn) => {
      landers.current.push(fn);
      return () => { landers.current = landers.current.filter((x) => x !== fn); };
    },
    startEdit: (target, original) => { void start(target, original ?? null); },
    setOriginal: (target, original) => {
      setEditing((cur) => (cur && sameTarget(cur.target, target) && !cur.original ? { target, original } : cur));
    },
    type: (target, draft, extra) => {
      const cur = editingRef.current;
      if (!cur || !sameTarget(cur.target, target)) { void start(target); return false; }
      const prev = getDraft(vault);
      const ok = putDraft(vault, {
        target,
        draft,
        original: cur.original ?? prev?.original ?? draft,
        ...(extra?.whenTouched || prev?.whenTouched ? { whenTouched: true } : {}),
        at: Date.now(),
      });
      if (!ok) void start(target);
      return ok;
    },
    finish: () => { clearDraft(vault); setEditing(null); },
  }), [vault, editing, hydrated, askDiscard, start, guardMember, guardAway, setStage, stage]);

  return (
    <MemberEditContext.Provider value={value}>
      <EditContext.Provider value={value}>{children}</EditContext.Provider>
    </MemberEditContext.Provider>
  );
}
