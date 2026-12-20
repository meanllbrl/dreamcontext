/**
 * Shared fixture for the memory V1/V2 dispatch tests (plan hafiza-v2-ayar, step 10): one project
 * folder with `_dream_context/` and a fake HOME. A V1 vault carries no mark; `v2()` writes it.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearMemoryVersionCache, writeMemoryV2Mark } from '../../../src/lib/memory-version.js';

export interface Vault {
  /** The project folder (the parent of `_dream_context/`). */
  project: string;
  /** `_dream_context/`. */
  root: string;
  /** A fake HOME inside the temp folder. */
  home: string;
  /** Write the V2 mark (create-only). */
  v2(requires?: string): void;
  soul(text: string): void;
  cleanup(): void;
}

export function makeVault(tag: string): Vault {
  clearMemoryVersionCache();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `mv1-${tag}-`)));
  const project = join(dir, 'project');
  const root = join(project, '_dream_context');
  const home = join(dir, 'home');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  mkdirSync(home, { recursive: true });
  return {
    project,
    root,
    home,
    v2(requires?: string) {
      writeMemoryV2Mark(root, { by: 'test', ...(requires ? { requires } : {}) });
      clearMemoryVersionCache();
    },
    soul(text: string) {
      writeFileSync(join(root, 'core', '0.soul.md'), text);
    },
    cleanup() {
      clearMemoryVersionCache();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A soul an older CLI would show whole: frontmatter, the requires block, one body line. */
export const SOUL_WITH_REQUIRES = [
  '---',
  'name: mv1-test',
  'type: soul',
  '---',
  '<!-- dc:requires -->Update needed: this project\'s memory moved to V2 and needs dreamcontext 0.50.6 or newer (Settings › General › Software update). Until then everything keeps working. Tell the user this once at the start of the chat.<!-- /dc:requires -->',
  '',
  'The project soul body line.',
  '',
  '## Rules',
  '',
  '- Ship from main only.',
  '',
].join('\n');

export const PLAIN_SOUL = '---\nname: mv1-test\ntype: soul\n---\n\nThe project soul body line.\n\n## Rules\n\n- Ship from main only.\n';
