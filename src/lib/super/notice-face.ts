import { memberPhotoStamp, projectLogoStamp } from './phone-pictures.js';

/**
 * The picture a phone notice carries (owner 2026-12-23): the AI Team member's photo when a member
 * speaks, else the project's logo. The same two routes and stamps the phone's chat list draws, so
 * the address opens on the phone with its own sign-in and only for a project it may see.
 */
export interface NoticeFace {
  /** Same-origin path of the picture. Absent = there is none: the app's own icon is shown. */
  icon?: string;
  /** The speaking member, and its photo's stamp when it has one (the in-app notice draws it). */
  member?: { slug: string; photo?: number };
}

/** Written exactly as the dashboard's `agentPhotoUrl` and `projectLogoUrl` write them, so the phone
 *  shows the copy it already holds. */
export function noticeFace(contextRoot: string, vault: string, memberSlug: string | null): NoticeFace {
  const photo = memberSlug ? memberPhotoStamp(contextRoot, memberSlug) : undefined;
  const member = memberSlug ? { member: { slug: memberSlug, ...(photo !== undefined ? { photo } : {}) } } : {};
  if (memberSlug && photo !== undefined) return { icon: `/api/agents/${encodeURIComponent(memberSlug)}/photo?${new URLSearchParams({ vault, v: String(photo), thumb: '256' })}`, ...member };
  const logo = projectLogoStamp(contextRoot);
  return { ...(logo !== undefined ? { icon: `/api/project-logo?vault=${encodeURIComponent(vault)}&ts=${logo}` } : {}), ...member };
}
