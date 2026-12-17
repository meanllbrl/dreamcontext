import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useI18n } from '../../context/I18nContext';
import { ApiClient } from '../../api/client';
import type { MemoryVersionPayload } from '../../hooks/useMemoryVersion';
import './RequiresUpdateBanner.css';

/**
 * The team bar (plan hafiza-v2-ayar D9b, criterion 6; owner-approved drawing-teammate.html): when
 * the project on screen was moved to a memory that needs a newer dreamcontext than this app, a bar
 * at the top of the window says so, and Update opens Settings › General › Software update. Hidden
 * otherwise. Older apps see the same words through the soul's `dc:requires` line instead.
 */

/** Read again now and then: the mark arrives with a pull, not with a click here. */
const RECHECK_MS = 10 * 60_000;

/** The bar's look (no data hooks): the drawing's one line and its Update button. */
export function RequiresUpdateBar({ requires, onUpdate }: { requires: string; onUpdate: () => void }) {
  const { t } = useI18n();
  const text = t('requiresUpdate.bar').split('{version}').join(requires);
  // The drawing bolds the first sentence: everything up to its first full stop.
  const cut = text.indexOf('. ');
  const head = cut > 0 ? text.slice(0, cut + 1) : text;
  const rest = cut > 0 ? text.slice(cut + 1) : '';
  return (
    <div className="requires-update-bar" role="status" data-testid="requires-update-bar">
      <p className="requires-update-text"><b>{head}</b>{rest}</p>
      <button type="button" className="requires-update-btn" onClick={onUpdate} data-testid="requires-update-go">{t('requiresUpdate.update')}</button>
    </div>
  );
}

/** Whether the bar shows for a read (pure): only when the mark needs a newer version than this app. */
export function requiresUpdateShown(data: Pick<MemoryVersionPayload, 'requiresNewer' | 'requires'> | undefined): data is Pick<MemoryVersionPayload, 'requiresNewer'> & { requires: string } {
  return !!data && data.requiresNewer === true && typeof data.requires === 'string' && data.requires.length > 0;
}

/** The bar for the project on screen (`vault`); `onUpdate` opens Settings › General there. */
export function RequiresUpdateBanner({ vault, onUpdate }: { vault: string | null; onUpdate: () => void }) {
  const api = useMemo(() => new ApiClient(vault), [vault]);
  const { data } = useQuery({
    queryKey: ['memory-version-bar', vault],
    queryFn: () => api.get<MemoryVersionPayload>('/memory/version'),
    enabled: !!vault,
    refetchInterval: RECHECK_MS,
    retry: false,
  });
  if (!vault || !requiresUpdateShown(data)) return null;
  return <RequiresUpdateBar requires={data.requires} onUpdate={onUpdate} />;
}
