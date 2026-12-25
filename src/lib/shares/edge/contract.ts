/**
 * The edge copy's contract (plan tahta-uyku-kopya, C1): the one source both sides read. The Mac
 * (deploy, publish, routes) and the Worker bundle (worker.ts) import this file, so it imports
 * NOTHING: no node module, no other dreamcontext file. Every shape that crosses Cloudflare lives
 * here: the KV keys and their metadata (C1-KEYS), the copy body (C1-COPY), the wire shapes of the
 * owner routes (C1-WIRE), the error codes (C1-ERR), the door pages the Worker shows and the share
 * door (src/server/shares/door.ts) shows, and the limits of the free plan this relies on.
 */

// ─── names ──────────────────────────────────────────────────────────────────

/** The Worker script and the KV namespace, both on the owner's own account. */
export const EDGE_SCRIPT_NAME = 'dreamcontext-share';
export const EDGE_NAMESPACE_TITLE = 'dreamcontext-share';
/** The marker tag our script carries; a script of that name without it is someone else's (G3). */
export const EDGE_MARKER_TAG = 'dreamcontext-share';
/** The version tag: `dcv-<semver>` (D21). */
export const EDGE_VERSION_TAG_PREFIX = 'dcv-';
/** The Worker's bindings. */
export const EDGE_KV_BINDING = 'KV';
export const EDGE_ASSETS_BINDING = 'ASSETS';
/** The 32-byte HMAC secret (D19), hex. Made at first deploy, kept with `keep_bindings`. */
export const EDGE_SECRET_BINDING = 'K';
export const EDGE_COMPAT_DATE = '2025-09-01';

// ─── keys (C1-KEYS) ─────────────────────────────────────────────────────────

export const TH_RE = /^[0-9a-f]{64}$/;
export const CID_RE = /^[0-9a-f]{32}$/;
export const SHA_RE = /^[0-9a-f]{64}$/;
/** A guest token as the live share mints it (256 bits: base62 since link-token.ts, base64url before). W1-L1 does not touch it. */
export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;

export const recordKey = (th: string): string => `t:${th}`;
export const copyKey = (cid: string): string => `s:${cid}`;
export const filesKey = (cid: string): string => `f:${cid}`;
export const imageKey = (sha256: string): string => `i:${sha256}`;

/** Every key's list metadata (D5): the install, the writing server's pid, its boot id. */
export interface KeyMeta {
  inst: string;
  pid: number;
  boot: string;
  savedAt?: number;
  mime?: string;
}

export interface PasswordVerifier { salt: string; iter: number; hash: string }

/** `t:<th>`, the record a link resolves through. Additive only (D21): a newer Worker reads older records. */
export interface EdgeRecord {
  v: 1;
  inst: string;
  cid: string;
  origin: string;
  probeNonce: string;
  name: string;
  pw?: PasswordVerifier;
  savedAt: number;
}

/** `s:<cid>`: exactly what `/c/<cid>/__share/board` returns (C1-COPY), serialized once on the Mac. */
export interface CopyBody {
  v: 1;
  name: string;
  rev: string;
  elements: unknown[];
  files: Array<{ id: string; mime: string }>;
  savedAt: number;
}

/** `f:<cid>`: only the ids the copy's `files` lists. */
export type FileIndex = Record<string, { sha256: string; mime: string }>;

/** A record, checked whole (the Worker trusts KV's writer, but a bad shape must never redirect). */
export function parseRecord(v: unknown): EdgeRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (r.v !== 1 || typeof r.inst !== 'string' || typeof r.cid !== 'string' || !CID_RE.test(r.cid)) return null;
  if (typeof r.origin !== 'string' || typeof r.probeNonce !== 'string' || r.probeNonce.length < 16) return null;
  if (typeof r.name !== 'string' || typeof r.savedAt !== 'number') return null;
  let pw: PasswordVerifier | undefined;
  if (r.pw !== undefined) {
    const p = r.pw as Record<string, unknown>;
    if (!p || typeof p.salt !== 'string' || typeof p.hash !== 'string' || typeof p.iter !== 'number') return null;
    if (!Number.isInteger(p.iter) || p.iter < PBKDF2_MIN_ITER || p.iter > PBKDF2_MAX_ITER) return null;
    pw = { salt: p.salt, iter: p.iter, hash: p.hash };
  }
  return { v: 1, inst: r.inst, cid: r.cid, origin: r.origin, probeNonce: r.probeNonce, name: r.name, savedAt: r.savedAt, ...(pw ? { pw } : {}) };
}

