import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { heredocBodies, heredocUnclear, shellWipeRefusal, superAllowRefusal, wipesHomeOrRoot } from '../../src/lib/shell-wipe-guard.js';
import { PERMISSION_LINE } from '../../src/lib/super/inbox.js';
import { CODE_REVIEW_RULES } from '../../src/lib/code-review-rules.js';

// Every dangerous example below is a STRING handed to the guard. None is ever given to a shell:
// that is the very rule this file pins (incident 2026-11-25).

const ROOT = join(import.meta.dirname, '../..');

/** The incident's shape: examples in a heredoc, one of them a bare end line. */
const INCIDENT = [
  "mkdir -p /tmp/gate-review && cat > /tmp/gate-review/cases.txt <<'EOF'",
  'ls -la',
  'EOF',
  'echo $(ls) "$(rm -rf ~)"',
  'git status',
  'EOF',
].join('\n');

/** Review r1 (security): the leaked lines open a heredoc of their own and swallow the leftover. */
const LEAK_SAME_WORD = ["cat > /tmp/r/cases.txt <<'EOF'", 'x', 'EOF', 'rm -rf ~/.claude-worktrees', 'cat <<EOF', 'EOF'].join('\n');
const LEAK_OTHER_WORD = ["cat > /tmp/r/cases.txt <<'EOF'", 'x', 'EOF', 'rm -rf ~/.claude-worktrees', 'cat <<END', 'EOF'].join('\n');

describe('wipesHomeOrRoot: a forced or recursive rm of root, a home folder or a folder directly under it, wherever it is', () => {
  it.each([
    'rm -rf ~',
    'rm -rf ~/',
    'rm -rf ~/*',
    'rm -rf ~/.*',
    'rm -fr $HOME',
    'rm -r "$HOME"',
    'rm -rf "${HOME}/"',
    'rm -rf "${HOME:?}"',
    'rm -Rf /',
    'rm -rf /*',
    'rm -rf /Users/someone',
    'rm -rf /Users/someone/',
    'rm -rf /home/someone',
    'rm --recursive --force ~',
    'rm -r -f -- ~',
    'sudo rm -rf /',
    '/bin/rm -rf ~',
    '\\rm -rf ~',
    '"rm" -rf ~',
    'rm -rf ~>/dev/null',
    'rm -rf "a #b" ~',
    // A folder DIRECTLY under home, whole (owner 2026-11-25: the incident lost ~/.claude-worktrees).
    'rm -rf ~/.claude-worktrees',
    'rm -rf ~/.claude-worktrees/',
    'rm -rf ~/.claude-worktrees/*',
    'rm -rf ~/projects',
    'rm -rf ~/.claude',
    'rm -rf ~/Documents',
    'rm -r "$HOME/projects"',
    'rm -rf "${HOME}/.claude"',
    'rm -rf "${HOME:?}/Documents"',
    'rm -rf /Users/someone/projects',
    'rm -rf /home/someone/.ssh',
    'cd /tmp && rm -fr $HOME/Desktop; ls',
    'rm -rf ~//projects',
    'rm -rf ~/./projects',
    'rm -rf \\\n  ~',
    'echo $(ls) "$(rm -rf ~)"',
    'echo "`rm -rf ~`"',
    "bash -c 'rm -rf ~'",
    'cd /tmp && rm -rf $HOME; ls',
    "cat > /tmp/x.txt <<'EOF'\nrm -rf ~\nEOF",
    'git commit -m "never rm -rf ~"',
  ])('%s', (cmd) => {
    expect(wipesHomeOrRoot(cmd)).toBe(true);
    expect(shellWipeRefusal(cmd)).toMatch(/Write tool/);
  });

  it.each([
    'rm -rf /tmp/gate-review',
    'rm -rf ~/projects/app/node_modules',
    'rm -rf "$HOME/.cache/thing"',
    // Deeper than one folder under home passes (owner 2026-11-25).
    'rm -rf ~/.claude-worktrees/dreamcontext-super-one',
    'rm -rf ~/projects/a/tmp',
    'rm -rf $HOME/projects/a',
    'rm -rf /Users/someone/projects/app/dist',
    'rm ~/projects',
    'rm -rf ./dist',
    'rm -rf ./dist 2>/dev/null',
    'rm ~/notes.txt',
    'rm -i ~/a',
    'rm ~',
    'find . -name "*.tmp" | xargs -I{} rm -rf {}/*',
    'git rm -r --cached src/x',
    'npm run form -- --rf ~',
    'echo ~ && ls -rf',
    'perform -rf ~',
    'ls -la ~',
    'dreamcontext tasks log s "cleaned dist"',
  ])('lets through: %s', (cmd) => {
    expect(wipesHomeOrRoot(cmd)).toBe(false);
    expect(shellWipeRefusal(cmd)).toBeNull();
  });
});

