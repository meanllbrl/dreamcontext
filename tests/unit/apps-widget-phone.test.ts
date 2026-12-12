/**
 * The generated Scriptable script, run under a Scriptable API shim (the APIs the scripts use:
 * widgets, stacks, text, images, DrawContext, Path, SFSymbol, LinearGradient, Request,
 * FileManager, args): it draws a live answer and caches it, draws the cached copy with its age when
 * the Mac does not answer (orange past 2x every), never shows an error screen, picks the widget by
 * its Parameter, draws blocks per size, and an old (v1) script still draws a v2 summary.
 */
import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { phoneScript } from '../../src/lib/apps/widget/phone-script.js';
import { cutWidgetDoc } from '../../src/lib/apps/widget/doc.js';

interface Node { kind: string; t?: string; color?: string; kids: Node[]; obj?: Record<string, unknown> }
type Answer = { code: number; json?: unknown } | 'throw';

const V1_BODY = readFileSync(join(__dirname, '..', 'fixtures', 'widget-phone-v1.js'), 'utf-8');

function shim(o: { answer: Answer | Record<string, Answer>; images?: Record<string, number | 'throw'>; cache?: Record<string, string> | string | null; family?: string; now?: number; param?: string | null; dark?: boolean }) {
  const files = new Map<string, string>();
  const imgFiles = new Map<string, unknown>();
  if (typeof o.cache === 'string') files.set('/docs/dc-widget-0123456789abcdef.json', o.cache);
  else if (o.cache) for (const [k, v] of Object.entries(o.cache)) files.set(`/docs/${k}`, v);
  const tree: Node[] = [];
  const requests: Array<{ url: string; headers: Record<string, string>; timeout: number }> = [];
  const draws: Array<Array<[string, ...unknown[]]>> = [];
  class Txt { font: unknown; lineLimit = 0; minimumScaleFactor = 1; constructor(public n: Node) {} set textColor(c: { h: string }) { this.n.color = c.h; } }
  class WImg { imageSize: unknown; cornerRadius = 0; tintColor: unknown; constructor(public n: Node) {} applyFillingContentMode() {} }
  class Stack {
    [k: string]: unknown;
    constructor(public n: Node) { n.obj = this as unknown as Record<string, unknown>; }
    addText(t: string) { const k: Node = { kind: 'text', t, kids: [] }; (this.n as Node).kids.push(k); return new Txt(k); }
    addSpacer() { (this.n as Node).kids.push({ kind: 'spacer', kids: [] }); }
    addStack() { const k: Node = { kind: 'stack', kids: [] }; (this.n as Node).kids.push(k); return new Stack(k); }
    addImage(img: unknown) { const k: Node = { kind: 'image', kids: [], obj: { img } }; (this.n as Node).kids.push(k); return new WImg(k); }
    centerAlignContent() {}
    topAlignContent() {}
    layoutHorizontally() {}
    layoutVertically() {}
    setPadding() {}
  }
  let set: unknown = null;
  class ListWidget extends Stack { constructor() { const n: Node = { kind: 'widget', kids: [] }; super(n); tree.push(n); } async presentMedium() {} }
  const route = (url: string): Answer => {
    if (typeof o.answer === 'string' || 'code' in (o.answer as object)) return o.answer as Answer;
    return (o.answer as Record<string, Answer>)[url] ?? { code: 404 };
  };
  class Request {
    method = 'GET'; headers: Record<string, string> = {}; timeoutInterval = 60; response: { statusCode: number } | null = null;
    constructor(public url: string) {}
    async loadJSON() {
      requests.push({ url: this.url, headers: this.headers, timeout: this.timeoutInterval });
      const a = route(this.url);
      if (a === 'throw') throw new Error('offline');
      this.response = { statusCode: a.code };
      return a.json ?? { error: 'not_found' };
    }
    async loadImage() {
      requests.push({ url: this.url, headers: this.headers, timeout: this.timeoutInterval });
      const name = this.url.split('/').pop()!;
      const a = o.images?.[name] ?? 404;
      if (a === 'throw') throw new Error('offline');
      this.response = { statusCode: a };
      return a === 200 ? { kind: 'jpg', name } : null;
    }
  }
  class DrawContext {
    size: unknown; opaque = true; respectScreenScale = false; ops: Array<[string, ...unknown[]]> = [];
    constructor() { draws.push(this.ops); }
    setStrokeColor(c: { h: string; a?: number }) { this.ops.push(['stroke', c.h, c.a ?? 1]); }
    setFillColor(c: { h: string; a?: number }) { this.ops.push(['fill', c.h, c.a ?? 1]); }
    setLineWidth(w: number) { this.ops.push(['lw', w]); }
    addPath(p: { ops: unknown[] }) { this.ops.push(['path', p.ops.length]); }
    strokePath() { this.ops.push(['strokePath']); }
    fillPath() { this.ops.push(['fillPath']); }
    fillEllipse() { this.ops.push(['ellipse']); }
    getImage() { return { kind: 'drawn', ops: this.ops }; }
  }
  class Path { ops: unknown[] = []; move(p: unknown) { this.ops.push(p); } addLine(p: unknown) { this.ops.push(p); } closeSubpath() {} }
  class LinearGradient { colors: Array<{ h: string }> = []; locations: number[] = []; }
  const RealDate = Date;
  const now = o.now ?? RealDate.now();
  const FakeDate = class extends RealDate { constructor(...a: unknown[]) { super(...(a.length ? a : [now]) as []); } static now() { return now; } } as DateConstructor;
  const font = new Proxy({}, { get: (_t, k) => () => String(k) });
  const ctx = vm.createContext({
    console, JSON, Math, String, Number, Promise, Array, Date: FakeDate, isFinite, isNaN, Object,
    ListWidget, Request, DrawContext, Path, LinearGradient,
    Size: class { constructor(public w: number, public h: number) {} },
    Point: class { constructor(public x: number, public y: number) {} },
    Rect: class { constructor(public x: number, public y: number, public w: number, public h: number) {} },
    SFSymbol: { named: (n: string) => (['sun.max.fill', 'flame.fill', 'bolt.fill'].includes(n) ? { image: { kind: 'sym', name: n } } : null) },
    Device: { isUsingDarkAppearance: () => !!o.dark },
    Color: Object.assign(function (this: { h: string; a?: number }, h: string, a?: number) { this.h = h; if (a !== undefined) this.a = a; }, { dynamic: (a: unknown) => a }),
    Font: font,
    Script: { setWidget: (w: unknown) => { set = w; }, complete: () => {} },
    config: { runsInWidget: true, widgetFamily: o.family ?? 'medium' },
    args: { widgetParameter: o.param ?? null },
    FileManager: { local: () => ({
      documentsDirectory: () => '/docs', joinPath: (a: string, b: string) => `${a}/${b}`,
      fileExists: (p: string) => files.has(p) || imgFiles.has(p), readString: (p: string) => files.get(p), writeString: (p: string, s: string) => { files.set(p, s); },
      readImage: (p: string) => imgFiles.get(p) ?? null, writeImage: (p: string, i: unknown) => { imgFiles.set(p, i); },
    }) },
  });
  return { ctx, tree, files, imgFiles, requests, draws, widget: () => set as ListWidget | null };
}

