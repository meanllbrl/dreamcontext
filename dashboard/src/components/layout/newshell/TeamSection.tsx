import { useI18n } from '../../../context/I18nContext';
import { ekipApprovalCount, ekipAsking, ekipAskingCount, ekipUnreadCount, ekipWorkingCount, type EkipMember } from '../../aiteam/teamModel';
import { StatusMark, askRow, markWords, type MarkState } from './StatusMark';
import './TeamList.css';

export { filterMembers } from '../../aiteam/teamWindowModel';

/**
 * The Team row (plan ai-team-alt-ekranlar, Decision 1, owner 2026-11-26: "team'e basıyım double
 * column gibi üyeleri bir pencerede seçeyim, drop down gibi açılmasın"): a press opens the Team
 * window on that project, and NO member row appears under it. It keeps its ONE end mark (option
 * A, owner 2026-11-09), the members' summed mark. This replaces plan-r8 1d and plan r4 D1-D5's
 * in-place list. The classic rail uses the same row. The phone keeps its bottom sheet.
 */

/** Rows before the list becomes its own scroll box. */
export const TEAM_BOX_ROWS = 8;
/** Members before a search field appears. */
export const TEAM_SEARCH_OVER = 12;

export const teamOpenKey = (vault: string | null | undefined): string => `dc.drawer.team.${vault ?? ''}`;

/** A member's mark: its approval and its question wait on the owner; its own work; its unread.
 *  "Super için" is no end mark: it sits on the face (`SuperBadge`), so the name keeps the row. */
export function memberMark(m: EkipMember): MarkState {
  return ekipMark([m]);
}

/** Members' summed mark, split by kind: approvals, and questions (the rest of what waits). */
export function ekipMark(members: readonly EkipMember[]): MarkState {
  const asking = ekipAskingCount(members);
  const approvals = ekipApprovalCount(members);
  return { asking, approvals, questions: asking - approvals, working: ekipWorkingCount(members) > 0, unread: ekipUnreadCount(members) };
}

/** A member's ONE end mark, in the order of what the owner must do (D2, option A). */
export function MemberMark({ m }: { m: EkipMember }) {
  return <StatusMark {...memberMark(m)} />;
}

export interface TeamSectionProps {
  members: readonly EkipMember[];
  vault?: string | null;
  label: string;
  /** Slug of the member whose stage is on screen: the Team row is then the selected one. */
  openSlug?: string | null;
  className?: string;
  testid: string;
  /** Opens the Team window on this project (C2). */
  onOpenTeam(): void;
}

export function TeamSection(p: TeamSectionProps) {
  const { t } = useI18n();
  const empty = p.members.length === 0;
  const asking = ekipAsking(p.members);
  const mark = ekipMark(p.members);
  const holdsOpen = !empty && !!p.openSlug && p.members.some((m) => m.slug === p.openSlug);
  const named = markWords(t, mark);
  return (
    <div className="ns-team-sec" data-testid={`${p.testid}-section`}>
      <div className="ns-team-sec-head">
        <button type="button" className={`ns-team-row ns-team-sec-row ${p.className ?? ''}${holdsOpen ? ' is-sel' : ''}`.trim()}
          aria-current={holdsOpen ? 'page' : undefined}
          data-testid={p.testid} data-vault={p.vault ?? undefined} data-asking={asking ? 'true' : undefined} data-empty={empty ? 'true' : undefined}
          {...askRow(mark.asking)}
          aria-haspopup="dialog"
          aria-label={empty ? `${p.label} (${t('drawer.team.addFirst')})` : named ? `${p.label} (${named})` : p.label}
          title={named ? `${p.label} (${named})` : undefined}
          onClick={() => p.onOpenTeam()}>
          <svg className="ns-team-chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>
          <span className="ns-team-label">{p.label}</span>
          {empty
            ? <span className="ns-team-setup" data-testid="team-empty-slot" aria-hidden="true">{t('drawer.team.setup')}</span>
            : <span className="ns-team-end" data-testid="team-row-mark"><StatusMark {...mark} /></span>}
        </button>
      </div>
    </div>
  );
}
