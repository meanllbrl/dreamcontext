import { jsonObjectsIn } from './turnCards';

/**
 * The transcript row a `dreamcontext present` leaves in a normal chat (task
 * normal-sohbet-super-in-sag-panelini-paylasir, plan D8): a small picture, the presentation's
 * name, "shown on the right" and Show. Read from the Bash step's own command and the JSON the CLI
 * printed (src/cli/commands/present.ts), so a reload draws it again from the transcript.
 */

export type PresentRow =
  | { kind: 'files'; id: string; title: string; count: number; paths: string[]; kinds: string[] }
  | { kind: 'browser'; url: string };

/** `dreamcontext present …` as the agent spells it (any prefix: `npx`, an env, a `cd … &&`). */
const PRESENT_CMD = /(?:^|[\s;&|(])(?:npx\s+)?dreamcontext\s+present\s+(?!close\b)/;

function commandOf(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const c = (input as Record<string, unknown>).command;
  return typeof c === 'string' ? c : null;
}

function resultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (Array.isArray(result)) {
    return result.map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('\n');
  }
  return '';
}

/** The row for a finished Bash step that presented, or null (any other step, a refusal, a Super's present). */
export function presentRowOf(item: { kind: string; name?: string; input?: unknown; status?: string; result?: unknown }): PresentRow | null {
  if (item.kind !== 'tool' || item.name !== 'Bash' || item.status !== 'done') return null;
  const cmd = commandOf(item.input);
  if (!cmd || !PRESENT_CMD.test(cmd)) return null;
  for (const o of jsonObjectsIn(resultText(item.result))) {
    const p = o.presented as Record<string, unknown> | undefined;
    if (p && typeof p === 'object' && typeof p.id === 'string' && typeof p.title === 'string' && Array.isArray(p.paths)) {
      const paths = p.paths.filter((x): x is string => typeof x === 'string');
      if (!paths.length) continue;
      return {
        kind: 'files', id: p.id, title: p.title, paths,
        count: typeof p.count === 'number' ? p.count : paths.length,
        kinds: Array.isArray(p.kinds) ? p.kinds.filter((x): x is string => typeof x === 'string') : [],
      };
    }
    const b = o.browser as Record<string, unknown> | undefined;
    if (b && typeof b === 'object' && typeof b.url === 'string') return { kind: 'browser', url: b.url };
  }
  return null;
}

/** A web address's host, for the row's quiet part ("· youtube.com"); nothing for a page with no
 *  host to name (about:blank, a data: page), never its whole address. */
export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.host.replace(/^www\./, '') : '';
  } catch { return url; }
}
