/**
 * The composer's SCRATCH state — the attachment chips and the reply quote — keyed by the
 * CLAUDE CONVERSATION id rather than by component or by session.
 *
 * ── Why it moved out of the component ───────────────────────────────────────────────
 * A chat pane's identity IS its session object (`ChatPaneHost` is keyed by session id and
 * portaled into that session's own container), so switching mode — or moving permission to
 * Bypass, which CLI 2.1.220 refuses to apply live — respawns the process and unmounts the
 * pane. Everything the user had STAGED BUT NOT SENT died with it: the files they had just
 * attached, and the message they were replying to. The draft survives that by being carried
 * onto the incoming session (`AgentSurface.carryDraftInto`), but a chip cannot simply be
 * copied the same way: its image preview is an object URL whose lifetime the component owned
 * and revoked on unmount, so a copy would arrive holding a dead URL.
 *
 * ── Why not the session model, where the draft and the queue live ───────────────────
 * Because an in-flight upload OUTLIVES the respawn. `uploadAgentFile` resolves into
 * {@link settleAttachment} with the path the agent will actually read, and a session-scoped
 * home would leave that resolution writing into a model nothing renders any more — a chip
 * stuck "uploading…" for as long as the tab is open. The conversation id is the one key that
 * is stable across every respawn (it is literally what `--resume` carries), so it is the
 * honest owner of anything staged AGAINST THE CONVERSATION rather than against a process.
 *
 * Which makes this module the owner of the object URLs, and {@link dropScratch} the single
 * place they are revoked — called from `closeSessionById`, beside `clearPins`, for exactly the
 * reason stated there: that is the one path that ends a conversation for good, and every path
 * that KEEPS it swaps the tab id in place without coming through.
 *
 * ── In memory only, deliberately ────────────────────────────────────────────────────
 * Unlike pins (persisted per conversation), a chip's `path` points into the vault's gitignored
 * temp dir and its preview is an object URL — both are facts about THIS app run. Restoring
 * either after a restart would show the user a chip that no longer refers to anything.
 */

import { ABOUT_AGENDA_RE, ABOUT_CARD_RE, MAX_MESSAGE_REFS, REPLY_TO_RE } from '../../../lib/superTypes';
import { stripSentinelChars } from '../../../lib/chatProtocol';
import { GLYPH_IMAGE, isChatReply, isMediaRef, isTokenRef, parseRefTokens, refKey, refTokenId, stripTokens, type RefTokenSpan } from './composerRefs';

export interface Attachment {
  id: string;
  /** `ref` is a pointer to a whiteboard element (an agent card's drag-to-ask), not a file:
   *  its `path` is the `dcref:wb/<board>/<id>` token the server expands into the element's
   *  content, and `name` is what the chip reads ("Note · Q3 plan"). It has no preview and no
   *  upload, so it is sendable the moment it is staged. `about` is the agenda line the next
   *  message is written about (owner 2026-10-23, the Super Agent's agenda): `text` is the block
   *  its part opens with (`agendaAboutBlock`), `name` what the chip reads. Up to MAX_MESSAGE_REFS
   *  per conversation, each a token in the draft (`insertRef`, composerRefs.ts); it never makes a
   *  message on its own (`countsAsContent`). `page` is the page the Super dock is open on (owner
   *  2026-10-25): `text` is the `[On page …]` block the message ENDS with, `name` what the chip
   *  reads. One per conversation (`setPageContext`), never content, and it stays after a send.
   *  `card` is a stage card dropped on the Super chat (owner 2026-10-31): `text` is the exact
   *  words the send writes where its chip stands (`@card:<id> “<title>”`, unchanged on the wire),
   *  `name` its title, `url` an image card's picture, `cardKind` what card it is (its icon). */
  kind: 'image' | 'video' | 'voice' | 'file' | 'folder' | 'ref' | 'element' | 'about' | 'page' | 'card';
  name: string;
  /** Image attachments only — an object URL for the pasted `File` blob, so the chip shows
   *  the picture itself while its bytes are still on their way to disk. Revoked when the entry
   *  leaves (removal, a send that carried it, or the conversation closing) — and NOT when a
   *  pane unmounts, which is the whole point of this module. The preview is NOT what gets sent
   *  (see `path`). */
  url?: string;
  /** The absolute path the outgoing message quotes — a real path from the native picker
   *  (`pickFiles`/`pickFolders`) for a file/folder, and for a pasted image the path the
   *  vault temp dir got when its bytes were uploaded (`uploadAgentFile`). The chat protocol
   *  is text-only, so this path IS the attachment as far as the agent is concerned. */
  path?: string;
  /** `element`: an element the owner picked in a web card's page with Inspect (owner
   *  2026-10-22). `text` is the block the message carries (page, selector, element, text, React
   *  components, box); `url` is its picture as a data URL (the chip's thumbnail), and `path`,
   *  once uploaded, the picture the agent can open. It is sendable without a picture. */
  text?: string;
  /** Image attachments only — bytes still in flight, so there is no `path` to send yet.
   *  `submit` waits for these rather than sending a message that references nothing. */
  uploading?: boolean;
  /** Image attachments only — the upload was refused (not the desktop app, over the 25 MB
   *  cap, unwritable temp dir). The chip says so instead of pretending it will be sent. */
  failed?: boolean;
  /** `file` from the hands-free phone: its size in bytes, so the chip reads "report.pdf · 1.2 MB". */
  size?: number;
  /** A phone video made smaller before it went: the size it was picked at, so the chip reads
   *  "48 MB → 9 MB" in every state (uploading, waiting for the Mac, sent). */
  sizeBefore?: number;
  /** What a failed chip says instead of the generic refusal (a phone photo this browser could
   *  not decode, a photo the phone's caps refused). */
  note?: string;
  /** `about` (and an `inline` image): staged and its token not yet in the draft. The composer puts
   *  it at the caret (or at the end, mounting) and clears this (`markInserted`). */
  pending?: boolean;
  /** Drawn as a chip IN the draft at the caret (owner 2026-10-27 for a picture: a comment written
   *  after each photo must stay that photo's; 2026-10-30 for everything else he attaches: a
   *  file, a folder, a picked element, a board item — no row above the text any more). A send
   *  puts it where its chip stands (`[Picture N: <path>]`, a quoted path, an element's block),
   *  then his words after it. Its token leaving the box unstages it (`dropRefs`) like an About
   *  chip's. */
  inline?: boolean;
  /** `about` only: bumped when the same target is pressed again; the composer flashes that chip
   *  and moves the caret after it. */
  flash?: number;
  /** `about` only: the name its token was drawn with (clipped to fit the field), once it is in
   *  the box; a paste of that token is matched against it. */
  chip?: string;
  /** `card` only: the card's kind (`chat`, `image`, `task`, `group`…), the icon its chip wears. */
  cardKind?: string;
  /** A note kept on a picture, video or voice chip by a draft written while attachments sat on a
   *  row above the text (12 Dec, reversed the same day): it goes first among the words after the
   *  chip. A chip in the text has no note of its own: the words he writes after it are its note.
   *  At most {@link MAX_CHIP_NOTE} characters. */
  comment?: string;
  /** `video` only: its length in ms, read from the file once its first frame is drawn. */
  ms?: number;
  /** `voice` only: the take this chip owns (owner 2026-12-12: a take spoken while the box holds
   *  anything is a chip on the row at once, never words typed into the box). */
  voice?: VoiceChip;
}

