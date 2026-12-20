/**
 * Plan hafiza-v2-ayar, lane C: the dashboard's i18n carries both memories.
 *  - the pinned memoryVersion.* / requiresUpdate.* keys lane D's card and bar use, exact text;
 *  - every key V2 deleted is back under its own name with 8a99127b4's text (a V1 screen uses it);
 *  - every key whose text V2 changed keeps its 8a99127b4 text under `memoryV1.<key>`, and
 *    `memoryKey` sends a V1 project there and a V2 project to the plain key.
 * I18nContext.tsx is read as text: `translations` is not exported.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MEMORY_V1_KEY_PREFIX, MEMORY_V1_OVERRIDDEN_KEYS, memoryKey } from '../../../dashboard/src/memory-v1/i18nKeys';

const source = readFileSync(join(__dirname, '..', '..', '..', 'dashboard', 'src', 'context', 'I18nContext.tsx'), 'utf-8');
const enEnd = source.indexOf('const TR_PARTIAL');
const en = source.slice(0, enEnd);
const tr = source.slice(enEnd);

/** The value of `'key': '…'` or `'key': "…"` in `block` (first hit), unescaped; null when absent. */
function valueOf(block: string, key: string): string | null {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`\\n\\s*'${k}':\\s*(?:'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)")`).exec(block);
  if (!m) return null;
  const raw = m[1] ?? m[2];
  return raw.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\u2019/g, '\u2019').replace(/\\\\/g, '\\');
}

const count = (block: string, key: string): number => block.split(`'${key}':`).length - 1;

const PINNED: Record<string, string> = {
  'memoryVersion.title': 'Memory version',
  'memoryVersion.v1.body': 'V2 keeps notes as records, loads a smaller core that always fits, and sleeps on its own in the background.',
  'memoryVersion.oneWay': 'One way: once moved, this project stays on V2.',
  'memoryVersion.move': 'Move to V2',
  'memoryVersion.moving': 'Moving… saving the backup, then moving notes and rules.',
  'memoryVersion.done': 'On since {date}, by {name}. A chat is finishing the move.',
  'memoryVersion.doneNoChat': 'On since {date}, by {name}.',
  'memoryVersion.openChat': 'Open chat',
  'memoryVersion.sleeping': 'A sleep is running; try again when it ends.',
  'memoryVersion.backupFailed': 'The backup could not be saved, so nothing changed.',
  'memoryVersion.failed': 'The move did not finish, so nothing changed.',
  'memoryVersion.busy': 'A chat is already finishing the move.',
  'memoryVersion.warning': 'Moved, with a warning: {message}',
  'memoryVersion.tryAgain': 'Try again',
  'memoryVersion.cancel': 'Cancel',
  'memoryVersion.confirm.title': "Move this project's memory to V2?",
  'memoryVersion.confirm.backup': 'A backup of the memory is saved on this Mac first.',
  'memoryVersion.confirm.notes': 'Notes and rules move over; nothing is deleted.',
  'memoryVersion.confirm.chat': 'A chat opens by itself to finish the move and tell you what changed.',
  'memoryVersion.confirm.team': 'Teammates need dreamcontext {version} or newer. Until they update, they keep working and are told to update.',
  'memoryVersion.confirm.final': "This can't be turned off.",
  'requiresUpdate.bar': 'This project needs dreamcontext {version} or newer. Its memory moved to V2. You can keep working until you update.',
  'requiresUpdate.update': 'Update',
};

/** Keys V2 deleted, with 8a99127b4's English text. */
const RESTORED_EN: Record<string, string> = {
  'shell.sw.models.helpers': 'Sleep helpers',
  'shell.sw.models.helpers.note': 'Each follows the Sleep line until you give it its own model. ↺ sends it back to the line.',
  'shell.sw.models.helper.tasks': 'Tasks',
  'shell.sw.models.helper.tasks.h': 'Brings task files in line with what happened.',
  'shell.sw.models.helper.state': 'State',
  'shell.sw.models.helper.state.h': 'Core files, people and the changelog.',
  'shell.sw.models.helper.product': 'Product',
  'shell.sw.models.helper.product.h': 'Knowledge and feature documents.',
  'shell.sw.models.helper.learn': 'Learning',
  'shell.sw.models.helper.learn.h': 'Re-tests hypotheses against what happened.',
  'shell.sw.models.helper.reset': 'Follow the Sleep line',
  'settings.sleep.thresholds': 'Debt thresholds',
  'settings.sleep.thresholds_note': 'Every session adds sleep debt. These are the levels at which the agent offers, recommends, then requires a consolidation. Shared with your team.',
  'settings.sleep.level.drowsy': 'Drowsy — offer',
  'settings.sleep.level.sleepy': 'Sleepy — recommend',
  'settings.sleep.level.mustSleep': 'Must Sleep — require',
  'settings.sleep.derived': 'Derived from Must Sleep: deep-consolidation authority at {deep}, cooldown override at {cooldown}.',
  'settings.sleep.err_order': 'The levels must increase: Drowsy < Sleepy < Must Sleep. A ladder that does not is ignored entirely, so this cannot be saved.',
  'settings.sleep.apply': 'Apply',
  'settings.sleep.reset': 'Reset to defaults',
  'settings.sleep.auto_stale': 'Paused — the sleep settings changed since you approved them. Review them above, then switch this back on.',
  'settings.sleep.trigger.must': 'Must Sleep (recommended)',
  'settings.sleep.trigger.sleepy': 'Sleepy — earlier, more often',
};

