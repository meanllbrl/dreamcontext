// Owner 2026-12-23: every phone notification carried the dreamcontext icon. It carries who it is
// from: the AI Team member's photo, else the project's logo, else the app's icon.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgent, updateAgent } from '../../src/lib/agents/store.js';
import { storeAgentPhoto } from '../../src/lib/agents/photo.js';
import { noticeFace } from '../../src/lib/super/notice-face.js';
import { memberPhotoStamp, projectLogoStamp } from '../../src/lib/super/phone-pictures.js';
import { swNoticeIcon } from '../../src/server/handsfree-sw.js';
import { PushNotifier, type PushPayload } from '../../src/lib/handsfree/mac/push-notifier.js';
import { PushStore } from '../../src/lib/handsfree/mac/push-store.js';
import { parseInApp } from '../../dashboard/src/components/handsfree/phone/inAppNotices.js';
import { memberPictureUrl, superPictureUrl } from '../../dashboard/src/components/phone/phonePictures.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };

let dir: string;
let ctx: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-notice-face-'));
  ctx = join(dir, '_dream_context');
  mkdirSync(ctx, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the picture a notice carries', () => {
  it('no picture at all: the app icon', () => {
    expect(noticeFace(ctx, 'proj', null)).toEqual({});
    expect(swNoticeIcon(undefined)).toBe('/icons/icon-192.png');
  });

  it('the service worker takes only the two picture routes of the Mac', () => {
    for (const ok of ['/api/project-logo?vault=a%20b&ts=1', '/api/agents/rota/photo?vault=proj&v=2&thumb=256']) expect(swNoticeIcon(ok)).toBe(ok);
    for (const bad of ['https://evil.example/x.png', '//evil.example/api/project-logo?x', '/api/agents/../secret/photo?x', '/api/agent/drop?x', 7]) expect(swNoticeIcon(bad)).toBe('/icons/icon-192.png');
  });
});

describe('the notice carries it to the phone', () => {
  const face = { icon: '/api/agents/rota/photo?vault=proj&v=2&thumb=256', member: { slug: 'rota', photo: 2 } };
  const logo = { icon: '/api/project-logo?vault=proj&ts=1' };
  const make = (atMac: () => boolean) => {
    const sent: PushPayload[] = [];
    const store = new PushStore({ dir });
    store.put('a'.repeat(64), { endpoint: 'https://web.push.apple.com/phone', keys: KEYS });
    const n = new PushNotifier({
      exposed: () => ['proj'], store: () => store, deviceValid: () => true, showingDevice: () => null,
      faceOf: ({ chat, member }) => (member === 'rota' || chat === 'rota-super' ? face : logo),
      macActivity: () => ({ atMac: atMac(), lastInputAt: Date.now() }) as never,
      setTimer: (() => ({})) as never,
      send: async (_s, p) => { sent.push(p); return { ok: true, status: 201, gone: false }; },
    });
    return { n, sent };
  };

  it('a member\'s by its chat or by its name, the project\'s otherwise', async () => {
    const { n, sent } = make(() => false);
    await n.pushOwnerQuestion({ vault: 'proj', sessionId: 'rota-super', key: 'k1', title: 'Rota', body: 'x', who: 'member' }).done;
    await n.pushOwnerNotice({ vault: 'proj', conversationId: null, title: 'Rota', body: 'x', who: 'member', member: 'rota' }).done;
    await n.pushOwnerQuestion({ vault: 'proj', sessionId: 'main-super', key: 'k2', title: 'proj', body: 'x', who: 'super' }).done;
    expect(sent.map((p) => p.icon)).toEqual([face.icon, face.icon, logo.icon]);
    expect(sent[2]).not.toHaveProperty('member');
  });

  it('a priority post in Threads: its author\'s face', async () => {
    const { n, sent } = make(() => false);
    await n.pushThreadPriority({ vault: 'proj', author: 'Rota', who: 'member', member: 'rota', key: 'r1' }).done;
    await n.pushThreadPriority({ vault: 'proj', author: 'proj', who: 'super', key: 'r2' }).done;
    expect(sent[0]).toMatchObject({ who: 'member', ...face });
    expect(sent[1]).toMatchObject({ who: 'super', ...logo });
  });

  it('several held notices in one carry the project\'s face, never one member\'s', async () => {
    let here = true;
    const { n, sent } = make(() => here);
    n.pushOwnerQuestion({ vault: 'proj', sessionId: 'main-super', key: 'k1', title: 'proj', body: 'x', who: 'super' });
    n.pushOwnerQuestion({ vault: 'proj', sessionId: 'rota-super', key: 'k2', title: 'Rota', body: 'y', who: 'member' });
    here = false;
    await n.checkHeld();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ icon: logo.icon, who: 'super' });
    expect(sent[0]).not.toHaveProperty('member');
  });

  it('the in-app notice keeps the member, so it draws the photo the chat list draws', () => {
    const [e] = parseInApp([{ kind: 'turn', vault: 'proj', conversationId: null, title: 'Rota', body: 'x', url: '/', id: 1, at: 1, who: 'member', member: face.member }]);
    expect(e!.member).toEqual(face.member);
    expect(memberPictureUrl('proj', e!.member!.slug, e!.member!.photo)).toBe(face.icon);
    expect(parseInApp([{ kind: 'turn', vault: 'proj', title: 'R', body: '', url: '/', id: 1, member: { slug: 3 } }])[0]).not.toHaveProperty('member');
  });
});

describe('from the files of the project', () => {
  it('a member\'s photo, else the logo; the same addresses the chat list asks', () => {
    const real = process.env.HOME;
    process.env.HOME = join(dir, 'home');
    try {
      mkdirSync(join(ctx, 'state'), { recursive: true });
      mkdirSync(join(ctx, 'assets'), { recursive: true });
      writeFileSync(join(ctx, 'assets', 'logo.png'), PNG);
      const logo = superPictureUrl({ logos: { 'my proj': projectLogoStamp(ctx)! } }, 'my proj');
      expect(logo).toBeTruthy();
      expect(noticeFace(ctx, 'my proj', null)).toEqual({ icon: logo });
      createAgent(ctx, { slug: 'pam', title: 'Pam', prompt: 'You answer the phone.' }, { approve: { now: new Date('2026-12-24T09:00:00Z') } });
      expect(noticeFace(ctx, 'my proj', 'pam')).toEqual({ icon: logo, member: { slug: 'pam' } });
      updateAgent(ctx, 'pam', { photo: storeAgentPhoto(ctx, 'pam', { buf: PNG, ext: '.png' } as never) });
      const stamp = memberPhotoStamp(ctx, 'pam')!;
      const f = noticeFace(ctx, 'my proj', 'pam');
      expect(f).toEqual({ icon: memberPictureUrl('my proj', 'pam', stamp), member: { slug: 'pam', photo: stamp } });
      expect(swNoticeIcon(f.icon)).toBe(f.icon);
    } finally {
      if (real === undefined) delete process.env.HOME; else process.env.HOME = real;
    }
  });
});
