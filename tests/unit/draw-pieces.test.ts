import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { formatPieceList, loadBuilder } from '../../src/lib/whiteboards/spec-draw.js';

/**
 * The draw kit's `piece`s: items of the 16 public Excalidraw libraries the owner chose on the
 * "Çizim bileşenleri" board (2026-12-13), vendored as data and placed by name, plus the `flow`
 * step shapes and yes/no branch built on them.
 */

const ROOT = join(import.meta.dirname, '..', '..');
const KIT = join(ROOT, 'skill-draw');
const require_ = createRequire(import.meta.url);
const PIECES = require_(join(KIT, 'scripts', 'lib', 'pieces.js'));
const STYLE = require_(join(KIT, 'scripts', 'lib', 'style.js'));
const BUILD = require_(join(KIT, 'scripts', 'build_excalidraw.js'));
const DIR = join(KIT, 'scripts', 'lib', 'pieces');

type El = { type: string; text?: string; align?: string; backgroundColor?: string; strokeColor?: string; points?: number[][]; x?: number; y?: number; width?: number; group?: string };

const texts = (els: El[]) => els.filter((e) => e.type === 'text').map((e) => e.text);

function build(elements: unknown[]): { res: Record<string, number>; scene: { elements: Record<string, unknown>[] } } {
  const dir = mkdtempSync(join(tmpdir(), 'dc-pieces-'));
  const out = join(dir, 'b.excalidraw.md');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const res = BUILD.buildExcalidraw({ out, elements });
    const md = readFileSync(out, 'utf8');
    return { res, scene: JSON.parse(md.split('```json')[1].split('```')[0]) };
  } finally {
    warn.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('vendored library files', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));

  it('ships the 16 chosen libraries, each naming its source, authors and licence', () => {
    expect(files).toHaveLength(16);
    for (const f of files) {
      const doc = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
      expect(doc.library, f).toBeTruthy();
      expect(doc.source, f).toMatch(/^https:\/\/github\.com\/excalidraw\/excalidraw-libraries\/blob\/main\/libraries\/.+\.excalidrawlib$/);
      expect(doc.authors.length, f).toBeGreaterThan(0);
      expect(doc.license, f).toMatch(/MIT/);
      expect(Object.keys(doc.pieces).length, f).toBeGreaterThan(0);
    }
    expect(readFileSync(join(DIR, 'LICENSE'), 'utf8')).toMatch(/MIT License/);
  });

  it('carries the Freepik credit where the collaboration scenes are used', () => {
    const doc = JSON.parse(readFileSync(join(DIR, 'stick-figures-collaboration.json'), 'utf8'));
    expect(doc.attribution).toMatch(/Freepik/);
    expect(Object.keys(doc.pieces).every((n) => n.startsWith('scene/'))).toBe(true);
  });

  it('fills each slot at most once per piece, so a label is never printed twice', () => {
    for (const f of files) {
      const doc = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
      for (const [name, p] of Object.entries(doc.pieces as Record<string, { elements: { slot?: string }[] }>)) {
        const slots = p.elements.filter((e) => e.slot).map((e) => e.slot);
        expect(new Set(slots).size, name).toBe(slots.length);
      }
    }
    // The braces of the document DB stay braces.
    expect(texts(PIECES.piece({ name: 'arch/document-db', label: 'Orders' })).sort()).toEqual(['Orders', '{', '}'].sort());
  });

  it('has every group the brief asks for', () => {
    const names: string[] = PIECES.pieceNames();
    for (const n of ['flow/decision', 'flow/start-end', 'flow/document', 'flow/database', 'flow/input', 'decision/sideways',
      'arch/database', 'arch/queue', 'c4/person', 'arch/cloud', 'c4/boundary', 'figure/robot', 'figure/person', 'bubble/speech-left',
      'wire/alert-info', 'wire/badge', 'wire/table', 'wire/card', 'wire/tabs', 'wire/progress-bar', 'icon/pdf', 'stamp/yes',
      'ia/page', 'comms/slack', 'scene/conversation']) expect(names).toContain(n);
  });
});