/** A voice chip's take: its length, where its words are, and its ref once the Mac wrote it. */
export interface VoiceChip {
  ms: number;
  /** `transcribing`: the words are on their way; `done`: `words` are there; `garbled` / `failed`:
   *  kept with its audio, Try again; `lost`: restored with no audio, no ref and no words. */
  state: 'transcribing' | 'done' | 'garbled' | 'failed' | 'lost';
  ref?: string;
  words?: string;
  /** What a garbled pass heard, or why it failed. */
  detail?: string;
  /** Its recording kept on THIS device (the phone voice store, `vc_<hex>`), from its first second:
   *  a restart before its words brings it back with Try again, never lost (rule isme3ydlzb). */
  local?: string;
  /** Its recording kept on the MAC (`vt_<hex>`, POST /api/agent/voice/chip-take), from its first
   *  second: the page's own storage does not outlive a restart of the desktop app (its origin
   *  changes every launch), this does. Never the ref its words bind with (`ref`). */
  saved?: string;
}

/** A voice chip's key in the device's voice store. */
export const VOICE_LOCAL_RE = /^vc_[0-9a-f]{16,32}$/;

/** A chip's own note, at most this many characters. */
export const MAX_CHIP_NOTE = 2000;

/**
 * What he ATTACHES: a photo, a video, a voice note, a file, a folder. Each is a chip IN his text at
 * the caret, like everything else in the box (owner 2026-10-30, again 2026-12-12 z6ksi9: "tüm
 * dosyalar composer'da inline olacak"), so the words he writes after it are about it.
 */
export function isAttachedKind(kind: Attachment['kind']): boolean {
  return kind === 'image' || kind === 'video' || kind === 'voice' || kind === 'file' || kind === 'folder';
}

const VIDEO_NAME_RE = /\.(mp4|webm|mov|m4v)$/i;
const IMAGE_NAME_RE_ALL = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif)$/i;

/** What a picked or pasted file is on the row: a photo, a video, or any other file. */
export function attachedKindOf(name: string, type = ''): 'image' | 'video' | 'file' {
  if (type.startsWith('image/') || IMAGE_NAME_RE_ALL.test(name)) return 'image';
  if (type.startsWith('video/') || VIDEO_NAME_RE.test(name)) return 'video';
  return 'file';
}

export interface ComposerScratch {
  attachments: Attachment[];
  /** The message the next send quotes above its own text, or null. */
  quote: string | null;
  /** About refs that left the box since the last send (cut, deleted, a damaged token), newest
   *  last, at most MAX_RECENT: a paste or the same ↩ brings one back with its own id. Absent:
   *  none. */
  recent?: Attachment[];
}

/** Refs kept for a paste or a repeated ↩ after they left the box. */
export const MAX_RECENT = 10;

/** Frozen, and shared by every conversation that has nothing staged: a caller that tried to
 *  reassign a field on it instead of replacing the whole record should fail loudly, not
 *  silently give every other conversation its chips. (Only the RECORD is frozen — the array
 *  stays a plain `Attachment[]` so the exported type is not `readonly`-flavoured for every
 *  consumer; every mutator here builds a new array anyway.) */
const EMPTY: ComposerScratch = Object.freeze({ attachments: [] as Attachment[], quote: null });

const store = new Map<string, ComposerScratch>();
const listeners = new Map<string, Set<(s: ComposerScratch) => void>>();

/**
 * Attachment ids come from HERE, not from a per-component counter.
 *
 * They used to be `att-${++attSeqRef.current}` off a ref in the composer, which restarts at 1
 * on every mount — so the first chip attached after a respawn would have collided with a chip
 * carried across it, and `removeAttachment`/`settleAttachment` would have hit the wrong one.
 * One monotonic counter for the app run costs nothing and cannot collide.
 */
let seq = 0;
export function nextAttachmentId(): string {
  return `att-${++seq}`;
}

/** This conversation's staged state. Never null — an unseen conversation reads as empty. */
export function readScratch(convId: string): ComposerScratch {
  return store.get(convId) ?? EMPTY;
}

function commit(convId: string, next: ComposerScratch): void {
  // An empty conversation is DELETED rather than stored empty, so a long session that attaches
  // and sends repeatedly does not accumulate a map entry per conversation it has finished with.
  if (next.attachments.length === 0 && next.quote === null && !next.recent?.length) store.delete(convId);
  else store.set(convId, next);
  const settled = readScratch(convId);
  listeners.get(convId)?.forEach((fn) => fn(settled));
}

/** Subscribe to this conversation's staged state. Returns the unsubscribe. */
export function subscribeScratch(convId: string, fn: (s: ComposerScratch) => void): () => void {
  let set = listeners.get(convId);
  if (!set) { set = new Set(); listeners.set(convId, set); }
  set.add(fn);
  return () => {
    const live = listeners.get(convId);
    if (!live) return;
    live.delete(fn);
    if (live.size === 0) listeners.delete(convId);
  };
}

export function addAttachments(convId: string, added: Attachment[]): void {
  if (!added.length) return;
  const cur = readScratch(convId);
  commit(convId, { ...cur, attachments: [...cur.attachments, ...added.map(atCaret)] });
}

/** The ONE door every attached thing goes through: a chip in the text, its token put in at the
 *  caret by the composer (whichever entry point staged it: a paste, a drop, the picker, the phone,
 *  a side panel, a voice take, a draft kept while the row existed). */
export function atCaret(a: Attachment): Attachment {
  if (!isAttachedKind(a.kind) || a.inline) return a;
  return { ...a, inline: true, pending: true };
}

/** Change one staged chip (its note, a voice chip's take, a video's length). A no-op for a chip
 *  that has gone. */
export function patchAttachment(convId: string, id: string, patch: Partial<Attachment>): boolean {
  const cur = readScratch(convId);
  if (!cur.attachments.some((a) => a.id === id)) return false;
  commit(convId, { ...cur, attachments: cur.attachments.map((a) => (a.id === id ? { ...a, ...patch } : a)) });
  return true;
}

