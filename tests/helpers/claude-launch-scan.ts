/**
 * The scanner behind `tests/unit/claude-launch-sweep.test.ts` (plan tahta-uyku-kopya D12, rules 1-4).
 *
 * It parses one source file with the TypeScript compiler API and reports:
 *  - `sites`: every value reference of a launcher entry (`claudeCommand`, `claudeShellLine`,
 *    `executeClaudeDetached`), with the name of its enclosing function or const and the guard
 *    literals that start passes (rule 3's "site": a call, or the launcher taken as a value and
 *    called later through an alias).
 *  - `resolverRefs`: imports or definitions of the binary resolvers (rule 1).
 *  - `sdkQueryImports`: imports of the Claude Agent SDK's `query` (rule 1).
 *  - `literals`: string or template literals naming the binary in a start position (rule 2).
 *
 * The same scanner runs on the base commit's files (rule 3's positive control), where the
 * starts were still raw `spawn('claude')`, resolver calls and `executeClaudeDetached`.
 */
import ts from 'typescript';

export const LAUNCHER_ENTRIES = new Set(['claudeCommand', 'claudeShellLine', 'executeClaudeDetached']);
export const RESOLVERS = new Set(['findClaudeBin', 'claudeDirectCommand', 'resolveWin32ClaudeBin', 'win32ClaudeFallback', 'localBinClaude', 'launchInternals']);
const SPAWN_CALLS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork', 'resolveSpawnCommand', 'make']);
const PATH_CALLS = new Set(['join', 'resolve']);
const START_PROPS = new Set(['file', 'command', 'bin', 'binary']);
const CLAUDE_SUBCOMMANDS = new Set(['auth', 'update', 'mcp', 'doctor', 'config', 'setup-token']);

export interface ScanSite { via: string; within: string; kinds: string[]; line: number }
export interface ScanLiteral { text: string; within: string; line: number; position: string }
export interface ScanResult {
  sites: ScanSite[];
  resolverRefs: { name: string; within: string; line: number; form: 'import' | 'definition' | 'call' }[];
  sdkQueryImports: number[];
  literals: ScanLiteral[];
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

/** The nearest named enclosing function, method, class member or variable: the site's "call name". */
export function enclosingName(node: ts.Node): string {
  let n: ts.Node | undefined = node.parent;
  while (n) {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isClassDeclaration(n)) && n.name) return n.name.getText();
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      // A const arrow or function expression names its body; a plain const inside a function
      // keeps walking, so `const exec = deps.exec ?? executeClaudeDetached` belongs to its function.
      const init = n.initializer;
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) return n.name.text;
      const fn = findFunctionAncestor(n);
      if (!fn) return n.name.text;
    }
    if (ts.isPropertyAssignment(n) && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) {
      return n.name.getText();
    }
    n = n.parent;
  }
  return '<module>';
}

function findFunctionAncestor(node: ts.Node): ts.Node | null {
  let n: ts.Node | undefined = node.parent;
  while (n) {
    if (ts.isFunctionLike(n)) return n;
    n = n.parent;
  }
  return null;
}

function enclosingFunction(node: ts.Node): ts.Node | null {
  return findFunctionAncestor(node);
}

/** Every string literal an expression can evaluate to (conditionals and `??`/`||` followed). */
function literalValues(e: ts.Expression | undefined): string[] {
  if (!e) return [];
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) return literalValues(e.expression);
  if (ts.isConditionalExpression(e)) return [...literalValues(e.whenTrue), ...literalValues(e.whenFalse)];
  if (ts.isBinaryExpression(e)) return [...literalValues(e.left), ...literalValues(e.right)];
  return [];
}

function guardOfObject(o: ts.Expression | undefined): string[] {
  if (!o || !ts.isObjectLiteralExpression(o)) return [];
  for (const p of o.properties) {
    if (ts.isPropertyAssignment(p) && p.name.getText() === 'guard') return literalValues(p.initializer);
  }
  return [];
}

/** All `guard: <literal>` values inside a function (an aliased launcher's later call). */
function guardsInside(fn: ts.Node | null): string[] {
  if (!fn) return [];
  const out: string[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && n.name.getText() === 'guard') out.push(...literalValues(n.initializer));
    ts.forEachChild(n, walk);
  };
  walk(fn);
  return out;
}

