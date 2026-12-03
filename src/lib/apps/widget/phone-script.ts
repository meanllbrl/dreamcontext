/**
 * The Scriptable script a phone pastes for one App's widget (telefon-widget r2, D6). It asks the
 * Mac's widget address with its bearer key (10 s), keeps the last good answer in Scriptable's own
 * on-phone storage (`FileManager.local()`, never iCloud) and draws it; when the Mac does not
 * answer it draws that cached copy with its age (orange past 2x the refresh time), never an error
 * screen. Data is drawn as text only and never evaluated. Only Scriptable APIs are used.
 */

export interface PhoneScriptInput {
  /** `https://<host>/w/<appKey>.json` (the quick address) or `https://<host>/__widget/summary.json` (the App's permanent host, app-sabit-pwa W-ROWS). */
  url: string;
  /** The phone key (base64url). */
  key: string;
  /** Minutes between refreshes. */
  every: number;
  /** The App's display name (the title when its doc has none). */
  name: string;
  /** The App key, for the cache file's name ([0-9a-f]). */
  appKey: string;
}

/** The two widget addresses: the quick tunnel's keyed path, or the App host's own summary row. */
const WIDGET_URL_RE = /^https:\/\/[a-z0-9.-]+(:\d+)?\/(w\/[0-9a-f]{16}\.json|__widget\/summary\.json)$/;

/** The script's name in Scriptable, as the install page tells the owner to save it. */
export function phoneScriptName(name: string): string {
  return `DC ${name}`.replace(/[/\\:]/g, ' ').slice(0, 60);
}

/** The whole script text. Every value goes in as one JSON literal, so nothing in a name or a URL can break out of it. */
export function phoneScript(i: PhoneScriptInput): string {
  if (!WIDGET_URL_RE.test(i.url)) throw new Error('bad widget url');
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(i.key)) throw new Error('bad widget key');
  if (!/^[0-9a-f]{16}$/.test(i.appKey)) throw new Error('bad app key');
  const cfg = JSON.stringify({ url: i.url, key: i.key, every: i.every, name: i.name, cache: `dc-widget-${i.appKey}.json` })
    .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  // The comment line takes letters, digits, spaces and . _ - only (a line separator would end it).
  return `// dreamcontext widget: ${phoneScriptName(i.name).replace(/[^\p{L}\p{N} ._-]/gu, '')}
// Made by dreamcontext on your Mac. It reads this one App's widget from your Mac and nothing else.
const CFG = ${cfg};
${PHONE_BODY}`;
}

