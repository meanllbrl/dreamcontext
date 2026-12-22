import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Unigram } from '@huggingface/tokenizers';
import { MAPPED_FILE_NAME, compactUnigramTrie, mappedGraph, mappedModelFileName } from '../../src/lib/embeddings/lean-model.js';

// ── a tiny protobuf writer/reader, independent of the one under test ─────────

function varint(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}
const len = (no: number, bytes: Buffer): Buffer => Buffer.concat([Buffer.from(varint(no * 8 + 2)), Buffer.from(varint(bytes.length)), bytes]);
const num = (no: number, value: number): Buffer => Buffer.from([...varint(no * 8), ...varint(value)]);

interface Parsed { no: number; wire: number; value: Buffer | number; at: number }
function parse(buf: Buffer, base = 0): Parsed[] {
  const out: Parsed[] = [];
  let pos = 0;
  const read = (): number => {
    let r = 0; let s = 1;
    for (;;) { const b = buf[pos++]; r += (b & 0x7f) * s; if (!(b & 0x80)) return r; s *= 128; }
  };
  while (pos < buf.length) {
    const key = read();
    const no = Math.floor(key / 8); const wire = key % 8;
    if (wire === 0) out.push({ no, wire, value: read(), at: base + pos });
    else { const l = read(); out.push({ no, wire, value: buf.subarray(pos, pos + l), at: base + pos }); pos += l; }
  }
  return out;
}

function tensor(name: string, raw: Buffer): Buffer {
  return Buffer.concat([num(1, raw.length), num(2, 2), len(8, Buffer.from(name)), len(9, raw)]);
}

/** ModelProto { ir_version=1, producer_name=2, graph=7 { node=1, name=2, initializer=5... } }. */
function model(big: Buffer, small: Buffer): Buffer {
  const graph = Buffer.concat([
    len(1, Buffer.from('a node')),
    len(2, Buffer.from('g')),
    len(5, tensor('big', big)),
    len(5, tensor('small', small)),
  ]);
  return Buffer.concat([num(1, 8), len(2, Buffer.from('test')), len(7, graph)]);
}

const bytes = (n: number, seed: number): Buffer => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff));

describe('mappedGraph', () => {
  it('points a big initializer at its own bytes in the source file and keeps everything else', () => {
    const big = bytes(4096, 7);
    const small = bytes(16, 3);
    const src = model(big, small);
    const out = mappedGraph(src, 'model_quantized.onnx');
    expect(out).not.toBeNull();

    const top = parse(out!);
    expect(top.map((f) => f.no)).toEqual([1, 2, 7]);
    expect(top[0].value).toBe(8);
    const graph = parse(top[2].value as Buffer);
    expect(graph.map((f) => f.no)).toEqual([1, 2, 5, 5]);

    const bigT = parse(graph[2].value as Buffer);
    expect(bigT.some((f) => f.no === 9)).toBe(false);
    expect((bigT.find((f) => f.no === 8)!.value as Buffer).toString()).toBe('big');
    expect(bigT.find((f) => f.no === 14)!.value).toBe(1);
    const ext = Object.fromEntries(bigT.filter((f) => f.no === 13).map((f) => {
      const kv = parse(f.value as Buffer);
      return [(kv[0].value as Buffer).toString(), (kv[1].value as Buffer).toString()];
    }));
    expect(ext.location).toBe('model_quantized.onnx');
    const offset = Number(ext.offset); const length = Number(ext.length);
    expect(length).toBe(big.length);
    expect(src.subarray(offset, offset + length).equals(big)).toBe(true);

    // The small one is copied as it was, raw data inline.
    const smallT = parse(graph[3].value as Buffer);
    expect((smallT.find((f) => f.no === 9)!.value as Buffer).equals(small)).toBe(true);
    expect(smallT.some((f) => f.no === 13)).toBe(false);
  });

  it('returns null when nothing is big enough to map', () => {
    expect(mappedGraph(model(bytes(64, 1), bytes(16, 2)), 'x.onnx')).toBeNull();
  });

  it('refuses a model that already has external data, and throws on a malformed message', () => {
    const withExt = Buffer.concat([len(7, len(5, Buffer.concat([len(8, Buffer.from('t')), num(14, 1)])))]);
    expect(() => mappedGraph(withExt, 'x.onnx')).toThrow();
    expect(() => mappedGraph(Buffer.from([0x3a, 0x40, 0x01]), 'x.onnx')).toThrow();
  });
});

