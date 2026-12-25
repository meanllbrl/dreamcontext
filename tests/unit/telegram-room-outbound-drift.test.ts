/**
 * G4 drift (tg-grup C4): a group's chat id is reachable ONLY through the hub's `sendRoom`. Every
 * other transport send in the Telegram code addresses the binding's PRIVATE chat, by an expression
 * this test names. A new send site, a new file that sends, or a send whose chat is anything else
 * fails here, so a later change cannot route a card, a file or a picture to a group by accident.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const REPO = join(__dirname, '..', '..');
const DIRS = ['src/server/telegram', 'src/lib/telegram'];
const FILES = ['src/server/super-schedule.ts', 'src/lib/automations/routine-posts.ts'];
const METHODS = ['sendMessage', 'setMessageReaction', 'editMessageText', 'editMessageReplyMarkup', 'sendChatAction', 'sendPhoto', 'sendMediaGroup', 'sendDocument', 'sendVoice', 'sendVideo', 'sendSticker', 'sendAnimation', 'sendAudio', 'copyMessage', 'forwardMessage'];

/** The private chat, as the code spells it. */
const PRIVATE_CHAT = new Set(['ab.binding.chatId', 'o.ab.binding.chatId', 'binding.chatId', 'b.chatId', 'b.binding.chatId']);
/** The files allowed to call a send method at all. */
const SENDERS = new Set([
  'src/server/telegram/hub.ts', 'src/server/telegram/runs.ts', 'src/server/telegram/pictures.ts', 'src/server/telegram/voice-reply.ts',
  'src/server/telegram/manager.ts', 'src/lib/telegram/member-forward.ts', 'src/lib/telegram/away.ts', 'src/server/telegram/rate.ts',
  // slack-izin-profili C5: the one group sender outside the hub (kind routine-post), an approved post only.
  'src/lib/automations/routine-posts.ts',
  // notify --owner: an agent's notice to the owner's PRIVATE chat only (binding.chatId).
  'src/lib/telegram/owner-notice.ts',
]);

function sources(): { rel: string; text: string }[] {
  const out: { rel: string; text: string }[] = [];
  for (const d of DIRS) {
    for (const f of readdirSync(join(REPO, d))) if (f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'transport.ts') out.push({ rel: `${d}/${f}`, text: readFileSync(join(REPO, d, f), 'utf8') });
  }
  for (const f of FILES) out.push({ rel: f, text: readFileSync(join(REPO, f), 'utf8') });
  return out;
}

/** The body of a method in a class file: from its signature to its closing two-space brace. */
function bodyOf(text: string, signature: string): { start: number; end: number } {
  const start = text.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  const end = text.indexOf('\n  }\n', start);
  return { start, end };
}

interface Site { rel: string; at: number; method: string; chat: string }

function sites(): Site[] {
  const out: Site[] = [];
  const names = METHODS.join('|');
  for (const { rel, text } of sources()) {
    // transport.sendX(<chat>, …)
    for (const m of text.matchAll(new RegExp(`\\.(${names})\\(\\s*([^,)]+)`, 'g'))) out.push({ rel, at: m.index!, method: m[1], chat: m[2].trim() });
    // transport.call('sendX', { chat_id: <chat> … }) and transport.upload('sendX', { chat_id: <chat> … })
    for (const m of text.matchAll(new RegExp(`\\.(?:call|upload)(?:<[^>]*>)?\\(\\s*'(${names})'\\s*,\\s*\\{([^}]*)`, 'g'))) {
      const chat = /chat_id:\s*([^,}\s]+)/.exec(m[2])?.[1] ?? '(none)';
      out.push({ rel, at: m.index!, method: m[1], chat });
    }
  }
  return out;
}

