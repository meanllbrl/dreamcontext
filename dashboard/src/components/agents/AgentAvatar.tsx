import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { QueryClientContext, type QueryClient } from '@tanstack/react-query';
import { agentPhotoUrl, automationPhotoUrl } from '../../api/client';
import { useVault } from '../../context/VaultContext';
import type { AgentFace } from '../../../../src/lib/agents/figure.js';
import { AgentFigure } from './AgentFigure';
import { usePhotoEpoch } from './photoEpoch';
import './AgentAvatar.css';

/**
 * Up to two initials from an agent's name — the fallback EVERY missing,
 * refused or broken photo lands on.
 *
 * Deliberately never empty: a name of only punctuation or emoji yields `?`
 * rather than a blank square, because an agent you cannot point at is worse
 * than one with a boring monogram.
 */
export function initialsFor(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  const letters = words
    .map((w) => Array.from(w).find((ch) => /\p{L}|\p{N}/u.test(ch)) ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('');
  return (letters || '?').toUpperCase();
}

/**
 * An agent's face: its photo when one resolves, its FIGURE otherwise (AgentFigure: the stamped
 * `face`, else the bare hash of its slug). The initials above stay for surfaces with no slug.
 *
 * `hasPhoto` comes from the server, which has already checked the file is
 * inside the photos directory and exists — but the `<img>` is STILL allowed to
 * fail into initials (`onError`), because a photo can be deleted between the
 * list response and the image request, and a broken-image glyph on a person's
 * face is the worst possible way to find that out.
 *
 * `version` busts the browser cache. A photo is replaced in place at a stable
 * URL, so without it an owner uploads a new picture and keeps seeing the old. Leave it out
 * unless the photo itself changed: every distinct value is a separate download of the file, so a
 * per-message value (a run id) re-fetched the same face for every message. Without one the face
 * reads the window's upload epoch (`photoEpoch.ts`).
 *
 * `of` says which route the slug names: `'automation'` (the default, every existing caller) reads
 * `/api/automations/:slug/photo`, `'agent'` reads `/api/agents/:slug/photo`. An agent you only
 * call has no automation file of its own slug, so the Agents page, the pickers and a task's
 * agent face pass `of="agent"`.
 *
 * `vault` names the project the photo is read from, for a face drawn OUTSIDE any project's
 * provider (the window's drawer lists every project): there `useVault()` is null, the request
 * carries no `?vault=`, and the server answers for the root it was started in, a 404 for any
 * other project's member (owner 2026-11-05). Inside a provider, leave it out.
 */
export function AgentAvatar({
  slug,
  title: _title,
  hasPhoto,
  size = 40,
  version,
  of = 'automation',
  face,
  vault: vaultOverride,
}: {
  slug: string;
  title: string;
  hasPhoto: boolean;
  /** Rendered edge length in px. The card uses 40, the dialog 56, the
   *  popover 44 — the radius scales with it so a big one never reads as a
   *  different shape from a small one. */
  size?: number;
  version?: string | number;
  of?: 'agent' | 'automation';
  /** Its stamped figure; absent draws the bare hash of `slug`. */
  face?: AgentFace | null;
  /** The project to read the photo from when this face sits outside that project's provider. */
  vault?: string | null;
}) {
  const ctx = useVault();
  const vault = vaultOverride ?? ctx.vault;
  const [failed, setFailed] = useState(false);
  // A new or restored photo gets a fresh try: a face that failed once must not stay on its figure.
  const [seen, setSeen] = useState(hasPhoto);
  if (seen !== hasPhoto) { setSeen(hasPhoto); setFailed(false); }
  // No version of its own: the window's upload epoch (0 = the bare URL, shared by every face).
  const epoch = usePhotoEpoch();
  const v = version ?? (epoch || undefined);
  // The stamped face, when the caller did not pass one: read from the agents/automations lists
  // already in the query cache (no fetch of its own; outside a query client, the bare hash).
  const qc = useContext(QueryClientContext);
  const stamped = face ?? cachedFace(qc, slug, of);
  const style = {
    width: size,
    height: size,
    borderRadius: Math.round(size / 3.5),
    fontSize: Math.max(10, Math.round(size * 0.38)),
  };

  const src = hasPhoto && !failed ? (of === 'agent' ? agentPhotoUrl(vault, slug, v) : automationPhotoUrl(vault, slug, v)) : null;
  // A photo still on its way shows the figure, never a blank grey square (owner 2026-11-29: a
  // member's photo that did not arrive looked like a page stuck loading). One already in the
  // browser's cache is marked before the first paint, so a known face never flashes its figure.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (src && img?.complete && img.naturalWidth > 0) setLoadedSrc(src);
  }, [src]);
  const loaded = src !== null && loadedSrc === src;

  if (!src) {
    // Decoration: the agent's name is always written beside its face.
    return (
      <span className="agent-av agent-av--figure" style={style} aria-hidden="true">
        <AgentFigure slug={slug} face={stamped} size={size} />
      </span>
    );
  }
  return (
    <span className={loaded ? 'agent-av' : 'agent-av agent-av--figure agent-av--loading'} style={style} data-photo={loaded ? 'shown' : 'loading'}>
      {!loaded && <AgentFigure slug={slug} face={stamped} size={size} />}
      <img
        ref={imgRef}
        src={src}
        alt=""
        onLoad={() => setLoadedSrc(src)}
        onError={() => setFailed(true)}
      />
    </span>
  );
}

type FaceRow = { slug: string; face?: AgentFace };

/** A face from the lists the page already holds: an agent's for `of="agent"`, else the
 *  automation's (whose call-target rows are the agents themselves), else the agent of that slug. */
function cachedFace(qc: QueryClient | undefined, slug: string, of: 'agent' | 'automation'): AgentFace | null {
  if (!qc || !slug) return null;
  const find = (key: string): AgentFace | null =>
    (qc.getQueryData<FaceRow[]>([key]) ?? []).find((r) => r.slug === slug)?.face ?? null;
  return of === 'agent' ? find('agents') : find('automations') ?? find('agents');
}
