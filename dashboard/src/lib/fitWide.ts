/**
 * A report page fits its frame's width (owner 2026-12-17, "bu rapor gösterim kısmını neden hala
 * çözemedik", phone AND Mac): a block the page drew wider than its column (a 760 px mockup on a
 * 390 px phone or a narrow side panel) is scaled down to the column with CSS `zoom`, the way a PDF
 * or a picture fits, instead of pushing the whole page sideways. The text around it keeps its own
 * size and wraps at the frame's width; pinch zoom (the viewer's own) reads the shrunk block up close.
 *
 * ONE ROOT, every report path: the frame lays a page out at its own width and nothing used to shrink
 * what does not fit, so the page scrolled sideways, drifted while scrolling down, and its frame
 * showed empty space beside the content. The earlier rule (pageDefaultCss: a mockup scrolls inside
 * itself) only reached pages built on the dc- kit; this reaches any page.
 *
 * WHAT FITS: walking from the root down, the OUTERMOST block whose own box is wider than the room
 * its parent gives it. A block whose box fits but whose content spills is walked into; if it still
 * spills after that (a row of two 360 px phones, each one fitting alone), the row itself is scaled.
 * A box that scrolls or clips sideways on purpose (`overflow-x` auto, scroll, hidden, clip: a code block, a table wrapper) is the page's own choice and stays. A page that already fits
 * is untouched (100 %).
 *
 * Every pass first puts back what the last one set, then measures and sets again in the same task:
 * a resize refits from the page's natural widths, and the same answer changes no size (no loop with
 * a ResizeObserver). No React, no CSS imports: importable by root vitest and the server mirror.
 */
export const FIT_WIDE_ATTR = 'data-dc-fit';

export const FIT_WIDE_BRIDGE = `(function () {
  var ATTR = '${FIT_WIDE_ATTR}';
  var queued = 0;
  function px(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function scrollsX(cs) { return /(auto|scroll|hidden|clip)/.test(cs.overflowX); }
  function room(el) {
    var cs = getComputedStyle(el);
    return el.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight);
  }
  function walk(parent, depth) {
    if (depth <= 0) return;
    var avail = room(parent);
    if (avail <= 0) return;
    for (var i = 0; i < parent.children.length; i++) {
      var el = parent.children[i];
      var cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.display === 'contents' || cs.position === 'absolute' || cs.position === 'fixed') continue;
      if (/^(SCRIPT|STYLE|TEMPLATE)$/.test(el.tagName)) continue;
      var w = el.getBoundingClientRect().width;
      var margins = px(cs.marginLeft) + px(cs.marginRight);
      var fitsIn = avail - margins; // a negative margin is room the page gave itself, never a spill
      if (w > fitsIn + 1 && fitsIn > 0) { shrink(el, fitsIn / w); continue; }
      if (scrollsX(cs) || el.scrollWidth <= el.clientWidth + 1) continue;
      walk(el, depth - 1);
      // Its children each fit, yet together they spill (a row of two 360 px phones): the row itself
      // is the block that does not fit, so it is scaled. Kept only when that closes the spill: an
      // overhang (a negative margin, an absolute decoration) grows with the block and never closes,
      // so its ancestors are left as drawn. Never the body (the root's walk sizes a wide body).
      if (el !== document.body && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
        var had = el.hasAttribute(ATTR), was = el.style.zoom;
        shrink(el, el.clientWidth / el.scrollWidth);
        if (el.scrollWidth > el.clientWidth + 1) { el.style.zoom = was; if (!had) el.removeAttribute(ATTR); }
      }
    }
  }
  function shrink(el, k) {
    if (!el.hasAttribute(ATTR)) el.setAttribute(ATTR, el.style.zoom || '');
    var prev = parseFloat(el.style.zoom) || 1;
    el.style.zoom = String(Math.floor(prev * k * 1000) / 1000);
  }
  function fit() {
    queued = 0;
    if (!document.body) return;
    var set = document.querySelectorAll('[' + ATTR + ']');
    for (var i = 0; i < set.length; i++) {
      set[i].style.zoom = set[i].getAttribute(ATTR) || '';
      set[i].removeAttribute(ATTR);
    }
    var root = document.documentElement;
    // Nothing spills: the page fits as drawn (the common case costs one comparison).
    if (root.scrollWidth <= root.clientWidth + 1 && document.body.scrollWidth <= document.body.clientWidth + 1) return;
    // From the root, so a body drawn wider than the frame is itself the block that fits.
    walk(root, 13);
  }
  function soon() { if (!queued) queued = requestAnimationFrame(fit); }
  window.__dcFitWide = fit;
  function start() {
    fit();
    if (window.ResizeObserver) new ResizeObserver(soon).observe(document.body);
    window.addEventListener('resize', soon);
    // A tab or a toggle can open a wide panel without changing the body's size.
    document.addEventListener('click', soon);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(soon);
  }
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
  window.addEventListener('load', soon);
})();`;
