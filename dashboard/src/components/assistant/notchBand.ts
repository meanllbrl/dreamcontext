/**
 * THE NOTCH SPEAKS LIKE THE DYNAMIC ISLAND (owner chose "A: soru kartı", 2026-11-27; plan
 * centik-soru-dynamic r3). Every state that says something reads the same way: WHO + WHAT +
 * WHERE + one action.
 *
 * - Row 1 is the camera row: left wing = the asker's face + a short name, right wing = the one
 *   action (or a permission's tool). The middle column IS the camera housing: nothing paints
 *   under it, and both wings are equally wide, so the island stays centred on the camera.
 * - Under it the WHAT (the question, the command, the chat's title), up to two lines, an
 *   ellipsis only after the last one; then the WHERE, small and grey (project · time).
 * - A card is ALWAYS `CARD_W` wide whatever its text: text wraps, it never widens the island.
 *   The r4 band that stretched to 560 px and cut the project name is gone.
 *
 * A few states have nothing to say beyond one line (an account limit, the Assistant thinking,
 * an app's notice, an automation starting): they stay a one-row BAND, symmetric, at most the
 * card's width. The hover list (`summary`) is not a notification and stays a list.
 *
 * Pure: no DOM, no React. NotchPeek.tsx draws the spec, Notch.tsx seats the window to it.
 */
import type { PeekItem } from './NotchPeek';
import { CHAT_ASKER, COMPACT_EAR_W, handoffPhase, type Asker, type AutomationPost } from './notchModel';

/** Every card's width (housing 200 + two 120 px wings), never relative to the window or its text. */
export const CARD_W = 440;
/** A one-row band is symmetric and never wider than a card. */
export const BAND_MAX_W = CARD_W;
/** The hover list's width (a short sentence plus two buttons, never the whole open panel). */
export const LIST_W = 460;
/** The camera gap of a shape drawn without a camera housing (an external display). */
export const NO_HOUSING_GAP = 24;

/** The folded compact's width: the housing plus a 44 px wing each side. */
export function compactWidth(housing: number): number {
  return housing + 2 * COMPACT_EAR_W;
}

export type PeekShape = 'card' | 'band' | 'list';
export type BandTone = 'neutral' | 'ok' | 'fail' | 'ask' | 'warn';
/** The one-row band's mark: ! account, the app's own icon, or none. */
export type BandMark = 'warn' | 'app' | null;
/** What the right wing (or a permission's bottom row) offers. */
export type BandAction = 'open' | 'answer' | 'retry' | 'allow-deny' | null;

/** A face never draws empty: every kind falls back to an initial disc. */
export type FaceSpec =
  /** A project's face: its logo, else the initial of the project. */
  | { kind: 'project'; vault: string; logo: boolean; logoStamp?: number }
  /** An AI Team member's photo (`/api/agents/:slug/photo`), else its figure. */
  | { kind: 'member'; vault: string; slug: string; title: string; hasPhoto: boolean }
  /** An automation's avatar (`/api/automations/:slug/photo`), else its initial. */
  | { kind: 'automation'; vault: string; slug: string; title: string; hasPhoto: boolean };

export interface CardSpec {
  tone: BandTone;
  who: {
    face: FaceSpec;
    /** The short name in the wing; `nameKey` instead when it is a word of the UI ("Otomasyon"). */
    name?: string;
    nameKey?: string;
    /** ✓ done / ✕ stopped, on the face's corner. */
    badge?: 'ok' | 'fail';
    /** The pink ring of an ask. */
    ring?: boolean;
  };
  /** A permission's tool, in the right wing instead of a button (its buttons go to the bottom row). */
  tool?: string;
  /** The WHAT: free text (the question, the command, a title) or a UI phrase with a name. */
  what: { text: string } | { key: string; name: string };
  whatLines: 1 | 2;
  mono?: boolean;
  /** The WHERE line: the project, an optional verb ("bitti"), the time it happened. */
  where: { vault: string; verbKey?: string; since?: number };
  action: BandAction;
}

