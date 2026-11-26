import { useContext } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useVaultId } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { requestManageMembers } from '../../lib/openAgents';
import { useProjectEkip } from '../aiteam/useProjectEkip';
import { TeamSection } from './newshell/TeamSection';

/**
 * The classic rail's Ekip row (under Chat): the same row and list as the new shell's drawer
 * (plan-r10 1d), for the ONE project this rail belongs to: its own members, then the members of
 * all projects. Members come from `GET /agent/sessions?summary=1` `members`; the row opens the
 * Team window (plan ai-team-alt-ekranlar, Decision 1: one rule for both shells).
 */
export function SidebarTeam() {
  // Outside a query client (a bare render of the rail) there is nothing to read: no row, and the
  // rail renders exactly as it did before the Ekip row existed.
  const client = useContext(QueryClientContext);
  return client ? <SidebarTeamRows /> : null;
}

function SidebarTeamRows() {
  const { t } = useI18n();
  const { vault: vaultId } = useVaultId();
  // The rail is its project's own, always the one in view (useProjectEkip: projectEkip(all, true)).
  const members = useProjectEkip();

  if (!members.length) return null;
  return (
    <li className="sidebar-team">
      <TeamSection members={members} vault={vaultId} label={t('drawer.team.row')} className="sidebar-item" testid="drawer-team-row"
        onOpenTeam={() => requestManageMembers()} />
    </li>
  );
}
