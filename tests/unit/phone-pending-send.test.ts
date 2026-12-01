/**
 * The phone's pinned record and the off page's text (C5, AC9, AC28): every read is shape-checked,
 * only a text armed by a send is delivered, into its conversation's own project when that
 * project is on this phone, else into a new chat's composer. The install offer shows only on an
 * address that never changes, and the composer remembers the chat the phone last wrote in.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.js';

let phone: { state: { fixedHost?: boolean } | null; reachable: boolean } = { state: null, reachable: false };
vi.mock('../../dashboard/src/context/I18nContext.js', () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock('../../dashboard/src/components/handsfree/phone/phoneState.js', () => ({ usePhoneLink: () => phone }));

const { shapeOf } = await import('../../dashboard/src/components/handsfree/phone/phoneRecord.js');
const { pendingDelivery } = await import('../../dashboard/src/components/handsfree/phone/PendingSend.js');
const { InstallApp } = await import('../../dashboard/src/components/handsfree/phone/InstallApp.js');
const { PHONE_PENDING_ARM_MS, PHONE_PENDING_MAX } = await import('../../dashboard/src/components/handsfree/macContract.js');

const ID = '0b6f5a3e-2c1d-4e8f-9a7b-1234567890ab';
const NOW = 1_800_000_000_000;
const chat = { vault: 'other', conversationId: ID, kind: 'super' as const, title: 'Fiyat sayfası' };
const pending = (over: Record<string, unknown> = {}) => ({ id: 'p1', text: 'devam et', savedAt: NOW - 5_000, armedAt: NOW - 4_000, ...over });

describe('shapeOf: a malformed field is dropped, never used', () => {
  it('keeps a well formed record', () => {
    const rec = shapeOf({ v: 1, lastChat: chat, pending: pending(), wakeKey: { kid: 'k1', key: { privateKey: {} } } });
    expect(rec.lastChat).toEqual(chat);
    expect(rec.pending).toEqual(pending());
    expect(rec.wakeKey?.kid).toBe('k1');
  });

  it('drops a wrong version, a non-UUID conversation, an unknown kind, an over-long text', () => {
    expect(shapeOf({ v: 2, lastChat: chat })).toEqual({ v: 1 });
    expect(shapeOf(null)).toEqual({ v: 1 });
    expect(shapeOf({ v: 1, lastChat: { ...chat, conversationId: '../x' } }).lastChat).toBeUndefined();
    expect(shapeOf({ v: 1, lastChat: { ...chat, kind: 'agent' } }).lastChat).toBeUndefined();
    expect(shapeOf({ v: 1, lastChat: { ...chat, title: 'x'.repeat(301) } }).lastChat).toBeUndefined();
    expect(shapeOf({ v: 1, pending: pending({ text: 'x'.repeat(PHONE_PENDING_MAX + 1) }) }).pending).toBeUndefined();
    expect(shapeOf({ v: 1, wakeKey: { kid: 'k1', key: {} } }).wakeKey).toBeUndefined();
  });
});

describe('pendingDelivery', () => {
  it('goes to the conversation in its OWN project, even when another project is on screen', () => {
    const out = pendingDelivery({ v: 1, lastChat: chat, pending: pending() }, ['proj', 'other'], 'proj', NOW);
    expect(out).toEqual({ vault: 'other', intent: { kind: 'deliver', pendingId: 'p1', conversationId: ID, chatKind: 'super', text: 'devam et' } });
  });

  it('a project not on this phone: the project on screen, no conversation (a new chat composer)', () => {
    const out = pendingDelivery({ v: 1, lastChat: chat, pending: pending() }, ['proj'], 'proj', NOW);
    expect(out?.vault).toBe('proj');
    expect(out?.intent).toMatchObject({ conversationId: '', chatKind: 'chat' });
  });

  it('never delivers a text that was not armed by a send, is too old, or is empty', () => {
    const base = { v: 1 as const, lastChat: chat };
    expect(pendingDelivery({ ...base, pending: pending({ armedAt: undefined }) }, ['other'], null, NOW)).toBeNull();
    expect(pendingDelivery({ ...base, pending: pending({ armedAt: NOW - PHONE_PENDING_ARM_MS - 1 }) }, ['other'], null, NOW)).toBeNull();
    expect(pendingDelivery({ ...base, pending: pending({ text: '   ' }) }, ['other'], null, NOW)).toBeNull();
    expect(pendingDelivery(base, ['other'], null, NOW)).toBeNull();
  });

  it('no project at all: nothing', () => {
    expect(pendingDelivery({ v: 1, pending: pending() }, [], null, NOW)).toBeNull();
  });
});

describe('the install offer', () => {
  const html = () => renderToStaticMarkup(createElement(InstallApp));

  it('is absent on a changing address or before the phone link loaded', () => {
    phone = { state: null, reachable: false };
    expect(html()).toBe('');
    phone = { state: { fixedHost: false }, reachable: true };
    expect(html()).toBe('');
  });

  it('on a fixed address in a browser without an install prompt (Node has no iPhone UA): nothing to tap', () => {
    phone = { state: { fixedHost: true }, reachable: true };
    expect(html()).not.toContain('install-app-btn');
  });

  it('its words exist in English and Turkish', () => {
    const i18n = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'context', 'I18nContext.tsx'), 'utf-8');
    for (const key of ['handsfree.install.button', 'handsfree.install.ios']) {
      expect(i18n.match(new RegExp(`'${key.replace(/\./g, '\\.')}':`, 'g'))?.length, key).toBe(2);
    }
  });
});

describe('mounting', () => {
  const ROOT = join(__dirname, '..', '..', 'dashboard', 'src');
  it('PendingSend sits outside the drawer (which unmounts while closed)', () => {
    const chrome = readFileSync(join(ROOT, 'components', 'layout', 'WindowChrome.tsx'), 'utf-8');
    expect(chrome).toMatch(/\{tunnel && <PendingSend /);
    expect(chrome).not.toMatch(/foot: <>[^\n]*PendingSend/);
  });

  it('the composer remembers the phone chat after a send, never for a slash command', () => {
    const composer = readFileSync(join(ROOT, 'components', 'sleepy', 'chat', 'Composer.tsx'), 'utf-8');
    expect(composer).toContain('if (phonePhotos && !slash) rememberPhoneChat(vault, session.claudeId, superView, session.getModel(), message);');
  });
});
