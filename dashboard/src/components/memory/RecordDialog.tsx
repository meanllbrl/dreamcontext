/**
 * New record / Change this record (plan hafiza-v2-arayuz C3): one dialog, through `runMemoryWrite`.
 * A change writes a new record that replaces the old one (`supersedes` + a required why); the old
 * value stays in its history. Retire asks only why.
 */
import { useEffect, useRef, useState } from 'react';
import { useMemoryPaths, useRetireRecord, useWriteRecord, type RecordDetail } from '../../hooks/useMemoryView';
import { PathPicker, ReachSelect } from './shared';

const CORE = '';

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

function useEscape(onClose: () => void) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
}

function Scrim({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  useEscape(onClose);
  return (
    <div className="mv-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mv-dlg" role="dialog" aria-modal="true" aria-label={label}>{children}</div>
    </div>
  );
}

export function RecordDialog({ replaces, onClose, onSaved }: {
  /** The record being changed; absent for a new one. */
  replaces?: RecordDetail;
  onClose: () => void;
  onSaved: (line: string, id?: string) => void;
}) {
  const write = useWriteRecord();
  const tree = useMemoryPaths().data;
  const editable = replaces && (replaces.kind === 'fact' || replaces.kind === 'decision' || replaces.kind === 'value') ? replaces.kind : 'fact';
  const [text, setText] = useState(replaces?.text ?? '');
  const [kind, setKind] = useState<'fact' | 'decision' | 'value'>(editable);
  const [scope, setScope] = useState<'project' | 'me'>(replaces?.scope ?? 'project');
  const [because, setBecause] = useState('');
  // Every moment the old record reaches the agent on is kept unless he removes it himself.
  const [paths, setPaths] = useState<string[]>(replaces?.paths ?? []);
  const sent = useRef(false);
  const ta = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => { ta.current?.focus(); ta.current?.select(); }, []);

  const changed = !replaces || text.trim() !== replaces.text.trim() || kind !== replaces.kind || scope !== replaces.scope || !sameSet(paths, replaces.paths);
  const ready = text.trim().length > 0 && changed && (!replaces || because.trim().length > 0) && !write.isPending;
  const save = () => {
    // One write per Save, even when Cmd+Enter lands twice before the pending state renders.
    if (!ready || sent.current) return;
    sent.current = true;
    write.mutate({
      text: text.trim(), kind, scope,
      ...(paths.length > 0 ? { paths } : {}),
      ...(replaces ? { supersedes: replaces.id, because: because.trim() } : {}),
    }, { onSuccess: (r) => onSaved(r.line, r.id), onError: () => { sent.current = false; } });
  };

  const title = replaces ? 'Change this record' : 'New record';
  return (
    <Scrim label={title} onClose={onClose}>
      <div>
        <h3>{title}</h3>
        <div className="mv-sub">{replaces ? 'The old value stays in its history. Agents see the new one from their next session.' : 'One line the agents should know. It reaches them from their next session.'}</div>
      </div>
      <div>
        <label className="mv-fl" htmlFor="mv-rec-text">{replaces ? 'Now it is' : 'What should the agents know?'}</label>
        <textarea id="mv-rec-text" ref={ta} className="mv-ta" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); }} />
      </div>
      <div className="mv-row2">
        <div>
          <span className="mv-fl">Kind</span>
          <div className="mv-seg" role="group" aria-label="Kind">
            {(['fact', 'decision', 'value'] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{k[0]!.toUpperCase() + k.slice(1)}</button>
            ))}
          </div>
        </div>
        <div>
          <span className="mv-fl">For</span>
          <div className="mv-seg" role="group" aria-label="For">
            <button type="button" aria-pressed={scope === 'project'} onClick={() => setScope('project')}>Everyone on the project</button>
            <button type="button" aria-pressed={scope === 'me'} onClick={() => setScope('me')}>Only me</button>
          </div>
        </div>
      </div>
      {replaces && (
        <div>
          <label className="mv-fl" htmlFor="mv-rec-why">Why it changed</label>
          <input id="mv-rec-why" className="mv-in" value={because} maxLength={2000} onChange={(e) => setBecause(e.target.value)} placeholder="One line, so the next agent knows" />
        </div>
      )}
      <div>
        <label className="mv-fl" htmlFor="mv-rec-reach">Reaches the agent</label>
        {paths.length > 1 ? (
          <PathPicker value={paths} onChange={setPaths} tree={tree} />
        ) : (
          <ReachSelect id="mv-rec-reach" value={paths[0] ?? CORE} onChange={(v) => setPaths(v ? [v] : [])} tree={tree}
            fixed={[{ value: CORE, label: 'Every session, if it fits the core' }]} />
        )}
        <div className="mv-hint">{paths.length > 1 ? 'It reaches the agent at each of these moments.' : 'Or pick a moment: when it deploys, designs a screen, writes a message…'}</div>
      </div>
      {replaces && replaces.scope === 'project' && scope === 'me' && (
        <div className="mv-hint">Only you: teammates stop reading the old value and do not see the new one.</div>
      )}
      {write.isError && <div className="mv-err" role="alert">{(write.error as Error).message}</div>}
      <div className="mv-dlg-foot">
        <span className="mv-sp">
          {replaces && (changed && !because.trim() ? 'Say why it changed to save.' : <>Replaces <span className="mv-rid" style={{ cursor: 'default' }}>{replaces.id}</span></>)}
        </span>
        <button type="button" className="mv-btn" onClick={onClose}>Cancel</button>
        <button type="button" className="mv-btn mv-btn--pri" disabled={!ready} onClick={save}>{write.isPending ? 'Saving…' : 'Save'}</button>
      </div>
    </Scrim>
  );
}

export function RetireDialog({ record, onClose, onDone }: { record: RecordDetail; onClose: () => void; onDone: (line: string) => void }) {
  const retire = useRetireRecord();
  const [because, setBecause] = useState('');
  const ready = because.trim().length > 0 && !retire.isPending;
  const go = () => { if (ready) retire.mutate({ id: record.id, because: because.trim() }, { onSuccess: (r) => onDone(r.line) }); };
  return (
    <Scrim label="Retire this record" onClose={onClose}>
      <div>
        <h3>Retire this record</h3>
        <div className="mv-sub">Agents stop reading it from their next session. Nothing is erased: it stays in the history.</div>
      </div>
      <div className="mv-big" style={{ fontSize: 14, fontWeight: 500 }}>{record.text}</div>
      <div>
        <label className="mv-fl" htmlFor="mv-ret-why">Why it is no longer true</label>
        <input id="mv-ret-why" className="mv-in" autoFocus value={because} maxLength={2000} onChange={(e) => setBecause(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') go(); }} />
      </div>
      {retire.isError && <div className="mv-err" role="alert">{(retire.error as Error).message}</div>}
      <div className="mv-dlg-foot">
        <span className="mv-sp" />
        <button type="button" className="mv-btn" onClick={onClose}>Cancel</button>
        <button type="button" className="mv-btn mv-btn--pri" disabled={!ready} onClick={go}>{retire.isPending ? 'Retiring…' : 'Retire'}</button>
      </div>
    </Scrim>
  );
}

export { Scrim };
