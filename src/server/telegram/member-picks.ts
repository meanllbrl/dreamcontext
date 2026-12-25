/**
 * Telegram's answer to an AI Team member's item mirrored into main's queue (owner 2026-11-10).
 * Shared by the one-tap buttons (asks.ts) and the rich asks (rich-asks.ts).
 *
 * Every answer goes through the ONE answer function (`answerOwnerItem`, uye-bildirim K5): a job's
 * question or permission through the member's window, the member Super's OWN question or
 * permission through its own window (`answer_pending`), a refusal's Allow through the grants
 * store and a server turn. The member's own `super ask` is the one exception kept here: while its
 * Super runs, his answer goes in at once as his Telegram words (`injectText`); when it does not,
 * it waits in its queue as his reply (`answerOwnerItem`).
 */
import { memberMirrorTarget, superAnswerText, superUnclearText, superAlreadyText, unclearMessage, ALREADY_ANSWERED_MESSAGE, answerOwnerItem } from '../../lib/super/answer.js';
import { both } from '../../lib/telegram/both.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import { getChat } from '../../lib/assistant/chat-registry.js';
import type { GrantSize, OwnerAnswer, OwnerAnswerResult } from '../../lib/super/types.js';
import { LINES, type ActiveBinding, type TelegramHub } from './hub.js';
import { langOf } from '../rooms/owner-lang.js';

export const PICK_LINES = both({
  tr: {
    allowedWaiting: '✓ İzin verildi; sohbeti açılınca çalışır',
    rewriteAsked: '✓ Güvenli biçimde yeniden yazması istendi',
    already: 'Zaten cevaplandı',
    notOffered: "Bu seçenek burada yok: Mac'te karar ver",
    changed: "İstek gösterildikten sonra değişti: Mac'te yeniden bak",
    size: { once: '✓ İzin verildi (bir kez)', job: '✓ Bu iş için hep izinli', member: '✓ Bu üye için hep izinli', deny: '✗ Reddedildi', not_needed: '✓ Gerek yok' },
    pickedAlready: '↺ Zaten cevaplandı',
    pickedUnclear: '↺ Tekrar sorulacak',
    onMac: "Bunu Mac'te cevapla",
  },
  en: {
    allowedWaiting: '✓ Allowed; it runs once its chat is open',
    rewriteAsked: '✓ Asked to rewrite it in a safe form',
    already: 'Already answered',
    notOffered: "This choice isn't offered here: decide on the Mac",
    changed: 'The request changed after it was shown: look again on the Mac',
    size: { once: '✓ Allowed (once)', job: '✓ Always allowed for this job', member: '✓ Always allowed for this member', deny: '✗ Denied', not_needed: '✓ Not needed' },
    pickedAlready: '↺ Already answered',
    pickedUnclear: '↺ Will be asked again',
    onMac: 'Answer this on the Mac',
  },
});

/** What a tap on a member's item says back, from the shared answer's result. */
export function pickLine(r: OwnerAnswerResult, ok: string, lang: RoomLang): string {
  const L = PICK_LINES[lang];
  if (r.ok) return r.outcome === 'allowed_waiting' ? L.allowedWaiting : r.outcome === 'rewrite_asked' ? L.rewriteAsked : ok;
  if (r.error === 'already_answered') return L.already;
  if (r.error === 'no_window') return LINES[lang].waitingOnMac;
  if (r.error === 'not_offered') return L.notOffered;
  if (r.error === 'changed') return L.changed;
  return LINES[lang].stale;
}

/** The label a size's answer is told with. */
export function sizeLine(size: GrantSize | 'deny' | 'not_needed', lang: RoomLang): string {
  return PICK_LINES[lang].size[size];
}

/**
 * The owner's pick on a member's item (a `member` mirror): answered on the MEMBER's own item
 * (`memberMirrorTarget` finds it; `answerOwnerItem` answers it the way that item is answered).
 */
export async function answerMemberPick(hub: TelegramHub, ab: ActiveBinding, mirrorId: string, answer:
  | { kind: 'permission'; allow: boolean; size?: GrantSize; shownKey?: string }
  | { kind: 'refusal'; allow: boolean; size?: GrantSize; shownKey?: string; rewrite?: true }
  | { kind: 'question'; questions: readonly { question: string; options?: unknown[] }[]; picked: Record<string, string>; notes?: Record<string, string>; unclear?: string; already?: true }): Promise<string | null> {
  const lang = langOf(ab);
  const root = ab.contextRoot;
  if (!root) return LINES[lang].stale;
  const t = await memberMirrorTarget(root, mirrorId);
  if (!t) return PICK_LINES[lang].already;
  if (answer.kind === 'permission' || answer.kind === 'refusal') {
    const a: OwnerAnswer = answer.kind === 'permission'
      ? { kind: 'permission', behavior: answer.allow ? 'allow' : 'deny', ...(answer.allow && answer.size ? { size: answer.size } : {}) }
      : answer.rewrite ? { kind: 'refusal', action: 'rewrite' }
      : { kind: 'refusal', action: answer.allow ? 'allow' : 'not_needed', ...(answer.allow && answer.size ? { size: answer.size } : {}) };
    const r = await answerOwnerItem(root, { record: 'main', item: mirrorId, answer: a, via: 'telegram', ...(answer.shownKey ? { shownKey: answer.shownKey } : {}) });
    return pickLine(r, sizeLine(answer.allow ? answer.size ?? 'once' : answer.kind === 'permission' ? 'deny' : 'not_needed', lang), lang);
  }
  const picked = answer.already ? PICK_LINES[lang].pickedAlready : answer.unclear !== undefined ? PICK_LINES[lang].pickedUnclear : `✓ ${Object.values(answer.picked).join(' · ')}`;
  if (t.item.kind === 'ask') {
    // Its Super runs: his words go in now, as his Telegram text (a first answer anywhere else
    // closed the mirror, so `memberMirrorTarget` above already said so).
    const live = getChat(t.session);
    if (live && live.status !== 'gone') {
      const text = answer.already ? superAlreadyText(t.item) : answer.unclear !== undefined
        ? superUnclearText(t.item, unclearMessage(answer.unclear ? [answer.unclear] : []))
        : superAnswerText(t.item, answer.questions as { question: string }[], answer.picked, answer.notes);
      const ok = await hub.injectText(ab, hub.syntheticUpdateId(), text, t.session);
      if (ok) return picked;
    }
    // Cold (or the write did not land): his answer waits in its queue as his reply.
    const a: OwnerAnswer = answer.unclear !== undefined
      ? { kind: 'ask', text: answer.already ? ALREADY_ANSWERED_MESSAGE : answer.unclear || 'Anlaşılmadı, tekrar sor.' }
      : { kind: 'question', answers: answer.picked };
    return pickLine(await answerOwnerItem(root, { record: 'main', item: mirrorId, answer: a, via: 'telegram' }), picked, lang);
  }
  if (answer.unclear !== undefined) return PICK_LINES[lang].onMac;
  const r = await answerOwnerItem(root, { record: 'main', item: mirrorId, answer: { kind: 'question', answers: answer.picked }, via: 'telegram' });
  return pickLine(r, picked, lang);
}
