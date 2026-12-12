/**
 * The REAL composer with every attachment a chip in his words (task composer-da-video-gercek-bir-ek-olur...,
 * owner 2026-12-12 z6ksi9: inline at the caret), the real held-message bubble and the real sent
 * bubble (`ItemView`, the transcript's own row), under a short transcript. `?face=phone` draws the
 * phone's glass face, `?face=mac` the desktop one; `?theme=dark|light`, `?lang=tr`.
 * Drives nothing itself: scripts/verify/composer-inline-ek.mjs does.
 */
import './stubs';
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../../../dashboard/src/styles/global.css';
import '../../../../dashboard/src/styles/phoneGlass.css';
import '../../../../dashboard/src/components/sleepy/ChatPane.css';
import '../../../../dashboard/src/components/sleepy/AgentTerminal.css';
import '../../../../dashboard/src/components/phone/phoneChat.css';
import '../../../../dashboard/src/components/sleepy/chat/cards.css';
import { ThemeProvider } from '../../../../dashboard/src/context/ThemeContext';
import { I18nProvider, ScopedLocale } from '../../../../dashboard/src/context/I18nContext';
import { VaultProvider } from '../../../../dashboard/src/context/VaultContext';
import { Composer } from '../../../../dashboard/src/components/sleepy/chat/Composer';
import { PendingVoiceBubbles } from '../../../../dashboard/src/components/sleepy/chat/PendingVoiceBubbles';
import { ItemView } from '../../../../dashboard/src/components/sleepy/chat/TranscriptItem';
import type { ComposerHost } from '../../../../dashboard/src/components/sleepy/chat/composerHost';

const params = new URLSearchParams(location.search);
const phone = params.get('face') !== 'mac';
const sent: string[] = [];
(window as unknown as { __sent: string[] }).__sent = sent;
const sentBus = new EventTarget();
// The draft lives on the session, as a real one keeps it (the composer reads it back to put a chip in).
let draft = '';
const session: ComposerHost = {
  claudeId: '00000000-0000-4000-8000-0000000000e1',
  getModel: () => ({ draft, draftEpoch: 0, history: [], items: [] }),
  syncDraft: (d) => { draft = d; },
  setFocusTarget: () => {},
  send: (text) => { sent.push(text); sentBus.dispatchEvent(new Event('sent')); },
  steer: () => false,
  enqueue: () => {},
  interrupt: () => {},
  bargeInSpeech: () => {},
  onSpeaking: (fn) => { fn(false); return () => {}; },
};

function SentMessages() {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    const fn = () => setList([...sent]);
    sentBus.addEventListener('sent', fn);
    return () => sentBus.removeEventListener('sent', fn);
  }, []);
  return (
    <>
      {list.map((text, i) => (
        <div key={i} data-testid="sent-message">
          <ItemView item={{ kind: 'user', id: `u${i}`, text, ts: Date.now() }} onOpenFile={() => {}} readOnly />
        </div>
      ))}
    </>
  );
}

function Harness() {
  const modelConfig = useMemo(() => ({ models: [{ id: 'opus', label: 'Opus' }], efforts: ['medium', 'high'], defaultModel: 'opus', defaultEffort: 'high' }), []);
  return (
    <div className="window-chrome" data-shell="new" {...(phone ? { 'data-touch': 'true' } : {})} style={{ position: 'fixed', inset: 0 }}>
      <div className="agent-surface" {...(phone ? { 'data-mobile': 'true' } : {})} style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', background: phone ? 'var(--pg-bg, var(--color-bg))' : 'var(--color-bg)' }}>
        <div className="chat-pane" data-testid="pane" style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', minHeight: 0 }}>
          <div className="chat-transcript" style={{ padding: '0 16px 12px', display: 'flex', flexDirection: 'column', gap: 10, overflow: 'auto', minHeight: 0 }}>
            <div style={{ color: 'var(--pg-ink, var(--color-text))', fontSize: 15, lineHeight: '22px' }}>Menüyü düzelttim. Bir de ekran görüntüsü atarsan kontrol ederim.</div>
            <SentMessages />
            <PendingVoiceBubbles session={session} />
          </div>
          <Composer
            session={session}
            model="opus"
            effort="high"
            modelConfig={modelConfig as never}
            onModelChange={() => {}}
            onEffortChange={() => {}}
            busy={false}
            connected
            quote={null}
            onClearQuote={() => {}}
            onSignIn={() => {}}
            mode="chat"
          />
        </div>
      </div>
    </div>
  );
}

const app = <Harness />;
createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>
        <VaultProvider vault="proj" instanceId="harness" isActive bus={new EventTarget()}>
          {params.get('lang') === 'tr' ? <ScopedLocale locale="tr">{app}</ScopedLocale> : app}
        </VaultProvider>
      </I18nProvider>
    </QueryClientProvider>
  </ThemeProvider>,
);
