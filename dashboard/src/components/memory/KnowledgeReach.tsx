/**
 * A knowledge file's reach line (plan hafiza-v2-arayuz C5): when this file reaches the agent, as a
 * "read this file" line. Change rewrites the file's `paths:` frontmatter through `tagRecord`; the
 * answer carries the page's new entry, which the caller adopts like any other save.
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useApi } from '../../context/VaultContext';
import { useMemoryPaths } from '../../hooks/useMemoryView';
import type { KnowledgeEntry } from '../../hooks/useKnowledge';
import { IconBolt, IconPencil, PathPicker } from './shared';
import './memory.css';

export function KnowledgeReach({ slug, paths, onSaved }: { slug: string; paths: string[]; onSaved: (entry: KnowledgeEntry) => void }) {
  const api = useApi();
  const tree = useMemoryPaths().data;
  const [editing, setEditing] = useState<string[] | null>(null);
  const save = useMutation({
    mutationFn: (next: string[]) => api.post<{ ok: true; line: string; entry: KnowledgeEntry }>('/memory/files/tags', { rel: `knowledge/${slug}.md`, paths: next }),
    onSuccess: (res) => { onSaved(res.entry); setEditing(null); },
  });

  if (editing) {
    return (
      <div className="mv-kreach" data-testid="knowledge-reach">
        <IconBolt />
        <strong>Reaches the agent when it</strong>
        <PathPicker value={editing} onChange={setEditing} tree={tree} />
        <span className="mv-sp" />
        {save.isError && <span className="mv-err">{(save.error as Error).message}</span>}
        <button type="button" className="mv-btn mv-btn--sm" onClick={() => { setEditing(null); save.reset(); }}>Cancel</button>
        <button type="button" className="mv-btn mv-btn--sm mv-btn--pri" disabled={save.isPending} onClick={() => save.mutate(editing)}>{save.isPending ? 'Saving…' : 'Save'}</button>
      </div>
    );
  }
  return (
    <div className="mv-kreach" data-testid="knowledge-reach">
      <IconBolt />
      {paths.length > 0 ? (
        <>
          <span className="mv-kreach-lead"><strong>Reaches the agent</strong> when it</span>
          {paths.map((p) => {
            const [root, leaf] = p.split('/');
            return <span key={p} className="mv-chip mv-chip--acc mv-chip--path" title={(root && leaf && tree?.[root]?.[leaf]) || undefined}>{p}</span>;
          })}
          <span className="mv-kreach-tail">· as a "read this file" line, never the whole file</span>
        </>
      ) : (
        <span><strong>Reaches the agent</strong> only when a search finds it. Pick a moment to send it a "read this file" line.</span>
      )}
      <span className="mv-sp" />
      <button type="button" className="mv-btn mv-btn--ghost mv-btn--sm" onClick={() => setEditing(paths)}><IconPencil />Change</button>
    </div>
  );
}
