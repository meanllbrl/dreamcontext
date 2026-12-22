/**
 * THE report page (owner 2026-12-22, look A "plain"): one finished form every agent starts from,
 * whatever tool it runs on. It reaches the writer as a command (`dreamcontext report new`), never
 * only as a skill page, because a Codex or Gemini agent has no skill of ours to read.
 *
 * Every part of the kit's `dc-report-*` layer appears, filled with a short made-up case, and the
 * page passes `report check` exactly as written (tests/unit/report-template.test.ts).
 */
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';

/** A report's name on disk and on the command line. */
export const TOPIC_RE = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
/** Where a report lives inside the brain folder. */
export const REPORT_DIR = 'tmp/super';

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function reportTemplate(title: string): string {
  const t = esc(title.replace(/\s+/g, ' ').trim());
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t}</title></head>
<body><div class="dc-doc">
<!--
  HOW TO FILL THIS PAGE. Everything below is a made-up sample: replace it, in the reader's language
  (set lang above), and delete these comments.
  - Keep the order: result and decision, the big picture, findings, what will be done, how we will know, the end.
  - Leave out a part you do not need. A small report is the top and one finding.
  - One finding = one claim as its heading, one picture, at most a line or two.
  - Plain words. File names, line numbers, commit ids, code and tables go ONLY in the closed end.
  - No CSS and no colours of your own: the app draws the page in its own look, light and dark.
  - Colour means two things: the proposal or today's value (accent), and the problem (warn, problem, late).
  - Then open it: dreamcontext super open web <this file>   (in a normal chat: dreamcontext present <this file>)
-->
<article class="dc-report">

<header class="dc-report-top">
  <div class="dc-report-kicker">Delivery review · 4 March</div>
  <h1>${t}</h1>
  <p class="dc-report-lede">One or two sentences: what came out, in words anyone understands.</p>
  <!-- The one thing you want from the reader. Nothing wanted? Write "No decision needed". -->
  <div class="dc-report-ask"><b>Decision for you</b><p>Should all orders go through one list from Monday?</p></div>
</header>

<!-- THE BIG PICTURE: now and next, both visible, never behind tabs. Drop it when nothing changes shape. -->
<section class="dc-report-section">
  <h2>Three order lists should become one</h2>
  <div class="dc-report-figure dc-report-duo">
    <div class="dc-report-pane"><h3>Today</h3><p>Each list is packed without seeing the others.</p>
      <!-- A node is a name of 1 to 4 words with its own id; an edge names two ids. The app draws it. -->
      <div class="dc-graph">
        <div class="dc-node" id="now-web">Website</div><div class="dc-node" id="now-shop">Shop</div><div class="dc-node" id="now-call">Phone</div>
        <div class="dc-node" id="now-pack">Packing</div>
        <div class="dc-edge dc-edge--warn" data-from="now-web" data-to="now-pack"></div>
        <div class="dc-edge dc-edge--warn" data-from="now-shop" data-to="now-pack"></div>
        <div class="dc-edge dc-edge--warn" data-from="now-call" data-to="now-pack"></div>
      </div></div>
    <div class="dc-report-pane dc-report-pane--next"><h3>Proposal</h3><p>One list decides what is packed first.</p>
      <div class="dc-graph">
        <div class="dc-node" id="next-web">Website</div><div class="dc-node" id="next-shop">Shop</div><div class="dc-node" id="next-call">Phone</div>
        <div class="dc-node dc-node--accent" id="next-list">One list</div><div class="dc-node" id="next-pack">Packing</div>
        <div class="dc-edge" data-from="next-web" data-to="next-list"></div>
        <div class="dc-edge" data-from="next-shop" data-to="next-list"></div>
        <div class="dc-edge" data-from="next-call" data-to="next-list"></div>
        <div class="dc-edge dc-edge--accent" data-from="next-list" data-to="next-pack"></div>
      </div></div>
  </div>
</section>

<!-- FINDINGS. Give each the ONE picture that shows its claim: the three here, a bar against a target
     (below), a real screenshot (<img class="dc-img" alt="...">) or an inline svg chart. -->

<!-- Picture: a few outcomes. dc-report-tile plain, --good, --late, or --none (nothing came). -->
<section class="dc-report-section dc-report-finding"><div class="dc-report-finding-no">1</div><div>
  <h2>Phone orders often arrive late or never</h2>
  <p class="dc-report-say">We followed three orders from each side.</p>
  <figure class="dc-report-figure dc-report-duo">
    <div><h3>From the website</h3><div class="dc-report-tiles"><div class="dc-report-tile dc-report-tile--good">1<small>day</small></div><div class="dc-report-tile dc-report-tile--good">1<small>day</small></div><div class="dc-report-tile dc-report-tile--good">2<small>days</small></div></div></div>
    <div><h3>By phone</h3><div class="dc-report-tiles"><div class="dc-report-tile dc-report-tile--late">6<small>days</small></div><div class="dc-report-tile dc-report-tile--none">Lost</div><div class="dc-report-tile dc-report-tile--none">Lost</div></div></div>
  </figure>
</div></section>

