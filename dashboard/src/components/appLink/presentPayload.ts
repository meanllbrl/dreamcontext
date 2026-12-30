import type { PresentWindowPayload, PresentWindowSlide } from '../../lib/desktop';
import { isValidAppLinkPath } from '../../lib/appLink';
import { boardCardFields } from '../../lib/designShown';

/**
 * A presentation window's payload from its URL (`?present=`), read defensively: a path must be a
 * valid project path, a page an http(s) address, and anything malformed draws nothing. Pure:
 * tests/unit/super-present-window.test.ts.
 */
export function readPresentPayload(raw: string): PresentWindowPayload | null {
  try {
    const p = JSON.parse(raw) as Partial<PresentWindowPayload>;
    if (!p || typeof p.name !== 'string' || !Array.isArray(p.slides)) return null;
    const slides = p.slides.filter((s): s is PresentWindowSlide => !!s && typeof s.id === 'string' && typeof s.title === 'string')
      .map((s) => ({
        id: s.id, title: s.title, label: typeof s.label === 'string' ? s.label : s.title,
        ...(typeof s.path === 'string' && isValidAppLinkPath(s.path) ? { path: s.path } : {}),
        ...(typeof s.href === 'string' && /^https?:\/\//i.test(s.href) ? { href: s.href } : {}),
        ...boardCardFields(s),
      }));
    if (!slides.length) return null;
    return { name: p.name, slides, pair: !!p.pair, at: typeof p.at === 'number' ? Math.max(0, Math.min(slides.length - 1, Math.floor(p.at))) : 0 };
  } catch { return null; }
}
