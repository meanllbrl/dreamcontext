/**
 * A shell line as the simple commands it runs (izin-varsayilan, owner-step.ts). It reads what the line
 * itself shows: quotes, `$(…)`, subshells, pipes, a heredoc or an echo fed to the next command,
 * `sh -c`, and the words that only run another tool (`npx x@latest`, `docker exec db`, `xargs`, `ssh`).
 * Pure: no file is read.
 */

export const has = (list: string, w: string | undefined): boolean => w !== undefined && w !== '' && list.split(' ').includes(w);
export const binName = (w: string): string => w.slice(w.lastIndexOf('/') + 1).toLowerCase();

/** One simple command. `scope`: the subshell it runs in (a `cd` there ends with it); `fed`: its
 *  heredoc's text; `from`: the command piped into it, `group`: all of them when a `( … )`, a `{ … }` or a loop is; `piped`: an `xargs` around it fills it in;
 *  `outer`: the `ssh`, `docker exec` or `xargs` command it stands in, which says where or on what it runs. */
export interface Cmd { words: string[]; scope: string; fed?: string; from?: Cmd; group?: Cmd[]; piped?: true; outer?: Cmd }
/** In the scope of what runs in a container or on another machine: no path there is this Mac's. */
const REMOTE = 'remote';
export const isRemote = (c: Cmd): boolean => c.scope.includes(REMOTE);

const HEREDOC = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1([^\n]*)\n([\s\S]*?\n)??[ \t]*\2[ \t]*(?=\n|$|\))/g;
/** `live`: the shell runs the `$(…)` in this heredoc (its mark had no quotes). */
interface Reading { bodies: { text: string; live: boolean }[]; scopes: number }

/** Every simple command of a line, in the order it runs; what `$(…)`, backticks, `sh -c "…"`, an
 *  `eval` and a script fed to a shell run is read as commands too. */
