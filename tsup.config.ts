import { defineConfig } from 'tsup';
import { chmodSync, cpSync, existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { t3EsbuildPlugin } from './scripts/t3-aliases.mjs';
import { writeBuildStamp } from './scripts/build-stamp.mjs';
import { corpusSourceStamp } from './scripts/corpus-source.mjs';
import { buildFirstReadPlugin } from './scripts/build-first-read-plugin.mjs';
import { distInputsHash, writeDistInputsStamp } from './scripts/dist-inputs.mjs';

/**
 * The version to stamp INTO the bundle, read from package.json at build time.
 *
 * `readDreamcontextVersionFromDisk()` finds the version by probing for a
 * package.json relative to the running file. That resolves for an npm install
 * (`node_modules/dreamcontext/dist/index.js` → `../package.json`) but NOT for
 * the Tauri .app, which ships `Contents/Resources/dist/index.js` with no
 * package.json at ANY candidate path — so every probe missed and the lookup
 * fell through to the '0.0.0' sentinel. '0.0.0' sorts below every migration
 * version, so `pendingMigrations` / `dueAgentTasks` returned nothing and
 * no migration could ever fire through the bundled CLI — which is exactly the
 * first-run-before-npm-install path `resolve_cli` falls back to.
 *
 * A stamp is the artifact's own identity, so it can never be missing.
 *
 * Deliberately NOT solved by copying a package.json into dist/: that would make
 * Node resolve dist/ as its own package (needing `"type": "module"` just to
 * keep the ESM output ESM), and it would make agent-terminal.ts's
 * `cliPackageRoot()` treat the signed, read-only .app bundle as a valid
 * `npm install node-pty` target.
 */
function versionToStamp(): string {
  const pkgPath = resolve(process.cwd(), 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  if (pkg.name !== 'dreamcontext' || typeof pkg.version !== 'string') {
    // Fail the BUILD rather than ship an artifact that can't name itself.
    throw new Error(`tsup: ${pkgPath} is not the dreamcontext package — cannot stamp a build version.`);
  }
  return pkg.version;
}

/**
 * One random id per build, stamped into EVERY entry (`process.env.DREAMCONTEXT_BUILD_ID`): the
 * dashboard server refuses a recall worker from another build (an npm update replaced
 * dist/recall-worker.js under a running server). `tsup --watch` evaluates this file once, so a
 * dev watch keeps one id; only a full build makes a new one.
 */
const BUILD_ID = randomBytes(8).toString('hex');

/** The short commit this bundle was built from, shown in Settings next to the version. Empty when git is unavailable. */
function commitToStamp(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=9', 'HEAD'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/** Read as EACH build starts (`--watch` evaluates this file once): an edit made while it builds
 *  leaves that dist/ reading as stale. */
let distInputs = '';
const distInputsPlugin = {
  name: 'dist-inputs',
  setup(build: { onStart(cb: () => void): void }) {
    build.onStart(() => { distInputs = distInputsHash(); });
  },
};

export default defineConfig({
  // The CLI, and the T3 bridge child (Effect + the vendored provider layer), which only
  // `dreamcontext t3-chat` loads, so the CLI every hook starts stays as small as before. The
  // Claude engine's child is its own bundle: it needs the Agent SDK, which a packaged app lacks.
  // `index` (the bin) is a few-line stub that runs the inspector guard and turns on Node's compile
  // cache, then imports `cli`, the CLI itself (src/cli/bin.ts says why it must come first).
  // `recall-worker`: the dashboard server's recall child (models, sharp, warm recall data), forked on
  // the first recall call and gone when idle (src/server/recall-worker/main.ts).
  // `memory-v2-worker`: one memory V2 press from Settings, in its own process (src/server/memory-v2-worker/main.ts).
  // `gate`: the PreToolUse gate alone (src/cli/gate.ts), which bin.ts loads instead of `cli` for
  // `hook pre-tool-use`: it runs before every tool call, so it must not parse the whole CLI.
  entry: { index: 'src/cli/bin.ts', cli: 'src/cli/index.ts', 't3-bridge':'src/lib/t3-bridge/main.ts', 't3-bridge-claude': 'src/lib/t3-bridge/main-claude.ts', 'recall-worker': 'src/server/recall-worker/main.ts', 'memory-v2-worker': 'src/server/memory-v2-worker/main.ts', gate: 'src/cli/gate.ts', 'read-note': 'src/cli/read-note.ts' },
  format: ['esm'],
  target: 'node22',
  // Keep `node:` on builtins: `node:sea` (T3's HostProcess) has no bare-name form.
  removeNodeProtocol: false,
  clean: true,
  splitting: false,
  // esbuild substitutes this expression with the literal version, so the
  // built dist/index.js carries its own version with no disk lookup. Read by
  // `readDreamcontextVersionFromDisk()` as the fallback when no package.json is
  // reachable. Running from src/ (tsx/vitest) has no stamp — and needs none,
  // since the repo-root package.json is always two levels up from src/lib/.
  define: {
    'process.env.DREAMCONTEXT_BUILD_VERSION': JSON.stringify(versionToStamp()),
    'process.env.DREAMCONTEXT_BUILD_ID': JSON.stringify(BUILD_ID),
    'process.env.DREAMCONTEXT_BUILD_COMMIT': JSON.stringify(commitToStamp()),
    // One hash of the corpus builder's source files, the same in every bundle (scripts/corpus-source.mjs).
    'process.env.DREAMCONTEXT_CORPUS_SOURCE': JSON.stringify(corpusSourceStamp()),
  },
  banner: {
    // Shebang + a createRequire shim: bundled CJS deps (commander, gray-matter…)
    // call require() for node builtins; ESM output has no require, so provide one.
    js: [
      '#!/usr/bin/env node',
      "import { createRequire as __dcCreateRequire } from 'module';",
      "const require = __dcCreateRequire(import.meta.url);",
    ].join('\n'),
  },
  // Bundle all runtime deps INTO dist/index.js so the CLI is self-contained.
  // The Tauri .app ships dist/ but NOT node_modules, so anything left external
  // (e.g. nanoid) would fail with ERR_MODULE_NOT_FOUND at runtime. All 7 deps
  // are pure JS and bundle cleanly.
  noExternal: [
    // The dreamcontext Apps MCP bridge (src/lib/apps/mcp-bridge.ts): pure JS, bundled.
    '@modelcontextprotocol/sdk',
    // The MCP SDK imports zod (v3, v4, v4-mini): left external, the .app's CLI dies at load.
    /^zod(\/|$)/,
    'commander',
    'chalk',
    'gray-matter',
    '@inquirer/prompts',
    'fast-glob',
    'nanoid',
    'boxen',
    // Pure-JS WebSocket server for the agent terminal's PTY bridge — bundle it so
    // the .app (which ships dist/ without node_modules) can require it.
    'ws',
    // Pure-JS fractional indices for whiteboard elements (Excalidraw's own ordering scheme) —
    // every whiteboard write imports it, so leaving it external crashes the .app's CLI at load.
    'fractional-indexing',
    // T3 Code's provider layer (src/vendor/t3) and what it imports: Effect and the markdown
    // helpers T3's shared package uses. Loaded only by `dreamcontext t3-chat` (a dynamic import).
    /^effect(\/|$)/,
    /^@effect\//,
    'diff',
    // T3's Antigravity install unpacks a release zip: pure JS, and the .app has no node_modules.
    'yauzl',
    'yaml',
    'unified',
    /^remark-/,
    /^mdast-/,
    /^micromark/,
  ],
  // `@t3tools/*` and `effect-codex-app-server/*` resolve into src/vendor/t3 (scripts/t3-aliases.mjs).
  esbuildPlugins: [t3EsbuildPlugin, distInputsPlugin],
  // node-pty is a NATIVE module — it cannot be bundled. It's an optionalDependency,
  // loaded via dynamic import() with graceful degradation (the agent terminal falls
  // back to "Open in Terminal"). Kept external so tsup never tries to inline the .node.
  // @huggingface/transformers ships onnxruntime-node native binaries — same deal:
  // optionalDependency, dynamic import() in embedder.ts, degrades to BM25-only recall.
  external: ['node-pty', '@huggingface/transformers'],
  onSuccess: async () => {
    cpSync('src/templates', 'dist/templates', { recursive: true });
    cpSync('agents', 'dist/agents', { recursive: true });
    // The project's first read runs with ONLY this plugin (`--setting-sources ''` + `--plugin-dir`):
    // the initializer and its workers come from the app, never from the folder being read.
    buildFirstReadPlugin({ outDir: 'dist/first-read-plugin', version: versionToStamp() });
    // The draw skill's builder is code `whiteboard draw --spec` runs (spec-draw.ts kitDir): the
    // copy beside the bundle is the one it loads, never a folder further up. Generated example
    // boards are left out.
    cpSync('skill-draw', 'dist/skill-draw', { recursive: true, filter: (src) => !/[\\/]examples[\\/][^\\/]*\.excalidraw\.md$/.test(src) && !/[\\/]node_modules([\\/]|$)/.test(src) });
    // askpass.cjs must ship as a real standalone file (git execs it directly as
    // the GIT_ASKPASS helper) — it can't be bundled into dist/index.js. Copied
    // to dist/git-sync/ so credentials.ts's runtime path resolution (relative to
    // its own bundled import.meta.url, i.e. dist/) finds it — see credentials.ts.
    cpSync('src/lib/git-sync/askpass.cjs', 'dist/git-sync/askpass.cjs');
    // The dreamcontext App SDK is served as a file (`/__dc/sdk.js`) and copied into new apps
    // (`lib/dc.mjs`), never bundled: src/server/apps/gateway-w3.ts resolves dist/apps/dc.mjs.
    cpSync('src/lib/apps/sdk/dc.mjs', 'dist/apps/dc.mjs');
    // The page kit (`/__dc/kit.js`, `/__dc/kit.css`) is served the same way, never copied into an app.
    cpSync('src/lib/apps/sdk/kit.mjs', 'dist/apps/kit.mjs');
    cpSync('src/lib/apps/sdk/kit.css', 'dist/apps/kit.css');
    // cpSync preserves the SOURCE mode — enforce the executable bit instead of
    // inheriting it. git execs GIT_ASKPASS directly; a non-executable helper
    // fails every authenticated fetch/push with a bare "Permission denied".
    chmodSync('dist/git-sync/askpass.cjs', 0o755);
    if (existsSync('hooks')) {
      cpSync('hooks', 'dist/hooks', { recursive: true });
    }
    // Copy pre-built dashboard into dist (if it exists)
    if (existsSync('dashboard/dist')) {
      cpSync('dashboard/dist', 'dist/dashboard', { recursive: true });
    }
    // Which commit this dist came from (kesim-geri-donus K6): install:cut and `super returns` read it.
    writeBuildStamp('dist');
    // What this dist was built from: a test run compares it and builds first when it differs.
    writeDistInputsStamp('dist', distInputs);
  },
});