/** The fixed part (tested under a Scriptable shim, tests/unit/apps-widget-phone.test.ts). */
const PHONE_BODY = String.raw`const TONE = { ok: '#1a7f4b', warn: '#c27400', bad: '#c62828', muted: '#8a8a8e', accent: '#6d4aff' };
const fm = FileManager.local();
const cachePath = fm.joinPath(fm.documentsDirectory(), CFG.cache);

function ago(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return 'şimdi';
  if (m < 60) return m + ' dk önce';
  const h = Math.round(m / 60);
  if (h < 48) return h + ' sa önce';
  return Math.round(h / 24) + ' gün önce';
}

async function load() {
  try {
    const r = new Request(CFG.url);
    r.method = 'GET';
    r.headers = { Authorization: 'Bearer ' + CFG.key, Accept: 'application/json' };
    r.timeoutInterval = 10;
    const j = await r.loadJSON();
    const code = r.response ? r.response.statusCode : 0;
    if (code === 200 && j && j.v === 1) {
      // Only an answer with a summary replaces the kept copy: a "not read yet" or a failed read
      // is drawn over the last good one, never instead of it.
      if (j.doc) {
        fm.writeString(cachePath, JSON.stringify(j));
        return { snap: j, live: true, code: code };
      }
      const kept = readCache();
      if (kept && kept.doc) return { snap: kept, live: true, code: code, error: j.error || null };
      return { snap: j, live: true, code: code, error: j.error || null };
    }
    return { snap: readCache(), live: false, code: code };
  } catch (e) {
    return { snap: readCache(), live: false, code: 0 };
  }
}

function readCache() {
  try { return fm.fileExists(cachePath) ? JSON.parse(fm.readString(cachePath)) : null; } catch (e) { return null; }
}

function color(tone, fallback) { return new Color(TONE[tone] || fallback || TONE.muted); }

function draw(res, family) {
  const w = new ListWidget();
  w.backgroundColor = Color.dynamic(new Color('#ffffff'), new Color('#1c1c1e'));
  const fg = Color.dynamic(new Color('#111111'), new Color('#f2f2f7'));
  w.setPadding(12, 14, 12, 14);
  const snap = res.snap;
  const doc = snap && snap.doc ? snap.doc : null;
  const head = w.addText(String((doc && doc.title) || (snap && snap.app && snap.app.name) || CFG.name));
  head.font = Font.semiboldSystemFont(13); head.textColor = color('muted'); head.lineLimit = 1;
  w.addSpacer(4);
  if (!snap) {
    const t = w.addText(res.code === 404 ? "Bu widget Mac'te kapalı" : "Mac'e ulaşılamadı");
    t.font = Font.mediumSystemFont(14); t.textColor = fg;
    w.addSpacer();
    const f = w.addText(res.code === 404 ? "Mac'te App kartından yeniden aç" : 'dreamcontext açık mı?');
    f.font = Font.systemFont(11); f.textColor = color('muted');
    w.refreshAfterDate = new Date(Date.now() + CFG.every * 60000);
    return w;
  }
  const small = family === 'small';
  if (doc && doc.big) {
    const b = w.addText(String(doc.big.value)); b.font = Font.boldSystemFont(small ? 26 : 30); b.textColor = doc.big.tone ? color(doc.big.tone) : fg; b.minimumScaleFactor = 0.5; b.lineLimit = 1;
    const sub = [doc.big.label, doc.big.sub].filter(Boolean).join(' · ');
    if (sub) { const s = w.addText(sub); s.font = Font.systemFont(11); s.textColor = color('muted'); s.lineLimit = 1; }
  }
  if (doc && doc.status && !(small && doc.big && doc.rows && doc.rows.length)) {
    const s = w.addText(String(doc.status.text)); s.font = Font.mediumSystemFont(13); s.textColor = color(doc.status.tone, TONE.muted); s.lineLimit = 1;
  }
  if (!doc && snap.error) {
    const e = w.addText(String(snap.error.text || 'Okunamadı')); e.font = Font.mediumSystemFont(13); e.textColor = color('warn'); e.lineLimit = 2;
  }
  const rows = (doc && doc.rows) || [];
  if (rows.length) w.addSpacer(4);
  for (const r of rows.slice(0, small ? 2 : 6)) {
    const st = w.addStack(); st.centerAlignContent();
    const l = st.addText(String(r.label)); l.font = Font.systemFont(12); l.textColor = color('muted'); l.lineLimit = 1;
    st.addSpacer();
    const v = st.addText(String(r.value)); v.font = Font.semiboldSystemFont(12); v.textColor = r.tone ? color(r.tone) : fg; v.lineLimit = 1;
  }
  w.addSpacer();
  // No age without a time (a summary not read yet): the line says what is happening instead.
  const at = snap.fetchedAt ? Date.parse(snap.fetchedAt) : NaN;
  const age = isNaN(at) ? null : Math.max(0, Date.now() - at);
  const off = res.code === 404;
  const late = !res.live && !off && (age === null || age > 2 * CFG.every * 60000);
  const problem = res.live && res.error && doc ? String(res.error.text || 'Okunamadı') : null;
  const when = age === null ? '' : ago(age);
  const text = off ? "Mac'te kapalı" + (when ? ' · son ' + when : '')
    : late ? "Mac'e ulaşılamıyor" + (when ? ' · son ' + when : '')
    : problem ? problem + (when ? ' · son ' + when : '')
    : when;
  if (text) {
    const foot = w.addText(text);
    foot.font = Font.systemFont(10); foot.textColor = late || off || problem ? color('warn') : color('muted'); foot.lineLimit = 1;
  }
  w.refreshAfterDate = new Date(Date.now() + CFG.every * 60000);
  return w;
}

const res = await load();
const widget = draw(res, config.widgetFamily || 'medium');
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
`;
