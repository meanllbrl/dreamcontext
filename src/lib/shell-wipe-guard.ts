/**
 * shell-wipe-guard — a shell command that could wipe a home folder, a folder directly under it,
 * or root is never run.
 *
 * Incident 2026-11-25: a reviewer checking the security gate wrote dangerous command EXAMPLES
 * into a Bash heredoc (`cat > /tmp/... <<'EOF' … EOF`). One example was a bare `EOF` line, so
 * the heredoc ended there and the remaining example lines ran as real commands, among them a
 * recursive delete of `~`. It ran 120 s before it was killed and took several worktrees with it;
 * the Super had allowed the command, missing the `EOF` line inside its body.
 *
 * Two checks, both on the RAW text (inside quotes, a heredoc, `$(…)`: wherever it appears).
 * Deliberately simple (owner: no over-engineering): a false positive costs one rewrite, a miss
 * costs the home folder.
 *
 *   wipesHomeOrRoot     an `rm` with -r/-f (or --recursive/--force) whose target is `~`, `~/`,
 *                       `$HOME`, `${HOME:?}`, `/`, `/Users/<name>`, `/home/<name>`, or ONE folder
 *                       directly under a home (`~/X`, `$HOME/X`, `/Users/<name>/X`; owner
 *                       2026-11-25), each also + `/*` or `/.*`. Deeper paths (`~/X/Y`) pass.
 *   heredocUnclear      a heredoc that may not end where it looks: an end word left standing as a
 *                       command line after its heredoc closed (a body held its own end line), an
 *                       end word used by two heredocs of the command (a leaked opener with the same
 *                       word swallows the intended end), or a heredoc never closed (a leaked opener
 *                       with another word swallows the rest). Each costs one rewrite: one heredoc
 *                       per end word, or better a file written with the Write tool.
 *
 * Used by the PreToolUse gate (hook.ts) and by the Super's `allow` of a Bypass child's permission
 * (routes/super.ts), which also refuses a forced or recursive `rm` written inside a heredoc body.
 */

