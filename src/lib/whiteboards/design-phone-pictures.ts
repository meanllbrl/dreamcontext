/**
 * A design card as Telegram gets it (plan tasarimi-dogru-ac C11): one picture per screen of the
 * card, a changed screen as ONE picture with its earlier look beside it. Drawn by the headless page
 * that draws Studio's covers, from the same pages (`designCardPage`).
 */
import type { BoardPicture } from './board-export.js';
import { shootDesignCovers, type CoverRequest } from './board-shots.js';
import { designCardPage } from './design-pages.js';
import { flowOfBoard, flowScreensOf } from './design-changes.js';
import type { DesignShown } from './design-shown.js';
import { designDocument, escapeHtml, type DesignPage } from './design.js';

/** An album takes ten. */
export const MAX_PHONE_SCREENS = 10;
const GAP = 24;
const HEAD = 48;
/** The longest side Telegram keeps of a photo. */
const PHOTO_MAX = 2560;

const WORDS = { tr: { before: 'Önce', after: 'Sonra' }, en: { before: 'Before', after: 'After' } };

interface Drawn { html: string; width: number; height: number }

/** Two pages under their words, side by side on one page. */
export function besidePage(before: Drawn, after: Drawn, words: { before: string; after: string }): Drawn {
  const height = Math.max(before.height, after.height);
  const one = (p: Drawn, word: string) => `<figure><figcaption>${escapeHtml(word)}</figcaption><iframe srcdoc="${escapeHtml(p.html)}" width="${p.width}" height="${p.height}"></iframe></figure>`;
  return {
    width: before.width + after.width + 3 * GAP,
    height: height + HEAD + GAP,
    html: `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:0 ${GAP}px;display:flex;gap:${GAP}px;background:#e9e9ec;color:#1c1c1f;font:600 20px/${HEAD}px system-ui,-apple-system,sans-serif}figure{margin:0}figcaption{text-align:center}iframe{display:block;border:0;background:#fff}</style>${one(before, words.before)}${one(after, words.after)}`,
  };
}

/** Null when the design is gone or nothing could be drawn: the caller falls back to its text line. */
export async function designPhonePictures(root: string, slug: string, screens: readonly DesignShown[], lang: 'tr' | 'en' = 'en', shoot: typeof shootDesignCovers = shootDesignCovers): Promise<BoardPicture[] | null> {
  try {
    const flow = await flowOfBoard(root, slug);
    if (!flow) return null;
    const have = flowScreensOf(flow);
    const pages: { label: string; page: CoverRequest }[] = [];
    for (const s of screens.slice(0, MAX_PHONE_SCREENS)) {
      const screen = have.find((x) => x.key === s.key);
      const cards = (s.size && s.size !== 'phone' && screen?.devices?.[s.size]?.cards) || screen?.cards;
      const card = cards?.find((c) => c.theme !== 'dark') ?? cards?.[0];
      if (!screen || !card) continue;
      const draw = (version?: number): Drawn | null => {
        const p = designCardPage(root, slug, card.id, version);
        return p && { html: designDocument(p as unknown as DesignPage), width: p.size?.[0] ?? card.w, height: p.size?.[1] ?? card.h };
      };
      const after = draw();
      if (!after) continue;
      let before: Drawn | null = null;
      // A version that is gone leaves the screen alone, not the whole card.
      if (s.from !== null) try { before = draw(s.from); } catch { before = null; }
      const page = before ? besidePage(before, after, WORDS[lang]) : after;
      const scale = Math.min(2, PHOTO_MAX / Math.max(page.width, page.height));
      pages.push({ label: screen.title ?? screen.key, page: { ...page, outWidth: Math.round(page.width * scale) } });
    }
    if (!pages.length) return null;
    const shots = await shoot(pages.map((p) => p.page), { png: true });
    const out = shots.flatMap((png, i) => (png ? [{ png, label: pages[i].label }] : []));
    return out.length ? out : null;
  } catch (err) {
    process.stderr.write(`[telegram] design ${slug} not drawn as pictures: ${err instanceof Error ? err.message : String(err)}\n`);
    return null;
  }
}
