/**
 * Asking Claude from Studio (plan studio-video C5, r3 composer-needs-board): New and Add existing
 * open this box with a starting line; sending it asks the server for the brief (which `studio add`
 * path, which skills) and starts a NEW chat tab named for the job. "Ask Claude" on a state (a
 * problem, a missing layer map) hands the same kind of job over with the asset's address.
 */
import { useState } from 'react';
import { useApi, useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { handOff } from '../../../components/apps/askAgent';
import { assetPointerLine } from '../../../components/whiteboard/commentsAskLogic';
import type { AssetKind } from './studioApi';

export type AskIntent = 'new' | 'add-existing';

/** The box's starting line: the owner finishes it in his own words. */
export function askStart(intent: AskIntent, kind: AssetKind, t: (k: string) => string): string {
  if (intent === 'new') return kind === 'video' ? t('std.ask.newVideo') : t('std.ask.newImage');
  return kind === 'video' ? t('std.ask.addVideo') : t('std.ask.addImage');
}

/** A job about one asset, handed to a new chat (Ask Claude on a state). */
export async function askAboutAsset(bus: EventTarget, vault: string, slug: string, title: string, line: string): Promise<boolean> {
  return handOff(bus, vault, `Studio: ${title}`, `${line}\n\n${assetPointerLine(slug)}`);
}

export function StudioAsk({ intent, kind: initialKind, onClose }: { intent: AskIntent; kind: AssetKind | null; onClose: () => void }) {
  const api = useApi();
  const { vault, bus } = useVault();
  const { t } = useI18n();
  const [kind, setKind] = useState<AssetKind>(initialKind ?? 'video');
  const [text, setText] = useState(() => askStart(intent, initialKind ?? 'video', t));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const pickKind = (k: AssetKind) => {
    // The starting line follows the kind until the owner writes his own.
    if (text === askStart(intent, kind, t)) setText(askStart(intent, k, t));
    setKind(k);
  };
  const send = async () => {
    if (!text.trim() || busy || !vault) return;
    setBusy(true);
    setNote(null);
    try {
      const brief = await api.ownerPost<{ prompt: string; title: string }>('/studio/brief', { intent, kind, text: text.trim() });
      const ok = await handOff(bus, vault, brief.title, brief.prompt);
      if (ok) onClose(); else setNote(t('std.ask.notStarted'));
    } catch (e) {
      setNote((e as Error).message || t('std.ask.notStarted'));
    } finally { setBusy(false); }
  };
  return (
    <form className="std-ask" data-testid="std-ask" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <div className="std-ask-head">
        <b>{intent === 'new' ? t('std.ask.titleNew') : t('std.ask.titleAdd')}</b>
        {initialKind === null && (
          <div className="dsn-seg" role="tablist" aria-label={t('std.kind')}>
            {(['video', 'image'] as const).map((k) => <button key={k} type="button" role="tab" className="dsn-seg-btn" aria-selected={kind === k} onClick={() => pickKind(k)}>{t(`std.kind.${k}`)}</button>)}
          </div>
        )}
        <button type="button" className="dsn-icon-btn" onClick={onClose} aria-label={t('std.close')}>×</button>
      </div>
      <textarea value={text} rows={3} autoFocus onChange={(e) => setText(e.target.value)} aria-label={t('std.ask.label')}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } if (e.key === 'Escape') onClose(); }} />
      <div className="std-ask-foot">
        <span className="dsn-meta">{note ?? t('std.ask.hint')}</span>
        <button type="submit" className="dsn-btn dsn-btn--primary" disabled={!text.trim() || busy} data-testid="std-ask-send">{t('std.ask.send')}</button>
      </div>
    </form>
  );
}