/** A chip's note as it is kept: one string, at most {@link MAX_CHIP_NOTE} characters. */
export function clampNote(note: string): string {
  return note.length > MAX_CHIP_NOTE ? note.slice(0, MAX_CHIP_NOTE) : note;
}

/**
 * An upload finished. `path` null means it was refused — the chip stays and says so rather
 * than disappearing, because a chip that vanishes reads as "sent".
 *
 * A no-op for an id that is no longer staged: the user can remove a chip while its bytes are
 * still in flight, and the resolution must not resurrect it.
 */
export function settleAttachment(convId: string, id: string, path: string | null, note?: string): void {
  const cur = readScratch(convId);
  const settle = (a: Attachment) => (a.id === id
    ? { ...a, path: path ?? undefined, uploading: false, failed: !path, ...(!path && note ? { note } : {}) }
    : a);
  // A picture cut mid-upload waits in `recent` for a paste back: it settles there too.
  if (cur.attachments.some((a) => a.id === id)) commit(convId, { ...cur, attachments: cur.attachments.map(settle) });
  else if (cur.recent?.some((a) => a.id === id)) commit(convId, { ...cur, recent: cur.recent.map(settle) });
}

/** The chip is still staged (in the box, or cut and waiting in `recent` for a paste back). */
export function attachmentStaged(convId: string, id: string): boolean {
  const cur = readScratch(convId);
  return cur.attachments.some((a) => a.id === id) || !!cur.recent?.some((a) => a.id === id);
}

/** An uploading chip waits for the Mac (`note` says so) or tries again (`note` null): it stays
 *  `uploading` either way, so a send waits for it instead of going without it. */
export function setUploadWaiting(convId: string, id: string, note: string | null): void {
  const cur = readScratch(convId);
  const set = (a: Attachment) => {
    if (a.id !== id) return a;
    const { note: _old, ...rest } = a;
    return note ? { ...rest, note } : rest;
  };
  if (cur.attachments.some((a) => a.id === id)) commit(convId, { ...cur, attachments: cur.attachments.map(set) });
  else if (cur.recent?.some((a) => a.id === id)) commit(convId, { ...cur, recent: cur.recent.map(set) });
}

/**
 * Give an image chip its preview once there is one worth showing (the hands-free phone shows
 * the small re-encoded JPEG, never the 24 MP original — decoding six of those for 44 px chips is
 * what gets a phone tab evicted). Revokes the URL it replaces. A no-op for a chip that has gone,
 * and the URL is revoked then, since nothing will.
 */
export function setAttachmentPreview(convId: string, id: string, url: string): void {
  const cur = readScratch(convId);
  const found = cur.attachments.find((a) => a.id === id);
  const away = found ? undefined : cur.recent?.find((a) => a.id === id);
  if (!found && !away) { try { URL.revokeObjectURL(url); } catch { /* no DOM */ } return; }
  revoke((found ?? away) as Attachment);
  const set = (a: Attachment) => (a.id === id ? { ...a, url } : a);
  if (found) commit(convId, { ...cur, attachments: cur.attachments.map(set) });
  else commit(convId, { ...cur, recent: (cur.recent ?? []).map(set) });
}

const IMAGE_NAME_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/**
 * Stage a `File` whose bytes still have to reach disk: an `uploading` chip now (a thumbnail
 * for an image), settled with the path `upload` resolves. One door for a pasted screenshot
 * AND a dropped file, so a drop on a chat pane becomes a chip like a paste does instead of
 * raw path text in the draft (owner report 10-16, Windows). The job is registered with
 * {@link trackUpload}, so a send waits for it through {@link pendingUploads}.
 */
export function stageUpload(convId: string, file: File, upload: (f: File) => Promise<string | null>): void {
  const id = nextAttachmentId();
  const kind = attachedKindOf(file.name, file.type);
  const isImage = kind === 'image' || IMAGE_NAME_RE.test(file.name);
  const name = file.name || (isImage ? 'Pasted image' : kind === 'video' ? 'Video' : 'Pasted file');
  let url: string | undefined;
  if (isImage) { try { url = URL.createObjectURL(file); } catch { /* no DOM */ } }
  // A chip in the text, where the caret is (the composer puts its token in): a picture with its
  // thumbnail, a video with its first frame and length (drawn from these very bytes,
  // `videoFrameHook`), any other file with its icon.
  addAttachments(convId, [{ id, kind: isImage ? 'image' : kind, name, url, uploading: true, inline: true, pending: true }]);
  if (kind === 'video') videoFrameHook?.(convId, id, file);
  // Never an upload that holds the chip (and a send waiting on it) forever: bytes the page could
  // not read (a dragged screenshot thumbnail) settle as not attached at STAGE_UPLOAD_TIMEOUT_MS,
  // and a path that still arrives later attaches the chip after all.
  const job = upload(file).catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), STAGE_UPLOAD_TIMEOUT_MS); });
  void job.then((path) => { if (timer !== undefined) clearTimeout(timer); if (path) settleAttachment(convId, id, path); });
  trackUpload(convId, Promise.race([job, late]).then((path) => { settleAttachment(convId, id, path); }));
}

/**
 * Draws a staged video's first frame and reads its length (the composer sets it: it needs a DOM).
 * Out of this module so root vitest loads it with no `<video>`.
 */
let videoFrameHook: ((convId: string, id: string, src: Blob | string) => void) | null = null;
export function setVideoFrameHook(fn: ((convId: string, id: string, src: Blob | string) => void) | null): void {
  videoFrameHook = fn;
}

/** A tab as a file drop sees it: its live session (none while parked) and its roster entry. */
export interface DropTab {
  live?: { kind: string; scratchId?: string; claudeId?: string } | null;
  meta?: { dormant?: boolean; parked?: { transport: 'chat' | 'agent' }; claudeId?: string } | null;
}

/**
 * The composer a file dropped on this tab goes into, by its conversation key, or null when the tab
 * has no chat composer (a terminal: the path is typed into it). ONE answer for every chat a drop
 * can land on: a live chat, the Super's, and a chat PARKED under machine load, which has no live
 * session but draws the same composer over its transcript, keyed by its conversation (ParkedChat).
 * Before this a parked chat's drop looked for a live session, found none, and the files were
 * lost while the Super, never parked, took them (owner 2026-12-09).
 */
export function dropComposerKey(tab: DropTab): string | null {
  const { live, meta } = tab;
  if (live) return live.kind === 'chat' ? (live.scratchId || live.claudeId || null) : null;
  if (meta?.dormant && meta.parked?.transport === 'chat' && meta.claudeId) return meta.claudeId;
  return null;
}

/**
 * Dropped files into one composer: every chip at once, the bytes one file at a time (a drop of
 * forty files must not open forty uploads together). One file whose bytes never come (a
 * screenshot thumbnail the page cannot read) does not hold the files after it: the next starts
 * once it is answered or has timed out.
 */
