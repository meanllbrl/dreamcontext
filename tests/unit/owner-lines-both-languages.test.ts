/**
 * Every fixed word the OWNER reads on Telegram exists in Turkish and in English. The code is read
 * (its syntax tree, not a list kept by hand): a sentence written outside a `{ tr, en }` pair in a
 * file that talks to him is red, unless the place it stands in never reaches him (a log line, an
 * error of the page, a note to the agent) or it is named below with the reason.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const inDir = (dir: string): string[] => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`);

/** Files under the two Telegram folders that hold no word for him. */
const NOT_HIS: Readonly<Record<string, string>> = {
  'src/lib/telegram/room-prompt.ts': "the room agent's instructions",
  'src/lib/telegram/room-lines.ts': 'what a room hears: typed Turkish and English twins, chosen by the message',
  'src/lib/telegram/rooms.ts': "the owner's lines are typed twins (ROOM_LINES); the rest is the turn the agent reads",
  'src/lib/telegram/writing.ts': 'the writing rule the agent reads',
  'src/lib/telegram/headers.ts': 'headers of a turn the agent reads',
  'src/lib/telegram/reactions.ts': 'notes the agent reads',
  'src/lib/telegram/config.ts': 'stores and their refusals (the page and the log)',
  'src/lib/telegram/room-files.ts': 'refusals the agent reads',
  'src/lib/telegram/owner-notice.ts': 'why a notice was not sent (the caller reads it)',
  'src/lib/telegram/transport.ts': 'API errors; its one line for him is checked below',
  'src/lib/telegram/chat-kit.ts': 'styles of a drawing',
  'src/lib/telegram/kit-tokens.ts': 'styles of a drawing',
  'src/lib/telegram/lab-kit.ts': 'styles of a drawing',
  'src/lib/telegram/html-local-assets.ts': 'markup of a drawing',
  'src/lib/telegram/insight-seal.ts': 'markup of a drawing',
  'src/lib/telegram/render.ts': 'markup and scripts of a drawing',
  'src/server/telegram/page-pdf.ts': 'markup and scripts of a printed page',
  'src/server/telegram/page-shot.ts': 'scripts of a screenshot',
};

const FILES = [
  ...inDir('src/lib/telegram'), ...inDir('src/server/telegram'),
  'src/server/super-schedule.ts', 'src/lib/automations/routine-posts.ts',
].filter((f) => !NOT_HIS[f]);

/** A call whose words never reach him: a log, an error, a message to the agent, a refusal of the CLI. */
const NOT_HIS_CALL = /(?:^|\.)(?:console\.\w+|log|appendAskLog|noteUndelivered|HubError|Error|TelegramError|RegExp|bad|import|quotedData|join|stderr\.write|includes|normalize|kill|pageWithOwnAssets|undeliveredLines)$/;
/** A function whose words the agent, the page or the CLI reads. */
const NOT_HIS_FN = new Set(['slackIdentityBlock', 'undeliveredLines', 'noteUndelivered', 'conditionPatch', 'limitOf', 'timingPatch', 'handleScheduleVerb', 'scheduleVerb', 'readPostFiles', 'roomIdentity']);

