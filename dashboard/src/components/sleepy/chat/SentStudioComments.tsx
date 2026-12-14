/**
 * Studio comments he sent to an agent, drawn in his own message (owner 14 Dec: "Studio'da bir
 * fotoğrafa ya da videoya yorum yapıyorsam onu zengin şekilde benden giden yapıda göstermen
 * lazım"). One card for every chat surface (the Mac chat, the Super stage, the phone, a child's
 * chat): the asset's title and version, its picture with each spot he marked numbered on it (a
 * video: one row per comment, the frame at its second), and his words next to each number. A
 * click opens the asset in Studio at the first comment. What the agent got is untouched: the
 * message text keeps the tag and its read command.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { emitInstance, useVault } from '../../../context/VaultContext';
import { useBoardComments, type BoardComment } from '../../../hooks/useBoardComments';
import { useAsset, mediaUrl, type AssetState, type VersionRow } from '../../../pages/design/studio/studioApi';
import { regionOf, timeLabel, commentSecond } from '../../../pages/design/studio/assetComments';
import { parseViewId, viewId } from '../../../pages/design/designModel';
import type { StudioCommentsRef } from './chatEntities';
import './sentStudioComments.css';

const IMAGE_GLYPH = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><rect x="2" y="2.5" width="12" height="11" rx="2" /><circle cx="6" cy="6.5" r="1.3" /><path d="m2.5 12 3.5-3.5 3 3 2-2 2.5 2.5" /></svg>
);
const VIDEO_GLYPH = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><rect x="2" y="3" width="12" height="10" rx="2" /><path d="m7 6 3 2-3 2z" fill="currentColor" /></svg>
);
const SCREEN_GLYPH = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><rect x="4.5" y="1.5" width="7" height="13" rx="1.5" /><path d="M7 12.5h2" /></svg>
);

/** The version a comment was left on, else the one Studio shows first. */
function versionOf(a: AssetState, c: BoardComment | undefined): VersionRow | null {
  const first = a.versions.find((v) => v.n === a.current) ?? a.versions[a.versions.length - 1] ?? null;
  return (c && typeof c.version === 'number' ? a.versions.find((v) => v.n === c.version) : null) ?? first;
}

/** A version's label as Studio shows it: v1 for an image, r1 for a render. */
const versionLabel = (a: AssetState, v: VersionRow | null) => (v ? `${a.kind === 'video' ? 'r' : 'v'}${v.n}` : '');

type MarkPlace = { left: string; top: string };
/** One comment's place on the picture (own pixels → %): its area (a region's box) and its number,
 *  which always stays whole inside the picture, at the point or the box's top-left corner. */
function markStyle(c: BoardComment, own: [number, number] | null): { box: (MarkPlace & { width: string; height: string }) | null; pin: MarkPlace } | null {
  if (!own || !(own[0] > 0) || !(own[1] > 0) || typeof c.x !== 'number' || typeof c.y !== 'number') return null;
  const pct = (v: number, of: number) => `${Math.min(100, Math.max(0, (v / of) * 100))}%`;
  // A pin near an edge stays whole on the small picture (its tip half a pin in).
  const pin = (v: number, of: number) => `clamp(10px, ${pct(v, of)}, calc(100% - 10px))`;
  const r = regionOf(c);
  const box = r ? { left: pct(r.x, own[0]), top: pct(r.y, own[1]), width: pct(r.w, own[0]), height: pct(r.h, own[1]) } : null;
  return { box, pin: { left: pin(r ? r.x : c.x, own[0]), top: pin(r ? r.y : c.y, own[1]) } };
}

/** The picture with its numbered marks. `own`: the version's own size, else the picture's. */
function MarkedThumb({ src, comments, numbers, size, stamp, testId }: { src: string | null; comments: BoardComment[]; numbers: Map<string, number>; size: [number, number] | null; stamp?: string; testId?: string }) {
  const [natural, setNatural] = useState<[number, number] | null>(null);
  const own = size ?? natural;
  return (
    <span className="ssc-thumb" data-testid={testId}>
      {src
        ? <img src={src} alt="" loading="lazy" draggable={false} onLoad={(e) => setNatural([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])} />
        : <span className="ssc-thumb-empty" />}
      {comments.map((c) => {
        const st = markStyle(c, own);
        if (!st) return null;
        const n = numbers.get(c.id);
        return (
          <span key={c.id}>
            {st.box && <span className="ssc-box" style={st.box} />}
            <span className="ssc-pin ssc-pin--at" style={st.pin}>{n}</span>
          </span>
        );
      })}
      {stamp && <span className="ssc-stamp">{stamp}</span>}
    </span>
  );
}

