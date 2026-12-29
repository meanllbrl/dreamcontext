/**
 * The shared primitives behind every place this app draws HTML it did not write: the Lab's
 * script-authored card body (`components/lab/labHtmlKit.ts`) and the Chat view's
 * agent-authored `dream-html` block (`components/sleepy/chat/chatHtmlKit.ts`).
 *
 * WHY THIS FILE EXISTS: both surfaces run untrusted-authored markup, and both are safe for
 * exactly the same reason — a sandbox grant with no same-origin, plus a srcdoc CSP that
 * forbids every fetch. Those two constants are the whole security argument. Kept in one
 * module so a change to either reaches BOTH surfaces; duplicated, a hardening fix would
 * silently land on one and not the other.
 *
 * SECURITY MODEL (pinned by tests/unit/lab-html-body.test.ts + tests/unit/chat-html.test.ts,
 * and proven at runtime in scripts/verify/):
 *   • `sandbox="allow-scripts"` and NOTHING ELSE. Granting `allow-same-origin` alongside
 *     `allow-scripts` would let the frame reach into the parent document and remove its own
 *     sandbox attribute — the two grants together are equivalent to no sandbox at all.
 *   • srcdoc CSP `default-src 'none'` — no fetch, no XHR, no beacon, no remote image, no
 *     remote font, no stylesheet. `style-src`/`script-src 'unsafe-inline'` are what make the
 *     body drawable and interactive at all, and `font-src data:` lets the reading face ride
 *     INSIDE the document. None of the three reaches the network: a `data:` URL contacts no
 *     host, so the frame still issues zero requests by any route.
 *   • Therefore the markup is NOT sanitized, and must not be: the sandbox is the boundary,
 *     not a filter. A `<script>` in the body can animate, compute and respond to clicks
 *     against data already embedded in the document, and can do nothing else.
 *
 * No React, no CSS imports, no `api/client` — this module must stay importable by root
 * vitest with a `.js` specifier.
 */

/**
 * The CSP embedded as the FIRST element of every srcdoc.
 *
 * `font-src data:` and `img-src data:` are the only allowances beyond drawing, and NEITHER
 * is a network grant: a `data:` URL resolves inside the document, contacts no host, and
 * issues no request. `font-src` exists because the app's reading face could not otherwise
 * cross the frame boundary — the block fell back to system-ui while the transcript around
 * it rendered in Inter, a measured 10% difference in the same string at the same size (F5,
 * 2026-09-02). `img-src` exists because a picture could not cross it either: under
 * `default-src 'none'` an `<img>` is blocked even when its bytes are already IN the
 * document, so an authored block or a Lab app could reason about a screen it was unable to
 * SHOW (measured 2026-09-15 — a funnel step's own screenshot, inlined, rendered as a broken
 * image). The bytes ride in the document, which is the same property that lets an exported
 * block render offline.
 *
 * What it deliberately does NOT say is `font-src https:`, `img-src https:`, `img-src blob:`
 * or a host allow-list. Any of those would turn "this frame cannot reach the network" into
 * "this frame cannot reach the network except…", and the whole security argument for not
 * sanitizing the markup is that there is no exception. `data:` is the exception-shaped thing
 * that is not one: it is the document quoting itself.
 */
import { SANDBOX_FONT_CSS } from './sandboxFont.js';
import { FRAME_NO_PAGE_PINCH } from './noPagePinch.js';

export const SANDBOX_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; " +
  "font-src data:; img-src data:";

/** Marks the host's own `<style>` tags: any other is the page's CSS (lib/pageDefaultCss.ts). */
export const HOST_STYLE_ATTR = 'data-dc-host';

/** The sandbox grant — scripts yes, same-origin NEVER (that would void the CSP). */
export const SANDBOX_GRANT = 'allow-scripts';

