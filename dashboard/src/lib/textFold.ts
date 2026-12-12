/** Diacritic/Turkish-insensitive fold so "meh" matches "Kerem Yılmaz". */
/** Where `query` (folded) sits in `text`, in the original's own characters: [start, end) or
 *  null. Each character is folded alone, so Turkish letters keep their place (pure). */
export function foldRange(text: string, query: string): [number, number] | null {
  const q = fold(query.trim());
  if (!q) return null;
  const chars = Array.from(text);
  const folded: string[] = [];
  const at: number[] = [];
  let pos = 0;
  chars.forEach((c) => { const f = fold(c); for (const x of f) { folded.push(x); at.push(pos); } pos += c.length; });
  const i = folded.join('').indexOf(q);
  if (i < 0) return null;
  const endChar = at[i + q.length - 1];
  return [at[i], endChar + (text.codePointAt(endChar)! > 0xffff ? 2 : 1)];
}

export function fold(s: string): string {
  // Code points written escaped (not as literal bytes) so the compiled bundle
  // stays ASCII and is safe regardless of how it's served (a literal-byte
  // regex range breaks when the bundle isn't served as UTF-8).
  return s
    .replace(/\u0131/g, 'i').replace(/\u0130/g, 'i') // dotless i / dotted I
    .replace(/\u015f/g, 's').replace(/\u015e/g, 's') // s-cedilla
    .replace(/\u011f/g, 'g').replace(/\u011e/g, 'g') // g-breve
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // combining diacritical marks
    .toLowerCase();
}