const flat = (n: Node): Node[] => [n, ...n.kids.flatMap(flat)];
const texts = (n: Node) => flat(n).filter((k) => k.kind === 'text').map((k) => k.t);
/** What a phone shows, stripped of shim internals (for comparing two scripts). */
const shape = (n: Node): unknown => ({ kind: n.kind, ...(n.t !== undefined ? { t: n.t } : {}), ...(n.color ? { color: n.color } : {}), kids: n.kids.map(shape) });

async function run(script: string, s: ReturnType<typeof shim>): Promise<void> {
  // Scriptable runs a script as an async body (top-level await).
  const p = vm.runInContext(`(async () => {\n${script}\n})()`, s.ctx) as Promise<void>;
  await p;
  for (let i = 0; i < 20 && !s.widget(); i++) await new Promise((r) => setTimeout(r, 5));
}

const input = { origin: 'https://abc-def.trycloudflare.com', fixed: false, key: 'k'.repeat(43), every: 15, name: 'Halo Lamba', appKey: '0123456789abcdef' };
const v1Script = () => `const CFG = ${JSON.stringify({ url: 'https://abc-def.trycloudflare.com/w/0123456789abcdef.json', key: input.key, every: 15, name: 'Halo Lamba', cache: 'dc-widget-0123456789abcdef.json' })};\n${V1_BODY}`;
const T0 = Date.parse('2026-12-02T22:00:00Z');
const summary = { v: 1, app: { name: 'Halo Lamba' }, every: 15, fetchedAt: new Date(T0 - 3 * 60_000).toISOString(), doc: { v: 1, big: { value: '07:30', label: 'Sonraki alarm' }, status: { text: 'Uyku modu açık', tone: 'ok' }, rows: [{ label: 'Işık', value: 'Kapalı' }, { label: 'Ses', value: 'Açık' }, { label: 'Alarm', value: '2' }] } };

