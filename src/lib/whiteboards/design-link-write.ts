/**
 * The link writer is the gate (studio-yapi C4). Every form of `design link add` resolves its target
 * with the one resolver (`resolveGo`) against the design state read at that moment, BEFORE it
 * writes: a target that is no screen (a typo, a folded-away `-desktop` layout, a screen not drawn
 * yet) is refused naming the nearest screens; a link from a current section into an old one (a
 * group folder named "Eski") is refused unless `--old` says it is meant.
 *
 * Forms:
 *  - a selector on a flow screen (`data-go` written on the element);
 *  - `--area x,y,w,h` on a picture screen (a box in the picture's pixels, C1);
 *  - a selector on a design system part: every screen using the part follows. With `--variant`
 *    the element reads a per-variant prop (`data-go="{{go-<item>}}"`) and each variant (role)
 *    carries its own target; `--variant default` sets the part's default.
 */
import { addLink } from './design-link-add.js';
import { parseGo, resolveGo, type LinkScreen } from './design-links.js';
import { designOf, upsertMaster } from './design-ops.js';
import { pictureHtml, type DesignMaster, type PictureArea } from './design.js';
import { designState, type DesignState } from './design-state.js';
import { keepBeforeUpsert } from './design-versions.js';
import { systemBoard } from './design-roles.js';
import { WhiteboardValidationError } from './errors.js';
import { mutateWhiteboard } from './store.js';

/** True when a board group's last folder is an old section ("Dreamcontext PWA/Eski"). */
export function isOldGroup(group: string | null | undefined): boolean {
  const parts = (group ?? '').split('/').map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts[parts.length - 1]!.toLocaleLowerCase('tr') === 'eski';
}

function screensByFlow(s: DesignState): Record<string, LinkScreen[]> {
  const out: Record<string, LinkScreen[]> = {};
  for (const f of s.flows) out[f.slug] = f.groups.flatMap((g) => g.screens.map((sc) => ({ key: sc.key, master: sc.master, variant: sc.variant, step: sc.step })));
  return out;
}

function nearest(keys: readonly string[], want: string): string[] {
  const stem = want.replace(/-(desktop|tablet)$/, '');
  const score = (k: string): number => {
    if (k === stem || k.startsWith(`${stem}:`)) return 1000;
    let i = 0;
    while (i < k.length && i < stem.length && k[i] === stem[i]) i++;
    return i + (k.includes(stem) ? 50 : 0);
  };
  return [...keys].sort((a, b) => score(b) - score(a) || a.localeCompare(b)).slice(0, 3);
}

/**
 * Check one target for links written from `sources` (the flows whose screens carry the link).
 * `part`: the link sits on a system part (it names its flow, or is `back`). Throws the refusal.
 */
export function checkLinkTarget(s: DesignState, target: string, at: { flow: string | null; sources: readonly string[]; part: boolean; old?: boolean }): void {
  const ref = parseGo(target);
  if (ref === null) throw new WhiteboardValidationError(`'${target}' is not a link target: <screen>, <screen>:<variant>, <flow>/<screen> or back`);
  if (ref === 'back') return;
  if (at.part && !ref.flow) throw new WhiteboardValidationError(`a link on a part needs <flow>/<screen> or back (got '${target}'): the part is drawn on many flows`);
  const flows = screensByFlow(s);
  const flow = ref.flow ?? at.flow ?? '';
  const r = resolveGo(target, { flow, screens: flows[flow] ?? [], flows });
  if (r.broken || !r.target || r.target === 'back') {
    if (!Object.prototype.hasOwnProperty.call(flows, flow)) throw new WhiteboardValidationError(`'${target}' is not a screen: there is no flow '${flow}' (design status lists them)`);
    const near = nearest((flows[flow] ?? []).map((x) => x.key), ref.master + (ref.variant ? `:${ref.variant}` : ''));
    throw new WhiteboardValidationError(`${target} is not a screen: ${near.length ? `the nearest on ${flow}: ${near.join(', ')}` : `${flow} has no screens`}. Draw the screen first, then link to it`);
  }
  const into = s.flows.find((f) => f.slug === (r.target as { flow: string }).flow);
  if (into && isOldGroup(into.group) && !at.old) {
    const current = at.sources.filter((src) => !isOldGroup(s.flows.find((f) => f.slug === src)?.group));
    if (current.length) throw new WhiteboardValidationError(`${target} sits in an old section (${into.group}); the link is drawn on ${current.slice(0, 3).join(', ')}${current.length > 3 ? ' …' : ''}, which are current. Pass --old when the item only shows in the old layout`);
  }
}

