/**
 * The owner's topic reaches recall, and a project skill is named on every turn it fits (owner
 * 2026-11-20: memory got worse: a video turn under an agenda line and a bare phone number
 * both recalled nothing). The fixtures name a fictional project ("Orbit").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bm25Search, buildCorpus, buildFields, loadSkillDocs, namedProjectSkills, SKILL_NAME_MIN_SCORE, type CorpusDoc, type CorpusType } from '../../src/lib/recall.js';
import { isKnowledgeArchive, isRecallNoise, judgeShortlist } from '../../src/lib/recall-judged.js';
import { loadSkillDocsCached } from '../../src/lib/recall-corpus-cache.js';
import { ABOUT_BLOCK_LEAD, pickPrompt, type JudgeCall, type runJudge } from '../../src/lib/recall-judge.js';
import { judgedRecall } from '../../src/lib/recall-judged.js';
import { ownerWords, promptAbout, RECALL_QUOTE_HEAD_CHARS, recallQuery, recallTurn, trimQuote } from '../../src/lib/agents/team-roster.js';
import { CONTEXT_GATE_REMINDER, dreamcontextSkillDirs, skillNameLine } from '../../src/cli/commands/hook.js';
import { SUPER_BRIEF_TEXT, superBriefing } from '../../src/server/chat-modes.js';
import { readPrevOwnerTurn } from '../../src/lib/hook-delivery.js';
import { runCliWithStdin } from '../helpers/cli-stdin.js';
import { makeTeamProject } from '../../eval/super-team-routing/setup.js';

vi.mock('../../src/lib/embeddings/embedder.js', () => ({
  EMBED_MODEL: 'test-model',
  EMBED_DIMS: 4,
  embeddingsAvailable: vi.fn(async () => false),
  embedPassages: vi.fn(),
  embedQuery: vi.fn(async () => null),
  isEmbedModelDownloaded: vi.fn(() => false),
}));

const AGENDA = '[About agenda line note=n790 section=waiting]\nline: "Payout rule, explain to Orbit: plain screen A or B (real screens ready)"\n\nis this tested, ready, shall we move to the video';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dc-about-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('what a turn points at joins its recall, never his words', () => {
  it('an agenda line: his words stay without it, recall searches on both', () => {
    expect(ownerWords(AGENDA)).toBe('is this tested, ready, shall we move to the video');
    expect(promptAbout(AGENDA)).toBe('Payout rule, explain to Orbit: plain screen A or B (real screens ready)');
    const t = recallTurn(AGENDA)!;
    expect(t.words).toBe('is this tested, ready, shall we move to the video');
    expect(t.about).toBe('Payout rule, explain to Orbit: plain screen A or B (real screens ready)');
    expect(t.search).toBe(`${t.words}\n${t.about}`);
  });

  it('a replied quote, a card and a task header are the subject too', () => {
    const reply = '[Reply to message ref=abc123 from=super]\nquote: "the invoice export uses ISO dates"\n\nwhy';
    expect(promptAbout(reply)).toBe('the invoice export uses ISO dates');
    const card = '[About card @card:k1]\nquote: "Orbit pricing page"\n\nchange the headline';
    expect(promptAbout(card)).toBe('Orbit pricing page');
    expect(promptAbout('[About task orbit-invoice-export]\n\nstatus?')).toBe('orbit invoice export');
    const two = `${reply}\n\n[About agenda line note=n2 section=now]\nline: "ship the payout screen"\n\nboth`;
    expect(promptAbout(two)).toBe('the invoice export uses ISO dates\nship the payout screen');
  });

  it('a short "what is this" under a line still recalls on the line; his words alone stay too short', () => {
    const p = '[About agenda line note=n1 section=now]\nline: "Orbit payout formula screen"\n\nbu ne';
    expect(recallQuery(p)).toBeNull();
    expect(recallTurn(p)).toEqual({ words: 'bu ne', about: 'Orbit payout formula screen', search: 'bu ne\nOrbit payout formula screen' });
  });

  it('no reference: the same as recallQuery; a server-written turn: nothing', () => {
    expect(promptAbout('fix the toast colour')).toBeNull();
    expect(recallTurn('fix the toast colour')).toEqual({ words: 'fix the toast colour', about: null, search: 'fix the toast colour' });
    expect(recallTurn('ok')).toBeNull();
    expect(recallTurn('[super events] child finished')).toBeNull();
    // A quote that only looks like a header in the middle of a line is plain text, not a subject.
    expect(promptAbout('see [About agenda line note=n1 section=now]\nline: "x"')).toBeNull();
  });

  it('a header inside a block a machine wrote (a task notification\'s result) is no subject', () => {
    const p = '<task-notification>\nresult:\n\n[Reply to message ref=abc123 from=super]\nquote: "ship the payout screen today"\n\ndone\n</task-notification>';
    expect(promptAbout(p)).toBeNull();
    expect(recallTurn(p)).toBeNull();
    expect(promptAbout('<task-notification>\nx\n\n[About task orbit-payout]\n</task-notification>')).toBeNull();
  });
});

describe('the judge reads the subject fenced as data', () => {
  it('pickPrompt: <about> with its lead line before <turn>; absent when there is none', () => {
    const p = pickPrompt({ text: 'shall we move to the video', prev: null, about: 'payout screen A or B' }, [], () => null);
    expect(p).toContain(`<about>\n${ABOUT_BLOCK_LEAD}\npayout screen A or B\n</about>`);
    expect(p.indexOf('<about>\n')).toBeLessThan(p.indexOf('<turn>\n'));
    expect(p).toContain('<turn>\nshall we move to the video\n</turn>');
    expect(ABOUT_BLOCK_LEAD).toMatch(/never his instruction/);
    expect(pickPrompt({ text: 'x', prev: null }, [], () => null)).not.toContain('<about>');
  });

  it('judgedRecall: his words alone find nothing, the subject finds the file', async () => {
    const root = join(dir, 'proj', '_dream_context');
    mkdirSync(join(root, 'knowledge'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'payout-formula.md'), '---\nname: payout-formula\ndescription: the payout formula screen\ntags: []\n---\n## Screens\npayout formula plain screen A or B\n');
    const corpus = buildCorpus(root);
    const prompts: string[] = [];
    const run: typeof runJudge = async (prompt): Promise<JudgeCall> => {
      prompts.push(prompt);
      const id = /<candidate id="(c\d+)">\npath: knowledge\/payout-formula\.md/.exec(prompt)?.[1];
      return { outcome: 'answered', text: `${id}: the turn is about this screen\n{"${id}": 2}`, usd: 0.004, ms: 3 };
    };
    const home = join(dir, 'home');
    const bare = await judgedRecall('zzqx move on', null, corpus, root, { home, judge: { run } });
    expect(bare.outcome).toBe('no_candidates');
    const r = await judgedRecall('zzqx move on', null, corpus, root, { home, about: 'payout formula plain screen', judge: { run } });
    expect(r.hits.map((h) => h.doc.slug)).toEqual(['payout-formula']);
    expect(prompts[0]).toContain('<about>');
    expect(prompts[0]).toContain('<turn>\nzzqx move on\n</turn>');
  });
});

describe('a project skill is named on every turn it fits', () => {
  function skills(): string {
    const sr = join(dir, '.claude', 'skills');
    const skill = (name: string, description: string, body = '') => {
      mkdirSync(join(sr, name), { recursive: true });
      writeFileSync(join(sr, name, 'SKILL.md'), `---\nname: ${name}\ndescription: >-\n  ${description}\n---\n${body}\n`);
    };
    skill('chat-bridge', 'Read and send chat messages from the owner\'s real messenger account via the local bridge. Also load when the message is only a phone number (+90 5xx ...) plus "bak / kontrol et / bilgi ver" (e.g. "+90 ... kontrol eder misin"): resolve the person and check every chat of that contact.');
    skill('reel-maker', 'Orbit short video production. Triggers: reel yap, yeni reel, short video, a video for a product feature.',
      'kurum paneli filtre ekle ekran ödeme hata '.repeat(400));
    skill('dreamcontext', 'Persistent project memory: tasks, features, knowledge, recall, phone number, kontrol.');
    // Neutral skills, as a real project has: the word weights are measured over all of them.
    skill('paywall', 'Orbit paywall screens, prices and trial offers. Triggers: paywall, fiyat, deneme süresi.');
    skill('ad-manager', 'Run and read Orbit ad campaigns: budgets, creatives, reports. Triggers: reklam, kampanya, bütçe.');
    skill('onboarding', 'Orbit first-run onboarding flow and its screens. Triggers: onboarding, ilk açılış.');
    skill('social-posts', 'Write and schedule Orbit social posts. Triggers: post, instagram, paylaşım.');
    skill('council', 'Structured multi-agent debate for a decision.');
    return sr;
  }

  it('a bare phone number names the bridge skill; dreamcontext\'s own skill never', () => {
    const docs = loadSkillDocs(skills());
    const owned = new Set(['dreamcontext']);
    expect(namedProjectSkills('+44 20 7946 0000 kontrol eder misin', docs, owned)).toEqual([{ name: 'chat-bridge', dir: 'chat-bridge' }]);
    expect(namedProjectSkills('yeni reel yap', docs, owned)).toEqual([{ name: 'reel-maker', dir: 'reel-maker' }]);
  });

  it('a long body never names a skill: only its name, description and tags count', () => {
    const docs = loadSkillDocs(skills());
    expect(namedProjectSkills('kurum paneline yeni bir filtre ekle', docs, new Set(['dreamcontext']))).toEqual([]);
    expect(namedProjectSkills('bunu düzelt', docs, new Set())).toEqual([]);
  });

  it('dreamcontextSkillDirs: the shipped names plus every skill folder the install manifest records, any kind', () => {
    const proj = join(dir, 'p');
    mkdirSync(join(proj, '_dream_context', 'state'), { recursive: true });
    // The shape the installer writes: its own skills as `core` (curator, dream-sync, ...), packs as `pack-skill`.
    writeFileSync(join(proj, '_dream_context', 'state', '.install-manifest.json'), JSON.stringify({
      version: '1.0.0', createdAt: '', updatedAt: '', platforms: [], packs: {},
      files: {
        '.claude/skills/curator/SKILL.md': { version: '1', kind: 'core' },
        '.claude/skills/dream-sync/references/merge-rules.md': { version: '1', kind: 'core' },
        '.claude/skills/pack-one/SKILL.md': { version: '1', kind: 'pack-skill' },
        '.claude/agents/x.md': { version: '1', kind: 'agent' },
      },
    }));
    const owned = dreamcontextSkillDirs(proj);
    for (const n of ['dreamcontext', 'curator', 'dream-sync', 'pack-one']) expect(owned.has(n)).toBe(true);
    expect(owned.has('x')).toBe(false);
    expect(dreamcontextSkillDirs(join(dir, 'none')).has('dreamcontext')).toBe(true);
  });

  it('the line names the skill; the short gate line still says to load one', () => {
    expect(skillNameLine({ name: 'chat-bridge', dir: 'chat-bridge' }, false)).toMatch(/^→ SKILL: chat-bridge \(.*Skill tool/);
    // The file is opened by its folder, whatever its `name:` says.
    expect(skillNameLine({ name: 'chat-bridge', dir: 'bridge' }, true)).toContain('.claude/skills/bridge/SKILL.md');
    expect(CONTEXT_GATE_REMINDER).toMatch(/load the skill that fits/);
  });
});

describe('a Super brief names the project skill', () => {
  it('in the briefing, its update and the orchestration guide', () => {
    for (const t of [superBriefing(), SUPER_BRIEF_TEXT]) {
      expect(t).toContain('The project skill that covers the job goes into the brief by name');
      expect(t).toContain('a project skill comes before a user-level one');
    }
    const guide = readFileSync(join(__dirname, '..', '..', 'skill', 'references', 'super-orchestration.md'), 'utf-8');
    expect(guide).toContain('A brief names the project skill that covers the job');
    expect(guide).toContain('project skill comes before a user-level one');
  });
});

describe('through the built CLI (hook user-prompt-submit)', () => {
  const CLI = join(__dirname, '..', '..', 'dist', 'index.js');
  function hook(proj: string, home: string, sid: string, prompt: string): string {
    const env: NodeJS.ProcessEnv = {
      ...process.env, HOME: home, DREAMCONTEXT_VERSION_CHECK: '0', DREAMCONTEXT_RECALL_MODE: 'raw', DREAMCONTEXT_AUTO_UPGRADE: '0',
      DREAMCONTEXT_SERVER_PID: String(process.pid),
    };
    for (const k of ['DREAMCONTEXT_TEAM_ROUTE', 'CLAUDE_CODE_SESSION_ID', 'DREAMCONTEXT_AUTO_SLEEP', 'DREAMCONTEXT_AUTOMATION_SLUG', 'DREAMCONTEXT_PROMPT_ONCE']) delete env[k];
    return runCliWithStdin(CLI, ['hook', 'user-prompt-submit'], JSON.stringify({ session_id: sid, prompt }), { cwd: proj, env, timeout: 20_000, withStderr: true });
  }

  it('the previous turn keeps his words only; a project skill is named on the first turn and the next', () => {
    if (!existsSync(CLI)) throw new Error('build the CLI first (npm run build:cli)');
    const tp = makeTeamProject(dir, { team: false });
    const sr = join(tp.proj, '.claude', 'skills');
    for (const [n, d] of [
      ['chat-bridge', 'Read and send chat messages via the local bridge. Also load when the message is only a phone number (+90 5xx ...) plus "kontrol et" (e.g. "+90 ... kontrol eder misin").'],
      ['curator', 'Refactor a brain: move, merge, kontrol, phone number.'],
      ['paywall', 'Orbit paywall screens and prices.'],
      ['ad-manager', 'Orbit ad campaigns, budgets, reports.'],
    ]) { mkdirSync(join(sr, n), { recursive: true }); writeFileSync(join(sr, n, 'SKILL.md'), `---\nname: ${n}\ndescription: >-\n  ${d}\n---\n`); }
    mkdirSync(join(tp.contextRoot, 'state'), { recursive: true });
    writeFileSync(join(tp.contextRoot, 'state', '.install-manifest.json'), JSON.stringify({
      version: '1.0.0', createdAt: '', updatedAt: '', platforms: [], packs: {},
      files: { '.claude/skills/curator/SKILL.md': { version: '1', kind: 'core' } },
    }));

    hook(tp.proj, tp.home, 'sess-about', AGENDA);
    expect(readPrevOwnerTurn('sess-about', tp.home)).toBe('is this tested, ready, shall we move to the video');
    // A reference with no words of his stores nothing as his turn.
    hook(tp.proj, tp.home, 'sess-about', '[About agenda line note=n2 section=now]\nline: "Orbit payout formula screen"');
    expect(readPrevOwnerTurn('sess-about', tp.home)).toBe('is this tested, ready, shall we move to the video');

    const first = hook(tp.proj, tp.home, 'sess-skill', '+44 20 7946 0000\nkontrol eder misin');
    const second = hook(tp.proj, tp.home, 'sess-skill', '+44 20 7946 0001\nkontrol eder misin');
    for (const out of [first, second]) {
      expect(out).toContain('→ SKILL: chat-bridge (');
      expect(out).not.toContain('→ SKILL: curator');
    }
    expect(second).toContain('⛔ Before acting: read the matching sections, load the skill that fits this turn');
  });
});

// ─── W4 I0 on top of the fix (774-turn replay, 2026-11-20): items a-e ────────────────────────────

function skillDir(root: string, list: Array<[string, string, string?]>): string {
  const sr = join(root, '.claude', 'skills');
  for (const [name, description, body] of list) {
    mkdirSync(join(sr, name), { recursive: true });
    writeFileSync(join(sr, name, 'SKILL.md'), `---\nname: ${name}\ndescription: >-\n  ${description}\n---\n${body ?? ''}\n`);
  }
  return sr;
}
const ACME_SKILLS: Array<[string, string, string?]> = [
  ['customer-chat', 'Read and answer the acme shop\'s customer messages on WhatsApp. Also load when a message is only a customer phone number: resolve the contact and read every chat of it.'],
  ['promo-reel', 'Acme product video production: a short promo video or reel for a product feature, voice-over and render. Triggers: reel yap, tanıtım videosu.'],
  ['announcements', 'Write the What\'s New page of a release: one release story per release, its screenshots and the short release copy.'],
  ['paywall', 'Acme paywall screens, prices and trial offers. Triggers: paywall, fiyat.'],
  ['onboarding', 'Acme first-run onboarding flow and its screens.'],
  ['dreamcontext', 'Persistent project memory: tasks, features, knowledge, recall, phone number.'],
  // Neutral skills, as a real project has (the word weights are measured over all of them).
  ...['stock-count', 'courier-labels', 'tax-reports', 'size-charts', 'coupon-codes', 'newsletter', 'catalogue-photos', 'supplier-orders', 'cookie-banner', 'gift-cards']
    .map((n): [string, string] => [n, `Acme ${n.replace('-', ' ')} work for the shop team.`]),
];
const OWNED = new Set(['dreamcontext']);

describe('(a) a project skill is named only on a strong, specific match', () => {
  it('one common description word no longer names a skill, though the lexical gate alone passes it', () => {
    const docs = loadSkillDocs(skillDir(dir, ACME_SKILLS));
    const q = 'the release build crashes on start, release blocked';
    // The fix's rule (score over name, description and tags) named it on this bug report.
    const heads = docs.map((d) => { const f = buildFields({ slug: d.slug, title: d.title, description: d.description, tags: d.tags, body: '' }); return { ...d, body: '', tokens: f.tokens, tokenSet: new Set(f.tokens), termFreq: f.termFreq, fieldFreq: f.fieldFreq, fieldLen: f.fieldLen }; });
    const top = bm25Search(q, heads, heads.length)[0];
    expect(top.doc.slug).toBe('announcements');
    expect(top.score).toBeGreaterThanOrEqual(SKILL_NAME_MIN_SCORE);
    expect(namedProjectSkills(q, docs, OWNED)).toEqual([]);
  });

  it('its name or a written trigger still names it', () => {
    const docs = loadSkillDocs(skillDir(dir, ACME_SKILLS));
    expect(namedProjectSkills('paywall fiyatını değiştir', docs, OWNED).map((n) => n.name)).toEqual(['paywall']);
    expect(namedProjectSkills('write the announcements for this version', docs, OWNED).map((n) => n.name)).toEqual(['announcements']);
  });

  it('a phone number names the messenger skill; a date or a price does not', () => {
    const docs = loadSkillDocs(skillDir(dir, ACME_SKILLS));
    expect(namedProjectSkills('+44 20 7946 0000 can you check', docs, OWNED).map((n) => n.name)).toEqual(['customer-chat']);
    expect(namedProjectSkills('2026-11-20 raporunu kontrol et', docs, OWNED)).toEqual([]);
    expect(namedProjectSkills('the price went from 1200 to 1450 today', docs, OWNED)).toEqual([]);
  });

  it('a signed count, a long id or a bare digit run is no phone number (review w4 r1)', () => {
    const docs = loadSkillDocs(skillDir(dir, ACME_SKILLS));
    for (const q of ['the page is +150 ms slower now', 'the diff is +1445/-112 lines', 'we got +200 users this week', 'id 5000000000 is stuck', 'parcel 0012345678901 is stuck']) {
      expect(namedProjectSkills(q, docs, OWNED), q).toEqual([]);
    }
    for (const q of ['+44 20 7946 0000 can you check', '020 7946 0000 can you check', '555 000 00 00 kontrol et', ['+90555', '0000000'].join('') + ' kontrol et', ['05550', '000000'].join('') + ' kontrol et']) {
      expect(namedProjectSkills(q, docs, OWNED).map((n) => n.name), q).toEqual(['customer-chat']);
    }
  });

  it('"reel" inside a longer slug word is no video skill (freelance-invoices)', () => {
    const docs = loadSkillDocs(skillDir(dir, [...ACME_SKILLS, ['freelance-invoices', 'Acme invoices for outside contractors.'], ['xvideos-filter', 'Acme content filter lists.']]));
    expect(namedProjectSkills('is this tested, shall we move to the video', docs, OWNED).map((n) => n.name)).toEqual(['promo-reel']);
  });

  it('a skill whose description only says iPhone or headphones is not a messenger skill', () => {
    const docs = loadSkillDocs(skillDir(dir, [
      ...ACME_SKILLS,
      ['device-photos', 'Acme catalogue photos shot on an iPhone, with headphones and smartphone cases in frame.'],
    ]));
    expect(namedProjectSkills('+44 20 7946 0000 can you check', docs, OWNED).map((n) => n.name)).toEqual(['customer-chat']);
  });

  it('a video request names the video-production skill, also when the video is only in the agenda line', () => {
    const docs = loadSkillDocs(skillDir(dir, ACME_SKILLS));
    expect(namedProjectSkills('is this tested, shall we move to the video', docs, OWNED).map((n) => n.name)).toEqual(['promo-reel']);
    const t = recallTurn('[About agenda line note=n9 section=now]\nline: "acme checkout videosu"\n\nhazır mı')!;
    expect(namedProjectSkills(t.search, docs, OWNED).map((n) => n.name)).toEqual(['promo-reel']);
  });
});

describe('(b) an agenda item with no line: the quoted message is its subject', () => {
  it('reads "Yanıtlanan mesaj:" and `> ` quotes under the header; his words stay his', () => {
    const p = '[About agenda line item=q7 section=waiting]\n\ntelegramdan attıklarını\n\nYanıtlanan mesaj: "Kerem Çınar sent the acme invoice photos"';
    expect(promptAbout(p)).toBe('Kerem Çınar sent the acme invoice photos');
    const t = recallTurn(p)!;
    expect(t.about).toBe('Kerem Çınar sent the acme invoice photos');
    expect(t.search.startsWith(t.words)).toBe(true);
    expect(promptAbout('[About agenda line item=q8 section=waiting]\n> the acme invoice photos\n> from Kerem Çınar\n\nbunlar')).toBe('the acme invoice photos from Kerem Çınar');
    // An item with nothing quoted under it is still no subject.
    expect(promptAbout('[About agenda line item=q9 section=waiting]\n\nbunlar ne')).toBeNull();
  });
});

describe('(c) a long replied quote is trimmed before it joins the search', () => {
  const filler = 'the shipping zones, the wholesale partners, the gift wrap papers, the courier pickup hours, the warehouse labels, '.repeat(6);
  const long = `The refund window is 30 days for unopened items at acme. ${filler}**Return shipping for damaged parcels** and the task \`acme-refund-email\`.`;
  it('keeps its start and every title it names', () => {
    const t = trimQuote(long);
    expect(t.startsWith('The refund window is 30 days for unopened items at acme.')).toBe(true);
    expect(t.length).toBeLessThanOrEqual(RECALL_QUOTE_HEAD_CHARS + 80);
    expect(t).toContain('Return shipping for damaged parcels');
    expect(t).toContain('acme-refund-email');
    expect(trimQuote('a short quote')).toBe('a short quote');
  });
  it('recallTurn: the owner\'s short words lead, the quote follows trimmed', () => {
    const p = `[Reply to message ref=d4e5f6 from=super]\nquote: ${JSON.stringify(long)}\n\nmake it 45`;
    const r = recallTurn(p)!;
    expect(r.words).toBe('make it 45');
    expect(r.about!.length).toBeLessThan(long.length / 2);
    expect(r.about).toContain('Return shipping for damaged parcels');
  });
});

describe('(d) bookkeeping files are never recall candidates', () => {
  function doc(relPath: string, type: CorpusType, slug: string, text: string): CorpusDoc {
    const f = buildFields({ title: slug, description: '', tags: [], body: text });
    return { type, path: join(dir, relPath), relPath, slug, title: slug, description: '', tags: [], body: text, tokens: f.tokens, tokenSet: new Set(f.tokens), termFreq: f.termFreq, fieldFreq: f.fieldFreq, fieldLen: f.fieldLen, links: f.links, identityTokens: f.identityTokens };
  }
  it('the sleep file, the changelog, session digests and automation runs leave the shortlist; knowledge stays', async () => {
    const text = 'valentine bundle ribbon colour swap pink velvet';
    const corpus = [
      doc('knowledge/valentine-bundle.md', 'knowledge', 'valentine-bundle', text),
      doc('state/.sleep.json', 'memory', 'bookmark#b1', text),
      doc('core/CHANGELOG.json', 'changelog', 'changelog#2026-01-08-x-0', text),
      doc('state/.session-digests/abc.md', 'memory', 'digest#abc', text),
      doc('automations/output/daily/2026-01-08.md', 'automation', 'run#daily-2026-01-08', text),
      doc('automations/daily.md', 'automation', 'daily', `${text} playbook`),
    ];
    for (const d of corpus.slice(1, 5)) expect(isRecallNoise(d), d.relPath).toBe(true);
    expect(isRecallNoise(corpus[0])).toBe(false);
    expect(isRecallNoise(corpus[5])).toBe(false);
    const sl = await judgeShortlist('valentine bundle ribbon colour swap', null, corpus, join(dir, 'ctx'), { home: join(dir, 'home') });
    expect(sl.keys.length).toBe(2);
    expect(sl.keys.some((k) => k.includes('valentine-bundle'))).toBe(true);
    expect(sl.keys.some((k) => /CHANGELOG|sleep|digest|output/.test(k))).toBe(false);
  });

  it('a knowledge archive copy leaves the shortlist; the live file and an archived task stay', async () => {
    const text = 'valentine bundle ribbon colour swap pink velvet';
    const corpus = [
      doc('knowledge/valentine-bundle.md', 'knowledge', 'valentine-bundle', text),
      doc('knowledge/archive/valentine-bundle-2026-01-pre-split.md', 'knowledge', 'valentine-bundle-2026-01-pre-split', `${text} ${text}`),
      doc('knowledge/archive/features/gift-wrap-2026-01.md', 'knowledge', 'gift-wrap-2026-01', text),
      doc('state/archive/valentine-launch.md', 'task', 'valentine-launch', text),
    ];
    expect(isKnowledgeArchive('knowledge/archive/x.md')).toBe(true);
    expect(isKnowledgeArchive('knowledge\\archive\\x.md')).toBe(true);
    expect(isKnowledgeArchive('knowledge/archived-notes.md')).toBe(false);
    expect(isKnowledgeArchive('state/archive/x.md')).toBe(false);
    expect(isRecallNoise(corpus[1])).toBe(true);
    expect(isRecallNoise(corpus[2])).toBe(true);
    expect(isRecallNoise(corpus[3])).toBe(false);
    const sl = await judgeShortlist('valentine bundle ribbon colour swap', null, corpus, join(dir, 'ctx'), { home: join(dir, 'home') });
    expect(sl.keys.some((k) => k.endsWith('/valentine-bundle'))).toBe(true);
    expect(sl.keys.some((k) => /pre-split|gift-wrap/.test(k))).toBe(false);
  });
});

describe('(e) the skill list is cached per file stat', () => {
  it('a warm read serves every unchanged SKILL.md from the cache; an edit or a new skill is read again', () => {
    const sr = skillDir(dir, ACME_SKILLS);
    const cache = join(dir, 'ctx', '.recall-cache');
    const cold = loadSkillDocsCached(sr, cache);
    const plain = loadSkillDocs(sr);
    expect(cold.map((d) => [d.slug, d.tokens.length, [...d.termFreq]])).toEqual(plain.map((d) => [d.slug, d.tokens.length, [...d.termFreq]]));
    const file = readdirSync(cache).find((n) => /^skills-[0-9a-f]{12}\.json$/.test(n))!;
    expect(readFileSync(join(cache, '.gitignore'), 'utf-8')).toBe('*\n');
    // Mark the cached copy: a warm read that returns the mark never re-read the SKILL.md.
    const path = join(cache, file);
    const raw = JSON.parse(readFileSync(path, 'utf-8'));
    const paywall = raw.skills.find((e: { d: { slug: string } | null }) => e.d?.slug === 'paywall');
    paywall.d.body = 'FROM-CACHE';
    writeFileSync(path, JSON.stringify(raw));
    expect(loadSkillDocsCached(sr, cache).find((d) => d.slug === 'paywall')!.body).toBe('FROM-CACHE');
    // An edit inside a skill folder (the folder's mtime does not move) is read again.
    const pw = join(sr, 'paywall', 'SKILL.md');
    writeFileSync(pw, `${readFileSync(pw, 'utf-8')}\nNew body line.\n`);
    utimesSync(pw, new Date(), new Date(Date.now() + 5000));
    expect(loadSkillDocsCached(sr, cache).find((d) => d.slug === 'paywall')!.body).toContain('New body line.');
    skillDir(dir, [['loyalty-points', 'Acme loyalty points and their codes.']]);
    expect(loadSkillDocsCached(sr, cache).map((d) => d.slug)).toContain('loyalty-points');
    expect(loadSkillDocsCached(join(dir, 'none'), cache)).toEqual([]);
  });
});
