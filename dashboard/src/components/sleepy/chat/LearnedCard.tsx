import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../../context/VaultContext';
import { ScopedLocale, useI18n } from '../../../context/I18nContext';
import { RequestError } from '../../../api/client';
import { phoneAllows } from '../../../lib/phoneSurface';
import { CardHeader } from './molecules';
import type { LearnedViewSpec } from '../../../lib/chatViewSpec';
import type { ChatSession } from '../chatSession';

/** MIRROR of `LearnedCardFacts` (src/server/routes/learned.ts): the dashboard bundle cannot import
 *  the server. `learned-routes.test.ts` pins the key set. */
export interface LearnedCardFacts {
  id: string;
  scope: 'me' | 'project' | 'member' | 'person';
  /** A member rule's member slug. */
  member: string | null;
  status: 'active' | 'proposed' | 'superseded' | 'undone' | 'invalid';
  headline: string;
  text: string;
  quote: { text: string; at: string } | null;
  replaced: string | null;
  restored: string | null;
  again: boolean;
  lang: 'tr' | 'en';
  by: string;
  hot: boolean;
  change: LearnedChangeFacts | null;
}

/** MIRROR of `LearnedChangeFacts` (src/server/routes/learned.ts). */
export interface LearnedChangeFacts {
  eid: string;
  op: 'edit' | 'replace' | 'revert';
  field: 'text' | 'headline';
  from: string;
  to: string;
  diff: { from: Array<{ t: string; m: boolean }>; to: Array<{ t: string; m: boolean }> };
  why: string;
  quote: { text: string; at: string } | null;
  reverted: boolean;
  revertable: boolean;
}

type Tap = 'undo' | 'keep' | 'drop' | 'revert';
type Phase = 'idle' | 'busy' | 'failed' | 'refused';

/** One glyph per state: a check only where the rule is in force. */
const GLYPH: Record<LearnedCardFacts['status'], string> = { active: '✓', proposed: '?', undone: '↺', superseded: '⇄', invalid: '!' };

