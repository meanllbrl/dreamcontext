/**
 * What is said in a thread is saved whole, on every path that writes into one, and a short form is
 * made from the whole (owner, 26 Dec: an agent's drawing was cut at 2000 characters when it was
 * saved, so he saw "Drawing, in words:" and half a word). Invented project ("orchard"), scratch HOME.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync, realpathSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = realpathSync(mkdtempSync(`${tmpdir()}/threads-whole-home-`));
});

const resumeWithMessage = vi.hoisted(() => vi.fn(async () => ({ status: 'ok', error: null, result: null as string | null })));
vi.mock('../../src/lib/automations/verdict.js', async (orig) => ({ ...(await orig<object>()), resumeWithMessage }));

import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createProgram } from '../../src/cli/program.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { appendPostEntry, appendThreadEntry, parseDayFile, readPostRecord, readThread, threadEntryContentHash } from '../../src/lib/automations/threads.js';
import { THREAD_ENTRY_MARKER, THREAD_TEXT_MAX_CHARS, THREAD_TEXT_OLD_MAX } from '../../src/lib/automations/types.js';
import { buildRecentHistoryBlock } from '../../src/lib/automations/history.js';
import { buildThreadsFeed, readThreadDetail } from '../../src/lib/threads/feed.js';
import { quotePostFor, sayToChannel, threadPostVerb, threadReplyVerb, THREAD_QUOTE_MAX } from '../../src/lib/threads/handoff.js';
import { plainSnippet } from '../../src/lib/threads/widget-rows.js';
import { CUT_LINE, postInWords, shortMarkdown, shortWords, toldText, withoutCutTail } from '../../src/lib/threads/post-blocks.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { startAutomationReplyJob } from '../../src/server/automation-job.js';
import { onTheWire } from '../../src/server/routes/threads.js';
import { buildPostBody, buildReplyBody } from '../../src/cli/commands/threads.js';
import { threadsParts } from '../../dashboard/src/components/threads/threadsBody.js';

const HOME = homedir();
const PROJECT = join(HOME, 'projects', 'orchard');
const ROOT = join(PROJECT, '_dream_context');
const RUN = '2026-12-26T17:55:00.000Z';

/** The shape of the reply that was cut: words, then one drawing that crosses character 2000. */
const card = (n: number) => `<div style="background:#ffffff;border:1px solid #e8e8e8;border-radius:14px;padding:18px"><b>Görev ${n}: şeftali ağacı</b><div style="color:#646464">İzle, onayla ya da değişiklik iste</div></div>`;
const REPLY = [
  'Haklısın, ekranı baştan düşündüm.', '', '**Asıl sorun:** liste ağır.', '- Bir işte **18 alan** var.', '',
  '```dream-html', `<div class="dc-grid">${Array.from({ length: 32 }, (_, i) => card(i + 1)).join('\n')}</div>`, '```', '',
  'Beğenirsen yarın başlarım. Çığ gibi büyüyen ışık.',
].join('\n');

const main = () => ({ who: { vault: 'orchard', contextRoot: ROOT }, superId: 'main' as const, state: emptySuperState() });

let cwd: string;
beforeEach(() => {
  cwd = process.cwd();
  resetSuperIndex();
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
  rmSync(PROJECT, { recursive: true, force: true });
  mkdirSync(join(ROOT, 'state'), { recursive: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  writeFileSync(join(ROOT, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-orchard', enabled: true }));
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'orchard', path: PROJECT }] }));
  createAutomation(ROOT, { slug: 'digest', title: 'Daily digest', days: 'daily', at: '18:00', prompt: 'Say hello.' });
  resumeWithMessage.mockClear();
});
afterEach(() => { process.chdir(cwd); delete process.env.DREAMCONTEXT_AUTOMATION_RUN; });

async function cli(...argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const spies = (['log', 'error'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); }));
  process.exitCode = undefined;
  process.chdir(PROJECT);
  try { await createProgram().parseAsync(argv, { from: 'user' }); } finally { spies.forEach((s) => s.mockRestore()); }
  const code = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { code, out: lines.join('\n') };
}

/** An entry as the old version left it on disk, or a teammate's file holds it. */
function writeRaw(entry: Record<string, unknown>): void {
  const dir = join(ROOT, 'automations', 'threads', 'digest');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, '2026-12-26-0123456789ab.md'), `${THREAD_ENTRY_MARKER}\n\`\`\`json\n${JSON.stringify(entry)}\n\`\`\`\n\n`);
}
const oldEntry = (text: string, n = 1) => ({ id: `0my4vu3gg_00a${n}AA`, runId: RUN, kind: 'agent', at: '2026-12-26T20:39:06.496Z', text, via: 'cli' });

const cutReply = REPLY.slice(0, THREAD_TEXT_OLD_MAX);

