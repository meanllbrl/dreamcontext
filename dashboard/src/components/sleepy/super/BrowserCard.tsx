import { pollMs } from '../../../lib/windowActivity';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { tr } from '../../../lib/assignToAgent';
import type { BrowserFrame, BrowserPointer } from '../../../lib/chatProtocol';
import { BrandMark } from '../../brand/BrandMark';
import { Lightbox } from '../chat/Lightbox';
import { agoText, describeBrowserAction, shortUrl, verbText, type ActionVerb } from '../chat/browserActions';
import {
  readBrowserActivity, readBrowserLive, subscribeBrowserActivity, subscribeBrowserLive,
  type BrowserAction, type BrowserActivity, type BrowserLiveState,
} from '../chat/browserLiveStore';
import { createFramePainter, type FramePainter } from './framePainter';
import { FrameCanvas } from './FrameCanvas';
import './BrowserCard.css';

/**
 * A child's live browser as a Super Agent card (jarvis plan r9, K6). The frames are already in
 * this window: the child is an ordinary chat with its own socket, and its session writes each
 * frame to `browserLiveStore` under its `ChatSession.id`. No new stream on the server.
 *
 *  - tile: the last frame, filling the 1:1 tile, the page's host under it.
 *  - large (half / present / sheet / the panel's tab): WHO uses it and WHAT it does (plan
 *    tarayici-anlasilir B, the owner's pick): "Claude tarayıcıyı kullanıyor" and the job, the
 *    action line ("Tıklıyor · …"), the page fitted to the card with the agent's cursor on it
 *    (where it clicked, the element it acted on, the caret where it types), and the last steps.
 *  - `live` false (over the budget of two, off screen, window unfocused): no subscription, the
 *    last frame stays drawn and nothing re-renders.
 *
 * The picture is painted outside React (framePainter.ts); the cursor and the steps come on the
 * store's activity channel, so a frame never re-renders them and they never repaint the frame.
 */
export function BrowserCard({ sessionId, live, large, who, job }: {
  sessionId: string | undefined;
  live: boolean;
  large: boolean;
  /** Who drives it: "Claude" for the Super's children, the member's name on its stage. */
  who?: string;
  /** The job it does: the child's chat title. */
  job?: string;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<BrowserLiveState | null>(() => (sessionId && !large ? readBrowserLive(sessionId) : null));
  useEffect(() => {
    if (!sessionId || large) { setState(null); return undefined; }
    setState(readBrowserLive(sessionId));
    if (!live) return undefined;
    return subscribeBrowserLive(sessionId, setState);
  }, [sessionId, live, large]);

  const empty = <div className="super-browser-card is-empty" data-testid="super-browser-empty">{t('super.browser.waiting')}</div>;
  if (!sessionId) return empty;
  if (large) return <BrowserPanel sessionId={sessionId} live={live} who={who || 'Claude'} job={job ?? ''} empty={empty} />;
  if (!state) return empty;
  const { frame } = state;
  let host = '';
  try { host = new URL(frame.url).host; } catch { host = ''; }
  return (
    <div className="super-browser-card" data-testid="super-browser-tile" data-live={live || undefined}>
      <FrameCanvas data={frame.data} className="super-browser-frame" />
      <span className="super-browser-host">{frame.title || host || t('super.browser.label')}</span>
    </div>
  );
}

/** What the card draws around the picture. A frame that changes none of it re-renders nothing. */
interface FrameMeta {
  url: string;
  title: string;
  ratio: number;
  /** What the picture shows, in page CSS pixels (Chrome's screencast metadata): the cursor maps
   *  onto THIS, not the page's own viewport, which can be taller than what is painted. */
  map: { dw: number; dh: number; top: number; scale: number };
}
function metaOf(f: BrowserFrame | null): FrameMeta | null {
  if (!f || f.width <= 0 || f.height <= 0) return null;
  const md = f.metadata;
  const map = { dw: md?.deviceWidth || f.width, dh: md?.deviceHeight || f.height, top: md?.offsetTop ?? 0, scale: md?.pageScaleFactor || 1 };
  return { url: f.url, title: f.title, ratio: f.width / f.height, map };
}
const sameMeta = (a: FrameMeta | null, b: FrameMeta | null): boolean =>
  a === b || (!!a && !!b && a.url === b.url && a.title === b.title && Math.abs(a.ratio - b.ratio) < 0.001
    && a.map.dw === b.map.dw && a.map.dh === b.map.dh && a.map.top === b.map.top && a.map.scale === b.map.scale);

/** No frame and no step for this long reads as a still browser ("Duruyor"), not a live one. */
const IDLE_AFTER_MS = 15_000;
/** The head step reads as happening ("Tıklıyor") this long, then as done ("Tıkladı"). */
const NOW_MS = 6000;
/** The cursor stays on the page this long after the agent's last click or keystroke. */
const CURSOR_MS = 20_000;
/** The acted element's outline stays this long (the page may scroll under it after). */
const BOX_MS = 3500;
/** Steps listed before "Tümü" opens the rest. */
const FEW_STEPS = 4;

function useFrame(sessionId: string, live: boolean) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<BrowserFrame | null>(readBrowserLive(sessionId)?.frame ?? null);
  const painter = useRef<FramePainter | null>(null);
  const [meta, setMeta] = useState<FrameMeta | null>(() => metaOf(frameRef.current));
  const [frameAt, setFrameAt] = useState(0);
  useEffect(() => {
    const p = createFramePainter();
    painter.current = p;
    p.attach(canvas.current);
    let lastTick = 0;
    const take = (f: BrowserFrame | null): void => {
      frameRef.current = f;
      const next = metaOf(f);
      setMeta((prev) => (sameMeta(prev, next) ? prev : next));
      if (!f) return;
      p.paint(f.data);
      // The live dot's clock: at most once a second, never a render per frame.
      if (f.at - lastTick > 1000) { lastTick = f.at; setFrameAt(f.at); }
    };
    take(readBrowserLive(sessionId)?.frame ?? null);
    const off = live ? subscribeBrowserLive(sessionId, (s) => take(s?.frame ?? null)) : () => {};
    return () => { off(); p.dispose(); if (painter.current === p) painter.current = null; };
  }, [sessionId, live]);
  const canvasRef = useCallback((el: HTMLCanvasElement | null) => { canvas.current = el; painter.current?.attach(el); }, []);
  return { meta, canvasRef, frameRef, frameAt };
}

