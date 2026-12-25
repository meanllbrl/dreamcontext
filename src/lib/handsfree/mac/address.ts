/**
 * Which address a hands-free start uses (D9), decided in ONE pure function.
 *
 *   own domain (set up under "Gelişmiş")  >  the dreamcontext.app address (registered)  >  quick
 *
 * Any failure on the dreamcontext.app path falls back to a quick tunnel inside the same start,
 * with ONE reason from {@link FALLBACK_REASONS}; the panel and Telegram say it in one line.
 */
import type { EdgeRecord } from './identity.js';
import type { FixedTunnelRecord } from './tunnel.js';

export const FALLBACK_REASONS = [
  /** The edge did not answer (no internet to it, or it is down). */
  'edge_unreachable',
  /** The edge is at its live-lease ceiling (`edge_full`). */
  'edge_full',
  /** This address was banned. */
  'banned',
  /** The edge needs a newer dreamcontext. */
  'client_too_old',
  /** The Mac's clock is off (after one retry). */
  'clock_skew',
  /** Today's lease budget for this address is spent (60 a day). */
  'lease_budget',
  /** The edge granted a lease but the tunnel did not reach the phone listener within 90 s. */
  'lease_unreachable',
  /** The edge refused for another reason (its code is logged, never shown raw). */
  'edge_error',
  /** The tunnel program could not be downloaded. */
  'program_download',
  /** The network lets the tunnel out over neither UDP nor TCP. */
  'tunnel_blocked',
  /** The tunnel program did not start or ended at once. */
  'tunnel_failed',
  /** The phone's door on this Mac did not open. */
  'listener_failed',
  /** The first try is still going after {@link CONNECTING_MAX_MS} (phone-link.ts). */
  'slow',
] as const;
export type FallbackReason = typeof FALLBACK_REASONS[number];

export type AddressChoice =
  | { kind: 'own'; fixed: FixedTunnelRecord }
  | { kind: 'lease'; edge: EdgeRecord }
  | { kind: 'quick'; reason: FallbackReason | null };

/** The precedence of D9. `failed` = the dreamcontext.app path already failed in this start. */
export function chooseAddress(o: { fixed: FixedTunnelRecord | null; edge: EdgeRecord | null; failed?: FallbackReason | null }): AddressChoice {
  if (o.fixed) return { kind: 'own', fixed: o.fixed };
  if (o.edge && !o.failed) return { kind: 'lease', edge: o.edge };
  return { kind: 'quick', reason: o.edge ? (o.failed ?? null) : null };
}

/** An edge error code (or the client's `edge_unreachable`) as a fallback reason. */
export function reasonOfEdgeCode(code: string | null | undefined, status?: number): FallbackReason {
  switch (code) {
    case 'edge_unreachable': return 'edge_unreachable';
    case 'edge_full': return 'edge_full';
    case 'banned': return 'banned';
    case 'client_too_old': return 'client_too_old';
    case 'clock_skew': return 'clock_skew';
    case 'rate_limited': return 'lease_budget';
    default: return status === 0 ? 'edge_unreachable' : 'edge_error';
  }
}

/** The one line the panel and Telegram show (Turkish, the owner's language). */
export const FALLBACK_LINES: Record<FallbackReason, string> = {
  edge_unreachable: 'Kalıcı adrese şu an ulaşılamadı; geçici adresle açıldı.',
  edge_full: 'Kalıcı adres hizmeti şu an dolu; geçici adresle açıldı.',
  banned: 'Bu kalıcı adres kapatıldı; geçici adresle açıldı.',
  client_too_old: "Kalıcı adres için dreamcontext'i güncelle; şimdilik geçici adresle açıldı.",
  clock_skew: "Mac'in saati yanlış; geçici adresle açıldı.",
  lease_budget: 'Bugünkü kalıcı adres hakkı doldu; geçici adresle açıldı.',
  lease_unreachable: 'Kalıcı adres 90 saniyede açılmadı; geçici adresle açıldı.',
  edge_error: 'Kalıcı adres şu an açılamadı; geçici adresle açıldı.',
  program_download: 'Tünel programı indirilemedi; geçici adresle açıldı.',
  tunnel_blocked: 'Bu ağ kalıcı adresin tünelini geçirmedi; geçici adresle açıldı.',
  tunnel_failed: 'Kalıcı adresin tüneli başlamadı; geçici adresle açıldı.',
  listener_failed: 'Telefon girişi açılmadı; geçici adresle açıldı.',
  slow: 'Kalıcı adresin açılması uzun sürdü; geçici adresle açıldı.',
};

export function isFallbackReason(v: unknown): v is FallbackReason {
  return typeof v === 'string' && (FALLBACK_REASONS as readonly string[]).includes(v);
}
