/**
 * Unit tests for `handleAgentFile` (`GET /api/agent/file`) — the Agent Chat redesign's
 * project-root-scoped file reader backing state 3's slide-over and state 4's lightbox
 * (task_nQb0y85X follow-up, T3). Exercises the desktop gate, the `safeChildPath`
 * traversal guard, text vs. image dispatch, the SVG-stays-text hardening, the size cap,
 * and that `X-Content-Type-Options: nosniff` rides every response.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleAgentFile } from '../../src/server/routes/agent-chat.js';

/**
 * A stand-in ServerResponse built on a real PassThrough, because media responses are now
 * STREAMED (`createReadStream(...).pipe(res)`) rather than buffered — a plain object stub
 * has no `pipe` target, no `on('close')` and no `destroy()`, so it can't stand in for the
 * raw-bytes path at all. `done()` awaits the stream finishing before the bytes are read.
 */
function makeRes(): {
  res: ServerResponse;
  status: () => number;
  header: (name: string) => string | number | undefined;
  raw: () => Buffer | string | undefined;
  body: () => any;
  done: () => Promise<void>;
} {
  let statusCode = 0;
  let headers: Record<string, string | number> = {};
  const chunks: Buffer[] = [];
  const sink = new PassThrough();
  sink.on('data', (c: Buffer) => { chunks.push(Buffer.from(c)); });
  const finished = new Promise<void>((resolve) => {
    sink.on('finish', () => resolve());
    sink.on('close', () => resolve());
  });
  const res = Object.assign(sink, {
    setHeader(name: string, value: string) { headers[name] = value; },
    writeHead(code: number, hdrs?: Record<string, string | number>) {
      statusCode = code;
      headers = { ...headers, ...(hdrs ?? {}) };
      return res;
    },
  }) as unknown as ServerResponse;
  const raw = (): Buffer | undefined => (chunks.length ? Buffer.concat(chunks) : undefined);
  return {
    res,
    status: () => statusCode,
    header: (name: string) => headers[name],
    raw,
    body: () => {
      const buf = raw();
      if (buf === undefined) return undefined;
      try { return JSON.parse(buf.toString('utf-8')); } catch { return buf; }
    },
    done: () => finished,
  };
}

function makeReq(path: string): IncomingMessage {
  return { url: path, headers: {} } as unknown as IncomingMessage;
}

let projectRoot: string;
let contextRoot: string;

beforeEach(() => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  projectRoot = join(tmpdir(), `dc-agent-file-${stamp}`);
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  writeFileSync(join(projectRoot, 'src', 'hello.ts'), 'export const x = 1;\n', 'utf-8');
  writeFileSync(join(projectRoot, 'notes.md'), '# Notes\n\nSome text.\n', 'utf-8');
  writeFileSync(join(projectRoot, 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'binary');
  writeFileSync(join(projectRoot, 'icon.svg'), '<svg><script>alert(1)</script></svg>', 'utf-8');
  writeFileSync(join(projectRoot, 'huge.txt'), 'x'.repeat(600 * 1024), 'utf-8');
  process.env.DREAMCONTEXT_DESKTOP = '1';
});

afterEach(() => {
  delete process.env.DREAMCONTEXT_DESKTOP;
  rmSync(projectRoot, { recursive: true, force: true });
});

describe('handleAgentFile — desktop gate', () => {
  it('403s when not in the desktop app', async () => {
    delete process.env.DREAMCONTEXT_DESKTOP;
    const { res, status } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=src/hello.ts'), res, {}, contextRoot);
    expect(status()).toBe(403);
  });
});

