/**
 * The composer's UNSENT content, kept per conversation across restarts — Slack's draft
 * behaviour: what you typed stays in the box. Switch chats and come back, close the tab and
 * reopen it from Past chats, quit the app, hand over to the Super Agent: the text, the chips
 * and the reply quote are where you left them. Sending clears the box and, with it, this record.
 *
 * ── One slot, mirroring the box ─────────────────────────────────────────────────────
 * The box itself is unchanged: `ConversationModel.draft` (mirrored on every keystroke by
 * `syncDraft`, carried across a respawn by `AgentSurface.carryDraftInto`) plus the chips and
 * quote in `composerScratch`. Both live in memory only. This module is their PERSISTED mirror:
 * the composer writes its content here whenever it changes ({@link persistDraft}) and reads it
 * back when it mounts against an empty box ({@link readDraft}). Seeing it is "this run's".
 *
 * ── Keyed by project AND conversation ──────────────────────────────────────────────
 * The conversation part is the composer's scratch key (`scratchId || claudeId`): a respawn
 * swaps the tab id and the session object, never the conversation id. The project part exists
 * because one window holds several projects, each with its OWN roster file: a project must
 * write and seed only its own drafts, or a draft cleared by a send in project B would survive
 * in project A's file and come back from there.
 *
 * ── A seed never undoes this run ────────────────────────────────────────────────────
 * Every key this run wrote or cleared is remembered ({@link touched}); a seed skips it. A
 * re-hydrate (a 409, the end of Mac mode) reads a file that may predate the PUT that cleared
 * a sent message, and must not put that message back in the box.
 *
 * ── Persisted through the roster, not localStorage ──────────────────────────────────
 * localStorage dies with the desktop app's per-launch loopback port (see the roster's
 * `chatPermissionMode`), so it cannot keep a draft across a restart. The per-vault,
 * machine-local roster file (`state/.agent-sessions.json`) is already where this surface keeps
 * what must outlive a launch, so the drafts ride in it as one map, conversation id → draft
 * (`SavedSurface.drafts`): AgentSurface sends {@link allDrafts} with every roster PUT and
 * {@link seedAllDrafts} from the GET. A map rather than a field on each tab entry, so a draft
 * outlives its TAB — a closed chat, the Super Agent (never a tab) and a launch with "Reopen
 * past tabs" off all keep theirs. Nothing here talks to a server.
 *
 * ── What is not kept ───────────────────────────────────────────────────────────────
 * An image's object-URL preview (it dies with the app run; the chip comes back with a glyph and
 * its path). A picture or file whose bytes never reached disk (still uploading, or refused) is
 * kept as a NOT-ATTACHED chip (`failed`), never left out: left out, its token in the text had no
 * chip, the composer's reconcile turned it into its glyph and name, and the message carried
 * "🖼 Screenshot…" as his words with no picture (owner report 2026-11-24). Content over the caps
 * keeps the LAST version that fit rather than a truncated one: an earlier whole draft is honest,
 * a cut one is not.
 */
import { MAX_CHIP_NOTE, VOICE_LOCAL_RE, isAttachedKind, nextAttachmentId, wasSent, type Attachment } from './composerScratch';
import { GLYPH_IMAGE, isTokenRef, parseRefTokens, refToken, refTokenId, stripTokens } from './composerRefs';
import { registerUnsentSource } from '../../../lib/unsentText';

/** A chip as a draft keeps it: what a send needs, never an object URL or a data-URL picture. */
export interface DraftChip {
  kind: Attachment['kind'];
  name: string;
  path?: string;
  text?: string;
  /** An inline chip: drawn as a token in the draft's text (picture, file, element, ↩ reply, About line). */
  inline?: true;
  /** The paste token a chip carries (`Attachment.chip`). */
  chip?: string;
  /** The id of this chip's token in the saved text; a restore mints a new id and rewrites it. */
  tid?: string;
  /** A stage card's kind and, for a picture card, its picture's URL (`Attachment.cardKind`/`url`). */
  cardKind?: string;
  url?: string;
  /** A picture or file that never reached disk: it comes back as a not-attached chip. */
  failed?: true;
  /** A picture, video or voice chip's own note (owner 2026-12-12, `Attachment.comment`). */
  comment?: string;
  /** A video's length. */
  ms?: number;
  /** A voice chip's take: its length, and its ref and words once the Mac wrote them out. */
  voice?: { ms: number; ref?: string; words?: string; local?: string; saved?: string };
}

