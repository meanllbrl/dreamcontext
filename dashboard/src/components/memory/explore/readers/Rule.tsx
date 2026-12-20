/**
 * A rule or preference in the reader (C5): its text, whose it is and when it reaches the agent,
 * how it evolved (with "Put this back" on an edit nothing later changed), and Keep / Drop / Edit /
 * Remove through the cards' own `/api/learned/:id/*` doors. Those doors stay on the Mac: the phone
 * does not offer them (`phoneAllows`).
 */
import { useMemo, useState } from 'react';
import { phoneAllows } from '../../../../lib/phoneSurface';
import { useRevertRule, useRuleAction, useRuleDetail, useRules, type ExploreItem, type RuleHistoryStep } from '../../../../hooks/useMemoryView';
import { flattenRules } from '../../memoryModel';
import { EditRuleDialog } from '../../RuleDialogs';
import { shortDate } from '../../shared';

const OP: Record<RuleHistoryStep['op'], string> = {
  create: 'Learned',
  replace: 'Replaced an older rule',
  edit: 'Edited',
  revert: 'Edit put back',
  same: 'Said again',
};

export function RuleReader({ id, item }: { id: string; item?: ExploreItem }) {
  const rules = useRules();
  const detail = useRuleDetail(id);
  const act = useRuleAction();
  const revert = useRevertRule();
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const row = useMemo(() => flattenRules(rules.data?.groups ?? []).find((r) => r.id === id), [rules.data, id]);
  const history = detail.data?.history ?? [];
  const here = phoneAllows('POST', `/api/learned/${encodeURIComponent(id)}/keep`);
  const proposed = row?.status === 'proposed';
  const kindWord = item?.kind === 'Preference' ? 'preference' : 'rule';
  const done = (text: string) => setNotice({ ok: true, text });
  const failed = (e: unknown) => setNotice({ ok: false, text: (e as Error).message });

  if (rules.isLoading) return <p className="cx-note">Loading…</p>;
  if (!row) return <p className="cx-note">This rule is not here any more.</p>;

  return (
    <>
      <p className="cx-source">{row.text}</p>
      <small>{item?.sub}{proposed ? ' · Proposed, not in force yet' : ''}</small>
      {here && (
        <div className="cx-acts">
          {proposed && <>
            <button type="button" className="mv-btn mv-btn--pri" disabled={act.isPending}
              onClick={() => act.mutate({ id, op: 'keep' }, { onSuccess: () => done('Kept: the agents follow it from their next session.'), onError: failed })}>Keep</button>
            <button type="button" className="mv-btn" disabled={act.isPending}
              onClick={() => act.mutate({ id, op: 'drop' }, { onSuccess: () => done('Dropped.'), onError: failed })}>Drop</button>
          </>}
          <button type="button" className="mv-btn" onClick={() => setEditing(true)}>Edit</button>
          {!proposed && (
            <button type="button" className="mv-btn mv-btn--ghost" disabled={act.isPending}
              onClick={() => act.mutate({ id, op: 'undo' }, { onSuccess: () => done('Removed: the agents no longer follow it.'), onError: failed })}>Remove</button>
          )}
        </div>
      )}
      {!here && <small>Rules are kept, dropped and edited on the Mac.</small>}
      {notice && <div className={notice.ok ? 'mv-ok' : 'mv-err'} role="status">{notice.text}</div>}
      {history.length > 0 && (
        <details>
          <summary>How this {kindWord} evolved</summary>
          <div className="cx-history">
            {history.map((h) => (
              <div key={h.eid} className="cx-step">
                <small>{[shortDate(h.at), OP[h.op]].filter(Boolean).join(' · ')}</small>
                {h.text}
                {h.why && <small>Why: {h.why}</small>}
                {h.revertable && here && (
                  <button type="button" className="cx-link" disabled={revert.isPending}
                    onClick={() => revert.mutate({ id, eid: h.eid }, { onSuccess: () => done('Put back as it was before this edit.'), onError: failed })}>Put back the earlier wording</button>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
      {editing && <EditRuleDialog rule={row} onClose={() => setEditing(false)} onDone={(line) => { setEditing(false); done(line); }} />}
    </>
  );
}