describe('handleAgentFile — path handling', () => {
  it('400s missing_path when no path query param is given', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file'), res, {}, contextRoot);
    expect(status()).toBe(400);
    expect(body().error).toBe('missing_path');
  });

  // The FILE decides, not the notation. `../../etc/passwd` names the same thing as
  // `/etc/passwd`, so it gets the same answer as the test below: refused, with the consent
  // prompt, and nothing served. (It used to be 400 `invalid_path` purely because of how it
  // was written — a split that bought no safety, since an answer can always write the
  // absolute form, and cost every honestly-mistyped reference a dead card.)
  it('403s needs_grant on a traversal reference — same answer as its absolute twin', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=' + encodeURIComponent('../../etc/passwd')), res, {}, contextRoot);
    expect(status()).toBe(403);
    expect(body().error).toBe('needs_grant');
    expect(body().content).toBeUndefined();
  });

  // An absolute path outside the project is no longer a flat refusal: it is the prompt the
  // UI turns into an "Allow access" card. It is still NOT served — 403 with `needs_grant`,
  // never the file — and only an explicit `POST /agent/grant` on that exact path changes it.
  it('403s needs_grant on an ungranted absolute path — and serves nothing', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=' + encodeURIComponent('/etc/passwd')), res, {}, contextRoot);
    expect(status()).toBe(403);
    expect(body().error).toBe('needs_grant');
    expect(body().content).toBeUndefined();
  });

  // Normalised before anything is decided, so the `..` cannot be used to make one file look
  // like another: the answer is the one `/etc/passwd` gets, and the RESOLVED path is what
  // comes back for the card to name and for a grant to record.
  it('normalises an absolute path carrying traversal, and still refuses to serve it', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=' + encodeURIComponent('/tmp/../etc/passwd')), res, {}, contextRoot);
    expect(status()).toBe(403);
    expect(body().error).toBe('needs_grant');
    expect(body().path).toBe('/etc/passwd');
    expect(body().content).toBeUndefined();
  });

  it('404s not_found for a path that does not exist under the project root', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=src/ghost.ts'), res, {}, contextRoot);
    expect(status()).toBe(404);
    expect(body().error).toBe('not_found');
  });

  it('413s too_large for a file over the 512KB cap', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=huge.txt'), res, {}, contextRoot);
    expect(status()).toBe(413);
    expect(body().error).toBe('too_large');
  });
});

describe('handleAgentFile — text dispatch', () => {
  it('returns a plain file as type:text with its content', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=' + encodeURIComponent('src/hello.ts')), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body()).toEqual({ path: 'src/hello.ts', type: 'text', content: 'export const x = 1;\n' });
  });

  it('returns a .md file as type:markdown', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=notes.md'), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body().type).toBe('markdown');
    expect(body().content).toContain('# Notes');
  });
});

describe('handleAgentFile — image bytes', () => {
  it('returns raw PNG bytes with an image/png content-type when raw=1', async () => {
    const { res, status, header, raw, done } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=image.png&raw=1'), res, {}, contextRoot);
    await done();
    expect(status()).toBe(200);
    expect(header('Content-Type')).toBe('image/png');
    expect(header('Accept-Ranges')).toBe('bytes'); // seekable — load-bearing for <video>
    expect(Buffer.isBuffer(raw())).toBe(true);
    expect((raw() as Buffer)[0]).toBe(0x89); // PNG magic byte, round-tripped verbatim
  });

  it('does NOT return an image content-type for a .png without raw=1 (falls through to text)', async () => {
    const { res, status, header } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=image.png'), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(header('Content-Type')).toBe('application/json');
  });
});

// A PDF is neither media nor a text preview, and it used to be treated as the latter: the
// JSON branch read a binary as UTF-8 and, for any real document, answered "File exceeds the
// preview size cap" — the exact dead end a video hit before it was streamed. The in-app
// viewer embeds THIS response, so the content type and the ranges are its contract (the
// engine's PDF viewer pages a large document in by issuing range requests).
describe('handleAgentFile — PDF bytes', () => {
  it('returns raw PDF bytes as application/pdf when raw=1, seekable and inline', async () => {
    writeFileSync(join(projectRoot, 'handbook.pdf'), '%PDF-1.7\n%%EOF\n', 'utf-8');
    const { res, status, header, raw, done } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=handbook.pdf&raw=1'), res, {}, contextRoot);
    await done();
    expect(status()).toBe(200);
    expect(header('Content-Type')).toBe('application/pdf');
    expect(header('Accept-Ranges')).toBe('bytes');
    // Inline, never a download: an engine with no viewer would otherwise silently save the
    // file, which reads as "the viewer opened and nothing happened".
    expect(header('Content-Disposition')).toBe('inline');
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect((raw() as Buffer).toString('utf-8')).toContain('%PDF-1.7');
  });

  it('answers a range on a PDF with 206 — how a viewer pages a large document in', async () => {
    writeFileSync(join(projectRoot, 'handbook.pdf'), '%PDF-1.7\n%%EOF\n', 'utf-8');
    const { res, status, header, done } = makeRes();
    const req = { url: '/api/agent/file?path=handbook.pdf&raw=1', headers: { range: 'bytes=0-3' } } as unknown as IncomingMessage;
    await handleAgentFile(req, res, {}, contextRoot);
    await done();
    expect(status()).toBe(206);
    expect(header('Content-Range')).toBe('bytes 0-3/15');
  });

  it('still falls through to the text preview without raw=1 — the raw path is opt-in', async () => {
    writeFileSync(join(projectRoot, 'handbook.pdf'), '%PDF-1.7\n%%EOF\n', 'utf-8');
    const { res, status, header } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=handbook.pdf'), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(header('Content-Type')).toBe('application/json');
  });
});

