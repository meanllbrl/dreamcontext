import type { ReactNode } from 'react';
import './quietLine.css';

/**
 * A chat's interim state as one quiet row (owner 2026-12-24, drawing A): a mark, what is going on,
 * its time, and an arrow only when a press opens something. The Super's words are the one heavy
 * thing on screen. One component for the phone and the Mac; quietLine.css holds each one's sizes.
 */

function Icon({ d, children }: { d?: string; children?: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d ? <path d={d} /> : children}
    </svg>
  );
}
export const LINE_MARKS = {
  back: <Icon d="M9 14l-4-4 4-4M5 10h9a5 5 0 0 1 5 5v3" />,
  alert: <Icon><path d="M12 7v6M12 17v.01" /><circle cx="12" cy="12" r="9" /></Icon>,
  still: <i className="quiet-line-still" aria-hidden="true" />,
} as const;

export function QuietLine({ mark, text, time, tone, open, onTap, testId }: {
  mark: ReactNode;
  text: string;
  time?: string;
  tone?: 'alert';
  /** Set: the press folds rows open under the line (the arrow turns). */
  open?: boolean;
  onTap?: () => void;
  testId?: string;
}) {
  const body = (
    <>
      <span className="quiet-line-mark">{mark}</span>
      <span className="quiet-line-text">{text}</span>
      {time ? <span className="quiet-line-time" aria-hidden="true">{time}</span> : null}
      {onTap ? <span className="quiet-line-go" data-open={open || undefined}><Icon d="M9 6l6 6-6 6" /></span> : null}
    </>
  );
  if (!onTap) return <div className="quiet-line" role="note" data-tone={tone} data-testid={testId}>{body}</div>;
  return <button type="button" className="quiet-line" data-haptic="light" data-tone={tone} data-testid={testId} aria-expanded={open} onClick={onTap}>{body}</button>;
}
