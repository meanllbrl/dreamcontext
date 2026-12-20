/**
 * A widget's tap that opens a project's Agenda (widget-ekleme-2 C7), as its own small module
 * (moved from PhoneSuperDoors.tsx, telefon-kucuk-paket C2): the home asks, the Super chat's sheet
 * (in the `chat` part) takes the request once it is on screen.
 */

/** Where a dreamcontext widget's tap lands in the Agenda: its top, or the Super's own lines. */
export type AgendaFocus = 'waiting' | 'now';
export const AGENDA_EVENT = 'dc-phone-agenda';
/** A tap waits this long for its project's Super chat to come up (a cold project is prepared first). */
const AGENDA_WAIT_MS = 20_000;
let pendingAgenda: { vault: string; focus: AgendaFocus; at: number } | null = null;

/** The Widgets tab asks the `main` Super chat of `vault` to open its Agenda (at `focus`) once it is on screen. */
export function requestPhoneAgenda(vault: string, focus: AgendaFocus): void {
  pendingAgenda = { vault, focus, at: Date.now() };
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(AGENDA_EVENT));
}

/** The request for `vault`, taken once (null: none, another project's, or too old). */
export function takePhoneAgenda(vault: string, now = Date.now()): AgendaFocus | null {
  const p = pendingAgenda;
  if (!p || p.vault !== vault) return null;
  pendingAgenda = null;
  return now - p.at <= AGENDA_WAIT_MS ? p.focus : null;
}