function CommentLine({ c, n, where }: { c: BoardComment | null; n: number; where?: string }) {
  return (
    <li className="ssc-item">
      <span className="ssc-num">{n}</span>
      <span className="ssc-words">
        {c ? c.text : <span className="ssc-gone">This comment was deleted</span>}
        {where && <span className="ssc-where">{where}</span>}
      </span>
    </li>
  );
}

export function SentStudioComments({ slug, ids, studio }: { slug: string; ids: string[]; studio: StudioCommentsRef }) {
  const { vault, bus } = useVault();
  const isAsset = studio.kind === 'asset';
  const asset = useAsset(slug, isAsset);
  const a = isAsset ? asset.data ?? null : null;
  const board = useBoardComments(slug);
  // In the order he sent them, each with its number (1, 2, …) the same on the picture and the list.
  const { list, numbers } = useMemo(() => {
    const byId = new Map(board.comments.map((c) => [c.id, c]));
    const rows = ids.map((id, i) => ({ id, n: i + 1, c: byId.get(id) ?? null }));
    return { list: rows, numbers: new Map(rows.map((r) => [r.id, r.n])) };
  }, [board.comments, ids]);
  const title = a?.title || studio.title || slug;
  const kind = a?.kind ?? (isAsset ? null : 'screen');
  const glyph = kind === 'video' ? VIDEO_GLYPH : kind === 'image' ? IMAGE_GLYPH : SCREEN_GLYPH;
  const kindWord = kind === 'video' ? 'Video' : kind === 'image' ? 'Image' : studio.at?.startsWith('screen:') ? 'Screen' : studio.at?.startsWith('component:') ? 'Part' : studio.at === 'theme' ? 'Theme' : 'Studio';
  const first = list.find((r) => r.c)?.c;
  const shownV = a ? versionOf(a, first ?? undefined) : null;
  const open = () => {
    // An asset at its first comment; a design send at the screen, part or theme it names.
    const at = studio.at && parseViewId(studio.at).kind !== 'overview' ? studio.at : '';
    const id = isAsset ? viewId({ kind: 'asset', slug, ...(first ? { comment: first.id } : {}) }) : at;
    emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'design', id });
  };
  const count = ids.length === 1 ? '1 comment' : `${ids.length} comments`;

  let body: ReactNode;
  if (a && a.kind === 'video') {
    // A video: one row per comment, the picture its version's poster, the second on it.
    body = (
      <div className="ssc-rows">
        {list.map((r) => {
          const v = versionOf(a, r.c ?? undefined);
          const sec = r.c ? commentSecond(r.c) : undefined;
          const poster = v?.poster ? mediaUrl(vault, v.poster) : null;
          const where = [typeof sec === 'number' ? `at ${timeLabel(sec)}` : null, r.c && regionOf(r.c) ? 'Marked area' : null].filter(Boolean).join(' · ');
          return (
            <div key={r.id} className="ssc-row">
              <MarkedThumb src={poster} comments={r.c ? [r.c] : []} numbers={numbers} size={v?.size ?? a.asset.size ?? null} stamp={typeof sec === 'number' ? timeLabel(sec) : undefined} />
              <ol className="ssc-list"><CommentLine c={r.c} n={r.n} where={where || undefined} /></ol>
            </div>
          );
        })}
      </div>
    );
  } else if (a) {
    // An image: one picture (the version the first comment was left on) with every mark on it.
    const v = shownV;
    const src = v ? mediaUrl(vault, a.kind === 'image' ? v.url : v.poster ?? v.url) : null;
    const onIt = list.flatMap((r) => (r.c && (r.c.version ?? v?.n) === v?.n ? [r.c] : []));
    body = (
      <div className="ssc-body">
        <MarkedThumb src={src} comments={onIt} numbers={numbers} size={v?.size ?? a.asset.size ?? null} testId="ssc-thumb" />
        <ol className="ssc-list">
          {list.map((r) => <CommentLine key={r.id} c={r.c} n={r.n} where={r.c && regionOf(r.c) ? 'Marked area' : undefined} />)}
        </ol>
      </div>
    );
  } else {
    // A design's screens, parts or theme (or an asset still loading): the comments, numbered.
    body = (
      <div className="ssc-body">
        <ol className="ssc-list">{list.map((r) => <CommentLine key={r.id} c={r.c} n={r.n} />)}</ol>
      </div>
    );
  }

  return (
    <div role="button" tabIndex={0} className="ssc" onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }} data-testid="chat-studio-comments" aria-label={`${count} on ${title}. Open in Studio`}>
      <span className="ssc-head">
        <span className="ssc-kind">{glyph}{kindWord}</span>
        <span className="ssc-title" title={title}>{title}</span>
        {a && shownV && a.kind !== 'video' && <span className="ssc-ver">{versionLabel(a, shownV)}</span>}
        <span className="ssc-open">Open in Studio ›</span>
      </span>
      {body}
    </div>
  );
}
