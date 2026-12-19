import { useEffect, useReducer, useRef, useState } from 'react';
import type { SuperQueueItem } from '../../../lib/superTypes';
import type { ChatSession, PendingQuestion } from '../chatSession';
import { ALREADY_ANSWERED_MESSAGE } from '../chat/surveyAnswers';
import { SurveyCard, SurveyReceipt, type SurveyHost, type SurveyRead } from '../chat/SurveyCard';
import { useSuperQuestions, type SuperRemoteQuestions } from './superJobsStore';
import { OwnerCardSlot } from './OwnerCardSlot';
import { ownerCardItemsOf, placeOwnerCards } from './cardPlacement';
import { superItemDraftKey, surveyDraftKey } from '../chat/surveyDrafts';
import { RemotePermission } from './SuperPermissionCard';
import { MoreWaiting } from './MoreWaiting';
import { useI18n } from '../../../context/I18nContext';
import { useAgent } from '../../../hooks/useAgents';
import { requestOpenAgents } from '../../../lib/openAgents';
import { AgentAvatar } from '../../agents/AgentAvatar';
import { CardHeader } from '../chat/molecules';
import { GrantDecision } from '../chat/RefusalCard';
import '../chat/AgentThreadCard.css';
import {
  MAIN_RECORD, allowAnswer, allowedLineKey, allowedWaiting, callOf, declineAnswer, grantChoices, rewriteAnswer, ownerRowKind, useOwnerAnswer, visibleText,
} from './ownerAnswer';
import {
  askPendingOf, askQuestionsOf, cardState, childQuestionOf, memberItemText, parseSuperAnswer, sendToSuper, superAnswerText, superUnclearText, superAlreadyText,
  type AskRef,
} from './superQuestions';

/**
 * The Super Agent's question in its chat: the chat's OWN AskUserQuestion card (`SurveyCard`),
 * not a look-alike (owner 2026-10-22, superQuestions.ts). Same context strip, question, why line,
 * lettered options with descriptions, preview board, several picks, swipe deck, the note field,
 * "Unclear — ask again", paging, keys. What differs is only where the answer goes (`SurveyHost`):
 *
 *   • its own `super ask` → ONE message into the super chat (`superAnswerText`), a running turn
 *     steered; nothing waits on it, the super's turn ended when it asked;
 *   • a child's question it escalated → the child's own session, exactly as the child's card
 *     would; a child not in this window → the super, told to pass it on.
 *
 * A card shows while its item is open on the record; once answered it leaves, like any answered
 * question, and the answer stands in the transcript as the card's receipt (`SuperAnswerReceipt`).
 * A send that wrote nothing remounts the card, so it can be answered again.
 */
export function SuperQuestionCard({ ask, session }: {
  ask: AskRef & { live: boolean };
  /** The super chat this card is drawn in. */
  session: ChatSession;
}) {
  const view = useSuperQuestions(session.claudeId);
  if (cardState(ask.item, ask.live, view) !== 'open' || !view) return null;
  const item = view.open.find((q) => q.id === ask.item);
  if (!item) return null;
  return (
    <OpenQuestion
      item={item}
      superSession={view.superSession ?? session}
      child={item.kind === 'question' ? view.sessionFor(item.sessionId) : undefined}
      remote={view.remote}
      reads={item.kind === 'ask' ? view.readsOf?.(item) : undefined}
      behind={view.behind}
      record={view.record}
    />
  );
}

function OpenQuestion({ item, superSession, child, remote, reads, behind, record }: {
  item: SuperQueueItem;
  behind?: readonly { id: string; name: string }[];
  /** The record its items are answered in (`recordOf`); absent = main's. */
  record?: string;
  superSession: ChatSession;
  child: ChatSession | undefined;
  remote?: SuperRemoteQuestions;
  /** Its report cards on the stage ("To read: <card> →"). */
  reads?: SurveyRead[];
}) {
  // A permission that waits for him (a child's or the Super's own), on a surface without its socket (the
  // hands-free phone): Allow / Deny through the Mac window. On the laptop the child's own tab and
  // the bar answer it: nothing is drawn here.
  if (item.kind === 'permission') {
    const perm = remote?.permissionOf?.(item.id) ?? null;
    return perm && remote?.answerPermission ? <RemotePermission item={item} perm={perm} answer={remote.answerPermission} /> : null;
  }
  // A step card (K4): his pick goes through the owner-answer route, which records it on the card
  // as HIS (the owner key proves the window); a text in the chat could be anyone's and grants nothing.
  if (item.kind === 'ask' && item.step) return <StepAsk item={item} record={record ?? MAIN_RECORD} superSession={superSession} reads={reads} behind={behind} />;
  return <OpenAsk item={item} superSession={superSession} child={child} remote={remote} reads={reads} behind={behind} />;
}

