/**
 * Records (plan hafiza-v2-arayuz C2, C3): what the agents learned, one line each. Search, kind
 * chips, Current | Replaced | All; a row opens the drawer with who wrote it and its whole history.
 * Change and Retire go through the agents' own doors; an open alert is answered in chat.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useVault } from '../../context/VaultContext';
import { useMemoryPaths, useRecord, useRecords, type RecordDetail, type RecordRow } from '../../hooks/useMemoryView';
import { RecordDialog, RetireDialog } from './RecordDialog';
import { filterRecords, waitsForYou, type KindFilter, type StatusFilter } from './memoryModel';
import { ago, IconBack, IconChat, IconPencil, IconPlus, IconSearch, KIND_LABEL, ReachChips, reachSentence, shortDate, statusLabel, writerLabel } from './shared';

function KindChip({ r }: { r: Pick<RecordRow, 'kind' | 'status' | 'forYou'> }) {
  if (waitsForYou(r)) return <span className="mv-chip mv-chip--warn">Waiting</span>;
  if (r.status === 'waiting') return <span className="mv-chip">Open</span>;
  return <span className="mv-chip">{KIND_LABEL[r.kind]}</span>;
}

function Drawer({ id, onChange, onRetire, onAnswer, phone, onBack }: {
  id: string;
  onChange: (r: RecordDetail) => void;
  onRetire: (r: RecordDetail) => void;
  onAnswer: (r: RecordDetail) => void;
  phone?: boolean;
  onBack?: () => void;
}) {
  const q = useRecord(id);
  const tree = useMemoryPaths().data;
  // Stacked under the list (a window of 1024 px or less) the drawer opens below every row: a
  // picked record is brought into view, or the tap would seem to do nothing.
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (phone || typeof window === 'undefined' || !window.matchMedia?.('(max-width: 1024px)').matches) return;
    asideRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [id, phone]);
  const r = q.data;
  const editable = !!r && r.status === 'current' && !r.retired && (r.kind === 'fact' || r.kind === 'decision' || r.kind === 'value');
  const retirable = !!r && r.status === 'current' && !r.retired && r.kind !== 'alert';
  const mine = !!r && waitsForYou(r);
  const acts = r && (editable || retirable || mine) && (
    <div className={phone ? 'mv-pbar' : 'mv-acts'}>
      {mine && <button type="button" className="mv-btn mv-btn--pri" onClick={() => onAnswer(r)}><IconChat />Answer in chat</button>}
      {phone && retirable && <button type="button" className="mv-btn" onClick={() => onRetire(r)}>Retire</button>}
      {editable && <button type="button" className={`mv-btn${phone ? ' mv-btn--pri' : ''}`} onClick={() => onChange(r)}>{!phone && <IconPencil />}Change…</button>}
      {!phone && retirable && <button type="button" className="mv-btn" onClick={() => onRetire(r)}>Retire</button>}
    </div>
  );
  const content = (
    <>
      {q.isLoading && <div className="mv-note">Loading…</div>}
      {q.isError && <div className="mv-err">{(q.error as Error).message}</div>}
      {r && (
        <>
          <div className="mv-chips">
            <span className="mv-chip">{KIND_LABEL[r.kind]}</span>
            <span className="mv-chip">{r.scope === 'me' ? 'Only you' : 'Project'}</span>
            <span className={`mv-chip ${r.status === 'current' && !r.retired ? 'mv-chip--good' : mine ? 'mv-chip--warn' : ''}`}>{statusLabel(r)}</span>
            {r.inCore && <span className="mv-chip mv-chip--acc">In the core</span>}
          </div>
          <div className="mv-big">{r.text}</div>
          <dl className="mv-kv">
            <dt>Reaches agents</dt><dd>{reachSentence(r, tree)}</dd>
            <dt>Written by</dt><dd>{writerLabel(r.writtenBy.by, r.writtenBy.name)}{r.writtenBy.at ? ` · ${shortDate(r.writtenBy.at)}` : ''}</dd>
            {r.confirms > 0 && <><dt>Confirmed</dt><dd>{r.confirms} time{r.confirms === 1 ? '' : 's'}{r.confidence ? ` · confidence ${r.confidence >= 0.8 ? 'high' : r.confidence >= 0.5 ? 'medium' : 'low'}` : ''}</dd></>}
            {r.retired && <><dt>Retired</dt><dd>{r.retired}</dd></>}
            <dt>Id</dt><dd><span className="mv-rid" style={{ cursor: 'default' }}>{r.id}</span></dd>
          </dl>
          {r.history.length > 1 && (
            <div>
              <div className="mv-hist-h" style={{ marginBottom: 8 }}>History</div>
              {r.history.map((h, i) => {
                const old = i > 0;
                return (
                  <div key={`${h.id ?? 'b'}-${i}`} className="mv-hrow">
                    <span className="mv-rail"><i data-old={old ? '' : undefined} />{i < r.history.length - 1 && <s />}</span>
                    <div className="mv-hc" data-old={old ? '' : undefined}>
                      <div style={{ fontWeight: old ? 400 : 600 }}>{h.kind === 'bullet' ? `Memory note: "${h.text}"` : h.text}</div>
                      <div className="mv-w">
                        {[shortDate(h.at), writerLabel(h.by), h.because ? `why: ${h.because}` : '', h.kind === 'bullet' ? 'replaced, hidden from the notes' : ''].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </>
  );
  if (phone) {
    return (
      <div className="mv-phone" data-testid="memory-record" style={{ minHeight: '100%', paddingBottom: 0 }}>
        <div className="mv-pnav">
          <button type="button" className="mv-ic" aria-label="Back to records" onClick={onBack}><IconBack /></button>
          <h2>Record</h2>
          <span style={{ width: 44 }} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>{content}</div>
        {acts}
      </div>
    );
  }
  return <aside ref={asideRef} className="mv-drawer" data-testid="memory-record" aria-label="Record">{content}{acts}</aside>;
}

export function RecordsView({ focusId, onFocused, phone, onBack }: { focusId?: string | null; onFocused?: () => void; phone?: boolean; onBack?: () => void }) {
  const { bus, vault } = useVault();
  const q = useRecords();
  const [kind, setKind] = useState<KindFilter>('all');
  const [status, setStatus] = useState<StatusFilter>('current');
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'new' } | { kind: 'change'; r: RecordDetail } | { kind: 'retire'; r: RecordDetail } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // A record id opened from "What the agent reads" lands here selected, whatever the filters.
  const selected = focusId ?? picked;
  const select = (id: string | null) => { setPicked(id); if (focusId) onFocused?.(); };

  const rows = q.data?.rows ?? [];
  const counts = q.data?.counts;
  const shown = useMemo(() => filterRecords(rows, kind, status, search), [rows, kind, status, search]);

  const answer = (r: RecordDetail) => {
    if (!vault) { setNotice({ ok: false, text: `No project is open here. Ask about ${r.id} in a chat.` }); return; }
    // Loaded on the tap: the chat hand-off pulls the terminal parts, which the page never needs.
    void import('../apps/handOff').then(({ handOff }) => handOff(bus, vault, 'Answer a memory question', `Sleep left this question for me in memory (${r.id}): "${r.text}". Ask me, then resolve it with my answer.`)).then((ok) => {
      if (!ok) setNotice({ ok: false, text: `No chat could start. Open a chat and ask about ${r.id}.` });
    }, () => setNotice({ ok: false, text: `No chat could start. Open a chat and ask about ${r.id}.` }));
  };

  const chips: { id: KindFilter; label: string; n?: number; warn?: boolean }[] = [
    { id: 'all', label: 'All', n: counts?.all },
    { id: 'fact', label: 'Facts', n: counts?.fact },
    { id: 'decision', label: 'Decisions', n: counts?.decision },
    { id: 'value', label: 'Values', n: counts?.value },
    { id: 'check', label: 'Checks', n: counts?.check },
    { id: 'waiting', label: 'Waiting for you', n: counts?.waiting, warn: true },
  ];
  const chipRow = chips.filter((c) => c.id === 'all' || (c.n ?? 0) > 0).map((c) => (
    <button key={c.id} type="button" className={`mv-fchip${c.warn && kind !== c.id ? ' mv-fchip--warn' : ''}`} aria-pressed={kind === c.id} onClick={() => setKind(c.id)}>
      {c.label}{c.n !== undefined && <b>{c.n}</b>}
    </button>
  ));
  const statusSeg = (
    <div className="mv-seg" role="group" aria-label="Which records">
      {(['current', 'replaced', 'all'] as const).map((s) => (
        <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}>{s[0]!.toUpperCase() + s.slice(1)}</button>
      ))}
    </div>
  );
  const empty = rows.length === 0
    ? <div className="mv-empty"><b>No records yet</b>The agents write one line each time they learn something that should outlive the chat. You can add one too.</div>
    : <div className="mv-empty">Nothing matches.</div>;

  const dialogs = (
    <>
      {dialog?.kind === 'new' && <RecordDialog onClose={() => setDialog(null)} onSaved={(line, id) => { setDialog(null); setNotice({ ok: true, text: line }); if (id) select(id); }} />}
      {dialog?.kind === 'change' && <RecordDialog replaces={dialog.r} onClose={() => setDialog(null)} onSaved={(line, id) => { setDialog(null); setNotice({ ok: true, text: line }); if (id) select(id); }} />}
      {dialog?.kind === 'retire' && <RetireDialog record={dialog.r} onClose={() => setDialog(null)} onDone={(line) => { setDialog(null); setNotice({ ok: true, text: line }); }} />}
    </>
  );
  const noticeLine = notice && <div className={notice.ok ? 'mv-ok' : 'mv-err'} role="status">{notice.text}</div>;

  if (phone) {
    if (selected) {
      return (
        <>
          <Drawer id={selected} phone onBack={() => select(null)} onChange={(r) => setDialog({ kind: 'change', r })} onRetire={(r) => setDialog({ kind: 'retire', r })} onAnswer={answer} />
          {dialogs}
        </>
      );
    }
    return (
      <div className="mv-phone" data-testid="memory-records">
        <div className="mv-pnav">
          <button type="button" className="mv-ic" aria-label="Back" onClick={onBack}><IconBack /></button>
          <h2>Records</h2>
          <button type="button" className="mv-ic" aria-label="Search records" aria-pressed={searching} onClick={() => setSearching((v) => !v)}><IconSearch /></button>
        </div>
        {searching && (
          <label className="mv-search"><IconSearch /><input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search records" aria-label="Search records" /></label>
        )}
        <div className="mv-hscroll">{chipRow}</div>
        {noticeLine}
        {q.isLoading && <div className="mv-note">Loading…</div>}
        {q.isError && <div className="mv-err">{(q.error as Error).message}</div>}
        {q.data && shown.length === 0 && empty}
        {shown.map((r) => (
          <button key={r.id} type="button" className="mv-pcard" data-waiting={waitsForYou(r) ? '' : undefined} onClick={() => select(r.id)}>
            <span className={`mv-t${r.status === 'replaced' ? ' mv-tx--old' : ''}`}>{r.text}</span>
            <span className="mv-f">
              {waitsForYou(r) ? <span className="mv-chip mv-chip--warn">Waiting for you</span> : r.status === 'waiting' ? <span className="mv-chip">Open question</span> : <span className="mv-chip">{KIND_LABEL[r.kind]}</span>}
              {r.status !== 'waiting' && r.reach === 'core' && <span className="mv-chip mv-chip--acc">Core</span>}
              {r.status !== 'waiting' && r.reach === 'path' && <span className="mv-chip mv-chip--path">{r.paths[0]}</span>}
              {r.status !== 'waiting' && <span>{r.scope === 'me' ? 'You' : 'Project'}</span>}
              <span>{r.status !== 'waiting' ? '· ' : ''}{ago(r.updatedAt)}</span>
            </span>
          </button>
        ))}
        <button type="button" className="mv-fab" onClick={() => setDialog({ kind: 'new' })}><IconPlus />New record</button>
        {dialogs}
      </div>
    );
  }

  return (
    <section className="mv-card" data-testid="memory-records">
      <div className="mv-dh">
        <div className="mv-dh-text">
          <h2>Records</h2>
          <div className="mv-sub">What agents learned, one line each. Nothing is erased: a replaced record stays in its history.</div>
        </div>
        <button type="button" className="mv-btn mv-btn--pri" onClick={() => setDialog({ kind: 'new' })}><IconPlus />New record</button>
      </div>
      <div className="mv-tools">
        <label className="mv-search"><IconSearch /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search records" aria-label="Search records" /></label>
        {chipRow}
        {statusSeg}
        {noticeLine}
      </div>
      <div className="mv-split">
        <div className="mv-tbl" role="listbox" aria-label="Records">
          <div className="mv-tr mv-tr--hd" role="presentation"><span>Kind</span><span>Record</span><span>Reaches the agent</span><span style={{ textAlign: 'right' }}>Updated</span></div>
          {q.isLoading && <div className="mv-empty">Loading…</div>}
          {q.isError && <div className="mv-empty mv-err">{(q.error as Error).message}</div>}
          {q.data && shown.length === 0 && empty}
          {shown.map((r) => (
            <button key={r.id} type="button" role="option" aria-selected={selected === r.id} className="mv-tr" onClick={() => select(r.id)}>
              <span><KindChip r={r} /></span>
              <span className={`mv-tx${r.status === 'replaced' || r.retired ? ' mv-tx--old' : ''}`} title={r.text}>{r.text}</span>
              <ReachChips r={r} />
              <span className="mv-when">{ago(r.updatedAt)}</span>
            </button>
          ))}
        </div>
        {selected && <Drawer id={selected} onChange={(r) => setDialog({ kind: 'change', r })} onRetire={(r) => setDialog({ kind: 'retire', r })} onAnswer={answer} />}
      </div>
      {dialogs}
    </section>
  );
}