describe('mappedModelFileName', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dc-lean-model-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('writes the sibling graph once, reuses it while the source is unchanged, rewrites it when it changes', () => {
    mkdirSync(join(dir, 'onnx'));
    const source = join(dir, 'onnx', 'model_quantized.onnx');
    writeFileSync(source, model(bytes(2048, 5), bytes(8, 1)));
    expect(mappedModelFileName(dir)).toBe(MAPPED_FILE_NAME);
    const mapped = join(dir, 'onnx', `${MAPPED_FILE_NAME}_quantized.onnx`);
    expect(existsSync(mapped)).toBe(true);
    const first = statSync(mapped).ino;
    expect(mappedModelFileName(dir)).toBe(MAPPED_FILE_NAME);
    expect(statSync(mapped).ino).toBe(first);

    writeFileSync(source, model(bytes(3000, 9), bytes(8, 1)));
    expect(mappedModelFileName(dir)).toBe(MAPPED_FILE_NAME);
    const ext = parse(parse(parse(readFileSync(mapped))[2].value as Buffer)[2].value as Buffer)
      .filter((f) => f.no === 13).map((f) => (parse(f.value as Buffer)[1].value as Buffer).toString());
    expect(ext).toContain('3000');
  });

  it('is null (load the download as it is) with no model, an unmappable model or a broken one', () => {
    expect(mappedModelFileName(dir)).toBeNull();
    mkdirSync(join(dir, 'onnx'));
    writeFileSync(join(dir, 'onnx', 'model_quantized.onnx'), model(bytes(32, 1), bytes(8, 1)));
    expect(mappedModelFileName(dir)).toBeNull();
    writeFileSync(join(dir, 'onnx', 'model_quantized.onnx'), Buffer.from([0x3a, 0x40, 0x01]));
    expect(mappedModelFileName(dir)).toBeNull();
  });
});

describe('compactUnigramTrie', () => {
  const vocab: Array<[string, number]> = [
    ['<unk>', 0], ['▁', -2], ['▁a', -3], ['▁ab', -4], ['▁abc', -6], ['b', -5], ['c', -5], ['bc', -4.5],
    ['▁ç', -3], ['▁çö', -4], ['ğü', -4], ['ş', -5], ['🙂', -7], ['▁🙂x', -8], ['x', -6], ['a', -6],
  ];
  const make = () => new Unigram({ type: 'Unigram', vocab, unk_id: 0 } as never) as unknown as {
    trie: { common_prefix_search(t: string | readonly string[], start?: number): Iterable<string> };
    _call(tokens: string[]): string[];
  };
  const inputs = ['▁abc', '▁abcbc', '▁çöğüş', '▁🙂x🙂', 'xyz', '▁', '', 'bcabc', '▁a▁ab'];
  // What the library's own trie answers on the path tokenization takes: the lattice's code points (4.3,
  // tokenizers 0.2) — a plain string there walks UTF-16 units, which no tokenization ever passes.
  const truth = (plain: ReturnType<typeof make>, text: string, start = 0): string[] => [...plain.trie.common_prefix_search([...text], start)];

  it('answers every prefix search and tokenizes exactly as the character trie did', () => {
    const plain = make();
    const lean = make();
    expect(compactUnigramTrie({ _tokenizer: { model: lean } })).toBe(true);
    expect(lean.trie.constructor.name).not.toBe(plain.trie.constructor.name);
    for (const text of inputs) {
      expect([...lean.trie.common_prefix_search(text)]).toEqual(truth(plain, text));
      expect(lean._call([text])).toEqual(plain._call([text]));
    }
  });

  it('answers the 4.3 call shape (the lattice characters and a start) as the trie answers the sliced string', () => {
    const plain = make();
    const lean = make();
    expect(compactUnigramTrie({ _tokenizer: { model: lean } })).toBe(true);
    const search = lean.trie.common_prefix_search as unknown as (t: readonly string[], start: number) => Iterable<string>;
    for (const text of inputs) {
      const chars = [...text];
      for (let start = 0; start <= chars.length; start++) {
        expect([...search.call(lean.trie, chars, start)]).toEqual(truth(plain, text, start));
      }
    }
  });

  it('keeps the trie of a model that would tokenize differently with the compact lookup', () => {
    // A Unigram that asks its trie something the compact lookup does not answer (a future library shape).
    const leaf = (children: Array<[string, unknown]> = []) => ({ is_leaf: true, children: new Map(children) });
    const trie = { root: { is_leaf: false, children: new Map([['a', leaf()]]) }, lookup: (t: string) => [t] };
    const model: { trie: unknown; tokenize(t: string): unknown } = {
      trie,
      tokenize(t: string) { return (this.trie as typeof trie).lookup(t); },
    };
    expect(compactUnigramTrie({ _tokenizer: { model } })).toBe(false);
    expect(model.trie).toBe(trie);
  });

  it('leaves a tokenizer without a character trie alone', () => {
    expect(compactUnigramTrie(null)).toBe(false);
    expect(compactUnigramTrie({ _tokenizer: { model: { trie: { root: {} } } } })).toBe(false);
    expect(compactUnigramTrie({ _tokenizer: {} })).toBe(false);
  });
});
