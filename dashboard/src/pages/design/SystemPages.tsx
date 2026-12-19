/**
 * The design system's own pages: a part (its specimens in each theme, where it is used, the tokens
 * it reads) and the theme (every token in every theme). Both take comments (C7/C8 takvim, approved
 * drawing `takvim-studio-taslak`): on a part a click or a drag on a specimen, kept with that
 * specimen's scheme; on the theme a row's bubble (a token) or Comment (the whole theme). They ride
 * on the system board's cards, listed in the same comments column the screens use.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useVault } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { LoadingSkeleton } from '../../components/common/LoadingSkeleton';
import { useBoardComments, type BoardComment } from '../../hooks/useBoardComments';
import { DesignFrame } from './DesignFrame';
import { useBox } from './ScreenStage';
import { useSpecimen, useThemes } from './useDesign';
import { CommentOverlay, isRegion, type OverlayMark, type Pt } from './studio/CommentOverlay';
import { CommentDraft, CommentGlyph, CommentsPanel, useSendComments, type DraftText } from './studio/CommentsPanel';
import { fmt, type DesignStateDto, type DesignView, type StateMaster } from './designModel';

type Scheme = 'light' | 'dark';

export interface SystemPageProps {
  state: DesignStateDto;
  go: (v: DesignView) => void;
  commenting: boolean;
  setCommenting: (on: boolean) => void;
  barSlot: HTMLElement | null;
  narrow: boolean;
}

/** Comment mode's button, in the head bar beside the page's other actions. */
function CommentToggle({ on, n, set, barSlot }: { on: boolean; n: number; set: (on: boolean) => void; barSlot: HTMLElement | null }) {
  const { t } = useI18n();
  if (!barSlot) return null;
  return createPortal(
    <button type="button" className="dsn-btn" aria-pressed={on} data-on={on ? '' : undefined} onClick={() => set(!on)} data-testid="dsn-comment-toggle">
      {t('studio.comment')} {n > 0 ? <span className="dsn-btn-n">{n}</span> : null}
    </button>,
    barSlot,
  );
}

/** Esc steps back: the draft first, then comment mode. */
function useEscBack(active: boolean, draft: boolean, dropDraft: () => void, commenting: boolean, setCommenting: (on: boolean) => void) {
  useEffect(() => {
    if (!active || (!draft && !commenting)) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (draft) dropDraft(); else setCommenting(false);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });
}

// ─── a part ──────────────────────────────────────────────────────────────────

/** A part's draft: the specimen (its scheme) and the spot in that specimen's pixels. */
interface PartDraft extends DraftText { scheme: Scheme; x: number; y: number; w?: number; h?: number }

export function ComponentPage(props: SystemPageProps & { name: string }) {
  const { t } = useI18n();
  const { state, name } = props;
  const m = state.system?.masters.find((x) => x.name === name);
  if (!state.system || !m) return <p className="dsn-empty-note">{fmt(t('studio.noComponent'), { name })}</p>;
  return <PartPage {...props} m={m} system={state.system.slug} themes={state.system.themes} />;
}