describe('phone script (Scriptable), text docs as before', () => {
  it('asks the Mac with its bearer key, draws the answer and caches it', async () => {
    const s = shim({ answer: { code: 200, json: summary }, now: T0 });
    await run(phoneScript(input), s);
    expect(s.requests).toEqual([{ url: 'https://abc-def.trycloudflare.com/w/0123456789abcdef.json', headers: { Authorization: `Bearer ${input.key}`, Accept: 'application/json' }, timeout: 10 }]);
    expect(texts(s.tree[0])).toEqual(['Halo Lamba', '07:30', 'Sonraki alarm', 'Uyku modu açık', 'Işık', 'Kapalı', 'Ses', 'Açık', 'Alarm', '2', '3 dk önce']);
    expect(JSON.parse(s.files.get('/docs/dc-widget-0123456789abcdef.json')!)).toEqual(summary);
    expect((s.widget()!.refreshAfterDate as Date).getTime()).toBe(T0 + 15 * 60_000);
  });

  it('small: two rows', async () => {
    const s = shim({ answer: { code: 200, json: summary }, family: 'small', now: T0 });
    await run(phoneScript(input), s);
    expect(texts(s.tree[0]).filter((x) => x === 'Alarm')).toEqual([]);
    expect(texts(s.tree[0])).toContain('Ses');
  });

  it('Mac unreachable: the cached copy with its age, orange past 2x every', async () => {
    const old = { ...summary, fetchedAt: new Date(T0 - 2 * 3600_000).toISOString() };
    const s = shim({ answer: 'throw', cache: JSON.stringify(old), now: T0 });
    await run(phoneScript(input), s);
    const foot = flat(s.tree[0]).filter((k) => k.kind === 'text').pop()!;
    expect(foot.t).toBe("Mac'e ulaşılamıyor · son 2 sa önce");
    expect(foot.color).toBe('#c27400');
    expect(texts(s.tree[0])).toContain('07:30');
  });

  it('first run with no answer and no cache: one calm line, no error screen', async () => {
    const s = shim({ answer: 'throw', now: T0 });
    await run(phoneScript(input), s);
    expect(texts(s.tree[0])).toEqual(['Halo Lamba', "Mac'e ulaşılamadı", 'dreamcontext açık mı?']);
  });

  it('a 404 (widget off or key replaced) says so', async () => {
    const s = shim({ answer: { code: 404 }, now: T0 });
    await run(phoneScript(input), s);
    expect(texts(s.tree[0])).toContain("Bu widget Mac'te kapalı");
  });

  it('a summary not read yet never replaces the kept copy, and draws no age', async () => {
    const cache = JSON.stringify(summary);
    const starting = { v: 1, app: { name: 'Halo Lamba' }, every: 15, fetchedAt: null, doc: null, error: { code: 'starting', text: 'Hazırlanıyor' } };
    const s = shim({ answer: { code: 200, json: starting }, cache, now: T0 });
    await run(phoneScript(input), s);
    expect(s.files.get('/docs/dc-widget-0123456789abcdef.json')).toBe(cache);
    expect(texts(s.tree[0])).toContain('07:30');
    expect(flat(s.tree[0]).filter((k) => k.kind === 'text').pop()!.t).toBe('Hazırlanıyor · son 3 dk önce');
    const bare = shim({ answer: { code: 200, json: starting }, now: T0 });
    await run(phoneScript(input), bare);
    const t = texts(bare.tree[0]);
    expect(t).toContain('Hazırlanıyor');
    expect(t.join(' ')).not.toMatch(/önce|NaN/);
    expect(bare.files.size).toBe(0);
  });

  it('a 404 over a kept copy says the widget is off on the Mac, not that the Mac is unreachable', async () => {
    const s = shim({ answer: { code: 404 }, cache: JSON.stringify(summary), now: T0 + 3600_000 });
    await run(phoneScript(input), s);
    expect(flat(s.tree[0]).filter((k) => k.kind === 'text').pop()!.t).toBe("Mac'te kapalı · son 1 sa önce");
  });

  it('AC2: on docs v1 drew, the v2 draw tree equals the v1 script\'s, size for size and state for state', async () => {
    const cases: Array<{ answer: Answer; cache?: string; family?: string; now?: number }> = [
      { answer: { code: 200, json: summary } },
      { answer: { code: 200, json: summary }, family: 'small' },
      { answer: { code: 200, json: summary }, family: 'large' },
      { answer: { code: 200, json: { ...summary, doc: { v: 1, title: 'Cüzdan', big: { value: '₺1.234', label: 'Toplam', sub: 'bugün', tone: 'ok' }, rows: Array.from({ length: 6 }, (_, i) => ({ label: `r${i}`, value: String(i), tone: 'warn' })) } } } },
      { answer: 'throw', cache: JSON.stringify({ ...summary, fetchedAt: new Date(T0 - 2 * 3600_000).toISOString() }) },
      { answer: 'throw' },
      { answer: { code: 404 } },
      { answer: { code: 404 }, cache: JSON.stringify(summary), now: T0 + 3600_000 },
      { answer: { code: 200, json: { v: 1, app: { name: 'Halo Lamba' }, every: 15, fetchedAt: null, doc: null, error: { code: 'app_stopped', text: 'Durduruldu' } } } },
    ];
    for (const c of cases) {
      const a = shim({ ...c, now: c.now ?? T0 });
      const b = shim({ ...c, now: c.now ?? T0 });
      await run(v1Script(), a);
      await run(phoneScript(input), b);
      expect(shape(b.tree[0]), JSON.stringify(c)).toEqual(shape(a.tree[0]));
    }
  });

  it('a name cannot break out of the config literal', () => {
    const evil = phoneScript({ ...input, name: 'x"};alert(1)//</script>\u2028' });
    const line = evil.split('\n').find((l) => l.startsWith('const CFG = '))!;
    expect(JSON.parse(line.slice('const CFG = '.length, -1)).name).toBe('x"};alert(1)//</script>\u2028');
    expect(evil.split('\n')[0]).toMatch(/^\/\/ dreamcontext widget: [\p{L}\p{N} ._-]*$/u);
    expect(() => new vm.Script(`(async () => {\n${evil}\n})`)).not.toThrow();
    expect(() => phoneScript({ ...input, origin: 'javascript:alert(1)' })).toThrow();
    expect(() => phoneScript({ ...input, origin: 'https://demo-mac-abcdefghij.dreamcontext.app/x' })).toThrow();
    expect(() => phoneScript({ ...input, origin: 'https://demo-mac-abcdefghij.dreamcontext.app', fixed: true })).not.toThrow();
    expect(() => phoneScript({ ...input, key: 'a"b' })).toThrow();
    // The pressed widget's id goes into the default address only when it is a widget id.
    expect(() => phoneScript({ ...input, first: '../x' })).toThrow();
    expect(phoneScript({ ...input, origin: 'https://demo-mac-abcdefghij.dreamcontext.app', fixed: true, first: 'now' }))
      .toContain('"url0":"https://demo-mac-abcdefghij.dreamcontext.app/__widget/now.json","key"');
    // Its kept copy is its own file (CFG.first), never the file another widget's copy keeps.
    expect(phoneScript({ ...input, first: 'now' })).toContain('"first":"now"');
  });
});