// ─── the live side (G6) ─────────────────────────────────────────────────────

/** The only redirect targets: a quick tunnel's origin. Never widened in a deployed bundle. */
export const QUICK_ORIGIN_RE = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;
/** The live share's probe (src/server/shares/registry.ts and listener.ts read these). */
export const SHARE_PROBE_HEADER = 'X-Dreamcontext-Share-Probe';
export const SHARE_PROBE_PATH = '/__share/probe';
export const PROBE_TIMEOUT_MS = 3_000;

// ─── copy sessions (D19) and passwords (D18) ───────────────────────────────

export const COPY_COOKIE = '__Host-dcw';
export const COPY_COOKIE_TTL_S = 12 * 3600;
export const COPY_COOKIE_MAX_ENTRIES = 8;
export const PBKDF2_MIN_ITER = 10_000;
/** Workers' PBKDF2 refuses more than 100k iterations. */
export const PBKDF2_MAX_ITER = 100_000;
/** Until W1-L5 measures the Worker, the floor. */
export const PBKDF2_ITER = PBKDF2_MIN_ITER;
export const PASSWORD_FORM_MAX_BYTES = 1024;
export const COPY_LOGIN_PER_CLIENT_MINUTE = 5;
export const COPY_LOGIN_PER_SHARE_MINUTE = 30;

// ─── expiry (D15) and the free plan's limits (D8) ──────────────────────────

export const RECORD_TTL_S = 7 * 24 * 3600;
export const IMAGE_TTL_S = 30 * 24 * 3600;
export const IMAGE_REPUT_AFTER_MS = 23 * 24 * 3600_000;
/** KV Free: writes per UTC day. */
export const KV_DAILY_WRITES = 1_000;
/** At this count scene pushes drop to one per {@link BUDGET_PUSH_EVERY_MS}. */
export const KV_BUDGET_AT = 800;
/** Past this count scene pushes stop; the rest is kept for records and origin changes. */
export const KV_SCENE_STOP_AT = 900;
export const BUDGET_PUSH_EVERY_MS = 30 * 60_000;

// ─── wire (C1-WIRE, C1-ERR) ────────────────────────────────────────────────

/** A Cloudflare API token as pasted. W1-L1 tightens this to the real format. */
export const CF_TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
export const CONNECT_BODY_MAX_BYTES = 2048;

export const EDGE_ERRORS = [
  'token_format', 'token_scope', 'token_multi_account', 'foreign_worker', 'cloudflare_unreachable',
  'not_protected', 'budget', 'edge_exhausted', 'not_connected',
] as const;
export type EdgeError = typeof EDGE_ERRORS[number];
export const isEdgeError = (v: unknown): v is EdgeError => typeof v === 'string' && (EDGE_ERRORS as readonly string[]).includes(v);

export interface EdgeStatus {
  connected: boolean;
  protected: boolean;
  unprotected?: string[];
  account?: { name: string };
  address?: string;
  version?: string;
  usage: { writes: number; day: string };
  lastError?: EdgeError;
  pendingRevokes: Array<{ board: string; since: number }>;
}

export const COPY_STATES = ['off', 'starting', 'ok', 'pushing', 'budget', 'error', 'fallback'] as const;
export type CopyState = typeof COPY_STATES[number];
export interface PublicShareCopy { on: boolean; state: CopyState; savedAt?: number; error?: EdgeError }

// ─── the Worker's answers ──────────────────────────────────────────────────

