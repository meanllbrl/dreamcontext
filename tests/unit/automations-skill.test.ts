/**
 * Marker tests for the automations skill-doc wiring (feature-integration-pattern.md,
 * checklist items 1, 2, 3, 8). Lab shipped once with zero skill-doc wiring (v0.11.0)
 * and agents shadow-built insights as knowledge files because the Entity Router had
 * no row for them. These assertions make the same failure loud for automations
 * instead of silent, and they compute the Entity Router row count from the table
 * itself rather than hardcoding "eleven" so the prose count can never silently drift
 * out of sync with the table again.
 *
 * Extended for the effort / private-by-default sharing / sleep-reads-output round:
 * the approval surface grew from five hashed fields to six, automations gained
 * opt-in sharing, and sleep gained a bounded, gated read of automation output. The
 * completeness gate below replaces an earlier `grep "five hashed|all five"` version
 * that could not catch "one of the five approval-hashed fields" (the substring
 * between "five" and "hashed" defeated a literal match) — it binds the numeral to
 * the hashed-field CLAIM specifically, not the bare word, so it stays achievable
 * (the five SHARE states and "every five minutes" are legitimate, unrelated uses of
 * "five" elsewhere on this same surface) while remaining a real regression lock.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPROVAL_DIFF_FIELDS,
  FLOW_GRAPH_VERSION,
  HITL_CHANNELS,
  HITL_DIR,
  QUESTION_KINDS,
  THREAD_FILES_MAX,
  THREAD_SUMMARY_MAX_ROWS,
} from '../../src/lib/automations/types.js';
import { QUESTION_CHOICES_MAX, QUESTION_CHOICE_MAX_CHARS } from '../../src/lib/automations/hitl.js';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..', '..');

const SKILL_MD = readFileSync(join(ROOT, 'skill', 'SKILL.md'), 'utf-8');
const AUTOMATIONS_MD = readFileSync(join(ROOT, 'skill', 'references', 'automations.md'), 'utf-8');
const CLI_REFERENCE_MD = readFileSync(join(ROOT, 'skill', 'references', 'cli-reference.md'), 'utf-8');
const INTEGRATIONS_MD = readFileSync(join(ROOT, 'skill', 'references', 'integrations.md'), 'utf-8');
/** The installed copies. `dreamcontext update` regenerates these FROM `skill/`, so a
 *  drift here means someone edited the mirror (which is clobbered on the next update)
 *  or shipped a source edit without propagating it. Either way the agent that loads
 *  the skill reads the stale half. */
const MIRROR_DIR = join(ROOT, '.claude', 'skills', 'dreamcontext');
/** `.claude/` is gitignored since the brain moved to its own repo, so a fresh clone (CI, a
 *  release worktree) has no mirror to compare; the drift check runs wherever one exists. */
const HAS_MIRROR = existsSync(join(MIRROR_DIR, 'SKILL.md'));
const mirrorOf = (rel: string): string => (HAS_MIRROR ? readFileSync(join(MIRROR_DIR, rel), 'utf-8') : '');
const MIRROR_SKILL_MD = mirrorOf('SKILL.md');
const MIRROR_AUTOMATIONS_MD = mirrorOf('references/automations.md');
const MIRROR_CLI_REFERENCE_MD = mirrorOf('references/cli-reference.md');
const MIRROR_INTEGRATIONS_MD = mirrorOf('references/integrations.md');
const SLEEP_MD = readFileSync(join(ROOT, 'skill', 'references', 'sleep.md'), 'utf-8');
// hafiza-yeni-yon D10: the one sleep coordinator took over sleep-product's automation-output contract.
const SLEEP_PRODUCT_MD = readFileSync(join(ROOT, 'agents', 'sleep-coordinator.md'), 'utf-8');

// The DASHBOARD approval-review surface. Added after `effort` shipped into the
// manifest and the approval hash but into neither the detail route, the dashboard
// types, nor the panel — so the dashboard rendered five of six hashed fields and
// the earlier completeness gate, scoped to `skill/` only, could not see it. The
// gate's scope now follows the CLAIM wherever it is made, not one directory.
const USE_AUTOMATIONS_TS = readFileSync(join(ROOT, 'dashboard', 'src', 'hooks', 'useAutomations.ts'), 'utf-8');
const DETAIL_PANEL_TSX = readFileSync(
  join(ROOT, 'dashboard', 'src', 'components', 'automations', 'AutomationDetailPanel.tsx'),
  'utf-8',
);
const SHOW_ROUTE_TS = readFileSync(join(ROOT, 'src', 'server', 'routes', 'automations.ts'), 'utf-8');
const REGISTRY_TS = readFileSync(join(ROOT, 'src', 'lib', 'automations', 'registry.ts'), 'utf-8');

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
};

