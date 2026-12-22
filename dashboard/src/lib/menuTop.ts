/**
 * Where a phone menu's stack sits (moved from components/sleepy/chat/PhoneMessageActions.tsx,
 * telefon-kucuk-paket C2: the widgets' hold menu needs the rule, never the chat's actions): at its
 * anchor, pushed up so it ends above `floor`, never above `ceil`.
 */
export function menuTop(anchorTop: number, stackH: number, ceil: number, floor: number): number {
  return Math.max(ceil, Math.min(anchorTop, floor - stackH));
}
