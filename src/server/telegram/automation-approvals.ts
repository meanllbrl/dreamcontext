/**
 * An automation's approval card on Telegram (owner 2026-11-15: "Telegram'da sahibe, otomasyonun
 * adını, koşul betiğinin tam metnini, hangi sıklıkla çalışacağını ve ne yapabileceğini gösteren bir
 * onay kartı (Onayla / Reddet düğmeli) çıkar").
 *
 * Sent where the app draws its chat card: a Super's (or a member Super's) answer that lands on
 * Telegram and carries the `dream-view` `automation` block (blocks.ts). The card is DERIVED, like
 * the app's: every line comes from `approvalCardFacts`, read from the manifest, never from the
 * block the agent wrote, and the same lines the app's card shows (ne yapıyor, kimin adına, ne
 * sıklıkla, ne zamana kadar, erişim, değişiklik), with the condition script WHOLE.
 *
 * The rules, each the app card's own:
 *  - Buttons only where the app card has them: the owner's own routine that runs by itself, not
 *    yet approved (or approved and off), whose script can run. Reddet is not offered on one
 *    that is already off.
 *  - The full text before the buttons: a script too long for one message goes in parts, and the
 *    buttons ride the LAST part, sent only after every part before it went. A card the redactor
 *    would change (a secret in the script or the prompt, judged on the exact escaped HTML that
 *    goes out, `cardToSend`) is not shown whole, so it offers no Onayla, only Reddet; its fields
 *    are redacted before they are escaped, so a secret never leaves in clear.
 *  - The witness (kosullu-otomasyon C2): the buttons carry the `manifestHash` of the facts the
 *    card was built from. A tap on Onayla re-reads the manifest; a hash that moved (the script,
 *    the prompt, any hashed field) approves nothing, says so, and sends the new card. An equal
 *    hash is stamped through THE approve body (`approveAsOwner`, the one the app's routes call)
 *    with that hash as the shown witness, so the registry checks it once more.
 *  - Who: only a tap that reaches the hub's button path, which is past `isAuthorized` (the paired
 *    private chat and user, not a bot) and the button record's own checks (message, text hash,
 *    single use). No route and no CLI verb leads here: an agent cannot press it.
 */
import { both } from '../../lib/telegram/both.js';
import { dirname } from 'node:path';
import { escapeHtml, redactSecrets, showsAsWritten, wouldRedact } from '../../lib/telegram/format.js';
import { showHiddenChars } from '../../lib/hidden-chars.js';
import { approvalCardFacts, postPlace, type ApprovalCardFacts } from '../../lib/automations/approval-card.js';
import { ConditionNeedsWitness, manifestHash } from '../../lib/automations/registry.js';
import { getAutomation } from '../../lib/automations/store.js';
import { foreignOwner, isNotOwnerError } from '../../lib/agents/owner.js';
import { approveAsOwner, rejectAsOwner } from '../automation-decision.js';
import type { ButtonRecord } from '../../lib/telegram/contract.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import { LINES, type ActiveBinding } from './hub.js';
import { langOf } from '../rooms/owner-lang.js';

type Obj = Record<string, unknown>;

/** The part of the hub this needs (TelegramHub fits it). */
export interface AutomationCardHub {
  rootOf(ab: ActiveBinding): string | null;
  send(ab: ActiveBinding, html: string, extra?: Obj): Promise<{ message_id: number; text?: string }>;
  sendButtons(ab: ActiveBinding, html: string, labels: string[][], rec: Omit<ButtonRecord, 'id' | 'botId' | 'chatId' | 'messageId' | 'textHash' | 'options'>, data?: Obj): Promise<string>;
}

/** One message's HTML stays under Telegram's 4096 with room for the answer line a tap appends. */
export const CARD_PART_MAX = 3800;
const SCRIPT_CHUNK_MAX = 3000;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;

