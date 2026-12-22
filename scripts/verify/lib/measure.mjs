/**
 * Runtime measurement helpers for the #agents verify scripts.
 *
 * Every function here reads what Chromium PAINTED (computed colours composited over their
 * real backgrounds, client rects, line boxes), never what a stylesheet says. See
 * `pattern-runtime-measurement-verification`: a rule can say 26px and paint 35.
 *
 * Also the one place the scripts learn WHICH build they drive and where they write:
 *   DC_VERIFY_DIST   the `index.js` to run (default `dist/index.js`), relative to the repo.
 *                    The mutation proof points it at `tmp/goal/dist-prefix/index.js`.
 *   DC_VERIFY_PHASE  `before` / `after` / a lane name. Screenshots and scratch vaults are
 *                    keyed by it, so two lanes can run the same suite at once.
 */
import { join, resolve } from 'node:path';
import { namedScratch } from '../../lib/scratch.mjs';

export const PHASE = process.env.DC_VERIFY_PHASE || 'after';

export const distIndex = (repo) => resolve(repo, process.env.DC_VERIFY_DIST || join('dist', 'index.js'));
export const shotsDir = (repo, suite) => join(repo, 'tmp', `verify-${suite}`, PHASE);
/** Scratch vaults and fake HOMEs: under the known run root, removed when the run exits
 *  (scripts/lib/scratch.mjs). Only screenshots and results stay, in `tmp/`. */
export const scratchDir = (name) => namedScratch(`${name}-${PHASE}`);

/**
 * WCAG contrast of an element's text (or a pseudo-element's, e.g. `::placeholder`) against
 * the background actually behind it: every translucent ancestor fill is composited from the
 * first opaque one up, and the text's own alpha and every ancestor `opacity` are applied.
 */
export async function contrast(locator, pseudo = null) {
  return locator.evaluate((el, pseudoSel) => {
    // Chromium serialises colours as `rgb()`, `rgba()` or, for `color-mix()`, `color(srgb …)`.
    const parse = (s) => {
      const nums = (s.match(/-?[\d.]+(?:e-?\d+)?/g) || []).map(Number);
      if (s.startsWith("color(")) return [nums[0] * 255, nums[1] * 255, nums[2] * 255, nums.length > 3 ? nums[3] : 1];
      return [nums[0], nums[1], nums[2], nums.length > 3 ? nums[3] : 1];
    };
    const layers = [];
    let opacity = 1;
    for (let n = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      opacity *= Number(cs.opacity);
      const bg = parse(cs.backgroundColor);
      if (bg[3] > 0) layers.push(bg);
      if (bg[3] >= 1) break;
    }
    let base = [255, 255, 255];
    if (!layers.length || layers[layers.length - 1][3] < 1) {
      const root = parse(getComputedStyle(document.documentElement).backgroundColor);
      if (root[3] >= 1) base = root.slice(0, 3);
    }
    for (let i = layers.length - 1; i >= 0; i--) {
      const [r, g, b, a] = layers[i];
      base = [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)];
    }
    const fg = parse(getComputedStyle(el, pseudoSel).color);
    const a = fg[3] * opacity;
    const ink = [fg[0] * a + base[0] * (1 - a), fg[1] * a + base[1] * (1 - a), fg[2] * a + base[2] * (1 - a)];
    const lum = (c) => {
      const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const l1 = lum(ink);
    const l2 = lum(base);
    return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
  }, pseudo);
}

/**
 * WCAG contrast of a FILLED control: its own background against its own text, the way the
 * control PAINTS. Unlike {@link contrast}, the element's opacity applies to its fill as well
 * as its text (both are composited over the page behind it), and a `filter: brightness()`
 * on the element or an ancestor scales both. That is what a hover state is made of, so a
 * hover measured with `contrast()` would read the resting fill.
 */
