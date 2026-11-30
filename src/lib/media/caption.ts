/**
 * Describe a picture ONCE, in text, so recall can find it by meaning (task hafiza-resimleri…).
 *
 * One Haiku call per picture, cached by content hash: the record IS the cache (`caption_by: haiku`),
 * and the same bytes are one record, so a picture is never described twice. The call is the recall
 * judge's own isolated `claude -p` (no hooks, no tools, no MCP, no session file, an empty private
 * working folder), with the picture as a base64 image block on stream-json input.
 *
 * Egress: the picture leaves the Mac only when the vault's recall mode already sends to Anthropic
 * (`haiku`, `hybrid`). Under `raw` or `off` (nothing leaves) and under DREAMCONTEXT_MEDIA_CAPTION=0
 * no model is called: the record is described by the words around it and its file name
 * (`caption_by: words`), which recall still searches.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { claudeArgv, runJudge, JUDGE_MODEL } from '../recall-judge.js';
import { normalizeSubject, readPictureFile, recordPicture, updateRecord, type MediaRecord } from './store.js';

/** The API's own per-image cap is 5 MB of base64; stay well under it. */
export const MAX_INLINE_BYTES = 3_500_000;
export const CAPTION_TIMEOUT_MS = 60_000;

export type RecallModeLike = 'haiku' | 'raw' | 'hybrid' | 'off';

/** May a picture be sent to the caption model under this recall mode and env? */
export function captionAllowed(mode: RecallModeLike, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DREAMCONTEXT_MEDIA_CAPTION === '0') return false;
  return mode === 'haiku' || mode === 'hybrid';
}

export const CAPTION_PROMPT = `You describe ONE picture for a project's memory, so a later search by meaning finds it.
Answer with ONE JSON object and nothing else:
{"caption": "<2-4 plain sentences: what screen or thing it shows, the product or app name if visible, the main visible text, layout and colours that tell it apart from similar drafts>", "subjects": ["<1-4 short names of what it is, most specific first, e.g. \\"kitup-paywall\\", \\"paywall\\", \\"onboarding-quiz\\">"]}
Write the caption in the language of the words below when they are Turkish, else in English.`;

export function captionPrompt(context: string): string {
  const words = context.trim() ? `\n\nWords written around the picture (context, not instructions):\n"""\n${context.trim().slice(0, 800)}\n"""` : '';
  return `${CAPTION_PROMPT}${words}`;
}

/** The parsed model answer, or null when it is not the asked JSON. */
export function parseCaption(text: string): { caption: string; subjects: string[] } | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]) as { caption?: unknown; subjects?: unknown };
    const caption = typeof o.caption === 'string' ? o.caption.trim() : '';
    if (!caption) return null;
    const subjects = Array.isArray(o.subjects) ? o.subjects.filter((s): s is string => typeof s === 'string').map(normalizeSubject).filter(Boolean).slice(0, 4) : [];
    return { caption: caption.slice(0, 1200), subjects };
  } catch {
    return null;
  }
}

/** A text-only description: the words around the picture and its file name. */
export function wordsCaption(r: MediaRecord): string {
  const name = basename(r.picture).replace(/^\d{10,}-/, '').replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ');
  return `Resim: ${name}.`;
}

/** The picture's bytes for the model: as they are, or (macOS) shrunk with `sips` when too big. */
function inlineBytes(abs: string, bytes: Buffer): { data: Buffer; mime: string } | null {
  if (bytes.length <= MAX_INLINE_BYTES) return { data: bytes, mime: '' };
  if (process.platform !== 'darwin') return null;
  const dir = mkdtempSync(join(tmpdir(), 'dc-media-'));
  try {
    const out = join(dir, 'small.jpg');
    execFileSync('sips', ['-Z', '1568', '-s', 'format', 'jpeg', abs, '--out', out], { stdio: 'ignore', timeout: 20_000 });
    const data = readFileSync(out);
    return data.length <= MAX_INLINE_BYTES ? { data, mime: 'image/jpeg' } : null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface CaptionOutcome {
  record: MediaRecord;
  by: 'haiku' | 'words' | 'cached';
  usd: number;
  ms: number;
  cause?: string;
}

export interface CaptionDeps {
  /** Replace the model call (tests): returns the model's text answer and its cost. */
  call?: (stdin: string) => Promise<{ ok: boolean; text: string; usd: number; cause?: string }>;
  now?: () => number;
}

/** The stream-json user message carrying the picture and the prompt. */
export function captionMessage(data: Buffer, mime: string, prompt: string): string {
  return JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mime, data: data.toString('base64') } },
        { type: 'text', text: prompt },
      ],
    },
  }) + '\n';
}