function PartPage({ state, name, go, commenting, setCommenting, barSlot, narrow, m, system, themes }: SystemPageProps & { name: string; m: StateMaster; system: string; themes: string[] }) {
  const { t } = useI18n();
  const { isActive } = useVault();
  const [ref, box] = useBox<HTMLDivElement>();
  const first = useSpecimen(name, themes[0] ?? null, state.rev);
  const comments = useBoardComments(system);
  const sender = useSendComments(system, name, `part=${name}`, undefined, 'design', `component:${name}`);
  const [draft, setDraft] = useState<PartDraft | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  useEffect(() => { setDraft(null); setFocusId(null); }, [name]);
  useEffect(() => { if (!commenting) setDraft((d) => (d?.busy ? d : null)); }, [commenting]);
  useEscBack(isActive, !!draft, () => setDraft(null), commenting, setCommenting);

  const cardId = m.cardId ?? first.data?.cardId ?? null;
  const mine = cardId ? comments.comments.filter((c) => c.elementId === cardId) : [];
  const open = mine.filter((c) => !c.resolvedAt);
  const resolved = mine.filter((c) => c.resolvedAt);
  // A phone stacks the themes so each specimen keeps a legible scale; the width left for the
  // drawing is the pane's content box less the gaps and the figure's own padding and border.
  const cols = narrow ? 1 : Math.min(2, Math.max(1, themes.length));
  const colW = Math.max(160, (box.w - PANE_PAD - (cols - 1) * COL_GAP) / cols - FIGURE_CHROME);

  const pick = (scheme: Scheme, from: Pt, to: Pt, scale: number) => {
    if (!commenting || scale <= 0) return;
    const region = isRegion(from, to);
    const x = Math.min(from.x, to.x) / scale;
    const y = Math.min(from.y, to.y) / scale;
    const size = region ? { w: Math.abs(to.x - from.x) / scale, h: Math.abs(to.y - from.y) / scale } : {};
    const at = region ? { x, y } : { x: from.x / scale, y: from.y / scale };
    setDraft((d) => (d?.busy ? d : { scheme, ...at, ...size, text: d?.text ?? '', busy: false, error: null }));
  };
  const post = async () => {
    const d = draft;
    if (!d || d.busy) return;
    const text = d.text.trim();
    if (!text) { setDraft(null); return; }
    if (!cardId) { setDraft({ ...d, error: t('studio.notReady') }); return; }
    const region = typeof d.w === 'number' && typeof d.h === 'number' && d.w > 0 && d.h > 0 ? { w: Math.max(1, Math.round(d.w)), h: Math.max(1, Math.round(d.h)) } : {};
    setDraft({ ...d, busy: true, error: null });
    try {
      const c = await comments.add({ text, elementId: cardId, ox: Math.max(0, Math.round(d.x)), oy: Math.max(0, Math.round(d.y)), scheme: d.scheme, ...region });
      setDraft(null);
      if (c) { setFocusId(c.id); setSheetOpen(true); }
    } catch (e) {
      setDraft((cur) => (cur ? { ...cur, busy: false, error: (e as Error).message || t('studio.notReady') } : cur));
    }
  };
  // Pins numbered as the column lists the open ones.
  const marksFor = (scheme: Scheme, scale: number): OverlayMark[] => open.flatMap((c, i) => {
    if ((c.scheme ?? 'light') !== scheme || c.ox === undefined || c.oy === undefined) return [];
    const region = typeof c.w === 'number' && typeof c.h === 'number' ? { w: c.w * scale, h: c.h * scale } : {};
    return [{ id: c.id, n: i + 1, x: c.ox * scale, y: c.oy * scale, ...region, focus: focusId === c.id, label: fmt(t('studio.commentN'), { n: i + 1 }) }];
  });
  const showPanel = commenting || mine.length > 0;

  return (
    <div className="dsn-component">
      <CommentToggle on={commenting} n={open.length} set={setCommenting} barSlot={barSlot} />
      <div className="dsn-component-main" ref={ref}>
        <UsedInRow key={m.name} m={m} go={go} />
        {first.data?.ux && <p className="dsn-lede">{first.data.ux}</p>}
        {commenting && <p className="dsn-hint">{t('studio.hintComment')}</p>}
        <div className="dsn-specimens" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {themes.slice(0, 2).map((th) => (
            <SpecimenCol key={th} name={name} theme={th} rev={state.rev} w={colW} commenting={commenting} busy={!!draft?.busy}
              marks={marksFor} onPick={pick} onMark={(id) => { setFocusId(id); setSheetOpen(true); }}
              draft={draft} setDraft={setDraft} onPost={() => void post()} />
          ))}
        </div>
        {first.data && first.data.tokens.length > 0 && (
          <section className="dsn-sub">
            <h4>{t('studio.tokensItReads')}</h4>
            <div className="dsn-chips">{first.data.tokens.map((k) => <span key={k} className="dsn-chip">{k}</span>)}</div>
          </section>
        )}
      </div>
      {showPanel && (
        <CommentsPanel open={open} resolved={resolved} focusId={focusId} send={sender} narrow={narrow} sheetOpen={sheetOpen} setSheetOpen={setSheetOpen}
          onResolve={(id) => void comments.act(id, 'resolve')}
          onFocus={(c) => setFocusId(c.id)}
          meta={(c) => <span className="dsn-chip">{c.scheme === 'dark' ? t('studio.dark') : t('studio.light')}{typeof c.w === 'number' ? ` · ${t('studio.region')}` : ''}</span>} />
      )}
    </div>
  );
}

const USED_IN_SHOWN = 3;

function UsedInRow({ m, go }: { m: StateMaster; go: (v: DesignView) => void }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const shown = all ? m.usedIn : m.usedIn.slice(0, USED_IN_SHOWN);
  const rest = m.usedIn.length - shown.length;
  return (
    <div className="dsn-usedin" data-testid="dsn-usedin">
      <span className="dsn-usedin-label">{t('studio.usedIn')} <span className="dsn-meta">{m.uses}</span></span>
      {m.usedIn.length === 0 && <span className="dsn-meta">{t('studio.notUsed')}</span>}
      {shown.map((u) => <button key={u.slug} type="button" className="dsn-chip dsn-chip--btn" onClick={() => go({ kind: 'flow', flow: u.slug })}>{u.name} <span className="dsn-meta">{u.cards}</span></button>)}
      {rest > 0 && <button type="button" className="dsn-chip dsn-chip--btn" onClick={() => setAll(true)}>+{rest}</button>}
    </div>
  );
}

