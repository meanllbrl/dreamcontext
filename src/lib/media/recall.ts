/**
 * Picture recall (task hafiza-resimleri…): find the brain's pictures by meaning, CURRENT first.
 *
 * Pictures are NOT part of the main recall corpus (`CORPUS_TYPES`): they come back in their own
 * "Pictures" list, so the documents every recall measurement ranks are untouched, and a caption
 * never reaches a cloud index (the type is not in the cloud allow-list either way).
 *
 * Order: a picture hit is scored by BM25 over the picture records (caption, subjects, the words
 * around it), then weighted by status: current ×{@link CURRENT_FACTOR}, draft ×1, superseded
 * ×{@link SUPERSEDED_FACTOR}. Walking that order, a superseded hit is preceded by the current
 * picture it points to (inserted when the query alone did not find it) and is printed only with
 * "eski, geçerli olan: <path>". Recency never decides which picture is current.
 */
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { bm25Search, buildFields, type CorpusDoc } from '../recall.js';
import { currentOf, listRecords, picturePathOf, type MediaRecord } from './store.js';

export const CURRENT_FACTOR = 1.5;
export const SUPERSEDED_FACTOR = 0.3;

/** Words that ask for a picture (TR, ASCII-folded TR, EN). */
const PICTURE_INTENT = /(resim|görsel|gorsel|foto|fotoğraf|fotograf|ekran görüntü|ekran goruntu|screenshot|ekran\s*resmi|picture|image|mock-?up|maket|tasarım|tasarim|göster|goster|show me|\bss\b|png|jpe?g|video|reel|klip|clip|kapak|render)/iu;

export function pictureIntent(query: string): boolean {
  return PICTURE_INTENT.test(query);
}

/**
 * An explicit approval of a picture as the final one. Deliberately narrow: the sleep scan applies
 * it unattended, so it must read as "this is the one", never as a passing "ok".
 */
const APPROVAL = [
  /\b(tamam|evet|süper|harika|güzel)[,.!\s]+(bu\s+)?(güncel|final|son hali?)\b/iu,
  /\bgüncel\s+(olan\s+)?(bu|budur|bu olsun)\b/iu,
  /\b(final|son hal[iı]?)\s+(bu|budur|bu olsun|olsun)\b/iu,
  /\bbu\s+(final|güncel)\b/iu,
  /\bbu(nu)?\s+(olsun|seçtim|seçiyorum|onaylıyorum|kullanalım|kullan)\b/iu,
  /\bonaylıyorum\b/iu,
  /\b(this|that)('s| is)\s+(the\s+)?(final|current)( one| version)?\b/iu,
  /\bgo with (this|that)( one)?\b/iu,
  /\bapproved\b/iu,
];

/** A negation or a question anywhere in the turn: "bu final değil", "bu güncel mi?", "not approved". */
const NOT_APPROVAL = /\?|(^|[\s,.!])(değil|degil|hayır|hayir|yok|olmasın|olmasin|olmamış|olmamis|mı|mi|mu|mü|mısın|misin|not|never|no)([\s,.!]|$)|n't\b/iu;

/** May the agent be ASKED whether this is an approval (the per-prompt nudge; the agent decides)? */
export function approvalPhrase(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 400) return false;
  if (NOT_APPROVAL.test(t)) return false;
  return APPROVAL.some((re) => re.test(t));
}

/**
 * The approvals the sleep scan may apply UNATTENDED: the WHOLE turn is one short approval utterance,
 * an allow-list, never a phrase found inside a longer turn. Turkish negates and qualifies with
 * suffixes and extra words ("değildi", "olmaz", "dedim ama vazgeçtim"), which no list of negations
 * can cover; any word beyond the utterance makes it not clear, and it is left to the agent.
 */
