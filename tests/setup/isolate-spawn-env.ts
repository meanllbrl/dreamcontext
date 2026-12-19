import { scrubSpawnEnv } from '../../src/lib/session-origin.js';
import {
  AGENT_BOARD_ENV, AGENT_CHAT_ENV, AGENT_SCRATCH_ENV, AGENT_SELF_ENV, MEMBER_CREW_ENV, SUPER_CREW_ENV,
} from '../../src/lib/automations/types.js';
import { setCapacityFactsForTests } from '../../src/lib/super/capacity.js';
import { setMcpHomeRedirectForTests } from '../../src/lib/mcp-store.js';
import { setBrowsersHomeRedirectForTests } from '../../src/lib/browser-profiles.js';
import { setAppsReadRedirectForTests } from '../../src/lib/apps/registry.js';
import { setOutwardGateHomesForTests } from '../../src/lib/outward-sync-gate.js';
import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// The suite must score sessions the same whether a human or a spawned builder runs `npm test`.
//
// 1. A builder's own spawn marker (DREAMCONTEXT_SPAWNED, an automation run id, background
//    sleep) would be inherited by every hook process the integration tests launch, marking each
//    one spawned. Scrub them.
// 2. The ancestry walk stops at DREAMCONTEXT_SERVER_PID. A pane-inherited boundary sits above
//    the builder's claude, so it must be overwritten, not defaulted: a goal-skill builder is a
//    plain `claude -p` child of a Chat pane and inherits the server's pid, and the hook children
//    would then walk vitest -> npm -> claude(builder) -> claude(pane) -> server, count two
//    claudes and score every human-path Stop 0. Bounding the walk at this worker keeps it inside
//    the test (the same mechanism as tests/integration/hook.test.ts's explicit SERVER_PID).
scrubSpawnEnv(process.env);
process.env.DREAMCONTEXT_SERVER_PID = String(process.pid);

// 2b. An agent running the suite inside the desktop app inherits DREAMCONTEXT_DESKTOP=1, and the
//     owner-only routes open for it. CI has no such variable, so those tests passed on the Mac and
//     went red on Linux. A test that needs the desktop sets it itself.
delete process.env.DREAMCONTEXT_DESKTOP;

// 2b'. The outward-sync gate holds every GitHub/ClickUp/brain sync under DREAMCONTEXT_BRAIN_SYNC=0
//      or a sleep eval, and treats an unanchored brain as a copy when a project REGISTERED on this
//      Mac syncs to the same place. A suite run from such a shell, or on the owner's Mac (whose
//      real projects sync to real repos the fixtures also name), must not hold the fixtures' syncs.
delete process.env.DREAMCONTEXT_BRAIN_SYNC;
delete process.env.DREAMCONTEXT_SLEEP_EVAL;
setOutwardGateHomesForTests([mkdtempSync(join(tmpdir(), 'dc-test-gate-home-'))]);

// 2c. An agent running the suite passes its own session markers (Claude Code's CLAUDECODE and
//     CLAUDE_CODE_SESSION_ID, a Codex thread, the brain MCP mark) to every CLI the tests launch,
//     and `tasks create` then holds them to the agent guard (agent-filing-guard.ts: no Super child
//     files, no agent sub-task). The same holds for a bridge chat's tool mark and an agent run's or a
//     crew's markers (a Super's or a member's crew, a member's own run or chat): `agentDriven` reads
//     them all, so a suite run from inside a Super's crew saw every "owner shell" as an agent (an
//     owner-only approve line went missing, 2026-11-15). CI has none of these. A test that needs an
//     agent session sets them itself.
for (const key of [
  'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'DREAMCONTEXT_VIA_BRAIN_MCP', 'DREAMCONTEXT_AGENT_TOOL',
  AGENT_SELF_ENV, AGENT_CHAT_ENV, AGENT_BOARD_ENV, AGENT_SCRATCH_ENV, MEMBER_CREW_ENV, SUPER_CREW_ENV,
]) delete process.env[key];
// 2c'. A suite started from the owner's chat run card carries its flag (run-budget.ts ownerRunCard):
//     a test of builder heavy's limits would then see every call as the owner's tap. CI has none.
delete process.env.DREAMCONTEXT_OWNER_RUN;
// 2d. A Chat or terminal spawn hands its MCP config down as DREAMCONTEXT_MCP_CFG_<n>. A suite run from
//     inside one inherits them, and every spawn test that expects a clean env goes red. CI has none.
for (const key of Object.keys(process.env)) if (key.startsWith('DREAMCONTEXT_MCP_CFG_')) delete process.env[key];

