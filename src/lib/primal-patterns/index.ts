/**
 * The five main pattern files of a NEW vault (plan kural-yeri decision 3, Q1): short prose, neutral
 * craft defaults, one per event root, each tagged with its root so `dreamcontext guide <root>` reads
 * it. Sleep adds one-line summaries as the owner corrects the work (his words and the date); the list
 * of reference files under each root is computed by `guide`, never stored here.
 *
 * Written by `init` only, and only where no file exists: never over a vault's own patterns.
 */
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MEMORY_ROOTS } from '../memory-paths.js';

type Root = typeof MEMORY_ROOTS[number];

const BODIES: Record<Root, { description: string; body: string }> = {
  design: {
    description: 'Craft defaults for UI, UX, creative and video work in this project',
    body: [
      '- Follow the project\'s own tokens, components and style guide before inventing new ones.',
      '- One clear primary action per screen; every state (empty, loading, error) is designed, not left blank.',
      '- Readable first: contrast, type size and spacing over decoration; check the smallest screen you support.',
      '- A creative or a video shows the product working within the first seconds.',
    ].join('\n'),
  },
  engineering: {
    description: 'Craft defaults for code, tests, releases, security, agents and payments in this project',
    body: [
      '- Make the smallest change that solves the problem; leave what you did not need to touch as it was.',
      '- A change ships with the test that would have caught its bug; run the checks before you call it done.',
      '- Never put secrets in code, logs or commits; treat every path and input from outside as hostile.',
      '- A release, a payment or anything that cannot be taken back waits until the checks pass.',
    ].join('\n'),
  },
  writing: {
    description: 'Craft defaults for emails, product copy and documentation in this project',
    body: [
      '- Write for the reader: the point first, then what they need to act on it.',
      '- Short sentences and plain words; one idea per paragraph.',
      '- Every claim is true and checkable; names, numbers and commands match the product as it is.',
    ].join('\n'),
  },
  communication: {
    description: 'Craft defaults for answering the owner, messaging the team and asking questions',
    body: [
      '- Answer what was asked, in the language it was asked in, before anything else.',
      '- Say what you did and what you found plainly; say what you could not do and why.',
      '- Ask one clear question at a time, and only when the answer changes what you do.',
    ].join('\n'),
  },
  presentation: {
    description: 'Craft defaults for reports, plans, boards and mockups in this project',
    body: [
      '- Lead with the decision or the result; details come after, for whoever wants them.',
      '- One idea per slide, section or box; a diagram only when it is clearer than a sentence.',
      '- Show the real thing (a screenshot, a number, a quote) over a description of it.',
    ].join('\n'),
  },
};

const TITLE = (root: string): string => `${root[0]!.toUpperCase()}${root.slice(1)}`;

/** The text of one main pattern file. */
export function primalPatternText(root: Root, date: string): string {
  const b = BODIES[root];
  return [
    '---',
    `name: ${root}`,
    `description: ${b.description}`,
    'type: pattern',
    `paths: [${root}]`,
    `updated: "${date}"`,
    '---',
    '',
    `# ${TITLE(root)}`,
    '',
    'Neutral defaults until this project learns its own. Sleep adds a line here when the owner corrects the work (his words and the date); the old line goes to the archive.',
    '',
    '## Defaults',
    '',
    b.body,
    '',
  ].join('\n');
}

export const PRIMAL_PATTERN_RELS: readonly string[] = MEMORY_ROOTS.map((r) => `knowledge/patterns/${r}.md`);

/** Write the five main pattern files where none exists (never over a file, never through a link). Returns the written paths. */
export function writePrimalPatterns(contextRoot: string, date: string): string[] {
  const dir = join(contextRoot, 'knowledge', 'patterns');
  try { if (lstatSync(dir).isSymbolicLink()) return []; } catch { /* created below */ }
  mkdirSync(dir, { recursive: true });
  const out: string[] = [];
  for (const root of MEMORY_ROOTS) {
    const file = join(dir, `${root}.md`);
    let present = existsSync(file);
    try { lstatSync(file); present = true; } catch { /* absent */ }
    if (present) continue;
    writeFileSync(file, primalPatternText(root, date), { encoding: 'utf-8', flag: 'wx' });
    out.push(`knowledge/patterns/${root}.md`);
  }
  return out;
}
