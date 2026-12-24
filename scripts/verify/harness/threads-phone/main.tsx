/**
 * The Threads window on the phone's glass face at 390 px (branch super/threads-telefon-composer):
 * the real `ThreadSendBox` (the thread's box) and the real `ChannelComposer` (the channel's box),
 * the real Composer inside each, under the real Threads, phone chat and glass CSS, inside the
 * `.window-chrome` > `.threads-instance--phone` > `.threads-window[data-phone]` frame the app gives
 * them. `?view=thread|channel|window`, `?theme=dark|light`. `window` (telefon A) is the whole real
 * `ThreadsInstance` on the phone over the sample feed in ./feed.ts. Drives nothing itself:
 * scripts/verify/threads-phone-composer.mjs and scripts/verify/threads-phone-a.mjs do.
 */
import './stubs';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../../../dashboard/src/styles/global.css';
import '../../../../dashboard/src/styles/phoneGlass.css';
import '../../../../dashboard/src/components/sleepy/ChatPane.css';
import '../../../../dashboard/src/components/sleepy/AgentTerminal.css';
import '../../../../dashboard/src/components/sleepy/MobileChat.css';
import '../../../../dashboard/src/components/phone/phoneChat.css';
import '../../../../dashboard/src/components/phone/phoneHome.css';
import '../../../../dashboard/src/components/sleepy/chat/composer.css';
import '../../../../dashboard/src/components/threads/threads.css';
// The app loads these for every Threads row (the body's markdown face and the agents' faces).
import '../../../../dashboard/src/components/core/MarkdownPreview.css';
import '../../../../dashboard/src/components/agents/AgentsFeed.css';
import { ThemeProvider } from '../../../../dashboard/src/context/ThemeContext';
import { I18nProvider, useI18n } from '../../../../dashboard/src/context/I18nContext';
import { VaultProvider } from '../../../../dashboard/src/context/VaultContext';
import { ThreadSendBox } from '../../../../dashboard/src/components/threads/ThreadSendBox';
import { ChannelComposer } from '../../../../dashboard/src/components/threads/ChannelComposer';
import { useThreadMentions } from '../../../../dashboard/src/components/threads/MentionPicker';
import { ThreadPostMessage } from '../../../../dashboard/src/components/threads/ThreadMessage';
import { useChannelTargets, useThreadsUnread } from '../../../../dashboard/src/hooks/useThreads';
import { PhoneTabBar } from '../../../../dashboard/src/components/phone/glass/PhoneTabBar';
import type { ThreadsTarget } from '../../../../dashboard/src/components/threads/threadsModel';
import { ThreadsInstance } from '../../../../dashboard/src/components/threads/ThreadsInstance';
import { PhoneNavHeader } from '../../../../dashboard/src/components/phone/glass/PhoneNavHeader';

const params = new URLSearchParams(location.search);
const rawView = params.get('view');
const view = params.get('view') === 'channel' ? 'channel' : params.get('view') === 'window' ? 'window' : 'thread';

const owner = { name: 'Kerem Çınar', tint: 2, initials: 'KÇ' };
const scout = { name: 'Scout · Growth', tint: 6, initials: 'SC', project: 'acme-storefront', agent: true };
const POST = 'Geçen haftaki kampanyadan kaç kişi kayıt oldu, kaçı hâlâ kullanıyor?';
const ANSWER = [
  'Örnek kampanyadan (acme_spring, 1–7.03) **42** kişi kayıt oldu; **15**\'i aktif oldu, **12**\'si hâlâ kullanıyor.',
  '',
  '- 42 kayıt → 15 aktif',
  '- Son 7 günde giren: **12/15**',
  '- Son 3 günde giren: **9/15**',
  '',
  'Kaynak: örnek veri.',
].join('\n');

