import { existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import fg from './glob.js';
import { readFrontmatter } from './frontmatter.js';
import { isDiagramPage } from './knowledge-paths.js';
import { runInSlices, runSteps, type Steps } from './slices.js';
import {
  isExcalidrawPath,
  extractExcalidrawText,
  diagramFolderDirs,
  isDarkDiagramSibling,
} from './excalidraw-text.js';

// ─── Standard Tags ─────────────────────────────────────────────────────────

/**
 * Standard knowledge tags that agents know about for filtering and categorization.
 * Custom tags are always allowed, but these are the well-known categories.
 */
export const STANDARD_TAGS = [
  'architecture',  // system design, patterns, structure decisions
  'api',           // endpoints, contracts, integrations, protocols
  'frontend',      // UI, components, styling, client-side
  'backend',       // server, services, business logic
  'database',      // schema, queries, migrations, data modeling
  'devops',        // deployment, CI/CD, infrastructure, Docker, K8s
  'security',      // auth, permissions, vulnerabilities, encryption
  'testing',       // test strategies, patterns, fixtures, coverage
  'design',        // UX, branding, style guide, accessibility
  'decisions',     // ADRs, technical decisions, trade-offs, rationale
  'onboarding',    // setup, environment, getting started, conventions
  'domain',        // business domain knowledge, terminology, workflows
] as const;

export type StandardTag = typeof STANDARD_TAGS[number];

// ─── Types ─────────────────────────────────────────────────────────────────

export interface KnowledgeEntry {
  slug: string;
  name: string;
  description: string;
  tags: string[];
  date: string;
  pinned: boolean;
  content: string;
  /** Frontmatter `type` (e.g. 'feature', 'data-structures'). Absent for plain knowledge. */
  type?: string;
  /** Frontmatter `status` (general optional field; feature PRDs use planning/active/…/shipped). */
  status?: string;
  /**
   * File last-modified time (ms epoch). Rides the polled list response so the
   * dashboard can detect an on-disk change and live-refresh the open document —
   * including Excalidraw boards — without a blind interval reload.
   */
  mtime: number;
  pinnedPreviewLines?: number;
  pinnedPreviewAll?: boolean;
  /** Frontmatter `paths`: the event paths the file reaches the agent on (memory V2 `memory tag`). */
  paths?: string[];
}

// ─── Index Builder ─────────────────────────────────────────────────────────

/**
 * Scan knowledge/**\/*.md and return structured index entries.
 * Recurses subdirectories (e.g. knowledge/data-structures/, knowledge/products/);
 * the slug is the path relative to knowledge/ without `.md` (forward-slashed),
 * so `data-structures/default` round-trips through the knowledge GET route.
 * Sorted: pinned first, then alphabetical by slug.
 * Returns [] if knowledge/ doesn't exist or is empty.
 */
export interface KnowledgeIndexOptions {
  /**
   * Include `knowledge/features/**` (feature PRDs, `type: feature`) in the index.
   * Default false: the snapshot renders its own Features section, graph.ts emits
   * feature nodes from its own glob, and recall loads features as their own corpus
   * type — including them here would double-list on all three surfaces. The
   * dashboard Knowledge page opts in (features are first-class typed knowledge
   * there since the standalone Features tab was removed).
   */
  includeFeatures?: boolean;
}

/** How much of a page's text the light list carries (plan yeniden-indirme-kok C3). */
export const KNOWLEDGE_EXCERPT_CHARS = 200;

/** A list row without its body: what every list reader needs, ~1% of the bytes. */
export type LightKnowledgeEntry = Omit<KnowledgeEntry, 'content'> & { excerpt: string; diagram: boolean };

/**
 * The light form of an index entry (`GET /api/knowledge` without `?full=1`): no `content`, its
 * first {@link KNOWLEDGE_EXCERPT_CHARS} characters as `excerpt` (a board's: the start of its
 * extracted text) and `diagram`, the server's own read-only predicate. 289 pages were 5.3 MB per
 * poll on the owner's brain.
 */
export function lightKnowledgeEntry(e: KnowledgeEntry): LightKnowledgeEntry {
  const { content, ...rest } = e;
  return { ...rest, excerpt: content.slice(0, KNOWLEDGE_EXCERPT_CHARS), diagram: isDiagramPage(e.slug, content) };
}

/**
 * Every page as last parsed, per knowledge folder, kept while its file is the same (size and
 * mtime). The server lists knowledge on every page poll and live change; re-reading and
 * re-parsing every file each time held its only thread 100-330 ms on a 300-page brain (CPU
 * profile of the load gate, 2026-12-14). Only files present at the last build are kept. A page is
 * kept the moment it is parsed, so two sliced builds of a cold brain share the reading.
 */
interface ParsedPage { stamp: string; indexable: boolean; entry: KnowledgeEntry }
const parsedByDir = new Map<string, Map<string, ParsedPage>>();
const PARSED_DIRS_MAX = 32;

/** Tests: forget every remembered page. */
export function resetKnowledgeIndexMemo(): void { parsedByDir.clear(); }

function parsePage(file: string, knowledgeDir: string, mtimeMs: number, stamp: string): ParsedPage | null {
  let data: Record<string, unknown>;
  let content: string;
  try { ({ data, content } = readFrontmatter(file)); } catch { return null; }
  // Dark siblings: tooling files beside a board (generator/spec/notes) are
  // excluded — UNLESS the .md declares itself as knowledge via `name:`
  // frontmatter, which surfaces a co-located teardown as first-class.
  const indexable = typeof data.name === 'string' && data.name.trim() !== '';
  const slug = relative(knowledgeDir, file).replace(/\\/g, '/').replace(/\.md$/, '');
  // For Excalidraw boards: store only extracted text (frontmatter + Text
  // Elements labels) — never scene JSON/base64. This keeps entry.content
  // clean for list route, snapshot warm path, and pinned preview.
  const indexedContent = isExcalidrawPath(file) ? extractExcalidrawText(content) : content.trim();
  const entry: KnowledgeEntry = {
    slug,
    name: String(data.name ?? slug),
    description: String(data.description ?? ''),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    date: String(data.date ?? ''),
    pinned: data.pinned === true,
    content: indexedContent,
    mtime: mtimeMs,
  };
  if (typeof data.type === 'string' && data.type.trim() !== '') {
    entry.type = data.type;
  }
  if (typeof data.status === 'string' && data.status.trim() !== '') {
    entry.status = data.status;
  }
  if (typeof data.pinned_preview_lines === 'number' && data.pinned_preview_lines > 0) {
    entry.pinnedPreviewLines = data.pinned_preview_lines;
  }
  if (data.pinned_preview === 'all') {
    entry.pinnedPreviewAll = true;
  }
  if (Array.isArray(data.paths)) {
    const paths = data.paths.filter((p): p is string => typeof p === 'string' && p.trim() !== '').map((p) => p.trim());
    if (paths.length > 0) entry.paths = paths;
  }
  return { stamp, indexable, entry };
}

export function buildKnowledgeIndex(contextRoot: string, options: KnowledgeIndexOptions = {}): KnowledgeEntry[] {
  return runSteps(knowledgeIndexSteps(contextRoot, options));
}

/** {@link buildKnowledgeIndex} for the server: the same rows, other requests let in between files. */
export function buildKnowledgeIndexInSlices(contextRoot: string, options: KnowledgeIndexOptions = {}): Promise<KnowledgeEntry[]> {
  return runInSlices(knowledgeIndexSteps(contextRoot, options));
}

function* knowledgeIndexSteps(contextRoot: string, options: KnowledgeIndexOptions): Steps<KnowledgeEntry[]> {
  const knowledgeDir = join(contextRoot, 'knowledge');
  if (!existsSync(knowledgeDir)) return [];

  const files = fg.sync('**/*.md', { cwd: knowledgeDir, absolute: true });
  // Compute dark-sibling set once (O(n)) — non-board .md files inside a
  // diagram folder (knowledge/diagrams/<title>/) are excluded from the index.
  const boardDirs = diagramFolderDirs(files);
  const entries: KnowledgeEntry[] = [];

  let pages = parsedByDir.get(knowledgeDir);
  if (!pages) {
    if (parsedByDir.size >= PARSED_DIRS_MAX) parsedByDir.clear();
    parsedByDir.set(knowledgeDir, pages = new Map());
  }
  const present = new Set<string>();
  for (const file of files) {
    yield;
    let st: { size: number; mtimeMs: number };
    try { st = statSync(file); } catch { continue; } // vanished between the listing and here
    const stamp = `${st.size}:${st.mtimeMs}`;
    let page = pages.get(file);
    if (!page || page.stamp !== stamp) {
      page = parsePage(file, knowledgeDir, st.mtimeMs, stamp) ?? undefined;
      if (!page) continue; // unreadable: skipped, read again next time
    }
    pages.set(file, page);
    present.add(file);
    if (isDarkDiagramSibling(file, boardDirs, page.indexable)) continue;
    const slug = page.entry.slug;
    // knowledge/features/** is excluded by default — the snapshot Features
    // section and `--types feature` recall already surface PRDs, so listing
    // them here would double-count (see KnowledgeIndexOptions.includeFeatures).
    if (!options.includeFeatures && (slug === 'features' || slug.startsWith('features/'))) continue;
    // A copy: a caller may change its rows, the remembered page stays as read.
    entries.push({ ...page.entry, tags: [...page.entry.tags], ...(page.entry.paths ? { paths: [...page.entry.paths] } : {}) });
  }
  for (const file of pages.keys()) if (!present.has(file)) pages.delete(file);

  entries.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return a.slug.localeCompare(b.slug);
  });

  return entries;
}