/** Keys whose text V2 changed: 8a99127b4's text (V1) and the current text (V2). */
const CHANGED_EN: Record<string, { v1: string; v2: string }> = {
  'shell.sw.models.sleep.h': { v1: 'The helpers that consolidate memory. Every helper without its own choice follows this line.', v2: 'The one agent that tidies memory in the background.' },
  'shell.sw.sleep.model': { v1: 'Helpers', v2: 'Sleep model' },
  'sleep.debt': { v1: 'Debt', v2: 'Score' },
  'sleep.tagline.must_sleep': { v1: "It's time to sleep. Run a consolidation to fold recent work into long-term memory.", v2: 'Time to sleep. Enough new work has piled up to fold into long-term memory.' },
  'settings.sleep.err_range': { v1: 'Each level must be a whole number between 1 and 1000.', v2: 'Use a whole number between 1 and 1000.' },
  'settings.sleep.specialists': { v1: 'Specialist models', v2: 'Sleep agent model' },
  'settings.sleep.auto_trigger': { v1: 'Start at', v2: 'Sleep when the score reaches' },
  'settings.sleep.auto_trigger_hint': { v1: 'Which debt level sets a background cycle going.', v2: 'A lower number sleeps earlier and more often. The default is 100.' },
};

describe('the pinned memory-version and update-bar keys', () => {
  it.each(Object.entries(PINNED))('%s has the pinned English text, once', (key, text) => {
    expect(valueOf(en, key)).toBe(text);
    expect(count(en, key)).toBe(1);
  });

  it('carry no em dash and keep `{x}` interpolation', () => {
    for (const text of Object.values(PINNED)) expect(text).not.toContain('—');
    expect(valueOf(en, 'memoryVersion.done')).toContain('{date}');
    expect(valueOf(en, 'requiresUpdate.bar')).toContain('{version}');
  });
});

describe('keys V2 deleted are back for a V1 screen', () => {
  it.each(Object.entries(RESTORED_EN))('%s has its 8a99127b4 text', (key, text) => {
    expect(valueOf(en, key)).toBe(text);
    expect(count(en, key)).toBe(1);
  });

  it('the Turkish helper rows are back too, with their characters', () => {
    expect(valueOf(tr, 'shell.sw.models.helpers')).toBe('Uyku yardımcıları');
    expect(valueOf(tr, 'shell.sw.models.helper.state.h')).toBe('Çekirdek dosyalar, kişiler ve değişiklik günlüğü.');
    expect(valueOf(tr, 'shell.sw.models.helper.learn')).toBe('Öğrenme');
    expect(valueOf(tr, 'memoryV1.shell.sw.sleep.model')).toBe('Yardımcılar');
  });
});

describe('keys whose text V2 changed', () => {
  it.each(Object.entries(CHANGED_EN))('%s keeps the V2 text and its V1 text beside it', (key, { v1, v2 }) => {
    expect(valueOf(en, key)).toBe(v2);
    expect(valueOf(en, `${MEMORY_V1_KEY_PREFIX}${key}`)).toBe(v1);
  });

  it('every overridden key has a V1 text in `en`', () => {
    for (const key of MEMORY_V1_OVERRIDDEN_KEYS) {
      expect(valueOf(en, `${MEMORY_V1_KEY_PREFIX}${key}`), key).not.toBeNull();
      expect(valueOf(en, key), key).not.toBeNull();
    }
  });

  it('memoryKey sends a V1 project to the V1 text and a V2 project to the plain key', () => {
    expect(memoryKey('sleep.debt', 1)).toBe('memoryV1.sleep.debt');
    expect(memoryKey('sleep.debt', 2)).toBe('sleep.debt');
    // A key V2 did not change reads the same on both.
    expect(memoryKey('sleep.title', 1)).toBe('sleep.title');
    expect(memoryKey('settings.sleep.thresholds', 1)).toBe('settings.sleep.thresholds');
  });
});