export function commandsOf(line: string, scope = '0', depth = 0, r: Reading = { bodies: [], scopes: 0 }): Cmd[] {
  if (depth > 5) return [];
  const text = (depth ? line : line.replace(/\u0001/g, '')).replace(HEREDOC, (_m, quote: string, _name, rest: string, body: string | undefined) => `\u0001${r.bodies.push({ text: body ?? '', live: !quote }) - 1}\u0001${rest}`);
  const out: Cmd[] = [];
  const scopes = [scope];
  const fresh = (): string => `${scopes[scopes.length - 1]}/${(r.scopes += 1)}`;
  let words: string[] = [];
  let word: string | null = null;
  let fed: string | undefined;
  let from: Cmd | undefined;
  let group: Cmd[] | undefined;
  /** Where each open subshell and each open `{` or loop starts in `out`; the commands of the one just closed. */
  const subshells: number[] = [];
  const blocks: number[] = [];
  let closed: Cmd[] | undefined;
  const endWord = (): void => { if (word !== null) words.push(word); word = null; };
  const endCommand = (pipe = false): void => {
    endWord();
    const cmd: Cmd | null = words.length ? { words, scope: scopes[scopes.length - 1]!, ...(fed !== undefined ? { fed } : {}), ...(from ? { from } : {}), ...(group ? { group } : {}) } : null;
    if (cmd) {
      const at = words[0] === 'do' || words[0] === 'then' || words[0] === 'else' ? 1 : 0;
      if (has('{ for while until if case', words[at])) blocks.push(out.length);
      out.push(cmd);
      closed = has('} done fi esac', words[0]) ? out.slice(blocks.pop() ?? 0) : undefined;
    }
    if (pipe) { from = cmd ?? out[out.length - 1]; group = closed && closed.length > 1 ? closed : undefined; } else if (cmd) { from = undefined; group = undefined; }
    words = []; fed = undefined;
  };
  /** Reads the commands from `at` to the closing mark, and returns where that stands. */
  const nested = (at: number, close: string, src: string): number => {
    let level = 1; let i = at;
    for (; i < src.length; i++) {
      if (close === ')' && src[i] === '(') level += 1;
      if (src[i] === close && --level === 0) break;
    }
    out.push(...commandsOf(src.slice(at, i), fresh(), depth + 1, r));
    return i;
  };
  /** A substitution starting at `i`: the index of its last character, or -1. */
  const substitution = (i: number, src = text): number => (src[i] === '$' && src[i + 1] === '(' ? nested(i + 2, ')', src) : src[i] === '`' ? nested(i + 1, '`', src) : -1);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\u0001') {
      const end = text.indexOf('\u0001', i + 1);
      const body = r.bodies[Number(text.slice(i + 1, end))];
      fed = body?.text ?? '';
      if (body?.live) for (let j = 0; j < body.text.length; j++) j = Math.max(j, substitution(j, body.text));
      i = end; continue;
    }
    const sub = substitution(i);
    if (sub >= 0) { word = (word ?? '') + text.slice(i, sub + 1); i = sub; continue; }
    if (ch === '\\') { if (text[i + 1] !== '\n') word = (word ?? '') + (text[i + 1] ?? ''); i += 1; continue; }
    if (ch === "'") { const end = text.indexOf("'", i + 1); const to = end < 0 ? text.length : end; word = (word ?? '') + text.slice(i + 1, to); i = to; continue; }
    if (ch === '"') {
      word ??= '';
      for (i += 1; i < text.length && text[i] !== '"'; i++) {
        const inner = substitution(i);
        if (inner >= 0) { word += text.slice(i, inner + 1); i = inner; continue; }
        if (text[i] === '\\') i += 1;
        word += text[i] ?? '';
      }
      continue;
    }
    if (ch === '#' && word === null) { while (i + 1 < text.length && text[i + 1] !== '\n') i += 1; continue; }
    if (/[;&|\n()]/.test(ch)) {
      // `2>&1` and `>|` are redirections, no end of a command; `a=(x y)` is a list, not a subshell.
      if ((ch === '&' || ch === '|') && /[<>]$/.test(word ?? '')) { word += ch; continue; }
      if (ch === '&' && text[i + 1] === '>') { endWord(); word = '&'; continue; }
      if (ch === '(' && word?.endsWith('=')) { const end = text.indexOf(')', i); i = end < 0 ? text.length : end; continue; }
      const pipe = ch === '|' && text[i + 1] !== '|';
      endCommand(pipe);
      if (ch === '(') { scopes.push(fresh()); subshells.push(out.length); }
      if (ch === ')' && scopes.length > 1) { scopes.pop(); closed = out.slice(subshells.pop() ?? 0); }
      if (ch === '|' && text[i + 1] === '|') i += 1;
      if (pipe && text[i + 1] === '&') i += 1;
      continue;
    }
    if (/\s/.test(ch)) { endWord(); continue; }
    word = (word ?? '') + ch;
  }
  endCommand();
  return out.flatMap((c) => runsInside(c, depth, r) ?? [c]);
}

// ─── The tool a command runs ─────────────────────────────────────────────────

/** Words that run the next one as the command, and the options of each that take a value. */
const RUNNERS: Readonly<Record<string, string>> = {
  sudo: '-u -g -h -p -C', doas: '-u', command: '', exec: '-a', env: '-u -C', time: '', nohup: '', nice: '-n', caffeinate: '-t -w', stdbuf: '-i -o -e', setsid: '',
  xargs: '-n -P -I -L -s -d -E -a -J -R --max-args --max-procs --delimiter --arg-file', parallel: '-j -a --jobs', npx: '-p --package', bunx: '-p --package', uvx: '--from --with',
  'cross-env': '', 'cross-env-shell': '',
  then: '', do: '', else: '', if: '', elif: '', while: '', until: '', '!': '', '{': '',
};
/** Tools that run another one: the word of theirs it comes after (none: at once), how many names stand
 *  before it (a container, a profile), and their options that take a value. */
