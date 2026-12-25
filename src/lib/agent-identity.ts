/**
 * Who an agent is, as every surface names and draws it (owner 2026-12-13: "Super agent'ın ismi
 * projenin kendisi ve profil fotoğrafı da projenin ikonu olmalı", "ai team üyesi olsaydı da üyenin
 * ismi ve profil fotoğrafı olmalı", then for the phone and every notification "Super gibi bir
 * başlık kullanma, aynı mantıkta isimleri düzenle"). One place, read by Slack, Telegram, the
 * phone's pushes and in-app notices, and the Mac's banners:
 *
 * - A project's main agent (the Super Agent) IS the project: the project's registered name (the
 *   vault name, "dreamcontext", never the folder's "dreamcontext-brain") and the project's logo.
 * - An AI Team member is its own title and photo.
 *
 * No surface writes "Super" as a name or a title. The dashboard mirrors the rule in
 * `dashboard/src/lib/agentName.ts`.
 */
import { getAgent } from './agents/store.js';
import { resolveMemberPhoto } from './automations/store.js';
import { superVaultName } from './super/inbox.js';
import { memberOfSuperId, superOfSession } from './super/store.js';
import { findContainedVaultLogo } from './vault-logo.js';

/** Which agent: `super` is the project's main agent, anything else an AI Team member's slug. */
export type AgentTarget = 'super' | (string & {});

/** The name an agent carries: the project's for the main agent, else the member's title (its
 *  slug when it has none). */
export function agentDisplayName(o: { target: AgentTarget; memberName?: string | null; projectName: string }): string {
  if (o.target === 'super') return o.projectName.trim() || 'dreamcontext';
  return (o.memberName ?? '').trim() || o.target;
}

/** The picture file an agent shows: the project logo for the main agent, else the member's photo. */
export function agentPictureFile(contextRoot: string, target: AgentTarget): string | null {
  try {
    if (target === 'super') return findContainedVaultLogo(contextRoot)?.path ?? null;
    const agent = getAgent(contextRoot, target);
    return agent ? resolveMemberPhoto(contextRoot, agent.slug, agent.photo) : null;
  } catch {
    return null;
  }
}

/** Who speaks in a Super session: its project's main agent, or the AI Team member whose Super it
 *  is. Null for any other chat (the owner's own chats keep their own titles). */
export interface SessionSpeaker {
  who: 'super' | 'member';
  name: string;
  /** The member's slug; absent for the project's main agent. */
  slug?: string;
}

export function sessionSpeaker(sessionId: string): SessionSpeaker | null {
  const ref = superOfSession(sessionId);
  if (!ref) return null;
  const slug = memberOfSuperId(ref.superId);
  if (slug) {
    let title: string | null = null;
    try { title = getAgent(ref.root, slug)?.title ?? null; } catch { title = null; }
    return { who: 'member', slug, name: agentDisplayName({ target: slug, memberName: title, projectName: '' }) };
  }
  let project = '';
  try { project = superVaultName(ref.root); } catch { project = ''; }
  return { who: 'super', name: agentDisplayName({ target: 'super', projectName: project }) };
}
