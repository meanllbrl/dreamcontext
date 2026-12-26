/**
 * What one Super stage card becomes in Telegram (plan L2, S1, S2, T1-T5, Q1-Q3, N1).
 *
 * Pictures in v1, only when the caller allows pictures (L1/N3: a Telegram turn or streaming, and
 * no secret card pending in that chat):
 *   - image / video / pdf → the file itself, through the H outbound classifier (fd read);
 *   - insight → `render_card` (window clone, server seal; html/v1 frames rebuilt from the lab
 *     cache) when a renderer is wired, else its title;
 *   - a `web` card on a project file: `.html/.htm` → ONE PDF document of the page as the stage
 *     draws it (`page-pdf.ts`, bytes read through H; owner 2026-11-09), with the page's OWN
 *     pictures and stylesheets written in exactly as the Mac card writes them (`pageWithOwnAssets`);
 *     a picture or PDF → the
 *     file; anything else, or a page that could not be printed → "Mac'te açık".
 *   - whiteboard → its phone pictures (`whiteboard export --split tags`) when a renderer is
 *     wired, else its text line (2026-12-01); a design's card is its own screens, one picture
 *     each, a changed one as before and after (plan tasarimi-dogru-ac C11);
 * Text in v1: board, task, knowledge, agenda, team, chat, member, app/v1 insights,
 * and web / live browser (a public https page as a link line, never a picture).
 */
import { both } from '../../lib/telegram/both.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { REFUSAL_WHY, readOutbound, type ClassifyOptions, type OutboundRefusal } from '../../lib/telegram/files.js';
import { cleanTitle, webCardLine } from '../../lib/telegram/urls.js';
import { validateSuperWebUrl } from '../../lib/super/web-url.js';
import { readWhiteboard } from '../../lib/whiteboards/store.js';
import { widgetPayloadOf } from '../../lib/whiteboards/widgets.js';
import type { SuperContainer } from '../../lib/super/types.js';
import type { DesignShown } from '../../lib/whiteboards/design-shown.js';
import type { UploadFile } from '../../lib/telegram/transport.js';
import { findLocalAssets, inlineLocalAssets, MAX_ASSET_BYTES, MAX_TOTAL_BYTES } from '../../lib/telegram/html-local-assets.js';
import { renderPagePdf, type PagePdfRenderer } from './page-pdf.js';
import { TG_UPLOAD_MAX_BYTES } from '../../lib/telegram/contract.js';
import { pictureTitle, pngFile, type MediaItem, type Snapshotter } from './pictures.js';

export type CardOut =
  | { kind: 'media'; items: MediaItem[]; title: string }
  | { kind: 'text'; line: string; title: string; button?: { text: string; url: string } };

export interface CardContext {
  /** The owner's language (`langOf`). */
  lang: RoomLang;
  contextRoot: string;
  /** The Super chat whose window renders pictures. */
  sessionId: string;
  /** L1/N3 and "no picture while a secret card is pending". */
  pictures: boolean;
  tunnelHost?: string | null;
  snapshot: Snapshotter;
  /** `render_card` for an insight container → PNG slices, or null (text). */
  renderInsight?: (containerId: string) => Promise<Buffer[] | null>;
  /** A whiteboard → its phone pictures (`whiteboard export --split tags`), or null (text).
   *  Unwired (tests) = the text line. */
  renderWhiteboard?: (contextRoot: string, slug: string, screens?: readonly DesignShown[], lang?: RoomLang) => Promise<{ png: Buffer; label: string }[] | null>;
  isGitIgnored?: ClassifyOptions['isGitIgnored'];
  /** Media-only roots outside the project (`media-roots.ts` `superMediaRoots`): a picture the
   *  Super shows from a child's worktree, a linked repo or the temp folder. */
  mediaRoots?: readonly string[];
  /** A project HTML page → PDF bytes or null (text). Defaults to headless Chromium. */
  renderPdf?: PagePdfRenderer;
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const CONTENT_TYPE: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf',
};
const KIND_WORD = both<Record<string, string>>({
  tr: {
    task: 'Görev', knowledge: 'Bilgi', agenda: 'Gündem', team: 'Ekip işi', chat: 'Sohbet', member: 'Üye',
    insight: 'Insight', board: 'Pano', whiteboard: 'Whiteboard', image: 'Resim', pdf: 'PDF', video: 'Video', web: 'Sayfa', browser: 'Tarayıcı',
  },
  en: {
    task: 'Task', knowledge: 'Knowledge', agenda: 'Agenda', team: 'Team work', chat: 'Chat', member: 'Member',
    insight: 'Insight', board: 'Board', whiteboard: 'Whiteboard', image: 'Picture', pdf: 'PDF', video: 'Video', web: 'Page', browser: 'Browser',
  },
});

