/**
 * The one-time iPhone Home Screen page (widget-ekleme-2 D6, drawing widget-ekleme-r2 screen 4):
 * one renderer for an App's widgets (its permanent host or the quick address) and for
 * dreamcontext's own (the Mac's phone host). Three steps, one filled "Copy script", en or tr by
 * the request's `Accept-Language`. Every name, title and id is HTML-escaped; the page's only
 * script carries the nonce its CSP names, and `frame-ancestors 'none'` stays on.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';

export type PageLang = 'en' | 'tr';

/** tr when the phone's first language is Turkish, else en (his phone shows English, D13). */
export function pageLang(req: Pick<IncomingMessage, 'headers'>): PageLang {
  const v = String(req.headers['accept-language'] ?? '').trim().toLowerCase();
  return /^tr\b/.test(v) ? 'tr' : 'en';
}

export function esc(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

const SEC_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };

/** `fixedHost`: a door document of a permanent host (D19 Z2: `Referrer-Policy: strict-origin`). */
export function sendPage(res: ServerResponse, status: number, page: { html: string; nonce: string }, fixedHost = false): void {
  res.writeHead(status, {
    ...SEC_HEADERS,
    ...(fixedHost ? { 'Referrer-Policy': 'strict-origin' } : {}),
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${page.nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'Content-Length': String(Buffer.byteLength(page.html)),
  });
  res.end(page.html);
}

const STYLE = `:root{color-scheme:dark}*{box-sizing:border-box}
body{font:17px/1.45 -apple-system,system-ui,sans-serif;margin:0;padding:28px 22px 44px;background:#14161d;color:#f2f2f7;-webkit-text-size-adjust:100%}
h1{font-size:28px;line-height:1.2;margin:0 0 12px;font-weight:700;letter-spacing:-.01em}
.lead{margin:0 0 26px;color:#9a9db0}
.step{display:flex;gap:16px;border:1px solid #2a2d3a;background:#1b1e27;border-radius:20px;padding:20px 18px;margin-top:14px}
.n{flex:none;width:40px;height:40px;border-radius:50%;background:#272a36;display:flex;align-items:center;justify-content:center;font-weight:700}
.b{flex:1;min-width:0}.b h2{font-size:20px;font-weight:600;margin:6px 0 6px}.b p{margin:0;color:#9a9db0}
a.store{display:inline-block;margin-top:12px;color:#a78bfa;font-weight:600;text-decoration:none}
button{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;font:600 18px -apple-system,system-ui;padding:16px;border:0;border-radius:999px;background:#6246ea;color:#fff;margin-top:16px}
button.cp{display:inline;width:auto;margin:0 0 0 6px;padding:2px 4px;background:none;color:#a78bfa;font-size:15px}
code{font:600 15px ui-monospace,Menlo,monospace;background:#272a36;padding:3px 8px;border-radius:8px;color:#f2f2f7;white-space:nowrap}
ul{list-style:none;margin:10px 0 0;padding:0}li{margin:8px 0;color:#9a9db0}
textarea{position:absolute;left:-9999px;top:0;width:1px;height:1px;opacity:0}textarea.shown{position:static;display:block;width:100%;height:120px;opacity:1;margin-top:8px;font:12px ui-monospace,monospace}
.foot{margin-top:26px;color:#9a9db0;font-size:15px}`;

export const WORDS = {
  en: {
    title: (what: string) => `Put “${what}” on your iPhone Home Screen`,
    lead: 'iPhone lets only an installed app draw a Home Screen widget. The free Scriptable app draws it, fed by your Mac.',
    get: 'Get Scriptable', getLine: 'Free, from the App Store. Skip if you have it.', store: 'Open App Store ›',
    copy: 'Copy the script', copyLine: (n: string) => `Then open Scriptable, tap +, paste it and name it ${n}.`, copyBtn: 'Copy script', copied: 'Copied', copyFail: 'Could not copy: hold the text below and copy it',
    add: 'Add the widget', addLine: (n: string) => `Hold the Home Screen → + → Scriptable → Medium. Tap it, pick ${n}.`,
    param: 'For another widget, add one more and set its Parameter:', copyId: 'Copy',
    foot: 'This link works once. Lost this phone? Do this again on the new one: the old copy stops.',
    clip: 'The script holds a private key for this phone; your Mac may receive it through Universal Clipboard.',
    goneTitle: 'This link was used', goneLine: 'Each link opens once, within 10 minutes. On your phone, hold the widget and tap Put on iPhone Home Screen again.',
  },
  tr: {
    title: (what: string) => `“${what}” iPhone ana ekranına`,
    lead: "iPhone'da ana ekran widget'ını yalnız yüklü bir uygulama çizebilir. Ücretsiz Scriptable onu Mac'inden beslenerek çizer.",
    get: "Scriptable'ı indir", getLine: "App Store'dan ücretsiz. Varsa geç.", store: "App Store'u aç ›",
    copy: 'Betiği kopyala', copyLine: (n: string) => `Sonra Scriptable'ı aç, + ile yapıştır, adını ${n} koy.`, copyBtn: 'Betiği kopyala', copied: 'Kopyalandı', copyFail: 'Kopyalanamadı: aşağıdaki metne basılı tutup kopyala',
    add: "Widget'ı ekle", addLine: (n: string) => `Ana ekrana basılı tut → + → Scriptable → Orta. Ona dokun, ${n} seç.`,
    param: "Başka bir widget için bir tane daha ekle ve Parameter'ını yaz:", copyId: 'Kopyala',
    foot: 'Bu bağlantı bir kez açılır. Telefonu kaybettin mi? Yenisinde bunu tekrar yap: eskisi durur.',
    clip: "Betik bu telefona özel bir anahtar taşır; Evrensel Pano onu Mac'ine de geçirebilir.",
    goneTitle: 'Bu bağlantı kullanıldı', goneLine: "Her bağlantı bir kez ve 10 dakika içinde açılır. Telefonda widget'a basılı tut ve yine iPhone ana ekranına koy'a dokun.",
  },
} as const;

const APP_STORE = 'https://apps.apple.com/app/scriptable/id1405459188';

export interface InstallPageInput {
  /** What goes on the Home Screen ("Waiting on you", an App's name). */
  what: string;
  /** The script's name in Scriptable. */
  scriptName: string;
  script: string;
  /** Widgets a second Scriptable widget can name by Parameter (shown only when more than one). */
  params: ReadonlyArray<{ id: string; title: string }>;
  /** The widget the script draws with an empty Parameter (one of `params`): it names the page. */
  first?: string;
  lang: PageLang;
}

export function installPage(i: InstallPageInput): { html: string; nonce: string } {
  const nonce = randomBytes(16).toString('base64');
  const w = WORDS[i.lang];
  const name = `<code>${esc(i.scriptName)}</code>`;
  // The widget the owner pressed is the one this script draws by default; the others go by Parameter.
  const lead = i.first ? i.params.find((p) => p.id === i.first) : undefined;
  const what = lead ? lead.title : i.what;
  const others = lead ? i.params.filter((p) => p !== lead) : i.params;
  const many = lead ? others.length > 0 : others.length > 1;
  const rows = many
    ? `<p style="margin-top:12px">${esc(w.param)}</p><ul>${others.map((p) => `<li>${esc(p.title)}: <code>${esc(p.id)}</code><button class="cp" type="button" data-id="${esc(p.id)}">${esc(w.copyId)}</button></li>`).join('')}</ul>`
    : '';
  const html = `<!doctype html><html lang="${i.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(i.scriptName)}</title><style>${STYLE}</style></head><body>
<h1>${esc(w.title(what))}</h1><p class="lead">${esc(w.lead)}</p>
<div class="step"><span class="n">1</span><div class="b"><h2>${esc(w.get)}</h2><p>${esc(w.getLine)}</p><a class="store" href="${APP_STORE}" rel="noreferrer">${esc(w.store)}</a></div></div>
<div class="step"><span class="n">2</span><div class="b"><h2>${esc(w.copy)}</h2><p>${esc(w.copyLine('\u0000')).replace('\u0000', name)}</p>
<button id="copy" type="button">${esc(w.copyBtn)}</button><textarea id="code" readonly aria-hidden="true" tabindex="-1">${esc(i.script)}</textarea></div></div>
<div class="step"><span class="n">3</span><div class="b"><h2>${esc(w.add)}</h2><p>${esc(w.addLine('\u0000')).replace('\u0000', name)}</p>${rows}</div></div>
<p class="foot">${esc(w.foot)}<br>${esc(w.clip)}</p>
<script nonce="${nonce}">var DONE=${JSON.stringify(w.copied)},FAIL=${JSON.stringify(w.copyFail)};async function cp(v,b){var ok=true;try{await navigator.clipboard.writeText(v)}catch(e){var t=document.getElementById('code');var old=t.value;t.value=v;t.removeAttribute('readonly');t.select();t.setSelectionRange(0,v.length);try{ok=document.execCommand('copy')}catch(x){ok=false}t.setAttribute('readonly','');t.value=old}if(ok){b.textContent=DONE}else{b.textContent=FAIL;var c=document.getElementById('code');c.removeAttribute('aria-hidden');c.className='shown'}}
document.getElementById('copy').addEventListener('click',function(){cp(document.getElementById('code').value,this)});
document.querySelectorAll('.cp').forEach(function(b){b.addEventListener('click',function(){cp(b.getAttribute('data-id'),b)})});</script>
</body></html>`;
  return { html, nonce };
}

export function gonePage(lang: PageLang = 'en'): { html: string; nonce: string } {
  const nonce = randomBytes(16).toString('base64');
  const w = WORDS[lang];
  return {
    nonce,
    html: `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(w.goneTitle)}</title><style>${STYLE}</style></head><body>
<h1>${esc(w.goneTitle)}</h1><p class="lead">${esc(w.goneLine)}</p></body></html>`,
  };
}
