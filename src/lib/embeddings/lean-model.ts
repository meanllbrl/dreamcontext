import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Two ways the e5 query model holds less memory, each giving byte-identical embeddings (K4-3, measured on the
 * multilingual-e5-small q8 model: a warm server held ~620 MB for it).
 *
 * 1. Mapped weights ({@link mappedModelFileName}). The downloaded `model_quantized.onnx` carries its weights
 *    inline, so onnxruntime copies all 118 MB into its own heap (plus a transient copy while parsing), and the
 *    96 MB word-embedding table is resident although a prompt reads a few dozen of its rows. A sibling graph,
 *    `dc-mapped_quantized.onnx`, is the same model with every initializer of 1 KB or more marked EXTERNAL at its
 *    byte range INSIDE the original file; onnxruntime then maps those ranges from disk instead of copying them.
 *    Same graph, same weights, same kernels: the output does not change. Nothing is copied or downloaded
 *    (the sibling is ~0.6 MB); measured: the loaded session 300 MB -> 50 MB.
 * 2. A compact Unigram lookup ({@link compactUnigramTrie}). transformers.js builds a character trie of the
 *    250k-piece vocabulary as one object and one Map per node: 117 MB of JS heap. It is only ever asked for the
 *    vocabulary entries that are prefixes of a string; a Set of those entries answers exactly that.
 */

/**
 * onnxruntime session options of both models: no CPU memory arena and no memory pattern. With them, a session
 * keeps one planned activation block per input SHAPE it has seen, grown in power-of-two arena chunks, for its
 * whole life; every inline index batch (up to 8 chunks x 512 tokens, ~100 MB of attention a layer) has a new
 * shape, so a warm server's model memory only grew (measured: 256 + 2 x 128 MB of arena; a second 8 x 512
 * batch +200 MB, without them +0). Without them each run allocates what it needs and frees it at the end.
 * Where memory comes from does not change what is computed: e5 batches, e5 queries and nano runs measured
 * byte-identical with and without.
 */
export const LEAN_SESSION_OPTIONS: Readonly<Record<string, unknown>> = Object.freeze({ enableCpuMemArena: false, enableMemPattern: false });

/** The `model_file_name` transformers.js loads for the mapped graph (it appends `_quantized.onnx`). */
export const MAPPED_FILE_NAME = 'dc-mapped';
const SOURCE = 'model_quantized.onnx';
const MAPPED = `${MAPPED_FILE_NAME}_quantized.onnx`;
const STAMP = `${MAPPED_FILE_NAME}_quantized.json`;
const FORMAT = 1;
/** Smaller initializers stay inline (a page of mapping is not worth it). */
const MIN_EXTERNAL_BYTES = 1024;

// ── protobuf, as far as an ONNX ModelProto needs it ──────────────────────────

interface Field { no: number; raw: Buffer; value: Buffer; at: number }

function readVarint(buf: Buffer, pos: number): [number, number] {
  let result = 0;
  let scale = 1;
  for (let i = 0; i < 10; i++) {
    if (pos >= buf.length) throw new Error('truncated varint');
    const b = buf[pos++];
    result += (b & 0x7f) * scale;
    if ((b & 0x80) === 0) {
      if (!Number.isSafeInteger(result)) throw new Error('varint too large');
      return [result, pos];
    }
    scale *= 128;
  }
  throw new Error('varint too long');
}

function varint(n: number): Buffer {
  const out: number[] = [];
  let x = n;
  do {
    let b = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) b |= 0x80;
    out.push(b);
  } while (x > 0);
  return Buffer.from(out);
}

/** The fields of one message; `at` = the absolute file offset of a field's value. */
function fields(buf: Buffer, base: number): Field[] {
  const out: Field[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const start = pos;
    let key: number;
    [key, pos] = readVarint(buf, pos);
    const no = Math.floor(key / 8);
    const wire = key % 8;
    let valueStart = pos;
    if (wire === 0) [, pos] = readVarint(buf, pos);
    else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else if (wire === 2) {
      let len: number;
      [len, pos] = readVarint(buf, pos);
      valueStart = pos;
      pos += len;
    } else throw new Error(`unsupported wire type ${wire}`);
    if (pos > buf.length || no === 0) throw new Error('malformed message');
    out.push({ no, raw: buf.subarray(start, pos), value: buf.subarray(valueStart, pos), at: base + valueStart });
  }
  return out;
}