export function cardTitle(c: Pick<SuperContainer, 'kind' | 'ref' | 'title'>, lang: RoomLang): string {
  return cleanTitle(c.title || c.ref.split('/').pop() || KIND_WORD[lang][c.kind] || c.kind);
}

/** A project-relative or absolute path read through H; the project root and nothing else. */
export function readProjectFile(ctx: Pick<CardContext, 'contextRoot' | 'isGitIgnored' | 'mediaRoots'>, ref: string, maxBytes = TG_UPLOAD_MAX_BYTES): { ok: true; file: UploadFile; ext: string; rel: string } | { ok: false; reason: OutboundRefusal } {
  const projectRoot = dirname(ctx.contextRoot);
  const abs = isAbsolute(ref) ? ref : resolve(projectRoot, ref);
  const r = readOutbound(abs, { roots: [projectRoot], projectRoot, maxBytes, ...(ctx.mediaRoots ? { mediaRoots: ctx.mediaRoots } : {}), ...(ctx.isGitIgnored ? { isGitIgnored: ctx.isGitIgnored } : {}) });
  if (!r.ok) return { ok: false, reason: r.reason };
  const ext = extname(r.file.name).toLowerCase();
  return { ok: true, file: { name: r.file.name, data: r.file.data, contentType: CONTENT_TYPE[ext] ?? 'application/octet-stream' }, ext, rel: r.file.rel };
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
};

/**
 * The page at project-relative `rel` with its OWN pictures and stylesheets written in, the way
 * the Mac card writes them (`html-local-assets.ts`, generated from the dashboard's
 * `htmlLocalAssets.ts`): only pictures and stylesheets inside the project (a `../` into a sibling folder is fine), no hidden segment,
 * no scheme. Each file is read through H (`readProjectFile`: inside the project, no symlink or
 * hardlink, no secret class, the git-ignore rule), capped per file and per page as the card caps
 * them. A picture that cannot be read becomes a named marker picture, never a broken icon.
 */
