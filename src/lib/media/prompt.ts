/**
 * The per-prompt picture work (task hafiza-resimleri…), one call from the UserPromptSubmit hook:
 *
 *   1. record the pictures the owner's message carries (no model call here: fast, local);
 *   2. the "Pictures" block: the pictures this turn is about, current first, an old one naming the
 *      current one;
 *   3. an approval nudge: the owner reads as approving a picture as the final one, so the agent is
 *      told to record it NOW with `dreamcontext media current` (sleep only catches what is clear).
 *
 * Never throws: a failure here costs the turn its picture lines, never the turn.
 */
import { mediaSearch, picturesBlock, approvalPhrase, type PictureHit } from './recall.js';
import { lastAgentPictures, ownerPictureRefs, ownerWords } from './scan.js';
import { recordPicture } from './store.js';

export interface PromptPicturesInput {
  rawPrompt: string;
  /** The search text of the turn (the hook's `recallTurn(...).search`). */
  search: string;
  sessionId?: string | null;
  transcriptPath?: string | null;
  /** Where relative paths in the prompt resolve (the session's cwd). */
  cwd: string;
  /** Recall off: nothing is searched or printed (pictures are still recorded). */
  recallOff?: boolean;
}

export interface PromptPictures {
  block: string | null;
  nudge: string | null;
  hits: PictureHit[];
  /** Records this prompt created (the hook starts a background description for them). */
  created: string[];
}

export const PROMPT_PICTURES_TOP = 3;

export function approvalNudge(pictures: readonly string[]): string {
  const list = pictures.slice(0, 4).map((p) => `    ${p}`).join('\n');
  return [
    '',
    '— Picture approval —',
    '  The owner reads as approving a picture as the final one. If so, record it now (the earlier drafts become "old"):',
    '    dreamcontext media current <path> --subject <what it is, e.g. kitup-funnel-paywall> [--drafts <earlier path>…]',
    '  Pictures in play:',
    list,
  ].join('\n');
}

export function promptPictures(contextRoot: string, input: PromptPicturesInput): PromptPictures {
  const out: PromptPictures = { block: null, nudge: null, hits: [], created: [] };
  try {
    const own = ownerPictureRefs(input.rawPrompt, input.cwd);
    const words = ownerWords(input.rawPrompt);
    for (const p of own) {
      const r = recordPicture(contextRoot, { path: p, source: 'owner', session: input.sessionId ?? undefined, context: words });
      if (r?.created) out.created.push(r.record.id);
    }
    if (!input.recallOff && input.search.trim()) {
      out.hits = mediaSearch(contextRoot, input.search, { topK: PROMPT_PICTURES_TOP });
      out.block = picturesBlock(out.hits);
    }
    if (approvalPhrase(words)) {
      const inPlay = own.length ? own : (input.transcriptPath ? lastAgentPictures(input.transcriptPath, input.cwd) : []);
      if (inPlay.length) out.nudge = approvalNudge(inPlay);
    }
  } catch {
    /* no picture lines this turn */
  }
  return out;
}