/** Characters that end one simple command inside a line. */
const SEPARATORS = /[;&|\n`)]/;

/** What the guard tells an agent: test data is text in a file, never shell input. */
const EXAMPLES_ARE_TEXT = 'Test data and dangerous command examples go into a file as plain text with the Write tool, never to the shell; an agent without the Write tool does not run them at all: it reasons from the code and names the cases for the implementer to add as test strings.';

/** Root, a home folder, or one folder DIRECTLY under a home folder (owner, 2026-11-25: the
 *  incident lost `~/.claude-worktrees`, so `~/X` whole counts; `~/X/Y` and deeper do not), after
 *  quotes are taken off. */
function isHomeOrRoot(raw: string): boolean {
  // `${HOME}` and `${HOME:?msg}` are `$HOME`; other braces stay (`xargs ... {}/*` is no home).
  const t = raw.replace(/["']/g, '').replace(/^\$\{HOME(?::[^}]*)?\}/, '$HOME');
  if (t === '') return false;
  // `~/*`, `~/X/.*` -> `~`, `~/X`, `/` -> ``, `$HOME/` -> `$HOME`: the folder itself, slash or glob off.
  const bare = t.replace(/\/(\.\/)+/g, '/').replace(/\/{2,}/g, '/').replace(/\/\.?\*$/, '').replace(/\/+$/, '');
  if (bare === '') return true;
  // `~`, `$HOME`, `/root`, `/var/root`, `/Users/<name>`, `/home/<name>` (and `/Users`, `/home`),
  // each alone or with ONE folder under it.
  return /^(~|\$HOME|\/root|\/var\/root)(\/[^/]+)?$/.test(bare) || /^\/(Users|home)(\/[^/]+){0,2}$/.test(bare);
}

function isForceOrRecursiveFlag(tok: string): boolean {
  if (tok === '--recursive' || tok === '--force') return true;
  return /^-[A-Za-z]+$/.test(tok) && /[rRf]/.test(tok);
}

/** Every `rm` call in the text, each as its argument words, quotes taken off their ends. */
function rmCalls(text: string): string[][] {
  // A backslash-newline is one line to the shell.
  const joined = text.replace(/\\\r?\n/g, ' ');
  const out: string[][] = [];
  const re = /(^|[^\w.-])rm(?=["']?\s)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(joined)) !== null) {
    const rest = joined.slice(m.index + m[0].length);
    const end = rest.search(SEPARATORS);
    // A redirect ends the word it touches (`~>/dev/null` is `~`). A `#` is NOT read as a comment:
    // inside quotes it is no comment, and a refused comment costs one rewrite (review r2).
    const args = (end === -1 ? rest : rest.slice(0, end)).replace(/[<>]\S*/g, ' ').trim();
    out.push(args ? args.split(/\s+/).map((a) => a.replace(/^["']+|["']+$/g, '')) : []);
  }
  return out;
}

/** An `rm` with a force or recursive flag aimed at root, a home folder or a folder directly under
 *  it, anywhere in the text. */
export function wipesHomeOrRoot(command: string): boolean {
  return rmCalls(command).some((args) => args.some(isForceOrRecursiveFlag) && args.some((a) => !a.startsWith('-') && isHomeOrRoot(a)));
}

/** An `rm` with a force or recursive flag, any target, anywhere in the text. */
export function hasForcedOrRecursiveRm(text: string): boolean {
  return rmCalls(text).some((args) => args.some(isForceOrRecursiveFlag));
}

interface Heredoc { delim: string; dash: boolean }

/** The heredoc openers on one command line, in order (`<<X`, `<<-X`, `<<'X'`, `<<"X"`, `<<\X`). */
function openers(line: string): Heredoc[] {
  const out: Heredoc[] = [];
  const re = /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][\w.-]*))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) out.push({ delim: m[2] ?? m[3] ?? m[4]!, dash: m[1] === '-' });
  return out;
}

/** Walks the command as the shell reads its heredocs: each body, and whether any heredoc may end
 *  somewhere other than where it looks (see the file header). */
function readHeredocs(command: string): { bodies: string[]; unclear: boolean } {
  const bodies: string[] = [];
  const used = new Set<string>();
  let unclear = false;
  let pending: Heredoc[] = [];
  let body: string[] = [];
  for (const line of command.split('\n')) {
    if (pending.length) {
      const h = pending[0]!;
      if ((h.dash ? line.replace(/^\t+/, '') : line) === h.delim) {
        bodies.push(body.join('\n'));
        body = [];
        pending.shift();
      } else body.push(line);
      continue;
    }
    // A command line: a bare end word already used means a body above ended before it.
    if (used.has(line.trim())) unclear = true;
    pending = openers(line);
    for (const h of pending) {
      if (used.has(h.delim)) unclear = true; // two heredocs, one end word
      used.add(h.delim);
    }
  }
  if (pending.length) {
    unclear = true; // never closed: everything after its opener was read as its body
    bodies.push(body.join('\n'));
  }
  return { bodies, unclear };
}

/** A heredoc that may not end where it looks, so lines meant as data could run as commands. */
export function heredocUnclear(command: string): boolean {
  return readHeredocs(command).unclear;
}

/** Every heredoc body in the command, as the shell would read it. */
export function heredocBodies(command: string): string[] {
  return readHeredocs(command).bodies;
}

/** The PreToolUse refusal for a Bash command, or null when it may run. */
export function shellWipeRefusal(command: string): string | null {
  if (!command) return null;
  if (wipesHomeOrRoot(command)) {
    return `Blocked by dreamcontext: this command holds a forced or recursive rm of a home folder, a folder directly under it (~/X, $HOME/X) or root (/), wherever it appears: in quotes, a heredoc or $(...). Nothing ran. ${EXAMPLES_ARE_TEXT}`;
  }
  if (heredocUnclear(command)) {
    return `Blocked by dreamcontext: a heredoc in this command may not end where it looks (its end word stands alone in a body, two heredocs share one end word, or one never closes), so lines meant as data could run as commands. Nothing ran. Give each heredoc its own end word, or write the file with the Write tool. ${EXAMPLES_ARE_TEXT}`;
  }
  return null;
}

/** Why the Super may not allow a Bypass child's command itself, or null. It may still deny it or
 *  hand it to the owner. */
export function superAllowRefusal(command: string): string | null {
  if (!command) return null;
  if (wipesHomeOrRoot(command)) return 'this command holds a forced or recursive rm of a home folder, a folder directly under it, or root';
  if (heredocUnclear(command)) return 'a heredoc in this command may not end where it looks, so lines meant as data could run as commands';
  if (heredocBodies(command).some(hasForcedOrRecursiveRm)) return 'a heredoc in this command holds a forced or recursive rm';
  return null;
}
