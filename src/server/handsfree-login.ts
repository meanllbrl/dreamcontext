import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { listVaults } from '../lib/vaults.js';
import { clearDeviceCookieHeader, deviceCookieValue, deviceIdHash, hasValidDeviceSession, macHandsfreeAuth } from './handsfree-auth.js';
import { splashLaunchLinks } from '../lib/handsfree/mac/splash-images.js';
import { isPhoneSocket, macExposedVaults, macOnFixedHost } from './phone-origin.js';
import { liveChatsSnapshot } from './routes/agent-chat-live.js';
import {
  MAC_LOGIN_TOKEN_PARAM, MAC_SURFACE_HEADER, WIDGET_GRANT_PARAM, PHONE_DB_KEY, PHONE_DB_NAME, PHONE_DB_STORE, PHONE_DB_VERSION, PHONE_PENDING_MAX, PHONE_WAKE_ON_LOAD_KEY, PHONE_WAKE_ON_LOAD_MS,
  type MacPhonePayload,
} from '../lib/handsfree/mac/contract.js';
import { EDGE_ORIGIN } from '../lib/handsfree/mac/edge-contract.js';
import { edgeOrigin } from '../lib/handsfree/mac/edge-client.js';
import { readEdgeRecord } from '../lib/handsfree/mac/identity.js';
import { sendError } from './middleware.js';
import { gzipBody } from './tunnel-gzip.js';
import { MANIFEST_PATH, OFFLINE_PATH, SW_PATH, serviceWorkerSource, shortHash } from './handsfree-sw.js';
import { HANDSFREE_DECOR_SVG, HANDSFREE_MARK_CSS, HANDSFREE_MARK_SVG } from './handsfree-mark.js';

/**
 * The phone's server-rendered pages on Mac mode's phone listener (hands-free): `/login`, the
 * service worker and its offline page, plus the phone's chip route.
 *
 * Every page is standalone (no SPA bundle), fully inline (the offline page must paint with no
 * network), makes no third-party request and runs under a strict CSP whose script and style
 * hashes are computed here, so no nonce plumbing is needed and the cached offline page stays
 * valid. Strings are EN/TR, chosen by Accept-Language (the offline page re-picks on the device,
 * since it is cached once).
 */

type Lang = 'en' | 'tr';

