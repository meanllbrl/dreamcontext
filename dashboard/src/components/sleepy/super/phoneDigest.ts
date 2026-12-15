import type { SuperDigestWire, SuperState } from '../../../lib/superTypes';
import type { JobLook, NotepadQueueItem } from './superHandover';
import type { SuperEventContext } from './superJobsStore';

/**
 * The phone's reading of the Mac's `super_digest` (moved from PhoneAgenda.tsx when the agenda
 * chip left the phone, plan pwa-liquid-glass D22). The phone has no super record: its chat folds
 * event turns with {@link phoneEventContext}, and a waiting row's thread key reads the same
 * sources as the desktop's through {@link digestToNotepadInput}.
 */

/** The digest as the desktop notepad's input. Pure: `text` is the item's `ownerText`, a name is
 *  the Mac's job card title (the short session id when the digest names none). */
export function digestToNotepadInput(d: SuperDigestWire, superTitle: string): { state: Pick<SuperState, 'pad' | 'owed'> & Partial<Pick<SuperState, 'later'>> & { queue: NotepadQueueItem[] }; look: JobLook } {
  // What a newer Mac adds to a waiting row (contracts-w5b): the owner wait kind of an `owner`
  // item or its member mirror (a refused command says where it can be allowed), a routine's slug,
  // an own item, and the member's or routine's title. Read structurally: an older digest has none.
  type Row = (typeof d.waiting)[number] & { wait?: unknown; routine?: unknown; own?: unknown; title?: unknown };
  const memberTitles = new Map<string, string>();
  const routineTitles = new Map<string, string>();
  const queue: NotepadQueueItem[] = d.waiting.map((w): NotepadQueueItem => {
    const extra = w as Row;
    const raw = typeof extra.wait === 'string' ? extra.wait : (extra.wait as { kind?: unknown } | undefined)?.kind;
    const waitKind = raw === 'refusal' || raw === 'stalled' ? raw : null;
    const routine = typeof extra.routine === 'string' && extra.routine ? extra.routine : null;
    const title = typeof extra.title === 'string' ? extra.title.trim() : '';
    if (title && routine) routineTitles.set(routine, title);
    else if (title && w.member && w.kind === 'member') memberTitles.set(w.member, title);
    return {
      id: w.id, kind: w.kind, state: w.state, createdAt: w.createdAt, sessionId: w.sessionId,
      ...(w.text ? { ownerText: w.text } : {}),
      ...(w.member ? { member: w.member } : {}),
      ...(w.of ? { of: w.of } : {}),
      ...(waitKind ? { wait: { kind: waitKind, id: w.id } } : {}),
      ...(routine ? { routine } : {}),
      ...(extra.own === true ? { own: true as const } : {}),
      // A row's thread key reads these (ajanda-filtre C5): typed flags, never a placeholder handle.
      ...(w.direct === true ? { direct: true as const } : {}),
      ...(w.hasCard === true ? { hasCard: true as const } : {}),
      ...(w.team === true ? { teamItem: true as const } : {}),
    };
  });
  return {
    // What the Super left unanswered: drawn, never dropped here (the drop door is the Mac's only).
    state: { queue, pad: d.pad, ...(d.owed?.length ? { owed: d.owed } : {}), ...(d.later?.length ? { later: d.later.map((e) => ({ key: e.key, until: e.until, at: 0 })) } : {}) },
    look: {
      live: () => null,
      titleFor: (c) => d.names[c] ?? c.slice(0, 8),
      nameFor: (c) => d.names[c] ?? '',
      // A member or a routine row is named by its title on the Mac, else its slug.
      memberTitleFor: (slug) => memberTitles.get(slug) ?? '',
      routineTitleFor: (slug) => routineTitles.get(slug) ?? '',
      superTitle,
    },
  };
}

/** What the phone's chat folds its event turns with, from the digest (the stage's own context
 *  comes from the record), and the key it is published under: only the batches and the names
 *  the lines read, so a new note never re-renders the transcript, and a new batch or child name
 *  always does. */
export function phoneEventContext(d: SuperDigestWire): { ctx: SuperEventContext; key: string } {
  return {
    // An unnamed child (dropped from the record, past the digest's cap) reads as the desktop's
    // short id, never the whole session id.
    ctx: { ownerBatches: d.ownerBatches, titleFor: (c) => d.names[c] ?? c.slice(0, 8) },
    key: `${d.ownerBatches.join(',')}\u0002${JSON.stringify(d.names)}`,
  };
}
