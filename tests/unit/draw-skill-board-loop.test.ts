import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kitTopics, readKitTopic, readQuickEditSkill, loadBuilder } from '../../src/lib/whiteboards/spec-draw.js';

/**
 * The draw skill's core page (criterion 7): at most 4 KB, it holds the board loop (read a piece,
 * never the whole board), the five design rules and everything it routed before; `kit --topic`
 * prints one section of the references; the quick edit still gets the spec types and the rules.
 */

const DIR = join(__dirname, '..', '..', 'skill-draw');
const SKILL = readFileSync(join(DIR, 'SKILL.md'), 'utf-8');

describe('skill-draw/SKILL.md core', () => {
  it('is at most 4 KB', () => {
    expect(Buffer.byteLength(SKILL)).toBeLessThanOrEqual(4096);
  });

  it('holds the board loop: outline, section, focus, in-place writes, mockup, render-and-read', () => {
    for (const s of [
      'whiteboard show <board>',
      'show <board> --section <id>',
      'whiteboard focus <board> --ids <a,b>',
      '--replace <section>',
      '--image new.png',
      'whiteboard mockup <board> a.html b.html --section <tag>',
      '--refresh <id>',
      'whiteboard render <board> --section <id> --out look.png',
      'READ it',
    ]) expect(SKILL, s).toContain(s);
  });

  it('holds the five rules and what it routed before', () => {
    expect(SKILL).toContain('## 3. Five design rules');
    expect(SKILL.match(/^[1-5]\. /gm)?.length).toBeGreaterThanOrEqual(10); // loop + rules
    for (const s of [
      'references/excalidraw.md', 'references/format.md', 'references/chat-html.md', 'references/whiteboards.md',
      'insight', 'Never hand-write Excalidraw scene JSON', 'Never write a whiteboard file directly',
      'Never open a browser to check a drawing', 'whiteboard export <board> --split tags',
      '.claude/skills/draw/scripts/build_excalidraw.js',
      'A board agent edits a screen in its scratch folder, then `--replace`',
      'never a browser script of your own',
    ]) expect(SKILL, s).toContain(s);
  });
});

describe('whiteboard kit --topic', () => {
  it('every section of the three references is a topic; a shared heading gets its file as prefix', () => {
    const names = kitTopics(DIR).map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('big-boards-sections-focus-in-place-writes-mockups');
    expect(names).toContain('excalidraw-writing-for-a-board');
    expect(names).toContain('whiteboard-kit-writing-for-a-board');
  });

  it('prints one section, and only it', () => {
    const t = readKitTopic('big-boards-sections-focus-in-place-writes-mockups', DIR);
    expect(t).toContain('<!-- skill-draw/references/whiteboards.md -->');
    expect(t).toContain('## Big boards');
    expect(t).not.toContain('## Editing');
    expect(Buffer.byteLength(t)).toBeLessThan(6000);
  });

  it('a heading spelled as words finds its topic; a wrong name lists them', () => {
    expect(readKitTopic('The loop', DIR)).toContain('## The loop');
    expect(() => readKitTopic('nope', DIR)).toThrow(/Topics:[\s\S]*the-loop/);
  });
});

describe('the quick edit still gets the spec types and the five rules', () => {
  it('readQuickEditSkill', () => {
    const text = readQuickEditSkill(DIR);
    expect(text).toContain('## 3. Five design rules');
    expect(text).toContain('Use a builder');
    for (const type of loadBuilder(DIR).SPEC_TYPES.slice(0, 5)) expect(text).toContain(type);
  });
});