describe('every path that writes into a thread keeps the whole text', () => {
  it('the made-up reply has the shape of the one that was cut', () => {
    expect(REPLY.length).toBeGreaterThan(6000);
    expect(REPLY.indexOf('```dream-html')).toBeLessThan(2000);
    expect(REPLY.lastIndexOf('```')).toBeGreaterThan(2000);
  });

  it('automations post: the post and a follow-up under it', async () => {
    process.env.DREAMCONTEXT_AUTOMATION_RUN = RUN;
    expect((await cli('automations', 'post', 'digest', REPLY, '--title', 'Plan')).code).toBe(0);
    expect((await cli('automations', 'post', 'digest', REPLY)).code).toBe(0);
    expect(readThread(ROOT, 'digest').map((e) => e.text)).toEqual([REPLY, REPLY]);

    const [post] = buildThreadsFeed().posts;
    expect(post.body).toBe(REPLY);
    expect(post.said.map((s) => s.text)).toEqual([REPLY]);
    expect(post.said[0].cut).toBeUndefined();
    expect(threadsParts(post.said[0].text!).map((p) => p.kind)).toEqual(['md', 'drawing', 'md']);
  });

  it('an answer he gets with no post of its own (the turn\'s last words)', async () => {
    const ask = appendThreadEntry(ROOT, 'digest', { runId: RUN, kind: 'user', text: 'Baştan düşün.', via: 'dashboard' });
    resumeWithMessage.mockResolvedValueOnce({ status: 'ok', error: null, result: REPLY });
    startAutomationReplyJob(ROOT, 'digest', { runId: RUN, text: 'Baştan düşün.', entryId: ask.id });
    await vi.waitFor(() => expect(readThread(ROOT, 'digest').some((e) => e.kind === 'agent')).toBe(true));
    expect(readThread(ROOT, 'digest').find((e) => e.kind === 'agent')?.text).toBe(REPLY);
  });

  it('threads post and threads reply', async () => {
    const posted = await threadPostVerb(main(), { title: 'Plan', body: REPLY });
    expect(posted).toMatchObject({ ok: true });
    const ref = String((posted as { result: { ref: string } }).result.ref);
    expect(await threadReplyVerb(main(), { ref, text: REPLY })).toMatchObject({ ok: true });
    const detail = readThreadDetail(ref)!;
    expect(detail.post.body).toBe(REPLY);
    expect(detail.replies.map((r) => (r as { text: string }).text)).toEqual([REPLY]);
  });

  it('the list sends a reply\'s words once, and leaves its record\'s other entries alone', async () => {
    const posted = await threadPostVerb(main(), { title: 'Plan', body: REPLY });
    const ref = String((posted as { result: { ref: string } }).result.ref);
    await threadReplyVerb(main(), { ref, text: REPLY });
    const [post] = buildThreadsFeed().posts;
    const sent = onTheWire(post);
    expect(sent.body).toBe(REPLY);
    expect((sent.replies[0] as { text: string }).text).toBe(REPLY);
    expect(JSON.stringify(sent.replies).split('Çığ gibi büyüyen').length - 1).toBe(1);
    // The row built from the feed is not changed.
    expect(JSON.stringify(post.replies).split('Çığ gibi büyüyen').length - 1).toBe(2);
  });

  it('a text past the ceiling is refused before it is sent: a request over 1 MB only drops', () => {
    const over = 'ş'.repeat(THREAD_TEXT_MAX_CHARS + 1);
    const opts = { file: [] } as never;
    for (const r of [buildPostBody('T', { ...(opts as object), body: over } as never), buildReplyBody('r', over, [])]) {
      expect(r).toEqual({ error: expect.stringMatching(/262145 characters.*Nothing was saved/) });
    }
    expect(buildReplyBody('r', REPLY, [])).toEqual({ body: { ref: 'r', text: REPLY } });
  });

  it('his own long message in a channel, and a hand-off line', async () => {
    const words = `Şöyle düşün: ${'çok uzun bir cümle daha. '.repeat(1500)}`.trim();
    expect(await sayToChannel({ channel: null, vault: 'orchard', text: words, via: 'composer' } as never)).toMatchObject({ ok: true });
    const mine = buildThreadsFeed().posts.find((p) => p.author.kind === 'owner')!;
    expect(readPostRecord(ROOT, '_owner', mine.at).at(0)?.text).toBe(words);

    const why = `refused: ${'neden '.repeat(600)}`.trim();
    const e = appendPostEntry(ROOT, '_owner', { role: 'system', event: 'refused', handoff: 'h1', text: why, postId: mine.at });
    expect(e.text).toBe(why);
  });

  it('past the storage ceiling a write is refused by its size, and nothing is saved', async () => {
    const over = 'x'.repeat(THREAD_TEXT_MAX_CHARS + 1);
    const said = /262145 characters.*262144.*Nothing was saved/;
    expect(() => appendThreadEntry(ROOT, 'digest', { runId: RUN, kind: 'agent', text: over, via: 'cli' })).toThrow(said);
    expect(() => appendPostEntry(ROOT, '_super', { title: 'T', text: over })).toThrow(said);
    expect(() => appendThreadEntry(ROOT, 'digest', { runId: RUN, kind: 'user', text: over, via: 'dashboard' })).toThrow(/Nothing was saved/);
    expect(await threadPostVerb(main(), { title: 'T', body: over })).toMatchObject({ ok: false, error: 'body_too_long', message: expect.stringMatching(said) });
    process.env.DREAMCONTEXT_AUTOMATION_RUN = RUN;
    const { code, out } = await cli('automations', 'post', 'digest', over);
    expect(code).not.toBe(0);
    expect(out).toMatch(said);
    expect(readThread(ROOT, 'digest')).toEqual([]);
    expect(buildThreadsFeed().posts).toEqual([]);
    // Right at the ceiling it is kept, Turkish and quotes escaped or not.
    const full = '"ş'.repeat(THREAD_TEXT_MAX_CHARS / 2);
    expect(appendThreadEntry(ROOT, 'digest', { runId: RUN, kind: 'agent', text: full, via: 'cli' }).text).toBe(full);
    expect(readThread(ROOT, 'digest')[0].text).toBe(full);
  });

  it('an answer past the ceiling is said to be too long, never lost in silence', async () => {
    const ask = appendThreadEntry(ROOT, 'digest', { runId: RUN, kind: 'user', text: 'Yaz.', via: 'dashboard' });
    resumeWithMessage.mockResolvedValueOnce({ status: 'ok', error: null, result: 'x'.repeat(THREAD_TEXT_MAX_CHARS + 1) });
    startAutomationReplyJob(ROOT, 'digest', { runId: RUN, text: 'Yaz.', entryId: ask.id });
    await vi.waitFor(() => expect(readThread(ROOT, 'digest').some((e) => e.kind === 'agent')).toBe(true));
    expect(readThread(ROOT, 'digest').find((e) => e.kind === 'agent')?.text).toMatch(/too long to keep here/);
  });
});

