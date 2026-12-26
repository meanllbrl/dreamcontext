/**
 * Wave 5 on the hub: the Super's presentations, every surface block, rich asks, the native
 * Telegram commands and gestures (plan L-T). Each piece plugs into a named hub seam
 * (`answerExtras`, `commandHook`, `turnPrefix`, `interceptText`, `richQuestion`, `superOff`,
 * `extraButton`), so the hub's own paths stay as W2 wrote them.
 */
import type { MacStatus } from '../../lib/handsfree/mac/contract.js';
import type { StartedVia } from '../../lib/telegram/contract.js';
import { setRichAsks } from './asks.js';
import { onAskButton, onLearnedButton, sendAnswerBlocks, sendCaptionedAnswer } from './blocks.js';
import { onAutomationButton } from './automation-approvals.js';
import { wireCommands, type CommandsDeps } from './commands.js';
import { LINES, type ActiveBinding, type TelegramHub } from './hub.js';
import { snapshotPage, type Snapshotter } from './pictures.js';
import { wirePresenter, type PhoneLink, type PresenterDeps } from './present.js';
import { richQuestionsOf, wireRichAsks } from './rich-asks.js';
import { insightRenderer } from './insight-render.js';
import { NextTextCapture } from './capture.js';
import { boardPhonePictures } from '../../lib/whiteboards/board-export.js';
import { designPhonePictures } from '../../lib/whiteboards/design-phone-pictures.js';
import type { PagePdfRenderer } from './page-pdf.js';
import { pageThumbJpeg, shootPreviewPng, type PageThumber, type PreviewShooter } from './page-shot.js';
import { langOf } from '../rooms/owner-lang.js';

/** What W5 reads of the live hands-free session (`macSession()`). */
export interface W5Session {
  isOn(): boolean;
  readonly startedVia: StartedVia | null;
  readonly channel: 'telegram' | 'full' | null;
  status(): Pick<MacStatus, 'url'> | { url: string | null };
}

export interface W5Deps {
  snapshot?: Snapshotter;
  /** An option drawing without the Mac window (headless Chromium); tests pass a fake. */
  shoot?: PreviewShooter;
  /** A report page's first-screen thumbnail (rich-asks D8b; tests pass a fake). */
  thumb?: PageThumber;
  /** A report page printed to PDF (tests pass a fake; none = headless Chromium). */
  renderPdf?: PagePdfRenderer;
  session?: () => W5Session | null;
  renderInsight?: PresenterDeps['renderInsight'];
  /** A whiteboard card's phone pictures; none = `boardPhonePictures` (headless Chromium). */
  renderWhiteboard?: PresenterDeps['renderWhiteboard'];
  settleMs?: number;
  commands?: CommandsDeps;
  isGitIgnored?: PresenterDeps['isGitIgnored'];
}

export function wireTelegramW5(hub: TelegramHub, deps: W5Deps = {}): () => void {
  const snapshot = deps.snapshot ?? snapshotPage;
  const renderWhiteboard = deps.renderWhiteboard ?? ((root, slug, screens, lang) => (screens?.length ? designPhonePictures(root, slug, screens, lang) : boardPhonePictures(root, slug)));
  const liveUrl = (): URL | null => {
    const s = deps.session?.();
    if (!s?.isOn()) return null;
    try { const u = s.status().url; return u ? new URL(u) : null; } catch { return null; }
  };
  const tunnelHost = () => liveUrl()?.hostname ?? null;
  /** Telegram + link hands-free started by THIS bot: its bare origin (never a login token); any
   *  other running hands-free says why there is no link; off = a tap can start one. */
  const phoneLink = (ab: ActiveBinding): PhoneLink => {
    const s = deps.session?.();
    if (!s?.isOn()) return 'off';
    const mine = s.startedVia?.scope === ab.scope && s.startedVia?.target === ab.target;
    if (mine && s.channel === 'telegram') return { why: 'telegram-only' };
    if (mine && s.channel === 'full') { const origin = liveUrl()?.origin; return origin ? { origin } : { why: 'starting' }; }
    return { why: 'other' };
  };

  const offPresenter = wirePresenter(hub, { snapshot, phoneLink, tunnelHost, settleMs: deps.settleMs, renderInsight: deps.renderInsight ?? insightRenderer(snapshot, { rootOf: (ab) => hub.rootOf(ab) }), renderWhiteboard, isGitIgnored: deps.isGitIgnored });
  // ONE next-text capture per bot for Yaz and Not ekle (capture.ts).
  const capture = new NextTextCapture(() => hub.now());
  const offCommands = wireCommands(hub, { ...deps.commands, capture });
  const rich = wireRichAsks(hub, { snapshot, capture, shoot: deps.shoot ?? shootPreviewPng, thumb: deps.thumb ?? pageThumbJpeg, ...(deps.renderPdf ? { renderPdf: deps.renderPdf } : {}), renderWhiteboard });
  setRichAsks(rich);

  const prevExtras = hub.answerExtras;
  // The project's ignore rule reads the answer's pictures as it reads the stage's.
  const ignore = deps.isGitIgnored ? { isGitIgnored: deps.isGitIgnored } : {};
  hub.answerExtras = (ab, text, sid) => sendAnswerBlocks(hub, ab, text, sid, { snapshot, tunnelHost, ...ignore });
  const prevAlbum = hub.answerAlbum;
  hub.answerAlbum = (ab, text, sid) => sendCaptionedAnswer(hub, ab, text, sid, ignore);
  const prevIntercept = hub.interceptText;
  hub.interceptText = async (ab, msg) => (await rich.takeNote(ab, msg)) || (prevIntercept ? prevIntercept(ab, msg) : false);
  const prevRich = hub.richQuestion;
  const prevDrawn = hub.richDrawn;
  hub.richDrawn = (id) => rich.drawnOf(id) ?? (prevDrawn ? prevDrawn(id) : undefined);
  hub.richQuestion = async (ab, sid, q) => (!q.isPermission && !!await rich.send(ab, { kind: 'pending', sessionId: sid, requestId: q.requestId }, richQuestionsOf(q.questions), { title: q.title, sessionId: sid }))
    || (prevRich ? prevRich(ab, sid, q) : false);

  const prevButton = hub.extraButton;
  hub.extraButton = async (ab, rec, idx) => {
    const d = rec.data ?? {};
    if (rec.kind === 'confirm' && typeof d.rich === 'string') return rich.onButton(ab, d, idx, rec.messageId);
    if (rec.kind === 'confirm' && (d.action === 'ask-pick' || d.action === 'ask-confirm')) return onAskButton(hub, ab, d, idx);
    if (rec.kind === 'confirm' && d.action === 'learned-undo') return onLearnedButton(hub, ab, d);
    if (rec.kind === 'approval' && typeof d.automation === 'string') return onAutomationButton(hub, ab, d, idx);
    return prevButton ? prevButton(ab, rec, idx) : LINES[langOf(ab)].stale;
  };

  return () => {
    offPresenter();
    offCommands();
    setRichAsks(null);
    hub.answerExtras = prevExtras;
    hub.answerAlbum = prevAlbum;
    hub.interceptText = prevIntercept;
    hub.richQuestion = prevRich;
    hub.richDrawn = prevDrawn;
    hub.extraButton = prevButton;
  };
}