// ─── v2: Parameter, blocks, sizes, themes ───

const FIXED = { ...input, origin: 'https://ege-7f3k.dreamcontext.app', fixed: true, name: 'Ege' };
const B = 'https://ege-7f3k.dreamcontext.app/__widget/';
const IMG = 'aaaaaaaaaaaaaaaa.jpg';
function bugunDoc(extra: Record<string, unknown> = {}) {
  const cut = cutWidgetDoc({
    title: 'Bugün', icon: 'sun.max.fill', status: { text: 'Antrenman günü', tone: 'ok' }, big: { value: '750', label: 'kcal kaldı' },
    rows: Array.from({ length: 6 }, (_, i) => ({ label: `Satır ${i}`, value: String(i) })),
    blocks: [
      { type: 'ring', value: 1450, max: 2200, unit: 'kcal', tone: 'accent' },
      { type: 'bar', value: 92, max: 140, label: 'Protein', unit: 'g', tone: 'ok' },
      { type: 'bar', value: 160, max: 220, label: 'Karbonhidrat', unit: 'g', tone: 'accent2' },
      { type: 'dots', label: 'Seri · 12 gün', items: Array.from({ length: 7 }, (_, i) => ({ on: i !== 2, label: 'PSÇPCCP'[i], tone: 'warn' })) },
      { type: 'spark', label: 'Kilo · 14 gün', points: [80, 79.8, 79.9, 79.4, 79.1, 79.3, 78.9, 78.7, 78.6, 78.4], tone: 'ok' },
      { type: 'image', url: '/dolap/api/foto/tavuk.jpg' },
    ],
    ...extra,
  });
  if (!cut.ok) throw new Error(cut.code);
  const doc = { ...cut.doc, blocks: cut.doc.blocks!.map((b) => (b.type === 'image' ? { type: 'image' as const, src: IMG } : b)) };
  return { v: 1, app: { name: 'Ege' }, widget: { id: 'bugun', title: 'Bugün', sizes: ['small', 'medium', 'large'], every: 15 }, every: 15, fetchedAt: new Date(T0 - 3 * 60_000).toISOString(), doc };
}
const rowTexts = (n: Node) => texts(n).filter((t) => t?.startsWith('Satır'));

