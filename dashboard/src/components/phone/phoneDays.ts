/**
 * The phone chat's day chips and bubble times (plan pwa-liquid-glass C5), pure. Local time: the
 * owner reads his own day.
 */

/** `YYYY-MM-DD` of `ts` in local time: the key one day chip stands for. */
export function dayKeyOf(ts: number): string {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** The chip's words: Today, Yesterday, else a short local date ("Mon 1 Dec"). */
export function phoneDayLabel(ts: number, now: number, words: { today: string; yesterday: string }): string {
  const key = dayKeyOf(ts);
  if (key === dayKeyOf(now)) return words.today;
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (key === dayKeyOf(y.getTime())) return words.yesterday;
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear();
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** A bubble's time, `HH:MM` local. */
export function bubbleTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
