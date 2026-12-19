import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChatSession, PendingQuestion } from '../chatSession';
import type { QuestionSpec } from '../../../lib/chatProtocol';
import { HtmlView } from './HtmlView';
import { useInAppChat } from './appChatContext';
import { loneMedia, usePreviewHtml } from './previewImages';
import { MediaEmbed } from './MediaEmbed';
import { Lightbox } from './Lightbox';
import { FullscreenOverlay } from '../../layout/FullscreenOverlay';
import { agentFileUrl } from '../../../api/client';
import { useVaultId } from '../../../context/VaultContext';
import {
  allValues, choose, firstUnansweredIndex, isAnswered, isBoard, isComplete, soloPreviewIndex,
  isSwipeDeck, numberValue, optionLetter, pickFor, resolveAnswers, resolveNotes, setText,
  setValue, textRole, togglePick, unclearMessage, ALREADY_ANSWERED_MESSAGE, type SurveyPicks,
} from './surveyAnswers';
import { markSurveyDraftSent, readSurveyDraft, surveyDraftOwner, writeSurveyDraft } from './surveyDrafts';
import { RECONNECT_CHIP_DELAY_MS } from './reconnectChip';
import { descriptionHtml } from './surveyDescription';
import { recordPhoneEvent } from '../../../lib/phoneConnLog';
import { noteOwnerWrote } from '../../../lib/ownerAtMac';
import { useI18n, useOwnerCardT } from '../../../context/I18nContext';
import { AgentAvatar } from '../../agents/AgentAvatar';

/**
 * AskUserQuestion, state 5 — a card built to be answered COLD.
 *
 * The owner runs several sessions at once and reaches a question from a notification, not
 * from reading the turn that led to it (report 2026-09-26: "soruyu tam olarak anlayamıyor").
 * So the card leads with CONTEXT before the question: the call's `title` as a strip ("what
 * we were doing"), then the question, then its `description` ("why I am asking"). Both
 * fields exist only because the chat spawn switches the CLI's extended questions on
 * (`CHAT_QUESTION_ENV` in `agent-chat.ts`); the briefing tells the agent to always fill them.
 *
 * WHAT A QUESTION LOOKS LIKE follows what it asks:
 *   • options as rows — the default;
 *   • two or more options with a `preview` — an A/B/C BOARD of tiles, each drawing its preview
 *     in the `dream-html` sandbox (project pictures inlined by `previewImages.ts`), each with a
 *     fullscreen door, because "this one or that one" is answered by LOOKING; an option with
 *     no preview is a plain row under the tiles;
 *   • exactly ONE option with a `preview` — nothing to compare: the preview is drawn once across
 *     the card at the card's type size, its option named above it, plain rows under it, and an
 *     "Open whole" bar when it is taller than its window (owner 2026-10-30: a half-width tile
 *     beside an empty "No preview" twin, at the chat's 17 px, could not be read);
 *   • `metadata.source: "swipe"` over two-way questions — a SWIPE DECK: drag right for the
 *     first option, left for the second, ←/→ or the two buttons for the same thing;
 *   • `kind: "text"` — a text box; `kind: "number"` — a slider with its value.
 *
 * ONE FREE-TEXT FIELD, ALWAYS VISIBLE, under every choice: a note on the pick, or — with
 * nothing picked, or "Other" picked — the answer itself (see `surveyAnswers.ts`). The old
 * "Other" row GREW a textarea on click; the card sits at the foot of a transcript that
 * follows the bottom, so that growth shoved the question up and away mid-answer. The row is
 * back, but picking it only re-labels and focuses the field that is already there. Nothing
 * on this card changes height because of a click — only because of typing.
 *
 * Every preview has a FULLSCREEN door — an HTML one through `HtmlView`, a picture through the
 * shared `Lightbox`, a clip through a full-window player. Those overlays are PORTALED, and
 * React bubbles a portal's events through the component tree, so every handler here that
 * votes, drags or pages first checks the event came from its own DOM.
 *
 * MULTI-QUESTION CARDS PAGE HORIZONTALLY, one question per page (owner call, 2026-07-26):
 * stacking made a two-question card taller than the pane. The dots and the `n left` jump
 * carry "how much is left" instead of scroll distance.
 *
 * "UNCLEAR — ASK AGAIN" answers the call with a deny whose message tells the agent how to
 * re-ask (see `unclearMessage`): a card nobody can parse should cost one click, not a guess.
 *
 * The receipt after Submit is local and brief: `ChatSession` removes the answered item from
 * `pending` optimistically, so the card unmounts on the next tick.
 *
 * THE PICKS OUTLIVE THE CARD (`draftKey`, chat/surveyDrafts.ts): a reattach that re-sends the
 * same ask, or a phone leaving the chat and coming back, remounts this card, and the owner's
 * pick, note and page come back with it. A SUBMIT THAT COULD NOT BE WRITTEN is never a dead
 * button and never a lost answer: the picks stay, the footer says it is waiting for the
 * connection, and the session is asked to reconnect now. Nothing re-sends by itself.
 */

/** What the card needs from its host: an answer, and a way to decline. A chat session is one;
 *  the #agents channel mounts the same card over an automation's question with an adapter
 *  (`AgentQuestionBlock`), so an agent asks exactly the way Chat asks. */
export type SurveyHost = Pick<ChatSession, 'answer' | 'answerQuestion'>;

/** The answered card: what was asked about, and what was chosen (or that it was sent back as
 *  unclear). Also what the Super Agent's chat draws where the owner's answer to its question
 *  sits in the transcript (super/SuperQuestionCard.tsx), so both read the same. */
