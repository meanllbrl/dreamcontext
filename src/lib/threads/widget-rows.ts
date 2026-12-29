import { plainWithBlocks } from './post-blocks.js';
import type { AgentFace } from '../agents/figure.js';
import type { FeedAuthor, FeedPost } from './feed.js';

/**
 * The Threads widget's model (plan threads-widget T2, D3-D6): the owner's unread posts grouped into
 * one face per author and project, like his Telegram avatar widget, and the newest posts for the
 * large size. Pure: the caller hands in the unread posts of ONE scan (the same view the Threads tab
 * badge counts), so the count and the Priority flag equal `unreadSummary` on the same options.
 *
 * Nothing here names a path on screen: an attachment is its kind (a picture, else a file with its
 * extension); a picture also carries its project and brain-relative path, which only the in-app
 * board uses to ask the guarded agent-file route for a thumbnail.
 */

/** How a face is drawn: the author's photo, else its figure, else (a Super) its project logo, else initials. */
export type FaceLook =
  /** `figure`: what a failed photo falls back to. */
  | { photo: { slug: string; stamp: number }; figure?: AgentFace }
  | { figure: AgentFace }
  | { logo: { project: string; stamp: number } }
  | { initials: string; tone: number };

/** A post's attachment: a picture (png, jpeg, webp, heic) or any other file (video included). */
export type Attach = { kind: 'image'; vault: string; path: string } | { kind: 'file'; ext: string };

export interface ThreadsFace {
  /** `<author>@<project>`. */
  id: string;
  who: string;
  project: string;
  /** This author's unread posts in this project. */
  n: number;
  /** One of them is Priority (an orange badge). */
  priority: boolean;
  look: FaceLook;
  /** The newest unread post's attachment. */
  attach?: Attach;
  /** The ref of this author's newest unread post: a face tap opens it. */
  open: string;
}

export interface ThreadsPostRow {
  ref: string;
  who: string;
  project: string;
  /** The post's newest activity (ISO). */
  at: string;
  title: string;
  /** The body as plain text, at most {@link SNIPPET_MAX} characters. */
  snippet: string;
  priority: boolean;
  look: FaceLook;
  attach?: Attach;
}

export interface ThreadsWidgetModel {
  /** Unread posts: the Threads tab badge. */
  count: number;
  /** A Priority post is unread. */
  priority: boolean;
  /** Faces past the first {@link MAX_FACES}. */
  more: number;
  faces: ThreadsFace[];
  posts: ThreadsPostRow[];
}

export const MAX_FACES = 8;
export const MAX_POSTS = 3;
export const SNIPPET_MAX = 140;
/** Faces per size (D3): small 2x2, medium 4x2, large one row of 4 above the posts. */
export const FACES_AT = { small: 4, medium: 8, large: 4 } as const;

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'heic', 'heif']);

/** A file's extension, lower case, letters and digits only (at most 5), or ''. */
export function fileExt(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  const ext = base.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : '';
}

/** A post's file as the project-root path the file routes read: a post stores its files relative
 *  to the brain (`_dream_context/`, threads handoff `cleanFiles`), while the phone's agent-file
 *  route and the Home Screen picture resolver both anchor on the project root. */
export function projectPathOf(brainRel: string): string {
  const p = brainRel.trim().replace(/^\.\//, '');
  return p.startsWith('_dream_context/') || p.startsWith('/') ? p : `_dream_context/${p}`;
}

/** A post's attachment for the widget: its first picture, else its first file, else none. */
export function attachOf(post: Pick<FeedPost, 'files' | 'project'>): Attach | undefined {
  const files = (post.files ?? []).filter((f) => typeof f === 'string' && f.length > 0);
  if (!files.length) return undefined;
  const pic = files.find((f) => IMAGE_EXT.has(fileExt(f)));
  if (pic) return { kind: 'image', vault: post.project, path: projectPathOf(pic) };
  return { kind: 'file', ext: fileExt(files[0]) };
}

/** Up to two initials of a name (the app's own rule), never empty. */
export function initialsOf(name: string): string {
  const letters = name.trim().split(/\s+/).filter(Boolean)
    .map((w) => Array.from(w).find((ch) => /\p{L}|\p{N}/u.test(ch)) ?? '')
    .filter(Boolean).slice(0, 2).join('');
  return (letters || '?').toLocaleUpperCase();
}

function toneOf(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h % 8;
}

/** D6: photo, else figure, else (a Super) the project logo, else initials on a stable tone. */
export function faceLook(author: FeedAuthor, project: string): FaceLook {
  if (author.kind !== 'owner' && author.kind !== 'super' && author.photo) {
    return { photo: { slug: author.photo.slug, stamp: author.photo.stamp }, ...(author.face ? { figure: { shape: author.face.shape, color: author.face.color } } : {}) };
  }
  if (author.kind !== 'owner' && author.kind !== 'super' && author.face) return { figure: { shape: author.face.shape, color: author.face.color } };
  if (author.kind === 'super' && typeof author.logo === 'number') return { logo: { project, stamp: author.logo } };
  return { initials: initialsOf(author.name), tone: toneOf(author.name) };
}

/**
 * The body as one plain line (D6): code fences and inline code, images, link targets, markdown
 * marks, HTML tags and line breaks gone, a drawing or a card told in its words; cut at
 * {@link SNIPPET_MAX} characters on a word boundary with "…".
 */
export function plainSnippet(body: string, max = SNIPPET_MAX): string {
  const s = plainWithBlocks(String(body ?? ''), bareLine).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  const cut = chars.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/u, '')}…`;
}

function bareLine(text: string): string {
  let s = text;
  s = s.replace(/```[\s\S]*?(```|$)/g, ' ');
  s = s.replace(/`([^`]*)`/g, '$1');
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/<[^>]{0,200}>/g, ' ');
  s = s.replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '');
  s = s.replace(/(\*\*|__|~~|\*|_)(?=\S)([^\n]*?\S)\1/g, '$2');
  return s;
}