function useActivity(sessionId: string, live: boolean): BrowserActivity | null {
  const [a, setA] = useState<BrowserActivity | null>(() => readBrowserActivity(sessionId));
  useEffect(() => {
    setA(readBrowserActivity(sessionId));
    if (!live) return undefined;
    return subscribeBrowserActivity(sessionId, setA);
  }, [sessionId, live]);
  return a;
}

/** A clock for the "şimdi / 12 sn" labels: ticks only while something on the card ages. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    setNow(Date.now());
    const tick = (): void => setNow(Date.now());
    const id = setInterval(tick, pollMs(1000));
    return () => clearInterval(id);
  }, [on]);
  return now;
}

function BrowserPanel({ sessionId, live, who, job, empty }: { sessionId: string; live: boolean; who: string; job: string; empty: ReactElement }) {
  const { t } = useI18n();
  const { meta, canvasRef, frameRef, frameAt } = useFrame(sessionId, live);
  const activity = useActivity(sessionId, live);
  const [allSteps, setAllSteps] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const actions = activity?.actions ?? [];
  const now = useNow(live && (actions.length > 0 || !!frameAt || !!activity?.pointer));

  if (!meta) return empty;
  const head = actions[0];
  // Live while the page paints or the agent acts on it: a still page the agent just clicked is live.
  const lastSign = Math.max(frameAt, head?.at ?? 0, activity?.pointer?.at ?? 0);
  const idle = !live || !lastSign || now - lastSign > IDLE_AFTER_MS;
  const headLine = head ? describeBrowserAction(head) : null;
  const headNow = !!head && now - head.at < NOW_MS;
  const shown = allSteps ? actions : actions.slice(0, FEW_STEPS);
  const where = shortUrl(meta.url);
  const openFull = () => { const f = frameRef.current; if (f) setOpened(`data:image/jpeg;base64,${f.data}`); };
  const usingLine = tr(t, 'super.browser.using', '{name} is using the browser', { name: who });

  return (
    <div className="bcard" data-testid="super-browser-large" data-live={live || undefined}>
      <header className="bcard-head">
        <span className="bcard-face" aria-hidden="true">
          {who === 'Claude' ? <BrandMark size={24} /> : <span className="bcard-initial">{(Array.from(who)[0] ?? '').toLocaleUpperCase()}</span>}
        </span>
        <div className="bcard-who">
          <strong className="bcard-using" data-testid="super-browser-using">{usingLine}</strong>
          {job && <span className="bcard-job">{job}</span>}
        </div>
        <span className="bcard-live" data-idle={idle || undefined} data-testid="super-browser-live">
          <span className="bcard-live-dot" aria-hidden="true" />
          {idle ? tr(t, 'super.browser.still', 'Still') : tr(t, 'super.browser.live', 'Live')}
        </span>
        <button type="button" className="bcard-icon" onClick={openFull}
          title={tr(t, 'super.browser.openFull', 'Open full window')} aria-label={tr(t, 'super.browser.openFull', 'Open full window')}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        {/* Taking over is its own job (plan tarayici-anlasilir): the button names the mode only. */}
        <button type="button" className="bcard-take" aria-disabled="true" data-testid="super-browser-take"
          title={tr(t, 'super.browser.takeSoon', 'Taking over comes next: for now you watch.')}>
          {tr(t, 'super.browser.take', 'Take over')}
        </button>
      </header>

      {/* Read aloud once per step (its present form, never the ticking age or the tense flip). */}
      <span className="bcard-sr" role="status" aria-live="polite">
        {headLine ? `${verbText(t, headLine.verb, 'now')}${headLine.target ? ` ${headLine.target}` : ''}` : ''}
      </span>
      <div className="bcard-act" aria-hidden="true" data-testid="super-browser-act" data-now={headNow || undefined}>
        {headLine ? (
          <>
            <VerbIcon verb={headLine.verb} />
            <span className="bcard-act-verb">{verbText(t, headLine.verb, headNow ? 'now' : 'past')}</span>
            {headLine.target && <span className="bcard-act-target">{headLine.target}</span>}
            <time className="bcard-ago">{agoText(t, now - head!.at)}</time>
          </>
        ) : (
          <span className="bcard-act-quiet">{tr(t, 'super.browser.watching', 'Watching the page')}</span>
        )}
      </div>

      <div className="bcard-addr" title={meta.url}>
        {meta.title && meta.title !== meta.url && <span className="bcard-addr-title">{meta.title}</span>}
        <span className="bcard-addr-url">{where}</span>
      </div>

      <div className="bcard-stage" style={{ ['--bcard-ratio' as string]: meta.ratio }}>
        <div className="bcard-fit">
          <canvas ref={canvasRef} className="bcard-picture" role="img" aria-label={meta.title || where} />
          <AgentCursor pointer={activity?.pointer ?? null} map={meta.map} who={who} now={now} />
        </div>
      </div>

      <section className="bcard-steps" aria-label={tr(t, 'super.browser.recent', 'Recent steps')}>
        <div className="bcard-steps-head">
          <span>{tr(t, 'super.browser.recent', 'Recent steps')}</span>
          {actions.length > 0 && (
            <button type="button" className="bcard-steps-all" onClick={() => setAllSteps((v) => !v)} aria-expanded={allSteps} data-testid="super-browser-all">
              {allSteps ? tr(t, 'super.browser.fewer', 'Fewer') : tr(t, 'super.browser.all', 'All · {n}', { n: String(actions.length) })}
            </button>
          )}
        </div>
        {actions.length === 0
          ? <p className="bcard-steps-none">{tr(t, 'super.browser.noSteps', 'Its steps show here as it works.')}</p>
          : (
            <ol className="bcard-steps-list" data-testid="super-browser-steps">
              {shown.map((a, i) => <StepRow key={a.id} a={a} now={now} first={i === 0} />)}
            </ol>
          )}
      </section>
      {opened && <Lightbox src={opened} caption={meta.url || meta.title} onClose={() => setOpened(null)} />}
    </div>
  );
}