export function SurveyReceipt({ title, unclear, already, values, asker, note }: { title?: string; unclear: boolean; already?: boolean; values: readonly string[]; asker?: SurveyAsker; note?: string }) {
  const t = useOwnerCardT();
  const { vault: projectName } = useVaultId();
  // ONE quiet line, no frame (D9): who asked, what he chose, and what it was about.
  const who = asker?.name || projectName || '';
  const said = already
    ? t('chat.survey.receiptAlready')
    : unclear
    ? t('chat.survey.receiptUnclear')
    : t('chat.survey.receiptChose').replace('{values}', values.join(', ') || '—');
  return (
    <div className="chat-surveycard" data-state="submitted">
      <div className="chat-surveycard-receipt" title={[who, said, title].filter(Boolean).join(' · ')}>
        <span className="chat-surveycard-receipt-check" aria-hidden>{unclear || already ? '↺' : '✓'}</span>
        {who && <span className="chat-surveycard-receipt-who">{who}</span>}
        {who && <span className="chat-surveycard-sep" aria-hidden>·</span>}
        <span className="chat-surveycard-receipt-said">{said}</span>
        {title && <span className="chat-surveycard-sep" aria-hidden>·</span>}
        {title && <span className="chat-surveycard-receipt-about">{title}</span>}
      </div>
      {note && <p className="chat-surveycard-receipt-note" role="status">{note}</p>}
    </div>
  );
}

/** Who asks, when it is not the project: a team member (MemberAskCard), drawn with its face and
 *  an Open that brings its thread. */
export interface SurveyAsker { name: string; slug?: string; hasPhoto?: boolean; onOpen?: () => void }

/** The card's one head line (D3): pink dot · who asks · what about, and for a member its Open. */
function HeadLine({ who, asker, about, pill }: { who: string; asker?: SurveyAsker; about: string; pill?: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="chat-surveycard-headline">
      <span className="chat-surveycard-waitdot" aria-hidden />
      {asker && <AgentAvatar slug={asker.slug ?? ''} title={asker.name} hasPhoto={asker.hasPhoto ?? false} size={18} />}
      {who && <span className="chat-surveycard-who" data-testid="survey-who">{who}</span>}
      {who && about && <span className="chat-surveycard-sep" aria-hidden>·</span>}
      {about && <span className="chat-surveycard-about">{about}</span>}
      {pill}
      {asker?.onOpen && (
        <button type="button" className="chat-surveycard-open" data-testid="super-member-open" disabled={!asker.slug} onClick={asker.onOpen}>
          {t('owner.answer.open')}
        </button>
      )}
    </div>
  );
}

/** A card the question is about, open elsewhere to be READ (a Super Agent's report card on its
 *  stage): the card names it in one line, and a click brings it into view. */
export interface SurveyRead { id: string; title: string; onOpen: () => void }