describe('piece', () => {
  it('fills the label slot of a shape and leaves an unfilled blank slot out', () => {
    const filled: El[] = PIECES.piece({ name: 'flow/decision', label: 'Paid?' });
    expect(texts(filled)).toEqual(['Paid?']);
    const empty: El[] = PIECES.piece({ name: 'flow/decision' });
    expect(texts(empty)).toEqual([]);
  });

  it('fills yes/no slots of a decision fork', () => {
    const els: El[] = PIECES.piece({ name: 'decision/sideways', label: 'Ödedi mi?', yes: 'evet', no: 'hayır' });
    expect(texts(els).sort()).toEqual(['evet', 'hayır', 'Ödedi mi?'].sort());
  });

  it('puts a label under a piece with no text of its own, and a caption always under it', () => {
    const els = PIECES.piece({ name: 'figure/robot', h: 80, label: 'Claude', caption: 'agent' });
    const t = (els as El[]).filter((e) => e.type === 'text');
    expect(t.map((e) => e.text)).toEqual(['Claude', 'agent']);
    expect(t[0].y!).toBeGreaterThanOrEqual(80);
    expect(els.h).toBeGreaterThan(80);
  });

  it('writes a long label in whole words and never grows it up over its own drawing', () => {
    const cat = PIECES.catalog();
    for (const name of PIECES.pieceNames() as string[]) {
      const p = cat.get(name);
      const slot = p.elements.find((e: { slot?: string }) => e.slot === 'label');
      if (!slot || name.startsWith('flow/')) continue;
      for (const label of ['Session cache store', 'Payments worker container', 'Monorepo on GitHub']) {
        const els = PIECES.piece({ name, h: 90, label });
        const t = (els as (El & { fontSize: number })[]).find((e) => e.type === 'text' && e.text!.replace(/\s+/g, '') === label.replace(/\s+/g, ''));
        expect(t, `${name} "${label}"`).toBeTruthy();
        for (const tk of t!.text!.split(/\s+/)) expect(label.split(' '), `${name}: '${tk}'`).toContain(tk);
      }
    }
    // A name under its icon starts where the library put it and grows down, off the logo.
    for (const name of ['arch/github', 'arch/docker', 'arch/archive']) {
      const p = cat.get(name);
      const slot = p.elements.find((e: { slot?: string }) => e.slot === 'label');
      const k = 90 / p.h;
      const t = (PIECES.piece({ name, h: 90, label: 'Payments worker container' }) as El[]).find((e) => e.type === 'text' && e.text!.startsWith('Payments'))!;
      expect(t.y!, name).toBeGreaterThanOrEqual(slot.y * k - 8);
    }
  });

  it('keeps filled words off each other: no piece gets a text overlap its own words did not have', () => {
    type T = El & { fontSize: number };
    const pairs = (els: T[]) => {
      const r = els.filter((e) => e.type === 'text').map((t) => [t.x!, t.y!, t.x! + t.width!, t.y! + t.text!.split('\n').length * t.fontSize * 1.25]);
      let n = 0;
      for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
        if (Math.min(r[i][2], r[j][2]) - Math.max(r[i][0], r[j][0]) > 2 && Math.min(r[i][3], r[j][3]) - Math.max(r[i][1], r[j][1]) > 2) n++;
      }
      return n;
    };
    const fills = [
      { label: 'Delete file?', note: 'This cannot be undone', kind: '[service]', yes: 'Delete', no: 'Cancel' },
      { label: 'Payments worker container', note: 'Runs every night at two', kind: '[container: Node]', yes: 'evet', no: 'hayır' },
    ];
    for (const name of PIECES.pieceNames() as string[]) for (const size of [{}, { h: 90 }]) {
      const base = pairs(PIECES.piece({ name, ...size }));
      for (const f of fills) expect(pairs(PIECES.piece({ name, ...size, ...f })), `${name} ${JSON.stringify(size)} ${f.label}`).toBeLessThanOrEqual(base);
    }
    // A dialog's two buttons stay on their own sides of the divider; a fork's yes stays in its circle.
    const d = PIECES.piece({ name: 'wire/dialog', label: 'Delete file?', yes: 'Delete', no: 'Cancel' }) as El[];
    const del = d.find((e) => e.text === 'Delete')!, can = d.find((e) => e.text === 'Cancel')!;
    expect(del.x! + del.width!).toBeLessThan(can.x!);
    const fk = PIECES.piece({ name: 'decision/fork-down', h: 90, label: 'Paid?', yes: 'Yes', no: 'No' });
    expect((fk as El[]).find((e) => e.text === 'Yes')!.y!).toBeLessThan(fk.y + fk.h - 10);
  });

  it('never lays a filled word over the piece\'s drawing: a name that does not fit goes under the piece', () => {
    type T = El & { fontSize: number; height?: number; points?: number[][] };
    const ext = (e: T) => {
      if (e.points) { const xs = e.points.map((q) => e.x! + q[0]), ys = e.points.map((q) => e.y! + q[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; }
      return [e.x!, e.y!, e.x! + (e.width || 0), e.y! + (e.height || 0)];
    };
    // How many drawing elements a text box crosses (touches without lying wholly inside one).
    const crossings = (els: T[]) => {
      let n = 0;
      for (const t of els.filter((e) => e.type === 'text')) {
        const r = [t.x!, t.y!, t.x! + t.width!, t.y! + t.text!.split('\n').length * t.fontSize * 1.25];
        for (const d of els.filter((e) => e.type !== 'text')) {
          const b = ext(d);
          const hit = Math.min(r[2], b[2]) - Math.max(r[0], b[0]) > 1 && Math.min(r[3], b[3]) - Math.max(r[1], b[1]) > 1;
          if (hit && !(b[0] <= r[0] && b[1] <= r[1] && b[2] >= r[2] && b[3] >= r[3])) n++;
        }
      }
      return n;
    };
    const sets = [
      { label: 'Notifications', note: 'Reddedildi sonra', kind: '[Onaylandı]', yes: 'Approved', no: 'Rejected' },
      { label: 'Payments', yes: 'Onaylandı', no: 'Reddedildi' },
    ];
    const cat = PIECES.catalog();
    for (const name of PIECES.pieceNames() as string[]) {
      if (name.startsWith('flow/') || cat.get(name).labelBox) continue;   // a bubble writes inside its own box
      for (const size of [{}, { h: 90 }, { h: 70 }]) {
        const base = crossings(PIECES.piece({ name, ...size }));
        for (const f of sets) expect(crossings(PIECES.piece({ name, ...size, ...f })), `${name} ${JSON.stringify(size)} ${f.label}`).toBeLessThanOrEqual(base);
      }
    }
    // The fork's yes/no that do not fit their circles are written under the piece, both of them.
    const fk = PIECES.piece({ name: 'decision/fork-down', h: 90, label: 'Paid?', yes: 'Approved', no: 'Rejected' });
    for (const w of ['Approved', 'Rejected']) expect((fk as El[]).find((e) => e.text === w)!.y!, w).toBeGreaterThanOrEqual(90 - 1);
  });

  // The real shape, not its bounding box: a line of text whose middle is inside a diamond, an
  // ellipse, a box or a closed hand-drawn outline must have all four corners inside it too.
  type S = El & { fontSize: number; height?: number };
  const isClosed = (e: S) => ['rectangle', 'ellipse', 'diamond'].includes(e.type)
    || (e.type === 'line' && !!e.points && e.points.length >= 3 && Math.hypot(e.points[0][0] - e.points.at(-1)![0], e.points[0][1] - e.points.at(-1)![1]) <= 6);
  const within = (e: S, px: number, py: number) => {
    if (e.type === 'rectangle') return px >= e.x! - 0.5 && px <= e.x! + e.width! + 0.5 && py >= e.y! - 0.5 && py <= e.y! + e.height! + 0.5;
    const cx = e.x! + e.width! / 2, cy = e.y! + e.height! / 2;
    if (e.type === 'diamond') return Math.abs(px - cx) / (e.width! / 2) + Math.abs(py - cy) / (e.height! / 2) <= 1.02;
    if (e.type === 'ellipse') return ((px - cx) / (e.width! / 2)) ** 2 + ((py - cy) / (e.height! / 2)) ** 2 <= 1.04;
    const pts = e.points!.map(([a, b]) => [e.x! + a, e.y! + b]);
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  // `union`: the outlines are parts of ONE shape (a cloud: puffs over a body), so a corner need only be in some part.
  const outOfShape = (els: S[], union = false) => {
    const outs = els.filter((e) => e.type !== 'text' && isClosed(e));
    let n = 0;
    for (const t of els.filter((e) => e.type === 'text')) {
      const lh = t.fontSize * STYLE.LH;
      t.text!.split('\n').forEach((l, i) => {
        const w = STYLE.measureText(l, t.fontSize);
        const l0 = t.align === 'left' ? t.x! : t.align === 'right' ? t.x! + t.width! - w : t.x! + (t.width! - w) / 2;
        const y0 = t.y! + i * lh + 2, y1 = t.y! + (i + 1) * lh - 2, mid = l0 + w / 2;
        const corners = [[l0, y0], [l0 + w, y0], [l0, y1], [l0 + w, y1]];
        const holders = outs.filter((o) => within(o, mid, (y0 + y1) / 2));
        if (union) { if (holders.length && !corners.every(([a, b]) => outs.some((o) => within(o, a, b)))) n++; return; }
        for (const o of holders) if (!corners.every(([a, b]) => within(o, a, b))) n++;
      });
    }
    return n;
  };

  it('keeps every filled word inside the real outline it sits in, at any size and length, Turkish too', () => {
    const sets = [
      { label: 'Did the customer confirm the order?', note: 'Runs every night at two', kind: '[container: Node]', yes: 'Approved', no: 'Rejected' },
      { label: 'Müşteri siparişi onayladı mı?', yes: 'Onaylandı', no: 'Reddedildi' },
      { label: 'Is the payment approved?', yes: 'Delete', no: 'Cancel' },
    ];
    const fails: string[] = [];
    for (const name of PIECES.pieceNames() as string[]) for (const size of [{}, { h: 90 }, { h: 70 }, { w: 200 }]) {
      const union = !!PIECES.catalog().get(name).labelBox;
      const base = outOfShape(PIECES.piece({ name, ...size }), union);
      for (const f of sets) if (outOfShape(PIECES.piece({ name, ...size, ...f }), union) > base) fails.push(`${name} ${JSON.stringify(size)} ${f.label}`);
    }
    for (const q of ['Did the customer confirm the order?', 'Müşteri siparişi onayladı mı?', 'Paid?'])
      for (const [w, h] of [[200, 72], [140, 64]]) for (const shape of ['decision', 'database', 'input', 'start', 'document', 'preparation', 'manual-input', 'documents'])
        if (outOfShape(STYLE.flow({ w, h, steps: [{ text: q, shape }] }))) fails.push(`flow ${shape} ${w}x${h} ${q}`);
    expect(fails).toEqual([]);
  });

  it('never stacks a name and its caption: under every piece, at any size', () => {
    type T = El & { fontSize: number };
    const fails: string[] = [];
    for (const name of PIECES.pieceNames() as string[]) for (const size of [{}, { h: 90 }]) {
      const els = (PIECES.piece({ name, ...size, label: 'Payments worker container', caption: 'Runs every night' }) as T[]).filter((e) => e.type === 'text');
      const cap = els.find((e) => e.text!.includes('every'))!;
      for (const t of els) {
        if (t === cap) continue;
        const b = t.y! + t.text!.split('\n').length * t.fontSize * STYLE.LH;
        if (Math.min(t.x! + t.width!, cap.x! + cap.width!) - Math.max(t.x!, cap.x!) > 2 && b - cap.y! > 2) fails.push(`${name} ${JSON.stringify(size)}: ${t.text}`);
      }
    }
    expect(fails).toEqual([]);
  });

  it('keeps a word the library set flush left at its edge and inside its box (a select\'s value)', () => {
    const els = PIECES.piece({ name: 'wire/select', label: 'Choose a plan' }) as S[];
    const t = els.find((e) => e.text === 'Choose a plan')!;
    expect(t.align).toBe('left');
    expect(t.y! + t.fontSize * STYLE.LH).toBeLessThanOrEqual(els.y + els.h + 1);   // inside, not a caption
    const divider = els.filter((e) => e.type === 'line').map((e) => e.x!).sort((a, b) => a - b)[0];
    expect(t.x! + t.width!).toBeLessThanOrEqual(divider);
  });

  it('wraps and shrinks a long bubble label to stay inside the bubble', () => {
    const els = PIECES.piece({ name: 'bubble/speech-left', label: 'a long thought that keeps going and going well past the edge of any bubble, twice over' });
    const t = (els as (El & { fontSize: number })[]).find((e) => e.type === 'text')!;
    expect(t.y!).toBeGreaterThanOrEqual(els.y);
    expect(t.y! + t.text!.split('\n').length * t.fontSize * 1.25).toBeLessThanOrEqual(els.y + els.h + 1);
    // A thought cloud (puffs over a body) writes in its body, not under itself as a caption.
    const th = PIECES.piece({ name: 'bubble/thought', label: 'Veriyi topluyorum' });
    const tt = (th as (El & { fontSize: number })[]).find((e) => e.type === 'text')!;
    expect(tt.y! + tt.text!.split('\n').length * tt.fontSize * 1.25).toBeLessThanOrEqual(th.y + th.h * 0.7);
  });

  it('scales to the size asked for and moves as one group', () => {
    const els = PIECES.piece({ name: 'arch/database', w: 200 });
    expect(Math.round(els.w)).toBe(200);
    expect(new Set((els as El[]).map((e) => e.group)).size).toBe(1);
  });

  it('recolours with a palette name, and fill: true fills an outline (closing a hand-drawn gap)', () => {
    const blue = STYLE.pal('blue');
    const els: El[] = PIECES.piece({ name: 'flow/input', color: 'blue', fill: true, label: 'x' });
    const shape = els.find((e) => e.type === 'line')!;
    expect(shape.strokeColor).toBe(blue.stroke);
    expect(shape.backgroundColor).toBe(blue.fill);
    expect(shape.points![shape.points!.length - 1]).toEqual(shape.points![0]);
  });

  it('refuses an unknown name and names the nearest ones', () => {
    expect(() => PIECES.piece({ name: 'arch/databse' })).toThrow(/unknown piece 'arch\/databse'.*arch\//);
    expect(() => PIECES.piece({ name: 'robot' })).toThrow(/kit --pieces/);
  });
});

describe('flow with shapes and a yes/no branch', () => {
  it('draws a shaped step as its piece and a plain step as a card', () => {
    const els: El[] = STYLE.flow({ steps: [{ text: 'Start', shape: 'start' }, 'Work', { text: 'Rows', shape: 'database' }] });
    expect(texts(els)).toEqual(['Start', 'Work', 'Rows']);
    expect(els.filter((e) => e.type === 'rectangle')).toHaveLength(1);   // only the plain step is a card
  });

  it('branches a decision sideways under "no" and goes on under "yes"', () => {
    const els: El[] = STYLE.flow({ steps: ['Open', { text: 'Signed in?', branch: 'Sign in' }, 'Home'] });
    const t = texts(els);
    expect(t).toEqual(expect.arrayContaining(['Signed in?', 'Sign in', 'Home', 'yes', 'no']));
    expect(els.filter((e) => e.type === 'arrow')).toHaveLength(3);
    const branch = els.find((e) => e.text === 'Sign in')!;
    const decision = els.find((e) => e.text === 'Signed in?')!;
    expect(branch.y!).toBeGreaterThan(decision.y! + 40);                  // below it, flow running right
  });

  it('takes renamed arrows, a list of branch steps, and a branch to the right in a down flow', () => {
    const els: El[] = STYLE.flow({
      direction: 'down',
      steps: ['A', { text: 'Paid?', branch: ['Paywall', { text: 'Pay', label: 'buy' }], yes: 'evet', no: 'hayır' }, { text: 'B', label: 'own' }],
    });
    const t = texts(els);
    expect(t).toEqual(expect.arrayContaining(['hayır', 'buy', 'own', 'Paywall', 'Pay']));
    expect(t).not.toContain('evet');                                       // the next step named its own label
    const paywall = els.find((e) => e.text === 'Paywall')!;
    const paid = els.find((e) => e.text === 'Paid?')!;
    expect(paywall.x!).toBeGreaterThan(paid.x! + 150);
  });

  it('keeps a decision note and a branch step note clear of the "no" label, other notes and the next card', () => {
    type T = El & { fontSize?: number };
    const rect = (e: T) => ({ x0: e.x!, y0: e.y!, x1: e.x! + e.width!, y1: e.y! + e.text!.split('\n').length * e.fontSize! * 1.25 });
    const hit = (a: T, b: T) => { const p = rect(a), q = rect(b); return p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1; };
    const note = 'checks the session cookie and the refresh token before it lets you in';
    const els: T[] = STYLE.flow({
      w: 200,
      steps: ['Open', { text: 'Signed in?', branch: [{ text: 'Sign in', note: 'email link sent to the address on file' }, 'Retry'], note },
        { text: 'Paid?', branch: { text: 'Paywall', note: 'shows the yearly plan first' }, note: 'one line' }, 'Home'],
    });
    const t = els.filter((e) => e.type === 'text');
    for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) expect(hit(t[i], t[j]), `${t[i].text} / ${t[j].text}`).toBe(false);
    // Each note ends above the card under it.
    const by = (s: string) => t.find((e) => e.text === s)!;
    const below = (n: T, card: string) => expect(rect(n).y1).toBeLessThan(by(card).y! - 10);
    below(t.find((e) => e.text!.startsWith('checks'))!, 'Sign in');
    below(t.find((e) => e.text!.startsWith('email'))!, 'Retry');
    below(by('one line'), 'Paywall');
  });

  it('keeps every step name inside its step box, whole words, at any length, so arrows and notes under it find free space', () => {
    const shapes = ['start', 'end', 'decision', 'document', 'documents', 'database', 'input', 'manual-input', 'predefined', 'preparation', 'delay', 'process', 'flow/document'];
    const names = ['Signed in?', 'Send welcome email', 'Write the order to Postgres', 'Check whether the user is signed in', 'Hoş geldin e-postasını gönder ve kaydı aç, sonra bekle'];
    const h = 72;
    for (const shape of shapes) for (const text of names) for (const direction of ['right', 'down']) for (const w of [200, 140]) {
      const els: (El & { fontSize: number })[] = STYLE.flow({ w, h, direction, steps: [{ text, shape, branch: 'Sign in', note: 'checks the cookie' }, { text, shape }, 'Ship'] });
      const g = direction === 'right' ? 120 : 64;
      const mine = els.filter((e) => e.type === 'text' && e.text!.replace(/\s+/g, '') === text.replace(/\s+/g, ''));
      expect(mine, `${shape} ${text}`).toHaveLength(2);
      const words = text.split(/\s+/);
      mine.forEach((t, i) => {
        const at = direction === 'right' ? { x: i * (w + g), y: 0 } : { x: 0, y: i * (h + g) };
        const where = `${shape} ${direction} w${w} "${text}"`;
        expect(t.y!, where).toBeGreaterThanOrEqual(at.y - 1);
        expect(t.y! + t.text!.split('\n').length * t.fontSize * 1.25, where).toBeLessThanOrEqual(at.y + h + 1);
        expect(t.x!, where).toBeGreaterThanOrEqual(at.x - 1);
        expect(t.x! + t.width!, where).toBeLessThanOrEqual(at.x + w + 1);
        // Broken only between words (or after a hyphen), never mid-word.
        for (const tk of t.text!.split(/\s+/)) expect(words.some((wd) => wd === tk || (wd.includes('-') && wd.includes(tk))), `${where}: '${tk}'`).toBe(true);
      });
    }
  });

  it('takes only the flow-chart shapes as a step, and points any other piece to its own piece spec', () => {
    expect(() => STYLE.flow({ steps: [{ text: 'x', shape: 'hexagon' }] })).toThrow(/flow step shape 'hexagon': use one of process, start/);
    expect(() => STYLE.flow({ steps: [{ text: 'API', shape: 'arch/server' }] })).toThrow(/"type": "piece", "name": "arch\/server"/);
    expect(texts(STYLE.flow({ steps: [{ text: 'Rows', shape: 'flow/database' }] }) as El[])).toEqual(['Rows']);
  });
});

describe('a whole drawing with pieces', () => {
  it('builds clean: no overlaps, hand-drawn strokes kept as freedraw', () => {
    const { res, scene } = build([{ type: 'stack', gap: 40, items: [
      { type: 'flow', steps: [{ text: 'Open', shape: 'start' }, { text: 'Paid?', branch: { text: 'Paywall', shape: 'document' } }, { text: 'Rows', shape: 'database' }] },
      { type: 'row', gap: 30, items: [
        { type: 'piece', name: 'figure/robot-thinking', h: 90, caption: 'Agent' },
        { type: 'piece', name: 'bubble/thought', w: 190, label: 'Collecting' },
        { type: 'piece', name: 'scene/conversation' },
        { type: 'piece', name: 'wire/alert-success', label: 'Sent.' },
      ] },
    ] }]);
    expect(res.overlaps).toBe(0);
    expect(res.buriedText).toBe(0);
    const kinds = new Set(scene.elements.map((e) => e.type));
    expect(kinds.has('freedraw')).toBe(true);
    const fd = scene.elements.find((e) => e.type === 'freedraw')!;
    expect(fd.simulatePressure).toBe(true);
  });

  it('is a spec type the whiteboard accepts', () => {
    expect(loadBuilder(KIT).SPEC_TYPES).toEqual(expect.arrayContaining(['piece', 'freedraw']));
  });
});

describe('the kit text', () => {
  it('`kit --pieces` lists every piece by group with its library, and the Freepik credit', () => {
    const cat = loadBuilder(KIT).pieceCatalog();
    const text = formatPieceList(cat);
    for (const p of cat) {
      const [g, k] = p.name.split('/');
      const line = text.split('\n').find((l: string) => l.startsWith(`${g}/ `) && l.includes(`(${p.library})`));
      expect(line, p.name).toBeDefined();
      expect(line!.split('  ')[1].split(', '), p.name).toContain(k);
    }
    const lines = text.split('\n');
    expect(lines.findIndex((l: string) => l.startsWith('flow/'))).toBeLessThan(lines.findIndex((l: string) => l.startsWith('arch/')));
    expect(text).toMatch(/Illustration: Freepik/);
  });

  it('its Pieces examples draw clean', () => {
    const md = readFileSync(join(KIT, 'references', 'whiteboard-kit.md'), 'utf8');
    const at = md.indexOf('## Pieces');
    const section = md.slice(at, md.indexOf('\n## ', at + 3));
    const blocks = [...section.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => m[1]);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const b of blocks) {
      const { res } = build([JSON.parse(b)]);
      expect({ overlaps: res.overlaps, buriedText: res.buriedText, longLines: res.longLines, wallOfText: res.wallOfText })
        .toEqual({ overlaps: 0, buriedText: 0, longLines: 0, wallOfText: 0 });
    }
  });

  it('names only pieces the kit has in its examples', () => {
    const names = new Set(PIECES.pieceNames());
    const md = readFileSync(join(KIT, 'references', 'whiteboard-kit.md'), 'utf8');
    const used = [...md.matchAll(/"(?:name|shape)": "([a-z0-9-]+\/[a-z0-9-]+)"/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(3);
    for (const n of used) expect(names.has(n), n).toBe(true);
  });
});
