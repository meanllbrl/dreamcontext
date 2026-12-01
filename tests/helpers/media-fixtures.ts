/**
 * The owner's own scenario (30 Nov), synthetic: one funnel, four paywall drafts, then the approved
 * final, then later "daha önce yaptığımız paywall'u göster". Tiny PNG files whose bytes differ, in
 * a scratch project's `_dream_context/tmp/agent-drops/`, plus fixed captions (no model call).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function fakePng(seed: string): Buffer {
  return Buffer.concat([PNG_MAGIC, Buffer.from(`fake-png:${seed}`)]);
}

export interface MediaWorld {
  project: string;
  root: string;
  drops: string;
  pic(name: string, seed?: string): string;
  cleanup(): void;
}

export function mediaWorld(): MediaWorld {
  const project = mkdtempSync(join(tmpdir(), 'dc-media-'));
  const root = join(project, '_dream_context');
  const drops = join(root, 'tmp', 'agent-drops');
  mkdirSync(drops, { recursive: true });
  return {
    project,
    root,
    drops,
    pic(name: string, seed = name): string {
      const p = join(drops, name);
      writeFileSync(p, fakePng(seed));
      return p;
    },
    cleanup(): void { rmSync(project, { recursive: true, force: true }); },
  };
}

/** Four drafts and the final of the Northwind funnel's paywall, as the caption model would describe them. */
export const PAYWALL_DRAFTS: ReadonlyArray<{ name: string; caption: string; subjects: string[] }> = [
  { name: 'paywall-v1.png', caption: 'Northwind funnel paywall draft: a purple paywall screen with three price cards (weekly, monthly, yearly) and a "Start free trial" paywall button.', subjects: ['northwind-paywall', 'paywall'] },
  { name: 'paywall-v2.png', caption: 'Northwind funnel paywall, second draft: the paywall now shows a big headline, a paywall timer and two price cards; button "Devam et".', subjects: ['northwind-paywall', 'paywall'] },
  { name: 'paywall-v3.png', caption: 'Northwind funnel paywall draft with a dark background, testimonial row and a yearly price card highlighted on the paywall.', subjects: ['northwind-paywall', 'paywall'] },
  { name: 'paywall-v4.png', caption: 'Northwind paywall draft four: white paywall, discount badge, paywall FAQ below the price cards.', subjects: ['northwind-paywall', 'paywall'] },
];

export const PAYWALL_FINAL = {
  name: 'paywall-final.png',
  caption: 'Northwind funnel paywall: white screen, one yearly plan card with a 50% badge, green "Hemen başla" button and a short guarantee line.',
  subjects: ['northwind-paywall', 'paywall'],
};

/** The later ask, in the owner's words. */
export const LATER_QUERY = "daha önce yaptığımız paywall'u göster";
