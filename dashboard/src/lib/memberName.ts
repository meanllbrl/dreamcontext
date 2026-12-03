/** A member's title split at its first " · " into name and role ("Meta · The UA Manager"). */
export function memberNameParts(title: string | undefined | null, slug: string): { name: string; role: string } {
  const full = (title ?? '').trim() || slug;
  const at = full.indexOf(' · ');
  if (at <= 0) return { name: full, role: '' };
  return { name: full.slice(0, at).trim(), role: full.slice(at + 3).trim() };
}