const DOCKER = { after: 'run exec', names: 1, takes: '-e --env -w --workdir -u --user --env-file -v --volume -p --publish --name --network --net --entrypoint -m --memory --cpus --platform --mount --label -l --add-host -h --hostname --index --gpus --shm-size --tmpfs --pull --restart --log-driver --ulimit --cap-add --cap-drop --security-opt --device --ip --link --volumes-from' };
const PY = { after: 'run', names: 0, takes: '--with --python -p --extra --group --env-file --project --directory --package --only-group --index --with-requirements -C --spec' };
const ENV_RUN = { after: 'run exec', names: 0, takes: '-p --project -c --config --env --path --token --env-file --projectId -f -e --environment --account' };
const WRAPS: Readonly<Record<string, { after: string; names: number; takes: string }>> = {
  docker: DOCKER, podman: DOCKER, 'docker-compose': DOCKER, kubectl: { after: 'exec', names: 1, takes: '-n --namespace --context --kubeconfig -c --container' },
  uv: PY, poetry: PY, pdm: PY, rye: PY, pipx: PY, bundle: { after: 'exec', names: 0, takes: '--gemfile' }, mise: { after: 'exec x', names: 0, takes: '-C --cd -E --env' }, asdf: { after: 'exec', names: 0, takes: '' },
  direnv: { after: 'exec', names: 1, takes: '' }, 'aws-vault': { after: 'exec', names: 1, takes: '-d --duration --region' }, chamber: { after: 'exec', names: 1, takes: '' },
  doppler: ENV_RUN, op: ENV_RUN, infisical: ENV_RUN, dotenvx: ENV_RUN, railway: { after: 'run', names: 0, takes: '-s --service -e --environment -p --project' }, dotenv: { after: '', names: 0, takes: '-e -c -p -v' }, corepack: { after: '', names: 0, takes: '' },
};
/** What these run runs in a container or on another machine. */
const ELSEWHERE = 'docker podman kubectl docker-compose ssh';
/** Where in a wrapper's words the command it runs starts, or -1. */
function handsOn(bin: string, args: readonly string[]): number {
  const w = WRAPS[bin]!;
  let i = 0;
  if (w.after) { const verb = placed(bin, args).slice(0, 2).find((x) => has(w.after, x.w)); if (!verb) return -1; i = verb.at + 1; }
  for (let names = w.names; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') return i + 1 < args.length ? i + 1 : -1;
    if (a.startsWith('-') && a !== '-') { if (has(w.takes, a)) i += 1; } else if (names > 0) names -= 1; else return i;
  }
  return -1;
}
/** Tools whose words are text, files or tests, never an order to ship or delete. */
export const TEXT_TOOLS = 'echo printf grep egrep rg ag cat bat less more vim vi nano emacs chmod chown stat file du df shasum diff comm sed awk head tail ls eza tree find man which type whereis test [ [[ mkdir touch cp mv ln code open jq yq wc sort uniq cut tr tee read export local declare set unset source . return exit printenv vitest jest mocha ava pytest playwright cypress tsc eslint prettier biome ruff go tar zip unzip say pbcopy sleep wait kill for case in claude codex agy gemini';
/** What runs a script file or code. */
export const INTERPRETER = /^(?:python[\d.]*|node|deno|bun|ruby|perl|php|osascript|tsx|ts-node)$/;
const PACKAGERS = 'npm pnpm yarn bun';
const SHELLS = 'sh bash zsh dash ksh';
/** A package's name → the tool it installs. */
const PACKAGE_TOOL: Readonly<Record<string, string>> = { rimraf: 'rm', 'del-cli': 'rm', 'aws-cdk': 'cdk', '@changesets/cli': 'changeset', '@aws-amplify/backend-cli': 'amplify' };

/** The tool a command word names: its folder, `@version` and package dressing taken off. */
export function toolName(w: string): string {
  const raw = w.toLowerCase();
  const pkg = /^(@[\w.-]+\/[\w.-]+)(?:@.*)?$/.exec(raw)?.[1];
  const name = pkg ?? binName(raw).replace(/(?<=.)@[^/]*$/, '');
  if (PACKAGE_TOOL[name]) return PACKAGE_TOOL[name]!;
  const bare = pkg ? (/\/(?:cli|vsce)$/.test(pkg) ? (pkg.endsWith('vsce') ? 'vsce' : pkg.slice(1, pkg.indexOf('/'))) : pkg.slice(pkg.indexOf('/') + 1)) : name;
  return has('redis-cli', bare) ? bare : bare.replace(/(?<=.)-(?:cli|tools)$/, '');
}