/**
 * The permissions-policy grant — EMPTY, denying every powerful device feature to authored
 * markup: microphone, camera, geolocation, display-capture, the lot.
 *
 * WHY AN EMPTY STRING IS THE VALUE. `allow` is a permissions ALLOW-LIST, and an iframe
 * carrying `allow=""` grants nothing. Omitting the attribute is NOT the same thing: a
 * same-origin child (which `srcdoc` is, in the ways that matter here) inherits the parent's
 * permission state by default, so "we never wrote `allow`" reads as "whatever the app has".
 *
 * WHY IT EXISTS AT ALL, given the sandbox and the CSP. Neither covers device permissions.
 * `sandbox="allow-scripts"` governs origin, navigation, forms and popups; `SANDBOX_CSP`
 * governs FETCHES — `default-src 'none'` stops the frame reaching the network and says
 * nothing about `getUserMedia`. Between them there was an uncovered class, and one member of
 * it is the microphone.
 *
 * WHY IT IS NOT THEORETICAL. wry 0.55.1 grants WKWebView media capture unconditionally,
 * discarding the requesting origin and frame (`wry_web_view_ui_delegate.rs:126-137` →
 * `WKPermissionDecision::Grant`), and the desktop app is non-sandboxed. So the moment one
 * legitimate push-to-talk satisfies the process-wide TCC prompt, there is nothing BELOW this
 * attribute — not in macOS, not in WebKit — that tells the composer's mic button apart from
 * a `getUserMedia` call inside markup an agent wrote. This attribute is the boundary.
 *
 * WHY THE CONSTANT IS NOT THE CONTROL. `sandbox` and `allow` are INDEPENDENT attributes:
 * defining this changes nothing until every JSX site that draws authored HTML spells it out.
 * There are three, and the two Lab ones matter MORE rather than less — a Lab script's output
 * renders automatically every session, with no attention-drawing moment like pressing a mic
 * button. `tests/unit/chat-html.test.ts` and `tests/unit/lab-html-body.test.ts` read the
 * component sources and pin all three, because a constant nobody uses is the exact failure
 * this note exists to prevent.
 */
export const SANDBOX_ALLOW = '';

export { SANDBOX_FONT_CSS } from './sandboxFont.js';

/**
 * Read the current computed value of every named token off the live document.
 *
 * CSS custom properties do NOT cross the iframe document boundary, so a srcdoc that merely
 * says `var(--color-text)` resolves to nothing. Every surface therefore inlines the CURRENT
 * theme's resolved values into the srcdoc's `:root` and rebuilds when the theme flips.
 */
export function resolveTokens(tokens: readonly string[]): Record<string, string> {
  const styles = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const token of tokens) {
    const value = styles.getPropertyValue(token).trim();
    if (value) out[token] = value;
  }
  return out;
}

/**
 * `hostScriptsOnly`: no press or key takes the frame to another page, whatever element carries the
 * address. So EVERY press loses the browser's own answer, with no exception to get wrong, and the few
 * answers that stay inside the page are given here by hand: a `#` link, a fold, a label, a tick box.
 * The browser's own menu ("Open Link") does not open either.
 */
const STAY = `<style>a, area, [href] { -webkit-touch-callout: none !important; }</style><script>(function () {
  function near(e, s) { return e.target && e.target.closest ? e.target.closest(s) : null; }
  function down(href) {
    var id = href.slice(1);
    try { id = decodeURIComponent(id); } catch (err) { /* keep it raw */ }
    var el = id ? document.getElementById(id) || document.getElementsByName(id)[0] : null;
    if (el) el.scrollIntoView(); else if (!id || id === 'top') window.scrollTo(0, 0);
  }
  window.addEventListener('click', function (e) {
    e.preventDefault();
    var t = near(e, 'a, area, button, input, select, textarea, summary, label');
    if (!t) return;
    if (t.localName === 'a' || t.localName === 'area') {
      var href = t.getAttribute('href') || t.getAttribute('xlink:href') || '';
      if (href[0] === '#') down(href);
    } else if (t.localName === 'input' && (t.type === 'checkbox' || t.type === 'radio')) {
      // The browser has ticked it already and takes that back after this event.
      var on = t.checked;
      setTimeout(function () { t.checked = on; }, 0);
    } else if (t.localName === 'label' && t.control) {
      t.control.focus();
      t.control.click();
    } else if (t.localName === 'summary' && t.parentNode && t.parentNode.localName === 'details') {
      t.parentNode.open = !t.parentNode.open;
    }
  }, true);
  window.addEventListener('auxclick', function (e) { e.preventDefault(); }, true);
  window.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);
})();</script>`;