/** The first of en/tr the client prefers (by q), default en. */
export function pickLang(acceptLanguage: string | undefined): Lang {
  const tags = String(acceptLanguage || '')
    .split(',')
    .map((part, i) => {
      const [tag, ...params] = part.trim().toLowerCase().split(';');
      const q = params.map((p) => /^\s*q=([0-9.]+)\s*$/.exec(p)?.[1]).find(Boolean);
      return { tag: tag.trim(), q: q === undefined ? 1 : Number(q), i };
    })
    .filter((t) => t.tag && Number.isFinite(t.q) && t.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const t of tags) {
    if (t.tag === 'tr' || t.tag.startsWith('tr-')) return 'tr';
    if (t.tag === 'en' || t.tag.startsWith('en-')) return 'en';
  }
  return 'en';
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** JSON safe inside a `<script type="application/json">` block. */
function jsonData(v: unknown): string {
  return JSON.stringify(v).replace(/</g, '\\u003c');
}

function sha256B64(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('base64');
}

/** `connect` adds exact origins (the off page's edge, C5); nothing else may be reached. */
function csp(script: string, style: string, connect: readonly string[] = []): string {
  return [
    "default-src 'none'",
    `script-src 'sha256-${sha256B64(script)}'`,
    `style-src 'sha256-${sha256B64(style)}'`,
    ["connect-src 'self'", ...connect].join(' '),
    "worker-src 'self'",
    "img-src 'self' data:",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * The pages' stylesheet. A standalone page cannot load the dashboard's CSS, so it carries a copy
 * of the tokens it uses, in three labelled blocks that `tests/unit/handsfree-mark.test.ts` holds
 * equal to `dashboard/src/styles/tokens.css` (light, dark, and the gem's own colours); outside
 * them it only USES tokens. The look is the dashboard's: the hands-free mark over the welcome,
 * the gem's outlines in two corners, one tinted card for the form, the strong accent button.
 */
export const MAC_PAGE_STYLE = `
/* tokens: mirrored from dashboard/src/styles/tokens.css (:root) */
:root{color-scheme:light dark;--color-bg:#ffffff;--color-bg-secondary:#ffffff;--color-bg-tertiary:#e9ebf0;--color-text:#292d34;--color-text-secondary:#646464;--color-text-placeholder:#757575;--color-border:#e8e8e8;--color-border-focus:#7b68ee;--color-accent:#7b68ee;--color-accent-ink:#6647f0;--color-accent-strong:#6647f0;--color-accent-text:#ffffff;--color-error-ink:hsl(0 72% 40%);--space-1:4px;--space-2:8px;--space-3:12px;--space-4:16px;--space-5:20px;--space-6:24px;--space-10:40px;--space-12:48px;--radius-lg:12px;--radius-xl:16px}
/* tokens: mirrored from dashboard/src/styles/tokens.css ([data-theme='dark']) */
@media (prefers-color-scheme:dark){:root{--color-bg:#14171f;--color-bg-secondary:#1c1f2a;--color-bg-tertiary:#2a2f3d;--color-text:#f5f6fa;--color-text-secondary:#c8ccd9;--color-text-placeholder:#9aa0b3;--color-border:#2f3445;--color-border-focus:#9d8cff;--color-accent:#9d8cff;--color-accent-ink:#9d8cff;--color-error-ink:hsl(0 100% 72%)}}
/* tokens: gem colours mirrored from dashboard/src/styles/tokens.css */
:root{--gem-body-hi:#c3a5ff;--gem-body-lo:#bb9dff;--gem-chevron-hi:#c2a3ff;--gem-chevron-lo:#ad8fff;--gem-dark:#7562df;--gem-dark-lo:#6d59da;--gem-dark-edge:#5142cb;--gem-hairline:rgba(110, 84, 232, 0.5);--gem-ring:#b696ff}
*{box-sizing:border-box}
html,body{margin:0;background:var(--color-bg);color:var(--color-text)}
body{position:relative;overflow-x:hidden;font:17px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;padding:max(var(--space-6),env(safe-area-inset-top)) var(--space-5) max(var(--space-6),env(safe-area-inset-bottom));min-height:100vh}
.hf-backdrop{position:fixed;inset:0;z-index:0;overflow:hidden;pointer-events:none}
.hfm-decor{position:absolute;width:270px;height:auto;opacity:.07}
.hfm-decor--a{top:-56px;right:-150px;transform:rotate(-14deg)}
.hfm-decor--b{bottom:var(--space-12);left:-108px;width:204px;transform:rotate(12deg)}
.hfm-decor-line{stroke:var(--color-accent)}
@media (prefers-color-scheme:dark){.hfm-decor{opacity:.1}}
main{position:relative;z-index:1;max-width:420px;margin:0 auto}
[hidden]{display:none!important}
.hf-hero{display:flex;flex-direction:column;align-items:center;text-align:center;padding-top:var(--space-10)}
.hf-hero-mark{display:block;height:88px;width:auto;margin-bottom:var(--space-5);filter:drop-shadow(0 10px 24px color-mix(in srgb,var(--gem-dark) 28%,transparent))}
.hf-eyebrow{margin:0;font-size:13px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--color-accent-ink)}
h1{font-size:26px;line-height:1.25;margin:var(--space-2) 0}
p{margin:var(--space-2) 0;color:var(--color-text-secondary)}
.hf-card{margin-top:var(--space-6);padding:var(--space-5) var(--space-5) var(--space-3);border:1px solid color-mix(in srgb,var(--color-accent) 28%,var(--color-border));border-radius:var(--radius-xl);background:color-mix(in srgb,var(--color-accent) 5%,var(--color-bg-secondary))}
label{display:block;font-weight:600;margin:0 0 var(--space-2)}
.row{display:flex;gap:var(--space-2)}
input{flex:1;min-width:0;font:inherit;padding:14px 12px;border:1px solid var(--color-border);border-radius:var(--radius-lg);background:var(--color-bg);color:var(--color-text)}
input::placeholder{color:var(--color-text-placeholder)}
input:focus-visible,button:focus-visible{outline:2px solid var(--color-border-focus);outline-offset:2px}
button,a.btn{display:block;width:100%;font:inherit;font-weight:600;margin:var(--space-4) 0 0;padding:14px;border:0;border-radius:var(--radius-lg);background:var(--color-accent-strong);color:var(--color-accent-text);text-align:center;text-decoration:none;cursor:pointer}
button.ghost{width:auto;margin:0;padding:0 14px;background:var(--color-bg);color:var(--color-text);border:1px solid var(--color-border)}
button:disabled{opacity:.5;cursor:default}
a{color:var(--color-text)}
ol{padding-left:var(--space-5);color:var(--color-text-secondary)}
li{margin:6px 0}
.msg{min-height:1.5em;margin-top:var(--space-3)}
.err{color:var(--color-error-ink)}
.small{font-size:14px}
h2{font-size:20px;line-height:1.3;margin:0 0 var(--space-2);color:var(--color-text);text-align:center}
.hf-note{padding:var(--space-4) var(--space-5)}
.hf-note p,.hf-note ol{margin:0}
button.linkish{display:block;width:auto;margin:var(--space-4) auto 0;padding:var(--space-2);background:none;color:var(--color-text);font-weight:400;font-size:14px;text-decoration:underline}
button.ghost.wide{width:100%;margin:var(--space-4) 0 0;padding:14px}
.hf-compose{margin-top:var(--space-6)}
.hf-compose .row{align-items:flex-end;padding:var(--space-1) var(--space-1) var(--space-1) 0;border:1px solid var(--color-border);border-radius:var(--radius-lg);background:var(--color-bg)}
textarea{flex:1;min-width:0;min-height:44px;max-height:40vh;font:inherit;padding:10px 12px;border:0;background:transparent;color:var(--color-text);resize:none}
textarea::placeholder{color:var(--color-text-placeholder)}
textarea:focus-visible{outline:none}
.hf-compose .row:focus-within{outline:2px solid var(--color-border-focus);outline-offset:2px}
button.send{flex:none;width:44px;height:44px;margin:0;padding:0;border-radius:999px;font-size:20px;line-height:44px}
.hf-to{margin-top:var(--space-2)}
.hf-to strong{color:var(--color-text)}
.hf-bubble{margin:var(--space-6) 0 0 auto;max-width:85%;padding:var(--space-3) var(--space-4);border-radius:var(--radius-lg);background:color-mix(in srgb,var(--color-accent) 12%,var(--color-bg-secondary))}
.hf-bubble p{margin:0;color:var(--color-text);white-space:pre-wrap;overflow-wrap:anywhere}
.hf-bubble p.small{margin-top:var(--space-1);font-size:12px;color:var(--color-text-secondary)}
.hf-status{text-align:center}
${HANDSFREE_MARK_CSS}
`;

function page(
  lang: Lang, title: string, body: string, script: string, dataJson: string | null,
  extra: { connect?: readonly string[]; head?: string } = {},
): { html: string; csp: string } {
  const connect = extra.connect ?? [];
  const data = dataJson === null ? '' : `<script type="application/json" id="dc-data">${dataJson}</script>\n`;
  const scriptTag = script ? `<script>${script}</script>\n` : '';
  const html = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
${extra.head ?? ''}<style>${MAC_PAGE_STYLE}</style>
</head>
<body>
<div class="hf-backdrop" aria-hidden="true">${HANDSFREE_DECOR_SVG}</div>
<main>
${body}
</main>
${data}${scriptTag}</body>
</html>
`;
  return { html, csp: csp(script, MAC_PAGE_STYLE, connect) };
}

function sendPage(res: ServerResponse, status: number, p: { html: string; csp: string }, extra: Record<string, string | string[]> = {}): void {
  // The login page is ~22 KB: over the tunnel it goes gzipped (tunnel-gzip.ts).
  const out = gzipBody(res.req, status, p.html, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(p.html),
    'Cache-Control': 'no-store',
    'Content-Security-Policy': p.csp,
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  });
  res.writeHead(status, out.headers);
  res.end(out.body);
}

// ─── Mac mode's login page (the phone listener) ─────────────────────────────

const MAC_LOGIN_STRINGS = {
  en: {
    title: 'Sign in · dreamcontext',
    eyebrow: 'Hands-free · dreamcontext',
    heading: 'Sign in to your Mac',
    lead: 'Type the six-word password your Mac showed you, or scan the QR code on its screen.',
    label: 'Password',
    show: 'Show',
    hide: 'Hide',
    submit: 'Sign in',
    checking: 'Checking…',
    wrong: 'That password is not right. Check the six words and try again.',
    wait: 'Too many tries. You can try again in {s} s.',
    busy: 'Your Mac is busy. Try again in {s} s.',
    notConfigured: 'Your Mac has no hands-free password yet. On the Mac, open Hands-free and set it up.',
    network: 'Could not reach your Mac. Check your connection and try again.',
    refused: 'This sign-in was refused. Open the link your Mac gave you and try again.',
    revoked: 'This device was signed out. Sign in again with the current password.',
    shared: 'On a shared computer, press Return on your Mac when you are done; until then this browser stays connected to your Mac.',
    qr: 'That QR code was already used or has expired. Show a new one on your Mac, or type the password.',
    pairing: 'Connecting this phone…',
    installHeading: 'Install the app',
    installLead: 'To connect this phone to your Mac, add dreamcontext to your Home Screen.',
    install1: 'Tap the Share button at the bottom.',
    install2: 'Choose "Add to Home Screen", then Add.',
    install3: 'Open dreamcontext from your Home Screen: it connects by itself.',
    installNote: 'Finish within 5 minutes. After that, sign in in the app with the six-word password your Mac gave you.',
    skipInstall: 'Open in Safari without installing',
    installApp: 'Install the app',
    goOn: 'Continue',
  },
  tr: {
    title: 'Giriş · dreamcontext',
    eyebrow: 'Eller serbest · dreamcontext',
    heading: 'Mac\'ine giriş yap',
    lead: 'Mac\'inin gösterdiği altı kelimelik şifreyi yaz ya da ekrandaki QR kodu okut.',
    label: 'Şifre',
    show: 'Göster',
    hide: 'Gizle',
    submit: 'Giriş yap',
    checking: 'Kontrol ediliyor…',
    wrong: 'Şifre yanlış. Altı kelimeyi kontrol edip tekrar dene.',
    wait: 'Çok fazla deneme. {s} sn sonra tekrar deneyebilirsin.',
    busy: 'Mac\'in meşgul. {s} sn sonra tekrar dene.',
    notConfigured: 'Mac\'inin henüz eller serbest şifresi yok. Mac\'te Eller serbest\'i açıp kur.',
    network: 'Mac\'ine ulaşılamadı. Bağlantını kontrol edip tekrar dene.',
    refused: 'Bu giriş reddedildi. Mac\'inin verdiği bağlantıyı açıp tekrar dene.',
    revoked: 'Bu cihazın oturumu kapatıldı. Güncel şifreyle tekrar giriş yap.',
    shared: 'Ortak bir bilgisayardaysan işin bitince Mac\'te Dönüş\'e bas; bu tarayıcı o zamana kadar Mac\'ine bağlı kalır.',
    qr: 'Bu QR kod kullanılmış ya da süresi dolmuş. Mac\'inde yenisini göster ya da şifreyi yaz.',
    pairing: 'Bu telefon bağlanıyor…',
    installHeading: 'Uygulamayı kur',
    installLead: 'Bu telefonu Mac\'ine bağlamak için dreamcontext\'i ana ekrana ekle.',
    install1: 'Alttaki Paylaş düğmesine dokun.',
    install2: 'Ana Ekrana Ekle\'yi seç, sonra Ekle.',
    install3: 'Ana ekrandaki dreamcontext\'i aç: kendiliğinden bağlanır.',
    installNote: '5 dakika içinde bitir. Süre geçerse uygulamada Mac\'in verdiği 6 kelimelik şifreyle girersin.',
    skipInstall: 'Kurmadan Safari\'de aç',
    installApp: 'Uygulamayı yükle',
    goOn: 'Devam',
  },
} as const;

/**
 * The deep links the sign-in page keeps (threads-widget D10, insight-widget D13, I7): a Home
 * Screen widget opens the fixed address at one of these, and a phone with no session lands here
 * first. Only a hash that matches one in full survives the sign-in, restored as `'/' + hash` after
 * it (re-checked); never a full URL, never a `next=` parameter, anything else lands on `/` as
 * before. The app re-checks a Threads ref's shape (threadsTargetFromHash) before opening anything.
 */
export const DEEP_LINK_WHITELIST: readonly RegExp[] = [
  /^#threads\/(unread|post\/[A-Za-z0-9%._~!*'()-]{1,1200})$/,
  /^#widgets\/insight\/[0-9a-f]{16}(\/yenile)?$/,
  // A Home Screen widget's own tap (phone-script `tap`, dashboard phoneDeepLink WIDGET_LINK).
  /^#widgets\/w\/[0-9a-f]{16}\/([a-z][a-z0-9-]{0,23})?$/,
  // The agents widget: an agent's chat and the Chats list (dashboard phoneDeepLink CHAT_LINK).
  /^#chat\/[A-Za-z0-9._%-]{1,240}\/(super|member\/[a-z0-9-]{1,80})$/,
  /^#chats$/,
];

/** Where a signed-in phone goes (pure, the page script's own rule): `/` + a whitelisted hash, else `/`. */
export function landingPath(hash: string): string {
  return DEEP_LINK_WHITELIST.some((r) => r.test(hash)) ? `/${hash}` : '/';
}

const MAC_LOGIN_JS = `(function(){
  var d=JSON.parse(document.getElementById('dc-data').textContent);
  var DEEP=[${DEEP_LINK_WHITELIST.map((r) => r.toString()).join(',')}];
  function deep(h){for(var i=0;i<DEEP.length;i++){if(DEEP[i].test(h))return h;}return '';}
  var kept=deep(String(location.hash||''));
  function home(){return '/'+deep(kept);}
  var s=d.s;
  var form=document.getElementById('f'),input=document.getElementById('p'),btn=document.getElementById('go'),msg=document.getElementById('m'),tog=document.getElementById('t');
  var timer=null;
  function say(t,err){msg.textContent=t;msg.className='msg'+(err?' err':'');}
  // A widget's grant hides the form while it signs in; any refusal brings it back.
  function reveal(){if(d.grant){form.hidden=false;document.getElementById('shared').hidden=false;}}
  if(d.qr){say(s.qr,true);}
  tog.addEventListener('click',function(){var shown=input.type==='text';input.type=shown?'password':'text';tog.textContent=shown?s.show:s.hide;input.focus();});
  function countdown(key,ms){
    var until=Date.now()+Math.max(1000,ms||1000);btn.disabled=true;
    if(timer)clearInterval(timer);
    function tick(){var left=Math.ceil((until-Date.now())/1000);if(left<=0){clearInterval(timer);timer=null;btn.disabled=false;say('');return;}say(s[key].replace('{s}',String(left)),true);}
    tick();timer=setInterval(tick,1000);
  }
  var deferred=null;
  window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();deferred=e;});
  function standalone(){return navigator.standalone===true||!!(window.matchMedia&&window.matchMedia('(display-mode: standalone)').matches);}
  function iosSafari(){var u=navigator.userAgent||'';return /iP(hone|ad|od)/.test(u)||(/Macintosh/.test(u)&&navigator.maxTouchPoints>1);}
  function landed(){
    // A fixed host on Android: offer the install before going on (D6). Never on a quick host.
    if(d.fixed&&deferred&&!standalone()){
      form.hidden=true;document.getElementById('inst').hidden=false;
      document.getElementById('ia').addEventListener('click',function(){deferred.prompt();deferred.userChoice.then(function(){location.replace(home());},function(){location.replace(home());});});
      document.getElementById('ig').addEventListener('click',function(){location.replace(home());});
      return;
    }
    location.replace(home());
  }
  // The wake key rides the sign-in (D7): made here, on an address that never changes, its public
  // half posted WITH the sign-in so the Mac sets it on the device this request pairs; the private
  // half (non-extractable) is kept in the phone's record only once the Mac says it took it.
  function b64u(buf){var b=new Uint8Array(buf),x='';for(var i=0;i<b.length;i++)x+=String.fromCharCode(b[i]);return btoa(x).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');}
  function makeKey(){
    if(!d.fixed||!window.crypto||!crypto.subtle||!window.indexedDB)return Promise.resolve(null);
    return crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']).then(function(pair){
      return crypto.subtle.exportKey('jwk',pair.publicKey).then(function(j){
        return {kid:b64u(crypto.getRandomValues(new Uint8Array(16))),pair:pair,jwk:{kty:'EC',crv:'P-256',x:j.x,y:j.y}};
      });
    }).catch(function(){return null;});
  }
  function keep(k){
    return new Promise(function(res){
      try{
        var r=indexedDB.open(d.db.name,d.db.version);
        r.onupgradeneeded=function(){if(!r.result.objectStoreNames.contains(d.db.store))r.result.createObjectStore(d.db.store);};
        r.onerror=function(){res();};
        r.onsuccess=function(){
          try{
            var x=r.result,t=x.transaction(d.db.store,'readwrite'),st=t.objectStore(d.db.store),q=st.get(d.db.key);
            q.onsuccess=function(){var v=q.result&&typeof q.result==='object'&&q.result.v===1?q.result:{v:1};v.wakeKey={kid:k.kid,key:k.pair};st.put(v,d.db.key);};
            t.oncomplete=function(){x.close();res();};t.onerror=function(){x.close();res();};t.onabort=function(){x.close();res();};
          }catch(e){res();}
        };
      }catch(e){res();}
    });
  }
  function send(body,onRefused){
    makeKey().then(function(k){if(k)body.wakeKey={kid:k.kid,jwk:k.jwk};post(body,onRefused,k);});
  }
  function post(body,onRefused,k){
    var ctl=window.AbortController?new AbortController():null,hang=ctl?setTimeout(function(){ctl.abort();},30000):null;
    fetch('/api/handsfree/login',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:ctl?ctl.signal:undefined})
      .then(function(r){return r.json().catch(function(){return {};}).then(function(b){return {status:r.status,body:b,mac:r.headers.get('X-Dreamcontext-Surface')==='mac'};});})
      .then(function(o){
        if(hang)clearTimeout(hang);
        if(o.status===200&&o.body&&o.body.ok){input.value='';say(s.checking,false);(k&&o.body.wake===true?keep(k):Promise.resolve()).then(landed);return;}
        reveal();
        var e=o.body&&o.body.error;
        if(o.status===429){countdown(e==='busy'?'busy':'wait',o.body.retryAfterMs);return;}
        btn.disabled=false;
        if(onRefused&&onRefused(o,e))return;
        if(o.status===503&&e==='not_configured'){say(s.notConfigured,true);return;}
        if(!o.mac){say(s.network,true);return;}
        say(s.refused,true);
      })
      .catch(function(){if(hang)clearTimeout(hang);reveal();btn.disabled=false;say(s.network,true);});
  }
  form.addEventListener('submit',function(ev){
    ev.preventDefault();
    if(btn.disabled)return;
    var pass=input.value;if(!pass.trim()){input.focus();return;}
    btn.disabled=true;say(s.checking,false);
    send({passphrase:pass},function(o,e){if(o.status===401&&e==='invalid_passphrase'){say(s.wrong,true);input.select();return true;}return false;});
  });
  function spend(){
    btn.disabled=true;say(s.pairing,false);
    send({token:d.token},function(o,e){if(e==='invalid_token'||o.status===401){say(s.qr,true);return true;}return false;});
  }
  if(d.grant){
    // A Home Screen widget's tap: its grant signs this browser in, nothing is asked. A spent or
    // stale grant just shows the form (the deep link stays kept).
    form.hidden=true;document.getElementById('shared').hidden=true;
    send({grant:d.grant},function(o,e){if(e==='invalid_token'){say('');return true;}return false;});
  }else if(d.token){
    if(d.fixed&&iosSafari()&&!standalone()){
      // iPhone Safari on a fixed host: the token is NOT spent here. The manifest link carries it,
      // so the installed app's first launch spends it into the APP's own cookie jar.
      form.hidden=true;document.getElementById('shared').hidden=true;
      document.getElementById('hh').textContent=s.installHeading;document.getElementById('hl').textContent=s.installLead;
      document.getElementById('guide').hidden=false;
      document.getElementById('skip').addEventListener('click',function(){
        // Opening in Safari spends the token here: Safari becomes the paired browser instead.
        document.getElementById('guide').hidden=true;form.hidden=false;document.getElementById('shared').hidden=false;
        document.getElementById('hh').textContent=s.heading;document.getElementById('hl').textContent=s.lead;spend();
      });
    }else{
      spend();
    }
  }
})();`;

/** A QR token as the page may carry it (C5): base64url, 16-128 characters; anything else = none. */
export const LOGIN_TOKEN_SHAPE_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function renderMacLoginPage(lang: Lang, opts: { revoked: boolean; qrFailed: boolean; token?: string | null; grant?: string | null; fixedHost?: boolean }): { html: string; csp: string } {
  const s = MAC_LOGIN_STRINGS[lang];
  const token = opts.token && LOGIN_TOKEN_SHAPE_RE.test(opts.token) ? opts.token : null;
  const grant = opts.grant && LOGIN_TOKEN_SHAPE_RE.test(opts.grant) ? opts.grant : null;
  const fixed = opts.fixedHost === true;
  // Only a fixed host's manifest carries the token (a quick host's app would be a dead icon).
  const manifest = fixed && token ? `/manifest.webmanifest?t=${token}` : '/manifest.webmanifest';
  // The install tags the SPA's head has (iOS reads them when the page is added to the Home Screen).
  const head = `<link rel="manifest" href="${esc(manifest)}">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#14171f">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="dreamcontext">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon-180.png">
${splashLaunchLinks()}
`;
  const body = `<header class="hf-hero">
${HANDSFREE_MARK_SVG}
<p class="hf-eyebrow">${esc(s.eyebrow)}</p>
<h1 id="hh">${esc(s.heading)}</h1>
<p id="hl">${esc(opts.revoked ? s.revoked : s.lead)}</p>
</header>
<section id="guide" hidden>
<div class="hf-card hf-note">
<ol><li>${esc(s.install1)}</li><li>${esc(s.install2)}</li><li>${esc(s.install3)}</li></ol>
<p class="small">${esc(s.installNote)}</p>
</div>
<button id="skip" class="linkish" type="button">${esc(s.skipInstall)}</button>
</section>
<section id="inst" class="hf-card" hidden>
<button id="ia" type="button">${esc(s.installApp)}</button>
<button id="ig" class="ghost wide" type="button">${esc(s.goOn)}</button>
</section>
<form id="f" class="hf-card" method="post" action="/login" novalidate>
<label for="p">${esc(s.label)}</label>
<div class="row">
<input id="p" name="passphrase" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" required>
<button class="ghost" id="t" type="button">${esc(s.show)}</button>
</div>
<button id="go" type="submit">${esc(s.submit)}</button>
<div class="msg" id="m" role="status" aria-live="polite"></div>
</form>
<p class="small" id="shared">${esc(s.shared)}</p>`;
  const db = { name: PHONE_DB_NAME, version: PHONE_DB_VERSION, store: PHONE_DB_STORE, key: PHONE_DB_KEY };
  return page(lang, s.title, body, MAC_LOGIN_JS, jsonData({ s, qr: opts.qrFailed, token, grant, fixed, db }), { head });
}

/** Headers every Mac `/login` response carries: the token in the URL must never leak through
 *  a Referer, and nothing about it may be cached. */
const MAC_LOGIN_HEADERS = { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' } as const;

/**
 * GET /login on the phone listener. It NEVER consumes a token (D6): `?t=<token>` (the QR's
 * one-time login) only rides on the page, which posts it to `POST /api/handsfree/login {token}`
 * (the one place a token is spent, and where a failure counts in the limiter), or, in iPhone
 * Safari on a fixed host, puts it on the manifest link so the installed app's first launch
 * spends it. A request with a valid device session lands in `/`. The query string is never
 * logged.
 */
function handleMacLogin(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const lang = pickLang(req.headers['accept-language']);
  const cookie = deviceCookieValue(req);
  if (cookie !== null && hasValidDeviceSession(req)) {
    res.writeHead(302, { Location: '/', ...MAC_LOGIN_HEADERS });
    res.end();
    return;
  }
  const raw = url.searchParams.get(MAC_LOGIN_TOKEN_PARAM);
  const token = raw !== null && LOGIN_TOKEN_SHAPE_RE.test(raw) ? raw : null;
  const rawGrant = url.searchParams.get(WIDGET_GRANT_PARAM);
  const grant = rawGrant !== null && LOGIN_TOKEN_SHAPE_RE.test(rawGrant) ? rawGrant : null;
  // A stale cookie is cleared; with a token in hand the page is a fresh pairing, not a sign-out.
  const revoked = token === null && grant === null && (url.searchParams.get('revoked') === '1' || cookie !== null);
  const extra: Record<string, string> = { ...MAC_LOGIN_HEADERS, ...(cookie !== null ? { 'Set-Cookie': clearDeviceCookieHeader() } : {}) };
  sendPage(res, 200, renderMacLoginPage(lang, { revoked, qrFailed: false, token, grant, fixedHost: macOnFixedHost() }), extra);
}

/** The static manifest's fields (`dashboard/public/manifest.webmanifest`); the phone listener
 *  answers `/manifest.webmanifest` itself so a fixed host's install can carry the token (C5). */
export const PHONE_MANIFEST_BASE = {
  id: '/',
  name: 'dreamcontext',
  short_name: 'dreamcontext',
  description: "Your Mac's dreamcontext chats and pages, on your phone.",
  scope: '/',
  display: 'standalone',
  background_color: '#ffffff',
  theme_color: '#ffffff',
  icons: [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icons/apple-touch-icon-180.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
  ],
} as const;

/** The manifest for one request: `start_url: /login?t=<token>` only on a fixed host with a
 *  well-formed token, else plain `/`. */
export function phoneManifest(token: string | null, fixedHost: boolean): string {
  const t = token !== null && LOGIN_TOKEN_SHAPE_RE.test(token) ? token : null;
  const startUrl = fixedHost && t ? `/login?${MAC_LOGIN_TOKEN_PARAM}=${t}` : '/';
  return JSON.stringify({ ...PHONE_MANIFEST_BASE, start_url: startUrl });
}

/**
 * Where a signed-in phone lands on `/`: the project of the chat that ran most recently (a
 * running one first), else the project opened last — among the projects chosen at start while
 * Mac mode is on (then: the first chosen when none of them has a chat). Null when nothing is
 * registered (the SPA then decides).
 */
export function macLandingVault(): string | null {
  const exposed = macExposedVaults();
  const vaults = listVaults().filter((v) => !exposed.length || exposed.includes(v.name));
  if (exposed.length && !vaults.length) return null;
  const byPath = new Map(vaults.map((v) => [resolve(v.path), v.name]));
  const live = [...liveChatsSnapshot()]
    .filter((e) => byPath.has(resolve(e.projectRoot)))
    .sort((a, b) => Number(b.busy) - Number(a.busy) || (b.turnStartedAt ?? b.lastTurnEndedAt ?? 0) - (a.turnStartedAt ?? a.lastTurnEndedAt ?? 0));
  if (live.length) return byPath.get(resolve(live[0].projectRoot)) ?? null;
  if (exposed.length) return exposed.find((n) => vaults.some((v) => v.name === n)) ?? null;
  const recent = [...vaults].sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''));
  return recent[0]?.name ?? null;
}

/** The Mac gate's landing: `/` (no vault) opens a chat, never the launcher (AC4). */
export function redirectToMacChat(req: IncomingMessage, res: ServerResponse): boolean {
  if (!isGetLike(req) || !/text\/html/.test(String(req.headers.accept || ''))) return false;
  let url: URL;
  try { url = new URL(req.url || '/', 'http://localhost'); } catch { return false; }
  if (url.pathname !== '/' || url.searchParams.has('vault')) return false;
  const name = macLandingVault();
  if (!name) return false;
  url.searchParams.set('vault', name);
  res.writeHead(302, { Location: `/${url.search}`, 'Cache-Control': 'no-store' });
  res.end();
  return true;
}

let macPhoneSource: () => MacPhonePayload = () => ({ mode: 'mac', handsfree: false, battery: { percent: null, charging: true }, sleepAllowed: false, thermal: { state: null, slowed: 0 }, bagMode: false, startedAt: null });

/** The Mac session registers the reader of its battery/sleep state for the phone's chip. */
export function setMacPhoneSource(source: (() => MacPhonePayload) | null): void {
  macPhoneSource = source ?? (() => ({ mode: 'mac', handsfree: false, battery: { percent: null, charging: true }, sleepAllowed: false, thermal: { state: null, slowed: 0 }, bagMode: false, startedAt: null }));
}

// ─── Offline page ───────────────────────────────────────────────────────────

const OFFLINE_STRINGS = {
  en: {
    title: 'Your Mac cannot be reached · dreamcontext',
    eyebrow: 'Hands-free · dreamcontext',
    checking: 'Reaching your Mac…',
    down: 'Your Mac cannot be reached right now',
    lead: 'The Mac is asleep, offline, or dreamcontext is closed. When the Mac is back, the app connects by itself.',
    leadCompose: 'The Mac is asleep, offline, or dreamcontext is closed. When the Mac is back, the app connects by itself.',
    leadWake: 'The Mac is asleep, offline, or dreamcontext is closed. When the Mac is back, the app connects by itself.',
    leadNoKey: 'The Mac is asleep, offline, or dreamcontext is closed. When the Mac is back, the app connects by itself. To wake it from here, connect this phone again on the Mac.',
    note: 'To stay connected with the lid closed, turn Hands-free on on the Mac.',
    placeholder: 'Write to your Mac…',
    send: 'Send',
    to: 'Your message waits here and goes to your last chat when the Mac is back: ',
    wake: 'Open without a message (Wake)',
    sending: 'Sending…',
    starting: 'Your Mac is opening…',
    startingLead: 'When it is ready your chat opens and the message goes there.',
    startingLeadNoText: 'When it is ready the app opens.',
    waiting: 'Waiting on the phone',
    progress: 'Opening · {s} s',
    unreachable: 'Could not reach your Mac',
    unreachableLead: 'Your message stays here. It may be one of these:',
    unreachableLeadNoText: 'It may be one of these:',
    silent: 'Your Mac did not answer',
    why1: 'Your connected device is asleep: the Mac is off or not on a charger.',
    why2: 'dreamcontext is not open on the Mac.',
    why3: 'The Mac has no internet.',
    again: 'Send again once the Mac is on.',
    quick: 'Your Mac is on, but not at this address',
    quickLead: 'Hands-free opened on a temporary address this time. The reason is on the Mac\'s panel.',
    quickCard: 'The link is reconnecting by itself. This page opens your Mac here as soon as it is back.',
    quickCardText: 'The link is reconnecting by itself. This page opens your Mac here as soon as it is back. Your message stays here.',
    retry: 'Try again',
    refused: 'Your Mac did not open',
    notSetup: 'Set up Hands-free once on the Mac.',
    repair: 'To open your Mac from the phone, connect this phone again.',
    clock: 'Your phone\'s clock is wrong. Set it to automatic and try again.',
    refusedOther: 'The Mac refused this request. Try again.',
    limited: 'Tried too often. Try again in {s} s.',
    up: 'Your Mac answered. Opening…',
    upKept: 'Your Mac is on.',
    open: 'Open',
    status: 'Last checked {s} s ago.',
    first: 'Checking…',
  },
  tr: {
    title: 'Mac\'ine ulaşılamıyor · dreamcontext',
    eyebrow: 'Eller serbest · dreamcontext',
    checking: 'Mac\'ine ulaşılıyor…',
    down: 'Mac\'ine şu an ulaşılamıyor',
    lead: 'Mac uyuyor, internetsiz ya da dreamcontext kapalı. Mac açılınca uygulama kendiliğinden bağlanır.',
    leadCompose: 'Mac uyuyor, internetsiz ya da dreamcontext kapalı. Mac açılınca uygulama kendiliğinden bağlanır.',
    leadWake: 'Mac uyuyor, internetsiz ya da dreamcontext kapalı. Mac açılınca uygulama kendiliğinden bağlanır.',
    leadNoKey: 'Mac uyuyor, internetsiz ya da dreamcontext kapalı. Mac açılınca uygulama kendiliğinden bağlanır. Buradan uyandırmak için bu telefonu Mac\'te yeniden bağla.',
    note: 'Kapak kapalıyken de bağlı kalsın istersen Mac\'te Eller serbest\'i aç.',
    placeholder: 'Mac\'e yaz…',
    send: 'Gönder',
    to: 'Mesajın burada bekler, Mac açılınca son sohbetine gider: ',
    wake: 'Mesajsız aç (Uyandır)',
    sending: 'Gönderiliyor…',
    starting: 'Mac açılıyor…',
    startingLead: 'Hazır olunca sohbetin açılır ve mesajın oraya gider.',
    startingLeadNoText: 'Hazır olunca uygulama açılır.',
    waiting: 'Telefonda bekliyor',
    progress: 'Açılıyor · {s} sn',
    unreachable: 'Mac\'e ulaşılamadı',
    unreachableLead: 'Mesajın burada duruyor. Şunlardan biri olabilir:',
    unreachableLeadNoText: 'Şunlardan biri olabilir:',
    silent: 'Mac yanıt vermedi',
    why1: 'Bağlı cihazın uyuyor: Mac kapalı ya da şarjda değil.',
    why2: 'Mac\'te dreamcontext açık değil.',
    why3: 'Mac\'in interneti yok.',
    again: 'Mac açılınca tekrar gönder.',
    quick: 'Mac açık, ama bu adreste değil',
    quickLead: 'Mac\'in eller serbest\'i bu sefer geçici bir adresle açıldı. Nedeni Mac\'teki panelde yazar.',
    quickCard: 'Bağlantı kendiliğinden yeniden kuruluyor. Geri gelir gelmez bu sayfa Mac\'ini burada açar.',
    quickCardText: 'Bağlantı kendiliğinden yeniden kuruluyor. Geri gelir gelmez bu sayfa Mac\'ini burada açar. Mesajın burada duruyor.',
    retry: 'Tekrar dene',
    refused: 'Mac açılmadı',
    notSetup: 'Mac\'te eller serbest\'i bir kez kur.',
    repair: 'Telefondan açmak için bu telefonu yeniden bağla.',
    clock: 'Telefonunun saati yanlış. Saati otomatiğe alıp tekrar dene.',
    refusedOther: 'Mac bu isteği reddetti. Tekrar dene.',
    limited: 'Çok sık denendi. {s} sn sonra tekrar dene.',
    up: 'Mac\'in cevap verdi. Açılıyor…',
    upKept: 'Mac\'in açık.',
    open: 'Aç',
    status: '{s} sn önce kontrol edildi.',
    first: 'Kontrol ediliyor…',
  },
} as const;

/** Timings of the off page (D7): health every 3 s, one re-sent wake after 65 s, give up at 3 min. */
export const OFFLINE_POLL_MS = 3000;
export const OFFLINE_RESEND_MS = 65_000;
export const OFFLINE_GIVE_UP_MS = 180_000;
/** The off page's automatic wake: at most one per minute (the edge's own per-address limit). */
export const OFFLINE_AUTO_GAP_MS = 60_000;
/** localStorage key of the last wake this phone sent (ms), read by the next opening of the app. */
export const OFFLINE_LAST_WAKE_KEY = 'dc-hf-last-wake';

/**
 * The off page's script. The language is picked on the device (the page is cached once and must
 * speak the phone's language offline). It probes `/api/health` and reloads once the phone
 * listener answers. On `<slug>.dreamcontext.app`, with a wake key in the phone's record (C5), it
 * also wakes the Mac (D7): it signs C1's wake string with the device's non-extractable P-256 key
 * and posts it to the edge. With a remembered chat it offers a composer (D19): the text is saved
 * only in the phone's own IndexedDB record, never in the wake, and is armed for delivery only
 * when a wake answers `starting` or `already_on`, or the edge's one-a-minute limit says a wake
 * just went through (the page then waits for that one). The chat title is agent-writable text: it is
 * only ever set with `textContent`.
 */
const OFFLINE_JS = `(function(){
  var d=JSON.parse(document.getElementById('dc-data').textContent);
  var langs=(navigator.languages&&navigator.languages.length?navigator.languages:[navigator.language||'en']);
  var lang='en';for(var i=0;i<langs.length;i++){var l=String(langs[i]).toLowerCase();if(l==='tr'||l.indexOf('tr-')===0){lang='tr';break;}if(l==='en'||l.indexOf('en-')===0){break;}}
  var s=d.strings[lang];document.documentElement.lang=lang;document.title=s.title;
  function $(id){return document.getElementById(id);}
  var h=$('h'),lead=$('lead'),st=$('st'),card=$('card'),cardp=$('cardp'),why=$('why'),cf=$('cf'),tx=$('tx'),sendB=$('send'),to=$('to'),toT=$('tot'),bub=$('bub'),bt=$('bt'),wakeB=$('wake'),prog=$('prog'),retry=$('retry');
  $('eb').textContent=s.eyebrow;tx.placeholder=s.placeholder;tx.setAttribute('aria-label',s.placeholder);sendB.setAttribute('aria-label',s.send);
  wakeB.textContent=s.wake;$('bs').textContent=s.waiting;$('w1').textContent=s.why1;$('w2').textContent=s.why2;$('w3').textContent=s.why3;
  h.textContent=s.checking;lead.textContent='';
  var m=/^([a-z2-7]{10})\\.dreamcontext\\.app$/.exec(location.hostname);
  var slug=m?m[1]:(d.slug||null);
  var UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var rec={v:1},phase='checking',last=0,busy=false,done=false,startAt=0,resent=false,curId=null,retryFn=null;
  // Opening the app wakes the Mac by itself (D7, owner 2026-12-03: "like Telegram"): a launch, or
  // the app brought back to the screen, never a reload. The page reloads itself when hands-free
  // ends while the phone watches (the owner pressed Return on the Mac), and a wake then would
  // open the Mac he just closed. The app's own resume of a page whose Mac is
  // gone hands the intent over in sessionStorage (phoneState.ts), since it arrives by reload.
  // Nothing about this phone is decided before its record is read (loaded): a "Mac is down" answer
  // can beat IndexedDB on a cold launch, and deciding then would read "no key" and drop the wake.
  // sentHere: the text the owner sent on this page; heldId: an older text kept on screen.
  var want=false,lastAuto=0,wasHidden=false,loaded=false,sentHere=null,heldId=null;
  try{var nv=performance.getEntriesByType&&performance.getEntriesByType('navigation')[0];want=nv?nv.type!=='reload':!(performance.navigation&&performance.navigation.type===1);}catch(e){}
  try{var hk=sessionStorage.getItem(d.wakeFlag);if(hk!==null){sessionStorage.removeItem(d.wakeFlag);if(Date.now()-Number(hk)<d.flagMs)want=true;}}catch(e){}
  function show(el,on){el.hidden=!on;}
  function db(){return new Promise(function(res,rej){if(!window.indexedDB){rej(new Error('idb'));return;}var r=indexedDB.open(d.db.name,d.db.version);r.onupgradeneeded=function(){if(!r.result.objectStoreNames.contains(d.db.store))r.result.createObjectStore(d.db.store);};r.onsuccess=function(){res(r.result);};r.onerror=function(){rej(r.error);};});}
  function readRaw(){return db().then(function(x){return new Promise(function(res){try{var q=x.transaction(d.db.store,'readonly').objectStore(d.db.store).get(d.db.key);q.onsuccess=function(){res(q.result||null);};q.onerror=function(){res(null);};}catch(e){res(null);}});}).catch(function(){return null;});}
  function patch(fn){return readRaw().then(function(raw){var v=raw&&typeof raw==='object'&&raw.v===1?raw:{v:1};fn(v);return db().then(function(x){return new Promise(function(res,rej){var t=x.transaction(d.db.store,'readwrite');t.objectStore(d.db.store).put(v,d.db.key);t.oncomplete=function(){res(v);};t.onerror=function(){rej(t.error);};});});});}
  function str(v,max){return typeof v==='string'&&v.length>0&&v.length<=max;}
  function shape(r){
    var o={v:1};if(!r||typeof r!=='object'||r.v!==1)return o;
    var k=r.wakeKey;if(k&&str(k.kid,64)&&k.key&&k.key.privateKey)o.wakeKey=k;
    var c=r.lastChat;if(c&&str(c.vault,200)&&typeof c.conversationId==='string'&&UUID.test(c.conversationId)&&(c.kind==='chat'||c.kind==='super')&&typeof c.title==='string'&&c.title.length<=300)o.lastChat=c;
    var p=r.pending;if(p&&str(p.id,64)&&typeof p.text==='string'&&p.text.length<=d.max&&typeof p.savedAt==='number')o.pending=p;
    return o;
  }
  function canWake(){return !!(slug&&rec.wakeKey&&window.crypto&&crypto.subtle);}
  function canCompose(){return canWake()&&!!rec.lastChat;}
  function b64u(buf){var b=new Uint8Array(buf),x='';for(var i=0;i<b.length;i++)x+=String.fromCharCode(b[i]);return btoa(x).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');}
  function rnd(n){var a=new Uint8Array(n);crypto.getRandomValues(a);return b64u(a);}
  function wake(){
    var k=rec.wakeKey,ts=Math.floor(Date.now()/1000),nonce=rnd(24);
    var msg=d.wakePrefix+'\\n'+slug+'\\n'+k.kid+'\\n'+ts+'\\n'+nonce;
    return crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},k.key.privateKey,new TextEncoder().encode(msg)).then(function(sig){
      var ctl=window.AbortController?new AbortController():null,t=setTimeout(function(){if(ctl)ctl.abort();},12000);
      return fetch(d.edge+'/v1/wake',{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json'},body:JSON.stringify({slug:slug,kid:k.kid,ts:ts,nonce:nonce,sig:b64u(sig)}),signal:ctl?ctl.signal:undefined})
        .then(function(r){clearTimeout(t);return r.json().catch(function(){return {};}).then(function(b){return {status:r.status,body:b||{}};});});
    }).then(function(o){
      // Only a wake the edge took is remembered for the next opening (never a refused or lost one).
      if(o.status===200&&typeof o.body.result==='string'){if(o.body.result==='starting'||o.body.result==='already_on')noteWake();return {result:o.body.result};}
      if(o.status===202){noteWake();return {result:'starting'};}
      return {error:typeof o.body.error==='string'?o.body.error:'edge_error',retryAfter:o.body.retryAfter};
    },function(){return {error:'network'};});
  }
  function text(){return rec.pending?rec.pending.text:'';}
  function clearUi(){show($('nt'),false);show(card,false);show(why,false);show(cf,false);show(bub,false);show(wakeB,false);show(prog,false);show(retry,false);sendB.disabled=false;wakeB.disabled=false;retryFn=null;}
  function composer(line){
    if(!canCompose()){show(wakeB,canWake());return;}
    show(cf,true);if(!tx.value&&rec.pending)tx.value=rec.pending.text;
    if(line){to.textContent=line;toT.textContent='';}else{to.textContent=s.to;toT.textContent=rec.lastChat.title||'';}
    show(wakeB,true);
  }
  function setOff(){
    phase='off';clearUi();h.textContent=s.down;show($('nt'),true);
    // On the permanent address without a key, the page says how this phone gets one.
    lead.textContent=canCompose()?s.leadCompose:canWake()?s.leadWake:(slug&&!rec.wakeKey)?s.leadNoKey:s.lead;
    composer(null);
  }
  // The automatic wake: once per opening, at most one a minute (d.autoGap; the edge lets one
  // wake per address per minute through). A failure lands in its own state, Uyandır in reach.
  // A text the owner sent on this page rides the wake it was sent for; an older one is never armed
  // by itself: the Mac wakes and the text stays on screen with "Aç" (held), never jumped past.
  // The last wake this phone sent, kept across openings: the edge lets one through a minute, so
  // an app opened again right after one waits for that wake instead of being refused (7 Dec).
  function lastWake(){try{var v=Number(localStorage.getItem(d.lastWakeKey));return v>0&&v<=Date.now()?v:0;}catch(e){return 0;}}
  function noteWake(){try{localStorage.setItem(d.lastWakeKey,String(Date.now()));}catch(e){}}
  function autoWake(){
    if(!want)return;want=false;
    if(!canWake()||phase==='starting'||phase==='waking'||Date.now()-lastAuto<d.autoGap)return;
    var carry=!!(rec.pending&&sentHere&&rec.pending.id===sentHere);
    heldId=(!carry&&rec.pending&&canCompose())?rec.pending.id:null;
    lastAuto=Date.now();
    var lw=lastWake();
    // A wake left moments ago (an earlier opening): the Mac may be opening already. Wait for it;
    // the one re-sent wake goes once the edge takes a new one.
    if(Date.now()-lw<d.autoGap){curId=carry?sentHere:null;phase='waking';startAt=lw;resent=false;(carry?arm():Promise.resolve()).then(function(){setStarting(carry);});return;}
    curId=carry?sentHere:null;phase='waking';clearUi();h.textContent=s.starting;lead.textContent=carry?s.startingLead:s.startingLeadNoText;
    doWake(carry);
  }
  function held(){return !!(heldId&&rec.pending&&rec.pending.id===heldId&&canCompose());}
  function setReasons(head){
    clearUi();h.textContent=head;var t=!!(rec.pending||tx.value.trim());
    lead.textContent=t?s.unreachableLead:s.unreachableLeadNoText;
    show(card,true);cardp.textContent='';show(why,true);composer(s.again);
  }
  function setUnreachable(){phase='unreachable';setReasons(s.unreachable);}
  function setSilent(){phase='silent';setReasons(s.silent);}
  function setQuick(){
    phase='quick';clearUi();h.textContent=s.quick;lead.textContent=s.quickLead;
    show(card,true);cardp.textContent=rec.pending?s.quickCardText:s.quickCard;
    retry.textContent=s.retry;show(retry,true);retryFn=function(){doWake(!!rec.pending);};
  }
  function setRefused(code){
    phase='refused';clearUi();h.textContent=s.refused;
    if(code==='wake_not_setup'){lead.textContent=s.notSetup;}
    else if(code==='clock'||code==='clock_skew'){lead.textContent=s.clock;retry.textContent=s.retry;show(retry,true);retryFn=function(){doWake(!!rec.pending);};}
    else if(code==='wake_unknown_device'||code==='wake_bad_signature'||code==='not_paired'||code==='bad_signature'){lead.textContent=s.repair;}
    else{lead.textContent=s.refusedOther;retry.textContent=s.retry;show(retry,true);retryFn=function(){doWake(!!rec.pending);};}
  }
  function setLimited(sec){
    phase='refused';clearUi();h.textContent=s.refused;var until=Date.now()+Math.max(1,Number(sec)||60)*1000;
    function tick(){var left=Math.ceil((until-Date.now())/1000);if(phase!=='refused')return;if(left<=0){setOff();return;}lead.textContent=s.limited.replace('{s}',String(left));setTimeout(tick,1000);}
    tick();
  }
  function setStarting(withText){
    phase='starting';clearUi();h.textContent=s.starting;
    if(withText&&rec.pending){lead.textContent=s.startingLead;bt.textContent=rec.pending.text;show(bub,true);}else{lead.textContent=s.startingLeadNoText;}
    show(prog,true);prog.disabled=true;
    if(!startAt)startAt=Date.now();tickProgress();probe();
  }
  function tickProgress(){if(phase!=='starting')return;prog.textContent=s.progress.replace('{s}',String(Math.round((Date.now()-startAt)/1000)));}
  function arm(){
    if(!curId)return Promise.resolve();
    var id=curId;return patch(function(v){if(v.pending&&v.pending.id===id)v.pending.armedAt=Date.now();}).then(function(v){rec=shape(v);},function(){});
  }
  function onWake(r,withText){
    if(r.result==='starting'||r.result==='already_on'){
      (withText?arm():Promise.resolve()).then(function(){if(r.result==='already_on'){reload();return;}setStarting(withText);});
      return;
    }
    if(r.result==='on_quick'){setQuick();return;}
    if(typeof r.result==='string'&&r.result.indexOf('refused:')===0){setRefused(r.result.slice(8));return;}
    var e=r.error;
    if(e==='rate_limited'){
      // The edge's one-a-minute limit: a wake went through moments ago, so the Mac may be opening.
      // Wait for it (never "Mac açılmadı"); the re-sent wake goes once the minute is over.
      var ra=Number(r.retryAfter);
      if(ra>0&&ra<=60){
        if(phase==='starting')return;
        (withText?arm():Promise.resolve()).then(function(){startAt=Date.now()+ra*1000-d.resend;resent=false;setStarting(withText);});
        return;
      }
      setLimited(r.retryAfter);return;
    }
    if(e==='clock_skew'||e==='not_paired'||e==='bad_signature'){setRefused(e);return;}
    if(e==='replay'||e==='bad_request'){setRefused('other');return;}
    setUnreachable();
  }
  function doWake(withText){
    if(!canWake())return;
    sendB.disabled=true;wakeB.disabled=true;show(retry,false);st.textContent=s.sending;resent=false;startAt=0;
    wake().then(function(r){st.textContent='';onWake(r,withText);});
  }
  function reload(){done=true;location.reload();}
  function unsent(){return phase!=='starting'&&tx.value.trim()&&(!rec.pending||tx.value!==rec.pending.text);}
  function probe(){
    if(busy||done)return;busy=true;
    var ctl=window.AbortController?new AbortController():null;
    var t=setTimeout(function(){if(ctl)ctl.abort();},8000);
    fetch('/api/health',{cache:'no-store',credentials:'same-origin',redirect:'manual',signal:ctl?ctl.signal:undefined})
      .then(function(r){return r.headers.get(d.header)==='mac';},function(){return false;})
      .then(function(up){
        clearTimeout(t);busy=false;last=Date.now();
        if(up){
          // A text typed but not sent is never thrown away by a reload.
          if(unsent()){h.textContent=s.upKept;retry.textContent=s.open;show(retry,true);retryFn=reload;return;}
          if(held()){
            if(phase!=='kept'){phase='kept';clearUi();h.textContent=s.upKept;lead.textContent='';st.textContent='';composer(null);show(wakeB,false);retry.textContent=s.open;show(retry,true);retryFn=reload;}
            return;
          }
          h.textContent=s.up;lead.textContent='';st.textContent='';reload();return;
        }
        if(!loaded)return;
        if(phase==='checking'||phase==='kept')setOff();
        autoWake();
        if(phase==='starting'){
          var gone=Date.now()-startAt;
          if(gone>=d.giveUp){setSilent();return;}
          if(gone>=d.resend&&!resent){resent=true;wake().then(function(r){if(phase!=='starting')return;if(r.result==='starting')return;onWake(r,false);});}
        }
      });
  }
  cf.addEventListener('submit',function(ev){
    ev.preventDefault();if(sendB.disabled)return;
    var t=tx.value.trim();if(!t){tx.focus();return;}if(t.length>d.max)t=t.slice(0,d.max);
    var id=rnd(12);sendB.disabled=true;
    patch(function(v){v.pending={id:id,text:t,savedAt:Date.now()};}).then(function(v){rec=shape(v);curId=id;sentHere=id;heldId=null;tx.value=t;doWake(true);},function(){sendB.disabled=false;setUnreachable();});
  });
  tx.addEventListener('keydown',function(ev){if(ev.key==='Enter'&&!ev.shiftKey&&!ev.isComposing){ev.preventDefault();cf.requestSubmit?cf.requestSubmit():sendB.click();}});
  wakeB.addEventListener('click',function(){if(!wakeB.disabled){curId=null;doWake(false);}});
  retry.addEventListener('click',function(){if(retryFn)retryFn();});
  setInterval(function(){
    if(done)return;tickProgress();
    // While the Mac opens, ask every second: the held address answers ~5 s after the wake.
    if(phase==='starting')probe();
    if(last&&phase!=='starting')st.textContent=s.status.replace('{s}',String(Math.round((Date.now()-last)/1000)));
  },1000);
  setInterval(probe,d.poll);
  document.addEventListener('visibilitychange',function(){
    if(document.visibilityState!=='visible'){wasHidden=true;return;}
    if(wasHidden){wasHidden=false;want=true;}
    probe();
  });
  window.addEventListener('focus',probe);
  window.addEventListener('pageshow',probe);
  readRaw().then(function(raw){rec=shape(raw);if(rec.pending)curId=rec.pending.id;loaded=true;probe();});
})();`;

/** What the off page needs from the Mac besides its strings: the edge it wakes through (one
 *  origin, the only one its CSP may reach besides itself) and, under the verify seam only, the
 *  slug (production reads it from the page's own `<slug>.dreamcontext.app` host). */
export interface OfflinePageOptions { edge?: string; slug?: string | null }

export function renderOfflinePage(lang: Lang, o: OfflinePageOptions = {}): { html: string; csp: string } {
  const s = OFFLINE_STRINGS[lang];
  const edge = (o.edge ?? EDGE_ORIGIN).replace(/\/+$/, '');
  const body = `<header class="hf-hero">
${HANDSFREE_MARK_SVG}
<p class="hf-eyebrow" id="eb">${esc(s.eyebrow)}</p>
<h1 id="h">${esc(s.checking)}</h1>
<p id="lead"></p>
<p class="small" id="nt" hidden>${esc(s.note)}</p>
</header>
<section id="card" class="hf-card hf-note" hidden>
<p id="cardp"></p>
<ol id="why" hidden><li id="w1">${esc(s.why1)}</li><li id="w2">${esc(s.why2)}</li><li id="w3">${esc(s.why3)}</li></ol>
</section>
<div id="bub" class="hf-bubble" hidden><p id="bt"></p><p class="small" id="bs">${esc(s.waiting)}</p></div>
<form id="cf" class="hf-compose" hidden novalidate>
<div class="row">
<textarea id="tx" rows="1" maxlength="${PHONE_PENDING_MAX}" autocomplete="off" enterkeyhint="send"></textarea>
<button id="send" class="send" type="submit">&#8593;</button>
</div>
<p class="small hf-to"><span id="to"></span><strong id="tot"></strong></p>
</form>
<button id="prog" type="button" hidden disabled></button>
<button id="retry" type="button" hidden></button>
<button id="wake" class="ghost wide" type="button" hidden></button>
<p class="small hf-status" id="st" role="status" aria-live="polite">${esc(s.first)}</p>`;
  const data = {
    strings: OFFLINE_STRINGS,
    header: MAC_SURFACE_HEADER,
    edge,
    slug: o.slug ?? null,
    wakePrefix: 'dc-wake/v1',
    db: { name: PHONE_DB_NAME, version: PHONE_DB_VERSION, store: PHONE_DB_STORE, key: PHONE_DB_KEY },
    max: PHONE_PENDING_MAX,
    poll: OFFLINE_POLL_MS,
    resend: OFFLINE_RESEND_MS,
    giveUp: OFFLINE_GIVE_UP_MS,
    autoGap: OFFLINE_AUTO_GAP_MS,
    lastWakeKey: OFFLINE_LAST_WAKE_KEY,
    wakeFlag: PHONE_WAKE_ON_LOAD_KEY,
    flagMs: PHONE_WAKE_ON_LOAD_MS,
  };
  return page(lang, s.title, body, OFFLINE_JS, jsonData(data), { connect: [edge] });
}

/** The offline page and the SW are built once per process. */
let built: { offline: { html: string; csp: string }; sw: string } | null = null;
function builtAssets(): { offline: { html: string; csp: string }; sw: string } {
  if (!built) {
    // The edge is the real one unless the verify seam (scratch HOME only) points elsewhere; only
    // then does the page carry the slug, since a local page has no `<slug>.dreamcontext.app` host.
    const edge = edgeOrigin();
    const seam = edge !== EDGE_ORIGIN;
    const offline = renderOfflinePage('en', { edge, slug: seam ? readEdgeRecord()?.slug ?? null : null });
    built = { offline, sw: serviceWorkerSource(shortHash(offline.html, offline.csp)) };
  }
  return built;
}

/** Tests only: rebuild the cached assets. */
export function resetPhonePagesForTests(): void {
  built = null;
}

// ─── Handlers ───────────────────────────────────────────────────────────────

function isGetLike(req: IncomingMessage): boolean {
  const m = (req.method || 'GET').toUpperCase();
  return m === 'GET' || m === 'HEAD';
}

/**
 * The non-API paths this module owns. Returns true when it answered. On a Mac-mode phone socket:
 * `/login`, the service worker and its offline page. Anywhere else the SW and the offline page
 * are 404 and `/login` is left to the SPA.
 */
export function handlePhonePages(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
  const p = url.pathname;
  if (p !== '/login' && p !== SW_PATH && p !== OFFLINE_PATH && p !== MANIFEST_PATH) return false;
  if (!isPhoneSocket(req)) {
    // Off the phone listener `/login` is the SPA's and the manifest is the static file.
    if (p === '/login' || p === MANIFEST_PATH) return false;
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
    return true;
  }
  if (!isGetLike(req)) {
    sendError(res, 405, 'method_not_allowed', 'Method not allowed.');
    return true;
  }
  if (p === '/login') {
    handleMacLogin(req, res, url);
    return true;
  }
  if (p === MANIFEST_PATH) {
    const body = phoneManifest(url.searchParams.get(MAC_LOGIN_TOKEN_PARAM), macOnFixedHost());
    res.writeHead(200, {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  }
  const a = builtAssets();
  if (p === SW_PATH) {
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Content-Length': Buffer.byteLength(a.sw),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      // The worker may control the whole origin (it is served from the root anyway).
      'Service-Worker-Allowed': '/',
    });
    res.end(req.method === 'HEAD' ? undefined : a.sw);
    return true;
  }
  sendPage(res, 200, a.offline, { 'Cache-Control': 'no-cache' });
  return true;
}

/**
 * GET /api/handsfree/phone (a Mac-mode phone socket, device class): the phone's chip (battery,
 * whether sleep is allowed again). A pure read. 404 anywhere else.
 */
export async function handleHandsfreePhone(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isPhoneSocket(req)) {
    sendError(res, 404, 'not_found', 'No route: GET /api/handsfree/phone');
    return;
  }
  // `fixedHost` (D6, D7): the phone offers the install and makes its wake key only on an address
  // that never changes; the run decides it, never the request's Host header. `wake`: whether the
  // Mac holds THIS device's wake key, so a phone holding one the Mac never got posts it once.
  const body = JSON.stringify({ ...macPhoneSource(), fixedHost: macOnFixedHost(), wake: macHandsfreeAuth().store.hasWakeKey(deviceIdHash(req)) });
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}