export function SurveyCard({ item, session, draftKey, connected, reads, asker, notSent, receiptNote }: {
  item: PendingQuestion;
  /** A team member asks (MemberAskCard): its face and name replace the project, with its Open. */
  asker?: SurveyAsker;
  session: SurveyHost & { reconnectSoon?: () => void };
  /** Keep the picks outside the card under this key (a chat pane passes one; hosts that do not
   *  keep today's card-local state). */
  draftKey?: string;
  /** The session's socket is open. `false` turns a tap on Submit into a held answer. */
  connected?: boolean;
  /** What the question points at to be read (owner 2026-10-30: information is read on its own
   *  card, the question carries only the decision). */
  reads?: readonly SurveyRead[];
  /** The last answer was handed off and came back refused (the phone's route): the footer says
   *  so, the picks stay, and another tap sends again. Never a silent card that just reappears. */
  notSent?: boolean;
  /** One line under the receipt once it is sent: what his answer did not do (a step card's pick
   *  from a window that cannot prove it is his went as a message and approved nothing). */
  receiptNote?: string;
}) {
  const { t } = useI18n();
  // Which project is asking (owner 2026-11-24: a question read as if it came from another project).
  const { vault: projectName } = useVaultId();
  // An app chat draws no assistant-written HTML (`appChatContext.ts`): the options keep their
  // labels and descriptions, the previews go, and the card says so.
  const htmlOff = useInAppChat();
  const previewsOff = htmlOff && item.questions.some((q) => q.options.some((o) => o.preview));
  const questions = useMemo(
    () => (previewsOff ? item.questions.map((q) => ({ ...q, options: q.options.map(({ preview: _p, ...o }) => o) })) : item.questions),
    [item.questions, previewsOff],
  );
  // Read once, at mount: the store is the card's memory across a remount, not a live source.
  const [restored] = useState(() => (draftKey ? readSurveyDraft(draftKey, questions.map((q) => q.question)) : null));
  const [picks, setPicks] = useState<SurveyPicks>(() => restored?.picks ?? {});
  const [submitted, setSubmitted] = useState<null | 'answered' | 'unclear' | 'already'>(null);
  const [page, setPage] = useState(() => restored?.page ?? 0);
  /** A tap could not be written: the footer says so until the connection is back. */
  const [held, setHeld] = useState(false);
  /** The connection has been down long enough to be worth saying (the chip's own rule). */
  const [longDown, setLongDown] = useState(false);

  // Functional updaters write `picks` and `page` from many places; persisting from an effect
  // catches every one of them.
  useEffect(() => {
    if (draftKey && !submitted) writeSurveyDraft(draftKey, picks, page);
  }, [draftKey, picks, page, submitted]);

  useEffect(() => {
    if (!draftKey) return;
    const { claudeId, requestId } = surveyDraftOwner(draftKey);
    recordPhoneEvent('card-mount', claudeId, { requestId });
  }, [draftKey]);

  useEffect(() => {
    if (connected !== false) { setHeld(false); setLongDown(false); return; }
    const id = setTimeout(() => setLongDown(true), RECONNECT_CHIP_DELAY_MS);
    return () => clearTimeout(id);
  }, [connected]);
  const waiting = (connected === false && (held || longDown)) || !!notSent;

  const total = questions.length;
  const swipe = isSwipeDeck(questions, item.source);
  // Clamped rather than trusted: `page` is the only piece of card state that can outrun
  // the data it indexes, and an out-of-range page would translate the track into blank.
  const current = Math.min(page, Math.max(0, total - 1));
  const onLastPage = current >= total - 1;

  const complete = isComplete(questions, picks);
  const values = allValues(questions, picks);
  const nextGap = firstUnansweredIndex(questions, picks);   // -1 once nothing is left

  const pageEls = useRef<Array<HTMLDivElement | null>>([]);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  /** The page sliding out, drawn over the viewport only while the height slides (D7). */
  const [leaving, setLeaving] = useState<{ index: number; dir: 1 | -1 } | null>(null);
  /** The viewport's height when the page change began. */
  const fromH = useRef<number | null>(null);
  /** Ends the running slide at once (a new page change, an unmount). */
  const endSlide = useRef<(() => void) | null>(null);

  /**
   * NO HEIGHT AT REST (D7, owner 2026-11-26: "None of these" was cut off). Only the ACTIVE page
   * takes layout, so the viewport is as tall as that page by itself, and a page that grows (a
   * note wrapping, a preview reporting its height, the column reflowing) grows the card. A
   * measured height lives ONLY while the height slides from the old page's to the new one's,
   * and every way a slide ends (its transition, a cancelled transition, a fallback timer, a new
   * page change, an unmount) gives the viewport back to `auto`.
   */
  useLayoutEffect(() => {
    if (!leaving) return undefined;
    const vp = viewportRef.current;
    const to = pageEls.current[current];
    const from = fromH.current;
    let done = false;
    let timer = 0;
    const onEnd = (e: TransitionEvent) => { if (e.target === vp && e.propertyName === 'height') release(); };
    function release() {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      vp?.removeEventListener('transitionend', onEnd);
      vp?.removeEventListener('transitioncancel', onEnd);
      if (vp) { vp.style.height = ''; delete vp.dataset.sliding; }
      if (endSlide.current === release) endSlide.current = null;
      setLeaving(null);
    }
    endSlide.current = release;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!vp || !to || from == null || reduce) { release(); return release; }
    const toH = to.getBoundingClientRect().height;
    if (Math.abs(toH - from) < 0.5) { release(); return release; }
    vp.dataset.sliding = '';
    vp.style.height = `${from}px`;
    void vp.offsetHeight;   // commit the from-height so the change below transitions
    vp.style.height = `${toH}px`;
    vp.addEventListener('transitionend', onEnd);
    vp.addEventListener('transitioncancel', onEnd);
    const ms = (parseFloat(getComputedStyle(vp).transitionDuration) || 0) * 1000;
    timer = window.setTimeout(release, ms + 50);
    return release;
  }, [leaving, current]);
  useEffect(() => () => endSlide.current?.(), []);

  const go = (next: number) => {
    const target = Math.max(0, Math.min(total - 1, next));
    if (target === current) return;
    endSlide.current?.();
    fromH.current = viewportRef.current ? viewportRef.current.getBoundingClientRect().height : null;
    setLeaving({ index: current, dir: target > current ? 1 : -1 });
    setPage(target);
  };

  // Keyboard users must land ON the new question, not keep focus on a Next button that may
  // have just become disabled (or on the page now sliding out, which is inert). It is in
  // layout from the first frame of the slide. `preventScroll` because this card lives in an
  // auto-scrolling transcript — focusing must never yank the conversation.
  useLayoutEffect(() => {
    if (!leaving) return;
    const to = pageEls.current[current];
    if (!to) return;
    to.focus({ preventScroll: true });
    to.dataset.enter = leaving.dir > 0 ? 'next' : 'prev';
    const clear = () => { delete to.dataset.enter; };
    to.addEventListener('animationend', clear, { once: true });
    window.setTimeout(clear, 600);   // an animation that never ran (reduced motion) ends no event
  }, [leaving, current]);

  const waitingKey = notSent && connected !== false ? 'chat.survey.notSent' : 'chat.survey.waiting';
  const waitingLine = (
    <span className="chat-surveycard-waiting" role="status" title={t(`${waitingKey}Detail`)} aria-label={t(`${waitingKey}Detail`)}>
      {t(waitingKey)}
    </span>
  );

  /** Not written: keep everything, say so, and ask for the connection now. */
  const hold = () => {
    setHeld(true);
    if (draftKey) {
      const { claudeId, requestId } = surveyDraftOwner(draftKey);
      recordPhoneEvent('submit-held', claudeId, { requestId, reason: 'offline' });
    }
    session.reconnectSoon?.();
  };

  /** Set once an answer was WRITTEN: a second Submit or ⌘↵ in the same tick (before `submitted`
   *  re-renders the card) sends nothing (C2). A held answer leaves it unset, so Submit stays live. */
  const sent = useRef(false);

  const submit = () => {
    if (!complete || submitted || sent.current) return;
    if (connected === false) { hold(); return; }
    if (!session.answerQuestion(item.requestId, questions, resolveAnswers(questions, picks), resolveNotes(questions, picks))) { hold(); return; }
    // His answer, on this card, now: the one place a question card says so (lib/ownerAtMac.ts).
    noteOwnerWrote();
    sent.current = true;
    // Written is not arrived: the picks stay until the turn moves on (surveyDrafts.ts).
    if (draftKey) markSurveyDraftSent(draftKey);
    setSubmitted('answered');
  };

  const unclear = () => {
    if (submitted || sent.current) return;
    if (connected === false) { hold(); return; }
    if (!session.answer(item.requestId, { behavior: 'deny', message: unclearMessage(questions, picks) })) { hold(); return; }
    noteOwnerWrote();
    sent.current = true;
    if (draftKey) markSurveyDraftSent(draftKey);
    setSubmitted('unclear');
  };

  /** "Already answered": he said it earlier in the chat; the asker is sent back to his words. */
  const alreadyAnswered = () => {
    if (submitted || sent.current) return;
    if (connected === false) { hold(); return; }
    if (!session.answer(item.requestId, { behavior: 'deny', message: ALREADY_ANSWERED_MESSAGE })) { hold(); return; }
    noteOwnerWrote();
    sent.current = true;
    if (draftKey) markSurveyDraftSent(draftKey);
    setSubmitted('already');
  };

  /** ⌘/Ctrl+Enter out of a text field: send when nothing is left to answer, otherwise move
   *  to what IS left — the same "I'm done with this page" gesture either way. */
  const commit = () => {
    if (complete) submit();
    else if (nextGap >= 0) go(nextGap);
  };

  // The swipe decides AFTER its throw animation, from a timer — read the latest picks, not
  // the ones this render closed over (a note typed mid-throw must not be dropped).
  const picksRef = useRef(picks);
  picksRef.current = picks;

  /** A swipe decides the question and moves on to whatever is still open. */
  const decide = (q: QuestionSpec, label: string) => {
    const next = choose(picksRef.current, q, label);
    setPicks(next);
    const gap = firstUnansweredIndex(questions, next);
    if (gap >= 0) go(gap);
  };

  // The key table (C3). Only a key that started in this card's own DOM counts (not one pressed
  // inside an open fullscreen preview), and never one inside the more menu.
  //   ⌘/Ctrl+↵ — anywhere in the card, the text field included: send, or go to what is left;
  // the rest never fire while the caret is in a text field, where they are ordinary typing:
  //   ← / →    — page the card, or in the swipe deck: pick the second / first option;
  //   1-9      — pick that option on the page you are looking at;
  //   N+1      — (one past the last option) move to the own-answer row, typing nothing.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!ownEvent(e)) return;
    if ((e.target as HTMLElement).closest('.chat-surveycard-menu')) return;   // the more menu's own keys
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === 'Enter') { e.preventDefault(); commit(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    const q = questions[current];
    if (swipe && q && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      decide(q, q.options[e.key === 'ArrowRight' ? 0 : 1].label);
      return;
    }
    if (total > 1 && e.key === 'ArrowRight') { e.preventDefault(); go(current + 1); return; }
    if (total > 1 && e.key === 'ArrowLeft') { e.preventDefault(); go(current - 1); return; }
    const n = Number(e.key);
    if (!q || (q.kind ?? 'choice') !== 'choice' || !Number.isInteger(n) || n < 1 || n > 9) return;
    if (n <= q.options.length) {
      e.preventDefault();
      setPicks((prev) => togglePick(prev, q, q.options[n - 1].label));
    } else if (n === q.options.length + 1) {
      e.preventDefault();
      pageEls.current[current]?.querySelector<HTMLTextAreaElement>('.chat-surveycard-fieldinput')?.focus({ preventScroll: true });
    }
  };

  // The head line's "what about": the call's title; a lone question's header when it has none.
  const about = item.title || (total === 1 ? questions[0]?.header ?? '' : '');
  const who = asker?.name || projectName || '';

  if (submitted) return <SurveyReceipt title={item.title} unclear={submitted === 'unclear'} already={submitted === 'already'} values={values} asker={asker} note={receiptNote} />;

  // The footer's hint names only a key that works now (C3): before any pick the number keys,
  // after a pick or a word ⌘↵. Shown on a pointer device while the card has focus (CSS).
  const cq = questions[current];
  const cKind = cq?.kind ?? 'choice';
  const cPick = cq ? pickFor(picks, cq.question) : null;
  const touched = !!cPick && (cPick.chosen.length > 0 || !!cPick.text.trim() || cKind === 'number');
  const keysOn = !!cq && cKind === 'choice' && !swipe && !isBoard(cq) && soloPreviewIndex(cq) < 0;
  const hint = touched
    ? <span className="chat-surveycard-hint">{complete ? t('chat.survey.hintSubmit') : t('chat.survey.hintContinue')}</span>
    : keysOn && cq
    ? <PickHint n={cq.options.length} />
    : null;

  return (
    <div className={`chat-surveycard${swipe ? ' swipe' : ''}`} onKeyDown={onKeyDown} tabIndex={-1}>
      <HeadLine
        who={who}
        asker={asker}
        about={about}
        pill={swipe ? <span className="chat-surveycard-pill"><span aria-hidden>❓</span> {t('chat.survey.swipe')}</span> : undefined}
      />

      {previewsOff && <p className="chat-html-off" role="note" data-model-html-off="">{t('appChat.previewsOff')}</p>}

      {reads?.map((r) => (
        <button key={r.id} type="button" className="chat-surveycard-read" onClick={r.onOpen} data-card={r.id}>
          <span className="chat-surveycard-read-label">{t('chat.survey.toRead')}</span>
          <span className="chat-surveycard-read-title">{r.title}</span>
          <span className="chat-surveycard-read-go">{t('chat.survey.toReadOpen')} →</span>
        </button>
      ))}

      {/* Only the active page takes layout (D7): an off page is out of flow and hidden; the page
          sliding out is drawn over the viewport until the height slide ends. */}
      <div className="chat-surveycard-viewport" ref={viewportRef}>
        <div className="chat-surveycard-track">
          {questions.map((q, i) => (
            <div
              key={q.question}
              ref={(el) => { pageEls.current[i] = el; }}
              className="chat-surveycard-block chat-surveycard-page"
              tabIndex={-1}
              data-off={i !== current && leaving?.index !== i ? '' : undefined}
              data-leave={leaving?.index === i && i !== current ? (leaving.dir > 0 ? 'next' : 'prev') : undefined}
              // An off-screen page still has real controls in it. `inert` is what keeps
              // Tab, the a11y tree and click targets inside the page you can see.
              inert={i !== current}
            >
              {total > 1 && q.header && <span className="chat-surveycard-helper">{q.header}</span>}
              <p
                className="chat-surveycard-title"
                // A text question is answered by typing: a click on it goes to its field.
                onClick={(q.kind ?? 'choice') === 'text' ? (e) => {
                  e.currentTarget.parentElement?.querySelector<HTMLTextAreaElement>('.chat-surveycard-fieldinput')?.focus({ preventScroll: true });
                } : undefined}
              >{q.question}</p>
              {q.description && <SurveyDescription text={q.description} />}
              {i === 0 && item.body && <SurveyBody text={item.body} />}
              <QuestionBody
                q={q}
                picks={picks}
                swipe={swipe}
                onPicks={setPicks}
                onDecide={(label) => decide(q, label)}
              />
            </div>
          ))}
        </div>
      </div>

      <div className="chat-surveycard-foot">
        {/* One progress signal: the dots (filled = answered, big = here), also the way to jump.
            They hide while the waiting line is drawn beside the buttons, so nothing reflows. */}
        <div className="chat-surveycard-footlead">
          {total > 1 && (
            <div className="chat-surveycard-pager" data-waiting={waiting || undefined}>
              <div className="chat-surveycard-dots">
                {questions.map((q, i) => (
                  <button
                    key={q.question}
                    type="button"
                    className={`chat-surveycard-dot${i === current ? ' on' : ''}${isAnswered(q, picks) ? ' done' : ''}`}
                    aria-label={`${t('chat.survey.questionN').replace('{n}', String(i + 1)).replace('{total}', String(total))}${isAnswered(q, picks) ? ` — ${t('chat.survey.answered')}` : ''}`}
                    aria-current={i === current || undefined}
                    onClick={() => go(i)}
                  >
                    <span className="chat-surveycard-dot-i" aria-hidden />
                  </button>
                ))}
              </div>
            </div>
          )}
          {!waiting && hint}
        </div>

        <div className="chat-surveycard-actions">
          {waiting && <span className="chat-surveycard-waiting-beside">{waitingLine}</span>}
          <MoreMenu onUnclear={unclear} onAlready={alreadyAnswered} />
          {total > 1 && current > 0 && (
            <button
              type="button"
              className="chat-surveycard-arrow"
              onClick={() => go(current - 1)}
              aria-label={t('chat.survey.prev')}
              title={t('chat.survey.prev')}
            >‹</button>
          )}
          {onLastPage || swipe ? (
            <button type="button" className="chat-btn primary chat-surveycard-go" disabled={!complete} onClick={submit}>
              {t('chat.survey.submit')} <span aria-hidden>→</span>
            </button>
          ) : (
            <button type="button" className="chat-btn primary chat-surveycard-go" onClick={() => go(current + 1)}>
              {t('chat.survey.next')} <span aria-hidden>→</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** "Unclear, ask again" and "Already answered": rare, so one small menu instead of two links
 *  that crowd the footer. Closes on a click elsewhere and on Escape. */
function MoreMenu({ onUnclear, onAlready }: { onUnclear: () => void; onAlready: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const pick = (fn: () => void) => () => { setOpen(false); fn(); };
  return (
    <div
      className="chat-surveycard-more"
      ref={box}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); box.current?.querySelector<HTMLButtonElement>('.chat-surveycard-more-btn')?.focus(); }
      }}
    >
      <button
        type="button"
        className="chat-surveycard-arrow chat-surveycard-more-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('chat.survey.more')}
        title={t('chat.survey.more')}
        onClick={() => setOpen((o) => !o)}
      ><span aria-hidden>⋯</span></button>
      {open && (
        <div className="chat-surveycard-menu" role="menu">
          <button type="button" role="menuitem" className="chat-surveycard-menuitem" onClick={pick(onUnclear)}>{t('chat.survey.unclear')}</button>
          <button type="button" role="menuitem" className="chat-surveycard-menuitem" onClick={pick(onAlready)}>{t('chat.survey.already')}</button>
        </div>
      )}
    </div>
  );
}

// ─── One question's answering surface ───────────────────────────────────────────────

/** True when a React event started in this element's own DOM — not in a portaled overlay
 *  (a fullscreen preview) that React bubbles through the component tree anyway. */
function ownEvent(e: React.SyntheticEvent<HTMLElement>): boolean {
  return e.currentTarget.contains(e.target as Node);
}

function QuestionBody({ q, picks, swipe, onPicks, onDecide }: {
  q: QuestionSpec;
  picks: SurveyPicks;
  swipe: boolean;
  onPicks: (update: (prev: SurveyPicks) => SurveyPicks) => void;
  onDecide: (label: string) => void;
}) {
  const kind = q.kind ?? 'choice';
  const pick = pickFor(picks, q.question);

  if (kind === 'number') {
    const value = numberValue(q, picks);
    const min = q.min ?? 0;
    const max = q.max ?? Math.max(min + 10, value);
    return (
      <div className="chat-surveycard-number">
        <input
          type="range"
          className="chat-surveycard-range"
          min={min}
          max={max}
          step={q.step ?? 1}
          value={value}
          aria-label={q.question}
          onChange={(e) => onPicks((prev) => setValue(prev, q, Number(e.target.value)))}
        />
        <span className="chat-surveycard-numvalue">
          {value}{q.unit ? <span className="chat-surveycard-unit"> {q.unit}</span> : null}
        </span>
      </div>
    );
  }

  const role = kind === 'text' ? 'answer' : textRole(q, picks);
  const fieldProps = {
    q,
    value: pick.text,
    role,
    other: !!pick.other,
    pickedLabel: pick.chosen.join(', '),
    onChange: (text: string) => onPicks((prev) => setText(prev, q, text)),
  } as const;

  if (kind === 'text') return <FreeField {...fieldProps} />;

  if (swipe) {
    return (
      <>
        <SwipeFace q={q} chosen={pick.chosen[0]} onDecide={onDecide} />
        <FreeField {...fieldProps} />
      </>
    );
  }

  // A choice question: the options as rows, and his own answer as the LAST row (D5), one list.
  const rows = (indexes: readonly number[], lettered: boolean) => (
    <OptionRows
      q={q}
      indexes={indexes}
      lettered={lettered}
      chosen={pick.chosen}
      onToggle={(label) => onPicks((prev) => togglePick(prev, q, label))}
    />
  );
  // The own row's key: one past the last option (it moves the caret there), ✎ once it is a note
  // on a pick, nothing past 9 or where the options wear letters.
  const own = (lettered: boolean) => (
    <FreeField
      {...fieldProps}
      row
      cap={role === 'note' ? '✎' : lettered || q.options.length + 1 > 9 ? '' : String(q.options.length + 1)}
    />
  );
  const plain = q.options.flatMap((o, i) => (o.preview ? [] : [i]));

  if (isBoard(q)) {
    // Tiles for what is compared by looking; an option with nothing to show is a plain row
    // under them, never an empty "No preview" tile the size of the others (owner 2026-10-30).
    return (
      <>
        <div className="chat-surveycard-board" role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
          {q.options.map((o, i) => (o.preview ? (
            <BoardTile
              key={o.label}
              letter={optionLetter(i)}
              label={o.label}
              description={o.description}
              preview={o.preview}
              multi={!!q.multiSelect}
              on={pick.chosen.includes(o.label)}
              onToggle={() => onPicks((prev) => togglePick(prev, q, o.label))}
            />
          ) : null))}
        </div>
        <div className="chat-surveycard-options">
          {plain.length > 0 && rows(plain, true)}
          {own(true)}
        </div>
      </>
    );
  }

  const solo = soloPreviewIndex(q);
  if (solo >= 0) {
    const o = q.options[solo];
    return (
      <>
        <SoloPreview letter={optionLetter(solo)} label={o.label} preview={o.preview as string} />
        <div className="chat-surveycard-options">
          {rows(q.options.map((_, i) => i), true)}
          {own(true)}
        </div>
      </>
    );
  }

  return (
    <div className="chat-surveycard-options">
      {rows(q.options.map((_, i) => i), false)}
      {own(false)}
    </div>
  );
}

/** "Pick with 1 2 3, or type": the number keys of this page, in the footer (C3). */
function PickHint({ n }: { n: number }) {
  const { t } = useI18n();
  const [before, after = ''] = t('chat.survey.pickHint').split('{keys}');
  const keys = Array.from({ length: Math.min(n, 9) }, (_, i) => i + 1);
  return (
    <span className="chat-surveycard-hint">
      {before}
      {keys.map((k, i) => <span key={k}>{i > 0 ? ' ' : ''}<kbd>{k}</kbd></span>)}
      {after}
    </span>
  );
}

/** Options as rows, each led by its key-cap: the number that picks it, which is also the mark
 *  of a pick (D4). `lettered`: the card also shows a preview naming options by letter, so each
 *  row wears its letter instead. */
function OptionRows({ q, indexes, lettered, chosen, onToggle }: {
  q: QuestionSpec;
  indexes: readonly number[];
  lettered: boolean;
  chosen: readonly string[];
  onToggle: (label: string) => void;
}) {
  return (
    <>
      {indexes.map((i) => {
        const o = q.options[i];
        const on = chosen.includes(o.label);
        return (
          <button
            key={o.label}
            type="button"
            className={`chat-surveycard-opt${on ? ' on' : ''}`}
            aria-pressed={on}
            onClick={() => onToggle(o.label)}
          >
            {lettered ? (
              <span className="chat-surveycard-tile-letter" aria-hidden>{on ? '✓' : optionLetter(i)}</span>
            ) : (
              <span className={`chat-surveycard-key${q.multiSelect ? ' multi' : ''}`} aria-hidden>{i < 9 ? i + 1 : ''}</span>
            )}
            <span className="chat-surveycard-opt-body">
              <span className="chat-surveycard-opt-title">{o.label}</span>
              {o.description && <span className="chat-surveycard-opt-desc">{o.description}</span>}
            </span>
          </button>
        );
      })}
    </>
  );
}

/**
 * The one preview of a question (`soloPreviewIndex`), read rather than compared: across the
 * card's width at the card's own type size, headed by the option it belongs to. A preview taller
 * than its window fades out over an "Open whole" bar that opens it full screen; a lone picture or
 * clip keeps its own door.
 */
function SoloPreview({ letter, label, preview }: { letter: string; label: string; preview: string }) {
  const { t } = useI18n();
  const { vault } = useVaultId();
  const media = loneMedia(preview);
  const html = usePreviewHtml(preview);
  const [full, setFull] = useState(false);
  const windowRef = useRef<HTMLDivElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = windowRef.current;
    if (!el || media) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 2);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [media, html]);
  return (
    <div className="chat-surveycard-solo" data-overflows={overflows || undefined}>
      <div className="chat-surveycard-solo-head">
        <span className="chat-surveycard-tile-letter" aria-hidden>{letter}</span>
        <span className="chat-surveycard-solo-label">{label}</span>
      </div>
      <div className="chat-surveycard-solo-window" ref={windowRef}>
        {media
          ? <MediaPreview kind={media.kind} path={media.src} src={agentFileUrl(vault, media.src, { raw: true })} />
          : html ? <HtmlView html={html} full={full} onFull={setFull} /> : null}
      </div>
      {overflows && (
        <button type="button" className="chat-surveycard-solo-more" onClick={() => setFull(true)}>
          <span aria-hidden>⛶</span> {t('chat.survey.openWhole')}
        </button>
      )}
    </div>
  );
}