function ThreadView() {
  const { t } = useI18n();
  const targetsQ = useChannelTargets();
  const mentions = useThreadMentions(targetsQ.data?.targets);
  return (
    <aside className="th-thread" data-testid="threads-thread-panel">
      <PhoneNavHeader back={{ count: 0, onBack: () => {} }} heading={{ title: t('threads.panel.title') }} state="idle"
        labels={{ back: t('threads.back'), search: '', closeSearch: '', info: '' }} />
      <div className="th-tbody" data-testid="threads-thread-body">
        <ThreadPostMessage author={owner as never} at="00:12" body={`@member:acme-storefront/scout ${POST}`} mentions={mentions.rows} />
        <div className="th-rcount">{t('threads.replies.one').replace('{n}', '1')}</div>
        <ThreadPostMessage author={scout as never} at="00:13" body={ANSWER} mentions={mentions.rows} />
      </div>
      <ThreadSendBox place={{ ref: 'post-1' }} scratchId="threads:post-1" title="Scout"
        mentions={mentions} loaded={targetsQ.isSuccess} who="Scout" placeholder={t('threads.panel.placeholder')}
        testId="threads-composer" />
    </aside>
  );
}

function ChannelView() {
  const { t } = useI18n();
  return (
    <div className="th-main" data-testid="threads-feed-col">
      <PhoneNavHeader back={{ count: 0, onBack: () => {} }} heading={{ title: '# growth' }} state="idle"
        labels={{ back: t('threads.back'), search: '', closeSearch: '', info: '' }} />
      <div className="th-feed" data-testid="threads-feed" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <ThreadPostMessage author={scout as never} at="00:13" body={ANSWER} />
      </div>
      <ChannelComposer channel={{ id: 'growth', name: 'growth' }} />
    </div>
  );
}

/** The phone's Threads TAB as the home holds it: the real window over the real bar, its count and its
 *  press. `window.__open(target)` is a widget's or a notice's open. */
function TabView() {
  const [press, setPress] = useState<{ nonce: number; target: ThreadsTarget | null }>({ nonce: 1, target: null });
  const [inside, setInside] = useState(false);
  const count = useThreadsUnread()?.count ?? null;
  const open = (target: ThreadsTarget | null) => setPress((p) => ({ nonce: p.nonce + 1, target }));
  useEffect(() => { (window as unknown as { __open: typeof open }).__open = open; }, []);
  return (
    <div className="window-chrome" data-shell="new" data-touch="true" style={{ position: 'fixed', inset: 0, display: 'flex' }}>
      <div className="pg-home" data-tab="threads" style={{ position: 'absolute', inset: 0 }}>
        <ThreadsInstance tab shown nonce={press.nonce} target={press.target} onExit={() => {}} onInside={setInside} phone />
        <PhoneTabBar tab="threads" onTab={() => {}} waiting={0} away={inside} labels={{ chats: 'Chats', widgets: 'Widgets', apps: 'Apps', bar: 'Main' }}
          threads={{ label: 'Threads', count, aria: 'Threads', onOpen: () => open(null) }} />
      </div>
    </div>
  );
}

function Harness() {
  // `?view=tab`: the phone's Threads TAB as the home holds it (threads-telefon-slack: the home -> a
  // place -> a thread). `?view=mac`: the Mac's Threads window (unchanged).
  if (rawView === 'tab') return <TabView />;
  if (rawView === 'mac') {
    return (
      <div className="window-chrome" data-shell="new" style={{ position: 'fixed', inset: 0, display: 'flex' }}>
        <ThreadsInstance shown nonce={1} onExit={() => {}} />
      </div>
    );
  }
  if (view === 'window') {
    // The real Threads window (telefon A), exactly as WindowChrome mounts it on the phone.
    return (
      <div className="window-chrome" data-shell="new" data-touch="true" style={{ position: 'fixed', inset: 0 }}>
        <ThreadsInstance shown nonce={1} onExit={() => {}} phone />
      </div>
    );
  }
  return (
    <div className="window-chrome" data-shell="new" data-touch="true" style={{ position: 'fixed', inset: 0 }}>
      <div className="project-instance threads-instance threads-instance--phone" data-instance="threads">
        <div className="threads-window" data-phone="true" data-step={view === 'thread' ? 'thread' : 'feed'} data-testid="threads-window">
          {view === 'thread' ? <ThreadView /> : <ChannelView />}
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
          <Harness />
        </VaultProvider>
      </I18nProvider>
    </QueryClientProvider>
  </ThemeProvider>,
);