export interface SavedDraft {
  text: string;
  chips: DraftChip[];
  quote: string | null;
  /** Epoch ms of the last change. */
  savedAt: number;
}

/** Mirrored by the server's coercion (agent-sessions.ts; drift-tested). */
export const MAX_DRAFT_TEXT = 20000;
export const MAX_DRAFT_QUOTE = 4000;
export const MAX_DRAFT_CHIPS = 20;
export const MAX_DRAFT_CONVERSATIONS = 200;
/** All conversations together, UTF-8 — keeps the roster file well under its byte cap (the
 *  server's MAX_BYTES), which would otherwise refuse the WHOLE roster write. */
export const DRAFTS_BUDGET_BYTES = 512 * 1024;

/** vault → conversation id → kept draft. */
const store = new Map<string, Map<string, SavedDraft>>();
const listeners = new Map<string, Set<(d: SavedDraft | null) => void>>();
const anyListeners = new Set<() => void>();
/** Keys (`vault\nconvId`) this run wrote or cleared — a seed never overrides them. */
const touched = new Set<string>();

const keyOf = (vault: string | null, convId: string) => `${vault ?? ''}\n${convId}`;

/** A draft this run wrote and still holds may not have reached the Mac's roster file yet. */
registerUnsentSource(() => {
  for (const [vault, b] of store) for (const id of b.keys()) if (touched.has(keyOf(vault, id))) return true;
  return false;
});
function bucket(vault: string | null): Map<string, SavedDraft> {
  let b = store.get(vault ?? '');
  if (!b) { b = new Map(); store.set(vault ?? '', b); }
  return b;
}

/** This conversation's kept draft, or null. */
export function readDraft(vault: string | null, convId: string): SavedDraft | null {
  return (convId && store.get(vault ?? '')?.get(convId)) || null;
}

function notify(vault: string | null, convId: string): void {
  const d = readDraft(vault, convId);
  listeners.get(keyOf(vault, convId))?.forEach((fn) => fn(d));
  anyListeners.forEach((fn) => fn());
}

/** Subscribe to one conversation's kept draft (a roster seed landing after mount). */
export function subscribeDraft(vault: string | null, convId: string, fn: (d: SavedDraft | null) => void): () => void {
  const key = keyOf(vault, convId);
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(fn);
  return () => {
    const live = listeners.get(key);
    if (!live) return;
    live.delete(fn);
    if (live.size === 0) listeners.delete(key);
  };
}

/** Subscribe to ANY change (AgentSurface re-saves the roster on it). */
export function subscribeAnyDrafts(fn: () => void): () => void {
  anyListeners.add(fn);
  return () => { anyListeners.delete(fn); };
}

/** The chips a draft keeps: what a send would carry. */
export function keptChips(attachments: readonly Attachment[]): DraftChip[] {
  // A voice chip is kept whatever its state: one that could not be kept still says so after a restart.
  return attachments.filter((a) => wasSent(a) || unattached(a) || a.kind === 'voice').map((a) => ({
    kind: a.kind,
    name: a.name,
    ...(a.path ? { path: a.path } : {}),
    ...(a.text ? { text: a.text } : {}),
    ...(a.inline ? { inline: true as const } : {}),
    ...(a.chip ? { chip: a.chip } : {}),
    // A card chip keeps its icon and an image card its picture (a server URL, not a blob).
    ...(a.kind === 'card' && a.cardKind ? { cardKind: a.cardKind } : {}),
    ...(a.kind === 'card' && a.url ? { url: a.url } : {}),
    ...(isTokenRef(a) ? { tid: refTokenId(a) } : {}),
    ...(unattached(a) ? { failed: true as const } : {}),
    ...(a.comment && (a.kind === 'image' || a.kind === 'video' || a.kind === 'voice') ? { comment: a.comment.slice(0, MAX_CHIP_NOTE) } : {}),
    ...(a.kind === 'video' && typeof a.ms === 'number' ? { ms: a.ms } : {}),
    // A voice chip keeps its take by ref with its words; one whose words had not come yet is kept
    // as its length alone and comes back saying it could not be kept (never silently gone).
    // Its recording on this device (`local`) in every state: one whose words had not come comes
    // back with Try again; only one with neither words nor a kept recording says it was lost.
    ...(a.kind === 'voice' && a.voice ? { voice: {
      ms: a.voice.ms,
      ...(a.voice.ref ? { ref: a.voice.ref } : {}),
      ...(a.voice.state === 'done' && a.voice.words ? { words: a.voice.words } : {}),
      ...(a.voice.local ? { local: a.voice.local } : {}),
      ...(a.voice.saved ? { saved: a.voice.saved } : {}),
    } } : {}),
  }));
}