export async function fillContrast(locator) {
  return locator.evaluate((el) => {
    const parse = (s) => {
      const nums = (s.match(/-?[\d.]+(?:e-?\d+)?/g) || []).map(Number);
      if (s.startsWith('color(')) return [nums[0] * 255, nums[1] * 255, nums[2] * 255, nums.length > 3 ? nums[3] : 1];
      return [nums[0], nums[1], nums[2], nums.length > 3 ? nums[3] : 1];
    };
    let opacity = 1;
    let bright = 1;
    for (let n = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      opacity *= Number(cs.opacity);
      const m = /brightness\(([\d.]+)\)/.exec(cs.filter || '');
      if (m) bright *= Number(m[1]);
    }
    // The page behind the control: the first opaque ancestor fill above it.
    let page = [255, 255, 255];
    for (let n = el.parentElement; n; n = n.parentElement) {
      const bg = parse(getComputedStyle(n).backgroundColor);
      if (bg[3] >= 1) { page = bg.slice(0, 3); break; }
    }
    const mix = (c, a, under) => [0, 1, 2].map((i) => c[i] * a + under[i] * (1 - a));
    const own = parse(getComputedStyle(el).backgroundColor);
    const fill = mix(own, own[3] * opacity, page);
    const fg = parse(getComputedStyle(el).color);
    const ink = mix(fg, fg[3] * opacity, fill);
    const lit = (c) => c.map((v) => Math.min(255, v * bright));
    const lum = (c) => {
      const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const l1 = lum(lit(ink));
    const l2 = lum(lit(fill));
    return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
  });
}

/**
 * The WORST contrast between a gradient-filled control's text and any colour stop of its
 * `background-image`: a gradient is only as readable as its lightest stop. Falls back to the
 * flat `background-color` when there is no gradient.
 */
export async function minGradientContrast(locator) {
  return locator.evaluate((el) => {
    const parse = (s) => {
      const nums = (s.match(/-?[\d.]+(?:e-?\d+)?/g) || []).map(Number);
      if (s.startsWith('color(')) return [nums[0] * 255, nums[1] * 255, nums[2] * 255];
      return [nums[0], nums[1], nums[2]];
    };
    const cs = getComputedStyle(el);
    const stops = (cs.backgroundImage.match(/(?:rgba?|color)\([^)]*\)/g) || []).map(parse);
    if (!stops.length) stops.push(parse(cs.backgroundColor));
    const fg = parse(cs.color);
    const lum = (c) => {
      const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => { const l1 = lum(a); const l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    return Math.round(Math.min(...stops.map((s) => ratio(fg, s))) * 100) / 100;
  });
}

/** A CSS colour value (a token, a `var()`) as the computed `rgb()` string it resolves to. */
export async function resolveColor(page, value, scopeSel = 'body') {
  return page.evaluate(([v, scope]) => {
    const host = document.querySelector(scope) || document.body;
    const probe = document.createElement('span');
    probe.style.color = v;
    host.appendChild(probe);
    const out = getComputedStyle(probe).color;
    probe.remove();
    return out;
  }, [value, scopeSel]);
}

export async function rect(locator) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  });
}

export function overlapArea(a, b) {
  if (!a || !b) return -1;
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? Math.round(w * h) : 0;
}

/**
 * The tops of the line boxes that PAINT inside an element — text-node ranges, clipped to the
 * element's own box, so lines a clamp hides do not count and a blank line shows up as a gap.
 */
export async function lineTops(locator) {
  return locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const tops = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const q of range.getClientRects()) {
        if (q.width <= 0 || q.height <= 0) continue;
        if (q.bottom <= box.top + 1 || q.top >= box.bottom - 1) continue;
        // Rounded RELATIVE to the block: rounding absolute tops turns a true 20px pitch at a
        // fractional page offset into 21/20, which measured the scroll position, not the text.
        tops.push(Math.round(q.top - box.top));
      }
    }
    tops.sort((a, b) => a - b);
    return tops.filter((t, i) => i === 0 || t - tops[i - 1] > 2);
  });
}

/**
 * The app's own words under `rootSel`: every painted text node plus every title, aria-label
 * and placeholder, with the subtrees in `exclude` (agent-authored prose) left out.
 */
export async function chromeText(page, rootSel, exclude = []) {
  return page.evaluate(([sel, ex]) => {
    const parts = [];
    const skip = ex.join(',');
    for (const root of document.querySelectorAll(sel)) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const p = n.parentElement;
        if (!p || (skip && p.closest(skip)) || !p.getClientRects().length) continue;
        parts.push(n.textContent);
      }
      for (const el of [root, ...root.querySelectorAll('[title],[aria-label],[placeholder]')]) {
        if (skip && el.closest(skip)) continue;
        for (const a of ['title', 'aria-label', 'placeholder']) {
          const v = el.getAttribute(a);
          if (v) parts.push(v);
        }
      }
    }
    return parts.join('\n');
  }, [rootSel, exclude]);
}

/** The lines of `text` that carry an em dash, for evidence. */
export const dashLines = (text) => text.split('\n').filter((l) => l.includes('—')).map((l) => l.trim()).slice(0, 6);

/** The dashboard's theme, set the way the app reads it (`ThemeContext` → `dreamcontext-theme`). */
export async function setTheme(context, theme) {
  await context.addInitScript((t) => { try { localStorage.setItem('dreamcontext-theme', t); } catch { /* private mode */ } }, theme);
}

/**
 * The dispatcher, as `GET /api/automations/dispatcher` reports it — every field the bar
 * reads, healthy by default, so a check mocks exactly the state it is about.
 */
