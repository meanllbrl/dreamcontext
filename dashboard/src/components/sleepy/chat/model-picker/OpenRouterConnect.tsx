/**
 * The OpenRouter rail's two inner panels (plan openrouter-modeller D6, approved drawing
 * picker-draft-a.html, states 2 and 3):
 *  - "Connect a model": a search over OpenRouter's live list; each row has its date, context and
 *    price, and Connect. A model that cannot use tools is greyed with the reason (it cannot work in
 *    a chat here). Connecting refreshes the runtime tools, so the rail lists it at once.
 *  - No key yet: one inline key field; the key is kept on this Mac (the voice key, one source).
 * Codex is never named here: OpenRouter models run on it, the person never needs to know.
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../../../context/VaultContext';
import { notifyDictationChanged } from '../../../../lib/voice/useDictationReady';

export interface OpenRouterSearchRow {
  id: string;
  name: string;
  contextLength: number | null;
  priceIn: number | null;
  priceOut: number | null;
  created: number | null;
  tools: boolean;
  connected: boolean;
}
interface SearchReply { models: OpenRouterSearchRow[]; total: number; fetchedAt: number | null; stale: boolean; available: boolean }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Dec 14 · 1M context · $0.03 in · $0.60 out per 1M tokens": what tells two versions apart. */
export function openRouterRowLine(m: Pick<OpenRouterSearchRow, 'created' | 'contextLength' | 'priceIn' | 'priceOut'>): string {
  const parts: string[] = [];
  if (m.created) {
    const d = new Date(m.created * 1000);
    parts.push(`${MONTHS[d.getMonth()]} ${d.getDate()}`);
  }
  if (m.contextLength) {
    const c = m.contextLength;
    parts.push(`${c >= 1_000_000 ? `${+(c / 1_000_000).toFixed(1)}M` : `${Math.round(c / 1000)}K`} context`);
  }
  const usd = (n: number): string => `$${n < 0.01 && n > 0 ? n.toFixed(3) : n.toFixed(2)}`;
  if (m.priceIn != null && m.priceOut != null) {
    parts.push(m.priceIn === 0 && m.priceOut === 0 ? 'Free' : `${usd(m.priceIn)} in · ${usd(m.priceOut)} out per 1M tokens`);
  }
  return parts.join(' · ');
}

const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** The connect search. `onBack` goes back to the rail's list (also after a connect). */
export function OpenRouterConnect({ onBack }: { onBack: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  // A short wait between keys: the list is searched on the server, never per keystroke.
  useEffect(() => {
    const id = setTimeout(() => setQ(query.trim()), 250);
    return () => clearTimeout(id);
  }, [query]);
  const found = useQuery({
    queryKey: ['openrouter-models', q],
    queryFn: () => api.get<SearchReply>(`/openrouter/models?q=${encodeURIComponent(q)}`),
    staleTime: 60_000,
    retry: false,
  });

  const connect = async (m: OpenRouterSearchRow): Promise<void> => {
    setBusy(m.id);
    setError('');
    try {
      await api.post('/openrouter/connected', { id: m.id });
      await qc.invalidateQueries({ queryKey: ['agent-runtime-tools'] });
      await qc.invalidateQueries({ queryKey: ['openrouter-models'] });
      onBack();
    } catch {
      setError(`Could not connect ${m.name}. Try again in a moment.`);
    } finally {
      setBusy('');
    }
  };

  const rows = found.data?.models ?? [];
  return (
    <div className="mp-or" data-testid="openrouter-connect">
      <button type="button" className="mp-link mp-link--quiet mp-or-back" onClick={onBack}>‹ OpenRouter models</button>
      <label className="mp-search">
        <svg className="mp-search-icon" viewBox="0 0 16 16" aria-hidden><circle cx="7" cy="7" r="4.5" /><line x1="10.4" y1="10.4" x2="14" y2="14" /></svg>
        <input type="text" placeholder="Search OpenRouter models..." value={query} aria-label="Search OpenRouter models" onChange={(e) => setQuery(e.target.value)} autoFocus />
      </label>
      <div className="mp-list">
        {found.isError && <p className="mp-note mp-note--warn">OpenRouter's list could not be read. Try again in a moment.</p>}
        {found.data && !found.data.available && <p className="mp-note mp-note--warn">OpenRouter's list could not be read. Try again in a moment.</p>}
        {found.data?.available && rows.length === 0 && <p className="mp-note">No OpenRouter model matches “{q}”.</p>}
        {rows.map((m) => (
          <div key={m.id} className={`mp-or-row${m.tools ? '' : ' is-off'}`} data-testid="openrouter-row" data-id={m.id}>
            <div className="mp-or-text">
              <div className="mp-or-name">{m.name}</div>
              <div className="mp-or-line">{m.tools ? openRouterRowLine(m) : "Can't use tools, so it can't work in a chat here"}</div>
            </div>
            {m.tools && (m.connected
              ? <span className="mp-or-done">Connected</span>
              : <button type="button" className="mp-or-connect" disabled={!!busy} onClick={() => void connect(m)}>{busy === m.id ? 'Connecting…' : 'Connect'}</button>)}
          </div>
        ))}
      </div>
      {error && <p className="mp-note mp-note--warn" role="alert">{error}</p>}
      {found.data?.available && found.data.fetchedAt && (
        <div className="mp-or-foot">{found.data.total} models on OpenRouter · checked {hhmm(found.data.fetchedAt)}</div>
      )}
    </div>
  );
}

/** No key on this Mac yet: the inline key field (drawing state 3). `replace`: the "Key ›" panel,
 *  a new key over the saved one (no warning line). */
export function OpenRouterKeyField({ replace = false }: { replace?: boolean }) {
  const qc = useQueryClient();
  const api = useApi();
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async (): Promise<void> => {
    const v = key.trim();
    if (!v) return;
    setSaving(true);
    setError('');
    try {
      await api.put('/agent/voice/config', { openRouterKey: v });
      setKey('');
      // The same key powers dictation: its readiness is read again too.
      notifyDictationChanged();
      await qc.invalidateQueries({ queryKey: ['agent-runtime-tools'] });
    } catch {
      setError('The key could not be saved. Try again.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mp-or mp-or-key" data-testid="openrouter-key">
      {!replace && <p className="mp-note mp-note--warn">OpenRouter needs your key to run its models</p>}
      <label className="mp-or-label" htmlFor="mp-or-key-input">{replace ? 'New OpenRouter key' : 'OpenRouter key'}</label>
      <div className="mp-or-keyrow">
        <input
          id="mp-or-key-input"
          type="password"
          autoComplete="off"
          placeholder="sk-or-…"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }}
        />
        <button type="button" className="mp-or-connect" disabled={saving || !key.trim()} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
      {error && <p className="mp-note mp-note--warn" role="alert">{error}</p>}
      <p className="mp-or-line">Kept on this Mac only. Voice replies use the same key.</p>
    </div>
  );
}