/**
 * The Super's step card (`super ask --step`, K4): the same card every question gets, its answer sent
 * through the owner-answer route (`useOwnerAnswer`, via `chat`), where the server records an
 * approval only for an exact pick of its first option. A note beside the pick is a condition and
 * travels with it, so it never approves. A window without the owner key (a plain browser) sends
 * his answer as text instead: the Super reads it, and the card grants nothing.
 */
function StepAsk({ item, record, superSession, reads, behind }: {
  item: SuperQueueItem;
  record: string;
  superSession: ChatSession;
  reads?: SurveyRead[];
  behind?: readonly { id: string; name: string }[];
}) {
  const { t } = useI18n();
  const answer = useOwnerAnswer(record, item, 'chat');
  const [attempt, setAttempt] = useState(0);
  // His last answer as text, for the no-owner-key fallback. A ref, not state: taking it must not
  // re-run the effect below, which would redraw a card that was sent as unanswered.
  const lastText = useRef<string | null>(null);
  /** A text to the Super that wrote nothing: the card comes back and says so (as `OpenAsk`). */
  const [notSent, setNotSent] = useState(false);
  /** His answer went as text (no owner key here): it reached the Super but approves nothing. */
  const [textOnly, setTextOnly] = useState(false);
  const send = (text: string) => {
    setNotSent(false);
    if (!sendToSuper(superSession, text)) { setNotSent(true); setAttempt((a) => a + 1); }
  };
  // Each answer's outcome runs this once (`submit` clears the note first). Refused (not the
  // "answered elsewhere" one): the card comes back answerable; with no owner key here, his answer
  // goes as text once instead, the card keeps its receipt and says the pick approved nothing.
  useEffect(() => {
    if (!answer.note || answer.note === 'owner.answer.answered') return;
    const text = lastText.current;
    lastText.current = null;
    if (answer.fallback && text) {
      setNotSent(false);
      if (sendToSuper(superSession, text)) setTextOnly(true);
      else { setNotSent(true); setAttempt((a) => a + 1); }
      return;
    }
    setAttempt((a) => a + 1);
  }, [answer.note, answer.fallback, superSession]);
  const pending = askPendingOf(item);
  const host: SurveyHost = {
    answerQuestion: (_requestId, questions, picked, notes) => {
      const answers: Record<string, string> = {};
      for (const q of questions) {
        const pick = picked[q.question]?.trim() || '';
        const note = notes?.[q.question]?.trim();
        answers[q.question] = [pick, note].filter(Boolean).join(' - ') || '(no answer)';
      }
      lastText.current = superAnswerText(item, questions, picked, notes);
      setTextOnly(false);
      answer.submit({ kind: 'question', answers });
      return true;
    },
    // "Unclear" / "Already answered" approve nothing: they go to the Super the way its other cards
    // send them (re-ask with `super ask`, never AskUserQuestion), and the card waits as before.
    answer: (_requestId, opts) => {
      send(opts.message === ALREADY_ANSWERED_MESSAGE ? superAlreadyText(item) : superUnclearText(item, opts.message ?? '').replace('`dreamcontext super ask --json`', '`dreamcontext super ask --step "<the same command>" --json`'));
      return true;
    },
  };
  return (
    <div data-testid="super-question-card" data-state="open" data-item={item.id} data-kind={item.kind} data-step="true">
      <SurveyCard key={`${item.id}:${attempt}`} item={pending} session={host} reads={reads} draftKey={superItemDraftKey(item.id)} notSent={notSent || (!!answer.note && !answer.fallback && answer.note !== 'owner.answer.answered')} receiptNote={textOnly ? t('super.step.textOnly') : undefined} />
      <BehindLine item={item} behind={behind} />
    </div>
  );
}

