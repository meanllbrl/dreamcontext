import { describe, expect, it } from 'vitest';
import {
  ACT_PATHS, GUIDE_TURN_LINE, actKindsOn, detect, forSessionMember, guidePathsIn, injectionText, patternCut, renderRecord, renderRecords,
  stripUpdateNotice,
} from '../../src/lib/memory-detectors.js';
import type { MemoryRecord } from '../../src/lib/memory-record.js';

/**
 * The detector table (plan kural-yeri C8) and the guide answer's rendering (C7). Pure: no vault.
 */
const bash = (command: string) => detect('Bash', { command });
const one = (rows: ReturnType<typeof detect>) => rows.map((r) => `${r.mode}:${r.paths.join('+')}`);

function rec(over: Partial<MemoryRecord> & { id: string }): MemoryRecord {
  return {
    title: over.id, key: over.id, paths: ['engineering/release'], unknownPaths: [], loadWhen: '', type: 'rule', scope: 'project',
    learnedBy: 'agent', severity: 'normal', always: false, links: [], source: { file: 'core/RULES.json' }, status: 'active',
    text: `${over.id} text`, eventLoaded: true, ...over,
  };
}

describe('detect: refuse rows (release, outbound message, paid generation, payment)', () => {
  it('today\'s act list and the deploy commands are engineering/release, refused', () => {
    for (const c of ['git push origin main', 'cd app && npm publish', 'gh release create v1', 'gh pr merge 12', 'git tag v1.2.0']) {
      expect(one(bash(c)), c).toEqual(['refuse:engineering/release']);
    }
    for (const c of ['vercel deploy --prod', 'firebase deploy', 'npx wrangler publish', 'dreamcontext builder ship', 'dreamcontext builder install']) {
      expect(one(bash(c)), c).toEqual(['refuse:engineering/release']);
    }
    expect(bash('git push')[0]).toMatchObject({ act: 'git push', label: 'git push' });
  });

  it('a word inside quotes is never the command', () => {
    expect(bash('git commit -m "fix push and fal and vercel deploy"')).toEqual([]);
    expect(bash("echo 'elevenlabs'")).toEqual([]);
  });

  it('paid generation (fal, elevenlabs, minimax, gemini image/video) is design/creative, refused; MCP too', () => {
    expect(one(bash('fal run fal-ai/flux --prompt x'))).toEqual(['refuse:design/creative']);
    expect(one(bash('curl https://fal.run/fal-ai/flux'))).toEqual(['refuse:design/creative']);
    expect(one(bash('elevenlabs tts --text hello'))).toEqual(['refuse:design/creative']);
    expect(one(bash('curl -X POST https://api.elevenlabs.io/v1/text-to-speech/x'))).toEqual(['refuse:design/creative']);
    expect(one(bash('gemini generate image of an orchard'))).toEqual(['refuse:design/creative']);
    expect(one(detect('mcp__fal-ai__generate_image', {}))).toEqual(['refuse:design/creative']);
    expect(one(detect('mcp__elevenlabs__text_to_speech', {}))).toEqual(['refuse:design/creative']);
  });

  it('a read, a grep or an install that only names a paid provider is no generation', () => {
    expect(bash('cat src/lib/fal-client.ts')).toEqual([]);
    expect(bash('npm i @fal-ai/client')).toEqual([]);
    expect(bash('rg elevenlabs src/')).toEqual([]);
    expect(bash('node gen.js --provider elevenlabs')).toEqual([]);
    expect(detect('mcp__fal-ai__get_status', {})).toEqual([]);
    expect(detect('mcp__elevenlabs__list_voices', {})).toEqual([]);
  });

  it('false, fallback and falsy match nothing (word boundaries)', () => {
    expect(bash('test false && echo fallback falsy || true')).toEqual([]);
    expect(bash('node scripts/fallback.js --falsy')).toEqual([]);
    expect(detect('mcp__tools__fallback_lookup', {})).toEqual([]);
  });

  it('payments and outbound messages', () => {
    expect(one(bash('stripe prices create --unit-amount 900'))).toEqual(['refuse:engineering/payments']);
    expect(bash('stripe prices list')).toEqual([]);
    expect(bash('grep stripe src/')).toEqual([]);
    expect(detect('mcp__stripe__list_customers', {})).toEqual([]);
    expect(detect('mcp__stripe__retrieve_balance', {})).toEqual([]);
    expect(detect('mcp__stripe__get_invoice', {})).toEqual([]);
    expect(one(detect('mcp__stripe__create_price', {}))).toEqual(['refuse:engineering/payments']);
    expect(one(detect('mcp__payrails__charge', {}))).toEqual(['refuse:engineering/payments']);
    expect(one(detect('mcp__slack__send_message', {}))).toEqual(['refuse:communication/team']);
    expect(one(bash('dreamcontext automations post daily-brief'))).toEqual(['refuse:communication/team']);
    expect(ACT_PATHS.send).toBe('communication/team');
  });
});

