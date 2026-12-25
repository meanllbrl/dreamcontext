/**
 * dreamcontext's own phone widgets (widget-ekleme-2 C5, D2, D7): the rows and the number of the
 * Agenda's "Waiting on you" and "Now", read from the same digest the phone's Agenda button reads
 * (`superDigestFor`). Pure.
 *
 * MIRRORED from dashboard/src/components/sleepy/super/phoneDigest.ts `digestToNotepadInput` +
 * superHandover.ts `superNotepad` / `agendaWaitingCount` / `superUnanswered` (needsOwner,
 * queueHead, isQuestionOpen, the pad's day rules): change both or neither. Pinned by
 * tests/unit/apps-widget-dc.test.ts, which feeds the same digests to both and requires equal rows
 * and counts.
 */
import type { SuperDigest } from './phone-mirror.js';
import { owedVisible } from './owed.js';
import { shownQuestion } from './question-text.js';
import type { WidgetDoc, WidgetSize } from '../apps/widget/doc.js';
import { cutWidgetDoc } from '../apps/widget/doc.js';

/** One agenda row as a widget draws it: the agenda's own `text` and `line` (the question words). */
export interface AgendaWidgetRow { key: string; text: string; line: string }

export interface AgendaWidgetRows {
  /** What the Agenda button counts, in its order: the unanswered lines first, then Waiting on you (Later left out). */
  waiting: AgendaWidgetRow[];
  waitingCount: number;
  /** The Super's own Now lines. */
  now: AgendaWidgetRow[];
}

type Waiting = SuperDigest['waiting'][number];

/** superHandover.ts `plainJobName`. */
function plainJobName(name: string): string {
  return name.replace(/\s+·\s+(basic|plan|develop)\b[^·]*$/i, '').trim() || name;
}

/** superHandover.ts `needsOwner` on a digest row (a digest row carries no card, delivery or toSuper). */
function needsOwner(q: Waiting): boolean {
  if (q.state === 'done') return false;
  if (q.kind === 'nudge') return false;
  return q.kind === 'permission' || q.kind === 'owner' || q.kind === 'member' || q.kind === 'routine'
    || q.own === true || q.state === 'escalated' || (q.kind === 'question' && q.direct === true && !q.team);
}

/** superHandover.ts `isPermission` via `ownerWaitOf` (phoneDigest maps `wait` to refusal|stalled). */
function isPermission(q: Waiting): boolean {
  const ownerLike = q.kind === 'owner' || (q.kind === 'member' && q.of === 'owner');
  const refusal = ownerLike && q.wait === 'refusal';
  return q.kind === 'permission' || (q.kind === 'member' && q.of === 'permission') || refusal;
}

