import { readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What a finished model download looks like on disk, checked cheaply on every "is it there?" call.
 *
 * Existence alone is not enough: on 2026-12-07 the e5 files in ~/.dreamcontext/models were
 * overwritten by test stubs (`{}` and a 1-byte onnx), the model still read as downloaded, and every
 * recall fell back to keyword search without a word. A file must also be big enough to be the real
 * thing, and a small JSON file must parse. No large file is ever read (the hook calls this per prompt).
 */
export interface ModelFileRule {
  /** Relative to the model's folder. */
  file: string;
  /** Smallest size a real copy can have. */
  minBytes: number;
  /** A small JSON file that must parse to an object with at least one key. */
  json?: boolean;
}

const KB = 1024;
const MB = 1024 * KB;

/** multilingual-e5-small q8 (real: onnx 113 MB, tokenizer 17 MB, config 658 B). */
export const E5_MODEL_FILES: readonly ModelFileRule[] = [
  { file: 'onnx/model_quantized.onnx', minBytes: 1 * MB },
  { file: 'config.json', minBytes: 2, json: true },
  { file: 'tokenizer.json', minBytes: 1 * KB },
];

/** voyage-4-nano q8 (real: graph 268 KB + external data 422 MB, tokenizer 9 MB, config 1.2 KB). */
export const NANO_MODEL_FILES: readonly ModelFileRule[] = [
  { file: 'onnx/model_quantized.onnx', minBytes: 1 * KB },
  { file: 'onnx/model_quantized.onnx_data', minBytes: 1 * MB },
  { file: 'tokenizer.json', minBytes: 1 * KB },
  { file: 'config.json', minBytes: 2, json: true },
];

export interface ModelFilesCheck {
  /** Every file is there and passes its check: usable offline. */
  ok: boolean;
  /** Every file is there but at least one fails its check: a damaged copy, not a partial download. */
  damaged: boolean;
  /** The files that are there and fail their check. */
  bad: string[];
}

function fileOk(path: string, rule: ModelFileRule): boolean | null {
  let size: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) return false;
    size = st.size;
  } catch {
    return null; // missing
  }
  if (size < rule.minBytes) return false;
  if (!rule.json) return true;
  try {
    const v: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length > 0;
  } catch {
    return false;
  }
}

export function checkModelFiles(dir: string, rules: readonly ModelFileRule[]): ModelFilesCheck {
  let missing = false;
  const bad: string[] = [];
  for (const rule of rules) {
    const r = fileOk(join(dir, rule.file), rule);
    if (r === null) missing = true;
    else if (!r) bad.push(rule.file);
  }
  return { ok: !missing && bad.length === 0, damaged: !missing && bad.length > 0, bad };
}

/**
 * Remove the files that fail their check, so the next download fetches them again (transformers.js
 * serves whatever sits in its cache folder and never re-validates it). Only the bad files go.
 */
export function removeBadModelFiles(dir: string, rules: readonly ModelFileRule[]): string[] {
  const { bad } = checkModelFiles(dir, rules);
  for (const f of bad) rmSync(join(dir, f), { force: true, recursive: true });
  return bad;
}

/** The message a status shows for a damaged copy. */
export function damagedModelMessage(bad: string[]): string {
  return `The model files on disk are damaged (${bad.join(', ')}); download the model again.`;
}
