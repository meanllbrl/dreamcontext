import { describe, expect, it } from 'vitest';
import { cutWidgetDoc } from '../../src/lib/apps/widget/doc.js';
import { parseManifest } from '../../src/lib/apps/manifest.js';

describe('cutWidgetDoc (WidgetDoc v1)', () => {
  it('keeps the known fields, drops the rest, numbers become text', () => {
    const r = cutWidgetDoc({ title: 'Cüzdan', big: { value: 1234, label: 'USD', tone: 'ok', extra: 1 }, status: { text: 'Bugün +2%', tone: 'nope' }, rows: [{ label: 'Kripto', value: '₺10', tone: 'warn' }], secret: 'x' });
    expect(r).toEqual({ ok: true, doc: { v: 1, title: 'Cüzdan', big: { value: '1234', label: 'USD', tone: 'ok' }, status: { text: 'Bugün +2%' }, rows: [{ label: 'Kripto', value: '₺10', tone: 'warn' }] } });
  });

  it('flattens control and bidi characters to one line', () => {
    const r = cutWidgetDoc({ status: { text: 'a\n\u202eb\tc' } });
    expect(r.ok && r.doc.status?.text).toBe('a b c');
  });

  it('names the field that is too long or of the wrong kind', () => {
    expect(cutWidgetDoc({ big: { value: '123456789012345' } })).toEqual({ ok: false, code: 'widget_bad_shape:big.value' });
    expect(cutWidgetDoc({ rows: [{ label: 'x'.repeat(23), value: '1' }] })).toEqual({ ok: false, code: 'widget_bad_shape:rows[0].label' });
    expect(cutWidgetDoc({ rows: Array.from({ length: 7 }, () => ({ label: 'a', value: 'b' })) })).toEqual({ ok: false, code: 'widget_bad_shape:rows' });
    expect(cutWidgetDoc({ status: { text: { evil: 1 } } })).toEqual({ ok: false, code: 'widget_bad_shape:status.text' });
    expect(cutWidgetDoc([])).toEqual({ ok: false, code: 'widget_bad_shape:doc' });
  });

  it('an answer with nothing to show is an error', () => {
    expect(cutWidgetDoc({ title: 'x' })).toEqual({ ok: false, code: 'widget_bad_shape:empty' });
  });
});

describe('manifest widget field', () => {
  const base = (widget: unknown, actions: unknown[] = [{ id: 'widget', title: 'Widget', method: 'GET', path: '/api/widget', does: 'The widget doc.' }, { id: 'go', title: 'Go', method: 'POST', path: '/api/go', does: 'Changes.' }]) =>
    parseManifest(JSON.stringify({ slug: 'demo', name: 'Demo', backend: { command: 'node s.mjs', health: '/health' }, actions, widget }), null);

  it('takes a read tool and a refresh time', () => {
    const r = base({ tool: 'widget', every: 30 });
    expect(r.ok && r.manifest.widget).toEqual({ tool: 'widget', every: 30 });
  });

  it('defaults every to 15 and warns on buttons', () => {
    const r = base({ tool: 'widget', buttons: [{ tool: 'go' }] });
    expect(r.ok && r.manifest.widget).toEqual({ tool: 'widget', every: 15 });
    expect(r.warnings.some((w) => w.field === 'widget.buttons')).toBe(true);
  });

  it('refuses a change tool, an unknown tool and a bad every', () => {
    for (const [w, field] of [[{ tool: 'go' }, 'widget.tool'], [{ tool: 'nope' }, 'widget.tool'], [{ tool: 'widget', every: 2 }, 'widget.every'], ['x', 'widget']] as const) {
      const r = base(w);
      expect(r.ok, JSON.stringify(w)).toBe(false);
      if (!r.ok) expect(r.errors.map((e) => e.field)).toContain(field);
    }
  });

  it('no widget field = no widget', () => {
    const r = base(undefined);
    expect(r.ok && r.manifest.widget).toBeUndefined();
  });
});