interface SpecimenColProps {
  name: string; theme: string; rev: string; w: number; commenting: boolean; busy: boolean;
  marks: (scheme: Scheme, scale: number) => OverlayMark[];
  onPick: (scheme: Scheme, from: Pt, to: Pt, scale: number) => void;
  onMark: (id: string) => void;
  draft: PartDraft | null;
  setDraft: (f: (d: PartDraft | null) => PartDraft | null) => void;
  onPost: () => void;
}

/**
 * The one width every specimen is laid out at. A part comment's ox/oy/w/h are in these pixels, so a
 * pin left at 1440 lands on the same cell at 390 (the column only scales the drawing down). 480 is
 * about a desktop column, so there it draws near 1:1, and a phone's single column keeps ~0.7.
 */
export const SPECIMEN_W = 480;
/** .dsn-component-main's padding (2 × space-4), the specimens' gap (space-3), a figure's padding + border. */
const PANE_PAD = 32;
const COL_GAP = 12;
const FIGURE_CHROME = 26;

function SpecimenCol({ name, theme, rev, w, commenting, busy, marks, onPick, onMark, draft, setDraft, onPost }: SpecimenColProps) {
  const { t } = useI18n();
  const spec = useSpecimen(name, theme, rev);
  const scheme: Scheme = spec.data?.page.scheme ?? 'light';
  const width = SPECIMEN_W;
  const scale = Math.min(1, w / width);
  const drawnW = width * scale;
  const here = draft && draft.scheme === scheme ? draft : null;
  return (
    <figure className="dsn-specimen" data-scheme={spec.data?.page.scheme}>
      <figcaption>{theme}</figcaption>
      {spec.data
        ? (
          <div className="dsn-specimen-stage">
            <DesignFrame page={spec.data.page} width={width} fitW={w} title={`${name} · ${theme}`} />
            <CommentOverlay commenting={commenting} busy={busy} marks={marks(scheme, scale)} onMark={onMark} testId={`dsn-overlay-${scheme}`}
              onPick={(a, b) => onPick(scheme, a, b, scale)}
              draftBox={here && typeof here.w === 'number' && typeof here.h === 'number' ? { x: here.x * scale, y: here.y * scale, w: here.w * scale, h: here.h * scale } : null} />
            {here && (
              <CommentDraft draft={here} style={{ left: Math.max(4, Math.min(here.x * scale, drawnW - 236)), top: (here.y + (here.h ?? 0)) * scale + 6, width: Math.min(232, drawnW - 8) }}
                onText={(v) => setDraft((d) => (d ? { ...d, text: v } : d))} onPost={onPost} onCancel={() => setDraft(() => null)} />
            )}
          </div>
        )
        : <LoadingSkeleton shape="list" label={t('studio.loading')} />}
    </figure>
  );
}

// ─── the theme ───────────────────────────────────────────────────────────────

/** A theme draft: about one token row, or the whole theme (token null). */
interface ThemeDraft extends DraftText { token: string | null }

