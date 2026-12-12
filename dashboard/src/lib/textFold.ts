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