// 3. `super delegate` holds a job when THIS machine is short of room (orchestration plan r5 D11).
//    The suite must not pass or fail by the developer's swap: every test sees a roomy machine
//    unless it sets its own facts (`setCapacityFactsForTests`), or injects readers.
setCapacityFactsForTests({
  availMemGb: 12, diskFreeGb: 200, load1: 1, totalMemGb: 32, swapUsedGb: 0, swapTotalGb: 4, claudeSessions: 1, heavySteps: 0,
});

// 4. Every chat, terminal or automation spawn syncs the MCP stores (task mcp-management). A test
//    that spawns without faking HOME must not migrate the developer's REAL stores or delete the
//    retired mirror: writes aimed at the real home land in a throwaway dir. Tests that fake HOME
//    (or pass one) are untouched.
setMcpHomeRedirectForTests(homedir(), mkdtempSync(join(tmpdir(), 'dc-test-mcp-home-')));
//    Likewise every chat spawn makes its identity's kept browser profile (owner 2026-11-28): one
//    aimed at the real home lands in a throwaway dir, never in the developer's ~/.dreamcontext/browsers.
setBrowsersHomeRedirectForTests(homedir(), mkdtempSync(join(tmpdir(), 'dc-test-browsers-home-')));
//    The apps registry likewise: every app on the Mac is a recall doc and a tool now, so a test that does not
//    fake HOME must not see the developer's installed apps.
setAppsReadRedirectForTests(homedir(), mkdtempSync(join(tmpdir(), 'dc-test-apps-home-')));

// 5. The prompt hook prints its long blocks in full once per session, keyed by session id under
//    HOME (hook-delivery.ts firstInSession). Hook processes spawned with the real HOME and a reused
//    id ('sess-1') would see each other's markers and write into the developer's home: every block
//    in full instead. A test of the once-per-session path deletes this and fakes HOME.
process.env.DREAMCONTEXT_PROMPT_ONCE = '0';

// 6. The prompt hook's recall judge is a paid `claude -p` call. No hook a test spawns may make one:
//    the default mode then answers with its model-free rule. A test of the judged path sets
//    DREAMCONTEXT_RECALL_JUDGE=on and points DREAMCONTEXT_RECALL_JUDGE_BIN at a stub.
process.env.DREAMCONTEXT_RECALL_JUDGE = 'off';

// 7. `super delegate` waits for the child the window named to be really running before it says
//    `started: true` (super.ts liveCheck). The suite's fake windows spawn nothing, so every
//    delegate would wait its full 8 s: off here; the test of that check sets its own wait.
process.env.DREAMCONTEXT_DELEGATE_LIVE_MS = '0';
//    The same for its background hand-off (super-detach.ts): tests of the late, quick and live
//    waits read the verb's own answer; the test of the hand-off sets its own budget.
process.env.DREAMCONTEXT_DELEGATE_DETACH_MS = '0';

// 8. An agent's `open web <url>` opens a tab of the owner's panel browser, which starts a real
//    headless Chrome (panel-browser.ts). Every route test that opens a web card would leave one
//    running per test home: off here, so those fall back to the card. panel-browser.test.ts
//    stands in its own Chrome through setPanelDepsForTests.
process.env.DREAMCONTEXT_PANEL_CHROME = 'off';
