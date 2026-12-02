/**
 * A design card's still picture: the same document its frame shows, drawn into a bitmap.
 *
 * Why (owner 2026-12-01, "kare atlamaları var design kısmında"): a design board holds hundreds of
 * live HTML frames, and zoomed out ~100 of them are on screen at once. WebKit (the desktop app)
 * repaints every visible frame document on every pan and zoom frame: measured on a copy of the
 * owner's 508-card board at 10%, 88 of 472 pan frames took over 100 ms, and with the frames
 * hidden 6. Chromium, which composites frames out of process, showed none. A card too small on
 * screen to read or use draws this bitmap instead (DesignCard.tsx decides when), so a pan moves
 * pictures, not documents.
 *
 * The picture is the frame's own srcdoc as an SVG image (`<foreignObject>`): an SVG image runs no
 * script and loads nothing from the network, so the card's HTML stays as inert as in its sandbox.
 * The scripts (the height and wheel bridges, the base tag) are dropped first; the design HTML
 * itself carries none. Pictures are made one at a time, one started per animation frame, never
 * all at once when a zoom-out brings a hundred cards into view.
 *
 * A picture is a card's own: it is drawn into a fresh canvas and handed over only once drawn, so
 * the card keeps showing what it showed (its frame or its previous picture) until then, and it
 * keeps the picture while it is live, so the way back to the still is instant. Its resolution
 * follows the zoom (`stillScale`), and the pictures of cards off screen are dropped, oldest first,
 * once all of them together pass STILL_BUDGET_PX.
 */

/** The card's on-screen width (CSS px) from which it shows its live frame, and below which it
 *  goes back to the still. Two values so a zoom resting on the line does not flip it back and forth. */
export const LIVE_FROM_PX = 360;
export const STILL_BELOW_PX = 300;

/** The most device px one still may hold, and all stills of a board together. */
export const STILL_MAX_PX = 2_000_000;
export const STILL_BUDGET_PX = 48_000_000;

/** The smallest resolution a still is drawn at (device px per layout px). */
const MIN_SCALE = 1 / 16;

/** How long a picture may take to decode before the card falls back to its live frame. */
const DECODE_MS = 2000;

/** Live or still for a card `boxW` board px wide at `zoom`, given what it shows now. */
export function wantsLive(boxW: number, zoom: number, live: boolean): boolean {
  const onScreen = boxW * zoom;
  return live ? onScreen >= STILL_BELOW_PX : onScreen >= LIVE_FROM_PX;
}

/**
 * The resolution (device px per layout px) a `w`×`h` still is drawn at for `zoom`, where the card
 * draws the layout at `layScale`: exactly the screen's (one still px per device px), capped at
 * STILL_MAX_PX. Not rounded up to a step: a picture the screen then shrinks by 0.7 loses the
 * dots and hairlines of small text (measured 2026-12-02: "Etüt" read "Etut" at 40%), while one
 * drawn 1:1 reads like the live frame. 0 = zoom not known yet.
 */
export function stillScale(zoom: number, layScale: number, dpr: number, w: number, h: number): number {
  const need = zoom * layScale * dpr;
  if (!(need > 0)) return 0;
  const cap = Math.sqrt(STILL_MAX_PX / Math.max(1, w * h));
  return Math.max(MIN_SCALE, Math.min(need, cap));
}

/** How far a held still's resolution may sit from the screen's before it is drawn again. */
export const STILL_SCALE_SLACK = 0.06;

/** The resolution a card keeps (`held`, 0 = none) when the view rests at a `need`: the held one while within the slack. */
export function nextStillScale(held: number, need: number): number {
  if (!(held > 0) || !(need > 0)) return need;
  return Math.abs(need / held - 1) <= STILL_SCALE_SLACK ? held : need;
}

/** Device px of a `w`×`h` still drawn at resolution `k`. */
export function stillSize(w: number, h: number, k: number): { pw: number; ph: number } {
  return { pw: Math.max(1, Math.round(w * k)), ph: Math.max(1, Math.round(h * k)) };
}

