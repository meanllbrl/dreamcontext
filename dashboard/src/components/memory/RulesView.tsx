/**
 * Rules (plan hafiza-v2-arayuz C4, C7): what he taught the agents, every layer in one list. A
 * proposed rule is kept or dropped here; a row opens to reword or drop it; New rule goes through
 * `learnJudged`. Keep / Drop / Edit reuse the cards' `/api/learned/:id/*` doors, which stay on the
 * laptop: the phone shows the rules and adds new ones.
 */
import { useMemo, useState } from 'react';
import { phoneAllows } from '../../lib/phoneSurface';
import { useMemoryPaths, useNewRule, useRuleAction, useRules, type RuleRow } from '../../hooks/useMemoryView';
import { Scrim } from './RecordDialog';
import { flattenRules, WHOSE, type RuleFilter as Filter, type RuleListRow as Row } from './memoryModel';
import { ago, IconBack, IconPlus, IconSearch, ReachSelect } from './shared';

function Reach({ r }: { r: RuleRow }) {
  if (r.reach === 'always') return <span className="mv-chip mv-chip--acc">Always</span>;
  if (r.reach === 'path') return (
    <span className="mv-reach">
      <span className="mv-chip mv-chip--path" title={r.paths.join(', ')}>{r.paths[0]}</span>
      {r.paths.length > 1 && <span className="mv-chip">+{r.paths.length - 1}</span>}
    </span>
  );
  return <span className="mv-chip mv-chip--ghost">When it fits the message</span>;
}

function NewRuleDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (line: string) => void }) {
  const add = useNewRule();
  const tree = useMemoryPaths().data;
  const [text, setText] = useState('');
  const [scope, setScope] = useState<'person' | 'person-global' | 'project'>('person');
  const [reach, setReach] = useState('');
  const ready = text.trim().length > 0 && !add.isPending;
  const save = () => {
    if (!ready) return;
    add.mutate({
      text: text.trim(), scope,
      ...(reach === 'always' ? { always: true } : reach ? { paths: [reach] } : {}),
    }, {
      onSuccess: (r) => onSaved(r.status === 'active' ? 'Kept: the agents follow it from their next session.' : r.status === 'proposed' ? 'Saved as proposed: keep it from the list.' : (r.lines[0] ?? 'Saved.')),
    });
  };
  return (
    <Scrim label="New rule" onClose={onClose}>
      <div>
        <h3>New rule</h3>
        <div className="mv-sub">In your own words. The agents follow it from their next session.</div>
      </div>
      <div>
        <label className="mv-fl" htmlFor="mv-rule-text">The rule</label>
        <textarea id="mv-rule-text" autoFocus className="mv-ta" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); }} />
      </div>
      <div>
        <span className="mv-fl">Whose</span>
        <div className="mv-seg" role="group" aria-label="Whose" style={{ display: 'flex' }}>
          <button type="button" style={{ flex: 1 }} aria-pressed={scope === 'person'} onClick={() => setScope('person')}>Yours, this project</button>
          <button type="button" style={{ flex: 1 }} aria-pressed={scope === 'person-global'} onClick={() => setScope('person-global')}>Yours, every project</button>
          <button type="button" style={{ flex: 1 }} aria-pressed={scope === 'project'} onClick={() => setScope('project')}>Everyone</button>
        </div>
      </div>
      <div>
        <label className="mv-fl" htmlFor="mv-rule-reach">Reaches the agent</label>
        <ReachSelect id="mv-rule-reach" value={reach} onChange={setReach} tree={tree}
          fixed={[{ value: '', label: 'When it fits the message' }, { value: 'always', label: 'Always, every session' }]} />
      </div>
      {add.isPending && <div className="mv-note">Checking the rule against the ones you have…</div>}
      {add.isError && <div className="mv-err" role="alert">{(add.error as Error).message}</div>}
      <div className="mv-dlg-foot">
        <span className="mv-sp" />
        <button type="button" className="mv-btn" onClick={onClose}>Cancel</button>
        <button type="button" className="mv-btn mv-btn--pri" disabled={!ready} onClick={save}>{add.isPending ? 'Saving…' : 'Save'}</button>
      </div>
    </Scrim>
  );
}

