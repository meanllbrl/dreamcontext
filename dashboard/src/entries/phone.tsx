/**
 * The phone entry (telefon-kucuk-paket C1, D2, D3): Mac mode's phone surface. It statically
 * reaches only what the phone's first screen draws (the rule is a test:
 * tests/unit/phone-entry-graph.test.ts); a part loads when its screen is used.
 *
 * - The phone layout draws at once; the chat surface and the page shell behind the home load
 *   after the first paint (`<Part defer>`), the chat first.
 * - An open for a chat (a landed link) loads the chat part before the first render, so the chat
 *   is there in the first frame.
 * - Any other layout on this entry (a tablet held upright, a sideways tablet, a computer over the
 *   tunnel) awaits the shell, the chat and the desk chrome before its first render: it never
 *   draws a frame with a hole where a part goes.
 */
import { markBoot } from '../lib/bootMarks';
import { loadPart } from '../lib/parts';
import { phoneLayoutOf } from '../hooks/usePhoneLayout';
import { readIsMobile } from '../hooks/useIsMobile';
import { settleShellModeNow } from '../lib/uxMode';
import { wasOpenedForLink } from '../lib/windowLaunch';
import { boot } from '../boot';

function shortSide(): number {
  const w = typeof window.innerWidth === 'number' ? window.innerWidth : 0;
  const h = typeof window.innerHeight === 'number' ? window.innerHeight : 0;
  return w > 0 && h > 0 ? Math.min(w, h) : 0;
}

/** The layout the first render will draw, from the same synchronous readers its hooks start from. */
export function bootLayout(): ReturnType<typeof phoneLayoutOf> {
  return phoneLayoutOf({ isMobile: readIsMobile(), newShell: settleShellModeNow() === 'new', shortSide: shortSide() });
}

export function start(): Promise<void> {
  markBoot('dc:boot');
  const layout = bootLayout();
  if (layout !== 'phone') {
    return boot(() => Promise.all([loadPart('shell'), loadPart('chat'), loadPart('deskChrome')]));
  }
  if (wasOpenedForLink()) return boot(() => loadPart('chat'));
  return boot();
}
