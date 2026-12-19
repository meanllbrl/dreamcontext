/**
 * A `.html` file opened from chat is shown as the page, not as its source (owner, 2026-12-11).
 * The panel hands it to the reader the web card uses; every other file keeps its preview, and
 * an app chat (which draws no supplied HTML) keeps the source.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement as h } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}) }),
  useVaultId: () => ({ vault: 'v' }),
  useVault: () => ({ vault: 'v' }),
}));
// The drill-in modes' transcript pulls in the terminal (xterm needs a browser); not under test.
vi.mock('../../dashboard/src/components/sleepy/chat/TranscriptItem.js', () => ({ ItemView: () => null }));
vi.mock('../../dashboard/src/components/appLink/DocumentReader.js', () => ({
  DocumentReader: (p: { path: string; fill?: boolean; allowAbsolute?: boolean }) =>
    h('div', { 'data-reader': p.path, 'data-fill': String(!!p.fill), 'data-absolute': String(!!p.allowAbsolute) }),
}));

const { SlideOver } = await import('../../dashboard/src/components/sleepy/chat/SlideOver.js');
const { AppChatContext } = await import('../../dashboard/src/components/sleepy/chat/appChatContext.js');
const { classifyReference } = await import('../../dashboard/src/components/sleepy/chat/chatEntities.js');

const panel = (path: string, appChat = false) => renderToStaticMarkup(
  h(AppChatContext.Provider, { value: appChat },
    h(SlideOver, { mode: 'file', path, reference: classifyReference(path), onClose: () => {}, onNavApp: () => {} })),
);

describe('a web page opened from chat', () => {
  it.each(['_dream_context/tmp/reply.html', 'docs/Page.HTM'])('%s renders as a page, with its source one click away', (path) => {
    const html = panel(path);
    expect(html).toContain(`data-reader="${path}"`);
    expect(html).toContain('data-fill="true"');
    expect(html).toContain('data-page="page"');
    expect(html).toContain('View source');
    expect(html).toContain('Open on computer');
    expect(html).toContain('Copy path');
  });

  it('an absolute path is handed over as one (the server still decides if it may be read)', () => {
    expect(panel('/tmp/out/reply.html')).toContain('data-absolute="true"');
  });

  it.each(['docs/notes.md', 'src/index.ts', 'a/../b.html'])('%s keeps the preview it had', (path) => {
    const html = panel(path);
    expect(html).not.toContain('data-reader');
    expect(html).not.toContain('View source');
  });

  it('an app chat draws no supplied HTML: the source, and no way to the page', () => {
    const html = panel('docs/reply.html', true);
    expect(html).not.toContain('data-reader');
    expect(html).not.toContain('View source');
  });
});
