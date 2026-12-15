import { statSync } from 'node:fs';
import { resolveMemberPhoto } from '../automations/store.js';
import { getAgent } from '../agents/store.js';
import { findContainedVaultLogo } from '../vault-logo.js';

/**
 * What the phone's list is told about pictures: only a STAMP (the file's mtime), never a path.
 * Present = there is a picture to ask for, and the stamp busts the cache when it is replaced.
 */
export function projectLogoStamp(contextRoot: string): number | undefined {
  const logo = findContainedVaultLogo(contextRoot);
  return logo ? Math.round(logo.mtimeMs) : undefined;
}

/** The member's photo exactly as `GET /api/agents/:slug/photo` resolves it (global ones too). */
export function memberPhotoStamp(contextRoot: string, slug: string): number | undefined {
  try {
    const agent = getAgent(contextRoot, slug);
    const abs = agent ? resolveMemberPhoto(contextRoot, agent.slug, agent.photo) : null;
    return abs ? Math.round(statSync(abs).mtimeMs) : undefined;
  } catch {
    return undefined;
  }
}
