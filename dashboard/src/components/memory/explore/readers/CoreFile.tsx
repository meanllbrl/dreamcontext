/**
 * A core file or a person in the reader: the preview today's Core showed, and Edit through the
 * same doors (`PUT /api/core/:filename`, `PUT /api/core/people/:slug`).
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../../../context/VaultContext';
import { JsonPreview } from '../../../core/JsonPreview';
import { MarkdownPreview } from '../../../core/MarkdownPreview';
import { MEMORY_VIEW_KEY } from '../../../../hooks/useMemoryView';

interface CoreFileDetail { filename: string; type: string; frontmatter?: Record<string, unknown>; content?: string; data?: unknown }

function stripFrontmatter(raw: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(raw);
  return m ? raw.slice(m[0].length) : raw;
}

export function CoreFileReader({ target }: { target: { kind: 'file'; filename: string } | { kind: 'person'; slug: string } }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const person = target.kind === 'person';
  const id = person ? target.slug : target.filename;
  const q = useQuery({
    queryKey: ['core', 'explore', target.kind, id],
    queryFn: () => (person
      ? api.get<{ slug: string; name: string; content: string }>(`/core/people/${encodeURIComponent(id)}`).then((d) => ({ filename: `${id}.md`, type: 'markdown', content: d.content }) as CoreFileDetail)
      : api.get<CoreFileDetail>(`/core/${encodeURIComponent(id)}`)),
  });
  const save = useMutation({
    mutationFn: (content: string) => api.put(person ? `/core/people/${encodeURIComponent(id)}` : `/core/${encodeURIComponent(id)}`, { content }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['core'] });
      void queryClient.invalidateQueries({ queryKey: MEMORY_VIEW_KEY });
      setDraft(null);
    },
  });
  const d = q.data;
  if (q.isLoading) return <p className="cx-note">Loading…</p>;
  if (q.isError || !d) return <p className="cx-note">{q.error ? (q.error as Error).message : 'Not here any more.'}</p>;
  const editable = person || d.type === 'markdown';

  if (draft !== null) {
    return (
      <div className="cx-editor">
        <textarea aria-label="Content" value={draft} onChange={(e) => setDraft(e.target.value)} />
        {save.isError && <div className="mv-err" role="alert">{(save.error as Error).message}</div>}
        <div className="cx-acts" style={{ margin: 0 }}>
          <button type="button" className="mv-btn mv-btn--pri" disabled={save.isPending} onClick={() => save.mutate(draft)}>{save.isPending ? 'Saving…' : 'Save'}</button>
          <button type="button" className="mv-btn" onClick={() => setDraft(null)}>Cancel</button>
        </div>
      </div>
    );
  }
  return (
    <>
      <small>Source · {person ? `people/${id}.md` : `core/${id}`}</small>
      {editable && d.content !== undefined && (
        <div className="cx-acts"><button type="button" className="mv-btn" onClick={() => setDraft(d.content ?? '')}>Edit</button></div>
      )}
      <div className="cx-doc" style={{ marginTop: 20 }}>
        {id.endsWith('.json') && d.data !== undefined
          ? <JsonPreview data={d.data} filename={id} />
          : d.content !== undefined
            ? <MarkdownPreview content={person ? stripFrontmatter(d.content) : d.content} />
            : <pre className="core-viewer-content">{JSON.stringify(d.data, null, 2)}</pre>}
      </div>
    </>
  );
}
