import { describe, expect, it } from 'vitest';
import { cutWidgetDoc, WIDGET_LIMITS } from '../../src/lib/apps/widget/doc.js';
import { parseManifest } from '../../src/lib/apps/manifest.js';

describe('cutWidgetDoc (WidgetDoc v1)', () => {
  it('keeps the known fields, drops the rest, numbers become text', () => {
    const r = cutWidgetDoc({ title: 'Cüzdan', big: { value: 1234, label: 'USD', tone: 'ok', extra: 1 }, status: { text: 'Bugün +2%', tone: 'nope' }, rows: [{ label: 'Kripto', value: '₺10', tone: 'warn' }], secret: 'x' });
    expect(r).toEqual({ ok: true, warnings: [], doc: { v: 1, title: 'Cüzdan', big: { value: '1234', label: 'USD', tone: 'ok' }, status: { text: 'Bugün +2%' }, rows: [{ label: 'Kripto', value: '₺10', tone: 'warn' }] } });
  });

  it('flattens control and bidi characters to one line', () => {
    const r = cutWidgetDoc({ status: { text: 'a\n\u202eb\tc' } });
    expect(r.ok && r.doc.status?.text).toBe('a b c');
  });

  it('AC2: a doc accepted before comes back byte-identical (no schema, no new keys)', () => {
    // The two shapes the v1 Apps send (halo-lamba: big + status + rows; wallet: title + big + rows within the old lengths).
    const halo = { big: { value: '07:30', label: 'Sonraki alarm' }, status: { text: 'Uyku modu açık', tone: 'ok' }, rows: [{ label: 'Işık', value: 'Kapalı' }, { label: 'Ses', value: 'Açık' }, { label: 'Alarm', value: '2' }] };
    const wallet = { title: 'Cüzdan', big: { value: '₺1.234.567', label: 'Toplam', sub: 'bugün', tone: 'ok' }, rows: [{ label: 'Kripto', value: '₺10', tone: 'warn' }, { label: 'Hisse', value: '₺20' }] };
    for (const [raw, json] of [
      [halo, '{"v":1,"status":{"text":"Uyku modu açık","tone":"ok"},"big":{"value":"07:30","label":"Sonraki alarm"},"rows":[{"label":"Işık","value":"Kapalı"},{"label":"Ses","value":"Açık"},{"label":"Alarm","value":"2"}]}'],
      [wallet, '{"v":1,"title":"Cüzdan","big":{"value":"₺1.234.567","label":"Toplam","sub":"bugün","tone":"ok"},"rows":[{"label":"Kripto","value":"₺10","tone":"warn"},{"label":"Hisse","value":"₺20"}]}'],
    ] as const) {
      const r = cutWidgetDoc(raw);
      expect(r.ok && JSON.stringify(r.doc)).toBe(json);
      expect(r.ok && r.warnings).toEqual([]);
    }
  });

  it('AC5: cuts and drops instead of refusing, one warning per field, never a value', () => {
    const secret = 'Çok gizli uzun etiket metni burada kırk!';
    expect(Array.from(secret).length).toBe(40);
    const r = cutWidgetDoc({
      big: { value: '1' },
      rows: [{ label: secret, value: '1' }, ...Array.from({ length: 8 }, (_, i) => ({ label: `r${i}`, value: String(i) }))],
      blocks: [
        { type: 'spark', points: Array.from({ length: 50 }, (_, i) => i) },
        { type: 'dots', items: [{ on: true }, { on: false }] },
        { type: 'hologram', value: 1 },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.doc.rows).toHaveLength(6);
    expect(r.doc.rows![0].label).toBe(Array.from(secret).slice(0, 21).join('') + '…');
    expect(Array.from(r.doc.rows![0].label)).toHaveLength(WIDGET_LIMITS.text.rowLabel);
    expect(r.doc.blocks).toHaveLength(1);
    expect(r.doc.blocks![0]).toMatchObject({ type: 'spark' });
    const sp = r.doc.blocks![0] as { points: number[] };
    expect(sp.points).toHaveLength(30);
    expect(sp.points[0]).toBe(20);
    expect(r.warnings.map((w) => w.field)).toEqual(['rows', 'rows[0].label', 'blocks[0].points', 'blocks[1]', 'blocks[2]']);
    expect(JSON.stringify(r.warnings)).not.toContain('gizli');
  });

  it("wallet's 40-character labels, refused before, now draw", () => {
    const r = cutWidgetDoc({ title: 'Cüzdan', rows: [{ label: 'x'.repeat(40), value: '1' }], big: { value: '123456789012345' } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.doc.big?.value).toBe('1234567890123…');
      expect(r.warnings.map((w) => w.field)).toEqual(['big.value', 'rows[0].label']);
    }
  });

  it('a wrong kind is dropped with a warning; an answer with nothing drawable is the only refusal', () => {
    expect(cutWidgetDoc({ status: { text: { evil: 1 } } })).toEqual({ ok: false, code: 'widget_bad_shape:empty' });
    expect(cutWidgetDoc([])).toEqual({ ok: false, code: 'widget_bad_shape:doc' });
    expect(cutWidgetDoc({ title: 'x' })).toEqual({ ok: false, code: 'widget_bad_shape:empty' });
    const r = cutWidgetDoc({ status: { text: { evil: 1 } }, big: { value: '1' } });
    expect(r.ok && r.warnings).toEqual([{ field: 'status.text', problem: 'not text' }]);
  });

  it('blocks: every type, theme, icon, two accents, the accent2 tone; schema 2', () => {
    const r = cutWidgetDoc({
      title: 'Bugün', icon: 'sun.max.fill', theme: 'neon', accent: ['#FF0000', '#00ff00'],
      big: { value: '750', label: 'kcal kaldı' },
      blocks: [
        { type: 'ring', value: 1450, max: 2200, label: 'Kalori', unit: 'kcal', tone: 'accent' },
        { type: 'bar', value: 92, max: 140, label: 'Protein', unit: 'g', tone: 'accent2' },
        { type: 'dots', label: 'Seri', items: Array.from({ length: 7 }, (_, i) => ({ on: i < 5, label: 'PSÇPCCP'[i] })) },
        { type: 'spark', points: [80, 79.5, 79, 79.2, 78.8, 78.6, 78.4], tone: 'ok', label: 'Kilo' },
        { type: 'image', url: '/dolap/api/foto/tavuk.jpg', alt: 'Tavuklu bulgur' },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings).toEqual([]);
    expect(r.doc).toMatchObject({ v: 1, schema: 2, icon: 'sun.max.fill', theme: 'neon', accent: ['#ff0000', '#00ff00'] });
    expect(Object.keys(r.doc)).toEqual(['v', 'schema', 'title', 'big', 'icon', 'theme', 'accent', 'blocks']);
    expect(r.doc.blocks!.map((b) => b.type)).toEqual(['ring', 'bar', 'dots', 'spark', 'image']);
    expect(r.doc.blocks![4]).toEqual({ type: 'image', url: '/dolap/api/foto/tavuk.jpg', alt: 'Tavuklu bulgur' });
  });

  it('D7: blocks only get a text fallback an old script draws', () => {
    const r = cutWidgetDoc({ blocks: [
      { type: 'ring', value: 1450, max: 2200, label: 'Kalori' },
      { type: 'bar', value: 92, max: 140, label: 'Protein', unit: 'g', tone: 'ok' },
      { type: 'dots', label: 'Seri', items: [{ on: true }, { on: true }, { on: false }] },
      { type: 'spark', points: [1, 2, 3, 4, 5, 6, 78.44] },
      { type: 'image', url: '/x.png' },
    ] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.doc.fallback).toBe(true);
    expect(r.doc.big).toEqual({ value: '1450 / 2200', label: 'Kalori' });
    expect(r.doc.rows).toEqual([{ label: 'Protein', value: '92/140 g', tone: 'ok' }, { label: 'Seri', value: '2/3' }, { label: 'Son', value: '78.4' }]);
  });

  it('drops a bad block, an unknown tone, a second image, a bad path, short dots and spark, keeps the last 14 dots', () => {
    const r = cutWidgetDoc({ big: { value: '1' }, blocks: [
      { type: 'ring', value: 'x', max: 1 },
      { type: 'bar', value: 1, max: 0 },
      { type: 'bar', value: 1, max: 2, tone: 'pink' },
      { type: 'image', url: 'https://evil.example/x.png' },
      { type: 'image', url: '/../secret' },
      { type: 'image', url: '/a.png' },
      { type: 'image', url: '/b.png' },
      { type: 'spark', points: [1, 2, 3] },
      { type: 'dots', items: Array.from({ length: 20 }, (_, i) => ({ on: i % 2 === 0 })) },
    ] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.doc.blocks!.map((b) => b.type)).toEqual(['bar', 'image', 'dots']);
    expect((r.doc.blocks![2] as { items: unknown[] }).items).toHaveLength(14);
    expect(r.warnings.map((w) => w.field)).toEqual(['blocks[0]', 'blocks[1]', 'blocks[2].tone', 'blocks[3].url', 'blocks[4].url', 'blocks[6]', 'blocks[7]', 'blocks[8].items']);
  });

  it('over 4 KB: blocks drop from the end first, then rows', () => {
    const long = Array.from({ length: 30 }, (_, i) => i * 1.123456789);
    const blocks = Array.from({ length: 20 }, () => ({ type: 'spark', points: long }));
    const r = cutWidgetDoc({ big: { value: '1' }, rows: [{ label: 'a', value: 'b' }], blocks });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Buffer.byteLength(JSON.stringify(r.doc))).toBeLessThanOrEqual(4096);
    expect(r.doc.rows).toHaveLength(1);
    expect(r.doc.blocks!.length).toBeLessThan(20);
    expect(r.warnings.every((w) => w.problem === 'over 4 KB; dropped')).toBe(true);
  });
});

describe('manifest widgets', () => {
  const actions = [
    { id: 'widget', title: 'Widget', method: 'GET', path: '/api/widget', does: 'The widget doc.', params: { view: { type: 'enum', choices: ['today', 'kilo'] } } },
    { id: 'plain', title: 'Plain', method: 'GET', path: '/api/plain?x=1', does: 'A doc.' },
    { id: 'go', title: 'Go', method: 'POST', path: '/api/go', does: 'Changes.' },
  ];
  const base = (extra: Record<string, unknown>) =>
    parseManifest(JSON.stringify({ slug: 'demo', name: 'Demo', backend: { command: 'node s.mjs', health: '/health' }, actions, ...extra }), null);
  const errs = (r: ReturnType<typeof base>) => (r.ok ? [] : r.errors.map((e) => e.field));

  it('legacy widget: normalised to one widget "main" (the App name, every size)', () => {
    const r = base({ widget: { tool: 'plain', every: 30 } });
    expect(r.ok && r.manifest.widgets).toEqual([{ id: 'main', title: 'Demo', tool: 'plain', every: 30, sizes: ['small', 'medium', 'large'], legacy: true }]);
  });

  it('legacy: defaults every to 15 and warns on buttons', () => {
    const r = base({ widget: { tool: 'plain', buttons: [{ tool: 'go' }] } });
    expect(r.ok && r.manifest.widgets?.[0].every).toBe(15);
    expect(r.warnings.some((w) => w.field === 'widget.buttons')).toBe(true);
  });

  it('legacy: refuses a change tool, an unknown tool and a bad every', () => {
    for (const [w, field] of [[{ tool: 'go' }, 'widget.tool'], [{ tool: 'nope' }, 'widget.tool'], [{ tool: 'plain', every: 2 }, 'widget.every'], ['x', 'widget']] as const) {
      expect(errs(base({ widget: w })), JSON.stringify(w)).toContain(field);
    }
  });

  it('no widget field = no widgets', () => {
    const r = base({});
    expect(r.ok && r.manifest.widgets).toBeUndefined();
  });

  it('widgets[]: ids, titles, params, every, sizes', () => {
    const r = base({ widgets: [
      { id: 'bugun', title: 'Bugün', tool: 'widget', params: { view: 'today' }, every: 15, sizes: ['large', 'medium'] },
      { id: 'kilo', tool: 'widget', params: { view: 'kilo' } },
      { id: 'plain', tool: 'plain' },
    ] });
    expect(r.ok).toBe(true);
    expect(r.ok && r.manifest.widgets).toEqual([
      { id: 'bugun', title: 'Bugün', tool: 'widget', params: { view: 'today' }, every: 15, sizes: ['medium', 'large'] },
      { id: 'kilo', title: 'kilo', tool: 'widget', params: { view: 'kilo' }, every: 15, sizes: ['small', 'medium', 'large'] },
      { id: 'plain', title: 'plain', tool: 'plain', every: 15, sizes: ['small', 'medium', 'large'] },
    ]);
  });

  it('both widget and widgets: one error naming the fix', () => {
    const r = base({ widget: { tool: 'plain' }, widgets: [{ id: 'a', tool: 'plain' }] });
    expect(errs(r)).toEqual(['widgets']);
    expect(!r.ok && r.errors[0].fix).toMatch(/Keep one/);
  });

  it('widgets[]: each problem names its field', () => {
    const cases: Array<[unknown, string]> = [
      [{ id: 'Bad', tool: 'plain' }, 'widgets[0].id'],
      [{ id: 'summary', tool: 'plain' }, 'widgets[0].id'],
      [{ id: 'img', tool: 'plain' }, 'widgets[0].id'],
      [{ id: 'a', tool: 'go' }, 'widgets[0].tool'],
      [{ id: 'a', tool: 'plain', every: 1 }, 'widgets[0].every'],
      [{ id: 'a', tool: 'plain', sizes: [] }, 'widgets[0].sizes'],
      [{ id: 'a', tool: 'plain', sizes: ['huge'] }, 'widgets[0].sizes'],
      [{ id: 'a', tool: 'plain', sizes: ['small', 'small'] }, 'widgets[0].sizes'],
      [{ id: 'a', tool: 'widget', params: { view: 'nope' } }, 'widgets[0].params.view'],
      [{ id: 'a', tool: 'widget', params: { other: 'x' } }, 'widgets[0].params.other'],
      [{ id: 'a', tool: 'widget', params: { view: { x: 1 } } }, 'widgets[0].params.view'],
      [{ id: 'a', tool: 'plain', params: { x: '2' } }, 'widgets[0].params'],
      [{ id: 'a', title: 'x'.repeat(25), tool: 'plain' }, 'widgets[0].title'],
    ];
    for (const [w, field] of cases) expect(errs(base({ widgets: [w] })), JSON.stringify(w)).toContain(field);
    expect(errs(base({ widgets: [{ id: 'a', tool: 'plain' }, { id: 'a', tool: 'plain' }] }))).toContain('widgets[1].id');
    expect(errs(base({ widgets: 'x' }))).toContain('widgets');
  });
});