const SLOT = (s: string, vars: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

/** The label of each scope (exhaustive: a new scope is a type error here, never another's label). */
const SCOPE_LABEL: Record<LearnedCardFacts['scope'], string> = {
  me: 'chat.learned.scope.me',
  person: 'chat.learned.scope.person',
  project: 'chat.learned.scope.project',
  member: 'chat.learned.scope.member',
};

/** Where a rule lives, in the agent's words (the receipt's English). */
const SCOPE_WHERE: Record<LearnedCardFacts['scope'], string> = {
  me: 'his preferences for every project',
  person: 'his preferences in this project',
  project: 'this project\'s rules',
  member: 'the member\'s own rules',
};

/**
 * The line the agent reads after his tap (English, like every receipt a card posts). It says what
 * the server did, read from the card it sent back: an Undo that answers with an ACTIVE rule was the
 * Undo of a move (C12), so the rule went back to its old layer and is still in force.
 */
export function tapReport(f: LearnedCardFacts, tap: Tap): string {
  if (tap === 'undo' && f.status === 'active') return `[learned rule moved back · ${f.id}] The owner tapped Undo on "${f.headline}" on its card: it went back to ${SCOPE_WHERE[f.scope] ?? 'its old place'} and is still in force. Follow it as before.`;
  if (tap === 'undo') return `[learned rule undone · ${f.id}] The owner undid "${f.headline}" on its card.${f.restored ? ` The rule it replaced is back: "${f.restored}".` : ''} Do not learn it again from the same words.`;
  if (tap === 'revert') return `[learned change undone · ${f.id}] The owner undid one change of "${f.headline}" on its card: the rule is in force as it was before that change. Do not make the same change again from the same words.`;
  if (tap === 'keep') return `[learned rule kept · ${f.id}] The owner kept "${f.headline}" on its card: it is in force now.`;
  return `[learned rule dropped · ${f.id}] The owner dropped "${f.headline}" on its card: it is not in force.`;
}

/**
 * ORGANISM — the `dream-view` LEARNED card: the receipt of a rule `dreamcontext learn` stored
 * (learning loop C9). DERIVED, NEVER AUTHORED: the block names an id, and every line here comes
 * from `GET /api/learned/:id`, read from the rules store. One action row: Undo ("Geri al") for an
 * active rule, Keep and Drop for one that waits for his word. His page only: an agent's call is
 * refused by the route.
 */
export function LearnedCard({ spec, session, report }: {
  spec: LearnedViewSpec;
  session?: ChatSession;
  report?: (text: string) => void;
}) {
  const api = useApi();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const key = ['learned', spec.id, spec.eid ?? ''];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<{ card: LearnedCardFacts }>(`/learned/${encodeURIComponent(spec.id)}${spec.eid ? `?eid=${encodeURIComponent(spec.eid)}` : ''}`),
    retry: false,
  });
  const [phase, setPhase] = useState<Phase>('idle');
  /** The server's own reason when it declined the tap (409 `refused`): retrying would not help. */
  const [declined, setDeclined] = useState<string | null>(null);
  /** His Undo moved the rule back to its old layer (the card came back active). */
  const [movedBack, setMovedBack] = useState(false);

  const tap = useCallback(async (op: Tap) => {
    if (phase === 'busy' || !q.data) return;
    setPhase('busy');
    setDeclined(null);
    try {
      const path = op === 'revert' && q.data.card.change ? `revert/${encodeURIComponent(q.data.card.change.eid)}` : op;
      // The card the server last sent names the record in force (a move-undo gives it a fresh id).
      const res = await api.post<{ card: LearnedCardFacts }>(`/learned/${encodeURIComponent(q.data.card.id || spec.id)}/${path}`, { sessionId: session?.claudeId });
      queryClient.setQueryData(key, res);
      setPhase('idle');
      setMovedBack(op === 'undo' && res.card.status === 'active');
      report?.(tapReport(res.card, op));
    } catch (err) {
      if (err instanceof RequestError && err.code === 'refused' && err.status === 409) {
        // The server said why it will not do it: show that, never "try again".
        setDeclined(err.message);
        setPhase('idle');
        return;
      }
      setPhase(err instanceof RequestError && err.code === 'owner_page_only' ? 'refused' : 'failed');
      // The rule may have moved under the card (undone in another window): show its real state,
      // and drop the "try again" line once there is nothing left to retry.
      const before = q.data.card;
      await queryClient.invalidateQueries({ queryKey: key });
      const now = queryClient.getQueryData<{ card: LearnedCardFacts }>(key)?.card;
      // A revert no longer offered (a later change, already undone) has nothing left to retry either.
      if (now && (now.status !== before.status || (op === 'revert' && !now.change?.revertable))) setPhase('idle');
    }
    // `key` is rebuilt every render from the id; the id is what it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, phase, q.data, queryClient, report, session, spec.id, spec.eid]);

  if (q.isLoading) {
    return <div className="chat-viewcard chat-learnedcard" data-view-kind="learned"><CardHeader glyph="✓" title={t('chat.learned.loading')} /></div>;
  }
  if (!q.data) {
    const gone = q.error instanceof RequestError && q.error.status === 404;
    return (
      <div className="chat-viewcard chat-learnedcard" data-view-kind="learned" data-state="missing">
        <CardHeader glyph="✓" title={t('chat.learned.title')} />
        <p className="chat-learnedcard-note">{t(gone ? 'chat.learned.gone' : 'chat.learned.unreadable')}</p>
      </div>
    );
  }

  return (
    <ScopedLocale locale={q.data.card.lang === 'tr' ? 'tr' : 'en'}>
      <LearnedCardBody f={q.data.card} phase={phase} tap={tap} declined={declined} movedBack={movedBack} />
    </ScopedLocale>
  );
}

/** Words with the changed runs marked, one space between runs. */
function Marked({ segs }: { segs: Array<{ t: string; m: boolean }> }) {
  return (
    <>
      {segs.map((s, i) => (
        <span key={i}>
          {i > 0 ? ' ' : ''}
          {s.m ? <mark className="chat-learnedcard-mark">{s.t}</mark> : s.t}
        </span>
      ))}
    </>
  );
}

/**
 * The card itself, inside its own language (his words', from the server). The rule card leads with
 * the whole rule text, scope and state on top, his words folded (owner 4 Dec, "Evet, böyle yap"). A
 * change card (an edit receipt's eid) draws old -> new with the changed words marked, why, his words
 * and Geri al of that one change.
 */
function LearnedCardBody({ f, phase, tap, declined = null, movedBack = false }: {
  f: LearnedCardFacts; phase: Phase; tap: (op: Tap) => Promise<void>; declined?: string | null; movedBack?: boolean;
}) {
  const { t, locale } = useI18n();
  const c = f.change;
  // Keep and Drop are laptop-only routes: on the phone they are never drawn, the card says where.
  const decideHere = phoneAllows('POST', `/api/learned/${encodeURIComponent(f.id)}/keep`);
  const revertHere = !c || phoneAllows('POST', `/api/learned/${encodeURIComponent(f.id)}/revert/${encodeURIComponent(c.eid)}`);
  const said = c ? c.quote : f.quote;
  const when = said ? new Date(said.at) : null;
  const date = when && !Number.isNaN(when.getTime())
    ? when.toLocaleDateString(locale === 'tr' ? 'tr-TR' : undefined, { day: 'numeric', month: 'short' })
    : '';
  const scope = f.scope === 'member' && f.member
    ? SLOT(t('chat.learned.scope.memberNamed'), { member: f.member })
    : t(SCOPE_LABEL[f.scope] ?? 'chat.learned.scope.project');
  // The rule's own state first: "Güncellendi" only while the rule is in force and the change stands.
  const state: string = !c || f.status !== 'active' ? f.status : c.reverted || c.op === 'revert' ? 'undone' : 'changed';
  const stateLabel = state === 'changed' && c?.op === 'replace' ? t('chat.learned.state.replacedNew') : t(`chat.learned.state.${state}`);
  const live = f.status === 'active' || f.status === 'proposed';
  const canRevert = !!c && c.revertable && live;
  // A replacement's Geri al is the rule's own Undo (the old rule comes back).
  const undoRule = (!c || c.op === 'replace') && f.status === 'active' && !f.again;
  const decide = f.status === 'proposed';
  return (
    <div className="chat-viewcard chat-learnedcard" data-view-kind="learned" data-state={state}>
      <CardHeader
        glyph={c ? '±' : (GLYPH[f.status] ?? '✓')}
        title={<span className="chat-learnedcard-where">{c ? `${scope} · ${SLOT(t('chat.learned.rule'), { id: f.id })}` : scope}</span>}
        aside={<span className="chat-learnedcard-state" data-state={state}>{stateLabel}</span>}
      />
      {c ? (
        <div className="chat-learnedcard-diff">
          {c.field === 'headline' && <div className="chat-learnedcard-difflabel">{t('chat.learned.headline')}</div>}
          <div className="chat-learnedcard-diffrow" data-side="from"><span className="chat-learnedcard-sign" aria-hidden="true">−</span><span className="chat-learnedcard-sr">{t('chat.learned.before')}: </span><span><Marked segs={c.diff.from} /></span></div>
          <div className="chat-learnedcard-diffrow" data-side="to"><span className="chat-learnedcard-sign" aria-hidden="true">+</span><span className="chat-learnedcard-sr">{t('chat.learned.after')}: </span><span><Marked segs={c.diff.to} /></span></div>
        </div>
      ) : (
        <p className="chat-learnedcard-rule">{f.text || f.headline || t('chat.learned.title')}</p>
      )}
      {c?.why && <p className="chat-learnedcard-note">{SLOT(t('chat.learned.why'), { why: c.why })}</p>}
      {said && (
        <details className="chat-learnedcard-words">
          <summary>{t('chat.learned.yourWords')}{date ? ` · ${date}` : ''}</summary>
          <blockquote className="chat-learnedcard-quote">“{said.text}”</blockquote>
        </details>
      )}
      {!c && f.again && f.status === 'active' && <p className="chat-learnedcard-note">{t('chat.learned.again')}</p>}
      {!c && (f.restored
        ? <p className="chat-learnedcard-note">{SLOT(t('chat.learned.restored'), { old: f.restored })}</p>
        : f.replaced && <p className="chat-learnedcard-note">{SLOT(t('chat.learned.replaced'), { old: f.replaced })}</p>)}
      {c?.reverted && <p className="chat-learnedcard-note">{t('chat.learned.reverted')}</p>}
      {!c && movedBack && f.status === 'active' && <p className="chat-learnedcard-note">{t('chat.learned.movedBack')}</p>}
      {declined && <p className="chat-learnedcard-error">{declined}</p>}
      {phase === 'refused' && <p className="chat-learnedcard-error">{t('chat.learned.refused')}</p>}
      {phase === 'failed' && <p className="chat-learnedcard-error">{t('chat.learned.failed')}</p>}
      {(undoRule || decide || canRevert) && (
        <div className="chat-learnedcard-foot">
          {canRevert && !revertHere && <span className="chat-learnedcard-note">{t('chat.learned.revertOnMac')}</span>}
          {canRevert && revertHere && (
            <button type="button" className="chat-btn pill" disabled={phase === 'busy'} onClick={() => { void tap('revert'); }}>
              {t('chat.learned.revert')}
            </button>
          )}
          {undoRule && (
            <button type="button" className="chat-btn pill" disabled={phase === 'busy'} onClick={() => { void tap('undo'); }}>
              {t('chat.learned.undo')}
            </button>
          )}
          {decide && !decideHere && <span className="chat-learnedcard-note">{t('chat.learned.onMac')}</span>}
          {decide && decideHere && (
            <>
              <button type="button" className="chat-btn pill" disabled={phase === 'busy'} onClick={() => { void tap('drop'); }}>
                {t('chat.learned.drop')}
              </button>
              <button type="button" className="chat-btn pill primary" disabled={phase === 'busy'} onClick={() => { void tap('keep'); }}>
                {t('chat.learned.keep')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