/**
 * Under the card he has open: what waits right after it (bekleyen-soru-gorunur, owner 13 Dec: a
 * finished plan waited behind another card and nothing said so). The bar's own "more waiting"
 * look; one at a time stays, this only says that more is coming.
 */
function BehindLine({ item, behind }: { item: SuperQueueItem; behind?: readonly { id: string; name: string }[] }) {
  const { t } = useI18n();
  const after = item.state === 'escalated' ? (behind ?? []).filter((b) => b.id !== item.id) : [];
  if (!after.length) return null;
  const text = after.length === 1
    ? t('super.question.behindOne').replace('{name}', after[0].name)
    : t('super.question.behindMany').replace('{n}', String(after.length));
  return <MoreWaiting under>{text}</MoreWaiting>;
}

function OpenAsk({ item, superSession, child, remote, reads, behind }: {
  item: SuperQueueItem;
  behind?: readonly { id: string; name: string }[];
  superSession: ChatSession;
  child: ChatSession | undefined;
  remote?: SuperRemoteQuestions;
  reads?: SurveyRead[];
}) {
  // A child's pending question is what its card is: follow it.
  const [, force] = useReducer((n: number) => n + 1, 0);
  useEffect(() => (child ? child.subscribe(() => force()) : undefined), [child]);
  /** Bumped when a send to the super wrote nothing: a fresh card, answerable again. */
  const [attempt, setAttempt] = useState(0);
  /** The last answer was refused (`post` on the phone, `send` to the Super): the card says so. */
  const [notSent, setNotSent] = useState(false);

  const own = childQuestionOf(item, child);
  // The very card every chat draws, its look the same on every host (soru-karti D1).
  const wrap = (card: React.ReactNode) => (
    <div data-testid="super-question-card" data-state="open" data-item={item.id} data-kind={item.kind}>
      {card}
      <BehindLine item={item} behind={behind} />
    </div>
  );

  if (own && child && child.status === 'open') {
    // The child's own AskUserQuestion, answered through the child's own session. The super's
    // words lead as the context strip when the child gave none.
    const pending: PendingQuestion = own.title || !item.ownerText ? own : { ...own, title: item.ownerText };
    return wrap(<SurveyCard key={own.requestId} item={pending} session={child} />);
  }
  // The child is here but no longer asks this (its answer just went out; the record follows):
  // nothing to draw, never a second way to answer it.
  if (item.kind === 'question' && child) return null;

  // A surface that holds no child's socket (the hands-free phone): the child's OWN card as the
  // server read it, every question and option, answered through the Mac window into the child's
  // session (owner 2026-10-24: a 4-question card reached the phone with no options at all). Its
  // draft is keyed by the CHILD's request (no chat on the phone settles it; the hook drops it when
  // the question leaves), and no `connected`: the answer rides HTTP, not the mirror's socket.
  const remoteCard = item.kind === 'question' && remote && item.requestId ? remote.cardOf(item.id) : null;
  if (remoteCard && remote && item.requestId) {
    const pending: PendingQuestion = {
      kind: 'question', requestId: item.requestId, toolName: 'AskUserQuestion',
      questions: askQuestionsOf(remoteCard), ...(remoteCard.title ? { title: remoteCard.title } : {}),
    };
    // Written = handed to the route. A refusal brings the card back with its picks (the draft),
    // except a stale one (answered elsewhere meanwhile): the next read takes that card away.
    const post = (body: Parameters<typeof remote.answer>[1]): boolean => {
      // A new try is on its way: the old "did not go" line leaves until this one is refused too.
      setNotSent(false);
      void remote.answer(item, body).then((r) => {
        if (!r.retry) return;
        // Refused: the card comes back with its picks AND says it did not go (owner 2026-12-13:
        // "seçeneklerden basıyorum gitmiyor", a 409 redrew the card with no word).
        setNotSent(true);
        setAttempt((a) => a + 1);
      });
      return true;
    };
    const host: SurveyHost = {
      answerQuestion: (_requestId, _questions, picked, notes) => post({ picked, ...(notes && Object.keys(notes).length ? { notes } : {}) }),
      answer: (_requestId, opts) => post({ unclear: opts.message ?? '' }),
    };
    return wrap(
      <SurveyCard
        key={`${item.id}:${item.requestId}:${attempt}`}
        item={pending}
        session={host}
        draftKey={surveyDraftKey(item.sessionId, item.requestId)}
        notSent={notSent}
      />,
    );
  }

  const pending: PendingQuestion = item.kind === 'ask'
    ? askPendingOf(item)
    : { kind: 'question', requestId: item.id, toolName: 'AskUserQuestion', questions: [{ question: item.ownerText ?? '', options: [], kind: 'text' }] };
  const send = (text: string) => {
    // A refused send re-mounts the card with its picks (the draft) and says it did not go, the
    // same fallback as a child's card above: never a silent redraw.
    setNotSent(false);
    if (!sendToSuper(superSession, text)) { setNotSent(true); setAttempt((a) => a + 1); }
  };
  const host: SurveyHost = {
    answerQuestion: (_requestId, questions, picked, notes) => { send(superAnswerText(item, questions, picked, notes)); return true; },
    answer: (_requestId, opts) => { send(opts.message === ALREADY_ANSWERED_MESSAGE ? superAlreadyText(item) : superUnclearText(item, opts.message ?? '')); return true; },
  };
  return wrap(
    <SurveyCard
      key={`${item.id}:${attempt}`}
      item={pending}
      session={host}
      reads={reads}
      draftKey={superItemDraftKey(item.id)}
      notSent={notSent}
    />,
  );
}

