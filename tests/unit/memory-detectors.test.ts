import { describe, expect, it } from 'vitest';
import {
  ACT_PATHS, FILE_WHOLE_MAX, GUIDE_TURN_LINE, INJECT_MAX_CHARS, actKindsOn, detect, forSessionMember, guidePathsIn, injectionText, matchQuery, recordForm, renderRecord, renderRecords,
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
    // Query words never become paths (guide-daraltma C6).
    expect(guidePathsIn('dreamcontext guide engineering/release beta')).toEqual(['engineering/release']);
    expect(guidePathsIn('dreamcontext guide engineering/release "beta release"')).toEqual(['engineering/release']);
    // The CLI refuses a call with an unknown slash path: nothing shown, nothing served.
    expect(guidePathsIn('dreamcontext guide engineering/release dev/beta')).toEqual([]);
  });
});

describe('rendering', () => {
  it('a record header names id, type, layer and paths; a member rule names its member', () => {
    expect(renderRecord(rec({ id: 'r1' }), ['engineering/release'])).toBe('[r1] rule · project · engineering/release\nr1 text');
    expect(renderRecord(rec({ id: 'r2', scope: 'member', source: { file: 'member:scout' } }), ['engineering'])).toMatch(/^\[r2\] rule · member:scout · /);
    // A non-file record prints whole whatever its type (a V2 live fact is a 'reference'; guide-daraltma D4).
    expect(renderRecord(rec({ id: 'f1', type: 'reference', title: 'Release guide', source: { file: 'core/records.jsonl' } }), ['engineering']))
      .toBe('[f1] reference · project · engineering/release\nf1 text');
    expect(renderRecord(rec({ id: 'file:knowledge/release.md', type: 'reference', title: 'Release guide', text: 'r'.repeat(700), source: { file: 'knowledge/release.md' } }), ['engineering']))
      .toBe('[file:knowledge/release.md] reference · project · engineering/release\nRelease guide: read _dream_context/knowledge/release.md');
  });

  it('a file record prints whole up to FILE_WHOLE_MAX, longer as one pointer line; a root pattern file and every non-file record print whole (guide-daraltma D1, D2, D4)', () => {
    const short = rec({ id: 'file:knowledge/patterns/freeze.md', type: 'pattern', title: 'Freeze', text: '## Rule\n\nFreeze a passing artifact.', source: { file: 'knowledge/patterns/freeze.md' } });
    expect(recordForm(short)).toBe('whole');
    expect(renderRecord(short, ['engineering/release'])).toBe('[file:knowledge/patterns/freeze.md] pattern · project · engineering/release\n## Rule\n\nFreeze a passing artifact.');
    const longText = `## Release\n\n${'Tag first. '.repeat(100)}\n\n## Tests\n\nGreen always.`;
    const long = rec({ id: 'file:knowledge/patterns/release.md', type: 'pattern', title: 'Release checklist', summary: 'How a release is cut.', text: longText, source: { file: 'knowledge/patterns/release.md' } });
    expect(longText.length).toBeGreaterThan(FILE_WHOLE_MAX);
    expect(recordForm(long)).toBe('pointer');
    expect(renderRecord(long, ['engineering/release'])).toBe('[file:knowledge/patterns/release.md] pattern · project · engineering/release\nRelease checklist: How a release is cut. (read _dream_context/knowledge/patterns/release.md)');
    const rootPattern = rec({ id: 'file:knowledge/patterns/engineering.md', type: 'pattern', text: longText, source: { file: 'knowledge/patterns/engineering.md' } });
    expect(recordForm(rootPattern)).toBe('whole');
    expect(recordForm(rec({ id: 'b-1', type: 'decision', text: 'x'.repeat(5_000) }))).toBe('whole');
  });

  it('a query matches title, summary, headings and body as whole folded words and names the matching sections (D6)', () => {
    const r = rec({ id: 'file:k.md', type: 'decision', title: 'Release checklist', summary: 'How a release is cut.', text: '## Branch model: dev, beta, main\n\nBeta first.\n\n## Signing\n\nNotarize.', source: { file: 'k.md' } });
    expect(matchQuery(r, ['BETA'])).toEqual({ score: 3, sections: ['Branch model: dev, beta, main'] });
    expect(matchQuery(r, ['release'])).toEqual({ score: 3, sections: [] });
    expect(matchQuery(r, ['alphabet'])).toBeNull();
    expect(matchQuery(r, ['bet'])).toBeNull();
    const tr = rec({ id: 'file:t.md', type: 'decision', text: '## Yayın sırası\n\nÖnce beta.', source: { file: 't.md' } });
    expect(matchQuery(tr, ['yayin'])?.sections).toEqual(['Yayın sırası']);
  });

  it('renderRecords never exceeds its room for any input (C5): a huge file first, a huge bullet first, many mixed', () => {
    const huge = rec({ id: 'file:knowledge/huge.md', type: 'decision', title: 'Huge', text: 'y'.repeat(100_000), source: { file: 'knowledge/huge.md' } });
    const bullet = rec({ id: 'b-big', type: 'decision', title: 'Big bullet', text: 'z'.repeat(5_000), source: { file: 'core/2.memory.md' } });
    const mixed = Array.from({ length: 50 }, (_, i) => (i % 3 === 0
      ? rec({ id: `file:k${i}.md`, type: 'pattern', text: 'p'.repeat(2_000), source: { file: `k${i}.md` } })
      : rec({ id: `r${i}`, text: 'r'.repeat(300) })));
    const size = (lines: string[]): number => lines.reduce((n, l) => n + l.length + 2, 0);
    for (const [name, list, max] of [
      ['huge first', [huge, rec({ id: 'r1' })], 2_000],
      ['bullet first', [bullet, rec({ id: 'r1' }), rec({ id: 'r2' })], 1_000],
      ['mixed', mixed, 6_000],
      ['tiny room', [bullet], 40],
    ] as const) {
      const lines = renderRecords(list, ['engineering/release'], max);
      expect(size(lines), name).toBeLessThanOrEqual(max);
    }
    // The bullet that does not fit is shown by its pointer, the rest still listed.
    const lines = renderRecords([bullet, rec({ id: 'r1' })], ['engineering/release'], 1_000);
    expect(lines[0]).toBe('[b-big] decision · project · engineering/release\nBig bullet: dreamcontext guide engineering/release');
    // A short reference file is whole, never a pointer (guide-daraltma D1).
    expect(recordForm(rec({ id: 'file:knowledge/n.md', type: 'reference', text: 'Short note.', source: { file: 'knowledge/n.md' } }))).toBe('whole');
    expect(lines[1]).toContain('r1 text');
    // Left-over records still fold into the "more" line.
    expect(renderRecords(mixed, ['engineering/release'], 6_000).at(-1)).toMatch(/^- … \d+ more: `dreamcontext guide engineering\/release`$/);
    const inj = injectionText([huge, bullet, ...mixed], ['engineering/release'])!;
    expect(inj.length).toBeLessThanOrEqual(INJECT_MAX_CHARS);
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
