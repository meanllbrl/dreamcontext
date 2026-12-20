// Frozen v1 phone script body (src/lib/apps/widget/phone-script.ts PHONE_BODY at 23350823a).
// Every phone installed before multi-widget runs exactly this; tests prepend its CFG line. Never edit.
const TONE = { ok: '#1a7f4b', warn: '#c27400', bad: '#c62828', muted: '#8a8a8e', accent: '#6d4aff' };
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
