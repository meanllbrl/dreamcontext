/**
 * `chatPermissionParts(spec)` (plan gemini-esitlik W2 Lane A): the permission half of a chat
 * child's argv, which `startChatSession` builds and the Claude adapter derives a Gemini chat's
 * policy from. Each case below holds the argv byte-identical to the composition `startChatSession`
 * used before the spec (the legacy expression, restated literally), so Claude's argv never moves.
 */
import { describe, expect, it } from 'vitest';
import {
  assistantAllowedTools, assistantSettingArgs, bridgeOpenRefusal, chatChildArgs, chatDeniedToolArgs, chatPermissionParts,
  permissionModeFor, policyBridgeMode, superAllowedTools, withSurfaceSpec, type ChatChildArgParts,
} from '../../src/server/routes/agent-chat.js';
import { decodeSurfaceSpec, encodeSurfaceSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import { levelPermissionArgs } from '../../src/lib/agents/permission.js';
import type { CapState, SurfaceSpec } from '../../src/lib/agent-runtime/contract.js';

const P = '/work/fictional-project';
const REST = {
  briefingArg: ['--append-system-prompt-file', '/tmp/brief.md'], agentsArg: [], idArg: ['--session-id', '00000000-0000-4000-8000-000000000123'],
  model: 'sonnet', effort: 'medium', mcpArgs: ['--mcp-config', '$DREAMCONTEXT_MCP_CFG_0'],
} satisfies Partial<ChatChildArgParts>;

/** The legacy composition, literally as `startChatSession` wrote it before `chatPermissionParts`. */
function legacy(o: {
  app?: { permissionMode: string; allowed: string[]; settingSources: string | null; addDirs: string[]; denied: string[] } | null;
  envelopeArgs?: string[] | null; envelopeExtra?: string[]; fallbackMode: string; assistant?: 'ask' | 'auto' | 'bypass' | null;
  isSuper?: boolean; bypass?: boolean; scopedCard?: boolean;
}): string[] {
  const app = o.app ?? null;
  return chatChildArgs({
    permissionArgs: app ? ['--permission-mode', app.permissionMode] : o.envelopeArgs ?? ['--permission-mode', o.fallbackMode],
    extraArgs: app ? [] : o.envelopeExtra ?? [],
    allowed: app?.allowed ?? [],
    settingSources: app?.settingSources ?? null,
    addDirs: app?.addDirs ?? [],
    ...REST,
    assistantTools: o.assistant ? assistantAllowedTools(o.assistant) : [],
    superTools: superAllowedTools(!!o.isSuper, !!o.bypass),
    deniedArgs: chatDeniedToolArgs(!!o.scopedCard, app?.denied),
    assistantSettingArgs: assistantSettingArgs(!!o.assistant),
  });
}

const viaSpec = (spec: SurfaceSpec): string[] => chatChildArgs({ ...chatPermissionParts(spec), ...REST });
const spec = (o: Partial<SurfaceSpec>): SurfaceSpec => ({ surface: 'chat', cwd: P, projectRoot: P, ...o });

describe('chatPermissionParts keeps the Claude argv byte-identical', () => {
  it('a plain chat at Auto and at Bypass', () => {
    expect(viaSpec(spec({ mode: permissionModeFor(false), paneBypass: false }))).toEqual(legacy({ fallbackMode: 'auto' }));
    expect(viaSpec(spec({ mode: permissionModeFor(true), paneBypass: true }))).toEqual(legacy({ fallbackMode: 'bypassPermissions', bypass: true }));
  });
  it('the Super at Auto carries its verbs, at Bypass none', () => {
    expect(viaSpec(spec({ surface: 'super', isSuper: true, mode: 'auto' }))).toEqual(legacy({ fallbackMode: 'auto', isSuper: true }));
    expect(viaSpec(spec({ surface: 'super', isSuper: true, mode: 'bypassPermissions', paneBypass: true }))).toEqual(legacy({ fallbackMode: 'bypassPermissions', isSuper: true, bypass: true }));
  });
  it("a member's tab runs its level argv (the envelope's), whatever the pane", () => {
    const levelArgs = levelPermissionArgs('balanced', 'chat');
    expect(viaSpec(spec({ mode: 'bypassPermissions', paneBypass: true, extra: { permissionArgs: levelArgs } }))).toEqual(legacy({ envelopeArgs: levelArgs, fallbackMode: 'bypassPermissions', bypass: true }));
    // The same argv from the level alone (what the derivation is given).
    expect(viaSpec(spec({ paneBypass: true, level: 'balanced' }))).toEqual(legacy({ envelopeArgs: levelArgs, fallbackMode: 'bypassPermissions', bypass: true }));
  });
  it('a scoped card: its board rules, no chat denies', () => {
    const board = ['--permission-mode', 'default', '--setting-sources', 'project', '--allowedTools', 'Read', 'Bash(dreamcontext snapshot:*)'];
    expect(viaSpec(spec({ surface: 'card-chat', mode: 'auto', extra: { permissionArgs: board, scopedCard: true } }))).toEqual(legacy({ envelopeArgs: board, fallbackMode: 'auto', scopedCard: true }));
  });
  it('an attached card capped at its level, with its home-board read deny', () => {
    const extra = ['--disallowedTools', 'Read(**/.env*)'];
    expect(viaSpec(spec({ mode: 'default', cardLevel: 'default', extra: { extraArgs: extra } }))).toEqual(legacy({ fallbackMode: 'default', envelopeExtra: extra }));
  });
  it("an app's conversation: its envelope", () => {
    const app = { permissionMode: 'dontAsk', allowed: ['Read', 'Bash(dreamcontext apps tools:*)'], settingSources: 'project', addDirs: ['/work/fictional-app'], denied: ['WebFetch'] };
    expect(viaSpec(spec({ mode: 'auto', addDirs: app.addDirs, extra: { app: { permissionMode: app.permissionMode, allowed: app.allowed, settingSources: app.settingSources, denied: app.denied } } })))
      .toEqual(legacy({ app, fallbackMode: 'auto' }));
  });
  it("the Assistant: its autonomy's mode, verbs and setting sources", () => {
    for (const a of ['ask', 'auto', 'bypass'] as const) {
      const mode = a === 'bypass' ? 'bypassPermissions' : a === 'auto' ? 'auto' : 'default';
      expect(viaSpec(spec({ mode, extra: { assistantAutonomy: a } })), a).toEqual(legacy({ fallbackMode: mode, assistant: a }));
    }
  });
});

describe('bridgeOpenRefusal asks the tool, never its id', () => {
  const caps = (yes: string[]) => (_tool: string, name: string): CapState => (yes.includes(name) ? { state: 'yes' } : { state: 'no', why: `${name}: no` });
  it('a plain chat always opens; the Assistant never', () => {
    expect(bridgeOpenRefusal({ tool: 'x', assistant: false, card: false, chatAgent: false, mode: 'basic', capability: caps([]) })).toBeNull();
    expect(bridgeOpenRefusal({ tool: 'x', assistant: true, card: false, chatAgent: false, mode: 'assistant', capability: caps(['superLeader', 'memberChat', 'cardChat']) })).toMatch(/Claude/);
  });
  it('the Super leader, a member tab and a card each need their capability', () => {
    expect(bridgeOpenRefusal({ tool: 'x', assistant: false, card: false, chatAgent: false, mode: 'super', capability: caps([]) })).toBe('superLeader: no');
    expect(bridgeOpenRefusal({ tool: 'x', assistant: false, card: false, chatAgent: false, mode: 'super', capability: caps(['superLeader']) })).toBeNull();
    expect(bridgeOpenRefusal({ tool: 'x', assistant: false, card: false, chatAgent: true, mode: 'basic', capability: caps([]) })).toBe('memberChat: no');
    expect(bridgeOpenRefusal({ tool: 'x', assistant: false, card: true, chatAgent: false, mode: 'basic', capability: caps(['memberChat']) })).toBe('cardChat: no');
    // A member's own Super needs both.
    expect(bridgeOpenRefusal({ tool: 'x', assistant: false, card: false, chatAgent: true, mode: 'super', capability: caps(['superLeader']) })).toBe('memberChat: no');
  });
});

describe('the bridge line carries the spec, never a policy', () => {
  const s = spec({ surface: 'super', isSuper: true, mode: 'auto', addDirs: ['/work/fictional-app'] });
  it('the spec goes before the variadic --extra-root', () => {
    const cmd = withSurfaceSpec({ file: '/n', args: ['/cli', 't3-chat', '--tool', 'antigravity', '--extra-root', '/a', '/b'] }, s);
    const at = cmd.args.indexOf('--surface-spec');
    expect(at).toBeGreaterThan(0);
    expect(cmd.args.indexOf('--extra-root')).toBe(at + 2);
    expect(cmd.args.slice(-2)).toEqual(['/a', '/b']);
    expect(decodeSurfaceSpec(cmd.args[at + 1])).toEqual(s);
    // Shell-inert inside the login-shell script's double quotes.
    expect(cmd.args[at + 1]).toMatch(/^[A-Za-z0-9_-]+$/);
  });
  it('no --extra-root: appended', () => {
    expect(withSurfaceSpec({ file: '/n', args: ['/cli', 't3-chat'] }, s).args.slice(-2)[0]).toBe('--surface-spec');
  });
  it('a malformed or out-of-schema spec reads as null', () => {
    expect(decodeSurfaceSpec(undefined)).toBeNull();
    expect(decodeSurfaceSpec('not base64!')).toBeNull();
    expect(decodeSurfaceSpec(Buffer.from('[1]').toString('base64url'))).toBeNull();
    expect(decodeSurfaceSpec(encodeSurfaceSpec({ ...s, cwd: 'relative' }))).toBeNull();
    expect(decodeSurfaceSpec(encodeSurfaceSpec({ ...s, surface: 'Not A Surface' }))).toBeNull();
    expect(decodeSurfaceSpec(encodeSurfaceSpec({ ...s, addDirs: ['rel'] }))).toBeNull();
    expect(decodeSurfaceSpec(encodeSurfaceSpec({ ...s, isSuper: 'yes' as never }))).toBeNull();
  });
});

describe('policyBridgeMode', () => {
  it('Bypass only when the adapter mapped the policy to it', () => {
    expect(policyBridgeMode('bypassPermissions', ['--permission-mode', 'bypassPermissions'])).toBe('bypassPermissions');
    // A Bypass with something taken away (sleep-like denies) is never shown as Bypass.
    expect(policyBridgeMode('default', ['--permission-mode', 'bypassPermissions'])).toBe('auto');
    expect(policyBridgeMode('default', ['--permission-mode', 'auto'])).toBe('auto');
    expect(policyBridgeMode('default', ['--permission-mode', 'default'])).toBe('default');
    expect(policyBridgeMode('default', [])).toBe('default');
  });
});
