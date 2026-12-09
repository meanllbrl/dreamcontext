/**
 * A Studio asset on the Super's stage (`super open studio <slug>`, owner 9 Dec #4): the Studio
 * viewer itself (play, comment at a second, versions; the same comments as in Studio, since it is
 * the same AssetPage on the same asset) under two buttons: "Studio'da aç" (the Studio tab on that
 * asset) and "Yan panelde aç" (this card side by side with the Super). No viewer of its own.
 */
import { useI18n } from '../../../context/I18nContext';
import { AssetPage } from '../../../pages/design/studio/AssetPage';
import '../../../pages/DesignPage.css';
import '../../../pages/design/studio/Studio.css';

export function StudioCard({ slug, narrow, onOpenStudio, onSideBySide }: {
  slug: string;
  narrow: boolean;
  onOpenStudio: () => void;
  /** Absent once the card already sits beside the Super (the panel, side by side). */
  onSideBySide?: () => void;
}) {
  const { t } = useI18n();
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <div className="super-card-view super-card-view--studio" data-testid="super-studio-card">
      <div className="super-studio-bar">
        <button type="button" className="super-queue-btn" onPointerDown={stop} onClick={(e) => { stop(e); onOpenStudio(); }} data-testid="super-studio-open">
          {t('super.studio.openInStudio')}
        </button>
        {onSideBySide && (
          <button type="button" className="super-queue-btn" onPointerDown={stop} onClick={(e) => { stop(e); onSideBySide(); }} data-testid="super-studio-side">
            {t('super.studio.openSide')}
          </button>
        )}
      </div>
      <div className="super-studio-viewer">
        <AssetPage slug={slug} go={() => onOpenStudio()} barSlot={null} narrow={narrow} />
      </div>
    </div>
  );
}
