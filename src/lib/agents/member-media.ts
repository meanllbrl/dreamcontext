import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { transcriptsOf } from './work-trace.js';
import { listAgentHistory } from './history.js';
import { listTaskHeads } from './task-jobs.js';
import { isValidWhiteboardSlug } from '../whiteboards/validate.js';

/**
 * What one AI Team member made, as one list (plan uye-medya-gecmisi C1): the files it wrote in its
 * chats, the files and links it presented, the boards it drew, the pictures and links in its
 * replies, its routine runs' documents and files, and its task deliveries. Read back from what
 * already exists (transcripts, run history, task files); nothing is stored.
 *
 * S1: no path leaves this module unless `deps.listable` returned non-null for it. The only files
 * read here are transcripts `transcriptsOf` locates and the history / task readers; a listed file
 * is never opened (the gate stats it).
 */

export type MediaBucket = 'media' | 'docs' | 'boards' | 'pages' | 'links';
export type MediaKind = 'image' | 'video' | 'audio' | 'pdf' | 'html' | 'board' | 'text' | 'link';
export type MediaOrigin =
  | { type: 'chat' }
  | { type: 'routine'; routine: string; label: string }
  | { type: 'task'; task: string; label: string };

export interface MediaItem {
  id: string;
  bucket: MediaBucket;
  kind: MediaKind;
  /** Project-relative (files). */
  path?: string;
  /** http(s) (links). */
  url?: string;
  name: string;
  /** ISO, newest sighting. */
  at: string;
  size?: number;
  origin: MediaOrigin;
}

export interface MemberMedia { items: MediaItem[]; counts: Record<MediaBucket, number> }

export interface RawSighting {
  ref: string;
  at: string;
  via: 'write' | 'edit' | 'present' | 'board' | 'text';
  /** A markdown link's own text. */
  label?: string;
}

export interface MediaDeps {
  /** The one gate (C2): the file the viewer would serve for `path`, a regular file, or null. */
  listable(path: string): { abs: string; size: number } | null;
}

// ─── Kinds (Decision 10) ──────────────────────────────────────────────────

const EXT: Record<string, { bucket: MediaBucket; kind: MediaKind }> = {
  png: { bucket: 'media', kind: 'image' }, jpg: { bucket: 'media', kind: 'image' }, jpeg: { bucket: 'media', kind: 'image' },
  gif: { bucket: 'media', kind: 'image' }, webp: { bucket: 'media', kind: 'image' }, svg: { bucket: 'media', kind: 'image' },
  mp4: { bucket: 'media', kind: 'video' }, mov: { bucket: 'media', kind: 'video' }, webm: { bucket: 'media', kind: 'video' },
  mp3: { bucket: 'media', kind: 'audio' }, m4a: { bucket: 'media', kind: 'audio' }, wav: { bucket: 'media', kind: 'audio' },
  pdf: { bucket: 'docs', kind: 'pdf' },
  md: { bucket: 'docs', kind: 'text' }, txt: { bucket: 'docs', kind: 'text' }, csv: { bucket: 'docs', kind: 'text' }, tsv: { bucket: 'docs', kind: 'text' },
  html: { bucket: 'pages', kind: 'html' }, htm: { bucket: 'pages', kind: 'html' },
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/** The bucket and kind of a file path or a URL; null for anything this list does not hold. Pure. */
export function mediaBucketOf(pathOrUrl: string): { bucket: MediaBucket; kind: MediaKind } | null {
  const s = (pathOrUrl ?? '').trim();
  if (!s) return null;
  if (SCHEME_RE.test(s)) {
    let u: URL;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname || LOCAL_HOSTS.has(u.hostname.toLowerCase())) return null;
    return { bucket: 'links', kind: 'link' };
  }
  const name = basename(s.split(/[?#]/)[0]).toLowerCase();
  if (name.endsWith('.excalidraw.md') && name.length > '.excalidraw.md'.length) return { bucket: 'boards', kind: 'board' };
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return EXT[name.slice(dot + 1)] ?? null;
}

// ─── Reading a transcript (Decision 6 a-d) ────────────────────────────────

/** Split a shell command into its simple commands, then each into words (quotes honoured). */
function shellCommands(cmd: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let cur = '';
  let has = false;
  let q: '"' | "'" | null = null;
  const endWord = () => { if (has) words.push(cur); cur = ''; has = false; };
  const endCmd = () => { endWord(); if (words.length) out.push(words); words = []; };
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < cmd.length) { cur += cmd[i + 1]; i += 1; }
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
    if (ch === '\\' && i + 1 < cmd.length) {
      if (cmd[i + 1] === '\n') { i += 1; continue; }
      cur += cmd[i + 1]; has = true; i += 1; continue;
    }
    if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') { endCmd(); continue; }
    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    cur += ch; has = true;
  }
  endCmd();
  return out;
}

const PRESENT_VALUE_OPTS = new Set(['--title', '--titles', '--layout']);
const OPEN_VALUE_OPTS = new Set(['--group', '--shape', '--size', '--title', '--titles', '--for']);

/** The plain arguments after `from`, skipping options and the values of `valued` options. */
function argsOf(words: string[], from: number, valued: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = from; i < words.length; i += 1) {
    const w = words[i];
    if (w.startsWith('-')) {
      if (!w.includes('=') && valued.has(w)) i += 1;
      continue;
    }
    out.push(w);
  }
  return out;
}

