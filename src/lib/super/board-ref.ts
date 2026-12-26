/**
 * What a `super open board <ref>` really names (2026-10-29). A `board` card draws a project
 * file (`/agent/file?path=<ref>`); a dreamcontext whiteboard is a `whiteboard` card, by slug.
 * The Super Agent opened `board ana-sayfa-tasarimlari` and got a card that said "not in this
 * project yet" forever, then had the whiteboard's own path refused. A whiteboard named through
 * `board` (its slug, its folder or its file) is read as the whiteboard it is.
 */
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { SCREEN_KEY_RE } from '../whiteboards/design-shown.js';
import { BOARD_SLUG_KEY, pngTextChunks, RENDER_KIND_KEY } from '../whiteboards/render-mark.js';

/** A whiteboard slug, as the window reads it (`whiteboardPath` in SuperContainer.tsx). */
export const WHITEBOARD_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

/** A board file's extensions (what `/agent/file` gives the board cap, `agentFileTextCap`). */
export const BOARD_EXT_RE = /\.excalidraw(\.md)?$/i;

/**
 * The whiteboard slug a `board` ref names, or null for a plain project file. A bare slug, the
 * whiteboard's folder, or its own `<slug>/<slug>.excalidraw.md`, written project-relative
 * (`<contextDir>/whiteboards/…`) or brain-relative (`whiteboards/…`).
 */
export function whiteboardSlugOfBoardRef(raw: string, contextDir = '_dream_context'): string | null {
  const ref = raw.trim().replace(/^\.\//, '').replace(/\/+$/, '');
  if (WHITEBOARD_SLUG_RE.test(ref)) return ref;
  const ctx = `${contextDir}/whiteboards/`;
  const rest = ref.startsWith(ctx) ? ref.slice(ctx.length) : ref.startsWith('whiteboards/') ? ref.slice('whiteboards/'.length) : null;
  if (rest === null) return null;
  const parts = rest.split('/');
  const slug = parts[0];
  if (!WHITEBOARD_SLUG_RE.test(slug)) return null;
  if (parts.length === 1) return slug;
  if (parts.length === 2 && parts[1] === `${slug}.excalidraw.md`) return slug;
  return null;
}

/** The note an open rerouted from `board` to `whiteboard` carries, so the agent learns the verb. */
export function boardRerouteNote(slugs: readonly string[]): string {
  return `opened as a whiteboard: a dreamcontext whiteboard opens with \`super open whiteboard ${slugs[0]}\`, never \`board\` `
    + '(board is a project .excalidraw.md file outside the whiteboards folder)';
}

/**
 * The whiteboard a picture is an export of, or null (2026-12-01: a Super opened a board's
 * exported PNG with `super open image`, and the owner got a frozen picture instead of the live
 * board). Read from the PNG's own head: the `export` kind with the board's slug (written since
 * this change), else, for an older export, its file name (`<slug>-NN-<section>.png` from a split,
 * `<slug>.png`). Only a board this project has counts. A layout check, any other picture: null.
 */
export function whiteboardOfExportPicture(head: Uint8Array, fileName: string, exists: (slug: string) => boolean): string | null {
  const text = pngTextChunks(head);
  if (text[RENDER_KIND_KEY] !== 'export') return null;
  const named = text[BOARD_SLUG_KEY];
  if (named !== undefined) return WHITEBOARD_SLUG_RE.test(named) && exists(named) ? named : null;
  const base = fileName.replace(/^.*\//, '').replace(/\.png$/i, '');
  const candidates = [base];
  for (const m of base.matchAll(/-\d{2,}-/g)) candidates.push(base.slice(0, m.index));
  for (const slug of candidates) if (WHITEBOARD_SLUG_RE.test(slug) && exists(slug)) return slug;
  return null;
}

/**
 * A design named with one of its screens (plan tasarimi-dogru-ac C1): `<flow>/<screen>`, the
 * screen `master` or `master:variant`; or any spelling {@link whiteboardSlugOfBoardRef} reads, with
 * no screen. Null: not a whiteboard's name. The one parser of `super open`, `present` and the embed.
 */
export function designRefOf(raw: string, contextDir = '_dream_context'): { slug: string; key: string | null } | null {
  const slug = whiteboardSlugOfBoardRef(raw, contextDir);
  if (slug) return { slug, key: null };
  const ref = raw.trim();
  const at = ref.indexOf('/');
  if (at < 0) return null;
  const flow = ref.slice(0, at);
  const key = ref.slice(at + 1);
  return WHITEBOARD_SLUG_RE.test(flow) && SCREEN_KEY_RE.test(key) ? { slug: flow, key } : null;
}

/** Refs of one or more boards, one row per board in the refs' order, its named screens beside it. */
export function groupDesignRefs(refs: readonly { slug: string; key: string | null }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of refs) out.set(r.slug, [...(out.get(r.slug) ?? []), ...(r.key ? [r.key] : [])]);
  return out;
}

/** The first bytes of a project file (where a PNG keeps its text), or null: a symlink out of the
 *  project, a folder, anything unreadable. */
export function projectFileHead(projectRoot: string, rel: string, bytes = 64 * 1024): Buffer | null {
  try {
    const root = realpathSync(projectRoot);
    const target = realpathSync(join(projectRoot, rel));
    if (!target.startsWith(root + sep)) return null;
    const st = statSync(target);
    if (!st.isFile()) return null;
    const fd = openSync(target, 'r');
    try {
      const head = Buffer.alloc(Math.min(st.size, bytes));
      readSync(fd, head, 0, head.length, 0);
      return head;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** The note an image open rerouted to the live board carries. */
export function exportRerouteNote(slugs: readonly string[]): string {
  return `opened the live board: that picture is an export of whiteboard ${slugs.join(', ')}. Show a board with \`super open whiteboard ${slugs[0]}\` `
    + '(`super present <card>` puts it in front); its card reaches Telegram as the board\'s pictures by itself, so never open the export';
}
