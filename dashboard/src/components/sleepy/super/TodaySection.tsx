import { useState, type ReactNode } from 'react';

/**
 * One disclosure section of the Today column (Yön 2: Slack sidebar sections), as a component so a
 * member's own sections (Scorecard, Tasks, Routines, Instructions) draw exactly like the Super's
 * Waiting on you / Working. Same classes as SuperAgenda's column `section`; `aside` is a quiet
 * action at the head's right ("All work ›", "+ New"). A stage module: no chat UI here.
 */
export function TodaySection({ id, label, count, aside, defaultClosed = false, children }: {
  id: string;
  label: string;
  /** Drawn after the label when given (never a "to do" count: what the section holds). */
  count?: number;
  aside?: ReactNode;
  defaultClosed?: boolean;
  children: ReactNode;
}) {
  const [closed, setClosed] = useState(defaultClosed);
  return (
    <section className="today-sec super-agenda-sec member-sec" data-section={id} data-testid={`member-section-${id}`} data-closed={closed ? 'true' : undefined}>
      <div className="member-sec-h">
        <button type="button" className="today-sec-h" aria-expanded={!closed} onClick={() => setClosed((c) => !c)}>
          <span className="today-chev" aria-hidden />
          <span>{label}</span>
          {typeof count === 'number' && <span className="super-agenda-n">{count}</span>}
        </button>
        {aside && <span className="member-sec-aside">{aside}</span>}
      </div>
      {!closed && children}
    </section>
  );
}
