run start tree ec080ae9eb66c130297ea60a526784a324dfd029 (base super/yerel-29kas-e d581a3b22)

# Devir (session 1, 29 Kas)

Brief: /Users/mehmetnuraydin/projects/dreamcontext-brain/_dream_context/tmp/super-prompts/sunum-kapanmiyor/brief.md
Worktree: /Users/mehmetnuraydin/.claude-worktrees/dreamcontext-super-sunum-kapanmiyor, branch super/sunum-kapanmiyor.
Branch was on old main/dev (24 Kas) which has NO right-panel code; I `git reset --hard super/yerel-29kas-e`
(latest local cut; the installed 0.41.24 beta = tmp/install-agir-olu-bilet = yerel-29kas-e + builder commits). No commits yet.

## What the recording shows (8 s, frames in brain _dream_context/tmp/agent-drops/1795973051396-...media/frames)
- 00:00 Tilki Super page, right panel tabs "Today | Kurulum videosu: eski / yeni ●(pink) ×", the picture drawn.
- 00:01 × clicked -> panel goes to Today (narrow), tab "Kurul… ●" STAYS in the row.
- 00:03 owner clicks the tab -> it opens again, pink dot still there.
- 00:05 × again -> Today, tab still there with the dot. 00:08 recording ends, tab still there.
- Pink dot = `.super-page-tab-dot` without `--new` = `tab.queued` (a server queue item), i.e. the tab was
  NEVER live: the window drew a queue item the server was not showing; `show` (tab click) and `drop` (×)
  both had no visible effect.

## Field facts
- Tilki Super transcript ~/.claude/projects/-Users-mehmetnuraydin-projects-tilki-dreamcontext/6c2f1170-...jsonl:
  17:17:29Z Super presented 3 pictures "Grup ödemesi: önce|sonra|Tahta" (--present, shown);
  17:19:27Z `super open image .../kurulum-ios-eski-yeni.png --title "Kurulum videosu: eski / yeni" --present` -> "queued".
  17:21:29Z owner messaged about @card:image-b548a6479529 (so he had seen it). Recording 17:23Z.
- Tilki record now (_dream_context/state/.super-agent.json): view float, presentQueue {items:[], seq:162}.

## Code read (no root cause proven yet)
- Panel: dashboard/src/components/sleepy/super/PagePanelView.tsx (× -> tabs.close(key,'one')).
- Tab model: super/usePageTabs.ts (closingRef, effView, keep effect, pick sends queue show) + super/presentTabs.ts (pageTabs, closeTabs, activeTab).
- Server: src/lib/super/types.ts ownerQueueStep / settlePresentQueue / presentCards; src/server/routes/super.ts applyOwnerLayout (~5159-5285).
- Client store: AgentSurface.tsx editSuperLayout (~4880) optimistic + withPendingEdits; superRecordStore.ts.
- Pure server+tab paths I traced by hand (A shown + B queued; click B; × B; × A -> B; Esc) all close correctly,
  so the root is in window state, not the pure rules. Candidates still open:
  1. usePageTabs `closingRef`: a key stays pinned while the server view still shows it -> effView FLOAT ->
     a server-live presentation reads as a queued tab with a dot.
  2. The window's record is stale (answer/push not applied) so show/drop name an item the server no longer has.
  3. activeTab falling to a queued neighbour without sending `show`.

## In flight
- `dreamcontext builder heavy` detached: build hmx24hi8j502xdc (npm run build), explore test hmx24lv54c1gte7
  (tests/unit/super-present-close-explore.test.ts, scratch: DELETE before commit). Machine hot, ~12 in line.
- New browser repro (uncommitted, ready): scripts/verify/super-sunum-kapanmiyor.mjs — P1..P5 close paths on the
  Super page; run after dist exists: `dreamcontext builder heavy -- node scripts/verify/super-sunum-kapanmiyor.mjs`.
  Shots -> tmp/super/sunum-kapanmiyor/<pid>/ ; copy evidence to brain _dream_context/tmp/super/sunum-kapanmiyor/.

## Next step
Run the browser repro; whichever P fails names the path. Fix the root (likely usePageTabs/presentTabs), add a unit
test that pins it (tests/unit/super-present-tabs.test.ts), re-run the repro for before/after shots, one clean
`reviewer` (opus), local commit only.
