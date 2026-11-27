import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

/**
 * "Adın ne?" (wb-paylasim-yetki D2, frame g-name): asked once per guest session, at the first
 * write. The name is a label for this link only; the server keeps it on the session and adds
 * "(misafir)" wherever it shows it. 1-40 characters; the server has the last word.
 */
export const NAME_MAX = 40;

export function NamePrompt({ onSubmit, onCancel, error, initial = '' }: {
  onSubmit: (name: string) => Promise<void> | void;
  /** Esc: the guest backs out (a comment waiting on the name is not sent). */
  onCancel?: () => void;
  error: string | null;
  /** The name this guest gave on this link's origin before (tahta-uyku-kopya D17): one press to go on. */
  initial?: string;
}): ReactNode {
  const [name, setName] = useState(() => initial.slice(0, NAME_MAX));
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const trimmed = name.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    try { await onSubmit(trimmed); } finally { setBusy(false); }
  };

  return (
    <div className="sv-dim" role="presentation">
      <form className="sv-modal" role="dialog" aria-modal="true" aria-labelledby="sv-name-title" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape' && onCancel) { e.preventDefault(); e.stopPropagation(); onCancel(); } }}>
        <h2 id="sv-name-title">Adın ne?</h2>
        <p className="sv-muted">Yorumlarında ve değişikliklerinde görünecek. Yalnız bu link için.</p>
        <input
          ref={input}
          className="sv-field"
          value={name}
          maxLength={NAME_MAX}
          autoComplete="given-name"
          aria-label="Adın"
          aria-invalid={error ? true : undefined}
          onChange={(e) => setName(e.target.value)}
        />
        {error ? <p className="sv-error" role="alert">{error}</p> : null}
        <button type="submit" className="sv-btn-primary" disabled={!trimmed || busy}>Devam</button>
        <p className="sv-en" lang="en">Your name shows on your comments and changes, for this link only.</p>
      </form>
    </div>
  );
}
