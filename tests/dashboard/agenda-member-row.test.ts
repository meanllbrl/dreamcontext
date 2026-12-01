/**
 * An AI Team member asking the owner, on main's Today (approved frame c1, end review r1
 * approved-frame-part-unbuilt): the Waiting on you row draws the member's photo with the asking
 * dot, the question as its title and "<Member> · asks you" under it, and offers no Later (D3).
 * The Later menu and its Undo line are drawn by every size that offers Later (end review r1,
 * control-drawn-without-its-surface): one definition, placed by each size.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({}),
  useVault: () => ({ vault: 'acme' }),
  useVaultId: () => ({ vault: 'acme', bus: new EventTarget() }),
  emitInstance: (bus: EventTarget, type: string, detail?: unknown) => { bus.dispatchEvent(new CustomEvent(type, { detail })); },
}));

const { SuperAgenda } = await import('../../dashboard/src/components/sleepy/super/SuperAgenda.js');

const look = { live: () => null, titleFor: (s: string) => s, superTitle: 'Super', memberTitleFor: (s: string) => (s === 'conor' ? 'Conor' : '') };
const state = {
  queue: [{ id: 'q-m1', sessionId: 'member-sid', kind: 'member', state: 'escalated', createdAt: Date.now() - 60_000, member: 'conor', answers: 'x', of: 'ask', ownerText: 'Post the launch thread today?' }],
  pad: [], owed: [], containers: [], team: [],
};
const draw = (size: string, extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(SuperAgenda as never, {
  state, look, size, canShowChild: () => false, onShowChild: () => {}, onShowQuestion: () => {}, onWriteAbout: () => {},
  onLater: async () => {}, teamMember: (slug: string) => ({ slug, name: slug === 'conor' ? 'Conor' : slug, hasPhoto: false }), ...extra,
} as never));

describe('a member asking him: photo, question, "<Member> · asks you"', () => {
  it('the Today column draws the asking mark, the question as title and the member under it', () => {
    const html = draw('column');
    const row = html.slice(html.indexOf('data-row="q:q-m1"'));
    expect(row).toContain('data-testid="today-member-mark"');
    expect(row).toContain('data-state="asking"');
    expect(row).toContain('Post the launch thread today?');
    expect(row).toMatch(/data-testid="today-member-asks"[^>]*>Conor · asks you</);
  });
  it('it offers Answer, never Later (D3)', () => {
    const html = draw('column');
    const open = html.indexOf('data-row="q:q-m1"');
    const tag = html.slice(html.lastIndexOf('<div', open), html.indexOf('>', open));
    expect(tag).not.toMatch(/data-hover="[^"]*later/);
    expect(html).not.toContain('data-testid="today-later"');
  });
  it.each(['large', 'wide', 'full'])('%s: the same member row', (size) => {
    expect(draw(size)).toContain('data-testid="today-member-asks"');
  });
});

describe('the Later menu belongs to every size that offers Later', () => {
  const src = readFileSync(new URL('../../dashboard/src/components/sleepy/super/SuperAgenda.tsx', import.meta.url), 'utf-8');
  it('is defined once, outside the column branch, and every size mounts it', () => {
    expect(src.match(/const laterMenuEl = /g)).toHaveLength(1);
    expect(src.indexOf('const laterMenuEl = ')).toBeLessThan(src.indexOf("if (size === 'column') {"));
    expect(src.match(/\{overlays\}/g)!.length).toBeGreaterThanOrEqual(6);
  });
});
