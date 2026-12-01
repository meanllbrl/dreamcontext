/**
 * A shell command that hands a heredoc to `cat` or `tee` to write a file (`cat > brief.md <<'EOF'
 * … EOF`). The Write tool does the same with no shell around it.
 *
 * Field 2026-11-24 (Lina's Super): auto mode's safety review refused such a call (a delegate brief
 * under `_dream_context/tmp/super-prompts/`), and the refusal became an owner card that sat until
 * he answered it or the Super happened to run another call in a later turn; an Allow there would
 * only have written the old text again. The review runs BEFORE any PreToolUse hook (see
 * hook-dispatch-auto.test.ts), so no hook can catch it first. Read here, at the turn's end
 * (chat-registry `settleTurnRefusals`), so that:
 *  - a refusal the session already made good with a Write of the same file is no card, and
 *  - a refused write into the project's own `_dream_context/tmp/` is answered at once by the
 *    server (write it with the Write tool), never left for him: a scratch file is his decision in
 *    nothing, and the Write tool writes a file inside the project with no review.
 * Both only for a command that does nothing else (`heredocOnlyWrite`): a refusal that may have
 * been about another part of the command stays his card.
 */
import { dropHeredocBodies, segmentsOf, shellWords } from './agents/member-file-guard.js';

/** One heredoc: the text before `<<`, its word, and what follows on that line. */
const HEREDOC = /^([^\n]*?)<<-?[ \t]*(['"]?)([\w-]{1,64})\2([^\n]*)\n[\s\S]*?\n[ \t]*\3[ \t]*(?=\n|$)/gm;
/** A redirect into a file (`> f`, `>> "f"`), never `>&2`, `2>` or a process substitution. */
const REDIRECT = /(?:^|[^<>&\d])>>?[ \t]*(?:'([^'\n]{1,1024})'|"([^"\n]{1,1024})"|([^\s;&|<>()'"]{1,1024}))/g;
const ASSIGN = /^[A-Za-z_]\w*=/;

/** The segment that holds the heredoc: the end of the text before `<<` and the start of the rest. */
function heredocSegment(before: string, after: string): string {
  const head = segmentsOf(before);
  const tail = segmentsOf(after);
  return `${head[head.length - 1] ?? ''} ${tail[0] ?? ''}`;
}

/**
 * The files a command writes from a heredoc through `cat` or `tee`, as written in the command
 * (relative paths stay relative), each once. Empty when it writes none: a heredoc fed to an
 * interpreter (`python3 - <<EOF`), to `git commit -F -` or to anything else is not a file write.
 */
export function heredocWriteTargets(command: string): string[] {
  const out: string[] = [];
  const add = (p: string | undefined): void => {
    const path = (p ?? '').trim();
    if (path && !path.startsWith('/dev/') && !out.includes(path)) out.push(path);
  };
  for (const m of command.matchAll(HEREDOC)) {
    const seg = heredocSegment(m[1], m[4]);
    const words = shellWords(seg).filter((w) => !ASSIGN.test(w));
    const verb = (words[0] ?? '').split('/').pop() ?? '';
    if (verb !== 'cat' && verb !== 'tee') continue;
    for (const r of seg.matchAll(REDIRECT)) add(r[1] ?? r[2] ?? r[3]);
    if (verb === 'tee') {
      // `tee [-a] file…`: its own file words, never a redirect's target.
      for (const w of shellWords(seg.replace(REDIRECT, ' ')).slice(1)) if (!w.startsWith('-') && !ASSIGN.test(w)) add(w);
    }
  }
  return out;
}

/** The heredoc's own marker (`<<'EOF'`, `<<-EOF`) on its first line. */
const MARKER = /<<-?[ \t]*(['"]?)[\w-]{1,64}\1/g;
/** Anything that makes a segment more than a plain file write: a background `&`, a command or
 *  process substitution, a variable or a glob. */
const NOT_PLAIN = /[&`*?]|\$|<\(|>\(/;

/**
 * The files of a command that ONLY writes heredocs into files (and makes their folders), or null.
 * Every segment is `cat`/`tee` writing a heredoc, or `mkdir [-p] <literal dirs>`; anything else
 * in the command (`&& rm -rf x`, `&& git push`, a `cd`) is null, so a refusal that may have been
 * about that other part stays his card. Read as the turn sees it: `dirs` are the `mkdir` folders.
 */
export function heredocOnlyWrite(command: string): { targets: string[]; dirs: string[] } | null {
  const targets = heredocWriteTargets(command);
  if (!targets.length) return null;
  const dirs: string[] = [];
  const flat = dropHeredocBodies(command);
  for (const raw of segmentsOf(flat)) {
    const seg = raw.trim();
    if (!seg) continue;
    if (NOT_PLAIN.test(seg)) return null;
    const words = shellWords(seg);
    if (words[0] === 'mkdir') {
      for (const w of words.slice(1)) {
        if (w === '-p') continue;
        if (w.startsWith('-')) return null;
        dirs.push(w);
      }
      continue;
    }
    if (!seg.includes('<<')) return null;
    // What is left once its redirects and marker are gone: `cat`, or `tee [-a]` and its files.
    const rest = shellWords(seg.replace(REDIRECT, ' ').replace(MARKER, ' '));
    if (rest[0] === 'cat' && rest.length === 1) continue;
    if (rest[0] === 'tee' && rest.slice(1).every((w) => w === '-a' || targets.includes(w))) continue;
    return null;
  }
  return { targets, dirs };
}

/** Does a file a tool wrote (`file_path`, absolute) name the heredoc's target (as written)? */
export function sameWrittenFile(written: string, target: string): boolean {
  const w = written.replace(/\/+$/, '');
  const t = target.replace(/^\.\//, '').replace(/\/+$/, '');
  if (!w || !t) return false;
  return w === t || (!t.startsWith('/') && !t.startsWith('~') && w.endsWith(`/${t}`));
}

/** A literal path inside a project's own `_dream_context/tmp/`: no shell expansion, no `..`. */
export function inProjectTmp(target: string): boolean {
  if (/[$`*?{}\\~]/.test(target) || target.split('/').includes('..')) return false;
  return /(?:^|\/)_dream_context\/tmp\/[^/]/.test(target.replace(/^\.\//, ''));
}

/** The head of the server turn that sends a refused heredoc write to the Write tool. */
export const HEREDOC_WRITE_TURN_HEAD = '[dreamcontext server] Not run: auto mode\'s safety review refused your Bash heredoc';

/** The turn a session reads when its heredoc write into the project's tmp was refused. */
export function heredocWriteTurnText(targets: readonly string[]): string {
  const files = targets.slice(0, 5).map((t) => `\`${t.replace(/`/g, '')}\``).join(', ');
  return [
    `${HEREDOC_WRITE_TURN_HEAD} that writes ${files}.`,
    'Write that file with the Write tool instead (it makes any missing folder, so no `mkdir` is needed), then go on.',
    'The owner was not asked: a scratch file in the project is nothing for him to decide. A brief or any text over a line is always written with the Write tool, never a heredoc.',
  ].join(' ');
}