export function pageWithOwnAssets(ctx: Pick<CardContext, 'contextRoot' | 'isGitIgnored' | 'mediaRoots'>, html: string, rel: string): string {
  const { images, styles } = findLocalAssets(html, rel);
  if (!images.length && !styles.length) return html;
  let budget = MAX_TOTAL_BYTES;
  const take = (v: string | null): string | null => {
    if (v === null || v.length > budget) return null;
    budget -= v.length;
    return v;
  };
  const read = (p: string): Buffer | null => {
    if (budget <= 0) return null;
    const f = readProjectFile(ctx, p, Math.min(MAX_ASSET_BYTES, Math.floor((budget * 3) / 4)));
    return f.ok ? f.file.data : null;
  };
  const loaded = { images: new Map<string, string>(), styles: new Map<string, string>() };
  for (const p of styles) {
    const css = take(read(p)?.toString('utf8') ?? null);
    if (css !== null) loaded.styles.set(p, css);
  }
  for (const p of images) {
    const ext = p.slice(p.lastIndexOf('.') + 1).toLowerCase();
    const data = read(p);
    if (!data) continue;
    // An SVG goes as text, the way the card's vault route hands it over; it is drawn by <img>, where its scripts never run.
    const url = ext === 'svg'
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.toString('utf8'))}`
      : `data:${IMAGE_MIME[ext] ?? 'application/octet-stream'};base64,${data.toString('base64')}`;
    const v = take(url);
    if (v !== null) loaded.images.set(p, v);
  }
  return inlineLocalAssets(html, rel, loaded);
}

/** Why a picture the stage shows did not go (owner 2026-11-11: never a bare "(Mac'te)"). */
export const NOT_SENT = both({
  tr: {
    secret: 'gizli bir kart açıkken resim gönderilmez; kart bitince tekrar iste',
    format: 'bu biçim Telegram\'da açılmıyor, Mac\'te açık',
    refused: 'Telegram\'a sığmadı ya da kabul edilmedi, Mac\'te açık',
    drawn: 'çizilemedi, Mac\'te açık',
    pdf: 'PDF\'e çevrilemedi, Mac\'te açık',
  },
  en: {
    secret: 'no picture is sent while a secret card is open; ask again once it is done',
    format: 'this format does not open on Telegram, it is open on the Mac',
    refused: 'it did not fit on Telegram or was refused, it is open on the Mac',
    drawn: 'it could not be drawn, it is open on the Mac',
    pdf: 'it could not be turned into a PDF, it is open on the Mac',
  },
});
const CARD_SAYS = both({
  tr: {
    card: 'Kart',
    notSent: 'gönderilmedi',
    copyFix: "; Super'den _dream_context/tmp/ içine kopyalamasını iste",
    openOnMac: (title: string) => `Mac'te açık: ${title}`,
    board: (title: string) => `Pano: ${title} (Mac'te)`,
    boardCount: (notes: number, drawings: number) => `${notes} not, ${drawings} çizim`,
  },
  en: {
    card: 'Card',
    notSent: 'not sent',
    copyFix: '; ask Super to copy it into _dream_context/tmp/',
    openOnMac: (title: string) => `Open on the Mac: ${title}`,
    board: (title: string) => `Board: ${title} (on the Mac)`,
    boardCount: (notes: number, drawings: number) => `${notes} ${notes === 1 ? 'note' : 'notes'}, ${drawings} ${drawings === 1 ? 'drawing' : 'drawings'}`,
  },
});
/** A refusal on a card the Super opened: why, and for a file he can get anyway, what to ask. */
export function cardWhy(lang: RoomLang, reason: OutboundRefusal): string {
  const fix = reason === 'gitignored' || reason === 'outside_root' ? CARD_SAYS[lang].copyFix : '';
  return `${REFUSAL_WHY[lang][reason]}${fix}`;
}
/** "<Kind>: <title> (gönderilmedi: <why>)". */
export function notSentLine(lang: RoomLang, head: string, title: string, why: string): string {
  return `${head}${title} (${CARD_SAYS[lang].notSent}: ${why})`;
}

export function fileMedia(file: UploadFile, ext: string, title: string, lang: RoomLang): MediaItem | null {
  if (IMAGE_EXT.has(ext)) return { kind: 'photo', file, title: pictureTitle(file.data, title, lang) };
  if (VIDEO_EXT.has(ext)) return { kind: 'video', file, title };
  if (ext === '.pdf') return { kind: 'document', file, title };
  return null;
}

/** A project HTML page through H, printed to one PDF document (null → the caller's text line). */
export async function reportPdf(ctx: CardContext, ref: string, title: string): Promise<MediaItem | null> {
  const f = readProjectFile(ctx, ref);
  if (!f.ok || (f.ext !== '.html' && f.ext !== '.htm')) return null;
  const page = pageWithOwnAssets(ctx, f.file.data.toString('utf8'), f.rel);
  const pdf = await (ctx.renderPdf ?? renderPagePdf)(page);
  if (!pdf) return null;
  const name = `${title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 80) || both({ tr: 'sayfa', en: 'page' })[ctx.lang]}.pdf`;
  return { kind: 'document', file: { name, data: pdf, contentType: 'application/pdf' }, title, source: page };
}

function whiteboardLine(ctx: CardContext, c: SuperContainer, title: string): string {
  try {
    const wb = readWhiteboard(ctx.contextRoot, c.ref);
    const live = wb.board.elements.filter((e) => !(e as { isDeleted?: boolean }).isDeleted);
    const notes = live.filter((e) => widgetPayloadOf(e)).length;
    return `Whiteboard: ${title} · ${CARD_SAYS[ctx.lang].boardCount(notes, live.length - notes)}`;
  } catch {
    return `Whiteboard: ${title}`;
  }
}

