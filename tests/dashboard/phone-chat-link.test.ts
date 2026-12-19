/**
 * threads-sohbet-listesi C5 (AC5): `#chat/<vault>/super` and `#chat/<vault>/member/<slug>` open
 * that chat in the phone app with no interim screen (the row a tap opens); an unknown agent, once
 * the rows are known, leaves him on Chats.
 */
import { describe, it, expect } from 'vitest';
import { chatHash, chatLinkStep, parseDeepLink } from '../../dashboard/src/lib/phoneDeepLink.js';

describe('the chat link (C5)', () => {
  it('parses the Super and a member, the project name decoded', () => {
    expect(parseDeepLink('#chat/Orbit%20Garden/super')).toEqual({ kind: 'chat', vault: 'Orbit Garden', slug: null });
    expect(parseDeepLink('#chat/acme/member/darwin')).toEqual({ kind: 'chat', vault: 'acme', slug: 'darwin' });
    expect(parseDeepLink('#chats')).toEqual({ kind: 'chats' });
  });
  it('refuses any other shape', () => {
    for (const h of ['#chat/acme', '#chat/acme/member/', '#chat/acme/member/Up', '#chat/acme/other/x', '#chat/%E0%A4%A/super', '#chat/%2F/super', '#chat/a%0Ab/super', '#chat//super']) {
      expect(parseDeepLink(h)).toBeNull();
    }
  });
  it('chatHash is its inverse', () => {
    for (const [v, s] of [['Orbit Garden', null], ['acme', 'darwin'], ['Tilki Öğretmen', 'pam']] as const) {
      expect(parseDeepLink(chatHash(v, s))).toEqual({ kind: 'chat', vault: v, slug: s });
    }
  });
  it('opens the matching row; waits for the rows on a cold open; a miss after they came lands on Chats', () => {
    const rows = [{ kind: 'super', vault: 'acme' }, { kind: 'member', vault: 'acme', slug: 'darwin' }, { kind: 'open', vault: 'acme' }];
    expect(chatLinkStep({ kind: 'chat', vault: 'acme', slug: 'darwin' }, rows, true)).toEqual({ open: rows[1], done: true });
    expect(chatLinkStep({ kind: 'chat', vault: 'acme', slug: null }, rows, true)).toEqual({ open: rows[0], done: true });
    expect(chatLinkStep({ kind: 'chat', vault: 'acme', slug: 'gone' }, [], false)).toEqual({ open: null, done: false });
    expect(chatLinkStep({ kind: 'chat', vault: 'acme', slug: 'gone' }, rows, true)).toEqual({ open: null, done: true });
  });
});
