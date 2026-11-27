/**
 * The orb: a 20 px dotted globe (searching) or ring (breathing) in the app's violet, shown
 * wherever the reader waits on an agent right now (the chat's working pill and its twins, the
 * Super's "Düşünüyor" line).
 *
 * It costs what the dots it replaced cost: a strip of frames pre-drawn at build time
 * (dashboard/scripts/build-orb-strips.mjs, the thinking-orbs geometry) walked by a CSS
 * `transform` under the motion contract, which lib/motionClock.ts holds and steps one frame per
 * tick (frame-locked: names starting `dc-orb-walk`). No requestAnimationFrame, no timer, no
 * canvas, no state: the walk rests at frame 0, a whole orb, and a hidden window pauses it.
 */
import './Orb.css';
import searchingLight from './orb-searching-light.png';
import searchingDark from './orb-searching-dark.png';
import breathingLight from './orb-breathing-light.png';
import breathingDark from './orb-breathing-dark.png';

export type OrbState = 'searching' | 'breathing';

// Fetch both inks up front: the first theme flip, or opening the notch (dark in both themes),
// then shows a drawn orb instead of an empty frame while its strip loads.
if (typeof Image !== 'undefined') {
  for (const src of [searchingLight, searchingDark, breathingLight, breathingDark]) {
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
  }
}

export function Orb({ state, className }: { state: OrbState; className?: string }) {
  return (
    <span className={className ? `dc-orb ${className}` : 'dc-orb'} aria-hidden="true">
      <span className={`dc-orb-strip dc-orb-strip--${state}`} />
    </span>
  );
}