/** A picture, video or file chip with no path: its bytes are still on their way or were refused. */
function unattached(a: Pick<Attachment, 'kind' | 'path'>): boolean {
  return (a.kind === 'image' || a.kind === 'video' || a.kind === 'file') && !a.path;
}

/**
 * A kept draft put back in the box: its chips as fresh attachments, and the text with every
 * token re-pointed at its chip's NEW id (a token's id is this run's nonce plus the chip's
 * sequence, so a saved one matches nothing after a restart). A token whose chip was not kept
 * stays as it is; the composer's own reconcile turns it into plain words.
 */
export function restoreDraftBody(d: SavedDraft): { text: string; attachments: Attachment[] } {
  const attachments: Attachment[] = [];
  const byTid = new Map<string, Attachment>();
  for (const { tid, voice, ...c } of d.chips) {
    const att: Attachment = { id: nextAttachmentId(), ...c, ...(c.kind === 'voice' ? { voice: restoredVoice(voice) } : {}) };
    attachments.push(att);
    if (tid) byTid.set(tid, att);
  }
  // A draft written before the row (owner 2026-12-12, decision 9): each photo, file and folder
  // whose token stood in the text becomes a chip on the row, and the words he wrote after a
  // picture's token (up to the next chip) become that picture's note. Nothing is dropped.
  let text = d.text;
  const spans = parseRefTokens(text).filter((t) => byTid.has(t.id));
  for (let i = spans.length - 1; i >= 0; i--) {
    const t = spans[i];
    const att = byTid.get(t.id)!;
    if (!isAttachedKind(att.kind)) { text = text.slice(0, t.start) + refToken(att) + text.slice(t.end); continue; }
    delete att.inline;
    delete att.chip;
    let end = t.end;
    // Only a picture that reached disk takes them: a failed one writes no marker, so a note on it
    // would never be sent; his words stay his words.
    if (att.kind === 'image' && t.glyph === GLYPH_IMAGE && att.path) {
      const next = i + 1 < spans.length ? spans[i + 1].start : text.length;
      // Only up to the next token of any kind, so an About chip's words stay in the text.
      const any = parseRefTokens(text).find((x) => x.start >= t.end);
      const stop = Math.min(next, any ? any.start : text.length);
      const words = stripTokens(text.slice(t.end, stop)).trim();
      if (words) { att.comment = [att.comment, words].filter(Boolean).join('\n').slice(0, MAX_CHIP_NOTE); end = stop; }
    }
    text = `${text.slice(0, t.start).replace(/[ \t]+$/, '')}${text.slice(0, t.start).trim() && text.slice(end).trim() ? ' ' : ''}${text.slice(end).replace(/^[ \t]+/, '')}`;
  }
  return { text, attachments };
}

/** A kept voice chip back: its words (and ref) make it whole again; with none it says it could
 *  not be kept, with Remove. */
function restoredVoice(v: DraftChip['voice']): NonNullable<Attachment['voice']> {
  const ms = v?.ms ?? 0;
  const kept = { ...(v?.ref ? { ref: v.ref } : {}), ...(v?.local ? { local: v.local } : {}), ...(v?.saved ? { saved: v.saved } : {}) };
  if (v?.words) return { ms, state: 'done', words: v.words, ...kept };
  // Its words never came, but its recording is kept (on the Mac, or on this device): Try again
  // writes it out; one that is found nowhere then says it could not be kept.
  if (v?.saved || v?.local) return { ms, state: 'failed', ...kept };
  return { ms, state: 'lost' };
}

/**
 * The box as it is kept, with every message he sent that still waits for its voice notes' words
 * (owner 2026-12-12, a held message: pendingVoice.ts) folded back in ahead of it: a reload before
 * one went brings his words, chips, notes and recordings back into the box, never loses them. Pure.
 */
