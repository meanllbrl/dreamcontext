import { agentPhotoUrl, projectLogoUrl } from '../../api/client';
import type { DeviceChats } from '../layout/newshell/drawerModel';

/**
 * The phone's avatar pictures, one place for the list, the chat header and Chat info, so all
 * three ask the same URL and the browser downloads each once. Null = no picture: the gem or
 * the letter is drawn.
 */
export function superPictureUrl(chats: Pick<DeviceChats, 'logos'>, vault: string | null): string | null {
  const stamp = vault ? chats.logos?.[vault] : undefined;
  return vault && stamp !== undefined ? projectLogoUrl(vault, stamp) : null;
}

export function memberPictureUrl(vault: string, slug: string, stamp: number | undefined): string | null {
  return typeof stamp === 'number' ? agentPhotoUrl(vault, slug, stamp) : null;
}

/** The member's photo stamp out of the published facts (the header has only its slug). */
export function memberPhotoStampOf(chats: Pick<DeviceChats, 'members'>, vault: string, slug: string): number | undefined {
  const m = chats.members?.find((e) => e.vault === vault)?.members.find((x) => x.slug === slug);
  return (m as { photo?: number } | undefined)?.photo;
}