/** What the parser would act on by itself, made unknown to it: a refresh, another base for the page's
 *  addresses, and a shadow root (where a link hides from the page). Whole names only: an SVG's
 *  `<metadata>` is not a refresh, and renamed it would swallow every shape after it. */
const inertMarkup = (html: string): string => html.replace(/<(meta|base)(?=[\s/>])/gi, '<x-$1').replace(/shadowrootmode/gi, 'x-$&');

function newNonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What a page with `hostScriptsOnly` is made of: the CSP that runs only the host's scripts, the mark
 *  each of those carries, the author's markup with nothing the parser acts on, and the guard on presses. */
export function hostScriptsOnly(html: string): { csp: string; own: (script: string) => string; html: string; stay: string } {
  const nonce = newNonce();
  const own = (script: string) => script.replace('<script>', `<script nonce="${nonce}">`);
  return {
    csp: `${SANDBOX_CSP.replace("script-src 'unsafe-inline'", `script-src 'nonce-${nonce}'`).replace(/;\s*$/, '')}; form-action 'none'`,
    own,
    html: inertMarkup(html),
    stay: own(STAY),
  };
}

export interface SandboxSrcdocInput {
  /**
   * No script of the author's runs, tag, handler or `javascript:` link; the host's own do (they carry
   * the nonce the CSP asks for). For markup nobody here asked an agent for: a Threads post.
   */
  hostScriptsOnly?: boolean;
  /** The author's markup — dropped in verbatim. The sandbox is the boundary. */
  html: string;
  /** The surface's class kit, embedded after the resolved tokens. */
  css: string;
  /** Resolved design-token values (see {@link resolveTokens}). */
  tokens: Record<string, string>;
  /**
   * MUST match the embedding page's theme. On a mismatch Chromium paints an opaque white
   * canvas behind the transparent iframe body, which under the dark theme reads as a white
   * slab with near-white text on it (found the hard way, 2026-08-25).
   */
  scheme?: 'light' | 'dark';
  /** Optional per-vault brand CSS, appended AFTER `css` so it can override it. */
  overrideCss?: string;
  /**
   * Optional inline script for the surface itself (e.g. Chat's height bridge), placed in
   * the HEAD — before a single byte of the author's markup is parsed.
   *
   * HEAD, and not the end of the body, IS the point of this field. A script below the body
   * is at the mercy of the markup above it: an author who writes `<\/script>` inside their
   * own inline script — the reflex from inlining JS into a page — never closes that element,
   * and the parser swallows everything after it, this script included. Chat lost its height
   * bridge exactly that way, and a frame whose bridge never runs sits at its floor for the
   * rest of the session.
   *
   * It therefore runs with NO `document.body`: anything touching the body must wait for
   * `DOMContentLoaded`, which fires even when the parser had to close an unclosed element.
   */
  headScript?: string;
}

/**
 * The complete srcdoc: CSP meta FIRST, then the resolved tokens, then the kit, then any
 * brand override, then the body.
 *
 * Order is load-bearing in three places. The CSP must precede anything that could fetch, or a
 * parser that has already seen a resource declaration has already lost. The override must
 * follow the kit, because "later wins" is the entire mechanism by which a brand restyles the
 * kit without forking it. And the surface's own script must precede the body, or the author's
 * markup can swallow it (see {@link SandboxSrcdocInput.headScript}).
 */
