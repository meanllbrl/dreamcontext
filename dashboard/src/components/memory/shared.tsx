/**
 * Small shared pieces of the memory views: the words for a kind, a reach and a time, the path
 * select and picker, the icons. One place, so the table, the drawer and the phone cards agree.
 */
import type { ReactNode } from 'react';
import type { PathTree, RecordKind, RecordRow } from '../../hooks/useMemoryView';
import { waitsForYou } from './memoryModel';

export const KIND_LABEL: Record<RecordKind, string> = {
  fact: 'Fact', decision: 'Decision', value: 'Value', check: 'Check', alert: 'Alert',
};

/** "today", "2 d", "1 w", "3 mo" from an ISO time; '' when it cannot be read. */
export function ago(iso: string | undefined, now: number = Date.now()): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const days = Math.floor((now - t) / 86_400_000);
  if (days < 1) return 'today';
  if (days < 7) return `${days} d`;
  if (days < 30) return `${Math.floor(days / 7)} w`;
  if (days < 365) return `${Math.floor(days / 30)} mo`;
  return `${Math.floor(days / 365)} y`;
}

/** "15 Dec" (and the year when it is not this one). */
export function shortDate(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) };
  return d.toLocaleDateString('en-GB', opts);
}

/** Who wrote it, in his words: a person's name, "Super Agent", "sleep", "an agent". */
export function writerLabel(by: string, name?: string): string {
  if (name) return name;
  if (by === 'sleep' || by.startsWith('sleep')) return 'sleep';
  if (/super/i.test(by)) return 'Super Agent';
  if (by.startsWith('person:')) return by.slice('person:'.length);
  if (by.startsWith('agent:')) return by.slice('agent:'.length) || 'an agent';
  return by || 'an agent';
}

/** The record's status chip text. */
export function statusLabel(r: Pick<RecordRow, 'status' | 'retired' | 'forYou'>): string {
  if (r.retired) return 'Retired';
  return r.status === 'current' ? 'Current' : r.status === 'replaced' ? 'Replaced' : r.status === 'waiting' ? (waitsForYou(r) ? 'Waiting for you' : 'Open') : 'Answered';
}

/** One sentence: when this record reaches an agent. */
export function reachSentence(r: Pick<RecordRow, 'reach' | 'paths' | 'inCore' | 'status'>, tree?: PathTree): string {
  if (r.status === 'replaced') return 'No longer: a newer record replaced it';
  if (r.reach === 'sleep') return 'Sleep checks it on its schedule';
  if (r.reach === 'core') return r.inCore ? 'Every session (it fits the core)' : 'Every session, when it fits the core';
  if (r.reach === 'path') {
    const hints = r.paths.map((p) => { const [root, leaf] = p.split('/'); return (root && leaf && tree?.[root]?.[leaf]) || p; });
    const s = hints.join('; ');
    return s[0]!.toUpperCase() + s.slice(1);
  }
  return 'When a message is about it';
}

/** The table's "Reaches the agent" cell. */
export function ReachChips({ r }: { r: Pick<RecordRow, 'reach' | 'paths' | 'scope' | 'status' | 'inCore'> }) {
  const chips: ReactNode[] = [];
  if (r.status === 'replaced') chips.push(<span key="x" className="mv-chip mv-chip--ghost">Not any more</span>);
  else if (r.reach === 'core') chips.push(<span key="c" className="mv-chip mv-chip--acc">Core</span>);
  else if (r.reach === 'sleep') chips.push(<span key="s" className="mv-chip">Sleep</span>);
  else if (r.reach === 'path') {
    chips.push(<span key="p" className="mv-chip mv-chip--path" title={r.paths.join(', ')}>{r.paths[0]}</span>);
    if (r.paths.length > 1) chips.push(<span key="n" className="mv-chip">+{r.paths.length - 1}</span>);
  } else chips.push(<span key="a" className="mv-chip mv-chip--ghost">When asked</span>);
  if (r.scope === 'me') chips.push(<span key="me" className="mv-chip mv-chip--ghost">Only you</span>);
  return <span className="mv-reach">{chips}</span>;
}

export function pathLeaves(tree: PathTree | undefined): { path: string; hint: string; root: string }[] {
  if (!tree) return [];
  const out: { path: string; hint: string; root: string }[] = [];
  for (const [root, leaves] of Object.entries(tree)) {
    for (const [leaf, hint] of Object.entries(leaves)) out.push({ path: `${root}/${leaf}`, hint, root });
  }
  return out;
}

/**
 * One reach as a native select: the fixed first options (`fixed`), then every event path grouped by
 * its root. A native select is the phone's own wheel and keyboard-reachable everywhere.
 */
export function ReachSelect({ id, value, onChange, tree, fixed }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  tree: PathTree | undefined;
  fixed: { value: string; label: string }[];
}) {
  const leaves = pathLeaves(tree);
  const roots = [...new Set(leaves.map((l) => l.root))];
  return (
    <select id={id} className="mv-in" value={value} onChange={(e) => onChange(e.target.value)}>
      {fixed.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
      {roots.map((root) => (
        <optgroup key={root} label={root[0]!.toUpperCase() + root.slice(1)}>
          {leaves.filter((l) => l.root === root).map((l) => (
            <option key={l.path} value={l.path}>{`${l.path}: ${l.hint}`}</option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/** Several paths (a knowledge file): chips with × and an "+ Add" select. */
export function PathPicker({ value, onChange, tree }: { value: string[]; onChange: (v: string[]) => void; tree: PathTree | undefined }) {
  const leaves = pathLeaves(tree).filter((l) => !value.includes(l.path));
  const roots = [...new Set(leaves.map((l) => l.root))];
  return (
    <span className="mv-paths" data-testid="memory-path-picker">
      {value.map((p) => (
        <span key={p} className="mv-chip mv-chip--acc mv-chip--path">
          {p}
          <button type="button" aria-label={`Remove ${p}`} onClick={() => onChange(value.filter((x) => x !== p))}>×</button>
        </span>
      ))}
      {leaves.length > 0 && (
        <select aria-label="Add a moment" value="" onChange={(e) => { if (e.target.value) onChange([...value, e.target.value]); }}>
          <option value="">+ Add a moment</option>
          {roots.map((root) => (
            <optgroup key={root} label={root}>
              {leaves.filter((l) => l.root === root).map((l) => <option key={l.path} value={l.path}>{`${l.path}: ${l.hint}`}</option>)}
            </optgroup>
          ))}
        </select>
      )}
    </span>
  );
}

const svg = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
export const IconPlus = () => svg(<path d="M12 5v14M5 12h14" />);
export const IconSearch = () => svg(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>);
export const IconChevron = () => svg(<path d="m9 6 6 6-6 6" />);
export const IconBack = () => svg(<path d="m15 6-6 6 6 6" />);
export const IconPencil = () => svg(<path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" />);
export const IconBolt = () => svg(<path d="M13 3 5 14h6l-1 7 8-11h-6l1-7z" />);
export const IconChat = () => svg(<path d="M4 5h16v11H9l-5 4V5z" />);
