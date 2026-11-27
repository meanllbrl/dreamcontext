/**
 * The REAL question card (SurveyCard) with its real CSS, in the two hosts it lives in:
 *   ?host=super|chat  &phone=1  &theme=light|dark  &scene=cards|keys|reply  &restore=1
 * `cards`: every card shape stacked; `keys`: one card under a fake composer, its answers counted
 * in `window.__calls`; `reply`: an answer group split by a question card, lines painted by the
 * real `paintReplyLines`. `restore=1` seeds the three-page card's draft on page 2 before render.
 */
import './stubs';
import { createRoot } from 'react-dom/client';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../../../dashboard/src/styles/global.css';
import '../../../../dashboard/src/components/sleepy/super/SuperSurface.css';
import '../../../../dashboard/src/components/sleepy/chat/cards.css';
import '../../../../dashboard/src/components/sleepy/chat/overlays.css';
import '../../../../dashboard/src/components/sleepy/ChatPane.css';
import '../../../../dashboard/src/components/sleepy/chat/AgentThreadCard.css';
import '../../../../dashboard/src/components/sleepy/MobileChat.css';
import { ThemeProvider } from '../../../../dashboard/src/context/ThemeContext';
import { I18nProvider } from '../../../../dashboard/src/context/I18nContext';
import { VaultProvider } from '../../../../dashboard/src/context/VaultContext';
import { SurveyCard } from '../../../../dashboard/src/components/sleepy/chat/SurveyCard';
import { resolveAnswers, resolveNotes, setText, togglePick } from '../../../../dashboard/src/components/sleepy/chat/surveyAnswers';
import { writeSurveyDraft } from '../../../../dashboard/src/components/sleepy/chat/surveyDrafts';
import { paintReplyLines, CLICK_KEEPS_FOCUS } from '../../../../dashboard/src/components/sleepy/replyLines';
import type { PendingQuestion } from '../../../../dashboard/src/components/sleepy/chatSession';

const params = new URLSearchParams(location.search);
const host = params.get('host') === 'chat' ? 'chat' : 'super';
const phone = params.get('phone') === '1';
const scene = params.get('scene') ?? 'cards';
const w = window as unknown as Record<string, unknown>;

const q = (o: Partial<PendingQuestion> & { requestId: string; questions: PendingQuestion['questions'] }): PendingQuestion =>
  ({ kind: 'question', toolName: 'AskUserQuestion', ...o });
const long = 'This option has a longer description that wraps onto a second and a third line at a narrow width, so the rows grow.';
const tile = (c: string) => `<div style="padding:16px;background:${c};color:#fff;font:600 14px system-ui;border-radius:8px;height:120px">Preview</div>`;

