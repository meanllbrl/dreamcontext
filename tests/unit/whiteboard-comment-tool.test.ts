/**
 * The board's Comment tool is one of Excalidraw's tools (owner, 3 Dec): on, it is Excalidraw's
 * active tool (the select tool no longer lit beside it); any other tool closes it; closed from
 * the layer, the tool that was on before comes back.
 */
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMENT_TOOL, commentPress, isCommentTool, leftCommentTool, toolBefore } from '../../dashboard/src/components/whiteboard/commentsLogic.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const comment = { type: 'custom', customType: COMMENT_TOOL };

describe('the Comment tool in Excalidraw\'s tool state', () => {
  it('knows its own tool and no other', () => {
    expect(isCommentTool(comment)).toBe(true);
    expect(isCommentTool({ type: 'selection', customType: null })).toBe(false);
    expect(isCommentTool({ type: 'custom', customType: 'laser-note' })).toBe(false);
    expect(isCommentTool(undefined)).toBe(false);
  });

  it('closes when Excalidraw moves to any other tool, only after it was on', () => {
    for (const type of ['selection', 'hand', 'rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'image', 'eraser', 'frame', 'laser']) {
      expect(leftCommentTool(true, { type })).toBe(true);
    }
    // A change that lands before the switch (the old select tool) never closes it.
    expect(leftCommentTool(false, { type: 'selection' })).toBe(false);
    expect(leftCommentTool(true, comment)).toBe(false);
    expect(leftCommentTool(true, undefined)).toBe(false);
  });

  it('gives back the tool that was on before it', () => {
    expect(toolBefore({ type: 'rectangle' })).toEqual({ type: 'rectangle' });
    expect(toolBefore({ type: 'hand' })).toEqual({ type: 'hand' });
    expect(toolBefore(comment)).toEqual({ type: 'selection' });
    expect(toolBefore({ type: 'image' })).toEqual({ type: 'selection' });
    expect(toolBefore(undefined)).toEqual({ type: 'selection' });
  });

  it('the layer hands the tool to Excalidraw and follows its changes', () => {
    const src = readFileSync(join(ROOT, 'dashboard/src/components/whiteboard/CommentsLayer.tsx'), 'utf-8');
    expect(src).toMatch(/setTool\(\{ type: 'custom', customType: COMMENT_TOOL \}\)/);
    expect(src).toMatch(/leftCommentTool\(seen, t\)/);
  });
});

describe('commentPress (one press: the tool and the panel)', () => {
  const off = { mode: false, panel: false };
  const on = { mode: true, panel: true };

  it('the first press turns both on, the second both off', () => {
    for (const via of ['button', 'key'] as const) {
      expect(commentPress(off, via, false)).toEqual(on);
      expect(commentPress(on, via, false)).toEqual(off);
    }
  });

  it('a panel left open by another tool: one press turns the tool on and keeps it', () => {
    expect(commentPress({ mode: false, panel: true }, 'button', false)).toEqual(on);
  });

  it('the panel closed by X: the button brings it back, C closes the tool', () => {
    expect(commentPress({ mode: true, panel: false }, 'button', false)).toEqual(on);
    expect(commentPress({ mode: true, panel: false }, 'key', false)).toEqual(off);
  });

  it('a phone: the tool alone, on and off', () => {
    expect(commentPress(off, 'button', true)).toEqual({ mode: true, panel: false });
    expect(commentPress({ mode: true, panel: false }, 'button', true)).toEqual(off);
  });
});