/** The document's theme rule, which {@link THEME_BRIDGE} finds by how it starts. */
function hostRootRule(tokens: Record<string, string>, scheme: 'light' | 'dark'): string {
  const rootVars = Object.entries(tokens).map(([token, value]) => `${token}: ${value};`).join(' ');
  return `:root { color-scheme: ${scheme}; ${rootVars} }`;
}

const THEME_KEY = '__dcFrameTheme';

/** Takes a new theme in place: a srcdoc rebuilt for it would reload the page and lose its scroll. */
export const THEME_BRIDGE = `(function () {
  window.addEventListener('message', function (e) {
    var rule = e.source === parent && e.data ? e.data['${THEME_KEY}'] : null;
    if (typeof rule !== 'string') return;
    var host = document.querySelectorAll('style[${HOST_STYLE_ATTR}]');
    for (var i = 0; i < host.length; i++) {
      if (host[i].textContent.indexOf(':root { color-scheme:') === 0) { host[i].textContent = rule; return; }
    }
  });
})();`;

/** A folded stage is `display: none`: the frame loses its layout and the engine clamps the scroll.
 *  The last position it held with a layout comes back with the layout. */
export const SCROLL_KEEP_BRIDGE = `(function () {
  var y = 0;
  window.addEventListener('scroll', function () { if (window.innerHeight > 0) y = window.scrollY; });
  window.addEventListener('resize', function () { if (window.innerHeight > 0 && Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y); });
})();`;

/** The message {@link THEME_BRIDGE} answers. */
export function themeMessage(tokens: Record<string, string>, scheme: 'light' | 'dark'): Record<string, string> {
  return { [THEME_KEY]: hostRootRule(tokens, scheme) };
}

/**
 * The frame's own address as its base, so `#slide-3` means THIS document.
 *
 * WHY. A srcdoc document's URL is `about:srcdoc`, but its BASE is the embedding page's, so a
 * relative fragment resolved to the app's own address (`http://…/#3`, `about:blank#3` in a
 * bare harness). Two things broke on it (owner video, 2026-11-28, a deck whose Next moved only
 * its counter): `history.replaceState(null, '', '#3')` threw (the target is another origin's
 * URL in a null-origin document, Chromium and WebKit both), which stopped the deck's step
 * function half way; and a click on `<a href="#slide-3">` navigated the frame away, which the
 * reader reports as "tried to open another web page". With this base both stay in the
 * document: a fragment change, a scroll, a `hashchange`. It grants nothing: the CSP has no
 * `base-uri` to widen, every other relative URL was already dead under `default-src 'none'`,
 * and the host's bridges read `getAttribute('href')`, never the resolved property.
 *
 * A script, not a bare `<base>` tag: the Telegram builders serve this same document as a real
 * `http://` page (src/server/telegram/page-shot.ts reports its height with
 * `location.replace(location.pathname + …)`), where an `about:srcdoc` base would break every
 * relative URL. Only a document that IS a srcdoc gets it (with or without a fragment: a deck
 * that reloads at `about:srcdoc#3` keeps it).
 *
 * AN IN-PAGE LINK IS TAKEN OVER, not followed. WebKit (the desktop app's engine) fires the
 * iframe element's `load` again for every fragment navigation, even one inside the document,
 * and every host surface reads a second `load` as the page leaving (DocumentReader, FrameViewer
 * and HtmlWidget: "tried to open another web page"). So a plain click on `<a href="#x">` that no
 * author handler claimed becomes what a fragment navigation does, minus the load: the address
 * moves (`history.replaceState`: no load in either engine, and no entry in the app's own
 * history, so a Back press never lands on the frame and reloads it), the target scrolls into
 * view and `hashchange` fires. What it cannot do is move CSS `:target`. A script that assigns
 * `location.hash` itself still navigates; `history.replaceState` is the way the draw skill names.
 */