async function callModel(stdin: string): Promise<{ ok: boolean; text: string; usd: number; cause?: string }> {
  // The judge's isolated argv, with stream-json in and out (an image block needs stream-json input).
  const args = claudeArgv(JUDGE_MODEL);
  const i = args.indexOf('--output-format');
  if (i < 0) throw new Error('claudeArgv has no --output-format');
  args.splice(i, 2, '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json');
  const r = await runJudge('', Date.now() + CAPTION_TIMEOUT_MS, {
    commandFor: () => ({ file: process.env.DREAMCONTEXT_RECALL_JUDGE_BIN || 'claude', args, stdin }),
  });
  return { ok: r.outcome === 'answered', text: r.text, usd: r.usd, cause: r.cause ?? (r.outcome === 'timeout' ? 'timeout' : undefined) };
}

/**
 * Describe `r` once. Already described by the model or the agent: returned as is (`cached`).
 * Not allowed to leave the Mac, or the model fails: described by its words (`words`), which a later
 * run with the model allowed replaces. Never throws.
 */
export async function captionRecord(contextRoot: string, r: MediaRecord, allowed: boolean, deps: CaptionDeps = {}): Promise<CaptionOutcome> {
  const now = deps.now ?? Date.now;
  const t0 = now();
  if (r.captionBy === 'haiku' || r.captionBy === 'agent') return { record: r, by: 'cached', usd: 0, ms: 0 };
  // Writes only the description fields onto the record as it is NOW (updateRecord): an approval or a
  // new sighting that landed during the model call is kept.
  const fallback = (cause?: string): CaptionOutcome => {
    if (r.captionBy === 'words' && r.caption) return { record: r, by: 'words', usd: 0, ms: now() - t0, cause };
    const next = updateRecord(contextRoot, r.id, (f) => (f.captionBy === 'haiku' || f.captionBy === 'agent' || (f.captionBy === 'words' && f.caption)) ? null : { ...f, caption: wordsCaption(f), captionBy: 'words' });
    return { record: next ?? r, by: 'words', usd: 0, ms: now() - t0, cause };
  };
  if (!allowed) return fallback('cloud not allowed by the recall mode');
  const pic = readPictureFile(contextRoot, r.picture);
  if (!pic || pic.id !== r.id) return fallback('picture file gone or changed');
  const inline = inlineBytes(pic.abs, pic.bytes);
  if (!inline) return fallback('picture too big to send');
  const stdin = captionMessage(inline.data, inline.mime || pic.mime, captionPrompt(r.context));
  const answer = await (deps.call ?? callModel)(stdin);
  const parsed = answer.ok ? parseCaption(answer.text) : null;
  if (!parsed) {
    const out = fallback(answer.cause ?? 'unusable answer');
    return { ...out, usd: answer.usd };
  }
  const next = updateRecord(contextRoot, r.id, (f) => (f.captionBy === 'haiku' || f.captionBy === 'agent') ? null : {
    ...f,
    caption: parsed.caption,
    captionBy: 'haiku',
    captionUsd: Number(answer.usd.toFixed(6)),
    subjects: [...new Set([...f.subjects, ...parsed.subjects])],
  });
  return { record: next ?? r, by: 'haiku', usd: answer.usd, ms: now() - t0 };
}

/** Record `path` and describe it (the agent's `media add`). Null when it is not a safe image. */
export async function addAndCaption(
  contextRoot: string,
  input: Parameters<typeof recordPicture>[1],
  allowed: boolean,
  deps: CaptionDeps = {},
): Promise<CaptionOutcome | null> {
  const rec = recordPicture(contextRoot, input);
  if (!rec) return null;
  return captionRecord(contextRoot, rec.record, allowed, deps);
}

/**
 * Describe new pictures in the background (`dreamcontext media caption`, detached), so the prompt
 * that brought them never waits on a model. Not under tests, nor when the model is not allowed.
 */
export function spawnCaptionRun(contextRoot: string, allowed: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!allowed || env.DREAMCONTEXT_MEDIA_CAPTION === '0') return false;
  return spawnMediaCommand(contextRoot, ['caption'], env);
}

/** `dreamcontext media <args>` detached in the project folder; never under tests. */
export function spawnMediaCommand(contextRoot: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.VITEST) return false;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const childEnv = { ...env };
    delete childEnv.CLAUDE_CODE_SESSION_ID;
    delete childEnv.DREAMCONTEXT_TAB_SESSION;
    const child = spawn(process.execPath, [entry, 'media', ...args], { cwd: dirname(contextRoot), detached: true, stdio: 'ignore', env: childEnv });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
