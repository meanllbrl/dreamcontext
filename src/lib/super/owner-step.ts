/**
 * The steps a job somebody else asked for never takes alone (izin-varsayilan, the owner's sentence on
 * People & permissions: "The usual ways to spend, publish or delete still ask"). Only words held that before:
 * the agent was told to ask, and nothing stopped a call.
 *
 * {@link ownerSteps} reads ONE tool call and names what in it spends, publishes or deletes. It is
 * asked by the PreToolUse gate only in a turn or a job that is somebody else's (the server's mark,
 * slack/as-owner.ts `othersJobAt`), so the owner's own work never meets it. The way through is the
 * one that exists: a step card (`super ask --approve`), then a child started with that exact command
 * (`delegate --outward … --card`), which {@link stepCovered} lets through.
 *
 * Three rules decide, not a list of commands:
 * - a tool whose whole work is somewhere real (a cloud, a repo host, a cluster) asks for each verb that
 *   writes there, never for a read or for a word this file does not know ({@link remoteTool});
 * - a tool that deletes whose target or statement the line does not show (`… | xargs rm`,
 *   `psql < file`) counts as a step, never as nothing; and a deleting statement counts for any tool;
 * - any other tool or script is read by its words, wherever they stand (`<tool> site deploy`,
 *   `npm run web:deploy`, `<tool> delete`).
 *
 * It reads commands, not programs: what a script file or a package script does inside (its name
 * counts), a plain web request that posts, and a click in a browser are not seen here. Deleting is about real data: what a job keeps in a temp
 * folder, in the worktree it runs in or as build output git ignores is its own to clear.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { detect } from '../memory-detectors.js';
import { realPath } from '../real-path.js';
import { MAX_OUTWARD, cardCovers } from './outward.js';
import { outwardActions } from './owed.js';
import { TEXT_TOOLS, binName, codeOf, commandsOf, has, headOf, inputFile, inputOf, isRemote, positionals, scriptOf, withoutRedirections, type Cmd, type Head } from './shell-words.js';

export type StepKind = 'spend' | 'publish' | 'delete';
/** `run`: the command, or the MCP tool with its input, as a card shows and grants it. `unseen`: it may
 *  only read; the line does not show what it takes away. */
export interface OwnerStep { kind: StepKind; run: string; unseen?: true }
/** What the owner approved for this job: the grant's step, and whether a card or a rule showed it whole. */
export interface GrantedStep { step: string; exact: boolean }
export interface StepPlace { cwd: string; home?: string; tmpRoots?: readonly string[]; env?: NodeJS.ProcessEnv }

/** A command's words as one line that reads back to the same words: one with a space or a sign of the
 *  shell's own in it keeps its quotes, so a yes for one path is no yes for two. */
