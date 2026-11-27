/**
 * Asks keep their full richness on Telegram (plan M3, P3, P4, N3, T5).
 *
 * One ask = up to 4 questions in ONE message (telegram-sade, Doc C3: one card was one bubble per
 * question), each " (1/2)" when there are several, answered together:
 *  - option buttons, labelled "1· Mor" when there are several questions; a multiSelect toggles (✓)
 *    and the message's whole keyboard is re-drawn by the hub (the record is re-issued per tap,
 *    same binding); a single-select marks its pick the same way;
 *  - **Not ekle** per question: the owner's next text is that question's note;
 *  - last **Gönder** (single use), **Belirsiz, tekrar sor** and **Zaten cevapladım**;
 *  - the `--show` / plan-approval cards first, as their own group, when pictures are allowed
 *    (a live Telegram turn or streaming, no secret pending; N3); then the ask's option previews
 *    (markup), drawn by the server, as ONE album right above its message (owner 2026-11-25
 *    mockup: "üç çizim tek albüm"), each captioned "A · label" as the question's line names it;
 *    a drawing an album tile would crop goes on its own, seen whole. A drawing is known by what
 *    it was drawn from, so a retry after a failed send never sends it again (phone ledger).
 * The answer goes the way each kind already goes: the Super's own ask → `superAnswerText` (or
 * `superUnclearText`) as an owner turn under a fresh Telegram ref; a child's escalated question
 * → `answerChildQuestion` (`cleanPhoneAnswer` inside); the Super chat's own AskUserQuestion →
 * `hub_command answer_pending` with the P3 tagged union. Picks are built by
 * `buildQuestionPicks` (option order, multiSelect joined with ", ").
 */
import { noteUndelivered } from '../../lib/super/undelivered.js';
import { randomBytes } from 'node:crypto';
import { getChat } from '../../lib/assistant/chat-registry.js';
import { answerChildQuestion, superAnswerText, superLateAnswerText, superUnclearText, superAlreadyText, unclearMessage, ALREADY_ANSWERED_MESSAGE } from '../../lib/super/answer.js';
import { readSuperState } from '../../lib/super/store.js';
import type { SuperQueueItem } from '../../lib/super/types.js';
import { buildQuestionPicks, type AnswerPending } from '../../lib/telegram/contract.js';
import { drawingCaption, drawingKey, drawingTag, formatAskQuestionHtml, withDrawingNotes } from '../../lib/telegram/ask-format.js';
import { appendAskLog } from './ask-log.js';
import { escapeHtml, redactSecrets } from '../../lib/telegram/format.js';
import { dreamHtmlPage, fitDrawing } from '../../lib/telegram/render.js';
import { cleanTitle } from '../../lib/telegram/urls.js';
import { sendHubCommand, superTokenOfSession, tokenOfSession } from '../../lib/window-control.js';
import { NOT_SENT, cardOut, fileMedia, notSentLine, pageWithOwnAssets, readProjectFile } from './cards.js';
import { loneMedia } from '../../lib/telegram/preview-media.js';
import { REFUSAL_WHY } from '../../lib/telegram/files.js';
import { answerMemberPick } from './member-picks.js';
import type { PreviewShooter } from './page-shot.js';
import { caption as pictureCaption, fitsTelegram, isTall, justSent, overPhotoDimensions, pngFile, sendAlbum, sendMedia, sendPictures, sendWhole, type MediaItem, type Snapshotter } from './pictures.js';
import { cleanOwnerText } from '../../lib/telegram/inbound.js';
import type { NextTextCapture } from './capture.js';
import { secretPending } from './present.js';
import { superMediaRoots } from './media-roots.js';
import { LINES, type ActiveBinding, type EditFailure, type TelegramHub } from './hub.js';

type Obj = Record<string, unknown>;

export interface RichQuestion { question: string; header?: string; description?: string; multiSelect?: boolean; options: { label: string; description?: string; preview?: string }[] }

