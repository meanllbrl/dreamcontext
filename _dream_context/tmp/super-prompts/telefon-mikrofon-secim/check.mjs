// WebKit, 390 px phone: the REAL phoneChat.css rule block against the real class structure.
import { webkit, devices } from 'playwright';
import fs from 'node:fs';
const dir = new URL('.', import.meta.url).pathname;
const css = fs.readFileSync(new URL('../../../../dashboard/src/components/phone/phoneChat.css', import.meta.url), 'utf8');
const cmp = fs.readFileSync(new URL('../../../../dashboard/src/components/sleepy/chat/composer.css', import.meta.url), 'utf8');
const html = (rec) => `<style>${cmp}${css}body{font:16px sans-serif;padding:20px}</style>
<body data-phone-glass><p id="near">Komşu metin seçilebilir olmamalı</p>
<div class="chat-cmp-card"><div class="chat-cmp-body"><textarea id="ta">yazı kutusu metni</textarea></div>
<div class="chat-cmp-toolbar"><button class="chat-cmp-mic" id="mic">mic</button></div>
${rec ? '<div class="pg-rec" id="rec"><span id="rtxt">0:03 Sola kaydır</span></div>' : ''}</div></body>`;
const b = await webkit.launch();
const ctx = await b.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
const p = await ctx.newPage();
const q = (sel) => p.evaluate((s) => { const c = getComputedStyle(document.querySelector(s)); return { userSelect: c.userSelect || c.webkitUserSelect, callout: c.webkitTouchCallout }; }, sel);
const out = {};
await p.setContent(html(false));
out.idle_textarea = await q('#ta'); out.idle_mic = await q('#mic');
await p.setContent(html(true));
out.rec_textarea = await q('#ta'); out.rec_overlay = await q('#rtxt'); out.rec_mic = await q('#mic');
await p.screenshot({ path: dir + 'webkit-390-recording.png' });
fs.writeFileSync(dir + 'evidence.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
await b.close();
