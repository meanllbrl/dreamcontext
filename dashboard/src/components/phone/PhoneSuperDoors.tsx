import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../context/I18nContext';
import type { ApiClient } from '../../api/client';
import type { OwnerInboxRow } from '../../hooks/useAgents';
import { agentFileUrl } from '../../api/client';
import type { PadStatus, SuperDigestWire, SuperId, SuperStateView } from '../../lib/superTypes';
import { SuperAgenda, type ThreadPress } from '../sleepy/super/SuperAgenda';
import { SuperScoreEntry, SuperScoreInPlace } from '../sleepy/super/SuperScoreEntry';
import type { AgendaRow } from '../sleepy/super/superHandover';
import { waitingOnYou } from '../sleepy/super/agendaGroups';
import { digestToNotepadInput } from '../sleepy/super/phoneDigest';
import { superRoute } from '../sleepy/super/superApi';
import { whiteboardPath } from '../sleepy/super/SuperContainer';
import type { ChatPanelCard, ChatPanelCardKind, ChatPanelPresentation } from '../sleepy/chat/chatPanelStore';
import { PhonePresent } from './PhonePresent';
import { GlassButton } from './glass/GlassButton';
import { PhoneSheet, PhoneSheetClose, usePhoneSheetDismiss } from '../sleepy/super/PhoneSheet';
import type { SuperJobWire } from '../handsfree/macContract';
import { TodayJobs, runningJob, type TodayJob } from '../sleepy/super/TodayJobs';
import type { TodayCtl } from '../sleepy/super/TodayTabActions';
import { AgendaFind } from '../sleepy/super/AgendaFind';
import { ScorecardCard } from '../sleepy/super/ScorecardCard';
import './phoneSuperDoors.css';

/**
 * The Super Agent's Agenda and Stage on the phone (owner 2026-12-07, direction A, replacing the two
 * always-visible pills of 2026-12-05): one Agenda button in the chat's glass header, the count of
 * what waits on him on it, opening one bottom sheet with an Agenda | Stage switch. The chat screen
 * itself carries nothing else.
 */

// ─── Agenda ─────────────────────────────────────────────────────────────────────────────

/** The header button's number: what waits on him (pink), else nothing. */
export function agendaWaiting(digest: SuperDigestWire | null, superTitle: string, syncRows: readonly OwnerInboxRow[] = []): number {
  if (!digest) return 0;
  const input = digestToNotepadInput(digest, superTitle);
  return waitingOnYou(input.state, input.look, { syncRows });
}

/** `POST /api/agent/super-stage/pad {id, status}`: his status on a line, from the phone. */
export async function postPhonePadStatus(api: ApiClient, id: string, status: PadStatus, superId: SuperId = 'main'): Promise<void> {
  await api.post(superRoute('/agent/super-stage/pad', superId), { id, status });
}

/** `POST /api/agent/super-stage/later {key, until} | {key, clear}` (telefon-ajanda-duzen C6): he puts a
 *  Waiting row off from the phone, or brings it back now (`null`). Main's record only, as on the Mac. */
export async function postPhoneLater(api: ApiClient, key: string, until: number | null): Promise<void> {
  await api.post('/agent/super-stage/later', until === null ? { key, clear: true } : { key, until });
}

// ─── A widget's tap (widget-ekleme-2 C7) ────────────────────────────────────────────────

// Moved to ./phoneAgendaRequest (telefon-kucuk-paket C2: the home's widgets ask for the Agenda
// without reaching it); this old home re-exports the names.
import { AGENDA_EVENT, takePhoneAgenda, type AgendaFocus } from './phoneAgendaRequest';
export { requestPhoneAgenda, takePhoneAgenda, type AgendaFocus } from './phoneAgendaRequest';

/** A phone Super chat takes a widget's request: at mount, and when one arrives while it is up. */
export function usePhoneAgendaRequest(vault: string | null, enabled: boolean, open: (focus: AgendaFocus) => void): void {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!enabled || !vault) return undefined;
    const check = () => { const f = takePhoneAgenda(vault); if (f) openRef.current(f); };
    check();
    window.addEventListener(AGENDA_EVENT, check);
    return () => window.removeEventListener(AGENDA_EVENT, check);
  }, [vault, enabled]);
}

