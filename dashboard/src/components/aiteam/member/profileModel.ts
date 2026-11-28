/**
 * The member Profile's pure helpers (plan uye-profil A, item 4): its Instructions headings, its
 * soul's row value, and the markdown editor's toolbar edits. No React, no browser: tested alone.
 */

/** The markdown headings of a text, in order (the Instructions page's chips). */
export function mdHeadings(text: string): string[] {
  const out: string[] = [];
  let fence = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const m = /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.push(m[1].replace(/[*_`]/g, ''));
  }
  return out;
}

/** The first line of a soul, for its row ("Calm, numbers first"). */
export function firstLine(text: string, max = 40): string {
  const line = text.replace(/[#*_`>-]/g, ' ').split(/[\n.]/).map((l) => l.replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** What a toolbar button wraps the selection with (or puts at the line's start). */
export type MdTool = 'h' | 'b' | 'i' | 'list' | 'code';

/**
 * The toolbar's edit on a text and its selection: the new text and where the selection lands.
 * Bold, italic and code wrap the selection (or a placeholder); heading and list prefix each line.
 */
export function applyMdTool(text: string, start: number, end: number, tool: MdTool): { text: string; start: number; end: number } {
  if (tool === 'h' || tool === 'list') {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const prefix = tool === 'h' ? '### ' : '- ';
    const block = text.slice(lineStart, end);
    const lines = block.split('\n').map((l) => (l.startsWith(prefix) ? l : prefix + l));
    const next = lines.join('\n');
    return { text: text.slice(0, lineStart) + next + text.slice(end), start: lineStart, end: lineStart + next.length };
  }
  const mark = tool === 'b' ? '**' : tool === 'i' ? '_' : '`';
  const inner = text.slice(start, end) || (tool === 'code' ? 'code' : 'text');
  const next = `${mark}${inner}${mark}`;
  return { text: text.slice(0, start) + next + text.slice(end), start: start + mark.length, end: start + mark.length + inner.length };
}
