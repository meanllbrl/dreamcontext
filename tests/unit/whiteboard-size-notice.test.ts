/**
 * A board saves at any size, but GitHub takes no file over 100 MB (owner, 2026-11-28): the board
 * warns from 80 MB, says plainly once it is over, and Sync says why it could not send it, both
 * when the board exchange stops before its push and when GitHub refuses a normal push (GH001).
 */
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOARD_SIZE_WARN_BYTES, GITHUB_FILE_LIMIT_BYTES, boardSizeNotice } from '../../dashboard/src/pages/whiteboards/boardSize.js';
import { GITHUB_FILE_LIMIT_BYTES as SERVER_LIMIT } from '../../src/lib/whiteboards/files.js';
import { classifySyncError } from '../../src/lib/git-sync/failure.js';
import { exchangeBoards } from '../../src/lib/git-sync/board-exchange.js';
import { hostFileSizeNote } from '../../src/lib/git-sync/sync-engine.js';
import { syncOutcome } from '../../dashboard/src/pages/whiteboards/syncOutcome.js';
import type { BrainSyncResult } from '../../dashboard/src/hooks/useBrainStatus.js';

const MB = 1024 * 1024;
const ROOT = join(__dirname, '..', '..');

describe('the board size notice', () => {
  it('the page and the server hold the same GitHub limit; the warning starts at 80 MB', () => {
    expect(GITHUB_FILE_LIMIT_BYTES).toBe(SERVER_LIMIT);
    expect(BOARD_SIZE_WARN_BYTES).toBe(80 * MB);
  });

  it('nothing under 80 MB, a caution up to 100 MB, the over line past it', () => {
    expect(boardSizeNotice(null)).toBeNull();
    expect(boardSizeNotice(7.7 * MB)).toBeNull();
    expect(boardSizeNotice(80 * MB - 1)).toBeNull();
    expect(boardSizeNotice(80 * MB)).toEqual({ tone: 'warn', key: 'whiteboard.size.near', vars: { mb: 80 } });
    expect(boardSizeNotice(100 * MB)).toEqual({ tone: 'warn', key: 'whiteboard.size.near', vars: { mb: 100 } });
    expect(boardSizeNotice(100 * MB + 1)?.tone).toBe('bad');
    expect(boardSizeNotice(130 * MB)).toEqual({ tone: 'bad', key: 'whiteboard.size.over', vars: { mb: 130 } });
  });

  it('both lines are in English and Turkish, one sentence each, no em dash, and the editor shows it', () => {
    const i18n = readFileSync(join(ROOT, 'dashboard/src/context/I18nContext.tsx'), 'utf8');
    const tr = i18n.slice(i18n.indexOf('const TR_PARTIAL'));
    const en = i18n.slice(0, i18n.indexOf('const TR_PARTIAL'));
    for (const k of ['whiteboard.size.near', 'whiteboard.size.over']) {
      for (const dict of [en, tr]) {
        const m = new RegExp(`'${k.replace(/\./g, '\\.')}':\\s*'((?:[^'\\\\]|\\\\.)*)'`).exec(dict);
        expect(m, k).not.toBeNull();
        expect(m![1]).toContain('{mb}');
        expect(m![1]).toContain('100 MB');
        expect(m![1]).not.toContain('—');
      }
    }
    const editor = readFileSync(join(ROOT, 'dashboard/src/components/whiteboard/WhiteboardEditor.tsx'), 'utf8');
    expect(editor).toContain('boardSizeNotice(bytes)');
    expect(editor).toContain('data-testid="wb-size-notice"');
  });
});

describe('Sync says why a too-big board did not travel', () => {
  const gh001 = 'git push failed: remote: error: Trace: 1a2b\nremote: error: See https://gh.io/lfs for more information.\nremote: error: File _dream_context/whiteboards/ana/ana.excalidraw.md is 120.50 MB; this exceeds GitHub\'s file size limit of 100.00 MB\nremote: error: GH001: Large files detected. You may want to try Git Large File Storage.\n ! [remote rejected] main -> main (pre-receive hook declined)';

  it('GitHub\'s GH001 refusal is its own kind, naming the file, never "permission" or "retry"', () => {
    const f = classifySyncError(gh001, 'https://github.com/acme/brain.git');
    expect(f.kind).toBe('too-large');
    expect(f.recovery).toBe('manual');
    expect(f.message).toContain('ana.excalidraw.md is 120.50 MB');
    expect(f.message).toContain("GitHub's 100 MB file limit");
    expect(f.message).not.toContain('—');
  });

  it('the sync engine\'s own note (the real push path) is the same kind, its way out kept word for word', () => {
    const note = hostFileSizeNote('_dream_context/whiteboards/ana/ana.excalidraw.md', 'origin/main');
    const f = classifySyncError(note);
    expect(f.kind).toBe('too-large');
    expect(f.message).toBe(note);
    expect(f.message).toContain('git reset --soft origin/main');
    expect(classifySyncError(hostFileSizeNote('')).kind).toBe('too-large');
  });

  it('the Sync button says the reason alone, not "Sync failed"', () => {
    const f = classifySyncError(gh001);
    const base = { pulledUpdates: 0, scrub: { blocks: [], warns: [] } };
    const err = syncOutcome({ ...base, action: 'error', failure: f } as unknown as BrainSyncResult);
    expect(err).toEqual({ tone: 'bad', lines: [{ key: 'whiteboard.sync.note', vars: { note: f.message } }] });
    const note = 'The board "ana" is 120 MB, over GitHub\'s 100 MB file limit, so no board was sent.';
    const waiting = syncOutcome({ ...base, action: 'awaiting-agent', boards: { sent: 0, received: 0, waiting: 0, stopped: 'too-large', note } } as unknown as BrainSyncResult);
    expect(waiting.tone).toBe('bad');
    expect(waiting.lines[0]).toEqual({ key: 'whiteboard.sync.note', vars: { note } });
  });
});

describe('the board exchange stops before a push GitHub would refuse', () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-size-')));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf-8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

  it('names the board and its size, sends nothing, and leaves the remote as it was', async () => {
    const remote = join(tmp, 'remote.git');
    const work = join(tmp, 'work');
    git(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
    git(tmp, 'clone', '-q', remote, work);
    git(work, 'checkout', '-q', '-b', 'main');
    writeFileSync(join(work, 'README.md'), 'x\n');
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'init');
    git(work, 'push', '-q', 'origin', 'main');
    const tipBefore = git(work, 'rev-parse', 'origin/main');
    const board = join(work, '_dream_context', 'whiteboards', 'ana');
    mkdirSync(board, { recursive: true });
    writeFileSync(join(board, 'ana.excalidraw.md'), 'b'.repeat(4096));

    const r = await exchangeBoards({
      gitCwd: work, contextRoot: join(work, '_dream_context'), prefix: '_dream_context/', remote: 'origin', branch: 'main',
      network: async (fn) => fn(process.env), fileLimitBytes: 2048,
    });
    expect(r.stopped).toBe('too-large');
    expect(r.sent).toBe(0);
    expect(r.note).toMatch(/^The board "ana" is \d+ MB, over GitHub's 100 MB file limit, so no board was sent\./);
    expect(git(remote, 'rev-parse', 'main')).toBe(tipBefore);
  });
});
