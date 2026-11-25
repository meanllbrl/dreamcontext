/**
 * A page's property rows (knowledge-jakob S1, S5): Type (from frontmatter, read-only), Tags with
 * "+ Add" (the project's tags with page counts, "New" for a typed one; C4 PATCH), Edited (You or
 * Claude · relative time, C11). Names and tags are text nodes, never HTML (C8).
 */
import { useMemo, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useDismissOnOutside } from '../../lib/useDismissOnOutside';
import { tagHue } from '../../lib/tagColor';
import { tagCounts } from './knowledgeModel';

export interface PagePropsProps {
  type: string | undefined;
  tags: string[];
  allEntries: readonly { tags: string[] }[];
  edited: { by: 'you' | 'claude'; mtime: number } | null;
  readOnly: boolean;
  onTags: (next: string[]) => void;
}

const TAG_MAX = 60;

export function PageProps(p: PagePropsProps) {
  const { t, locale } = useI18n();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const popRef = useRef<HTMLDivElement | null>(null);
  useDismissOnOutside(adding, () => { setAdding(false); setQ(''); }, [popRef]);
  const counts = useMemo(() => tagCounts(p.allEntries), [p.allEntries]);
  const typed = q.trim().replace(/[\n,]/g, ' ').slice(0, TAG_MAX).trim();
  const shown = counts.filter((c) => !p.tags.includes(c.tag) && (!typed || c.tag.toLowerCase().includes(typed.toLowerCase())));
  const exists = counts.some((c) => c.tag.toLowerCase() === typed.toLowerCase()) || p.tags.some((x) => x.toLowerCase() === typed.toLowerCase());
  const add = (tag: string) => {
    if (!tag || p.tags.includes(tag)) return;
    p.onTags([...p.tags, tag]);
    setQ('');
    setAdding(false);
  };
  const typeLabel = p.type === 'feature' ? t('knowledge.type.feature') : p.type ? p.type[0].toUpperCase() + p.type.slice(1) : t('knowledge.type.note');

  return (
    <dl className="kp-props" data-testid="knowledge-props">
      <div className="kp-prop">
        <dt><TypeGlyph />{t('knowledge.prop.type')}</dt>
        <dd>{typeLabel}</dd>
      </div>
      <div className="kp-prop">
        <dt><TagGlyph />{t('knowledge.prop.tags')}</dt>
        <dd className="kp-tags">
          {p.tags.map((tag) => (
            <span key={tag} className="task-tag kp-tag" data-hue={tagHue(tag)}>
              {tag}
              <button type="button" className="kp-tag-x" aria-label={t('knowledge.removeTag').replace('{tag}', () => tag)}
                onClick={() => p.onTags(p.tags.filter((x) => x !== tag))}>×</button>
            </span>
          ))}
          <span className="kp-add-wrap">
            <button type="button" className="kp-add" data-testid="knowledge-add-tag" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
              + {t('knowledge.addTag')}
            </button>
            {adding && (
              <div className="kp-pop" ref={popRef} role="dialog" aria-label={t('knowledge.tagsInProject')} data-testid="knowledge-tag-pop">
                <input autoFocus className="kp-pop-input" value={q} maxLength={TAG_MAX} placeholder={t('knowledge.tagPlaceholder')}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const exact = shown.find((c) => c.tag.toLowerCase() === typed.toLowerCase());
                      add(exact?.tag ?? (typed || shown[0]?.tag || ''));
                    }
                    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAdding(false); setQ(''); }
                  }} />
                <p className="kp-pop-label">{t('knowledge.tagsInProject')}</p>
                <ul className="kp-pop-list">
                  {shown.map((c) => (
                    <li key={c.tag}>
                      <button type="button" className="kp-pop-row" onClick={() => add(c.tag)}>
                        <span className="task-tag" data-hue={tagHue(c.tag)}>{c.tag}</span>
                        <span className="kp-pop-count">{c.count}</span>
                      </button>
                    </li>
                  ))}
                  {typed && !exists && (
                    <li>
                      <button type="button" className="kp-pop-row" onClick={() => add(typed)}>
                        <span>{t('knowledge.newTag').replace('{tag}', () => typed)}</span>
                      </button>
                    </li>
                  )}
                </ul>
              </div>
            )}
          </span>
        </dd>
      </div>
      {p.edited && (
        <div className="kp-prop">
          <dt><ClockGlyph />{t('knowledge.prop.edited')}</dt>
          <dd className="kp-edited" data-testid="knowledge-edited" data-by={p.edited.by}>
            <span className="kp-who" data-by={p.edited.by} aria-hidden>{p.edited.by === 'you' ? '●' : '✦'}</span>
            <span>{p.edited.by === 'you' ? t('knowledge.you') : t('knowledge.claude')}</span>
            <span className="kp-when">· {relative(p.edited.mtime, locale)}</span>
          </dd>
        </div>
      )}
    </dl>
  );
}

function relative(ms: number, locale: string): string {
  const s = Math.round((ms - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(0, 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 7 * 86400) return rtf.format(Math.round(s / 86400), 'day');
  if (abs < 35 * 86400) return rtf.format(Math.round(s / (7 * 86400)), 'week');
  return rtf.format(Math.round(s / (30 * 86400)), 'month');
}

function TypeGlyph() {
  return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden><path d="M3 3.5h10M8 3.5v9.5" /></svg>;
}
function TagGlyph() {
  return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><path d="M2.5 2.5h5.2l6 6-5.2 5.2-6-6Z" /><circle cx="5.3" cy="5.3" r="0.9" /></svg>;
}
function ClockGlyph() {
  return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></svg>;
}