export const AUTO_LINES = both({
  tr: {
    title: 'Otomasyon onayı',
    state: { waiting: 'Onayınızı bekliyor', changed: 'Onaydan sonra değişti', approved: 'Onaylandı', off: 'Kapalı, onaylanmadı' },
    does: 'Ne yapıyor',
    as: 'Kimin adına',
    often: 'Ne sıklıkla',
    until: 'Ne zamana kadar',
    untilOff: 'Siz kapatana kadar',
    untilCall: 'Yalnız çağrıldığında',
    reach: 'Erişim',
    reachComputer: 'Bu Mac: dosyalar, komutlar ve internet, sormadan',
    reachProject: "Codex'te: bu proje ve bağlı depoları, internet yok",
    reachBoard: (b: string) => `Yalnız ${b} panosu`,
    mcp: (list: string) => `Bağlı araçlar: ${list}`,
    changes: 'Değişiklik',
    changesComputer: 'Bir şeyleri değiştirebilir: dosya yazabilir, komut çalıştırabilir. Yalnız okumakla kalmaz.',
    changesBoard: 'Yalnız kendi panosunu değiştirebilir.',
    reviewOutput: 'Her raporu yayınlamadan önce size gösterir.',
    reviewAgent: 'Gerekli gördüğünde durup size sorar.',
    condition: 'Önce bakan betik',
    wakeTrue: 'Ajan yalnız bu betik 0 ile biterse uyanır.',
    wakeFalse: 'Ajan yalnız bu betik 0 ile bitmezse (1 ile biterse) uyanır.',
    shell: "Betik bu Mac'te düz bir komut olarak çalışır: sizin yetkinizle, internet açık, ajanın sınırlarının dışında.",
    goesTo: "Sonuç nereye gider",
    goesMac: "Mac",
    goesTelegram: "Telegram'ınız",
    goesAuto: "uzaktayken Telegram'ınız",
    goesGroup: (id: string) => `Telegram grubu ${id}`,
    goesChannel: (id: string) => `Slack kanalı ${id}`,
    conditionError: (why: string) => `Bu betik çalışamaz, bu yüzden onaylanamaz: ${why}. Ajandan düzeltmesini isteyin.`,
    scriptPart: (i: number, n: number) => `Betik (${i}/${n})`,
    footer: "Onaylarsan uygulamadaki Onayla ile aynı olur. Betik ya da istem sonradan değişirse onay düşer ve yeniden sorulur.",
    teammate: 'Bir takım arkadaşının otomasyonu: burada yalnız okunur.',
    memberCard: "Onay kartı Mac'te AI Team sayfasında bekliyor.",
    secret: "Bu kartta gizli bir değer var, Telegram'da tam gösterilemiyor: onayı Mac'te verin.",
    approve: 'Onayla',
    approveOn: 'Onayla ve aç',
    reject: 'Reddet',
    approved: '✓ Onaylandı',
    approvedOn: '✓ Onaylandı ve açıldı',
    rejected: '✗ Reddedildi. Kapalı, çalışmayacak.',
    changed: 'Bu otomasyon bu mesajdan sonra değişti; onaylanmadı. Yeni kartı aşağıda okuyup onaylayın.',
    gone: 'Bu otomasyon artık yok.',
    notSent: "Onay kartı Telegram'a tam gitmedi; onayı Mac'te verin.",
    failed: "Olmadı. Mac'te deneyin.",
    waits: (slug: string) => `Onay bekliyor: ${slug || 'rutin'}`,
  },
  en: {
    title: 'Automation approval',
    state: { waiting: 'Waiting for your approval', changed: 'Changed after approval', approved: 'Approved', off: 'Off, not approved' },
    does: 'What it does',
    as: 'Runs as',
    often: 'How often',
    until: 'Until when',
    untilOff: 'Until you turn it off',
    untilCall: 'Only when called',
    reach: 'Access',
    reachComputer: 'This Mac: files, commands and the internet, without asking',
    reachProject: 'In Codex: this project and its linked repos, no internet',
    reachBoard: (b: string) => `Only the ${b} board`,
    mcp: (list: string) => `Connected tools: ${list}`,
    changes: 'Changes',
    changesComputer: 'It can change things: write files, run commands. It does not only read.',
    changesBoard: 'It can change only its own board.',
    reviewOutput: 'It shows you every report before publishing it.',
    reviewAgent: 'It stops and asks you when it finds it necessary.',
    condition: 'Script that looks first',
    wakeTrue: 'The agent wakes only if this script exits with 0.',
    wakeFalse: 'The agent wakes only if this script does not exit with 0 (exits with 1).',
    shell: "The script runs on this Mac as a plain command: with your rights, with internet, outside the agent's limits.",
    goesTo: 'Where the result goes',
    goesMac: 'Mac',
    goesTelegram: 'Your Telegram',
    goesAuto: 'your Telegram while you are away',
    goesGroup: (id: string) => `Telegram group ${id}`,
    goesChannel: (id: string) => `Slack channel ${id}`,
    conditionError: (why: string) => `This script can't run, so it can't be approved: ${why}. Ask the agent to fix it.`,
    scriptPart: (i: number, n: number) => `Script (${i}/${n})`,
    footer: 'Approving here is the same as Approve in the app. If the script or the prompt changes later, the approval is dropped and you are asked again.',
    teammate: "A teammate's automation: read only here.",
    memberCard: 'The approval card is waiting on the AI Team page on the Mac.',
    secret: "This card holds a secret value and can't be shown whole on Telegram: approve it on the Mac.",
    approve: 'Approve',
    approveOn: 'Approve and turn on',
    reject: 'Reject',
    approved: '✓ Approved',
    approvedOn: '✓ Approved and turned on',
    rejected: '✗ Rejected. It is off and will not run.',
    changed: 'This automation changed after this message; it was not approved. Read the new card below and approve it.',
    gone: 'This automation no longer exists.',
    notSent: "The approval card didn't reach Telegram whole; approve it on the Mac.",
    failed: "It didn't work. Try on the Mac.",
    waits: (slug: string) => `Waiting for approval: ${slug || 'routine'}`,
  },
});