function calleeName(call: ts.CallExpression | ts.NewExpression): string {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return '';
}

function inImportOrType(node: ts.Node): boolean {
  let n: ts.Node | undefined = node.parent;
  while (n) {
    if (ts.isImportDeclaration(n) || ts.isImportSpecifier(n) || ts.isExportSpecifier(n) || ts.isTypeQueryNode(n) || ts.isTypeReferenceNode(n)) return true;
    if (ts.isStatement(n) || ts.isExpressionStatement(n)) return false;
    n = n.parent;
  }
  return false;
}

/** True when a command string's shell words hold `claude` in a command position. */
export function shellNamesClaude(text: string): boolean {
  // `exec claude …`, `$(claude …)`, `; claude …`, or a line starting `claude` followed by a flag,
  // a quoted argument or a subcommand. Prose ("claude did not spawn") is not a command.
  const after = String.raw`(\.exe)?(?=\s*$|\$\{|\s+(-|"|'|\$|auth\b|update\b|mcp\b|doctor\b|config\b|setup-token\b))`;
  return new RegExp(String.raw`(^|[;&|(]\s*|\bexec\s+|\$\(\s*)claude` + after, 'm').test(text.trim());
}

/**
 * An array is an argv (not a list of tool names) when it goes to a process-starting call, or a
 * later element is a flag, a spread or a non-literal value.
 */
function looksLikeArgv(a: ts.ArrayLiteralExpression): boolean {
  const p = a.parent;
  if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && SPAWN_CALLS.has(calleeName(p))) return true;
  const second = a.elements[1];
  if (second && ts.isStringLiteral(second) && CLAUDE_SUBCOMMANDS.has(second.text)) return true;
  return a.elements.slice(1).some((e) => ts.isSpreadElement(e) || ((ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text.startsWith('-') : !ts.isStringLiteral(e)));
}

function isBinaryWord(text: string): boolean {
  return text === 'claude' || text === 'claude.exe' || text === 'claude.cmd';
}

