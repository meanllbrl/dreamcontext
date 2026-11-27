/**
 * The Knowledge list shows no chat state (owner, 2026-11-26): the project rows there reused the
 * Chat row, so a red "needs you" count and a grey unread count appeared on a screen with no chat.
 * Source pins: every mark the drawer draws for a project row is quiet in Knowledge, as in Boards.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(__dirname, '../../dashboard/src/components/layout/newshell/ChatDrawer.tsx'), 'utf8');

describe('Knowledge list: no chat badge', () => {
  it('the project row, its mark and the Hidden group are quiet in knowledge mode', () => {
    expect(src).toContain("<ProjectRowShell row={row} quiet={mode === 'boards' || mode === 'knowledge'}");
    expect(src).toContain("<ProjectMark row={row} quiet={mode === 'boards' || mode === 'knowledge'} />");
    expect(src).toContain("quiet={mode === 'boards' || mode === 'knowledge'} />\n            {hiddenOpen");
  });
  it('Chat keeps its marks (quiet is never on for chat mode)', () => {
    expect(src).not.toMatch(/quiet=\{mode === 'chat'/);
    expect(src).not.toMatch(/quiet=\{true\}/);
  });
});
