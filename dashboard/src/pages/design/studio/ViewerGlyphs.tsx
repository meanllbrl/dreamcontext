/** The viewer toolbar's icons: one 16px line style, so the icon buttons read as one family. */
import type { ReactNode } from 'react';

function G({ children }: { children: ReactNode }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">{children}</svg>;
}

/** Render = save the video out: an arrow into a tray. */
export const DownloadGlyph = () => <G><path d="M8 2v8M5 7l3 3 3-3M2.5 13h11" /></G>;
/** Show in Finder: a folder. */
export const FolderGlyph = () => <G><path d="M1.75 4.25A1.25 1.25 0 013 3h3l1.5 1.75H13A1.25 1.25 0 0114.25 6v6A1.25 1.25 0 0113 13.25H3A1.25 1.25 0 011.75 12z" /></G>;
/** The comments column: a window with a right rail. */
export const SidePanelGlyph = () => <G><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M10 3v10" /></G>;
/** The edit bar handle: a chevron that points where the bar goes. */
export const ChevronGlyph = ({ up }: { up: boolean }) => <G><path d={up ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'} /></G>;
/** A render in progress. */
export const SpinnerGlyph = () => <svg className="std-spin" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden focusable="false"><path d="M8 2a6 6 0 106 6" /></svg>;