describe('detect: inject rows (reversible work)', () => {
  it('video, mockup, agents and plan commands', () => {
    expect(one(bash('npx remotion render src/index.ts Promo out.mp4'))).toEqual(['inject:design/video']);
    expect(one(bash('ffmpeg -i a.mp4 b.mp4'))).toEqual(['inject:design/video']);
    expect(one(bash('dreamcontext whiteboard mockup login'))).toEqual(['inject:presentation/mockup+design/ui']);
    expect(one(bash('dreamcontext super delegate fix-it'))).toEqual(['inject:engineering/agents']);
    expect(one(bash('dreamcontext plan open orchard'))).toEqual(['inject:presentation/plan']);
    expect(one(detect('Agent', { prompt: 'x' }))).toEqual(['inject:engineering/agents']);
  });

  it('edits: dashboard/desktop/tsx/css are design/ui + engineering/code; src/ is engineering/code; an html under tmp/ is a mockup', () => {
    expect(one(detect('Edit', { file_path: '/w/orchard/dashboard/src/App.ts' }))).toEqual(['inject:design/ui+engineering/code']);
    expect(one(detect('Write', { file_path: '/w/orchard/lib/Card.tsx' }))).toEqual(['inject:design/ui+engineering/code']);
    expect(one(detect('Edit', { file_path: '/w/orchard/src/lib/a.ts' }))).toEqual(['inject:engineering/code']);
    expect(one(detect('Write', { file_path: '/w/orchard/_dream_context/tmp/plan.html' }))).toEqual(['inject:presentation/mockup+design/ui']);
    expect(detect('Edit', { file_path: '/w/orchard/README.md' })).toEqual([]);
    expect(detect('Read', { file_path: '/w/orchard/dashboard/a.tsx' })).toEqual([]);
  });

  it('a command matching nothing is []', () => {
    expect(bash('ls -la')).toEqual([]);
    expect(bash('')).toEqual([]);
    expect(detect('Grep', { pattern: 'git push' })).toEqual([]);
  });
});

describe('actKindsOn', () => {
  it('names today\'s act kinds whose path a guide path covers (root or leaf)', () => {
    expect(actKindsOn(['engineering/release'])).toEqual(['npm publish', 'git push', 'git tag', 'gh release', 'gh pr merge']);
    expect(actKindsOn(['engineering'])).toHaveLength(5);
    expect(actKindsOn(['communication'])).toEqual(['send']);
    expect(actKindsOn(['design/ui'])).toEqual([]);
  });
});

describe('guidePathsIn', () => {
  it('reads the known paths after `dreamcontext guide`, per simple command', () => {
    expect(guidePathsIn('dreamcontext guide engineering/release')).toEqual(['engineering/release']);
    expect(guidePathsIn('dreamcontext guide design ENGINEERING/code/ --json && git push')).toEqual(['design', 'engineering/code']);
    expect(guidePathsIn('dreamcontext guide design/holograms')).toEqual([]);
    expect(guidePathsIn('echo dreamcontext guide design')).toEqual([]);
  });
});

describe('rendering', () => {
  it('a record header names id, type, layer and paths; a member rule names its member', () => {
    expect(renderRecord(rec({ id: 'r1' }), ['engineering/release'])).toBe('[r1] rule · project · engineering/release\nr1 text');
    expect(renderRecord(rec({ id: 'r2', scope: 'member', source: { file: 'member:scout' } }), ['engineering'])).toMatch(/^\[r2\] rule · member:scout · /);
    expect(renderRecord(rec({ id: 'f1', type: 'reference', title: 'Release guide', source: { file: 'knowledge/release.md' } }), ['engineering']))
      .toBe('[f1] reference · project · engineering/release\nRelease guide: read _dream_context/knowledge/release.md');
  });

  it('a pattern is cut to its sections naming the leaf, else its head', () => {
    const text = '# Engineering\n\nLead.\n\n## Release\n\nTag first.\n\n## Tests\n\nGreen always.';
    expect(patternCut(text, ['engineering/release'])).toBe('## Release\n\nTag first.');
    expect(patternCut(text, ['engineering/payments'])).toBe(text);
    const long = `## Other\n\n${'word '.repeat(600)}`;
    expect(patternCut(long, ['engineering/release']).endsWith('…')).toBe(true);
  });

  it('records past the room fold into one line naming the command; injection text carries the paths', () => {
    const many = Array.from({ length: 40 }, (_, i) => rec({ id: `r${i}`, text: 'x'.repeat(300) }));
    const lines = renderRecords(many, ['engineering/release'], 2_000);
    expect(lines.at(-1)).toMatch(/^- … \d+ more: `dreamcontext guide engineering\/release`$/);
    expect(injectionText([], ['design/ui'])).toBeNull();
    expect(injectionText([rec({ id: 'u1', paths: ['design/ui'] })], ['design/ui'])).toMatch(/^Before this design\/ui work/);
  });

  it('member rules reach only their own member', () => {
    const list = [rec({ id: 'p' }), rec({ id: 'm1', scope: 'member', source: { file: 'member:scout' } }), rec({ id: 'm2', scope: 'member', source: { file: 'member:other' } })];
    expect(forSessionMember(list, 'scout').map((r) => r.id)).toEqual(['p', 'm1']);
    expect(forSessionMember(list, null).map((r) => r.id)).toEqual(['p']);
  });

  it('the update notice is hidden; a soul without one is unchanged byte for byte', () => {
    const soul = '# Soul\n\n<!-- dc:update-notice -->\nThis brain uses a newer dreamcontext memory; update the app.\n<!-- /dc:update-notice -->\n- Be brief.\n';
    expect(stripUpdateNotice(soul)).toBe('# Soul\n\n- Be brief.\n');
    expect(stripUpdateNotice('# Soul\n- Be brief.\n')).toBe('# Soul\n- Be brief.\n');
  });

  it('the per-turn line names the five roots and guide, no em dash', () => {
    for (const r of ['design', 'engineering', 'writing', 'communication', 'presentation']) expect(GUIDE_TURN_LINE).toContain(r);
    expect(GUIDE_TURN_LINE).toContain('dreamcontext guide <path>');
    expect(GUIDE_TURN_LINE).not.toContain('—');
  });
});
