/**
 * The owner's board reference through the REAL built prompt hook: a message whose own words end
 * with a page tail naming a board selection gets one nonce-fenced DATA block with exactly the
 * selected elements, in a plain Chat prompt and in the Super's shape (his text + tail, then the
 * owner-msg block); an automation run gets none. Fictional project, fake HOME.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWhiteboard, mutateWhiteboard } from '../../src/lib/whiteboards/store.js';
import { ownerMsgBlock } from "../../src/lib/super/types.js";
import type { WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';

const CLI = join(__dirname, '../..', 'dist', 'index.js');

let root: string;
let home: string;
let proj: string;
let slug: string;

const el = (o: Partial<WhiteboardElement> & { id: string; type: string }): WhiteboardElement =>
  ({ version: 1, versionNonce: 1, isDeleted: false, x: 0, y: 0, width: 100, height: 40, angle: 0, seed: 1, groupIds: [], ...o }) as WhiteboardElement;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-hook-focus-')));
  home = join(root, 'home');
  proj = join(root, 'acme-shop');
  const ctx = join(proj, '_dream_context');
  for (const d of [join(home, '.dreamcontext'), join(ctx, 'core'), join(ctx, 'state'), join(ctx, 'knowledge')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ctx, 'core', '0.soul.md'), '---\nname: "acme-shop"\ntype: soul\nupdated: "2026-01-02"\n---\n\n## Project Identity\n\nA fictional storefront.\n');
  writeFileSync(join(ctx, 'state', '.config.json'), JSON.stringify({ platforms: [], packs: [], multiProduct: false, setupVersion: '1' }));
  slug = createWhiteboard(ctx, 'Release plan').slug;
  await mutateWhiteboard(ctx, slug, (b) => {
    b.elements.push(
      el({ id: 'aa1', type: 'rectangle' }),
      el({ id: 'bb2', type: 'rectangle', y: 60 }),
      el({ id: 'cc3', type: 'rectangle', y: 120 }),
      el({ id: 'dd4', type: 'rectangle', x: 6000 }),
    );
  });
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, DREAMCONTEXT_BRAIN_SYNC: '0', DREAMCONTEXT_RECALL_CLOUD: '0', CLAUDE_PROJECT_DIR: proj, ...extra };
  for (const k of ['DREAMCONTEXT_CHAT_TAB', 'CLAUDE_CODE_SESSION_ID', 'DREAMCONTEXT_CONTEXT_BY', 'DREAMCONTEXT_AGENT_CHAT', 'DREAMCONTEXT_DRAW_HOOK', 'DREAMCONTEXT_AUTOMATION_SLUG', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) {
    if (!(k in extra)) delete e[k];
  }
  return e;
}

function prompt(text: string, extra: Record<string, string> = {}): string {
  const r = spawnSync(process.execPath, [CLI, 'hook', 'user-prompt-submit'], {
    cwd: proj, env: env(extra), input: JSON.stringify({ prompt: text, session_id: 'acme-focus-1' }), encoding: 'utf-8', timeout: 60_000,
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

const tail = () => `\n\n[On page whiteboards board=${slug} sel=3 box=0,0,100,160 ids=aa1,bb2,cc3]`;
const fences = (out: string) => out.match(/--- OWNER'S BOARD REFERENCE [A-Za-z0-9]+ ---/g) ?? [];

function expectBlock(out: string): void {
  expect(fences(out)).toHaveLength(1);
  const nonce = fences(out)[0].split(' ')[4];
  expect(out).toContain(`--- END OWNER'S BOARD REFERENCE ${nonce} ---`);
  for (const id of ['aa1', 'bb2', 'cc3']) expect(out).toContain(`- ${id}: {`);
  expect(out).not.toContain('- dd4: {');
}

describe.skipIf(!existsSync(CLI))('prompt hook: the owner\'s board reference', () => {
  it('a plain Chat prompt ending with the tail gets one fenced block with exactly the three ids', () => {
    expectBlock(prompt(`bunları büyüt${tail()}`));
  }, 120_000);

  it('the Super shape (his text + tail, then the owner-msg block) gets the same block', () => {
    expectBlock(prompt(`bunları büyüt${tail()}\n${ownerMsgBlock("bunları büyüt")}`));
  }, 120_000);

  it('an automation run gets no block', () => {
    expect(fences(prompt(`bunları büyüt${tail()}`, { DREAMCONTEXT_AUTOMATION_SLUG: 'gece' }))).toHaveLength(0);
  }, 120_000);

  it('a prompt without a tail gets no block', () => {
    expect(fences(prompt('bunları büyüt'))).toHaveLength(0);
  }, 120_000);
});
