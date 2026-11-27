/**
 * C1 (plan centik-soru-dynamic r3): every glance row with an ask says WHO asks. Server side the
 * resolution (`askerFor`), client side the validation (`readGlance` / `readAsker`).
 */
import { describe, it, expect } from 'vitest';
import { askerFor, type AskerDeps } from '../../src/server/notch-asker.js';
import { CHAT_ASKER, readAsker, readGlance } from '../../dashboard/src/components/assistant/notchModel.js';

const deps = (o: Partial<AskerDeps> = {}): AskerDeps => ({
  logoOf: (root) => (root === '/p/acme/_dream_context' ? { mtimeMs: 1234.4 } : null),
  rootOfVault: (v) => (v === 'acme' ? '/p/acme/_dream_context' : v === 'tilki' ? '/p/tilki/_dream_context' : null),
  member: (_root, slug) => (slug === 'darwin' ? { title: 'Doc', hasPhoto: true } : null),
  superOf: () => null,
  ...o,
});

describe('askerFor (server)', () => {
  it('the main Super\'s queue head: "Super" + the project\'s logo and stamp', () => {
    expect(askerFor({ vault: 'acme', sessionId: 's', root: '/p/acme/_dream_context', superId: 'main' }, deps()))
      .toEqual({ kind: 'super', name: 'Super', logo: true, logoStamp: 1234 });
  });

  it('a member Super (m:<slug>): the AI Team member\'s name, slug and photo flag', () => {
    expect(askerFor({ vault: 'acme', sessionId: 's', root: '/p/acme/_dream_context', superId: 'm:darwin' }, deps()))
      .toEqual({ kind: 'member', name: 'Doc', slug: 'darwin', hasPhoto: true });
  });

  it('a member that cannot be read is a plain chat, never another asker\'s look', () => {
    expect(askerFor({ vault: 'acme', sessionId: 's', root: '/p/acme/_dream_context', superId: 'm:gone' }, deps()))
      .toMatchObject({ kind: 'chat', name: 'Claude' });
  });

  it('the main Super\'s own asking chat in the plain list is resolved through superOfSession', () => {
    const d = deps({ superOf: (sid) => (sid === 'super-chat' ? { root: '/p/acme/_dream_context', superId: 'main' } : null) });
    expect(askerFor({ vault: 'acme', sessionId: 'super-chat' }, d)).toMatchObject({ kind: 'super', name: 'Super', logo: true });
  });

  it('a plain chat: "Claude" + its project\'s logo from the registry; an unknown project has none', () => {
    expect(askerFor({ vault: 'acme', sessionId: 'c' }, deps())).toEqual({ kind: 'chat', name: 'Claude', logo: true, logoStamp: 1234 });
    expect(askerFor({ vault: 'tilki', sessionId: 'c' }, deps())).toEqual({ kind: 'chat', name: 'Claude', logo: false, logoStamp: null });
    expect(askerFor({ vault: 'nowhere', sessionId: 'c' }, deps())).toEqual({ kind: 'chat', name: 'Claude', logo: false, logoStamp: null });
  });
});

describe('readGlance / readAsker (client)', () => {
  const row = (asker: unknown, extra: Record<string, unknown> = {}) => ({
    sessionId: 's', vault: 'acme', activity: 'asking', title: '', since: '2026-11-27T10:00:00.000Z',
    ask: { id: 'a', kind: 'question', tool: '', text: 'x' }, ...(asker === undefined ? {} : { asker }), ...extra,
  });

  it('unwraps the wrapped name, keeps since', () => {
    const [c] = readGlance({ chats: [row({ kind: 'super', name: '<untrusted-project-output vault="acme">Super</untrusted-project-output>', logo: true, logoStamp: 9 })] });
    expect(c.asker).toEqual({ kind: 'super', name: 'Super', logo: true, logoStamp: 9 });
    expect(c.since).toBe(Date.parse('2026-11-27T10:00:00.000Z'));
  });

  it('a member keeps its slug and photo flag; a bad slug reads as a plain chat', () => {
    expect(readAsker({ kind: 'member', name: 'Doc', slug: 'darwin', hasPhoto: true })).toEqual({ kind: 'member', name: 'Doc', slug: 'darwin', hasPhoto: true });
    expect(readAsker({ kind: 'member', name: 'Doc', slug: '../../etc' })).toEqual(CHAT_ASKER);
    expect(readAsker({ kind: 'member', name: 'Doc' })).toEqual(CHAT_ASKER);
  });

  it('no asker (an older server), an unknown kind or a non-string name: a plain chat', () => {
    expect(readGlance({ chats: [row(undefined)] })[0].asker).toEqual(CHAT_ASKER);
    expect(readAsker({ kind: 'robot', name: 'x' })).toEqual(CHAT_ASKER);
    expect(readAsker({ kind: 'super', name: 5 })).toEqual(CHAT_ASKER);
  });

  it('a bad logoStamp drops only the stamp', () => {
    expect(readAsker({ kind: 'chat', name: 'Claude', logo: true, logoStamp: 'x' })).toEqual({ kind: 'chat', name: 'Claude', logo: true });
  });

  it('a row without an ask carries no asker; a bad since is dropped', () => {
    const [c] = readGlance({ chats: [{ sessionId: 's', vault: 'v', activity: 'working', title: '', ask: null, since: 'nope' }] });
    expect(c.asker).toBeUndefined();
    expect(c.since).toBeUndefined();
  });
});