function EditRuleDialog({ rule, onClose, onDone }: { rule: Row; onClose: () => void; onDone: (line: string) => void }) {
  const act = useRuleAction();
  const [text, setText] = useState(rule.text);
  const canWrite = phoneAllows('POST', `/api/learned/${encodeURIComponent(rule.id)}/edit`);
  // A waiting rule is dropped; one in force is undone (the store's own words for it).
  const off = rule.status === 'proposed' ? 'drop' as const : 'undo' as const;
  const changed = text.trim() !== rule.text.trim() && text.trim().length > 0;
  return (
    <Scrim label="Change this rule" onClose={onClose}>
      <div>
        <h3>Change this rule</h3>
        <div className="mv-sub">{WHOSE[rule.layer]}{rule.member ? ` (${rule.member})` : ''} · updated {ago(rule.updatedAt) || 'earlier'}</div>
      </div>
      <textarea className="mv-ta" aria-label="The rule" value={text} maxLength={2000} disabled={!canWrite} onChange={(e) => setText(e.target.value)} />
      {!canWrite && <div className="mv-note">Rules are changed on the Mac.</div>}
      {act.isError && <div className="mv-err" role="alert">{(act.error as Error).message}</div>}
      <div className="mv-dlg-foot">
        <span className="mv-sp">
          {canWrite && <button type="button" className="mv-btn mv-btn--ghost" disabled={act.isPending}
            onClick={() => act.mutate({ id: rule.id, op: off }, { onSuccess: () => onDone('Dropped: the agents no longer follow it.') })}>Drop this rule</button>}
        </span>
        <button type="button" className="mv-btn" onClick={onClose}>Cancel</button>
        {canWrite && <button type="button" className="mv-btn mv-btn--pri" disabled={!changed || act.isPending}
          onClick={() => act.mutate({ id: rule.id, op: 'edit', text: text.trim() }, { onSuccess: () => onDone('Changed.') })}>{act.isPending ? 'Saving…' : 'Save'}</button>}
      </div>
    </Scrim>
  );
}

