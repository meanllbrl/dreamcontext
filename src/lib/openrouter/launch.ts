/**
 * The launch overlay for an OpenRouter model (plan openrouter-modeller D2, C2, D7, D10).
 *
 * Pure: given the model and the owner's own shell excludes, the `-c` overrides that point Codex at
 * OpenRouter for THIS run only (never written to `~/.codex/config.toml`), measured on codex-cli
 * 0.177.4 on the app-server path. The key never appears here: Codex reads it from the env variable
 * named by `env_key`, which the bridge puts ONLY in the app-server spawn env, and the same name is
 * always in `shell_environment_policy.exclude` so the model's shell never sees it.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isOpenRouterEngine, isOpenRouterId } from '../model-id.js';
import { OPENROUTER_BASE, OPENROUTER_HEADERS, OPENROUTER_KEY_ENV, OPENROUTER_PROVIDER } from './key.js';

/** One `-c key=value` pair, the value already TOML. */
export interface ConfigPair { key: string; value: string }

const toml = (s: string): string => JSON.stringify(s);

/** The `-c` pairs of an OpenRouter run. `ownerExclude` = his own `shell_environment_policy.exclude`;
 *  `catalogFile` = the run's own model list (`codex-catalog.ts`), without which Codex caps the window at 272,000. */
export function openRouterLaunch(o: { model: string; contextLength?: number | null; ownerExclude?: readonly string[]; catalogFile?: string | null }): ConfigPair[] {
  const headers = Object.entries(OPENROUTER_HEADERS).map(([k, v]) => `${toml(k)}=${toml(v)}`).join(',');
  const exclude = [...new Set([...(o.ownerExclude ?? []), OPENROUTER_KEY_ENV])];
  const pairs: ConfigPair[] = [
    { key: 'model_provider', value: toml(OPENROUTER_PROVIDER) },
    { key: 'model_providers.openrouter.name', value: toml('OpenRouter') },
    { key: 'model_providers.openrouter.base_url', value: toml(OPENROUTER_BASE) },
    { key: 'model_providers.openrouter.env_key', value: toml(OPENROUTER_KEY_ENV) },
    { key: 'model_providers.openrouter.wire_api', value: toml('responses') },
    { key: 'model_providers.openrouter.http_headers', value: `{${headers}}` },
  ];
  if (o.contextLength && Number.isInteger(o.contextLength) && o.contextLength > 0) {
    pairs.push({ key: 'model_context_window', value: String(o.contextLength) });
  }
  if (o.catalogFile) pairs.push({ key: 'model_catalog_json', value: toml(o.catalogFile) });
  pairs.push({ key: 'shell_environment_policy.exclude', value: `[${exclude.map(toml).join(',')}]` });
  return pairs;
}

// ─── the owner's own excludes (a small, tested reader; the repo has no TOML parser) ────────

/** A TOML line without its comment: a `#` outside a string starts it (`["A#1"] # db` → `["A#1"]`). */
export function stripTomlComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"') { i++; continue; }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return line.slice(0, i).trimEnd();
  }
  return line;
}

/** The text of a bracketed value from its opening `[`, through the matching `]`; null = unclosed. */
function bracketed(text: string): string | null {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"') { i++; continue; }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) return text.slice(0, i + 1);
  }
  return null;
}

/** A TOML string array's items: `["A", 'B', "C*"]`, one or many lines. null = not that shape. */
function parseStringArray(body: string): string[] | null {
  const inner = body.trim();
  if (!inner.startsWith('[') || !inner.endsWith(']')) return null;
  const items: string[] = [];
  const re = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(,|$)/y;
  let rest = inner.slice(1, -1).split('\n').map(stripTomlComment).join('\n').trim();
  if (!rest) return [];
  if (rest.endsWith(',')) rest = rest.slice(0, -1);
  re.lastIndex = 0;
  while (re.lastIndex < rest.length) {
    const m = re.exec(rest);
    if (!m) return null;
    items.push(m[1] !== undefined ? JSON.parse(`"${m[1]}"`) as string : m[2]!);
    if (!m[3]) break;
  }
  return re.lastIndex >= rest.length ? items : null;
}

/** The value text of `key = ...` starting at `from`, through a multi-line array's closing `]`. */
function valueFrom(lines: string[], i: number, afterEq: string): string {
  let v = afterEq.trim();
  if (!v.startsWith('[')) return v;
  let depth = 0;
  let out = '';
  for (let j = i; j < lines.length; j++) {
    const piece = j === i ? v : lines[j]!;
    for (const ch of stripTomlComment(piece)) {
      if (ch === '[') depth++;
      if (ch === ']') depth--;
    }
    out += (out ? '\n' : '') + piece;
    if (depth <= 0) return out;
  }
  return out;
}