function StepRow({ a, now, first }: { a: BrowserAction; now: number; first: boolean }) {
  const { t } = useI18n();
  const line = describeBrowserAction(a);
  const tense = first && now - a.at < NOW_MS ? 'now' : 'past';
  return (
    <li className="bcard-step" data-verb={line.verb}>
      <span className="bcard-step-icon"><VerbIcon verb={line.verb} /></span>
      <span className="bcard-step-text">
        {verbText(t, line.verb, tense)}{line.target ? `: ${line.target}` : ''}
      </span>
      <time className="bcard-ago">{agoText(t, now - a.at)}</time>
    </li>
  );
}

/**
 * The agent's cursor over the picture: an arrow with its name, the element it acted on outlined,
 * a ring where it clicked, a caret where it types. Placed as fractions of the page's viewport, so
 * it lands on the same spot of the fitted picture at any card size. Hidden once it went still.
 */
function AgentCursor({ pointer, map, who, now }: { pointer: BrowserPointer | null; map: FrameMeta['map']; who: string; now: number }) {
  const { t } = useI18n();
  if (!pointer || now - pointer.at > CURSOR_MS) return null;
  // Page CSS pixels → the painted picture, as Chrome's screencast metadata says (the inverse of
  // PanelBrowser's mapPoint); a point outside what is painted clamps to its edge.
  const pct = (v: number) => `${Math.max(0, Math.min(100, v * 100))}%`;
  const fx = (v: number) => pct((v * map.scale) / map.dw);
  const fy = (v: number) => pct((v * map.scale + map.top) / map.dh);
  const fw = (v: number) => pct((v * map.scale) / map.dw);
  const fh = (v: number) => pct((v * map.scale) / map.dh);
  const typing = pointer.kind === 'type';
  const box = pointer.box && now - pointer.at < BOX_MS ? pointer.box : null;
  const label = typing ? tr(t, 'super.browser.typingTag', '{name} is typing…', { name: who }) : who;
  return (
    <div className="bcard-agent" aria-hidden="true" data-testid="super-browser-cursor" data-kind={pointer.kind}>
      {box && (
        <span className="bcard-agent-box" data-kind={pointer.kind}
          style={{ left: fx(box[0]), top: fy(box[1]), width: fw(box[2]), height: fh(box[3]) }} />
      )}
      {typing && box && (
        <span className="bcard-agent-tag is-typing" style={{ left: fx(box[0] + box[2] / 2), top: fy(box[1]) }}>{label}</span>
      )}
      {typing && <span key={`c${pointer.at}`} className="bcard-agent-caret" style={{ left: fx(pointer.x), top: fy(pointer.y) }} />}
      {!typing && <span key={`r${pointer.at}`} className="bcard-agent-ring" style={{ left: fx(pointer.x), top: fy(pointer.y) }} />}
      <span className="bcard-agent-arrow" style={{ left: fx(pointer.x), top: fy(pointer.y) }}>
        <svg viewBox="0 0 20 22" width="20" height="22"><path d="M2 1.5l15.5 9.2-7 1.5-3.6 6.6z" fill="var(--color-accent)" stroke="white" strokeWidth="1.5" strokeLinejoin="round" /></svg>
        {!typing && <span className="bcard-agent-tag">{label}</span>}
      </span>
    </div>
  );
}

