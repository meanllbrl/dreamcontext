/**
 * Native Telegram gestures mapped to the Super's own paths (plan M4, M6, N5, N6, P4).
 *
 *  - A reply to a bot message → `[Reply to message ref=<msgRef of that transcript item> from=super]`
 *    + its quote, built by the hub (never from Telegram's `reply_to_message` text); a reply to
 *    the owner's own earlier Telegram message → `from=owner` with that turn's ref.
 *  - `/dur`: the window's `hub_command interrupt` (what Esc does: interrupt + pause the queue);
 *    the injector's `interrupt()` only when no window is mounted (P4: one interrupt). On every
 *    bot (owner 2026-11-14, B2): a member's bot stops that member's own Super (`hub.readBound`).
 *  - `/durum`: job rows (children + team jobs, every state), what waits on the owner, the pool;
 *    on every bot, of the Super it talks to.
 *  - `/gundem` (the main Super's bot only): ONE message; each line waiting on the owner is one button. A tap turns the same
 *    message into that line in full with **Bitti** (the same `padMove` the Mac's Done calls, no
 *    turn), **Yaz** (the owner's next text carries the Mac's `[About agenda line note=…]` block;
 *    5 minutes) and **Gündeme dön**. Running lines are one quiet line; finished lines are never shown.
 *  - Super off → "Bu projede Super kapalı" + **Super'i aç**: the window's own hand-over adopting
 *    nothing (`hub_command super_handover`); no window → the project is opened and the command
 *    sent once a chat of it mounts.
 * Every button goes through the hub's live button record (single use, message-bound).
 */
import { both } from '../../lib/telegram/both.js';
import { chatInjector, getChat, listChats } from '../../lib/assistant/chat-registry.js';
import { appLinkForContextRoot } from '../../lib/app-link.js';
import { padMove } from '../../lib/super/pad-move.js';
import { padAwaitsOwner } from '../../lib/super/pad.js';
import { setLater } from '../../lib/super/later.js';
import { laterEntries, laterKeyOf, laterKeys } from '../../lib/super/later-keys.js';
import { shownQuestion } from '../../lib/super/question-text.js';
import { laterLine } from './sade.js';
import { teamJobStatus } from '../../lib/super/team.js';
import type { SuperState } from '../../lib/super/types.js';
import { type ButtonRecord, type StatusState } from '../../lib/telegram/contract.js';
import { escapeHtml, redactSecrets } from '../../lib/telegram/format.js';
import { statusLineHtml } from '../../lib/telegram/system-lines.js';
import { agendaNoteBlock, replyAboutBlock } from '../../lib/telegram/headers.js';
import { cleanTitle } from '../../lib/telegram/urls.js';
import { sendHubCommand, superTokenOfSession, tokenOfSession } from '../../lib/window-control.js';
import { LINES, type ActiveBinding, type TelegramHub } from './hub.js';
import { NextTextCapture } from './capture.js';
import { ownerBrief } from '../../lib/super/owner-brief.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import { langOf } from '../rooms/owner-lang.js';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);