export function stageDroppedFiles(convId: string, files: readonly File[], upload: (f: File) => Promise<string | null>): void {
  let chain: Promise<unknown> = Promise.resolve();
  for (const file of files) {
    stageUpload(convId, file, (f) => {
      const job = chain.then(() => upload(f));
      chain = Promise.race([job.catch(() => null), new Promise((r) => { setTimeout(r, STAGE_UPLOAD_TIMEOUT_MS); })]);
      return job;
    });
  }
}

/**
 * What a send must know about the pictures and files in his text (owner report 2026-11-24): how
 * many are NOT attached (a token whose chip is gone, or a picture or file chip whose bytes were
 * refused) and whether one is still on its way. A send with a lost one is refused and says so;
 * one still uploading waits. Never silently sent without them.
 */
export function unattachedInText(draft: string, staged: readonly Attachment[]): { lost: number; waiting: boolean } {
  const byId = new Map(staged.filter(isMediaRef).map((a) => [refTokenId(a), a] as const));
  let lost = 0;
  let waiting = false;
  for (const t of parseRefTokens(draft)) {
    if (t.glyph !== GLYPH_IMAGE) continue;
    const a = byId.get(t.id);
    if (!a) { lost += 1; continue; }
    if ((a.kind !== 'image' && a.kind !== 'video' && a.kind !== 'file') || a.path) continue;
    if (a.uploading) waiting = true;
    else lost += 1;
  }
  return { lost, waiting };
}

/** How long a staged upload may take before its chip says it is not attached. */
export const STAGE_UPLOAD_TIMEOUT_MS = 60_000;

/** A picked path that is a picture: the kinds the drop route recognises by their bytes. */
const PICKED_PICTURE_RE = /\.(png|jpe?g|gif|webp)$/i;

/**
 * Stage what the composer's "Attach files…" / "Attach folders…" picked (owner 2026-10-28). A
 * picture becomes a chip IN the text at the caret, exactly as a pasted one: `copy` puts a picture
 * from outside the project into its drop folder (where the chip and the sent bubble can show it;
 * one inside the project comes back as its own path, the file the agent must work on) and
 * `preview` names its thumbnail. A copy that is refused keeps the ORIGINAL path, so the agent still
 * gets the picture it was given and only the thumbnail is missing. Anything else (a PDF, a zip, a
 * folder) is a path chip in the text too (owner 2026-10-30), its icon in the picture's room. A
 * send waits for the copies
 * through {@link pendingUploads}.
 */
export function stagePicked(
  convId: string, paths: readonly string[], kind: 'file' | 'folder',
  copy: (path: string) => Promise<string | null>, preview: (path: string) => string,
): void {
  const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
  for (const p of paths) {
    const id = nextAttachmentId();
    // A video is its own path (the agent opens the file he picked): its first frame is drawn from
    // the same-origin route the picture chips load (`preview`), so the canvas is never tainted.
    if (kind === 'file' && attachedKindOf(p) === 'video') {
      addAttachments(convId, [{ id, kind: 'video', path: p, name: baseName(p), inline: true, pending: true }]);
      videoFrameHook?.(convId, id, preview(p));
      continue;
    }
    if (kind !== 'file' || !PICKED_PICTURE_RE.test(p)) {
      addAttachments(convId, [{ id, kind, path: p, name: baseName(p), inline: true, pending: true }]);
      continue;
    }
    addAttachments(convId, [{ id, kind: 'image', name: baseName(p), uploading: true, inline: true, pending: true }]);
    trackUpload(convId, copy(p).catch(() => null).then((copied) => {
      if (copied) setAttachmentPreview(convId, id, preview(copied));
      settleAttachment(convId, id, copied ?? p);
    }));
  }
}

/** Drop one chip (its ✕), revoking its preview. */
export function removeAttachment(convId: string, id: string): void {
  const cur = readScratch(convId);
  const found = cur.attachments.find((a) => a.id === id);
  if (!found) return;
  revoke(found);
  commit(convId, { ...cur, attachments: cur.attachments.filter((a) => a.id !== id) });
}

/**
 * A message just went out. Every chip that HAD a path went with it, so those leave (previews
 * revoked); everything else stays.
 *
 * "Has a path" is the honest test rather than "is not failed", which is what the composer used
 * to apply. They agree for a chip whose upload has settled, and they disagree in exactly the
 * case this module exists for: a chip pasted just before a respawn is `uploading` with no path
 * and no `failed` flag, and the old rule would have dropped it as though it had been sent.
 */
export function dropSentAttachments(convId: string, opts: { keepAbout?: boolean; keepInline?: boolean } = {}): void {
  const cur = readScratch(convId);
  if (!cur.attachments.length && cur.quote === null && !cur.recent) return;
  // A slash command never carries the About block, so its chip stays for the next message; nor
  // its inline chips (`keepInline`). The page chip stays always: the next message is still
  // written from that page.
  const gone = (a: Attachment) => a.kind !== 'page' && wasSent(a) && !(opts.keepAbout && a.kind === 'about')
    // A card chip's words went out in the text either way: it never stays behind.
    && !(opts.keepInline && isMediaRef(a) && a.kind !== 'card');
  cur.attachments.forEach((a) => { if (gone(a)) revoke(a); });
  (cur.recent ?? []).forEach((a) => { if (!cur.attachments.some((x) => x.id === a.id)) revoke(a); });
  // A send ends what `recent` remembers: a chip cut before it is not pasted back after it.
  commit(convId, { attachments: cur.attachments.filter((a) => !gone(a)), quote: null });
}

/** A chip a send carries: one with a path, a picked element, an About line or a stage card (its
 *  block or its words are the content). */
export function wasSent(a: Pick<Attachment, 'path' | 'kind' | 'text'> & { voice?: VoiceChip }): boolean {
  // A voice chip goes with its words, or holds the message until they come (`voicePending`); one
  // with no audio left (`lost`) carries nothing.
  if (a.kind === 'voice') return !!a.voice && a.voice.state !== 'lost';
  return !!a.path || ((a.kind === 'element' || a.kind === 'about' || a.kind === 'card') && !!a.text);
}

/** A voice chip whose words are not there (still coming, or not understood): a send holds the
 *  message until they are (`Composer` → `pendingVoice.ts`), never sends it half. */
export function voicePending(a: Pick<Attachment, 'kind'> & { voice?: VoiceChip }): boolean {
  return a.kind === 'voice' && !!a.voice && a.voice.state !== 'done' && a.voice.state !== 'lost';
}