/** Options that name a place or a file for any tool: the next word is their value, never a verb. */
const NAMES_PLACE = '--profile --region --context --kube-context --subscription --stack --stage --env --environment --project --service --namespace --org --team --scope --account --cwd --filter --config --local-config --access-token --api-token';
/** Global options that take the next word, so the subcommand is found behind them. */
const TAKES_VALUE: Readonly<Record<string, string>> = {
  git: '-C -c --git-dir --work-tree --namespace', npm: '-w --workspace --prefix --registry --tag --otp --access', pnpm: '-C --dir -F --filter --registry --tag',
  yarn: '--cwd', bun: '--cwd', gh: '-R --repo', firebase: '-P --project --token --only -c --config', vercel: '-S --token -t -T -A -Q --global-config -e -b --build-env -m --meta --regions --target --name -n --archive', gcloud: '--project --account', aws: '--profile --region --endpoint-url --output --query --ca-bundle --color',
  docker: '-H --host -c --context -f --file -p --project-name --env-file --profile --project-directory', kubectl: '-n --namespace --context --kubeconfig -c --container', fly: '-a --app -c --config', flyctl: '-a --app -c --config', wrangler: '-c --config -e --env', supabase: '--workdir', heroku: '-a --app -r --remote', turso: '--config-path', helm: '-n --kubeconfig --registry-config --repository-config', pulumi: '-s -C --color', cdk: '-a --app -c -o --output -r --role-arn', serverless: '-s -r -c', sls: '-s -r -c', railway: '-e -s -p', doctl: '-t -u -c -o --output', az: '-o --output --query', netlify: '--auth --site', neonctl: '--project-id --api-key', render: '-o --output', eas: '-e -p --platform',
  rsync: '-e --rsh --exclude --include --filter --exclude-from --include-from --files-from --port --password-file --chown --chmod --log-file --backup-dir --partial-dir --temp-dir --bwlimit --timeout', scp: '-P -i -o -F -l -c -J -S', ssh: '-p -i -l -o -F -J -L -R -D',
};
/** The words that are no option, each with where it stands. */
function placed(bin: string, args: readonly string[]): { w: string; at: number }[] {
  const out: { w: string; at: number }[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('-') && a !== '-') { if (!a.includes('=') && has(`${NAMES_PLACE} ${TAKES_VALUE[bin] ?? ''}`, a)) i += 1; continue; }
    out.push({ w: a, at: i });
  }
  return out;
}
export const positionals = (bin: string, args: readonly string[]): string[] => placed(bin, args).map((p) => p.w);

/** Redirections taken out: they are no operand, and `git push 2>&1` is the same push. */
export function withoutRedirections(words: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (/^(?:\d*|&)(?:<{1,3}|>{1,2})[&|]?$/.test(words[i]!)) { i += 1; continue; }
    if (/^(?:\d*|&)[<>]/.test(words[i]!)) continue;
    out.push(words[i]!);
  }
  return out;
}

/** The tool a command runs and what follows it. `known`: the tools the reader has rules for (a tool
 *  pnpm runs by its bare name, not a script). `piped`: its operands come from the input (`xargs`);
 *  `remote`: it runs in a container or on another machine. */
