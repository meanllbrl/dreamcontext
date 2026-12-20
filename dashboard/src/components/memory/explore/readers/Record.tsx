/**
 * A record in the reader (C5): its whole text, where it reaches, how it evolved, and Change… /
 * Retire / Answer in chat through today's doors (runMemoryWrite, retireRecord, a chat hand-off).
 */
import { useState } from 'react';
import { useVault } from '../../../../context/VaultContext';
import { useRecord, type ExploreItem, type RecordDetail } from '../../../../hooks/useMemoryView';
import { RecordDialog, RetireDialog } from '../../RecordDialog';
import { waitsForYou } from '../../memoryModel';
import { shortDate, writerLabel } from '../../shared';

export function RecordReader({ id, item, onOpen }: { id: string; item?: ExploreItem; onOpen: (key: string) => void }) {
  const { bus, vault } = useVault();
  const q = useRecord(id);
  const [dialog, setDialog] = useState<'change' | 'retire' | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const r = q.data;

  const answer = (rec: RecordDetail) => {
    const fail = () => setNotice({ ok: false, text: `No chat could start. Open a chat and ask about ${rec.id}.` });
    if (!vault) { setNotice({ ok: false, text: `No project is open here. Ask about ${rec.id} in a chat.` }); return; }
    void import('../../../apps/handOff')
      .then(({ handOff }) => handOff(bus, vault, 'Answer a memory question', `Sleep left this question for me in memory (${rec.id}): "${rec.text}". Ask me, then resolve it with my answer.`))
      .then((ok) => { if (!ok) fail(); }, fail);
  };

  if (q.isLoading) return <p className="cx-note">Loading…</p>;
  if (q.isError || !r) return <p className="cx-note">{q.error ? (q.error as Error).message : 'This record is not here any more.'}</p>;

  const editable = r.status === 'current' && !r.retired && (r.kind === 'fact' || r.kind === 'decision' || r.kind === 'value');
  const retirable = r.status === 'current' && !r.retired && r.kind !== 'alert';
  const mine = waitsForYou(r);
  const kindWord = r.kind === 'alert' ? 'question' : 'record';
  return (
    <>
      <p className="cx-source">{r.text}</p>
      <small>{[item?.sub, `Written by ${writerLabel(r.writtenBy.by, r.writtenBy.name)}`].filter(Boolean).join(' · ')}</small>
      {(editable || retirable || mine) && (
        <div className="cx-acts">
          {mine && <button type="button" className="mv-btn mv-btn--pri" onClick={() => answer(r)}>Answer in chat</button>}
          {editable && <button type="button" className="mv-btn" onClick={() => setDialog('change')}>Change…</button>}
          {retirable && <button type="button" className="mv-btn" onClick={() => setDialog('retire')}>Retire</button>}
        </div>
      )}
      {notice && <div className={notice.ok ? 'mv-ok' : 'mv-err'} role="status">{notice.text}</div>}
      {r.history.length > 1 && (
        <details>
          <summary>How this {kindWord} evolved</summary>
          <div className="cx-history">
            {r.history.map((h, i) => (
              <div key={`${h.id ?? 'b'}-${i}`} className="cx-step">
                <small>{[shortDate(h.at), writerLabel(h.by), h.self ? 'this one' : ''].filter(Boolean).join(' · ')}</small>
                {h.kind === 'bullet' ? `Memory note: "${h.text}"` : h.text}
                {h.because && <small>Why: {h.because}</small>}
                {h.id && !h.self && h.kind === 'record' && (
                  <button type="button" className="cx-link" onClick={() => onOpen(`rec:${h.id}`)}>Open this version</button>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
      {dialog === 'change' && (
        <RecordDialog replaces={r} onClose={() => setDialog(null)}
          onSaved={(line, newId) => { setDialog(null); setNotice({ ok: true, text: line }); if (newId) onOpen(`rec:${newId}`); }} />
      )}
      {dialog === 'retire' && (
        <RetireDialog record={r} onClose={() => setDialog(null)} onDone={(line) => { setDialog(null); setNotice({ ok: true, text: line }); }} />
      )}
    </>
  );
}