<!-- Picture: a chain of up to 4 steps. More steps, or a branch: a dc-graph without dc-report-chain. -->
<section class="dc-report-section dc-report-finding"><div class="dc-report-finding-no">2</div><div>
  <h2>An order counts as sent before anyone packs it</h2>
  <p class="dc-report-say">So nobody looks for the one that is missing.</p>
  <figure class="dc-report-figure dc-report-chain"><div class="dc-graph">
    <div class="dc-node" id="s1">Ordered</div><div class="dc-node" id="s2">Marked sent</div><div class="dc-node dc-node--ghost" id="s3">Not packed</div><div class="dc-node dc-node--warn" id="s4">Never arrives</div>
    <div class="dc-edge" data-from="s1" data-to="s2"></div><div class="dc-edge" data-from="s2" data-to="s3"></div><div class="dc-edge dc-edge--warn" data-from="s3" data-to="s4"></div>
  </div></figure>
</div></section>

<!-- Picture: so many of so many. One <i> each: plain, dc-report-cell--on (the problem), dc-report-cell--fit (right). -->
<section class="dc-report-section dc-report-finding"><div class="dc-report-finding-no">3</div><div>
  <h2>Two of seven boxes go out half empty</h2>
  <figure class="dc-report-figure">
    <h3>Boxes sent on one day</h3>
    <div class="dc-report-cells"><i class="dc-report-cell--on"></i><i class="dc-report-cell--on"></i><i></i><i></i><i></i><i></i><i></i></div>
    <div class="dc-report-key"><span><i class="dc-report-cell--on"></i>Half empty</span><span><i></i>Full</span></div>
  </figure>
</div></section>

<!-- WHAT WILL BE DONE. Short: a name and one sentence each. -->
<section class="dc-report-section">
  <h2>Two changes fix all three</h2>
  <div class="dc-report-figure dc-report-steps">
    <div class="dc-report-step"><h3>One list</h3><p>Every order lands in the same place, whoever took it.</p></div>
    <div class="dc-report-step"><h3>Sent means packed</h3><p>An order is marked sent only when its box is closed.</p></div>
  </div>
</section>

<!-- HOW WE WILL KNOW. A bar against its target: write only --dc-now and --dc-target (no target: leave
     it out). dc-report-goal--problem paints today's value as the problem. -->
<section class="dc-report-section">
  <h2>It worked when nine of ten orders arrive in two days</h2>
  <p class="dc-report-say">Today's values are from last week's count.</p>
  <figure class="dc-report-figure">
    <div class="dc-report-goal" style="--dc-now:72%;--dc-target:90%"><span>Website orders on time</span><strong>72%</strong><i></i></div>
    <div class="dc-report-goal dc-report-goal--problem" style="--dc-now:31%;--dc-target:90%"><span>Phone orders on time</span><strong>31%</strong><i></i></div>
    <div class="dc-report-key"><span><i class="dc-report-cell--fit"></i>Today</span><span><i class="dc-report-cell--on"></i>Today, far off</span><span><i class="dc-report-key-target"></i>Target: 90%</span></div>
  </figure>
</section>

<!-- THE END, closed: the only place for file names, codes, commit ids and tables. Drop it when empty. -->
<footer class="dc-report-end"><details><summary>Evidence and technical detail</summary>
  <dl><dt>How it was counted</dt><dd>Six orders followed by hand, 24 to 28 February. orders/export.csv</dd></dl>
  <div class="dc-table-wrap"><table class="dc-table"><thead><tr><th>Order</th><th>From</th><th class="dc-num">Days</th></tr></thead>
    <tbody><tr><td>First</td><td>Website</td><td class="dc-num">1</td></tr><tr><td>Fourth</td><td>Phone</td><td class="dc-num">6</td></tr></tbody></table></div>
</details></footer>

</article>
</div></body></html>
`;
}

export type NewReport = { ok: true; path: string; rel: string }
  | { ok: false; error: 'invalid_topic' | 'invalid_title' | 'exists' | 'outside_project' | 'not_written'; message: string };

/** Writes a new report page for the project whose brain folder is `contextRoot`. Never overwrites. */
export function writeNewReport(contextRoot: string, topic: string, title: string): NewReport {
  if (!TOPIC_RE.test(topic)) return { ok: false, error: 'invalid_topic', message: 'the topic is the file\'s name: lowercase letters, digits and dashes (at most 80)' };
  if (!title.trim()) return { ok: false, error: 'invalid_title', message: '--title is the report\'s one claim, as a sentence' };
  const rel = `${basename(contextRoot)}/${REPORT_DIR}/${topic}.html`;
  const dir = join(contextRoot, REPORT_DIR);
  const path = join(dir, `${topic}.html`);
  try {
    const project = realpathSync(dirname(contextRoot));
    // A linked folder that leaves the project: nothing there can be opened, so nothing is written.
    for (const p of [contextRoot, dirname(dir), dir]) {
      try { lstatSync(p); } catch { continue; }
      if (!realpathSync(p).startsWith(project + sep)) return { ok: false, error: 'outside_project', message: `${rel} would land outside this project (a linked folder), where it cannot be opened` };
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, reportTemplate(title), { encoding: 'utf-8', flag: 'wx' });
    return { ok: true, path, rel };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return { ok: false, error: 'exists', message: `${rel} is already there: edit it, or name another topic` };
    return { ok: false, error: 'not_written', message: `${rel} could not be written: ${err instanceof Error ? err.message : String(err)}` };
  }
}