/** One card, as Telegram gets it. Never throws: anything unexpected is its title line. */
export async function cardOut(ctx: CardContext, c: SuperContainer): Promise<CardOut> {
  const { lang } = ctx;
  const title = cardTitle(c, lang);
  const text = (line: string, button?: { text: string; url: string }): CardOut => ({ kind: 'text', line, title, ...(button ? { button } : {}) });
  try {
    switch (c.kind) {
      case 'image': case 'video': case 'pdf': {
        const head = `${KIND_WORD[lang][c.kind]}: `;
        if (!ctx.pictures) return text(notSentLine(lang, head, title, NOT_SENT[lang].secret));
        const f = readProjectFile(ctx, c.ref);
        if (!f.ok) return text(notSentLine(lang, head, title, cardWhy(lang, f.reason)));
        const m = fileMedia(f.file, f.ext, title, lang);
        return m ? { kind: 'media', items: [m], title } : text(notSentLine(lang, head, title, NOT_SENT[lang].format));
      }
      case 'insight': {
        if (ctx.pictures && ctx.renderInsight) {
          const pngs = await ctx.renderInsight(c.id);
          if (pngs?.length) return { kind: 'media', items: pngs.map((p, i) => ({ kind: 'photo' as const, file: pngFile(`${c.ref}-${i + 1}`, p), title })), title };
        }
        return text(notSentLine(lang, 'Insight: ', title, ctx.pictures ? NOT_SENT[lang].drawn : NOT_SENT[lang].secret));
      }
      case 'web': {
        const v = validateSuperWebUrl(c.ref);
        if (v.ok && v.kind === 'file') {
          if (!ctx.pictures) return text(notSentLine(lang, `${KIND_WORD[lang].web}: `, title, NOT_SENT[lang].secret));
          const ext = extname(v.href).toLowerCase();
          if (ext === '.html' || ext === '.htm') {
            // A page the gate refuses says why; one it lets through that does not print, that.
            const gate = readProjectFile(ctx, v.href);
            if (!gate.ok) return text(notSentLine(lang, `${KIND_WORD[lang].web}: `, title, cardWhy(lang, gate.reason)));
            const doc = await reportPdf(ctx, v.href, title);
            return doc ? { kind: 'media', items: [doc], title } : text(notSentLine(lang, `${KIND_WORD[lang].web}: `, title, NOT_SENT[lang].pdf));
          }
          const f = readProjectFile(ctx, v.href);
          if (!f.ok) return text(notSentLine(lang, `${KIND_WORD[lang].web}: `, title, cardWhy(lang, f.reason)));
          const m = fileMedia(f.file, f.ext, title, lang);
          return m ? { kind: 'media', items: [m], title } : text(CARD_SAYS[lang].openOnMac(title));
        }
        const w = webCardLine(v.ok ? v.href : null, title, ctx.tunnelHost ?? null, lang);
        return text(w.line, w.kind === 'link' && w.href ? { text: `🔗 ${w.host}`.slice(0, 64), url: w.href } : undefined);
      }
      case 'browser':
        // The live browser's address is never read here: "Mac'te açık" (Q3/Q4 null rule).
        return text(webCardLine(null, title, null, lang).line);
      case 'whiteboard': {
        // The board as its pictures (2026-12-01): a text line here is why a Super showed the
        // owner a board's exported PNG instead of the live board, so his phone got a picture.
        if (ctx.pictures && ctx.renderWhiteboard) {
          const pics = await ctx.renderWhiteboard(ctx.contextRoot, c.ref, c.design?.screens, lang);
          if (pics?.length) {
            // A design's picture is always named by its screen; a board's only when there are several.
            const many = pics.length > 1 || !!c.design;
            return { kind: 'media', items: pics.map((p, i) => ({ kind: 'photo' as const, file: pngFile(`${c.ref}-${i + 1}`, p.png), title: many ? `${title} · ${p.label}` : title })), title };
          }
        }
        return text(whiteboardLine(ctx, c, title));
      }
      case 'board':
        return text(CARD_SAYS[lang].board(title));
      default:
        return text(`${KIND_WORD[lang][c.kind] ?? CARD_SAYS[lang].card}: ${title}`);
    }
  } catch {
    return text(`${KIND_WORD[lang][c.kind] ?? CARD_SAYS[lang].card}: ${title}`);
  }
}

