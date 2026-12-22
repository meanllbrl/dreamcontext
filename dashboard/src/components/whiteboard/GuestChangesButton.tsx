import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiClient } from '../../api/client';
import { useI18n } from '../../context/I18nContext';
import { useShareT } from '../apps/Sheet';
import { fetchGuestChanges, guestChangesKey, undoGuestRound, type GuestRound } from '../../lib/sharesApi';
import { usePagePoll } from '../../lib/pageCovered';
import { clock, closedRounds, connectedNames, dayOf } from '../shares/shareSheetModel';
import '../shares/ShareSheet.css';

/**
 * "Undo guest changes" on a board's top row (wb-paylasim-yetki D5, K7, frame o-menu): shown only
 * while a closed live link's guest round is not undone (the open one is in the share sheet). Each
 * round reads "Ayşe, Can · today 14:20 · 14 shapes" with its own Undo; what someone changed
 * since stays and is named.
 */
export function GuestChangesButton({ vault, slug }: { vault: string; slug: string }) {
  const t = useShareT();
  const vapi = useMemo(() => new ApiClient(vault), [vault]);
  const guestPoll = usePagePoll(30_000);
  const q = useQuery({
    queryKey: guestChangesKey(vault, slug),
    queryFn: () => fetchGuestChanges(vapi, slug),
    // Silent while the Chat covers the board (C6): the 30 s round check is the page's own.
    refetchInterval: guestPoll,
    staleTime: 5_000,
  });
  const rounds = closedRounds(q.data);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const btn = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (!rounds.length && !note) setOpen(false); }, [rounds.length, note]);
  if (!rounds.length && !open) return null;
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="wbp-sync-btn wbp-guest-undo"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => { setOpen((o) => !o); setNote(null); }}
        data-testid="wb-guest-undo"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" />
        </svg>
        <span className="wbp-guest-undo__label">{t('whiteboard.guestUndo.button')}</span>
      </button>
      {open && (
        <RoundsPopover
          anchor={btn.current}
          rounds={rounds}
          note={note}
          onClose={() => { setOpen(false); setNote(null); }}
          vault={vault}
          slug={slug}
          api={vapi}
          onNote={setNote}
        />
      )}
    </>
  );
}

function RoundsPopover({ anchor, rounds, note, onClose, vault, slug, api, onNote }: {
  anchor: HTMLElement | null; rounds: GuestRound[]; note: { text: string; bad?: boolean } | null; onClose: () => void;
  vault: string; slug: string; api: ApiClient; onNote: (n: { text: string; bad?: boolean } | null) => void;
}) {
  const t = useShareT();
  const { locale } = useI18n();
  const qc = useQueryClient();
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });
  const [busy, setBusy] = useState<string | null>(null);

  useLayoutEffect(() => {
    const r = anchor?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(380, window.innerWidth - 32);
    setPos({ top: r.bottom + 8, left: Math.max(16, Math.min(r.right - width, window.innerWidth - width - 16)), width });
  }, [anchor]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const n = e.target as Node;
      if (ref.current?.contains(n) || anchor?.contains(n)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('mousedown', onDown, true); window.removeEventListener('keydown', onKey, true); };
  }, [anchor, onClose]);

  const now = Date.now();
  const when = (iso: string) => {
    const day = dayOf(iso, now);
    if (day === 'earlier') {
      const d = new Date(iso);
      return t('whiteboard.guestUndo.on', { date: d.toLocaleDateString(locale === 'tr' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'short' }), time: clock(iso) });
    }
    return t(`whiteboard.guestUndo.${day}`, { time: clock(iso) });
  };
  const undo = async (r: GuestRound) => {
    const id = `${r.share}.${r.round}`;
    if (busy) return;
    setBusy(id); onNote(null);
    try {
      const out = await undoGuestRound(api, slug, r.share, r.round);
      onNote({ text: out.skipped.length
        ? t('liveShare.changes.skipped', { n: String(out.undone), m: String(out.skipped.length), names: out.skippedLabels.join(', ') })
        : t('liveShare.changes.done', { n: String(out.undone) }) });
    } catch (e) { onNote({ text: (e as Error).message, bad: true }); } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: guestChangesKey(vault, slug) });
    }
  };

  return createPortal(
    <div ref={ref} className="live-pop" role="dialog" aria-label={t('whiteboard.guestUndo.button')} style={pos} data-testid="wb-guest-undo-pop">
      <h3>{t('whiteboard.guestUndo.button')}</h3>
      {rounds.map((r) => (
        <div key={`${r.share}.${r.round}`} className="live-pop__row">
          <span className="live-pop__name">{connectedNames({ people: 0, guests: r.names }, (n) => t('liveShare.guestLabel', { name: n })) || t('whiteboard.guestUndo.guests')}</span>
          <span className="live-pop__meta">{when(r.at)} · {t(r.count === 1 ? 'whiteboard.guestUndo.shapes.one' : 'whiteboard.guestUndo.shapes.other', { n: String(r.count) })}</span>
          <span className="live-pop__acts">
            <button type="button" className="app-card__stop" disabled={busy !== null} onClick={() => void undo(r)}>{t('liveShare.changes.undo')}</button>
          </span>
        </div>
      ))}
      {note && <p className={note.bad ? 'live-share__err' : 'live-share__hint live-pop__note'} role="status">{note.text}</p>}
    </div>,
    document.body,
  );
}
