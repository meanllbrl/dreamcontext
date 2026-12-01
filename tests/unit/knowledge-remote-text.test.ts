import { describe, it, expect } from 'vitest';
// The root has no @codemirror; take the dashboard's copy (the same module remoteText.ts resolves).
import { EditorState } from '../../dashboard/node_modules/@codemirror/state/dist/index.js';
import { history, undo } from '../../dashboard/node_modules/@codemirror/commands/dist/index.js';
import { minimalChange, remoteReplace } from '../../dashboard/src/pages/knowledge/remoteText';

function run(state: EditorState, cmd: typeof undo): EditorState {
  let next = state;
  cmd({ state, dispatch: (tr) => { next = tr.state; } });
  return next;
}

describe('remoteReplace: the app\'s text is never an undo step (end review, class A)', () => {
  it('⌘Z after Claude\'s paragraph arrives takes away only the owner\'s own words', () => {
    let state = EditorState.create({ doc: 'para one\n\npara two\n', extensions: [history()] });
    // The owner types " MINE" at the end of para one.
    state = state.update({ changes: { from: 8, insert: ' MINE' }, userEvent: 'input.type' }).state;
    expect(state.doc.toString()).toBe('para one MINE\n\npara two\n');
    // A merged save brings Claude's paragraph in.
    const merged = 'para one MINE\n\npara two\n\nCLAUDE para\n';
    const spec = remoteReplace(state, merged, 13);
    expect(spec).not.toBeNull();
    state = state.update(spec!).state;
    expect(state.doc.toString()).toBe(merged);
    state = run(state, undo);
    expect(state.doc.toString()).toBe('para one\n\npara two\n\nCLAUDE para\n');
  });

  it('equal text makes no transaction', () => {
    const state = EditorState.create({ doc: 'same' });
    expect(remoteReplace(state, 'same', 0)).toBeNull();
  });

  it('clamps the caret into the new text', () => {
    const state = EditorState.create({ doc: 'long text here' });
    const next = state.update(remoteReplace(state, 'short', 99)!).state;
    expect(next.selection.main.head).toBe(5);
  });
});

describe('minimalChange', () => {
  it('equal strings -> null', () => {
    expect(minimalChange('abc', 'abc')).toBeNull();
  });

  it('changes only the differing middle', () => {
    expect(minimalChange('hello world', 'hello brave world')).toEqual({ from: 6, to: 6, insert: 'brave ' });
    expect(minimalChange('abc', '')).toEqual({ from: 0, to: 3, insert: '' });
    expect(minimalChange('', 'abc')).toEqual({ from: 0, to: 0, insert: 'abc' });
  });

  it('never splits an emoji surrogate pair', () => {
    // 😀 = 😀 and 😁 = 😁 share the high surrogate.
    const c = minimalChange('a😀b', 'a😁b')!;
    expect(c).toEqual({ from: 1, to: 3, insert: '😁' });
    // Shared low surrogate on the suffix side: 🙂 🙂 vs 𐙂 𐙂.
    const d = minimalChange('x🙂', 'x𐙂')!;
    expect(d.from).toBe(1);
    expect(d.to).toBe(3);
    expect(d.insert).toBe('𐙂');
  });

  it('applying the change always yields the new text', () => {
    const pairs: Array<[string, string]> = [['aaa', 'aa'], ['aa', 'aaa'], ['abab', 'ab'], ['😀😀', '😀'], ['x', 'y'], ['ağaç', 'ağaçlar']];
    for (const [a, b] of pairs) {
      const c = minimalChange(a, b)!;
      expect(a.slice(0, c.from) + c.insert + a.slice(c.to)).toBe(b);
    }
  });
});