/** The one line in the card's place, when the card itself cannot go. */
export function approvalWaitsLine(slug: string, lang: RoomLang): string {
  return `✋ ${AUTO_LINES[lang].waits(slug)} · ${LINES[lang].waitingOnMac}`;
}

type State = keyof (typeof AUTO_LINES)['tr']['state'];

function stateOf(f: ApprovalCardFacts): State {
  return f.approved ? 'approved' : !f.enabled ? 'off' : f.approvalReason === 'never-approved' ? 'waiting' : 'changed';
}

/** What the card offers, the app card's own rule (`canAct` in AutomationApprovalCard). */
export type CardOffer = { choices: ('approve' | 'reject')[]; note: string | null };

export function cardOffer(f: ApprovalCardFacts, owned: boolean, shownWhole: boolean, lang: RoomLang): CardOffer {
  const L = AUTO_LINES[lang];
  const state = stateOf(f);
  if (!owned) return { choices: [], note: L.teammate };
  if (f.mode !== 'sched') return { choices: [], note: state === 'approved' ? null : L.memberCard };
  if (f.conditionError) return { choices: [], note: null };
  if (state === 'approved' && f.enabled) return { choices: [], note: null };
  const reject = state !== 'off' ? (['reject'] as const) : [];
  if (!shownWhole) return { choices: [...reject], note: L.secret };
  return { choices: ['approve', ...reject], note: null };
}

const line = (label: string, value: string) => `${escapeHtml(label)}: ${escapeHtml(value)}`;

/** Every place the result goes, the Mac first: the hashed `reply` and `post` the owner consents to. */
function goesTo(f: ApprovalCardFacts, lang: RoomLang): string {
  const L = AUTO_LINES[lang];
  const places: string[] = [L.goesMac];
  if (f.reply) places.push(f.reply === 'auto' ? L.goesAuto : L.goesTelegram);
  for (const entry of f.post) {
    const p = postPlace(entry);
    places.push(p.kind === 'group' ? L.goesGroup(p.id) : p.kind === 'channel' ? L.goesChannel(p.id) : p.id);
  }
  return places.join(', ');
}

/** The facts as the head message (no script). Pure. */
export function cardHeadHtml(f: ApprovalCardFacts, lang: RoomLang): string {
  const L = AUTO_LINES[lang];
  const out = [`✋ <b>${escapeHtml(L.title)}</b>: ${escapeHtml(f.title || f.slug)} · ${escapeHtml(L.state[stateOf(f)])}`];
  if (f.does) out.push(line(L.does, f.does));
  if (f.agentTitle) out.push(line(L.as, f.agentTitle));
  out.push(line(L.often, f.cadence));
  out.push(line(L.until, f.until === 'only-when-called' ? L.untilCall : L.untilOff));
  out.push(line(L.reach, f.reach === 'board' ? L.reachBoard(f.board ?? '') : f.reach === 'project' ? L.reachProject : L.reachComputer));
  if (f.mcp.length) out.push(escapeHtml(L.mcp(f.mcp.join(', '))));
  out.push(line(L.changes, f.reach === 'board' ? L.changesBoard : L.changesComputer));
  if (f.review === 'output') out.push(escapeHtml(L.reviewOutput));
  if (f.review === 'agent') out.push(escapeHtml(L.reviewAgent));
  if (f.reply || f.post.length) out.push(line(L.goesTo, goesTo(f, lang)));
  if (f.conditionError) out.push('', `⚠️ ${escapeHtml(L.conditionError(f.conditionError))}`);
  else if (f.condition) out.push('', `<b>${escapeHtml(L.condition)}</b>: ${escapeHtml(f.conditionWake ? L.wakeTrue : L.wakeFalse)}`, `<i>${escapeHtml(L.shell)}</i>`);
  return out.join('\n');
}

