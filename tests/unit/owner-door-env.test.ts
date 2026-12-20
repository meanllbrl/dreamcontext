/**
 * The owner at the memory doors from the app (plan hafiza-v2-arayuz D8, C8): with every marker the
 * doors read set, `ownerDoorEnv` gives back an environment every reader calls the owner's. A new
 * marker one of those readers starts to read fails here, because the source scan below finds it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_MARKER_ENVS, ownerDoorEnv } from '../../src/lib/owner-door-env.js';
import { agentSessionId, inAgentSession, sessionTool } from '../../src/lib/session-id.js';
import { ownerProcess, sessionMemberSlug } from '../../src/lib/agents/session-member.js';
import { memberActorFromEnv } from '../../src/lib/agents/instruction-fields.js';

const src = (rel: string): string => readFileSync(join(__dirname, '../../src', rel), 'utf-8');

/** The env names a function's body reads, as `env.NAME`, `env[NAME_CONST]` or `env['NAME']`. */
function envNamesIn(text: string, consts: Record<string, string>): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/env\.([A-Z][A-Z0-9_]+)/g)) out.add(m[1]!);
  for (const m of text.matchAll(/env\[['"]([A-Z][A-Z0-9_]+)['"]\]/g)) out.add(m[1]!);
  for (const m of text.matchAll(/env\[([A-Z][A-Z0-9_]+)\]/g)) { const v = consts[m[1]!]; if (v) out.add(v); }
  return [...out];
}

function body(text: string, fn: string): string {
  const at = text.indexOf(`export function ${fn}`);
  expect(at, fn).toBeGreaterThanOrEqual(0);
  const end = text.indexOf('\n}\n', at);
  return text.slice(at, end);
}

describe('ownerDoorEnv (C8)', () => {
  const every: NodeJS.ProcessEnv = Object.fromEntries(AGENT_MARKER_ENVS.map((k) => [k, 'x-1']));
  every.DREAMCONTEXT_AGENT_TOOL = 'codex';
  every.DREAMCONTEXT_MEMBER_SUPER = 'x-1';
  every.HOME = '/home/owner';
  every.PATH = '/usr/bin';

  it('turns every agent, session and member marker off, keeps the rest, and never changes its input', () => {
    expect(inAgentSession(every)).toBe(true);
    expect(ownerProcess(every)).toBe(false);
    const out = ownerDoorEnv(every);
    expect(inAgentSession(out)).toBe(false);
    expect(agentSessionId(out)).toBeNull();
    expect(sessionTool(out)).toBeNull();
    expect(memberActorFromEnv(out).actor).toBe('owner');
    expect(sessionMemberSlug(out)).toBe('');
    expect(ownerProcess(out)).toBe(true);
    expect(out.HOME).toBe('/home/owner');
    expect(out.PATH).toBe('/usr/bin');
    expect(every.CLAUDECODE).toBe('x-1');
  });

  it('lists every marker the three readers read (a new one fails this test)', () => {
    const types = src('lib/automations/types.ts');
    const consts: Record<string, string> = {};
    for (const m of types.matchAll(/export const ([A-Z_]+_ENV) = '([A-Z0-9_]+)'/g)) consts[m[1]!] = m[2]!;
    const member = src('lib/agents/session-member.ts');
    for (const m of member.matchAll(/export const ([A-Z_]+_ENV) = '([A-Z0-9_]+)'/g)) consts[m[1]!] = m[2]!;
    const fields = src('lib/agents/instruction-fields.ts');
    const bg = /BACKGROUND_ENVS = \[([^\]]+)\]/.exec(fields)![1]!.match(/'([A-Z0-9_]+)'/g)!.map((s) => s.slice(1, -1));
    const read = new Set<string>([
      ...envNamesIn(src('lib/session-id.ts'), consts),
      ...envNamesIn(body(member, 'sessionMemberSlug'), consts),
      ...envNamesIn(body(member, 'ownerProcess'), consts),
      ...envNamesIn(body(fields, 'memberActorFromEnv'), consts),
      ...envNamesIn(body(types, 'memberSuperProcess'), consts),
      ...bg,
    ]);
    const missing = [...read].filter((k) => !AGENT_MARKER_ENVS.includes(k));
    expect(missing).toEqual([]);
  });
});
