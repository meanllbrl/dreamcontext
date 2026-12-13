/**
 * The name an agent carries on screen (owner 2026-12-13: "Super agent'ın ismi projenin kendisi",
 * "mobil uygulamada da, bildirimlerde Super gibi bir başlık kullanma"). The dashboard's half of
 * `src/lib/agent-identity.ts`, the one rule Slack, Telegram and every notification read:
 *
 * - A project's main agent (the Super Agent) IS the project: the project's registered name (the
 *   vault name the phone already lists), drawn with the project's logo (`superPictureUrl`).
 * - An AI Team member is its own title (its slug when it has none), drawn with its photo.
 *
 * Never "Super" as a name or a title on the phone.
 */
export function superAgentName(vault: string | null | undefined): string {
  return (vault ?? '').trim() || 'dreamcontext';
}

export function memberAgentName(title: string | null | undefined, slug: string): string {
  return (title ?? '').trim() || slug;
}
