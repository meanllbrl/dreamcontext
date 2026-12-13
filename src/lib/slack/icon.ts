/**
 * An agent's Slack app icon (owner 2026-12-13: "the Super's app is the project, with the project's
 * picture; a member's is the member's name and photo"). The picture is the project's logo
 * (`_dream_context/assets/logo.*`, the one the side menu shows) for a project's main agent, the
 * member's own photo for an AI Team member. Slack takes 512 to 2000 px: the picture is made a
 * 1024 px square PNG (fitted, padded) by macOS `sips`, in a private temp folder removed after.
 * Null when there is no picture, or it could not be converted (the app then keeps Slack's default).
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { getAgent } from '../agents/store.js';
import { resolveMemberPhoto } from '../automations/store.js';
import { findContainedVaultLogo } from '../vault-logo.js';

const run = promisify(execFile);
export const SLACK_ICON_PX = 1024;

/** The picture file an agent's app shows: the project logo for the main agent, else the member's photo. */
export function slackIconSource(contextRoot: string, target: string): string | null {
  try {
    if (target === 'super') return findContainedVaultLogo(contextRoot)?.path ?? null;
    const agent = getAgent(contextRoot, target);
    return agent ? resolveMemberPhoto(contextRoot, agent.slug, agent.photo) : null;
  } catch {
    return null;
  }
}

/** `src` as a {@link SLACK_ICON_PX} square PNG, or null. macOS only (the Slack side runs in the Mac app). */
export async function slackIconPng(src: string | null, o: { sips?: string } = {}): Promise<Buffer | null> {
  if (!src || process.platform !== 'darwin') return null;
  const dir = mkdtempSync(join(tmpdir(), 'dc-slack-icon-'));
  const out = join(dir, 'icon.png');
  try {
    const n = String(SLACK_ICON_PX);
    await run(o.sips ?? '/usr/bin/sips', ['-s', 'format', 'png', '-Z', n, '--padToHeightWidth', n, n, src, '--out', out], { timeout: 20_000 });
    const png = readFileSync(out);
    return png.length > 0 ? png : null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