// ─── Stage ──────────────────────────────────────────────────────────────────────────────

/** One row of the phone's Stage tab: a card or a named group of cards. */
export interface StageEntry {
  id: string;
  title: string;
  /** What the row is: `pictures` (n), `page`, `pdf`, `video`, `board`, `link`, `mac`. */
  what: 'pictures' | 'page' | 'pdf' | 'video' | 'board' | 'link' | 'mac';
  /** The files the viewer opens; empty for a link or a Mac-only card. */
  cards: ChatPanelCard[];
  /** An https page that opens in the phone's browser. */
  url?: string;
}

/** Cards the Stage tab never lists: the Super's own conversation pieces and its widgets. */
const NOT_SHOWN = new Set(['chat', 'team', 'agenda', 'member']);

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** A `web` card names any file the Mac shows; the phone opens it by what the file is. */
function webKind(ref: string): ChatPanelCardKind {
  const p = ref.split(/[?#]/)[0];
  if (/\.pdf$/i.test(p)) return 'pdf';
  if (/\.(png|jpe?g|gif|webp)$/i.test(p)) return 'image';
  if (/\.(mp4|mov|webm)$/i.test(p)) return 'video';
  if (/\.md$/i.test(p)) return 'md';
  return 'html';
}

export function phoneCardOf(kind: string, ref: string, title: string | undefined, design?: ChatPanelCard['design']): ChatPanelCard | null {
  if (!ref) return null;
  // A `whiteboard` card's ref is a board slug: a design's opens on its screens, a plain board on the Mac only.
  if (kind === 'whiteboard') {
    const path = design ? whiteboardPath(ref) : null;
    return path ? { path, kind: 'board', title: title || ref, design } : null;
  }
  const k: ChatPanelCardKind | null = kind === 'image' ? 'image' : kind === 'pdf' ? 'pdf' : kind === 'video' ? 'video'
    : kind === 'board' ? 'board'
    : kind === 'web' ? webKind(ref) : null;
  return k ? { path: ref, kind: k, title: title || baseName(ref) } : null;
}

/** What a card does on the phone: a project file opens in the full-screen viewer, an https page in
 *  the phone's browser, anything else (a local server, a task or note card, the live browser) only
 *  on the Mac (null).
 *
 *  THE ONE RULE for both doors to a card (owner 2026-12-10: "bu çiplerdeki sunumlar açılmıyor ama
 *  aynı sunum stage'den gittiğimde açılıyor"): the Stage tab's rows (`stageEntries`) and the chips
 *  under a Super answer (`phoneShowsOf` in TurnCardTiles) both read it, so a card never opens one
 *  way from the Stage and another (or not at all) from the chat. Pure. */
export function phoneOpenOf(kind: string, ref: string, title: string | undefined, design?: ChatPanelCard['design']): { card: ChatPanelCard } | { url: string } | null {
  if (kind === 'web' && /^https:\/\//i.test(ref)) return { url: ref };
  // Any other address (http://localhost:5173, a custom scheme) is the Mac's: the phone cannot reach it.
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return null;
  const card = phoneCardOf(kind, ref, title, design);
  return card ? { card } : null;
}

/**
 * The Stage tab's rows from the remote view, newest first. Pure. A group of presentable cards is
 * ONE row (a set of pictures swipes); an https page opens in the browser; a card with no address
 * here (the live browser, a local server, a task or note card) is listed as the Mac's.
 */
export function stageEntries(stage: Pick<SuperStateView, 'containers' | 'groups'> | null): StageEntry[] {
  if (!stage) return [];
  const byId = new Map(stage.containers.map((c) => [c.id, c]));
  const grouped = new Set<string>();
  const out: StageEntry[] = [];
  const fromCards = (id: string, title: string, list: typeof stage.containers): StageEntry | null => {
    const cards = list.map((c) => phoneOpenOf(c.kind, c.ref, c.title, c.design)).flatMap((o) => (o && 'card' in o ? [o.card] : []));
    if (cards.length === 0) return null;
    const kinds = new Set(cards.map((c) => c.kind));
    const what: StageEntry['what'] = kinds.size === 1 && kinds.has('image') ? 'pictures'
      : cards.length === 1 ? (cards[0].kind === 'pdf' ? 'pdf' : cards[0].kind === 'video' ? 'video' : cards[0].kind === 'board' ? 'board' : 'page')
      : 'page';
    return { id, title: title || cards[0].title, what, cards };
  };
  for (const g of stage.groups) {
    const list = g.cards.map((id) => byId.get(id)).filter((c): c is NonNullable<typeof c> => !!c && !NOT_SHOWN.has(c.kind));
    const e = fromCards(`g:${g.id}`, g.name, list);
    if (!e) continue;
    for (const c of list) grouped.add(c.id);
    out.push(e);
  }
  for (const c of stage.containers) {
    if (grouped.has(c.id) || NOT_SHOWN.has(c.kind)) continue;
    const opens = phoneOpenOf(c.kind, c.ref, c.title, c.design);
    if (opens && 'url' in opens) {
      let host = opens.url;
      try { host = new URL(opens.url).host; } catch { /* the ref as it is */ }
      out.push({ id: c.id, title: c.title || host, what: 'link', cards: [], url: opens.url });
      continue;
    }
    const e = fromCards(c.id, c.title ?? '', [c]);
    out.push(e ?? { id: c.id, title: c.title || (c.kind === 'browser' ? 'Browser' : c.kind), what: 'mac', cards: [] });
  }
  // The newest card is the last one the Super put up; a group sits where its first card was.
  const order = new Map(stage.containers.map((c, i) => [c.id, i]));
  const at = (e: StageEntry) => (e.id.startsWith('g:')
    ? Math.max(...stage.groups.find((g) => `g:${g.id}` === e.id)!.cards.map((id) => order.get(id) ?? -1))
    : order.get(e.id) ?? -1);
  return out.sort((a, b) => at(b) - at(a));
}

/** How many rows the Stage tab counts: what opens on the phone. */
export const stageCount = (entries: StageEntry[]) => entries.filter((e) => e.what !== 'mac').length;

/** A job still at work (or waiting on him): not ended, not stopped. */
export const jobRuns = (j: Pick<SuperJobWire, 'state'>) => j.state === 'working' || j.state === 'asking' || j.state === 'idle';

/** The running rows of the sheet: the digest's own list, main's and a member's alike. `jobs` (the
 *  live list's) only while an older Mac sends none. Pure. */
export function phoneRunning(digest: SuperDigestWire | null, jobs: readonly SuperJobWire[], t: (k: string) => string): { jobs: TodayJob[]; opens: ReadonlySet<string> } {
  if (digest?.running) {
    // Only what is his to answer says so (the very rows of Waiting on you).
    const asks = new Set(digest.waiting.filter((w) => !w.own).map((w) => w.sessionId));
    return {
      jobs: digest.running.map((r) => runningJob(r.kind === 'child' && !r.title ? { ...r, title: r.key.slice(0, 8) } : r, t, r.kind === 'child' && asks.has(r.key))),
      opens: new Set(digest.running.filter((r) => r.kind === 'child').map((r) => r.key)),
    };
  }
  const live = jobs.filter(jobRuns);
  return {
    jobs: live.map((j): TodayJob => ({ sid: j.conversationId, title: j.title, startedAt: j.startedAt, ...(j.lastLine ? { lastLine: j.lastLine } : {}), asking: j.state === 'asking' })),
    opens: new Set(live.map((j) => j.conversationId)),
  };
}

// ─── The header's button ────────────────────────────────────────────────────────────────

/** The Agenda button in the Super chat's glass header (owner 2026-12-07, direction A): one round
 *  glass control beside search, what waits on him as a pink count on it. Opens the sheet. */
export function PhoneSuperDoorButton({ waiting, onOpen }: { waiting: number; onOpen: () => void }) {
  const { t } = useI18n();
  const label = waiting > 0
    ? `${t('super.phoneAgenda.open')}: ${t('super.phoneAgenda.waiting').replace('{n}', String(waiting))}`
    : t('super.phoneAgenda.open');
  return (
    <GlassButton icon="agenda" label={label} onClick={onOpen} className="pg-super-door" testId="phone-super-door">
      {waiting > 0 ? <b className="pg-super-door-n" data-testid="phone-super-door-n" aria-hidden="true">{waiting > 99 ? '99+' : waiting}</b> : null}
    </GlassButton>
  );
}

// ─── The sheet: Agenda | Stage ──────────────────────────────────────────────────────────

export type SuperSheetTab = 'agenda' | 'stage';

/**
 * The Super's sheet on the phone (direction A): the phone's one bottom sheet (`PhoneSheet`) with an
 * Agenda | Stage switch (the phone's segmented control). Agenda is the desktop's own notepad
 * (`SuperAgenda`) from the digest the Mac pushes: the circle sets a status
 * (`POST /api/agent/super-stage/pad`, marked for his next message), a line's comment icon drops
 * it into the chat's composer as an About chip and the sheet slides away, so he writes at once; a
 * line's press shows that line's thread. Stage is what the Super has on its stage, newest first;
 * a page, a PDF or a set of pictures opens in the full-screen viewer (`PhonePresent`), what only
 * the Mac can open says so and does not open.
 */
export function PhoneSuperSheet({ tab, onTab, digest, stage, stageLoading, jobs = NO_JOBS, onJob, vault, onClose, onPadStatus, onLater, onWriteAbout, onThread, threadRowKey, focusSection, scorecard, syncRows }: {
  /** The brain sync's rows that wait on him, as the Mac's Today lists them (main's sheet only). */
  syncRows?: OwnerInboxRow[];
  /** Main's sheet (plan super-yildiz D9): the Stage tab's first row opens the Super's Scorecard. */
  scorecard?: boolean;
  /** Later on a Waiting row (C6, main's sheet only): absent = no Later in the long-press menu. */
  onLater?: (key: string, until: number | null) => Promise<void>;
  tab: SuperSheetTab;
  /** A widget's tap (C7): `now` scrolls the Agenda to the Super's own lines once it is drawn. */
  focusSection?: AgendaFocus | null;
  onTab: (tab: SuperSheetTab) => void;
  digest: SuperDigestWire | null;
  stage: SuperStateView | null;
  /** The first stage read is on its way. */
  stageLoading: boolean;
  /** The work the Super gave out (`live-chats` `supers[].jobs`, the change hub keeps it live):
   *  each running job is a line of the Agenda's Working section; a press opens that chat, watched from here. */
  jobs?: readonly SuperJobWire[];
  onJob?: (conversationId: string) => void;
  vault: string | null;
  onClose: () => void;
  onPadStatus: (id: string, status: PadStatus) => Promise<void>;
  /** A line's comment icon: its About chip into the chat's composer (the sheet then goes). */
  onWriteAbout: (row: AgendaRow) => void;
  /** A line's press: the chat shows only that line's messages (the sheet then goes). */
  onThread: (press: ThreadPress) => boolean;
  threadRowKey: string | null;
}) {
  const { t } = useI18n();
  const input = useMemo(() => (digest ? digestToNotepadInput(digest, t('super.centre.name')) : null), [digest, t]);
  const waiting = input ? waitingOnYou(input.state, input.look, { syncRows }) : 0;
  const entries = useMemo(() => stageEntries(stage), [stage]);
  const running = useMemo(() => phoneRunning(digest, jobs, t), [digest, jobs, t]);
  const shown = stageCount(entries);
  const title = t('super.centre.name');
  // The viewer is drawn on the body after the sheet (which is drawn there too), never inside it: the
  // sheet moves with a transform, which would pin a fixed child to the sheet's box, its drag would
  // follow a swipe through the pictures, and inside the pane it would sit under the sheet's scrim.
  // Closing it leaves the sheet where he was.
  const [open, setOpen] = useState<{ p: ChatPanelPresentation; slide: string; pair: boolean } | null>(null);
  // The Agenda's search sits in the sheet's head row beside ✕ (D4), so its state lives here.
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const closeSearch = () => { setSearchOpen(false); setQuery(''); };
  const onSearch = useCallback((o: boolean) => { setSearchOpen(o); if (!o) setQuery(''); }, []);
  // `Now` opens the Agenda at the Super's own lines ("Super is on it"), once they are drawn.
  const hasInput = !!input;
  useEffect(() => {
    if (focusSection !== 'now' || tab !== 'agenda' || !hasInput) return undefined;
    const timer = window.setTimeout(() => {
      const sec = document.querySelector<HTMLElement>('[data-testid="phone-agenda"] [data-section="super"]');
      if (sec && typeof sec.scrollIntoView === 'function') sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, 320);
    return () => window.clearTimeout(timer);
  }, [focusSection, tab, hasInput]);
  // The Super's Scorecard, opened from the Stage tab's first row; leaving the tab closes it.
  const [scoreOpen, setScoreOpen] = useState(false);
  // Search is about the lists: opening it brings them back.
  useEffect(() => { if (searchOpen) setScoreOpen(false); }, [searchOpen]);
  useEffect(() => { if (tab !== 'stage') setScoreOpen(false); }, [tab]);
  const openEntry = (e: StageEntry) => {
    if (e.url) { window.open(e.url, '_blank', 'noopener,noreferrer'); return; }
    if (e.cards.length === 0) return;
    setOpen({ p: { id: e.id, title: e.title, cards: e.cards, at: 0, ...(e.what === 'pictures' && e.cards.length > 1 ? { layout: 'filmstrip' as const } : {}) }, slide: e.cards[0].path, pair: false });
  };
  return (
    <>
    <PhoneSheet
      testId="phone-super-sheet"
      className="pg-super-sheet"
      label={title}
      focusKey={tab}
      onClose={onClose}
      handle={(
        <>
          <div className="phone-agenda-head">
            <div className="phone-agenda-titles"><h2 className="phone-agenda-title">{title}</h2></div>
            {/* A direct child of the head row: open, the field grows over the title (AgendaFind
                measures from its parent's left edge), ✕ stays beside it. */}
            {tab === 'agenda' && input && (
              <AgendaFind open={searchOpen} query={query} onOpen={() => setSearchOpen(true)} onClose={closeSearch} onQuery={setQuery} />
            )}
            <PhoneSheetClose testId="phone-super-sheet-close" label={t('super.phoneAgenda.close')} onClick={onClose} />
          </div>
          <span className="pg-seg pg-super-seg" role="tablist" aria-label={title}>
            <button type="button" role="tab" aria-selected={tab === 'agenda'} className={`pg-seg-b${tab === 'agenda' ? ' pg-seg-b--on' : ''}`}
              onClick={() => onTab('agenda')} data-testid="phone-super-tab-agenda">
              {t('super.phoneAgenda.strip')}
              {waiting > 0 ? <b className="pg-super-door-n" aria-label={t('super.phoneAgenda.waiting').replace('{n}', String(waiting))}>{waiting}</b> : null}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'stage'} className={`pg-seg-b${tab === 'stage' ? ' pg-seg-b--on' : ''}`}
              onClick={() => onTab('stage')} data-testid="phone-super-tab-stage">
              {t('phone.stage.title')}
              {shown > 0 ? <small className="pg-super-seg-n">{shown}</small> : null}
            </button>
          </span>
        </>
      )}
    >
      {tab === 'agenda'
        ? <AgendaTab input={input} syncRows={syncRows} running={running} onJob={onJob} onPadStatus={onPadStatus} onLater={onLater} onWriteAbout={onWriteAbout} onThread={onThread} threadRowKey={threadRowKey}
            searchOpen={searchOpen} query={query} onSearch={onSearch} onQuery={setQuery} scorecard={scorecard ? title : undefined} />
        : scorecard && scoreOpen
          ? (
            <div className="pg-super-score" data-testid="phone-stage-scorecard">
              <button type="button" className="pg-super-score-back" data-testid="phone-stage-scorecard-back" onClick={() => setScoreOpen(false)}>
                <svg className="pg-icon" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
                {t('phone.stage.scorecard')}
              </button>
              <ScorecardCard slug="super" variant="full" phone name={title} />
            </div>
          )
          : <StageTab entries={entries} running={running} onJob={onJob} loading={stageLoading && !stage} vault={vault} onOpen={openEntry} onScorecard={scorecard ? () => setScoreOpen(true) : undefined} />}
    </PhoneSheet>
    {open && typeof document !== 'undefined' && createPortal(
      <ViewerLayer onClose={() => setOpen(null)}>
        <PhonePresent
          p={open.p}
          vault={vault}
          session=""
          slide={open.slide}
          pair={open.pair}
          onSlide={(slide) => setOpen((o) => (o ? { ...o, slide } : o))}
          onPair={(pair) => setOpen((o) => (o ? { ...o, pair } : o))}
          onClose={() => setOpen(null)}
        />
      </ViewerLayer>,
      document.body,
    )}
    </>
  );
}

/**
 * The full-screen viewer over the sheet is its own layer: the phone's back gesture and Escape close
 * the viewer alone and leave him on the sheet; a second back closes the sheet. Its history entry
 * carries the sheet's state under it, so the sheet still finds its own mark there and stays open.
 * Closed any other way (✕, a swipe), the entry is unwound.
 */
export function ViewerLayer({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const mark = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // A tick late, as the sheet does: an effect run twice in development must not push and unwind in a race.
    const pushed = setTimeout(() => window.history.pushState({ ...(window.history.state ?? {}), phoneViewer: mark }, ''), 0);
    const onPop = () => { if (window.history.state?.phoneViewer !== mark) closeRef.current(); };
    // Capture on window: runs before the sheet's own Escape listener on the document, and stops it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(pushed);
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey, true);
      if (window.history.state?.phoneViewer === mark) window.history.back();
    };
  }, []);
  return <>{children}</>;
}

