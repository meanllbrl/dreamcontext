/**
 * The orb's walk under the motion clock (task: yükleniyor animasyonu orb, AC2), checked on a live
 * page while an orb is on screen (components/core/Orb.tsx, lib/motionClock.ts):
 *
 *   held     the clock holds it (window.__dcMotionClock.heldAnimationCount() > 0) and it is paused
 *            for the display link (its playState is `paused`: only the clock moves it);
 *   locked   over `ms` (10 s), sampling floor(currentTime / stepMs) mod N on every
 *            requestAnimationFrame, at least 99 % of its changes are exactly +1, ~15 a second;
 *   hidden   with the window hidden (visibilitychange), its frame stands still;
 *   reduced  under prefers-reduced-motion it shows frame 0 (its base style, translateX(0)).
 *
 * `scope` is a Locator or an ElementHandle-like `{ evaluate }` whose root holds the orb; `ok` is
 * the script's reporter.
 */

/** Samples the orb walk inside `root` for `ms`, every animation frame. Runs in the page. */
function sampleInPage([ms]) {
  return new Promise((resolve) => {
    const strip = document.querySelector('.dc-orb-strip');
    const anim = strip?.getAnimations().find((a) => String(a.animationName || '').startsWith('dc-orb-walk'));
    if (!anim) { resolve({ error: 'no orb walk animation on the page' }); return; }
    const fx = anim.effect;
    const easing = fx.getKeyframes()[0]?.easing ?? '';
    const n = Number((/steps\((\d+)/.exec(easing) || [])[1]);
    const dur = Number(fx.getTiming().duration);
    const stepMs = dur / n;
    const frames = [];
    const t0 = performance.now();
    // A remount (the Super's live line becoming its steps line) makes a NEW walk: it runs from
    // its animationstart until the clock holds it (lib/motionClock.ts hold/rehold, ~50 ms + a
    // frame). Each sample notes how long its instance has been seen.
    let cur = null;
    let since = 0;
    let remounts = 0;
    const tick = () => {
      // the same animation (re-found: an unmount would make a new one)
      const a = document.querySelector('.dc-orb-strip')?.getAnimations().find((x) => String(x.animationName || '').startsWith('dc-orb-walk'));
      if (a && a !== cur) { if (cur) remounts += 1; cur = a; since = performance.now(); }
      if (a && a.currentTime != null) frames.push({ t: performance.now() - t0, f: Math.floor(Number(a.currentTime) / stepMs) % n, play: a.playState, age: performance.now() - since });
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
      else resolve({ n, stepMs, easing, name: anim.animationName, frames, remounts, held: window.__dcMotionClock?.heldAnimationCount?.() ?? null });
    };
    requestAnimationFrame(tick);
  });
}

/** How long a new walk may run before the clock has it (rehold 50 ms + a rendering update). */
const HOLD_MS = 250;

export async function checkOrbWalk(page, ok, label, { ms = 10_000 } = {}) {
  const r = await page.evaluate(sampleInPage, [ms]);
  if (r.error) { ok(`${label} orb walk found`, false, r.error); return; }
  ok(`${label} orb walk is held by the motion clock and paused for the display link`,
    (r.held ?? 0) > 0 && r.frames.length > 0 && r.frames.every((s) => s.play === 'paused' || s.age < HOLD_MS),
    `held ${r.held}, remounts ${r.remounts}, playStates ${[...new Set(r.frames.map((s) => s.play))].join(',')}, running past ${HOLD_MS} ms of its instance: ${r.frames.filter((s) => s.play !== 'paused' && s.age >= HOLD_MS).length}`);
  const changes = [];
  for (let i = 1; i < r.frames.length; i++) {
    const d = (r.frames[i].f - r.frames[i - 1].f + r.n) % r.n;
    if (d !== 0) changes.push(d);
  }
  const plusOne = changes.filter((d) => d === 1).length;
  const share = changes.length ? plusOne / changes.length : 0;
  const rate = changes.length / (ms / 1000);
  ok(`${label} orb walk: >= 99 % of frame changes are exactly +1, about 15 a second`,
    changes.length > 0 && share >= 0.99 && rate >= 13.5 && rate <= 15.5,
    `${r.name} ${r.easing}: ${plusOne}/${changes.length} (+1) = ${(share * 100).toFixed(2)} %, ${rate.toFixed(2)} changes/s over ${r.frames.length} rAF samples`);
  return { share, rate, changes: changes.length };
}

/** The frame stands still while the window is hidden (forced through visibilitychange). */
export async function checkOrbHidden(page, ok, label) {
  const frameNow = () => page.evaluate(() => {
    const a = document.querySelector('.dc-orb-strip')?.getAnimations().find((x) => String(x.animationName || '').startsWith('dc-orb-walk'));
    return a ? Number(a.currentTime) : null;
  });
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(300);
  const a = await frameNow();
  await page.waitForTimeout(1200);
  const b = await frameNow();
  const attr = await page.evaluate(() => document.documentElement.dataset.windowHidden);
  await page.evaluate(() => {
    delete document.visibilityState; // back to the prototype getter
    document.dispatchEvent(new Event('visibilitychange'));
  });
  ok(`${label} orb walk stands still in a hidden window`, a !== null && a === b && attr === 'true', `currentTime ${a} -> ${b}, data-window-hidden ${attr}`);
}

/** Under prefers-reduced-motion the orb shows frame 0: the strip at translateX(0). */
export async function checkOrbReduced(page, ok, label) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(600);
  const r = await page.evaluate(() => {
    const strip = document.querySelector('.dc-orb-strip');
    if (!strip) return null;
    const m = new DOMMatrixReadOnly(getComputedStyle(strip).transform === 'none' ? undefined : getComputedStyle(strip).transform);
    return { x: m.m41 };
  });
  await page.emulateMedia({ reducedMotion: null });
  ok(`${label} orb shows frame 0 under reduced motion`, r !== null && Math.abs(r.x) < 0.01, JSON.stringify(r));
}
