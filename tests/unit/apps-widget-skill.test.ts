/**
 * AC10 (widget-coklu-gorsel): the skill tells an App author everything a widget needs, and the
 * App SDK reference points there. A limit named here must be the one the code enforces.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WIDGET_BLOCK_TYPES, WIDGET_LIMITS, WIDGET_THEMES, WIDGET_TONES } from '../../src/lib/apps/widget/doc.js';

const root = join(__dirname, '..', '..');
const apps = readFileSync(join(root, 'skill', 'references', 'apps.md'), 'utf-8');
const section = apps.slice(apps.indexOf('## Phone widgets'));
const sdk = readFileSync(join(root, 'skill-apps', 'references', 'sdk.md'), 'utf-8');

describe('the phone widget section of the skill', () => {
  it('exists and names widgets[], params, sizes, every and the Parameter step', () => {
    expect(apps).toContain('## Phone widgets');
    for (const word of ['"widgets"', '`params`', '`sizes`', '`every`', '**Parameter**', 'Telefona gönder', 'WidgetDoc']) expect(section).toContain(word);
  });

  it('names the phone app\'s Widgets tab, Add, long press, Home Screen and dreamcontext\'s own widgets (widget-ekleme-2 AC11)', () => {
    for (const word of ['**Widgets** tab', '**Waiting on you**', '**Now**', 'Add widget', '**long press**', '**Put on\n  iPhone Home Screen**', 'fixed address', 'drag to move']) expect(section).toContain(word);
  });

  it('names the Threads widget, its Parameter and where its tap lands (threads-widget TW-AC9)', () => {
    for (const word of ['**Threads widget**', '**Parameter** `threads`', 'opens Safari at the fixed address', 'newest unread post']) expect(section).toContain(word);
  });

  it('names insight widgets: the picker, the Lab cache, the ↻ and its Home Screen link (insight-widget IW-AC11)', () => {
    for (const word of ['**Insight widgets**', '**Lab insights**', '**↻**', '`POST\n  /api/lab/sync`', '`/yenile`', '`refresh.auto: false`', 'no Parameter']) expect(section).toContain(word);
  });

  it('names every block type, theme and tone the code knows', () => {
    for (const t of WIDGET_BLOCK_TYPES) expect(section).toContain(`"${t}"`);
    for (const t of WIDGET_THEMES) expect(section).toContain(t);
    for (const t of WIDGET_TONES) expect(section).toContain(t);
  });

  it('states the limits the code enforces', () => {
    expect(section).toContain(`title ${WIDGET_LIMITS.text.title}`);
    expect(section).toContain(`status ${WIDGET_LIMITS.text.status}`);
    expect(section).toContain(`${WIDGET_LIMITS.rows} rows`);
    expect(section).toContain(`${WIDGET_LIMITS.docBytes / 1024} KB`);
    expect(section).toContain(`${WIDGET_LIMITS.image.px} px`);
    expect(section).toContain(`${WIDGET_LIMITS.image.kb} KB`);
    expect(section).toContain(`${WIDGET_LIMITS.spark.min}-${WIDGET_LIMITS.spark.max}`);
    expect(section).toContain(`(${WIDGET_LIMITS.dots.min}-${WIDGET_LIMITS.dots.max})`);
    expect(section).toContain('Cut, drop, warn');
  });

  it('the App SDK reference points at it', () => {
    expect(sdk).toContain('### Phone widgets');
    expect(sdk).toContain('section "Phone widgets"');
  });
});
