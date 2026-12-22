#!/usr/bin/env node
// Vendor the chosen Excalidraw library items into the draw kit as `piece`s.
//
// The owner picked 16 libraries from github.com/excalidraw/excalidraw-libraries on the "Çizim
// bileşenleri" board (2026-12-13). This script keeps only the items we use, strips their ids,
// bindings and versions, moves each to 0,0, marks which texts are slots a spec fills (`label`,
// `note`, `yes`, `no`), and writes one JSON per library to skill-draw/scripts/lib/pieces/ with its
// source, authors and licence. Re-run it to refresh a library; never hand-edit the JSON.
//
//   node scripts/diagrams/vendor-draw-pieces.mjs [--libs <dir of <owner>_<name>.json>]
//
// Without --libs it fetches each library from the catalogue repo's main branch.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'skill-draw', 'scripts', 'lib', 'pieces');
const RAW = 'https://raw.githubusercontent.com/excalidraw/excalidraw-libraries/main/libraries/';
const LICENSE = 'MIT (excalidraw-libraries catalogue rule: every library is published under MIT)';

// A text rule: `slot` = a spec fills it (the library's text is the fallback unless `blank`);
// `drop` = removed. Rules match the text (regex) or a minimum font size (`minFont`, for the
// big section titles the wireframe kit draws above each item). Unmatched texts are kept.
const LABEL = [{ match: /.*/s, slot: 'label', blank: true }];
const LABEL_KEEP = [{ match: /.*/s, slot: 'label' }];