const NONE_PLACED: ReadonlySet<string> = new Set();

/**
 * Every OPEN question, owner card or member wait with NO place on screen: neither its asking call
 * nor any drawn item from before it was asked is in the transcript (behind "Show earlier
 * messages", or before any message at all). At the chat's end, so a wait is never lost. One that
 * has a place is drawn there by time (cardPlacement.ts), never here: the tail sits under his
 * later messages, and a question asked before them must stay above them (owner 2026-11-15).
 */
export function SuperQuestionTail({ session, anchored, placedCards = NONE_PLACED, show }: {
  session: ChatSession;
  /** The question ids that already have a live card in the rendered transcript (at their call or
   *  by time). */
  anchored: ReadonlySet<string>;
  /** The owner-card and member-wait items drawn in their place in the transcript
   *  (cardPlacement.ts); none = every waiting one has no place on screen. */
  placedCards?: ReadonlySet<string>;
  /** An agenda row's thread is shown (ajanda-filtre C4): only the cards it lets through. */
  show?: (c: { item: string; sessionId?: string }) => boolean;
}) {
  const view = useSuperQuestions(session.claudeId);
  if (!view) return null;
  const shows = (q: SuperQueueItem) => !show || show({ item: q.id, sessionId: q.sessionId });
  const rest = view.open.filter((q) => !anchored.has(q.id) && shows(q));
  // An owner card (a child's, or a member's mirror carrying one) is drawn in its place in the
  // transcript (cardPlacement.ts). Here only one that still waits on the owner and has no place on
  // screen (posted behind "Show earlier messages"), so the wait is never lost.
  const waiting = new Set(placeOwnerCards(ownerCardItemsOf(view)).tail.filter((q) => !placedCards.has(q.id)).map((q) => q.id));
  const members = (view.members ?? []).filter((q) => (q.card ? waiting.has(q.id) : !placedCards.has(q.id)) && shows(q));
  const cards = (view.cards ?? []).filter((q) => waiting.has(q.id) && shows(q));
  if (!rest.length && !members.length && !cards.length) return null;
  return (
    <>
      {rest.map((q) => (
        <SuperQuestionCard
          key={`tail-${q.id}`}
          ask={{ item: q.id, kind: q.kind === 'ask' ? 'ask' : 'question', toolItemId: '', live: true }}
          session={session}
        />
      ))}
      {cards.map((q) => (
        <OwnerCardSlot
          key={`card-${q.id}`}
          item={q}
          title={view.titleFor?.(q.sessionId) || q.ownerText || ''}
          paused={!!view.pausedFor?.(q.sessionId)}
        />
      ))}
      {members.map((q) => <MemberWaitCard key={`member-${q.id}`} item={q} paused={!!view.pausedFor?.(q.sessionId)} />)}
    </>
  );
}