/** Where the answer goes. */
export type RichTarget =
  | { kind: 'super-ask'; item: Pick<SuperQueueItem, 'id' | 'kind' | 'sessionId'> }
  | { kind: 'child-question'; item: string; requestId: string }
  | { kind: 'pending'; sessionId: string; requestId: string }
  /** An AI Team member's item mirrored into main's queue (owner 2026-11-10): `mirror` is its id there. */
  | { kind: 'member'; mirror: string };

interface RichAsk {
  id: string;
  key: string;
  target: RichTarget;
  questions: RichQuestion[];
  picks: Set<string>[];
  notes: string[];
  /** The ask's one message: its id and HTML text. */
  messages: { messageId: number; html: string }[];
  done: boolean;
  /** Gönder (or Belirsiz / Zaten cevapladım) is on its way: a tap now never sends again. */
  sending?: boolean;
}

/** What a tap says while the ask's answer is still on its way (never a second send). */
export const SENDING_LINE = '⏳ Gönderiliyor, bekle.';
/** A tap on an ask whose answer already went. */
export const ALREADY_SENT_LINE = '✓ Zaten gönderildi';
/** The question had closed when his answer came: the answer went to the Super instead. */
export const LATE_FORWARDED_LINE = "Bu soru sen cevaplayınca kapanmıştı; cevabın kaybolmadı, Super'e iletildi.";
/** The question had closed and the Super could not be reached either. */
export const LATE_LOST_LINE = "Bu soru sen cevaplayınca kapanmıştı ve cevabın Super'e iletilemedi; Super'e yazarak söyle.";

export const MAX_QUESTIONS = 4;
/** A "Not ekle" capture lives this long. */
/** A note as one line of the owner's own words: headers neutralised, sentinels out, no newline. */
export function noteText(text: string): string {
  return cleanOwnerText(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000);
}
export const MAX_OPTIONS = 8;

/** Can this ask go to Telegram as buttons? (Every question has 1-8 options, at most 4 questions.) */
export function richAskFits(questions: readonly RichQuestion[]): boolean {
  return questions.length >= 1 && questions.length <= MAX_QUESTIONS && questions.every((q) => q.options.length >= 1 && q.options.length <= MAX_OPTIONS);
}

export interface RichAsksDeps {
  snapshot: Snapshotter;
  /** Headless renderer for an option's drawing when the window cannot draw it (`page-shot.ts`). */
  shoot?: PreviewShooter;
  /** The bot's one next-text capture (shared with /gundem's Yaz, capture.ts). */
  capture: NextTextCapture;
}

/** How an ask's previews reach the project's files (`previewFiles`). */
interface PreviewFiles {
  media(src: string, title: string): Promise<{ ok: true; item: MediaItem } | { ok: false; why: string }>;
  inline(html: string): Promise<string>;
}

export interface SentRichAsk { askId: string; messages: { messageId: number; html: string }[] }

/** Shared with every text sender (ask-format.ts): an option's drawing says where it is. */
export { withDrawingNotes };

