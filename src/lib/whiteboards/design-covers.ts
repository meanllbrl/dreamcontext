/**
 * Studio's screen covers (owner, 2026-12-09: "cache yok, cover yüklenmesi yük oluyor, scrollda
 * re-load"). A cover was the screen's whole live page (every CSS part of the board, 150-750 KB a
 * card) drawn in its own iframe and fetched again on every poll. A cover is now a small JPEG,
 * drawn once per page content in one headless page and kept on disk by the page's own hash, so
 * the same page is never drawn twice and the browser keeps it for good under its cover key.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { designDocument, type DesignPage } from './design.js';
import { designCardPage } from './design-pages.js';
import { shootDesignCovers } from './board-shots.js';

import { COVER_VERSION, COVER_WIDTH } from './design-state.js';

export { COVER_WIDTH };

/** Where covers live: the account's cache, by content hash (the same page in two vaults is one file). */
export function coversDir(home = homedir()): string {
  return join(home, '.dreamcontext', 'cache', 'design-covers');
}

export interface CoverPlan { hash: string; html: string; width: number; height: number }

/** The page a card's cover is drawn from (`version`: as that kept version of its screen), its layout box (a long screen is cut at 2.2x its width) and its hash. */
export function coverPlan(root: string, slug: string, cardId: string, version?: number): CoverPlan | null {
  const page = designCardPage(root, slug, cardId, version);
  if (!page) return null;
  const width = page.size?.[0] ?? 390;
  const height = Math.min(page.size?.[1] ?? 844, Math.round(width * 2.2));
  const html = designDocument(page as unknown as DesignPage);
  const hash = createHash('sha1').update(`${COVER_VERSION}\n${width}x${height}\n${html}`).digest('hex');
  return { hash, html, width, height };
}

type Shooter = typeof shootDesignCovers;
interface Job { plan: CoverPlan; resolve: (jpeg: Buffer | null) => void }

let queue: Job[] = [];
let running = false;
const inflight = new Map<string, Promise<Buffer | null>>();

async function drain(dir: string, shoot: Shooter): Promise<void> {
  running = true;
  try {
    while (queue.length) {
      const batch = queue;
      queue = [];
      try {
        await shoot(batch.map((j) => ({ html: j.plan.html, width: j.plan.width, height: j.plan.height, outWidth: COVER_WIDTH })), {
          onShot: (i, jpeg) => {
            const job = batch[i];
            if (!job) return;
            if (jpeg) {
              try {
                mkdirSync(dir, { recursive: true });
                const file = join(dir, `${job.plan.hash}.jpg`);
                const tmp = `${file}.${process.pid}.tmp`;
                writeFileSync(tmp, jpeg);
                renameSync(tmp, file);
              } catch { /* a full disk: served this once, drawn again next time */ }
            }
            job.resolve(jpeg);
          },
        });
      } catch { /* no browser here: every job of the batch is null below */ }
      for (const j of batch) j.resolve(null); // a resolved promise ignores the second call
    }
  } finally {
    running = false;
  }
}

/**
 * A card's cover as JPEG bytes: from disk when this page was drawn before, else drawn in the
 * shared queue (one browser at a time for the whole server). Null: no such card, or no browser on
 * this machine (the caller falls back to the live page).
 */
export async function coverJpeg(root: string, slug: string, cardId: string, opts: { dir?: string; shoot?: Shooter; plan?: CoverPlan } = {}): Promise<{ jpeg: Buffer; hash: string } | null> {
  const plan = opts.plan ?? coverPlan(root, slug, cardId);
  if (!plan) return null;
  const dir = opts.dir ?? coversDir();
  const file = join(dir, `${plan.hash}.jpg`);
  if (existsSync(file)) {
    try { return { jpeg: readFileSync(file), hash: plan.hash }; } catch { /* drawn again below */ }
  }
  let p = inflight.get(plan.hash);
  if (!p) {
    p = new Promise<Buffer | null>((resolve) => { queue.push({ plan, resolve }); });
    inflight.set(plan.hash, p);
    void p.finally(() => inflight.delete(plan.hash));
    if (!running) void drain(dir, opts.shoot ?? shootDesignCovers);
  }
  const jpeg = await p;
  return jpeg ? { jpeg, hash: plan.hash } : null;
}
