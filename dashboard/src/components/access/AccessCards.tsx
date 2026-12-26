import { useState, type FormEvent } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useApi } from '../../context/VaultContext';
import { RequestError } from '../../api/client';
import { failureText } from '../../lib/failureText';
import { accessRoutes, useInvalidateAccess, type AccessCardView, type CardChoice, type GrantId } from '../../api/access';
import { andList } from '../../lib/andList';
import './access.css';

/**
 * The Mac copy of the access and draft cards (slack-izin-profili C4, approved drawing A), in the
 * Super's Waiting on you. The same card sits in the owner's Telegram: the first answer wins and
 * closes the other. Answering goes with the owner key; nothing else (phone page, queue, dismiss)
 * answers it. A person's words and a draft are shown as text, never as markup.
 *
 * A card grants or refuses DOMAINS (plans izin-domain D7, D8 and izin-genis C3): its labels and
 * descriptions are built here in the app's language from the card's two lists (what its Always
 * grants, what its Never refuses), never from the server's Telegram (Turkish) labels.
 */
/** "Prices, funnel metrics" → "prices, funnel metrics" (acronyms such as LTV stay as written). */
const lowerFirst = (s: string): string => s.charAt(0).toLocaleLowerCase() + s.slice(1);

export function AccessCards({ cards }: { cards: readonly AccessCardView[] }) {
  if (!cards.length) return null;
  return (
    <ul className="acc-cards" data-testid="acc-cards">
      {cards.map((c) => <li key={c.id} className="acc-card" data-testid={`acc-card-${c.id}`}><AccessCardBody card={c} /></li>)}
    </ul>
  );
}

/** A choice's label on a request or draft card: the app's own words (English UI), never the
 *  server's Telegram label (onay-paneli D9). An unknown choice keeps the server's. */
const CHOICE_KEYS: Partial<Record<string, string>> = {
  send: 'access.choice.send', drop: 'access.choice.drop', cancel: 'access.choice.cancel', approve: 'access.choice.approve', reject: 'access.choice.reject',
};

/**
 * A card as one row of "Waiting for you" (onay-paneli D9): the person's name, then what it is,
 * where, and in a few words what waits. The whole card is the row's Review (`AccessCardBody`).
 */
export function accessRowMeta(card: AccessCardView, t: (k: string) => string): string[] {
  const where = `${t(`access.carrier.${card.carrier}`)} ${card.roomTitle}`;
  if (card.card === 'request') return [t('access.card.request'), where, card.summary ?? ''];
  if (card.card === 'draft') return [t('access.card.draft'), where, card.words[0] ?? ''];
  const names = card.about.map((id) => t(`access.domain.${id}.name`)).join(' + ');
  return [t('super.waiting.kind.access'), where, card.isNew ? t('access.card.firstTime') : '', names, card.words[card.words.length - 1] ?? ''];
}

