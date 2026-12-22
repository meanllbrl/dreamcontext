/**
 * The rule dialogs Core's explorer opens (plan core-tek-ekran C5): New rule goes through
 * `learnJudged`; Change reuses the cards' `/api/learned/:id/*` doors, which stay on the laptop.
 */
import { useState } from 'react';
import { phoneAllows } from '../../lib/phoneSurface';
import { useMemoryPaths, useNewRule, useRuleAction } from '../../hooks/useMemoryView';
import { Scrim } from './RecordDialog';
import { WHOSE, type RuleListRow as Row } from './memoryModel';
import { ago, ReachSelect } from './shared';

export function NewRuleDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (line: string) => void }) {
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

export function EditRuleDialog({ rule, onClose, onDone }: { rule: Row; onClose: () => void; onDone: (line: string) => void }) {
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
