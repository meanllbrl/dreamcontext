import { promises as fsp, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { CHECK_TIMEOUT_MS, NOT_DRAWN_NOTE, checkReport, type CheckDeps, type ReportCheck, type ReportFinding } from '../lib/report/check.js';
import { pageWithOwnAssets } from './telegram/cards.js';

/**
 * The look an agent's page gets BEFORE it is put in front of the owner (`super open web`,
 * `present`; owner 2026-12-22). It runs here, in the same request that opens the page and on the
 * path the server itself resolved, so the checked file is always the opened file, whatever folder
 * or repo the calling agent stands in. Every page of the call is checked before the first opens: a
 * refusal never leaves half a set on his screen. The owner's own clicks never come through here.
 */

/** A page past this is not read for a check (a page of embedded pictures); it opens as before. */
const MAX_PAGE_BYTES = 48 * 1024 * 1024;

export interface PageCheckSummary { rendered: boolean; ms: number; notes?: string[] }
export type GateAnswer =
  | { ok: true; check?: PageCheckSummary }
  | { ok: false; body: { ok: false; error: 'report_not_ready'; message: string; pages: { page: string; fixes: ReportFinding[]; notes?: string[] }[]; asIs: '--as-is' } };

/** The page file a ref names inside this project, or null (not a page, not there, not in it): the
 *  open answers those itself, as it always did. */
function pageFile(projectRoot: string, ref: string): string | null {
  for (const p of [ref, ref.replace(/[?#].*$/, '')]) {
    if (!/\.html?$/i.test(p)) continue;
    try {
      const abs = realpathSync(join(projectRoot, p));
      const st = statSync(abs);
      if (abs.startsWith(realpathSync(projectRoot) + sep) && st.isFile() && st.size <= MAX_PAGE_BYTES) return abs;
    } catch { /* the next spelling, or none */ }
  }
  return null;
}

/** A set of pages may take longer than the server's 30 s for a silent answer. */
export const GATE_SOCKET_MS = 5 * 60_000;

/** The deps a check of `abs` runs with: its own local pictures written in, as the stage does. */
export function checkDepsFor(contextRoot: string, rel: string): CheckDeps {
  return { withAssets: (html) => pageWithOwnAssets({ contextRoot }, html, rel) };
}

export async function gatePages(contextRoot: string, refs: readonly string[], check: typeof checkReport = checkReport): Promise<GateAnswer> {
  const projectRoot = dirname(contextRoot);
  const started = Date.now();
  const done: { page: string; result: ReportCheck }[] = [];
  let slow = false;
  for (const ref of refs) {
    const abs = pageFile(projectRoot, ref);
    if (!abs) continue;
    let html: string;
    try { html = await fsp.readFile(abs, 'utf-8'); } catch { continue; }
    const rel = relative(realpathSync(projectRoot), abs).split(sep).join('/');
    const at = Date.now();
    // One page the browser never answered for: the rest of the set is not made to wait it out too.
    const result = await check(html, ref, { ...checkDepsFor(contextRoot, rel), ...(slow ? { chromium: () => null } : {}) });
    if (!result.rendered && Date.now() - at >= CHECK_TIMEOUT_MS) slow = true;
    done.push({ page: ref, result });
  }
  if (!done.length) return { ok: true };
  const bad = done.filter((d) => !d.result.ok);
  if (bad.length) {
    return {
      ok: false,
      body: {
        ok: false, error: 'report_not_ready',
        message: `nothing was opened: ${bad.length === 1 ? 'this page is' : 'these pages are'} not ready for the owner. Fix what \`fixes\` names and open again. To open it exactly as it is, run the same command again with --as-is at its end`,
        pages: bad.map((d) => ({ page: d.page, fixes: d.result.blocking, ...(d.result.notes.length ? { notes: d.result.notes } : {}) })),
        asIs: '--as-is',
      },
    };
  }
  const notes = [...new Set(done.flatMap((d) => d.result.notes.filter((n) => n !== NOT_DRAWN_NOTE)))];
  const rendered = done.every((d) => d.result.rendered);
  if (!rendered) notes.push(NOT_DRAWN_NOTE);
  return { ok: true, check: { rendered, ms: Date.now() - started, ...(notes.length ? { notes } : {}) } };
}
