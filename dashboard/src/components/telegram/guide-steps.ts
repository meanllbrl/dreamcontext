import type { PairingStart, TelegramStatusRow } from '../../api/telegram';

/**
 * The Telegram guide's step machine (telegram-rehber C6), kept pure so the component tests walk
 * it step by step. TelegramGuide.tsx draws the steps; this file decides which one shows.
 */

/** What the guide itself is doing (the rest is read from the server). */
export type GuideLocal =
  | { step: 'auto' }
  | { step: 'create' }
  | { step: 'mode' }
  | { step: 'paste'; reason?: 'expired' | 'notMe' }
  /** The manager pairing: `since` = when it began (an older status read is about another pairing);
   *  `who` = the asker drawn when the confirm was raised (re-asked only with that same name). */
  | { step: 'pairing'; start: PairingStart; since: number; asked: boolean; cancelled: boolean; who: string | null; confirmed?: boolean }
  | { step: 'creating'; link: string; until: number };

export type GuideStep =
  | 'alarm' | 'create' | 'mode' | 'paste' | 'start' | 'confirm' | 'modeWait' | 'newbot' | 'creating' | 'newbotStart' | 'done' | 'ready';

/** Steps that wait on Telegram: the status poll runs while one is shown (C6, widened `waiting`). */
export const WAITING_STEPS: readonly GuideStep[] = ['start', 'confirm', 'modeWait', 'newbot', 'creating', 'newbotStart'];

/** A row that says Telegram's /start arrived for THIS pairing: pending, with a user, and read after
 *  the pairing began (the status cache may still hold an earlier pairing's pending row). */
export function pendingSince(row: TelegramStatusRow | null, readAt: number, since: number): boolean {
  return !!row && row.state === 'pending' && !!row.userLabel && readAt > since;
}

/** The step to show, from the guide's own state and the latest status read. */
export function resolveGuideStep(local: GuideLocal, s: {
  manager: TelegramStatusRow | null;
  /** The target's own row (the sheet); null in Settings. */
  row: TelegramStatusRow | null;
  readAt: number;
  settings: boolean;
}): GuideStep {
  if (!s.settings && s.row?.state === 'active') return s.row.awaitingStart ? 'newbotStart' : 'done';
  const active = s.manager?.state === 'active';
  // A pairing holds the screen until the owner's confirm made it live: an active manager row read
  // before that is the OLD manager (a re-key pairs a new key for a live one).
  if (local.step === 'pairing' && !(local.confirmed && active)) {
    return local.asked || pendingSince(s.manager, s.readAt, local.since) ? 'confirm' : 'start';
  }
  if (active) {
    if (s.manager!.managementOff) return 'modeWait';
    if (s.settings) return 'ready';
    return local.step === 'creating' ? 'creating' : 'newbot';
  }
  // A manager in alarm (conflict, revoked key, tampered file) is the SAME bot needing a new key:
  // never walk the owner into making a second manager bot. Re-keying goes through paste.
  if (s.manager?.state === 'disabled' && local.step !== 'paste') return 'alarm';
  if (local.step === 'create' || local.step === 'mode' || local.step === 'paste') return local.step;
  return 'create';
}

/** The progress dots: phase A (1-4, once), phase B (5-6, this bot). -1 = not reached, n = current. */
export function guideDots(step: GuideStep): { a: number; b: number } {
  const A: Partial<Record<GuideStep, number>> = { create: 0, mode: 1, alarm: 2, paste: 2, start: 3, confirm: 3 };
  const B: Partial<Record<GuideStep, number>> = { newbot: 0, creating: 0, newbotStart: 1 };
  if (step in A) return { a: A[step]!, b: -1 };
  if (step === 'done') return { a: 4, b: 2 };
  return { a: 4, b: step in B ? B[step]! : -1 };
}

/**
 * Telegram's own links only: the guide opens nothing else (D8). The same rule as the shell's
 * `is_telegram_link` (telegram_confirm.rs): a parsed https URL on host t.me with no user info and
 * no port, so every link the server or the shell issues (a member title with `'` or `( )` in a
 * creation link's `?name=`) passes, and nothing else does.
 */
export function safeTelegramUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  return u.protocol === 'https:' && u.hostname === 't.me' && !u.username && !u.password && !u.port ? u.href : null;
}

export const BOTFATHER = 'https://t.me/BotFather';
export const BOTFATHER_APP = 'https://t.me/BotFather?startapp';
export const DELETE_BOT = 'https://t.me/BotFather?start=deletebot';

/** `https://t.me/<bot>?start=dc` for a username Telegram could have issued, else null. */
export function botStartLink(botUsername: string | undefined): string | null {
  const n = (botUsername ?? '').replace(/^@/, '');
  return /^[A-Za-z0-9_]{1,64}$/.test(n) ? `https://t.me/${n}?start=dc` : null;
}

/** Turkish genitive for a name ("Atlas'ın", "Ege'nin", "Doc'un", "Super'in"); `{name}'s` in English. */
export function whoseName(name: string, locale: string): string {
  if (!locale.startsWith('tr')) return /s$/i.test(name) ? `${name}'` : `${name}'s`;
  const lower = name.toLocaleLowerCase('tr');
  const vowels = [...lower].filter((c) => 'aeıioöuü'.includes(c));
  const last = vowels[vowels.length - 1];
  if (!last) return `${name}'in`;
  const v = 'aı'.includes(last) ? 'ı' : 'ei'.includes(last) ? 'i' : 'ou'.includes(last) ? 'u' : 'ü';
  return `${name}'${'aeıioöuü'.includes(lower[lower.length - 1]) ? 'n' : ''}${v}n`;
}

/** The bot's first line as hub/manager.ts sends it (C4): Turkish, like the bot. */
export function introLine(name: string, project: string): string {
  return project ? `Ben ${name} (${project} projesi). Buradan yazabilirsin.` : `Ben ${name}. Buradan yazabilirsin.`;
}

/** What the native confirm asks, per target (telegram_confirm.rs `binding_text`, Turkish always). */
export const MAC_QUESTION = {
  manager: "bu Mac'in Telegram yöneticisi olsun mu?",
  super: "bu projenin Super'ine bağlansın mı?",
  member: (name: string) => `${name} üyesine bağlansın mı?`,
};

/**
 * A token arrived in one go (a paste, not typing): the input grew by more than one character and
 * the whole value is a token. Only that submits by itself (D7); typed keys wait for Enter or "Devam".
 */
export function isPastedToken(prev: string, value: string, tokenRe: RegExp): boolean {
  return value.length - prev.length > 1 && tokenRe.test(value.trim());
}
