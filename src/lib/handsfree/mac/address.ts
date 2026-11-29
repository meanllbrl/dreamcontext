/**
 * D9: where a start goes out. Own domain (set up under "Gelişmiş") > the dreamcontext.app
 * address (registered) > a quick tunnel. Any failure on the dreamcontext.app path falls back to
 * a quick tunnel inside the same start, with ONE reason (an enum) the panel and Telegram say in
 * one line. Pure: the session asks, then acts.
 */
import type { EdgeError } from './edge-client.js';

export type AddressKind = 'own' | 'lease' | 'quick';

/** Why a start that could have used the dreamcontext.app address went out on a quick tunnel. */
export const QUICK_REASONS = [
  'edge_unreachable',
  'edge_full',
  'banned',
  'client_too_old',
  'clock_skew',
  'lease_budget',
  'lease_unreachable',
  'edge_error',
] as const;
export type QuickReason = typeof QUICK_REASONS[number];

export interface AddressInputs {
  /** An own-domain fixed tunnel is set up (today's advanced mode). */
  ownDomain: boolean;
  /** This Mac has a dreamcontext.app address (edge.json + identity). */
  registered: boolean;
}

/** The first choice for a start (before any lease is tried). */
export function chooseAddress(i: AddressInputs): AddressKind {
  if (i.ownDomain) return 'own';
  if (i.registered) return 'lease';
  return 'quick';
}

/** The quick-fallback reason of a failed lease (an EdgeError, or the tunnel never connecting). */
export function quickReasonOf(err: EdgeError | { code: 'lease_unreachable' } | unknown): QuickReason {
  const code = (err as { code?: unknown } | null)?.code;
  const status = (err as { status?: unknown } | null)?.status;
  switch (code) {
    case 'edge_unreachable': return 'edge_unreachable';
    case 'edge_full': return 'edge_full';
    case 'banned': return 'banned';
    case 'client_too_old': return 'client_too_old';
    case 'clock_skew': return 'clock_skew';
    case 'rate_limited': return 'lease_budget';
    case 'lease_unreachable': return 'lease_unreachable';
    default: return status === 0 ? 'edge_unreachable' : 'edge_error';
  }
}

/** The one line each reason shows (panel and Telegram), Turkish first: the owner's language. */
export const QUICK_REASON_LINES: Record<QuickReason, { tr: string; en: string }> = {
  edge_unreachable: { tr: 'Kalıcı adres şu an açılamadı: dreamcontext.app cevap vermedi. Geçici adresle açıldı.', en: 'The permanent address could not open: dreamcontext.app did not answer. Opened on a temporary address.' },
  edge_full: { tr: 'Kalıcı adres şu an dolu. Geçici adresle açıldı.', en: 'The permanent address service is full right now. Opened on a temporary address.' },
  banned: { tr: 'Bu Mac\'in kalıcı adresi kapatılmış. Geçici adresle açıldı.', en: 'This Mac\'s permanent address was closed. Opened on a temporary address.' },
  client_too_old: { tr: 'Kalıcı adres için dreamcontext\'i güncelle. Geçici adresle açıldı.', en: 'Update dreamcontext to use the permanent address. Opened on a temporary address.' },
  clock_skew: { tr: 'Mac\'in saati yanlış, kalıcı adres açılamadı. Geçici adresle açıldı.', en: 'This Mac\'s clock is off, so the permanent address could not open. Opened on a temporary address.' },
  lease_budget: { tr: 'Bugünkü kalıcı adres hakkı doldu. Geçici adresle açıldı.', en: 'Today\'s permanent address budget is used up. Opened on a temporary address.' },
  lease_unreachable: { tr: 'Kalıcı adrese 30 saniyede bağlanılamadı. Geçici adresle açıldı.', en: 'The permanent address did not connect within 30 seconds. Opened on a temporary address.' },
  edge_error: { tr: 'Kalıcı adres şu an açılamadı. Geçici adresle açıldı.', en: 'The permanent address could not open right now. Opened on a temporary address.' },
};
