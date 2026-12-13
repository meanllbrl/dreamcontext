/**
 * The REAL chat composer in the phone's glass face (the wide card, owner 2026-12-05): the real
 * Composer, its real CSS, the phone glass tokens and the phone chat sheet, inside the same
 * `.window-chrome` / `.agent-surface[data-mobile]` frame the app gives it, under a short
 * transcript so the card is seen where it lives. `?busy=1` puts the chat to work (Stop),
 * `?theme=dark|light`. Drives nothing itself: scripts/verify/phone-composer-wide.mjs does.
 */
import './stubs';
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PhoneVoiceBubble, useTakeAudio } from '../../../../dashboard/src/components/phone/PhoneVoiceBubble';
import '../../../../dashboard/src/styles/global.css';
import '../../../../dashboard/src/styles/phoneGlass.css';
import '../../../../dashboard/src/components/sleepy/ChatPane.css';
import '../../../../dashboard/src/components/sleepy/AgentTerminal.css';
import '../../../../dashboard/src/components/phone/phoneChat.css';
import { ThemeProvider } from '../../../../dashboard/src/context/ThemeContext';
import { I18nProvider, ScopedLocale } from '../../../../dashboard/src/context/I18nContext';
import { VaultProvider } from '../../../../dashboard/src/context/VaultContext';
import { Composer } from '../../../../dashboard/src/components/sleepy/chat/Composer';
import { PendingVoiceBubbles } from '../../../../dashboard/src/components/sleepy/chat/PendingVoiceBubbles';
import '../../../../dashboard/src/components/sleepy/chat/cards.css';
import type { ComposerHost } from '../../../../dashboard/src/components/sleepy/chat/composerHost';

const params = new URLSearchParams(location.search);
const busy = params.get('busy') === '1';
const sent: string[] = [];
(window as unknown as { __sent: string[] }).__sent = sent;

const sentBus = new EventTarget();
const session: ComposerHost = {
  claudeId: '00000000-0000-4000-8000-000000000002',
  getModel: () => ({ draft: '', draftEpoch: 0, history: [], items: [] }),
  syncDraft: () => {},
  setFocusTarget: () => {},
  send: (text) => { sent.push(text); (window as unknown as { __sentAt?: number }).__sentAt ??= Date.now(); sentBus.dispatchEvent(new Event('sent')); },
  steer: () => false,
  enqueue: () => {},
  interrupt: () => {},
  bargeInSpeech: () => {},
  onSpeaking: (fn) => { fn(false); return () => {}; },
};

function Harness() {
  // `__setConnected(false)`: the Mac link drops (the mic's `canCompose` goes false); `__leaveChat()`
  // / `__backToChat()`: the chat is left (the composer unmounts) and opened again. Driven by
  // scripts/verify/phone-rec-unstuck.mjs.
  const [connected, setConnected] = useState(true);
  const [inChat, setInChat] = useState(true);
  useEffect(() => {
    const w = window as unknown as { __setConnected?: (v: boolean) => void; __leaveChat?: () => void; __backToChat?: () => void };
    w.__setConnected = setConnected;
    w.__leaveChat = () => setInChat(false);
    w.__backToChat = () => setInChat(true);
  }, []);
  const modelConfig = useMemo(() => ({ models: [{ id: 'opus', label: 'Opus' }], efforts: ['medium', 'high'], defaultModel: 'opus', defaultEffort: 'high' }), []);
  return (
    <div className="window-chrome" data-shell="new" data-touch="true" style={{ position: 'fixed', inset: 0 }}>
      <div className="agent-surface" data-mobile="true" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--pg-bg, var(--color-bg))' }}>
        <div className="chat-pane" data-testid="pane" style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', minHeight: 0 }}>
          <div style={{ padding: '0 16px 12px', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 16, lineHeight: '24px', color: 'var(--pg-ink, var(--color-text))' }}>
            <div style={{ alignSelf: 'flex-end', maxWidth: '80%', padding: '8px 14px', borderRadius: 18, background: 'var(--color-accent-soft, rgba(124,92,255,.18))' }}>Ses kaydı kaydetme içi kötü</div>
            <div>Fix started. The fixed address reconnects first; if it drops again the app retries on its own.</div>
            <SentMessages />
            <PendingVoiceBubbles session={session} />
          </div>
          {inChat && <Composer
            session={session}
            model="opus"
            effort="high"
            modelConfig={modelConfig as never}
            onModelChange={() => {}}
            onEffortChange={() => {}}
            busy={busy}
            connected={connected}
            quote={null}
            onClearQuote={() => {}}
            onSignIn={() => {}}
            mode="chat"
          />}
        </div>
      </div>
    </div>
  );
}

/** What `send` received, drawn as the transcript draws his own message: the voice bubble with
 *  its words when this phone kept the take's audio, else a text bubble. */
function SentMessages() {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    const fn = () => setList([...sent]);
    sentBus.addEventListener('sent', fn);
    return () => sentBus.removeEventListener('sent', fn);
  }, []);
  return <>{list.map((text, i) => <SentMessage key={i} text={text} />)}</>;
}
function SentMessage({ text }: { text: string }) {
  const item = useMemo(() => ({ text, ts: Date.now() }), [text]);
  const take = useTakeAudio(item, session.claudeId ?? '', true);
  return (
    <div className="chat-msg-user-row" data-testid="sent-message" style={{ alignSelf: 'flex-end', maxWidth: '85%' }}>
      {take ? <PhoneVoiceBubble take={take} ts={item.ts} text={text} /> : <div className="chat-msg-user-bubble">{text}</div>}
    </div>
  );
}

/** `?bubble=<ref>`: the own voice message of a long take kept on the Mac (its audio and, under
 *  it, the words), found the way a reloaded chat finds it: by its ref. */
function MacBubble({ takeRef }: { takeRef: string }) {
  const [text, setText] = useState('');
  useEffect(() => {
    void fetch(`/api/agent/voice/take/${takeRef}`, { headers: { 'X-Dreamcontext-Vault': 'proj' } })
      .then((r) => r.json()).then((s: { text?: string }) => setText((s.text ?? '').slice(0, 420) + '…'), () => {});
  }, [takeRef]);
  const item = useMemo(() => ({ text, ts: Date.now() - 60_000, voiceTake: { ref: takeRef } }), [text, takeRef]);
  const take = useTakeAudio(item, '', !!text);
  return take && text ? <div style={{ alignSelf: 'flex-end', maxWidth: '85%' }}><PhoneVoiceBubble take={take} ts={item.ts} text={text} /></div> : null;
}

const bubbleRef = params.get('bubble');
const lang = params.get('lang') === 'tr' ? 'tr' : null;
const app = bubbleRef ? <MacBubbleHarness takeRef={bubbleRef} /> : <Harness />;

function MacBubbleHarness({ takeRef }: { takeRef: string }) {
  return (
    <div className="window-chrome" data-shell="new" data-touch="true" style={{ position: 'fixed', inset: 0 }}>
      <div className="agent-surface" data-mobile="true" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--pg-bg, var(--color-bg))' }}>
        <div className="chat-pane" style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', padding: '0 16px 24px', gap: 10 }}>
          <MacBubble takeRef={takeRef} />
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>
        <VaultProvider vault="proj" instanceId="harness" isActive bus={new EventTarget()}>
          {lang ? <ScopedLocale locale={lang}>{app}</ScopedLocale> : app}
        </VaultProvider>
      </I18nProvider>
    </QueryClientProvider>
  </ThemeProvider>,
);