/** The Entity Router table's body rows, extracted between the section heading and
 *  the "Litmus tests when unsure:" line that follows it — mirrors how a reader
 *  would visually scope the table. Excludes the header row and the `|---|` divider. */
function entityRouterRows(content: string): string[] {
  const start = content.indexOf('## Entity Router');
  const end = content.indexOf('**Litmus tests when unsure:**', start);
  expect(start, 'Entity Router section heading not found').toBeGreaterThan(-1);
  expect(end, 'Litmus tests marker not found after Entity Router').toBeGreaterThan(start);
  const section = content.slice(start, end);
  return section
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|') && l.endsWith('|'))
    .filter((l) => !l.includes('User says'))       // header row
    .filter((l) => !/^\|[\s-]+\|[\s|-]+$/.test(l)); // the |---|---|---|---| divider
}

describe('skill/SKILL.md — Entity Router row count matches its own prose', () => {
  it('computes the actual row count and asserts the prose number equals it', () => {
    const rows = entityRouterRows(SKILL_MD);
    // Sanity floor: catches a broken extraction silently returning zero/one rows.
    expect(rows.length).toBeGreaterThanOrEqual(10);

    const match = SKILL_MD.match(/dreamcontext has \*\*(\w+) distinct entity types\*\*/);
    expect(match, 'entity-count sentence not found in SKILL.md').not.toBeNull();
    const word = match![1].toLowerCase();
    expect(NUMBER_WORDS[word], `unrecognized number word "${word}"`).toBeDefined();

    expect(NUMBER_WORDS[word]).toBe(rows.length);
  });
});

describe('skill/SKILL.md — Automations capability and router wiring', () => {
  it('has an Automations capabilities row linking references/automations.md', () => {
    expect(SKILL_MD).toContain('**Automations**');
    expect(SKILL_MD).toContain('[automations.md](references/automations.md)');
  });

  it('has an Automation row in the Entity Router table', () => {
    const rows = entityRouterRows(SKILL_MD);
    const automationRow = rows.find((r) => r.includes('**Automation**'));
    expect(automationRow, 'no Entity Router row contains **Automation**').toBeDefined();
  });

  it('names the automations create command in the Entity Router', () => {
    expect(SKILL_MD).toContain('dreamcontext automations create <slug>');
  });

  it('carries non-English trigger phrasing in the Automation row, like other rows do', () => {
    const rows = entityRouterRows(SKILL_MD);
    const automationRow = rows.find((r) => r.includes('**Automation**'));
    expect(automationRow).toBeDefined();
    expect(automationRow).toMatch(/her (akşam|cuma|gün)/);
  });

  it('declares "automation" a reserved entity noun', () => {
    expect(SKILL_MD).toContain('Entity nouns are reserved words — in ANY language.');
    const match = SKILL_MD.match(/In a dreamcontext project, \*([^*]+)\*/);
    expect(match, 'reserved-words sentence not found').not.toBeNull();
    const words = match![1].split(',').map((w) => w.trim());
    expect(words).toContain('automation');
    // The two entities that were already missing before this feature — pin them too
    // so a future edit can't silently drop them again while adding automation.
    expect(words).toContain('thesis');
    expect(words).toContain('pattern');
  });

  it('routes a recurring-schedule need to automations in the litmus tests', () => {
    expect(SKILL_MD).toMatch(/work that should run on a schedule.*automation/);
  });

  it("routes a recurring-schedule need to automations in the 'don't rebuild' rule", () => {
    expect(SKILL_MD).toContain("Don't rebuild what the brain already has.");
    expect(SKILL_MD).toMatch(/recurring job that must run unattended on a schedule.*\*\*automations\*\*/);
  });

  it('has the automations.md entry in the Reference Index', () => {
    expect(SKILL_MD).toMatch(/\[automations\.md\]\(references\/automations\.md\)/);
  });
});

describe('skill/references/sleep.md — the three-part rule (execute / own / read)', () => {
  const content = SLEEP_MD;

  it('states plainly that sleep never EXECUTES an automation', () => {
    expect(content).toContain('Sleep never EXECUTES an automation');
  });

  it('states plainly that sleep never OWNS an automation\'s files', () => {
    expect(content).toContain('Sleep never OWNS an automation\'s files');
    expect(content).toMatch(/No sleep agent creates, edits, or retires.*automations/i);
  });

  it('states that sleep DOES read automation output — the new, third part of the rule', () => {
    expect(content).toContain('Sleep DOES read an automation\'s output');
  });

  it('names the sleep-lock deference automations perform instead of racing', () => {
    expect(content).toContain('inspectSleepLock');
    expect(content.toLowerCase()).toContain('defer');
  });

  it('documents the last_consolidated_at consumption boundary and its null bootstrap', () => {
    expect(content).toContain('last_consolidated_at');
    expect(content).toMatch(/null.*consume nothing/is);
  });

  it('documents that a private automation\'s output still feeds the local brain, with the gate flag named', () => {
    expect(content.toLowerCase()).toContain("synced regardless of any automation's sharing flag");
    expect(content).toContain('--ack-private-derivation');
  });

  it('links back to automations.md', () => {
    expect(content).toContain('[automations.md](automations.md)');
  });
});