/**
 * Whether the box holds anything he put in it: words, a chip of any kind (a reply, an About line,
 * a photo, a video, a file, a card, one still uploading or not yet placed) or a quote. The page
 * the Super dock is open on is context the dock adds, never something he put there.
 *
 * A finished take spoken into such a box is DICTATION (owner 2026-12-08: "eğer kompozörün içinde
 * bir referans varsa benim attığım ses kaydı tekste çevrilir ve kompozörün içerisine
 * yapıştırılır"): its words go in at the caret and nothing is sent; he adds more chips, more voice,
 * more words and sends. Only a take spoken into an empty box is a voice message of its own.
 */
export function boxHoldsSomething(draft: string, attachments: readonly Pick<Attachment, 'kind'>[], quote: string | null): boolean {
  return !!draft.trim() || !!quote || attachments.some((a) => a.kind !== 'page');
}

/** A chip that is something to send by itself. An About line is not: it says what the message
 *  is about, and the message is still his to write. */
export function countsAsContent(a: Attachment): boolean {
  return a.kind !== 'about' && a.kind !== 'page' && wasSent(a);
}

/** Stage (or clear, with null) the agenda line the next message is written about. One per
 *  conversation: a second press on another line replaces it. */
export function setAbout(convId: string, about: Attachment | null): void {
  const cur = readScratch(convId);
  const rest = cur.attachments.filter((a) => a.kind !== 'about');
  if (!about && rest.length === cur.attachments.length) return;
  commit(convId, { ...cur, attachments: about ? [{ ...about, kind: 'about' }, ...rest] : rest });
}

let flashSeq = 0;

/**
 * An agenda ↩ or a message ↩ in the Super view (owner 2026-10-24): ADD a reference; never
 * replace one. The ref is staged `pending` and the composer puts its token at the caret.
 * - the same target (kind + id: note, item, reply ref) already staged: nothing is added, that
 *   chip flashes and the caret goes after it (`flash`);
 * - the same target in `recent` (cut, deleted): that ref comes back with its own id, so a paste
 *   of its old token afterwards is text, never a second chip;
 * - the hidden MAX_MESSAGE_REFS ceiling already staged: nothing is added, silently (no notice:
 *   owner 2026-11-04, he never sees a limit).
 */
export function insertRef(convId: string, att: Attachment): 'added' | 'flash' | 'max' {
  const cur = readScratch(convId);
  const key = refKey(att);
  const abouts = cur.attachments.filter((a) => a.kind === 'about');
  const same = key ? abouts.find((a) => refKey(a) === key) : undefined;
  if (same) {
    commit(convId, { ...cur, attachments: cur.attachments.map((a) => (a === same ? { ...a, flash: ++flashSeq } : a)) });
    return 'flash';
  }
  if (abouts.length >= MAX_MESSAGE_REFS) return 'max';
  const back = key ? (cur.recent ?? []).find((a) => refKey(a) === key) : undefined;
  const recent = (cur.recent ?? []).filter((a) => a !== back);
  const staged: Attachment = { ...(back ?? att), kind: 'about', pending: true };
  commit(convId, { ...withRecent(cur, recent), attachments: [...cur.attachments, staged] });
  return 'added';
}

/** The composer has put these pending refs' tokens in the draft, each drawn with `chips[id]`. */
export function markInserted(convId: string, ids: readonly string[], chips: Readonly<Record<string, string>> = {}): void {
  const cur = readScratch(convId);
  if (!cur.attachments.some((a) => a.pending && ids.includes(a.id))) return;
  commit(convId, {
    ...cur,
    attachments: cur.attachments.map((a) => (a.pending && ids.includes(a.id) ? { ...a, pending: false, ...(chips[a.id] ? { chip: chips[a.id] } : {}) } : a)),
  });
}

/** These pictures' chips left the box without him (the draft was replaced wholesale: a rewind, an
 *  adopted draft): staged pending again, so the composer puts their chips back. */
export function repend(convId: string, ids: readonly string[]): void {
  const cur = readScratch(convId);
  if (!cur.attachments.some((a) => ids.includes(a.id))) return;
  commit(convId, { ...cur, attachments: cur.attachments.map((a) => (ids.includes(a.id) ? { ...a, pending: true } : a)) });
}

/** These refs left the box (deleted, cut, a damaged token): unstaged, and kept in `recent`
 *  until the next send, so a paste can bring one back. */
export function dropRefs(convId: string, ids: readonly string[]): void {
  const cur = readScratch(convId);
  const gone = cur.attachments.filter((a) => isTokenRef(a) && ids.includes(a.id));
  if (!gone.length) return;
  const all = [...(cur.recent ?? []).filter((a) => !ids.includes(a.id)), ...gone.map((a) => ({ ...a, pending: false }))];
  // The cap is for About chips; pictures stay until the send (a cut of a whole 40-file drop must
  // paste back whole), which revokes their previews (`dropSentAttachments`).
  const abouts = all.filter((a) => a.kind === 'about');
  const over = new Set(abouts.slice(0, Math.max(0, abouts.length - MAX_RECENT)));
  const recent = all.filter((a) => !over.has(a));
  commit(convId, { ...withRecent(cur, recent), attachments: cur.attachments.filter((a) => !gone.includes(a)) });
}

/** A paste brought these refs' tokens back (`sanitizePaste`): staged again, out of `recent`. */
export function restoreRefs(convId: string, refs: readonly Attachment[]): void {
  if (!refs.length) return;
  const cur = readScratch(convId);
  const ids = refs.map((a) => a.id);
  const add = refs.filter((r) => !cur.attachments.some((a) => a.id === r.id)).map((a) => ({ ...a, kind: isMediaRef(a) ? a.kind : 'about' as const, pending: false }));
  commit(convId, { ...withRecent(cur, (cur.recent ?? []).filter((a) => !ids.includes(a.id))), attachments: [...cur.attachments, ...add] });
}

/**
 * The draft was REPLACED with one whose tokens are these refs (↑ recall, ↓ back to the stash, a
 * rewind's prefill read back by `draftFromMessage`): the staged About refs no token of `draft`
 * names leave, the given ones are staged (their tokens are already in the draft, so never
 * pending). Other chips (files, images) stay.
 */
export function stageRefs(convId: string, refs: readonly Attachment[], draft = ''): void {
  const cur = readScratch(convId);
  const named = new Set(parseRefTokens(draft).map((t) => t.id));
  // An inline attachment the new draft does not hold is not dropped: its chip is put back (pending).
  // A card chip, like an About one, is the draft's own: one the new draft does not hold leaves
  // (unless it is still waiting for the caret).
  const kept = cur.attachments
    .filter((a) => (a.kind === 'card' ? a.pending || named.has(refTokenId(a)) : a.kind !== 'about' || (!a.pending && named.has(refTokenId(a)))))
    .map((a) => (isMediaRef(a) && !named.has(refTokenId(a)) ? { ...a, pending: true } : a));
  const add = refs.filter((r) => !kept.some((a) => a.id === r.id))
    .map((a): Attachment => (a.kind === 'card' ? { ...a, inline: true, pending: false } : { ...a, kind: 'about', pending: false }));
  commit(convId, { ...cur, attachments: [...kept, ...add] });
}

