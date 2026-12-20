import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 6 Dec: Hands-free had closed on an awake Mac and the phone said "Your Mac is asleep". The phone
 * only knows the link is down (the poll got the edge's page, not the Mac): it cannot tell a closed
 * run from a sleeping Mac, so its lines name the link and never claim the Mac sleeps. The off page,
 * which hears the edge's own answer, is the one place that may say asleep.
 */
const I18N = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'context', 'I18nContext.tsx'), 'utf-8');
const KEYS = [
  'phone.mac.asleep', 'phone.mac.waking', 'phone.notice.asleepTitle', 'phone.notice.asleepBody',
  'phone.notice.wake', 'phone.notice.unsent', 'phone.apps.asleep', 'phone.chat.micOff',
];

function values(key: string): string[] {
  const re = new RegExp(`'${key.replace(/\./g, '\\.')}':\\s*'((?:[^'\\\\]|\\\\.)*)'`, 'g');
  return [...I18N.matchAll(re)].map((m) => m[1]);
}

describe('the phone never calls an unreachable Mac asleep', () => {
  for (const key of KEYS) {
    it(`${key}: English and Turkish, neither says asleep or wake`, () => {
      const v = values(key);
      expect(v.length).toBe(2);
      for (const s of v) expect(s).not.toMatch(/asleep|wake|uyku|uyan/i);
    });
  }
});