export interface Head { bin: string; args: string[]; piped: boolean; remote: boolean }
export function headOf(all: readonly string[], known: (tool: string) => boolean): Head | null {
  const words = withoutRedirections(all);
  let i = 0; let piped = false; let remote = false;
  /** Past the options at `i`, those that take a value with it. */
  const skip = (takes: string): void => { while (words[i]?.startsWith('-')) { const o = words[i]!; i += 1; if (o === '--') return; if (has(takes, o)) i += 1; } };
  for (;;) {
    const w = words[i];
    if (w === undefined) return null;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i += 1; continue; }
    const bin = binName(w);
    if (Object.hasOwn(RUNNERS, bin)) { if (bin === 'xargs' || bin === 'parallel') piped = true; i += 1; skip(RUNNERS[bin]!); continue; }
    if (has('timeout gtimeout', bin)) { i += 1; skip('-s -k'); i += 1; continue; }
    const args = words.slice(i + 1);
    const p = placed(bin, args);
    // `python -m twine upload` is twine.
    if (/^python[\d.]*$/.test(bin) && args[0] === '-m' && args[1] && known(toolName(args[1]))) { i += 2; continue; }
    // `dreamcontext builder heavy … -- <the command>` runs what stands after the dashes.
    if (bin === 'dreamcontext' && p[0]?.w === 'builder' && p[1]?.w === 'heavy' && args.includes('--')) { i += args.indexOf('--') + 2; continue; }
    if (has(PACKAGERS, bin)) {
      if (has('exec x dlx', p[0]?.w)) { i += p[0]!.at + 2; skip('-p --package -c --call'); continue; }
      // pnpm, yarn and bun run an installed tool by its bare name.
      const own = bin === 'npm' ? undefined : has('run', p[0]?.w) ? p[1] : p[0];
      if (own && !has(`${PACKAGERS} rm unlink`, own.w) && known(toolName(own.w))) { i += own.at + 1; continue; }
    } else if (Object.hasOwn(WRAPS, toolName(w))) {
      const next = handsOn(toolName(w), args);
      // `uv run -` reads its code on the input.
      if (next >= 0 && args[next] === '-') return { bin: 'python', args: ['-'], piped, remote };
      if (next >= 0) { if (has(ELSEWHERE, bin)) remote = true; i += next + 1; continue; }
    } else if (!known(toolName(w)) && !has(`${TEXT_TOOLS} ${SHELLS} dreamcontext`, toolName(w)) && !INTERPRETER.test(bin)) {
      // A tool this file does not know that runs another: what stands behind its `--`, or the tool
      // it names after `exec` or `run` (`with-env -- npm …`, `nvm exec 20 npm …`).
      const dashes = args.indexOf('--');
      const at = dashes >= 0 && dashes + 1 < args.length ? dashes + 1 : p.slice(0, 2).some((x) => has('exec run x', x.w)) ? args.findIndex((a, k) => k > 0 && known(toolName(a))) : -1;
      if (at >= 0) { i += at + 1; continue; }
    }
    return { bin: toolName(w), args, piped, remote };
  }
}

// ─── What a shell, an eval or an interpreter is given ────────────────────────

/** The file a command reads on its input (`< a.sql`), as the line names it. */
export function inputFile(c: Cmd): string | undefined {
  const at = c.words.findIndex((w) => /^0?<(?!<)/.test(w));
  return at < 0 ? undefined : c.words[at]!.replace(/^0?</, '') || c.words[at + 1] || '';
}
/** The text a command reads on its input: known, null (it reads something the line does not show), or
 *  undefined (it reads nothing). */
export function inputOf(c: Cmd): string | null | undefined {
  if (c.fed !== undefined) return c.fed;
  const here = c.words.findIndex((w) => w.startsWith('<<<'));
  if (here >= 0) return c.words[here]!.slice(3) || c.words[here + 1] || '';
  if (inputFile(c) !== undefined) return null;
  if (!c.from) return undefined;
  if (c.group) {
    // What the group prints is what each of its commands does; one the line does not show hides all.
    const said = c.group.map((g) => { const h = headOf(g.words, () => false); return !h || has('} done fi esac cd', h.bin) ? '' : has('echo printf', h.bin) ? h.args.join(' ') : h.bin === 'cat' && g.fed !== undefined ? g.fed : null; });
    return said.includes(null) ? null : said.join('\n');
  }
  const h = headOf(c.from.words, () => false);
  if (h && has('echo printf', h.bin)) return h.args.join(' ');
  return h?.bin === 'cat' && !h.args.some((a) => a !== '-' && !a.startsWith('-')) ? inputOf(c.from) ?? null : null;
}

