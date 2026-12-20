/**
 * The event tree (memory v5, plan decision 2, contract C2): a controlled, English, file-path-like
 * vocabulary of the moments a memory must be read at. It lives in code only: a new leaf ships with
 * the CLI, a path this CLI does not know is refused on write and kept (listed, never delivered by
 * event) on read. Matching is by whole segment: `design` covers `design/ui`, `design/u` covers nothing.
 */

export const MEMORY_ROOTS = ['design', 'engineering', 'writing', 'communication', 'presentation'] as const;

/** root -> leaf -> one-line English description (used for loadWhen). */
export const MEMORY_TREE: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  design: Object.freeze({
    ux: 'when shaping a flow, a screen order or what the user does next',
    ui: 'when editing UI, components or styles',
    creative: 'when making an ad, an image or other creative work',
    video: 'when making, cutting or rendering a video',
  }),
  engineering: Object.freeze({
    code: 'when writing or changing code',
    test: 'when writing or running tests',
    release: 'when releasing, pushing, deploying or publishing',
    security: 'when touching secrets, auth, paths or anything an attacker could reach',
    agents: 'when dispatching agents, choosing models or running reviews',
    payments: 'when touching prices, payments or a payment provider',
  }),
  writing: Object.freeze({
    email: 'when writing an email',
    copy: 'when writing product or marketing copy',
    docs: 'when writing documentation or a README',
  }),
  communication: Object.freeze({
    owner: 'when answering or reporting to the owner',
    team: 'when messaging the team or posting outside this session',
    question: 'when asking a question',
  }),
  presentation: Object.freeze({
    report: 'when writing a report',
    plan: 'when writing or presenting a plan',
    board: 'when drawing a board or a diagram',
    mockup: 'when drawing a mockup or an HTML page',
  }),
});

/** Lower-cases, trims slashes; returns 'root' or 'root/leaf' when known, else null. */
export function normalizePath(p: string): string | null {
  if (typeof p !== 'string') return null;
  const parts = p.trim().toLowerCase().replace(/^\/+|\/+$/g, '').split('/').map((s) => s.trim());
  if (parts.length === 0 || parts.length > 2 || parts.some((s) => !s)) return null;
  const [root, leaf] = parts as [string, string | undefined];
  const leaves = Object.prototype.hasOwnProperty.call(MEMORY_TREE, root) ? MEMORY_TREE[root] : undefined;
  if (!leaves) return null;
  if (leaf === undefined) return root;
  return Object.prototype.hasOwnProperty.call(leaves, leaf) ? `${root}/${leaf}` : null;
}

export function isKnownPath(p: string): boolean {
  return normalizePath(p) !== null;
}

/** Whole-segment prefix: pathCovers('design','design/ui') true; pathCovers('design/u','design/ui') false. */
export function pathCovers(parent: string, child: string): boolean {
  const a = normalizePath(parent);
  const b = normalizePath(child);
  if (!a || !b) return false;
  return a === b || b.startsWith(`${a}/`);
}

/** Splits input into known (normalized, deduped, order kept) and unknown (verbatim). */
export function splitPaths(paths: readonly string[] | undefined | null): { known: string[]; unknown: string[] } {
  const known: string[] = [];
  const unknown: string[] = [];
  if (!Array.isArray(paths)) return { known, unknown };
  for (const p of paths) {
    if (typeof p !== 'string' || !p.trim()) continue;
    const n = normalizePath(p);
    if (n) { if (!known.includes(n)) known.push(n); } else if (!unknown.includes(p)) unknown.push(p);
  }
  return { known, unknown };
}

/** Printable tree (one root per line with its leaves) for refusals and `guide` with no args. */
export function treeText(): string {
  return MEMORY_ROOTS.map((root) => `${root}/ ${Object.keys(MEMORY_TREE[root]!).join(', ')}`).join('\n');
}

/** English hint from the leaves' descriptions, e.g. "when editing UI, components or styles; ...". */
export function loadWhenFor(paths: readonly string[]): string {
  const out: string[] = [];
  for (const p of paths) {
    const n = normalizePath(p);
    if (!n) continue;
    const [root, leaf] = n.split('/') as [string, string | undefined];
    const leaves = MEMORY_TREE[root]!;
    const hints = leaf ? [leaves[leaf]!] : Object.values(leaves);
    for (const h of hints) if (!out.includes(h)) out.push(h);
  }
  return out.join('; ');
}

/**
 * The paths whose event is talking TO the owner (decision 6): they default to the person layer.
 * `communication/team` (and the bare `communication` root that covers it) is a message to other
 * people, the product's users or the team: that stays the project's (a rule about how the product
 * writes to parents is no one's taste).
 */
export const OWNER_TALK_PATHS = ['communication/owner', 'communication/question', 'presentation'] as const;

/** True for a path under {@link OWNER_TALK_PATHS}: it defaults to the person layer. */
export function isPersonRoot(path: string): boolean {
  const n = normalizePath(path);
  if (!n) return false;
  return OWNER_TALK_PATHS.some((o) => n === o || n.startsWith(`${o}/`));
}
