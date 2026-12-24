/**
 * An agent's answer reads the same in the Super chat, a Threads post and an AI Team member's chat
 * (owner 2026-12-23). The renderer was shared and the reading style was not: Threads drew the same
 * words at 13px. These tests keep the surfaces from drifting apart again: the same markup in each
 * surface's own containers, under the app's real stylesheets, measured in a real browser.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { marked } from 'marked';
import { answerFileGroups } from '../../dashboard/src/components/sleepy/chat/AnswerFiles.js';

const D = join(fileURLToPath(new URL('.', import.meta.url)), '../../dashboard/src');
const src = (rel: string) => readFileSync(join(D, rel), 'utf8');

const GLOBAL = ['styles/reset.css', 'styles/tokens.css', 'styles/phoneGlass.css', 'components/core/MarkdownPreview.css'];
const SURFACES = [
  'components/sleepy/ChatPane.css', 'components/sleepy/chat/cards.css', 'components/agents/AgentsFeed.css',
  'components/threads/threads.css', 'pages/AiTeamPage.css', 'components/sleepy/chat/PresentRow.css', 'components/phone/phoneChat.css',
];
const MD = ['One paragraph with **bold** and a [link](https://example.test).', 'A second paragraph.', '## A heading', '- one\n- two\n- three', '1. first\n2. second', '> a quote', '| a | b |\n| --- | --- |\n| 1 | 2 |', '```bash\nnpm test\n```', 'The last with `code`.'].join('\n\n');

/** The words inside each surface's own containers (the class names its component writes). */
const body = `<div class="md-preview"><div class="markdown-body">${marked.parse(MD, { async: false })}</div></div>`;
const CHAT = `<div class="chat-pane"><div class="chat-scroll"><div class="chat-msg-assistant-row"><div class="answer-prose chat-msg-assistant-body">${body}</div></div></div></div>`;
const READING = `<div class="answer-prose answer-reading">${body}</div>`;
const HOSTS: Record<string, string> = {
  'the Threads feed': `<div class="threads-window"><div class="th-stream"><article class="th-msg"><div class="th-mb">${READING}</div></article></div></div>`,
  'the thread panel on the phone': `<div class="threads-window" data-phone="true"><aside class="th-thread"><div class="th-tbody"><article class="th-msg"><div class="th-mb">${READING}</div></article></div></aside></div>`,
  'the phone conversation': `<div class="threads-window" data-phone="true" data-tab="true"><div class="th-pchat-stream"><article class="th-msg"><div class="th-mb">${READING}</div></article></div></div>`,
  "the phone tab's feed": `<div class="threads-window" data-phone="true" data-tab="true"><div class="th-stream"><article class="th-msg"><div class="th-mb">${READING}</div></article></div></div>`,
  "an AI Team member's chat": `<section class="aiteam-convo chat-pane"><div class="aiteam-col"><article class="agent-msg"><div class="agent-msg-body"><div class="answer-prose answer-reading agent-msg-md--blocks">${body}</div></div></article></div></section>`,
};

type Read = Record<string, string>;
const PARTS = ['p', 'ul', 'ol', 'li', 'h2', 'strong', 'blockquote', 'table', 'td', 'pre', 'pre code', 'p code', 'a'];
const PROPS = ['font-size', 'line-height', 'font-weight', 'margin-top', 'margin-bottom', 'padding-left', 'color', 'background-color'];

const drawn = existsSync(chromium.executablePath());
describe.skipIf(!drawn)('the same post, measured in every surface', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); }, 60_000);
  afterAll(async () => { await browser?.close(); });

  const read = async (html: string, width: number, glass: boolean, css: string[]): Promise<Read> => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.setContent(`<html data-theme="light"><head>${css.map((f) => `<style>${src(f).replace(/@import[^;]+;/g, '')}</style>`).join('')}</head><body${glass ? ' data-phone="true" data-phone-glass="phone"' : ''}>${html}</body></html>`);
      return await page.evaluate(([parts, props]) => {
        const root = document.querySelector('.markdown-body')!;
        const out: Record<string, string> = {};
        for (const part of parts) {
          const c = getComputedStyle(root.querySelector(part)!);
          for (const prop of props) out[`${part} ${prop}`] = c.getPropertyValue(prop);
        }
        out['last block margin'] = getComputedStyle(root.lastElementChild!).marginBottom;
        // The widest a line may get, on a surface with room to spare.
        const prose = root.closest('.answer-prose') as HTMLElement;
        prose.parentElement!.style.cssText = 'width:1200px;max-width:none;flex:none;padding:0;border:0;display:block';
        out['line width'] = String(prose.getBoundingClientRect().width);
        return out;
      }, [PARTS, PROPS] as const);
    } finally { await page.close(); }
  };

  for (const [name, html] of Object.entries(HOSTS)) {
    for (const [width, glass] of [[1440, false], [390, true]] as const) {
      it(`${name} reads as the Super chat does at ${width}`, async () => {
        const chat = await read(CHAT, width, glass, [...GLOBAL, ...SURFACES]);
        const here = await read(html, width, glass, [...GLOBAL, ...SURFACES]);
        // The chat's row caps its line from outside; the width rule itself is compared below.
        delete chat['line width']; const cap = here['line width']; delete here['line width'];
        expect(here).toEqual(chat);
        expect(chat['p font-size']).toBe('16px');
        expect(cap).toBe('800');
      }, 30_000);
    }
  }

  it('does not hang on the order the stylesheets load in', async () => {
    const host = HOSTS['the Threads feed'];
    expect(await read(host, 1440, false, [...GLOBAL, ...[...SURFACES].reverse()])).toEqual(await read(host, 1440, false, [...GLOBAL, ...SURFACES]));
  }, 30_000);
});

