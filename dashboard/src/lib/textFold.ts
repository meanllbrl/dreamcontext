/** Where `query` (folded) sits in `text`, in the original's own UTF-16 offsets: [start, end) or
 *  null. Each character is folded alone, so Turkish letters and emoji keep their place (pure). */
export function foldRange(text: string, query: string): [number, number] | null {
  const q = fold(query.trim());
  if (!q) return null;
  let folded = '';
  const from: number[] = [];
  const to: number[] = [];
  let pos = 0;
  for (const c of Array.from(text)) {
    const f = fold(c);
    folded += f;
    for (let j = 0; j < f.length; j++) { from.push(pos); to.push(pos + c.length); }
    pos += c.length;
  }
  const i = folded.indexOf(q);
  return i < 0 ? null : [from[i], to[i + q.length - 1]];
}

/** Diacritic/Turkish-insensitive fold so "meh" matches "Kerem Yılmaz". */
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