export const CMD_LINES = both({
  tr: {
    stopped: 'Durduruldu.',
    openSuper: "Super'i aç",
    alreadyOpen: 'Super zaten açık.',
    seenOnMac: "(Mac'te de görünür)",
    job: 'iş',
    jobs: 'İşler',
    noJobs: 'Çalışan iş yok.',
    waitingHead: 'Seni bekleyenler',
    nextHead: 'Sırada',
    tomorrow: (hm: string) => `Yarın ${hm}`,
    nothingRunning: 'Şu an çalışan bir iş yok.',
    noWindow: "Super Mac'te açık değil; durduracak bir şey yok.",
    emptyAgenda: 'Gündem boş.',
    nothingWaiting: 'Seni bekleyen iş yok.',
    waitingCount: (n: number) => `Seni bekleyen ${n} iş`,
    running: (n: number) => `${n} iş sürüyor`,
    justDone: (line: string) => `✓ ${line} bitti`,
    doneBtn: '✓ Bitti',
    writeBtn: '✎ Yaz',
    backBtn: '‹ Gündeme dön',
    laterBtn: '💤 Yarın 09:00',
    laterSet: (when: string) => `${when}'a kadar sonraya bırakıldı`,
    writeNext: (line: string) => `Yaz: sonraki mesajın bu satır hakkında olacak (5 dk): «${line}»`,
    superOpened: "Super açıldı; Mac'te açık olan sekmeler buraya devredilmedi.",
    tabCap: "Mac'te sekme sınırı dolu.",
    reversing: "Mac'te geçiş sürüyor; birazdan tekrar dene.",
    cannotOpen: "Super Mac'te açılamadı; uygulamaya bakıp tekrar dene.",
  },
  en: {
    stopped: 'Stopped.',
    openSuper: 'Turn Super on',
    alreadyOpen: 'Super is already on.',
    seenOnMac: '(also shown on the Mac)',
    job: 'job',
    jobs: 'Jobs',
    noJobs: 'No job is running.',
    waitingHead: 'Waiting for you',
    nextHead: 'Up next',
    tomorrow: (hm: string) => `Tomorrow ${hm}`,
    nothingRunning: 'Nothing is running right now.',
    noWindow: 'Super is not open on the Mac; there is nothing to stop.',
    emptyAgenda: 'The agenda is empty.',
    nothingWaiting: 'Nothing is waiting for you.',
    waitingCount: (n: number) => `${n} waiting for you`,
    running: (n: number) => `${n} running`,
    justDone: (line: string) => `✓ ${line} is done`,
    doneBtn: '✓ Done',
    writeBtn: '✎ Write',
    backBtn: '‹ Back to agenda',
    laterBtn: '💤 Tomorrow 09:00',
    laterSet: (when: string) => `Put off until ${when}`,
    writeNext: (line: string) => `Write: your next message will be about this line (5 min): «${line}»`,
    superOpened: 'Super is open; tabs already open on the Mac were not handed over to it.',
    tabCap: 'The tab limit on the Mac is full.',
    reversing: 'A switch is in progress on the Mac; try again in a moment.',
    cannotOpen: "Super couldn't be opened on the Mac; check the app and try again.",
  },
});


/** One waiting line as the button record keeps it (callback data never carries it). */
interface AgendaLine { id: string; section: string; text: string; at?: number }
/** One message holds this many lines (Telegram: 100 buttons, 2-digit button index). */
const AGENDA_MAX = 30;
const AGENDA_LABEL = 40;
/** Since when a line waits: Turkish takes the month with its suffix (Ocak'tan, Eylül'den). */
const WAITS_SINCE = both({
  tr: (d: Date) => `${d.getDate()} ${MONTHS_TR[d.getMonth()]} beri seni bekliyor`,
  en: (d: Date) => `waiting for you since ${d.getDate()} ${d.toLocaleString('en-US', { month: 'long' })}`,
});
const MONTHS_TR = ["Ocak'tan", "Şubat'tan", "Mart'tan", "Nisan'dan", "Mayıs'tan", "Haziran'dan", "Temmuz'dan", "Ağustos'tan", "Eylül'den", "Ekim'den", "Kasım'dan", "Aralık'tan"];

/** The tapped line in full: its first words bold when it reads "title: rest"; its age only when it is old. */
function itemHtml(row: AgendaLine, nowMs: number, lang: RoomLang): string {
  const full = cleanTitle(row.text, 600);
  const cut = full.indexOf(': ');
  const text = cut > 0 && cut <= 60 ? `<b>${escapeHtml(full.slice(0, cut))}</b>\n${escapeHtml(full.slice(cut + 2))}` : `<b>${escapeHtml(full)}</b>`;
  if (!row.at || nowMs - row.at < 24 * 3600_000) return text;
  return `${text}\n<i>${escapeHtml(WAITS_SINCE[lang](new Date(row.at)))}</i>`;
}

