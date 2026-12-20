import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildSectionMap, renderHeadingList, longReadNote, resetSectionMapMemo, sectionMapFor, LONG_FILE_CHARS,
} from '../../src/lib/section-map.js';
import { memoryRead, pickSections, resolveBrainFile, titleAndSummary } from '../../src/lib/memory-read.js';
import { longFileLines } from '../../src/lib/recall-render.js';

const pad = (n: number): string => `${'word '.repeat(Math.ceil(n / 5))}\n`;

function longDoc(): string {
  return [
    '---',
    'name: Release checklist',
    'description: "How a cut ships. Second sentence."',
    '---',
    '# Release checklist',
    'Intro line.',
    '## Beta',
    pad(4000),
    '### Beta tag',
    pad(2000),
    '```bash',
    '# not a heading',
    '```',
    '## Stable',
    pad(5000),
    '## Rollback',
    'Undo a cut.',
  ].join('\n');
}

describe('buildSectionMap', () => {
  it('maps headings 1-3 with 1-based line ranges, skipping frontmatter and fenced code', () => {
    const text = longDoc();
    const map = buildSectionMap(text);
    expect(map.sections.map((s) => s.heading)).toEqual(['Release checklist', 'Beta', 'Beta tag', 'Stable', 'Rollback']);
    const lines = text.split('\n');
    for (const s of map.sections) expect(lines[s.start - 1]).toMatch(/^#{1,3} /);
    const beta = map.sections[1]!;
    expect(beta.end).toBe(map.sections[2]!.start - 1);
    expect(map.sections.at(-1)!.end).toBe(lines.length);
    expect(map.introEnd).toBe(4);
  });
});

describe('renderHeadingList', () => {
  it('names every heading with range and size, marks the matched one, ends with the read command', () => {
    const map = buildSectionMap(longDoc());
    const out = renderHeadingList(map, { file: 'knowledge/rel.md', matched: '## Stable' });
    expect(out.some((l) => /§ L\d+-\d+ \(\d+k?\)  ?Stable  ← matched/.test(l))).toBe(true);
    expect(out.at(-1)).toContain('dreamcontext memory read knowledge/rel.md --sections');
    expect(out.at(-1)).toContain('Never read it whole');
  });

  it('stays inside its room and counts the rest', () => {
    const many = Array.from({ length: 80 }, (_, i) => `## Heading number ${i}\n${pad(200)}`).join('\n');
    const out = renderHeadingList(buildSectionMap(many), { room: 400, file: 'k.md' });
    const listed = out.filter((l) => l.includes('§ L'));
    expect(listed.join('\n').length).toBeLessThanOrEqual(400 + 80);
    expect(out.some((l) => /… \d+ more headings/.test(l))).toBe(true);
  });
});

describe('pickSections / memoryRead', () => {
  let dir: string;
  let root: string;
  const realHome = process.env.HOME;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dc-secmap-'));
    root = join(dir, 'proj', '_dream_context');
    mkdirSync(join(root, 'knowledge'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'rel.md'), longDoc());
    process.env.HOME = join(dir, 'home');
    resetSectionMapMemo();
  });
  afterEach(() => { process.env.HOME = realHome; rmSync(dir, { recursive: true, force: true }); });

  it('prints only the asked headings, each with its sub-headings, several in one call', () => {
    const r = memoryRead(root, 'knowledge/rel.md', 'beta|rollback');
    expect(r.code).toBe(0);
    expect(r.text).toContain('§ Beta (L');
    expect(r.text).toContain('### Beta tag');
    expect(r.text).toContain('Undo a cut.');
    expect(r.text).not.toContain('## Stable');
  });

  it('a line range works, and a name that matches nothing lists the headings', () => {
    const text = longDoc();
    const map = buildSectionMap(text);
    expect(pickSections(text, map, ['L5-6']).blocks[0]!.text).toBe('# Release checklist\nIntro line.');
    const r = memoryRead(root, '_dream_context/knowledge/rel.md', 'nope');
    expect(r.code).toBe(1);
    expect(r.text).toContain('No heading matched: nope');
    expect(r.text).toContain('Stable');
  });

  it('no --sections lists title, summary and every heading', () => {
    const r = memoryRead(root, 'knowledge/rel.md');
    expect(r.code).toBe(0);
    expect(r.text).toContain('Release checklist: How a cut ships.');
    expect(r.text).toContain('Beta tag');
    expect(titleAndSummary(longDoc()).summary).toBe('How a cut ships.');
  });

  it('refuses a link, a path with .., and a non-markdown file', () => {
    symlinkSync(join(root, 'knowledge', 'rel.md'), join(root, 'knowledge', 'link.md'));
    expect(resolveBrainFile(root, 'knowledge/link.md')).toHaveProperty('error');
    expect(resolveBrainFile(root, '../x.md')).toHaveProperty('error');
    expect(resolveBrainFile(root, 'core/RULES.json')).toHaveProperty('error');
    expect(resolveBrainFile(root, 'knowledge/rel.md')).toEqual({ abs: join(root, 'knowledge', 'rel.md'), shown: 'knowledge/rel.md' });
  });

  it('a recall hit on a long file gets the heading list; a short one does not', () => {
    const abs = join(root, 'knowledge', 'rel.md');
    const lines = longFileLines({ type: 'knowledge', path: abs, relPath: 'knowledge/rel.md' }, 'Stable', undefined);
    expect(lines.some((l) => l.includes('Stable  ← matched'))).toBe(true);
    writeFileSync(join(root, 'knowledge', 'short.md'), '# Short\n## A\nx\n## B\ny\n');
    expect(longFileLines({ type: 'knowledge', path: join(root, 'knowledge', 'short.md'), relPath: 'knowledge/short.md' })).toEqual([]);
    expect(longFileLines({ type: 'insight', path: abs, relPath: 'knowledge/rel.md' })).toEqual([]);
  });

  it('a whole Read of a long brain file carries its headings; a ranged Read or a short file does not', () => {
    const home = join(dir, 'home');
    const abs = join(root, 'knowledge', 'rel.md');
    expect(LONG_FILE_CHARS).toBeLessThan(longDoc().length);
    const note = longReadNote('Read', { file_path: abs }, { home });
    expect(note).toContain('Long brain file read whole');
    expect(note).toContain('dreamcontext memory read _dream_context/knowledge/rel.md');
    expect(longReadNote('Read', { file_path: abs, offset: 10, limit: 50 }, { home })).toBeNull();
    expect(longReadNote('Edit', { file_path: abs }, { home })).toBeNull();
    expect(longReadNote('Read', { file_path: join(root, 'core', 'CHANGELOG.json') }, { home })).toContain('changelog list');
    expect(longReadNote('Read', { file_path: join(root, 'core', 'RELEASES.json') }, { home })).toContain('core releases list');
    // Cached: a second ask answers from the map cache.
    expect(sectionMapFor(abs, { home })).not.toBeNull();
  });
});