/** A part link's prop name from its item (`Öğrenciler` → `go-ogrenciler`). */
export function itemProp(item: string): string {
  const fold: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };
  const slug = item.toLocaleLowerCase('tr').replace(/[çğıöşüâîû]/g, (c) => fold[c] ?? c).normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 35);
  if (!slug || !/^[a-z0-9]/.test(slug)) throw new WhiteboardValidationError(`'${item}' does not make an item name: pass --item <name> (a-z, 0-9, -)`);
  return `go-${slug}`;
}

/** The item a selector names, when it names one in words (`text=Takvim`, `[data-tab=takvim]`, `#takvim`). */
export function itemOfSelector(selector: string): string | null {
  const s = selector.trim();
  if (s.startsWith('text=')) return s.slice(5).trim() || null;
  const attr = /\[[A-Za-z_:][A-Za-z0-9_:.-]*=["']?([^\]"']+)["']?\]/.exec(s);
  if (attr) return attr[1];
  const id = /#([A-Za-z0-9_-]+)/.exec(s);
  if (id) return id[1];
  return null;
}

export interface LinkWriteResult { board: string; master: string; target: string; element?: string; replaced?: string | null; kept: number | null; variant?: string; prop?: string; area?: number }

/** A selector link on a flow screen, checked first. */
export async function linkScreen(root: string, flow: string, screen: string, selector: string, target: string, opts: { nth?: number; old?: boolean } = {}): Promise<LinkWriteResult> {
  const s = designState(root);
  if (!s.flows.some((f) => f.slug === flow)) throw new WhiteboardValidationError(`no flow '${flow}' (design status lists them)`);
  checkLinkTarget(s, target, { flow, sources: [flow], part: false, old: opts.old });
  let out: LinkWriteResult | null = null;
  await mutateWhiteboard(root, flow, (b) => {
    const e = designOf(b).masters.get(screen);
    if (!e) throw new WhiteboardValidationError(`no master '${screen}' on ${flow} (dreamcontext whiteboard design list ${flow})`);
    if (e.master.picture) throw new WhiteboardValidationError(`'${screen}' is a picture screen: link a box of it with --area x,y,w,h (picture px)`);
    const res = addLink(e.html, selector, target, opts.nth);
    const kept = keepBeforeUpsert(root, flow, b, { master: e.master, html: res.html });
    upsertMaster(b, e.master, res.html);
    out = { board: flow, master: screen, target, element: res.tag, replaced: res.before, kept };
  });
  return out!;
}

/** Parse `x,y,w,h` (picture px). */
export function parseArea(raw: string): Omit<PictureArea, 'go'> {
  const p = raw.split(',').map((n) => Number(n.trim()));
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n) || n < 0)) throw new WhiteboardValidationError(`--area is x,y,w,h in the picture's pixels (got '${raw}')`);
  if (p[2] <= 0 || p[3] <= 0) throw new WhiteboardValidationError('--area needs a width and a height');
  return { x: Math.round(p[0]), y: Math.round(p[1]), w: Math.round(p[2]), h: Math.round(p[3]) };
}

function titleOf(m: DesignMaster, fallback: string): string {
  return m.screens?.['*']?.title ?? fallback;
}

/**
 * An area link on a picture screen (C3, C4): checked, then added to its picture meta and the HTML
 * generated again. An identical area (same box and target) is not added twice. No version is
 * kept for an area alone (the screen's versions read as its picture history): `design links`
 * lists every area by number and box, and `link rm` prints the box it removed with its undo.
 */
export async function linkArea(root: string, flow: string, screen: string, area: Omit<PictureArea, 'go'>, target: string, opts: { layout?: 'desktop' | 'tablet'; old?: boolean } = {}): Promise<LinkWriteResult> {
  const s = designState(root);
  if (!s.flows.some((f) => f.slug === flow)) throw new WhiteboardValidationError(`no flow '${flow}' (design status lists them)`);
  checkLinkTarget(s, target, { flow, sources: [flow], part: false, old: opts.old });
  const name = opts.layout ? `${screen}-${opts.layout}` : screen;
  let out: LinkWriteResult | null = null;
  await mutateWhiteboard(root, flow, (b) => {
    const e = designOf(b).masters.get(name);
    if (!e) throw new WhiteboardValidationError(`no screen '${name}' on ${flow}`);
    const p = e.master.picture;
    if (!p || !e.master.size) throw new WhiteboardValidationError(`'${name}' is not a picture screen: link its element with a selector instead of --area`);
    const areas = [...(p.areas ?? [])];
    let n = areas.findIndex((a) => a.x === area.x && a.y === area.y && a.w === area.w && a.h === area.h && a.go === target);
    if (n < 0) {
      areas.push({ ...area, go: target });
      n = areas.length - 1;
      const master: DesignMaster = { ...e.master, picture: { ...p, areas } };
      upsertMaster(b, master, pictureHtml(master.picture!, e.master.size, titleOf(e.master, screen)));
    }
    out = { board: flow, master: name, target, kept: null, area: n + 1 };
  });
  return out!;
}

