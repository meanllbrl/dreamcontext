/**
 * Whether the PDF reader the focus is in takes this key itself. A host that listens on `window` in
 * the capture phase (a board's page panel, the chat's side panel, a task's files, a presentation)
 * hears the key before the reader does and asks this first: Esc closes an open find bar before the
 * host, and the arrows move the text cursor or the page, not to another file.
 */
export function pdfReaderTakes(e: { key: string }, active: Element | null = document.activeElement): boolean {
  const reader = active?.closest('.pdf-pages[data-desk]');
  if (!reader) return false;
  if (e.key === 'Escape') return !!reader.querySelector('.pdf-find');
  return e.key === 'ArrowLeft' || e.key === 'ArrowRight';
}