function AgendaTab({ input, syncRows, running, onJob, onPadStatus, onLater, onWriteAbout, onThread, threadRowKey, searchOpen, query, onSearch, onQuery, scorecard }: {
  input: ReturnType<typeof digestToNotepadInput> | null;
  syncRows?: OwnerInboxRow[];
  running: ReturnType<typeof phoneRunning>;
  onJob?: (conversationId: string) => void;
  onPadStatus: (id: string, status: PadStatus) => Promise<void>;
  onLater?: (key: string, until: number | null) => Promise<void>;
  onWriteAbout: (row: AgendaRow) => void;
  onThread: (press: ThreadPress) => boolean;
  threadRowKey: string | null;
  /** The head row's search (the sheet owns it). */
  searchOpen: boolean;
  query: string;
  onSearch: (open: boolean) => void;
  onQuery: (q: string) => void;
  /** The main Super's sheet: its Scorecard row at the top, the card in place (no new screen). */
  scorecard?: string;
}) {
  const { t } = useI18n();
  const dismiss = usePhoneSheetDismiss();
  const [scoreOpen, setScoreOpen] = useState(false);
  // Search is about the lists: opening it brings them back.
  useEffect(() => { if (searchOpen) setScoreOpen(false); }, [searchOpen]);
  // The running jobs are the Agenda's own Working lines (the desktop's rows): a press opens that job's chat.
  // The column has no search of its own (the Mac's tab row drives it): the sheet's head row carries it.
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const ctl = useMemo<TodayCtl>(() => ({ picked, searchOpen, query, adding, onPick: setPicked, onSearch: onSearch, onQuery: onQuery, onAdding: setAdding }), [picked, searchOpen, query, adding, onSearch, onQuery]);
  const working = useMemo(() => ({
    jobs: running.jobs,
    canOpen: (sid: string) => !!onJob && running.opens.has(sid),
    onOpen: (sid: string) => { dismiss(); onJob?.(sid); },
  }), [running, onJob, dismiss]);
  if (!input) return <p className="pg-super-empty" data-testid="phone-agenda-empty">{t('super.phoneAgenda.empty')}</p>;
  return (
    <div className="pg-super-agenda" data-testid="phone-agenda">
      <SuperAgenda
        state={input.state}
        look={input.look}
        size="column"
        canShowChild={() => false}
        canOpenMember={false}
        remote
        touch
        filter={false}
        working={working}
        syncRows={syncRows}
        ctl={ctl}
        {...(scorecard !== undefined ? (scoreOpen
          ? { only: <SuperScoreInPlace name={scorecard} phone onBack={() => setScoreOpen(false)} /> }
          : { scoreTab: <SuperScoreEntry onOpen={() => setScoreOpen(true)} /> }) : {})}
        onLater={onLater}
        onShowChild={() => { /* the phone never shows a child */ }}
        onShowQuestion={() => dismiss()}
        onPadStatus={onPadStatus}
        onWriteAbout={(row) => { onWriteAbout(row); dismiss(); }}
        onThread={(press) => { const on = onThread(press); dismiss(); return on; }}
        threadRowKey={threadRowKey}
      />
    </div>
  );
}