describe('skill/references/automations.md — reciprocal link to sleep.md exists', () => {
  const content = AUTOMATIONS_MD;

  it('links to sleep.md and states sleep never runs automations', () => {
    expect(content).toContain('[sleep.md](sleep.md)');
    expect(content.toLowerCase()).toContain('sleep never runs automations');
  });
});

describe('skill/references/automations.md — Sharing section (private by default)', () => {
  const content = AUTOMATIONS_MD;

  it('has a Sharing section', () => {
    expect(content).toContain('## Sharing');
  });

  it('states the flag defaults to private with a strict true-only read', () => {
    expect(content.toLowerCase()).toContain('defaults to `false`');
    expect(content).toContain('shared');
  });

  it('names all five share states', () => {
    for (const state of ['private', 'shared', 'drifted-flag-only', 'drifted-ignore-only', 'tracked-despite-private']) {
      expect(content).toContain(state);
    }
  });

  it('states the non-retroactive truth about unsharing', () => {
    expect(content).toContain('unsharing is not retroactive');
  });

  it('documents the private-output-to-synced-knowledge caveat with the gate flag, no alias, no discard', () => {
    expect(content.toLowerCase()).toContain("synced regardless of any automation's sharing flag");
    expect(content).toContain('--ack-private-derivation');
    expect(content.toLowerCase()).toContain('no shorter alias');
    expect(content.toLowerCase()).toContain('no way to discard');
  });

  it('documents the share and unshare verbs', () => {
    expect(content).toContain('dreamcontext automations share');
    expect(content).toContain('dreamcontext automations unshare');
  });

  it('documents the notify flag, its default, and that it is not hashed', () => {
    // Both halves matter. The default, because an agent that reads "there is a
    // notify field" without reading "it defaults to true" will offer to turn on
    // something already on. And the not-hashed part, because otherwise an agent
    // would warn the user that flipping it costs a re-approval, which it doesn't.
    expect(content).toMatch(/\|\s*`notify`\s*\|/);
    expect(content).toMatch(/defaults to `true`/i);
    expect(content).toMatch(/only the literal value `false` silences it/i);
    expect(content).toMatch(/not an approval-hashed field/i);
  });

  it('documents the two macOS gates that make a working notifier look broken', () => {
    // These two cost hours to find, and neither announces itself: macOS accepts
    // an unauthorised notification and files it with `visibility: []` rather
    // than erroring, and the sound is a SEPARATE switch that allowing alerts
    // does not turn on. An agent that does not know both will diagnose a
    // correctly-working notifier as broken code — which is exactly what
    // happened before they were written down. Pinned so they cannot be edited
    // out as prose tidying.
    expect(content).toMatch(/filed silently and never appear on screen/i);
    expect(content).toMatch(/sound is a\s+\*\*separate\*\*\s+switch/i);
    expect(content).toMatch(/allowing alerts does not turn it on/i);
  });
});

describe('skill/references/cli-reference.md — share/unshare verbs and the six-field diff', () => {
  const content = CLI_REFERENCE_MD;

  it('lists the share and unshare verbs', () => {
    expect(content).toMatch(/`automations share <slug>`/);
    expect(content).toMatch(/`automations unshare <slug>`/);
  });

  it('describes the approve REVIEW without hardcoding a field count numeral', () => {
    // Still no numeral: the count has moved four times (5 → 6 with `effort`,
    // 7 with `learning`, 8 with `review`, 9 with `flow`), and a doc that names
    // it goes stale silently the next time a field joins the hash.
    expect(content).toMatch(/every hashed field/i);
    expect(content).not.toMatch(/(five|5|six|6|nine|9)\s+(\w+\s+)?(hashed|approval-hashed)/i);
  });

  it('does NOT call the approve screen a diff — the registry stores a hash, not prior values', () => {
    // This assertion used to REQUIRE the word "diffing". It was wrong: the
    // approval record holds only a sha256, so the tripwire can prove THAT a
    // field changed and never WHAT it changed from. Calling the screen a diff
    // told a reader they would be shown an old value that does not exist
    // anywhere on disk — so the doc says "review", and this guards the claim
    // from creeping back.
    expect(content).not.toMatch(/diffing every hashed field/i);
    expect(content).toMatch(/REVIEW, not a diff/i);
  });
});

