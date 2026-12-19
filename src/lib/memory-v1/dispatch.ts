import { Command } from 'commander';
import { resolveContextRoot } from '../context-path.js';
import { isMemoryV2 } from '../memory-version.js';

/**
 * Command-level dispatch for a V1 brain (plan hafiza-v2-ayar C2, D3).
 *
 * A command group whose V1 behaviour is 8a99127b4's code kept whole (`memory-v1/sleep.ts`) keeps
 * its V2 tree registered (help, the CLI manifest and the lazy program see one tree), and every
 * action of that tree first asks which memory serves the brain. On a V1 brain the action does not
 * run: the same argv is parsed again by a program holding only 8a99127b4's command, so the V1
 * path is HEAD's code end to end (its options, its defaults, its output).
 */

/** The refusal every V2-only verb prints on a V1 brain (C2). */
export const MEMORY_V1_REFUSAL = 'This project is on memory V1; turn it on in Settings › Memory › Memory search';

/** The brain this command runs on is V1 (the walk every command uses; no brain = not V1). */
export function commandOnMemoryV1(from?: string): boolean {
  try {
    const root = resolveContextRoot(from);
    return root !== null && !isMemoryV2(root);
  } catch {
    return false;
  }
}

/** The command names from the top-level command down to `cmd` (the root program excluded). */
function commandPath(cmd: Command): Command[] {
  const out: Command[] = [];
  for (let c: Command | null = cmd; c && c.parent; c = c.parent) out.unshift(c);
  return out;
}

function rootOf(cmd: Command): Command {
  let c = cmd;
  while (c.parent) c = c.parent;
  return c;
}

/** The leaf of `program` reached by the same names as `path` (null when the V1 tree has no such command). */
function matchingLeaf(program: Command, path: Command[]): Command | null {
  let at: Command = program;
  for (const c of path) {
    const next = at.commands.find((k) => k.name() === c.name());
    if (!next) return null;
    at = next;
  }
  return at;
}

/**
 * Parse this invocation again with 8a99127b4's command (registered by `loadV1`'s function into a fresh
 * program that inherits the root's settings: exit override, output). A command the V1 tree does not
 * have (a V2-only verb) is refused with {@link MEMORY_V1_REFUSAL}.
 */
export async function runV1Command(actionCommand: Command, loadV1: V1Loader): Promise<void> {
  const path = commandPath(actionCommand);
  const root = rootOf(actionCommand);
  const program = new Command();
  program.name(root.name());
  program.copyInheritedSettings(root);
  (await loadV1())(program);
  if (path.length === 0 || !matchingLeaf(program, path)) {
    console.error(MEMORY_V1_REFUSAL);
    process.exitCode = 1;
    return;
  }
  const top = path[0];
  const names = new Set([top.name(), ...top.aliases()]);
  // Commander keeps the argv it parsed on the root (`rawArgs`; not in its typings).
  const raw = (root as unknown as { rawArgs?: string[] }).rawArgs ?? [];
  const at = raw.findIndex((a) => names.has(a));
  if (at < 0) {
    console.error(MEMORY_V1_REFUSAL);
    process.exitCode = 1;
    return;
  }
  await program.parseAsync(raw.slice(at), { from: 'user' });
}

type ActionHandler = (args: unknown[]) => unknown;

/** Loads 8a99127b4's register function (a dynamic import: a V2 brain never loads the V1 copy). */
export type V1Loader = () => Promise<(program: Command) => void>;

/**
 * Make every action under `group` (registered so far) run 8a99127b4's command on a V1 brain.
 * `skip` names subcommands of `group` left as they are (their V1 and V2 behaviour is one).
 * Wraps Commander's action handler in place; a Commander without one leaves the tree untouched.
 */
export function dispatchGroupOnMemoryVersion(
  group: Command,
  loadV1: V1Loader,
  opts: { skip?: readonly string[]; onV1?: () => boolean } = {},
): void {
  const onV1 = opts.onV1 ?? (() => commandOnMemoryV1());
  const visit = (cmd: Command, depth: number): void => {
    if (depth === 1 && opts.skip?.includes(cmd.name())) return;
    const holder = cmd as unknown as { _actionHandler?: ActionHandler | null };
    const original = holder._actionHandler;
    if (typeof original === 'function') {
      holder._actionHandler = (args: unknown[]) => (onV1() ? runV1Command(cmd, loadV1) : original.call(cmd, args));
    }
    for (const sub of cmd.commands) visit(sub, depth + 1);
  };
  visit(group, 0);
}
