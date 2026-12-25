/**
 * The Super Agent's tool steps as one quiet line (owner 2026-11-06, draft A):
 *  - a dreamcontext call no longer breaks the run and one step already folds, in the Super view
 *    and (owner 2026-11-28) in the plain Chat, whose landed chip names what the turn changed;
 *  - a member's answer to Super (`super team done`) still keeps its own place;
 *  - a failed step (tool error or the CLI's `✗`) is counted on the chip and folds like any other,
 *    never a standalone red row (owner 2026-11-14);
 *  - the chip's duration reads in seconds, then minutes, from the dashboard's i18n.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { liveLabel, nowStep, stepChanges, stepFailed, stepsDuration, turnClock } from '../../dashboard/src/components/sleepy/super/superSteps.js';
import { answerStandsInForRun, segmentToolRuns } from '../../dashboard/src/components/sleepy/chat/chatEntities.js';

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');
const bash = (id: string, command: string, status: 'running' | 'done' | 'error' = 'done', result?: string) =>
  ({ kind: 'tool' as const, id, toolUseId: id, name: 'Bash', input: { command }, status, startedAt: 0, result });

describe('the quiet steps line', () => {
  it('folds a single step into a line', () => {
    const one = [bash('a', 'dreamcontext tasks list')];
    expect(segmentToolRuns(one, () => true, 1)).toEqual([{ kind: 'run', items: one }]);
  });

  // Owner 2026-11-28 ("bu olabilir"): the plain Chat folds its steps into the same line.
  it('wires one rule into ChatPane for every view: dreamcontext calls group, team done stays out', () => {
    const pane = src('dashboard/src/components/sleepy/ChatPane.tsx');
    expect(pane).toContain('return teamDoneText(bashCommand(item) ?? undefined) === null;');
    expect(pane).not.toContain('if (superView) return teamDoneText(');
    expect(pane).not.toContain('isDreamcontextCommand(');
    expect(pane).toContain('const minToolRun = 1;');
    expect(pane).toContain('minRun: minToolRun,');
    expect(pane).not.toMatch(/minRun: MIN_TOOL_RUN|\? 1 : MIN_TOOL_RUN/);
    // One component for both views: the old run card is gone, and only the Super hides a landed line.
    expect(pane.match(/<SuperStepsLine/g)).toHaveLength(1);
    expect(pane).not.toContain('ToolRunCard');
    expect(pane).toContain('if (!superView) break;');
    // A `dreamcontext present` row stays its own row in the plain Chat.
    expect(pane).toContain('if (!superView && presentRowOf(item)) return false;');
  });

  // What never folds, in any view: a sub-agent's card, a teammate's party card, a drawn board, the
  // bypass guard notice. Questions, permissions, plans and dream-view cards are not tool rows at all.
  it('keeps every card that is not a plain step out of the line', () => {
    const pane = src('dashboard/src/components/sleepy/ChatPane.tsx');
    const rule = pane.slice(pane.indexOf('const isPlainToolCard = '), pane.indexOf('const minToolRun = 1;'));
    expect(rule).toContain('if (suppressedToolUseIds.has(item.toolUseId)) return false;');
    expect(rule).toContain('if (headlessToolUseIds.has(item.toolUseId) || partyByAnchor.has(item.id)) return false;');
    expect(rule).toContain("if (path && classifyReference(path).kind === 'board' && item.status !== 'running') return false;");
    expect(rule).toContain('if (command && isGuardedCommand(command)) return false;');
    expect(rule).toContain("if (item.kind !== 'tool') return false;");
  });

  it('folds written thinking into the plain Chat line without letting it make a line alone', () => {
    const think = { kind: 'thinking' as const, id: 't', text: 'Checking the copy', done: true };
    const items = [bash('a', 'ls'), think, bash('b', 'pwd')];
    const groupable = (it: { kind: string }) => it.kind === 'tool' || it.kind === 'thinking';
    const weightless = (it: { kind: string }) => it.kind === 'thinking';
    expect(segmentToolRuns(items, groupable, 1, () => false, weightless)).toEqual([{ kind: 'run', items }]);
    // Thinking alone stays a single (ThinkingBlock), never a "0 steps" line.
    expect(segmentToolRuns([think], groupable, 1, () => false, weightless)).toEqual([{ kind: 'single', item: think }]);
    const pane = src('dashboard/src/components/sleepy/ChatPane.tsx');
    // One segmentation for every slice (history, live, recap), so a reload folds like live.
    expect(pane.match(/segmentToolRuns\(/g)).toHaveLength(1);
    expect(pane).toContain('segmentToolRuns(piece, isPlainToolCard, minToolRun, rendersNothing, weighsNothing)');
    expect(pane).toContain('const historySegments = segmentSteps(foldSuper(historySlice));');
    expect(pane.match(/segmentSteps\(/g)!.length).toBeGreaterThanOrEqual(4);
    expect(pane).toContain("if (item.kind === 'thinking') return !superView && !!item.text;");
    expect(pane).toContain("const weighsNothing = (item: ChatItem): boolean => item.kind === 'thinking' || isQuestOnlyItem(item);");
    const line = src('dashboard/src/components/sleepy/super/SuperStepsLine.tsx');
    expect(line).toContain("item.kind === 'thinking'");
    expect(line).toContain('<ThinkingBlock');
  });

  it('names what a landed stretch changed in the brain, by kind, never what it read', () => {
    const steps = [
      bash('a', 'dreamcontext memory recall "checkout copy"', 'done', '2 hits'),
      bash('b', 'dreamcontext tasks create "Checkout copy pass" --priority high', 'done', '✓ Task created: checkout-copy-pass.md'),
      bash('c', 'dreamcontext tasks status checkout-copy-pass in_review', 'done', '✓ Status: in_review'),
      bash('d', 'dreamcontext tasks log checkout-copy-pass "one"', 'done', '✓ Logged'),
      bash('e', 'dreamcontext tasks log checkout-copy-pass "two"', 'done', '✓ Logged'),
      bash('f', 'dreamcontext tasks list', 'done', 'Tasks: 3'),
      bash('g', 'dreamcontext bookmark add "Fixed"', 'done', '✓ Bookmarked'),
      bash('h', 'dreamcontext tasks delete nope', 'done', '✗ Task not found: nope'),
      bash('i', 'dreamcontext knowledge create x', 'running'),
      bash('j', 'git diff --stat', 'done', '2 files changed'),
    ];
    expect(stepChanges(steps)).toEqual(['Task created', 'Task status → in_review', '2× Task logged', 'Bookmark added']);
    expect(stepChanges([bash('a', 'dreamcontext tasks status x')])).toEqual([]);
    const line = src('dashboard/src/components/sleepy/super/SuperStepsLine.tsx');
    expect(line).toContain('const changes = live ? [] : stepChanges(tools);');
    expect(line).toContain('className="super-steps-changes"');
    const css = src('dashboard/src/components/sleepy/super/SuperSurface.css');
    expect(css).toMatch(/\.super-steps-changes \{[^}]*text-overflow: ellipsis/);
    expect(css).toMatch(/\.super-steps-failed \{ flex: none;/);
  });

  it('puts a landed run away behind the answer that follows it, and only that answer', () => {
    const pane = src('dashboard/src/components/sleepy/ChatPane.tsx');
    // Landed only: never the accruing tail, never a run with a step still running.
    expect(pane).toMatch(/seg\.kind !== 'run' \|\| accruing\(i\) \|\| seg\.items\.some\(\(it\) => it\.kind === 'tool' && it\.status === 'running'\)\) return;/);
    // The next VISIBLE thing must be the answer text; otherwise the chip stays.
    expect(pane).toContain("if (!next || next.kind !== 'single' || next.item.kind !== 'text' || !answerStandsInForRun(next.item) || doneRepeats.has(next.item.id)) return;");
    // An open answer stands in before its first character (its row is drawn already), so the
    // line and the row swap in one commit; a finished one needs something to show.
    expect(answerStandsInForRun({ text: '', done: false })).toBe(true);
    expect(answerStandsInForRun({ text: ' \n', done: false })).toBe(true);
    expect(answerStandsInForRun({ text: 'Done.', done: true })).toBe(true);
    expect(answerStandsInForRun({ text: 'Done.' })).toBe(true);
    expect(answerStandsInForRun({ text: ' \n', done: true })).toBe(false);
    expect(answerStandsInForRun({ text: '', done: true })).toBe(false);
    expect(answerStandsInForRun({ text: '' })).toBe(false);
    // The run holding the live browser is never put away.
    expect(pane).toContain('if (browserHostToolId && seg.items.some((it) => it.id === browserHostToolId)) return;');
    expect(pane).toContain('hidden={hostedRuns.has(runKeyOf(seg.items))}');
    // No way back to a put-away run: the hover "steps" link is gone (owner 2026-11-08).
    expect(pane).not.toContain('stepsKey');
    expect(pane).not.toContain('openSteps');
    // A one-piece answer group (the lone answer) draws no reply line.
    expect(src('dashboard/src/components/sleepy/replyLines.ts')).toContain('if (run && run.n > 1) out.push(');
    const row = src('dashboard/src/components/sleepy/chat/TranscriptItem.tsx');
    expect(row).not.toContain('super-steps-link');
    expect(row).not.toContain('onToggleSteps');
    expect(src('dashboard/src/components/sleepy/super/SuperSurface.css')).not.toContain('.super-steps-link');
    expect(src('dashboard/src/context/I18nContext.tsx')).not.toMatch(/'super\.steps\.(show|hide)'/);
  });

  it('counts a failed step: the tool error, or a dreamcontext call that printed ✗', () => {
    expect(stepFailed(bash('a', 'ls', 'error'))).toBe(true);
    expect(stepFailed(bash('b', 'dreamcontext tasks status nope done', 'done', '✗ Task not found: nope'))).toBe(true);
    expect(stepFailed(bash('c', 'dreamcontext tasks list', 'done', 'Tasks: 3'))).toBe(false);
    expect(stepFailed(bash('d', 'dreamcontext tasks list', 'running'))).toBe(false);
  });

  // Owner 2026-11-14: "bu kırmızı hata çubukları neden Super thinking yazan loading kısmında
  // saklanmıyor". The line used to draw every failed step as its own red ToolCard under it (live
  // or landed) and, once put away behind the answer, drew ONLY those. Every failure kind goes
  // through `stepFailed`, so none may be drawn outside the fold.
  it('folds a failed step into the line: no standalone red row, live, landed or put away', () => {
    const line = src('dashboard/src/components/sleepy/super/SuperStepsLine.tsx');
    expect(line).not.toContain('super-steps-errors');
    expect(line).not.toMatch(/failed\.map\(/);
    expect(line).toContain('if (hidden) return null;');
    // The only ToolCard left is inside the opened fold, and the chip still counts the failure.
    expect(line.match(/<ToolCard/g)).toHaveLength(1);
    expect(line).toContain('super.steps.failedOne');
    expect(src('dashboard/src/components/sleepy/super/SuperSurface.css')).not.toContain('.super-steps-errors');
  });

  // Owner 2026-11-26 ("Approve: bring the orb"): the live line and the line before any step
  // breathe with the orb; waiting on the owner keeps the still warning ring.
  it('breathes with the orb while live, and keeps the still warning ring while it waits on the owner', () => {
    const line = src('dashboard/src/components/sleepy/super/SuperStepsLine.tsx');
    expect(line.match(/<Orb/g)).toHaveLength(2);
    expect(line).toContain('{waiting ? <span className="super-steps-ring" aria-hidden /> : <Orb');
    const css = src('dashboard/src/components/sleepy/super/SuperSurface.css');
    const ring = /\.super-steps-ring \{([^}]*)\}/.exec(css)![1];
    expect(ring).not.toContain('animation');
    expect(ring).toContain('var(--color-warning)');
  });

  it('names the step in hand in plain words, never the raw command', () => {
    const now = nowStep([bash('a', 'dreamcontext tasks list'), bash('b', 'dreamcontext tasks create "Fix it"', 'running')]);
    expect(now.endsWith('…')).toBe(true);
    expect(now).not.toContain('dreamcontext');
  });

  it('reads the duration in seconds up to 99, then minutes', () => {
    const tr: Record<string, string> = { 'super.steps.seconds': '{n} sn', 'super.steps.minutes': '{n} dk' };
    const t = (k: string) => tr[k] ?? k;
    expect(stepsDuration(61_000, t)).toBe('61 sn');
    expect(stepsDuration(125_000, t)).toBe('2 dk 5 sn');
    expect(stepsDuration(42_400, t)).toBe('42 sn');
    expect(stepsDuration(120_000, t)).toBe('2 dk');
    expect(stepsDuration(10, t)).toBe('1 sn');
  });

  it('has every visible string in EN and TR, without an em dash', () => {
    const i18n = src('dashboard/src/context/I18nContext.tsx');
    for (const key of ['one', 'many', 'seconds', 'minutes', 'failedOne', 'failedMany', 'working', 'waiting', 'thinking', 'starting']) {
      const lines = i18n.split('\n').filter((l) => l.includes(`'super.steps.${key}':`));
      expect(lines, key).toHaveLength(2);
      for (const l of lines) expect(l).not.toContain('—');
    }
  });

  // Owner 2026-11-07: the separate "Working… 28s" pill made the chat jump a row in every thinking
  // gap. In the Super view the live line carries the turn's clock and says "Thinking" instead.
  it('says "Thinking" between steps, the step in hand during one, and waiting on the owner', () => {
    const en: Record<string, string> = { 'super.steps.thinking': 'Thinking', 'super.steps.waiting': 'Waiting for you', 'super.steps.working': 'Working' };
    const t = (k: string) => en[k] ?? k;
    const landed = [bash('a', 'dreamcontext tasks list'), bash('b', 'dreamcontext tasks log x "y"')];
    expect(liveLabel(landed, false, t)).toBe('Thinking');
    const running = [...landed, bash('c', 'dreamcontext tasks create "Fix it"', 'running')];
    expect(liveLabel(running, false, t)).toBe(nowStep(running));
    expect(liveLabel(running, false, t).endsWith('…')).toBe(true);
    expect(liveLabel(running, true, t)).toBe('Waiting for you');
  });

  it('reads the turn clock from 0 s, then as the chip does', () => {
    const tr: Record<string, string> = { 'super.steps.seconds': '{n} sn', 'super.steps.minutes': '{n} dk' };
    const t = (k: string) => tr[k] ?? k;
    expect(turnClock(0, t)).toBe('0 sn');
    expect(turnClock(400, t)).toBe('0 sn');
    expect(turnClock(28_300, t)).toBe('28 sn');
    expect(turnClock(125_000, t)).toBe('2 dk 5 sn');
  });

  it('draws no Working pill in any view: the live line carries the clock instead', () => {
    const pane = src('dashboard/src/components/sleepy/ChatPane.tsx');
    // The plain Chat holds the line's slot for the whole turn (workingPillShown); the Super only fills gaps.
    expect(pane).toMatch(/const liveLineShown = compacting \|\| \(!stepsLineLive\s*&& \(superView \? working : workingPillShown\(!ended && session\.busy, conv\.pending\.length, askRouting != null\)\)\);/);
    expect(pane).toMatch(/\{liveLineShown && \(\s*<SuperLiveLine/);
    expect(pane).not.toMatch(/workingPillShown\([^)]*\) && \(\s*<WorkingIndicator/);
    expect(pane).not.toMatch(/\{working && \(\s*<WorkingIndicator/);
    // With a live steps line as the tail, nothing extra; without one, the same quiet line stands in.
    expect(pane).toContain("const stepsLineLive = liveTail >= 0 && liveSegments[liveTail].kind === 'run' && accruingAt(liveTail);");
    expect(pane).toContain('startedAt={conv.turnStartedAt}');
    const line = src('dashboard/src/components/sleepy/super/SuperStepsLine.tsx');
    expect(line).toContain('const label = live ? liveLabel(tools, waiting, t) : parts.join');
    expect(line.match(/className="super-steps-time"/g)).toHaveLength(2);
    // The clock ticks only on the turn's own tail, and the start label is translated.
    expect(line).toContain('useTurnClock(startedAt, stillAccruing && !hidden)');
    expect(pane).toContain("t('super.steps.starting').replace('{tool}'");
    expect(pane).not.toMatch(/<SuperLiveLine[^>]*'Starting /);
    const css = src('dashboard/src/components/sleepy/super/SuperSurface.css');
    expect(css).toContain('.super-steps-time {');
  });
});