export function RulesView({ phone, onBack }: { phone?: boolean; onBack?: () => void }) {
  const q = useRules();
  const act = useRuleAction();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<{ kind: 'new' } | { kind: 'edit'; rule: Row } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const rows = useMemo(() => flattenRules(q.data?.groups ?? []), [q.data]);
  const counts = q.data?.counts;
  const needle = search.trim().toLowerCase();
  const shown = rows.filter((r) => (filter === 'all' || (filter === 'proposed' ? r.status === 'proposed' : r.layer === filter)) && (!needle || r.text.toLowerCase().includes(needle)));
  // Keep / Drop are the cards' doors, laptop-only (phoneSurface): the phone does not offer them.
  const decideHere = phoneAllows('POST', '/api/learned/x/keep');

  const chips: { id: Filter; label: string; n?: number; warn?: boolean }[] = [
    { id: 'all', label: 'All', n: counts?.all },
    { id: 'person', label: 'Yours, this project', n: counts?.person },
    { id: 'person-global', label: 'Yours, every project', n: counts?.['person-global'] },
    { id: 'project', label: 'Project', n: counts?.project },
    { id: 'member', label: 'Teammates', n: counts?.member },
    { id: 'proposed', label: 'Proposed', n: counts?.proposed, warn: true },
  ];
  const chipRow = chips.filter((c) => c.id === 'all' || (c.n ?? 0) > 0).map((c) => (
    <button key={c.id} type="button" className={`mv-fchip${c.warn && filter !== c.id ? ' mv-fchip--warn' : ''}`} aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}>
      {c.label}{c.n !== undefined && <b>{c.n}</b>}
    </button>
  ));
  const decide = (r: Row, op: 'keep' | 'drop') => act.mutate({ id: r.id, op }, {
    onSuccess: () => setNotice({ ok: true, text: op === 'keep' ? 'Kept: the agents follow it from their next session.' : 'Dropped.' }),
    onError: (e) => setNotice({ ok: false, text: (e as Error).message }),
  });
  const empty = rows.length === 0
    ? <div className="mv-empty"><b>No rules yet</b>When you correct an agent or say "from now on", it becomes a rule here. You can write one too.</div>
    : <div className="mv-empty">Nothing matches.</div>;
  const dialogs = (
    <>
      {dialog?.kind === 'new' && <NewRuleDialog onClose={() => setDialog(null)} onSaved={(line) => { setDialog(null); setNotice({ ok: true, text: line }); }} />}
      {dialog?.kind === 'edit' && <EditRuleDialog rule={dialog.rule} onClose={() => setDialog(null)} onDone={(line) => { setDialog(null); setNotice({ ok: true, text: line }); }} />}
    </>
  );
  const noticeLine = notice && <div className={notice.ok ? 'mv-ok' : 'mv-err'} role="status">{notice.text}</div>;

  if (phone) {
    return (
      <div className="mv-phone" data-testid="memory-rules">
        <div className="mv-pnav">
          <button type="button" className="mv-ic" aria-label="Back" onClick={onBack}><IconBack /></button>
          <h2>Rules</h2>
          <span style={{ width: 44 }} />
        </div>
        <label className="mv-search"><IconSearch /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search rules" aria-label="Search rules" /></label>
        <div className="mv-hscroll">{chipRow}</div>
        {noticeLine}
        {q.isLoading && <div className="mv-note">Loading…</div>}
        {q.isError && <div className="mv-err">{(q.error as Error).message}</div>}
        {q.data && shown.length === 0 && empty}
        {shown.map((r) => (
          <button key={r.id} type="button" className="mv-pcard" data-waiting={r.status === 'proposed' ? '' : undefined} onClick={() => setDialog({ kind: 'edit', rule: r })}>
            <span className="mv-t">{r.text}</span>
            <span className="mv-f">
              {r.status === 'proposed' ? <span className="mv-chip mv-chip--warn">Proposed</span> : <Reach r={r} />}
              <span>{WHOSE[r.layer]}{r.member ? ` (${r.member})` : ''} · {ago(r.updatedAt)}</span>
            </span>
          </button>
        ))}
        <button type="button" className="mv-fab" onClick={() => setDialog({ kind: 'new' })}><IconPlus />New rule</button>
        {dialogs}
      </div>
    );
  }

  return (
    <section className="mv-card" data-testid="memory-rules">
      <div className="mv-dh">
        <div className="mv-dh-text">
          <h2>Rules</h2>
          <div className="mv-sub">What you taught the agents. Each rule reaches only the agents it is for.</div>
        </div>
        <button type="button" className="mv-btn mv-btn--pri" onClick={() => setDialog({ kind: 'new' })}><IconPlus />New rule</button>
      </div>
      <div className="mv-tools">
        <label className="mv-search"><IconSearch /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search rules" aria-label="Search rules" /></label>
        {chipRow}
        {noticeLine}
      </div>
      <div className="mv-tbl">
        <div className="mv-tr mv-tr--rules mv-tr--hd" role="presentation"><span>Rule</span><span>Whose</span><span>Reaches the agent</span><span style={{ textAlign: 'right' }}>Updated</span></div>
        {q.isLoading && <div className="mv-empty">Loading…</div>}
        {q.isError && <div className="mv-empty mv-err">{(q.error as Error).message}</div>}
        {q.data && shown.length === 0 && empty}
        {shown.map((r) => (
          <div key={r.id} className={`mv-tr mv-tr--rules${r.status === 'proposed' ? ' mv-tr--proposed' : ''}`} role="button" tabIndex={0}
            onClick={() => setDialog({ kind: 'edit', rule: r })}
            onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setDialog({ kind: 'edit', rule: r }); } }}>
            <span className="mv-tx" title={r.text}>{r.text}</span>
            <span className="mv-who">{r.status === 'proposed' ? <span className="mv-chip mv-chip--warn">Proposed</span> : `${WHOSE[r.layer]}${r.member ? ` (${r.member})` : ''}`}</span>
            {r.status === 'proposed' && decideHere ? (
              <span className="mv-reach" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="mv-btn mv-btn--pri mv-btn--sm" disabled={act.isPending} onClick={() => decide(r, 'keep')}>Keep</button>
                <button type="button" className="mv-btn mv-btn--sm" disabled={act.isPending} onClick={() => decide(r, 'drop')}>Drop</button>
              </span>
            ) : <Reach r={r} />}
            <span className="mv-when">{ago(r.updatedAt)}</span>
          </div>
        ))}
      </div>
      {dialogs}
    </section>
  );
}
