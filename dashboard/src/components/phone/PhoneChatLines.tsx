import { useEffect, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { pollMs } from '../../lib/windowActivity';
import { Orb } from '../core/Orb';
import { crewLabel, teammateLabel } from '../sleepy/chat/BackgroundShellsTray';
import { isBackgroundShell, type SubAgentRun } from '../sleepy/chat/chatEntities';
import { QuietLine } from '../sleepy/super/QuietLine';
import { turnClock } from '../sleepy/super/superSteps';
import './phoneChatLines.css';

/** A background command younger than this is the agent's own errand: it is never drawn. */
export const BACKGROUND_LINE_AFTER_MS = 30_000;

/** What still runs once the turn is over: teammates at once, a command only when it lasts. Pure. */
export function backgroundWork(runs: readonly SubAgentRun[], teammates: readonly SubAgentRun[], now: number): { mates: SubAgentRun[]; shells: SubAgentRun[] } {
  return {
    mates: teammates.filter((r) => r.status === 'running'),
    shells: runs.filter((r) => isBackgroundShell(r) && r.status === 'running' && now - r.startedAt >= BACKGROUND_LINE_AFTER_MS),
  };
}

/**
 * The "now" row after the Super has finished speaking: work that goes on without it. The host
 * draws it only when no live line of the turn is up. A tap opens the output with its Stop; with
 * several runs it lists them first.
 */
export function PhoneBackgroundLine({ runs, teammates, onOpenShell, onOpenMate }: {
  runs: readonly SubAgentRun[];
  teammates: readonly SubAgentRun[];
  onOpenShell: (run: SubAgentRun) => void;
  onOpenMate: (run: SubAgentRun) => void;
}) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const any = teammates.some((r) => r.status === 'running') || runs.some((r) => isBackgroundShell(r) && r.status === 'running');
  useEffect(() => {
    if (!any) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), pollMs(1000));
    return () => clearInterval(timer);
  }, [any]);
  const { mates, shells } = backgroundWork(runs, teammates, now);
  const all = [...mates, ...shells];
  if (!all.length) return null;
  const text = mates.length
    ? t(mates.length === 1 ? 'phone.now.mate' : 'phone.now.mates').replace('{names}', crewLabel(mates))
    : t(shells.length === 1 ? 'phone.now.shell' : 'phone.now.shells').replace('{n}', String(shells.length));
  const clock = (r: SubAgentRun) => turnClock(Math.max(0, now - r.startedAt), t);
  const openRun = (r: SubAgentRun) => (mates.includes(r) ? onOpenMate(r) : onOpenShell(r));
  const oldest = all.reduce((a, b) => (b.startedAt < a.startedAt ? b : a));
  return (
    <div>
      <QuietLine
        mark={<Orb className="super-steps-orb" />} text={text} time={clock(oldest)} testId="pg-now-line"
        {...(all.length === 1 ? { onTap: () => openRun(all[0]) } : { open, onTap: () => setOpen((o) => !o) })}
      />
      {all.length > 1 && open && (
        <div className="quiet-line-rows">
          {all.map((r) => (
            <button key={r.taskId} type="button" className="quiet-line-row" data-haptic="light" data-testid="pg-now-row" onClick={() => openRun(r)}>
              <span className="quiet-line-row-name">{mates.includes(r) ? teammateLabel(r) : r.name}</span>
              <span className="quiet-line-time">{clock(r)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