describe('phone script v2: one script, the Parameter picks the widget', () => {
  it('each widget has its own address and its own cache file; empty = the first widget, as v1', async () => {
    const kiloSum = { ...summary, doc: { v: 1, big: { value: '78,4 kg' } } };
    const s = shim({ answer: { [`${B}kilo.json`]: { code: 200, json: kiloSum } }, param: 'kilo', now: T0 });
    await run(phoneScript(FIXED), s);
    expect(s.requests.map((r) => r.url)).toEqual([`${B}kilo.json`]);
    expect([...s.files.keys()]).toEqual(['/docs/dc-widget-0123456789abcdef-kilo.json']);
    const e = shim({ answer: { [`${B}summary.json`]: { code: 200, json: kiloSum } }, now: T0 });
    await run(phoneScript(FIXED), e);
    expect(e.requests.map((r) => r.url)).toEqual([`${B}summary.json`]);
    expect([...e.files.keys()]).toEqual(['/docs/dc-widget-0123456789abcdef.json']);
  });

  it('AC6: a Parameter that is not a widget id makes no request and names no file', async () => {
    for (const p of ['../x', 'Kilo', 'a/b', 'x'.repeat(25), 'kilo.json']) {
      const s = shim({ answer: { code: 200, json: summary }, param: p, now: T0 });
      await run(phoneScript(FIXED), s);
      expect(s.requests, p).toEqual([]);
      expect(s.files.size).toBe(0);
      expect(texts(s.tree[0])).toContain('Parametre geçersiz');
    }
  });

  it('AC6: rows per size on a block doc: ≤2 small, ≤3 medium, ≤6 large', async () => {
    const counts: Record<string, number> = {};
    for (const family of ['small', 'medium', 'large']) {
      const s = shim({ answer: { code: 200, json: bugunDoc({ blocks: [{ type: 'dots', items: [{ on: true }, { on: true }, { on: false }] }] }) }, family, now: T0, images: { [IMG]: 200 } });
      await run(phoneScript(FIXED), s);
      counts[family] = rowTexts(s.tree[0]).length / 1;
    }
    expect(counts.small).toBeLessThanOrEqual(2);
    expect(counts.medium).toBeLessThanOrEqual(3);
    expect(counts.large).toBeLessThanOrEqual(6);
    expect(counts.large).toBeGreaterThan(counts.medium);
  });

  it('large Bugün: ring, bars, dots, spark, image and the status chip; the text fallback is not drawn twice', async () => {
    const s = shim({ answer: { code: 200, json: bugunDoc() }, family: 'large', now: T0, images: { [IMG]: 200 } });
    await run(phoneScript(FIXED), s);
    const t = texts(s.tree[0]);
    expect(t.slice(0, 2)).toEqual(['Bugün', 'Antrenman günü']);
    expect(t).toEqual(expect.arrayContaining(['1450', '/ 2200 kcal', '750', 'kcal kaldı', 'Protein', 'Karbonhidrat', 'Seri · 12 gün', 'Kilo · 14 gün', '3 dk önce']));
    const images = flat(s.tree[0]).filter((k) => k.kind === 'image').map((k) => (k.obj!.img as { kind: string }).kind);
    expect(images).toEqual(['sym', 'drawn', 'jpg']);
    // ring: track + arc (strokes in the accent colour), spark: area + line
    expect(s.draws.length).toBe(2);
    expect(s.draws[0].filter((op) => op[0] === 'stroke').map((op) => op.slice(1))).toEqual([['#6d4aff', 0.18], ['#6d4aff', 1]]);
    expect(s.requests.map((r) => r.url)).toEqual([`${B}summary.json`, `${B}img/${IMG}`]);
    expect(s.requests[1].headers.Authorization).toBe(`Bearer ${input.key}`);
  });

  it('medium: ring left, big value and two bars right; small: the ring with a percentage', async () => {
    const m = shim({ answer: { code: 200, json: bugunDoc() }, family: 'medium', now: T0, images: { [IMG]: 200 } });
    await run(phoneScript(FIXED), m);
    expect(texts(m.tree[0])).toEqual(['Bugün', '1450', '/ 2200 kcal', '750', 'kcal kaldı', 'P', 'S', 'Ç', 'P', 'C', 'C', 'P', 'Protein', '92', '/140 g', 'Karbonhidrat', '160', '/220 g', '3 dk önce']);
    const s = shim({ answer: { code: 200, json: bugunDoc() }, family: 'small', now: T0, images: { [IMG]: 200 } });
    await run(phoneScript(FIXED), s);
    expect(texts(s.tree[0])).toContain('66%');
    // small draws no image: nothing fetched but the summary
    expect(s.requests.map((r) => r.url)).toEqual([`${B}summary.json`]);
  });

  it('AC6: a size the widget does not list says so', async () => {
    const sum = { ...bugunDoc(), widget: { id: 'kilo', title: 'Kilo', sizes: ['medium', 'large'], every: 60 } };
    const s = shim({ answer: { code: 200, json: sum }, family: 'small', param: 'kilo', now: T0 });
    await run(phoneScript(FIXED), s);
    expect(texts(s.tree[0])).toEqual(['Kilo', 'Bu widget küçük için değil', 'orta, büyük']);
  });

  it('AC6: an unknown SF Symbol and an unreachable image draw nothing and throw nothing', async () => {
    for (const img of [404, 'throw'] as const) {
      const s = shim({ answer: { code: 200, json: bugunDoc({ icon: 'no.such.symbol' }) }, family: 'large', now: T0, images: { [IMG]: img } });
      await run(phoneScript(FIXED), s);
      const kinds = flat(s.tree[0]).filter((k) => k.kind === 'image').map((k) => (k.obj!.img as { kind: string }).kind);
      expect(kinds).toEqual(['drawn']);
      expect(texts(s.tree[0])[0]).toBe('Bugün');
      expect(s.imgFiles.size).toBe(0);
    }
  });

  it('an image is cached on the phone by its name: a second run reads the copy, no request', async () => {
    const s = shim({ answer: { code: 200, json: bugunDoc() }, family: 'medium', now: T0, images: { [IMG]: 200 }, param: 'bugun' });
    await run(phoneScript(FIXED), s);
    expect([...s.imgFiles.keys()]).toEqual([`/docs/dc-widget-img-${IMG}`]);
    const again = shim({ answer: { code: 200, json: { ...bugunDoc(), doc: { ...bugunDoc().doc, blocks: [{ type: 'image', src: IMG }, { type: 'spark', points: [1, 2, 3, 4, 5, 6, 7] }] } } }, family: 'medium', now: T0, images: {}, param: 'bugun' });
    for (const [k, v] of s.imgFiles) again.imgFiles.set(k, v);
    await run(phoneScript(FIXED), again);
    expect(again.requests.map((r) => r.url)).toEqual([`${B}bugun.json`]);
    expect(flat(again.tree[0]).some((k) => k.kind === 'image' && (k.obj!.img as { kind: string }).kind === 'jpg')).toBe(true);
  });

  it('an image src that is not a hash name is never fetched', async () => {
    const sum = bugunDoc();
    sum.doc.blocks = [{ type: 'image', src: '../../etc/passwd' } as never, { type: 'ring', value: 1, max: 2 } as never];
    const s = shim({ answer: { code: 200, json: sum }, family: 'large', now: T0 });
    await run(phoneScript(FIXED), s);
    expect(s.requests.map((r) => r.url)).toEqual([`${B}summary.json`]);
  });

  it('themes: neon is a gradient with its colours; dark and light are fixed; accent replaces the accent colour', async () => {
    const neon = shim({ answer: { code: 200, json: bugunDoc({ theme: 'neon' }) }, family: 'large', now: T0, images: { [IMG]: 200 } });
    await run(phoneScript(FIXED), neon);
    const g = neon.widget()!.backgroundGradient as { colors: Array<{ h: string }> };
    expect(g.colors.map((c) => c.h)).toEqual(['#0b0b16', '#1a0b2e']);
    expect(neon.draws[0].filter((op) => op[0] === 'stroke').map((op) => op.slice(1))).toEqual([['#c86bff', 0.22], ['#c86bff', 1]]);
    expect(flat(neon.tree[0]).find((k) => k.t === 'Antrenman günü')!.color).toBe('#3dffa2');
    const darkS = shim({ answer: { code: 200, json: bugunDoc({ theme: 'dark', accent: ['#ff0000'] }) }, family: 'medium', now: T0, images: { [IMG]: 200 } });
    await run(phoneScript(FIXED), darkS);
    expect((darkS.widget()!.backgroundColor as { h: string }).h).toBe('#1c1c1e');
    expect(darkS.draws[0].filter((op) => op[0] === 'stroke').map((op) => op[1])).toEqual(['#ff0000', '#ff0000']);
    expect(flat(darkS.tree[0]).find((k) => k.t === '750')!.color).toBe('#f2f2f7');
    const auto = shim({ answer: { code: 200, json: bugunDoc({ theme: 'auto' }) }, family: 'medium', now: T0, dark: true, images: { [IMG]: 200 } });
    await run(phoneScript(FIXED), auto);
    expect(auto.draws[0].filter((op) => op[0] === 'stroke').map((op) => op.slice(1))).toEqual([['#9d85ff', 0.22], ['#9d85ff', 1]]);
  });

  it('a block type this script does not know is skipped, the rest drawn', async () => {
    const sum = bugunDoc();
    sum.doc.blocks = [{ type: 'hologram', value: 1 } as never, { type: 'ring', value: 1, max: 4 } as never];
    const s = shim({ answer: { code: 200, json: sum }, family: 'medium', now: T0 });
    await run(phoneScript(FIXED), s);
    expect(texts(s.tree[0])).toContain('1');
    expect(s.draws).toHaveLength(1);
  });

  it('consent_needed: the line the Mac sends', async () => {
    const s = shim({ answer: { code: 200, json: { v: 1, app: { name: 'Ege' }, widget: { id: 'kilo', title: 'Kilo', sizes: ['medium'], every: 60 }, every: 60, fetchedAt: null, doc: null, error: { code: 'consent_needed', text: "Mac'te onay bekliyor" } } }, param: 'kilo', now: T0 });
    await run(phoneScript(FIXED), s);
    expect(texts(s.tree[0])).toContain("Mac'te onay bekliyor");
  });
});