function withRecent(cur: ComposerScratch, recent: Attachment[]): ComposerScratch {
  const { recent: _old, ...rest } = cur;
  return recent.length ? { ...rest, recent } : rest;
}

/** Stage (or clear, with null) the page the next message is written from (the Super dock's page
 *  chip). One per conversation, placed last when staged. Only the dock's one effect calls it. */
export function setPageContext(convId: string, page: Attachment | null): void {
  const cur = readScratch(convId);
  const rest = cur.attachments.filter((a) => a.kind !== 'page');
  const was = cur.attachments.find((a) => a.kind === 'page');
  if (!page && !was) return;
  if (page && was && was.text === page.text && was.name === page.name) return;
  commit(convId, { ...cur, attachments: page ? [...rest, { ...page, kind: 'page' }] : rest });
}

/**
 * A normal chat's ↩ on a message (owner 2026-10-30: a chip at the caret, never a quote strip
 * above the box): an About ref whose block is the quote exactly as the strip used to send it, so a
 * reply with his words after the chip goes out with today's bytes (`> quote`, a blank line, his
 * words). `label` opens its chip's name ("Claude:").
 */
export function chatReplyRef(quote: string, label: string): Attachment {
  const first = quote.replace(/\s+/g, ' ').trim();
  return { id: nextAttachmentId(), kind: 'about', name: `${label} ${first}`, text: blockquote(quote) };
}

/** A quoted message as it always went (`> ` before its first line), and each picture line inside
 *  it marked too: quoted text, never a picture of THIS message (the bubble and the agent would
 *  both read a bare `[Picture N: …]` line as one). */
function blockquote(quote: string): string {
  return `> ${quote.replace(/^(?=\[Picture \d+: )/gm, '> ')}`;
}

/**
 * The message a send writes, from what is in the box. The About block opens it, then the reply
 * quote, then the typed text with its chips (`foldAttachments`). A slash command is sent as
 * typed: no block (`slash`, and the chip stays staged). `quoted` is the message without the
 * block: what must have something in it for a send to happen at all.
 *
 * With chips IN the draft (owner 2026-10-24, the Super view) the draft is read left to right
 * (plan D3, R2-6, R3-5): each token becomes its block, his words stay where he wrote them, parts
 * set off by blank lines; chips at the very end with no words after them stack before his last
 * words; one chip is today's exact bytes (block, blank line, all his words); with two or more,
 * file paths and picked elements open the message, for all of it. In the Super view a line he
 * TYPED that would read as a header gets a leading U+200B: only chips make headers.
 * The Super dock's page block, when a `page` chip is staged, is the whole last paragraph.
 */
export function composeOutgoing(
  text: string, attachments: readonly Attachment[], quote: string | null, quotePath: (p: string) => string,
  opts: { superView?: boolean } = {},
): { message: string; quoted: string; slash: boolean } {
  // Every attached thing is a chip in his words (owner 2026-12-12 z6ksi9) and goes where it
  // stands, his words after it its note (`composeInline`).
  const out = composeBody(text, attachments, quote, quotePath, opts);
  const page = out.slash ? undefined : attachments.find((a) => a.kind === 'page' && !!a.text);
  const sent = page?.text && out.quoted.trim() ? { ...out, message: `${out.message.trimEnd()}\n\n${page.text}` } : out;
  // Owner-typed text never carries the Telegram sentinel: stripped here, at the composer step,
  // never in `writeUser` (the shared path a resubmitted Telegram turn takes, plan F3).
  return { ...sent, message: stripSentinelChars(sent.message), quoted: stripSentinelChars(sent.quoted) };
}

/**
 * ONLY what he typed (learning loop C3, the `own` beside the Composer's mark): the draft with
 * every chip token gone, so none of the reply ↩ quote, an About or agenda block, the page block,
 * a picked element, a card chip's words and a file's path is in it (each is a chip, or staged
 * apart from the text). The reply quote strip (`quote`) and the staged chips are never read. A
 * slash command is no message of his: ''.
 */
export function ownWords(draft: string): string {
  const own = stripSentinelChars(stripTokens(draft ?? '')).trim();
  return own.startsWith('/') ? '' : own;
}

/**
 * The Composer's mark for the delivery it is about to make (C3, contract D). The Composer's own
 * submit arms it with the exact message and his `own` words, makes its delivery (send, steer or
 * enqueue, all synchronous), and disarms it. `chatSession` reads it by that exact text, so a
 * delivery of any other text (a queue drain, `window send`, an app's prefill, a resubmit) never
 * carries the mark: the shared write path sets nothing by default.
 */
let typedSend: { message: string; own: string } | null = null;

export function armTypedSend(message: string, own: string): void {
  typedSend = own.trim() && message.trim() ? { message: message.trim(), own: own.trim() } : null;
}

export function disarmTypedSend(): void {
  typedSend = null;
}

/** His own words when `text` is the message the Composer armed, else null. */
export function typedOwnFor(text: string): string | null {
  return typedSend && typedSend.message === text.trim() ? typedSend.own : null;
}

/** Per-kind marker numbers of one message (each kind counts from 1). */
type MarkerCount = { image: number; video: number; voice: number };

/**
 * A picture's, video's or voice note's marker line and the words that go under it before his own
 * (a voice note: what he said; a kept note from the 12 Dec row). Only a chip that carries something
 * gets a number: a picture or a video with a path, a voice note with its words. Null otherwise.
 */
function markerOf(a: Attachment, n: MarkerCount, quotePath: (p: string) => string): { marker: string; said: string } | null {
  const kept = (a.comment ?? '').trim();
  if (a.kind === 'image' && a.path) return { marker: `[Picture ${++n.image}: ${quotePath(a.path)}]`, said: kept };
  if (a.kind === 'video' && a.path) return { marker: `[Video ${++n.video}: ${quotePath(a.path)}]`, said: kept };
  if (a.kind === 'voice' && a.voice?.state === 'done' && a.voice.words?.trim()) {
    // Its recording kept on the Mac from its first second (`saved`) is what the agent replays;
    // else the take its words came from; an old Mac with neither still sends its words.
    const tref = [a.voice.saved, a.voice.ref].find((r) => !!r && VOICE_REF_RE.test(r));
    return { marker: `[Voice ${++n.voice}: ${tref ?? 'words'}]`, said: [a.voice.words.trim(), kept].filter(Boolean).join('\n\n') };
  }
  return null;
}

/** A take's ref as the Mac writes it (`src/lib/voice/voiceLog.ts` TAKE_REF_RE). */
export const VOICE_REF_RE = /^vt_[0-9a-f]{32}$/;

