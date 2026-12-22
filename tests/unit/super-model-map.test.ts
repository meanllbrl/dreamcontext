/**
 * The Super's model map (owner, 2026-11-08): the always-on briefing carries the work → model
 * rows in short, super-orchestration.md §3 holds the detail. Mirror-with-drift-test: the sonnet
 * row (small fix, merge, build, install, chores) must read the same in both.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { modeBriefing } from '../../src/server/chat-modes.js';
import { cellFor, cellText, ROW_WORDS } from '../../src/lib/model-pick.js';

const guide = readFileSync('skill/references/super-orchestration.md', 'utf8');
const section3 = guide.slice(guide.indexOf('## 3. Models and effort'), guide.indexOf('## 4. Flow map'));

describe('super model map: the briefing points at the Model table, §3 and the picker agree (plan model-bilgisi D4)', () => {
  const brief = modeBriefing('super', { worktreeAllowed: true });

  it('decides the tool and model for every job from the Model table, never by habit or handoff', () => {
    expect(brief).toContain('Tool and model, decided for EVERY job before you delegate');
    expect(brief).toContain('a habit or a handoff line never sets');
    expect(brief).toContain('`Model table` in `## Tools on this Mac`');
    expect(brief).not.toContain('[usage]');
  });

  it('the picker\'s claude column is §3\'s rows', () => {
    const claude = ['opus', 'sonnet', 'haiku', 'fable'];
    expect(cellText(cellFor('find', 'claude', claude))).toBe('haiku low');
    expect(cellText(cellFor('write', 'claude', claude))).toBe('sonnet medium');
    expect(cellText(cellFor('code', 'claude', claude))).toBe('opus medium');
    expect(cellText(cellFor('plan', 'claude', claude))).toBe('opus high');
    expect(section3).toMatch(/merge, build, install, brain chores, a small clear fix \(1-3 files\)[\s\S]*`sonnet` \/ `medium`/);
    expect(section3).toContain('long research that changes nothing');
    expect(section3).toMatch(/`haiku` \/ `low` child;\s+haiku never writes or edits anything/);
    expect(section3).toMatch(/anything that writes or edits, even a mechanical edit with an exact spec, a rename or formatting/);
    expect(section3).not.toMatch(/mechanical edit with an exact spec[^\n]*`haiku`/);
    expect(section3).toContain('is the source for every tool');
  });

  it('a short lookup is a haiku sub-agent, never a child (owner, 2026-11-22)', () => {
    expect(brief).toMatch(/A\s+short lookup is no child: your own `haiku` sub-agent that only locates/);
    expect(section3).toMatch(/a short lookup \(find a file, a line, a status\) is NOT a child/);
    expect(section3).toMatch(/`model: haiku`[\s\S]*only\s+LOCATES/);
    expect(section3).toContain('a running child does the same for its own lookups');
  });

  it('the handoff never records a fixed model per job kind', () => {
    expect(brief).toContain('never fixes a model per kind of job');
    expect(guide).toContain('never records a fixed model per kind of job');
  });
});

describe('§3 has one row per kind of work (super-cocuk-tasarruf D4)', () => {
  const brief = modeBriefing('super', { worktreeAllowed: true });
  const bullets = section3.split(/\n(?=- )/).filter((b) => b.startsWith('- ') && b.includes('→'));

  it('research sits in exactly one row per purpose: gathering is haiku, a judgement is opus', () => {
    expect(bullets.filter((b) => /research/.test(b) && /`haiku` \/ `low`/.test(b))).toHaveLength(1);
    expect(bullets.filter((b) => /`opus` \/ `medium`/.test(b) && /\bresearch\b/.test(b))).toHaveLength(0);
    expect(section3).toContain('research ending in a judgement is `opus`, research that only gathers is `haiku`');
  });

  it('each model/effort lead appears in one row only', () => {
    for (const lead of ['`haiku` / `low`', '`sonnet` / `medium`', '`opus` / `medium`', '`fable` / `high`']) {
      expect(bullets.filter((b) => b.includes(`→ ${lead}`) || b.includes(`→ a ${lead}`))).toHaveLength(1);
    }
  });

  it('the code row names a diagnosis; §3 puts it on opus medium', () => {
    expect(ROW_WORDS.code).toContain('diagnosis');
    expect(section3).toMatch(/a diagnosis, comparison or recommendation[\s\S]*`opus` \/ `medium`/);
  });

  it('the guide says when to use --keep and what a HANDOFF: reply means', () => {
    expect(guide).toContain('`--keep` drops it (its own question, a reply needing the live\nconversation)');
    expect(guide).toContain('opening `HANDOFF:` rotates itself:\nthe same child goes on in a fresh session; nothing to do');
  });
});

describe('read-only lookup helper runs on haiku and only locates (owner, 2026-11-22)', () => {
  const skill = readFileSync('skill/SKILL.md', 'utf8');
  const explore = readFileSync('agents/dreamcontext-explore.md', 'utf8');
  it('the agent is pinned to haiku and answers with locations', () => {
    expect(explore).toMatch(/^model: haiku$/m);
    expect(explore).toContain('the Answer is locations: `path:line` and a short quote each, never a summary');
  });
  it('the skill says no model override and no new child for a short lookup', () => {
    expect(skill).toContain('dispatch it with no model override (never `opus`)');
    expect(skill).toContain('A short lookup is this sub-agent, never a new chat or Super child');
  });
});
