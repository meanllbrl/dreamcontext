import './widgetFace.css';

/**
 * What a widget draws, one drawing for the Mac's widget sheet and the phone's Widgets tab
 * (widget-ekleme-2 D7, D11): the App's doc (`src/lib/apps/widget/doc.ts`, already cut to its
 * limits on the Mac) as React text only, tone from the enum, never a URL (the server drops
 * `ImageBlock.url`; a picture is the board's own data URI).
 */
export type Tone = 'ok' | 'warn' | 'bad' | 'muted' | 'accent';
export type WidgetSize = 'small' | 'medium' | 'large';
export type Block =
  | { type: 'ring' | 'bar'; value: number; max: number; label?: string; unit?: string; tone?: Tone }
  | { type: 'dots'; items: Array<{ label?: string; on: boolean; tone?: Tone }>; label?: string }
  | { type: 'spark'; points: number[]; tone?: Tone; label?: string }
  | { type: 'image'; src?: string; url?: string; alt?: string };
export interface WidgetDocView {
  title?: string;
  status?: { text: string; tone?: Tone };
  big?: { value: string; label?: string; sub?: string; tone?: Tone };
  rows?: Array<{ label: string; value: string; tone?: Tone }>;
  blocks?: Block[];
  fallback?: true;
}

/** As the phone prints a ring or bar value (phone-script.ts n1): whole, or one decimal. */
const n1 = (v: number) => String(Math.round(v * 10) / 10);

export const toneClass = (tone: Tone | undefined, fallback: Tone = 'accent') => `widget-tone--${tone ?? fallback}`;

/** A ring as the phone draws it (phone-script.ts drawBlocks): a track and an arc from the top. */
function Ring({ b, px = 40 }: { b: Extract<Block, { type: 'ring' | 'bar' }>; px?: number }) {
  const f = b.max > 0 ? Math.max(0, Math.min(1, b.value / b.max)) : 0;
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <div className="widget-prev__ring">
      <svg viewBox="0 0 40 40" width={px} height={px} aria-hidden="true" className={toneClass(b.tone)}>
        <circle cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="5" />
        <circle cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round"
          strokeDasharray={`${c * f} ${c}`} transform="rotate(-90 20 20)" />
      </svg>
      <span><strong>{n1(b.value)}{b.unit ? ` ${b.unit}` : ''}</strong>{b.label && <span className="widget-tone--muted"> {b.label}</span>}</span>
    </div>
  );
}

function Bar({ b }: { b: Extract<Block, { type: 'ring' | 'bar' }> }) {
  const f = b.max > 0 ? Math.max(0, Math.min(1, b.value / b.max)) : 0;
  return (
    <div className="widget-prev__bar">
      <div className="widget-prev__barhead"><span>{b.label}</span><span>{n1(b.value)}{b.unit ? ` ${b.unit}` : ''}</span></div>
      <div className={`widget-prev__track ${toneClass(b.tone)}`}><span style={{ width: `${f * 100}%` }} /></div>
    </div>
  );
}

function Spark({ b }: { b: Extract<Block, { type: 'spark' }> }) {
  const pts = b.points;
  if (pts.length < 2) return null;
  const lo = Math.min(...pts);
  const hi = Math.max(...pts);
  const span = hi - lo || 1;
  const W = 120;
  const H = 36;
  const xy = pts.map((p, i) => `${((i / (pts.length - 1)) * W).toFixed(1)},${(H - ((p - lo) / span) * (H - 4) - 2).toFixed(1)}`);
  return (
    <figure className="widget-prev__spark">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" className={toneClass(b.tone, 'ok')}>
        <polygon points={`0,${H} ${xy.join(' ')} ${W},${H}`} fill="currentColor" fillOpacity="0.15" />
        <polyline points={xy.join(' ')} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
      {b.label && <figcaption className="widget-tone--muted">{b.label}</figcaption>}
    </figure>
  );
}

function Dots({ b }: { b: Extract<Block, { type: 'dots' }> }) {
  return (
    <div className="widget-prev__dots">
      {b.label && <span className="widget-tone--muted">{b.label}</span>}
      <span className="widget-prev__dotrow">
        {b.items.map((d, i) => (
          <span key={i} className={`widget-prev__dot${d.on ? ' widget-prev__dot--on' : ''} ${toneClass(d.tone)}`} title={d.label} />
        ))}
      </span>
    </div>
  );
}

/** How much of a doc each size shows: the phone's sizes and the Scriptable script's alike. */
const ROOM: Record<WidgetSize, { blocks: number; rows: number }> = {
  small: { blocks: 1, rows: 1 },
  medium: { blocks: 2, rows: 3 },
  large: { blocks: 4, rows: 6 },
};

/**
 * A doc's body: the blocks first, then the big value, the status and the rows. A doc whose
 * big/rows were derived from its blocks (`fallback`) shows the blocks only, as the v2 script
 * does. `size` (the phone) caps what fits; none (the Mac's preview) shows it all.
 */
export function WidgetFace({ doc, image, size, ringPx }: { doc: WidgetDocView; image: string | null; size?: WidgetSize; ringPx?: number }) {
  const room = size ? ROOM[size] : null;
  const blocks = (doc.blocks ?? []).slice(0, room ? room.blocks : undefined);
  const rows = (doc.rows ?? []).slice(0, room ? room.rows : undefined);
  const text = !doc.fallback;
  return (
    <>
      {blocks.map((b, i) => {
        if (b.type === 'ring') return <Ring key={i} b={b} px={ringPx} />;
        if (b.type === 'bar') return <Bar key={i} b={b} />;
        if (b.type === 'spark') return <Spark key={i} b={b} />;
        if (b.type === 'dots') return <Dots key={i} b={b} />;
        return b.type === 'image' && image ? <img key={i} className="widget-prev__img" src={image} alt={b.alt ?? ''} /> : null;
      })}
      {text && doc.big && (
        <div className="widget-prev__bigbox">
          <span className={`widget-prev__big${doc.big.tone ? ` widget-tone--${doc.big.tone}` : ''}`}>{doc.big.value}</span>
          {(doc.big.label || doc.big.sub) && <div className="widget-tone--muted widget-prev__sub">{[doc.big.label, doc.big.sub].filter(Boolean).join(' · ')}</div>}
        </div>
      )}
      {text && doc.status && <div className={toneClass(doc.status.tone, 'muted')}>{doc.status.text}</div>}
      {text && rows.map((r, i) => (
        <div key={i} className="widget-prev__row"><span>{r.label}</span><span className={r.tone ? `widget-tone--${r.tone}` : undefined}>{r.value}</span></div>
      ))}
    </>
  );
}

/**
 * The Mac sheet's preview (approved drawing app-sheet.png): the widget's title over its face,
 * small enough to sit beside its consent.
 */
export function WidgetPreview({ title, doc, image }: { title: string; doc: WidgetDocView; image: string | null }) {
  return (
    <div className="widget-prev">
      <div className="widget-prev__title">{doc.title || title}</div>
      <WidgetFace doc={doc} image={image} />
    </div>
  );
}