/** The script cut on line ends (a line longer than a chunk is cut inside), every piece whole. */
export function scriptChunks(script: string, max = SCRIPT_CHUNK_MAX): string[] {
  const chunks: string[] = [];
  // null = nothing in the chunk yet: an empty string is a real blank line and is kept.
  let cur: string | null = null;
  const push = () => { if (cur !== null) chunks.push(cur); cur = null; };
  for (const raw of script.split('\n')) {
    let l = raw;
    while (escapeHtml(l).length > max) {
      push();
      // Cut on a code-point boundary, measured escaped.
      let n = 0;
      let take = '';
      for (const ch of l) { const e = escapeHtml(ch).length; if (n + e > max) break; n += e; take += ch; }
      chunks.push(take);
      l = l.slice(take.length);
    }
    const next: string = cur !== null ? `${cur}\n${l}` : l;
    if (escapeHtml(next).length > max) { push(); cur = l; } else cur = next;
  }
  push();
  return chunks.length ? chunks : [''];
}

/**
 * The card as the messages it goes in, in order: the facts, then the script whole, then the
 * footer on the last. One message when it all fits. Pure.
 */
export function cardMessages(f: ApprovalCardFacts, note: string | null, lang: RoomLang): string[] {
  const L = AUTO_LINES[lang];
  const head = cardHeadHtml(f, lang);
  const tail = [`<i>${escapeHtml(L.footer)}</i>`, ...(note ? [`ℹ️ ${escapeHtml(note)}`] : [])].join('\n');
  const script = f.condition && !f.conditionError ? showHiddenChars(f.condition) : null;
  if (!script) return [`${head}\n\n${tail}`];
  const whole = `${head}\n<pre>${escapeHtml(script)}</pre>\n${tail}`;
  if (whole.length <= CARD_PART_MAX) return [whole];
  const chunks = scriptChunks(script);
  const parts = [head];
  chunks.forEach((c, i) => {
    const body = `<b>${escapeHtml(L.scriptPart(i + 1, chunks.length))}</b>\n<pre>${escapeHtml(c)}</pre>`;
    parts.push(i === chunks.length - 1 ? `${body}\n${tail}` : body);
  });
  return parts;
}

/** Every text field the card draws from the manifest, raw. */
function cardFields(f: ApprovalCardFacts): string[] {
  return [f.title, f.slug, f.does, f.agentTitle ?? '', f.cadence, f.board ?? '', ...f.mcp, f.condition ?? '', f.conditionError ?? '', ...f.post];
}

/** The facts with every drawn field redacted BEFORE it is escaped (as every Telegram text is):
 *  a secret never leaves in clear, whatever escaping does to what the transport's rules match. */
function redactedFacts(f: ApprovalCardFacts): ApprovalCardFacts {
  const r = (s: string) => redactSecrets(s);
  return {
    ...f, title: r(f.title), slug: r(f.slug), does: r(f.does), agentTitle: f.agentTitle === null ? null : r(f.agentTitle), cadence: r(f.cadence),
    board: f.board === null ? null : r(f.board), mcp: f.mcp.map(r), condition: f.condition === null ? null : r(f.condition),
    conditionError: f.conditionError === null ? null : r(f.conditionError),
    post: f.post.map(r),
  };
}

/**
 * The card as it goes, and whether it reaches the phone exactly as written (consent matches
 * display, G2): every field unchanged by the redactor raw AND escaped (`showsAsWritten`), and
 * every HTML part unchanged by the transport's own redaction pass. Only then may it offer Onayla.
 */