export function withHeld(
  box: { text: string; attachments: readonly Attachment[]; quote: string | null },
  held: readonly { draft: string; chips: readonly Attachment[]; quote: string | null }[],
): { text: string; attachments: readonly Attachment[]; quote: string | null } {
  if (!held.length) return box;
  // A chip that stayed in the box (a failed picture, an About line) keeps its token in the box's
  // text: out of the held words, so it is not there twice.
  const stays = new Set(box.attachments.filter(isTokenRef).map(refTokenId));
  const without = (t: string) => {
    let out = t;
    for (const sp of parseRefTokens(t).filter((x) => stays.has(x.id)).reverse()) out = out.slice(0, sp.start) + out.slice(sp.end);
    return out;
  };
  return {
    text: [...held.map((h) => without(h.draft)), box.text].filter((t) => t.trim()).join('\n\n'),
    // The page chip a held message carries is the box's own (it never left it).
    attachments: [...held.flatMap((h) => h.chips.filter((c) => c.kind !== 'page')), ...box.attachments],
    quote: box.quote ?? held.find((h) => h.quote)?.quote ?? null,
  };
}

function utf8Bytes(v: unknown): number {
  return new TextEncoder().encode(JSON.stringify(v)).length;
}

function sameDraft(a: SavedDraft | null, b: Omit<SavedDraft, 'savedAt'>): boolean {
  return !!a && a.text === b.text && a.quote === b.quote && JSON.stringify(a.chips) === JSON.stringify(b.chips);
}

export type PersistResult = 'kept' | 'cleared' | 'unchanged' | 'over-limit';

/**
 * Mirror the box into the kept draft. An empty box (nothing typed, nothing that would be sent,
 * no quote) CLEARS the record — which is how a send clears it. Over a cap, the previous record
 * stays (`over-limit`), never a truncated copy.
 */
export function persistDraft(
  vault: string | null,
  convId: string,
  content: { text: string; attachments: readonly Attachment[]; quote: string | null },
  now: number = Date.now(),
): PersistResult {
  if (!convId) return 'unchanged';
  const b = bucket(vault);
  const chips = keptChips(content.attachments);
  const quote = content.quote && content.quote.trim() ? content.quote : null;
  const text = content.text;
  if (!text.trim() && chips.length === 0 && !quote) {
    // Touched only when a record really goes: an empty box with nothing kept (a mount before
    // the roster GET answers, StrictMode's second effect run) must not block the late seed.
    if (!b.has(convId)) return 'unchanged';
    touched.add(keyOf(vault, convId));
    b.delete(convId);
    notify(vault, convId);
    return 'cleared';
  }
  const prev = readDraft(vault, convId);
  if (sameDraft(prev, { text, chips, quote })) return 'unchanged';
  if (text.length > MAX_DRAFT_TEXT || (quote && quote.length > MAX_DRAFT_QUOTE) || chips.length > MAX_DRAFT_CHIPS) return 'over-limit';
  if (!prev && b.size >= MAX_DRAFT_CONVERSATIONS) return 'over-limit';
  const next: SavedDraft = { text, chips, quote, savedAt: now };
  let others = 0;
  for (const [id, d] of b) if (id !== convId) others += utf8Bytes(d);
  if (others + utf8Bytes(next) > DRAFTS_BUDGET_BYTES) return 'over-limit';
  touched.add(keyOf(vault, convId));
  b.set(convId, next);
  notify(vault, convId);
  return 'kept';
}

/** Forget a conversation's kept draft — its content moved to another conversation id (an
 *  agent pick on a fresh tab mints a new one and carries the box over). */