export function scanSource(path: string, source: string): ScanResult {
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const res: ScanResult = { sites: [], resolverRefs: [], sdkQueryImports: [], literals: [] };
  // Consts passed to a process-starting call in the same file: `const bin = 'claude'; spawn(bin)`.
  const constLiterals = new Map<string, ts.Node>();

  const visit = (node: ts.Node): void => {
    // Rule 1: imports.
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          const name = (el.propertyName ?? el.name).text;
          if (RESOLVERS.has(name)) res.resolverRefs.push({ name, within: '<import>', line: lineOf(sf, el), form: 'import' });
          if (name === 'query' && /claude-agent-sdk/.test(spec)) res.sdkQueryImports.push(lineOf(sf, el));
        }
      }
    }
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name) && RESOLVERS.has(node.name.text)) {
      res.resolverRefs.push({ name: node.name.text, within: node.name.text, line: lineOf(sf, node), form: 'definition' });
    }

    // Rule 3: launcher sites.
    if (ts.isIdentifier(node) && LAUNCHER_ENTRIES.has(node.text) && !inImportOrType(node)) {
      const parent = node.parent;
      const isDecl = (ts.isFunctionDeclaration(parent) && parent.name === node) || (ts.isVariableDeclaration(parent) && parent.name === node);
      const isPropName = (ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node);
      // `const { executeClaudeDetached } = await import(...)` names a binding; its call is the site.
      const isBinding = ts.isBindingElement(parent);
      if (!isDecl && !isPropName && !isBinding) {
        let kinds: string[];
        if (ts.isCallExpression(parent) && parent.expression === node) {
          kinds = node.text === 'executeClaudeDetached' ? guardOfObject(parent.arguments[1]) : literalValues(parent.arguments[0]);
        } else {
          kinds = guardsInside(enclosingFunction(node));
        }
        res.sites.push({ via: node.text, within: enclosingName(node), kinds: [...new Set(kinds)].sort(), line: lineOf(sf, node) });
      }
    }
    // Resolver calls (the base tree's starts went through them).
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && RESOLVERS.has(node.expression.text)) {
      res.resolverRefs.push({ name: node.expression.text, within: enclosingName(node), line: lineOf(sf, node), form: 'call' });
    } else if (ts.isIdentifier(node) && RESOLVERS.has(node.text) && !inImportOrType(node)) {
      // A resolver taken as a value (`findClaudeBin: findClaudeBin` in a deps object) is a use too.
      const p = node.parent;
      const named = (ts.isCallExpression(p) && p.expression === node)
        || ((ts.isFunctionDeclaration(p) || ts.isVariableDeclaration(p)) && p.name === node)
        || (ts.isPropertyAccessExpression(p) && p.name === node) || (ts.isPropertyAssignment(p) && p.name === node)
        || ts.isBindingElement(p);
      if (!named) res.resolverRefs.push({ name: node.text, within: enclosingName(node), line: lineOf(sf, node), form: 'call' });
    }

    // Rule 2: literals in start positions.
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      const text = ts.isTemplateExpression(node) ? node.getText(sf).slice(1, -1) : node.text;
      const position = startPosition(node, text);
      if (position) res.literals.push({ text: text.slice(0, 120), within: enclosingName(node), line: lineOf(sf, node), position });
      if (isBinaryWord(text) && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) constLiterals.set(node.parent.name.text, node);
    }
    ts.forEachChild(node, visit);
  };

  const startPosition = (node: ts.Node, text: string): string | null => {
    const p = node.parent;
    const word = isBinaryWord(text);
    if (word) {
      if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && SPAWN_CALLS.has(calleeName(p)) && p.arguments?.includes(node as ts.Expression)) return 'spawn-arg';
      if (ts.isArrayLiteralExpression(p) && p.elements[0] === node && looksLikeArgv(p)) return 'argv-head';
      if (ts.isPropertyAssignment(p) && p.initializer === node && START_PROPS.has(p.name.getText().replace(/['"]/g, ''))) return 'start-prop';
      if (ts.isCallExpression(p) && PATH_CALLS.has(calleeName(p))) return 'path-segment';
      if (ts.isBinaryExpression(p) || ts.isConditionalExpression(p)) {
        // `bin ?? 'claude'`, `win ? 'claude.exe' : 'claude'` feeding a start: judged by where the expression goes.
        let up: ts.Node = p;
        while (up.parent && (ts.isBinaryExpression(up.parent) || ts.isConditionalExpression(up.parent) || ts.isParenthesizedExpression(up.parent))) up = up.parent;
        const q = up.parent;
        if (q && (ts.isCallExpression(q) || ts.isNewExpression(q)) && SPAWN_CALLS.has(calleeName(q))) return 'spawn-arg';
        if (q && ts.isPropertyAssignment(q) && START_PROPS.has(q.name.getText().replace(/['"]/g, ''))) return 'start-prop';
        if (q && ts.isArrayLiteralExpression(q) && q.elements[0] === up && looksLikeArgv(q)) return 'argv-head';
      }
      return null;
    }
    if (/claude/.test(text) && shellNamesClaude(text)) return 'shell-line';
    return null;
  };

  visit(sf);
  // Consts holding the binary word that a process-starting call in this file is passed.
  if (constLiterals.size) {
    const walk = (n: ts.Node): void => {
      if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && SPAWN_CALLS.has(calleeName(n))) {
        for (const a of n.arguments ?? []) {
          if (ts.isIdentifier(a) && constLiterals.has(a.text)) {
            const lit = constLiterals.get(a.text)!;
            res.literals.push({ text: (lit as ts.StringLiteral).text, within: enclosingName(n), line: lineOf(sf, n), position: 'spawn-const' });
          }
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  return res;
}

/** True for a source file the sweep reads (non-test `.ts`/`.tsx` under `src/`). */
export function isSweptSource(rel: string): boolean {
  if (!/^src\/.+\.tsx?$/.test(rel)) return false;
  if (/\.d\.ts$/.test(rel)) return false;
  if (/\.test\.tsx?$/.test(rel) || /\.testkit\.tsx?$/.test(rel) || /(^|\/)__tests__\//.test(rel)) return false;
  return true;
}