describe('a record the old version cut says so', () => {
  const cut = REPLY.slice(0, THREAD_TEXT_OLD_MAX);

  it('exactly at the old limit and broken off: marked, on every view, and the file is not touched', () => {
    writeRaw({ ...oldEntry('İlk gönderi.'), title: 'Plan' });
    writeRaw(oldEntry(cut, 2));
    const dir = join(ROOT, 'automations', 'threads', 'digest');
    const before = readFileSync(join(dir, readdirSync(dir)[0]), 'utf-8');
    const [post] = buildThreadsFeed().posts;
    expect(post.cut).toBeUndefined();
    expect(post.said).toMatchObject([{ text: cut, cut: true }]);
    expect(readThreadDetail(post.ref)!.entries.map((e) => e.cut)).toEqual([undefined, true]);
    expect(readFileSync(join(dir, readdirSync(dir)[0]), 'utf-8')).toBe(before);
    // The stored words are what its hash covers.
    const e = readThread(ROOT, 'digest')[1];
    expect(threadEntryContentHash(e)).toBe(threadEntryContentHash({ text: cut }));
  });

  it('a cut post that opens the thread is marked too', () => {
    writeRaw({ ...oldEntry(cut), title: 'Plan' });
    expect(buildThreadsFeed().posts[0].cut).toBe(true);
  });

  it('never a whole message: another length, one that ends as a sentence, his own, a session post, a new one', () => {
    const at = (tail: string) => `${'kelime '.repeat(400)}`.slice(0, THREAD_TEXT_OLD_MAX - tail.length) + tail;
    const one = (e: Record<string, unknown>) => parseDayFile(`${THREAD_ENTRY_MARKER}\n\`\`\`json\n${JSON.stringify(e)}\n\`\`\`\n`)[0].cut;
    expect(one(oldEntry(at(' yarım kal')))).toBe(true);
    expect(one(oldEntry(at(' bitti.')))).toBeUndefined();
    expect(one(oldEntry(at(' **bitti**')))).toBeUndefined();
    expect(one(oldEntry(at(' yarım kal').slice(1)))).toBeUndefined();
    expect(one({ ...oldEntry(at(' yarım kal')), kind: 'user' })).toBeUndefined();
    expect(one({ ...oldEntry(at(' yarım kal')), via: 'super' })).toBeUndefined();
    // A new message that happens to be exactly that long says it is whole.
    const e = appendThreadEntry(ROOT, 'digest', { runId: RUN, kind: 'agent', text: at(' yarım kal'), via: 'cli' });
    expect(e.cut).toBeUndefined();
    expect(readThread(ROOT, 'digest')[0].cut).toBeUndefined();
  });

  it('a stored mark is nothing: only the reader decides', () => {
    writeRaw({ ...oldEntry('Tam.'), cut: true });
    expect(readThread(ROOT, 'digest')[0].cut).toBeUndefined();
  });

  it('its words end at a whole word', () => {
    expect(withoutCutTail('Bir iki üç dör')).toBe('Bir iki üç…');
    expect(withoutCutTail('Bir\n\n```dream-html\n<div><b>Tanıtım videosu</b><i>İz')).toBe('Bir\n\n```dream-html\n<div><b>Tanıtım videosu</b><i>');
    expect(postInWords(withoutCutTail(cut))).not.toMatch(/İz$/);
  });
});

