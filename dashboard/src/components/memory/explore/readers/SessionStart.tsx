/**
 * The "Session start" row of Used in this chat: what this chat got on top (its measured size), and
 * below it what a new session or sub-agent reads now (`StartView`, today's measurement).
 */
import type { ChatTrace } from '../../../../hooks/useMemoryView';
import { StartView } from '../../StartView';
import { clock, tokensLabel } from '../model';

export function SessionStartReader({ trace, onRecord }: { trace?: ChatTrace; onRecord: (id: string) => void }) {
  const s = trace?.start;
  let line: string;
  if (!s) line = 'This chat has no session start on record.';
  else if (s.cancelled) line = 'Session start: not delivered (cancelled). This chat began without the project context.';
  else line = `This chat began with ${tokensLabel(s.tokens)} tokens of project context${s.at ? ` at ${clock(s.at)}` : ''}${s.coreIds.length ? `, ${s.coreIds.length} memory records among them` : ''}.${s.partial ? ' Part of it was too large to keep in the chat record.' : ''}`;
  return (
    <>
      <p className="cx-source">{line}</p>
      <h3>What a new session reads now</h3>
      <div className="cx-start"><StartView onRecord={onRecord} /></div>
    </>
  );
}