describe('handleAgentFile — SVG is an image for <img>, never a live document', () => {
  // Owner decision 2026-09-25: an .svg opens in the Lightbox as an <img>. An <img> never
  // executes an SVG's script; the sandbox CSP keeps a DIRECT navigation to the same URL
  // inert (no script, opaque origin, nothing fetched). The vault route still never serves
  // one raw (graph-content-raw.test.ts).
  it('SVG with raw=1 is image/svg+xml under a sandbox CSP, inline, nosniff', async () => {
    const { res, status, header, raw, done } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=icon.svg&raw=1'), res, {}, contextRoot);
    await done();
    expect(status()).toBe(200);
    expect(header('Content-Type')).toBe('image/svg+xml');
    const csp = String(header('Content-Security-Policy') ?? '');
    expect(csp).toContain('sandbox');
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script-src');
    expect(header('Content-Disposition')).toBe('inline');
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect(String(raw())).toBe('<svg><script>alert(1)</script></svg>');
  });

  it('SVG WITHOUT raw=1 stays the text preview (the SlideOver source view)', async () => {
    const { res, status, header, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=icon.svg'), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(header('Content-Type')).toBe('application/json');
    expect(body().type).toBe('text');
    expect(body().content).toContain('<svg>');
  });

  it('an SVG over the preview cap is refused 413, raw or not', async () => {
    writeFileSync(join(projectRoot, 'huge.svg'), `<svg>${'x'.repeat(600 * 1024)}</svg>`, 'utf-8');
    const { res, status } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=huge.svg&raw=1'), res, {}, contextRoot);
    expect(status()).toBe(413);
  });
});

// Byte ranges are not an optimisation here: `<video>` seeks by issuing them, and a server
// that always answers 200-with-everything leaves a clip unseekable (Safari refuses to play
// it at all). These lock the contract the inline player depends on.
describe('handleAgentFile — media byte ranges', () => {
  it('answers a range with 206 + Content-Range, and only those bytes', async () => {
    const { res, status, header, raw, done } = makeRes();
    const req = { url: '/api/agent/file?path=image.png&raw=1', headers: { range: 'bytes=1-3' } } as unknown as IncomingMessage;
    await handleAgentFile(req, res, {}, contextRoot);
    await done();
    expect(status()).toBe(206);
    expect(header('Content-Range')).toBe('bytes 1-3/8');
    expect(header('Content-Length')).toBe(3);
    expect([...(raw() as Buffer)]).toEqual([0x50, 0x4e, 0x47]); // "PNG", the bytes after the magic
  });

  it('supports a suffix range (bytes=-2) — the trailing bytes', async () => {
    const { res, status, header, done } = makeRes();
    const req = { url: '/api/agent/file?path=image.png&raw=1', headers: { range: 'bytes=-2' } } as unknown as IncomingMessage;
    await handleAgentFile(req, res, {}, contextRoot);
    await done();
    expect(status()).toBe(206);
    expect(header('Content-Range')).toBe('bytes 6-7/8');
  });

  it('416s a range that starts past the end, reporting the real size', async () => {
    const { res, status, header, done } = makeRes();
    const req = { url: '/api/agent/file?path=image.png&raw=1', headers: { range: 'bytes=99-200' } } as unknown as IncomingMessage;
    await handleAgentFile(req, res, {}, contextRoot);
    await done();
    expect(status()).toBe(416);
    expect(header('Content-Range')).toBe('bytes */8');
  });
});

// A folder named in an answer is something to look inside, not an error.
describe('handleAgentFile — directory listing', () => {
  it('lists a directory, folders first', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=src'), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body().type).toBe('dir');
    expect(body().entries).toEqual([{ name: 'hello.ts', kind: 'file', size: 20 }]);
  });
});