/**
 * An AI Team member waiting on the owner (owner 2026-11-10: "üyenin izni kimseye düşmüyor"), as
 * main's record mirrors it, answered IN PLACE (uye-bildirim K11, drawing B1/B2): a question's
 * options (and, for its own question to him, his words), a permission's or a refused command's
 * sizes with the whole command, a stalled job's Not needed. Whatever this window cannot decide
 * (no owner key, the member's window closed, a command it cannot show whole, a card only the
 * member's page draws) is one Open button that brings the member's page, as before.
 * Leaves the chat when the member's item closes, wherever it was answered (Telegram, its page).
 */
export function MemberWaitCard({ item, paused = false }: { item: SuperQueueItem; paused?: boolean }) {
  const slug = item.member ?? '';
  const agent = useAgent(slug || null).data?.agent;
  const name = agent?.title || slug;
  // A member's child left a card (K7): the slot draws it from the record the mirror carries.
  if (item.card) return <OwnerCardSlot item={item} title={name} paused={paused} />;
  return <MemberWaitBody item={item} name={name} slug={slug} hasPhoto={agent?.hasPhoto ?? false} />;
}

/**
 * One member's question drawn as `SurveyCard`, the very card every other question uses. Its answer
 * goes through the owner-answer route: options and notes as AskUserQuestion's answers, his own
 * words (a free-text ask) or "Unclear" as his words to the member's Super.
 */
export function MemberAskCard({ item, name, slug, hasPhoto, answer, open }: {
  item: SuperQueueItem; name: string; slug: string; hasPhoto: boolean;
  answer: ReturnType<typeof useOwnerAnswer>;
  open: () => void;
}) {
  const { t } = useI18n();
  // A send that failed brings the card back answerable, its picks restored from the draft.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { if (answer.note && !answer.fallback) setAttempt((a) => a + 1); }, [answer.note, answer.fallback]);
  const pending: PendingQuestion = item.ask || item.options?.length
    ? askPendingOf(item)
    : { kind: 'question', requestId: item.id, toolName: 'AskUserQuestion', questions: [{ question: item.ownerText ?? '', options: [], kind: 'text' }] };
  const host: SurveyHost = {
    answerQuestion: (_requestId, questions, picked, notes) => {
      const text = item.of === 'ask' && questions.length === 1 && questions[0].kind === 'text' ? picked[questions[0].question]?.trim() : '';
      if (text) { answer.submit({ kind: 'ask', text }); return true; }
      const answers: Record<string, string> = {};
      for (const q of questions) {
        const pick = picked[q.question]?.trim() || '';
        const note = notes?.[q.question]?.trim();
        answers[q.question] = [pick, note].filter(Boolean).join(' - ') || '(no answer)';
      }
      answer.submit({ kind: 'question', answers });
      return true;
    },
    // "Unclear" / "Already answered": the asker is told to ask with `super ask`, never
    // AskUserQuestion (it would hold its turn). A member's child question takes it as the answer.
    answer: (_requestId, opts) => {
      const raw = opts.message || '';
      const msg = item.of === 'ask'
        ? raw.replace(
          /Ask again with AskUserQuestion,/,
          'Ask again with `dreamcontext super ask --json` (AskUserQuestion\'s shape; never AskUserQuestion itself, it would hold your turn),',
        )
        : raw;
      if (item.of === 'ask') answer.submit({ kind: 'ask', text: msg });
      else answer.submit({ kind: 'question', answers: { [pending.questions[0]?.question ?? '']: msg } });
      return true;
    },
  };
  return (
    <div className="chat-memberask" data-testid="super-member-card" data-item={item.id} data-member={slug} data-of={item.of} data-row="question">
      {/* Who asks (face, name) and its Open sit on the card's own head line (soru-karti C1). */}
      <SurveyCard key={`${item.id}:${attempt}`} item={pending} session={host} draftKey={surveyDraftKey(MAIN_RECORD, item.id)} asker={{ name, slug, hasPhoto, onOpen: open }} />
      {answer.note && <p className="chat-agentthread-note" data-testid="super-member-note">{t(answer.note)}</p>}
    </div>
  );
}