describe('agents/sleep-coordinator.md: automation-output consumption contract', () => {
  // SL-14: B7 runs only when the sleep packet says output is pending, so its text lives in the
  // reference the prompt points at; the contract is the two read together.
  const content = SLEEP_PRODUCT_MD + readFileSync(join(ROOT, 'skill', 'references', 'sleep-conditional.md'), 'utf-8');

  it('the prompt points B7 at its reference and the packet fact that switches it on', () => {
    expect(SLEEP_PRODUCT_MD).toContain('sleep-conditional.md');
    expect(SLEEP_PRODUCT_MD).toContain('`Product runs B7`');
  });

  it('fires on the automationOutputs signal', () => {
    expect(content).toContain('automationOutputs.outputs');
  });

  it('states the caps: 20 files, 200 KB total', () => {
    expect(content).toContain('20 files');
    expect(content).toContain('200 KB');
  });

  it('states SKIP-by-default', () => {
    expect(content.toUpperCase()).toContain('DEFAULT ACTION IS SKIP');
  });

  it('states the hard rule against one knowledge file per output per day', () => {
    expect(content).toMatch(/HARD RULE.*never create one knowledge file per automation output/i);
  });

  it('states the obligation to write the private-derivation marker', () => {
    expect(content.toLowerCase()).toContain('private-derivation marker');
    expect(content).toContain('.sleep-private-derivation.json');
  });

  it('never edits or owns the automations subsystem\'s own files', () => {
    expect(content).toMatch(/never edit, move, or delete/i);
  });
});

describe('approval surface — seventeen hashed fields, everywhere it is claimed', () => {
  it('APPROVAL_DIFF_FIELDS is the twenty-tuple including effort, learning, review, flow, whiteboard, job, soul, autonomy, readTools, tool, app, boardOnly, appTools, target and reply', () => {
    expect(APPROVAL_DIFF_FIELDS).toEqual([
      'prompt',
      'outputInstructions',
      'model',
      'effort',
      'timeoutMinutes',
      'outputDir',
      'learning',
      'review',
      // The graph decides what the prompt says and whether the run stops to
      // ask, so deleting a `hitl` node removes a human gate exactly as editing
      // `review` back to `off` does. LAST, because appending is the only
      // position that keeps every pre-`## Flow` manifest's hash byte-identical.
      'flow',
      // A board agent's home board decides its whole permission envelope
      // (scoped to one board vs unscoped). Appended after `flow` for the same
      // byte-identity reason, and omitted from the hash when absent.
      'whiteboard',
      // An automation's `## Job`: what it asks of its agent on top of the
      // agent's own prompt. Appended after `whiteboard` and omitted when empty,
      // so every manifest written before the agent split hashes byte-identically.
      'job',
      // The agent's `## Soul`: how it works. Appended after `job` and omitted
      // when empty, so every agent written before souls existed keeps its hash.
      'soul',
      // The agent's autonomy level: the permission mode of its sessions. Appended after `soul`
      // and omitted at the default `balanced`, so every agent that exists keeps its hash.
      'autonomy',
      // The MCP tools a light job of the agent may call. Omitted when none.
      'readTools',
      // Which vendor reads the prompt and under which envelope it runs (Track T W4).
      'tool',
      // The app a job belongs to: which app's brief the run gets. Omitted when none.
      'app',
      // A board agent limited to its board (`scope: board`). LAST, omitted at the default.
      'boardOnly',
      // The app tools a run may use to CHANGE something unattended. LAST, omitted when none.
      'appTools',
      // A turn of the Super, and where the result goes (super-rutin). LAST, omitted when unset.
      'target',
      'reply',
      // The condition script and its wake switch (kosullu-otomasyon). LAST, omitted when none.
      'condition',
      'conditionWake',
      // Where the ok summary is also posted (slack-izin-profili C5). LAST, omitted when empty.
      'post',
    ]);
  });

  it('no surface that CLAIMS a hashed-field count still says five — docs, dashboard, or route', () => {
    // Bound to the CLAIM ("N hashed fields" / "all N"), not the bare numeral — the
    // five SHARE states and the dispatcher's five-minute tick are legitimate,
    // unrelated uses of "five" on this same surface and must not trip this gate.
    //
    // Scope deliberately spans skill docs AND code: the count was restated in
    // `useAutomations.ts` three times, and a gate that only read `skill/` reported
    // green while the dashboard shipped the stale claim and the missing field.
    //
    // The alternation also admits the bare word "field", because the FIRST version
    // of this gate matched only "N hashed" and so read green over three surviving
    // "the 5-field diff" / "five-field approval review" comments — including one in
    // `registry.ts`, the very module that owns the hash. Hyphen is a separator here
    // for the same reason. "five share states" and "every five minutes" still pass:
    // neither is followed by `hashed` or `field`.
    const HASHED_FIELD_COUNT_CLAIM = /(five|5)[\s-]+(\w+[\s-]+)?(hashed|approval-hashed|field)/i;
    const ALL_FIVE_CLAIM = /all\s+(five|5)\b/i;
    for (const [name, content] of [
      ['skill/references/automations.md', AUTOMATIONS_MD],
      ['skill/references/cli-reference.md', CLI_REFERENCE_MD],
      ['dashboard/src/hooks/useAutomations.ts', USE_AUTOMATIONS_TS],
      ['dashboard/src/components/automations/AutomationDetailPanel.tsx', DETAIL_PANEL_TSX],
      ['src/server/routes/automations.ts', SHOW_ROUTE_TS],
      ['src/lib/automations/registry.ts', REGISTRY_TS],
    ] as const) {
      expect(content, `${name} contains a stale hashed-field-count claim`).not.toMatch(HASHED_FIELD_COUNT_CLAIM);
      expect(content, `${name} contains a stale "all five" claim`).not.toMatch(ALL_FIVE_CLAIM);
    }
  });
});

