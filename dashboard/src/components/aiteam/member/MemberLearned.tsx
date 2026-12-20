import { useState, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { findAgent, useAgents, useRevertAmendment, useRuleWrite, type AgentAmendment, type MemberRule } from '../../../hooks/useAgents';
import { lessonIncidentOf, lessonWordsOf, type ScorecardData } from '../../../lib/scorecardModel';
import { isMacPhoneSurface } from '../../../lib/phoneSurface';
import { ctxOf, firstName, IncidentLine, LessonActions, NoteUndo, RateRow, Stars, useSend, WriteError, runDay } from '../../sleepy/super/ScorecardCard';
import { memberNameParts } from '../../sleepy/super/MemberPanel';
import { amendmentDiff, amendmentFieldKey } from '../teamModel';
import { amendmentSource, amendmentText, filterLearned, LEARNED_FILTERS, liveLearned, useLearned, type LearnedFilter, type LearnedItem } from './learnedModel';
import './MemberLearned.css';

/** Rows drawn before "Show K older". */
export const LEARNED_SHOWN = 10;

/**
 * The member's Learned tab (plan uye-profil A, item 3): everything it follows because of the owner
 * or the Super Agent, newest first, in one list with four filters. Each row says where it came
 * from, when, the rule itself, his words or the reason, and its Undo.
 */
export function MemberLearned({ slug }: { slug: string }) {
  const { t, locale } = useI18n();
  const agent = findAgent(useAgents().data, slug);
  const name = memberNameParts(agent?.title, slug).name;
  const l = useLearned(slug);
  const [filter, setFilter] = useState<LearnedFilter>('all');
  const [all, setAll] = useState(false);
  const live = liveLearned(l.items);
  const rows = filterLearned(l.items, filter);
  const shown = all ? rows : rows.slice(0, LEARNED_SHOWN);
  const older = rows.slice(LEARNED_SHOWN);
  const count = (f: LearnedFilter) => filterLearned(live, f).length;
  const phone = isMacPhoneSurface();
  return (
    <div className="ml" data-testid="member-learned" data-slug={slug}>
      <p className="ml-lede">{t('superStage.member.learned.lede').replace('{name}', name)}</p>
      {l.score && <RateRow slug={slug} name={firstName(name)} data={l.score} phone={phone} />}
      <div className="ml-seg" role="tablist" aria-label={t('superStage.member.panel.tab.learned')}>
        {LEARNED_FILTERS.map((f) => (
          <button key={f} type="button" role="tab" aria-selected={filter === f} className={`ml-segb${filter === f ? ' is-on' : ''}`}
            data-testid={`ml-filter-${f}`} onClick={() => { setFilter(f); setAll(false); }}>
            {t(`superStage.member.learned.filter.${f}`)} <span className="ml-n">{count(f)}</span>
          </button>
        ))}
      </div>
      {l.failed && (
        <p className="ml-failed" role="alert" data-testid="ml-failed">
          {t('superStage.member.learned.failed')} <button type="button" className="mcb-link" onClick={l.refetch}>{t('superStage.member.learned.retry')}</button>
        </p>
      )}
      {!l.pending && rows.length === 0 && (
        <p className="ml-empty" data-testid="ml-empty">{t(filter === 'all' ? 'superStage.member.learned.empty' : 'superStage.member.learned.emptyFilter').replace(/\{name\}/g, name)}</p>
      )}
      {shown.map((item) => <LearnedRow key={item.key} item={item} slug={slug} name={name} score={l.score} phone={phone} locale={locale} />)}
      {!all && older.length > 0 && (
        <button type="button" className="ml-older" data-testid="ml-older" onClick={() => setAll(true)}>
          {t('superStage.member.learned.older').replace('{n}', String(older.length))
            .replace('{dates}', [...new Set(older.map((o) => runDay(o.at, locale, t)))].slice(0, 3).join(', '))}
        </button>
      )}
    </div>
  );
}

function LearnedRow({ item, slug, name, score, phone, locale }: { item: LearnedItem; slug: string; name: string; score?: ScorecardData; phone: boolean; locale: string }) {
  const { t } = useI18n();
  const when = whenWord(item.at, locale, t);
  const dot = item.filter === 'yours' ? 'is-you' : item.filter === 'fixes' ? 'is-super' : 'is-rating';
  const head = (source: string, extra?: ReactNode) => (
    <div className="ml-who"><span className={`ml-dot ${dot}`} aria-hidden="true" /><span className="ml-src">{source}</span>{extra}<span className="ml-when">{when}</span></div>
  );
  switch (item.kind) {
    case 'rule': return <RuleRow rule={item.rule} slug={slug} head={head(t('superStage.member.learned.src.rule'))} phone={phone} />;
    case 'note':
      return (
        <div className="ml-row" data-testid="ml-row" data-kind="note">
          {head(t('superStage.member.learned.src.note'))}
          <p className="ml-rule">{item.note.text}</p>
          {score && <div className="ml-acts"><NoteUndo ctx={ctxOf(slug, score, phone)} id={item.note.id} /></div>}
        </div>
      );
    case 'amendment': return <AmendmentRow a={item.amendment} slug={slug} name={name} head={head} phone={phone} />;
    case 'lesson': {
      const words = score ? lessonWordsOf(item.lesson, score.card.ratings) : undefined;
      return (
        <div className="ml-row" data-testid="ml-row" data-kind="lesson" data-status={item.lesson.status}>
          {head(t('superStage.member.learned.src.lesson'))}
          <p className="ml-rule">{item.lesson.text}</p>
          {score?.card.ratings[item.run] && (
            <p className="ml-why">{t('superStage.member.learned.ratedRun').replace('{title}', score.card.ratings[item.run].title).replace('{n}', String(score.card.ratings[item.run].stars))}</p>
          )}
          {/* His words verbatim, then the recorder's incident line, each labelled (plan puan-olay-satiri). */}
          {words && <p className="ml-why" data-testid="ml-lesson-words">{t('superStage.member.learned.youSaid')} <q>{words}</q></p>}
          {score && <IncidentLine inc={lessonIncidentOf(item.lesson, score.card.ratings)} className="ml-why" />}
          {item.lesson.status === 'held' && <p className="ml-why">{t('scorecard.held')}</p>}
          {score && <div className="ml-acts"><LessonActions ctx={ctxOf(slug, score, phone)} l={item.lesson} /></div>}
        </div>
      );
    }
    case 'rating': return <RatingRow slug={slug} name={name} run={item.run} title={item.title} stars={item.stars} head={head(t('superStage.member.learned.src.rating'))} phone={phone} />;
    default: return null;
  }
}

function RuleRow({ rule, slug, head, phone }: { rule: MemberRule; slug: string; head: ReactNode; phone: boolean }) {
  const { t } = useI18n();
  const write = useRuleWrite(slug);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (w: Parameters<typeof write.mutate>[0], onOk?: () => void) => {
    setError(null);
    write.mutate(w, { onSuccess: () => onOk?.(), onError: (e) => setError((e as Error).message) });
  };
  return (
    <div className="ml-row" data-testid="ml-row" data-kind="rule" data-id={rule.id}>
      {head}
      {editing === null ? <p className="ml-rule">{rule.text}</p> : (
        <textarea className="ml-edit" rows={3} value={editing} autoFocus aria-label={t('superStage.member.learned.edit')}
          onChange={(e) => setEditing(e.target.value)} data-testid="ml-rule-input" />
      )}
      {rule.quote?.text && <p className="ml-why">{t('superStage.member.learned.youSaid')} <q>{rule.quote.text}</q></p>}
      {!phone && (
        <div className="ml-acts">
          {editing === null ? (
            <>
              <button type="button" className="mcb-link" disabled={write.isPending} data-testid="ml-rule-undo" onClick={() => run({ id: rule.id, op: 'undo' })}>{t('scorecard.undo')}</button>
              <button type="button" className="ml-q" data-testid="ml-rule-edit" onClick={() => setEditing(rule.text)}>{t('superStage.member.learned.edit')}</button>
            </>
          ) : (
            <>
              <button type="button" className="mcb-link" disabled={write.isPending || !editing.trim() || editing.trim() === rule.text}
                data-testid="ml-rule-save" onClick={() => run({ id: rule.id, op: 'edit', text: editing.trim() }, () => setEditing(null))}>{t('scorecard.save')}</button>
              <button type="button" className="ml-q" onClick={() => setEditing(null)}>{t('agents.identity.cancel')}</button>
            </>
          )}
        </div>
      )}
      <WriteError error={error} />
    </div>
  );
}

function AmendmentRow({ a, slug, name, head, phone }: { a: AgentAmendment; slug: string; name: string; head: (s: string, extra?: ReactNode) => ReactNode; phone: boolean }) {
  const { t } = useI18n();
  const revert = useRevertAmendment(slug);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undone = !!a.revertedAt;
  const { what, why } = amendmentText(a, amendmentDiff);
  return (
    <div className={`ml-row${undone ? ' is-undone' : ''}`} data-testid="ml-row" data-kind="amendment" data-id={a.id}>
      {head(amendmentSource(a, name, t), undone ? <span className="ml-tag" data-testid="ml-undone">{t('aiteam.amend.reverted')}</span> : undefined)}
      {what && <p className="ml-rule">{what}</p>}
      {why && <p className="ml-why">{t('superStage.member.learned.why').replace('{why}', why)}</p>}
      {a.quote && <p className="ml-why">{t('superStage.member.learned.youSaid')} <q>{a.quote}</q></p>}
      {(open || (!undone && !a.created && !phone) || a.changes.length > 0) && (
        <div className="ml-acts">
          {!undone && !a.created && !phone && (
            <button type="button" className="mcb-link" disabled={revert.isPending} data-testid="ml-amend-undo"
              onClick={() => { setError(null); revert.mutate(a.id, { onError: (e) => setError((e as Error).message) }); }}>{t('scorecard.undo')}</button>
          )}
          {a.changes.length > 0 && (
            <button type="button" className="ml-q" aria-expanded={open} data-testid="ml-amend-diff" onClick={() => setOpen((v) => !v)}>
              {t(open ? 'superStage.member.learned.hideChange' : 'superStage.member.learned.seeChange')}
            </button>
          )}
        </div>
      )}
      {open && a.changes.map((c) => (
        <div key={`${c.field}:${c.routine ?? ''}`} className="ml-diff">
          <p className="ml-why">{t(amendmentFieldKey(c.field)).replace('{routine}', c.routine ?? '')}</p>
          <pre className="aiteam-approval-pre">
            {amendmentDiff(c.before, c.after).map((l, i) => (
              <span key={i} className={l.added ? 'aiteam-amend-add' : 'aiteam-amend-del'}>{l.added ? '+ ' : '- '}{l.text}{'\n'}</span>
            ))}
          </pre>
        </div>
      ))}
      <WriteError error={error} />
    </div>
  );
}

function RatingRow({ slug, name, run, title, stars, head, phone }: { slug: string; name: string; run: string; title: string; stars: number; head: ReactNode; phone: boolean }) {
  const { t } = useI18n();
  const w = useSend(slug);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  return (
    <div className="ml-row" data-testid="ml-row" data-kind="rating" data-run={run}>
      {head}
      <p className="ml-rule">{t('superStage.member.learned.youGave').replace('{title}', title)} <Stars value={stars} label={t('scorecard.rateRun')} /></p>
      <p className="ml-why">{t('superStage.member.learned.noNote').replace('{name}', name)}</p>
      {!phone && !open && <div className="ml-acts"><button type="button" className="mcb-link" data-testid="ml-add-note" onClick={() => setOpen(true)}>{t('superStage.member.learned.addNote')}</button></div>}
      {open && (
        <form className="ml-noteform" onSubmit={(e) => { e.preventDefault(); if (note.trim()) w.send({ kind: 'rate', run, stars, note: note.trim() }, () => setOpen(false)); }}>
          <textarea className="ml-edit" rows={2} maxLength={300} autoFocus value={note} onChange={(e) => setNote(e.target.value)}
            aria-label={t('superStage.member.learned.addNote')} data-testid="ml-note-input" />
          <div className="ml-acts">
            <button type="submit" className="mcb-link" disabled={w.busy || !note.trim()} data-testid="ml-note-save">{t('scorecard.save')}</button>
            <button type="button" className="ml-q" onClick={() => setOpen(false)}>{t('agents.identity.cancel')}</button>
          </div>
        </form>
      )}
      <WriteError error={w.error} />
    </div>
  );
}

/** "Today 19:33", "Yesterday 08:10", "25 Nov". */
export function whenWord(iso: string, locale: string, t: (k: string) => string, now: Date = new Date()): string {
  const day = runDay(iso, locale, t, now);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const recent = now.getTime() - d.getTime() < 2 * 86_400_000;
  return recent ? `${day} ${d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}` : day;
}