/** Remove a picture screen's area by its number (1-based, as `design links` lists them). */
export async function unlinkArea(root: string, flow: string, screen: string, n: number, opts: { layout?: 'desktop' | 'tablet' } = {}): Promise<{ removed: PictureArea }> {
  const name = opts.layout ? `${screen}-${opts.layout}` : screen;
  let removed: PictureArea | null = null;
  await mutateWhiteboard(root, flow, (b) => {
    const e = designOf(b).masters.get(name);
    const p = e?.master.picture;
    if (!e || !p || !e.master.size) throw new WhiteboardValidationError(`'${name}' on ${flow} is not a picture screen`);
    const areas = [...(p.areas ?? [])];
    if (!Number.isInteger(n) || n < 1 || n > areas.length) throw new WhiteboardValidationError(`--area is 1-${areas.length} on ${name} (${areas.length} area${areas.length === 1 ? '' : 's'})`);
    removed = areas.splice(n - 1, 1)[0]!;
    const picture = { ...p, ...(areas.length ? { areas } : {}) };
    if (!areas.length) delete picture.areas;
    const master: DesignMaster = { ...e.master, picture };
    upsertMaster(b, master, pictureHtml(picture, e.master.size, titleOf(e.master, screen)));
  });
  return { removed: removed! };
}

/**
 * A link on a design system part (D5): every screen using the part follows. With `variant`, the
 * element reads `{{go-<item>}}` and the variant (or `default`: the part's own props) carries the
 * target; the element's old fixed target becomes the default when none is set.
 */
export async function linkPart(root: string, part: string, selector: string, target: string, opts: { variant?: string; item?: string; nth?: number; old?: boolean } = {}): Promise<LinkWriteResult> {
  const sys = systemBoard(root);
  if (!sys) throw new WhiteboardValidationError('this project has no design system: a part link goes on a part of it');
  const s = designState(root);
  const m = s.system?.masters.find((x) => x.name === part);
  if (!m) throw new WhiteboardValidationError(`the design system has no part '${part}' (design status lists them)`);
  if (opts.variant !== undefined && opts.variant !== 'default' && !m.variants.includes(opts.variant)) {
    throw new WhiteboardValidationError(`'${part}' has no variant '${opts.variant}' (variants: ${m.variants.join(', ') || 'none'}; default sets the part's own)`);
  }
  // The flows whose screens draw this part: a target in an old section is refused from a current one.
  checkLinkTarget(s, target, { flow: null, sources: m.usedIn.map((u) => u.slug), part: true, old: opts.old });
  let out: LinkWriteResult | null = null;
  await mutateWhiteboard(root, sys, (b) => {
    const e = designOf(b).masters.get(part);
    if (!e) throw new WhiteboardValidationError(`the part '${part}' is not on ${sys} itself (it is borrowed): link it on its own board`);
    if (opts.variant === undefined) {
      const res = addLink(e.html, selector, target, opts.nth);
      upsertMaster(b, e.master, res.html);
      out = { board: sys, master: part, target, element: res.tag, replaced: res.before, kept: null };
      return;
    }
    const item = opts.item ?? itemOfSelector(selector);
    if (!item) throw new WhiteboardValidationError(`name the item this link is (--item takvim): the selector '${selector}' does not say it in words`);
    const prop = itemProp(item);
    const res = addLink(e.html, selector, `{{${prop}}}`, opts.nth, { prop: true });
    const props = { ...(e.master.props ?? {}) };
    if (props[prop] === undefined) props[prop] = res.before && !res.before.startsWith('{{') ? res.before : '';
    const variants = { ...(e.master.variants ?? {}) };
    if (opts.variant === 'default') props[prop] = target;
    else variants[opts.variant] = { ...(variants[opts.variant] ?? {}), [prop]: target };
    const master: DesignMaster = { ...e.master, props, ...(Object.keys(variants).length ? { variants } : {}) };
    upsertMaster(b, master, res.html);
    out = { board: sys, master: part, target, element: res.tag, replaced: res.before, kept: null, variant: opts.variant, prop };
  });
  return out!;
}