/**
 * The dashboard's approval review is a SECOND approval surface next to the CLI's
 * `approve` diff, and it had no completeness lock of its own. `effort` proved why
 * that matters: it was hashed, so changing it invalidated approval, but it was
 * invisible in the panel, so the human re-approving could not see the field that
 * had changed. These assertions are source scans rather than a render test because
 * what must be pinned is that each field REACHES the surface at all — the runtime
 * proof that the payload carries them lives in `automations-route.test.ts`.
 */
describe('dashboard approval-review surface — every hashed field reaches the human', () => {
  it('the detail response type declares every approval-hashed field', () => {
    const detailType = USE_AUTOMATIONS_TS.slice(
      USE_AUTOMATIONS_TS.indexOf('interface AutomationManifestDetail'),
    ).split('}')[0];
    for (const field of APPROVAL_DIFF_FIELDS) {
      expect(
        detailType,
        `AutomationManifestDetail omits hashed field "${field}" — the panel cannot render what the type drops`,
      ).toContain(field);
    }
  });

  it('the detail panel references every approval-hashed field', () => {
    for (const field of APPROVAL_DIFF_FIELDS) {
      expect(
        DETAIL_PANEL_TSX,
        `AutomationDetailPanel never mentions hashed field "${field}" — it would be reviewed blind`,
      ).toContain(field);
    }
  });

  it('the panel gives effort a labelled row, not just a reference in passing', () => {
    expect(DETAIL_PANEL_TSX).toMatch(/adp-detail-label">Effort</);
    expect(DETAIL_PANEL_TSX).toMatch(/automation\?\.effort/);
  });

  it('the detail route passes every approval-hashed field straight off the manifest', () => {
    for (const field of APPROVAL_DIFF_FIELDS) {
      expect(
        SHOW_ROUTE_TS,
        `the detail route does not forward hashed field "${field}"`,
      ).toContain(`${field}: manifest.${field}`);
    }
  });
});

/**
 * T22 — the flow graph, HITL questions, the retired per-routine Telegram, the run queue,
 * session bindings, and the three approval paths. This surface replaced the
 * review-card board entirely; these assertions are the lockstep guard for it,
 * the same role the twelve-hashed-fields block above plays for the approval
 * payload. Several assertions derive their expectation from `types.ts`
 * (`FLOW_GRAPH_VERSION`, `QUESTION_KINDS`, `HITL_CHANNELS`, `HITL_DIR`) rather
 * than hardcoding a string, so a future rename of any of them fails the doc
 * loudly instead of leaving it silently stale.
 */
describe('skill/references/automations.md — the flow graph (descriptive, never authority)', () => {
  const content = AUTOMATIONS_MD;

  it('names the flow graph version literal, in lockstep with types.ts', () => {
    expect(content).toContain(FLOW_GRAPH_VERSION);
  });

  it('states the graph is descriptive of orchestration, never of authority', () => {
    expect(content).toMatch(/descriptive of orchestration, not of authority/i);
  });

  it('states the interpreter is pure, synchronous, and spawn-free', () => {
    expect(content.toLowerCase()).toContain('pure, synchronous, and spawn-free');
  });

  it('states an unknown node kind degrades and is surfaced, never breaks the run', () => {
    expect(content).toMatch(/degrades and is surfaced, it does not break the run/i);
  });

  it('states flow is approval-hashed, appended LAST, and omitted when the manifest has none', () => {
    expect(content).toMatch(/appended LAST to the hashed payload/);
    expect(content).toMatch(/\*\*omitted entirely\*\*/);
  });

  it('documents the flow CLI verb', () => {
    expect(content).toContain('dreamcontext automations flow <slug>');
  });
});

describe('skill/references/automations.md — Questions (the review-card board\'s successor)', () => {
  const content = AUTOMATIONS_MD;

  it('QUESTION_KINDS is the two-kind security discriminator, in lockstep with types.ts', () => {
    expect(QUESTION_KINDS).toEqual(['approval', 'flow-hitl']);
  });

  it('documents both question kinds by name', () => {
    for (const kind of QUESTION_KINDS) {
      expect(content, `automations.md never mentions question kind "${kind}"`).toContain(`\`${kind}\``);
    }
  });

  it('states an approval question never resumes and takes an explicit decision, never free text', () => {
    expect(content.toLowerCase()).toContain('answering it never resumes anything');
    expect(content).toMatch(/free text is refused outright/i);
  });

  it('states a flow-hitl question resumes the exact session that asked', () => {
    expect(content).toMatch(/resumes the exact session that asked/i);
  });

  it('names the hitl store path, machine-local and never brain-synced', () => {
    expect(content).toContain(`automations/${HITL_DIR}/<slug>/<id>.json`);
    expect(content.toLowerCase()).toContain('never brain-synced');
  });

  it('documents the questions and answer CLI verbs', () => {
    expect(content).toContain('dreamcontext automations questions [slug]');
    expect(content).toContain('dreamcontext automations answer <id> <answer>');
  });

  it('carries every HITL channel named in types.ts', () => {
    expect(HITL_CHANNELS).toEqual(['chat', 'telegram']);
    for (const channel of HITL_CHANNELS) {
      expect(content.toLowerCase()).toContain(channel);
    }
  });
});

describe('skill/references/automations.md — the per-routine Telegram bot is retired', () => {
  const content = AUTOMATIONS_MD;

  it('says the old channel, verb and route are gone and old records still parse', () => {
    expect(content).toContain('## Telegram: the per-routine bot is retired');
    expect(content).not.toContain('dreamcontext automations telegram setup <slug>');
    expect(content).toMatch(/still parse; nothing can write that value/);
  });

  it('names the one-time removal of the old token files and the new machine-local home', () => {
    expect(content).toContain('`~/.dreamcontext/telegram.json`, `~/.dreamcontext/telegram/<slug>.json`');
    expect(content).toContain('never a CLI verb or an agent');
  });
});

describe('skill/references/automations.md — approval has three paths', () => {
  const content = AUTOMATIONS_MD;

  it('names all three paths', () => {
    expect(content).toContain('### Approval has three paths');
    expect(content).toContain('**Local authorship.**');
    expect(content).toContain('**In-session re-approval');
    expect(content).toContain('**Never-approved manifests');
  });

  it('states path 2 takes an explicit decision only, never free text', () => {
    expect(content).toMatch(/never free text, because a human typing/i);
  });

  it('states path 3 keeps the hard, silent blocked short-circuit with no spawn', () => {
    expect(content).toMatch(/keeps the hard, silent `blocked` it always has: no spawn, no question, no chat tab/i);
  });
});

describe('skill/references/automations.md — the run queue keeps a disabled automation\'s fire', () => {
  const content = AUTOMATIONS_MD;

  it('names the queue path, one waiting entry per automation', () => {
    expect(content).toContain('~/.dreamcontext/automations-queue.json');
  });

  it('states a disabled automation\'s queued fire is kept and re-parked, not dropped', () => {
    // The plan's original acceptance criterion (§8.3, AC31) said draining a
    // disabled automation's queued fire "clears the entry" — the shipped
    // `tick.ts` re-enqueues it instead (`enqueueFire` inside the `!manifest.enabled`
    // branch), so the fire is owed once the automation is re-enabled rather than
    // lost. The doc follows the code, not the earlier plan text.
    expect(content).toMatch(/kept, re-parked for whenever the automation is re-enabled/i);
  });
});

describe('skill/references/automations.md — session bindings are the sole resume authority', () => {
  const content = AUTOMATIONS_MD;

  it('names the session-binding path and the resume mode it authorizes', () => {
    expect(content).toContain('~/.dreamcontext/automations/<slug>.sessions.json');
    expect(content).toContain('bypassPermissions');
  });

  it('states a synced-cache/telegram/hand-edited session id resolves to null', () => {
    expect(content).toMatch(/resolves to \*\*null\*\* here/i);
  });

  it('names the WS resume gate enforcing it on every bypass=1&resume connect', () => {
    expect(content).toContain('src/server/routes/agent-chat.ts');
    expect(content).toContain('bypass=1&resume=<uuid>');
  });
});

describe('skill/SKILL.md — Automations capabilities row names Flow and HITL questions', () => {
  it('mentions the Flow graph and questions, and no per-automation Telegram bot', () => {
    expect(SKILL_MD).toMatch(/## Flow` graph/);
    expect(SKILL_MD).toContain('a **question**');
    expect(SKILL_MD).not.toMatch(/\*\*per-automation\*\* Telegram bot/);
  });
});

describe('sleep docs — automations/hitl/ and its machine-local siblings are explicitly unowned', () => {
  it('sleep.md names automations/hitl/ inside the "never OWNS" rule', () => {
    expect(SLEEP_MD).toContain('automations/hitl/<slug>/*.json');
  });

  it('sleep.md names the Telegram binding and session-binding paths as out of bounds', () => {
    expect(SLEEP_MD).toContain('~/.dreamcontext/telegram/**');
    expect(SLEEP_MD).toContain('~/.dreamcontext/automations/<slug>.sessions.json');
  });

  it('agents/sleep-coordinator.md Product section names hitl/ questions and the machine-local Telegram/session state', () => {
    expect(SLEEP_PRODUCT_MD).toMatch(/manifest\/cache\/output\/`hitl\/` questions/);
    expect(SLEEP_PRODUCT_MD).toContain('~/.dreamcontext/telegram/**');
    expect(SLEEP_PRODUCT_MD).toContain('~/.dreamcontext/automations/*.sessions.json');
  });
});

/**
 * The CHANNEL — the agents epic's docs half (feature-integration-pattern items 1, 3, 4, 5, 9).
 *
 * Every assertion below pins a claim an agent acts on: which flags exist and what
 * their caps are, what an attachment actually renders as and WHERE (three of the four
 * kinds are reach-limited, and an agent that does not know which will promise a board
 * to someone on a phone), how a reply is refused, and that a reply into a shared
 * agent's thread is published to the team. Caps are derived from the constants that
 * enforce them rather than hardcoded, so raising a cap in code fails the doc loudly
 * instead of leaving it quietly wrong.
 */
describe('skill/references/automations.md — the channel: posting, attachments, replies', () => {
  const content = AUTOMATIONS_MD;

  it('documents --kv and its cap, bound to THREAD_SUMMARY_MAX_ROWS', () => {
    expect(content).toContain('--kv key=value');
    expect(content).toMatch(new RegExp(`at most ${THREAD_SUMMARY_MAX_ROWS} rows`, 'i'));
    // The split rule is the one an agent gets wrong: a greedy split turns
    // `--kv change=+4% vs=last week` into a row whose value is silently truncated.
    expect(content).toMatch(/split on the FIRST `=` only/i);
    expect(content).toMatch(/figures, not prose/i);
  });

  it('documents the --file cap and the symlink refusal, bound to THREAD_FILES_MAX', () => {
    expect(content).toMatch(new RegExp(`at most ${THREAD_FILES_MAX}`, 'i'));
    expect(content).toMatch(/is a symlink/i);
    expect(content).toMatch(/realpath resolves outside the brain/i);
  });

  it('documents propose --choice with both caps and the review prerequisite', () => {
    expect(content).toContain('--choice');
    expect(content).toMatch(new RegExp(`at most ${QUESTION_CHOICES_MAX} choices`, 'i'));
    expect(content).toMatch(new RegExp(`at most ${QUESTION_CHOICE_MAX_CHARS} characters`, 'i'));
    // Without this an agent offers buttons on a `review: off` automation, the CLI
    // refuses, and the run has spent a turn discovering a prerequisite the doc knew.
    expect(content).toMatch(/refuses under `review: off`/i);
    // The store-side floor is a DIFFERENT promise from the CLI refusal, and both
    // matter: one protects a file synced from a teammate, the other protects a run
    // from believing it offered five options.
    expect(content).toContain('parseChoices');
  });

  it('states what each attachment kind renders as AND where it works', () => {
    // Reach is the load-bearing half. Boards and the document viewer read through the
    // desktop-gated file route; images do not. An agent that flattens these promises
    // a board to a phone.
    expect(content).toMatch(/\.excalidraw\.md/);
    expect(content).toMatch(/live board/i);
    expect(content).toMatch(/desktop app/i);
    expect(content).toMatch(/browser dashboard and phone/i);
  });

  it('states .svg is never rendered as an image, and why', () => {
    expect(content).toMatch(/never rendered as an image/i);
    expect(content).toMatch(/script-bearing document/i);
  });

  it('states the image CSP and that a PDF from the same route carries none', () => {
    expect(content).toContain("Content-Security-Policy: default-src 'none'; sandbox");
    expect(content).toMatch(/a PDF fetched from the same route carries no CSP/i);
  });

  it('names every reply refusal code the route can answer with', () => {
    // These are the server's own sentences and the UI renders them verbatim; an agent
    // that cannot name them will invent a generic "failed" when asked what happened.
    for (const code of [
      'reply_disabled', 'reply_unapproved', 'bad_text',
      'bad_run', 'stale_run', 'not_bound', 'question_pending', 'say_busy',
    ]) {
      expect(content, `automations.md never names refusal "${code}"`).toContain(`\`${code}\``);
    }
    expect(content).toMatch(/writes \*\*nothing\*\*/i);
  });

  it('says a new message runs once and a thread follow-up resumes its own session', () => {
    expect(content).toMatch(/\*\*`call`\*\* agent.*\*\*runs once\*\*/is);
    expect(content).toMatch(/\*\*follow-up typed in a thread resumes that run's session\*\*/i);
  });

  it('states the open-question mention is refused ASYNCHRONOUSLY, not as a 409', () => {
    // The asymmetry is real and deliberate; a doc that flattened it would have an
    // agent reporting a 409 that never arrives.
    expect(content).toMatch(/refused asynchronously/i);
  });

  it('states a reply in a SHARED agent thread goes to the team brain', () => {
    expect(content).toMatch(/goes to the team brain/i);
    expect(content).toMatch(/not a private aside/i);
  });

  it('documents the usage-limit degrade: marked failed, nothing published', () => {
    expect(content).toMatch(/usage limit/i);
    expect(content).toMatch(/no output file is written/i);
    // The false-positive direction is the expensive one and the doc must say so, or a
    // future reader "improves" the detector into suppressing real documents.
    expect(content).toMatch(/still publishes normally/i);
  });
});

describe('skill/references/cli-reference.md — post/propose rows carry the new flags', () => {
  const content = CLI_REFERENCE_MD;

  it('the post row names --kv with its cap', () => {
    expect(content).toMatch(/`automations post .*--kv key=value/);
    expect(content).toMatch(new RegExp(`\`--kv\` is repeatable up to ${THREAD_SUMMARY_MAX_ROWS}`));
  });

  it('the post row names the --file cap', () => {
    expect(content).toMatch(new RegExp(`\`--file\` is repeatable up to ${THREAD_FILES_MAX}`));
  });

  it('the propose row names --choice with both caps and the review: off refusal', () => {
    expect(content).toMatch(/`automations propose <slug> \[--choice <text>\]`/);
    expect(content).toMatch(new RegExp(`repeatable up to ${QUESTION_CHOICES_MAX}, ${QUESTION_CHOICE_MAX_CHARS} chars each`));
    expect(content).toMatch(/review: off/);
  });
});

describe('skill/references/integrations.md — the dream-view count follows its type union', () => {
  const content = INTEGRATIONS_MD;

  it('counts seven: the Run progress view left in 0.36.8', () => {
    expect(content).toMatch(/the seven things HTML must NOT be/);
    expect(content).not.toMatch(/the eight things HTML must NOT be/);
  });

  it('carries agent-thread in the type union', () => {
    expect(content).toContain('"agent-thread"');
  });

  it('states it is derived from disk and that asserted contents are dropped with a notice', () => {
    expect(content).toMatch(/\*\*Derived from disk/i);
    expect(content).toMatch(/dropped with a notice/i);
  });

  it('names the renderer, so the capability and the component stay findable together', () => {
    expect(content).toContain('AgentThreadCard.tsx');
  });
});

describe('skill/SKILL.md — the channel clause stays inside the capabilities row', () => {
  it('names the reply/mention capability and the usage-limit degrade in one clause', () => {
    expect(SKILL_MD).toMatch(/replying in a thread or `@`-mentioning an agent resumes its bound session/i);
    expect(SKILL_MD).toMatch(/publishes \*\*nothing\*\*/i);
    expect(SKILL_MD).toContain('agent-thread');
  });

  it('the Reference Index line points at the channel content', () => {
    expect(SKILL_MD).toMatch(/\[automations\.md\]\(references\/automations\.md\)\*\*:.*the channel/is);
  });
});

/**
 * The installed mirror. `skill/` is the source; `.claude/skills/dreamcontext/` is what
 * a running agent actually loads, regenerated by `dreamcontext update`. A feature
 * documented only in the source is invisible to the agent that needs it — the exact
 * failure feature-integration-pattern item 9 exists to prevent — so the two are pinned
 * byte-identical rather than trusted to a remembered manual step.
 */
describe.skipIf(!HAS_MIRROR)('.claude/skills/dreamcontext — the installed mirror matches its source', () => {
  for (const [name, source, mirror] of [
    ['SKILL.md', SKILL_MD, MIRROR_SKILL_MD],
    ['references/automations.md', AUTOMATIONS_MD, MIRROR_AUTOMATIONS_MD],
    ['references/cli-reference.md', CLI_REFERENCE_MD, MIRROR_CLI_REFERENCE_MD],
    ['references/integrations.md', INTEGRATIONS_MD, MIRROR_INTEGRATIONS_MD],
  ] as const) {
    it(`${name} is byte-identical to skill/${name}`, () => {
      expect(mirror, `.claude/skills/dreamcontext/${name} has drifted from skill/${name} — edit skill/ and propagate, never the mirror`).toBe(source);
    });
  }
});
