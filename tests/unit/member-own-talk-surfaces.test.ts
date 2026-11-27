/**
 * A member's question from the owner's OWN talk with it stays out of the Super Agent's surfaces
 * (owner 2026-11-27, Dwight: "bana sorusunu saçma sapan bir super üzerinden soruyor ... ben dwighta
 * solo mesaj atamıyor muyum"). The server already marks such a mirror `ownerTalk` and keeps it off
 * the Super's events (member-owner-talk.test.ts); the Mac still drew it as a card in the Super's
 * chat, in its top band, on its row and its tab. These fail on the code before `memberOwnTalk`.
 * Work the Super Agent gave the member (no `ownerTalk`) keeps every one of those surfaces.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  bandCount, bandHead, memberOwnTalk, needsOwner, ownerQueueCount, queueHead, superCarries, superQueueHead,
} from '../../dashboard/src/components/sleepy/super/superHandover';
import { superRowMarks } from '../../dashboard/src/components/sleepy/super/sessionHome';
import { openMemberMirrors } from '../../dashboard/src/components/sleepy/super/superQuestions';
import type { SuperQueueItem } from '../../dashboard/src/lib/superTypes';

const mirror = (over: Partial<SuperQueueItem> = {}): SuperQueueItem => ({
  id: 'q-m1', sessionId: 'dwight-sid', kind: 'member', state: 'escalated', createdAt: 10,
  member: 'dwight', answers: 'mq-1', of: 'ask', ownerText: '47 talebi hub\'a göndereyim mi?',
  ...over,
} as SuperQueueItem);

const own = mirror({ id: 'own', ownerTalk: true });
const given = mirror({ id: 'given', createdAt: 20 });
const ownPerm = mirror({ id: 'own-perm', of: 'permission', ownerTalk: true, ownerText: undefined });

describe('a member question from his own talk with it', () => {
  it('is told apart by its ownerTalk mark only', () => {
    expect(memberOwnTalk(own)).toBe(true);
    expect(memberOwnTalk(given)).toBe(false);
    // Only a mirror carries it: an ask of the Super's own is never the member's.
    expect(memberOwnTalk({ kind: 'ask', ownerTalk: true })).toBe(false);
  });

  it('still waits on him (notch, agenda), but not through the Super', () => {
    expect(needsOwner(own)).toBe(true);
    expect(superCarries(own)).toBe(false);
    expect(superCarries(given)).toBe(true);
    expect(queueHead({ queue: [own] })?.id).toBe('own');
  });

  it('is no card in the Super chat; work the Super gave the member still is', () => {
    expect(openMemberMirrors([own, given, ownPerm]).map((q) => q.id)).toEqual(['given']);
  });

  it("neither heads nor counts in the Super's top band", () => {
    expect(bandHead({ queue: [own] })).toBeNull();
    expect(bandCount({ queue: [own] })).toBe(0);
    expect(bandHead({ queue: [own, given] })?.id).toBe('given');
    expect(bandCount({ queue: [own, ownPerm, given] })).toBe(1);
  });

  it("lights neither the Super row nor its header dot", () => {
    expect(ownerQueueCount({ queue: [own, ownPerm] })).toBe(0);
    expect(superRowMarks({ children: {}, queue: [own] } as never).asking).toBe(false);
    expect(superRowMarks({ children: {}, queue: [own, given] } as never).asking).toBe(true);
  });

  it("never heads the folded dock's Super chip, whose press opens the Super stage", () => {
    expect(superQueueHead({ queue: [own] })).toBeNull();
    expect(superQueueHead({ queue: [own, given] })?.id).toBe('given');
    // The notch keeps the whole line: the project does wait on him.
    expect(queueHead({ queue: [own, given] })?.id).toBe('own');
  });
});

describe('the wiring', () => {
  const src = readFileSync(new URL('../../dashboard/src/components/sleepy/AgentSurface.tsx', import.meta.url), 'utf-8');
  it('the dock chip reads superQueueHead, and an own-talk question never marks the Super tab', () => {
    expect(src).toMatch(/const superChipHead = superState\?\.enabled \? superQueueHead\(superState\) : null;/);
    expect(src).toMatch(/const superAskRow: SessionRow \| null = superChipHead &&/);
    expect(src).toMatch(/fresh\.some\(\(q\) => q\.kind !== 'permission' && !memberOwnTalk\(q\)\)/);
  });
});