/** The Agenda's rows from the digest the phone's Agenda button reads (C5). */
export function agendaRowsFromDigest(d: SuperDigest, superTitle: string, now: number = Date.now()): AgendaWidgetRows {
  const later = new Set((d.later ?? []).map((e) => e.key));
  const queue = d.waiting;
  // queueHead: a permission (oldest) first, else the oldest of what waits now.
  const live = queue.filter((q) => needsOwner(q) && !later.has(`q:${q.id}`));
  const byAge = (a: Waiting, b: Waiting) => a.createdAt - b.createdAt;
  const head = live.filter(isPermission).sort(byAge)[0] ?? [...live].sort(byAge)[0] ?? null;
  const owner = queue.filter(needsOwner).sort((a, b) => (a.id === head?.id ? -1 : b.id === head?.id ? 1 : a.createdAt - b.createdAt));
  const nameOf = (sid: string) => plainJobName(d.names[sid] ?? sid.slice(0, 8));
  const title = (w: Waiting) => (typeof w.title === 'string' ? w.title.trim() : '');
  const waiting: Array<AgendaWidgetRow & { later: boolean }> = [];
  for (const q of owner) {
    const key = `q:${q.id}`;
    const isLater = later.has(key);
    if (q.kind === 'routine') {
      const slug = q.routine ?? '';
      waiting.push({ key, text: title(q) || slug, line: q.text ?? '', later: isLater });
      continue;
    }
    if (q.kind === 'member') {
      waiting.push({ key, text: title(q) || (q.member ?? ''), line: q.of === 'permission' ? '' : shownQuestion(q.text), later: false });
      continue;
    }
    const own = q.kind === 'ask' || q.kind === 'approval' || q.own === true;
    waiting.push({ key, text: own ? superTitle : nameOf(q.sessionId), line: q.kind === 'permission' ? '' : shownQuestion(q.text), later: isLater });
  }
  // isQuestionOpen: the questions held behind an open one are listed ("queued").
  const open = queue.some((q) => (q.kind === 'question' || q.kind === 'ask') && q.state === 'escalated' && !later.has(`q:${q.id}`));
  if (open) {
    for (const q of queue.filter((x) => x.kind === 'question' && x.state === 'pending' && !x.team && !x.direct).sort(byAge)) {
      waiting.push({ key: `q:${q.id}`, text: nameOf(q.sessionId), line: '', later: later.has(`q:${q.id}`) });
    }
  }
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const dayStart = day.getTime();
  const nowRows: AgendaWidgetRow[] = [];
  for (const p of d.pad ?? []) {
    if (p.section === 'done') continue;
    if (p.section === 'waiting') {
      // padUnconfirmed: the Super's Waiting line from an earlier day waits on nobody.
      if (p.author !== 'owner' && p.at < dayStart) continue;
      waiting.push({ key: `n:${p.id}`, text: p.text, line: '', later: later.has(`n:${p.id}`) });
    } else if (p.section === 'now') {
      nowRows.push({ key: `n:${p.id}`, text: p.text, line: '' });
    }
  }
  // One row per job (its last step stands for its result); a step a job is on now, or one that rests
  // since an earlier day with no place said, waits on nobody, unless its result was never told.
  const shown = (d.owed ?? []).filter((o) => owedVisible(o, now));
  const steps = new Set(shown.filter((o) => o.kind === 'step' && o.child).map((o) => o.child!));
  const untold = new Set(shown.filter((o) => o.kind === 'result' && o.child).map((o) => o.child!));
  const unanswered: AgendaWidgetRow[] = shown
    .filter((o) => (o.kind === 'result' ? !(o.child && steps.has(o.child))
      : o.kind !== 'step' || (!!o.child && untold.has(o.child)) || !(o.runs || (o.where === 'unknown' && o.at < dayStart))))
    .sort((a, b) => a.seq - b.seq)
    .map((o) => ({ key: `o:${o.id}`, text: o.gist, line: '' }));
  const counted = [...unanswered, ...waiting.filter((r) => !r.later).map(({ later: _l, ...r }) => r)];
  return { waiting: counted, waitingCount: counted.length, now: nowRows };
}

/** One row as a widget prints it: the question's words when the row is the Super's own, else "name: words". */
export function agendaRowLabel(r: AgendaWidgetRow, superTitle: string): string {
  const line = r.line.replace(/\s+/g, ' ').trim();
  if (!line) return r.text;
  return r.text === superTitle ? line : `${r.text}: ${line}`;
}

/** Rows a dc widget shows per size (D2): Waiting small 1, medium 3, large 6; Now small 1, medium 4. */
export const DC_ROWS: Readonly<Record<'waiting' | 'now', Readonly<Record<WidgetSize, number>>>> = {
  waiting: { small: 1, medium: 3, large: 6 },
  now: { small: 1, medium: 4, large: 4 },
};

/** The doc the Home Screen copy draws (C5 `dcWidgetDoc`), through the same cut as an App's. */
export function dcWidgetDoc(id: 'waiting' | 'now', labels: readonly string[], count: number, words: { title: string; unit: string; empty: string }): WidgetDoc {
  const rows = labels.slice(0, 6).map((label) => ({ label, value: '' }));
  const raw: Record<string, unknown> = {
    v: 1,
    title: words.title,
    big: { value: String(count), label: words.unit, tone: id === 'waiting' && count > 0 ? 'accent2' : undefined },
    ...(rows.length ? { rows } : { status: { text: words.empty, tone: 'muted' } }),
  };
  const cut = cutWidgetDoc(raw);
  return cut.ok ? cut.doc : { v: 1, title: words.title, big: { value: String(count), label: words.unit } };
}