/** The viewer's CSP (src/server/shares/board-kind.ts serves the live viewer with it too). */
export const VIEWER_CSP = "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'";
/** The Worker's origin on a workers.dev subdomain, the one extra address a live viewer may ask. */
export const EDGE_ORIGIN_RE = /^https:\/\/dreamcontext-share\.[a-z0-9-]{1,63}\.workers\.dev$/;
/**
 * The live viewer's CSP on a copy-backed share: {@link VIEWER_CSP} plus the Worker's origin in
 * `connect-src`, so the page can ask `/__edge/health` before it moves to the copy (D17: a guest
 * whose own network stalled is never sent to an address it cannot reach). Anything else: as is.
 */
export function liveViewerCsp(fallback: string | null): string {
  let origin: string | null = null;
  try { origin = fallback ? new URL(fallback).origin : null; } catch { origin = null; }
  return origin && EDGE_ORIGIN_RE.test(origin) ? VIEWER_CSP.replace("connect-src 'self'", `connect-src 'self' ${origin}`) : VIEWER_CSP;
}
/** The door pages' CSP (src/server/shares/door.ts). */
export const DOOR_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'";
/** The Worker's `run_worker_first` patterns: every door, copy and HTML path runs the Worker. */
export const RUN_WORKER_FIRST = ['/k/*', '/c/*', '/__edge/*', '/*.html'];
/** Static assets' extra headers (the `_headers` file uploaded with them). */
export const ASSET_HEADERS_FILE = '/assets/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n/excalidraw-assets/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n';

// ─── door pages (shared by the live door and the Worker) ───────────────────

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export const DOOR_PAGE_STYLE = [
  '[hidden]{display:none!important}',
  ':root{color-scheme:light dark;--bg:#fff;--text:#292d34;--text2:#646464;--border:#e8e8e8;--bg2:#f6f7fa;--accent:#6647f0;--bad:#b91c1c}',
  '@media (prefers-color-scheme:dark){:root{--bg:#16171b;--text:#ececf1;--text2:#a1a1aa;--border:#2c2d33;--bg2:#1f2026;--accent:#8b74ff;--bad:#f87171}}',
  '*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:var(--bg);color:var(--text)}',
  "body{font:14px/1.5 'Inter',ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;flex-direction:column;min-height:100vh}",
  'main{flex:1;width:100%;max-width:400px;margin:0 auto;padding:48px 20px 24px}',
  "h1{font:700 20px/1.25 'Plus Jakarta Sans','Inter',ui-sans-serif,system-ui,sans-serif;margin:24px 0 6px}",
  '.sub{font-size:14px;color:var(--text2);margin:0 0 18px}',
  'label{display:block;font-size:12px;font-weight:600;color:var(--text2);margin:12px 0 6px}',
  'input{width:100%;font:15px/1.2 ui-sans-serif,system-ui,sans-serif;border:1px solid var(--border);background:var(--bg2);color:var(--text);border-radius:9px;padding:12px}',
  'input:focus{outline:2px solid var(--accent);outline-offset:1px}',
  'button{display:block;width:100%;padding:12px;border:0;border-radius:9px;background:var(--accent);color:#fff;font:600 15px/1.2 ui-sans-serif,system-ui,sans-serif;margin-top:14px;cursor:pointer}',
  '.err{color:var(--bad);font-size:13px;margin:10px 0 0}',
  '.en{color:var(--text2);font-size:12px;margin-top:20px}',
  'footer{text-align:center;font-size:11px;color:var(--text2);padding:16px}',
].join('');

/**
 * A door page's referrer policy. `no-referrer` everywhere except a page that holds a form:
 * browsers send `Origin: null` on a POST from a `no-referrer` page, and the login checks Origin.
 */
export type DoorReferrer = 'no-referrer' | 'same-origin';