/** Who a post is from, for grouping: a run groups under the agent it ran as. */
function authorKey(post: FeedPost): string {
  const a = post.author;
  return a.kind === 'run' ? (a.agent ?? a.slug) : a.slug;
}

const newestFirst = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0);

/**
 * The widget's model from the unread posts of one scan (D3-D6). Faces: one per author and project,
 * Priority first, then by newest unread activity; at most {@link MAX_FACES}, the rest counted in
 * `more`. Posts: Priority first, then newest; at most {@link MAX_POSTS}.
 */
export function threadsWidgetModel(unread: readonly FeedPost[], _now: number = Date.now()): ThreadsWidgetModel {
  const posts = unread.filter((p) => p.unread);
  const groups = new Map<string, FeedPost[]>();
  for (const p of posts) {
    const id = `${authorKey(p)}@${p.project}`;
    const g = groups.get(id);
    if (g) g.push(p); else groups.set(id, [p]);
  }
  const faces: ThreadsFace[] = [];
  for (const [id, g] of groups) {
    const sorted = [...g].sort((a, b) => newestFirst(a.last || a.at, b.last || b.at));
    const top = sorted[0];
    const attach = attachOf(top);
    faces.push({
      id,
      who: top.author.name,
      project: top.project,
      n: g.length,
      priority: g.some((p) => p.priority === 'priority'),
      look: faceLook(top.author, top.project),
      ...(attach ? { attach } : {}),
      open: top.ref,
    });
  }
  const newestOf = new Map([...groups].map(([id, g]) => [id, g.reduce((m, p) => ((p.last || p.at) > m ? (p.last || p.at) : m), '')]));
  faces.sort((a, b) => (a.priority !== b.priority ? (a.priority ? -1 : 1) : newestFirst(newestOf.get(a.id) ?? '', newestOf.get(b.id) ?? '') || (a.id < b.id ? -1 : 1)));
  const rows = [...posts]
    .sort((a, b) => {
      const pa = a.priority === 'priority';
      const pb = b.priority === 'priority';
      return pa !== pb ? (pa ? -1 : 1) : newestFirst(a.last || a.at, b.last || b.at);
    })
    .slice(0, MAX_POSTS)
    .map((p): ThreadsPostRow => {
      const attach = attachOf(p);
      return {
        ref: p.ref,
        who: p.author.name,
        project: p.project,
        at: p.last || p.at,
        title: Array.from(String(p.title ?? '')).slice(0, 200).join(''),
        snippet: plainSnippet(p.body),
        priority: p.priority === 'priority',
        look: faceLook(p.author, p.project),
        ...(attach ? { attach } : {}),
      };
    });
  return {
    count: posts.length,
    priority: posts.some((p) => p.priority === 'priority'),
    more: Math.max(0, faces.length - MAX_FACES),
    faces: faces.slice(0, MAX_FACES),
    posts: rows,
  };
}

/** How many faces a size draws, and whether its last slot is "+N" (pure; board and Home Screen alike). */
export function faceSlots(model: Pick<ThreadsWidgetModel, 'faces' | 'more'>, size: keyof typeof FACES_AT): { shown: ThreadsFace[]; plus: number; empty: number } {
  const slots = FACES_AT[size];
  const total = model.faces.length + model.more;
  if (total <= slots) return { shown: model.faces.slice(0, slots), plus: 0, empty: slots - total };
  return { shown: model.faces.slice(0, slots - 1), plus: total - (slots - 1), empty: 0 };
}
