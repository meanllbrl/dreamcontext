import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiClient, RequestError } from '../../api/client';
import { useI18n } from '../../context/I18nContext';
import { haptic } from '../../lib/haptics';
import { BrandMark } from '../brand/BrandMark';
import { WidgetFace, type WidgetDocView, type WidgetSize } from '../apps/widget/WidgetFace';
import { PhoneSheet, PhoneSheetClose } from '../sleepy/super/PhoneSheet';
import { PgIcon } from './glass/icons';
import { PgSpark } from './PhoneInsightFace';
import type { InsightProjectView } from './PhoneInsightPicker';
import { Part } from '../../lib/parts';
import { BOARD_KEY, boardFromMac, type BoardView } from './PhoneWidgets';

/** `GET /api/widgets/gallery` (src/server/apps/widget-board.ts `GallerySource`). */
export interface GallerySourceView {
  source: 'dc' | 'app';
  key: string;
  name: string;
  vault: string;
  slug?: string;
  running?: boolean;
  /** The Threads source: one static row, folded first into the first dreamcontext group. */
  scope?: 'threads';
  widgets: Array<{ id: string; title: string; line: string; sizes: WidgetSize[]; every: number; added: boolean; state?: 'on' | 'changed' | 'off'; doc?: WidgetDocView | null; rows?: string[]; count?: number }>;
}
type GalleryWidget = GallerySourceView['widgets'][number];

export const GALLERY_KEY = ['phone-widgets', 'gallery'] as const;

/** One gallery row: the widget and the source it is added from (the Threads row sits in the
 *  dreamcontext group but is added through its own source). `choices`: the same widget offered by
 *  several projects (Waiting on you, Now): one row, and its Choose step lists each project. */
export interface GalleryRow { src: GallerySourceView; w: GalleryWidget; choices?: GalleryRow[] }
export type GalleryGroup = GallerySourceView & { sub: string | null; rows: GalleryRow[] };

const DC_IDS = ['waiting', 'now'] as const;

/**
 * The sheet's groups in order (pure, owner 2026-12-12 "App'ler üstte"): each App first, with its
 * project beside it; then ONE dreamcontext group, never one per project (before, every handed
 * Super added its own Waiting on you and Now, six projects gave twelve look-alike rows): Threads,
 * then Waiting on you and Now once each. With one project they add straight away; with several the
 * row's `choices` name each project's own copy.
 */
export function galleryGroups(sources: readonly GallerySourceView[]): GalleryGroup[] {
  const threads = sources.filter((s) => s.source === 'dc' && s.scope === 'threads');
  const dc = sources.filter((s) => s.source === 'dc' && s.scope !== 'threads');
  const apps = sources.filter((s) => s.source === 'app');
  const rowsOf = (s: GallerySourceView): GalleryRow[] => s.widgets.map((w) => ({ src: s, w }));
  const rows: GalleryRow[] = threads.flatMap(rowsOf);
  if (dc.length === 1) rows.push(...rowsOf(dc[0]));
  else if (dc.length > 1) {
    for (const id of DC_IDS) {
      const choices = dc.flatMap((s) => s.widgets.filter((w) => w.id === id).map((w) => ({ src: s, w })));
      if (choices.length) rows.push({ src: choices[0].src, w: { ...choices[0].w, added: choices.every((c) => c.w.added), count: choices.reduce((n, c) => n + (c.w.count ?? 0), 0) }, choices });
    }
  }
  const base = dc[0] ?? threads[0];
  const dcGroup: GalleryGroup[] = base && rows.length ? [{ ...base, key: 'dc', name: 'dreamcontext', vault: '', sub: null, rows }] : [];
  return [...apps.map((s) => ({ ...s, sub: s.vault, rows: rowsOf(s) })), ...dcGroup];
}

// Previews wake a sleeping App: two at a time, and only for rows on screen.
let previewsRunning = 0;
const previewLine: Array<() => void> = [];
function previewSlot(): Promise<() => void> {
  return new Promise((resolve) => {
    const go = () => {
      previewsRunning++;
      let done = false;
      resolve(() => {
        if (done) return;
        done = true;
        previewsRunning--;
        previewLine.shift()?.();
      });
    };
    if (previewsRunning < 2) go(); else previewLine.push(go);
  });
}

interface Preview { doc: WidgetDocView; image: string | null; declSha: string }

