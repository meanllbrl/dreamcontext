/**
 * Picture screens on the canvas (studio-yapi C2): a picture master's `<img data-dc-picture>` has no
 * `src`; the card fetches each picture once through the board's own file route (raw bytes, as
 * `downloadBoardPicture` reads them), keeps it by id (an id is its content hash, so it never
 * changes what it names) and draws the page with `data:` URLs (the sandbox allows `img-src data:`
 * and nothing else). While a picture loads, or when it fails, the page draws its labelled frame.
 */
import { useEffect, useMemo, useState } from 'react';
import { inlinePictures, pictureIds, type DesignPage } from '../../lib/whiteboardDesign';
import { downloadBoardPicture } from '../sleepy/chat/BoardEmbed';

const urls = new Map<string, string>();
const pending = new Map<string, Promise<void>>();
/** When a fetch last failed: it is tried again after RETRY_MS (a file written again under its id shows up without a reload). */
const failed = new Map<string, number>();
const RETRY_MS = 15_000;
const settled = (k: string): boolean => urls.has(k) || (failed.has(k) && Date.now() - failed.get(k)! < RETRY_MS);

const keyOf = (slug: string, id: string): string => `${slug}\u0000${id}`;

function load(slug: string, vault: string | null, id: string): Promise<void> {
  const k = keyOf(slug, id);
  const p = pending.get(k);
  if (p) return p;
  const run = downloadBoardPicture(slug, vault, id)
    .then((f) => { urls.set(k, f.dataURL); failed.delete(k); })
    .catch(() => { failed.set(k, Date.now()); })
    .finally(() => { pending.delete(k); });
  pending.set(k, run);
  return run;
}

/** The page with its pictures filled (the same object when it draws none). */
export function usePagePictures(page: DesignPage | null, slug: string | null, vault: string | null): DesignPage | null {
  const ids = useMemo(() => (page && slug ? pictureIds(page.body) : []), [page, slug]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!slug || !ids.length) return;
    let live = true;
    const todo = ids.filter((id) => !settled(keyOf(slug, id)));
    if (!todo.length) return;
    void Promise.all(todo.map((id) => load(slug, vault, id))).then(() => { if (live) setTick((n) => n + 1); });
    return () => { live = false; };
  }, [ids, slug, vault]);
  return useMemo(() => {
    if (!page || !slug || !ids.length) return page;
    const loading = ids.some((id) => !settled(keyOf(slug, id)));
    return { ...page, body: inlinePictures(page.body, page.scheme, (id) => urls.get(keyOf(slug, id)) ?? null, loading ? 'loading picture' : 'picture missing') };
    // `tick` re-reads the cache once the fetches land.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, slug, ids, tick]);
}
