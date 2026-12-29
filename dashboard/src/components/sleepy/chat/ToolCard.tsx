import { memo, useState } from 'react';
import { BrowserSlot } from './browserHost';
import { MarkdownPreview } from '../../core/MarkdownPreview';
import {
  parseEditDiff, deriveDiffStartLine, GENERIC_RESULT_CHAR_CAP, isDreamcontextSkill,
  stringifyToolValue, toolResultText, toolResultLineCount,
} from './chatEntities';
import { Duration, DiffStat, CopyButton } from './atoms';
import { ToolHeader, TerminalBlock, DiffView } from './molecules';
import { DreamActionCard } from './DreamActionCard';
import { parseDreamActions } from './dreamCommand';
import { toolAction } from './toolAction';
import type { AgentRoleId } from '../../../lib/agentRoles';
import type { ChatToolItem } from '../chatSession';

/**
 * ORGANISM — one tool-call card (state 2's collapsible tool cards, state 9's drill-in
 * reuse). Binds a {@link ChatToolItem} to the shared header + one of three bodies:
 *
 *   Bash          → `TerminalBlock`  (dark shell surface, tone-classified output)
 *   Edit/Write    → `DiffView`       (numeric gutter when the start line is provable)
 *   anything else → raw input/result
 *
 * All layout, spacing, and state colors come from `molecules.tsx` / `atoms.tsx` — this
 * file only decides WHICH molecule a tool renders as, and what its header reads. Reused
 * byte-for-byte in the sub-agent drill-in (`SlideOver`'s `mode:'subagent'`) via
 * `TranscriptItem`.
 */

function inputString(input: unknown, key: string): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const v = (input as Record<string, unknown>)[key];
  return typeof v === 'string' && v ? v : undefined;
}