export function dispatcherState(over = {}) {
  return {
    supported: true, platform: 'darwin', installed: true, current: true, bootstrapped: true,
    plistPresent: true, plistCurrent: true, wrapperPresent: true, wrapperCurrent: true, mismatch: false,
    resolvedBin: '/usr/local/bin/dreamcontext', runningBin: '/usr/local/bin/dreamcontext',
    logPath: '/tmp/dispatcher.log', logSizeBytes: 0, projectRegistered: true,
    lastTickStartedAt: null, lastTickCompletedAt: null,
    notifier: { supported: false, present: false, current: false },
    ...over,
  };
}

/** Route the dispatcher read (and optionally its install) on one page to a fixed state. */
export async function mockDispatcher(page, state, { installDelayMs = null } = {}) {
  await page.unroute(/\/api\/automations\/dispatcher(\?|$)/).catch(() => {});
  await page.route(/\/api\/automations\/dispatcher(\?|$)/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ dispatcher: state }) }));
  if (installDelayMs !== null) {
    await page.route(/\/api\/automations\/dispatcher\/install/, async (route) => {
      await new Promise((r) => setTimeout(r, installDelayMs));
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ installed: false, method: 'none', warnings: ['held by the verify script'], notifier: { built: false, reason: null }, dispatcher: state }),
      });
    });
  }
}

// ─── The Elevated UX pass (C1-C13): shared measurements ────────────────────────────────

/** The strong accent as Chromium serialises it (`--color-accent-strong`, #6647f0). */
export const STRONG_RGB = 'rgb(102, 71, 240)';

/**
 * Visible elements under `rootSel` whose FILL is the strong accent: a flat `background-color`
 * or any stop of a `background-image` gradient (`--gradient-brand-strong` ends on it). What
 * "one filled accent per screen" counts.
 */
export async function strongFills(page, rootSel) {
  return page.evaluate(([sel, strong]) => {
    const out = [];
    for (const root of document.querySelectorAll(sel)) {
      for (const el of root.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
        if (cs.backgroundColor === strong || cs.backgroundImage.includes(strong)) {
          out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ').filter(Boolean).join('.')}:${(el.textContent || '').trim().slice(0, 24)}`);
        }
      }
    }
    return out;
  }, [rootSel, STRONG_RGB]);
}

/**
 * The page's type ladder as painted: every text node under `rootSel` that paints (has a
 * client rect wider than 1px, so an `sr-only` heading is skipped), outside the subtrees in
 * `exclude`, grouped by computed font-size and font-weight. `offenders` names the first few
 * nodes whose size or weight is outside the allowed sets.
 */
export async function textLadder(page, rootSel, exclude, allowSizes = ['12px', '14px'], allowWeights = ['400', '600']) {
  return page.evaluate(([sel, ex, sizesOk, weightsOk]) => {
    const skip = ex.join(',');
    const sizes = new Set();
    const weights = new Set();
    const offenders = [];
    for (const root of document.querySelectorAll(sel)) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent.trim()) continue;
        const p = n.parentElement;
        if (!p || (skip && p.closest(skip))) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const painted = [...range.getClientRects()].some((q) => q.width > 1 && q.height > 1);
        if (!painted) continue;
        const cs = getComputedStyle(p);
        if (cs.visibility === 'hidden') continue;
        sizes.add(cs.fontSize);
        weights.add(cs.fontWeight);
        if ((!sizesOk.includes(cs.fontSize) || !weightsOk.includes(cs.fontWeight)) && offenders.length < 8) {
          offenders.push(`${p.tagName.toLowerCase()}.${String(p.className).split(' ').filter(Boolean).join('.')} ${cs.fontSize}/${cs.fontWeight} "${n.textContent.trim().slice(0, 20)}"`);
        }
      }
    }
    return { sizes: [...sizes].sort(), weights: [...weights].sort(), offenders };
  }, [rootSel, exclude, allowSizes, allowWeights]);
}

/** The line pitch of a wrapped block: the gaps between its painted line tops. */
export async function linePitch(locator) {
  const tops = await lineTops(locator);
  return tops.slice(1).map((t, i) => t - tops[i]);
}

/** Rendered widths of every face (agent avatar, "You") under `rootSel`, outside Chat's composer. */
export async function faceWidths(page, rootSel) {
  return page.evaluate((sel) => {
    const out = new Set();
    for (const root of document.querySelectorAll(sel)) {
      for (const el of root.querySelectorAll('.agent-av, .agent-you-av')) {
        if (el.closest('.chat-cmp')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1) continue;
        out.add(Math.round(r.width));
      }
    }
    return [...out].sort((a, b) => a - b);
  }, rootSel);
}