describe('one reading style, one place', () => {
  it('the three surfaces draw it, and none keeps a size of its own', () => {
    expect(src('components/sleepy/chat/TranscriptItem.tsx')).toContain('<AnswerBody className="chat-msg-assistant-body"');
    expect(src('components/threads/ThreadMessage.tsx')).toContain('<AnswerBody reading');
    expect(src('components/threads/PhoneThreadsChat.tsx')).toContain('<ThreadPostMessage');
    expect(src('components/aiteam/TeamConversation.tsx')).toContain('<AgentProse text={item.text} blocks reading />');
    expect(src('pages/AiTeamPage.css')).not.toMatch(/\.markdown-body/);
    // The one exception is the tablet window's two-line preview, small on purpose.
    const rules = src('components/threads/threads.css').split('\n').filter((l) => /\.markdown-body|--answer-/.test(l));
    expect(rules.length).toBeGreaterThan(0);
    for (const l of rules) expect(l).toContain('.threads-window[data-phone]:not([data-tab]) .th-stream');
    expect(src('components/sleepy/chat/cards.css')).toMatch(/\.chat-scroll,\n\.answer-reading \{\n\s+--answer-text:/);
  });
});

describe("a message's files go to the chat's own parts", () => {
  const files = ['a/1.png', 'a/report.pdf', 'a/2.JPG', 'a/clip.mp4', 'a/voice.mp3', 'a/plan.excalidraw.md', 'a/page.html', 'a/notes.md', 'a/1.png'];
  it('the Mac: the pictures are one group in order, a clip and a sound play, the rest are chips', () => {
    const g = answerFileGroups(files, false);
    expect(g.group.map((x) => x.path)).toEqual(['a/1.png', 'a/2.JPG']);
    expect(g.media).toEqual(['a/clip.mp4', 'a/voice.mp3']);
    expect(g.pages).toEqual([]);
    expect(g.chips.map((x) => [x.path, x.kind])).toEqual([['a/report.pdf', 'pdf'], ['a/plan.excalidraw.md', 'board'], ['a/page.html', 'html'], ['a/notes.md', 'doc']]);
  });
  it('the glass phone: a PDF and a board sit with the pictures, a page is a row that names it', () => {
    const g = answerFileGroups(files, true);
    expect(g.group.map((x) => x.path)).toEqual(['a/1.png', 'a/report.pdf', 'a/2.JPG', 'a/plan.excalidraw.md']);
    expect(g.pages).toEqual(['a/page.html']);
    expect(g.chips.map((x) => x.path)).toEqual(['a/notes.md']);
  });
  it('a picture that did not load keeps its room in the group and says so there', () => {
    expect(src('components/sleepy/chat/AnswerFiles.tsx')).toContain('missing={(path) => <AnswerMedia paths={[path]} />}');
    expect(src('components/sleepy/chat/PresentRow.tsx')).toMatch(/missing && lost\.has\(c\.path\) \? \(\s*<div key=\{c\.path\} className="pg-present-preview-cell pg-present-preview-missing">/);
    // The room is set by how many there are, never by a picture that has yet to load.
    for (const n of ['1', '2', '3']) expect(src('components/sleepy/chat/PresentRow.css')).toMatch(new RegExp(`\\.answer-files \\.pg-present-preview[^{]*data-count='${n}'[^{]*\\{ aspect-ratio:`));
  });
  it('Threads has no file card of its own left', () => {
    for (const f of ['threads.css', 'ThreadMessage.tsx', 'PhoneThreadsChat.tsx', 'ThreadsFeed.tsx', 'ThreadPanel.tsx']) {
      expect(src(`components/threads/${f}`), f).not.toMatch(/th-file|fileCard/);
    }
  });
});