/** The commands a `sh -c "…"`, an `eval`, a shell fed on its input or an `ssh host …` runs, or null. */
function runsInside(c: Cmd, depth: number, r: Reading): Cmd[] | null {
  const inner = (text: string, at: string, piped = false): Cmd[] => commandsOf(text, at, depth + 1, r).map((x) => ({
    ...x, ...(piped || c.piped ? { piped: true as const } : {}), ...(at.includes(REMOTE) || piped || c.outer ? { outer: c.outer ?? c } : {}),
  }));
  // `npx -c "…"` and `npm exec -c "…"` are a shell too.
  const call = c.words.findIndex((w) => w === '-c' || w === '--call');
  if (call > 0 && c.words.slice(0, call).some((w) => has('npx npm', binName(w))) && c.words[call + 1]) return inner(c.words[call + 1]!, `${c.scope}/${(r.scopes += 1)}`);
  const h = headOf(c.words, () => false);
  if (!h) return null;
  // `gcloud compute ssh x --command "…"`, `fly ssh console -C "…"`.
  if (has('gcloud fly flyctl', h.bin) && h.args.includes('ssh')) {
    const said = h.args.map((a, i) => (a === '--command' || a === '-C' ? h.args[i + 1] : a.startsWith('--command=') ? a.slice(10) : undefined)).find(Boolean);
    if (said) return inner(said, `${c.scope}/${REMOTE}${(r.scopes += 1)}`);
  }
  if (h.bin === 'eval') return inner(h.args.join(' '), c.scope);
  if (h.bin === 'ssh') {
    const said = placed('ssh', h.args)[1];
    const text = said ? h.args.slice(said.at).join(' ') : inputOf(c);
    return text ? inner(text, `${c.scope}/${REMOTE}${(r.scopes += 1)}`) : null;
  }
  if (!has(SHELLS, h.bin)) return null;
  const at = h.args.findIndex((a) => /^-[a-z]*c$/.test(a));
  // A script file stays what it is; with none, the shell runs what it is fed.
  const text = at >= 0 ? h.args[at + 1] : h.args.some((a) => !a.startsWith('-')) ? null : inputOf(c);
  return text ? inner(text, `${c.scope}/${h.remote ? REMOTE : ''}${(r.scopes += 1)}`, h.piped) : null;
}

/** Code without its comments: "top post" in one is no request. */
const uncommented = (code: string, bin: string): string => code.replace(/^python|^r|^perl|^php/.test(bin)
  ? /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")|(?<=^|\s)#[^\n]*/g : /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|(?<=^|\s)\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, text?: string) => text ?? '');
/** The code an interpreter runs from the line itself (`-e`, `-c`, its input), or null. */
export function codeOf(c: Cmd, h: Head): string | null {
  const code = codeIn(c, h);
  return code === null ? null : uncommented(code, h.bin);
}
function codeIn(c: Cmd, h: Head): string | null {
  // A framework's own console: `rails runner "…"`.
  if (h.bin === 'rails' && has('runner r', h.args[0])) return h.args.slice(1).join('\n') || null;
  if (!INTERPRETER.test(h.bin)) return null;
  const script = scriptOf(h);
  const flag = /^python/.test(h.bin) ? /^-[a-zA-Z]*c$/ : h.bin === 'php' ? /^-r$|^--execute(?:=|$)/ : has('ruby perl osascript', h.bin) ? /^-[a-zA-Z]*e$/ : /^(?:-e|-p|-pe|--eval|--print|eval)$/;
  const at = h.args.findIndex((a) => flag.test(a));
  // Behind a script the option is the script's own, but for `manage.py shell -c` and `artisan tinker`.
  const console = script !== undefined && /(?:^|\/)(?:manage\.py|artisan)$/.test(script.w) && h.args.some((a) => a === 'shell' || a === 'tinker');
  if (at >= 0 && (script === undefined || at < script.at || console)) return [h.args[at]!.includes('=') ? h.args[at]!.slice(h.args[at]!.indexOf('=') + 1) : '', ...h.args.slice(at + 1)].join('\n').trim() || null;
  return script === undefined || script.w === '-' ? inputOf(c) || null : null;
}

/** Options of an interpreter that take the next word. */
const SCRIPT_TAKES = '-r --require --import --loader --experimental-loader --env-file --env-file-if-exists -C --conditions -P --project -O -W -X -I --config --preload --tsconfig --allow-net --cwd';
/** The script an interpreter runs, behind its options and a `run` or `task` of its own. */
export function scriptOf(h: Head): { w: string; at: number } | undefined {
  for (let i = 0; i < h.args.length; i++) {
    const a = h.args[i]!;
    if (a.startsWith('-') && a !== '-') { if (has(h.bin === 'php' || h.bin === 'ruby' || h.bin === 'perl' ? '-I -d' : SCRIPT_TAKES, a)) i += 1; else if (/^(?:-e|-c|--eval|-p|--print)$/.test(a)) return undefined; continue; }
    if (has('bun deno', h.bin) && has('run task', a)) continue;
    if (a === 'eval' && h.bin === 'deno') return undefined;
    return { w: a, at: i };
  }
  return undefined;
}
