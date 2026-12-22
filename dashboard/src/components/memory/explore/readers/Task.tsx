/** A task that reached this chat (tasks are not browsed, D3): a short reader and Open task. */
import { useTask } from '../../../../hooks/useTasks';
import { shortDate } from '../../shared';

export function TaskReader({ slug, onOpenTask }: { slug: string; onOpenTask?: (slug: string) => void }) {
  const q = useTask(slug);
  const t = q.data;
  if (q.isLoading) return <p className="cx-note">Loading…</p>;
  if (q.isError || !t) return <p className="cx-note">This task is not here any more.</p>;
  return (
    <>
      {t.description && t.description !== t.name && <p className="cx-source">{t.description}</p>}
      <small>{['Task', t.status.replace(/_/g, ' '), t.updated_at ? `updated ${shortDate(t.updated_at)}` : ''].filter(Boolean).join(' · ')}</small>
      {onOpenTask && <div className="cx-acts"><button type="button" className="mv-btn" onClick={() => onOpenTask(slug)}>Open task</button></div>}
    </>
  );
}
