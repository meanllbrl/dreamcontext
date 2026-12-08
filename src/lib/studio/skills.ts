/**
 * The skills the Studio agent reads (plan studio-video decision 17): the ones dreamcontext ships
 * for each kind, plus the owner's own in the vault's `.config.json` `studio.skills`, each bound to a
 * kind (`image | video | audio | all`). `dreamcontext studio skills add <name> --for <kind>` adds
 * one; no code changes for a new skill folder.
 *
 * Shipped (bundled with dreamcontext like every core skill):
 *   video  video-remotion (project + render), video-edit-patterns (edit craft), video-ffmpeg
 *          (frames, trims, loudness), video-watching (watch a render)
 *   image  image-generation-craft (cost card, edit not regenerate, prompt locks)
 *   audio  image-generation-craft (its voice reference)
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { projectRootOf } from './asset.js';

export type SkillKind = 'image' | 'video' | 'audio' | 'all';
export const SKILL_KINDS: readonly SkillKind[] = ['image', 'video', 'audio', 'all'];
export const SKILL_NAME_RE = /^[a-z0-9-]{1,64}$/;

export interface StudioSkill { name: string; for: SkillKind }

export const SHIPPED_STUDIO_SKILLS: readonly StudioSkill[] = [
  { name: 'video-remotion', for: 'video' },
  { name: 'video-edit-patterns', for: 'video' },
  { name: 'video-ffmpeg', for: 'video' },
  { name: 'video-watching', for: 'video' },
  { name: 'image-generation-craft', for: 'all' },
];

function configFile(contextRoot: string): string {
  return join(contextRoot, 'state', '.config.json');
}

function readRaw(contextRoot: string): Record<string, unknown> {
  try {
    const file = configFile(contextRoot);
    if (lstatSync(file).isSymbolicLink()) return {};
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * The config as it will be rewritten: absent is an empty object, but a file that is there and
 * cannot be read (a sync conflict, bad JSON, not an object) or is a link is REFUSED, never written
 * over: every other setting in it (linked repos, people, sleep) would be lost.
 */
function readForWrite(contextRoot: string): Record<string, unknown> {
  const file = configFile(contextRoot);
  let st;
  try { st = lstatSync(file); } catch { return {}; }
  if (st.isSymbolicLink() || !st.isFile()) throw new Error('.config.json is a link or not a file: refusing to rewrite it');
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(file, 'utf-8')); } catch (e) { throw new Error(`.config.json is not valid JSON, refusing to rewrite it (fix it first): ${(e as Error).message}`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('.config.json is not a JSON object: refusing to rewrite it');
  return parsed as Record<string, unknown>;
}

/** The owner's own Studio skills from `.config.json` (malformed rows dropped). */
export function ownerSkills(contextRoot: string): StudioSkill[] {
  const studio = readRaw(contextRoot).studio;
  const list = studio && typeof studio === 'object' && Array.isArray((studio as { skills?: unknown }).skills) ? (studio as { skills: unknown[] }).skills : [];
  const out: StudioSkill[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.name !== 'string' || !SKILL_NAME_RE.test(r.name)) continue;
    const f = SKILL_KINDS.includes(r.for as SkillKind) ? r.for as SkillKind : 'all';
    if (!out.some((s) => s.name === r.name)) out.push({ name: r.name, for: f });
  }
  return out;
}

/** The skills for one kind of work: shipped first, then the owner's, each once. */
export function studioSkills(contextRoot: string, kind: 'image' | 'video' | 'audio'): string[] {
  const all = [...SHIPPED_STUDIO_SKILLS, ...ownerSkills(contextRoot)];
  return [...new Set(all.filter((s) => s.for === kind || s.for === 'all').map((s) => s.name))];
}

/** Add (or re-bind) an owner skill. Every other key of `.config.json` is written back as it was. */
export function addStudioSkill(contextRoot: string, name: string, kind: SkillKind): StudioSkill[] {
  if (!SKILL_NAME_RE.test(name)) throw new Error('a skill name is lowercase letters, digits and dashes (at most 64)');
  if (!SKILL_KINDS.includes(kind)) throw new Error('--for is image, video, audio or all');
  const raw = readForWrite(contextRoot);
  const skills = ownerSkills(contextRoot).filter((s) => s.name !== name);
  skills.push({ name, for: kind });
  const studio = raw.studio && typeof raw.studio === 'object' && !Array.isArray(raw.studio) ? raw.studio as Record<string, unknown> : {};
  const next = { ...raw, studio: { ...studio, skills } };
  const file = configFile(contextRoot);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf-8');
  renameSync(tmp, file);
  return skills;
}

/** For tests and messages: where the owner's list lives. */
export function studioSkillsFile(contextRoot: string): string {
  return configFile(contextRoot).slice(projectRootOf(contextRoot).length + 1);
}