describe('a group is reached only through sendRoom (G4)', () => {
  it('every send site addresses the private chat, except sendRoom, the pairing reply and the voice reply\'s private const', () => {
    const hub = readFileSync(join(REPO, 'src/server/telegram/hub.ts'), 'utf8');
    const room = bodyOf(hub, '  async sendRoom(');
    const pairing = bodyOf(hub, '  private async onPairingUpdate(');
    const voice = readFileSync(join(REPO, 'src/server/telegram/voice-reply.ts'), 'utf8');
    const bad: string[] = [];
    for (const s of sites()) {
      if (PRIVATE_CHAT.has(s.chat)) continue;
      if (s.rel === 'src/server/telegram/hub.ts' && s.chat === 'chatId' && s.at > room.start && s.at < room.end) continue;
      // A pairing's "Mac'te onay bekleniyor" goes to the /start sender's chat (PairingBook takes a
      // private /start only), before any binding exists.
      if (s.rel === 'src/server/telegram/hub.ts' && s.chat === 'chatId' && s.at > pairing.start && s.at < pairing.end) continue;
      if (s.rel === 'src/server/telegram/voice-reply.ts' && s.chat === 'chatId' && /const chatId = ab\.binding\.chatId;/.test(voice)) continue;
      // A routine's approved post goes to a group still in its bot's binding.groups (C5).
      if (s.rel === 'src/lib/automations/routine-posts.ts' && s.chat === 'group.chatId') continue;
      bad.push(`${s.rel}: ${s.method}(${s.chat})`);
    }
    expect(bad).toEqual([]);
  });

  it('only the known files send at all', () => {
    const files = [...new Set(sites().map((s) => s.rel))].sort();
    for (const f of files) expect(SENDERS.has(f), f).toBe(true);
  });

  it('sendRoom never sends a button; a voice or a file only under its own kind', () => {
    const hub = readFileSync(join(REPO, 'src/server/telegram/hub.ts'), 'utf8');
    const { start, end } = bodyOf(hub, '  async sendRoom(');
    const body = hub.slice(start, end);
    expect(body).toContain('if (!isGroupKind(kind))');
    expect(body).toContain('ab.transport.sendMessage(chatId, html, {})');
    expect(body).not.toMatch(/reply_markup|inline_keyboard|sendMediaGroup|\.upload\(|\.call\(/);
    const voiceAt = body.indexOf("kind === 'room-voice'");
    const fileAt = body.indexOf("kind === 'room-file'");
    expect(voiceAt).toBeGreaterThan(-1);
    expect(fileAt).toBeGreaterThan(voiceAt);
    expect(body.indexOf('sendVoice')).toBeGreaterThan(voiceAt);
    expect(body.indexOf('sendVoice')).toBeLessThan(fileAt);
    expect(body.indexOf('sendPhoto')).toBeGreaterThan(fileAt);
    expect(body.indexOf('sendDocument')).toBeGreaterThan(fileAt);
    // A voice and a file reach a group only through the Telegram carrier's own `file`/`voice`, and
    // the carrier-free runner calls those only for an approved request's result (`say`, its spoken
    // summary) or the owner's Gönder on a draft card: never from a room turn, a fixed line or the
    // group branch (slack-izin-profili G1/G1b).
    const carrier = readFileSync(join(REPO, 'src/server/telegram/room-carrier.ts'), 'utf8');
    // `file` reports whether the part went (a8e33e4e0: room say says why a part did not go),
    // still straight through sendRoom under its own kind.
    for (const kind of ["'room-voice'", "'room-file'"]) {
      const at = [...carrier.matchAll(new RegExp(kind, 'g'))].map((m) => m.index!);
      expect(at.length, kind).toBe(1);
      const lineStart = carrier.lastIndexOf('\n', at[0]) + 1;
      expect(carrier.slice(lineStart, at[0])).toMatch(kind === "'room-voice'" ? /^\s+voice: \(v\) => hub\.sendRoom\(/ : /^\s+file: async \(f\) => \(\{ ok: await hub\.sendRoom\(/);
      expect(hub.slice(0, start).includes(kind) || hub.slice(end).includes(kind), kind).toBe(false);
    }
    const runner = readFileSync(join(REPO, 'src/server/rooms/runner.ts'), 'utf8');
    const say = bodyOf(runner, '  async say(');
    const speak = bodyOf(runner, '  private async speakTo(');
    const fileTo = bodyOf(runner, '  private async fileTo(');
    const draft = bodyOf(runner, '  private async sendDraft(');
    // The owner's own post to a Slack channel (`super room post`): one caller, behind the proof of whose turn it is.
    const post = bodyOf(runner, '  async post(');
    const route = readFileSync(join(REPO, 'src/server/routes/super.ts'), 'utf8');
    expect(route.split('rooms.post(')).toHaveLength(2);
    expect(route.slice(route.indexOf("'room-post': async"), route.indexOf('rooms.post('))).toMatch(/if \(!turn\?\.own\) \{ refuse\(/);
    const inside = (at: number, ...b: { start: number; end: number }[]) => b.some((x) => at > x.start && at < x.end);
    for (const m of runner.matchAll(/\bc\.voice\(/g)) expect(inside(m.index!, speak), `c.voice at ${m.index}`).toBe(true);
    for (const m of runner.matchAll(/\bc\.file\(/g)) expect(inside(m.index!, fileTo), `c.file at ${m.index}`).toBe(true);
    for (const m of runner.matchAll(/this\.speakTo\(|this\.fileTo\(/g)) expect(inside(m.index!, say, draft, post), `${m[0]} at ${m.index}`).toBe(true);
    // Called from the group branch, the bind confirm and the Telegram carrier only.
    const callers = sources().filter((s) => s.text.includes('sendRoom(')).map((s) => relative(REPO, join(REPO, s.rel)).split(sep).join('/')).sort();
    expect(callers).toEqual(['src/server/telegram/hub.ts', 'src/server/telegram/room-carrier.ts']);
  });

  it('the room runner never calls the transport itself', () => {
    for (const f of ['src/server/telegram/room-agent.ts', 'src/server/telegram/room-carrier.ts', 'src/server/rooms/runner.ts', 'src/server/rooms/carrier.ts']) {
      const room = readFileSync(join(REPO, f), 'utf8');
      expect(room, f).not.toMatch(new RegExp(`\\.(${METHODS.join('|')})\\(`));
      expect(room, f).not.toMatch(/\.call\('send|\.upload\(/);
    }
  });
});
