import { useSyncExternalStore, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { ApiClient, RequestError } from '../../api/client';
import { useI18n } from '../../context/I18nContext';
import { haptic } from '../../lib/haptics';
import { labClientFor } from './LabScope';
import { PgIcon } from './glass/icons';

/**
 * The ↻ of an insight widget (insight-widget D12): asks the Mac to sync THAT insight now
 * (`POST /api/lab/sync { slug, force:'user' }` in its project's scope, the Lab page's own
 * refresh), in place, never a hard refresh. One refresh per insight at a time, shared by its face
 * and its sheet; the result is named (updated, unchanged, failed again, Mac unreachable) for a few
 * seconds and then the face's normal foot returns. The new number comes from the board's re-read
 * (the sync writes the cache, the `widgets` kind moves), never from this answer. The error text
 * of a failed source is never read.
 */

export type RefreshState = 'idle' | 'running' | 'ok' | 'unchanged' | 'failed' | 'unreachable' | 'gone';

/** The server holds the request open (one insight may take 180 s); the phone waits a little longer. */
export const REFRESH_WAIT_MS = 190_000;
/** How long a result line stays before the normal foot returns. */
export const REFRESH_RESULT_MS = 4_000;

interface SyncAnswer { results?: Array<{ slug?: string; status?: string }>; failed?: Array<{ slug?: string; status?: string }> }

/** What one sync answer means for this insight (pure): `POST /api/lab/sync` answers 200 with the
 *  failure in `failed[]` on a source error, so the status is read, never the HTTP success alone. */
export function syncResultKind(r: SyncAnswer | null | undefined, slug: string): 'ok' | 'unchanged' | 'failed' {
  const mine = (xs: SyncAnswer['results']) => (Array.isArray(xs) ? xs.find((x) => x?.slug === slug) ?? (xs.length === 1 ? xs[0] : undefined) : undefined);
  if (mine(r?.failed)) return 'failed';
  const s = mine(r?.results)?.status;
  if (s === 'ok') return 'ok';
  if (s === 'fresh' || s === 'skipped') return 'unchanged';
  return 'failed';
}

/** Statuses a tunnel or the app's own deadline gives when the Mac itself did not answer. */
const NOT_THE_MAC = new Set([0, 502, 503, 504, 520, 521, 522, 523, 524, 530]);

/** One refresh against the Mac: the answer's kind, `gone` on a 404, `failed` on any other answer
 *  of the Mac's (the error text is never read), `unreachable` on a network error, a gateway that
 *  could not reach it, or after {@link REFRESH_WAIT_MS}. */
export async function runInsightRefresh(
  vault: string,
  slug: string,
  post: (body: unknown) => Promise<SyncAnswer> = (body) => new ApiClient(vault).post<SyncAnswer>('/lab/sync', body),
  waitMs = REFRESH_WAIT_MS,
): Promise<Exclude<RefreshState, 'idle' | 'running'>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const late = new Promise<'unreachable'>((resolve) => { timer = setTimeout(() => resolve('unreachable'), waitMs); });
  try {
    return await Promise.race([
      post({ slug, force: 'user' }).then((r) => syncResultKind(r, slug)),
      late,
    ]);
  } catch (e) {
    if (e instanceof RequestError && e.status === 404) return 'gone';
    if (e instanceof RequestError && !NOT_THE_MAC.has(e.status)) return 'failed';
    return 'unreachable';
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

// ─── One state per insight, shared by its face and its sheet ─────────────────────────────

const states = new Map<string, RefreshState>();
const listeners = new Set<() => void>();
const resetTimers = new Map<string, ReturnType<typeof setTimeout>>();
const keyOf = (vault: string, slug: string) => `${vault}\n${slug}`;
const emit = () => { for (const l of listeners) l(); };
function set(k: string, s: RefreshState): void { states.set(k, s); emit(); }

export function refreshStateOf(vault: string, slug: string): RefreshState {
  return states.get(keyOf(vault, slug)) ?? 'idle';
}

/** Tests only. */
export function resetInsightRefreshForTests(): void {
  for (const t of resetTimers.values()) clearTimeout(t);
  resetTimers.clear();
  states.clear();
  emit();
}

/**
 * Start this insight's refresh unless one is running (one in flight per insight). `asleep` = the
 * phone already knows the Mac is out of reach: said at once, nothing is sent. `onSettled` runs
 * after an answer that wrote or checked the cache (the board re-reads).
 */
export function startInsightRefresh(vault: string, slug: string, opts: {
  asleep?: boolean;
  onSettled?: (state: Exclude<RefreshState, 'idle' | 'running'>) => void;
  run?: typeof runInsightRefresh;
} = {}): boolean {
  const k = keyOf(vault, slug);
  if (states.get(k) === 'running') return false;
  const prior = resetTimers.get(k);
  if (prior) { clearTimeout(prior); resetTimers.delete(k); }
  const finish = (r: Exclude<RefreshState, 'idle' | 'running'>) => {
    set(k, r);
    haptic(r === 'ok' || r === 'unchanged' ? 'success' : 'error');
    if (r === 'ok' || r === 'unchanged') void labClientFor(vault).invalidateQueries({ queryKey: ['lab'] });
    opts.onSettled?.(r);
    resetTimers.set(k, setTimeout(() => { resetTimers.delete(k); if (states.get(k) === r) set(k, 'idle'); }, REFRESH_RESULT_MS));
  };
  if (opts.asleep) { finish('unreachable'); return true; }
  set(k, 'running');
  void (opts.run ?? runInsightRefresh)(vault, slug).then(finish, () => finish('unreachable'));
  return true;
}

export function useInsightRefresh(vault: string, slug: string): RefreshState {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => refreshStateOf(vault, slug),
    () => refreshStateOf(vault, slug),
  );
}

// ─── The button ─────────────────────────────────────────────────────────────────────────

const stop = (e: ReactPointerEvent | ReactMouseEvent) => e.stopPropagation();

/** The round ↻ (30 px drawn, 44 px to press). It never starts the widget's long press or tap. */
export function InsightRefreshButton({ vault, slug, tone, asleep, onSettled }: {
  vault: string;
  slug: string;
  /** `warn` = amber (stale, failing or never synced, not manual); `quiet` = grey. */
  tone: 'warn' | 'quiet';
  asleep?: boolean;
  onSettled?: (state: Exclude<RefreshState, 'idle' | 'running'>) => void;
}) {
  const { t } = useI18n();
  const state = useInsightRefresh(vault, slug);
  const running = state === 'running';
  return (
    <button
      type="button"
      className="pg-wd-rf"
      data-tone={tone}
      data-state={state}
      data-testid="pg-wd-rf"
      disabled={running}
      aria-label={running ? t('phone.widgets.insight.refreshing') : t('phone.widgets.insight.refresh')}
      onPointerDown={stop}
      onPointerUp={stop}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
      onClick={(e) => { e.stopPropagation(); startInsightRefresh(vault, slug, { asleep, onSettled }); }}
    >
      {running ? <span className="pg-wd-rf-spin" aria-hidden="true" /> : <PgIcon name="refresh" size={17} stroke={2.2} />}
    </button>
  );
}