/** What a still never draws: scripts (and what shows only without them), the CSP meta, a base tag, nested documents. */
export const STILL_STRIP = 'script, noscript, base, meta, iframe, object, embed, link';

/** The frame document as a standalone SVG, with STILL_STRIP removed. */
export function stillSvg(srcDoc: string, w: number, h: number): string {
  const doc = new DOMParser().parseFromString(srcDoc, 'text/html');
  doc.querySelectorAll(STILL_STRIP).forEach((n) => n.remove());
  const html = new XMLSerializer().serializeToString(doc.documentElement);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
    + `<foreignObject x="0" y="0" width="${w}" height="${h}">${html}</foreignObject></svg>`;
}

/**
 * A picture inside the design (`<img>`, a CSS background image) is decoded by WebKit only after
 * the first draw, which leaves it blank: such a still is drawn again after these delays (ms).
 * The font face is a data URL too, but it is ready at the first draw.
 */
const REDRAW_MS = [250, 1000];
const HAS_PICTURE = /<img[\s>]|background(?:-image)?\s*:[^;{}]*url\(/i;

type Job = { stale: () => boolean; drop: () => void; run: () => Promise<void> };
const queue: Job[] = [];
let pumping = false;

/** One picture at a time, each started on a fresh animation frame; a job whose card left is dropped at once. */
function pump() {
  if (pumping) return;
  let job = queue.shift();
  while (job && job.stale()) { job.drop(); job = queue.shift(); }
  if (!job) return;
  const next = job;
  pumping = true;
  requestAnimationFrame(() => {
    if (next.stale()) { next.drop(); pumping = false; pump(); return; }
    next.run().catch(() => next.drop()).finally(() => { pumping = false; pump(); });
  });
}

function decoded(img: HTMLImageElement): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('decode timeout')), DECODE_MS); });
  return Promise.race([img.decode(), late]).finally(() => clearTimeout(timer));
}

/**
 * Draw `srcDoc` (a `w`×`h` design) at resolution `k` into a new canvas. Resolves the canvas once
 * it is drawn, or null when the engine could not draw it (the card then shows its live frame) or
 * when `isStale()` dropped a job whose card left or wants another picture.
 */
export function renderStill(srcDoc: string, w: number, h: number, k: number, isStale: () => boolean): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    const drop = () => resolve(null);
    const job: Job = {
      stale: isStale,
      drop,
      run: async () => {
        const svg = stillSvg(srcDoc, w, h);
        const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        let keep = false;
        try {
          const img = new Image();
          img.src = url;
          await decoded(img);
          if (isStale()) { drop(); return; }
          const { pw, ph } = stillSize(w, h, k);
          const canvas = document.createElement('canvas');
          canvas.width = pw;
          canvas.height = ph;
          const paint = () => {
            const g = canvas.getContext('2d');
            g?.clearRect(0, 0, pw, ph);
            g?.drawImage(img, 0, 0, pw, ph);
          };
          paint();
          if (!HAS_PICTURE.test(svg)) { resolve(canvas); return; }
          // Hand it over after the second draw, when its pictures show; the last draw lands in place.
          keep = true;
          REDRAW_MS.forEach((ms, i) => setTimeout(() => {
            queue.push({
              stale: () => false,
              drop: () => URL.revokeObjectURL(url),
              run: async () => {
                if (i === 0 && isStale()) drop(); else paint();
                if (i === 0 && !isStale()) resolve(canvas);
                if (i === REDRAW_MS.length - 1) URL.revokeObjectURL(url);
              },
            });
            pump();
          }, ms));
        } finally {
          if (!keep) URL.revokeObjectURL(url);
        }
      },
    };
    queue.push(job);
    pump();
  });
}

/**
 * What a design card's body shows: the ONE rule both directions of the swap go through. The side
 * the card wants (its live frame or its still) shows once it reports ready (the frame's first
 * height report, the still drawn for the current page and size); until then the card keeps what
 * it showed: its frame, or a picture it holds (even an older one). So a card that showed content
 * never goes blank: not going still, not going live, not on a page edit or a resize. Only a card
 * with nothing yet shows its empty surface (a board opened far) or its loading frame.
 * `mountFrame`: the frame stays in the page while it is wanted or shown; a frame loading under a
 * shown still sits beneath it.
 */
