/**
 * The phone Super chat's Agenda and Stage (direction A, owner 2026-12-07) with the REAL pieces: the
 * glass header (PhoneNavHeader) with the Agenda button in its action slot, the real Composer in its
 * Super view, and the real sheet (PhoneSuperSheet: the desktop's SuperAgenda over a digest, the
 * Stage tab, the full-screen viewer). Wired as AgentSurface and ChatPane wire them: the pane
 * publishes its count (publishSuperDoor), the header reads it (useSuperDoor) and fires the open
 * (openSuperDoor); the comment icon stages an About chip in the composer (insertRef) and the sheet
 * slides away. The transcript is a stand-in that draws what was sent. `?theme=dark|light`.
 * scripts/verify/phone-super-doors.mjs drives it.
 */
import './stubs';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../../../dashboard/src/styles/global.css';
import '../../../../dashboard/src/styles/phoneGlass.css';
import '../../../../dashboard/src/components/sleepy/ChatPane.css';
import '../../../../dashboard/src/components/sleepy/AgentTerminal.css';
import '../../../../dashboard/src/components/sleepy/super/SuperAgenda.css';
import '../../../../dashboard/src/components/phone/phoneChat.css';
import '../../../../dashboard/src/components/phone/phoneHome.css';
import { ThemeProvider } from '../../../../dashboard/src/context/ThemeContext';
import { I18nProvider, useI18n } from '../../../../dashboard/src/context/I18nContext';
import { VaultProvider, useApi } from '../../../../dashboard/src/context/VaultContext';
import { Composer } from '../../../../dashboard/src/components/sleepy/chat/Composer';
import type { ComposerHost } from '../../../../dashboard/src/components/sleepy/chat/composerHost';
import { PhoneNavHeader } from '../../../../dashboard/src/components/phone/glass/PhoneNavHeader';
import { PhoneSuperDoorButton, PhoneSuperSheet, agendaWaiting, postPhoneLater, postPhonePadStatus, type SuperSheetTab } from '../../../../dashboard/src/components/phone/PhoneSuperDoors';
import type { SuperJobWire } from '../../../../dashboard/src/components/handsfree/macContract';
import { openSuperDoor, publishSuperDoor, usePhonePaneEvent, useSuperDoor } from '../../../../dashboard/src/components/phone/PhoneChatInfo';
import { remoteStageState } from '../../../../dashboard/src/components/sleepy/super/remoteStage';
import { agendaAboutBlock, agendaRefName, type AgendaRow } from '../../../../dashboard/src/components/sleepy/super/superHandover';
import { insertRef, nextAttachmentId } from '../../../../dashboard/src/components/sleepy/chat/composerScratch';
import { readSuperDigest } from '../../../../dashboard/src/lib/superTypes';
import { STAGE_VIEW } from './stubs';

const CID = '00000000-0000-4000-8000-000000000003';
const H = 3600_000;
const now = Date.now();
const DIGEST = readSuperDigest({
  key: 'k1',
  pad: [
    { id: 'n1', section: 'waiting', text: 'Phone: pick how agenda and stage open', at: now - 2 * H },
    { id: 'n2', section: 'waiting', text: 'OpenRouter hesabına kredi yükle (1 $ kaldı, ses yakında durur) ve sonra telefondaki sesli yanıtı bir kez daha dene', at: now - 3 * H },
    { id: 'n3', section: 'now', text: 'Member insight wrap-up, proved with a real member', at: now - 4 * H, stage: 'almost' },
    { id: 'n4', section: 'now', text: 'Voice note: save, then send', at: now - 5 * H, stage: 'todo' },
    { id: 'n5', section: 'now', text: 'Ege: Migros window in the real Chrome', at: now - 1 * H, author: 'owner' },
    { id: 'n6', section: 'done', text: 'Composer on one row', at: now - 6 * H },
    { id: 'n7', section: 'done', text: 'Day chips stick while scrolling', at: now - 7 * H },
  ],
  waiting: [], ownerBatches: [], names: {},
})!;

// A running job as the phone wire carries it: the server already dropped the brief's machine fields
// (owner-brief.ts), so the title is his words (telefon-ajanda-duzen C4).
const JOBS: SuperJobWire[] = [
  { conversationId: '00000000-0000-4000-8000-0000000000j1', title: 'Composer ek çipleri yapımı', state: 'working', startedAt: now - 14 * 60_000, lastLine: 'Writing the chip styles' },
];
const jobsOpened: string[] = [];
(window as unknown as { __jobs: string[] }).__jobs = jobsOpened;

const sent: string[] = [];
(window as unknown as { __sent: string[] }).__sent = sent;

