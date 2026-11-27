/**
 * A `flag` Claude start carries `--settings <file>` at the FRONT of its argv (src/lib/claude-launch.ts).
 * Tests that assert the caller's own argv shape read it through {@link claudeArgs}: it checks the
 * pair is there and its file holds every share-edge deny entry, then returns the rest.
 */
import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { FLAG_EXTRA_DENY, SHARE_EDGE_DENY } from '../../src/lib/claude-settings.js';

/** The deny entries of the settings file at `path` (asserting it holds all of the share-edge ones). */
export function expectLaunchSettingsFile(path: string): string[] {
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { permissions?: { deny?: string[] } };
  const deny = parsed.permissions?.deny ?? [];
  for (const d of [...SHARE_EDGE_DENY, ...FLAG_EXTRA_DENY]) expect(deny, `launch settings ${path} lacks ${d}`).toContain(d);
  return deny;
}

/** `argv` without its leading `--settings <file>` pair, asserting the pair and its deny entries. */
export function claudeArgs(argv: readonly string[]): string[] {
  expect(argv[0], `a flag start's argv opens with --settings: ${JSON.stringify(argv.slice(0, 3))}`).toBe('--settings');
  expectLaunchSettingsFile(argv[1]);
  return argv.slice(2);
}

/** The settings file a flag start's argv names (asserting it is at the front). */
export function launchSettingsOf(argv: readonly string[]): string {
  expect(argv[0]).toBe('--settings');
  return argv[1];
}

type LaunchModule = typeof import('../../src/lib/claude-launch.js');

/**
 * A `vi.mock('../../src/lib/claude-launch.js', ...)` factory body: the real launcher (guards,
 * settings file) with the binary pinned to `bin`, so a test's argv never depends on whether this
 * machine has claude installed (no login-shell fallback wrapping the argv).
 *   vi.mock('../../src/lib/claude-launch.js', async (orig) =>
 *     (await import('../helpers/launch-argv.js')).pinClaudeBin(await orig(), '/fake/bin/claude'));
 */
export function pinClaudeBin(real: LaunchModule, bin: string): LaunchModule {
  const claudeCommand: LaunchModule['claudeCommand'] = (guard, argv, opts = {}) => {
    if (guard === 'not-claude') return real.claudeCommand(guard, argv, opts);
    const cmd = real.claudeCommand(guard, argv, { ...opts, bin: 'word' });
    return opts.bin === 'word' ? cmd : { ...cmd, file: bin, resolved: true };
  };
  return { ...real, claudeCommand, claudeInstalled: () => true, claudeBinForDisplay: () => bin };
}