export function clearDraft(vault: string | null, convId: string): void {
  touched.add(keyOf(vault, convId));
  if (store.get(vault ?? '')?.delete(convId)) notify(vault, convId);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every conversation's kept draft, for the roster PUT. Only real conversation ids: a host keyed
 *  by its own scratch id (the agents channel) has nothing a relaunch could reopen. */
export function allDrafts(vault: string | null): Record<string, SavedDraft> {
  const out: Record<string, SavedDraft> = {};
  for (const [id, d] of store.get(vault ?? '') ?? []) if (UUID_RE.test(id)) out[id] = d;
  return out;
}

/** The chip kinds a kept draft carries (mirrored on the server: agent-sessions.ts). */
export const DRAFT_CHIP_KINDS: readonly string[] = ['image', 'video', 'voice', 'file', 'folder', 'ref', 'element', 'about', 'card'];
/** A chip's note, at most this long (mirrored on the server: MAX_DRAFT_CHIP_NOTE). */
export const MAX_DRAFT_CHIP_NOTE = MAX_CHIP_NOTE;
const DRAFT_TAKE_REF_RE = /^vt_[0-9a-f]{32}$/;

/** A card chip's picture: the app's own `/api/agent/file?…` URL, nothing that can break out of
 *  `url("…")`. */
export const CARD_PICTURE_URL_RE = /^\/api\/agent\/file\?[^"'()\\\s]{1,2000}$/;

/** A voice chip's kept take: its length always, its ref and words only when well-formed. */
function coerceVoice(raw: unknown): NonNullable<DraftChip['voice']> {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    ms: typeof v.ms === 'number' && Number.isFinite(v.ms) && v.ms >= 0 ? v.ms : 0,
    ...(typeof v.ref === 'string' && DRAFT_TAKE_REF_RE.test(v.ref) ? { ref: v.ref } : {}),
    ...(typeof v.words === 'string' && v.words.trim() && v.words.length <= MAX_DRAFT_TEXT ? { words: v.words } : {}),
    ...(typeof v.local === 'string' && VOICE_LOCAL_RE.test(v.local) ? { local: v.local } : {}),
    ...(typeof v.saved === 'string' && DRAFT_TAKE_REF_RE.test(v.saved) ? { saved: v.saved } : {}),
  };
}

/** Coerce one stored draft (the roster is hand-editable INPUT), or null. */
export function coerceDraft(raw: unknown): SavedDraft | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.text !== 'string' || o.text.length > MAX_DRAFT_TEXT) return null;
  const kinds: readonly string[] = DRAFT_CHIP_KINDS;
  const chips = Array.isArray(o.chips)
    ? o.chips.slice(0, MAX_DRAFT_CHIPS).flatMap((c): DraftChip[] => {
      if (!c || typeof c !== 'object') return [];
      const r = c as Record<string, unknown>;
      if (typeof r.kind !== 'string' || !kinds.includes(r.kind) || typeof r.name !== 'string') return [];
      return [{
        kind: r.kind as DraftChip['kind'],
        name: r.name,
        ...(typeof r.path === 'string' && r.path ? { path: r.path } : {}),
        ...(typeof r.text === 'string' && r.text ? { text: r.text } : {}),
        ...(r.inline === true ? { inline: true as const } : {}),
        ...(typeof r.chip === 'string' && r.chip && r.chip.length <= 600 ? { chip: r.chip } : {}),
        ...(typeof r.tid === 'string' && /^\d{1,12}$/.test(r.tid) ? { tid: r.tid } : {}),
        ...(r.kind === 'card' && typeof r.cardKind === 'string' && /^[a-z]{1,16}$/.test(r.cardKind) ? { cardKind: r.cardKind } : {}),
        // Only this app's own file route: the URL is painted as a CSS background.
        ...(r.kind === 'card' && typeof r.url === 'string' && CARD_PICTURE_URL_RE.test(r.url) ? { url: r.url } : {}),
        ...(r.failed === true && (r.kind === 'image' || r.kind === 'video' || r.kind === 'file') ? { failed: true as const } : {}),
        ...((r.kind === 'image' || r.kind === 'video' || r.kind === 'voice') && typeof r.comment === 'string' && r.comment && r.comment.length <= MAX_DRAFT_CHIP_NOTE ? { comment: r.comment } : {}),
        ...(r.kind === 'video' && typeof r.ms === 'number' && Number.isFinite(r.ms) && r.ms >= 0 ? { ms: r.ms } : {}),
        ...(r.kind === 'voice' ? { voice: coerceVoice(r.voice) } : {}),
      }];
    })
    : [];
  const quote = typeof o.quote === 'string' && o.quote && o.quote.length <= MAX_DRAFT_QUOTE ? o.quote : null;
  if (!o.text.trim() && chips.length === 0 && !quote) return null;
  const savedAt = typeof o.savedAt === 'number' && Number.isFinite(o.savedAt) ? o.savedAt : 0;
  return { text: o.text, chips, quote, savedAt };
}

/**
 * Seed the kept drafts from the roster on load. A conversation this app run already holds a
 * draft for keeps it — this run's state is newer than the file it wrote.
 */
export function seedAllDrafts(vault: string | null, raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const b = bucket(vault);
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || b.has(id) || touched.has(keyOf(vault, id)) || b.size >= MAX_DRAFT_CONVERSATIONS) continue;
    const d = coerceDraft(v);
    if (!d) continue;
    b.set(id, d);
    notify(vault, id);
  }
}

/** Test seam. */
export function __resetDraftsForTests(): void {
  store.clear();
  listeners.clear();
  anyListeners.clear();
  touched.clear();
}
