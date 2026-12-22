/**
 * A knowledge page, pattern or feature in the reader: the whole document rendered, when it reaches
 * the agent (Change rewrites its `paths:` through tagRecord, `KnowledgeReach`), Open in Knowledge.
 */
import { useQueryClient } from '@tanstack/react-query';
import { MarkdownPreview } from '../../../core/MarkdownPreview';
import { useKnowledge } from '../../../../hooks/useKnowledge';
import { MEMORY_VIEW_KEY, type ExploreItem } from '../../../../hooks/useMemoryView';
import { KnowledgeReach } from '../../KnowledgeReach';

export function DocumentReader({ slug, item, onWikilink, onOpenKnowledge }: {
  slug: string;
  item?: ExploreItem;
  onWikilink: (target: string) => void;
  onOpenKnowledge?: (slug: string) => void;
}) {
  const q = useKnowledge(slug);
  const queryClient = useQueryClient();
  const entry = q.data;
  if (q.isLoading) return <p className="cx-note">Loading…</p>;
  if (q.isError || !entry) return <p className="cx-note">{q.error ? (q.error as Error).message : 'This page is not here any more.'}</p>;
  const body = entry.body ?? entry.content ?? '';
  return (
    <>
      {entry.description && <p className="cx-source">{entry.description}</p>}
      <small>{[item?.sub, `Source · knowledge/${slug}.md`].filter(Boolean).join(' · ')}</small>
      <div className="cx-acts">
        {onOpenKnowledge && <button type="button" className="mv-btn" onClick={() => onOpenKnowledge(slug)}>Open in Knowledge</button>}
      </div>
      <div style={{ marginTop: 16 }}>
        <KnowledgeReach slug={slug} paths={entry.paths ?? item?.paths ?? []} onSaved={() => {
          void queryClient.invalidateQueries({ queryKey: ['knowledge', slug] });
          void queryClient.invalidateQueries({ queryKey: MEMORY_VIEW_KEY });
        }} />
      </div>
      <div className="cx-doc" style={{ marginTop: 20 }}>
        <MarkdownPreview content={body} onWikilink={onWikilink} />
      </div>
    </>
  );
}
