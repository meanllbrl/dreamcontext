/**
 * The phone app's opening screen, static half: iOS paints one launch image of the home-screen app
 * before any script runs, picked by the device's size and colour scheme from `<link
 * rel="apple-touch-startup-image" media=…>` tags. Each image is the splash's own backdrop with no
 * logo (the clip's first frame is a dark field with a few specks), so it hands over to the
 * animation (dashboard/index.html, `#dc-splash`) with no jump. The PNGs are drawn by
 * `scripts/gen-phone-splash.mjs`; the backdrop colours live in `SPLASH_BACKDROP` below and are
 * mirrored by the page's CSS (tests/unit/phone-splash.test.ts keeps them equal).
 */

/** CSS points (width x height) and pixel ratio of the portrait iPhones still in use. */
export const PHONE_SPLASH_SIZES: ReadonlyArray<{ w: number; h: number; dpr: number }> = [
  { w: 440, h: 956, dpr: 3 }, // 16 Pro Max
  { w: 402, h: 874, dpr: 3 }, // 16 Pro
  { w: 430, h: 932, dpr: 3 }, // 15/16 Plus, 15/14 Pro Max
  { w: 393, h: 852, dpr: 3 }, // 15/16, 15 Pro, 14 Pro
  { w: 428, h: 926, dpr: 3 }, // 14 Plus, 13/12 Pro Max
  { w: 390, h: 844, dpr: 3 }, // 14, 13, 12 (+ Pro)
  { w: 414, h: 896, dpr: 3 }, // 11 Pro Max, XS Max
  { w: 375, h: 812, dpr: 3 }, // X, XS, 11 Pro, 13/12 mini
  { w: 414, h: 896, dpr: 2 }, // 11, XR
];

/** The clip's own radial field (desktop splash.html: 75% x 85% of a 16:9 frame) in the phone stage's units: the clip is shown 140vw wide, so the field is 105vw x 66.9vw and the backdrop continues the video with no seam. */
export const SPLASH_BACKDROP = {
  dark: 'radial-gradient(ellipse 105vw 66.9vw at 50% 50%, #1b1530 0%, #110e1c 52%, #09080f 100%)',
  light: 'radial-gradient(ellipse 105vw 66.9vw at 50% 50%, #ffffff 0%, #f6f4fd 50%, #e9e5f6 100%)',
} as const;

export type SplashScheme = keyof typeof SPLASH_BACKDROP;

export function launchImageFile(scheme: SplashScheme, s: { w: number; h: number; dpr: number }): string {
  return `launch-${scheme}-${s.w * s.dpr}x${s.h * s.dpr}.png`;
}

/** The `<link>` tags of every launch image, one per size and scheme. */
export function splashLaunchLinks(): string {
  const out: string[] = [];
  for (const scheme of ['dark', 'light'] as const) {
    for (const s of PHONE_SPLASH_SIZES) {
      const media = `(device-width: ${s.w}px) and (device-height: ${s.h}px) and (-webkit-device-pixel-ratio: ${s.dpr}) and (orientation: portrait) and (prefers-color-scheme: ${scheme})`;
      out.push(`<link rel="apple-touch-startup-image" media="${media}" href="/splash/${launchImageFile(scheme, s)}">`);
    }
  }
  return out.join('\n');
}