const lenField = (no: number, bytes: Buffer): Buffer => Buffer.concat([varint(no * 8 + 2), varint(bytes.length), bytes]);
const externalEntry = (key: string, value: string): Buffer =>
  lenField(13, Buffer.concat([lenField(1, Buffer.from(key)), lenField(2, Buffer.from(value))]));

// ModelProto.graph = 7, GraphProto.initializer = 5, TensorProto.raw_data = 9 / external_data = 13 / data_location = 14.
/** The graph of `model` with its big initializers pointing into `location` (the same bytes). Null: nothing to map. */
export function mappedGraph(model: Buffer, location: string): Buffer | null {
  let moved = 0;
  const top: Buffer[] = [];
  for (const f of fields(model, 0)) {
    if (f.no !== 7) { top.push(f.raw); continue; }
    const graph: Buffer[] = [];
    for (const g of fields(f.value, f.at)) {
      if (g.no !== 5) { graph.push(g.raw); continue; }
      const tensor = fields(g.value, g.at);
      if (tensor.some((t) => t.no === 13 || t.no === 14)) throw new Error('already has external data');
      const raw = tensor.filter((t) => t.no === 9);
      if (raw.length !== 1 || raw[0].value.length < MIN_EXTERNAL_BYTES) { graph.push(g.raw); continue; }
      graph.push(lenField(5, Buffer.concat([
        ...tensor.filter((t) => t.no !== 9).map((t) => t.raw),
        externalEntry('location', location),
        externalEntry('offset', String(raw[0].at)),
        externalEntry('length', String(raw[0].value.length)),
        varint(14 * 8), varint(1),
      ])));
      moved++;
    }
    top.push(lenField(7, Buffer.concat(graph)));
  }
  return moved > 0 ? Buffer.concat(top) : null;
}

// ── the sibling graph on disk ────────────────────────────────────────────────

function stampOf(path: string): string | null {
  try {
    const st = lstatSync(path);
    return st.isFile() ? `${FORMAT}:${st.dev}:${st.ino}:${st.size}:${Math.trunc(st.mtimeMs)}` : null;
  } catch {
    return null;
  }
}

function readPlain(path: string): Buffer | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); } catch { return null; }
  try { return fstatSync(fd).isFile() ? readFileSync(fd) : null; } catch { return null; } finally { closeSync(fd); }
}