/** Single words and sentences that are not a line of ours, each with its reason. */
const ALLOWED: ReadonlyArray<readonly [file: RegExp, text: RegExp, why: string]> = [
  [/./, /^(?:\.\.?\/|https?:|data:|@)/, 'a path or a link'],
  [/./, /^[\w${}.-]+\.(?:js|json|jpg|png|ogg|html|com|app|io|lt|me|net)$/, 'a file or a host name'],
  [/./, /^(?:Telegram|Super|HTML|Whiteboard: .*|Insight: .*|Ctrl-C|SIG[A-Z]+|E[A-Z]+|NF[CD]|RIFF|WEBP|IHDR|Super Agent)$/, 'a name, the same in both languages'],
  [/./, /^[A-Z][A-Z0-9_]+$/, 'a constant'],
  [/\/commands\.ts$/, /'(?:tan|ten|dan|den)$/, 'Turkish month endings, read only for a Turkish owner'],
  [/\/member-picks\.ts$/, /^Anlaşılmadı, tekrar sor\.$/, 'an answer the agent reads'],
  [/\/rich-asks\.ts$/, /not drawn|too large for Telegram|Telegram refused|NOT (?:SENT|ALL SENT|handed)|handed to the Super|pictures failed|no project to read|not a picture or clip|a secret is pending/, 'the ask log'],
  [/\/asks\.ts$/, /^(?:skipped \(answered|FAILED |its earlier copy)/, 'the ask log'],
  [/\/voice-reply\.ts$/, /^Telegram refused/, 'a note to the agent'],
  [/\/inbound\.ts$/, /^\[(?:About|Reply to) /, 'headers of a turn the agent reads'],
  [/\/super-schedule\.ts$/, /(?:^| )--\w/, "the schedule command's refusals, which the agent reads"],
  [/\/hub\.ts$/, /^One of your answers did not reach/, 'a note to the agent'],
  [/\/urls\.ts$/, /./, 'the list of labels an agent button may not carry, both languages in one list'],
  [/\/sade\.ts$/, /\\b|\(\?|^ı$/, 'patterns that read the agent\'s own chatter'],
  [/\/routine-posts\.ts$/, /^(?:the |Telegram (?:group|refused)|Slack |its words|Not everything|post-stale)|its words went as text$/, "the run's report, which the agent and the thread read"],
];

interface Hit { file: string; line: number; text: string }

/** The sentences of a file that stand in one language only. */
function oneLanguage(file: string, code: string): Hit[] {
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const hits: Hit[] = [];
  const skip = (n: ts.Node): boolean => {
    for (let p: ts.Node | undefined = n; p; p = p.parent) {
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isLiteralTypeNode(p) || ts.isExternalModuleReference(p)) return true;
      if (ts.isPropertyAssignment(p) && /^(?:tr|en)$/.test(p.name.getText())) return true;
      if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && NOT_HIS_CALL.test(p.expression.getText().replace(/\s|\?/g, ''))) return true;
      if (ts.isFunctionDeclaration(p) && p.name && NOT_HIS_FN.has(p.name.text)) return true;
    }
    return false;
  };
  const visit = (n: ts.Node): void => {
    const text = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text
      : ts.isTemplateExpression(n) ? [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join('${}') : null;
    // Tags and what is filled in are no words: a template of markup around a table's words is fine.
    if (text !== null && /\p{L}/u.test(text.replace(/<\/?[a-z][^<>]*>/g, ' ').replace(/\$\{\}/g, ' '))) {
      const human = /\p{L}{2,}[\s,.:;'’]+\p{L}{2,}/u.test(text) || /^\p{Lu}\p{L}+/u.test(text) || /^[✓✗↺⏳✋⚠📌🔁📝▶]/u.test(text) || /[çğıöşüÇĞİÖŞÜ]/.test(text);
      if (human && !skip(n) && !ALLOWED.some(([f, t]) => f.test(file) && t.test(text))) hits.push({ file, line: src.getLineAndCharacterOfPosition(n.getStart()).line + 1, text: text.slice(0, 120) });
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return hits;
}

/** Outside those files a line reaches him through these: whoever calls one is read as well. */
const TO_HIM = /(?:^|\.)(?:ownerLineSink|sayToOwner)$/;
const allTs = (dir: string): string[] => readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`);

/** The functions of a file that hand him a line, each as its own text. */
function speakers(file: string, code: string): { name: string; text: string }[] {
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const out = new Map<string, string>();
  const visit = (n: ts.Node, fn: ts.FunctionDeclaration | null): void => {
    const at = ts.isFunctionDeclaration(n) ? n : fn;
    if (at?.name && ts.isCallExpression(n) && TO_HIM.test(n.expression.getText())) out.set(at.name.text, at.getText());
    ts.forEachChild(n, (c) => visit(c, at));
  };
  visit(src, null);
  return [...out].map(([name, text]) => ({ name, text }));
}

describe('the owner reads every Telegram line in his language', () => {
  it('a function elsewhere that hands him a line writes none in one language only', () => {
    const found = [...allTs('src/lib'), ...allTs('src/server')].filter((f) => !FILES.includes(f)).flatMap((f) => {
      const code = readFileSync(join(ROOT, f), 'utf8');
      return /ownerLineSink|sayToOwner/.test(code) ? speakers(f, code).map((s) => ({ ...s, file: f })) : [];
    });
    expect(found.map((s) => s.name)).toContain('tellWakeFailed'); // the reading itself works
    expect(found.flatMap((s) => oneLanguage(s.file, s.text)).map((h) => `${h.file} ${h.text}`)).toEqual([]);
    expect(speakers('x.ts', "function f() { void sayToOwner(root, 'Hesap değişti, tekrar dene.'); }").flatMap((s) => oneLanguage('x.ts', s.text))).toHaveLength(1);
  });

  it('no owner-facing file holds a sentence in one language only', () => {
    const hits = FILES.flatMap((f) => oneLanguage(f, readFileSync(join(ROOT, f), 'utf8')));
    expect(hits.map((h) => `${h.file}:${h.line} ${h.text}`)).toEqual([]);
  });

  // These commands print for the agent in English; the receipt lines it passes on to him are the
  // Turkish ones, so a Turkish sentence outside a pair is the fault to catch here.
  it('no receipt of a command the agent passes on to him is in Turkish only', () => {
    const turkish = (f: string, code: string) => oneLanguage(f, code).filter((h) => /[çğıöşüÇĞİÖŞÜ]/.test(h.text) && !/^MOVE-TO-PERSON-OFFER /.test(h.text));
    const hits = ['src/cli/commands/learn.ts', 'src/cli/commands/agents.ts'].flatMap((f) => turkish(f, readFileSync(join(ROOT, f), 'utf8')));
    expect(hits.map((h) => `${h.file}:${h.line} ${h.text}`)).toEqual([]);
    expect(turkish('x.ts', 'const lines = [`Geri alındı: "${headline}"`];')).toHaveLength(1);
  });

  it('the scan sees a new one-language line, in either language, wherever it is written', () => {
    const red = (code: string) => oneLanguage('src/server/telegram/new.ts', code).length;
    expect(red("hub.notice(ab, 'info', 'Hesap değişti, tekrar dene.');")).toBe(1);
    expect(red("hub.notice(ab, 'info', 'The account changed, try again.');")).toBe(1);
    expect(red('hub.reply(ab, `Bitti: ${name} hazır`);')).toBe(1);
    expect(red("hub.sendButtons(ab, html, [['Onayla']], rec);")).toBe(1);
    expect(red('hub.send(ab, `✋ <b>Onay</b>: ${name}`);')).toBe(1);
    expect(red('hub.send(ab, `✋ <b>${head}</b>: ${name}`);')).toBe(0);
    expect(red("const L = both({ tr: { a: 'Hesap değişti' }, en: { a: 'The account changed' } });")).toBe(0);
    expect(red("console.warn('the account changed');")).toBe(0);
  });

  it('every file left out still exists (a renamed file is scanned again)', () => {
    const all = new Set([...inDir('src/lib/telegram'), ...inDir('src/server/telegram')]);
    expect(Object.keys(NOT_HIS).filter((f) => !all.has(f))).toEqual([]);
  });
});