function thumbOf(vault: string | null, e: StageEntry): ReactNode {
  const first = e.cards[0];
  if (first?.kind === 'image') return <img src={agentFileUrl(vault, first.path, { raw: true, thumb: 256 })} alt="" loading="lazy" />;
  return null;
}

const NO_JOBS: readonly SuperJobWire[] = [];

function StageTab({ entries, running, onJob, loading, vault, onOpen, onScorecard }: { entries: StageEntry[]; running: ReturnType<typeof phoneRunning>; onJob?: (conversationId: string) => void; loading: boolean; vault: string | null; onOpen: (e: StageEntry) => void; onScorecard?: () => void }) {
  const { t } = useI18n();
  const dismiss = usePhoneSheetDismiss();
  const onPhone = entries.filter((e) => e.what !== 'mac');
  const macOnly = entries.filter((e) => e.what === 'mac');
  const whatOf = (e: StageEntry) => (e.what === 'pictures'
    ? t('phone.stage.pictures').replace('{n}', String(e.cards.length))
    : t(`phone.stage.${e.what}`));
  const row = (e: StageEntry) => (
    <button key={e.id} type="button" className="pg-super-stage-row" data-testid="phone-stage-row" data-what={e.what}
      disabled={e.what === 'mac'} onClick={() => onOpen(e)}>
      <span className="pg-super-stage-thumb" data-what={e.what}>
        {thumbOf(vault, e)}
        <em>{e.what === 'pictures' ? e.cards.length : t(`phone.stage.tag.${e.what}`)}</em>
      </span>
      <span className="pg-super-stage-tx">
        <b>{e.title}</b>
        <small>{e.what === 'mac' ? t('phone.stage.macOnly') : whatOf(e)}</small>
      </span>
      {e.what !== 'mac' && <svg className="pg-icon pg-super-stage-chev" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>}
    </button>
  );
  return (
    <div className="pg-super-stage" data-testid="phone-stage">
      {onScorecard && (
        <button type="button" className="pg-super-stage-row" data-testid="phone-stage-scorecard-row" data-what="scorecard" onClick={onScorecard}>
          <span className="pg-super-stage-thumb" data-what="scorecard"><em aria-hidden="true">★</em></span>
          <span className="pg-super-stage-tx">
            <b>{t('phone.stage.scorecard')}</b>
            <small>{t('phone.stage.scorecardSub')}</small>
          </span>
          <svg className="pg-icon pg-super-stage-chev" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
        </button>
      )}
      {/* What it works on now, the Agenda's own Working rows (one component, one list). */}
      {running.jobs.length > 0 && (
        <div className="today-col pg-super-stage-running" data-touch="true" data-testid="phone-stage-running">
          <h3 className="pg-super-stage-h">{t('super.phoneJobs.working')} <span>{running.jobs.length}</span></h3>
          <TodayJobs jobs={running.jobs} touch canOpen={(sid) => !!onJob && running.opens.has(sid)} onOpen={(sid) => { dismiss(); onJob?.(sid); }} />
        </div>
      )}
      {loading ? <p className="pg-super-empty">{t('phone.stage.loading')}</p>
        : entries.length === 0 && running.jobs.length > 0 ? null
        : entries.length === 0 ? <p className="pg-super-empty" data-testid="phone-stage-empty">{t('phone.stage.empty')}</p>
        : (
          <>
            {onPhone.length > 0 && <h3 className="pg-super-stage-h">{t('phone.stage.onStage')} <span>{onPhone.length}</span></h3>}
            {onPhone.map(row)}
            {macOnly.length > 0 && <h3 className="pg-super-stage-h">{t('phone.stage.macHead')} <span>{macOnly.length}</span></h3>}
            {macOnly.map(row)}
          </>
        )}
    </div>
  );
}