/** One small mark per kind of step: the line reads at a glance without the words. */
function VerbIcon({ verb }: { verb: ActionVerb }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  let path: ReactElement;
  switch (verb) {
    case 'click': case 'hover': path = <path {...p} d="M3 2.5l9.5 5.6-4.3.9-2.2 4.1z" />; break;
    case 'type': case 'form': path = <path {...p} d="M3 13h3l7-7-3-3-7 7zM9 4l3 3" />; break;
    case 'open': case 'back': path = <><circle {...p} cx="8" cy="8" r="5.5" /><path {...p} d="M2.5 8h11M8 2.5c2 2.2 2 8.8 0 11M8 2.5c-2 2.2-2 8.8 0 11" /></>; break;
    case 'scroll': path = <path {...p} d="M8 2.5v11M5 10.5l3 3 3-3M5 5.5l3-3 3 3" />; break;
    case 'key': path = <><rect {...p} x="2.5" y="4.5" width="11" height="7" rx="1.5" /><path {...p} d="M5 9.5h6" /></>; break;
    case 'shot': path = <><rect {...p} x="2.5" y="4.5" width="11" height="8" rx="1.5" /><circle {...p} cx="8" cy="8.5" r="2" /></>; break;
    default: path = <path {...p} d="M3.5 8.5l3 3 6-7" />;
  }
  return <svg className="bcard-verb-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">{path}</svg>;
}
