/**
 * Inspect's page side, ONE copy for every surface that lets the owner pick an element on a page
 * and talk about it (owner 2026-11-28: "eski web embed kutucuğunda vardı"; the Browser panel had
 * lost it because it never used this code):
 *
 *  - the web card's bridge (`web-bridge.ts`) includes it in the script the session proxy puts in
 *    every page, and drives it from the page's own pointer events;
 *  - the agent's live browser (the right panel's Browser tab, Super, normal chat and a member's
 *    chat) runs it through CDP `Runtime.evaluate` (`browser-inspect.ts`), driven by the points
 *    the panel maps off its picture.
 *
 * Both draw the same outline and label, and describe a pick the same way (page URL, a stable CSS
 * selector, tag and key attributes, the visible text, the nearest React components, the box), so
 * the window reads both with `readWebPick` (dashboard/src/lib/webPick.ts) and stages the same
 * composer chip. A field input's value is never read.
 *
 * Plain ES2017 source (it runs inside whatever the page is), no backticks, no globals of its own:
 * it declares `host`, `boxEl`, `labelEl`, `overlay()`, `draw(el, picked)` and `describe(el)`
 * in the scope it is pasted into.
 */
export const INSPECT_CORE = `  var host = null, boxEl = null, labelEl = null;
  function overlay() {
    if (host) return;
    host = document.createElement('dreamcontext-inspect');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    var root = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : host;
    var style = document.createElement('style');
    style.textContent = '.b{position:fixed;pointer-events:none;border:2px solid #7c6cff;background:rgba(124,108,255,.14);border-radius:3px;box-sizing:border-box;transition:left 60ms,top 60ms,width 60ms,height 60ms}'
      + '.b.picked{border-color:#3fbf7f;background:rgba(63,191,127,.22)}'
      + '.l{position:fixed;pointer-events:none;font:600 11px/1.6 -apple-system,system-ui,sans-serif;color:#fff;background:#24203a;padding:1px 7px;border-radius:5px;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis}';
    boxEl = document.createElement('div'); boxEl.className = 'b';
    labelEl = document.createElement('div'); labelEl.className = 'l';
    root.appendChild(style); root.appendChild(boxEl); root.appendChild(labelEl);
    (document.documentElement || document.body).appendChild(host);
  }
  function draw(el, picked) {
    if (!boxEl) return;
    var r = el.getBoundingClientRect();
    boxEl.className = picked ? 'b picked' : 'b';
    boxEl.style.left = r.left + 'px'; boxEl.style.top = r.top + 'px';
    boxEl.style.width = r.width + 'px'; boxEl.style.height = r.height + 'px';
    var names = reactOf(el);
    labelEl.textContent = (names && names.length ? names[0] + ' · ' : '') + el.tagName.toLowerCase() + ' ' + Math.round(r.width) + '×' + Math.round(r.height);
    labelEl.style.left = Math.max(0, r.left) + 'px';
    labelEl.style.top = (r.top > 22 ? r.top - 21 : Math.min(window.innerHeight - 20, r.bottom + 3)) + 'px';
  }
  function esc(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\\\$&'); }
  function unique(sel) { try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; } }
  var TEST_ATTRS = ['data-testid', 'data-test', 'data-cy', 'data-qa', 'aria-label', 'name'];
  function stableClass(c) { return c.length < 40 && !/\\d{3,}|^css-|^sc-|^jsx-|__[A-Za-z0-9_-]{5,}$|^_[A-Za-z0-9]{5,}$/.test(c); }
  function part(el) {
    var t = el.tagName.toLowerCase();
    if (el.id && /^[A-Za-z][\\w-]{0,60}$/.test(el.id) && !/\\d{4,}/.test(el.id)) {
      var s = '#' + esc(el.id);
      if (unique(s)) return { s: s, done: true };
    }
    for (var i = 0; i < TEST_ATTRS.length; i++) {
      var v = el.getAttribute(TEST_ATTRS[i]);
      if (v && v.length < 80) {
        var s2 = t + '[' + TEST_ATTRS[i] + '="' + v.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"') + '"]';
        if (unique(s2)) return { s: s2, done: true };
      }
    }
    var cls = Array.prototype.slice.call(el.classList || []).filter(stableClass).slice(0, 2).map(function (c) { return '.' + esc(c); }).join('');
    var p = t + cls;
    var par = el.parentElement;
    if (par) {
      var same = Array.prototype.filter.call(par.children, function (c) { return c.tagName === el.tagName; });
      if (same.length > 1) p += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
    }
    return { s: p, done: false };
  }
  function selectorFor(el) {
    var parts = [];
    var cur = el;
    for (var depth = 0; cur && cur.nodeType === 1 && depth < 14; depth++) {
      var p = part(cur);
      parts.unshift(p.s);
      var sel = parts.join(' > ');
      if (p.done || unique(sel)) return sel;
      if (cur === document.body || cur === document.documentElement) break;
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }
  var KEEP_ATTRS = ['id', 'class', 'name', 'type', 'role', 'aria-label', 'href', 'src', 'alt', 'placeholder', 'title', 'for', 'data-testid', 'data-test', 'data-cy'];
  function attrsOf(el) {
    var o = {};
    for (var i = 0; i < KEEP_ATTRS.length; i++) {
      var v = el.getAttribute(KEEP_ATTRS[i]);
      if (v !== null && v !== '') o[KEEP_ATTRS[i]] = v.length > 160 ? v.slice(0, 159) + '…' : v;
    }
    return o;
  }
  function textOf(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return '';
    var t = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
    return t.length > 300 ? t.slice(0, 299) + '…' : t;
  }
  var FRAMEWORK = /^(InnerLayoutRouter|OuterLayoutRouter|RedirectBoundary|RedirectErrorBoundary|NotFoundBoundary|NotFoundErrorBoundary|ErrorBoundary|ErrorBoundaryHandler|LoadingBoundary|ScrollAndFocusHandler|InnerScrollAndFocusHandler|RenderFromTemplateContext|HotReload|Router|AppRouter|ServerRoot|Root|ReactDevOverlay|HTTPAccessFallbackBoundary|HTTPAccessFallbackErrorBoundary|DevRootHTTPAccessFallbackBoundary|PathnameContextProviderAdapter|AppContainer|StrictMode|Suspense|Fragment|Profiler|Head|Script|Link|Image|ForwardRef|Memo|SegmentViewNode|SegmentStateProvider)$/;
  function reactOf(el) {
    var cur = el, fiber = null;
    for (var d = 0; cur && !fiber && d < 10; d++) {
      var keys = Object.keys(cur);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf('__reactFiber$') === 0 || keys[i].indexOf('__reactInternalInstance$') === 0) { fiber = cur[keys[i]]; break; }
      }
      cur = cur.parentElement;
    }
    var names = [];
    for (var g = 0; fiber && names.length < 3 && g < 300; g++) {
      var t = fiber.type;
      if (t && typeof t !== 'string') {
        var n = t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || (t.type && (t.type.displayName || t.type.name)) || '';
        if (n && /^[A-Z]/.test(n) && !FRAMEWORK.test(n) && !/(Provider|Context|Consumer|Boundary)$/.test(n) && names.indexOf(n) < 0) names.push(n);
      }
      fiber = fiber.return;
    }
    return names.length ? names : null;
  }


  function describe(el) {
    var r = el.getBoundingClientRect();
    return {
      href: location.href,
      title: String(document.title || '').slice(0, 200),
      selector: selectorFor(el),
      tag: el.tagName.toLowerCase(),
      attrs: attrsOf(el),
      text: textOf(el),
      component: reactOf(el),
      box: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  }
`;
