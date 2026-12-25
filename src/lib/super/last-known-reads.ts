/**
 * The Super records as the LIST routes read them (`/api/agent/sessions`, `/api/agent/live-chats`):
 * fresh on a machine that keeps up, the last known one when the disk reads crawl (last-known.ts).
 * Each read is a chain of small file calls that each wait for their turn under load. Lists only:
 * a write, a gate or a spawn decision never takes the last known one. The full tab roster is such a
 * decision (which tabs a window starts), so it reads with `fresh`: one shared read, never an old one.
 */
import { lastKnown } from '../last-known.js';
import { memberSummaries, memberSuperSessions } from './member-summary.js';
import { readReadMarks, type SuperReadMarks } from './read-marks.js';
import { readSuperState, type SanitizeOpts } from './store.js';
import type { SuperMemberSummary, SuperState } from './types.js';

const states = lastKnown<SuperState>();
const sessions = lastKnown<Set<string>>();
const summaries = lastKnown<SuperMemberSummary[]>();
const marks = lastKnown<SuperReadMarks | null>();

export const listedSuperState = (root: string, opts: SanitizeOpts, how?: { fresh?: boolean }): Promise<SuperState> => states.read(root, () => readSuperState(root, opts), how);
export const listedMemberSessions = (root: string, opts: SanitizeOpts, how?: { fresh?: boolean }): Promise<ReadonlySet<string>> => sessions.read(root, () => memberSuperSessions(root, opts), how);
export const listedMemberSummaries = (root: string, opts: SanitizeOpts & { home?: string }): Promise<SuperMemberSummary[]> => summaries.read(`${root}\0${opts.home ?? ''}`, () => memberSummaries(root, opts));
export const listedReadMarks = (root: string): Promise<SuperReadMarks | null> => marks.read(root, () => readReadMarks(root));
