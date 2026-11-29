import { useEffect, useRef } from 'react';
import type { DrawerIntent } from '../../../lib/drawerIntents';
import { PHONE_PENDING_ARM_MS } from '../macContract';
import { readPhoneRecord } from './phoneRecord';
import { usePhoneLink } from './phoneState';
import { ensureWakeKey } from './wakeKey';

/** Each pending text is queued at most once per page load. */
const queued = new Set<string>();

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
  useEffect(() => { if (fixedHost) void ensureWakeKey(); }, [fixedHost]);

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const ready = exposed !== null;
  const exposedKey = (exposed ?? []).join('\n');
  useEffect(() => {
    if (!ready) return undefined;
    let gone = false;
    void readPhoneRecord().then((rec) => {
      const p = rec.pending;
      if (gone || !p || queued.has(p.id)) return;
      if (typeof p.armedAt !== 'number' || Date.now() - p.armedAt > PHONE_PENDING_ARM_MS || !p.text.trim()) return;
      const names = exposedKey ? exposedKey.split('\n') : [];
      const chat = rec.lastChat;
      const target = chat && names.includes(chat.vault) ? chat.vault : onScreen ?? names[0];
      if (!target) return;
      queued.add(p.id);
      queueRef.current(target, {
        kind: 'deliver',
        pendingId: p.id,
        conversationId: chat && chat.vault === target ? chat.conversationId : '',
        chatKind: chat?.kind ?? 'chat',
        text: p.text,
      });
    });
    return () => { gone = true; };
  }, [ready, exposedKey, onScreen]);

  return null;
}
