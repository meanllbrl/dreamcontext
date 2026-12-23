/**
 * The chat a session link opens. A chat keeps one id while Claude changes its conversation id at
 * every `/clear` and handoff, so the id in a link (an older notification, a banner, a History row)
 * may be one the chat only runs now, or ran before. The Mac answers whose it is
 * (`GET /api/agent/chat-of`, src/lib/pane-of.ts).
 */
export interface LinkedChat { claudeId: string; pick?: boolean; superId?: string }

/** Longer than this and the link goes on with the id it named, as before. */
const ASK_MS = 5000;

export async function linkedChatOf(claudeId: string, pick: boolean, get: (path: string) => Promise<unknown>): Promise<LinkedChat> {
  const asked: LinkedChat = { claudeId, ...(pick ? { pick: true } : {}) };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([
      get(`/agent/chat-of?session=${encodeURIComponent(claudeId)}`),
      new Promise<null>((done) => { timer = setTimeout(() => done(null), ASK_MS); }),
    ]) as { session?: unknown; current?: unknown; shown?: unknown; super?: unknown } | null;
    if (!r || typeof r.session !== 'string' || !r.session) return asked;
    // A Super's conversation: its live chat, for a link always, for a History pick when that chat
    // draws it (one left by a plain `/clear` is read on its own). A plain link from here on.
    if (pick && r.shown !== true) return asked;
    if (typeof r.super === 'string' && r.super) return { claudeId: r.session, superId: r.super };
    // An earlier conversation of an ordinary chat picked in History is what he asked to read.
    if (pick && r.current !== true) return asked;
    return { ...asked, claudeId: r.session };
  } catch {
    return asked;
  } finally {
    clearTimeout(timer);
  }
}