/** How big the untruncated result is, for the expander's label. */
function formatByteCount(chars: number): string {
  if (chars < 1024) return `${chars} characters`;
  if (chars < 1024 * 1024) return `${Math.round(chars / 1024)} KB`;
  return `${(chars / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * ExitPlanMode's body: the plan as markdown, not as a JSON dump. Its input is one long
 * markdown string, so the generic body rendered it with every newline escaped — a wall of
 * `\n`s that was, until the plan got a card of its own, the only place the plan could be
 * read at all (owner report 07-26). The decision itself lives in `PlanCard`; this is the
 * receipt you re-open afterwards.
 */
function PlanBody({ plan, result }: { plan: string; result: unknown }) {
  const text = result !== undefined ? toolResultText(result) : '';
  return (
    <div className="chat-toolcard-plan">
      <MarkdownPreview content={plan} />
      {text && <p className="chat-toolcard-planresult">{text}</p>}
    </div>
  );
}

function GenericBody({ item }: { item: ChatToolItem }) {
  const [showAll, setShowAll] = useState(false);
  const input = stringifyToolValue(item.input);
  const result = item.result !== undefined ? stringifyToolValue(item.result) : '';
  // A `Read` comes back WHOLE — a large generated file is megabytes of text, and dropping
  // all of it into a `<pre>` costs the string, the text node, and a layout pass over it
  // every time the card renders. Truncated to a budget with the rest one click away; Copy
  // still hands over the complete result.
  const overBudget = !showAll && result.length > GENERIC_RESULT_CHAR_CAP;
  const shownResult = overBudget ? result.slice(0, GENERIC_RESULT_CHAR_CAP) : result;
  return (
    <div className="chat-toolcard-generic">
      <div className="chat-toolcard-section">
        <span className="chat-toolcard-label">Input</span>
        <pre>{input}</pre>
      </div>
      {result && (
        <div className="chat-toolcard-section">
          <div className="chat-toolcard-section-head">
            <span className="chat-toolcard-label">Result</span>
            <CopyButton text={result} />
          </div>
          <pre>{shownResult}</pre>
          {overBudget && (
            <button type="button" className="chat-toolcard-more" onClick={() => setShowAll(true)}>
              ⋯ show all {formatByteCount(result.length)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ToolCardInner({
  item, onOpenFile, actor = 'lead', stretch, stretchRunning = false, replyGroup,
}: {
  item: ChatToolItem;
  onOpenFile: (path: string) => void;
  /** Who took this step. Defaults to the lead. */
  actor?: AgentRoleId;
  /** Opens its stretch (the avatar shows) or follows the line above (the face is hidden, the
   *  column kept). Absent, the row stands alone and shows its avatar. */
  stretch?: 'lead' | 'follow';
  /** A step anywhere in this row's stretch is running: its avatar works. */
  stretchRunning?: boolean;
  /** The Super answer group it belongs to (a thin line beside it). */
  replyGroup?: string;
}) {
  // Only an EDIT opens on its own: what changed in your files is the one tool body you
  // always want to see. Everything else — Bash above all — stays a one-line receipt you
  // can open (owner call 07-25: an agent turn is mostly shell calls, and their expanded
  // terminal blocks pushed the actual answer off the screen). `null` means "no explicit
  // choice yet" so the default can still resolve as the tool's input streams in — an early
  // `useState(defaultOpen)` would freeze on the pre-input value.
  const [override, setOverride] = useState<boolean | null>(null);

  const isBash = item.name === 'Bash';
  // A shell call that runs OUR CLI is not a shell call the reader cares about as shell — it is
  // the app acting on itself, and it gets a row that says which action on which object (owner
  // report 08-01). Decided here rather than in `ChatPane` so the drill-in transcript and the
  // run-card rows inherit it for free — this component is the one place a tool row is drawn.
  const dreamActions = isBash ? parseDreamActions(inputString(item.input, 'command')) : [];

  const plan = item.name === 'ExitPlanMode' ? inputString(item.input, 'plan') : undefined;
  const diff = isBash || plan ? null : parseEditDiff(item.input);
  // The row's headline is what the step DID, in the tense of its status ("Reading", "Read",
  // "Couldn't read"); the tool's name is only in the title and the opened body.
  const action = toolAction(item.name, item.input, item.status);
  const subject = action.subject;
  const skill = item.name === 'Skill' ? inputString(item.input, 'skill') : undefined;
  const brand = !!skill && isDreamcontextSkill(skill);
  const lineCount = toolResultLineCount(item.result);
  const duration = item.endedAt != null ? item.endedAt - item.startedAt : null;

  // A `prose` subject IS the subtitle (a Bash command with no description: the line says "Ran
  // a command", the subtitle says which), and `ToolHeader` puts it there itself. A FILE row
  // instead says how much it read. A line count is only meaningful when the subject is a
  // file: `Skill · 1 lines` (owner report 08-01) measured the length of a skill invocation's
  // ack and called it information.
  const subtitle = subject?.kind === 'path' && lineCount != null && !diff ? `· ${lineCount} lines` : undefined;

  // No "running" word: the line's tense and its trailing "…" already say it.
  const meta = diff
    ? <DiffStat added={diff.addedN} removed={diff.removedN} />
    : (duration != null ? <Duration ms={duration} /> : null);

  const open = override ?? !!diff;

  if (dreamActions.length) {
    return (
      <DreamActionCard
        item={item}
        actions={dreamActions}
        open={open}
        onToggle={() => setOverride(!open)}
        onOpenFile={onOpenFile}
        actor={actor}
        stretch={stretch}
        stretchRunning={stretchRunning}
        replyGroup={replyGroup}
      />
    );
  }

  return (
    <div
      className="chat-toolcard chat-step"
      data-step-id={item.id}
      data-actor={actor}
      data-tool={item.name}
      data-status={item.status}
      data-quiet={action.quiet || undefined}
      data-stretch={stretch}
      data-open={open || undefined}
      data-reply-grp={replyGroup}
    >
      <ToolHeader
        status={item.status}
        name={item.name}
        subject={subject}
        brand={brand}
        badge={brand ? 'dreamcontext skill' : undefined}
        subtitle={subtitle}
        subtitleTitle={isBash ? inputString(item.input, 'command') : undefined}
        meta={meta}
        open={open}
        onToggle={() => setOverride(!open)}
        onOpenPath={onOpenFile}
        action={action}
        actor={actor}
        toolName={item.name}
        stretchRunning={stretchRunning}
      />
      {open && (
        <div className="chat-toolcard-body">
          {/* The name the line no longer leads with, for anyone who needs to know which tool
              ran. The command and output below are the rest of the raw record. */}
          <div className="chat-toolcard-raw">{item.name}</div>
          {isBash ? (
            <TerminalBlock
              command={inputString(item.input, 'command')}
              output={item.result !== undefined ? toolResultText(item.result) : undefined}
            />
          ) : plan ? (
            <PlanBody plan={plan} result={item.result} />
          ) : diff ? (
            <DiffView diff={diff} startLine={deriveDiffStartLine(item.result, diff.added[0])} />
          ) : (
            <GenericBody item={item} />
          )}
        </div>
      )}
      <BrowserSlot ids={[item.id]} />
    </div>
  );
}

/** MEMOIZED for the same reason `ItemView` is — a finished tool card is the single most
 *  expensive thing in the transcript (a diff, a terminal block, a JSON dump) and it never
 *  changes again once its result lands. See `ItemView`'s note on callback stability. */
export const ToolCard = memo(ToolCardInner);
