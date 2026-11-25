import { useI18n } from '../../context/I18nContext';
import type { ConflictAnswer, Draft } from './autosaveLogic';

/**
 * S7: Claude wrote the paragraph the owner was writing. Each clash is drawn as both versions
 * (his, and Claude's marked); everything else Claude wrote was merged in already. Text only,
 * never HTML (C8).
 */
export function ConflictBanner({ conflict, onResolve }: { conflict: ConflictAnswer; onResolve: (choice: 'mine' | 'theirs') => void }) {
  const { t } = useI18n();
  return (
    <section className="kn-banner kn-banner--conflict" role="alert" data-testid="knowledge-conflict">
      <p className="kn-banner-title">{t('knowledge.conflict.title')}</p>
      {conflict.conflicts.map((c, i) => (
        <div key={i} className="kn-clash">
          <p className="kn-clash-label">{t('knowledge.conflict.yours')}</p>
          <p className="kn-clash-text kn-clash-text--mine">{c.mine || '—'}</p>
          <p className="kn-clash-label">{t('knowledge.conflict.claudes')}</p>
          <p className="kn-clash-text"><mark>{c.theirs || '—'}</mark></p>
        </div>
      ))}
      <p className="kn-banner-note">{t('knowledge.conflict.note')}</p>
      <div className="kn-banner-acts">
        <button type="button" className="kn-btn kn-btn--primary" data-testid="knowledge-keep-mine" onClick={() => onResolve('mine')}>{t('knowledge.conflict.keepMine')}</button>
        <button type="button" className="kn-btn" data-testid="knowledge-use-claudes" onClick={() => onResolve('theirs')}>{t('knowledge.conflict.useClaudes')}</button>
      </div>
    </section>
  );
}

/** A copy kept on this Mac from a save that never landed, offered when the page opens (C9). */
export function DraftBanner({ draft, onTake }: { draft: Draft; onTake: (choice: 'mine' | 'file') => void }) {
  const { t } = useI18n();
  return (
    <section className="kn-banner" role="status" data-testid="knowledge-draft">
      <p className="kn-banner-title">{t('knowledge.draft.title')}</p>
      <p className="kn-clash-text kn-clash-text--mine">{draft.body.length > 280 ? `${draft.body.slice(0, 280)}…` : draft.body}</p>
      <div className="kn-banner-acts">
        <button type="button" className="kn-btn kn-btn--primary" onClick={() => onTake('mine')}>{t('knowledge.draft.keepMine')}</button>
        <button type="button" className="kn-btn" onClick={() => onTake('file')}>{t('knowledge.draft.useFile')}</button>
      </div>
    </section>
  );
}