/**
 * The owner's `shell_environment_policy.exclude` from his `config.toml` text: `[]` when he set
 * none; null = present but not in a shape this reader knows (the run then excludes the key alone).
 * Reads the `[shell_environment_policy]` table's `exclude`, the dotted top-level form and the
 * inline table (`shell_environment_policy = { exclude = [...] }`); a comment after a value is
 * dropped. Any other spelling of it reads as null, never as none (review r1 edge-cases-3).
 */
export function readShellExclude(text: string): string[] | null {
  const lines = text.split(/\r?\n/);
  let table = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const head = /^\[\s*([^\]]+?)\s*\]\s*(#.*)?$/.exec(line);
    if (head && !line.startsWith('[[')) { table = head[1]!.replace(/\s+/g, ''); continue; }
    if (line.startsWith('[[')) { table = '[array]'; continue; }
    const kv = /^([A-Za-z0-9_."' -]+?)\s*=\s*(.*)$/.exec(stripTomlComment(line));
    if (!kv) continue;
    const key = kv[1]!.replace(/["'\s]/g, '');
    const full = table ? `${table}.${key}` : key;
    if (full === 'shell_environment_policy.exclude') return parseStringArray(valueFrom(lines, i, kv[2]!));
    if (full === 'shell_environment_policy') {
      const v = kv[2]!.trim();
      if (!v.startsWith('{')) return null;
      const at = /(?:^\{|,)\s*["']?exclude["']?\s*=\s*/.exec(v);
      if (!at) return /\bexclude\b/.test(v) ? null : [];
      const arr = bracketed(v.slice(at.index + at[0].length));
      return arr === null ? null : parseStringArray(arr);
    }
  }
  return [];
}

/** His excludes from `~/.codex/config.toml`; an unreadable or unknown shape → [] and `unread: true`. */
export function ownerShellExclude(home: string = homedir()): { exclude: string[]; unread: boolean } {
  let text: string;
  try { text = readFileSync(join(home, '.codex', 'config.toml'), 'utf-8'); } catch { return { exclude: [], unread: false }; }
  const got = readShellExclude(text);
  return got === null ? { exclude: [], unread: true } : { exclude: got, unread: false };
}

// ─── names and lines the owner reads (D2, D7, D10) ────────────────────────────────────────

/** The tool's name for the owner: "OpenRouter" for a Codex run on an OpenRouter id (D7). */
export function toolLabelFor<T extends string>(tool: T, model: string | null | undefined, label: (tool: T) => string): string {
  return isOpenRouterEngine(tool) && isOpenRouterId(model) ? 'OpenRouter' : label(tool);
}

export const notConnectedLine = (id: string): string => `${id} is not connected. Connect it in the model picker.`;
export const OWNER_EXCLUDE_UNREAD_LINE = 'OpenRouter did not start: shell_environment_policy.exclude in ~/.codex/config.toml could not be read. Write it as exclude = ["NAME", ...] under [shell_environment_policy].';
export const NO_KEY_LINE = 'Add your OpenRouter key to run OpenRouter models (Settings › Voice).';

/** D10: an OpenRouter failure in our words, from the status Codex reports; never an upstream body. */
export function openRouterErrorLine(status: number | null, name: string): string {
  if (status === 401 || status === 403) return 'OpenRouter refused the key. Update it in Settings › Voice.';
  if (status === 402) return 'OpenRouter credit ran out.';
  if (status === 404) return `${name} is no longer on OpenRouter. Pick another model.`;
  if (status === 429) return 'OpenRouter is rate limiting this model. Try again in a minute.';
  return `OpenRouter did not answer${status ? ` (${status})` : ''}.`;
}

/** One of the lines above (a frame already put in our words is never mapped again). */
export const isOpenRouterLine = (text: string): boolean =>
  /^OpenRouter (refused the key|credit ran out|is rate limiting|did not answer)/.test(text) || / is no longer on OpenRouter\. Pick another model\.$/.test(text);

/** The HTTP status inside an error text Codex reports ("unexpected status 401 Unauthorized: ..."), or null. */
export function statusInError(text: string): number | null {
  const m = /\b(?:status(?:\s+code)?|http)\s*[:=]?\s*(\d{3})\b/i.exec(text) ?? /\b(40[0-9]|42[0-9]|5\d\d)\s+(?:Unauthorized|Forbidden|Payment|Not Found|Too Many|Internal|Bad Gateway|Service)/i.exec(text);
  const n = m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n >= 400 && n < 600 ? n : null;
}

/** Codex's "Model metadata for `<id>` not found" item: the bridge drops it (D7). */
export const isModelMetadataNotice = (text: string): boolean => /^Model metadata for `[^`]+` not found/.test(text.trim());