export interface BandSpec {
  tone: BandTone;
  mark: BandMark;
  /** i18n key of the title; `{name}` is replaced by `name`. */
  titleKey: string;
  name: string;
  /** Free text for the title instead of a key (the account line, a progress sentence). */
  text?: string;
  action: BandAction;
}

/** Every notification is a card, a few one-liners a band; only the hover list is a list. */
export function peekShape(item: PeekItem): PeekShape {
  if (item.kind === 'summary') return 'list';
  return cardSpec(item) ? 'card' : 'band';
}

/** A run that stopped: failed, or ran out of time. */
export function postFailed(post: Pick<AutomationPost, 'status'>): boolean {
  return post.status === 'failed' || post.status === 'timeout';
}

/** A project's logo flags, from the glance rows (`logosOf`); absent = the initial disc. */
export type LogoMap = ReadonlyMap<string, { logo: boolean; logoStamp?: number }>;

/** Each project's logo flags as its ask rows carry them, for the cards that have no asker. */
export function logosOf(chats: ReadonlyArray<{ vault: string; asker?: Asker }>): Map<string, { logo: boolean; logoStamp?: number }> {
  const out = new Map<string, { logo: boolean; logoStamp?: number }>();
  for (const c of chats) {
    const a = c.asker;
    if (!a || a.kind === 'member' || out.has(c.vault)) continue;
    out.set(c.vault, { logo: a.logo === true, ...(a.logoStamp ? { logoStamp: a.logoStamp } : {}) });
  }
  return out;
}

/**
 * A project's face. Only ask rows carry the logo flag, and a finished chat was never asking, so a
 * vault the map does not name still TRIES its logo (a project without one answers 404 and the
 * face falls to the disc): the same project wears the same face in every state.
 */
function projectFace(vault: string, logos?: LogoMap): FaceSpec {
  const l = logos?.get(vault);
  return { kind: 'project', vault, logo: l ? l.logo === true : true, ...(l?.logoStamp ? { logoStamp: l.logoStamp } : {}) };
}

/** The face and short name of an asker (Decision 3): the member's own, else the project's. */
export function askerWho(vault: string, asker: Asker | undefined): Pick<CardSpec['who'], 'face' | 'name'> {
  const a = asker ?? CHAT_ASKER;
  if (a.kind === 'member' && a.slug) {
    return { face: { kind: 'member', vault, slug: a.slug, title: a.name, hasPhoto: a.hasPhoto === true }, name: a.name };
  }
  return {
    face: { kind: 'project', vault, logo: a.logo === true, ...(a.logoStamp ? { logoStamp: a.logoStamp } : {}) },
    name: a.name || (a.kind === 'super' ? 'Super' : 'Claude'),
  };
}

const postSince = (p: AutomationPost): number | undefined => {
  const t = Date.parse(p.at);
  return Number.isFinite(t) ? t : undefined;
};

/**
 * The card for a peek (Decision 4), or null for a one-row band and for the hover list.
 * A stopped run offers Retry only when it was NOT answering the owner's own message: re-running
 * it would start the scheduled prompt, not his message, so such a run offers Open instead.
 */
