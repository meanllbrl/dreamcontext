/**
 * Prototype links (C4, Design tab): a screen's clickable areas are HTML attributes
 * `data-go="<screen>"`, `data-go="<screen>:<variant>"` (in the flow being played),
 * `data-go="<flow>/<screen>[:<variant>]"` (another flow) or `data-go="back"`. Links are read from
 * the EXPANDED page (what the render draws), so a link inside a component (`data-go="{{to}}"`,
 * filled by the instance's `to` prop) counts as much as one written on the screen.
 *
 * The flow view, `design links`, the problems and the prototype's resolver all use THIS one
 * function; nothing else resolves a link.
 *
 * PURE and import-free: MIRRORED byte for byte as `dashboard/src/lib/whiteboardDesignLinks.ts`;
 * `design-links.test.ts` fails the moment the two differ.
 */

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FLOW_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** One screen's identity: a screen master and, for a variant screen, its variant. */
export function screenKey(master: string, variant?: string | null): string {
  return master + (variant ? `:${variant}` : '');
}

/** A link target as written: another flow (optional), a screen master, a variant (optional). */
export interface GoRef { flow?: string; master: string; variant?: string }

/** `back`, a parsed target, or null for an empty or malformed value (never a link). */
export function parseGo(go: unknown): GoRef | 'back' | null {
  if (typeof go !== 'string') return null;
  const v = go.trim();
  if (!v) return null;
  if (v === 'back') return 'back';
  const slash = v.split('/');
  if (slash.length > 2) return null;
  const flow = slash.length === 2 ? slash[0] : undefined;
  if (flow !== undefined && !FLOW_RE.test(flow)) return null;
  const rest = slash[slash.length - 1];
  const colon = rest.split(':');
  if (colon.length > 2) return null;
  const master = colon[0];
  const variant = colon.length === 2 ? colon[1] : undefined;
  if (!NAME_RE.test(master) || (variant !== undefined && !NAME_RE.test(variant))) return null;
  return { ...(flow !== undefined ? { flow } : {}), master, ...(variant !== undefined ? { variant } : {}) };
}

/** A screen as the resolver sees it. */
export interface LinkScreen { key: string; master: string; variant?: string | null; step?: number | null }

export interface LinkContext {
  /** The flow being read or played (its board slug). */
  flow: string;
  /** Its screens. */
  screens: readonly LinkScreen[];
  /** Every flow's screens by slug (the current one may be in here too). */
  flows: Readonly<Record<string, readonly LinkScreen[]>>;
}

export interface LinkTarget { flow: string; key: string }

export interface ResolvedLink {
  /** The attribute's value as written (decoded). */
  go: string;
  /** Where it leads: a screen, `back`, or null when it cannot be resolved. */
  target: LinkTarget | 'back' | null;
  /** True when the value names something that does not exist (an empty value is never a link). */
  broken: boolean;
}

/**
 * Decision 9: a target without a variant is the master's base screen; without a base, its variant
 * with the lowest step (then by name).
 */
function pick(screens: readonly LinkScreen[], master: string, variant: string | undefined): LinkScreen | null {
  if (variant !== undefined) return screens.find((s) => s.master === master && (s.variant ?? undefined) === variant) ?? null;
  const all = screens.filter((s) => s.master === master);
  if (!all.length) return null;
  const base = all.find((s) => !s.variant);
  if (base) return base;
  return [...all].sort((a, b) => (a.step ?? 1e9) - (b.step ?? 1e9) || a.key.localeCompare(b.key))[0];
}

/** Resolve ONE `data-go` value. */
export function resolveGo(go: string, ctx: LinkContext): ResolvedLink {
  const ref = parseGo(go);
  if (ref === null) return { go, target: null, broken: go.trim() !== '' };
  if (ref === 'back') return { go, target: 'back', broken: false };
  const flow = ref.flow ?? ctx.flow;
  const screens = flow === ctx.flow ? ctx.screens : Object.prototype.hasOwnProperty.call(ctx.flows, flow) ? ctx.flows[flow] : undefined;
  if (!screens) return { go, target: null, broken: true };
  const hit = pick(screens, ref.master, ref.variant);
  return hit ? { go, target: { flow, key: hit.key }, broken: false } : { go, target: null, broken: true };
}

const GO_ATTR_RE = /\sdata-go\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

function decode(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** Every `data-go` value in an expanded page, in document order (empty values skipped). */
export function goValues(expandedHtml: string): string[] {
  const out: string[] = [];
  GO_ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = GO_ATTR_RE.exec(expandedHtml))) {
    const v = decode(m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (v) out.push(v);
  }
  return out;
}

/** Every link in an expanded page, resolved; one row per distinct value. */
export function resolveLinks(expandedHtml: string, ctx: LinkContext): ResolvedLink[] {
  const seen = new Set<string>();
  const out: ResolvedLink[] = [];
  for (const go of goValues(expandedHtml)) {
    if (seen.has(go)) continue;
    seen.add(go);
    out.push(resolveGo(go, ctx));
  }
  return out;
}