/**
 * The always-on text field. Its placeholder says what the text will MEAN — a note on the
 * pick, or the answer itself — so the one field never reads as ambiguous. It grows only as
 * the user types past a line; a click never resizes it. On a choice question it is the LAST
 * ROW of the options (`row`), led by a key-cap like theirs. ⌘↵ is the card's, not the field's
 * (one handler, one answer: C2).
 */
function FreeField({ q, value, role, other, pickedLabel, onChange, row = false, cap = '' }: {
  q: QuestionSpec;
  value: string;
  role: 'note' | 'answer';
  other: boolean;
  pickedLabel: string;
  onChange: (text: string) => void;
  row?: boolean;
  cap?: string;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const { t } = useI18n();
  const placeholder = role === 'note'
    ? t('chat.survey.noteOn').replace('{pick}', pickedLabel)
    : (q.kind === 'text'
      ? (q.placeholder ?? t('chat.survey.typeAnswer'))
      : other
        ? (q.multiSelect && pickedLabel ? t('chat.survey.ownNextTo').replace('{pick}', pickedLabel) : t('chat.survey.own'))
        : t('chat.survey.none'));

  // Auto-grow to what it SHOWS, from one line: the text, or while empty the placeholder (a
  // note's placeholder names the pick and can wrap; owner 2026-11-26, nothing cut off). Measured
  // in a layout effect so the height lands in the frame that needed it, and again when the
  // field's width changes (the column reflowing).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const fit = () => {
      const empty = el.value === '';
      if (empty) el.value = el.placeholder;   // measured, then put back in the same frame
      el.style.height = 'auto';
      const h = el.scrollHeight;
      if (empty) el.value = '';
      el.style.height = `${h}px`;
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    let width = el.getBoundingClientRect().width;
    const ro = new ResizeObserver(() => {
      const w = el.getBoundingClientRect().width;
      if (Math.abs(w - width) < 0.5) return;
      width = w;
      fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, placeholder]);

  return (
    <div
      className={`chat-surveycard-field${row ? ' chat-surveycard-own' : ''}`}
      // A click anywhere on the row (its key-cap, its padding) puts the caret in it.
      onMouseDown={row ? (e) => { if (e.target !== ref.current) { e.preventDefault(); ref.current?.focus({ preventScroll: true }); } } : undefined}
    >
      {row && <span className="chat-surveycard-key own" aria-hidden>{cap}</span>}
      <textarea
        ref={ref}
        className="chat-surveycard-fieldinput"
        rows={1}
        value={value}
        placeholder={placeholder}
        aria-label={(role === 'note' ? t('chat.survey.noteAria') : t('chat.survey.ownAria')).replace('{q}', q.question)}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/**
 * A Super `ask`'s body: what the answer is about (the draft a yes sends, word for word; the
 * finding), drawn whole inside the card (owner 2026-12-15: "Taslak bu kartın hemen üstünde" with
 * nothing above it on his phone; a card is read cold, on a surface with no stage). Never folded:
 * he decides on exactly this text. Light markdown, like the description.
 */
function SurveyBody({ text }: { text: string }) {
  // One { __html } object per text, so React never rewrites the same HTML on a commit (use-chat-scroller pin).
  const inner = useMemo(() => ({ __html: descriptionHtml(text) }), [text]);
  return (
    <div
      className="chat-surveycard-body"
      data-testid="survey-body"
      // Sanitized by descriptionHtml (light markdown's tags only).
      dangerouslySetInnerHTML={inner}
    />
  );
}

/** A description taller than this many lines folds. */
const FOLD_OVER_LINES = 4;
// Folded, it shows three lines (cards.css: max-height 3 x 22px).

/**
 * The question's "why" as light markdown (paragraphs, real lists, bold, code), folded to three
 * lines with a "Show more" when it is long (owner 2026-11-26: an unformatted wall under the
 * question is hard to read). Measured in a layout effect so the fold lands in the frame that
 * needs it, and again when the card's width changes.
 */
function SurveyDescription({ text }: { text: string }) {
  const { t } = useI18n();
  const html = useMemo(() => descriptionHtml(text), [text]);
  // ONE object for the same text: React compares `dangerouslySetInnerHTML` by identity, so a fresh
  // `{ __html }` every render wrote the same description into the DOM again on every commit of the
  // chat. In Safari each rewrite pulled a list resting at its end back by the description's height
  // (measured 13 Dec: 44 px, rows dropped and glided up again after every event of a turn).
  const inner = useMemo(() => ({ __html: html }), [html]);
  const ref = useRef<HTMLDivElement | null>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const line = parseFloat(getComputedStyle(el).lineHeight) || 22;
      // scrollHeight is the full content height, folded or not.
      setLong(el.scrollHeight > line * FOLD_OVER_LINES + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    let width = el.getBoundingClientRect().width;
    const ro = new ResizeObserver(() => {
      const w = el.getBoundingClientRect().width;
      if (Math.abs(w - width) < 0.5) return;
      width = w;
      measure();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [html]);

  const folded = long && !open;
  return (
    <div className="chat-surveycard-descwrap">
      <div
        ref={ref}
        className="chat-surveycard-desc"
        data-folded={folded ? '' : undefined}
        // Sanitized by descriptionHtml (light markdown's tags only).
        dangerouslySetInnerHTML={inner}
      />
      {long && (
        <button
          type="button"
          className="chat-surveycard-descmore"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? t('chat.survey.showLess') : t('chat.survey.showMore')}
        </button>
      )}
    </div>
  );
}

// ─── The A/B/C board ────────────────────────────────────────────────────────────────

/**
 * One option's preview: a lone project picture or clip drawn natively (a clip plays in
 * place — the sandbox has no way to), anything else in the `dream-html` sandbox with its
 * project pictures inlined.
 */
function PreviewSurface({ preview }: { preview: string | undefined }) {
  const { t } = useI18n();
  const { vault } = useVaultId();
  const media = loneMedia(preview);
  const html = usePreviewHtml(preview);
  if (media) return <MediaPreview kind={media.kind} path={media.src} src={agentFileUrl(vault, media.src, { raw: true })} />;
  return html
    ? <HtmlView html={html} />
    : <span className="chat-surveycard-tile-empty">{t('chat.survey.noPreview')}</span>;
}

/**
 * A lone picture or clip, with the same fullscreen door an HTML preview has. It wears
 * `chat-htmlview-full-btn` on purpose: the tile and the swipe face already exempt that class
 * from voting and dragging, and its look is the one the reader learned on the HTML tiles.
 */
function MediaPreview({ kind, path, src }: { kind: 'image' | 'video'; path: string; src: string }) {
  const [full, setFull] = useState(false);
  return (
    <div className="chat-surveycard-mediabox">
      {kind === 'video'
        ? <MediaEmbed kind="video" src={src} className="chat-surveycard-media" />
        : <img className="chat-surveycard-media" src={src} alt="" draggable={false} />}
      <button
        type="button"
        className="chat-htmlview-full-btn"
        onClick={() => setFull(true)}
        aria-label="Open full screen"
        title="Open full screen"
      >
        <span aria-hidden>⛶</span>
      </button>
      {full && (kind === 'video'
        ? <VideoFullscreen src={src} path={path} onClose={() => setFull(false)} />
        : <Lightbox src={src} path={path} caption={path.split('/').pop()} onClose={() => setFull(false)} />)}
    </div>
  );
}

/** A clip filling the window. Portaled for the reason `HtmlFullscreen` is: the chat surface's
 *  `contain: layout paint` would otherwise clip a fixed overlay to the pane. */
function VideoFullscreen({ src, path, onClose }: { src: string; path: string; onClose: () => void }) {
  return createPortal(
    <FullscreenOverlay label={path.split('/').pop() ?? 'Video'} onClose={onClose}>
      <div className="chat-surveycard-videofull">
        <MediaEmbed kind="video" src={src} className="chat-surveycard-videofull-media" />
      </div>
    </FullscreenOverlay>,
    document.body,
  );
}

function BoardTile({ letter, label, description, preview, multi, on, onToggle }: {
  letter: string;
  label: string;
  description?: string;
  preview?: string;
  multi: boolean;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      className={`chat-surveycard-tile${on ? ' on' : ''}`}
      role={multi ? 'checkbox' : 'radio'}
      aria-checked={on}
      aria-label={`${letter}: ${label}`}
      tabIndex={0}
      onClick={(e) => {
        // The preview's own fullscreen door is a button INSIDE the tile, and a clip has its
        // own controls — looking closer, or pressing play, is not a vote for this option.
        // Nor is anything clicked in the fullscreen overlay that door opened.
        if (!ownEvent(e)) return;
        if ((e.target as HTMLElement).closest('.chat-htmlview-full-btn, video')) return;
        onToggle();
      }}
      onKeyDown={(e) => {
        // Only a key on the tile itself votes: Enter on its fullscreen door opens the door.
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onToggle(); }
      }}
    >
      <div className="chat-surveycard-tile-preview">
        <PreviewSurface preview={preview} />
      </div>
      <div className="chat-surveycard-tile-foot">
        <span className="chat-surveycard-tile-letter" aria-hidden>{on ? '✓' : letter}</span>
        <span className="chat-surveycard-opt-body">
          <span className="chat-surveycard-opt-title">{label}</span>
          {description && <span className="chat-surveycard-opt-desc">{description}</span>}
        </span>
      </div>
    </div>
  );
}

// ─── The swipe deck ─────────────────────────────────────────────────────────────────

/** How far (px) a drag must travel to count as a decision rather than a wobble. */
const SWIPE_DECIDE_PX = 90;

/**
 * One two-way question as a card you throw. Right = the FIRST option, left = the second —
 * the briefing tells the agent to put the "yes / keep" option first. The face shows the
 * first preview on offer (the thing being judged); without one it shows the question's two
 * outcomes, so the gesture is never a guess.
 */
function SwipeFace({ q, chosen, onDecide }: {
  q: QuestionSpec;
  chosen: string | undefined;
  onDecide: (label: string) => void;
}) {
  const { t } = useI18n();
  const [yes, no] = q.options;
  const preview = q.options.find((o) => o.preview)?.preview;
  const [dx, setDx] = useState(0);
  const [flying, setFlying] = useState<0 | 1 | -1>(0);
  const drag = useRef<{ x: number; id: number } | null>(null);

  const throwTo = (dir: 1 | -1) => {
    setFlying(dir);
    // Long enough to read as a throw; the decision itself is not delayed by the animation
    // longer than that. Reduced motion skips the flight in CSS, not here.
    window.setTimeout(() => {
      setFlying(0);
      setDx(0);
      onDecide(dir === 1 ? yes.label : no.label);
    }, 220);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!ownEvent(e)) return;
    if ((e.target as HTMLElement).closest('.chat-htmlview-full-btn, video')) return;
    drag.current = { x: e.clientX, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.id !== e.pointerId) return;
    setDx(e.clientX - drag.current.x);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.id !== e.pointerId) return;
    drag.current = null;
    if (dx > SWIPE_DECIDE_PX) throwTo(1);
    else if (dx < -SWIPE_DECIDE_PX) throwTo(-1);
    else setDx(0);
  };

  const offset = flying ? flying * 480 : dx;
  const lean = Math.max(-1, Math.min(1, offset / SWIPE_DECIDE_PX));
  const settled = chosen === yes.label ? 1 : chosen === no.label ? -1 : 0;

  return (
    <div className="chat-swipe">
      <div
        className={`chat-swipe-face${drag.current ? ' dragging' : ''}${flying ? ' flying' : ''}${settled === 1 ? ' yes' : settled === -1 ? ' no' : ''}`}
        style={{ transform: `translateX(${offset}px) rotate(${offset / 24}deg)` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <span className="chat-swipe-stamp yes" style={{ opacity: Math.max(0, lean) }} aria-hidden>{yes.label}</span>
        <span className="chat-swipe-stamp no" style={{ opacity: Math.max(0, -lean) }} aria-hidden>{no.label}</span>
        {preview ? (
          <div className="chat-swipe-preview"><PreviewSurface preview={preview} /></div>
        ) : (
          <div className="chat-swipe-outcomes">
            <span><b>→</b> {yes.label}{yes.description ? ` — ${yes.description}` : ''}</span>
            <span><b>←</b> {no.label}{no.description ? ` — ${no.description}` : ''}</span>
          </div>
        )}
      </div>
      <div className="chat-swipe-buttons">
        <button
          type="button"
          className={`chat-swipe-btn no${settled === -1 ? ' on' : ''}`}
          aria-pressed={settled === -1}
          onClick={() => throwTo(-1)}
        ><span aria-hidden>←</span> {no.label}</button>
        <span className="chat-swipe-hint">{t('chat.survey.swipeHint')}</span>
        <button
          type="button"
          className={`chat-swipe-btn yes${settled === 1 ? ' on' : ''}`}
          aria-pressed={settled === 1}
          onClick={() => throwTo(1)}
        >{yes.label} <span aria-hidden>→</span></button>
      </div>
    </div>
  );
}
