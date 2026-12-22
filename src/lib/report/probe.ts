/**
 * The script the report check runs INSIDE the drawn page (`check.ts`), ahead of the page's own
 * scripts so it hears their errors. It changes only what a reader could (opens tabs and closed
 * parts) and sends one message to the page that framed it.
 *
 * Sizes are what the eye gets: the font size times every scale on the way up (a diagram shrunk to
 * its pane, a block scaled down to its column, an svg's viewBox).
 */
export const REPORT_PROBE = `(function () {
  var found = [], seen = {};
  // The first places of each kind are enough to name it, and the reply stays small on the worst page.
  function add(code, where) { where = where.slice(0, 180); var k = code + where, n = seen[code] || 0; if (!seen[k] && n < 40) { seen[k] = 1; seen[code] = n + 1; found.push({ code: code, where: where }); } }
  function say(s) { s = String(s || '').replace(/\\s+/g, ' ').trim(); return '"' + (s.length > 60 ? s.slice(0, 59) + '\\u2026' : s) + '"'; }
  // A layout observer that ran out of its frame is the browser's own note, not a fault of the page.
  window.addEventListener('error', function (e) { if (e.message && !/ResizeObserver loop/.test(e.message)) add('script_error', say(e.message)); });
  window.addEventListener('unhandledrejection', function (e) { add('script_error', say(e.reason && e.reason.message || e.reason)); });

  function each(sel, fn, root) { [].forEach.call((root || document).querySelectorAll(sel), fn); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // Two frames and a moment: the diagram engine answers a shown tab from a ResizeObserver.
  function settle() { return new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(function () { setTimeout(r, 60); }); }); }); }
  function shown(el) {
    if (!el.getClientRects().length) return false;
    for (var e = el; e; e = e.parentElement) { var c = getComputedStyle(e); if (c.visibility === 'hidden' || +c.opacity === 0) return false; }
    return true;
  }

  function overflow() {
    var root = document.scrollingElement || document.documentElement;
    if (root.scrollWidth <= window.innerWidth + 1) return;
    var wide = null;
    each('body *', function (el) {
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > window.innerWidth + 1 && shown(el)) wide = el; // the last is the innermost
    });
    add('overflow', wide ? '<' + wide.tagName.toLowerCase() + (wide.getAttribute('class') ? ' class="' + wide.getAttribute('class') + '"' : '') + '> ' + say(wide.textContent) : 'the page');
  }

  // A word or a number that runs out of the box drawn around it: the next box covers its end
  // ("12.400" read as "12.40", review 2026-12-22). Sideways only; a part that scrolls is not cut.
  function cut() {
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange(), n;
    while ((n = walker.nextNode())) {
      var el = n.parentElement;
      if (!n.nodeValue.trim() || !el || el.closest('svg, .dc-graph, script, style') || !shown(el)) continue;
      range.selectNodeContents(n);
      var t = range.getBoundingClientRect();
      for (var e = el; e && e !== document.body; e = e.parentElement) {
        var c = getComputedStyle(e);
        if (/auto|scroll/.test(c.overflowX) || /absolute|fixed/.test(c.position)) break;
        if (c.display === 'inline' || c.display === 'contents') continue;
        var clips = c.overflowX !== 'visible', box = clips || parseFloat(c.borderLeftWidth) > 0 || rgba(c.backgroundColor)[3] > 0;
        if (!box) continue;
        var r = e.getBoundingClientRect();
        // One or two pixels wide: words for a screen reader only.
        if (r.width > 4 && (t.right > r.right + 1.5 || t.left < r.left - 1.5)) add('text_cut', say(n.nodeValue));
        break;
      }
    }
  }

  function graphs() {
    each('.dc-graph', function (g) {
      if (!shown(g)) return;
      var nodes = [].slice.call(g.querySelectorAll('.dc-node')), ids = {};
      nodes.forEach(function (n) { if (n.id) ids[n.id] = 1; });
      each('.dc-edge[data-from], .dc-edge[data-to]', function (e) {
        var a = e.getAttribute('data-from'), b = e.getAttribute('data-to');
        if (!ids[a]) add('graph_not_drawn', 'an arrow from ' + say(a) + ', which is no node of its diagram');
        if (!ids[b]) add('graph_not_drawn', 'an arrow to ' + say(b) + ', which is no node of its diagram');
      }, g);
      if (!nodes.length) add('graph_not_drawn', 'a diagram with no dc-node');
      if (nodes.length < 2) return;
      var arrows = [].some.call(g.querySelectorAll('path.dc-edge-path'), function (p) { var r = p.getBoundingClientRect(); return r.width > 0 || r.height > 0; });
      if (!g.classList.contains('dc-graph--laid') || !arrows) add('graph_not_drawn', 'the diagram ' + say(nodes.map(function (n) { return n.textContent.trim(); }).join(', ')));
    });
  }

  // What the eye gets.
  function area(m) { return Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)); }
  function sizeOf(el) {
    var px = parseFloat(getComputedStyle(el).fontSize), k = el.currentCSSZoom || 1;
    if (el.ownerSVGElement && el.getScreenCTM) { var m = el.getScreenCTM(); return m ? px * area(m) : px; }
    for (var e = el; e; e = e.parentElement) { var t = getComputedStyle(e).transform; if (t && t !== 'none') k *= area(new DOMMatrix(t)); }
    return px * k;
  }
  var ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), memo = {};
  function rgba(c) {
    if (memo[c]) return memo[c];
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = 'transparent'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1);
    var d = ctx.getImageData(0, 0, 1, 1).data;
    return (memo[c] = [d[0], d[1], d[2], d[3] / 255]);
  }
  function over(top, under) { var a = top[3]; return [0, 1, 2].map(function (i) { return top[i] * a + under[i] * (1 - a); }).concat(1); }
  function lum(c) { var v = [0, 1, 2].map(function (i) { var x = c[i] / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }
  function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  // Each drawing's filled shapes, read once per look: a big chart has thousands for every label.
  var painted = new Map();
  function shapes(svg) {
    if (!painted.has(svg)) {
      var list = [];
      each('rect, circle, ellipse, path, polygon', function (s) {
        if (!s.closest('defs, marker, clipPath, mask') && getComputedStyle(s).fill !== 'none') list.push({ el: s, r: s.getBoundingClientRect() });
      }, svg);
      painted.set(svg, list);
    }
    return painted.get(svg);
  }
  // The solid colour behind an element, or null when a picture or a gradient is (not judged).
  function ground(el) {
    var layers = [], box = el.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
    if (el.ownerSVGElement) {
      // The last filled shape under the middle of the text, drawn before it.
      var shape = null, svg = el.ownerSVGElement;
      while (svg.ownerSVGElement) svg = svg.ownerSVGElement;
      shapes(svg).forEach(function (s) {
        if (x >= s.r.left && x <= s.r.right && y >= s.r.top && y <= s.r.bottom && (s.el.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) shape = s.el;
      });
      if (shape) {
        var sc = getComputedStyle(shape);
        // A freehand shape's box says nothing about where its paint is.
        if (!/^(rect|circle|ellipse)$/i.test(shape.tagName) || /url\\(/.test(sc.fill)) return null;
        var f = rgba(sc.fill);
        layers.push([f[0], f[1], f[2], f[3] * sc.fillOpacity * sc.opacity]);
      }
    }
    for (var e = el; e && layers.every(function (l) { return l[3] < 1; }); e = e.parentElement) {
      var c = getComputedStyle(e);
      if (c.backgroundImage !== 'none' && !e.matches('mark, .dc-mark')) return null;
      layers.push(rgba(c.backgroundColor));
    }
    return layers.reverse().reduce(function (under, l) { return over(l, under); }, [255, 255, 255, 1]);
  }

  function texts() {
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), done = new Set(), n;
    while ((n = walker.nextNode())) {
      var el = n.parentElement;
      if (!n.nodeValue.trim() || !el || done.has(el) || /^(SCRIPT|STYLE|TITLE|TEMPLATE|NOSCRIPT)$/i.test(el.tagName) || el.closest('.dc-graph-zoom') || !shown(el)) continue;
      done.add(el);
      var words = say(n.nodeValue), size = sizeOf(el), cs = getComputedStyle(el);
      if (size < 12.9) add('small_text', words + ' ' + Math.round(size * 10) / 10 + ' px');
      var bg = ground(el);
      if (!bg) continue;
      var ink = rgba(el.ownerSVGElement ? cs.fill : cs.color).slice();
      for (var e = el; e; e = e.parentElement) ink[3] *= +getComputedStyle(e).opacity;
      var need = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700) ? 3 : 4.5, r = ratio(over(ink, bg), bg);
      if (r < need - 0.05) add('low_contrast', words + ' ' + Math.round(r * 10) / 10 + ':1');
    }
  }

  function look() { painted.clear(); overflow(); cut(); graphs(); texts(); }
  // Opens every tab of every group twice, so each one is also left and come back to.
  async function tabs() {
    var groups = [].slice.call(document.querySelectorAll('.dc-tabs'));
    for (var round = 0; round < 2; round++) for (var g = 0; g < groups.length; g++) {
      if (!shown(groups[g])) continue;
      var all = groups[g].querySelectorAll('.dc-tablist .dc-tab');
      // Before coming back: away long enough for the diagram engine to notice (its SETTLE is 150 ms).
      if (round && groups[g].querySelector('.dc-graph')) await wait(180);
      for (var i = 0; i < all.length; i++) { all[i].click(); await settle(); if (round) graphs(); else look(); }
    }
  }
  async function run() {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    await wait(200);
    look();
    each('details:not([open])', function (d) { d.open = true; });
    await settle();
    look();
    await tabs();
    parent.postMessage({ type: 'dc-report-probe', reply: { width: window.innerWidth, found: found } }, '*');
  }
  if (document.readyState === 'complete') run(); else window.addEventListener('load', run);
})();`;
