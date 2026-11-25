import { useEffect, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import type { TelegramStatusRow } from '../../api/telegram';

/** Minutes since an ISO time, at least 1. */
export function minutesSince(iso: string, now: number = Date.now()): number {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? Math.max(1, Math.round((now - at) / 60_000)) : 1;
}

/** The longest-running outage among the rows, or null while Telegram answers every bot. */
export function oldestUnreachable(rows: readonly (TelegramStatusRow | null | undefined)[]): string | null {
  const all = rows.map((r) => r?.unreachableSince).filter((v): v is string => typeof v === 'string').sort();
  return all[0] ?? null;
}

/** How often the shown duration is worked out again while the line is up. */
const TICK_MS = 30_000;

/** "Telegram'a ulaşılamıyor": the poll keeps retrying and the messages wait, never silent
 *  (owner 2026-11-25, a slow VPN). The live region stays mounted; only its text comes and goes,
 *  and the duration follows the clock while it shows. */
export function TelegramReachLine({ since }: { since: string | null | undefined }) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [since]);
  const min = since ? minutesSince(since, now) : 0;
  const text = !since ? '' : min < 60
    ? t('telegram.unreachable.min').replace('{n}', String(min))
    : t('telegram.unreachable.hours').replace('{n}', String(Math.floor(min / 60)));
  return (
    <div role="status" aria-live="polite" data-testid="tg-unreachable-region">
      {text && <p className="tg-warn" data-testid="tg-unreachable">{text}</p>}
    </div>
  );
}