function AppThumb({ src, w, onPreview }: { src: GallerySourceView; w: GalleryWidget; onPreview: (p: Preview) => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLSpanElement | null>(null);
  const [state, setState] = useState<{ p: Preview | null; failed: boolean }>({ p: null, failed: false });
  const sent = useRef(onPreview);
  sent.current = onPreview;
  useEffect(() => {
    const el = ref.current;
    if (!el || !src.slug || src.running === false) return undefined;
    let live = true;
    let started = false;
    const start = async () => {
      if (started) return;
      started = true;
      const release = await previewSlot();
      try {
        if (!live) return;
        const p = await new ApiClient(src.vault).post<Preview>(`/apps/${encodeURIComponent(src.slug!)}/widget/preview`, { id: w.id });
        if (live) { setState({ p, failed: false }); sent.current(p); }
      } catch {
        if (live) setState({ p: null, failed: true });
      } finally { release(); }
    };
    if (typeof IntersectionObserver === 'undefined') { void start(); return () => { live = false; }; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); void start(); } });
    io.observe(el);
    return () => { live = false; io.disconnect(); };
  }, [src.slug, src.vault, src.running, w.id]);
  return (
    <span className="pg-wg-thumb" ref={ref} data-size="small">
      <span className="pg-wg-thumb-title">{w.title}</span>
      {state.p ? <span className="pg-wg-thumb-face"><WidgetFace doc={state.p.doc} image={state.p.image} size="small" ringPx={40} /></span>
        : state.failed || src.running === false ? <small className="pg-wg-thumb-none">{t('phone.widgets.gallery.noPreview')}</small>
          : <span className="pg-wd-skel-line" />}
    </span>
  );
}

function ThreadsThumb() {
  const { t } = useI18n();
  return (
    <span className="pg-wg-thumb" data-size="small" data-testid="pg-wg-thumb-threads">
      <span className="pg-wg-thumb-title"><BrandMark size={14} />{t('phone.widgets.threads.title')}</span>
      <span className="pg-wg-th-faces" aria-hidden="true">
        {[0, 1, 2, 3].map((n) => <i key={n} className="pg-th-av pg-th-av--initials" data-tone={n} />)}
      </span>
    </span>
  );
}

/** The Insight row's picture: a number over a trend, the shape every insight widget takes. */
function InsightThumb() {
  const { t } = useI18n();
  return (
    <span className="pg-wg-thumb" data-size="small">
      <span className="pg-wg-thumb-title">{t('phone.widgets.insight.title')}</span>
      <b className="pg-wg-thumb-big">126</b>
      <PgSpark points={[5, 7, 4, 6, 3, 8, 6]} className="pg-wg-thumb-spark" />
    </span>
  );
}

/** The added insights on the board (pure): `vault\nslug` of every visible lab item. */
export function addedInsights(b: BoardView | undefined): Set<string> {
  const out = new Set<string>();
  for (const i of b?.items ?? []) if (i.lab && !('hidden' in i.lab)) out.add(`${i.vault}\n${i.lab.slug}`);
  return out;
}

function DcThumb({ w }: { w: GalleryWidget }) {
  const { t } = useI18n();
  const waiting = w.id === 'waiting';
  return (
    <span className="pg-wg-thumb" data-size="small">
      <span className="pg-wg-thumb-title"><BrandMark size={14} />{t(waiting ? 'phone.widgets.waiting.title' : 'phone.widgets.now.title')}</span>
      <b className="pg-wg-thumb-big" data-tone={waiting && (w.count ?? 0) > 0 ? 'waiting' : undefined}>{w.count ?? 0}</b>
    </span>
  );
}

/**
 * Add widget (widget-ekleme-2 D4): the one way to add. dreamcontext's own widgets first (one
 * group per project whose Super was handed over), then each App with widgets in the projects the
 * phone shows. One row per widget: its live thumbnail, name, one line and Add / Added. Add puts it
 * on top of the board at its first size; the sheet stays open. An App widget's Add is the owner's
 * consent to exactly the declaration its preview showed (`declSha`).
 */
