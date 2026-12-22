/**
 * Which canvas a project web page is drawn on (a Super report card, the file viewer).
 *
 * The host paints the app's theme under every page: `color-scheme`, the kit's body text colour
 * and a transparent body over the card. A page that writes its OWN colours into its stylesheet
 * (`h1 { color: #111 }`, `th { background: #fff }`) only half takes that: in the dark theme its
 * dark headings sat on the dark card, nearly invisible, while its white table heads and callouts
 * stayed white slabs (owner, 2026-11-09, "rapor dark mode problemi"). Each half was right on its
 * own; the mix was unreadable.
 *
 * So a page is either fully themed or fully its own: one that names a literal colour in a
 * stylesheet, and says nothing about dark (`prefers-color-scheme`, a `color-scheme` naming dark),
 * is drawn on a light canvas with the light tokens in BOTH themes, the way it was written and the
 * way its Telegram PDF already prints it. A page on the `dc-` kit alone, or with no CSS, follows
 * the theme. Inline `style=` inside the page is not counted: that is the kit's word for geometry
 * (a bar width, `var(--chart-1)`) and a mockup's self-contained frame; only `<html>`/`<body>`
 * attributes are, since they colour everything. On a kit page (`dc-doc`) the same holds for a
 * stylesheet rule that only reaches the page's own classes (`.mk-tab`): that is a mockup's
 * frame too, so only rules on bare elements, `body`/`:root` or `dc-` classes count there.
 *
 * No React, no CSS imports: importable by root vitest with a `.js` specifier.
 */
import { CHAT_KIT_TOKENS } from '../../../src/lib/telegram/kit-tokens.js';

/** Values that are no colour of the page's own: they defer to the canvas. */
const NOT_A_COLOUR = new Set(['transparent', 'none', 'inherit', 'initial', 'unset', 'revert', 'currentcolor', 'auto']);

/** A literal colour: hex, a colour function, or a CSS named colour word. */
const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|\b(?:white|black|gr[ae]y|silver|whitesmoke|gainsboro|snow|ivory|beige|linen|red|green|blue|navy|teal|maroon|olive|purple|orange|yellow|pink|brown|crimson|darkgr[ae]y|lightgr[ae]y|dimgr[ae]y|slategr[ae]y|darkslategr[ae]y|ghostwhite|aliceblue|floralwhite|mintcream|honeydew|seashell|lavender|lightyellow|lightblue|lightgreen|darkblue|darkred|darkgreen)\b/i;

/** A colour or background declaration and its value, up to `;`, `}` or the end of an attribute. */
const DECL = /(?:^|[\s;{"'])(color|background(?:-color)?)\s*:\s*([^;}"']*)/gi;

function stripVars(value: string): string {
  // `var(--x, #fff)`: the kit always defines the token, so its fallback is never used.
  let out = value;
  for (let i = 0; i < 4 && /var\(/i.test(out); i++) out = out.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/gi, '');
  return out;
}

function namesLiteralColour(css: string): boolean {
  for (const m of css.matchAll(DECL)) {
    const value = stripVars(m[2]).trim().toLowerCase();
    if (!value || NOT_A_COLOUR.has(value)) continue;
    if (LITERAL.test(value)) return true;
  }
  return false;
}

/** A page written on the `dc-` kit: its text and surfaces are the kit's, so they follow the theme. */
const KIT_PAGE = /<[a-z][^>]*\sclass\s*=\s*["']?[^"'>]*\bdc-doc\b/i;

/**
 * A selector that only reaches the page's OWN drawing: a class or id of its own (`.mk-tab.on`,
 * `.tk-ph .wk i`, `#mock`), not a `dc-` class. On a kit page such a rule paints a mockup that
 * carries its own frame (a dark app screen, a light phone), whatever the theme; it does not
 * colour the report's text. A bare element, `body`, `:root`, `*` or a `dc-` class does.
 */
function ownDrawingOnly(selectorList: string): boolean {
  return selectorList.split(',').every((part) => {
    const names = part.match(/[.#]-?[_a-z][\w-]*/gi) ?? [];
    return names.some((n) => !n.startsWith('.dc-'));
  });
}

/** A kit page's stylesheet minus the rules that only paint its own drawing (see above). */
function themedRules(css: string): string {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  for (const m of flat.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (!ownDrawingOnly(m[1].replace(/^[\s\S]*;/, ''))) out.push(`{${m[2]}}`);
  }
  return out.join('\n');
}

/** The page's stylesheet text: every `<style>` (an inlined project stylesheet too) and the
 *  `style=` of `<html>`/`<body>`. */
function pageCss(html: string): string {
  return [styleSheets(html), rootStyles(html)].join('\n');
}

/** Every `<style>`'s text. */
function styleSheets(html: string): string {
  return [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]).join('\n');
}

/** The `style=` of `<html>`/`<body>`: it colours everything, on a kit page too. */
function rootStyles(html: string): string {
  return [...html.matchAll(/<(?:html|body)\b[^>]*\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi)].map((m) => m[2] ?? m[3] ?? '').join('\n');
}

/** True when the page brings its own light-only palette (see the module comment). */
export function pageOwnsPalette(html: string): boolean {
  // Legacy colour attributes colour as much as a stylesheet does.
  if (/<(?:html|body|table|tr|td|th|font)\b[^>]*\s(?:bgcolor|text|color)\s*=/i.test(html)) return !declaresDark(html);
  const css = pageCss(html);
  // A kit report that draws mockups in its own stylesheet stays themed (owner, 2026-12-08: a
  // report with a dark app mockup went white under the dark app).
  if (!namesLiteralColour(KIT_PAGE.test(html) ? `${themedRules(styleSheets(html))}\n${rootStyles(html)}` : css)) return false;
  return !declaresDark(html, css);
}

/** The page says it handles dark itself: a dark media query or a `color-scheme` naming dark. */
function declaresDark(html: string, css = pageCss(html)): boolean {
  if (/prefers-color-scheme\s*:\s*dark/i.test(css)) return true;
  if (/color-scheme\s*:[^;}]*\bdark\b/i.test(css)) return true;
  return /<meta\b[^>]*name\s*=\s*["']?color-scheme["']?[^>]*content\s*=\s*["'][^"']*\bdark\b/i.test(html);
}

/** Painted under a page on its own canvas: opaque, so no card colour shows through anywhere. */
export const OWN_CANVAS_CSS = 'html { background: var(--color-bg); }';

/**
 * The tokens for a page drawn in `scheme` while the app shows `theme`. The same theme: the live
 * ones. A light canvas under the dark app: the live ones (fonts, spacing, reading size) with the
 * light theme's colours over them, the generated values the Telegram PDF prints with, since the
 * app's stylesheet only resolves the theme it is in.
 */
export function pageTokens(live: Record<string, string>, scheme: 'light' | 'dark', theme: 'light' | 'dark'): Record<string, string> {
  if (scheme === theme) return live;
  const out = { ...live };
  for (const [token, value] of Object.entries(CHAT_KIT_TOKENS[scheme])) {
    if (/^--(?:color|chart|shadow)-/.test(token)) out[token] = value;
  }
  return out;
}