export interface CommandsDeps {
  /** The bot's one next-text capture (shared with rich asks' Not ekle, capture.ts). */
  capture?: NextTextCapture;
  now?: () => number;
  openLink?: (url: string) => void;
  /** How long to wait for a window of the project to mount (Super'i aç). */
  windowWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export function wireCommands(hub: TelegramHub, deps: CommandsDeps = {}): () => void {
  const now = deps.now ?? hub.now;
  /** The agenda line the owner's next text is about (Yaz): the bot's one capture slot. */
  const capture = deps.capture ?? new NextTextCapture(now);

  const prevCommand = hub.commandHook;
  hub.commandHook = async (ab, u) => {
    if (prevCommand && await prevCommand(ab, u)) return true;
    const text = String(obj(u.message)?.text ?? '').trim();
    const m = /^\/(dur|durum|gundem)(?:@\w+)?(?:\s|$)/i.exec(text);
    if (!m) return false;
    const cmd = m[1].toLowerCase();
    // The agenda is the main Super's: a member's bot names its own two (hub's unknown-command line).
    if (cmd === 'gundem' && ab.target !== 'super') return false;
    if (cmd === 'dur') await stop(ab);
    else if (cmd === 'durum') await status(ab);
    else await agenda(ab);
    return true;
  };

  const prevPrefix = hub.turnPrefix;
  hub.turnPrefix = (ab, msg) => {
    const parts: string[] = [];
    const pre = prevPrefix ? prevPrefix(ab, msg) : '';
    if (pre) parts.push(pre);
    if (capture.peek(ab.key)?.kind === 'about') {
      const c = capture.take(ab.key);
      if (c?.kind === 'about') parts.push(c.block);
    }
    const replyTo = Number(obj(msg.reply_to_message)?.message_id);
    const r = Number.isSafeInteger(replyTo) ? hub.replyOf(ab, replyTo) : null;
    if (r) parts.push(replyAboutBlock(r.quote, r.from, r.quote, r.ref));
    return parts.join('\n\n');
  };

  const prevButton = hub.extraButton;
  hub.extraButton = async (ab, rec, idx) => {
    const d = rec.data ?? {};
    if (rec.kind === 'agenda') return agendaButton(ab, rec, idx);
    if (rec.kind === 'confirm' && d.action === 'super-on') return turnOn(ab);
    return prevButton ? prevButton(ab, rec, idx) : LINES[langOf(ab)].stale;
  };

  const prevOff = hub.superOff;
  hub.superOff = async (ab) => {
    if (prevOff) { await prevOff(ab); return; }
    await hub.sendButtons(ab, escapeHtml(LINES[langOf(ab)].superOff), [[CMD_LINES[langOf(ab)].openSuper]], { kind: 'confirm', singleUse: true }, { action: 'super-on' });
  };

  /** The Super this bot talks to: main's, or the member's own (`hub.readBound`). */
  async function superState(ab: ActiveBinding): Promise<SuperState | null> {
    return hub.readBound(ab);
  }

  /** No Super to read: main's is off; a member's own was never written to, so nothing runs. */
  async function noSuper(ab: ActiveBinding): Promise<void> {
    await hub.notice(ab, 'info', ab.target === 'super' ? LINES[langOf(ab)].superOff : CMD_LINES[langOf(ab)].nothingRunning);
  }

  async function stop(ab: ActiveBinding): Promise<void> {
    const s = await superState(ab);
    if (!s?.enabled || !s.session) { await noSuper(ab); return; }
    const chat = getChat(s.session);
    if (!chat || chat.status === 'idle' || chat.status === 'gone') { await hub.notice(ab, 'info', CMD_LINES[langOf(ab)].nothingRunning); return; }
    const token = superTokenOfSession(s.session);
    if (token) {
      const r = await sendHubCommand(token, 'interrupt', {}).catch(() => ({ ok: false as const, error: 'failed' }));
      if (r.ok) { await hub.notice(ab, 'info', CMD_LINES[langOf(ab)].stopped); return; }
    }
    const inj = chatInjector(s.session);
    if (!inj) { await hub.notice(ab, 'info', CMD_LINES[langOf(ab)].noWindow); return; }
    inj.interrupt();
    await hub.notice(ab, 'info', CMD_LINES[langOf(ab)].stopped);
  }

  async function status(ab: ActiveBinding): Promise<void> {
    const s = await superState(ab);
    const root = hub.rootOf(ab);
    if (!s?.enabled || !s.session || !root) { await noSuper(ab); return; }
    await hub.send(ab, statusText(s, root, langOf(ab)));
  }

  /** The agenda as the owner reads it: only what waits on HIM is a button (one per line, cut);
   *  the Super's own Now lines are one quiet line; finished (Done) lines are never shown (owner 22 Kas). `justDone` = the line
   *  that was just finished (it replaces the quiet line once). */
  function agendaView(s: SuperState, lang: RoomLang, justDone?: string): { html: string; labels: string[][]; lines: AgendaLine[] } {
    const pad = (s.pad ?? []).filter((p) => p.text.trim());
    // A line he put in Later is not a button here; one quiet 💤 line counts them (bekleyen-sonra C10).
    // Later reads the server clock, as every other surface does (D6), never the hub's test clock.
    const t = Date.now();
    const later = laterKeys(s, t);
    const off = laterEntries(s, t).length;
    const waiting = pad.filter((p) => padAwaitsOwner(p, now()) && !later.has(`n:${p.id}`));
    const shown = waiting.slice(0, AGENDA_MAX);
    const running = pad.filter((p) => p.section === 'now').length;
    const quiet = running ? CMD_LINES[lang].running(running) : '';
    const head = waiting.length ? CMD_LINES[lang].waitingCount(waiting.length) : CMD_LINES[lang].nothingWaiting;
    const html = [`<b>${escapeHtml(head)}</b>`, justDone ? `<i>${escapeHtml(CMD_LINES[lang].justDone(cleanTitle(justDone, 40)))}</i>` : quiet ? `<i>${escapeHtml(quiet)}</i>` : '', off ? `<i>${escapeHtml(laterLine(off, lang))}</i>` : '']
      .filter(Boolean).join('\n');
    return {
      html,
      labels: shown.map((p) => [cleanTitle(p.text, AGENDA_LABEL)]),
      lines: shown.map((p) => ({ id: p.id, section: p.section, text: p.text, at: p.at })),
    };
  }

  async function agenda(ab: ActiveBinding): Promise<void> {
    const s = await superState(ab);
    if (!s?.enabled || !s.session) { await hub.notice(ab, 'info', LINES[langOf(ab)].superOff); return; }
    const v = agendaView(s, langOf(ab));
    if (!v.labels.length) { await hub.send(ab, v.html); return; }
    await hub.sendButtons(ab, v.html, v.labels, { kind: 'agenda', singleUse: false }, { view: 'list', lines: v.lines });
  }

  /** The list drawn again on the SAME message (back, after Bitti); no waiting line left → the empty state, no buttons. */
  async function showList(ab: ActiveBinding, messageId: number, justDone?: string): Promise<boolean> {
    const s = await superState(ab);
    if (!s) return false;
    const v = agendaView(s, langOf(ab), justDone);
    if (!v.labels.length) return hub.closeAnswered(ab, messageId, v.html);
    return hub.editButtons(ab, messageId, v.html, v.labels, { kind: 'agenda', singleUse: false }, { view: 'list', lines: v.lines });
  }

  async function agendaButton(ab: ActiveBinding, rec: ButtonRecord & { data?: Obj }, idx: number): Promise<string | null> {
    if (!ab.contextRoot) return LINES[langOf(ab)].stale;
    if (rec.data?.view === 'item') {
      const row = obj(rec.data?.row) as unknown as AgendaLine | null;
      if (!row) return LINES[langOf(ab)].stale;
      if (idx === 2) return (await showList(ab, rec.messageId)) ? null : LINES[langOf(ab)].stale;
      if (idx === 3) {
        // 💤 Yarın 09:00 (C10): the time is computed at the press, and the reply names it.
        const s = await superState(ab);
        if (!s?.pad?.some((p) => p.id === row.id && p.section === 'waiting')) return LINES[langOf(ab)].stale;
        const at = Date.now();
        const until = tomorrowNine(at);
        try { await setLater(ab.contextRoot, `n:${row.id}`, until, at); } catch (err) { console.warn(`[telegram] later refused for n:${row.id}: ${(err as Error).message}`); return LINES[langOf(ab)].stale; }
        await showList(ab, rec.messageId);
        return CMD_LINES[langOf(ab)].laterSet(laterWhen(until, at, langOf(ab)));
      }
      if (idx === 0) {
        // The Telegram owner (owner-checked by the hub): his Done rides his next message (owner-marks.ts).
        const r = await padMove(ab.contextRoot, row.id, 'done', 'main', { mark: true });
        if (!r.found) return LINES[langOf(ab)].stale;
        return (await showList(ab, rec.messageId, row.text)) ? CMD_LINES[langOf(ab)].doneBtn : `${CMD_LINES[langOf(ab)].doneBtn} ${CMD_LINES[langOf(ab)].seenOnMac}`;
      }
      if (idx !== 1) return LINES[langOf(ab)].stale;
      const block = agendaNoteBlock(row.id, row.section, row.text);
      if (!block) return LINES[langOf(ab)].stale;
      capture.set(ab.key, { kind: 'about', block, at: now() });
      await hub.notice(ab, 'wait', CMD_LINES[langOf(ab)].writeNext(cleanTitle(row.text, 120)));
      return CMD_LINES[langOf(ab)].writeBtn;
    }
    const rows = Array.isArray(rec.data?.lines) ? (rec.data!.lines as AgendaLine[]) : [];
    const row = rows[idx];
    if (!row) return LINES[langOf(ab)].stale;
    const ok = await hub.editButtons(ab, rec.messageId, itemHtml(row, now(), langOf(ab)), [[CMD_LINES[langOf(ab)].doneBtn, CMD_LINES[langOf(ab)].writeBtn], [CMD_LINES[langOf(ab)].backBtn], [CMD_LINES[langOf(ab)].laterBtn]], { kind: 'agenda', singleUse: false }, { view: 'item', row });
    return ok ? null : LINES[langOf(ab)].stale;
  }

  /** Super'i aç: the window's own hand-over, adopting nothing (N5). */
  async function turnOn(ab: ActiveBinding): Promise<string | null> {
    if (!ab.contextRoot) return LINES[langOf(ab)].stale;
    const before = await superState(ab);
    if (before?.enabled && before.session) return CMD_LINES[langOf(ab)].alreadyOpen;
    let token = vaultToken(ab.projectName);
    if (!token) {
      const link = appLinkForContextRoot(ab.contextRoot, { kind: 'project' });
      if (link) { try { (deps.openLink ?? hub.deps.openLink ?? (() => {}))(link); } catch { /* the wait times out */ } }
      const until = now() + (deps.windowWaitMs ?? 45_000);
      const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
      while (!token && now() < until) { await sleep(500); token = vaultToken(ab.projectName); }
    }
    if (!token) { await hub.notice(ab, 'warn', CMD_LINES[langOf(ab)].cannotOpen, true); return '✗'; }
    const r = await sendHubCommand(token, 'super_handover', { adopt: [] }, { timeoutMs: 30_000 }).catch(() => ({ ok: false as const, error: 'failed' }));
    if (!r.ok) {
      const why = String((r as { reason?: unknown }).reason ?? r.error);
      await hub.notice(ab, 'warn', why === 'tab_cap' ? CMD_LINES[langOf(ab)].tabCap : why === 'reversing' ? CMD_LINES[langOf(ab)].reversing : CMD_LINES[langOf(ab)].cannotOpen, true);
      return '✗';
    }
    await hub.notice(ab, 'info', CMD_LINES[langOf(ab)].superOpened);
    return `✓ ${CMD_LINES[langOf(ab)].openSuper}`;
  }

  return () => {
    hub.commandHook = prevCommand;
    hub.turnPrefix = prevPrefix;
    hub.extraButton = prevButton;
    hub.superOff = prevOff;
    capture.clear();
  };
}

/** A live window socket of the project (any chat of it): the hand-over runs in that window. */
function vaultToken(vault: string): string | null {
  for (const c of listChats({ vault })) {
    const t = tokenOfSession(c.sessionId);
    if (t) return t;
  }
  return null;
}

/** /durum: every job row, what waits on the owner, the pool. */
export function statusText(s: SuperState, contextRoot: string, lang: RoomLang): string {
  const L = CMD_LINES[lang];
  const rows: string[] = [];
  for (const c of Object.values(s.children)) {
    if (c.endedAt) continue;
    const live = getChat(c.sessionId);
    const state: StatusState = live?.pendingQuestion?.isPermission ? 'waiting' : c.row === 'working' ? 'running' : c.row === 'asking' ? 'asking'
      : c.row === 'done' ? 'done' : c.row === 'stuck' ? 'stuck' : c.row === 'gone' ? 'gone' : c.row === 'waiting' ? 'waiting' : 'running';
    rows.push(statusLineHtml(state, cleanTitle(ownerBrief(c.brief || '') || L.job, 60), undefined, lang));
  }
  for (const j of s.team.slice(0, 10)) {
    let st = 'running';
    try { st = teamJobStatus(contextRoot, j, null).status; } catch { /* running */ }
    if (st === 'done') continue;
    const state: StatusState = st === 'failed' ? 'stuck' : st === 'asking' ? 'asking' : 'running';
    rows.push(statusLineHtml(state, cleanTitle(`${j.member}: ${j.brief || ''}`, 60), undefined, lang));
  }
  // What he put in Later is not "waiting" here; the 💤 line counts it (C10).
  const later = laterKeys(s);
  const off = laterEntries(s).length;
  const waiting = s.queue.filter((q) => q.state !== 'done' && ['ask', 'question', 'permission', 'approval', 'owner'].includes(q.kind) && !later.has(laterKeyOf(q))).slice(0, 8)
    .map((q) => `✋ ${escapeHtml(cleanTitle(redactSecrets(shownQuestion(q.ownerText) || q.brief || q.kind), 80))}`);
  const out = [`<b>${L.jobs}</b>`, ...(rows.length ? rows : [L.noJobs])];
  if (waiting.length) out.push('', `<b>${L.waitingHead}</b>`, ...waiting);
  if (off) out.push('', `<i>${escapeHtml(laterLine(off, lang))}</i>`);
  if (s.pool.length) out.push('', `<b>${L.nextHead}</b> (${s.pool.length})`, ...s.pool.slice(0, 5).map((p) => `• ${escapeHtml(cleanTitle(p.title, 80))}`));
  return out.join('\n');
}

/** Tomorrow 09:00 local time, from the press (C10). */
export function tomorrowNine(at: number): number {
  const d = new Date(at);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}

/** The time a Later reply names: "Yarın 09:00" when it is tomorrow, else the date and time. */
export function laterWhen(until: number, at: number, lang: RoomLang): string {
  const u = new Date(until);
  const hm = `${String(u.getHours()).padStart(2, '0')}:${String(u.getMinutes()).padStart(2, '0')}`;
  const t = new Date(at);
  t.setDate(t.getDate() + 1);
  return u.toDateString() === t.toDateString() ? CMD_LINES[lang].tomorrow(hm) : `${u.getDate()}.${u.getMonth() + 1} ${hm}`;
}
