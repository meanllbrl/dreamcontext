/**
 * Studio reach (task studio-ajan-farkindalik, owner 2026-12-08: "bu studio kısmını tüm agent'lar
 * kullanmaları gerektiğini biliyorlar mı"). Fresh `claude -p --model opus` probes in a scratch vault,
 * asked for an image, a video and "last week's blue terminal video", reached Studio 0 times of 3:
 * the rules sat in the design skill's `studio.md`, which nothing an agent sees without loading a
 * skill named. One source, pointers everywhere an agent looks:
 *  - the core and design skill DESCRIPTIONS (every Claude, Codex and Antigravity agent sees those);
 *  - the media skills an agent does load for the work (one pointer line, never a copy of the rules);
 *  - the chat briefing, full and a Super child's lean one, through ONE constant (STUDIO_CHAT_LINE);
 *  - a `studio` chat button that opens the asset on the Design page.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import matter from 'gray-matter';
import { STUDIO_CHAT_LINE } from '../../src/lib/studio/pointer.js';
import { CHAT_SURFACE_BRIEFING, appChatBriefing, superChildSurfaceBriefing } from '../../src/server/chat-surface.js';
import { parseChatActions, toAction } from '../../dashboard/src/components/sleepy/chat/chatActions.js';
import { parseViewId } from '../../dashboard/src/pages/design/designModel.js';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (...p: string[]): string => readFileSync(join(ROOT, ...p), 'utf-8');
const description = (skill: string): string => String(matter(read(skill, 'SKILL.md')).data.description).replace(/\s+/g, ' ');
const MEDIA_SKILLS = ['skill-image-generation-craft', 'skill-video-remotion', 'skill-video-edit-patterns', 'skill-video-ffmpeg'];

describe('skills: every agent sees Studio without loading anything', () => {
  it('the core skill description sends every image or video to Studio', () => {
    const d = description('skill');
    expect(d).toMatch(/image or video/);
    expect(d).toContain('Studio');
    expect(d).toContain('`studio.md`');
    expect(d).toContain('`media find`');
  });

  it('the design skill description names studio and its file', () => {
    const d = description('skill-design');
    expect(d).toMatch(/studio \(any image or video/);
    expect(d).toContain('`studio.md`');
    expect(read('skill-design', 'SKILL.md')).toMatch(/\| [^\n]*image or a video in Studio[^\n]*`studio\.md` \|/);
  });

  it('each media skill points to studio.md in its first lines, and never copies the rules', () => {
    for (const s of MEDIA_SKILLS) {
      const body = matter(read(s, 'SKILL.md')).content;
      const head = body.split('\n').slice(0, 6).join('\n');
      expect(head, s).toMatch(/In a dreamcontext project the result lives in Studio[^\n]*`studio\.md`/);
      // A pointer, not a second copy: the comment loop and the layers map live in studio.md only.
      expect(body, s).not.toMatch(/whiteboard comments list/);
      expect(body, s).not.toMatch(/"drives": true/);
    }
  });

  it('studio.md is the one source: it says so, covers a new asset, an old one, and the button', () => {
    const md = read('skill-design', 'studio.md');
    expect(md).toMatch(/one source of the Studio rules/);
    expect(md).toContain('studio add "<name>" --kind image');
    expect(md).toContain('studio version add <slug> <file>');
    expect(md).not.toContain('studio gen');
    expect(md).toContain('media find "<words>"');
    expect(md).toContain('"action": "studio"');
    const block = /```dream-actions\n([\s\S]*?)\n```/.exec(md)![1].replace('<asset slug>', 'blue-terminal');
    expect(parseChatActions('```dream-actions\n' + block + '\n```').actions).toEqual([
      { label: 'Open in Studio', action: 'studio', id: 'blue-terminal' },
    ]);
  });
});

describe('chat briefing: one line, every chat', () => {
  it('the full briefing carries the line once, and the button', () => {
    expect(CHAT_SURFACE_BRIEFING.split(STUDIO_CHAT_LINE).length).toBe(2);
    expect(CHAT_SURFACE_BRIEFING).toContain("`studio` takes a Studio asset's `id`");
  });

  it("a Super child's lean briefing carries the same line and the button", () => {
    const lean = superChildSurfaceBriefing('/x/surface-reference.md');
    expect(lean.split(STUDIO_CHAT_LINE).length).toBe(2);
    expect(STUDIO_CHAT_LINE).toContain('a `studio` button (`id`: the asset slug)');
  });

  it('the line only points: the rules are in studio.md', () => {
    expect(STUDIO_CHAT_LINE).toContain("the design skill's `studio.md`");
    expect(STUDIO_CHAT_LINE).toContain('uretim-araclari');
    expect(STUDIO_CHAT_LINE).not.toContain('studio gen');
    // 420 → 560 (2026-12-14, studio-yapi): +1 sentence, an app screen is a screen of its design,
    // never a Studio image, with its capture command (a Super child's design had fallen to Home).
    expect(STUDIO_CHAT_LINE.length).toBeLessThan(560);
  });

  it("an app window says it cannot draw the studio button", () => {
    const app = appChatBriefing({ name: 'A', slug: 'a', appRoot: '/a', dataDir: '/d', own: true });
    expect(app).toContain('`knowledge` and `studio` buttons');
  });
});

describe('the studio button', () => {
  it('takes an asset slug and opens the Design page on it', () => {
    const a = toAction({ label: 'Open in Studio', action: 'studio', id: 'blue-terminal' });
    expect(a).toEqual({ label: 'Open in Studio', action: 'studio', id: 'blue-terminal' });
    expect(parseViewId(`asset:${a!.id}`)).toEqual({ kind: 'asset', slug: 'blue-terminal' });
  });

  it('drops a button whose id is not an asset slug', () => {
    for (const id of ['', 'Blue', '../x', '-a', 'a b', 'x'.repeat(101)]) {
      expect(toAction({ label: 'x', action: 'studio', id }), id).toBeNull();
    }
    expect(toAction({ label: 'x', action: 'studio', path: 'a' })).toBeNull();
  });
});
