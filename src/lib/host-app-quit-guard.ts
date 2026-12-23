/**
 * host-app-quit-guard — an agent running INSIDE the dreamcontext app never quits or kills it.
 *
 * Incident 2026-11-29: a Super child installing a local cut ran `osascript -e 'quit app
 * "dreamcontext-beta"'` to replace the bundle. The child runs inside the app, so the quit ended
 * its own session (and the Super's) mid-command; the app stayed closed for almost four hours
 * and the result reached nobody until the owner reopened it.
 *
 * The safe path needs no quit: the bundle in /Applications (and ~/Applications) can be replaced
 * while the app runs (the running process keeps its old copy), and the new version starts when
 * the OWNER quits and reopens it. So inside the app (`DREAMCONTEXT_DESKTOP=1`, exported by the
 * desktop shell to its server and every chat it starts) the PreToolUse gate refuses, on the WHOLE
 * raw text (no statement split: review r2, a split lost heredocs, `if …; then` and loops):
 *   - `kill`, `killall` or `pkill` at a command start (or behind `xargs`) with the app, its shell
 *     or its server named anywhere in the command;
 *   - `osascript` at a command start with quit/kill/delete and the app named anywhere in it;
 *   - `killall node` / `pkill node` (the app's server is node).
 *
 * Deliberately simple (owner: no over-engineering): a false positive costs one rewrite, and a
 * `kill <pid>` of a pid found by an earlier, separate command cannot be read from the text. The
 * guard keeps a well-meaning agent from ending its own session; it is no security boundary.
 */

/** The app, its shell or its server, as a command line or a pgrep/pkill pattern names it. A bare
 *  `dreamcontext` counts as a whole word or before a pattern's dot (`dreamcontext.*desktop`), never
 *  inside a longer name or path (`dreamcontext-super-x/`, `dreamcontext/dist`). */
const APP_NAME = /dreamcontext[-_ ]?(?:beta|desktop)|dreamcontext\.app|com\.dreamcontext\.\w+|\bdashboard\s+--(?:port|no-open|launcher)\b|dreamcontext(?![\w/-])/i;

/** Where a command starts in the raw text: the text's or a line's head, after `;`, `&`, `|`, `(`,
 *  `{`, `!`, a backtick or `$(`, after a shell keyword (`then`, `do`, `else`) or a prefix wrapper
 *  (`sudo`, `nohup`, `env`, `exec`, `command`, `timeout N`), each also before `VAR=value` words. A word inside a message or a log line
 *  (`-m "guard: kill dreamcontext-beta"`) is no command start. */
const START = '(?:^|[;&|({!`]|\\$\\(|\\b(?:then|do|else|sudo|nohup|env|exec|command|timeout\\s+\\S+)(?=\\s))\\s*(?:\\w+=\\S*\\s+)*';
/** `kill`, `killall` or `pkill` at a command start, or behind `xargs` with any flags and values. */
const KILL_VERB = new RegExp(`${START}(?:kill|killall|pkill)(?![\\w-])|\\bxargs\\b[^|;&\\n]*?\\s(?:kill|killall|pkill)\\b`, 'm');
/** `osascript` at a command start (its script may follow on later lines: a heredoc, a quoted block). */
const OSASCRIPT = new RegExp(`${START}osascript\\b`, 'm');
/** `killall node` / `pkill [-x] node` as a whole command. */
const KILL_NODE = new RegExp(`${START}(?:killall|pkill)(?:\\s+-\\S+)*\\s+["']?node["']?[ \\t]*(?:$|[;&|)\`])`, 'm');

/** Does this command quit or kill the dreamcontext app (or its server)? See the file header. */
export function quitsHostApp(command: string): boolean {
  if (!command) return false;
  const t = command.replace(/\\\r?\n/g, ' ');
  if (KILL_NODE.test(t)) return true;
  if (!APP_NAME.test(t)) return false;
  if (KILL_VERB.test(t)) return true;
  return OSASCRIPT.test(t) && /\b(?:quit|kill|delete)\b/i.test(t);
}

/** The refusal an agent inside the app gets. */
export const HOST_APP_QUIT_REFUSAL = [
  'Blocked by dreamcontext: this quits or kills the dreamcontext app (or its server), and this session runs inside it.',
  'Quitting it ends this session mid-command (and every chat and the Super Agent with it), so your result reaches nobody until the owner reopens the app. Nothing ran.',
  'To install a new app build, replace the bundle WHILE the app runs, in each of /Applications and ~/Applications that holds it, copying beside it first so a failed copy never leaves it missing:',
  '`ditto <built .app> /Applications/dreamcontext-beta.app.new && mkdir -p ~/.dreamcontext/running-app && mv /Applications/dreamcontext-beta.app ~/.dreamcontext/running-app/agent-$(date +%s).bundle && mv /Applications/dreamcontext-beta.app.new /Applications/dreamcontext-beta.app && xattr -dr com.apple.quarantine /Applications/dreamcontext-beta.app` (the same with ~/Applications), then `codesign --verify --deep --strict` it.',
  'Move the old bundle aside like that, never delete it: the running app still needs it on disk (without it macOS can refuse it the microphone), and the next launch clears it. Then say in your last reply: "the new version starts after you quit the app (Cmd-Q) and reopen it". The restart is the owner\'s.',
  'If this command only names dreamcontext and kills or quits something else, split it into two commands so the kill or quit does not name dreamcontext.',
].join(' ');

/** The PreToolUse refusal for a Bash command, or null. Only inside the app. */
export function hostAppQuitRefusal(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.DREAMCONTEXT_DESKTOP !== '1') return null;
  return quitsHostApp(command) ? HOST_APP_QUIT_REFUSAL : null;
}
