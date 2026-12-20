import { useEffect, useRef } from 'react';
import type { DrawerIntent } from '../../../lib/drawerIntents';
import { PHONE_PENDING_ARM_MS, type PhoneRecord } from '../macContract';
import { readPhoneRecord } from './phoneRecord';
import { usePhoneLink } from './phoneState';
import { ensureWakeKey } from './wakeKey';

/** Each pending text is queued at most once per page load. */
const queued = new Set<string>();

type DeliverIntent = Extract<DrawerIntent, { kind: 'deliver' }>;

/**
 * Pure (C5): where the off page's text goes, or null. Only a text armed by a send within
 * {@link PHONE_PENDING_ARM_MS}; its conversation's own project when that project is on this
 * phone, else the project on screen (then the first) with no conversation, so it lands in a
 * new chat's composer, unsent.
 */
export function pendingDelivery(rec: PhoneRecord, exposed: readonly string[], onScreen: string | null, now: number): { vault: string; intent: DeliverIntent } | null {
  const p = rec.pending;
  if (!p || typeof p.armedAt !== 'number' || now - p.armedAt > PHONE_PENDING_ARM_MS || now < p.armedAt - 60_000 || !p.text.trim()) return null;
  const chat = rec.lastChat;
  const own = chat && exposed.includes(chat.vault) ? chat.vault : null;
  const vault = own ?? (onScreen && exposed.includes(onScreen) ? onScreen : exposed[0]);
  if (!vault) return null;
  return {
    vault,
    intent: { kind: 'deliver', pendingId: p.id, conversationId: own && chat ? chat.conversationId : '', chatKind: own && chat ? chat.kind : 'chat', text: p.text },
  };
}

/**
 * Mounted ONCE in the window chrome, on the phone surface only (C5). After the off page's wake
 * opened the Mac and the page reloaded into the app, it reads the pinned record and queues the
 * one `deliver` intent for the conversation the phone last sent in, in THAT conversation's own
 * project, only when the text was armed by a send (`armedAt`, within {@link PHONE_PENDING_ARM_MS})
 * and only after the phone's project list loaded. A project not on this phone gets no intent for
 * its conversation: the text goes to a composer in the project on screen.
 *
 * It also makes the device's wake key on an address that never changes (D7), once per load.
 */
export function PendingSend({ queue, exposed, onScreen }: {
  queue: (vault: string, intent: DrawerIntent) => unknown;
  /** The phone's projects; null until the list loaded. */
  exposed: string[] | null;
  onScreen: string | null;
}) {
  const link = usePhoneLink();
  const fixedHost = link.state?.fixedHost === true;
  const serverHas = link.state ? link.state.wake : null;
  useEffect(() => { if (fixedHost) void ensureWakeKey(serverHas); }, [fixedHost, serverHas]);

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const ready = exposed !== null;
  const exposedKey = (exposed ?? []).join('\n');
  useEffect(() => {
    if (!ready) return undefined;
    let gone = false;
    void readPhoneRecord().then((rec) => {
      if (gone || !rec.pending || queued.has(rec.pending.id)) return;
      const out = pendingDelivery(rec, exposedKey ? exposedKey.split('\n') : [], onScreen, Date.now());
      if (!out) return;
      queued.add(out.intent.pendingId);
      queueRef.current(out.vault, out.intent);
    });
    return () => { gone = true; };
  }, [ready, exposedKey, onScreen]);

  return null;
}