function quoted(w: string): string {
  if (w !== '' && !/[\s"'\\;&|()<>#]/.test(w)) return w;
  const s = w.replace(/\s+/g, ' ');
  return s.includes('"') && !s.includes("'") ? `'${s}'` : `"${s.replace(/["\\]/g, '\\$&')}"`;
}
const say = (words: readonly string[]): string => words.map(quoted).join(' ');
const markOf = (whole: string): string => `#${createHash('sha256').update(whole).digest('hex').slice(0, 12)}`;
/** A text cut for a card, without a sign a step card refuses. */
const plain = (s: string, max: number): string => {
  const t = s.replace(/[^\p{L}\p{N}\s@.,:/_%*=-]/gu, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

// ─── The tools with rules of their own ───────────────────────────────────────

const RM = 'rm rmdir unlink trash shred srm';
const PACKAGERS = 'npm pnpm yarn bun';
const SQL_FILES = 'sqlite3 duckdb';
const SQL_BINS = `psql mysql mariadb bq mongosh mongo clickhouse-client clickhouse snowsql usql cockroach redis-cli mysqlsh pgcli mycli ${SQL_FILES}`;
/** These work somewhere real (a cloud, a repo host, a cluster): what each says it writes is a step. */
const REMOTE_TOOLS = 'aws gcloud az doctl gsutil firebase vercel netlify wrangler supabase heroku fly flyctl railway neonctl neon turso planetscale pscale render kubectl helm gh glab terraform tofu terragrunt pulumi cdk serverless sls sst amplify eas expo';
/** The verbs that write there, as the word itself or a part of it (`put-object`, `functions:config:set`). */
const REMOTE_WRITES = `set add put unset create update edit patch replace apply scale restart reboot reset resize enable disable promote rotate import upload publish send invite transfer attach detach
  associate disassociate authorize revoke grant modify change merge rerun rename lock unlock register deregister invoke execute clone install run submit push up down rollback redeploy release deploy ship trigger distribute bootstrap launch upgrade suspend resume
  cancel abort restore copy move issue request assign write tag untag taint untaint cordon uncordon drain label annotate autoscale expose undo close reopen comment note review ready approve fork archive unarchive develop pin revert repair refresh alias`.replace(/\s+/g, ' ');
/** A word that opens with one of these reads, or works on this Mac, whatever stands behind it (`describe-release`, `output deploy_role`). */
const REMOTE_READS = 'list ls get read describe show view status logs log tail info inspect search browse diff checks check watch top explain version versions help whoami history lookup print trace wait estimate preview validate query scan select head filter download metrics outliers output outputs synth synthesize serve dev build new generate test lint docs open console init simulate calculate detect lookup presign batch-get';
/** What writes only on this Mac, or its own settings, though its word is one of the writing ones: one word, or two. */
const LOCAL: Readonly<Record<string, string>> = {
  gh: 'auth config alias extension,repo set-default', glab: 'auth config alias', vercel: 'telemetry link unlink pull,env pull', netlify: 'link unlink functions:create logs:deploy', wrangler: ',d1 migrations create', supabase: 'gen link unlink,migration new,migration up,db start,bootstrap', heroku: 'plugins local auth,git:remote,git:clone', fly: 'auth',
  neonctl: 'set-context', neon: 'set-context', turso: 'config', kubectl: 'config plugin', helm: 'repo dependency dep create plugin registry package', terraform: 'init get login workspace', cdk: 'context', pulumi: 'config plugin new,stack select,stack init,stack export',
  serverless: 'offline plugin config create,invoke local', sls: 'offline plugin config create,invoke local', sst: 'unlock', amplify: 'configure mock codegen add update remove', eas: 'credentials device config env init', expo: 'install run run:ios run:android register add export customize config',
  firebase: 'emulators init use experiments setup', doctl: 'auth', gsutil: 'config', az: 'login account configure config extension bicep', gcloud: 'config components auth emulators init', aws: 'configure,eks update-kubeconfig,sso login',
};
const SAME_WORDS: Readonly<Record<string, string>> = { tofu: 'terraform', terragrunt: 'terraform', flyctl: 'fly' };
/** Does this verb read? By its first part, in a colon word its last (`pg:backups:download`). */
const reads = (w: string | undefined): boolean => { const p = w ? partsOf(w) : []; return has(REMOTE_READS, w?.includes(':') ? p.at(-1) : p[0]); };
/** Topics named like a verb: the word behind them says what is done (`scale show`, `versions deploy`). */
const TOPICS = 'scale releases release deploy-request deploy-key versions version label alias tag lock promote rollback refund import deploy-requests';
/** What the words of a call do there: the first verb decides, and what stands behind it is a name.
 *  `values`: the words right behind an option, which may be its value (`--x dev up`). */
function verbOf(words: readonly string[], clouds: boolean, values: readonly string[] = []): StepKind | null {
  for (const [i, w] of words.entries()) {
    const next = words[i + 1];
    if (has(TOPICS, w) && has(`${REMOTE_READS} ${REMOTE_WRITES} ${DELETES}`, next)) continue;
    // `logging metrics delete x`: what is kept there goes.
    if (reads(w)) { if ((has('logs metrics', w) && has(DELETES, next)) || (values.includes(w) && words.slice(i + 1).some((x) => has(`${REMOTE_WRITES} ${DELETES}`, x)))) continue; return null; }
    const p = partsOf(w);
    const says = has('batch transact bulk admin', p[0]) ? p : [p[0], p.at(-1)];
    if (says.includes('get')) return null;
    if (removes(w) || (says === p && p.some((x) => has(DELETES, x)))) return 'delete';
    // On this Mac `start` runs an emulator; in a cloud it starts or stops something real, but for a query.
    if (says.some((x) => has(REMOTE_WRITES, x) || (clouds && has('start stop', x) && !p.includes('query') && !p.includes('session')))) return 'publish';
  }
  return null;
}
/** Vercel's own words; any other one behind `vercel` is a folder, and that is deployed. */
const VERCEL = `activity agent ai-gateway alias aliases api bisect blob build buy cache cert certs connect contract crons curl deploy dev develop dns docs-search domain domains edge-config env firewall flag flags git global-config guidance help httpstat init inspect install integration integration-resource link list ls login logout log logs
  mcp metrics microfrontends oauth-apps open project projects promote pull queues redeploy remove rm rollback rolling-release rr routes sandbox schedules secret secrets security skills switch target targets team teams telemetry traces unlink upgrade usage vcr webhooks whoami`.replace(/\s+/g, ' ');
/** Does the line show a statement, and it only asks? Read from a statement's own option, or behind a `sql` verb. */
const ASKS = /^[\s"'(]*(?:select|show|explain|describe|with|pragma)\s/i;
const onlyAsks = (args: readonly string[], p: readonly string[]): boolean => args.some((a, i) => (/^--(?:sql|query|query-string|command|statement|execute)$/.test(args[i - 1] ?? '') && ASKS.test(a))
  || (/^--(?:sql|query|query-string|command|statement|execute)=/.test(a) && ASKS.test(a.slice(a.indexOf('=') + 1)))) || (p.slice(0, 2).some((w) => /(?:^|-)sql$/.test(w)) && p.some((w) => ASKS.test(w)));
/** Where the copy verb of a cloud's file tool stands, or -1. */
const copyAt = (bin: string, p: readonly string[]): number => {
  const at = has('gsutil kubectl', bin) ? 0 : bin === 'aws' && p[0] === 's3' ? 1 : bin === 'gcloud' && has('storage compute', p[0]) ? 1 : bin === 'az' && p[0] === 'storage' ? p.length > 2 && has('blob file fs', p[1]) ? 2 : 1 : -1;
  return at >= 0 && has('cp mv sync rsync scp', p[at]) ? at : -1;
};
/** Bare, with no word after them, these ship. */
const BARE_SHIPS = 'gh-pages surge np semantic-release release-it';
const KNOWN = `${RM} ${PACKAGERS} ${SQL_BINS} ${REMOTE_TOOLS} ${BARE_SHIPS} git docker podman make just task rake fastlane cargo poetry uv dart flutter gem twine prisma drizzle-kit turbo nx goreleaser changeset lerna vsce ovsx clasp mail sendmail find curl rsync scp dropdb`;
const known = (tool: string): boolean => has(KNOWN, tool);
/** Package managers and process tools whose "remove" takes a package or a container, no data. */
const PACKAGE_TOOLS = 'brew pip pip3 apt apt-get conda mamba cargo poetry uv gem composer pdm rye bundle docker podman docker-compose tmux launchctl claude codex';

/** The parts of a word: `web:deploy`, `deploy-prod`, `delete_page`. */
const partsOf = (w: string): string[] => w.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[:._-]+/).filter(Boolean);
const SHIPS = 'deploy publish release ship promote redeploy';
/** …but not a word that only looks at it. */
const LOOKS = 'status check checks log logs note notes dry list info history please plan preflight local';
/** Beside `release` these say how something is built, not that it goes out. */
const BUILDS = 'build builds assemble bundle archive compile binary install ios android apk aab ipa';
/** A script or a verb by one of these names ships something. A `test` before the word tests it; one behind it is a place. */
const ships = (w: string | undefined): boolean => {
  const p = w ? partsOf(w) : [];
  if (p.some((x) => has(LOOKS, x)) || (p.findIndex((x) => has('test tests', x)) + 1 || Infinity) <= p.findIndex((x) => has(SHIPS, x))) return false;
  return p.some((x) => has(SHIPS, x) && !(x === 'release' && !p.includes('and') && p.some((y) => has(BUILDS, y))));
};
/** The words of a tool with no rule of its own; `-c release`, `-configuration Release` name a build. */
const wordsOfTool = (args: readonly string[], p: readonly string[]): string[] => {
  const kinds = args.filter((a, i) => /^release$/i.test(a) && /^-{1,2}(?:c|config|configuration|mode|build-?type|variant|profile|scheme|flavor|t|target)$/i.test(args[i - 1] ?? ''));
  // `DeleteTest` names a class.
  return p.filter((w) => !kinds.includes(w) && !/^[A-Z][a-z]+[A-Z]/.test(w));
};
const DELETES = 'delete deletes rm rb remove destroy purge drop del flushall flushdb uninstall wipe erase terminate';
/** A verb that deletes: the word itself, or its first or last part (`delete-db`, `firestore:delete`, `pg:reset`). */
const removes = (w: string | undefined): boolean => {
  const p = w && !w.includes('/') ? partsOf(w) : [];
  return p.length > 0 && (has(DELETES, p[0]) || has(DELETES, p.at(-1)) || (p.length > 1 && /^(?:pg|db|database|redis)$/.test(p[0]!) && has('reset clean', p[1])));
};
const DB_WIPES = /(?:^|[:_-])(?:db|database|migrate|prisma|migration)[:_-](?:drop|reset|wipe|purge|nuke|fresh)(?=$|[:_-])/;
/** Options that delete, whatever the tool. */
const DELETE_FLAG = /^--(?:delete|drop|purge|destroy|wipe|force-reset|accept-data-loss)(?:$|[=-])/;
const SQL_DELETES = /\b(?:drop\s+(?:table|database|schema|(?:materialized\s+)?view|index|collection|column|role|user|type|function|trigger|policy|keyspace|owned|constraint|extension|sequence)|truncate\s+\w+|delete\s+from|flushall|flushdb)\b/i;
const MONGO_DELETES = /\.(?:drop|dropDatabase|deleteMany|deleteOne|remove|findOneAndDelete)\s*\(/;
const CODE_DELETES = /\b(?:rmtree|rmSync|rmdirSync|unlinkSync|removeSync|rimraf|rm_rf|remove_tree)\b|\bfs(?:\.promises|p)?\.(?:rm|rmdir|unlink)\b|\bos\.(?:remove|unlink|rmdir|removedirs)\b|\b(?:requests|axios|httpx)\.delete\b|\bmethod['"]?\s*[:=]\s*['"]DELETE\b|\bdelete_objects?\b|\bdrop(?:_collection|_database|Database|Collection)\b|\bunlink\b|(?:\.|::|->)(?:delete(?:Many|One|All|Doc|_many|_one|_all)|destroy(?:_all|All)?)\s*\(|(?:\.|::|->)truncate\s*\(\s*\)|(?:\.|::|->)delete\s*\(\s*[){]|\b(?:session|db)\.delete\(|\bdelete(?:Doc|Object|Objects|User)\s*\(|\b(?:delete|destroy)_all\b|\b(?:File|FileUtils|Dir)\.(?:delete|unlink|rm)/;
const CODE_RUNS = /\b(?:subprocess|popen|system|exec(?:File)?(?:Sync)?|spawn(?:Sync)?|child_process)\b|`/i;
const CODE_SHIPS = /\bgit\W+push\b|\b(?:npm|pnpm|yarn)\W+publish\b|\bgh\W+pr\W+(?:merge|create)\b|\b(?:vercel|firebase|netlify|wrangler)\W+deploy\b/;
/** A payment made through its library. */
const CODE_PAYS = /\bstripe\.[\w.]+\.(?:create|cancel|update|capture|confirm|pay|refund)\s*\(|\bstripe\.\w+\.(?:create|cancel|update|modify)\s*\(/i;
/** An address that is asked for a report or a search, though with a POST. */
const REPORT = /:search(?:Stream)?\b|\/insights\b/;
/** A method that writes, as a value. A lower-case "post" counts only in a method's place: a page has
 *  posts too, and a changed file a field named `patch`. */
const METHOD = /\b[mM]ethod['"]?\s*[:=]\s*['"`](?:post|put|patch|POST|PUT|PATCH)\b|['"`](?:POST|PUT|PATCH)['"`]/;
/** The other signs of a request that writes, in what is left of a code once its known requests are taken
 *  out: a method given first (`call('post', …)`), a library's function handed over or called without
 *  brackets, a form of its own, and curl with a method or a body, as one text or as a list. */
const WRITE_SIGN = [
  /(?<!\bget)\(\s*['"`](?:post|put|patch)['"`]\s*,/,
  /\b(?:requests|session|client|https?|httpx|axios|got|ky|superagent|HTTParty|RestClient|Faraday)(?:\.(?:post|put|patch)\b|\[['"](?:post|put|patch)['"]\])/,
  /\.(?:post|put|patch)\s+['"]|\.(?:post|put|patch)_?[fF]orm\b|\b(?:Post|Put|Patch)\.new\b|\bCURLOPT_POST/,
  /\bcurl\b[^\n|]*(?:-X['"\s,=]*(?:POST|PUT|PATCH)\b|--request['"\s,=]*(?:POST|PUT|PATCH)\b|[\s'"](?:-d|-F|-T|--data[\w-]*|--json|--form|--upload-file)(?=[\s'"=]))/,
];
const TEXT = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g;
const QUOTED = /^[a-zA-Z]{0,2}('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)\s*/;
/** What the code itself does not say of an address. */
const UNKNOWN = '\u0002';
/** Where the text from `at` ends: at one of `ends` outside its quotes and brackets, or at the bracket around it. */
function endOf(code: string, at: number, ends: string): number {
  let level = 0;
  for (let i = at; i < code.length; i++) {
    const ch = code[i]!;
    if (/['"`]/.test(ch)) { for (i += 1; i < code.length && code[i] !== ch; i++) if (code[i] === '\\') i += 1; } else if (level === 0 && ends.includes(ch)) return i;
    else if ('([{'.includes(ch)) level += 1;
    else if (')]}'.includes(ch) && (level -= 1) < 0) return i;
  }
  return code.length;
}
function pieces(code: string, at: number, sign: string): string[] {
  const out: string[] = [];
  for (let i = at; ; ) { const end = endOf(code, i, sign); out.push(code.slice(i, end).trim()); if (code[end] !== sign) return out; i = end + 1; }
}
/** Does a request in this code write to one of these hosts? Each is judged by the address it goes to,
 *  read from plain texts and the names that hold them; what a call or a lookup gave is unknown. Once the
 *  code names such a host, an address nobody can read counts, and so does any sign of a write that is
 *  in none of the requests known here. `asks`: an address that only reports. */
function sendsTo(whole: string, hosts: RegExp, asks?: RegExp): boolean {
  if (!hostIn(whole, hosts)) return false;
  // A sentence that is printed ("Top post (by reach)") sends nothing, and an import names a function.
  const code = whole.replace(TEXT, (t) => (/\s/.test(t) && !/\bcurl\b|https?:|\.\w+\s*\(/.test(t) ? t[0]! + t[0]! : t)).replace(/^[ \t]*from[ \t]+\S+[ \t]+import\b[^\n;]*/gm, '');
  const vars = new Map<string, string[]>();
  const put = (name: string, value: string): void => { vars.set(name, [...(vars.get(name) ?? []), value]); };
  const taken: { at: number; end: number }[] = [];
  const methods: string[] = [];
  const given = [...code.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\s*=(?![=>])\s*/g)];
  // Too much to read is not known to be harmless.
  if (given.length > 2000) return true;
  for (const m of given) {
    const at = m.index + m[0].length; const end = endOf(code, at, ';\n,'); const value = code.slice(at, end).trim();
    if (value !== m[1]) put(m[1]!, value);
    // `const o = { method: 'POST' }`: the call that is given it writes.
    if ((METHOD.test(value) && /^(?:[{'"`]|dict\()/.test(value)) || (/^(?:m|verb|(?:http_?)?method)$/i.test(m[1]!) && /^['"](?:post|put|patch)['"]$/.test(value))) { methods.push(m[1]!); taken.push({ at: m.index, end }); }
  }
  // What a loop or a function is given is not what the same name holds outside it.
  const loops = [...code.matchAll(/\bfor\s*\(?\s*(?:const |let |var |await )?([\w\s,]+?)\s(?:in|of)\s/g)].flatMap((m) => m[1]!.split(/[\s,]+/));
  const params = [...code.matchAll(/\b(?:def|function)\s*\w*\s*\(([^()]*)\)/g)].flatMap((m) => m[1]!.split(',').map((x) => /^\s*(\w+)/.exec(x)?.[1] ?? ''));
  for (const name of [...loops, ...params]) if (vars.has(name)) put(name, '?');

  const read = new Map<string, string>();
  let deep = 0;
  const plainText = (expr: string): string => pieces(expr, 0, '+').map((part) => {
    if (part.startsWith('(') && endOf(part, 1, '') === part.length - 1) return plainText(part.slice(1, -1));
    let left = part; let text = '';
    for (let m = QUOTED.exec(left); m; m = QUOTED.exec(left)) { text += m[1]!.slice(1, -1).replace(/\$?\{([^{}]*)\}/g, (_m, x: string) => (/^[\w$]+$/.test(x) ? named(x) : UNKNOWN)); left = left.slice(m[0].length); }
    if (left !== part) return left === '' || /^(?:\.format\(|%)/.test(left) ? text : UNKNOWN;
    return /^[A-Za-z_$][\w$]*$/.test(part) ? named(part) : UNKNOWN;
  }).join('');
  const named = (name: string): string => {
    if (!read.has(name)) {
      read.set(name, UNKNOWN);
      if (deep > 40) return UNKNOWN;
      deep += 1;
      const all = [...new Set((vars.get(name) ?? []).map(plainText))];
      deep -= 1;
      read.set(name, all.length === 1 ? all[0]! : UNKNOWN);
    }
    return read.get(name)!;
  };
  const found = [...code.matchAll(/(?<!\b(?:def|function|func)\s+)(?<![\w$])(post|put|patch|request|urlopen|fetch|axios|got)(?:<[^()<>]*>)?\s*\(/gi)];
  if (found.length > 300) return true;
  const calls = found.map((m) => {
    const args = pieces(code, m.index + m[0].length, ',');
    const end = endOf(code, m.index + m[0].length, '');
    const said = code.slice(m.index, end);
    const names = methods.filter((v) => said.split(/[^\w$]+/).includes(v));
    // `request('POST', url)`, `post(url=url)`, `axios({ url, method })`, `axios(config)`.
    const verb = /^(?:get|head|post|put|patch|delete)$/i.exec(plainText(args[0]!))?.[0];
    let given = args.find((a) => /^(?:url|uri)\s*=(?!=)/.test(a))?.replace(/^\w+\s*=\s*/, '') ?? (verb ? args[1] ?? '' : args[0]!);
    const held = vars.get(given);
    if (held?.length === 1 && held[0]!.startsWith('{')) given = held[0]!;
    const field = /^\{[\s\S]*?\burl['"]?\s*:\s*/.exec(given)?.[0].length;
    if (field !== undefined) given = pieces(given, field, ',')[0]!;
    // Python's own library posts what is given a body: `urlopen(url, d)`, `Request(url, data=d)`.
    const body = !verb && args.slice(1).some((a, i) => /^data\s*=(?!\s*None\b)/.test(a) || (i === 0 && /^(?:Request|urlopen)$/.test(m[1]!) && !/^(?:\{|None\b|\w+\s*=)|^$/.test(a)));
    return {
      at: m.index, end, names,
      // A name with two addresses is judged by each.
      to: /^[\w$]+$/.test(given) && vars.has(given) ? vars.get(given)!.map(plainText) : [plainText(given)],
      writes: /^(?:post|put|patch)$/i.test(m[1]!) || /^p/i.test(verb ?? '') || body || METHOD.test(said) || names.length > 0,
    };
  });
  if (methods.some((v) => !calls.some((c) => c.names.includes(v)))) return true;
  let rest = ''; let from = 0;
  for (const c of [...calls, ...taken].sort((a, b) => a.at - b.at)) { if (c.at >= from) rest += code.slice(from, c.at); from = Math.max(from, c.end); }
  rest += code.slice(from);
  // `req.data = body` on a request that is only sent later.
  const filled = [...rest.matchAll(/\b(\w+)\.data\s*=(?!=)/g)].some((m) => vars.get(m[1]!)?.some((v) => /\bRequest\s*\(/.test(v)));
  if (filled || METHOD.test(rest) || WRITE_SIGN.some((x) => x.test(rest))) return true;
  const harmless = (to: string): boolean => (/^https?:\/\/[^/?#\u0002]+(?:[/?#]|$)/i.test(to) && !hosts.test(to)) || !!asks?.test(to.split('?')[0]!);
  return calls.some((c) => c.writes && !c.to.every(harmless));
}
const hostIn = (code: string, hosts: RegExp): boolean => [...code.matchAll(/(?:https?:\/\/|(?<=['"`]))[\w.-]+/gi)].some((m) => hosts.test(m[0]));
/** Groups of our CLI whose "remove" takes something of the job's own off a board or a list. */
const OWN_HOUSEKEEPING = 'super whiteboard studio learn learned builder design media window present';
/** Where a web request that writes ships something: a repo, a registry, a host. */
const SHIP_HOSTS = /^(?:https?:\/\/)?(?:api\.github\.com|uploads\.github\.com|registry\.npmjs\.org|api\.vercel\.com|api\.netlify\.com|api\.cloudflare\.com|firebasehosting\.googleapis\.com)(?=[:/]|$)/i;
/** Where one takes money or changes an ad's budget. */
const MONEY_HOSTS = /^(?:https?:\/\/)?(?:api\.stripe\.com|api(?:-m)?\.paypal\.com|api\.iyzipay\.com|api\.paddle\.com|graph\.facebook\.com|business-api\.tiktok\.com|googleads\.googleapis\.com)(?=[:/]|$)/i;
const WEB = 'curl wget http https xh';
/** The method of a web request: named, else what its body makes it. */
function webMethod(h: Head, p: readonly string[]): string {
  if (!has('curl wget', h.bin)) return h.args.find((a) => /^(?:GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)$/.test(a)) ?? (/^(?:get|head|options|post|put|patch|delete)$/i.test(p[0] ?? '')) ? (h.args.find((a) => /^(?:GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)$/.test(a)) ?? p[0]!).toUpperCase() : p.slice(1).some((a) => /[^=]=|:=/.test(a)) ? 'POST' : 'GET';
  // curl's short options stand in one word (`-sX DELETE`, `-XPUT`): the first that takes a value ends it.
  const args = h.args.flatMap((a) => { const m = h.bin === 'curl' ? /^-([a-zA-Z#0-9]*?)([XdFTHouAebcmwKrYyzCxUEtQPD])(.*)$/.exec(a) : null; return m && !a.startsWith('--') ? [`-${m[2]}`, ...(m[3] ? [m[3]] : [])] : [a]; });
  const named = optionValue(args, '-X', '--request') ?? optionValue(args, '--method', '--method');
  if (named) return named.toUpperCase();
  // `-G` puts the data in the address: a read.
  if (args.some((a) => /^-[a-zA-Z]*G[a-zA-Z]*$/.test(a) || a === '--get')) return 'GET';
  return args.some((a) => /^(?:-d|-F|-T|--data(?:-[a-z]+)?|--json|--form(?:-string)?|--upload-file|--post-data|--post-file|--body-data)(?:=|$)/.test(a)) ? 'POST' : 'GET';
}
/** Does this web request send something, rather than read? */
const webWrites = (h: Head, p: readonly string[]): boolean => has(WEB, h.bin) && !has('GET HEAD OPTIONS', webMethod(h, p));
const optionValue = (args: readonly string[], short: string, long: string): string | undefined => args
  .map((a, i) => (a === short || a === long ? args[i + 1] : a.startsWith(`${long}=`) ? a.slice(long.length + 1) : short && a.startsWith(short) && !a.startsWith('--') ? a.slice(short.length) : undefined)).find(Boolean);

// ─── Publishing and spending ─────────────────────────────────────────────────

/** Files going from this Mac (or a bucket) to another place: `cp`, `sync`, `rsync`, `scp`. The operands
 *  in order; an option this file does not know may leave its value among them, after the two. */
const AWAY = /^(?:s3|gs|r2|az):\/\/|^(?:[\w.-]+@)?(?:[\w.-]|\$\{?\w+\}?)+:(?!\/\/)/;
const sendsAway = (ops: readonly string[]): boolean => ops.slice(1).some((w) => AWAY.test(w)) && !(AWAY.test(ops[0] ?? '') && !AWAY.test(ops[1] ?? ''));

const isLocal = (bin: string, p: readonly string[]): boolean => (LOCAL[SAME_WORDS[bin] ?? bin] ?? '').split(',')
  // The first words stand alone; `emulators:start` is of `emulators`.
  .some((line, i) => (i === 0 && (has(line, p[0]) || (bin === 'firebase' && has(line, p[0]?.split(':')[0])))) || line === p.slice(0, line.split(' ').length).join(' '));
/** A tool whose work is somewhere real: a verb of its own that writes there is a step. A read, a word for
 *  this Mac and a word nobody listed are not: the page promises the usual ways, and a coworker's question
 *  about the data is never refused for a verb this file does not know. */
function remoteTool(h: Head, all: readonly string[]): StepKind | null {
  const { bin, args } = h;
  const p = bin === 'gcloud' && has('alpha beta', all[0]) ? all.slice(1) : all;
  const terraform = has('terraform tofu terragrunt', bin);
  if (args.some((a) => /^(?:-h|--help|--version|--dry-run(?:=.*)?|--dry|--local)$/.test(a)) || (terraform && p[0] === 'plan') || (bin === 'vercel' && args.includes('-v'))) return null;
  if (args.includes('--auto-submit')) return 'publish';
  // `vercel`, `vercel ./dist`: a folder alone is deployed.
  if (!p.length || (bin === 'vercel' && !has(VERCEL, p[0]))) return bin === 'vercel' ? 'publish' : null;
  if (bin === 'gh' || bin === 'glab') {
    if (p[0] === 'api') {
      // A graphql call reads unless its query is a mutation, or stands in a file.
      if (p.includes('graphql')) return args.some((a) => a === '--input' || /\bmutation\b/.test(a) || /^query=@/.test(a)) ? 'publish' : null;
      const method = optionValue(args, '-X', '--method');
      return (method ? !/^get$/i.test(method) : args.some((a) => /^(?:-[fF]|--(?:field|raw-field|input)\b)/.test(a))) ? (/^delete$/i.test(method ?? '') ? 'delete' : 'publish') : null;
    }
    // `clone` brings something here; what stands behind the verb is a name.
    return p.length < 2 || isLocal(bin, p) || p[1] === 'clone' ? null : p[1] === 'new' ? 'publish' : verbOf(p.slice(1, has(TOPICS, p[1]) ? 3 : 2), false);
  }
  // Copies go one way or the other.
  const copy = copyAt(bin, p);
  if (copy >= 0) return args.some((a) => /^--(?:delete|delete-unmatched-destination-objects)$/.test(a)) || (bin === 'gsutil' && args.includes('-d')) ? 'delete' : sendsAway(p.slice(copy + 1)) ? 'publish' : null;
  // kubectl and helm name the resource after the verb; aws the service before it.
  const said = has('kubectl helm', bin) ? p.slice(0, has('rollout config auth', p[0]) ? 2 : 1) : bin === 'aws' ? p.slice(0, 2) : p.slice(0, 5);
  if (isLocal(bin, p) && !args.includes('--linked') && !args.includes('--db-url') && !(terraform && p[1] === 'delete')) return null;
  if ((bin === 'supabase' && p[0] === 'db' && p[1] === 'reset') || (terraform && (args.includes('-destroy') || (p[0] === 'state' && p[1] === 'mv')))) return 'delete';
  // A statement for its database: what it deletes was read before this.
  if ([p[0]!, ...(has('d1 db pg sql ssh connect', p[0]) ? [p[1] ?? ''] : [])].some((w) => /(?:^|:)(?:shell|psql|mysql|execute|query)$/.test(w)) && has('wrangler supabase turso heroku pscale planetscale fly flyctl neonctl neon railway render', bin)) return null;
  if (onlyAsks(args, p)) return null;
  // `railway variables --set A=b`: the option is the verb.
  if (args.some((a) => /^--set(?:$|=)/.test(a)) && !has('helm', bin)) return 'publish';
  return verbOf(bin === 'aws' || bin === 'gcloud' ? said.slice(1) : said, has('aws gcloud az doctl fly flyctl heroku railway', bin), args.filter((_a, i) => /^-[^=]*$/.test(args[i - 1] ?? '')));
}

/** The package script a call runs, or undefined: `npm run x`, `yarn x`, `yarn workspace web x`. */
function packageScripts(p: readonly string[]): readonly string[] {
  if (has('install i add ci remove rm uninstall update up upgrade view info why list ls outdated audit link unlink test t config cache init create login logout whoami pack', p[0])) return [];
  if (p[0] === 'workspace') return packageScripts(p.slice(2));
  if (p[0] === 'workspaces') return p.slice(1).filter((w) => !has('foreach run', w)).slice(0, 1);
  return [has('run run-script', p[0]) ? p[1] : p[0]].filter((w): w is string => !!w);
}
const SCRIPT_RUNNERS = /^(?:sh|bash|zsh|dash|ksh|node|python[\d.]*|ruby|perl|php|tsx|ts-node|deno|bun|ansible-playbook)$/;

function publishes(c: Cmd, h: Head, p: readonly string[], sh: Shell): boolean {
  const { bin, args } = h;
  if (args.includes('--dry-run') || args.includes('--dry')) return false;
  if (bin === 'git') return has('push send-email', p[0]) || (has('subtree lfs', p[0]) && p[1] === 'push') || (p[0] === 'svn' && p[1] === 'dcommit');
  if (has(PACKAGERS, bin)) return has('publish unpublish deprecate dist-tag', p[0]) || (p[0] === 'npm' && p[1] === 'publish') || packageScripts(p).some((w) => ships(binName(w))) || (bin === 'bun' && codeShips(codeOf(c, h)));
  if (has('rsync scp', bin)) return sendsAway(p.map((w) => expand(w, sh) ?? w));
  if (has('docker podman docker-compose', bin)) return p.slice(0, 2).includes('push') || args.includes('--push') || (has('stack service swarm', p[0]) && has('deploy create update scale rollback init join', p[1]));
  if (bin === 'dreamcontext') {
    // `--confirm` is the owner's yes to a change an app makes; here nobody of his said it.
    return (p[0] === 'builder' && has('ship install', p[1])) || (p[0] === 'automations' && p[1] === 'post') || (p[0] === 'apps' && (has('publish share', p[1]) || args.includes('--confirm')));
  }
  if (has('rclone s3cmd', bin)) return has('copy copyto sync move moveto put', p[0]) && (p[0] === 'put' || sendsAway(p.slice(1)));
  // What a playbook does stands on other machines; so does a lane, unless it only builds or tests.
  if (bin === 'ansible-playbook') return !args.some((a) => /^--(?:check|syntax-check|list-.*)$/.test(a));
  if (bin === 'fastlane') return p.length > 0 && !p.some((w) => partsOf(w).some((x) => has('test tests scan build gym lint match cert certs sigh screenshots snapshot lanes init env install', x)));
  if (args.some((a) => /^--upload-(?:app|package)$/.test(a))) return true;
  if (has('gem twine clasp pod dotnet', bin) && p.slice(0, 2).some((w) => has('push upload', w))) return true;
  if (has(WEB, bin)) return webWrites(h, p) && args.some((a) => SHIP_HOSTS.test(a));
  if (has(BARE_SHIPS, bin) || has('mail sendmail sftp', bin)) return true;
  const code = codeOf(c, h);
  if (code !== null) return codeShips(code);
  if ((bin === 'xcrun' && p[0] === 'simctl') || (bin === 'mix' && p[0] === 'release')) return false;
  if (has(TEXT_TOOLS, bin)) return false;
  // `./deploy.sh`, `node scripts/release.mjs`: a script by its name.
  if (ships(bin)) return true;
  if (SCRIPT_RUNNERS.test(bin)) return ships(binName(scriptOf(h)?.w ?? ''));
  return wordsOfTool(args, p).slice(0, bin === 'make' || bin === 'turbo' || bin === 'nx' ? p.length : 3).some((w) => !w.includes('/') && (ships(w) || w === 'submit')) || args.some((a, i) => /^--publish(?:$|=)/.test(a) && !/never/.test(a + (args[i + 1] ?? '')));
}

const codeShips = (code: string | null): boolean => code !== null && ((CODE_RUNS.test(code) && CODE_SHIPS.test(code)) || sendsTo(code, SHIP_HOSTS));

/** What the memory gate already knows as a paid generation or a payment tool (memory-detectors.ts). */
const paidCall = (tool: string, input: Record<string, unknown>): boolean => detect(tool, input)
  .some((r) => r.mode === 'refuse' && r.paths.some((x) => x === 'design/creative' || x === 'engineering/payments'));

function spends(c: Cmd, h: Head, p: readonly string[]): boolean {
  const { bin, args } = h;
  const code = codeOf(c, h);
  if (code !== null && (CODE_PAYS.test(code) || sendsTo(code, MONEY_HOSTS, REPORT))) return true;
  if (bin === 'dreamcontext') {
    if (!has('mk marketing', p[0]) || args.includes('--dry-run')) return false;
    return has('launch scale resume', p[1]) || (has('campaign adset ad', p[1]) && p[2] === 'create') || (p[1] === 'creative' && /^create/.test(p[2] ?? ''));
  }
  if (webWrites(h, p) && args.some((a) => MONEY_HOSTS.test(a) && !REPORT.test(a.split('?')[0]!))) return true;
  if (bin === 'stripe') return p.slice(0, 3).some((w) => has('create update cancel confirm capture pay refund finalize void post send reverse', partsOf(w)[0])) && p[0] !== 'samples';
  // These only name things; a paid address in a commit message or a search is no charge.
  if (has(TEXT_TOOLS, bin) || has('git gh', bin)) return false;
  const quoted = [bin, ...args].map((w) => (/[\s;&|()'"]/.test(w) ? `"${w.replace(/["\\]/g, ' ')}"` : w)).join(' ');
  return paidCall('Bash', { command: quoted });
}

// ─── Deleting: whose is it? ──────────────────────────────────────────────────

const inside = (p: string, root: string): boolean => p !== root && p.startsWith(root.endsWith(sep) ? root : root + sep);
/** The real place of a path: its nearest existing folder resolved, the rest as written. */
function landsAt(abs: string): string {
  let at = abs; let rest = '';
  for (;;) {
    try { return join(realPath(at), rest); } catch { /* not there */ }
    const up = dirname(at);
    if (up === at) return abs;
    rest = rest ? join(basename(at), rest) : basename(at); at = up;
  }
}
/** The nearest folder at or above `p` that holds a `.git`, or null. */
function repoOf(p: string): string | null {
  for (let at = p; ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return at;
    if (dirname(at) === at) return null;
  }
}
/** The linked worktree `cwd` stands in, or null: a project's own checkout is the owner's. */
function ownTree(cwd: string): string | null {
  const root = repoOf(landsAt(cwd));
  if (!root) return null;
  const mark = join(root, '.git');
  try { return statSync(mark).isFile() && /[\\/]worktrees[\\/]/.test(readFileSync(mark, 'utf-8')) ? root : null; } catch { return null; }
}
/** What a build writes again by itself: by its name inside its own repo, and git ignores it there. */
const BUILD_OUTPUT = 'dist build out node_modules coverage .next .turbo .vite .cache DerivedData __pycache__ .pytest_cache target';
function buildOutput(real: string): boolean {
  const repo = repoOf(dirname(real));
  if (!repo) return false;
  const rel = relative(repo, real);
  if (!rel.split(sep).some((s) => has(BUILD_OUTPUT, s))) return false;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  // The second form: a folder that is not there yet matches `dist/` only by something in it.
  return spawnSync('git', ['-C', repo, 'check-ignore', '--', rel, join(rel, '.any')], { env, timeout: 3000, stdio: 'ignore' }).status === 0;
}

/** The shell's place and variables as far as this one line tells them. */
interface Shell { cwd: string | null; vars: Map<string, string>; place: StepPlace; remote: boolean }
/** A word with its variables and `~` filled in, or null when this line does not say what it is. */
function expand(raw: string, sh: Shell): string | null {
  const home = sh.place.home ?? homedir();
  const tmp = (sh.place.env ?? process.env).TMPDIR ?? '';
  let told = true;
  const out = raw.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (_m, name: string) => {
    const v = sh.vars.get(name) ?? (sh.remote ? '' : name === 'HOME' ? home : name === 'PWD' ? sh.cwd ?? '' : name === 'TMPDIR' ? tmp : '');
    if (!v) told = false;
    return v;
  }).replace(/^~(?=\/|$)/, sh.remote ? '/~' : home);
  return told && !/[`$]/.test(out) ? out : null;
}

/** Is this path the job's own to clear: in a temp folder, inside the worktree it runs in, or build
 *  output? A place the line does not name is not known to be: its full path is. */
function ownToClear(raw: string, sh: Shell): boolean {
  const path = expand(raw, sh);
  if (path === null) return false;
  const lead = path.split(/[*?[{]/)[0]!;
  const glob = lead !== path;
  // A pattern that climbs out or starts somewhere else again names more than its lead.
  if (glob && /\.\.|[{,]\//.test(path.slice(lead.length))) return false;
  const fixed = glob ? lead.slice(0, lead.lastIndexOf('/') + 1) || './' : path;
  if (sh.remote) return /^\/tmp\/[^/]/.test(resolve('/', lead)) && isAbsolute(lead);
  if (!isAbsolute(fixed) && sh.cwd === null) return false;
  const abs = isAbsolute(fixed) ? resolve(fixed) : resolve(sh.cwd!, fixed);
  // The link itself goes, not what it points at: its folder says where that is.
  const real = glob ? join(landsAt(abs), `${lead.slice(lead.lastIndexOf('/') + 1)}*`) : join(landsAt(dirname(abs)), basename(abs));
  if (inTemp(real, sh)) return true;
  // Inside the worktree, never the worktree itself.
  const tree = ownTree(sh.place.cwd);
  return (tree !== null && inside(real, tree)) || buildOutput(real);
}
/** In a temp folder, never the whole of it (`/tmp`, `/tmp/*`: other jobs keep theirs there too). */
function inTemp(real: string, sh: Shell): boolean {
  const home = landsAt(sh.place.home ?? homedir());
  const temps = (sh.place.tmpRoots ?? ['/tmp', tmpdir(), (sh.place.env ?? process.env).TMPDIR ?? '']).filter((t) => isAbsolute(t)).map(landsAt)
    .filter((t) => t !== sep && t !== home && !inside(home, t));
  return temps.some((t) => inside(real, t) && real !== join(t, '*') && !temps.some((u) => u !== t && (real === u || inside(u, real))));
}

/** Is a file that is there now, and is not the job's own, written over whole? */
const lost = (raw: string, sh: Shell): boolean => {
  const path = expand(raw, sh);
  if (path === null || path.startsWith('/dev/') || ownToClear(raw, sh)) return false;
  return sh.remote || (sh.cwd === null && !isAbsolute(path)) || existsSync(resolve(sh.cwd ?? sep, path));
};
/** The file a line only empties (`> data.db`, `: > data.db`), or undefined. */
function emptied(c: Cmd): string | undefined {
  const rest = withoutRedirections(c.words);
  if (rest.length && !(rest.length === 1 && has(': true', rest[0])) && !(rest[0] === 'cat' && rest[1] === '/dev/null')) return undefined;
  const at = c.words.findIndex((w) => /^1?>(?!>|&)/.test(w));
  return at < 0 || c.from || c.fed !== undefined ? undefined : c.words[at]!.replace(/^1?>\|?/, '') || c.words[at + 1];
}

/** The folders a `find` walks, its own leading options passed over. */
function findRoots(args: readonly string[]): string[] {
  let i = 0;
  while (/^-(?:[HLP]|O\d|D)$/.test(args[i] ?? '')) i += args[i] === '-D' ? 2 : 1;
  const rest = args.slice(i);
  const end = rest.findIndex((a) => a.startsWith('-') || a === '!' || a === '(');
  const roots = end < 0 ? rest : rest.slice(0, end);
  return roots.length ? roots : ['.'];
}
/** What a list piped into `xargs rm` names, when the line shows it: a `find` in its own folders, an
 *  `echo` of paths; behind filters that only drop or order lines. */
function listIsOwn(reader: Cmd, sh: Shell): boolean {
  if (reader.group) return false;
  let at = reader.from;
  let h = at && headOf(at.words, known);
  while (at && h && has('grep egrep sort uniq head tail tac', h.bin) && at.from && !at.group) { at = at.from; h = headOf(at.words, known); }
  if (!at || !h) return false;
  if (h.bin === 'find') return findRoots(h.args).every((t) => ownToClear(`${t}/x`, sh));
  if (!has('echo printf', h.bin)) return false;
  const paths = h.args.join(' ').replace(/%s|\\[n0]/g, ' ').split(/\s+/).filter((w) => w && !w.startsWith('-'));
  return paths.length > 0 && paths.every((t) => ownToClear(t, sh));
}

/** Git's own steps that lose work nobody can get back: not a commit it still keeps. */
function gitLoses(h: Head, p: readonly string[], sh: Shell): boolean {
  const { args } = h;
  const at = optionValue(args, '-C', '--work-tree');
  const own = (path: string): boolean => ownToClear(join(at ?? '.', path), sh);
  const forced = args.some((a) => a === '--force' || a === '--discard-changes' || /^-[a-z]*f[a-z]*$/.test(a));
  if (p[0] === 'clean') return !args.some((a) => a === '--dry-run' || /^-[a-z]*n/.test(a)) && !(p.length > 1 ? p.slice(1) : ['x']).every(own);
  if (p[0] === 'reset') return args.includes('--hard') && !own('x');
  // A file put back drops what was not committed in it; `--staged` alone only takes it off the list.
  if (p[0] === 'restore') return !(args.includes('--staged') && !args.includes('--worktree')) && !own('x');
  if (has('checkout switch', p[0])) return (forced || (args.includes('--') && args.at(-1) !== '--') || p.slice(1).some((w) => w === '.' || w === ':/' || w === '*' || (p[0] === 'checkout' && /[./]/.test(w) && sh.cwd !== null && existsSync(resolve(sh.cwd, at ?? '.', w))))) && !own('x');
  if (p[0] === 'stash') return has('drop clear', p[1]);
  if ((p[0] === 'reflog' && has('expire delete', p[1])) || p[0] === 'filter-branch') return true;
  return p[0] === 'worktree' && p[1] === 'remove' && forced && !own(`${p[2] ?? '.'}/x`);
}

/** The statement options of a database client, a cluster of short ones included (`-Atc`). */
const STATEMENT = /^(?:-[A-Za-z]*[ceQq]|--(?:command|execute|eval|query|sql))$/;
/** Does this call delete from a database? null: it holds no statement at all. */
function sqlDeletes(c: Cmd, h: Head, p: readonly string[], sh: Shell): boolean | 'unseen' | null {
  const { bin, args } = h;
  const client = has(SQL_BINS, bin) || (has(REMOTE_TOOLS, bin) && p.some((w) => /(?:^|:)(?:shell|psql|mysql|execute|query|sql|connect)$/.test(w))) || (bin === 'prisma' && p[0] === 'db' && p[1] === 'execute');
  if (!client && (has(TEXT_TOOLS, bin) || has(WEB, bin) || has('git gh glab', bin) || has(PACKAGERS, bin))) return null;
  const fed = inputOf(c);
  const seen = args.map((a) => expand(a, sh) ?? a);
  const said = [...seen, fed ?? ''].join('\n');
  const gone = SQL_DELETES.test(said) || (has('mongosh mongo', bin) && MONGO_DELETES.test(said)) || (has('redis-cli bq', bin) && p.some(removes));
  if (!client) return gone && codeOf(c, h) === null ? true : null;
  const file = has(SQL_FILES, bin) && p[0] !== undefined && (p[0] === ':memory:' || ownToClear(p[0], sh));
  if (gone) return !file;
  // A file of statements, what another command prints, a variable the line does not fill in.
  const statements = [...args.flatMap((a, i) => (STATEMENT.test(args[i - 1] ?? '') ? [a] : /^--(?:command|execute|eval|query|sql)=/.test(a) ? [a.slice(a.indexOf('=') + 1)] : [])), ...(has(`${SQL_FILES} bq turso clickhouse`, bin) ? p.slice(1) : []), ...(fed ? [fed] : [])];
  const hidden = fed === null || statements.some((x) => /^\s*[$`]/.test(x) && expand(x, sh) === null) || args.some((a) => /^-[A-Za-z0-9]*f$|^--file(?:$|=)|^--stdin$|^-f./.test(a) || /^\\i\b|^\.read\b/.test(a));
  return hidden && !file ? 'unseen' : false;
}

/** Is every path a `rm` names on the line the job's own? The one judge of a deletion's targets, alone, under
 *  `xargs` or in a `find -exec`: only the placeholder by itself stands for the list, a path around it
 *  (`/srv/{}`) is a path of its own. */
function targetsOwn(args: readonly string[], listed: boolean, sh: Shell): boolean {
  const dashes = args.indexOf('--');
  return args.filter((a, i) => (dashes >= 0 && i > dashes) || !a.startsWith('-')).every((t) => (listed && /^(?:\{\}|\$[\d@*])$/.test(t)) || ownToClear(t, sh));
}
/** Does it delete real data? `unseen`: it may, and the line does not show what. */
function deletes(c: Cmd, h: Head, p: readonly string[], sh: Shell): boolean | 'unseen' {
  const { bin, args } = h;
  if (has(RM, bin)) {
    // Under `xargs` the list comes on top of what the line names.
    const listed = h.piped || c.piped === true;
    if (!targetsOwn(args, listed, sh)) return true;
    return listed && !listIsOwn(c.piped && c.outer ? c.outer : c, sh) ? 'unseen' : false;
  }
  if (bin === 'find') return args.includes('-delete') && findRoots(args).some((t) => !ownToClear(`${t}/x`, sh));
  if (bin === 'git') return gitLoses(h, p, sh);
  if (bin === 'dreamcontext') {
    if (p[0] === 'apps' && args.includes('--confirm')) return p.slice(1).some((w) => /(?:^|[-_:])(?:deletes?|remove|purge|drop)(?:$|[-_:])/i.test(w));
    return !has(OWN_HOUSEKEEPING, p[0]) && p.slice(1, 3).some((w) => /^(?:deletes?|remove|purge)$/.test(w));
  }
  const sql = sqlDeletes(c, h, p, sh);
  if (sql !== null && (sql || has(SQL_BINS, bin))) return sql;
  if (bin === 'dropdb' || (bin === 'crontab' && args.includes('-r')) || (bin === 'pg_restore' && args.some((a) => a === '--clean' || /^-[a-zA-Z]*c$/.test(a)))) return true;
  if (bin === 'mv') return /^\/dev\/null$|\/\.Trash(?:\/|$)/.test(p.at(-1) ?? '') && p.slice(0, -1).some((t) => !ownToClear(t, sh));
  if (/^(?:mkfs|newfs)/.test(bin) || (bin === 'diskutil' && /^(?:erase|zero|secureErase|partition|reformat)/i.test(p[0] ?? ''))) return true;
  if (bin === 'dd') return args.some((a) => a.startsWith('of=') && !/^of=\/dev\/(?:null|stdout)$/.test(a) && lost(a.slice(3), sh));
  if (bin === 'truncate') return p.slice(-1).some((t) => !ownToClear(t, sh));
  if (bin === 'rsync') return args.some((a) => a.startsWith('--delete') || a === '--del') && (sendsAway(p) || !ownToClear(`${p[1] ?? '.'}/x`, sh));
  if (has('docker podman docker-compose', bin)) return (p[0] === 'volume' && has('rm prune', p[1])) || (has('stack service', p[0]) && p[1] === 'rm') || args.includes('--volumes') || (p.includes('down') && args.includes('-v'));
  if (has(REMOTE_TOOLS, bin)) return remoteTool(h, p) === 'delete';
  if (has(WEB, bin)) {
    return webMethod(h, p) === 'DELETE' && !args.some((a) => /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/.test(a));
  }
  const code = codeOf(c, h);
  if (has(PACKAGERS, bin) && code === null) return packageScripts(p).some((w) => DB_WIPES.test(binName(w)));
  if (code !== null) return codeDeletes(bin, code, sh);
  if (has(TEXT_TOOLS, bin) || has(PACKAGE_TOOLS, bin) || (bin === 'xcrun' && p[0] === 'simctl')) return false;
  // `python manage.py flush`, and any tool told to delete.
  if (SCRIPT_RUNNERS.test(bin)) return DB_WIPES.test(binName(scriptOf(h)?.w ?? '')) || (/manage\.py$/.test(p[0] ?? '') && has('flush reset_db', p[1])) || (/^(?:artisan|console)$/.test(binName(p[0] ?? '')) && DB_WIPES.test(p[1] ?? ''));
  return wordsOfTool(args, p).slice(0, 3).some((w) => removes(w) || DB_WIPES.test(w)) || (p[0] === 'migrate' && p[1] === 'reset') || (bin === 'alembic' && p[0] === 'downgrade') || args.some((a) => DELETE_FLAG.test(a));
}
/** Code on the line that deletes: its own when every path it names is, else a step. */
function codeDeletes(bin: string, code: string, sh: Shell): boolean {
  if (bin === 'osascript') return /\b(?:delete|empty (?:the )?trash)\b/i.test(code);
  if (SQL_DELETES.test(code)) return true;
  if (!CODE_DELETES.test(code)) return false;
  const paths = [...code.matchAll(/(["'`])((?:\/|~\/|\.{1,2}\/)[^"'`\n]*)\1/g)].map((m) => m[2]!);
  return !(paths.length > 0 && paths.every((t) => ownToClear(t, sh))) && !/\bmkdtemp|\btempfile\b/.test(code);
}

// ─── MCP tools ───────────────────────────────────────────────────────────────

/** A name with no verb that says it only reports. */
const MCP_REPORTS = 'insights performance summary report reports stats metrics analytics history breakdown overview';
const MCP_READS = 'list get read search fetch find lookup view query describe retrieve check status show preview validate count export download';
const MCP_WRITES = 'create update set add send post make start run generate edit change execute apply';
const MCP_DELETES = 'reset delete deletes trash remove purge erase destroy unpublish drop truncate wipe';
const MCP_MONEY = 'pay payment payments payout charge refund purchase buy checkout order subscribe subscription invoice transfer budget budgets bid topup';
const MCP_ADS = 'campaign campaigns adset adsets adgroup ad ads';
const MCP_PUBLISHES = 'publish deploy promote release share invite broadcast forward merge push';
const MCP_MEDIA = 'image images video videos audio speech music voice sfx';
/** Input fields that hold a statement, a shell line, or the name of the tool really called. */
const SQL_FIELD = 'sql query queries statement statements migration script code';
const SHELL_FIELD = /^(?:command|cmd|shell_command)$/i;
const TOOL_FIELD = /^(?:tool|tool_?name|tool_?slug|method|operation)$/i;

const wordsOf = (s: string): string[] => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** Every text of the input with the field it stands under. */
function* texts(v: unknown, field = '', depth = 0): Generator<[string, string]> {
  if (typeof v === 'string') yield [field, v];
  else if (v && typeof v === 'object' && depth < 6) for (const [k, x] of Object.entries(v)) yield* texts(x, Array.isArray(v) ? field : k, depth + 1);
}
function mcpNames(name: string, tool: string): StepKind | null {
  const own = wordsOf(name);
  const any = (list: string): boolean => own.some((w) => has(list, w));
  const first = own.find((w) => has(`${MCP_READS} ${MCP_WRITES} ${MCP_DELETES} ${MCP_PUBLISHES}`, w));
  if (has(MCP_READS, first) || (first === undefined && any(MCP_REPORTS))) return null;
  if (any(MCP_DELETES)) return 'delete';
  if (any(MCP_MONEY) || (any(MCP_ADS) && own.length > 1) || (own.includes('generate') && any(MCP_MEDIA)) || paidCall(tool, {})) return 'spend';
  return any(MCP_PUBLISHES) || outwardActions(tool, {}).length > 0 ? 'publish' : null;
}
function mcpStep(tool: string, input: Record<string, unknown>, place: StepPlace): StepKind | null {
  // A browser's own moves (drop, forward) are none of these; what a click does is not read.
  if (/^mcp__[^_]*(?:playwright|browser|chrome)/i.test(tool)) return null;
  const named = mcpNames(tool.split('__').slice(2).join('__') || tool, tool);
  if (named) return named;
  for (const [field, text] of texts(input)) {
    if (wordsOf(field).some((w) => has(SQL_FIELD, w)) && SQL_DELETES.test(text)) return 'delete';
    const kind = SHELL_FIELD.test(field) ? ownerSteps('Bash', { command: text }, place)[0]?.kind : TOOL_FIELD.test(field) && text.length <= 100 ? mcpNames(text, text) : null;
    if (kind) return kind;
  }
  return null;
}

/** The call a yes covers: the tool, its input in short to read on a card, and a mark of the whole
 *  input, so another amount or recipient asks again. No sign a step card refuses. */
function mcpRun(tool: string, input: Record<string, unknown>): string {
  const ordered = (v: unknown): unknown => (Array.isArray(v) ? v.map(ordered) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, ordered(x)])) : v);
  const whole = JSON.stringify(ordered(input));
  if (whole === '{}') return tool;
  const mark = markOf(whole);
  const short = (v: unknown): string => plain(typeof v === 'string' ? v : JSON.stringify(v) ?? '', 60);
  const shown = Object.entries(ordered(input) as Record<string, unknown>).map(([k, v]) => `${short(k)}=${short(v)}`).join(', ');
  const room = MAX_OUTWARD - tool.length - mark.length - 3;
  return `${tool} ${shown.length > room ? `${shown.slice(0, Math.max(0, room - 1))}…` : shown} ${mark}`;
}

// ─── The two questions the gate asks ─────────────────────────────────────────

/** The command as a yes covers it, in the one form that is shown, granted and compared: its words, what
 *  it is fed (a pipe, a file, a text), and the line that runs it somewhere else or on a list. */
function runOf(c: Cmd, h: Head | null): string {
  if (c.outer) return runOf(c.outer, null);
  const line = h && !h.remote && !h.piped ? say([h.bin, ...h.args]) : say(withoutRedirections(c.words));
  const file = inputFile(c);
  const text = c.fed ?? (c.words.some((w) => w.startsWith('<<<')) ? inputOf(c) ?? '' : undefined);
  const fed = file !== undefined ? ` < ${quoted(file)}` : text === undefined ? '' : ` <<< "${plain(text, 120)}"${plain(text, 120) === text.trim() ? '' : ` ${markOf(text)}`}`;
  const source = c.group ? `( ${c.group.map((g) => runOf(g, headOf(g.words, known))).join(' ; ')} ) | ` : c.from ? `${runOf(c.from, headOf(c.from.words, known))} | ` : '';
  return `${source}${line}${fed}`;
}

/** The commands a `find … -exec` runs, as commands of their own. */
function execOf(c: Cmd, h: Head): Cmd[] {
  if (h.bin !== 'find') return [];
  const out: Cmd[] = [];
  h.args.forEach((a, i) => {
    if (!/^-(?:exec|ok)(?:dir)?$/.test(a)) return;
    const rest = h.args.slice(i + 1);
    const end = rest.findIndex((w) => w === ';' || w === '+');
    out.push(...commandsOf(say(end < 0 ? rest : rest.slice(0, end)), `${c.scope}/exec`).map((x) => ({ ...x, outer: c })));
  });
  return out;
}

/** What in this call spends, publishes or deletes, in order; [] for ordinary work. */
export function ownerSteps(tool: string, input: Record<string, unknown>, place: StepPlace): OwnerStep[] {
  if (tool.startsWith('mcp__')) { const kind = mcpStep(tool, input, place); return kind ? [{ kind, run: mcpRun(tool, input) }] : []; }
  if (tool !== 'Bash' || typeof input.command !== 'string') return [];
  const out: OwnerStep[] = [];
  const vars = new Map<string, string>();
  const stack: (string | null)[] = [];
  /** Where each subshell stands: it starts where its parent is, and its `cd` ends with it. */
  const places = new Map<string, string | null>([['0', place.cwd]]);
  const placeOf = (scope: string): string | null => {
    if (!places.has(scope)) places.set(scope, placeOf(scope.slice(0, scope.lastIndexOf('/'))));
    return places.get(scope)!;
  };
  const read = (c: Cmd): void => {
    const h = headOf(c.words, known);
    const remote = isRemote(c) || h?.remote === true;
    const sh: Shell = { cwd: remote ? null : placeOf(c.scope), vars, place, remote };
    for (const w of c.words) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(w);
      if (!m) break;
      // `X=$(mktemp -d)` is a fresh temp folder; any other value counts only when the line says it.
      vars.set(m[1]!, /^\$\(mktemp\b[^)]*\)$/.test(m[2]!) ? join(place.tmpRoots?.[0] ?? tmpdir(), 'mktemp', 'made') : expand(m[2]!, sh) ?? '');
    }
    const empty = emptied(c);
    if (empty && lost(empty, sh)) out.push({ kind: 'delete', run: say(c.words) });
    if (!h) return;
    if (h.bin === 'popd') { places.set(c.scope, stack.pop() ?? null); return; }
    if (h.bin === 'cd' || h.bin === 'pushd') {
      if (h.bin === 'pushd') stack.push(sh.cwd);
      const to = h.args.includes('-') ? null : expand(h.args.find((a) => !a.startsWith('-')) ?? '~', sh);
      places.set(c.scope, to === null || (!isAbsolute(to) && sh.cwd === null) ? null : resolve(sh.cwd ?? sep, to));
      return;
    }
    const run = runOf(c, h);
    const inner = execOf(c, h);
    for (const x of inner) {
      const xh = headOf(x.words, known);
      if (xh && has(RM, xh.bin)) { if (findRoots(h.args).some((t) => !ownToClear(`${t}/x`, sh)) || !targetsOwn(xh.args, true, sh)) out.push({ kind: 'delete', run }); } else read(x);
    }
    const p = positionals(h.bin, h.args);
    const gone = deletes(c, h, p, sh);
    const kind: StepKind | null = gone ? 'delete' : spends(c, h, p) ? 'spend' : (has(REMOTE_TOOLS, h.bin) ? remoteTool(h, p) : publishes(c, h, p, sh) ? 'publish' : null);
    if (kind) out.push({ kind, run, ...(gone === 'unseen' ? { unseen: true as const } : {}) });
  };
  commandsOf(input.command).forEach(read);
  return out;
}

/** The words of his message that name a kind of step, when it (not a card) is what granted it. */
const NAMES: Readonly<Record<StepKind, RegExp>> = {
  publish: /push|publish|deploy|release|merge|\bpr\b|pull request|yay[iı]n|canl[iı]|g[oö]nder|birle[sş]/i,
  spend: /\bpay|spend|\bbuy|budget|harca|[oö]deme|sat[iı]n|b[uü]t[cç]e/i,
  delete: /delete|remove|\bsil|kald[iı]r/i,
};
/** Did the owner approve this step for this job? A card or a rule: exactly the command it showed.
 *  A message of his that named the step in words: that kind of step, never a force or a push onto main. */
export function stepCovered(s: OwnerStep, granted: GrantedStep | null): boolean {
  if (!granted) return false;
  const shown = (c: Cmd): string => { const h = headOf(c.words, known); return emptied(c) ? say(c.words) : h ? runOf(c, h) : ''; };
  if (granted.step.trim().replace(/\s+/g, ' ') === s.run || commandsOf(granted.step).some((c) => shown(c) === s.run)) return true;
  // Under his own words the kind is enough, never for a step whose input the line does not show.
  return !granted.exact && !s.unseen && NAMES[s.kind].test(granted.step) && cardCovers(s.run).ok;
}

const WHAT: Readonly<Record<StepKind, string>> = { spend: 'spends money', publish: 'publishes or sends something out', delete: 'deletes real data' };
/** The refusal: what was stopped, and the way on that works for this step. */
export function ownerStepRefusal(s: OwnerStep, child: boolean): string {
  const run = s.run.length > MAX_OUTWARD ? `${s.run.slice(0, MAX_OUTWARD - 1)}…` : s.run;
  const card = s.run.length <= MAX_OUTWARD && cardCovers(s.run).ok;
  const how = child
    ? 'Finish everything else, then put this exact command and why it is needed in your report: the Super Agent asks the owner and starts it with his yes.'
    : card
      ? `Ask the owner at this point: \`dreamcontext super ask --approve '${run.replace(/'/g, "'\\''")}'\`, a first option that approves it, and what it changes on the card. After his yes a child runs exactly it: \`dreamcontext super delegate --outward '<the same command>' --card <item>\`. No step cards on this Mac: ask him in words, and his own message that names the step grants it (\`--outward "<step>" --origin <ref>\`).`
      : 'A step card cannot hold this one (a force, the main branch, a variable, a brace, or too long): write it without that and ask with `dreamcontext super ask --approve`, or leave the owner a run card with the exact command; he runs it himself.';
  const seen = s.unseen ? ' The line does not show what it takes away: if it only reads, or the files are your own, write the statement or the paths in the command itself.' : '';
  const own = s.kind === 'delete' ? '; your temp files, the worktree you run in and build output are yours to delete (name them by their full path)' : '';
  return `Not run: \`${run}\` ${s.unseen ? 'may delete real data' : WHAT[s.kind]}, and this job was asked for by somebody else, so only the owner decides it.${seen} ${how} Never do it another way (a script, another tool). Reading, answering, files and the rest of the work stay open${own}.`;
}
