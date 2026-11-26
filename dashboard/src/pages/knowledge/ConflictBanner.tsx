import { useI18n } from '../../context/I18nContext';
import type { Draft } from './autosaveLogic';

/**
 * S7 as approved (sonra/conflict-acik-1440.png): one compact line above the title, the two
 * choices beside it. The clash itself is drawn inside the page body (KnowledgeEditor `clash`:
 * Claude's words marked, the owner's struck through where they stood). Text only, never HTML (C8).
 */
export function ConflictBanner({ onResolve }: { onResolve: (choice: 'mine' | 'theirs') => void }) {
  const { t } = useI18n();
  return (
    <section className="kn-banner kn-banner--conflict" role="alert" data-testid="knowledge-conflict">
      <SparkIcon />
      <p className="kn-banner-line">{t('knowledge.conflict.title')}</p>
      <div className="kn-banner-acts">
        <button type="button" className="kn-btn" data-testid="knowledge-keep-mine" onClick={() => onResolve('mine')}>{t('knowledge.conflict.keepMine')}</button>
        <button type="button" className="kn-btn" data-testid="knowledge-use-claudes" onClick={() => onResolve('theirs')}>{t('knowledge.conflict.useClaudes')}</button>
      </div>
    </section>
  );
}

/** A copy kept on this Mac from a save that never landed, offered when the page opens (C9). */
export function DraftBanner({ draft, onTake }: { draft: Draft; onTake: (choice: 'mine' | 'file') => void }) {
  const { t } = useI18n();
  return (
    <section className="kn-banner kn-banner--draft" role="status" data-testid="knowledge-draft">
      <div className="kn-banner-main">
        <p className="kn-banner-line">{t('knowledge.draft.title')}</p>
        <p className="kn-clash-text kn-clash-text--mine">{draft.body.length > 280 ? `${draft.body.slice(0, 280)}…` : draft.body}</p>
      </div>
      <div className="kn-banner-acts">
        <button type="button" className="kn-btn kn-btn--primary" onClick={() => onTake('mine')}>{t('knowledge.draft.keepMine')}</button>
        <button type="button" className="kn-btn" onClick={() => onTake('file')}>{t('knowledge.draft.useFile')}</button>
      </div>
    </section>
  );
}

function SparkIcon() {
  return (
    <svg className="kn-banner-ico" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
      <path d="M8 2v3M8 11v3M2 8h3M11 8h3M3.8 3.8l2 2M10.2 10.2l2 2M3.8 12.2l2-2M10.2 5.8l2-2" />
    </svg>
  );
}