describe('AC3: the frozen v1 script on v2 summaries', () => {
  it('skips blocks, theme, icon and accent2 and draws title, big and rows from the text fallback, with no error footer', async () => {
    const cut = cutWidgetDoc({
      title: 'Bugün', icon: 'sun.max.fill', theme: 'neon', accent: ['#ff00ff'],
      blocks: [
        { type: 'ring', value: 1450, max: 2200, label: 'Kalori', tone: 'accent2' },
        { type: 'bar', value: 92, max: 140, label: 'Protein', unit: 'g', tone: 'accent2' },
        { type: 'dots', label: 'Seri', items: [{ on: true }, { on: true }, { on: false }] },
        { type: 'spark', points: [1, 2, 3, 4, 5, 6, 7], label: 'Kilo' },
        { type: 'image', url: '/x.png' },
      ],
    });
    if (!cut.ok) throw new Error(cut.code);
    const doc = { ...cut.doc, blocks: cut.doc.blocks!.map((b) => (b.type === 'image' ? { type: 'image', src: IMG } : b)) };
    const sum = { v: 1, app: { name: 'Ege' }, widget: { id: 'bugun', title: 'Bugün', sizes: ['large'], every: 15 }, every: 15, fetchedAt: new Date(T0 - 60_000).toISOString(), doc };
    for (const family of ['small', 'medium', 'large']) {
      const s = shim({ answer: { code: 200, json: sum }, family, now: T0 });
      await run(v1Script(), s);
      const t = texts(s.tree[0]);
      expect(t[0]).toBe('Bugün');
      expect(t).toContain('1450 / 2200');
      expect(t).toContain('Kalori');
      expect(t).toContain('Protein');
      expect(t[t.length - 1]).toBe('1 dk önce');
    }
  });

  it("draws \"Mac'te onay bekliyor\" on a consent_needed summary", async () => {
    const s = shim({ answer: { code: 200, json: { v: 1, app: { name: 'Ege' }, widget: { id: 'main', title: 'Ege', sizes: ['small', 'medium', 'large'], every: 15 }, every: 15, fetchedAt: null, doc: null, error: { code: 'consent_needed', text: "Mac'te onay bekliyor" } } }, now: T0 });
    await run(v1Script(), s);
    expect(texts(s.tree[0])).toContain("Mac'te onay bekliyor");
  });
});