export const SRCDOC_BASE = `<script>(function () {
  if (location.href.split('#')[0] !== 'about:srcdoc') return;
  var b = document.createElement('base'); b.href = 'about:srcdoc'; document.head.appendChild(b);
  window.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    var href = a ? a.getAttribute('href') || '' : '';
    if (href.charAt(0) !== '#' || a.hasAttribute('download')) return;
    e.preventDefault();
    var before = location.href;
    if (href !== location.hash) { try { history.replaceState(history.state, '', href); } catch (err) { return; } }
    var id = href.slice(1);
    try { id = decodeURIComponent(id); } catch (err) { /* keep it raw */ }
    var el = id ? document.getElementById(id) || document.getElementsByName(id)[0] : null;
    if (el) el.scrollIntoView(); else if (!id || id === 'top') window.scrollTo(0, 0);
    if (location.href !== before) window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: before, newURL: location.href }));
  });
})();</script>`;

/**
 * A copy of the chat kit an author pasted into a page, from its header comment to its last
 * rule, inside one `<style>` (the span never crosses a `<style>` or `</style>` tag, so a quoted header line cannot
 * take the author's markup with it). The host already puts the CURRENT kit in every chat-kit
 * frame, so the copy is a second, frozen kit whose old rules outrank the live fixes (the deck
 * above kept a `display: flex` slide rule the kit had since dropped). Only that span goes; the
 * author's own CSS around it stays. Pinned to the kit's first and last lines by
 * `tests/unit/sandbox-deck.test.ts`.
 */
export const KIT_COPY_PATTERN = /\/\*\*\s*\n \* chat-html-kit\.css — the class kit(?:(?!<\/?style)[\s\S])*?@media \(prefers-reduced-motion: reduce\) \{\s*\* \{ animation-duration: 0\.01ms !important; transition-duration: 0\.01ms !important; \}\s*\}/g;

/** The author's markup without a pasted copy of the kit ({@link KIT_COPY_PATTERN}). Only when
 *  the frame's own kit is the chat kit: a Lab frame has no live copy to stand in for it. */
export function withoutKitCopy(html: string, css: string): string {
  return html.includes('chat-html-kit.css') && css.includes('chat-html-kit.css') ? html.replace(KIT_COPY_PATTERN, '') : html;
}

export function buildSandboxSrcdoc(input: SandboxSrcdocInput): string {
  const { css, tokens, scheme = 'light', overrideCss, headScript } = input;
  const kitless = withoutKitCopy(input.html, css);
  const held = input.hostScriptsOnly ? hostScriptsOnly(kitless) : null;
  const html = held?.html ?? kitless;
  const own = held?.own ?? ((script: string) => script);

  const parts = [
    '<!doctype html><html><head>',
    `<meta http-equiv="Content-Security-Policy" content="${held?.csp ?? SANDBOX_CSP}">`,
    '<meta charset="utf-8">',
    own(SRCDOC_BASE),
    // The face BEFORE the tokens that name it: `--font-family` resolves to a stack starting
    // with 'Inter', and inside this frame that name means nothing unless the @font-face is
    // already declared. See lib/sandboxFont.ts for why it has to travel in the document.
    `<style ${HOST_STYLE_ATTR}>${SANDBOX_FONT_CSS}</style>`,
    `<style ${HOST_STYLE_ATTR}>${hostRootRule(tokens, scheme)}</style>`,
    `<style ${HOST_STYLE_ATTR}>${css}</style>`,
  ];
  if (overrideCss) parts.push(`<style ${HOST_STYLE_ATTR}>${overrideCss}</style>`);
  // A touch phone: two fingers in the frame never zoom the page around it (lib/noPagePinch.ts).
  parts.push(own(`<script>${FRAME_NO_PAGE_PINCH}</script>`));
  if (headScript) parts.push(own(`<script>${headScript}</script>`));
  if (held) parts.push(held.stay);
  parts.push('</head><body>', html);
  parts.push('</body></html>');
  return parts.join('\n');
}