/** The card's whole body: the words, the domain or the draft, the choices, the typed rule. */
export function AccessCardBody({ card, row = false }: { card: AccessCardView; row?: boolean }) {
  const { t, locale } = useI18n();
  const api = useApi();
  const invalidate = useInvalidateAccess();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const first = card.personLabel.split(/\s+/)[0] || card.personLabel;
  const where = `${card.roomTitle} (${t(`access.carrier.${card.carrier}`)})`;

  const answer = async (choice: CardChoice, typed?: string) => {
    setBusy(true);
    setError(null);
    try {
      await accessRoutes(api).answer(card, choice, typed);
      // Busy until the refetch has taken the answered card away: no second choice in between.
      await invalidate();
    } catch (e) {
      setError(failureText(e, t, t('access.error.save')));
      if (e instanceof RequestError && e.status === 409) await invalidate();
    } finally {
      setBusy(false);
    }
  };
  const submitTyped = (e: FormEvent) => { e.preventDefault(); if (text.trim()) void answer('typed', text.trim()); };
  const { grants, refuses, about } = card;
  const namesOf = (ids: readonly GrantId[]) => ids.map((id) => t(`access.domain.${id}.name`)).join(' + ');
  /** "revenue and spend": one domain in its own words, several by their short names. */
  const inWords = (ids: readonly GrantId[], one: 'what' | 'short') => andList(ids.map((id) => t(`access.domain.${id}.${ids.length === 1 ? one : 'short'}`)), locale);
  const access = card.card === 'access';
  const draft = card.card === 'draft';
  const label = (c: { choice: CardChoice; label: string }): string => {
    // A request card's standing yes, the same option a Telegram copy carries ("Hep yap").
    if (card.card === 'request' && c.choice === 'always') return t('access.choice.alwaysDo').replace('{domain}', namesOf(grants));
    if (draft && c.choice === 'always') return t('access.choice.sendAlways').replace('{domain}', namesOf(grants));
    if (draft && c.choice === 'deny') return t('access.choice.neverShare').replace('{domain}', namesOf(refuses));
    if (!access) {
      const key = CHOICE_KEYS[c.choice];
      if (!key) return c.label;
      const said = t(key);
      return said !== key ? said : c.label;
    }
    if (c.choice === 'always') return t('access.choice.always').replace('{domain}', namesOf(grants));
    if (c.choice === 'deny') return card.isNew ? t('access.choice.deny.new') : refuses.length ? t('access.choice.deny.known').replace('{domain}', namesOf(refuses)) : t('access.choice.deny.plain');
    if (c.choice === 'once' && card.job) return t('access.choice.onceJob');
    if (c.choice === 'once' || c.choice === 'typed') return t(`access.choice.${c.choice}`);
    return c.label;
  };
  /** The yes that covers the job says so, and names exactly what still asks for this person. */
  const jobDesc = (job: NonNullable<AccessCardView['job']>): string => {
    const names = inWords(job.names, 'short');
    const still = job.kind === 'adds' || !names ? '' : t(job.names.length > 1 ? 'access.card.job.still.many' : 'access.card.job.still.one').replace('{what}', names);
    return t(`access.card.job.${job.kind}`).replace('{name}', first).replace('{still}', still).replace('{what}', names);
  };
  const desc = (c: CardChoice): string => {
    if (card.job && c === (draft ? 'send' : access ? 'once' : 'approve')) return jobDesc(card.job);
    if (c === 'deny' && draft) return t(refuses.length === 1 ? 'access.card.never.one' : 'access.card.never.many').replace('{name}', first);
    if (c === 'deny') {
      if (card.isNew) return t('access.card.deny.new').replace('{name}', first);
      return refuses.length ? t('access.card.deny.domain').replace('{name}', first).replace('{what}', inWords(refuses, 'short')) : t('access.card.deny.plain');
    }
    if (c === 'always') {
      const request = card.card === 'request';
      const domains = grants.filter((id) => id !== 'files' && id !== 'all');
      const said: string[] = [];
      if (grants.includes('all')) said.push(t(request ? 'access.card.always.allRequests' : 'access.card.always.all'));
      else if (domains.length) said.push(t(request ? 'access.card.always.request' : 'access.card.always.domain').replace('{what}', inWords(domains, request ? 'short' : 'what')));
      // A Data grant leaves its sub-domains asking unless the card grants them too (D2).
      if (domains.includes('data') && !domains.includes('data.revenue') && !domains.includes('data.spend') && !request) said.push(t('access.card.always.subs'));
      if (grants.includes('files')) said.push(t('access.card.always.files'));
      return said.join(' ').split('{name}').join(first);
    }
    return t(`access.card.${c}`).replace('{name}', first);
  };

  // Under the words of a question or a request; under the text of a draft, beside why it stopped.
  const domainLine = about.length > 0 && (
    <p className="acc-card-topic" data-testid="acc-card-domain">
      {t('access.card.domain')} <b className="acc-card-domain">{namesOf(about)}</b>
      {/* The wide choice's own description speaks of the rows of the person page. */}
      {about.filter((id) => id !== 'all').map((id) => ` · ${lowerFirst(t(`access.domain.${id}.desc`))}`).join('')}
    </p>
  );

  return (
    <>
      {!row && <p className="acc-card-who">
        {card.card === 'draft' ? `${t('access.card.draft')} · ${card.personLabel}` : card.card === 'request' ? `${t('access.card.request')} · ${card.personLabel}` : card.personLabel}
        <span>{` · ${where}${card.isNew && card.card === 'access' ? ` · ${t('access.card.firstTime')}` : ''}`}</span>
      </p>}
      {card.words.length > 0 && <p className="acc-card-words">{card.words.join('\n')}</p>}
      {!draft && domainLine}
      {card.card === 'request' && card.summary && <p className="acc-card-draft" data-testid="acc-card-summary">{card.summary}</p>}
      {card.card === 'draft' && (
        <>
          <p className="acc-card-draft" data-testid="acc-card-draft">{card.draft ?? ''}</p>
          {card.voice && <p className="acc-card-topic">{t('access.card.voice').replace('{text}', card.voice)}</p>}
          {card.files?.length ? <p className="acc-card-topic">{t('access.card.files').replace('{files}', card.files.join(', '))}</p> : null}
          {domainLine}
          {(card.why || !about.length) && <p className="acc-card-why" data-testid="acc-card-why">{card.why || t('access.card.why.none')}</p>}
        </>
      )}
      {typing ? (
        <form className="acc-add" onSubmit={submitTyped}>
          <label className="acc-field-label" htmlFor={`acc-typed-${card.id}`}>{t('access.card.typedLabel').replace('{name}', first)}</label>
          <input id={`acc-typed-${card.id}`} className="acc-input" value={text} maxLength={300} autoFocus onChange={(e) => setText(e.target.value)} placeholder={t('access.add.grantPh')} />
          <div className="acc-actions">
            <button type="button" className="acc-btn" onClick={() => setTyping(false)}>{t('access.cancel')}</button>
            <button type="submit" className="acc-btn acc-btn--primary" disabled={busy || !text.trim()}>{t('access.save')}</button>
          </div>
        </form>
      ) : (
        <div className="acc-choices" role="group" aria-label={t('access.card.choose')}>
          {card.choices.map((c) => (
            <button key={c.choice} type="button" className="acc-choice" disabled={busy}
              onClick={() => (c.choice === 'typed' ? setTyping(true) : void answer(c.choice))} data-testid={`acc-choice-${c.choice}`}>
              <span className="acc-choice-label">{label(c)}</span>
              <span className="acc-choice-desc">{desc(c.choice)}</span>
            </button>
          ))}
        </div>
      )}
      {error && <p className="acc-error" role="alert">{error}</p>}
      {card.phone && <p className="acc-card-foot">{t('access.card.foot')}</p>}
    </>
  );
}