function composeBody(
  draft: string, staged: readonly Attachment[], quote: string | null, quotePath: (p: string) => string,
  opts: { superView?: boolean } = {},
): { message: string; quoted: string; slash: boolean } {
  // A stage card's chip is words he could have typed: it goes out as them, where it stands, and
  // everything after reads the draft as if he had (the wire is today's, owner 2026-10-31).
  const { text, attachments } = expandCardChips(draft, staged);
  const abouts = attachments.filter((a) => a.kind === 'about' && !!a.text);
  const media = attachments.filter(isMediaRef);
  const byId = new Map([...abouts, ...media].map((a) => [refTokenId(a), a] as const));
  const all = parseRefTokens(text).filter((t) => byId.has(t.id));
  // An inline chip (a picture, a file, a picked element…) whose token stands in the text goes
  // where it stands, never folded at the end (and a slash command, which carries no chip, leaves
  // it staged for the next message).
  const placed = new Set(all.map((t) => byId.get(t.id) as Attachment).filter((a) => a.kind !== 'about'));
  const rest = placed.size ? attachments.filter((a) => !placed.has(a)) : attachments;
  const spans = all.filter((t) => (byId.get(t.id) as Attachment).kind === 'about');
  // Tokens: About chips (the Super view, a chat's reply) and inline chips (every view), read
  // without them. A normal chat with no chip is read exactly as typed (isolates he pasted stay).
  const plain = opts.superView || all.length ? stripTokens(text) : text;
  const slash = plain.trimStart().startsWith('/');
  const guard = (w: string) => (opts.superView ? neutraliseHeaders(w) : w);
  if (!slash && placed.size) return composeInline(text, all, byId, rest, quote, quotePath, guard);
  if (slash || !spans.length) {
    const bodyText = foldAttachments(guard(plain), rest, quotePath);
    const quoted = quote ? `${blockquote(quote)}\n\n${bodyText}` : bodyText;
    // A draft with no tokens keeps today's single staged About (a caller still on `setAbout`).
    const about = slash || parseRefTokens(text).length ? undefined : abouts[0];
    return { message: about?.text ? `${about.text}\n\n${quoted}` : quoted, quoted, slash };
  }
  // Segments, in order: words, then each chip followed by the words after it. Only a segment's
  // edges (the padding beside a chip) are trimmed; spacing inside his words (indented code, an
  // aligned table) goes out as he typed it.
  const tidy = (w: string) => stripTokens(w).trim();
  const preamble = guard(tidy(text.slice(0, spans[0].start)));
  // A chat's ↩ quote is part of what he wrote (the strip it replaced sent it inside `quoted`), so
  // a message to a peer still carries it.
  const parts = spans.map((t, i) => ({
    reply: isChatReply(byId.get(t.id) as Attachment),
    block: (byId.get(t.id) as Attachment).text as string,
    words: guard(tidy(text.slice(t.end, i + 1 < spans.length ? spans[i + 1].start : text.length))),
  }));
  // (b) Chips at the end with no words after them stack before the last words.
  let last = parts.length - 1;
  while (last >= 0 && !parts[last].words) last -= 1;
  if (last >= 0 && last < parts.length - 1) {
    const words = parts[last].words;
    parts[last].words = '';
    parts[parts.length - 1].words = words;
  } else if (last < 0 && preamble && parts.length) {
    // Only words before the chips: they are the chips' words.
    parts[parts.length - 1].words = preamble;
  }
  const pre = last < 0 && parts.length ? '' : preamble;
  if (parts.length === 1) {
    // (c) One chip: today's bytes, his words joined at the chip's former place.
    const joined = [pre, parts[0].words].filter(Boolean).join(' ');
    const bodyText = foldAttachments(joined, attachments, quotePath);
    const quoted = quote ? `${blockquote(quote)}\n\n${bodyText}` : bodyText;
    const message = `${parts[0].block}\n\n${quoted}`;
    return { message, quoted: parts[0].reply ? message : quoted, slash: false };
  }
  // Two or more: the files and picked elements are for the whole message, so they open it.
  const head = foldAttachments(pre, attachments, quotePath);
  const opening = quote ? `${blockquote(quote)}${head ? `\n\n${head}` : ''}` : head;
  const message = [opening, ...parts.flatMap((p) => [p.block, p.words])].filter(Boolean).join('\n\n');
  const quoted = [opening, ...parts.flatMap((p) => (p.reply ? [p.block, p.words] : [p.words]))].filter(Boolean).join('\n\n');
  return { message, quoted, slash: false };
}

/** The draft with each card chip's token replaced by its words, and the card chips unstaged. A
 *  card chip whose token is not in the draft carries nothing. */
export function expandCardChips(draft: string, staged: readonly Attachment[]): { text: string; attachments: readonly Attachment[] } {
  if (!staged.some((a) => a.kind === 'card')) return { text: draft, attachments: staged };
  const cards = new Map(staged.filter((a) => a.kind === 'card' && !!a.text).map((a) => [refTokenId(a), a] as const));
  let text = '';
  let pos = 0;
  for (const t of parseRefTokens(draft)) {
    const card = cards.get(t.id);
    if (!card) continue;
    text += draft.slice(pos, t.start);
    // Its words stand apart from his, as a drop always put them (`cardReference`).
    const after = draft.slice(t.end, t.end + 1);
    text += `${text && !/\s$/.test(text) ? ' ' : ''}${card.text as string}${after && !/\s/.test(after) ? ' ' : ''}`;
    pos = t.end;
  }
  return { text: text + draft.slice(pos), attachments: staged.filter((a) => a.kind !== 'card') };
}

/**
 * A draft whose chips include pictures or other inline attachments (owner 2026-10-27, 10-30):
 * read strictly left to right, so each chip is followed by exactly the words he wrote after it. A
 * picture is `[Picture N: <path>]` on its own line with those words on the next (N counts the
 * pictures that have a path); a file or folder its quoted path, a board item its token, each on
 * its own line with his words on the next; a picked element its block (and its picture's path),
 * then a blank line and his words; an About chip is its block and its words, as always. Words
 * before the first chip open the message with anything still staged outside the text; parts are
 * set off by blank lines. A chip with nothing to send (an upload that failed) leaves only his
 * words.
 */