describe('a short form is made from the whole text', () => {
  it('never ends in half a word or inside a block', () => {
    expect(shortWords('Çığ gibi büyüyen ışık', 12)).toBe('Çığ gibi…');
    expect(shortWords('kısa', 12)).toBe('kısa');
    expect(shortWords('x'.repeat(30), 12)).toHaveLength(12);
    expect(shortWords('😀'.repeat(30), 12)).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    for (const max of [300, 900, 2000, 3500]) {
      const s = shortMarkdown(REPLY, max);
      expect(s.length).toBeLessThanOrEqual(max);
      expect(s).not.toMatch(/<div|dream-html/);
      if (postInWords(REPLY).length <= max) { expect(s).toBe(postInWords(REPLY)); continue; }
      expect(s.endsWith('…')).toBe(true);
      const last = s.slice(0, -1).split(/\s+/).at(-1)!;
      expect(postInWords(REPLY).split(/\s+/)).toContain(last);
    }
    const code = `Önce bu.\n\n\`\`\`sh\n${'npm run bir-sey\n'.repeat(40)}\`\`\`\nSonra bu.`;
    expect(shortMarkdown(code, 200)).toBe('Önce bu.…');
    const onlyCode = shortMarkdown(code.slice(code.indexOf('```')), 200);
    expect(onlyCode.match(/```/g)).toHaveLength(2);
    expect(onlyCode.length).toBeLessThanOrEqual(200);
  });

  it('the quote an agent gets with a hand-off is bounded and holds no raw drawing', async () => {
    const posted = await threadPostVerb(main(), { title: 'Plan', body: REPLY });
    const ref = String((posted as { result: { ref: string } }).result.ref);
    for (let i = 0; i < 4; i++) await threadReplyVerb(main(), { ref, text: `${i}. cevap\n\n${REPLY}` });
    const q = quotePostFor(ref, 'orchard', 'orchard');
    expect(q.length).toBeLessThanOrEqual(THREAD_QUOTE_MAX);
    expect(q).toContain('Haklısın');
    expect(q).toContain('3. cevap');
    expect(q).not.toMatch(/<div|dream-html/);
  });

  it('the quote says when a record was cut long ago', () => {
    writeRaw({ ...oldEntry(REPLY.slice(0, THREAD_TEXT_OLD_MAX)), title: 'Plan' });
    const { ref } = buildThreadsFeed().posts[0];
    expect(quotePostFor(ref, 'orchard', 'orchard')).toContain(`(${CUT_LINE})`);
  });

  it('a place that takes only text gets the line too, outside a code block that was cut', () => {
    expect(toldText({ text: 'Tam metin' })).toBe('Tam metin');
    expect(toldText({ text: 'Bir iki üç dör', cut: true })).toBe(`Bir iki üç…\n\n(${CUT_LINE})`);
    expect(toldText({ text: 'Bir\n\n~~~~sh\nnpm run bir npm ru', cut: true })).toMatch(/npm run bir npm ?\n~~~~\n\n\(The rest/);
    expect(toldText({ text: cutReply, cut: true })).not.toMatch(/<div|dream-html/);
  });

  it('the run\'s own thread in the terminal says it', async () => {
    writeRaw(oldEntry(cutReply));
    const { out } = await cli('automations', 'thread', 'digest');
    expect(out).toContain(`(${CUT_LINE})`);
    expect(out).not.toMatch(/İz$/m);
  });

  it('the widget line and the history line are short', () => {
    expect(plainSnippet(REPLY).length).toBeLessThanOrEqual(140);
    appendThreadEntry(ROOT, 'digest', { runId: RUN, kind: 'agent', text: REPLY, via: 'cli' });
    const block = buildRecentHistoryBlock(ROOT, 'digest', { nonce: 'n' });
    expect(Buffer.byteLength(block)).toBeLessThanOrEqual(4096);
    expect(block).not.toMatch(/<div/);
  });
});