/** The words every door page and the closed page need, per language. */
export const DOOR_WORDS = {
  en: {
    footer: 'dreamcontext live link',
    closedTitle: 'This share is closed',
    closedLine: 'The person who sent the link closed the share, or the link was never valid. Ask them for a new link to see it again.',
  },
  tr: {
    footer: 'dreamcontext canlı link',
    closedTitle: 'Bu paylaşım kapandı',
    closedLine: 'Linki gönderen kişi paylaşımı kapattı ya da link hiç geçerli değildi. Yeniden görmek için ondan yeni bir link iste.',
  },
} as const;

export type DoorLang = keyof typeof DOOR_WORDS;

/**
 * The ONE language rule of every page a phone or a visitor opens, on the Mac and on the Worker:
 * tr when the first language of `Accept-Language` is Turkish, else en. The header is untrusted
 * input: it only ever chooses between two tables.
 */
export function langOf(acceptLanguage: unknown): DoorLang {
  return /^tr\b/.test(String(acceptLanguage ?? '').trim().toLowerCase()) ? 'tr' : 'en';
}

/** The Worker's offline copy: its password page and its bounce. */
export const WORKER_WORDS = {
  en: {
    offline: 'The Mac is offline. Enter the password to see the last state of the board.',
    password: 'Password',
    open: 'Open',
    opening: 'Opening',
    openingHeading: 'Opening…',
    tapIfNot: 'If it does not open, tap here.',
    tooMany: 'Too many tries. Try again in a minute.',
    wrong: 'Wrong password.',
  },
  tr: {
    offline: 'Mac çevrimdışı; panonun son hâlini görmek için şifreyi gir.',
    password: 'Şifre',
    open: 'Aç',
    opening: 'Açılıyor',
    openingHeading: 'Açılıyor…',
    tapIfNot: 'Açılmazsa buraya dokun.',
    tooMany: 'Çok fazla deneme. Bir dakika sonra yeniden dene.',
    wrong: 'Şifre yanlış.',
  },
} as const;

export function doorPage(title: string, body: string, referrer: DoorReferrer, lang: DoorLang): string {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="referrer" content="${referrer}"><title>${escapeHtml(title)}</title><style>${DOOR_PAGE_STYLE}</style></head>`
    + `<body><main>${body}</main><footer>${DOOR_WORDS[lang].footer}</footer></body></html>`;
}

/** The closed page's body in one language (the Mac's doors). */
export const closedBody = (lang: DoorLang): string => `<h1>${DOOR_WORDS[lang].closedTitle}</h1><p class="sub">${DOOR_WORDS[lang].closedLine}</p>`;

export const closedPage = (lang: DoorLang): string => doorPage(DOOR_WORDS[lang].closedTitle, closedBody(lang), 'no-referrer', lang);

// ─── client keys (the live door and the Worker limit the same way) ─────────

/**
 * The limiter key of an address: an IPv4 address as is, an IPv6 address by its /64 (one holder of
 * a /64 has 2^64 addresses). An IPv4-mapped IPv6 address counts as its IPv4 address.
 */
export function limiterKey(ip: string): string {
  const a = ip.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!a.includes(':')) return a;
  const mapped = /^(?:[0:]*:)?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return mapped[1];
  const [head, tail = ''] = a.split('::', 2) as [string, string?];
  const left = head ? head.split(':') : [];
  const right = a.includes('::') && tail ? tail.split(':') : [];
  const fill = a.includes('::') ? Array(Math.max(0, 8 - left.length - right.length)).fill('0') : [];
  const groups = [...left, ...fill, ...right].slice(0, 4).map((g) => (g.replace(/^0+(?=.)/, '') || '0'));
  while (groups.length < 4) groups.push('0');
  return `${groups.join(':')}::/64`;
}

// ─── hex helpers (Web Crypto on both sides) ────────────────────────────────

export const toHex = (b: ArrayBuffer | Uint8Array): string => [...(b instanceof Uint8Array ? b : new Uint8Array(b))].map((x) => x.toString(16).padStart(2, '0')).join('');
export function fromHex(s: string): Uint8Array<ArrayBuffer> | null {
  if (s.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(s)) return null;
  const out = new Uint8Array(new ArrayBuffer(s.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}