function bashSightings(command: string, at: string): RawSighting[] {
  const out: RawSighting[] = [];
  for (const words of shellCommands(command)) {
    const i = words.findIndex((w) => w === 'dreamcontext' || w.endsWith('/dreamcontext'));
    if (i < 0) continue;
    const verb = words[i + 1];
    if (verb === 'present') {
      if (words[i + 2] === 'close') continue;
      for (const ref of argsOf(words, i + 2, PRESENT_VALUE_OPTS)) out.push({ ref, at, via: 'present' });
    } else if (verb === 'super' && words[i + 2] === 'open') {
      if (!words.slice(i + 3).includes('--present')) continue;
      // The first plain word is the card kind.
      for (const ref of argsOf(words, i + 3, OPEN_VALUE_OPTS).slice(1)) out.push({ ref, at, via: 'present' });
    } else if (verb === 'whiteboard' && (words[i + 2] === 'draw' || words[i + 2] === 'add')) {
      const slug = words[i + 3];
      if (slug && !slug.startsWith('-')) out.push({ ref: slug, at, via: 'board' });
    }
  }
  return out;
}

/** Assistant text with fenced code and inline code taken out. */
function proseOf(text: string): string {
  return text
    .replace(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?(?:\n {0,3}\1[^\n]*(?=\n|$)|$)/gm, '')
    .replace(/`[^`\n]*`/g, '');
}

const PICTURE_RE = /!\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"\n]*")?\s*\)/g;
const LINK_RE = /(^|[^!])\[([^\]\n]*)\]\(\s*<?(https?:\/\/[^)\s>]+)>?(?:\s+"[^"\n]*")?\s*\)/g;

function textSightings(text: string, at: string): RawSighting[] {
  const out: RawSighting[] = [];
  const prose = proseOf(text);
  for (const m of prose.matchAll(PICTURE_RE)) out.push({ ref: m[2], at, via: 'text', ...(m[1].trim() ? { label: m[1].trim() } : {}) });
  for (const m of prose.matchAll(LINK_RE)) out.push({ ref: m[3], at, via: 'text', ...(m[2].trim() ? { label: m[2].trim() } : {}) });
  return out;
}

/** Every sighting in a transcript's lines. Only `assistant` records are read; a `user` line never. Pure. */
export function extractFromTranscriptLines(lines: Iterable<string>): RawSighting[] {
  const out: RawSighting[] = [];
  for (const line of lines) {
    if (!line || line.indexOf('"assistant"') < 0) continue;
    let rec: Record<string, unknown>;
    try { rec = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (!rec || typeof rec !== 'object') continue;
    const message = rec.message as { role?: unknown; content?: unknown } | undefined;
    if (rec.type !== 'assistant' && message?.role !== 'assistant') continue;
    if (rec.type === 'user') continue;
    const at = typeof rec.timestamp === 'string' ? rec.timestamp : '';
    const content = message?.content;
    if (typeof content === 'string') { out.push(...textSightings(content, at)); continue; }
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      const block = b as { type?: unknown; name?: unknown; text?: unknown; input?: Record<string, unknown> };
      if (block.type === 'text' && typeof block.text === 'string') { out.push(...textSightings(block.text, at)); continue; }
      if (block.type !== 'tool_use' || typeof block.name !== 'string') continue;
      const input = block.input ?? {};
      if (block.name === 'Write' || block.name === 'NotebookEdit') {
        const p = input.file_path ?? input.notebook_path;
        if (typeof p === 'string' && p.trim()) out.push({ ref: p.trim(), at, via: 'write' });
      } else if (block.name === 'Edit' || block.name === 'MultiEdit') {
        const p = input.file_path;
        if (typeof p === 'string' && p.trim()) {
          const k = mediaBucketOf(p);
          if (k && k.kind !== 'link') out.push({ ref: p.trim(), at, via: 'edit' });
        }
      } else if (block.name === 'Bash' && typeof input.command === 'string') {
        out.push(...bashSightings(input.command, at));
      }
    }
  }
  return out;
}

// ─── Collecting (C1) ──────────────────────────────────────────────────────

/** Folders an INFERRED sighting (a write, a reply's picture) is never listed from. */
const INFERRED_EXCLUDED = ['_dream_context/state/', '_dream_context/core/', '_dream_context/knowledge/', '.claude/', '.git/'];
const OWNER_DROPS = '_dream_context/tmp/agent-drops/';

function excluded(rel: string, inferred: boolean): boolean {
  if (rel.startsWith(OWNER_DROPS)) return true;
  if (!inferred) return false;
  if (rel.split('/').includes('node_modules')) return true;
  return INFERRED_EXCLUDED.some((p) => rel.startsWith(p));
}

const ORIGIN_RANK: Record<MediaOrigin['type'], number> = { chat: 0, routine: 1, task: 2 };

interface Sighting { ref: string; at: string; inferred: boolean; origin: MediaOrigin; label?: string; brain?: boolean }

interface CacheEntry { size: number; mtimeMs: number; sightings: RawSighting[] }
/** Per (project, member): each transcript's sightings, keyed by its absolute path. */
const transcriptCache = new Map<string, Map<string, CacheEntry>>();

function transcriptSightings(projectRoot: string, slug: string, home: string): RawSighting[] {
  const key = `${projectRoot}\0${slug}`;
  const prev = transcriptCache.get(key) ?? new Map<string, CacheEntry>();
  const next = new Map<string, CacheEntry>();
  const out: RawSighting[] = [];
  let located: { path: string }[] = [];
  try { located = transcriptsOf(slug, projectRoot, { home }); } catch { located = []; }
  for (const t of located) {
    if (next.has(t.path)) continue;
    let st;
    try { st = statSync(t.path); } catch { continue; }
    if (!st.isFile()) continue;
    let entry = prev.get(t.path);
    if (!entry || entry.size !== st.size || entry.mtimeMs !== st.mtimeMs) {
      let raw = '';
      try { raw = readFileSync(t.path, 'utf8'); } catch { continue; }
      const fallback = new Date(st.mtimeMs).toISOString();
      const sightings = extractFromTranscriptLines(raw.split('\n')).map((s) => (s.at ? s : { ...s, at: fallback }));
      entry = { size: st.size, mtimeMs: st.mtimeMs, sightings };
    }
    next.set(t.path, entry);
    out.push(...entry.sightings);
  }
  // Transcripts that are gone leave the cache with this rebuild.
  transcriptCache.set(key, next);
  return out;
}

const timeOf = (iso: string): number => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };
const clip = (s: string, n = 120): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const idOf = (s: string): string => createHash('sha1').update(s, 'utf8').digest('hex').slice(0, 20);

export function collectMemberMedia(
  roots: { projectRoot: string; contextRoot: string },
  slug: string,
  deps: MediaDeps,
  opts: { home?: string } = {},
): MemberMedia {
  const home = opts.home ?? homedir();
  let realRoot: string | null = null;
  try { const r = realpathSync(roots.projectRoot); realRoot = r !== roots.projectRoot ? r : null; } catch { /* no project folder */ }
  const all: Sighting[] = [];
  const chat: MediaOrigin = { type: 'chat' };

  // (a-d) its chats' transcripts.
  for (const s of transcriptSightings(roots.projectRoot, slug, home)) {
    if (s.via === 'board') {
      if (!isValidWhiteboardSlug(s.ref)) continue;
      all.push({ ref: `_dream_context/whiteboards/${s.ref}/${s.ref}.excalidraw.md`, at: s.at, inferred: false, origin: chat });
    } else {
      all.push({ ref: s.ref, at: s.at, inferred: s.via === 'write' || s.via === 'edit' || s.via === 'text', origin: chat, ...(s.label ? { label: s.label } : {}) });
    }
  }

  // (e) its routine runs: documents and the files its posts carry, no window, no per-post cap.
  try {
    const page = listAgentHistory(roots.contextRoot, slug, { audience: 'owner', runsOnly: true, maxSessions: Number.MAX_SAFE_INTEGER, maxRows: Number.MAX_SAFE_INTEGER, home });
    for (const session of page.sessions) {
      if (session.kind !== 'run') continue;
      const origin: MediaOrigin = { type: 'routine', routine: session.source, label: session.title };
      if (session.document?.path) all.push({ ref: session.document.path, at: session.lastAt, inferred: false, origin, brain: true });
      for (const row of session.rows) {
        if (row.kind !== 'agent' || !row.files) continue;
        for (const f of row.files) all.push({ ref: f, at: row.at, inferred: false, origin, brain: true });
      }
    }
  } catch { /* no runs readable */ }

  // (f) task deliveries this member made.
  try {
    for (const head of listTaskHeads(roots.contextRoot)) {
      const deliveries = head.data.deliveries;
      if (!Array.isArray(deliveries)) continue;
      const origin: MediaOrigin = { type: 'task', task: head.slug, label: head.name };
      for (const d of deliveries) {
        if (!d || typeof d !== 'object') continue;
        const rec = d as { by?: unknown; at?: unknown; refs?: unknown };
        if (rec.by !== slug || !Array.isArray(rec.refs)) continue;
        const at = typeof rec.at === 'string' ? rec.at : '';
        for (const r of rec.refs) {
          const ref = r as { kind?: unknown; path?: unknown } | null;
          if (!ref || (ref.kind !== 'doc' && ref.kind !== 'board' && ref.kind !== 'file') || typeof ref.path !== 'string') continue;
          all.push({ ref: ref.path, at, inferred: false, origin, brain: true });
        }
      }
    }
  } catch { /* no tasks readable */ }

  const byKey = new Map<string, MediaItem>();
  const keep = (key: string, item: MediaItem) => {
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, item); return; }
    if (timeOf(item.at) > timeOf(prev.at)) prev.at = item.at;
    if (ORIGIN_RANK[item.origin.type] > ORIGIN_RANK[prev.origin.type]) prev.origin = item.origin;
    if (item.kind === 'link' && prev.name !== item.name && prev.name === hostOf(prev.url ?? '')) prev.name = item.name;
  };

  for (const s of all) {
    const ref = s.ref.trim();
    if (!ref || ref.includes('\0')) continue;
    if (SCHEME_RE.test(ref) && !isAbsolute(ref)) {
      const k = mediaBucketOf(ref);
      if (!k || k.kind !== 'link') continue;
      let url: string;
      try { url = new URL(ref).toString(); } catch { continue; }
      keep(`url:${url}`, { id: idOf(url), bucket: 'links', kind: 'link', url, name: clip(s.label || hostOf(url)), at: s.at, origin: s.origin });
      continue;
    }
    // A transcript names files by the real path of the folder Claude ran in (macOS: /private/var/…),
    // the project may be registered through a symlink (/var/…): an absolute ref under the real root
    // is read under the project root, so the gate sees the project it serves (review r1 nit 3).
    const onRoot = realRoot && isAbsolute(ref) && ref.startsWith(realRoot + sep) ? join(roots.projectRoot, ref.slice(realRoot.length + 1)) : ref;
    const raw = s.brain && !isAbsolute(onRoot) && !onRoot.startsWith('_dream_context/') ? `_dream_context/${onRoot}` : onRoot;
    const hit = deps.listable(raw);
    if (!hit) continue;
    // An inferred sighting (a write, an edit, a picture in text) counts only for the file it names: the
    // resolver recovers a missing file by its name alone, which would credit the member with another
    // file of the same name (review r1: tail-recovery attribution).
    if (s.inferred && !sameFile(resolve(roots.projectRoot, raw), hit.abs)) continue;
    const rel = relative(roots.projectRoot, hit.abs).split(sep).join('/');
    if (!rel || rel.startsWith('../') || rel === '..' || isAbsolute(rel)) continue;
    if (excluded(rel, s.inferred)) continue;
    const k = mediaBucketOf(rel);
    if (!k || k.kind === 'link') continue;
    keep(`path:${rel}`, { id: idOf(rel), bucket: k.bucket, kind: k.kind, path: rel, name: clip(basename(rel)), at: s.at, size: hit.size, origin: s.origin });
  }

  const items = [...byKey.values()].sort((a, b) => timeOf(b.at) - timeOf(a.at) || a.name.localeCompare(b.name));
  const counts: Record<MediaBucket, number> = { media: 0, docs: 0, boards: 0, pages: 0, links: 0 };
  for (const it of items) counts[it.bucket] += 1;
  return { items, counts };
}

/** Whether the path a sighting names is the file the gate resolved (both through realpath). */
function sameFile(literal: string, abs: string): boolean {
  if (literal === abs) return true;
  try { return realpathSync(literal) === realpathSync(abs); } catch { return false; }
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** Test seam: forget every cached transcript. */
export function _resetMemberMediaCache(): void { transcriptCache.clear(); }
