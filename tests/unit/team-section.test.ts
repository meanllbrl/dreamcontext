/**
 * The Team row (plan ai-team-alt-ekranlar, Decision 1, C2; owner 2026-11-26: "team'e basıyım
 * double column gibi üyeleri bir pencerede seçeyim, drop down gibi açılmasın"): a press opens the
 * Team window on that project; no member row ever appears under it, no "⋯" on it. It keeps its ONE
 * end mark (option A, owner 2026-11-09): the members' summed mark, said in words to a reader.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { TeamSection, filterMembers, ekipMark } from '../../dashboard/src/components/layout/newshell/TeamSection.js';
import type { EkipMember } from '../../dashboard/src/components/aiteam/teamModel.js';
import { I18nProvider } from '../../dashboard/src/context/I18nContext.js';

const member = (slug: string, o: Partial<EkipMember> = {}): EkipMember => ({
  slug, title: slug.toUpperCase(), hasPhoto: false, global: false, enabled: true, ownerWorking: 0, asking: false, approval: false,
  unread: 0, superOnly: false, lastAt: 0, question: null, ...o,
});
const many = (n: number) => Array.from({ length: n }, (_, i) => member(`m${i}`));

const render = (members: EkipMember[], o: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(I18nProvider, null, createElement(TeamSection, { members, vault: 'acme', label: 'Team', testid: 'drawer-team-row', onOpenTeam: () => undefined, ...o })));
const src = readFileSync(fileURLToPath(new URL('../../dashboard/src/components/layout/newshell/TeamSection.tsx', import.meta.url)), 'utf-8');

describe('the Team row opens the Team window (C2)', () => {
  it('a press opens the window; it is a dialog opener, never an expanding list', () => {
    const html = render(many(13));
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('aria-expanded');
    expect(html).not.toContain('data-testid="team-list"');
    expect(html).not.toContain('data-testid="team-search"');
    expect(html).not.toContain('ns-team-mrow');
    expect(html).not.toContain('data-slug=');
    expect(src).toContain('onClick={() => p.onOpenTeam()}');
  });

  it('no "⋯" menu and no Manage link on the row', () => {
    const html = render(many(2));
    expect(html).not.toContain('data-testid="team-more"');
    expect(html).not.toContain('aria-haspopup="menu"');
    expect(html).not.toContain('data-testid="team-manage"');
  });

  it('one summed end mark: what waits on the owner wins, red, said in words', () => {
    const news = [member('a', { unread: 1 }), member('b', { asking: true }), member('c', { approval: true }), member('w', { ownerWorking: 1 })];
    const html = render(news);
    expect(html).toMatch(/data-testid="mark-asking" aria-hidden="true">2</);
    expect(html).toMatch(/data-testid="drawer-team-row"[^>]*data-asking="true"[^>]*data-ask-row="true"/);
    expect(html).toContain('title="Team (questions for you: 1, approvals waiting: 1, working, 1 unread)"');
    // Only an approval waits: the row names an approval, never a question.
    const card = render([member('c', { approval: true })]);
    expect(card).toContain('title="Team (approvals waiting: 1)"');
    expect(card).not.toContain('question');
  });

  it('no wait: the spinner when a member works, else the grey unread count', () => {
    const ring = render([member('w', { ownerWorking: 1 }), member('r', { unread: 2 })]);
    expect(ring).toContain('data-testid="mark-working"');
    expect(ring).not.toContain('data-ask-row');
    expect(render([member('r', { unread: 2 })])).toMatch(/data-testid="mark-unread" aria-hidden="true">2</);
    expect(render([member('idle')])).not.toContain('title=');
  });

  it('ekipMark splits the wait into approvals and questions', () => {
    const m = ekipMark([member('c', { approval: true }), member('q', { asking: true }), member('u', { unread: 3 })]);
    expect(m).toMatchObject({ asking: 2, approvals: 1, questions: 1, working: false, unread: 3 });
  });

  it('the row is selected while one of ITS members is on screen, never for another project\'s', () => {
    const html = render([member('a'), member('b')], { openSlug: 'a', className: 'ns-dr-child' });
    expect(html).toMatch(/class="ns-team-row ns-team-sec-row ns-dr-child is-sel"[^>]*aria-current="page"/);
    expect(render([member('a')], { openSlug: 'zz' })).not.toContain('is-sel');
    expect(render([member('a')])).not.toContain('is-sel');
  });
});

describe('a project with no member yet (owner 2026-11-03)', () => {
  it('draws the row with the "Set up team" slot, which opens the window too', () => {
    const html = render([]);
    expect(html).toMatch(/data-testid="drawer-team-row"[^>]*data-empty="true"/);
    expect(html).toMatch(/data-testid="team-empty-slot" aria-hidden="true">Set up team</);
    expect(html).toContain('aria-label="Team (add the first member)"');
    expect(html).not.toContain('data-testid="team-row-mark"');
  });
});

describe('search in the window filters by name in Turkish case', () => {
  it('İ/ı fold, blank shows all', () => {
    const list = [member('icerik', { title: 'İçerik Yazarı' }), member('ua', { title: 'UA Manager' })];
    expect(filterMembers(list, 'içerik').map((m) => m.slug)).toEqual(['icerik']);
    expect(filterMembers(list, 'manager').map((m) => m.slug)).toEqual(['ua']);
    expect(filterMembers(list, '  ')).toHaveLength(2);
  });
});

describe('a member\'s notification opens its stage (plan r4 D6b)', () => {
  it('a session link matches every super of the vault, not only the active one', async () => {
    const { superStageOfLink } = await import('../../dashboard/src/components/sleepy/super/superHandover.js');
    const records = [
      { superId: 'main', record: { enabled: true, session: 'sess-main' } },
      { superId: 'm:rota', record: { enabled: true, session: 'sess-rota' } },
      { superId: 'm:off', record: { enabled: false, session: 'sess-off' } },
    ];
    expect(superStageOfLink('sess-rota', records)).toBe('m:rota');
    expect(superStageOfLink('sess-main', records)).toBe('main');
    expect(superStageOfLink('sess-off', records)).toBeNull();
    expect(superStageOfLink('ordinary', records)).toBeNull();
  });
});

describe('the phone keeps its bottom sheet (owner 2026-11-17)', () => {
  it('the sheet wears the globe, and offers no switch it would be refused', async () => {
    const { TeamList } = await import('../../dashboard/src/components/layout/newshell/TeamList.js');
    const ada = member('ada', { global: true, unread: 1 });
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(TeamList, {
      title: 'acme · Ekip', members: [member('rota'), ada], sheet: true, testid: 'team-list', vault: 'acme', anchor: null,
      onOpen: () => undefined, onSwitch: async () => undefined, onClose: () => undefined,
    })));
    expect(html.split('data-testid="team-member-global"').length - 1).toBe(1);
    expect(html).toContain('data-testid="team-member-switch" data-slug="rota"');
    expect(html).not.toContain('data-testid="team-member-switch" data-slug="ada"');
  });
});
