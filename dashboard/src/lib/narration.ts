/**
 * The window's copy of src/lib/narration.ts: a `thinking` block whose signature names its kind
 * `narration` is words the model wrote to the owner (Opus 5.5 with the CLI's "updates" thinking
 * display), never reasoning, so the chat draws it as text. Only the signature's head is decoded.
 */

const HEAD_CHARS = 96;

/** The kind a thinking block's signature names (`narration`, `thinking`), or null. Pure. */
export function signatureKind(signature: unknown): string | null {
  if (typeof signature !== 'string' || signature.length < 16) return null;
  let head: string;
  try {
    head = atob(signature.slice(0, HEAD_CHARS - (HEAD_CHARS % 4)));
  } catch {
    return null;
  }
  if (head.includes('narration')) return 'narration';
  if (head.includes('thinking')) return 'thinking';
  return null;
}

/** A `thinking` block that is really words to the owner: its text, else null. Pure. */
export function narrationText(block: unknown): string | null {
  if (!block || typeof block !== 'object') return null;
  const b = block as { type?: unknown; thinking?: unknown; signature?: unknown };
  if (b.type !== 'thinking' || typeof b.thinking !== 'string' || !b.thinking.trim()) return null;
  return signatureKind(b.signature) === 'narration' ? b.thinking.trim() : null;
}
