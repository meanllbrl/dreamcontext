/**
 * Memory V1's chat mode briefs (plan hafiza-v2-ayar), pinned once, as 8a99127b4 shipped them.
 *
 * On V1 the plan, develop and train briefs are 8a99127b4's: no live memory write line
 * (`MEMORY_WRITE_LINE`, V2's write door), and the Super Agent briefing carries none either.
 * `src/server/chat-modes.ts` picks these by the brain's memory version; the dashboard mirrors
 * the versions (lane C, `dashboard/src/lib/chatModes.ts`).
 *
 * The brief text itself is the V2 brief without the write line: every other line of the plan,
 * develop and train briefs is unchanged since 8a99127b4. {@link MODE_BRIEF_FINGERPRINTS_V1} pins
 * that claim: it is 8a99127b4's own fingerprint of each brief (tests/unit/chat-mode-mirror.test.ts
 * at that commit), so a V1 brief that drifts from 8a99127b4 by one byte fails there.
 *
 * One deliberate move since: talimat-yuku D2d (plan 2.6 on V1, 2026-12-19) names the card's kinds once,
 * by the Asking section, on both memory versions; it is an instruction cut, not a memory change.
 * A second one (plan 2.7 on V1, 2026-12-22): what a new thing lacks beside its siblings is built or told.
 */

/** The picker modes (the keys of `MODE_VERSIONS`). */
export type PickerModeV1 = 'basic' | 'plan' | 'develop' | 'train';

/** 8a99127b4's `MODE_VERSIONS`: what the composer prints beside a mode's name on a V1 brain. */
export const MODE_VERSIONS_V1: Readonly<Record<PickerModeV1, string>> = {
  basic: '1.0', plan: '2.7', develop: '2.0', train: '0.1',
};

/**
 * 8a99127b4's fingerprint of each V1 brief: the first 12 hex of the SHA-256 of
 * `modeBriefing(mode, { worktreeAllowed: true }) + '\u0000' + modeBriefing(mode, { worktreeAllowed: false })`.
 */
export const MODE_BRIEF_FINGERPRINTS_V1: Readonly<Record<PickerModeV1, string>> = {
  basic: '7c497717dfe1', plan: '727758c430ec', develop: 'ac26ae37572c', train: 'f613cadc20e7',
};