function Harness() {
  const { t } = useI18n();
  const api = useApi();
  const [page, setPage] = useState<SuperSheetTab | null>(null);
  const [msgs, setMsgs] = useState<string[]>([]);
  const SID = 'harness-super';
  const waiting = agendaWaiting(DIGEST, t('super.centre.name'));
  useEffect(() => { publishSuperDoor(SID, waiting); }, [waiting]);
  usePhonePaneEvent('super', SID, () => setPage('agenda'));
  const door = useSuperDoor(SID);
  const stage = useMemo(() => remoteStageState(STAGE_VIEW), []);
  // The draft lives on the session, as the real ChatSession keeps it (the composer reads it back).
  const draftRef = useMemo(() => ({ text: '' }), []);
  const session: ComposerHost = useMemo(() => ({
    claudeId: CID,
    getModel: () => ({ draft: draftRef.text, draftEpoch: 0, history: [], items: [] }),
    syncDraft: (d: string) => { draftRef.text = d; },
    setFocusTarget: () => {},
    send: (text) => { sent.push(text); setMsgs((m) => [...m, text]); },
    steer: () => false,
    enqueue: () => {},
    interrupt: () => {},
    bargeInSpeech: () => {},
    onSpeaking: (fn) => { fn(false); return () => {}; },
  }), []);
  const writeAbout = useCallback((row: AgendaRow) => {
    const text = agendaAboutBlock(row);
    if (!text) return;
    insertRef(CID, { id: nextAttachmentId(), kind: 'about', name: agendaRefName(row, { about: t('super.agenda.about'), question: t('super.agenda.aboutQuestion'), superQuestion: t('super.agenda.aboutSuperQuestion'), aQuestion: t('super.agenda.aboutAQuestion') }), text });
  }, [t]);
  const modelConfig = useMemo(() => ({ models: [{ id: 'opus', label: 'Opus' }], efforts: ['medium', 'high'], defaultModel: 'opus', defaultEffort: 'high' }), []);
  const own = (m: string) => m.split('\n').filter((l) => !l.startsWith('[About ') && !l.startsWith('line: ')).join('\n').trim();
  const abouts = (m: string) => (m.match(/^\[About agenda line/gm) ?? []).length;
  return (
    <div className="window-chrome" data-shell="new" data-touch="true" style={{ position: 'fixed', inset: 0 }}>
      <div className="agent-surface" data-mobile="true" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--pg-bg, var(--color-bg))' }}>
        <div className="agent-overlay-head">
          <PhoneNavHeader
            back={{ count: 0, onBack: () => {} }}
            avatar={<span style={{ width: 32, height: 32, borderRadius: 16, background: 'var(--pg-glass-sel)', display: 'inline-block' }} />}
            title="Super Agent"
            sub={t('phone.row.working')}
            state="working"
            onSearch={() => {}}
            action={door !== null ? <PhoneSuperDoorButton waiting={door} onOpen={() => openSuperDoor(SID)} /> : null}
            labels={{ back: t('phone.nav.back'), search: t('phone.nav.search'), closeSearch: t('phone.nav.closeSearch'), info: t('phone.nav.info') }}
          />
        </div>
        <div className="agent-pane-slot" style={{ position: "relative", flex: 1, minHeight: 0 }}>
        <div className="chat-pane" data-testid="pane" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div data-testid="transcript" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 12, fontSize: 16, lineHeight: '24px', color: 'var(--pg-ink, var(--color-text))' }}>
            <div><b>Düzeltmeyi başlattım.</b> Önce hatanın gerçek nedeni bulunacak; bağlantı koparsa uygulama kendisi tekrar deneyecek.</div>
            <div style={{ alignSelf: 'flex-end', maxWidth: '80%', padding: '8px 14px', borderRadius: 18, background: 'var(--color-accent-soft, rgba(124,92,255,.18))' }}>Kapalı superi açamıyor sanırım</div>
            <div>Telefon için üç yön çizdim. Resimler sahnede.</div>
            {msgs.map((m, i) => (
              <div key={i} data-testid="sent-bubble" style={{ alignSelf: 'flex-end', maxWidth: '80%', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                {abouts(m) > 0 && <span style={{ fontSize: 13, color: 'var(--pg-ink-muted)' }}>About {abouts(m)} agenda lines</span>}
                <span style={{ padding: '8px 14px', borderRadius: 18, background: 'var(--color-accent-soft, rgba(124,92,255,.18))' }}>{own(m)}</span>
              </div>
            ))}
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
            superView
          />
          {page && (
            <PhoneSuperSheet
              tab={page}
              onTab={setPage}
              digest={DIGEST}
              stage={stage}
              stageLoading={false}
              vault="proj"
              onClose={() => setPage(null)}
              onPadStatus={(id, status) => postPhonePadStatus(api, id, status)}
              onLater={(key, until) => postPhoneLater(api, key, until)}
              jobs={JOBS}
              onJob={(id) => { jobsOpened.push(id); setPage(null); }}
              onWriteAbout={writeAbout}
              onThread={() => true}
              threadRowKey={null}
            />
          )}
        </div>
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
