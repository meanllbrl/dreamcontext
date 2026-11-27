/**
 * The orb: a 20 px comet ring in the app's working green, shown wherever the reader waits on an
 * agent right now (the chat's working pill and its twins, the Super's "Düşünüyor" line, the Today
 * rows and tab title).
 *
 * It costs what the dots it replaced cost: a strip of 18 frames pre-drawn at build time
 * (dashboard/scripts/build-orb-strips.mjs), painted in the status green read from tokens.css (a
 * picture cannot follow a token, so a test ties the two), walked by a CSS `transform` under the
 * motion contract, which lib/motionClock.ts holds and steps one frame per tick (frame-locked: the
 * name starts `dc-orb-walk`). No requestAnimationFrame, no timer, no canvas, no state: the walk
 * rests at frame 0, a head with its tail, and a hidden window pauses it.
 */
import './Orb.css';
import cometLight from './orb-comet-light.png';
import cometDark from './orb-comet-dark.png';

// Fetch both inks up front: the first theme flip, or opening the notch (dark in both themes),
// then shows a drawn orb instead of an empty frame while its strip loads.
if (typeof Image !== 'undefined') {
  for (const src of [cometLight, cometDark]) {
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
  }
}

export function Orb({ className }: { className?: string }) {
  return (
    <span className={className ? `dc-orb ${className}` : 'dc-orb'} aria-hidden="true">
      <span className="dc-orb-strip" />
    </span>
  );
}