function writeAtomic(path: string, data: Buffer | string): void {
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    writeFileSync(tmp, data, { mode: 0o644, flag: 'wx' });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * The `model_file_name` to load for the q8 model in `modelDir` (`<cache>/<model id>`): {@link MAPPED_FILE_NAME}
 * when its sibling graph matches the downloaded file (written now if missing or stale), else null (load the
 * downloaded file as it is). Never throws.
 */
export function mappedModelFileName(modelDir: string): string | null {
  try {
    const source = join(modelDir, 'onnx', SOURCE);
    const stamp = stampOf(source);
    if (stamp === null) return null;
    const mapped = join(dirname(source), MAPPED);
    const stampPath = join(dirname(source), STAMP);
    if (readPlain(stampPath)?.toString('utf-8') === stamp && stampOf(mapped) !== null) return MAPPED_FILE_NAME;
    const model = readPlain(source);
    if (model === null) return null;
    const graph = mappedGraph(model, SOURCE);
    if (graph === null || stampOf(source) !== stamp) return null;
    writeAtomic(mapped, graph);
    writeAtomic(stampPath, stamp);
    return MAPPED_FILE_NAME;
  } catch (err) {
    if (process.env.DREAMCONTEXT_DEBUG) console.error('[embed] mapped model unavailable:', err instanceof Error ? err.message : err);
    return null;
  }
}

// ── the Unigram lookup ───────────────────────────────────────────────────────

interface TrieNode { is_leaf: boolean; children: Map<string, TrieNode> }

/** What transformers.js's Unigram asks of its trie, answered from the set of its entries. */
class EntrySet {
  private maxChars = 0;
  constructor(private readonly entries: Set<string>) {
    for (const e of entries) this.maxChars = Math.max(this.maxChars, [...e].length);
  }
  push(text: string): void {
    this.entries.add(text);
    this.maxChars = Math.max(this.maxChars, [...text].length);
  }
  extend(texts: Iterable<string>): void {
    for (const t of texts) this.push(t);
  }
  /**
   * Every entry that is a prefix of the text from `start`, shortest first: what CharTrie.common_prefix_search
   * yields, in both shapes the library calls it: the sliced string (transformers 4.2) and the lattice's
   * character array plus the position (4.3, `common_prefix_search(chars, begin_pos)`). Read as the first
   * shape, the second searched from the array's start, every token landed past the lattice's end and every
   * e5 tokenize threw: on 4.3 the hook's dense channel and the index build were silently off.
   */
  *common_prefix_search(text: string | readonly string[], start = 0): Generator<string> {
    let prefix = '';
    let n = 0;
    const chars: Iterable<string> = typeof text === 'string' ? (start > 0 ? [...text].slice(start) : text) : text.slice(start);
    for (const ch of chars) {
      if (++n > this.maxChars) return;
      prefix += ch;
      if (this.entries.has(prefix)) yield prefix;
    }
  }
}

/** Word starts, mixed scripts and an emoji: what the compact lookup must tokenize exactly as the trie did. */
const TRIE_PROBE = '▁dreamcontext ▁hafıza▁çöğüş ▁Привет ▁記憶 🙂x ▁ab';

/**
 * Whether `model` tokenizes {@link TRIE_PROBE} the same with its current trie as with `plain`; false when either
 * throws. A model without `tokenize` cannot be probed: true.
 */
function tokenizesAs(model: { trie?: unknown; tokenize?: unknown }, plain: unknown): boolean {
  if (typeof model.tokenize !== 'function') return true;
  const tokenize = model.tokenize as (text: string) => unknown;
  const now = model.trie;
  try {
    const lean = JSON.stringify(tokenize.call(model, TRIE_PROBE));
    model.trie = plain;
    return lean === JSON.stringify(tokenize.call(model, TRIE_PROBE));
  } catch {
    return false;
  } finally {
    model.trie = now;
  }
}

/**
 * Replace the character trie of a loaded transformers.js tokenizer's Unigram model by an {@link EntrySet} of
 * exactly the trie's entries. A tokenizer without one (BPE, WordPiece, another library version), or one that
 * would tokenize a probe differently with it, is left as it is. True when replaced. Never throws.
 */
export function compactUnigramTrie(tokenizer: unknown): boolean {
  try {
    const model = (tokenizer as { _tokenizer?: { model?: { trie?: unknown } } } | null)?._tokenizer?.model;
    const root = (model?.trie as { root?: TrieNode } | undefined)?.root;
    if (!model || !root || typeof root.is_leaf !== 'boolean' || !(root.children instanceof Map)) return false;
    const entries = new Set<string>();
    const stack: Array<[TrieNode, string]> = [];
    for (const [ch, child] of root.children) stack.push([child, ch]);
    while (stack.length > 0) {
      const [node, text] = stack.pop()!;
      if (!(node.children instanceof Map)) return false;
      if (node.is_leaf) entries.add(text);
      for (const [ch, child] of node.children) stack.push([child, text + ch]);
    }
    const plain = model.trie;
    model.trie = new EntrySet(entries);
    // A library version whose Unigram asks its trie something else keeps its own trie: more memory, never a
    // tokenizer that throws or splits differently.
    if (!tokenizesAs(model, plain)) {
      model.trie = plain;
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
