/**
 * The Studio viewer's zoom control: − , the percentage (a fit / 100% toggle), + and Fit. It reuses
 * the image viewer's `viewer-tool` buttons so the two viewers read as one.
 */
import { useI18n } from '../../../context/I18nContext';
import '../../../components/layout/ImageViewer.css';

function Glyph({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden="true" focusable="false"><path d={d} /></svg>
  );
}

export function ZoomControl({ percent, fitted, canOut, canIn, onOut, onIn, onFit, onPercent }: {
  /** The percentage shown, against the asset's real pixels. */
  percent: number; fitted: boolean; canOut: boolean; canIn: boolean;
  onOut: () => void; onIn: () => void; onFit: () => void; onPercent: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="image-viewer-zoom std-zoom" role="group" aria-label={t('std.zoom')} data-testid="std-zoom"
      onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <button type="button" className="viewer-tool" onClick={onOut} disabled={!canOut} aria-label={t('imageViewer.zoomOut')} title={`${t('imageViewer.zoomOut')} · ⌘−`} data-testid="std-zoom-out"><Glyph d="M6 12h12" /></button>
      <button type="button" className="viewer-tool viewer-tool--level" onClick={onPercent} title={`${t('std.zoomActual')} · ⌘1`} data-testid="std-zoom-level">{percent}%</button>
      <button type="button" className="viewer-tool" onClick={onIn} disabled={!canIn} aria-label={t('imageViewer.zoomIn')} title={`${t('imageViewer.zoomIn')} · ⌘+`} data-testid="std-zoom-in"><Glyph d="M6 12h12M12 6v12" /></button>
      <button type="button" className="viewer-tool" onClick={onFit} disabled={fitted} title={`${t('imageViewer.fit')} · ⌘0`} data-testid="std-zoom-fit">{t('imageViewer.fit')}</button>
    </div>
  );
}
