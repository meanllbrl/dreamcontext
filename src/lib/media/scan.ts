/**
 * Find the pictures a session saw, and the owner's approvals of them (task hafiza-resimleri…).
 *
 * Two kinds of sighting in a Claude Code transcript:
 *   owner  a `[Picture N: <path>]` line, a bare image path line (a Telegram or composer drop) or a
 *          `picture: <path>` chip, in a human turn;
 *   agent  a `![caption](<path>)` picture the agent showed in a text reply (a screenshot it took).
 *
 * An approval is an owner turn that reads as "this is the final one" ({@link approvalPhrase}) and
 * points at exactly ONE picture: the one it carries itself, or else the one picture the agent
 * showed in its replies since the owner's previous turn. Anything less clear is a candidate the
 * scan reports, never applies. Recency alone never makes a picture current.
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { humanTurnText } from '../transcript-records.js';
import { approvalPhrase } from './recall.js';

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
const PICTURE_LINE = /^\[Picture (\d+): ('(?:[^']|'\\'')*'|[^\n\]]+)\]$/gm;
const BARE_LINE = /^(?:picture:\s*)?(\/[^\n]+?\.(?:png|jpe?g|gif|webp))\s*$/gim;
const MD_IMAGE = /!\[([^\]\n]*)\]\(\s*<?([^)\s>]+\.(?:png|jpe?g|gif|webp))>?(?:\s+"[^"]*")?\s*\)/gi;

function unquote(p: string): string {
  const t = p.trim();
  return t.startsWith("'") && t.endsWith("'") ? t.slice(1, -1).split("'\\''").join("'") : t;
}

/** The picture paths an owner message names, absolute (relative ones against `cwd`), in order. */
export function ownerPictureRefs(text: string, cwd: string): string[] {
  const out: string[] = [];
  const push = (p: string): void => {
    const abs = isAbsolute(p) ? resolve(p) : resolve(cwd, p);
    if (IMAGE_EXT.test(abs) && !out.includes(abs)) out.push(abs);
  };
  for (const m of text.matchAll(PICTURE_LINE)) push(unquote(m[2]!));
  for (const m of text.matchAll(BARE_LINE)) push(m[1]!.trim());
  return out;
}

/** The pictures an agent reply shows (`![…](path)`), absolute, in order, with their alt text. */
export function agentPictureRefs(text: string, cwd: string): Array<{ path: string; alt: string }> {
  const out: Array<{ path: string; alt: string }> = [];
  for (const m of text.matchAll(MD_IMAGE)) {
    const raw = m[2]!;
    if (/^[a-z]+:\/\//i.test(raw)) continue;
    const abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw);
    if (!out.some((o) => o.path === abs)) out.push({ path: abs, alt: m[1]!.trim() });
  }
  return out;
}

/** The owner's words beside his pictures: the message without its picture lines. */
export function ownerWords(text: string): string {
  return text.replace(PICTURE_LINE, '').replace(BARE_LINE, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 600);
}

export interface Sighting {
  kind: 'owner' | 'agent';
  path: string;
  /** Words around it: the owner's message, or the agent's alt text and line. */
  words: string;
  at?: string;
  /** Index of the owner turn it belongs to (agent sightings: the owner turn they answer). */
  turn: number;
}

export interface Approval {
  /** The owner turn's text. */
  text: string;
  at?: string;
  /** The pictures it could mean; applied only when exactly one. */
  pictures: string[];
  /** Pictures seen earlier in the session (draft candidates). */
  earlier: string[];
}

export interface TranscriptPictures {
  sightings: Sighting[];
  approvals: Approval[];
  /** Index of the last owner turn read (-1: none). */
  lastTurn: number;
}

function assistantText(rec: Record<string, unknown>): string | null {
  if (rec.type !== 'assistant' || rec.isSidechain === true) return null;
  const msg = rec.message as { content?: unknown } | undefined;
  const content = msg?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts = content.filter((c): c is { type: string; text: string } => !!c && typeof c === 'object' && (c as { type?: unknown }).type === 'text' && typeof (c as { text?: unknown }).text === 'string');
  return parts.length ? parts.map((p) => p.text).join('\n') : null;
}

/** Sightings and approvals from transcript JSONL text. `fallbackCwd` resolves relative paths. */
export function parseTranscriptPictures(jsonl: string, fallbackCwd: string): TranscriptPictures {
  const sightings: Sighting[] = [];
  const approvals: Approval[] = [];
  let turn = -1;
  let sinceOwner: string[] = [];
  for (const line of jsonl.split('\n')) {
    // A cheap byte test before JSON: a line with no picture marker and no owner text is skipped.
    if (!line || (!line.includes('"user"') && !/\.(png|jpe?g|gif|webp)/i.test(line))) continue;
    let rec: Record<string, unknown>;
    try { rec = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (rec.isSidechain === true) continue;
    const cwd = typeof rec.cwd === 'string' && rec.cwd ? rec.cwd : fallbackCwd;
    const at = typeof rec.timestamp === 'string' ? rec.timestamp : undefined;
    const human = humanTurnText(rec);
    if (human !== null) {
      turn++;
      const pics = ownerPictureRefs(human, cwd);
      const words = ownerWords(human);
      for (const p of pics) sightings.push({ kind: 'owner', path: p, words, at, turn });
      if (approvalPhrase(words || human)) {
        const pictures = pics.length ? pics : [...sinceOwner];
        const earlier = [...new Set(sightings.filter((s) => !pictures.includes(s.path)).map((s) => s.path))];
        approvals.push({ text: (words || human).slice(0, 400), at, pictures, earlier });
      }
      sinceOwner = [];
      continue;
    }
    const text = assistantText(rec);
    if (text === null) continue;
    for (const ref of agentPictureRefs(text, cwd)) {
      const lineOf = text.split('\n').find((l) => l.includes(ref.alt) || l.includes('](')) ?? '';
      sightings.push({ kind: 'agent', path: ref.path, words: `${ref.alt} ${lineOf.replace(MD_IMAGE, '').trim()}`.trim().slice(0, 300), at, turn });
      if (!sinceOwner.includes(ref.path)) sinceOwner.push(ref.path);
    }
  }
  return { sightings, approvals, lastTurn: turn };
}

/** At most `maxBytes` from the END of a file (a whole first line is dropped). '' on any error. */
export function readTail(path: string, maxBytes: number): string {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf-8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return '';
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* closed */ }
  }
}

/** The pictures the agent showed since the owner's last turn (the transcript's tail). */
export function lastAgentPictures(transcriptPath: string, cwd: string, maxBytes = 512 * 1024): string[] {
  const tail = readTail(transcriptPath, maxBytes);
  if (!tail) return [];
  const { sightings, lastTurn } = parseTranscriptPictures(tail, cwd);
  const agent = sightings.filter((s) => s.kind === 'agent');
  if (agent.length === 0) return [];
  const lastAgentTurn = agent.reduce((m, s) => Math.max(m, s.turn), -1);
  // The prompt being answered may or may not be in the file yet: one owner turn after the pictures
  // is that prompt; more means the pictures belong to an older exchange.
  if (lastTurn - lastAgentTurn > 1) return [];
  return [...new Set(agent.filter((s) => s.turn === lastAgentTurn).map((s) => s.path))];
}
