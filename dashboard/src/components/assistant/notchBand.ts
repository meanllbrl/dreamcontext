/**
 * THE BAND (owner, 2026-11-26, r4: "Onayla, böyle kodlansın").
 *
 * A notch notification is ONE floor: the black band the camera sits in IS the notification.
 * The mark + title fill the camera's left wing, the button(s) its right wing, nothing is written
 * under the housing, and the band is symmetric around the camera (both wings take the wider
 * one's width, capped so the band is at most `BAND_MAX_W`; a title that does not fit ends in an
 * ellipsis). The avatar and the ears belong to the quiet pill only: every grown state hides them.
 * Only a permission grows a second line, the command, so Allow is never pressed blind.
 *
 * The hover list (`summary`) is not a notification: it stays a list grown down out of the pill.
 *
 * Pure: no DOM, no React. NotchPeek.tsx draws the spec, Notch.tsx seats the window to it.
 */
import type { PeekItem } from './NotchPeek';
import { handoffPhase, type AutomationPost } from './notchModel';

/** The band never grows past this (owner-approved drawing: "the band up to 560 px"). */
export const BAND_MAX_W = 560;
/** The hover list's width (a short sentence plus two buttons, never the whole open panel). */
export const LIST_W = 460;
/** The camera gap of a band drawn without a camera housing (an external display). */
export const NO_HOUSING_GAP = 24;

export type PeekShape = 'band' | 'list';
export type BandTone = 'neutral' | 'ok' | 'fail' | 'ask' | 'warn';
/** The status mark left of the title: ✓ done, ? asks, ✕ stopped, ! account, the app's own icon. */
export type BandMark = 'ok' | 'fail' | 'ask' | 'warn' | 'app' | null;
/** What the right wing offers. */
export type BandAction = 'open' | 'answer' | 'retry' | 'allow-deny' | null;

export interface BandSpec {
  tone: BandTone;
  mark: BandMark;
  /** i18n key of the title; `{name}` is replaced by `name`. */
  titleKey: string;
  name: string;
  /** Free text for the title instead of a key (the account line, a progress sentence). */
  text?: string;
  action: BandAction;
  /** The permission's second line: the tool and the command it asks to run. */
  second?: { tool: string; text: string };
}

/** Every peek but the hover list is a band. */
export function peekShape(item: PeekItem): PeekShape {
  return item.kind === 'summary' ? 'list' : 'band';
}

/** A run that stopped: failed, or ran out of time. */
export function postFailed(post: Pick<AutomationPost, 'status'>): boolean {
  return post.status === 'failed' || post.status === 'timeout';
}

/**
 * The band for a peek, or null for the hover list. A stopped run offers Retry only when it was
 * NOT answering the owner's own message: re-running it would start the scheduled prompt, not
 * his message, so such a run offers Open instead.
 */
export function bandSpec(item: PeekItem): BandSpec | null {
  switch (item.kind) {
    case 'permission':
      return {
        tone: 'ask', mark: 'ask', titleKey: 'notch.band.permission', name: item.chat.vault, action: 'allow-deny',
        second: { tool: item.chat.ask?.tool ?? '', text: item.chat.ask?.text ?? '' },
      };
    case 'question':
      return { tone: 'ask', mark: 'ask', titleKey: 'notch.band.question', name: item.chat.vault, action: 'answer' };
    case 'finished':
      return { tone: 'ok', mark: 'ok', titleKey: handoffPhase(item.handoff) === 'closed' ? 'notch.band.closed' : 'notch.band.finished', name: item.handoff.vault, action: 'open' };
    case 'progress':
      return { tone: 'neutral', mark: null, titleKey: '', name: item.name, text: item.text, action: null };
    case 'notice': {
      const n = item.notice;
      if (n.kind === 'finished') return { tone: 'ok', mark: 'ok', titleKey: 'notch.band.finished', name: n.vault, action: 'open' };
      if (n.kind === 'app') return { tone: 'neutral', mark: 'app', titleKey: '', name: n.name, text: n.name, action: 'open' };
      return { tone: 'warn', mark: 'warn', titleKey: '', name: n.vault ?? '', action: null };
    }
    case 'post': {
      const p = item.post;
      if (postFailed(p)) return { tone: 'fail', mark: 'fail', titleKey: 'notch.band.stopped', name: p.title, action: p.asked ? 'open' : 'retry' };
      return { tone: 'neutral', mark: null, titleKey: 'notch.band.replied', name: p.title, action: 'open' };
    }
    case 'started':
      return { tone: 'neutral', mark: null, titleKey: 'notch.band.started', name: item.run.title, action: 'open' };
    case 'summary':
      return null;
  }
}

export interface Size { width: number; height: number }

/**
 * The notch window's frame for a peek, from the peek's laid-out box. A band IS the island: its
 * own box (never narrower than the pill, never wider than the cap), with no pill row above it.
 * The hover list is the pill grown down by the list.
 */
export function peekFrameSize(shape: PeekShape, measured: Size, pill: Size): Size {
  if (shape === 'band') {
    return {
      width: Math.ceil(Math.max(pill.width, Math.min(measured.width, BAND_MAX_W))),
      height: Math.ceil(Math.max(pill.height, measured.height)),
    };
  }
  return { width: Math.max(LIST_W, pill.width), height: Math.ceil(pill.height + measured.height) };
}