export type CardShown = 'frame' | 'still' | 'none';

export function pickShown(s: {
  wantFrame: boolean;
  frameReady: boolean;
  stillReady: boolean;
  stillHeld: boolean;
  prev: CardShown;
}): { shown: CardShown; mountFrame: boolean } {
  let shown: CardShown;
  if (s.wantFrame && s.frameReady) shown = 'frame';
  else if (!s.wantFrame && s.stillReady) shown = 'still';
  else if (s.prev === 'frame') shown = 'frame';
  else if (s.stillHeld) shown = 'still';
  else shown = s.wantFrame ? 'frame' : 'none';
  return { shown, mountFrame: s.wantFrame || shown === 'frame' };
}

/**
 * The pictures cards hold, for the board's pixel budget. A card reports whether it is on screen;
 * once all pictures pass STILL_BUDGET_PX, the pictures of cards off screen are dropped, the one
 * used longest ago first. A card on screen keeps its picture: what is on screen is bounded by the
 * screen itself.
 */
export interface StillHolder {
  px: () => number;
  onScreen: () => boolean;
  drop: () => void;
}

const holders = new Map<StillHolder, number>();
let clock = 0;

export function holdStill(h: StillHolder): void {
  holders.set(h, ++clock);
  let total = 0;
  holders.forEach((_, x) => { total += x.px(); });
  if (total <= STILL_BUDGET_PX) return;
  const old = [...holders.entries()].filter(([x]) => x !== h && !x.onScreen()).sort((a, b) => a[1] - b[1]);
  for (const [x] of old) {
    if (total <= STILL_BUDGET_PX) break;
    total -= x.px();
    holders.delete(x);
    x.drop();
  }
}

export function releaseStill(h: StillHolder): void {
  holders.delete(h);
}

/**
 * The board's view for its design cards, outside React state: a pan or zoom frame must not
 * re-render every card (WhiteboardCanvas's rule), so each card listens and re-renders only when
 * ITS live/still choice or still resolution changes. `settled` turns true SETTLE_MS after the
 * view last moved (zoom or scroll): a card goes live, or draws a sharper still, only then, so
 * neither a zoom nor a pan loads frames midway. Cards hear every zoom change, but a scroll only
 * when the view starts and stops moving.
 */
export interface DesignZoom {
  get: () => { zoom: number; settled: boolean };
  subscribe: (fn: () => void) => () => void;
  set: (view: { zoom: number; scrollX: number; scrollY: number }) => void;
  dispose: () => void;
}

export const SETTLE_MS = 150;

/**
 * Starts at zoom 0 (unknown): a card draws nothing until the board reports its real zoom. That
 * first zoom is a view at rest, not a move, so a board opened near shows its live frames at once.
 */
export function createDesignZoom(): DesignZoom {
  let state = { zoom: 0, settled: true };
  let scroll = { x: NaN, y: NaN };
  const subs = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const emit = () => subs.forEach((fn) => fn());
  return {
    get: () => state,
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    set: ({ zoom, scrollX, scrollY }) => {
      const first = state.zoom === 0;
      const zoomed = zoom !== state.zoom;
      const scrolled = scrollX !== scroll.x || scrollY !== scroll.y;
      scroll = { x: scrollX, y: scrollY };
      if (first) {
        if (!(zoom > 0)) return;
        state = { zoom, settled: true };
        emit();
        return;
      }
      if (!zoomed && !scrolled) return;
      const wasSettled = state.settled;
      state = { zoom, settled: false };
      if (zoomed || wasSettled) emit();
      clearTimeout(timer);
      timer = setTimeout(() => { state = { ...state, settled: true }; emit(); }, SETTLE_MS);
    },
    dispose: () => { clearTimeout(timer); subs.clear(); },
  };
}
