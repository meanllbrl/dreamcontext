import { useI18n } from '../../../context/I18nContext';
import { phoneAllows } from '../../../lib/phoneSurface';
import { TeamIcon } from '../../aiteam/TeamIcons';

/** May a global member be made from here? (The launcher's create route, as today's `canChoose`.) */
export function canMakeGlobal(): boolean {
  return phoneAllows('POST', '/api/launcher/global-agents');
}

/**
 * What the side menu's "Global team" row shows (Decision 6a, C3): the count of the active
 * project's members that work in every project. With none it shows no count when one can be
 * made here, and is absent when not. Pure.
 */
export function globalRowState(count: number, canCreate: boolean): { shown: boolean; count: number | null } {
  if (count > 0) return { shown: true, count };
  return canCreate ? { shown: true, count: null } : { shown: false, count: null };
}

/**
 * "Global team N", under Project Relations (owner 2026-11-26: "global team çok daha net
 * anlaşılır olabilmeli ... nerede, nasıl gidilir"). It opens the Team window on the active
 * project with the Global team page. Never a drawer intent: the window re-targets.
 */
export function GlobalTeamRow({ count, onOpen, current = false }: { count: number; onOpen(): void; current?: boolean }) {
  const { t } = useI18n();
  const state = globalRowState(count, canMakeGlobal());
  if (!state.shown) return null;
  return (
    <button type="button" className={`ns-dr-row ns-dr-entry${current ? ' is-cur' : ''}`} aria-current={current ? 'page' : undefined}
      data-testid="drawer-global-team" onClick={onOpen}
      aria-label={state.count !== null ? `${t('aiteam.window.global.row')} (${state.count})` : t('aiteam.window.global.row')}>
      <span className="ns-dr-ico ns-dr-ico--team" aria-hidden="true"><TeamIcon name="globe" size={16} /></span>
      <span className="ns-dr-t">{t('aiteam.window.global.row')}</span>
      {state.count !== null && <span className="ns-dr-count" data-testid="drawer-global-team-count">{state.count}</span>}
    </button>
  );
}
