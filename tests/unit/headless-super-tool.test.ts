/**
 * A headless Super (Telegram, a wake) starts on its own tool when that tool can lead a Super
 * (plan gemini-esitlik D11, criterion 8): asked of the tool's capabilities, never of its id. The
 * default tool (Claude) is today's path, with no `tool` at all.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { claudeAdapter } from '../../src/lib/agent-runtime/adapters/claude/index.js';
import { setTestAdapters, type AgentAdapter } from '../../src/lib/agent-runtime/index.js';
import { superToolOf } from '../../src/server/headless-super.js';

const leader = (id: string, superLeader: boolean): AgentAdapter => ({
  ...claudeAdapter,
  id,
  label: id,
  storedIds: [],
  capabilities: { capabilities: { superLeader: superLeader ? { state: 'yes' } : { state: 'no', why: 'not here' } }, surfaces: {} },
});

afterEach(() => setTestAdapters(null));

describe('superToolOf', () => {
  it('the default tool and nothing at all are Claude (no tool)', () => {
    expect(superToolOf(null)).toBeNull();
    expect(superToolOf('')).toBeNull();
    expect(superToolOf(claudeAdapter.id)).toBeNull();
    expect(superToolOf(42)).toBeNull();
  });
  it('a tool that can lead a Super keeps it; one that cannot, or an unknown one, does not', () => {
    setTestAdapters([leader('fictional-lead', true), leader('fictional-follow', false)]);
    expect(superToolOf('fictional-lead')).toBe('fictional-lead');
    expect(superToolOf('fictional-follow')).toBeNull();
    expect(superToolOf('no-such-tool')).toBeNull();
  });
});