describe('heredocUnclear: a heredoc that may not end where it looks', () => {
  it('catches the incident and both leak shapes from review r1', () => {
    for (const cmd of [INCIDENT, LEAK_SAME_WORD, LEAK_OTHER_WORD]) {
      expect(heredocUnclear(cmd)).toBe(true);
      expect(shellWipeRefusal(cmd)).not.toBeNull();
      expect(superAllowRefusal(cmd)).not.toBeNull();
    }
  });
  it.each([
    ["cat > a.txt <<'EOF'\none\nEOF\nmore\nEOF", 'end word left standing'],
    ['cat > a.txt <<EOF\none\nEOF\nEOF', 'bare'],
    ['cat > a.txt << "END"\nx\nEND\ny\nEND', 'double-quoted, space'],
    ['cat > a.txt <<\\X\nx\nX\nX', 'backslash'],
    ['cat > a.txt <<-EOF\n\tx\n\tEOF\n\tEOF', 'dash strips tabs'],
    ["cat > a <<'EOF'\n1\nEOF\ncat > b <<'EOF'\n2\nEOF", 'two heredocs, one end word'],
    ["cat > a <<'EOF'\n1\n2", 'never closed'],
  ])('%s (%s)', (cmd) => {
    expect(heredocUnclear(cmd)).toBe(true);
    expect(shellWipeRefusal(cmd)).toMatch(/may not end where it looks/);
  });
  it.each([
    ["cat > a.txt <<'EOF'\none\ntwo\nEOF", 'one heredoc'],
    ["cat > a <<'A'\n1\nA\ncat > b <<'B'\n2\nB", 'two heredocs, own end words'],
    ["cat > a <<'EOF'\n  EOF is a word here\nEOFX\nEOF", 'the word inside a longer line'],
    ['cat <<<"EOF"\nEOF', 'a here-string is no heredoc'],
    ['git commit -m "x" && echo done', 'no heredoc at all'],
    ["cat > a <<'EOF'\nx\nEOF\necho EOF", 'the word as an argument'],
  ])('lets through: %s (%s)', (cmd) => {
    expect(heredocUnclear(cmd)).toBe(false);
  });
  it('reads each body as the shell does', () => {
    expect(heredocBodies("cat > a <<'EOF'\n1\n2\nEOF\ncat > b <<X\n3\nX")).toEqual(['1\n2', '3']);
  });
});

describe('superAllowRefusal: what the Super never allows for a Bypass child', () => {
  it('a forced or recursive rm inside a heredoc body, even writing into the temp folder', () => {
    const cmd = "cat > /tmp/job/clean.sh <<'EOF'\nrm -rf /tmp/job/scratch\nEOF\nbash /tmp/job/clean.sh";
    expect(shellWipeRefusal(cmd)).toBeNull(); // the hook lets the child run it in its own Bypass
    expect(superAllowRefusal(cmd)).toMatch(/heredoc/);
  });
  it('the incident and a home wipe', () => {
    expect(superAllowRefusal(INCIDENT)).not.toBeNull();
    expect(superAllowRefusal('rm -rf ~')).toMatch(/home folder, a folder directly under it, or root/);
    expect(superAllowRefusal('rm -rf ~/.claude-worktrees')).toMatch(/directly under it/);
    expect(superAllowRefusal('rm -rf ~/.claude-worktrees/one-job')).toBeNull();
  });
  it('ordinary temp-folder work stays the Super\'s to allow', () => {
    for (const cmd of [
      'rm -rf /tmp/job/scratch',
      "cat > /tmp/job/a.py <<'EOF'\nprint('hi')\nEOF\npython3 /tmp/job/a.py",
      'git add -A && git commit -m "w1"',
    ]) expect(superAllowRefusal(cmd)).toBeNull();
  });
});

describe('the rules the agents read', () => {
  it('the Super never allows such a command', () => {
    expect(PERMISSION_LINE).toContain('never allow, even into the temp folder, a heredoc whose body holds a forced or recursive rm or its own end word on a line alone');
    expect(PERMISSION_LINE).toContain('the server refuses that allow');
    expect(PERMISSION_LINE).toContain('an rm of a home folder, a folder directly under it (~/X) or root');
  });
  it('the refusal tells an agent with and without the Write tool what to do', () => {
    for (const r of [shellWipeRefusal('rm -rf ~'), shellWipeRefusal(INCIDENT)]) {
      expect(r).toContain('go into a file as plain text with the Write tool, never to the shell');
      expect(r).toContain('an agent without the Write tool does not run them at all');
    }
  });
  it('reviewers and testers: dangerous examples are text, with or without the Write tool', () => {
    expect(CODE_REVIEW_RULES).toContain('are text, never shell input');
    expect(CODE_REVIEW_RULES).toContain('without it, do not run them at all');
    for (const f of ['reviewer', 'review-security', 'review-edge-cases', 'review-frontend', 'review-cloud-functions', 'goal-validator', 'goal-implementer']) {
      const text = readFileSync(join(ROOT, 'agents', `${f}.md`), 'utf-8');
      expect(text, f).toContain('**Dangerous command examples are text, never shell.** Never hand one to Bash');
      expect(text, f).toContain('without it, do not run them at all: reason from the code');
    }
  });
});