export const ITEMS: Record<string, PendingQuestion> = {
  pr: q({
    requestId: 'req-pr',
    title: 'acme-storefront PR #8',
    questions: [{
      question: 'Kerem’s PR #8 is ready for review. Close it or merge it?',
      header: 'PR #8',
      description: 'Merging needs a rebase on the main branch first.\nClosing keeps the branch.',
      options: [{ label: 'Close', description: 'The PR closes, the branch stays.' }, { label: 'Merge', description: 'Rebase on dev, then merge.' }],
    }],
  }),
  long4: q({
    requestId: 'req-long4',
    title: 'Release notes',
    questions: [{
      question: 'Which wording goes into the release notes for the recall change?',
      options: [1, 2, 3, 4].map((n) => ({ label: `Wording ${n}`, description: long })),
    }],
  }),
  multi: q({
    requestId: 'req-multi',
    questions: [{
      question: 'Which surfaces get the new card first?',
      header: 'Surfaces',
      multiSelect: true,
      options: [{ label: 'Super page' }, { label: 'Chat pane' }, { label: 'Phone' }],
    }],
  }),
  board: q({
    requestId: 'req-board',
    title: 'Header design',
    questions: [{
      question: 'Which header do you want?',
      options: [{ label: 'A', preview: tile('#6647f0') }, { label: 'B', preview: tile('#0f766e') }, { label: 'Neither' }],
    }],
  }),
  pages3: q({
    requestId: 'req-pages3',
    title: 'Three questions',
    questions: [
      { question: 'First: short page?', header: 'One', options: [{ label: 'Yes' }, { label: 'No' }] },
      { question: 'Second: the tall page with five long options?', header: 'Two', options: [1, 2, 3, 4, 5].map((n) => ({ label: `Option ${n}`, description: long })) },
      { question: 'Third: say it in your words.', header: 'Three', kind: 'text', options: [] },
    ],
  }),
  pages2: q({
    requestId: 'req-pages2',
    questions: [
      { question: 'Equal page one?', header: 'Left', options: [{ label: 'Red' }, { label: 'Blue' }] },
      { question: 'Equal page two?', header: 'Right', options: [{ label: 'Up' }, { label: 'Down' }] },
    ],
  }),
  text: q({ requestId: 'req-text', title: 'Naming', questions: [{ question: 'What should the new board be called?', kind: 'text', options: [] }] }),
  number: q({ requestId: 'req-number', questions: [{ question: 'How many builders at most?', kind: 'number', min: 1, max: 8, defaultValue: 3, unit: 'builders', options: [] }] }),
  swipe: q({
    requestId: 'req-swipe',
    source: 'swipe',
    questions: [
      { question: 'Keep the dark sidebar?', options: [{ label: 'Keep' }, { label: 'Drop' }] },
      { question: 'Keep the big avatar?', options: [{ label: 'Keep' }, { label: 'Drop' }] },
    ],
  }),
  member: q({
    requestId: 'req-member',
    title: 'Weekly brief',
    questions: [{ question: 'Send the weekly brief to Slack now or wait for Monday?', options: [{ label: 'Send now' }, { label: 'Monday' }] }],
  }),
  // The owner's screenshot case (2026-11-26), fictional words: one "Sorun:" sentence, six "- "
  // lines and a closing sentence. It must read as a sentence plus a real list, folded.
  wall: q({
    requestId: 'req-wall',
    title: 'acme-storefront ödeme',
    questions: [{
      question: 'Fiyat düzeltmesini bugün birleştireyim mi?',
      description: [
        'Sorun: acme-storefront ödeme sayfası iki farklı fiyat gösteriyor, Kerem iki kez sordu.',
        '- Sepet fiyatı KDV dahil',
        '- Ödeme adımı KDV hariç',
        '- Kupon iki kez düşülüyor',
        '- Mobilde toplam satırı yok',
        '- `price.ts` iki yuvarlama yapıyor',
        '- Test yalnız TL kuruyor',
        'Plan: tek fiyat kaynağı, **bugün** birleştirilir.',
      ].join('\n'),
      options: [{ label: 'Birleştir' }, { label: 'Bekle' }],
    }],
  }),
  // The Super's free sentence as the title (no title of its own), and labels long enough that a
  // note's placeholder naming the pick wraps at 390: nothing may be cut off.
  longtext: q({
    requestId: 'req-longtext',
    title: 'Giriş düzeltmesi acme-storefront için hazır: yayına alma mı, yoksa Kerem dönene kadar bekletme mi, senden bir karar gerekiyor',
    questions: [{
      question: 'Ship the sign-in fix today?',
      multiSelect: true,
      options: [
        { label: 'Yayına al ve sabah raporunda haber ver' },
        { label: 'Kerem dönene kadar beklet, dalı güncel tut' },
        { label: 'Önce telefonda dene' },
      ],
    }],
  }),
};
const DRAFT = (id: string) => `harness\u0000${id}`;
if (params.get('restore') === '1') writeSurveyDraft(DRAFT('req-pages3'), {}, 1);

/** Counts every answer the card writes (C2: one Submit / ⌘↵ = exactly one). */
const calls: unknown[] = [];
w.__calls = calls;
w.__items = ITEMS;
w.__survey = { resolveAnswers, resolveNotes, setText, togglePick };
const session = {
  answer: (requestId: string, a: unknown) => { calls.push({ kind: 'answer', requestId, a }); return true; },
  answerQuestion: (requestId: string, _qs: unknown, answers: unknown, notes: unknown) => { calls.push({ kind: 'answerQuestion', requestId, answers, notes }); return true; },
};

