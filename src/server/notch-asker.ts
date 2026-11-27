import { join, resolve } from 'node:path';
import { findVaultLogo } from '../lib/vault-logo.js';
import { listVaults } from '../lib/vaults.js';
import { getAgent } from '../lib/agents/store.js';
import { resolveMemberPhoto } from '../lib/automations/store.js';
import { memberOfSuperId, superOfSession } from '../lib/super/store.js';
import type { SuperId } from '../lib/super/types.js';

/**
 * WHO asks, for the notch's question card (plan centik-soru-dynamic C1): the face and the short
 * name in the camera row. The project's own Super ("Super", the project's logo), a member Super
 * (the AI Team member's name and photo), or a plain chat ("Claude", the project's logo). Anything
 * that cannot be resolved is a plain chat: never dropped, never another asker's look.
 */
export type AskerKind = 'super' | 'member' | 'chat';

export interface NotchAsker {
  kind: AskerKind;
  name: string;
  /** A member's slug (its photo route). */
  slug?: string;
  hasPhoto?: boolean;
  /** The project has a logo (`_dream_context/assets/logo.*`); its mtime busts the image cache. */
  logo?: boolean;
  logoStamp?: number | null;
}

export interface AskerDeps {
  /** The logo of a context root, or null. */
  logoOf(contextRoot: string): { mtimeMs: number } | null;
  /** A registered vault's context root by its name, or null. */
  rootOfVault(vault: string): string | null;
  /** An AI Team member of a project: its title and whether a photo resolves. */
  member(contextRoot: string, slug: string): { title: string; hasPhoto: boolean } | null;
  /** The super a chat session IS (its own chat), or null. */
  superOf(sessionId: string): { root: string; superId: SuperId } | null;
}

export const realAskerDeps = (): AskerDeps => {
  // One request reads each project's logo and the registry once.
  const logos = new Map<string, { mtimeMs: number } | null>();
  let vaults: Map<string, string> | null = null;
  return {
    logoOf(root) {
      const key = resolve(root);
      if (!logos.has(key)) logos.set(key, findVaultLogo(key));
      return logos.get(key) ?? null;
    },
    rootOfVault(vault) {
      if (!vaults) {
        vaults = new Map();
        for (const v of listVaults()) if (!vaults.has(v.name)) vaults.set(v.name, join(resolve(v.path), '_dream_context'));
      }
      return vaults.get(vault) ?? null;
    },
    member(root, slug) {
      const agent = getAgent(root, slug);
      if (!agent) return null;
      return { title: agent.title || slug, hasPhoto: resolveMemberPhoto(root, agent.slug, agent.photo) !== null };
    },
    superOf: superOfSession,
  };
};

function logoFields(root: string | null, deps: AskerDeps): Pick<NotchAsker, 'logo' | 'logoStamp'> {
  const logo = root ? deps.logoOf(root) : null;
  return { logo: logo !== null, logoStamp: logo ? Math.round(logo.mtimeMs) : null };
}

/**
 * The asker of one glance row. `superId` + `root` when the row IS a super's queue head
 * (`superAttentionRows`); else the session is looked up (the main Super's own asking chat in the
 * plain list), and anything else is a plain chat.
 */
export function askerFor(
  row: { vault: string; sessionId: string; root?: string; superId?: SuperId | null },
  deps: AskerDeps,
): NotchAsker {
  const ref = row.superId && row.root ? { root: row.root, superId: row.superId } : deps.superOf(row.sessionId);
  if (ref) {
    if (ref.superId === 'main') return { kind: 'super', name: 'Super', ...logoFields(ref.root, deps) };
    const slug = memberOfSuperId(ref.superId);
    const m = slug ? deps.member(ref.root, slug) : null;
    if (slug && m) return { kind: 'member', name: m.title, slug, hasPhoto: m.hasPhoto };
    return { kind: 'chat', name: 'Claude', ...logoFields(ref.root, deps) };
  }
  return { kind: 'chat', name: 'Claude', ...logoFields(deps.rootOfVault(row.vault), deps) };
}