/** @type {{ key: string, file: string, name: string, source: string, authors: string[], note?: string, group: string, size: object, items: object[] }[]} */
const LIBS = [
  {
    key: 'flow-chart-symbols', file: 'finfin/flow-chart-symbols', name: 'Flow Chart Symbols', authors: ['Fin'],
    group: 'flow', size: { w: 180 },
    items: [
      ['start-end', 14], ['process', 13], ['decision', 12], ['document', 11], ['documents', 10],
      ['database', 4], ['input', 7], ['manual-input', 9], ['predefined', 8], ['preparation', 3],
      ['delay', 2], ['connector', 1, { w: 60 }], ['off-page', 0, { w: 70 }],
    ].map(([k, i, size]) => ({ key: k, index: i, texts: LABEL, size })),
  },
  {
    key: 'decision-flow-control', file: 'aretecode/decision-flow-control', name: 'Decision flow control', authors: ['James Wiens'],
    group: 'decision', size: { w: 300 },
    items: [['sideways', 3], ['down', 4], ['fork-down', 6], ['fork-right', 1]].map(([k, i]) => ({
      key: k, index: i,
      texts: [{ match: /^Condition$/, slot: 'label', blank: true }, { match: /^Yes$/, slot: 'yes' }, { match: /^No$/, slot: 'no' }],
    })),
  },
  {
    key: 'information-architecture', file: 'inwardmovement/information-architecture', name: 'Information Architecture', authors: ['inwardmovement'],
    group: 'ia', size: { w: 80 },
    items: [
      ['page', 0], ['file', 1], ['flow-reference', 2], ['page-stack', 3], ['file-stack', 4], ['cluster', 5],
      ['decision-point', 6], ['conditional-branch', 7], ['conditional-selector', 8], ['concurrent-set', 9],
      ['continuation', 10], ['area', 12, { w: 160 }], ['iterative-area', 13, { w: 160 }], ['conditional-area', 14, { w: 160 }],
    ].map(([k, i, size]) => ({ key: k, index: i, size })),
  },
  {
    key: 'bubbles', file: 'ocapraro/bubbles', name: 'Bubbles', authors: ['Oscar Capraro'],
    group: 'bubble', size: { w: 220 },
    items: [['speech-left', 0], ['speech-right', 1], ['thought', 2]].map(([k, i]) => ({ key: k, index: i, labelBox: k === 'thought' ? [0.26, 0.08, 0.96, 0.6] : [0.05, 0.08, 0.95, 0.72] })),
  },
  {
    key: 'lo-fi-wireframing-kit', file: 'spfr/lo-fi-wireframing-kit', name: 'Lo-Fi Wireframing Kit', authors: ['Aleksandra Lazovic'],
    group: 'wire', size: { scale: 1 },
    items: [
      { key: 'alert-info', index: 3, region: [2700, 205, 3070, 262], texts: [{ match: /folder/, slot: 'label' }] },
      { key: 'alert-success', index: 3, region: [2700, 270, 3070, 327], texts: [{ match: /completed/, slot: 'label' }] },
      { key: 'alert-error', index: 3, region: [2700, 336, 3070, 392], texts: [{ match: /error/, slot: 'label' }] },
      { key: 'badge', index: 6, region: [3270, 380, 3380, 425], texts: LABEL_KEEP },
      { key: 'badge-success', index: 6, region: [3380, 380, 3485, 425], texts: LABEL_KEEP },
      { key: 'badge-warning', index: 6, region: [3485, 380, 3592, 425], texts: LABEL_KEEP },
      { key: 'badge-error', index: 6, region: [3592, 380, 3700, 425], texts: LABEL_KEEP },
      { key: 'tags', index: 5 },
      { key: 'breadcrumbs', index: 7 },
      { key: 'dropdown', index: 2, texts: [{ match: /^Dropdown$/, minFont: 20, drop: true }] },
      { key: 'card', index: 14, texts: [{ match: /Read more/, slot: 'label' }] },
      { key: 'table', index: 15 },
      { key: 'tabs', index: 16 },
      { key: 'sidebar', index: 18 },
    ].map((it) => ({ ...it, texts: [{ minFont: 28, drop: true }, ...(it.texts || [])] })),
  },
  {
    key: 'universal-ui-kit', file: 'manuelernestog/universal-ui-kit', name: 'Universal UI kit', authors: ['Manuel Ernesto Garcia'],
    group: 'wire', size: { scale: 0.8 },
    items: [
      { key: 'tooltip', index: 0, texts: LABEL_KEEP, size: { scale: 1.6 } },
      { key: 'progress-ring', index: 1, texts: LABEL_KEEP },
      { key: 'progress-bar', index: 13 },
      { key: 'calendar', index: 7 },
      { key: 'date-input', index: 16 },
      { key: 'number-input', index: 15 },
      { key: 'select', index: 17, texts: LABEL_KEEP },
      { key: 'checkbox-on', index: 18, texts: LABEL_KEEP },
      { key: 'checkbox-off', index: 19, texts: LABEL_KEEP },
      { key: 'button-group', index: 20 },
      { key: 'dialog', index: 10, texts: [{ match: /^Alert$/, slot: 'label' }, { match: /Desription/, slot: 'note' }, { match: /^Yes$/, slot: 'yes' }, { match: /^No$/, slot: 'no' }] },
      { key: 'pie', index: 4 }, { key: 'line-chart', index: 5 }, { key: 'bar-chart', index: 6 },
    ],
  },
  {
    key: 'system-design', file: 'rohanp/system-design', name: 'System Design Components', authors: ['Rohan Pithadiya'],
    group: 'arch', size: { w: 110 },
    items: [
      ['server', 1], ['servers', 2], ['database', 5], ['relational-db', 6], ['object-storage', 7], ['cold-storage', 8],
      ['document-db', 9], ['columnar-db', 10], ['graph-db', 11], ['key-value', 13], ['dns', 15], ['load-balancer', 16, { w: 70 }],
      ['queue', 17, { w: 140 }], ['pipeline', 18, { w: 150 }], ['cloud', 19, { w: 140 }], ['cloud-stream', 20, { w: 130 }],
      ['archive', 21], ['web-app', 23, { w: 140 }],
    ].map(([k, i, size]) => ({ key: k, index: i, size, texts: [{ match: /^\d+$/, drop: true }, { minFont: 14, match: /[A-Za-z]{2}/, slot: 'label' }] })),
  },
  {
    key: 'c4-architecture', file: 'dmitry-burnyshev/c4-architecture', name: 'C4 Architecture', authors: ['Dmitry Burnyshev'],
    group: 'c4', size: { w: 220 },
    items: [['person', 1, { w: 180 }], ['container', 2], ['mobile-app', 3], ['component', 4], ['system', 5], ['external-system', 6], ['database', 7], ['boundary', 8, { w: 420 }]]
      .map(([k, i, size]) => ({
        key: k, index: i, size,
        texts: [{ match: /^\[/, slot: 'kind' }, { match: /\?\s*$/, slot: 'note', blank: true }, { match: /.*/s, slot: 'label' }],
      })),
  },
  {
    key: 'architecture-diagram-components', file: 'anna-pastushko/architecture-diagram-components', name: 'Architecture diagram components', authors: ['Anna Pastushko'],
    group: 'arch', size: { w: 90 },
    items: [['user', 6], ['users', 7], ['device', 8], ['host', 9], ['email', 10], ['github', 2], ['docker', 1], ['vpc', 3, { w: 300 }], ['private-subnet', 4, { w: 260 }], ['public-subnet', 5, { w: 260 }]]
      .map(([k, i, size]) => ({ key: k, index: i, size, texts: LABEL_KEEP })),
  },
  {
    key: 'comms-platform-icons', file: 'adamkdean/comms-platform-icons', name: 'Comms Platform Icons', authors: ['Adam K Dean'],
    group: 'comms', size: { w: 64 },
    items: [['email', 0], ['email-box', 1, { w: 120 }], ['slack-box', 2, { w: 120 }], ['discord-box', 3, { w: 120 }], ['slack', 4], ['discord', 5]]
      .map(([k, i, size]) => ({ key: k, index: i, size, texts: LABEL_KEEP })),
  },
  {
    key: 'icons', file: 'xxxdeveloper/icons', name: 'Icons', authors: ['xxxDeveloper'],
    group: 'icon', size: { w: 48 },
    items: ['paper', 'documents', 'message', 'clipboard', 'notes', 'table', 'attachment', 'cloud', 'delete', 'zip', 'password',
      'code', 'share', 'upload', 'download', 'sql', 'xls', 'doc', 'pdf', 'ppt', 'gif', 'jpg', 'png', 'mp3', 'mov'].map((n) => ({ key: n, byName: n })),
  },
  {
    key: 'artem-s-icons', file: 'artem-anufrij-live-de/artem-s-icons', name: "Artem's icons", authors: ['Artem Anufrij'],
    group: 'icon', size: { w: 48 },
    items: [['organisation', 'organisation', { w: 120 }], ['process', 'process'], ['laptop', 'laptop'], ['tablet', 'tablet'], ['smartphone', 'smartphone', { h: 56 }],
      ['cancel', 'cancel'], ['accept', 'accept'], ['server', 'server'], ['warning', 'warning'], ['info', 'information'], ['finish', 'finish'],
      ['next-step', 'next step'], ['start-step', 'start step'], ['files', 'files'], ['folder', 'folder'], ['important', 'important', { h: 48 }],
      ['target', 'target'], ['question', 'question']].map(([k, n, size]) => ({ key: k, byName: n, size })),
  },
  {
    key: 'checkmarks', file: 'toman/checkmarks', name: 'Checkmarks', authors: ['Toman'],
    group: 'stamp', size: { w: 48 },
    items: [['yes', 'Yes'], ['no', 'Nope'], ['what', 'What'], ['attention', 'Exclamation']].map(([k, n]) => ({ key: k, byName: n })),
  },
  {
    key: 'robots', file: 'kaligule/robots', name: 'Robots', authors: ['Kaligule'],
    group: 'figure', size: { h: 100 },
    items: [['robot', 0], ['robot-cheer', 1], ['robot-proud', 2], ['robot-worried', 3], ['robot-thinking', 4], ['robot-angry', 5], ['robot-broken', 6]]
      .map(([k, i]) => ({ key: k, index: i })),
  },
  {
    key: 'stick-figures', file: 'youritjang/stick-figures', name: 'Stick Figures', authors: ['Youri Tjang'],
    group: 'figure', size: { h: 100 },
    items: [['person', 'Stick man'], ['person-moustache', 'Moustache man'], ['person-girl', 'Girl'], ['person-guy', 'Guy'], ['person-grandma', 'Grandma'],
      ['person-child', 'Child', { h: 70 }], ['person-shrug', 'Shrug'], ['person-happy', 'Happy'], ['person-sad', 'Sad']].map(([k, n, size]) => ({ key: k, byName: n, size })),
  },
  {
    key: 'stick-figures-collaboration', file: 'gianpaima/stick-figures-collaboration', name: 'Stick Figures Collaboration', authors: ['freepik', 'dwelle'],
    note: 'Drawn from Freepik artwork (freepik.com): a board or picture that uses a scene/* piece and leaves the app credits "Illustration: Freepik".',
    group: 'scene', size: { w: 240 },
    items: [['communication', 'Communication'], ['problem-solving', 'Problem solving'], ['listening', 'Active listening'], ['presentation', 'Presentation'], ['ideation', 'Ideation'], ['conversation', 'Conversation']]
      .map(([k, n]) => ({ key: k, byName: n })),
  },
];

const args = process.argv.slice(2);
const libsDir = args.includes('--libs') ? args[args.indexOf('--libs') + 1] : null;

async function loadLib(file) {
  const local = libsDir && join(libsDir, file.replace('/', '_') + '.json');
  if (local && existsSync(local)) return JSON.parse(readFileSync(local, 'utf8'));
  const res = await fetch(RAW + file + '.excalidrawlib');
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return res.json();
}

const r1 = (n) => Math.round(n * 10) / 10;

function extent(e) {
  if (Array.isArray(e.points) && e.points.length) {
    const xs = e.points.map((p) => e.x + p[0]); const ys = e.points.map((p) => e.y + p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return [e.x, e.y, e.x + (e.width || 0), e.y + (e.height || 0)];
}

function textRule(rules, e) {
  for (const r of rules || []) {
    if (r.minFont != null && !(e.fontSize >= r.minFont)) continue;
    if (r.match && !r.match.test(e.text)) continue;
    return r;
  }
  return null;
}

/** One library element, reduced to what the kit's primitives draw, at an offset of (-ox,-oy). */
function clean(e, ox, oy, rule) {
  let type = e.type === 'draw' ? 'line' : e.type;
  // An arrow with no head is a line: the kit puts a head on every arrow it draws.
  if (type === 'arrow' && !e.endArrowhead) type = 'line';
  const o = { type, x: r1(e.x - ox), y: r1(e.y - oy) };
  if (type !== 'line' && type !== 'arrow' && type !== 'freedraw') { o.width = r1(e.width); o.height = r1(e.height); }
  if (e.points) o.points = e.points.map(([px, py]) => [r1(px), r1(py)]);
  if (type === 'arrow') { o.endArrow = e.endArrowhead || null; o.startArrow = e.startArrowhead || null; }
  if (type === 'line' && (e.startArrowhead || e.endArrowhead)) { o.startArrow = e.startArrowhead || null; o.endArrow = e.endArrowhead || null; }
  if (type === 'text') {
    o.text = e.text; o.fontSize = r1(e.fontSize || 20); o.align = e.textAlign || 'left';
    o.width = r1(e.width); o.height = r1(e.height); o.color = e.strokeColor || '#1e1e1e';
    if (rule && rule.slot) { o.slot = rule.slot; if (rule.blank) o.blank = true; }
  } else {
    o.strokeColor = e.strokeColor || '#1e1e1e';
    if (e.backgroundColor && e.backgroundColor !== 'transparent') o.backgroundColor = e.backgroundColor;
    if (e.fillStyle && e.fillStyle !== 'solid') o.fillStyle = e.fillStyle;
    if (e.strokeWidth != null && e.strokeWidth !== 2) o.strokeWidth = e.strokeWidth;
    if (e.strokeStyle && e.strokeStyle !== 'solid') o.strokeStyle = e.strokeStyle;
    if (e.roundness) o.roundness = true;
  }
  if (e.roughness != null && e.roughness !== 1) o.roughness = e.roughness;
  if (e.opacity != null && e.opacity !== 100) o.opacity = e.opacity;
  if (e.angle) o.angle = Math.round(e.angle * 1e4) / 1e4;
  return o;
}

const manifest = [];
mkdirSync(OUT, { recursive: true });
for (const lib of LIBS) {
  const raw = await loadLib(lib.file);
  const items = raw.libraryItems || (raw.library || []).map((els) => ({ elements: els }));
  const out = {};
  for (const it of lib.items) {
    const src = it.byName != null ? items.find((x) => x.name === it.byName) : items[it.index];
    if (!src) throw new Error(`${lib.file}: no item ${it.byName ?? it.index}`);
    let els = (src.elements || []).filter((e) => !e.isDeleted);
    if (it.region) {
      const [x0, y0, x1, y1] = it.region;
      els = els.filter((e) => { const [a, b, c, d] = extent(e); const cx = (a + c) / 2, cy = (b + d) / 2; return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1; });
    }
    const rules = it.texts;
    els = els.filter((e) => e.type !== 'text' || !(textRule(rules, e) || {}).drop);
    if (!els.length) throw new Error(`${lib.file}/${it.key}: nothing left`);
    const ex = els.map(extent);
    const ox = Math.min(...ex.map((b) => b[0])), oy = Math.min(...ex.map((b) => b[1]));
    const w = Math.max(...ex.map((b) => b[2])) - ox, h = Math.max(...ex.map((b) => b[3])) - oy;
    const entry = { w: r1(w), h: r1(h), size: it.size || lib.size };
    if (it.labelBox) entry.labelBox = it.labelBox;
    entry.elements = els.map((e) => clean(e, ox, oy, e.type === 'text' ? textRule(rules, e) : null));
    // A slot is filled once per piece: a rule matching two texts would print the label twice.
    const slots = entry.elements.filter((e) => e.slot).map((e) => e.slot);
    const twice = slots.find((s, k) => slots.indexOf(s) !== k);
    if (twice) throw new Error(`${lib.file}/${it.key}: slot '${twice}' matches more than one text; narrow its rule`);
    out[`${lib.group}/${it.key}`] = entry;
  }
  const doc = {
    library: lib.name,
    source: `https://github.com/excalidraw/excalidraw-libraries/blob/main/libraries/${lib.file}.excalidrawlib`,
    authors: lib.authors,
    license: LICENSE,
    ...(lib.note ? { attribution: lib.note } : {}),
    vendored: 'scripts/diagrams/vendor-draw-pieces.mjs (do not hand-edit)',
    pieces: out,
  };
  writeFileSync(join(OUT, `${lib.key}.json`), JSON.stringify(doc) + '\n');
  manifest.push(`${lib.key}.json: ${Object.keys(out).length} pieces`);
}
console.log(manifest.join('\n'));
