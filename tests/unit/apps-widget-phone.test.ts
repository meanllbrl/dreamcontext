/**
 * The generated Scriptable script, run under a minimal Scriptable API shim (only the APIs the
 * script uses): it draws a live answer and caches it, draws the cached copy with its age when the
 * Mac does not answer (orange past 2x every), and never shows an error screen.
 */
import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { phoneScript } from '../../src/lib/apps/widget/phone-script.js';

interface Node { kind: string; t?: string; color?: string; kids: Node[] }

function shim(o: { answer: { code: number; json?: unknown } | 'throw'; cache?: string | null; family?: string; now?: number }) {
  const files = new Map<string, string>();
  if (o.cache) files.set('/docs/dc-widget-0123456789abcdef.json', o.cache);
  const tree: Node[] = [];
  const requests: Array<{ url: string; headers: Record<string, string>; timeout: number }> = [];
  class Txt { font: unknown; lineLimit = 0; minimumScaleFactor = 1; constructor(public n: Node) {} set textColor(c: { h: string }) { this.n.color = c.h; } }
  class Stack {
    constructor(public n: Node) {}
    addText(t: string) { const k: Node = { kind: 'text', t, kids: [] }; this.n.kids.push(k); return new Txt(k); }
    addSpacer() { this.n.kids.push({ kind: 'spacer', kids: [] }); }
    addStack() { const k: Node = { kind: 'stack', kids: [] }; this.n.kids.push(k); return new Stack(k); }
    centerAlignContent() {}
    setPadding() {}
  }
  let set: unknown = null;
  class ListWidget extends Stack { backgroundColor: unknown; refreshAfterDate: Date | null = null; constructor() { const n: Node = { kind: 'widget', kids: [] }; super(n); tree.push(n); } async presentMedium() {} }
  class Request {
    method = 'GET'; headers: Record<string, string> = {}; timeoutInterval = 60; response: { statusCode: number } | null = null;
    constructor(public url: string) {}
    async loadJSON() {
      requests.push({ url: this.url, headers: this.headers, timeout: this.timeoutInterval });
      if (o.answer === 'throw') throw new Error('offline');
      this.response = { statusCode: o.answer.code };
      return o.answer.json ?? { error: 'not_found' };
    }
  }
  const RealDate = Date;
  const now = o.now ?? RealDate.now();
  const FakeDate = class extends RealDate { constructor(...a: unknown[]) { super(...(a.length ? a : [now]) as []); } static now() { return now; } } as DateConstructor;
  const ctx = vm.createContext({
    console, JSON, Math, String, Promise, Date: FakeDate,
    ListWidget, Request,
    Color: Object.assign(function (this: { h: string }, h: string) { this.h = h; }, { dynamic: (a: unknown) => a }),
    Font: { semiboldSystemFont: () => 'sb', boldSystemFont: () => 'b', systemFont: () => 'r', mediumSystemFont: () => 'm' },
    Script: { setWidget: (w: unknown) => { set = w; }, complete: () => {} },
    config: { runsInWidget: true, widgetFamily: o.family ?? 'medium' },
    FileManager: { local: () => ({
      documentsDirectory: () => '/docs', joinPath: (a: string, b: string) => `${a}/${b}`,
      fileExists: (p: string) => files.has(p), readString: (p: string) => files.get(p), writeString: (p: string, s: string) => { files.set(p, s); },
    }) },
  });
  return { ctx, tree, files, requests, widget: () => set as ListWidget | null };
}

const flat = (n: Node): Node[] => [n, ...n.kids.flatMap(flat)];
const texts = (n: Node) => flat(n).filter((k) => k.kind === 'text').map((k) => k.t);

async function run(script: string, s: ReturnType<typeof shim>): Promise<void> {
  // Scriptable runs a script as an async body (top-level await).
  vm.runInContext(`(async () => {\n${script}\n})()`, s.ctx);
  for (let i = 0; i < 20 && !s.widget(); i++) await new Promise((r) => setTimeout(r, 5));
}

const input = { url: 'https://abc-def.trycloudflare.com/w/0123456789abcdef.json', key: 'k'.repeat(43), every: 15, name: 'Halo Lamba', appKey: '0123456789abcdef' };
const T0 = Date.parse('2026-12-02T22:00:00Z');
const summary = { v: 1, app: { name: 'Halo Lamba' }, every: 15, fetchedAt: new Date(T0 - 3 * 60_000).toISOString(), doc: { v: 1, big: { value: '07:30', label: 'Sonraki alarm' }, status: { text: 'Uyku modu açık', tone: 'ok' }, rows: [{ label: 'Işık', value: 'Kapalı' }, { label: 'Ses', value: 'Açık' }, { label: 'Alarm', value: '2' }] } };

describe('phone script (Scriptable)', () => {
  it('asks the Mac with its bearer key, draws the answer and caches it', async () => {
    const s = shim({ answer: { code: 200, json: summary }, now: T0 });
    await run(phoneScript(input), s);
    expect(s.requests).toEqual([{ url: input.url, headers: { Authorization: `Bearer ${input.key}`, Accept: 'application/json' }, timeout: 10 }]);
    const t = texts(s.tree[0]);
    expect(t).toEqual(['Halo Lamba', '07:30', 'Sonraki alarm', 'Uyku modu açık', 'Işık', 'Kapalı', 'Ses', 'Açık', 'Alarm', '2', '3 dk önce']);
    expect(JSON.parse(s.files.get('/docs/dc-widget-0123456789abcdef.json')!)).toEqual(summary);
    expect(s.widget()!.refreshAfterDate!.getTime()).toBe(T0 + 15 * 60_000);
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
    // With nothing kept: the line, and no "gün önce" from a missing time.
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

  it('a name cannot break out of the config literal', () => {
    const evil = phoneScript({ ...input, name: 'x"};alert(1)//</script>\u2028' });
    const line = evil.split('\n').find((l) => l.startsWith('const CFG = '))!;
    expect(JSON.parse(line.slice('const CFG = '.length, -1)).name).toBe('x"};alert(1)//</script>\u2028');
    expect(evil.split('\n')[0]).toMatch(/^\/\/ dreamcontext widget: [\p{L}\p{N} ._-]*$/u);
    // The whole script still parses as one body (nothing escaped into code).
    expect(() => new vm.Script(`(async () => {\n${evil}\n})`)).not.toThrow();
    expect(() => phoneScript({ ...input, url: 'javascript:alert(1)' })).toThrow();
    // The App's permanent host carries the summary on its own row (app-sabit-pwa W-ROWS); nothing else on it.
    expect(() => phoneScript({ ...input, url: 'https://demo-mac-abcdefghij.dreamcontext.app/__widget/summary.json' })).not.toThrow();
    expect(() => phoneScript({ ...input, url: 'https://demo-mac-abcdefghij.dreamcontext.app/__widget/install' })).toThrow();
    expect(() => phoneScript({ ...input, key: 'a"b' })).toThrow();
  });
});