function Card({ id }: { id: string }) {
  const item = ITEMS[id];
  const card = (
    <SurveyCard
      item={item}
      session={session as never}
      draftKey={DRAFT(item.requestId)}
      connected
      {...(id === 'member' ? { asker: { name: 'Ada', slug: 'ada', hasPhoto: false, onOpen: () => { w.__opened = true; } } } : {})}
    />
  );
  return (
    <div data-card-id={id}>
      {host === 'super' ? <div data-testid="super-question-card" data-state="open" data-item={id} data-kind="question">{card}</div> : card}
    </div>
  );
}

/** The transcript, as ChatPane draws it: a click that is not on a control hands the caret to
 *  the composer, except on what CLICK_KEEPS_FOCUS names. */
function Transcript({ children, lines }: { children: ReactNode; lines?: boolean }) {
  const inner = useRef<HTMLDivElement | null>(null);
  const layer = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!lines || !inner.current || !layer.current) return;
    const paint = () => paintReplyLines(inner.current!, layer.current!);
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(inner.current);
    return () => ro.disconnect();
  }, [lines]);
  return (
    <div className="chat-pane" style={{ height: 'auto', minHeight: '100vh' }}>
      <div
        className="chat-scroll"
        style={{ overflow: 'visible' }}
        onClick={(e) => {
          if (!window.getSelection()?.isCollapsed) return;
          if ((e.target as Element).closest(CLICK_KEEPS_FOCUS)) return;
          document.querySelector<HTMLTextAreaElement>('[data-testid="composer"]')?.focus();
        }}
      >
        <div className={host === 'super' ? 'chat-scroll-inner chat-scroll-inner--reply' : 'chat-scroll-inner'} ref={inner}>
          {host === 'super' && <div className="chat-reply-lines" ref={layer} aria-hidden />}
          {children}
        </div>
      </div>
      {scene === 'keys' && <textarea data-testid="composer" className="chat-input" aria-label="composer" style={{ margin: 16 }} />}
    </div>
  );
}

const row = (grp: string, text: string, strip = false) => (
  <div
    className={strip ? 'chat-reply-strip' : 'chat-msg-assistant-row'}
    {...(strip ? { 'data-reply-strip': grp } : { 'data-reply-grp': grp })}
    data-testid={strip ? 'strip' : 'row'}
  >
    <div className="chat-msg-assistant"><p style={{ margin: '8px 0' }}>{text}</p></div>
  </div>
);

function Scene() {
  if (scene === 'keys') return <Transcript><Card id="pr" /><Card id="text" /></Transcript>;
  if (scene === 'reply') {
    return (
      <Transcript lines>
        {row('g1', '↩ Your reply: look at the PR', true)}
        {row('g1', 'I read PR #8. It is 40 commits behind dev.')}
        {row('g1', 'Two ways forward; I need your call.')}
        <Card id="pr" />
        {row('g1', 'Meanwhile I checked the CI logs: green.')}
        {row('g1', 'Waiting on your answer above.')}
      </Transcript>
    );
  }
  return <Transcript>{Object.keys(ITEMS).map((id) => <Card key={id} id={id} />)}</Transcript>;
}

const qc = new QueryClient({ defaultOptions: { queries: { retry: 0 } } });
const body = <Scene />;
createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <I18nProvider>
      <QueryClientProvider client={qc}>
        <VaultProvider vault="acme-storefront" instanceId="harness" isActive bus={new EventTarget()}>
          <div style={{ minHeight: '100vh', background: 'var(--color-bg)', color: 'var(--color-text)' }} data-testid="harness">
            {phone ? <div className="agent-surface" data-mobile="">{body}</div> : body}
          </div>
        </VaultProvider>
      </QueryClientProvider>
    </I18nProvider>
  </ThemeProvider>,
);