export function ThemePage({ state, commenting, setCommenting, barSlot, narrow }: SystemPageProps) {
  const { t } = useI18n();
  const { isActive } = useVault();
  const themes = useThemes(state.rev);
  const data = themes.data;
  const system = state.system?.slug ?? '';
  const comments = useBoardComments(system);
  const sender = useSendComments(system, t('studio.theme'), 'theme', undefined, 'design', 'theme');
  const [draft, setDraft] = useState<ThemeDraft | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  useEscBack(isActive, !!draft, () => setDraft(null), commenting, setCommenting);
  // Comment mode on the theme is the whole-theme draft (the rows' bubbles work in any mode).
  useEffect(() => {
    if (commenting) setDraft((d) => d ?? { token: null, text: '', busy: false, error: null });
    else setDraft((d) => (d && !d.busy && d.token === null ? null : d));
  }, [commenting]);
  if (!data) return <LoadingSkeleton shape="list" label={t('studio.loading')} />;

  const cards = data.cards ?? {};
  const cardIds = new Set(Object.values(cards));
  // A row's bubble rides on the default theme's card (one bubble per row, as drawn).
  const defaultCard = cards[data.defaultTheme ?? ''] ?? cards[data.themes[0]?.name ?? ''] ?? null;
  const mine = comments.comments.filter((c) => c.elementId !== undefined && cardIds.has(c.elementId));
  const open = mine.filter((c) => !c.resolvedAt);
  const resolved = mine.filter((c) => c.resolvedAt);
  const groups = [...new Set(data.rows.map((r) => r.group))];
  const n = data.themes.length + 2;

  const post = async () => {
    const d = draft;
    if (!d || d.busy) return;
    const text = d.text.trim();
    if (!text) { setDraft(null); if (d.token === null) setCommenting(false); return; }
    if (!defaultCard) { setDraft({ ...d, error: t('studio.notReady') }); return; }
    setDraft({ ...d, busy: true, error: null });
    try {
      const c = await comments.add({ text, elementId: defaultCard, ...(d.token ? { token: d.token } : {}) });
      setDraft(null);
      if (d.token === null) setCommenting(false);
      if (c) { setFocusId(c.id); setSheetOpen(true); }
    } catch (e) {
      setDraft((cur) => (cur ? { ...cur, busy: false, error: (e as Error).message || t('studio.notReady') } : cur));
    }
  };
  const draftRow = (token: string | null): ReactNode => draft && draft.token === token && (
    <tr className="dsn-tokens-draft"><td colSpan={n}>
      <CommentDraft draft={draft} onText={(v) => setDraft((d) => (d ? { ...d, text: v } : d))} onPost={() => void post()}
        onCancel={() => { setDraft(null); if (token === null) setCommenting(false); }} testId={token ? `dsn-draft-${token}` : 'dsn-draft-theme'} />
    </td></tr>
  );
  const showPanel = mine.length > 0;

  return (
    <div className="dsn-component">
      <CommentToggle on={commenting} n={open.length} set={setCommenting} barSlot={barSlot} />
      <div className="dsn-component-main dsn-theme-page" data-testid="dsn-theme-page">
        <table className="dsn-tokens">
          <thead>
            <tr><th>{t('studio.token')}</th>{data.themes.map((th) => <th key={th.name}>{th.name}{th.extends ? <span className="dsn-meta"> · {fmt(t('studio.fromBase'), { base: th.extends })}</span> : null}</th>)}<th aria-label={t('studio.comments')} /></tr>
            {draftRow(null)}
          </thead>
          {groups.map((g) => (
            <tbody key={g}>
              <tr className="dsn-tokens-group"><th colSpan={n}>{g}</th></tr>
              {data.rows.filter((r) => r.group === g).flatMap((r) => {
                const notes = open.filter((c) => c.token === r.key);
                return [
                  <tr key={r.key}>
                    <td><code>{r.key}</code></td>
                    {data.themes.map((th) => {
                      const v = r.values[th.name];
                      return (
                        <td key={th.name} data-inherited={v?.inherited ? '' : undefined} title={v?.inherited ? fmt(t('studio.inheritedFrom'), { base: th.extends ?? t('studio.itsBase') }) : undefined}>
                          {v && /^(#|rgb|hsl|oklch|color-mix)/i.test(v.value) && <span className="dsn-swatch" style={{ background: v.value }} />}
                          <code>{v?.value ?? '—'}</code>{v?.inherited && <span className="dsn-meta"> {t('studio.inherited')}</span>}
                        </td>
                      );
                    })}
                    <td className="dsn-token-bubble">
                      <button type="button" className="dsn-icon-btn" data-n={notes.length || undefined} disabled={!defaultCard}
                        aria-label={fmt(t('studio.commentOnToken'), { token: r.key })} title={fmt(t('studio.commentOnToken'), { token: r.key })}
                        onClick={() => setDraft((d) => (d?.busy ? d : { token: r.key, text: d?.text ?? '', busy: false, error: null }))} data-testid={`dsn-token-bubble-${r.key}`}>
                        {notes.length > 0 ? notes.length : <CommentGlyph />}
                      </button>
                    </td>
                  </tr>,
                  ...notes.map((c) => (
                    <tr key={c.id} className="dsn-token-note" data-focus={focusId === c.id ? '' : undefined} onClick={() => { setFocusId(c.id); setSheetOpen(true); }}>
                      <td colSpan={n}><b>{r.key}</b> · {c.text}</td>
                    </tr>
                  )),
                  <DraftRowSlot key={`${r.key}:draft`}>{draftRow(r.key)}</DraftRowSlot>,
                ];
              })}
            </tbody>
          ))}
        </table>
      </div>
      {showPanel && (
        <CommentsPanel open={open} resolved={resolved} focusId={focusId} send={sender} narrow={narrow} sheetOpen={sheetOpen} setSheetOpen={setSheetOpen}
          onResolve={(id) => void comments.act(id, 'resolve')}
          onFocus={(c) => setFocusId(c.id)}
          meta={(c: BoardComment) => <span className="dsn-chip">{c.token ?? t('studio.wholeTheme')}</span>} />
      )}
    </div>
  );
}

/** A keyed slot for a row that may be absent. */
function DraftRowSlot({ children }: { children: ReactNode }) { return <>{children}</>; }
