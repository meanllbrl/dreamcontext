/**
 * A model's NARRATION block: words written to the person, stored as a `thinking` block.
 *
 * With the CLI's thinking display set to "updates" (Opus 5.5), a short message the model writes
 * to the user between tool calls (a finding, "the draft is ready") can come back as a `thinking`
 * block whose signature names its kind `narration`; ordinary reasoning names `thinking` and
 * carries no readable text. The live stream hands it over as text, but the transcript on disk
 * keeps it as `thinking`, so every surface that replays the transcript (the phone, the Mac after
 * a reload, a child's last reply) dropped words the owner was meant to read (owner 2026-12-15:
 * "Taslak bu kartın hemen üstünde" with nothing above it on his phone, 4 times in one day).
 *
 * The signature is an opaque base64 protobuf; its head carries the kind as a short string
 * (`B\x09narration` / `B\x08thinking`). Only that head is decoded, never the rest.
 */

const HEAD_CHARS = 96;

/** The kind a thinking block's signature names (`narration`, `thinking`), or null. Pure. */
export function signatureKind(signature: unknown): string | null {
  if (typeof signature !== 'string' || signature.length < 16) return null;
  let head: string;
  try {
    const slice = signature.slice(0, HEAD_CHARS - (HEAD_CHARS % 4));
    head = Buffer.from(slice, 'base64').toString('latin1');
  } catch {
    return null;
  }
  if (head.includes('narration')) return 'narration';
  if (head.includes('thinking')) return 'thinking';
  return null;
}

/** A `thinking` block that is really words to the user: its text, else null. Pure. */
export function narrationText(block: unknown): string | null {
  if (!block || typeof block !== 'object') return null;
  const b = block as { type?: unknown; thinking?: unknown; signature?: unknown };
  if (b.type !== 'thinking' || typeof b.thinking !== 'string' || !b.thinking.trim()) return null;
  return signatureKind(b.signature) === 'narration' ? b.thinking.trim() : null;
}

/** A block's words to the user: a `text` block's text or a narration's, else null. Pure. */
export function visibleBlockText(block: unknown): string | null {
  if (!block || typeof block !== 'object') return null;
  const b = block as { type?: unknown; text?: unknown };
  if (b.type === 'text' && typeof b.text === 'string') return b.text;
  return narrationText(block);
}
