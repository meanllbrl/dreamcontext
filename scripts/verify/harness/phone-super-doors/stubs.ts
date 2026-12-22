/**
 * Runs before any dashboard module: the page is the hands-free phone (the surface meta in
 * index.html, the glass switch on <body>). The routes the Agenda and Stage pages ask for are
 * answered here: the remote stage view (a set of five pictures, a page, a PDF and the Mac's live
 * browser), the pictures themselves (drawn on a canvas), and the agenda's status write, recorded
 * in `window.__pad`. `?theme=dark|light`.
 */
const w = window as unknown as Record<string, unknown>;
const params = new URLSearchParams(location.search);
localStorage.setItem('dreamcontext-theme', params.get('theme') === 'light' ? 'light' : 'dark');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const COLORS = ['#7c5cff', '#2bb673', '#ff6b9a', '#f5a524', '#3aa0ff'];
async function picture(i: number): Promise<Blob> {
  const c = document.createElement('canvas');
  c.width = 780; c.height = 1300;
  const g = c.getContext('2d')!;
  g.fillStyle = '#16161c'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = COLORS[i % COLORS.length]; g.fillRect(60, 160, 660, 420);
  g.fillStyle = '#ffffff'; g.font = 'bold 64px -apple-system, sans-serif';
  g.fillText(`Direction ${'ABCDE'[i % 5]}`, 60, 120);
  g.fillStyle = '#2a2a33';
  for (let y = 660; y < 1200; y += 70) g.fillRect(60, y, 560 - ((y / 7) % 160), 28);
  return new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
}

export const STAGE_VIEW = {
  vault: 'proj', session: 'sess-1', enabled: true,
  containers: [
    { id: 'browser-1', kind: 'browser', shape: 'square', place: 'float', title: 'localhost:5173', blocked: 'mac_only' },
    { id: 'pdf-1', kind: 'pdf', ref: 'docs/release-notes.pdf', shape: 'square', place: 'float', title: 'Release notes 0.50.3' },
    { id: 'page-1', kind: 'web', ref: '_dream_context/tmp/plan.html', shape: 'tall', place: 'float', title: 'plan.html' },
    ...[0, 1, 2, 3, 4].map((i) => ({ id: `img-${i}`, kind: 'image', ref: `tmp/directions/${i + 1}.png`, shape: 'square', place: 'float', title: `Direction ${'ABCDE'[i]}` })),
  ],
  groups: [{ id: 'grp-1', name: 'Phone directions', cards: ['img-0', 'img-1', 'img-2', 'img-3', 'img-4'], place: 'float' }],
  view: { mode: 'float' }, children: {}, pad: [], waiting: [], ownerBatches: [], names: {}, head: null,
};

const realFetch = window.fetch.bind(window);
w.__pad = [];
w.__later = [];
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  if (!path.startsWith('/api/')) return realFetch(input, init);
  if (path.startsWith('/api/agent/super-stage/pad')) { (w.__pad as unknown[]).push(JSON.parse(String(init?.body ?? '{}'))); return json({ state: STAGE_VIEW }); }
  if (path.startsWith('/api/agent/super-stage/later')) { (w.__later as unknown[]).push(JSON.parse(String(init?.body ?? '{}'))); return json({ later: [] }); }
  if (path.startsWith('/api/agent/super-stage')) return json(STAGE_VIEW);
  if (path.startsWith('/api/agent/file')) {
    const p = new URL(url, location.href).searchParams.get('path') ?? '';
    const m = /directions\/(\d)\.png$/.exec(p);
    if (m) return new Response(await picture(Number(m[1]) - 1), { headers: { 'Content-Type': 'image/png' } });
    return json({ path: p, kind: 'image', size: 1 });
  }
  if (path.startsWith('/api/agent/capabilities')) return json({ dictation: true });
  return json({});
}) as typeof fetch;
