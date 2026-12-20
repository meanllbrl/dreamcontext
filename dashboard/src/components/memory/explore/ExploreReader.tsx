/**
 * The reader (plan core-tek-ekran UX 3): kind · topic tag, title, the whole thing from its own
 * reader, what it did in this chat (only what is proven, D7) and Related memories (D8). Every
 * read goes through an existing GET that already gates; the key was found in the index or the
 * trace first, nothing builds a path from it.
 */
import { useMemo } from 'react';
import { useKnowledge, useKnowledgeBacklinks } from '../../../hooks/useKnowledge';
import { useRecord, type ChatTrace, type ExploreIndex } from '../../../hooks/useMemoryView';
import { Icon } from './icons';
import { cap, clock, indexByKey, levelLabel, linksOf, relatedOf, START_KEY, tokensLabel, VIA_LABEL, type ListRow } from './model';
import { CoreFileReader } from './readers/CoreFile';
import { DocumentReader } from './readers/Document';
import { RecordReader } from './readers/Record';
import { RuleReader } from './readers/Rule';
import { SessionStartReader } from './readers/SessionStart';
import { TaskReader } from './readers/Task';

function split(key: string): [string, string] {
  const i = key.indexOf(':');
  return i < 0 ? [key, ''] : [key.slice(0, i), key.slice(i + 1)];
}

/** What this item did in this chat: how it came, why, its level; the reply line only when cited. */
function InThisChat({ row }: { row: ListRow }) {
  const t = row.trace;
  if (!t) return null;
  const load = t.tokens > 0 ? `${tokensLabel(t.tokens)} tokens${t.times > 1 ? ` over ${t.times} deliveries` : ''}` : 'inside the session start';
  const line = [VIA_LABEL[t.via], levelLabel(t.level), load, clock(t.at)].filter(Boolean).join(' · ');
  if (t.level === 'cited' && t.quote) {
    return (
      <div className="cx-effect" data-testid="cx-cited">
        <b><Icon name="chat" />Cited in a reply{t.quoteAt ? ` · ${clock(t.quoteAt)}` : ''}</b>
        <p>{t.quote}</p>
        <small>{line}{t.why ? `. ${t.why}` : ''}</small>
        <small>Whether it changed the answer is not recorded.</small>
      </div>
    );
  }
  return (
    <>
      <h3>In this chat</h3>
      <small>{line}{t.partial ? ' · only part of it is in the chat record' : ''}</small>
      {t.why && <small>{t.why}</small>}
      <small>Whether it changed the answer is not recorded.</small>
    </>
  );
}

export function ExploreReader({ row, index, trace, canBack, onBack, onOpen, narrow, onOpenKnowledge, onOpenTask }: {
  row: ListRow;
  index: ExploreIndex | undefined;
  trace: ChatTrace | undefined;
  canBack: boolean;
  onBack: () => void;
  onOpen: (key: string) => void;
  narrow: boolean;
  onOpenKnowledge?: (slug: string) => void;
  onOpenTask?: (slug: string) => void;
}) {
  const [kind, id] = split(row.key);
  const item = row.item;
  // The reads Related needs; the readers make the same calls, so these come from the same cache.
  const rec = useRecord(kind === 'rec' ? id : null).data;
  const doc = useKnowledge(kind === 'doc' ? id : '').data;
  const backlinks = useKnowledgeBacklinks(kind === 'doc' ? id : null).data;
  const related = useMemo(() => relatedOf(item, row.key, index, trace, {
    ...(rec ? { replacedBy: rec.supersededBy, replaces: rec.history.filter((h) => h.id && !h.self && h.kind === 'record').map((h) => h.id!) } : {}),
    ...(doc ? { body: doc.body ?? doc.content ?? '' } : {}),
    ...(backlinks ? { backlinks } : {}),
  }), [item, row.key, index, trace, rec, doc, backlinks]);
  const byKey = useMemo(() => indexByKey(index), [index]);

  const openLink = (target: string) => {
    const [l] = linksOf(`[[${target}]]`);
    if (!l) return;
    if (byKey.has(`doc:${l}`)) { onOpen(`doc:${l}`); return; }
    const end = l.split('/').pop();
    for (const k of byKey.keys()) if (k.startsWith('doc:') && k.slice(4).split('/').pop() === end) { onOpen(k); return; }
  };

  let body;
  if (row.key === START_KEY) body = <SessionStartReader trace={trace} onRecord={(rid) => onOpen(`rec:${rid}`)} />;
  else if (kind === 'rec') body = <RecordReader id={id} item={item} onOpen={onOpen} />;
  else if (kind === 'rule') body = <RuleReader id={id} item={item} />;
  else if (kind === 'doc') body = <DocumentReader slug={id} item={item} onWikilink={openLink} onOpenKnowledge={onOpenKnowledge} />;
  else if (kind === 'core') body = <CoreFileReader target={{ kind: 'file', filename: id }} />;
  else if (kind === 'person') body = <CoreFileReader target={{ kind: 'person', slug: id }} />;
  else if (kind === 'task') body = <TaskReader slug={id} onOpenTask={onOpenTask} />;
  else body = <p className="cx-source">{row.trace?.why ?? 'This came from a source Core cannot open.'}</p>;

  return (
    <article className="cx-article" aria-label={row.title}>
      <div className="cx-topline">
        {canBack && <button type="button" className="cx-link" onClick={onBack}><Icon name="back" />Back</button>}
        <span className="cx-tag"><Icon name={row.kind} />{row.key === START_KEY ? 'Used in this chat' : `${row.kind} · ${cap(row.topic)}`}</span>
      </div>
      {!narrow && <h2>{row.title}</h2>}
      {body}
      <InThisChat row={row} />
      {related.length > 0 && (
        <>
          <h3>Related memories</h3>
          {related.map((r) => {
            const it = byKey.get(r.key)!;
            return (
              <button key={r.key} type="button" className="cx-route" onClick={() => onOpen(r.key)}>
                <span className="cx-sym"><Icon name={it.kind} /></span>
                <span className="cx-grow">{it.title}<small>{r.reason} · {it.kind} · {cap(it.topic)}</small></span>
                <Icon name="right" />
              </button>
            );
          })}
        </>
      )}
    </article>
  );
}