function MemberWaitBody({ item, name, slug, hasPhoto }: { item: SuperQueueItem; name: string; slug: string; hasPhoto: boolean }) {
  const { t } = useI18n();
  const row = ownerRowKind(item);
  // Member mirrors are drawn in MAIN's chat only (SuperQuestionView.members): main's record.
  const answer = useOwnerAnswer(MAIN_RECORD, item, 'chat');
  const questions = item.ask ? askQuestionsOf(item.ask) : [];
  const call = callOf(item);
  const choices = grantChoices(item, call, MAIN_RECORD);
  const open = () => requestOpenAgents({ slug });
  const live = !answer.fallback;
  // Already allowed (running next, or waiting for its chat): the line and Open, never a second Allow.
  const allowed = allowedWaiting(item) && (row === 'permission' || row === 'refusal');
  const grant = live && !allowed && (row === 'permission' || row === 'refusal') && !!call;
  // A member's question to him is the chat's own AskUserQuestion card (owner 2026-11-18: the
  // hand-drawn one was ugly): who asks and Open on one small line, the card below answers.
  if (live && !allowed && row === 'question' && (item.of === 'ask' || !!item.ask)) {
    return <MemberAskCard item={item} name={name} slug={slug} hasPhoto={hasPhoto} answer={answer} open={open} />;
  }
  const title = row === 'refusal' ? 'owner.answer.refusedTitle' : item.of === 'permission' ? 'super.queue.memberCardPermission' : 'super.queue.memberCard';
  return (
    <div className="chat-viewcard chat-agentthread" data-testid="super-member-card" data-item={item.id} data-member={slug} data-of={item.of} data-row={row}>
      <CardHeader
        glyph={<AgentAvatar slug={slug} title={name} hasPhoto={hasPhoto} size={22} />}
        title={t(title).replace('{name}', name)}
      />
      {allowed ? (
        <>
          {call && <pre className="chat-agentthread-note" data-testid="super-member-command">{visibleText(call.input, true)}</pre>}
          <p className="chat-agentthread-note" data-testid="super-member-allowed">{t(allowedLineKey(item))}</p>
        </>
      ) : grant && call ? (
        <GrantDecision
          kind={row === 'refusal' ? 'refusal' : 'permission'}
          call={call}
          choices={choices}
          words={{ lead: t(row === 'refusal' ? 'owner.answer.refusedLead' : 'owner.answer.permissionLead').replace('{name}', name), memberName: name }}
          busy={answer.busy}
          onAllow={(size) => answer.submit(allowAnswer(row === 'refusal' ? 'refusal' : 'permission', size))}
          onDecline={() => answer.submit(declineAnswer(row))}
          onRewrite={() => answer.submit(rewriteAnswer())}
          onOpen={open}
        />
      ) : questions.length
        ? questions.map((q, i) => (
          <div key={i} className="chat-agentthread-note">
            <strong>{q.question}</strong>
            {q.options && q.options.length > 0 && <ul>{q.options.map((o, j) => <li key={j}>{o.label}</li>)}</ul>}
          </div>
        ))
        // Its own words when it has some; a permission's are the child's request, drawn on its page.
        : item.ownerText
          ? <p className="chat-agentthread-note">{row === 'stalled' ? t('owner.answer.stalled').replace('{text}', visibleText(item.ownerText)) : memberItemText(item, t)}</p>
          : null}
      {!grant && (
        <div className="chat-agentthread-actions">
          <button type="button" className="chat-agentthread-btn is-primary" data-testid="super-member-open" disabled={!slug} onClick={open}>
            {t('owner.answer.open')}
          </button>
          {live && row === 'stalled' && (
            <button type="button" className="chat-agentthread-btn" data-testid="super-member-dismiss" disabled={answer.busy} onClick={() => answer.submit(declineAnswer('stalled'))}>
              {t('owner.answer.notNeeded')}
            </button>
          )}
        </div>
      )}
      {answer.note
        ? <p className="chat-agentthread-note" data-testid="super-member-note">{t(answer.note)}</p>
        : !grant && !allowed && row !== 'stalled' && <p className="chat-agentthread-note">{t('super.queue.memberCardNote')}</p>}
    </div>
  );
}

/** The owner's answer to a question card, where it sits in the super chat: the card's own
 *  receipt ("You chose: …"), never a bubble he seems to have typed. Null for any other text. */
export function SuperAnswerReceipt({ text, itemId }: { text: string; itemId?: string }) {
  const answer = parseSuperAnswer(text);
  if (!answer) return null;
  return (
    <div data-testid="super-answer-receipt" data-item={answer.item} data-item-id={itemId}>
      <SurveyReceipt unclear={answer.unclear} already={answer.already} values={answer.values} />
    </div>
  );
}
