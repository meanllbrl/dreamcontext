/**
 * Comparison, headline, gate slice, receipt kinds and the report writer (plan hafiza-en-iyi C7, C8,
 * C10, D8, D10; criteria 11, 12), on hand-computed score rows: the spread is the largest pairwise
 * difference among runs; "not worse" is paired and spread-aware; judge-free checks allow no difference;
 * a low-sample kind never gates alone; rows of another identity are refused; the three headline
 * sentences follow the rule; the gate slice builder refuses a held case, puts owner corrections first and skill incidents first inside their kind; the
 * baseline is train only; the report fills every placeholder and refuses implementation words and em
 * dashes. Fictional cast only.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  IdentityMismatch, allowed, baselineMarkdown, compareRuns, headline, kindsBehind, meanRows, readBaseline, spreadOf, writeBaseline,
  type BaselineFile, type MeanRow, type Metric,
} from '../../scripts/memory-eval/bench/compare.js';
import { HeldCaseRefused, buildGateSlice, receiptKinds } from '../../scripts/memory-eval/bench/gate.js';
import { ReportShapeError, ReportWordError, fillReport, renderAppendix, show, type ReportInput } from '../../scripts/memory-eval/bench/report-html.js';
import { KIND_NAMES, sealCase, validatePublicReceipt, type Case, type KindName, type Ratio, type ScoreRow, type TreeBuild } from '../../scripts/memory-eval/bench/schema.js';

const CAND: TreeBuild = { id: 'tree-cand', dist: '/tmp/acme/c/dist/index.js', commit: 'c'.repeat(40), memoryHash: 'd'.repeat(64) };
const REF: TreeBuild = { id: 'tree-ref', dist: '/tmp/acme/r/dist/index.js', commit: 'e'.repeat(40), memoryHash: 'f'.repeat(64) };
const idOf = (b: TreeBuild): string => `tree:${b.commit}:${b.memoryHash}`;

const R = (hit: number, of: number): Ratio => ({ hit, of });

function sr(b: TreeBuild, run: number, kind: KindName, o: Partial<ScoreRow> = {}): ScoreRow {
  return {
    build: b.id, identity: idOf(b), half: 'train', kind, run, cases: 40, lowSample: false,
    mustArrive: R(50, 100), allMustCases: R(20, 40), zeroRecall: R(5, 40), precision: R(60, 100), unlabelledShare: R(1, 100),
    skillNamed: R(5, 10), ruleArrived: null, violations: { silenceFiles: 0, machineCalls: 0, peerLeaks: 0 },
    candidateCoverage: R(90, 100), topicInJudgeInput: R(8, 10), costPerTurnUsd: 0.002, latencyMs: { p50: 3000, p90: 9000 }, problems: 0, ...o,
  };
}

describe('spreadOf', () => {
  it('is the largest pairwise difference among the runs, per kind and metric', () => {
    const s = spreadOf([sr(REF, 0, 'all', { mustArrive: R(50, 100) }), sr(REF, 1, 'all', { mustArrive: R(55, 100) }), sr(REF, 2, 'all', { mustArrive: R(52, 100) })]);
    expect(s.all!.mustArrive).toBeCloseTo(0.05);
    expect(s.all!.precision).toBe(0);
    expect(s.all!.ruleArrived).toBeUndefined(); // not applicable in any run
  });

  it('a kind without its own spread takes the `all` spread; judge-free metrics allow zero', () => {
    const s = { all: { mustArrive: 0.05, machineCalls: 1, candidateCoverage: 0.02 } };
    expect(allowed(s, 'agenda', 'mustArrive')).toBe(0.05);
    expect(allowed(s, 'agenda', 'machineCalls')).toBe(0);
    expect(allowed(s, 'agenda', 'candidateCoverage')).toBe(0.02); // the measured flip at the hybrid cut
  });
});

describe('compareRuns', () => {
  const spread = { all: { mustArrive: 0.05, precision: 0.04, zeroRecall: 0.03, skillNamed: 0.1 } };
  const ref = [sr(REF, 0, 'all'), sr(REF, 1, 'all')];

  it('within the spread is the same, and passes', () => {
    const cand = [sr(CAND, 0, 'all', { mustArrive: R(53, 100) }), sr(CAND, 1, 'all', { mustArrive: R(47, 100) })];
    const c = compareRuns({ build: CAND, rows: cand }, { build: REF, rows: ref }, spread);
    expect(c.pass).toBe(true);
    expect(c.verdicts.find((v) => v.metric === 'mustArrive')!.verdict).toBe('same');
  });

  it('worse beyond the spread fails; better beyond it is better', () => {
    const worse = compareRuns({ build: CAND, rows: [sr(CAND, 0, 'all', { mustArrive: R(40, 100) }), sr(CAND, 1, 'all', { mustArrive: R(42, 100) })] }, { build: REF, rows: ref }, spread);
    expect(worse.pass).toBe(false);
    expect(worse.failures[0]).toMatch(/^all mustArrive/);
    const better = compareRuns({ build: CAND, rows: [sr(CAND, 0, 'all', { mustArrive: R(70, 100) }), sr(CAND, 1, 'all', { mustArrive: R(72, 100) })] }, { build: REF, rows: ref }, spread);
    expect(better.pass).toBe(true);
    expect(better.verdicts.find((v) => v.metric === 'mustArrive')!.verdict).toBe('better');
  });

  it('zero-recall is better when it goes down', () => {
    const c = compareRuns({ build: CAND, rows: [sr(CAND, 0, 'all', { zeroRecall: R(1, 40) })] }, { build: REF, rows: [sr(REF, 0, 'all')] }, spread);
    expect(c.verdicts.find((v) => v.metric === 'zeroRecall')!.verdict).toBe('better');
  });

  it('a judge-free check allows no difference at all', () => {
    const c = compareRuns({ build: CAND, rows: [sr(CAND, 0, 'all', { violations: { silenceFiles: 0, machineCalls: 1, peerLeaks: 0 } })] }, { build: REF, rows: [sr(REF, 0, 'all')] }, { all: { machineCalls: 5 } });
    expect(c.pass).toBe(false);
    expect(c.failures.join('\n')).toMatch(/machineCalls/);
    const topic = compareRuns({ build: CAND, rows: [sr(CAND, 0, 'all', { topicInJudgeInput: R(7, 10) })] }, { build: REF, rows: [sr(REF, 0, 'all')] }, {});
    expect(topic.pass).toBe(false);
  });

  it('a low-sample kind is reported, never gates alone', () => {
    const c = compareRuns(
      { build: CAND, rows: [sr(CAND, 0, 'all'), sr(CAND, 0, 'rule', { cases: 4, lowSample: true, ruleArrived: R(1, 4) })] },
      { build: REF, rows: [sr(REF, 0, 'all'), sr(REF, 0, 'rule', { cases: 4, lowSample: true, ruleArrived: R(4, 4) })] }, {},
    );
    const v = c.verdicts.find((x) => x.kind === 'rule' && x.metric === 'ruleArrived')!;
    expect(v.verdict).toBe('worse');
    expect(v.gates).toBe(false);
    expect(c.pass).toBe(true);
  });

  it('more problem rows than the reference fails', () => {
    const c = compareRuns({ build: CAND, rows: [sr(CAND, 0, 'all', { problems: 2 })] }, { build: REF, rows: [sr(REF, 0, 'all')] }, {});
    expect(c.failures).toEqual(['problem rows: candidate 2, reference 0']);
  });

  it('not applicable metrics are n/a and never fail', () => {
    const c = compareRuns({ build: CAND, rows: [sr(CAND, 0, 'all', { candidateCoverage: null, topicInJudgeInput: null })] }, { build: REF, rows: [sr(REF, 0, 'all')] }, {});
    expect(c.verdicts.find((v) => v.metric === 'candidateCoverage')!.verdict).toBe('n/a');
    expect(c.pass).toBe(true);
  });

  it('refuses rows whose identity is not the build asked about', () => {
    const forged = { ...sr(CAND, 0, 'all'), identity: idOf(REF) };
    expect(() => compareRuns({ build: CAND, rows: [forged] }, { build: REF, rows: ref }, {})).toThrow(IdentityMismatch);
    expect(() => meanRows([sr(CAND, 0, 'all'), sr(REF, 0, 'all')])).toThrow(IdentityMismatch);
  });
});

const mean = (b: TreeBuild, values: Partial<Record<Metric, number | null>>, kind: KindName = 'all'): MeanRow => {
  const m = meanRows([sr(b, 0, kind)]).get(kind)!;
  return { ...m, values: { ...m.values, ...values } };
};

describe('headline (C7)', () => {
  const spread = { all: { mustArrive: 0.05, precision: 0.04, skillNamed: 0.1, zeroRecall: 0.03 } };
  const base = { precision: 0.6, skillNamed: 0.5, zeroRecall: 0.1 };

  it('"eskisinden %N daha iyi" when it beats A and B and the guards hold; N against B, A beside it', () => {
    const h = headline({ A: mean(REF, { ...base, mustArrive: 0.4 }), B: mean(REF, { ...base, mustArrive: 0.5 }), final: mean(CAND, { ...base, mustArrive: 0.7 }), spread, behind: [] });
    expect(h.kind).toBe('better');
    expect(h.nVsB).toBe(40);
    expect(h.nVsA).toBe(75);
    expect(h.sentence).toContain('Hafıza eskisinden %40 daha iyi');
    expect(h.sentence).toContain('12 Kasım sürümüne göre %75');
    expect(h.sentence).not.toMatch(/—/);
  });

  it('a guard that loses (precision worse than the better of A and B) stops "daha iyi"', () => {
    const h = headline({ A: mean(REF, { ...base, mustArrive: 0.4 }), B: mean(REF, { ...base, mustArrive: 0.5 }), final: mean(CAND, { ...base, mustArrive: 0.7, precision: 0.4 }), spread, behind: [] });
    expect(h.kind).toBe('not-yet');
  });

  it('"eski seviyesine döndü" when within the spread of A and better than B', () => {
    const h = headline({ A: mean(REF, { ...base, mustArrive: 0.7 }), B: mean(REF, { ...base, mustArrive: 0.5 }), final: mean(CAND, { ...base, mustArrive: 0.68 }), spread, behind: [] });
    expect(h.kind).toBe('returned');
    expect(h.sentence).toMatch(/^Hafıza eski seviyesine döndü/);
  });

  it('"henüz en iyi değil" names the kinds behind', () => {
    const h = headline({ A: mean(REF, { ...base, mustArrive: 0.7 }), B: mean(REF, { ...base, mustArrive: 0.5 }), final: mean(CAND, { ...base, mustArrive: 0.52 }), spread, behind: ['agenda', 'tr-ascii'] });
    expect(h.kind).toBe('not-yet');
    expect(h.sentence).toBe('Hafıza henüz en iyi değil; geride kalan türler: ajanda satırı, karaktersiz Türkçe.');
  });

  it('kindsBehind: behind its best earlier build beyond the spread, by the kind\'s own metric', () => {
    const fin = new Map<KindName, MeanRow>([['agenda', mean(CAND, { mustArrive: 0.3 }, 'agenda')], ['skill', mean(CAND, { skillNamed: 0.9 }, 'skill')]]);
    const a = new Map<KindName, MeanRow>([['agenda', mean(REF, { mustArrive: 0.5 }, 'agenda')], ['skill', mean(REF, { skillNamed: 0.2 }, 'skill')]]);
    const b = new Map<KindName, MeanRow>([['agenda', mean(REF, { mustArrive: 0.4 }, 'agenda')]]);
    expect(kindsBehind(fin, [a, b], { all: { mustArrive: 0.05 } })).toEqual(['agenda']);
  });
});

function mkCase(id: string, o: Partial<Omit<Case, 'sha'>> = {}): Case {
  return sealCase({
    id, half: 'train', vault: 'acme-shop', host: 'claude', surface: 'owner', at: '2026-11-18T09:30:00.000Z', session: `s-${id}`, turnIndex: 0,
    raw: 'x', prior: [], env: 'chat', kinds: ['agenda'], evidence: [{ source: 'trace', kind: 'read', ref: 'synthetic' }], headline: true,
    expect: { files: [{ rel: 'k/a.md', vault: 'acme-shop', grade: 2, source: 'trace', state: 'exact', deliveredLive: null }], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } },
    ...o,
  });
}

describe('gate slice', () => {
  it('refuses a held case', () => {
    expect(() => buildGateSlice([mkCase('t1'), mkCase('h1', { half: 'held' })])).toThrow(HeldCaseRefused);
  });

  it('takes every incident case first, then gated kinds round-robin up to the 15-minute budget', () => {
    const inc = mkCase('i1', { kinds: ['skill'], evidence: [{ source: 'incident', kind: 'correction', ref: 'synthetic' }], expect: { files: [], skills: [{ name: 'video-edit', source: 'incident' }], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
    const agenda = Array.from({ length: 30 }, (_, i) => mkCase(`a${i}`));
    const quote = Array.from({ length: 30 }, (_, i) => mkCase(`q${i}`, { kinds: ['quote'] }));
    // 10 cases fit: 15 min x 1 parallel / (2 builds x 45 s).
    const ids = buildGateSlice([...agenda, ...quote, inc], { perCaseMs: 45_000, parallel: 1 });
    expect(ids).toHaveLength(10);
    expect(ids[0]).toBe('i1');
    expect(ids.filter((x) => x.startsWith('a')).length).toBeGreaterThanOrEqual(2);
    expect(ids.filter((x) => x.startsWith('q')).length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids).size).toBe(ids.length);
    // Seeded: the same set gives the same slice.
    expect(buildGateSlice([inc, ...quote, ...agenda], { perCaseMs: 45_000, parallel: 1 })).toEqual(ids);
  });

  it('skill incidents compete inside their kind: many of them never crowd agenda and quote out', () => {
    const skillInc = Array.from({ length: 40 }, (_, i) => mkCase(`s${i}`, { kinds: ['skill'], headline: false, evidence: [{ source: 'incident', kind: 'skill-named-next', ref: 'video-edit' }], expect: { files: [], skills: [{ name: 'video-edit', source: 'incident' }], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } }));
    const skillTrace = Array.from({ length: 5 }, (_, i) => mkCase(`t${i}`, { kinds: ['skill'] }));
    const agenda = Array.from({ length: 30 }, (_, i) => mkCase(`a${i}`));
    const quote = Array.from({ length: 30 }, (_, i) => mkCase(`q${i}`, { kinds: ['quote'] }));
    const ids = buildGateSlice([...skillInc, ...skillTrace, ...agenda, ...quote], { perCaseMs: 45_000, parallel: 1 });
    expect(ids).toHaveLength(10);
    expect(ids.filter((x) => x.startsWith('a')).length).toBeGreaterThanOrEqual(2);
    expect(ids.filter((x) => x.startsWith('q')).length).toBeGreaterThanOrEqual(2);
    // Inside the skill kind its incidents come before its trace cases.
    expect(ids.filter((x) => x.startsWith('t'))).toHaveLength(0);
    expect(ids.filter((x) => x.startsWith('s')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('receipt kinds', () => {
  it('are numbers only and fit the public receipt', () => {
    const kinds = receiptKinds([sr(CAND, 0, 'all', { mustArrive: R(1, 3) }), sr(CAND, 1, 'all', { mustArrive: R(2, 3) }), sr(CAND, 0, 'agenda', { cases: 7, skillNamed: null })]);
    expect(kinds.all).toEqual({ cases: 40, mustArrive: 0.5, skillNamed: 0.5, zeroRecall: 0.125, precision: 0.6 });
    expect(kinds.agenda!.skillNamed).toBeNull();
    const receipt = { memoryHash: CAND.memoryHash, commit: CAND.commit, verdict: 'pass', at: '2026-11-20T01:00:00.000Z', setSha: 'a'.repeat(64), reference: { version: '0.41.23', entrySha: 'b'.repeat(64) }, digest: 'c'.repeat(64), kinds, spendUsd: 1.25 };
    expect(() => validatePublicReceipt(receipt)).not.toThrow();
    expect(Object.keys(kinds).every((k) => (KIND_NAMES as readonly string[]).includes(k))).toBe(true);
  });
});

describe('baseline files', () => {
  it('round-trip, train only, with a markdown table', () => {
    const d = mkdtempSync(join(tmpdir(), 'memory-bench-baseline-'));
    try {
      const rows = [sr(REF, 0, 'all'), sr(REF, 1, 'all', { mustArrive: R(55, 100) })];
      const b: BaselineFile = { version: 1, at: '2026-11-20T01:00:00.000Z', setSha: 'a'.repeat(64), reference: { build: REF.id, identity: idOf(REF), version: '0.41.23', entrySha: 'b'.repeat(64) }, spread: spreadOf(rows), spreadRuns: 2, rows, notes: { spend: '$1.20' } };
      writeBaseline(d, b);
      expect(readBaseline(d).spread.all!.mustArrive).toBeCloseTo(0.05);
      expect(readFileSync(join(d, 'BASELINE.md'), 'utf-8')).toContain('| all | 40 |');
      expect(baselineMarkdown(b)).toContain('## Spread');
      expect(() => writeBaseline(d, { ...b, rows: [{ ...rows[0]!, half: 'held' }] })).toThrow(/train only/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

const SKELETON = `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><title>Hafıza sınavı · önce ve sonra</title></head>
<body><div class="dc-doc">
<div class="dc-callout dc-callout--warn">
  <span class="dc-strong">Taslak:</span> iskelet.
</div>
<div class="dc-card-title" id="sonuc-cumlesi">Ölçülecek</div>
<div class="dc-value" id="s-gelen">Ölçülecek</div>
<div class="dc-value" id="s-ilgili">Ölçülecek</div>
<div class="dc-value" id="s-skill">Ölçülecek</div>
<table class="dc-table" id="tur-tablosu">
  <tr><th>Mesaj türü</th><th>Örnek sayısı</th><th>12 Kasım</th><th>Kurulu</th><th>Bu gece</th></tr>
${Array.from({ length: 13 }, (_, i) => `  <tr><td>tür ${i}</td><td>Ölçülecek</td><td>Ölçülecek</td><td>Ölçülecek</td><td>Ölçülecek</td></tr>`).join('\n')}
</table>
<table class="dc-table" id="olaylar">
  <tr><th>Olay</th><th>Kurulu</th><th>Bu gece</th></tr>
  <tr><td>video</td><td>gelmedi</td><td>Ölçülecek</td></tr>
  <tr><td>numara</td><td>gelmedi</td><td>Ölçülecek</td></tr>
</table>
<table class="dc-table" id="adimlar">
  <tr><th>Değişiklik</th><th>Hedefi</th><th>Sonuç</th></tr>
${Array.from({ length: 5 }, (_, i) => `  <tr><td>adım ${i}</td><td>hedef</td><td>Ölçülecek</td></tr>`).join('\n')}
</table>
<dl class="dc-kv" id="kunye">
  <dt>a</dt><dd>Ölçülecek</dd><dt>b</dt><dd>Ölçülecek (7 projenin oturumları tarandı)</dd><dt>c</dt><dd>17 Ekim civarı</dd><dt>d</dt><dd>Ölçülecek</dd><dt>e</dt><dd>Ölçülecek</dd>
</dl>
</div></body></html>
`;

const input = (o: Partial<ReportInput> = {}): ReportInput => ({
  headline: { sentence: 'Hafıza eskisinden %40 daha iyi.' },
  overall: { mustArrive: { a: 0.4, b: 0.5, c: 0.7 }, precision: { a: 0.6, b: 0.55, c: 0.62 }, skillNamed: { a: 0, b: 0, c: 0.9 } },
  kinds: { agenda: { cases: 31, lowSample: false, values: { a: 0.5, b: 0.2, c: 0.8 } }, rule: { cases: 4, lowSample: true, values: { a: null, b: 0, c: 0.25 } }, silence: { cases: 25, lowSample: false, values: { a: 0.4, b: 0.3, c: 0.2 } } },
  incidents: ['Görev dosyası geldi, skill adıyla söylendi', 'Doğru skill adıyla söylendi'],
  steps: ['Kaldı', 'Geri alındı', 'Kaldı', 'Bu çalışmada denenmedi', 'Sonraki planda'],
  kunye: { cases: 412, vaults: 6, spendUsd: 41.5, capUsd: 80, weak: ['kart cevapları'] },
  appendix: { incidents: [{ title: 'Ajanda satırı, vitrin', expected: ['state/acme-storefront.md'], a: [], b: [], c: ['state/acme-storefront.md'] }], suggestions: [{ brain: 'acme-shop', text: 'Vitrin kuralını beyne yaz.' }], storePath: '/tmp/acme-store' },
  ...o,
});

describe('report (C10)', () => {
  it('fills every placeholder, removes the draft notice, and shows numbers the Turkish way', () => {
    const html = fillReport(SKELETON, input());
    expect(html).not.toContain('Ölçülecek');
    expect(html).not.toContain('Taslak');
    expect(html).toContain('id="sonuc-cumlesi">Hafıza eskisinden %40 daha iyi.</div>');
    expect(html).toContain('id="s-gelen">%40 · %50 · %70</div>');
    expect(html).toContain('<td>tür 0</td><td>31</td><td>%50</td><td>%20</td><td>%80</td>');
    expect(html).toContain('<td>4 (az örnek)</td><td>ölçülmedi</td><td>%0</td><td>%25</td>');
    expect(html).toContain('<td>0,2 dosya</td>');
    expect(html).toContain('ölçülmedi (Antigravity de)');
    expect(html).toContain('<dd>6 proje (7 projenin oturumları tarandı)</dd>');
    expect(html).toContain('<dd>17 Ekim civarı</dd>');
    expect(html).toContain('41,50 dolar karşılığı');
    expect(html).not.toMatch(/—/);
  });

  it('refuses an implementation word or an em dash in the text it inserts', () => {
    expect(() => fillReport(SKELETON, input({ headline: { sentence: 'The judge picked more files.' } }))).toThrow(ReportWordError);
    expect(() => fillReport(SKELETON, input({ steps: ['recall wider', '', '', '', ''] }))).toThrow(ReportWordError);
    expect(() => fillReport(SKELETON, input({ incidents: ['geldi — hızlı', ''] }))).toThrow(ReportWordError);
  });

  it('refuses a skeleton that lost an id', () => {
    expect(() => fillReport(SKELETON.replace('id="s-skill"', ''), input())).toThrow(ReportShapeError);
  });

  it('the appendix lists incidents and suggestions, names the store, and has no em dash', () => {
    const html = renderAppendix(SKELETON, input());
    expect(html).toContain('state/acme-storefront.md');
    expect(html).toContain('/tmp/acme-store');
    expect(html).toContain('Vitrin kuralını beyne yaz.');
    expect(html).not.toMatch(/—/);
  });

  it('show() formats shares, files per message and not-measured', () => {
    expect(show(0.523)).toBe('%52');
    expect(show(0.26, 'silenceFiles')).toBe('0,3 dosya');
    expect(show(null)).toBe('ölçülmedi');
  });
});