describe('handleAgentFile — X-Content-Type-Options: nosniff on every response', () => {
  it('is present on a 400 (traversal)', async () => {
    const { res, header } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=' + encodeURIComponent('../escape')), res, {}, contextRoot);
    expect(header('X-Content-Type-Options')).toBe('nosniff');
  });

  it('is present on a 404 (missing)', async () => {
    const { res, header } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=nope.ts'), res, {}, contextRoot);
    expect(header('X-Content-Type-Options')).toBe('nosniff');
  });

  it('is present on a 200 text response', async () => {
    const { res, header } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=src/hello.ts'), res, {}, contextRoot);
    expect(header('X-Content-Type-Options')).toBe('nosniff');
  });

  it('is present on a 200 raw image response', async () => {
    const { res, header, done } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=image.png&raw=1'), res, {}, contextRoot);
    await done();
    expect(header('X-Content-Type-Options')).toBe('nosniff');
  });
});

/** A web page carrying a picture inline as base64, about `bytes` long. */
const pageOf = (bytes: number) => `<!doctype html><img src="data:image/png;base64,${'A'.repeat(bytes)}">`;

// Owner 2026-10-22: a 596 KB mockup with its pictures inline as base64 read as "could not be
// read" in a Super Agent web card — .html is no raw type, so it fell to the 512 KB text cap.
describe('handleAgentFile — a web page has its own cap, and a 413 says how big', () => {
  it('serves a ~596 KB .html (the owner\'s mockup size) as text, raw=1 or not', async () => {
    writeFileSync(join(projectRoot, 'mockup.html'), pageOf(596 * 1024), 'utf-8');
    for (const q of ['', '&raw=1']) {
      const { res, status, body } = makeRes();
      await handleAgentFile(makeReq(`/api/agent/file?path=mockup.html${q}`), res, {}, contextRoot);
      expect(status()).toBe(200);
      expect(body().type).toBe('text');
      expect(body().content.length).toBeGreaterThan(596 * 1024);
    }
  });

  it('a .htm counts as a web page too', async () => {
    writeFileSync(join(projectRoot, 'mockup.htm'), pageOf(600 * 1024), 'utf-8');
    const { res, status } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=mockup.htm'), res, {}, contextRoot);
    expect(status()).toBe(200);
  });

  it('a page over 8 MiB is refused 413 with its size and the limit', async () => {
    writeFileSync(join(projectRoot, 'big.html'), pageOf(9 * 1024 * 1024), 'utf-8');
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=big.html'), res, {}, contextRoot);
    expect(status()).toBe(413);
    expect(body().error).toBe('too_large');
    expect(body().limit).toBe(8 * 1024 * 1024);
    expect(body().size).toBeGreaterThan(9 * 1024 * 1024);
  });

  // 2026-12-21: two 14-15 MB funnel previews drew "too large to show here" on the stage card.
  it('page=1 streams a page over the text cap as text/html under its own sandbox policy', async () => {
    const page = pageOf(9 * 1024 * 1024);
    writeFileSync(join(projectRoot, 'big.html'), page, 'utf-8');
    const { res, status, header, raw, done } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=big.html&page=1'), res, {}, contextRoot);
    await done();
    expect(status()).toBe(200);
    expect(String(header('Content-Type'))).toMatch(/^text\/html/);
    const csp = String(header('Content-Security-Policy'));
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).not.toMatch(/connect-src|https?:/);
    expect(raw()!.length).toBe(Buffer.byteLength(page));
  });

  it('page=1 probe answers ok for a big page, without reading it', async () => {
    writeFileSync(join(projectRoot, 'big.html'), pageOf(9 * 1024 * 1024), 'utf-8');
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=big.html&page=1&probe=1'), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body().probe).toBe(true);
  });

  it('page=1 on anything but a web page stays the text preview (never served as a document)', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=huge.txt&page=1'), res, {}, contextRoot);
    expect(status()).toBe(413);
    expect(body().limit).toBe(512 * 1024);
  });

  it('any other text keeps the 512 KB cap, and its 413 names it', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=huge.txt'), res, {}, contextRoot);
    expect(status()).toBe(413);
    expect(body().limit).toBe(512 * 1024);
    expect(body().size).toBe(600 * 1024);
  });
});