const LEAD = '(?:(?:tamam|evet|süper|harika|güzel|ok|okey|oldu|yes)[\\s,.!]+)*';
const CLEAR_APPROVAL = [
  new RegExp(`^${LEAD}(?:bu\\s+)?(?:güncel|final|son\\s+hali?)(?:\\s+(?:olan\\s+)?(?:bu|budur|bu\\s+olsun|olsun))?[\\s.!]*$`, 'iu'),
  new RegExp(`^${LEAD}bu(?:nu)?\\s+(?:olsun|seçtim|onaylıyorum|kullanalım)[\\s.!]*$`, 'iu'),
  new RegExp(`^${LEAD}(?:this|that)(?:'s|\\s+is)\\s+(?:the\\s+)?(?:final|current)(?:\\s+one|\\s+version)?[\\s.!]*$`, 'iu'),
  new RegExp(`^${LEAD}(?:approved|onaylıyorum|go\\s+with\\s+this(?:\\s+one)?)[\\s.!]*$`, 'iu'),
];

export function clearApproval(text: string): boolean {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t || t.length > 60) return false;
  return CLEAR_APPROVAL.some((re) => re.test(t));
}

function firstSentence(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim();
  const m = one.match(/^(.{20,160}?[.!?])(\s|$)/);
  return (m ? m[1]! : one.slice(0, 160)).trim();
}

/** A picture record as a search document. */
export function mediaDoc(r: MediaRecord): CorpusDoc {
  const title = firstSentence(r.caption) || basename(r.picture);
  const description = r.subjects.join(', ');
  const tags = [...r.subjects, ...(r.tags ?? [])];
  const name = basename(r.picture).replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ');
  // A Studio asset is also found by its name, its prompt and its tags (plan studio-video C6).
  const asset = r.asset ? `${r.asset.slug.replace(/-/g, ' ')} ${r.asset.kind}` : '';
  const body = [r.caption, r.context, name, asset, r.prompt ?? '', (r.tags ?? []).join(' ')].filter(Boolean).join('\n');
  const slug = r.id;
  const fields = buildFields({ slug, title, description, tags, body });
  return {
    type: 'media',
    path: r.picture,
    relPath: `media/${r.id}.md`,
    slug,
    title,
    description,
    tags,
    body,
    tokens: fields.tokens,
    tokenSet: new Set(fields.tokens),
    termFreq: fields.termFreq,
    fieldFreq: fields.fieldFreq,
    fieldLen: fields.fieldLen,
    identityTokens: fields.identityTokens,
    status: r.status,
  };
}

export interface PictureHit {
  record: MediaRecord;
  /** Where to open it now (the original, or the kept copy of a current picture), absolute. */
  path: string;
  /** The same path as printed: project-relative when it is inside the project (a chip in Chat). */
  display: string;
  /** For a superseded picture: the current one of its subject. */
  current?: { record: MediaRecord; path: string; display: string };
  /** True when this current picture was added because a draft of it matched. */
  viaDraft?: boolean;
  score: number;
}

export interface MediaSearchOptions {
  topK?: number;
  /** Treat the query as asking for a picture (default: {@link pictureIntent}). */
  intent?: boolean;
  /** The records to search (tests); default every record of the vault. */
  records?: MediaRecord[];
}

/** `abs` relative to the project when it lies inside it, else as it is. */
export function displayPath(contextRoot: string, abs: string): string {
  const inside = (base: string, p: string): string | null => {
    const rel = relative(base, p);
    return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : null;
  };
  const project = dirname(contextRoot);
  const direct = inside(project, abs);
  if (direct) return direct;
  // The same folder under another spelling (macOS /var vs /private/var): compare real paths.
  try { return inside(realpathSync(project), realpathSync(abs)) ?? abs; } catch { return abs; }
}

function statusFactor(r: MediaRecord): number {
  if (r.status === 'current') return CURRENT_FACTOR;
  if (r.status === 'superseded') return SUPERSEDED_FACTOR;
  return 1;
}

/**
 * The pictures a query is about, current first. Empty when nothing matches well enough: with a
 * picture-asking query one shared term is enough, otherwise two terms and half the query's weight.
 */
