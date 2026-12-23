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
import { phoneScript, scriptVersionFor } from '../../src/lib/apps/widget/phone-script.js';
import { cutWidgetDoc } from '../../src/lib/apps/widget/doc.js';

interface Node { kind: string; t?: string; color?: string; kids: Node[]; obj?: Record<string, unknown> }
type Answer = { code: number; json?: unknown; headers?: Record<string, string> } | 'throw';

const V1_BODY = readFileSync(join(__dirname, '..', 'fixtures', 'widget-phone-v1.js'), 'utf-8');

function shim(o: { answer: Answer | Record<string, Answer>; images?: Record<string, number | 'throw'>; cache?: Record<string, string> | string | null; family?: string; now?: number; param?: string | null; dark?: boolean }) {
  const files = new Map<string, string>();
  const imgFiles = new Map<string, unknown>();
  if (typeof o.cache === 'string') files.set('/docs/dc-widget-0123456789abcdef.json', o.cache);
  else if (o.cache) for (const [k, v] of Object.entries(o.cache)) files.set(`/docs/${k}`, v);
  const tree: Node[] = [];
  const requests: Array<{ url: string; headers: Record<string, string>; timeout: number }> = [];
  const draws: Array<Array<[string, ...unknown[]]>> = [];
  const decoded: string[] = [];
  class Txt { font: unknown; lineLimit = 0; minimumScaleFactor = 1; constructor(public n: Node) {} set textColor(c: { h: string }) { this.n.color = c.h; } centerAlignText() {} leftAlignText() {} }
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
    method = 'GET'; headers: Record<string, string> = {}; timeoutInterval = 60; response: { statusCode: number; headers?: Record<string, string> } | null = null;
    constructor(public url: string) {}
    async loadJSON() {
      requests.push({ url: this.url, headers: this.headers, timeout: this.timeoutInterval });
      const a = route(this.url);
      if (a === 'throw') throw new Error('offline');
      this.response = { statusCode: a.code, headers: a.headers ?? {} };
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
    setTextColor(c: { h: string }) { this.ops.push(['textColor', c.h]); }
    setFont() {}
    setTextAlignedCenter() {}
    drawTextInRect(t: string) { this.ops.push(['text', t]); }
    drawImageInRect(img: unknown) { this.ops.push(['image', img]); }
    getImage() { return { kind: 'drawn', ops: this.ops }; }
  }
  class Path { ops: unknown[] = []; move(p: unknown) { this.ops.push(p); } addLine(p: unknown) { this.ops.push(p); } addQuadCurve(p: unknown) { this.ops.push(p); } addCurve(p: unknown) { this.ops.push(p); } addRoundedRect(r: unknown) { this.ops.push(r); } closeSubpath() {} }
  class LinearGradient { colors: Array<{ h: string }> = []; locations: number[] = []; }
  const RealDate = Date;
  const now = o.now ?? RealDate.now();
  const FakeDate = class extends RealDate { constructor(...a: unknown[]) { super(...(a.length ? a : [now]) as []); } static now() { return now; } } as DateConstructor;
  const font = new Proxy({}, { get: (_t, k) => () => String(k) });
  const ctx = vm.createContext({
    console, JSON, Math, String, Number, Promise, Array, Date: FakeDate, isFinite, isNaN, Object,
    ListWidget, Request, DrawContext, Path, LinearGradient,
    Image: { fromData: (d: { b64: string }) => { decoded.push(d.b64); return { kind: 'data', b64: d.b64 }; } },
    Data: { fromBase64String: (b64: string) => ({ b64 }) },
    Size: class { constructor(public w: number, public h: number) {} },
    Point: class { constructor(public x: number, public y: number) {} },
    Rect: class { constructor(public x: number, public y: number, public w: number, public h: number) {} },
    SFSymbol: { named: (n: string) => (['sun.max.fill', 'flame.fill', 'bolt.fill'].includes(n) ? { image: { kind: 'sym', name: n } } : null) },
    Device: { isUsingDarkAppearance: () => !!o.dark, preferredLanguages: () => [o.lang ?? 'tr-TR'] },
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
  return { ctx, tree, files, imgFiles, requests, draws, decoded, widget: () => set as ListWidget | null };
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
    expect(s.requests).toEqual([{ url: 'https://abc-def.trycloudflare.com/w/0123456789abcdef.json', headers: { Authorization: `Bearer ${input.key}`, Accept: 'application/json', 'Accept-Language': 'tr' }, timeout: 10 }]);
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

// ─── threads-sohbet-listesi C4: the agents widget on the Home Screen ────────

describe('threads-sohbet-listesi C4: agents faces in the Scriptable copy', () => {
  const ORIGIN = 'https://phone.example.dreamcontext.app';
  const tin = { origin: ORIGIN, fixed: true, key: 'k'.repeat(43), every: 15, name: 'dreamcontext Threads', appKey: 'fedcba9876543210', first: 'threads' };
  const PNG = 'data:image/png;base64,UE5H';
  const agent = (name: string, o: Record<string, unknown> = {}) => ({ name, kind: 'member', n: 0, asking: false, look: { initials: name.slice(0, 1).toUpperCase(), tone: 1 }, open: `#chat/Orbit%20Garden/member/${name.toLowerCase()}`, ...o });
  const answer = (agents: Record<string, unknown> | null, imgs: Record<string, string> = {}) => ({
    v: 1, kind: 'agents', app: { name: 'dreamcontext' }, widget: { id: 'threads', title: 'Agents', sizes: ['small', 'medium', 'large'], every: 15 }, every: 15,
    fetchedAt: new Date(T0 - 60_000).toISOString(), agents, threads: { count: 1, priority: false, more: 0, faces: [], posts: [] }, imgs,
  });
  const five = answer({
    more: 0,
    faces: [
      agent('Orbit Garden', { kind: 'super', asking: true, open: '#chat/Orbit%20Garden/super', look: { img: 'i0', initials: 'OG', tone: 2 } }),
      agent('Darwin', { n: 2, look: { img: 'i1', figure: { shape: 3, color: 2 }, initials: 'D', tone: 0 } }),
      agent('Atlas', { look: { figure: { shape: 1, color: 5 }, initials: 'A', tone: 3 } }),
      agent('Pam', { n: 120 }),
      agent('Evil', { open: 'https://evil.example/x', url: 'https://evil.example/y' }),
    ],
  }, { i0: PNG, i1: 'data:image/jpeg;base64,SlBH' });
  const urls = (n: Node) => flat(n).filter((k) => k.kind === 'stack' && k.obj?.url).map((k) => String(k.obj!.url));
  const faceImgs = (n: Node) => flat(n).filter((k) => k.kind === 'image');
  const chats = `${ORIGIN}/#chats`;

  it('AC4 medium: only the real faces (5 agents = 5 faces, no empty circle), names under them, each a checked chat link', async () => {
    const s = shim({ answer: { code: 200, json: five }, now: T0 });
    await run(phoneScript(tin), s);
    expect(s.requests[0].url).toBe(`${ORIGIN}/__widget/threads.json`);
    expect(faceImgs(s.tree[0])).toHaveLength(5);
    expect(texts(s.tree[0])).toEqual(['Orbit Garden', 'Darwin', 'Atlas', 'Pam', 'Evil']);
    expect(urls(s.tree[0])).toEqual([
      `${ORIGIN}/#chat/Orbit%20Garden/super`, `${ORIGIN}/#chat/Orbit%20Garden/member/darwin`, `${ORIGIN}/#chat/Orbit%20Garden/member/atlas`,
      `${ORIGIN}/#chat/Orbit%20Garden/member/pam`, chats,
    ]);
    expect(JSON.stringify(urls(s.tree[0]))).not.toContain('evil.example');
    expect((s.widget() as unknown as { url: string }).url).toBe(chats);
  });

  it('every face links signed in when the answer carries a grant (the copy the Mac hands out has tap = origin)', async () => {
    const G = 'Gr4nt_abcdefghijklmnopqrstuvwxyz0123456789';
    const s = shim({ answer: { code: 200, json: five, headers: { 'x-dreamcontext-sign-in': G } }, now: T0 });
    await run(phoneScript({ ...tin, tap: ORIGIN }), s);
    const signed = (h: string) => `${ORIGIN}/login?g=${G}${h}`;
    expect(urls(s.tree[0])).toEqual([
      signed('#chat/Orbit%20Garden/super'), signed('#chat/Orbit%20Garden/member/darwin'), signed('#chat/Orbit%20Garden/member/atlas'),
      signed('#chat/Orbit%20Garden/member/pam'), signed('#chats'),
    ]);
    expect((s.widget() as unknown as { url: string }).url).toBe(signed('#chats'));
  });

  it('AC4: only a round PNG is drawn (a JPEG key is not); no picture paints a corner or a theme colour', async () => {
    const s = shim({ answer: { code: 200, json: five }, now: T0, dark: true });
    await run(phoneScript(tin), s);
    expect(s.decoded).toEqual(['UE5H']);
    const ops = s.draws.flat();
    // No background-coloured fill anywhere (the old corner paint), dark or light. A figure's
    // features (its eyes) are white on its tone by design: that draw is the figure's, inside
    // its circle, so white is allowed there only.
    const isFigure = (d: Array<[string, ...unknown[]]>) => d.some((op) => op[0] === 'fill' && op[2] === 0.28);
    for (const d of s.draws) {
      const bgs = isFigure(d) ? ['#1c1c1e', '#e5e5ea', '#3a3a3c'] : ['#1c1c1e', '#ffffff', '#e5e5ea', '#3a3a3c'];
      for (const bg of bgs) expect(d.filter((op) => op[0] === 'fill' && String(op[1]).toLowerCase() === bg)).toHaveLength(0);
    }
    // The white in a figure only ever fills its features (a path), never a disc or the square.
    for (const d of s.draws.filter(isFigure)) {
      const at = d.findIndex((op) => op[0] === 'fill' && String(op[1]).toLowerCase() === '#ffffff');
      if (at < 0) continue;
      const rest = d.slice(at + 1);
      const next = rest.findIndex((op) => op[0] === 'fill');
      expect((next < 0 ? rest : rest.slice(0, next)).some((op) => op[0] === 'ellipse')).toBe(false);
    }
    // The badges: orange "!" in dark ink for the one waiting, red counts for unread.
    expect(ops).toContainEqual(['fill', '#ff9f0a', 1]);
    expect(ops).toContainEqual(['text', '!']);
    expect(ops).toContainEqual(['fill', '#ff3b30', 1]);
    expect(ops).toContainEqual(['text', '2']);
    expect(ops).toContainEqual(['text', '99+']);
    const orange = s.draws.filter((d) => d.some((op) => op[0] === 'fill' && op[1] === '#ff9f0a'));
    for (const d of orange) expect(d.filter((op) => op[0] === 'textColor').map((op) => op[1])).toContain('#202023');
  });

  it('AC4: the agents path never asks the phone for its theme', () => {
    const src = phoneScript(tin);
    const body = src.slice(src.indexOf('function agentsLayout'), src.indexOf('// ─── Insight widgets'));
    const helpers = src.slice(src.indexOf('// ─── The agents widget'), src.indexOf('function agentsLayout'));
    for (const part of [body, helpers]) {
      expect(part).not.toMatch(/\bdark\b/);
      expect(part).not.toContain('isUsingDarkAppearance');
    }
  });

  it('review r1 (widget-content-fits-family-box): every grid, cached or live, fits the smallest height of its family', () => {
    const src = phoneScript(tin);
    const from = src.indexOf('const AGENTS_MIN_H');
    const to = src.indexOf('/** The agents widget: small 2x2');
    expect(from).toBeGreaterThan(0);
    const agentsBox = new Function(`${src.slice(from, to)}\nreturn agentsBox;`)() as (f: string, rows: number, cached: boolean) => { S: number; c: number; H: number; used: number };
    const rowsOf: Record<string, number> = { small: 2, medium: 2, large: 4 };
    const minH: Record<string, number> = { small: 155, medium: 155, large: 345 };
    for (const family of ['small', 'medium', 'large']) {
      for (let rows = 1; rows <= rowsOf[family]; rows++) {
        for (const cached of [false, true]) {
          const b = agentsBox(family, rows, cached);
          expect(b.H, family).toBe(minH[family]);
          expect(b.used, `${family} ${rows} ${cached}`).toBeLessThanOrEqual(b.H);
          expect(b.S - b.c, 'room for the badge').toBeGreaterThanOrEqual(8);
          expect(b.c, 'a face stays readable').toBeGreaterThanOrEqual(40);
        }
      }
    }
  });

  it('small: 2x2 faces and one link for the whole widget (the Chats list)', async () => {
    const s = shim({ answer: { code: 200, json: five }, family: 'small', now: T0 });
    await run(phoneScript(tin), s);
    expect(faceImgs(s.tree[0])).toHaveLength(4);
    expect(urls(s.tree[0])).toEqual([]);
    expect((s.widget() as unknown as { url: string }).url).toBe(chats);
  });

  it('more agents than slots: seven faces and "+N" (which opens Chats); large holds 16', async () => {
    const many = answer({ more: 3, faces: Array.from({ length: 16 }, (_, i) => agent(`A${i}`)) });
    const s = shim({ answer: { code: 200, json: many }, now: T0 });
    await run(phoneScript(tin), s);
    expect(faceImgs(s.tree[0])).toHaveLength(8);
    expect(s.draws.flat()).toContainEqual(['text', '+12']);
    expect(urls(s.tree[0]).at(-1)).toBe(chats);
    const big = shim({ answer: { code: 200, json: many }, family: 'large', now: T0 });
    await run(phoneScript(tin), big);
    expect(faceImgs(big.tree[0])).toHaveLength(16);
    expect(big.draws.flat()).toContainEqual(['text', '+4']);
  });

  it('no agents: a calm line, no faces', async () => {
    const s = shim({ answer: { code: 200, json: answer({ more: 0, faces: [] }) }, now: T0 });
    await run(phoneScript(tin), s);
    expect(texts(s.tree[0])).toContain('Henüz ajan yok');
    expect(faceImgs(s.tree[0])).toHaveLength(0);
  });

  it('keeps the answer; the Mac asleep draws it dimmed with the last look time; a failed read keeps the last copy', async () => {
    const live = shim({ answer: { code: 200, json: five }, now: T0 });
    await run(phoneScript(tin), live);
    const cacheName = 'dc-widget-fedcba9876543210-threads.json';
    const kept = live.files.get(`/docs/${cacheName}`)!;
    expect(JSON.parse(kept)).toMatchObject({ agents: { faces: expect.any(Array) } });
    const asleep = shim({ answer: 'throw', cache: { [cacheName]: kept }, now: T0 + 3 * 3600_000 });
    await run(phoneScript(tin), asleep);
    const d = new Date(T0 - 60_000);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    expect(texts(asleep.tree[0])).toContain(`Mac uykuda · son bakış ${hm}`);
    expect(faceImgs(asleep.tree[0])).toHaveLength(5);
    expect(asleep.draws.flat().filter((op) => op[0] === 'fill' && op[1] === '#000000').length).toBe(5);
    const failed = shim({ answer: { code: 200, json: { ...answer(null), threads: null, error: { code: 'read_failed' } } }, cache: { [cacheName]: kept }, now: T0 });
    await run(phoneScript(tin), failed);
    expect(faceImgs(failed.tree[0])).toHaveLength(5);
    expect(texts(failed.tree[0]).some((x) => x.startsWith('Okunamadı'))).toBe(true);
  });

  it('an old Threads answer kept from before (no agents) is never drawn as faces', async () => {
    const cacheName = 'dc-widget-fedcba9876543210-threads.json';
    const old = JSON.stringify({ v: 1, widget: { id: 'threads' }, fetchedAt: new Date(T0).toISOString(), threads: { count: 2, faces: [{ who: 'X', n: 2, look: { initials: 'X', tone: 0 } }], posts: [] } });
    const s = shim({ answer: 'throw', cache: { [cacheName]: old }, now: T0 });
    await run(phoneScript(tin), s);
    expect(faceImgs(s.tree[0])).toHaveLength(0);
  });

  it('initials sit on the app\'s agent tints (white reads on them)', async () => {
    const { AGENT_TINT_HEX } = await import('../../src/lib/agents/figure-draw.js');
    const s = shim({ answer: { code: 200, json: five }, now: T0 });
    await run(phoneScript(tin), s);
    const fills = s.draws.flat().filter((op) => op[0] === 'fill').map((op) => String(op[1]).toLowerCase());
    expect(fills.some((h) => (AGENT_TINT_HEX.light as readonly string[]).includes(h))).toBe(true);
  });

  it('the Home Screen tints equal the app\'s --agent-tint tokens (each base mixed half with onyx)', async () => {
    const { AGENT_TINT_HEX } = await import('../../src/lib/agents/figure-draw.js');
    const css = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'styles', 'tokens.css'), 'utf-8');
    const bases = [...css.matchAll(/--agent-tint-(\d): color-mix\(in srgb, var\(--color-([a-z-]+)\) 50%, var\(--color-onyx\)\);/g)].map((m) => m[2]);
    expect(bases).toEqual(['azure', 'emerald', 'rich-plum', 'warm-coral', 'cobalt-link', 'amethyst', 'vivid-purple', 'caution']);
    const val = (name: string, dark: boolean): string => {
      const block = dark ? css.slice(css.indexOf("[data-theme='dark']")) : css;
      const m = new RegExp(`--color-${name}:\\s*([^;]+);`).exec(block) ?? new RegExp(`--color-${name}:\\s*([^;]+);`).exec(css);
      const v = m![1].trim();
      const ref = /^var\(--color-([a-z-]+)\)$/.exec(v);
      return ref ? val(ref[1], dark) : v;
    };
    const rgb = (v: string): number[] => {
      if (v.startsWith('#')) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
      const [h, sat, l] = /hsl\((\d+) (\d+)% (\d+)%\)/.exec(v)!.slice(1).map(Number);
      const c = (1 - Math.abs(2 * l / 100 - 1)) * sat / 100; const x = c * (1 - Math.abs(((h / 60) % 2) - 1)); const m = l / 100 - c / 2;
      const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
      return [r, g, b].map((n) => Math.round((n + m) * 255));
    };
    const onyx = rgb(val('onyx', false));
    for (const dark of [false, true]) {
      const want = bases.map((b) => rgb(val(b, dark)).map((n, i) => (n + onyx[i]) / 2));
      const got = (dark ? AGENT_TINT_HEX.dark : AGENT_TINT_HEX.light).map((h) => rgb(h));
      got.forEach((g, i) => g.forEach((n, j) => expect(Math.abs(n - want[i][j]), `${dark ? 'dark' : 'light'} tint ${i}`).toBeLessThanOrEqual(1)));
    }
  });

  it('the figure table follows the drawings (shape-N-24.svg): every body path, eye path and eye rect', async () => {
    const { FIGURE_DRAW } = await import('../../src/lib/agents/figure-draw.js');
    for (let n = 0; n < 8; n++) {
      const svg = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'components', 'agents', 'figure', `shape-${n}-24.svg`), 'utf-8');
      const f = FIGURE_DRAW[n];
      const ds = [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
      const rects = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"(?: rx="([\d.]+)")?/g)].map((m) => [+m[1], +m[2], +m[3], +m[4], m[5] ? +m[5] : 0]);
      const b = f.b as Record<string, unknown>;
      const tds = [...('d' in b ? [b.d] : []), ...f.k.filter((e): e is { d: string; w: number } => 'd' in e).map((e) => e.d)];
      expect(ds, `shape ${n} paths`).toEqual(tds);
      expect(rects, `shape ${n} eyes`).toEqual(f.k.filter((e): e is { r: [number, number, number, number, number] } => 'r' in e).map((e) => e.r));
      if ('c' in b) {
        const [cx, cy, r] = b.c as number[];
        const [bx, by, br] = b.bite as number[];
        expect(svg).toContain(`<circle cx="${cx}" cy="${cy}" r="${r}"`);
        expect(svg).toContain(`<circle cx="${bx}" cy="${by}" r="${br}"`);
      }
      if ('e' in b) {
        const [cx, cy, rx, ry, deg] = b.e as number[];
        expect(svg).toContain(`<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" transform="rotate(${deg} ${cx} ${cy})"`);
      }
    }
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

describe('a Home Screen widget tap opens dreamcontext, never Scriptable (owner 2026-12-12)', () => {
  const TAP = 'https://mac-9q2w.dreamcontext.app';
  const kiloSum = { ...summary, widget: { id: 'kilo', title: 'Kilo', sizes: ['small', 'medium', 'large'] }, doc: { v: 1, big: { value: '78,4 kg' } } };
  it('the script sets the widget link itself, to the phone app at this widget', async () => {
    const s = shim({ answer: { [`${B}kilo.json`]: { code: 200, json: kiloSum } }, param: 'kilo', now: T0 });
    await run(phoneScript({ ...FIXED, tap: TAP }), s);
    expect((s.widget() as unknown as { url: string }).url).toBe(`${TAP}/#widgets/w/0123456789abcdef/kilo`);
  });
  it('an empty Parameter links the widget the Mac answered with', async () => {
    const s = shim({ answer: { [`${B}summary.json`]: { code: 200, json: kiloSum } }, now: T0 });
    await run(phoneScript({ ...FIXED, tap: TAP }), s);
    expect((s.widget() as unknown as { url: string }).url).toBe(`${TAP}/#widgets/w/0123456789abcdef/kilo`);
  });
  it('the Mac unreachable: still the link, from the Parameter', async () => {
    const s = shim({ answer: 'throw', param: 'kilo', now: T0 });
    await run(phoneScript({ ...FIXED, tap: TAP }), s);
    expect((s.widget() as unknown as { url: string }).url).toBe(`${TAP}/#widgets/w/0123456789abcdef/kilo`);
  });
  it('no fixed phone address, or one that is not an https origin: no link of its own', async () => {
    for (const tap of [null, undefined, 'http://x.example', 'https://x.example/path', 'javascript:alert(1)']) {
      const s = shim({ answer: { [`${B}kilo.json`]: { code: 200, json: kiloSum } }, param: 'kilo', now: T0 });
      await run(phoneScript({ ...FIXED, tap }), s);
      expect((s.widget() as unknown as { url?: string }).url, String(tap)).toBeUndefined();
    }
  });
});

describe('the version an install records (review r2: a copy without the tap link counts as old)', () => {
  it('3 only when the script got a tap link', () => {
    expect(scriptVersionFor('https://dc.example.com')).toBe(5);
    for (const tap of [null, undefined, '', 'http://dc.example.com', 'https://dc.example.com/x']) expect(scriptVersionFor(tap), String(tap)).toBe(2);
  });
});

describe('a widget tap lands signed in: the answer\'s grant rides every link to the phone address', () => {
  const TAP = 'https://mac-9q2w.dreamcontext.app';
  const G = 'Gr4nt_abcdefghijklmnopqrstuvwxyz0123456789';
  const kiloSum = { ...summary, widget: { id: 'kilo', title: 'Kilo', sizes: ['small', 'medium', 'large'] }, doc: { v: 1, big: { value: '78,4 kg' } } };
  it('a grant in the answer (any header case) turns the tap into /login?g=<grant>#<deep link>', async () => {
    for (const h of ['x-dreamcontext-sign-in', 'X-Dreamcontext-Sign-In']) {
      const s = shim({ answer: { [`${B}kilo.json`]: { code: 200, json: kiloSum, headers: { [h]: G } } }, param: 'kilo', now: T0 });
      await run(phoneScript({ ...FIXED, tap: TAP }), s);
      expect((s.widget() as unknown as { url: string }).url).toBe(`${TAP}/login?g=${G}#widgets/w/0123456789abcdef/kilo`);
    }
  });
  it('no grant, a bad one, or the Mac unreachable: the plain link', async () => {
    for (const answer of [{ [`${B}kilo.json`]: { code: 200, json: kiloSum } }, { [`${B}kilo.json`]: { code: 200, json: kiloSum, headers: { 'x-dreamcontext-sign-in': 'bad grant!' } } }, 'throw' as const]) {
      const s = shim({ answer, param: 'kilo', now: T0 });
      await run(phoneScript({ ...FIXED, tap: TAP }), s);
      expect((s.widget() as unknown as { url: string }).url).toBe(`${TAP}/#widgets/w/0123456789abcdef/kilo`);
    }
  });
});
