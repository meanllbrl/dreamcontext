import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeRedactor, parseDotenv, type SecretValue } from '../apps/redact.js';
import { readCredentials } from '../lab/credentials.js';

/**
 * Text that leaves the brain through a board comment (tahta-yorum-ajana G3). A live-link guest
 * reads every comment and reply on a board, and boards travel by git, so whatever an agent
 * writes into a comment is an outward message: its secrets are masked and its invisible
 * characters dropped before the file is written.
 */

/** Code point ranges taken out of untrusted or outward words: C0 but tab and newline, DEL, C1,
 *  the line and paragraph separators, bidi marks (the Arabic letter mark too), overrides and
 *  isolates, and the invisible zero-width space, word joiner and BOM (by number, so no editor
 *  eats them). ZWJ and ZWNJ stay: emoji and some scripts need them. */
export const TEXT_BAD: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x08], [0x0b, 0x1f], [0x7f, 0x9f], [0x061c, 0x061c], [0x200b, 0x200b], [0x200e, 0x200f], [0x2028, 0x2029],
  [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x2069], [0xfeff, 0xfeff],
];

export const textOk = (ch: string): boolean => {
  const cp = ch.codePointAt(0)!;
  return !TEXT_BAD.some(([a, b]) => cp >= a && cp <= b);
};

/** The bad characters out (tab and newline kept). */
export function stripBad(raw: string): string {
  return [...raw].filter(textOk).join('');
}

/** A name for one line: bad characters out, whitespace folded. */
export function cleanName(raw: string): string {
  return stripBad(raw).replace(/\s+/g, ' ').trim();
}

const FILE_MAX = 256 * 1024;
/** Every `.env*` name (`.env`, `.env.local`, `.envrc`, `.env-prod`, `.env_ci`). */
const ENV_RE = /^\.env/;
const ENV_SKIP = /\.(example|sample|template)$/;
const JSON_DEPTH = 8;

/** A plain file's text, or null: a link, a folder, a missing file or one over 256 KB is never read. */
function plainText(path: string): string | null {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > FILE_MAX) return null;
    return readFileSync(path, 'utf-8');
  } catch {
    return null;
  }
}

function envFiles(dir: string): string[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.filter((n) => ENV_RE.test(n) && !ENV_SKIP.test(n)).map((n) => join(dir, n));
}

function jsonLeaves(value: unknown, path: string, out: SecretValue[], depth: number): void {
  if (depth > JSON_DEPTH) return;
  if (typeof value === 'string') { if (value) out.push({ key: path || 'value', value }); return; }
  if (Array.isArray(value)) { value.forEach((v, i) => jsonLeaves(v, `${path}[${i}]`, out, depth + 1)); return; }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) jsonLeaves(v, path ? `${path}.${k}` : k, out, depth + 1);
  }
}

function jsonFile(path: string): unknown {
  const text = plainText(path);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/**
 * Every secret value an agent's comment could leak, read fresh: the project's and the brain's
 * `.env*` files (not `.example`, `.sample`, `.template`), the project's and the global
 * `.secrets.json`, `lab/credentials.json` and the `env` and `headers` of every server in the
 * project's `.mcp.json`. A file that is a link, too big, unreadable or broken is skipped; the
 * others still count.
 */
export function agentSecrets(contextRoot: string, home: string): SecretValue[] {
  const out: SecretValue[] = [];
  const projectRoot = dirname(contextRoot);
  for (const dir of new Set([projectRoot, contextRoot])) {
    for (const file of envFiles(dir)) {
      const text = plainText(file);
      if (text !== null) out.push(...parseDotenv(text).filter((e) => e.value));
    }
  }
  for (const file of [join(contextRoot, 'state', '.secrets.json'), join(home, '.dreamcontext', '.secrets.json')]) {
    const parsed = jsonFile(file);
    if (parsed !== null) jsonLeaves(parsed, '', out, 0);
  }
  const creds = join(contextRoot, 'lab', 'credentials.json');
  if (plainText(creds) !== null) {
    for (const [key, value] of Object.entries(readCredentials(contextRoot))) if (value) out.push({ key, value });
  }
  const mcp = jsonFile(join(projectRoot, '.mcp.json'));
  const servers = mcp && typeof mcp === 'object' ? (mcp as Record<string, unknown>).mcpServers : null;
  if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
    for (const [name, raw] of Object.entries(servers as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object') continue;
      const s = raw as Record<string, unknown>;
      for (const field of ['env', 'headers'] as const) {
        const bag = s[field];
        if (!bag || typeof bag !== 'object' || Array.isArray(bag)) continue;
        for (const [k, v] of Object.entries(bag as Record<string, unknown>)) {
          if (typeof v === 'string' && v) out.push({ key: `${name}.${field}.${k}`, value: v });
        }
      }
    }
  }
  return out.filter(worthMasking);
}

/** Keys known to hold no secret, by their last word (`DB_HOST`, `NODE_ENV`, `github.login`). */
const PLAIN_KEY = /(^|[._-])(HOST|HOSTNAME|ENV|MODE|STAGE|REGION|USER|USERNAME|LOGIN|NAME|PORT|LANG|LOCALE|TZ|LEVEL)$/i;
const SECRETISH_KEY = /KEY|TOKEN|SECRET|PASS|PIN|PW|AUTH|CRED|PRIVATE|SALT|SIG/i;

/**
 * Every value is a mask needle (fail closed), except a plain single-case word under a key known
 * to hold no secret: `DB_HOST=localhost`, `NODE_ENV=development`, a GitHub login stay readable
 * in a reply. A plain-word password under any other key (`DB_PWD=letmeinplease`) is still masked.
 */
function worthMasking({ key, value }: SecretValue): boolean {
  const plainWord = /^[a-z]+$/.test(value) || /^[A-Z]+$/.test(value);
  return !(plainWord && PLAIN_KEY.test(key) && !SECRETISH_KEY.test(key));
}

/**
 * An agent's comment text, ready to leave: the bad characters out FIRST, then secrets masked, so
 * what is written is exactly what the mask checked (a secret split by a zero-width space is
 * joined before the mask looks, never after).
 */
export function agentText(contextRoot: string, text: string, home: string): string {
  return makeRedactor(agentSecrets(contextRoot, home))(stripBad(text));
}