describe('titleAndSummary', () => {
  it('reads a folded YAML description (>-)', () => {
    const t = '---\nname: release-publish-checklist\ndescription: >-\n  How a cut ships. Then more.\n  Second line.\ntype: pattern\n---\n# X\n';
    expect(titleAndSummary(t)).toEqual({ title: 'release-publish-checklist', summary: 'How a cut ships.' });
  });
});

describe('the Read hook and the prompt budget (review r1)', () => {
  let dir: string;
  const realHome = process.env.HOME;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dc-secmap2-')); process.env.HOME = join(dir, 'home'); resetSectionMapMemo(); });
  afterEach(() => { process.env.HOME = realHome; rmSync(dir, { recursive: true, force: true }); });

  it('the hook table installs a Read matcher that runs read-note, and it is not counted as a gate', async () => {
    const { HOOK_SPECS, PRE_TOOL_USE_ENTRIES } = await import('../../src/cli/commands/install-skill.js');
    const read = HOOK_SPECS.find((s) => s.event === 'PreToolUse' && s.matcher === 'Read');
    expect(read?.command).toContain('hook read-note');
    expect(PRE_TOOL_USE_ENTRIES.some((e) => e.matcher === 'Read')).toBe(false);
  });

  it('read-note answers a whole Read of a long brain file in Claude\'s JSON, and nothing else', async () => {
    const { readNoteAnswer } = await import('../../src/cli/read-note-run.js');
    const root = join(dir, 'p', '_dream_context');
    mkdirSync(join(root, 'knowledge'), { recursive: true });
    const abs = join(root, 'knowledge', 'rel.md');
    writeFileSync(abs, longDoc());
    const out = readNoteAnswer(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: abs } }));
    const parsed = JSON.parse(out!) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(parsed.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(parsed.hookSpecificOutput.additionalContext).toContain('§ L');
    expect(readNoteAnswer(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: abs, limit: 20 } }))).toBeNull();
    expect(readNoteAnswer(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }))).toBeNull();
    expect(readNoteAnswer('not json')).toBeNull();
  });

  it('three long hits in the judged block stay small, keep their path lines and the matched heading', async () => {
    const { renderJudgedBlock, HOOK_HEADING_ROOM } = await import('../../src/lib/recall-render.js');
    const root = join(dir, 'p', '_dream_context');
    mkdirSync(join(root, 'knowledge', 'features'), { recursive: true });
    const many = `---\nname: big\n---\n# Big\n${Array.from({ length: 120 }, (_, i) => `## Section number ${i} with a long enough title\n${pad(1500)}`).join('\n')}`;
    const hits = [0, 1, 2].map((i) => {
      const rel = `knowledge/features/big-${i}.md`;
      writeFileSync(join(root, rel), many);
      return {
        key: `k${i}`, level: 2 as const, reason: 'it answers the turn',
        section: { heading: 'Section number 77 with a long enough title', text: 'passage text' },
        doc: { type: 'feature' as const, path: join(root, rel), relPath: rel, slug: `big-${i}`, title: 'Big', description: '', tags: [], bodyChars: many.length, section: { heading: '', text: '' } },
      };
    });
    const block = renderJudgedBlock(hits as never, 'judged').join('\n');
    for (let i = 0; i < 3; i++) expect(block).toContain(`knowledge/features/big-${i}.md`);
    expect(block.match(/Section number 77 with a long enough title {2}← matched/g)).toHaveLength(3);
    // Per hit: the heading room, the "more" line and the one hint line.
    expect(block.length).toBeLessThan(3 * (HOOK_HEADING_ROOM + 400));
  });

  it('a short name never matches by part; a level-1 title is its own lines, not the whole file', () => {
    const text = longDoc();
    const map = buildSectionMap(text);
    expect(pickSections(text, map, ['a']).blocks).toEqual([]);
    const title = pickSections(text, map, ['Release checklist']).blocks[0]!;
    expect(title.text).toBe('# Release checklist\nIntro line.');
  });
});