export function cardSpec(item: PeekItem, logos?: LogoMap): CardSpec | null {
  switch (item.kind) {
    case 'question': {
      const c = item.chat;
      // Empty WHAT (a Super ask with no text): the chat's title, else "soru soruyor". Never empty.
      const text = c.ask?.text?.trim() || c.title?.trim() || '';
      return {
        tone: 'ask',
        who: { ...askerWho(c.vault, c.asker), ring: true },
        what: text ? { text } : { key: 'notch.card.asks', name: '' },
        whatLines: 2,
        where: { vault: c.vault, since: c.since },
        action: 'answer',
      };
    }
    case 'permission': {
      const c = item.chat;
      const tool = c.ask?.tool ?? '';
      const command = c.ask?.text?.trim() ?? '';
      const text = command || tool;
      return {
        tone: 'ask',
        who: { ...askerWho(c.vault, c.asker), ring: true },
        // A tool that sends no command is the WHAT itself: never say its name twice.
        ...(command ? { tool } : {}),
        what: text ? { text } : { key: 'notch.card.wantsPermission', name: '' },
        whatLines: 2,
        mono: true,
        where: { vault: c.vault, verbKey: tool === 'Bash' ? 'notch.card.wantsRun' : 'notch.card.wantsPermission', since: c.since },
        action: 'allow-deny',
      };
    }
    case 'finished': {
      const h = item.handoff;
      const closed = handoffPhase(h) === 'closed';
      const text = h.brief.trim();
      return {
        tone: 'ok',
        who: { face: projectFace(h.vault, logos), name: 'Claude', badge: 'ok' },
        what: text ? { text } : { key: closed ? 'notch.band.closed' : 'notch.band.finished', name: h.vault },
        whatLines: 1,
        where: { vault: h.vault, verbKey: closed ? 'notch.card.closed' : 'notch.card.done', since: h.endedAt ?? undefined },
        action: 'open',
      };
    }
    case 'notice': {
      const n = item.notice;
      if (n.kind !== 'finished') return null;
      const text = n.title.trim();
      return {
        tone: 'ok',
        who: { face: projectFace(n.vault, logos), name: 'Claude', badge: 'ok' },
        what: text ? { text } : { key: 'notch.band.finished', name: n.vault },
        whatLines: 1,
        where: { vault: n.vault, verbKey: 'notch.card.done', since: n.at },
        action: 'open',
      };
    }
    case 'post': {
      const p = item.post;
      const face: FaceSpec = { kind: 'automation', vault: p.vault, slug: p.slug, title: p.title, hasPhoto: p.hasPhoto };
      if (postFailed(p)) {
        return {
          tone: 'fail',
          who: { face, nameKey: 'notch.card.automation', badge: 'fail' },
          what: { key: 'notch.band.stopped', name: p.title },
          whatLines: 1,
          where: { vault: p.vault, since: postSince(p) },
          action: p.asked ? 'open' : 'retry',
        };
      }
      return {
        tone: 'neutral',
        who: { face, nameKey: 'notch.card.automation' },
        what: { key: 'notch.band.replied', name: p.title },
        whatLines: 1,
        where: { vault: p.vault, since: postSince(p) },
        action: 'open',
      };
    }
    default:
      return null;
  }
}

/** The one-row band for the states that have one line to say; null for a card and the list. */
export function bandSpec(item: PeekItem): BandSpec | null {
  switch (item.kind) {
    case 'progress':
      return { tone: 'neutral', mark: null, titleKey: '', name: item.name, text: item.text, action: null };
    case 'notice': {
      const n = item.notice;
      if (n.kind === 'app') return { tone: 'neutral', mark: 'app', titleKey: '', name: n.name, text: n.name, action: 'open' };
      if (n.kind === 'account') return { tone: 'warn', mark: 'warn', titleKey: '', name: n.vault ?? '', action: null };
      return null;
    }
    case 'started':
      return { tone: 'neutral', mark: null, titleKey: 'notch.band.started', name: item.run.title, action: 'open' };
    default:
      return null;
  }
}

/** The tone the island's edge takes for a peek, or null for the list. */
export function peekTone(item: PeekItem): BandTone | null {
  return cardSpec(item)?.tone ?? bandSpec(item)?.tone ?? null;
}

export interface Size { width: number; height: number }

/**
 * The notch window's frame for a peek, from the peek's laid-out box. A card is exactly
 * `CARD_W` wide (C2 b), as tall as it laid out; a band is its own box, never narrower than the
 * pill nor wider than a card; the hover list is the pill grown down by the list.
 */
export function peekFrameSize(shape: PeekShape, measured: Size, pill: Size): Size {
  if (shape === 'card') {
    return { width: CARD_W, height: Math.ceil(Math.max(pill.height, measured.height)) };
  }
  if (shape === 'band') {
    return {
      width: Math.ceil(Math.max(pill.width, Math.min(measured.width, BAND_MAX_W))),
      height: Math.ceil(Math.max(pill.height, measured.height)),
    };
  }
  return { width: Math.max(LIST_W, pill.width), height: Math.ceil(pill.height + measured.height) };
}
