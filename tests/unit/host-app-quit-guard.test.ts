/**
 * host-app-quit-guard (incident 2026-11-29): an agent inside the app never quits or kills it.
 * The command strings below are test DATA, never run.
 */
import { describe, it, expect } from 'vitest';
import { HOST_APP_QUIT_REFUSAL, hostAppQuitRefusal, quitsHostApp } from '../../src/lib/host-app-quit-guard.js';

const IN_APP = { DREAMCONTEXT_DESKTOP: '1' } as NodeJS.ProcessEnv;

describe('quitsHostApp', () => {
  it.each([
    `osascript -e 'quit app "dreamcontext-beta"' 2>&1; sleep 3`,
    `pgrep -fl "dreamcontext-beta.app" | cut -c1-80; osascript -e 'quit app "dreamcontext-beta"'`,
    `osascript -e 'tell application "dreamcontext-beta" to quit'`,
    `osascript -e 'quit app id "com.dreamcontext.beta"'`,
    `osascript -e 'tell application "System Events" to kill process "dreamcontext-desktop"'`,
    'killall dreamcontext-beta',
    'killall -9 "dreamcontext-desktop"',
    'pkill -f dreamcontext-beta.app/Contents/MacOS',
    'pkill -f "dashboard --launcher"',
    'pkill -f "dreamcontext dashboard"',
    'killall node',
    'kill -9 $(pgrep -f dreamcontext-desktop)',
    'kill `pgrep -f dreamcontext-beta.app`',
    // Round 1 (edge cases): the pipe form, a pattern's dot, the server's real command line.
    'pgrep -f dreamcontext-desktop | xargs kill -9',
    'pgrep -f dreamcontext-beta | xargs -r kill',
    'pkill -f "dreamcontext.*desktop"',
    "pkill -f 'dreamcontext.*dashboard'",
    'pkill -f "dashboard --port"',
    'sudo killall dreamcontext-beta',
    'cd /tmp; killall dreamcontext-desktop & wait',
    // Round 2 (edge cases): a script over several lines, shell keywords, wrappers, xargs values.
    `osascript <<'AS'\ntell application "dreamcontext-beta" to quit\nAS`,
    `osascript -e '\ntell application "dreamcontext-beta"\n  quit\nend tell'`,
    `if pgrep -qx dreamcontext-beta; then osascript -e 'quit app "dreamcontext-beta"'; fi`,
    'if pgrep -q dreamcontext-beta; then killall dreamcontext-beta; fi',
    'for p in $(pgrep -f dreamcontext-desktop); do kill $p; done',
    'pgrep -f dreamcontext-desktop | xargs -n 1 kill',
    'pgrep -f dreamcontext-desktop | xargs -I {} kill -9 {}',
    'nohup killall dreamcontext-beta',
    'VAR=1 kill $(pgrep -f dreamcontext-beta)',
    'pkill -f dreamcontext',
    'X=a Y=b pkill -f dreamcontext-desktop',
    'timeout 5 pkill -f dreamcontext-desktop',
    'env FOO=1 killall dreamcontext-beta',
    `echo x && \\\nkillall dreamcontext-beta`,
  ])('refuses %s', (cmd) => {
    expect(quitsHostApp(cmd)).toBe(true);
  });

  it.each([
    // The safe install path: the bundle replaced while the app runs.
    'rm -rf /Applications/dreamcontext-beta.app && ditto /tmp/b/dreamcontext-beta.app /Applications/dreamcontext-beta.app',
    'pgrep -fl dreamcontext-desktop',
    'osascript -e \'quit app "Safari"\'',
    'pkill -f /Users/me/.claude-worktrees/dreamcontext-super-x/node_modules/.bin/vite',
    'kill -9 $(pgrep -f vite)',
    'killall nodemon-helper',
    'dreamcontext app status',
    'open -a dreamcontext-beta',
    // Words in a message or a log line are no command.
    'dreamcontext tasks log run "the guard refuses osascript quit of dreamcontext"',
    'git commit -m "guard: kill dreamcontext-beta is refused"',
    'pkill -f "node server.js"',
    'pkill -f /Users/me/projects/dreamcontext/dist/fixture-server.js',
    'ls dreamcontext 2>&1 | head',
    // A word that only CONTAINS kill is no kill (the `VAR=value` scan once stopped mid-word).
    'S=her-yeni-yetenek-skill-x; dreamcontext tasks show "$S"',
    'S=x-skill-y; dreamcontext tasks show "$S"',
    'dreamcontext skillful --help',
    'dreamcontext tasks create --kill-switch',
    'FOO=a-skill dreamcontext tasks show a',
    '',
  ])('lets %s run', (cmd) => {
    expect(quitsHostApp(cmd)).toBe(false);
  });
});

describe('hostAppQuitRefusal', () => {
  it('refuses only inside the app, and says what to do instead', () => {
    const cmd = `osascript -e 'quit app "dreamcontext-beta"'`;
    expect(hostAppQuitRefusal(cmd, IN_APP)).toBe(HOST_APP_QUIT_REFUSAL);
    expect(hostAppQuitRefusal(cmd, {} as NodeJS.ProcessEnv)).toBeNull();
    expect(HOST_APP_QUIT_REFUSAL).toMatch(/ditto/);
    expect(HOST_APP_QUIT_REFUSAL).toMatch(/Cmd-Q/);
    expect(HOST_APP_QUIT_REFUSAL).toMatch(/owner/);
  });
});