export function mediaSearch(contextRoot: string, query: string, opts: MediaSearchOptions = {}): PictureHit[] {
  const records = opts.records ?? listRecords(contextRoot);
  if (records.length === 0 || !query.trim()) return [];
  const topK = opts.topK ?? 5;
  const intent = opts.intent ?? pictureIntent(query);
  const byId = new Map(records.map((r) => [r.id, r]));
  const docs = records.map(mediaDoc);
  const raw = bm25Search(query, docs, docs.length);
  const passing = raw.filter((h) => {
    const matched = h.matched ?? 0;
    if (matched < 1) return false;
    // A Studio asset's record comes with one shared term too: the owner names past videos by what
    // they showed ("the blue terminal one"), never with a picture word (C6).
    if (byId.get(h.doc.slug)?.asset) return true;
    return intent || (matched >= 2 && (h.coverage ?? 0) >= 0.5);
  });
  const scored = passing
    .map((h) => ({ record: byId.get(h.doc.slug)!, score: h.rankScore * statusFactor(byId.get(h.doc.slug)!) }))
    .filter((x) => x.record)
    .sort((a, b) => b.score - a.score || a.record.id.localeCompare(b.record.id));
  const out: PictureHit[] = [];
  const seen = new Set<string>();
  const at = (r: MediaRecord): { path: string; display: string } => {
    const path = picturePathOf(contextRoot, r);
    return { path, display: displayPath(contextRoot, path) };
  };
  for (const s of scored) {
    if (out.length >= topK) break;
    if (seen.has(s.record.id)) continue;
    if (s.record.status === 'superseded') {
      const cur = currentOf(contextRoot, s.record, byId);
      if (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        out.push({ record: cur, ...at(cur), score: s.score, viaDraft: true });
        if (out.length >= topK) break;
      }
      seen.add(s.record.id);
      out.push({
        record: s.record,
        ...at(s.record),
        score: s.score,
        ...(cur ? { current: { record: cur, ...at(cur) } } : {}),
      });
      continue;
    }
    seen.add(s.record.id);
    out.push({ record: s.record, ...at(s.record), score: s.score });
  }
  return out;
}

/** The status words a hit is printed with. */
export function statusLabel(h: PictureHit): string {
  if (h.record.status === 'current') return 'GEÇERLİ';
  if (h.record.status === 'superseded') return h.current ? `eski, geçerli olan: ${h.current.display}` : 'eski';
  return 'taslak';
}

/** A Studio asset's address as recall prints it: `studio:<slug> r<N> (video)` / `v<N> (image)`. */
export function assetAddress(a: { slug: string; kind: 'image' | 'video'; version: number }): string {
  return `studio:${a.slug} ${a.kind === 'video' ? 'r' : 'v'}${a.version} (${a.kind})`;
}

/** One hit as lines (the prompt block and `memory recall` share this). */
export function pictureLines(h: PictureHit, indent = '  '): string[] {
  const subj = h.record.subjects.length ? ` [${h.record.subjects.slice(0, 3).join(', ')}]` : '';
  const a = h.record.asset;
  // A Studio asset names its address first: `studio:<slug> r5 (video)`, the handle the agent opens.
  const lines = a
    ? [`${indent}${assetAddress(a)}  ${h.display}  (${statusLabel(h)})`]
    : [`${indent}${h.display}  (${statusLabel(h)})${subj}`];
  const cap = firstSentence(h.record.caption);
  if (cap) lines.push(`${indent}  ${cap}`);
  return lines;
}

/** The "Pictures" prompt block, or null when there is nothing to show. */
export function picturesBlock(hits: readonly PictureHit[]): string | null {
  if (hits.length === 0) return null;
  const lines = ['', `— Pictures (current first; an old one names the current) —`];
  for (const h of hits) lines.push(...pictureLines(h));
  lines.push('  (Show the GEÇERLİ picture. An "eski" one is an earlier draft: name it as old if you show it.)');
  return lines.join('\n');
}