/** The background a box PAINTS: its own fill if opaque, else the first opaque ancestor's. */
export async function effectiveBg(locator) {
  return locator.evaluate((el) => {
    for (let n = el; n; n = n.parentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      const nums = (bg.match(/[\d.]+/g) || []).map(Number);
      const a = nums.length > 3 ? nums[3] : 1;
      if (a >= 1) return bg;
    }
    return getComputedStyle(document.documentElement).backgroundColor;
  });
}

/**
 * Motion under reduced motion: every element under `rootSel` (outside `exclude`) whose
 * computed animation or transition still has a non-zero duration. Empty means the page is
 * still. `animation-name: none` counts as still whatever its duration says.
 */
export async function movingUnder(page, rootSel, exclude = []) {
  return page.evaluate(([sel, ex]) => {
    const skip = ex.join(',');
    // The app's own global reduced-motion reset (styles/global.css) writes 0.01ms, not 0: a
    // duration at or under that is still.
    const secs = (d) => (d.trim().endsWith('ms') ? parseFloat(d) / 1000 : parseFloat(d));
    const nonZero = (v) => v.split(',').some((d) => secs(d) > 0.00001);
    const out = [];
    for (const root of document.querySelectorAll(sel)) {
      for (const el of [root, ...root.querySelectorAll('*')]) {
        if (skip && el.closest(skip)) continue;
        const cs = getComputedStyle(el);
        const anim = cs.animationName !== 'none' && nonZero(cs.animationDuration);
        const trans = cs.transitionProperty !== 'none' && nonZero(cs.transitionDuration);
        if ((anim || trans) && out.length < 10) {
          out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ').filter(Boolean).join('.')} ${anim ? `anim ${cs.animationName} ${cs.animationDuration}` : ''}${trans ? ` trans ${cs.transitionProperty} ${cs.transitionDuration}` : ''}`);
        }
      }
    }
    return out;
  }, [rootSel, exclude]);
}

/** Painted i18n keys (`agents.x.y`) under `rootSel`: a missing catalogue entry renders its key. */
export async function rawKeys(page, rootSel) {
  const text = await chromeText(page, rootSel, []);
  return [...new Set(text.match(/\b(?:agents|scheduler)\.[a-zA-Z]+\.[a-zA-Z.]+\b/g) || [])];
}

/**
 * A no-op since 0.41.14: the on-load "What's New" popup and its manifest were removed, so
 * there is nothing left to hide. Kept so the verify scripts that still call it keep running.
 */
export async function markAnnouncementsSeen(_context, _base) {}

/**
 * Wait until nothing on the page is still animating, so a screenshot shows the settled UI and
 * not an entrance caught mid-flight (the rail's staggered fade-in runs on every page load).
 * An endless animation (a live status dot) never finishes, so only finite ones are waited on.
 */
export async function animationsSettled(page, timeout = 5000) {
  return page.waitForFunction(() => document.getAnimations().every((a) => {
    if (a.playState !== 'running') return true;
    const iterations = a.effect?.getTiming?.().iterations;
    return iterations === Infinity;
  }), null, { timeout }).then(() => true, () => false);
}

/**
 * KNOWN PRODUCT FINDING (reported, not fixed here): the chat surface asks `GET /api/super/first-read`
 * with the owner's key, and a browser that is not the Mac app, or an app's embedded frame, has no key,
 * so the server answers 403 and the browser prints "Failed to load resource ... 403" once per page.
 * A check whose subject is something else must not turn red for it, and must still see every OTHER 403.
 * `const known = knownFirstRead403()`; ask `known.response(r)` for each response (true = swallow it) and
 * `known.console(text)` for each console error (true = it is that 403's own console line).
 * Delete this the day the surface stops asking without a key.
 */
export function knownFirstRead403() {
  let pending = 0;
  return {
    response(r) {
      if (r.status() === 403 && /\/api\/super\/first-read(\?|$)/.test(r.url())) { pending += 1; return true; }
      return false;
    },
    console(text) {
      if (pending > 0 && /status of 403/.test(text)) { pending -= 1; return true; }
      return false;
    },
  };
}

/**
 * The one 403 a verify script may ignore: the Super stage's first-read offer is owner-key only, so
 * a plain browser gets a 403 on exactly /api/super/first-read (lib/super-scratch watchPage allows
 * it too). Matched on the failing request's URL, never on the message: every other 403 is a failure.
 */
export function isFirstRead403(msg) {
  if (!/status of 403/.test(msg.text())) return false;
  try { return new URL(msg.location().url).pathname === '/api/super/first-read'; } catch { return false; }
}
