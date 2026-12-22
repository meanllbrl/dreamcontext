/**
 * The model list an OpenRouter run hands Codex (`model_catalog_json`), so the run gets the model's
 * real context window.
 *
 * Codex gives a model it does not know a 272,000 `max_context_window` and clamps our
 * `model_context_window` to it (codex-rs/models-manager/src/model_info.rs, rust-v0.177.4): DeepSeek's
 * 1,048,576 ran at 258,400 (95%) and was compacted at 244,800 (90%). Only a row of our own lifts
 * that cap. Every other field is that same fallback, so nothing but the window changes. The file
 * lives in the run's private temp folder; `~/.codex` is never touched.
 *
 * Codex refuses to START on a list it cannot parse, and a later Codex may ask for a field this row
 * lacks. So the installed Codex reads the list first ({@link codexTakesCatalog}, remembered per
 * installed binary); one that refuses it runs without the list, on its own smaller window.
 */
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODEX_BASE_INSTRUCTIONS } from './codex-base-instructions.js';

/** Codex's `ModelInfo` for this model: its own fallback for an unknown one, with the real window. */
export function codexCatalogFor(model: string, contextLength: number): { models: Record<string, unknown>[] } {
  return {
    models: [{
      slug: model,
      display_name: model,
      description: null,
      supported_reasoning_levels: [],
      shell_type: 'unified_exec',
      visibility: 'none',
      supported_in_api: true,
      priority: 99,
      availability_nux: null,
      upgrade: null,
      model_messages: { instructions_template: CODEX_BASE_INSTRUCTIONS },
      include_skills_usage_instructions: false,
      include_plugin_usage_instructions: false,
      include_apps_usage_instructions: false,
      supports_reasoning_summary_parameter: true,
      default_reasoning_summary: 'auto',
      support_verbosity: false,
      default_verbosity: null,
      apply_patch_tool_type: null,
      web_search_tool_type: 'text',
      truncation_policy: { mode: 'bytes', limit: 10_000 },
      supports_image_detail_original: false,
      context_window: contextLength,
      max_context_window: contextLength,
      effective_context_window_percent: 95,
      experimental_supported_tools: [],
      input_modalities: ['text', 'image'],
      supports_search_tool: false,
    }],
  };
}

/** Write the run's list into its private folder; its path, or null when the size is not known. */
export function writeRunCatalog(dir: string, model: string, contextLength: number | null): string | null {
  if (!contextLength || !Number.isInteger(contextLength) || contextLength <= 0) return null;
  const file = join(dir, 'openrouter-model.json');
  try { writeFileSync(file, JSON.stringify(codexCatalogFor(model, contextLength)), { mode: 0o600 }); } catch { return null; }
  return file;
}

const CHECK_LIMIT_MS = 10_000;
/** Raised when the row's shape changes: an old verdict was about another row. */
const ROW_VERSION = 1;
const memoPath = (home: string): string => join(home, '.dreamcontext', 'codex-catalog-check.json');

/** This binary, as installed now. ctime, not mtime: npm unpacks every version with one mtime. */
function binaryKey(bin: string): string | null {
  try {
    const real = realpathSync(bin);
    const st = statSync(real);
    return `${ROW_VERSION}:${real}:${st.size}:${st.ctimeMs}`;
  } catch { return null; }
}

function readMemo(file: string): { key?: unknown; ok?: unknown } | null {
  try { return lstatSync(file).isSymbolicLink() ? null : JSON.parse(readFileSync(file, 'utf-8')); } catch { return null; }
}

/** Does the installed Codex read this list? Asked once per installed binary (under a second). */
export function codexTakesCatalog(o: { bin: string; file: string; env: NodeJS.ProcessEnv; cwd: string; home: string }): boolean {
  const key = binaryKey(o.bin);
  const memo = memoPath(o.home);
  const last = key ? readMemo(memo) : null;
  if (key && last?.key === key && typeof last.ok === 'boolean') return last.ok;
  const r = spawnSync(o.bin, ['debug', 'models', '-c', `model_catalog_json=${JSON.stringify(o.file)}`], {
    cwd: o.cwd, env: o.env, encoding: 'utf-8', timeout: CHECK_LIMIT_MS, maxBuffer: 8 * 1024 * 1024, shell: process.platform === 'win32',
  });
  // No answer in time (a busy Mac) is no verdict: this run goes without the list, the next asks again.
  if (r.error || r.status === null) return false;
  const ok = r.status === 0;
  // Only a refusal of the list itself is remembered (Codex names the setting). Anything else, say a
  // typo in his config.toml, is no verdict: once fixed, the next chat must get the full window.
  if (key && (ok || /model_catalog_json/.test(r.stderr ?? ''))) {
    let link = false;
    try { link = lstatSync(memo).isSymbolicLink(); } catch { /* not there yet */ }
    try { if (!link) writeFileSync(memo, `${JSON.stringify({ key, ok })}\n`, { mode: 0o600 }); } catch { /* asked again next time */ }
  }
  return ok;
}