export function PhoneWidgetGallery({ onClose, logos }: { onClose: () => void; logos?: Record<string, number> }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: GALLERY_KEY,
    queryFn: () => new ApiClient(null).get<{ sources: GallerySourceView[]; insightProjects?: InsightProjectView[] }>('/widgets/gallery'),
    retry: false,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const previews = useRef(new Map<string, Preview>());
  // The Insight picker (D4): null = the gallery; { project: null } = the project step.
  const [pick, setPick] = useState<{ project: string | null } | null>(null);
  // Waiting on you / Now offered by several projects: the row whose project step is open.
  const [dcPick, setDcPick] = useState<GalleryRow | null>(null);
  const projects = q.data?.insightProjects ?? [];
  const added = addedInsights(qc.getQueryData<BoardView>(BOARD_KEY));
  const choose = () => setPick({ project: projects.length === 1 ? projects[0].vault : null });
  const back = () => setPick(pick?.project && projects.length > 1 ? { project: null } : null);
  const addLab = async (vault: string, slug: string) => {
    if (busy) return;
    setBusy(`lab:${vault}:${slug}`); setErr(null);
    try {
      boardFromMac(qc, await new ApiClient(null).post<BoardView>('/widgets/dc', { lab: { vault, slug }, on: true }));
      haptic('success');
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : t('phone.widgets.failed'));
    } finally { setBusy(null); }
  };

  const add = async (src: GallerySourceView, w: GalleryWidget) => {
    const key = `${src.key}:${w.id}`;
    if (busy) return;
    setBusy(key); setErr(null);
    try {
      if (src.source === 'dc' && src.scope === 'threads') {
        const b = await new ApiClient(null).post<BoardView>('/widgets/dc', { scope: 'threads', on: true });
        boardFromMac(qc, b);
      } else if (src.source === 'dc') {
        const b = await new ApiClient(null).post<BoardView>('/widgets/dc', { vault: src.vault, id: w.id, on: true });
        boardFromMac(qc, b);
      } else {
        const api = new ApiClient(src.vault);
        const path = `/apps/${encodeURIComponent(src.slug!)}/widget`;
        const p = previews.current.get(key) ?? await api.post<Preview>(`${path}/preview`, { id: w.id });
        try {
          await api.ownerPost(`${path}/consent`, { id: w.id, declSha: p.declSha });
        } catch (e) {
          // The declaration changed since its preview: the new one is shown and asked for again.
          if (e instanceof RequestError && e.code === 'decl_changed') {
            previews.current.set(key, await api.post<Preview>(`${path}/preview`, { id: w.id }));
          }
          throw e;
        }
        await qc.invalidateQueries({ queryKey: BOARD_KEY });
      }
      haptic('success');
      await q.refetch();
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : t('phone.widgets.failed'));
    } finally { setBusy(null); }
  };

  const groups = q.data ? galleryGroups(q.data.sources) : null;
  // The Insight row sits in the dreamcontext group (after the Apps); with none, it is that group alone.
  const firstDc = groups?.findIndex((g) => g.source === 'dc') ?? -1;
  const shown: GalleryGroup[] | null = groups && projects.length && firstDc < 0
    ? [...groups, { source: 'dc', key: 'insight', name: 'dreamcontext', vault: '', widgets: [], sub: null, rows: [] }]
    : groups;
  const insightAt = shown?.findIndex((g) => g.source === 'dc') ?? -1;
  const pickTitle = pick ? (pick.project ?? t('phone.widgets.insight.project')) : '';
  // The project step's rows follow the live gallery (an Add there re-reads it).
  const dcWord = (id: string) => (id === 'waiting' ? 'waiting' : 'now');
  const dcChoices = dcPick && groups
    ? groups.flatMap((g) => g.rows).find((r) => r.choices && r.w.id === dcPick.w.id)?.choices ?? dcPick.choices ?? []
    : [];
  return (
    <PhoneSheet
      testId="pg-wd-gallery"
      className="pg-wg-sheet"
      label={t('phone.widgets.gallery.title')}
      onClose={onClose}
      focusKey={pick ? `${pick.project ?? ''}` : dcPick ? `dc:${dcPick.w.id}` : undefined}
      handle={dcPick ? (
        <div className="phone-agenda-head pg-wi-head">
          <button type="button" className="pg-wi-back" onClick={() => setDcPick(null)} data-testid="pg-wg-dc-back">
            <PgIcon name="back" size={18} />{t('phone.widgets.gallery.title')}
          </button>
          <h2 className="phone-agenda-title pg-wi-title">{t(`phone.widgets.${dcWord(dcPick.w.id)}.title`)}</h2>
          <PhoneSheetClose testId="pg-wd-gallery-close" label={t('phone.widgets.gallery.close')} onClick={onClose} />
        </div>
      ) : pick ? (
        <div className="phone-agenda-head pg-wi-head">
          <button type="button" className="pg-wi-back" onClick={back} data-testid="pg-wi-back">
            <PgIcon name="back" size={18} />{pick.project && projects.length > 1 ? t('phone.widgets.insight.project') : t('phone.widgets.gallery.title')}
          </button>
          <h2 className="phone-agenda-title pg-wi-title">{pickTitle}</h2>
          <PhoneSheetClose testId="pg-wd-gallery-close" label={t('phone.widgets.gallery.close')} onClick={onClose} />
        </div>
      ) : (
        <div className="phone-agenda-head">
          <div className="phone-agenda-titles"><h2 className="phone-agenda-title">{t('phone.widgets.gallery.title')}</h2></div>
          <PhoneSheetClose testId="pg-wd-gallery-close" label={t('phone.widgets.gallery.close')} onClick={onClose} />
        </div>
      )}
    >
      <div className="pg-wg-body">
        {err ? <p className="pg-list-note" role="alert">{err}</p> : null}
        {dcPick ? (
          <div className="pg-wi-step" data-testid="pg-wg-dc-projects">
            {dcChoices.map(({ src, w }) => {
              const k = `${src.key}:${w.id}`;
              return (
                <div key={k} className="pg-wg-row" data-testid={`pg-wg-dc-${src.vault}`}>
                  <DcThumb w={w} />
                  <span className="pg-wg-tx"><b>{src.vault}</b><small>{t(`phone.widgets.${dcWord(w.id)}.line`)}</small></span>
                  {w.added ? (
                    <span className="pg-wg-added" data-testid="pg-wg-added"><PgIcon name="check" size={18} />{t('phone.widgets.gallery.added')}</span>
                  ) : (
                    <button type="button" className="pg-wg-add" disabled={busy !== null} onClick={() => void add(src, w)} data-testid="pg-wg-add">
                      <PgIcon name="plus" size={18} />{busy === k ? '…' : t('phone.widgets.gallery.add')}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : pick ? (
          <Part of="insight" render={(m) => <m.PhoneInsightPicker logos={logos} projects={projects} project={pick.project} onProject={(v) => setPick({ project: v })} added={added} busy={busy} onAdd={(v, s) => void addLab(v, s)} />} />
        ) : !shown ? (
          q.error ? <p className="pg-list-note" role="alert">{t('phone.widgets.failed')}</p> : <p className="pg-wg-quiet">{t('phone.widgets.gallery.loading')}</p>
        ) : shown.length === 0 ? (
          <p className="pg-wg-quiet" data-testid="pg-wg-empty">{t('phone.widgets.gallery.empty')}</p>
        ) : shown.map((g, gi) => (
          <section key={g.key} className="pg-wg-group" data-testid={`pg-wg-group-${g.source}`}>
            <h3 className="pg-wg-group-h">
              {g.source === 'dc'
                ? <span className="pg-wg-logo pg-wg-logo--dc"><BrandMark size={22} /></span>
                : <span className="pg-wg-logo" aria-hidden="true">{Array.from(g.name)[0]?.toLocaleUpperCase() ?? '·'}</span>}
              <b>{g.name}</b>
              {g.sub ? <small>{g.sub}</small> : null}
            </h3>
            {g.rows.map(({ src, w, choices }) => {
              const k = `${src.key}:${w.id}`;
              const threads = src.scope === 'threads';
              const dcWord = threads ? 'threads' : w.id === 'waiting' ? 'waiting' : 'now';
              const title = src.source === 'dc' ? t(`phone.widgets.${dcWord}.title`) : w.title;
              const line = src.source === 'dc'
                ? t(`phone.widgets.${dcWord}.line`)
                : w.line || t('phone.widgets.gallery.every').replace('{n}', String(w.every));
              return (
                <div key={k} className="pg-wg-row" data-testid={`pg-wg-row-${src.source}-${w.id}`}>
                  {threads ? <ThreadsThumb /> : src.source === 'dc' ? <DcThumb w={w} /> : <AppThumb src={src} w={w} onPreview={(p) => previews.current.set(k, p)} />}
                  <span className="pg-wg-tx"><b>{title}</b><small>{line}</small></span>
                  {choices ? (
                    <button type="button" className="pg-wg-add" onClick={() => setDcPick({ src, w, choices })} data-testid={`pg-wg-choose-${w.id}`}>
                      {w.added ? <PgIcon name="check" size={16} /> : null}{t('phone.widgets.insight.choose')}<PgIcon name="forward" size={16} />
                    </button>
                  ) : w.added && w.state !== 'changed' ? (
                    <span className="pg-wg-added" data-testid="pg-wg-added"><PgIcon name="check" size={18} />{t('phone.widgets.gallery.added')}</span>
                  ) : (
                    <button type="button" className="pg-wg-add" disabled={busy !== null || (src.source === 'app' && src.running === false)} onClick={() => void add(src, w)} data-testid="pg-wg-add">
                      <PgIcon name="plus" size={18} />{busy === k ? '…' : t('phone.widgets.gallery.add')}
                    </button>
                  )}
                </div>
              );
            })}
            {gi === insightAt && projects.length ? (
              <div className="pg-wg-row pg-wi-entry" data-testid="pg-wg-row-insight">
                <InsightThumb />
                <span className="pg-wg-tx"><b>{t('phone.widgets.insight.title')}</b><small>{t('phone.widgets.insight.line')}</small></span>
                <button type="button" className="pg-wg-add" onClick={choose} data-testid="pg-wi-choose">
                  {t('phone.widgets.insight.choose')}<PgIcon name="forward" size={16} />
                </button>
              </div>
            ) : null}
          </section>
        ))}
      </div>
    </PhoneSheet>
  );
}