function composeInline(
  text: string, spans: readonly RefTokenSpan[], byId: ReadonlyMap<string, Attachment>, rest: readonly Attachment[],
  quote: string | null, quotePath: (p: string) => string, guard: (w: string) => string,
): { message: string; quoted: string; slash: boolean } {
  const tidy = (w: string) => stripTokens(w).trim();
  const head = foldAttachments(guard(tidy(text.slice(0, spans[0].start))), rest, quotePath);
  const opening = quote ? `${blockquote(quote)}${head ? `\n\n${head}` : ''}` : head;
  const n: MarkerCount = { image: 0, video: 0, voice: 0 };
  const parts = spans.map((t, i) => {
    const att = byId.get(t.id) as Attachment;
    const words = guard(tidy(text.slice(t.end, i + 1 < spans.length ? spans[i + 1].start : text.length)));
    if (att.kind === 'about') {
      const both = [att.text ?? '', words].filter(Boolean).join('\n\n');
      return { message: both, quoted: isChatReply(att) ? both : words };
    }
    if (att.kind === 'element') {
      const block = att.text ? (att.path ? `${att.text}\npicture: ${quotePath(att.path)}` : att.text) : '';
      const both = [block, words].filter(Boolean).join('\n\n');
      return { message: both, quoted: both };
    }
    // A picture, a video, a voice note (owner 2026-12-12 z6ksi9): its marker line, then what he
    // said in it (a voice note), then the words he wrote after it, so the agent knows which
    // words are about which one.
    const mark = markerOf(att, n, quotePath);
    if (mark) {
      const note = [mark.said, words].filter(Boolean).join('\n\n');
      const both = note ? `${mark.marker}\n${note}` : mark.marker;
      return { message: both, quoted: both };
    }
    const line = !att.path || att.kind === 'image' || att.kind === 'video' || att.kind === 'voice' ? ''
      : att.kind === 'ref' ? att.path : quotePath(att.path);
    const both = [line, words].filter(Boolean).join('\n');
    return { message: both, quoted: both };
  });
  const message = [opening, ...parts.map((p) => p.message)].filter(Boolean).join('\n\n');
  const quoted = [opening, ...parts.map((p) => p.quoted)].filter(Boolean).join('\n\n');
  return { message, quoted, slash: false };
}

/** A typed line that would read as a reference header gets a leading U+200B (Super view). */
export function neutraliseHeaders(words: string): string {
  return words.split('\n').map((l) => (ABOUT_AGENDA_RE.test(l) || ABOUT_CARD_RE.test(l) || REPLY_TO_RE.test(l) ? `\u200B${l}` : l)).join('\n');
}

/**
 * The message a send builds: the typed text, then the chips. A file is its quoted path on the
 * same line; a `ref` its token as written; a picked element its block on lines of its own, the
 * picture's path last. `quote` quotes a path the way the composer always has (agentComposer).
 */
export function foldAttachments(text: string, attachments: readonly Attachment[], quote: (p: string) => string): string {
  const paths = attachments.filter((a) => a.kind !== 'element' && a.kind !== 'about' && a.kind !== 'page' && !!a.path)
    .map((a) => (a.kind === 'ref' ? a.path ?? '' : quote(a.path ?? ''))).join(' ');
  const body = paths ? (text.trim() ? `${text.trim()} ${paths}` : paths) : text.trim();
  const blocks = attachments.filter((a) => a.kind === 'element' && !!a.text)
    .map((a) => (a.path ? `${a.text}\npicture: ${quote(a.path)}` : a.text ?? ''));
  return [body, ...blocks].filter(Boolean).join('\n\n');
}

const uploads = new Map<string, Set<Promise<unknown>>>();

/** An upload staged from OUTSIDE the composer (a picked element's picture, AgentSurface): a send
 *  waits for it like it waits for a pasted image, so the message carries the picture's path. */
export function trackUpload(convId: string, job: Promise<unknown>): void {
  let set = uploads.get(convId);
  if (!set) { set = new Set(); uploads.set(convId, set); }
  set.add(job);
  const done = () => {
    const live = uploads.get(convId);
    if (!live) return;
    live.delete(job);
    if (!live.size) uploads.delete(convId);
  };
  job.then(done, done);
}

/** The uploads a send to this conversation must wait for. */
export function pendingUploads(convId: string): Promise<unknown>[] {
  return [...(uploads.get(convId) ?? [])];
}

/** Set (or clear, with null) the message the next send quotes. */
export function setQuote(convId: string, quote: string | null): void {
  const cur = readScratch(convId);
  if (cur.quote === quote) return;
  commit(convId, { ...cur, quote });
}

/**
 * The conversation is over — release everything staged against it.
 *
 * Called ONLY from the one path that ends a conversation for good (`closeSessionById`). A
 * respawn must never come through here: it keeps the conversation id, which is precisely how
 * the chips and the quote survive it.
 */
export function dropScratch(convId: string): void {
  const cur = store.get(convId);
  if (!cur) return;
  cur.attachments.forEach(revoke);
  (cur.recent ?? []).forEach(revoke);
  store.delete(convId);
  listeners.get(convId)?.forEach((fn) => fn(EMPTY));
}

function revoke(a: Attachment): void {
  // A picture's preview, a video's first frame, a voice chip's audio: each an object URL of this run.
  if (!a.url || !a.url.startsWith('blob:')) return;
  try { URL.revokeObjectURL(a.url); } catch { /* already gone / no DOM */ }
}

/** Free a preview made for a chip that has gone meanwhile (a video's first frame drawn late). */
export function freePreview(url: string): void {
  if (!url.startsWith('blob:')) return;
  try { URL.revokeObjectURL(url); } catch { /* already gone / no DOM */ }
}

/** Release a held message's chips (it was sent, or he removed it): their object URLs go. */
export function releaseChips(chips: readonly Attachment[]): void {
  chips.forEach(revoke);
}

/**
 * The box goes into a message held for its voice chips' words (owner 2026-12-12: send never
 * waits): every chip it carries leaves the box WITHOUT its object URL revoked (the held bubble
 * draws and plays them; `releaseChips` frees them once it is sent), and the quote clears. What a
 * send would leave (the page chip, a chip that could not be attached) stays. Returns the chips taken.
 */
export function takeForHold(convId: string): Attachment[] {
  const cur = readScratch(convId);
  const taken = cur.attachments.filter((a) => a.kind !== 'page' && wasSent(a));
  (cur.recent ?? []).forEach((a) => { if (!cur.attachments.some((x) => x.id === a.id)) revoke(a); });
  commit(convId, { attachments: cur.attachments.filter((a) => !taken.includes(a)), quote: null });
  // The page he wrote it from goes with it, as a send of the box would carry it; its chip stays
  // in the box for the next message (it is never his to remove by sending).
  const page = cur.attachments.filter((a) => a.kind === 'page' && !!a.text).map((a) => ({ ...a }));
  return [...taken, ...page];
}

/** Test seam: forget everything without revoking (jsdom-free unit tests own their own URLs). */
export function __resetScratchForTests(): void {
  store.clear();
  listeners.clear();
  uploads.clear();
  typedSend = null;
  seq = 0;
  flashSeq = 0;
}