export function wireRichAsks(hub: TelegramHub, deps: RichAsksDeps) {
  const asks = new Map<string, RichAsk>();
  /** Asks whose answer went (or was handed to the Super): a later tap says so, never "stale". */
  const sentAsks = new Map<string, string>();

  /** What each button of the ask's one keyboard does, in the order Telegram numbers them. */
  type Act = { kind: 'option'; qi: number; oi: number } | { kind: 'note'; qi: number } | { kind: 'answer' | 'unclear' | 'already' };
  function layout(a: RichAsk): { rows: string[][]; acts: Act[] } {
    const many = a.questions.length > 1;
    const rows: string[][] = [];
    const acts: Act[] = [];
    a.questions.forEach((q, qi) => {
      const num = many ? `${qi + 1}· ` : '';
      q.options.forEach((o, oi) => { rows.push([`${num}${a.picks[qi].has(o.label) ? '✓ ' : ''}${o.label}`.slice(0, 60)]); acts.push({ kind: 'option', qi, oi }); });
      rows.push([`${num}${a.notes[qi] ? '✎ Notu değiştir' : 'Not ekle'}`]);
      acts.push({ kind: 'note', qi });
    });
    rows.push(['Gönder', 'Belirsiz, tekrar sor'], ['Zaten cevapladım']);
    acts.push({ kind: 'answer' }, { kind: 'unclear' }, { kind: 'already' });
    return { rows, acts };
  }

  /** The whole ask as one message: each question its own block, " (1/2)" on each when there are
   *  several, as its buttons are numbered "1·". */
  async function sendAsk(ab: ActiveBinding, a: RichAsk, head: { title?: string; lead?: string; finding?: string }, drawn: ReadonlySet<string>): Promise<void> {
    const n = a.questions.length;
    const max = Math.floor(3800 / n);
    const html = a.questions.map((q, qi) => formatAskQuestionHtml(withDrawingNotes(q, qi, drawn), {
      ...(qi === 0 ? { ...head, project: ab.projectName } : {}), max, suffix: n > 1 ? ` (${qi + 1}/${n})` : undefined,
      footer: q.multiSelect ? '<i>Birden fazla seçebilirsin.</i>' : undefined,
    })).join('\n\n');
    const rec = await hub.sendButtons(ab, html, layout(a).rows, { kind: 'confirm', singleUse: false }, { rich: a.id });
    a.messages = [{ messageId: hub.buttonMessageId(rec) ?? 0, html }];
  }

  /** One option's drawing as PNG (owner 2026-11-09: "çizim gözükmüyor"), fitted so nothing is
   *  lost off its right edge (render.ts fitDrawing). Headless Chromium first: it draws at a
   *  phone's width and widens when that would shrink content (page-shot.ts); once it gives
   *  nothing in an ask (`tries.headless`), the ask's other drawings skip it (no 40 s wait each).
   *  Else the Mac window's sealed renderer, at the chat's width. Null = it could not be drawn. */
  async function drawPreview(sessionId: string, preview: string, tries: { headless: boolean }): Promise<Buffer | null> {
    const fitted = fitDrawing(preview);
    const plan = dreamHtmlPage(fitted);
    if (!plan.ok) return null;
    if (deps.shoot && tries.headless) {
      const shot = await deps.shoot(fitted).catch(() => null);
      if (shot) return shot;
      tries.headless = false;
    }
    const pngs = await deps.snapshot(sessionId, plan.page, plan.width).catch(() => null);
    return pngs?.[0] ?? null;
  }

  /** The ask's `--show` cards (when pictures are allowed), BEFORE its drawings and never in one
   *  album with them: their own group, each picture with its own "N · name" caption and a
   *  numbered list (pictures.ts sendPictures). */
  async function sendShowCards(ab: ActiveBinding, sessionId: string, itemId: string): Promise<void> {
    if (!ab.contextRoot) return;
    const s = await readSuperState(ab.contextRoot).catch(() => null);
    const show = s?.askShows?.find((x) => x.item === itemId);
    const items: MediaItem[] = [];
    let roots: string[] | undefined;
    for (const id of show?.cards ?? []) {
      const c = s!.containers.find((k) => k.id === id);
      if (!c || items.length >= 10) continue;
      const out = await cardOut({ contextRoot: ab.contextRoot, sessionId, pictures: true, snapshot: deps.snapshot, mediaRoots: roots ??= await superMediaRoots(ab.contextRoot) }, c);
      if (out.kind === 'media') {
        // A file that just reached the chat (the same card on the stage, a retry of this ask) is
        // left out; the transport never uploads a file the chat has (phone ledger).
        const fresh = out.items.filter((m) => !justSent(ab, m));
        items.push(...fresh.filter((m) => m.kind !== 'document').slice(0, 10 - items.length));
        // A page printed to PDF (or a PDF card) goes as its document; a refused send is its line.
        for (const d of fresh.filter((m) => m.kind === 'document')) {
          if (await sendMedia(ab, d, pictureCaption(d.title))) continue;
          await hub.reply(ab, notSentLine('', cleanTitle(d.title, 80), NOT_SENT.refused));
        }
      } else await hub.reply(ab, out.line);
    }
    if (!items.length) return;
    const { unsent } = await sendPictures(ab, items, true);
    if (unsent.length) await hub.notice(ab, 'file', `Bu önizlemeler Telegram'a gitmedi, Mac'te: ${unsent.map((m) => cleanTitle(m.title, 40)).join('; ')}`);
  }

  /** One drawing to send: its question and option, the picture, its caption. */
  interface Drawing { key: string; it: MediaItem; cap: string }

  /** One question's option drawings, made ready in option order (owner 2026-11-09: "çizim
   *  gözükmüyor"). Each is known by what it was drawn from (`source`), so the same drawing is the
   *  same file for the phone ledger even when a new render differs by a pixel. `budget` caps the
   *  drawings of the whole ask (10, one album). */
  async function drawingsOf(sessionId: string, q: RichQuestion, qi: number, budget: { left: number }, misses: string[], tries: { headless: boolean }, files: PreviewFiles): Promise<Drawing[]> {
    const out: Drawing[] = [];
    for (const [oi, o] of q.options.entries()) {
      if (!o.preview?.trim()) continue;
      const key = drawingKey(qi, oi);
      if (budget.left <= 0) { misses.push(`${o.label}: over 10 pictures`); continue; }
      let it: MediaItem;
      const lone = loneMedia(o.preview);
      if (lone) {
        // A preview that is only one project picture or clip goes as that file, the way the
        // card draws it natively (owner 2026-11-17: drawn as a page it was a broken image).
        const got = await files.media(lone.src, o.label);
        if (!got.ok) { misses.push(`${o.label}: ${got.why}`); continue; }
        budget.left--;
        it = got.item;
      } else {
        const png = await drawPreview(sessionId, await files.inline(o.preview), tries);
        if (!png) { misses.push(`${o.label}: not drawn`); continue; }
        budget.left--;
        it = { kind: 'photo', file: pngFile(`${drawingTag(oi)}-${o.label}`, png), title: o.label, source: `drawing\0${o.label}\0${o.preview}` };
      }
      if (!fitsTelegram(it)) { misses.push(`${o.label}: too large for Telegram, not sent`); continue; }
      out.push({ key, it, cap: pictureCaption(drawingCaption(oi, o.label)) });
    }
    return out;
  }

  /** The ask's drawings as ONE album right above its message, each "A · label"; one an album
   *  tile would crop (taller than 1:2, beyond Telegram's photo shape) or a clip goes alone, seen
   *  whole. Adds the keys that reached Telegram to `drawn`. */
  async function sendDrawings(ab: ActiveBinding, list: readonly Drawing[], drawn: Set<string>, misses: string[]): Promise<void> {
    const grid = list.length >= 2 ? list.filter((d) => d.it.kind === 'photo' && !isTall(d.it) && !overPhotoDimensions(d.it)) : [];
    const apart = list.filter((d) => !grid.includes(d));
    const caps = new Map(grid.map((d) => [d.it, d.cap]));
    if (grid.length >= 2) {
      if (await sendAlbum(ab, grid.map((d) => d.it), (m) => caps.get(m) ?? '')) for (const d of grid) drawn.add(d.key);
      else for (const d of grid) misses.push(`${d.it.title}: Telegram refused the album`);
    } else apart.unshift(...grid);
    for (const d of apart) {
      const ok = d.it.kind === 'photo' ? await sendWhole(ab, d.it, d.cap) : !!(await sendMedia(ab, d.it, d.cap));
      if (ok) drawn.add(d.key);
      else misses.push(`${d.it.title}: Telegram refused the picture`);
    }
  }

  /** The project files an ask's previews name, read through H (cards.ts `readProjectFile`: inside
   *  the project or a media root, no symlink, no secret class): a lone file as its own media item,
   *  and every project picture inside a preview's markup written in as a `data:` URL, the way the
   *  chat card inlines them (the drawing's page loads nothing else; an unread one stays as written). */
  function previewFiles(ab: ActiveBinding): PreviewFiles {
    let roots: Promise<string[]> | undefined;
    const ctx = async () => ab.contextRoot ? { contextRoot: ab.contextRoot, mediaRoots: await (roots ??= superMediaRoots(ab.contextRoot).catch(() => [])) } : null;
    return {
      async media(src, title) {
        const c = await ctx();
        if (!c) return { ok: false, why: 'no project to read it from' };
        const f = readProjectFile(c, src);
        if (!f.ok) return { ok: false, why: REFUSAL_WHY[f.reason] ?? f.reason };
        const item = fileMedia(f.file, f.ext, title);
        return item ? { ok: true, item } : { ok: false, why: 'not a picture or clip' };
      },
      async inline(html) {
        const c = await ctx();
        return c ? pageWithOwnAssets(c, html, 'preview.html') : html;
      },
    };
  }

  /** A question with drawings: one log line saying how many went and why the others did not
   *  (the message itself already says "Çizimi Mac'te" on each option that did not go). Counted
   *  by `qi:oi`, the key the notes use. */
  function logPictures(id: string, questions: readonly RichQuestion[], drawn: ReadonlySet<string>, misses: readonly string[], sessionId: string, secret: boolean): void {
    const wanted = questions.reduce((n, q) => n + q.options.filter((o) => o.preview?.trim()).length, 0);
    if (!wanted) return;
    const why = drawn.size < wanted && misses.length ? ` (${misses.join('; ')})` : '';
    appendAskLog(hub.home, `${id} pictures ${drawn.size}/${wanted}${drawn.size < wanted ? ' NOT ALL SENT' : ''}${why}`);
    // The asker hears it too (undelivered.ts): its card is on his phone without these drawings.
    if (drawn.size < wanted && !secret) noteUndelivered(sessionId, 'picture', `${wanted - drawn.size} of the ${wanted} drawings of your question card did not reach his phone${why}; they are on the Mac only.`);
  }

  /** The drawings that reached Telegram for an ask (by its log id), kept so a text fallback after
   *  a failed send names them truthfully ("yukarıda", not "Mac'te"). */
  const drawnById = new Map<string, ReadonlySet<string>>();
  function drawnOf(id: string): ReadonlySet<string> | undefined { return drawnById.get(id); }

  /** Sends a rich ask: its one message (id + HTML), or false when it does not fit
   *  (the caller says "Mac'te seni bekliyor"). Throws when the message did not go. */
  async function send(ab: ActiveBinding, target: RichTarget, questions: RichQuestion[], opts: { title?: string; lead?: string; finding?: string; sessionId: string; itemId?: string }): Promise<false | SentRichAsk> {
    if (!richAskFits(questions)) return false;
    // The ask's --show cards only in a live Telegram turn or streaming (N3); its option drawings
    // always (they are part of the question), never while a secret is pending.
    const secret = secretPending(opts.sessionId);
    const cards = !!(hub.telegramTurnOf(opts.sessionId) || hub.deps.handsfree?.streamsTo(ab.scope, ab.target)) && !secret;
    const misses: string[] = [];
    const fail = (err: unknown) => { misses.push(`pictures failed: ${redactSecrets(String((err as Error)?.message ?? err)).slice(0, 120)}`); };
    if (cards && opts.itemId) await sendShowCards(ab, opts.sessionId, opts.itemId).catch(fail);
    const logId = opts.itemId ?? (target.kind === 'super-ask' ? target.item.id : target.kind === 'member' ? target.mirror : target.requestId);
    // Kept live: a text fallback after a question that did not go names what already went.
    const drawn = new Set<string>();
    drawnById.delete(logId);
    drawnById.set(logId, drawn);
    if (drawnById.size > 200) drawnById.delete(drawnById.keys().next().value as string);
    const a: RichAsk = {
      id: randomBytes(6).toString('hex'), key: ab.key, target, questions,
      picks: questions.map(() => new Set<string>()), notes: questions.map(() => ''), messages: [], done: false,
    };
    asks.set(a.id, a);
    if (asks.size > 200) asks.delete(asks.keys().next().value as string);
    const head = { title: opts.title ? cleanTitle(opts.title, 120) : undefined, lead: opts.lead, finding: opts.finding };
    const budget = { left: 10 };
    const tries = { headless: true };
    const files = previewFiles(ab);
    try {
      // The drawings always (they are part of the question), never while a secret is pending:
      // one album right above the ask's one message, in question order.
      if (!secret) {
        const list: Drawing[] = [];
        for (let i = 0; i < questions.length; i++) list.push(...await drawingsOf(opts.sessionId, questions[i], i, budget, misses, tries, files).catch((err) => { fail(err); return [] as Drawing[]; }));
        await sendDrawings(ab, list, drawn, misses).catch(fail);
      }
      await sendAsk(ab, a, head, drawn);
    } finally {
      logPictures(logId, questions, drawn, secret ? ['a secret is pending: no picture leaves'] : misses, opts.sessionId, secret);
    }
    return { askId: a.id, messages: a.messages.slice() };
  }

  /** An ask sent before a restart, taken back (asks.ts adoptCopy): a fresh ask on the SAME one
   *  message, its buttons bound again (no pick, no note: the earlier ones lived in memory). The
   *  ask's id, or why it was not taken back: `gone` when it cannot be (a shape that does not fit,
   *  a message Telegram no longer has), else a passing failure to try again; either way the ask
   *  made here is dropped. */
  async function adopt(ab: ActiveBinding, target: RichTarget, questions: RichQuestion[], messages: readonly { messageId: number; html: string }[]): Promise<string | EditFailure> {
    const sane = Array.isArray(questions) && questions.length > 0 && questions.every((q) => typeof q?.question === 'string' && Array.isArray(q.options) && q.options.every((o) => typeof o?.label === 'string'));
    if (!sane || !richAskFits(questions) || messages.length !== 1 || !(messages[0].messageId > 0)) return { gone: true };
    const a: RichAsk = {
      id: randomBytes(6).toString('hex'), key: ab.key, target, questions,
      picks: questions.map(() => new Set<string>()), notes: questions.map(() => ''), messages: [{ messageId: messages[0].messageId, html: messages[0].html }], done: false,
    };
    asks.set(a.id, a);
    if (asks.size > 200) asks.delete(asks.keys().next().value as string);
    const r = await hub.rebindButtons(ab, a.messages[0].messageId, a.messages[0].html, layout(a).rows, { kind: 'confirm', singleUse: false }, { rich: a.id });
    if (r === true) return a.id;
    asks.delete(a.id);
    return r;
  }

  /** Answered elsewhere: the ask's buttons answer nothing more. */
  function close(askId: string): void {
    const a = asks.get(askId);
    if (a) { a.done = true; asks.delete(askId); }
  }

  async function submit(ab: ActiveBinding, a: RichAsk, mode: 'answer' | 'unclear' | 'already'): Promise<string | null> {
    const already = mode === 'already';
    const unclear = mode !== 'answer';
    const selections = Object.fromEntries(a.questions.map((q, i) => [q.question, [...a.picks[i]]]));
    const picked = buildQuestionPicks(a.questions, selections);
    // Every note goes, picked or not, as the Mac's buildQuestionAnswer carries them.
    const notes = Object.fromEntries(a.questions.map((q, i) => [q.question, a.notes[i]]).filter(([, n]) => !!n));
    if (!unclear && !Object.keys(picked).length) return 'Önce bir seçenek seç.';
    const typed = a.notes.filter(Boolean);
    const t = a.target;
    /** The question closed before his answer came: the answer goes to the Super, never lost
     *  (only a real answer; Belirsiz / Zaten cevapladım on a closed question has nothing to keep). */
    const late = async (item: Pick<SuperQueueItem, 'id' | 'kind'> | null, session?: string): Promise<string> => {
      if (unclear) return LINES.stale;
      let to = session;
      if (!to && ab.contextRoot) {
        const s = await readSuperState(ab.contextRoot).catch(() => null);
        if (s?.enabled && s.session) to = s.session;
      }
      const ok = to ? await hub.injectText(ab, hub.syntheticUpdateId(), superLateAnswerText(item, a.questions, picked, notes), to).catch(() => false) : false;
      appendAskLog(hub.home, `${item?.id ?? (t.kind === 'pending' ? t.requestId : '?')} answer came after the question closed: ${ok ? 'handed to the Super' : 'NOT handed to the Super'}`);
      return ok ? LATE_FORWARDED_LINE : LATE_LOST_LINE;
    };
    if (t.kind === 'member') {
      return answerMemberPick(hub, ab, t.mirror, unclear
        ? { kind: 'question', questions: a.questions, picked: {}, unclear: typed.join(' / '), ...(already ? { already: true as const } : {}) }
        : { kind: 'question', questions: a.questions, picked, ...(Object.keys(notes).length ? { notes } : {}) });
    }
    if (t.kind === 'super-ask') {
      if (!ab.contextRoot) return LINES.stale;
      const s = await readSuperState(ab.contextRoot);
      const item = s.queue.find((q) => q.id === t.item.id && q.state !== 'done');
      if (!s.enabled || !s.session) return LINES.stale;
      if (!item) return late(t.item, s.session);
      const text = already ? superAlreadyText(item) : unclear ? superUnclearText(item, unclearMessage(typed)) : superAnswerText(item, a.questions, picked, notes);
      const ok = await hub.injectText(ab, hub.syntheticUpdateId(), text, s.session);
      return ok ? (already ? '↺ Zaten cevaplandı' : unclear ? '↺ Tekrar sorulacak' : '✓ Gönderildi') : null;
    }
    if (t.kind === 'child-question') {
      if (!ab.contextRoot) return LINES.stale;
      const r = await answerChildQuestion(ab.contextRoot, 'main', unclear
        ? { item: t.item, requestId: t.requestId, unclear: already ? ALREADY_ANSWERED_MESSAGE : typed.join(' / ') }
        : { item: t.item, requestId: t.requestId, picked, notes });
      if (!r.ok) {
        if (r.error === 'no_window') return r.sent ? LINES.unconfirmed : LINES.waitingOnMac;
        return r.error === 'stale_request' ? late({ id: t.item, kind: 'question' }) : LINES.stale;
      }
      return already ? '↺ Zaten cevaplandı' : unclear ? '↺ Tekrar sorulacak' : '✓ Gönderildi';
    }
    const token = superTokenOfSession(t.sessionId) ?? tokenOfSession(t.sessionId);
    if (!token) return LINES.waitingOnMac;
    const args: AnswerPending = unclear
      ? { kind: 'unclear', requestId: t.requestId, unclear: typed.join(' / '), ...(already ? { already: true as const } : {}) }
      : { kind: 'question', requestId: t.requestId, picked, ...(Object.keys(notes).length ? { notes } : {}) };
    const r = await sendHubCommand(token, 'answer_pending', args as unknown as Obj);
    if (!r.ok) {
      if (r.error === 'no_window') return r.sent === true ? LINES.unconfirmed : LINES.waitingOnMac;
      // The Super chat no longer asks it: the answer goes to that same chat as a late answer.
      return pendingStillOpen(t.sessionId, t.requestId) ? LINES.stale : late(null, t.sessionId);
    }
    return already ? '↺ Zaten cevaplandı' : unclear ? '↺ Tekrar sorulacak' : '✓ Gönderildi';
  }

  /** A tap on a rich ask's message. */
  async function onButton(ab: ActiveBinding, data: Obj, idx: number, messageId: number): Promise<string | null> {
    const a = asks.get(String(data.rich));
    if (!a) return sentAsks.has(String(data.rich)) ? ALREADY_SENT_LINE : LINES.stale;
    if (a.key !== ab.key) return LINES.stale;
    if (a.sending) return SENDING_LINE;
    if (a.done) return LINES.stale;
    const act = Number.isInteger(idx) ? layout(a).acts[idx] : undefined;
    if (!act) return LINES.stale;
    if (act.kind === 'option') {
      const q = a.questions[act.qi];
      const label = q.options[act.oi].label;
      const set = a.picks[act.qi];
      if (!q.multiSelect && set.has(label) && set.size === 1) return `✓ ${cleanTitle(label, 40)}`; // nothing to redraw
      if (q.multiSelect) { if (set.has(label)) set.delete(label); else set.add(label); } else { set.clear(); set.add(label); }
      await redraw(ab, a, messageId);
      return `✓ ${cleanTitle(label, 40)}`;
    }
    if (act.kind === 'note') {
      deps.capture.set(ab.key, { kind: 'note', askId: a.id, qi: act.qi, at: hub.now() });
      const which = a.questions.length > 1 ? ` (${act.qi + 1}. soru)` : '';
      await hub.notice(ab, 'wait', `Notunu yaz (5 dk): sonraki mesajın bu sorunun notu olacak${which}.`);
      return 'Not ekle';
    }
    a.done = true;
    a.sending = true;
    let out: string;
    try {
      out = (await submit(ab, a, act.kind).catch(() => null)) ?? 'Gönderilemedi, tekrar dene.';
    } finally {
      a.sending = false;
    }
    // Only a delivered answer (an unconfirmed one included: the window may have acted on it), one
    // handed to the Super, or an ask that no longer exists ends it: a send that never left can be
    // tapped again with the same picks.
    const delivered = /^[✓↺]/.test(out) || out === LATE_FORWARDED_LINE;
    if (delivered || out === LINES.stale || out === LATE_LOST_LINE) {
      asks.delete(a.id);
      if (delivered) {
        sentAsks.set(a.id, out);
        if (sentAsks.size > 200) sentAsks.delete(sentAsks.keys().next().value as string);
      }
    } else a.done = false;
    return out;
  }

  /** Re-draws the ask's whole keyboard after a toggle: a fresh record on the same message (P4). */
  async function redraw(ab: ActiveBinding, a: RichAsk, messageId: number): Promise<void> {
    await hub.reissueButtons(ab, messageId, layout(a).rows, { kind: 'confirm', singleUse: false }, { rich: a.id });
  }

  /** Is the request behind this ask still open where it lives? */
  async function stillOpen(ab: ActiveBinding, a: RichAsk): Promise<boolean> {
    const t = a.target;
    if (t.kind === 'pending') return pendingStillOpen(t.sessionId, t.requestId);
    if (!ab.contextRoot) return false;
    const s = await readSuperState(ab.contextRoot).catch(() => null);
    const id = t.kind === 'super-ask' ? t.item.id : t.kind === 'member' ? t.mirror : t.item;
    return !!s?.queue.some((q) => q.id === id && q.state !== 'done');
  }

  /**
   * The owner's next text after "Not ekle": that question's note, never a turn, but only his own
   * typed words (a forwarded, quoted or reply-to-external message is someone else's text: it goes
   * the normal turn path, quoted), only within 5 minutes, only while the ask is still open. A
   * capture that no longer applies lets the text through as a turn.
   */
  async function takeNote(ab: ActiveBinding, msg: Obj): Promise<boolean> {
    // Only a NOTE capture is ours; a Yaz capture waits for the turn path.
    if (deps.capture.peek(ab.key)?.kind !== 'note') return false;
    const c = deps.capture.take(ab.key);
    if (!c || c.kind !== 'note') return false;
    const text = typeof msg.text === 'string' ? msg.text : '';
    if (msg.forward_origin || msg.forward_from || msg.quote || msg.external_reply || !text.trim()) return false;
    const a = asks.get(c.askId);
    if (!a || a.done || a.key !== ab.key || !a.questions[c.qi]) return false;
    // A capture on an ask answered elsewhere: the ask is gone, the text is a turn.
    if (!(await stillOpen(ab, a))) { asks.delete(a.id); return false; }
    a.notes[c.qi] = noteText(text);
    await hub.reply(ab, `✓ Not kaydedildi: «${cleanTitle(a.notes[c.qi], 80)}». Göndermek için Gönder.`);
    return true;
  }

  return { send, adopt, close, onButton, takeNote, drawnOf, _asks: asks };
}

export type RichAsks = ReturnType<typeof wireRichAsks>;

/** Registry questions → rich questions (labels kept exactly). */
export function richQuestionsOf(raw: readonly { question: string; header?: string; description?: string; multiSelect?: boolean; options?: readonly { label: string; description?: string; preview?: string }[] }[] | undefined): RichQuestion[] {
  return (raw ?? []).map((q) => ({
    question: q.question, header: q.header, ...(q.description ? { description: q.description } : {}), multiSelect: !!q.multiSelect,
    options: (q.options ?? []).map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}), preview: o.preview })),
  }));
}

/** Is the Super chat itself asking this request right now? */
export function pendingStillOpen(sessionId: string, requestId: string): boolean {
  const e = getChat(sessionId);
  return [e?.pendingQuestion, ...(e?.earlierPending ?? [])].some((p) => p?.requestId === requestId);
}
