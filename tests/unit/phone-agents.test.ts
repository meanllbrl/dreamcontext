/**
 * The agents widget's faces (plan threads-sohbet-listesi C1, AC1): every agent the phone's Chats
 * list shows, in its order (waiting on you, then unread, then newest), with the marks the list and
 * the Mac side menu draw (unread replies, asking), each opening its own chat.
 */
import { describe, expect, it } from 'vitest';
import { agentFaces, agentsWidgetModel, chatLink, memberDisplayName, memberShown, MAX_AGENT_FACES, type PhoneAgentRow } from '../../src/lib/super/phone-agents.js';

const row = (o: Partial<PhoneAgentRow> & Pick<PhoneAgentRow, 'name'>): PhoneAgentRow => ({ kind: 'member', vault: 'Orbit Garden', slug: o.name.toLowerCase(), unread: 0, asking: false, at: 0, ...o });

describe('C1: agentFaces', () => {
  it('AC1: the Chats order: asking first, then unread, then newest activity; a tie keeps the name order', () => {
    const faces = agentFaces([
      row({ name: 'Old', at: 100 }),
      row({ name: 'Unread', unread: 2, at: 50 }),
      row({ name: 'New', at: 900 }),
      row({ name: 'Orbit Garden', kind: 'super', slug: 'super', asking: true, at: 10 }),
      row({ name: 'Bravo', at: 0 }),
      row({ name: 'Alpha', at: 0 }),
    ]);
    expect(faces.map((f) => f.name)).toEqual(['Orbit Garden', 'Unread', 'New', 'Old', 'Alpha', 'Bravo']);
  });

  it('AC1: the marks are the row\'s own (unread count, asking) and each face opens its chat', () => {
    const [s, m] = agentFaces([
      row({ name: 'Orbit Garden', kind: 'super', slug: 'super', unread: 3, asking: true, at: 5, logo: 7 }),
      row({ name: 'Darwin', slug: 'darwin', unread: -2, at: 1, photo: 9 }),
    ]);
    expect(s).toMatchObject({ id: 'super:Orbit Garden', unread: 3, asking: true, open: '#chat/Orbit%20Garden/super', logo: 7 });
    expect(m).toMatchObject({ id: 'member:Orbit Garden:darwin', unread: 0, asking: false, open: '#chat/Orbit%20Garden/member/darwin', photo: 9 });
    expect(chatLink('member', 'a/b', 'x')).toBe('#chat/a%2Fb/member/x');
  });

  it('the phone list\'s member rule: a disabled member, or one with only the Super\'s work and nothing else, is not a chat', () => {
    expect(memberShown({ enabled: false })).toBe(false);
    expect(memberShown({ superOnly: true, lastAt: 0 })).toBe(false);
    expect(memberShown({ superOnly: true, lastAt: 0, asking: true })).toBe(true);
    expect(memberShown({ superOnly: true, lastAt: 5 })).toBe(true);
    expect(memberShown({ enabled: true })).toBe(true);
    expect(memberDisplayName('ua-manager', '')).toBe('Ua manager');
    expect(memberDisplayName('pr-mesaj', 'Conor')).toBe('Conor');
  });
});

describe('C1: agentsWidgetModel', () => {
  it('a photo, a figure, a project logo, else initials; at most 16 faces, the rest counted', () => {
    const fig = { shape: 2, color: 3 } as const;
    const m = agentsWidgetModel(agentFaces([
      row({ name: 'Darwin', photo: 4, face: fig, at: 9 }),
      row({ name: 'Atlas', face: fig, at: 8 }),
      row({ name: 'Orbit Garden', kind: 'super', slug: 'super', logo: 3, at: 7 }),
      row({ name: 'Plain Agent', at: 6 }),
    ]));
    expect(m.faces.map((f) => f.look)).toEqual([
      { photo: { slug: 'darwin', stamp: 4 }, figure: fig },
      { figure: fig },
      { logo: { project: 'Orbit Garden', stamp: 3 } },
      { initials: 'PA', tone: expect.any(Number) },
    ]);
    const many = agentsWidgetModel(agentFaces(Array.from({ length: 20 }, (_, i) => row({ name: `A${i}` }))));
    expect(many.faces).toHaveLength(MAX_AGENT_FACES);
    expect(many.more).toBe(4);
  });
});