export function cardToSend(f: ApprovalCardFacts, owned: boolean, lang: RoomLang): { offer: CardOffer; parts: string[] } {
  const shown = redactedFacts(f);
  const whole = cardFields(f).every(showsAsWritten) && cardMessages(shown, null, lang).every((p) => !wouldRedact(p));
  const offer = cardOffer(f, owned, whole, lang);
  return { offer, parts: cardMessages(shown, offer.note, lang) };
}

/**
 * Send the card for `slug` in this binding's project. True when it went (with its buttons when
 * it offers any). A card that cannot go says the old one line, so the owner still knows.
 */
export async function sendAutomationCard(hub: AutomationCardHub, ab: ActiveBinding, slug: string, sessionId: string | null): Promise<boolean> {
  const root = hub.rootOf(ab);
  const m = root && SLUG_RE.test(slug) ? safeGet(root, slug) : null;
  if (!root || !m) {
    await hub.send(ab, escapeHtml(approvalWaitsLine(slug, langOf(ab)))).catch(() => {});
    return false;
  }
  const f = approvalCardFacts(dirname(root), m);
  // The hash of exactly the manifest these facts were read from: what the tap must still find.
  const hash = manifestHash(m);
  const { offer, parts } = cardToSend(f, foreignOwner(m) === null, langOf(ab));
  try {
    // Every part before the last goes first: no button before the whole text is on his screen.
    for (const p of parts.slice(0, -1)) await hub.send(ab, p);
    const last = parts[parts.length - 1];
    if (!offer.choices.length) { await hub.send(ab, last); return true; }
    const labels = offer.choices.map((c) => (c === 'approve' ? (f.enabled ? AUTO_LINES[langOf(ab)].approve : AUTO_LINES[langOf(ab)].approveOn) : AUTO_LINES[langOf(ab)].reject));
    await hub.sendButtons(ab, last, [labels], { kind: 'approval', singleUse: true },
      { automation: m.slug, hash, choices: offer.choices, ...(sessionId ? { session: sessionId } : {}) });
    return true;
  } catch {
    await hub.send(ab, escapeHtml(AUTO_LINES[langOf(ab)].notSent)).catch(() => {});
    return false;
  }
}

function safeGet(root: string, slug: string) {
  try { return getAutomation(root, slug); } catch { return null; }
}

/** A tap on the card: Onayla or Reddet, by the `choices` the card was sent with. */
export async function onAutomationButton(hub: AutomationCardHub, ab: ActiveBinding, data: Obj, idx: number): Promise<string> {
  const root = hub.rootOf(ab);
  const slug = typeof data.automation === 'string' ? data.automation : '';
  const shown = typeof data.hash === 'string' ? data.hash : '';
  const choices = Array.isArray(data.choices) ? (data.choices as unknown[]) : [];
  const choice = choices[idx];
  const sessionId = typeof data.session === 'string' ? data.session : null;
  if (!root || !SLUG_RE.test(slug) || (choice !== 'approve' && choice !== 'reject')) return LINES[langOf(ab)].stale;
  const m = safeGet(root, slug);
  if (!m) return AUTO_LINES[langOf(ab)].gone;
  if (foreignOwner(m) !== null) return AUTO_LINES[langOf(ab)].teammate;
  try {
    if (choice === 'reject') {
      await rejectAsOwner(root, m, { sessionId });
      return AUTO_LINES[langOf(ab)].rejected;
    }
    // The witness: the disk must still hold exactly what the card showed. Anything moved (the
    // script, the prompt, any hashed field) approves nothing, and the new card goes.
    if (!shown || manifestHash(m) !== shown) {
      await sendAutomationCard(hub, ab, slug, sessionId);
      return AUTO_LINES[langOf(ab)].changed;
    }
    const wasOn = m.enabled;
    await approveAsOwner(root, m, { witness: { kind: 'shown', hash: shown }, enable: true, sessionId });
    return wasOn ? AUTO_LINES[langOf(ab)].approved : AUTO_LINES[langOf(ab)].approvedOn;
  } catch (err) {
    if (err instanceof ConditionNeedsWitness) {
      await sendAutomationCard(hub, ab, slug, sessionId);
      return AUTO_LINES[langOf(ab)].changed;
    }
    if (isNotOwnerError(err)) return AUTO_LINES[langOf(ab)].teammate;
    return AUTO_LINES[langOf(ab)].failed;
  }
}