// ─── Insight widgets (insight-widget D11, D12; IW-AC9, IW-AC11 script half) ───

describe('phone script: an insight answer (labLayout)', () => {
  const REF = 'fedcba9876543210';
  const labInput = { origin: 'https://phone.example.dreamcontext.app', fixed: true, key: 'k'.repeat(43), every: 15, name: 'MRR (Paddle) · Tilki', appKey: REF, first: 'insight' };
  const head = (o: Record<string, unknown> = {}) => ({
    render: 'line', title: 'MRR (Paddle)', unit: '$', value: 1953, prev: 1840, granularity: 'weekly',
    points: [1500, 1600, 1650, 1700, 1750, 1800, 1840, 1953], freshness: 'fresh', failing: false, ageMin: 12, manual: false,
    lastOkAt: '2026-11-28T09:00:00Z', ...o,
  });
  const answer = (h: Record<string, unknown>, ref: unknown = REF) => ({
    v: 1, app: { name: 'Tilki' }, widget: { id: 'insight', title: 'MRR (Paddle)', sizes: ['small', 'medium', 'large'], every: 15 }, every: 15,
    fetchedAt: new Date(T0 - 60_000).toISOString(), headline: h, ref, doc: { v: 1, title: 'MRR (Paddle)', big: { value: '1.953' } },
  });
  const urls = (n: Node) => flat(n).map((k) => k.obj?.url).filter(Boolean) as string[];
  const refreshes = (n: Node) => flat(n).filter((k) => k.kind === 'stack' && k.obj?.cornerRadius === 13);
  const SHEET = `https://phone.example.dreamcontext.app/#widgets/insight/${REF}`;

  async function draw(h: Record<string, unknown>, family: string, ref: unknown = REF, a: Answer | null = null) {
    const s = shim({ answer: a ?? { code: 200, json: answer(h, ref) }, family, now: T0 });
    // Scriptable has no URL global: the script must not need one.
    expect((s.ctx as Record<string, unknown>).URL).toBeUndefined();
    await run(phoneScript(labInput), s);
    return s;
  }

  it('asks insight.json and draws title, number, unit, change with the granularity word and the foot', async () => {
    const s = await draw(head(), 'medium');
    expect(s.requests[0].url).toBe('https://phone.example.dreamcontext.app/__widget/insight.json');
    const t = texts(s.tree[0]);
    expect(t[0]).toBe('MRR (Paddle)');
    expect(t).toContain('$');
    expect(t).toContain('▲ 113');
    expect(t).toContain('geçen hafta');
    expect(t[t.length - 1]).toBe('Tilki · 12 dk önce');
  });

  it('↻ per family: medium/large its own element with the /yenile link, the face the sheet link', async () => {
    for (const family of ['medium', 'large']) {
      const s = await draw(head(), family);
      expect((s.tree[0].obj as { url: string }).url).toBe(SHEET);
      expect(refreshes(s.tree[0])).toHaveLength(1);
      expect(urls(s.tree[0])).toContain(`${SHEET}/yenile`);
    }
  });

  it('small: no ↻ when fresh (sheet link); amber ↻ and the /yenile link when stale, failing or never', async () => {
    const fresh = await draw(head(), 'small');
    expect(refreshes(fresh.tree[0])).toHaveLength(0);
    expect((fresh.tree[0].obj as { url: string }).url).toBe(SHEET);
    for (const o of [{ freshness: 'stale', ageMin: 4320 }, { failing: true }, { freshness: 'never', value: null, ageMin: null, lastOkAt: null }]) {
      const s = await draw(head(o), 'small');
      expect(refreshes(s.tree[0])).toHaveLength(1);
      expect((s.tree[0].obj as { url: string }).url).toBe(`${SHEET}/yenile`);
    }
    // Manual and stale: a quiet ↻ on a small face is not drawn as amber, and the tap opens the sheet.
    const manual = await draw(head({ freshness: 'stale', manual: true, ageMin: 4320 }), 'small');
    expect((manual.tree[0].obj as { url: string }).url).toBe(SHEET);
  });

  it('the state feet: stale, manual, failing (never the error text), never', async () => {
    const foot = async (o: Record<string, unknown>) => { const t = texts((await draw(head(o), 'medium')).tree[0]); return t[t.length - 1]; };
    expect(await foot({ freshness: 'stale', ageMin: 3 * 24 * 60 })).toBe('3 gün önce güncellendi');
    expect(await foot({ freshness: 'stale', manual: true, ageMin: 3 * 24 * 60 })).toBe('Elle güncellenir · 28 Kas');
    expect(await foot({ failing: true })).toBe('⚠ Güncellenemedi · son veri 28 Kas');
    const never = texts((await draw(head({ freshness: 'never', value: null, prev: null, ageMin: null, lastOkAt: null, points: [] }), 'medium')).tree[0]);
    expect(never).toContain('Henüz veri yok');
  });

  it('a spark only with ≥7 points; large draws parts when the headline has them', async () => {
    const few = await draw(head({ points: [1, 2, 3] }), 'medium');
    expect(few.draws).toHaveLength(0);
    const many = await draw(head(), 'medium');
    expect(many.draws.length).toBeGreaterThan(0);
    const parts = await draw(head({ render: 'pie', parts: [{ label: 'iOS', value: 60, share: 0.6 }, { label: 'Web', value: 40, share: 0.4 }] }), 'large');
    const t = texts(parts.tree[0]);
    expect(t).toContain('iOS');
    expect(t).toContain('60 · %60');
  });

  it('a bad ref or no origin = no link at all', async () => {
    for (const ref of ['../x', 'FEDCBA9876543210', 42, null]) {
      const s = await draw(head({ freshness: 'stale', ageMin: 4320 }), 'medium', ref);
      expect(urls(s.tree[0])).toEqual([]);
    }
  });

  it('the Mac asleep: the kept copy with "Mac\'e ulaşılamıyor"', async () => {
    const first = await draw(head(), 'medium');
    const kept = [...first.files.entries()][0];
    const s = shim({ answer: 'throw', family: 'medium', now: T0 + 3 * 60 * 60_000, cache: { [kept[0].replace('/docs/', '')]: kept[1] } });
    await run(phoneScript(labInput), s);
    const t = texts(s.tree[0]);
    expect(t[0]).toBe('MRR (Paddle)');
    expect(t[t.length - 1]).toMatch(/^Mac'e ulaşılamıyor · son /);
  });
});