// Owner 2026-10-23: `super open whiteboard super-sunum-duzenleri` drew "couldn't be read" —
// the 202-element board was 827 KB, over the 512 KB text cap every board card reads through.
describe('handleAgentFile — an Excalidraw board shares the larger cap', () => {
  const boardOf = (bytes: number) => `---\nexcalidraw-plugin: parsed\n---\n\n%%\n## Drawing\n\`\`\`json\n{"elements":[],"pad":"${'x'.repeat(bytes)}"}\n\`\`\`\n%%\n`;

  it('serves an ~827 KB whiteboard at its slug-folder path', async () => {
    const dir = join(contextRoot, 'whiteboards', 'big-board');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'big-board.excalidraw.md'), boardOf(827 * 1024), 'utf-8');
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=_dream_context/whiteboards/big-board/big-board.excalidraw.md'), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body().type).toBe('markdown');
    expect(body().content.length).toBeGreaterThan(827 * 1024);
  });

  it('a plain .md of the same size keeps the 512 KB cap', async () => {
    writeFileSync(join(projectRoot, 'notes-big.md'), 'x'.repeat(827 * 1024), 'utf-8');
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=notes-big.md'), res, {}, contextRoot);
    expect(status()).toBe(413);
    expect(body().limit).toBe(512 * 1024);
  });
});

// `?probe=1`: the card asks "will this load?" without the file being read (it used to read a
// whole page twice: once for a ranged probe the text branch ignored, once for the reader).
describe('handleAgentFile — probe=1 answers every gate and its branch\'s cap, reading nothing', () => {
  it('a page within its cap: 200 {size, limit} with no content — even when the bytes are unreadable', async () => {
    const file = join(projectRoot, 'locked.html');
    writeFileSync(file, pageOf(10), 'utf-8');
    const { chmodSync } = await import('node:fs');
    chmodSync(file, 0o000);
    try {
      const probe = makeRes();
      await handleAgentFile(makeReq('/api/agent/file?path=locked.html&raw=1&probe=1'), probe.res, {}, contextRoot);
      expect(probe.status()).toBe(200);
      expect(probe.body()).toMatchObject({ probe: true, limit: 8 * 1024 * 1024 });
      expect(probe.body().content).toBeUndefined();
      // The same file read for real fails: the probe above did not read it. (Root reads
      // anything, so only assert the contrast where the permission bites.)
      const read = makeRes();
      await handleAgentFile(makeReq('/api/agent/file?path=locked.html'), read.res, {}, contextRoot);
      if (process.getuid?.() !== 0) expect(read.status()).toBe(500);
    } finally {
      chmodSync(file, 0o644);
    }
  });

  it('over its cap: the probe is the 413 a read would be', async () => {
    writeFileSync(join(projectRoot, 'big.html'), pageOf(9 * 1024 * 1024), 'utf-8');
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=big.html&raw=1&probe=1'), res, {}, contextRoot);
    expect(status()).toBe(413);
    expect(body().limit).toBe(8 * 1024 * 1024);
  });

  it('follows the request\'s real route: a PDF raw is media (2 GiB), without raw it is text (512 KB)', async () => {
    writeFileSync(join(projectRoot, 'handbook.pdf'), '%PDF-1.7\n%%EOF\n', 'utf-8');
    const raw = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=handbook.pdf&raw=1&probe=1'), raw.res, {}, contextRoot);
    expect(raw.status()).toBe(200);
    expect(raw.body()).toMatchObject({ probe: true, size: 15, limit: 2 * 1024 * 1024 * 1024 });
    const text = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=handbook.pdf&probe=1'), text.res, {}, contextRoot);
    expect(text.body()).toMatchObject({ probe: true, size: 15, limit: 512 * 1024 });
  });

  it('a raw SVG probes against its own 512 KB cap', async () => {
    const { res, status, body } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=icon.svg&raw=1&probe=1'), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body()).toMatchObject({ probe: true, limit: 512 * 1024 });
  });

  it('a folder still answers its listing; an outside path still asks for consent; a missing file is 404', async () => {
    const dir = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=src&probe=1'), dir.res, {}, contextRoot);
    expect(dir.body().type).toBe('dir');
    const outside = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=' + encodeURIComponent('/etc/passwd') + '&probe=1'), outside.res, {}, contextRoot);
    expect(outside.status()).toBe(403);
    expect(outside.body().error).toBe('needs_grant');
    const gone = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=ghost.html&probe=1'), gone.res, {}, contextRoot);
    expect(gone.status()).toBe(404);
  });

  it('outside the desktop app the probe is refused like a read', async () => {
    delete process.env.DREAMCONTEXT_DESKTOP;
    const { res, status } = makeRes();
    await handleAgentFile(makeReq('/api/agent/file?path=notes.md&probe=1'), res, {}, contextRoot);
    expect(status()).toBe(403);
  });
});
