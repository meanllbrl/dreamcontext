/**
 * The dashboard reads tools as data (plan gemini-esitlik W3 Lane A, D2, D6, D16, C5): lookups by
 * registry or stored id, the capacity row note and footer, the grey fallback line, the greyed
 * "not on this tool" control, and a third tool appearing in the picker with no dashboard edit.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { I18nProvider } from '../../dashboard/src/context/I18nContext';
import {
  BOOT_DEFAULT_TOOL, bareReason, busyNote, capOf, capacityFooter, capacityUntilOf, defaultToolId, fallbackLine, fallbackOf,
  findRuntimeTool, isDefaultTool, knownRuntimeTools, missingTitle, rememberRuntimeTools, sameTool, toolLabel, trLocative,
  type RuntimeTool,
} from '../../dashboard/src/lib/runtimeTools';
import { parseChatLine } from '../../dashboard/src/lib/chatProtocol';
import { bindChatTool, chatToolFor, chatToolParam } from '../../dashboard/src/lib/chatToolBinding';
import { ModelPicker, accountsTarget, type ModelPickerProps } from '../../dashboard/src/components/sleepy/chat/model-picker/ModelPicker';
import {
  activeRow, blockerFix, codexState, effortsFor, rowLabelFor, variantFor, variantMarked, withRuntime, type PickerToolState,
} from '../../dashboard/src/components/sleepy/chat/model-picker/pickerModel';
import { runsSurface } from '../../dashboard/src/hooks/usePickerTools';

const ROOT = join(__dirname, '..', '..', 'dashboard', 'src');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf-8');

const T0 = 1_800_000_000_000;
const TR: Record<string, string> = {
  'runtime.capacity.note': 'şu an kapasite yok',
  'runtime.capacity.footer': '{model} {n} dakika sonra yeniden denenir',
  'runtime.missing': '{where} yok: {why}',
  'runtime.busyNote': 'Tur bitince gönderilir (tur içinde mesaj {where} yok)',
  'runtime.fallback.capacity': '{from} şu an {vendor} tarafında kapasite vermiyor; bu tur {to} ile cevaplandı.',
  'runtime.fallback.capacityStopped': '{from} şu an {vendor} tarafında kapasite vermiyor; tur durdu.',
  'runtime.fallback.limit': '{from} hesabının sınırı doldu; bu tur {to} ile cevaplandı.',
  'runtime.fallback.limitStopped': '{from} hesabının sınırı doldu; tur durdu.',
  'runtime.fallback.ran': 'Önce çalışan: {tools}.',
  // Fills the genitive slot of the limit sentence: "Bu sohbetin hesabının sınırı doldu" (end review r1).
  'runtime.fallback.thisAccount': 'Bu sohbetin',
};
const t = (k: string): string => TR[k] ?? k;

const tool = (o: Partial<RuntimeTool> & Pick<RuntimeTool, 'id' | 'label'>): RuntimeTool => ({
  ready: true, capabilities: {}, accounts: [], models: [], storedIds: [], ...o,
});

const TOOLS: RuntimeTool[] = [
  tool({ id: 'claude', label: 'Claude', vendor: 'Anthropic', capabilities: { stopSubagent: { state: 'yes' } } }),
  tool({
    id: 'gemini', label: 'Gemini', vendor: 'Google', storedIds: ['antigravity'],
    capabilities: {
      stopSubagent: { state: 'no', why: "Gemini'de tek bir alt ajan durdurulamaz: Durdur bütün turu bitirir." },
      steerMidTurn: { state: 'no', why: "Gemini'de tur içinde mesaj yok: mesaj tur bitince gönderilir." },
      super: { state: 'no', why: 'Super lideri bugün yalnız Claude\'da çalışır.' },
    },
    accounts: [{ id: 'primary', label: 'Ana hesap', current: true }, { id: 'acct-0b2a', label: 'acct-0b2a', current: false }],
    models: [
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', family: 'hydrogen', efforts: [{ id: 'low', capacityUntil: T0 + 15 * 60_000 }, { id: 'high', capacityUntil: T0 + 15 * 60_000 }] },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', family: 'flash', efforts: [{ id: 'low' }, { id: 'medium', capacityUntil: T0 + 5 * 60_000 }, { id: 'high' }] },
    ],
  }),
  tool({ id: 'codex', label: 'Codex', vendor: 'OpenAI' }),
];

/** A Gemini tool row with one flat model row per sent id (`<model>-<effort>`), as `/api/agent/tools` lists it; shared by the picker cases. */
const flat = (): PickerToolState => codexState({
  tool: 'antigravity', label: 'Antigravity', ready: true, installed: true, signedIn: true, nodeOk: true,
  models: [
    { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)', efforts: [] },
    { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)', efforts: [] },
    { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)', efforts: [] },
    { id: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)', efforts: [] },
    { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', efforts: [] },
    { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B', efforts: [] },
  ],
});

afterEach(() => { rememberRuntimeTools([]); });

describe('a tool is found by its registry id or the id stored data holds', () => {
  it('maps a stored antigravity to the gemini row, and \'\' to the default tool', () => {
    expect(findRuntimeTool('antigravity', TOOLS)?.id).toBe('gemini');
    expect(findRuntimeTool('gemini', TOOLS)?.id).toBe('gemini');
    expect(findRuntimeTool('', TOOLS)?.id).toBe('claude');
    expect(findRuntimeTool('nope', TOOLS)).toBeNull();
    expect(sameTool('antigravity', 'gemini', TOOLS)).toBe(true);
    expect(sameTool('', 'claude', TOOLS)).toBe(true);
    expect(sameTool('codex', 'gemini', TOOLS)).toBe(false);
    expect(toolLabel('antigravity', TOOLS)).toBe('Gemini');
  });

  it('the default tool is the registry\'s first; before the route answers, the boot default', () => {
    expect(isDefaultTool('claude', TOOLS)).toBe(true);
    expect(isDefaultTool('antigravity', TOOLS)).toBe(false);
    expect(isDefaultTool('', TOOLS)).toBe(true);
    expect(isDefaultTool(BOOT_DEFAULT_TOOL, [])).toBe(true);
    expect(defaultToolId([])).toBe(BOOT_DEFAULT_TOOL);
    rememberRuntimeTools(TOOLS);
    expect(knownRuntimeTools()).toHaveLength(3);
    expect(isDefaultTool('codex')).toBe(false);
  });

  it('an undeclared capability or an unknown tool reads as yes: only a tool that says no greys a control', () => {
    expect(capOf('codex', 'stopSubagent', TOOLS)).toEqual({ state: 'yes' });
    expect(capOf('nope', 'stopSubagent', TOOLS)).toEqual({ state: 'yes' });
    expect(capOf('antigravity', 'stopSubagent', TOOLS).state).toBe('no');
  });

  it('a bound chat keeps its tool id; the default tool is never bound', () => {
    bindChatTool('c1', 'antigravity');
    expect(chatToolFor('c1')).toBe('antigravity');
    expect(chatToolParam('c1')).toBe('&tool=antigravity');
    bindChatTool('c2', BOOT_DEFAULT_TOOL);
    expect(chatToolFor('c2')).toBe('');
    expect(chatToolParam('c2')).toBe('');
    bindChatTool('c1', '');
    expect(chatToolFor('c1')).toBe('');
  });
});

describe('D16: a control the tool lacks stays, greyed, and says why', () => {
  it('names the tool once, in Turkish', () => {
    expect(trLocative('Gemini')).toBe("Gemini'de");
    expect(trLocative('Codex')).toBe("Codex'te");
    expect(trLocative('Grok')).toBe("Grok'ta");
    expect(bareReason("Gemini'de tek bir alt ajan durdurulamaz: Durdur bütün turu bitirir.", 'Gemini')).toBe('tek bir alt ajan durdurulamaz; Durdur bütün turu bitirir.');
    expect(missingTitle('antigravity', 'stopSubagent', t, TOOLS)).toBe("Gemini'de yok: tek bir alt ajan durdurulamaz; Durdur bütün turu bitirir.");
    expect(missingTitle('claude', 'stopSubagent', t, TOOLS)).toBeNull();
  });

  it('the composer says a message waits for the turn on a tool with no message inside a turn', () => {
    expect(busyNote('antigravity', t, TOOLS)).toBe("Tur bitince gönderilir (tur içinde mesaj Gemini'de yok)");
    expect(busyNote('claude', t, TOOLS)).toBeNull();
  });

  it('a chat on an OpenRouter model is named OpenRouter in these lines, never Codex (D7)', () => {
    const noStop = TOOLS.map((x) => (x.id === 'codex' ? { ...x, capabilities: { stopSubagent: { state: 'no' as const, why: 'no single stop' }, steerMidTurn: { state: 'no' as const } } } : x));
    const or = 'deepseek/deepseek-v4.1-flash-1214';
    expect(missingTitle('codex', 'stopSubagent', t, noStop, or)).toBe("OpenRouter'da yok: no single stop");
    expect(busyNote('codex', t, noStop, or)).toBe("Tur bitince gönderilir (tur içinde mesaj OpenRouter'da yok)");
    expect(missingTitle('codex', 'stopSubagent', t, noStop, 'gpt-6.3-astra')).toBe("Codex'te yok: no single stop");
  });

  it('a running row of a tool that cannot stop one sub-agent wears a greyed Stop with the reason, never none', () => {
    const card = read('components/sleepy/chat/SubAgentCard.tsx');
    expect(card).toMatch(/\{!onStop && stopMissing && run\.status === 'running' && \(/);
    expect(card).toMatch(/aria-disabled="true"/);
    expect(card).toMatch(/title=\{stopMissing\}/);
    const pane = read('components/sleepy/ChatPane.tsx');
    expect(pane).toMatch(/missingTitle\(session\.tool, 'stopSubagent', t, /);
    expect(pane).toMatch(/onStop=\{stopMissing \? undefined : handleStopShell\}/);
    expect(pane).toMatch(/busyPlaceholder=\{turnNote \?\? undefined\}/);
    expect(read('components/sleepy/chat/Composer.tsx')).toMatch(/busy && \(busyPlaceholder \|\| !glass\) \? busyPlaceholder \?\? /);
    // Kept visible: the shared button style hides a non-danger button until hover.
    expect(read('components/sleepy/chat/cards.css')).toMatch(/\.chat-subagents-stop\.is-missing,[\s\S]*?opacity: 1;/);
  });
});

describe('capacity marks in the picker (D6, C5: per exact sent id)', () => {
  it('a sent id is marked by its own effort; a model id only when every effort is', () => {
    expect(capacityUntilOf('antigravity', 'gemini-4-hydrogen-high', null, T0, TOOLS)).toBe(T0 + 15 * 60_000);
    expect(capacityUntilOf('antigravity', 'gemini-3.8-flash-medium', null, T0, TOOLS)).toBe(T0 + 5 * 60_000);
    expect(capacityUntilOf('antigravity', 'gemini-3.8-flash-high', null, T0, TOOLS)).toBeNull();
    expect(capacityUntilOf('antigravity', 'gemini-4-hydrogen', null, T0, TOOLS)).toBe(T0 + 15 * 60_000);
    expect(capacityUntilOf('antigravity', 'gemini-3.8-flash', null, T0, TOOLS)).toBeNull();
    expect(capacityUntilOf('antigravity', 'gemini-3.8-flash', 'medium', T0, TOOLS)).toBe(T0 + 5 * 60_000);
    // Expired.
    expect(capacityUntilOf('antigravity', 'gemini-4-hydrogen-high', null, T0 + 16 * 60_000, TOOLS)).toBeNull();
  });

  it('the footer counts the minutes left', () => {
    expect(capacityFooter('Gemini 4 Hydrogen', T0 + 15 * 60_000, t, T0)).toBe('Gemini 4 Hydrogen 15 dakika sonra yeniden denenir');
    expect(capacityFooter('Gemini 4 Hydrogen', T0 + 61_000, t, T0)).toBe('Gemini 4 Hydrogen 2 dakika sonra yeniden denenir');
  });


  it('rows are one per MODEL, each effort a chip with the exact id it sends and its own mark (drawings 1, 2)', () => {
    const [s] = withRuntime([flat()], TOOLS, t, { now: T0 });
    expect(s!.label).toBe('Gemini');
    const rows = [...s!.current, ...s!.legacy];
    expect(rows.map((m) => m.id)).toEqual(['gemini-4-hydrogen', 'gemini-3.8-flash', 'gpt-oss-120b-medium']);
    expect(rows[0]!.variants).toEqual([
      { effort: 'low', id: 'gemini-4-hydrogen-low', until: T0 + 15 * 60_000 },
      { effort: 'high', id: 'gemini-4-hydrogen-high', until: T0 + 15 * 60_000 },
    ]);
    // Per effort, never collapsed: only Flash's medium is marked.
    expect(rows[1]!.variants!.map((v) => [v.id, v.until ?? null])).toEqual([
      ['gemini-3.8-flash-low', null], ['gemini-3.8-flash-medium', T0 + 5 * 60_000], ['gemini-3.8-flash-high', null],
    ]);
    // A model the route does not name stays its own row.
    expect(rows[2]!.variants).toBeUndefined();
    // The chat's effort setting is never touched: a grouped row has no efforts of its own.
    expect(effortsFor(s!, 'gemini-3.8-flash-high')).toEqual([]);
    expect(activeRow(s!, 'gemini-3.8-flash-high')?.id).toBe('gemini-3.8-flash');
    expect(rowLabelFor(s!, 'gemini-3.8-flash-high')).toBe('Gemini 3.8 Flash (high)');
  });

  it('a click on a row picks the id at the chat\'s effort; the note follows that exact id\'s mark', () => {
    const [s] = withRuntime([flat()], TOOLS, t, { now: T0 });
    const flash = s!.current.find((m) => m.id === 'gemini-3.8-flash')!;
    const hydrogen = s!.current.find((m) => m.id === 'gemini-4-hydrogen')!;
    expect(variantFor(flash, 'high', T0)?.id).toBe('gemini-3.8-flash-high');
    expect(variantMarked(variantFor(flash, 'high', T0), T0)).toBe(false);
    expect(variantMarked(variantFor(flash, 'medium', T0), T0)).toBe(true);
    expect(variantMarked(variantFor(hydrogen, 'high', T0), T0)).toBe(true);
    // At an effort the model lacks: its highest unmarked one, else its highest.
    expect(variantFor(flash, 'xhigh', T0)?.id).toBe('gemini-3.8-flash-high');
    expect(variantFor(hydrogen, 'medium', T0)?.id).toBe('gemini-4-hydrogen-high');
  });

  it('a saved job\'s chip lists a tool only when its surface capability is not no', () => {
    expect(runsSurface('antigravity', 'board-quick', [tool({ id: 'gemini', label: 'Gemini', storedIds: ['antigravity'], capabilities: { 'board-quick': { state: 'partial', why: 'x' } } })])).toBe(true);
    expect(runsSurface('antigravity', 'super', TOOLS)).toBe(false);
    // Undeclared is not listed.
    expect(runsSurface('codex', 'super', TOOLS)).toBe(false);
    const hook = read('hooks/usePickerTools.ts');
    expect(hook).not.toMatch(/antigravity|OPT_IN/);
    // One read per chip: its surface's list, or every tool filtered to the surface plus its locked ones (D16).
    expect(read('components/settings/window/ModelChip.tsx')).toMatch(/usePickerTools\(isDefaultTool\(value\.tool\) \? value\.model : '', \{ surface: lockedIds\.length \? undefined : surface \?\? null \}\)/);
    expect(read('components/whiteboard/BoardChats.tsx')).toContain('surface="board-quick"');
    expect(read('components/whiteboard/BoardSuperField.tsx')).toContain('surface="board-quick"');
  });

  it('a third tool the route lists appears in a chat\'s picker with no dashboard edit, and never in a job\'s chip', () => {
    const echo = tool({ id: 'echo', label: 'Echo', models: [{ id: 'echo-big', label: 'Echo Big', family: 'big', efforts: [{ id: 'low' }, { id: 'high' }] }] });
    const chat = withRuntime([flat()], [...TOOLS, echo], t, { now: T0, addUnlisted: true });
    expect(chat.map((x) => x.tool)).toEqual(['antigravity', 'claude', 'codex', 'echo']);
    expect(chat.at(-1)).toMatchObject({ label: 'Echo', ready: true, current: [{ tool: 'echo', id: 'echo-big', label: 'Echo Big', efforts: ['low', 'high'] }] });
    const job = withRuntime([flat()], [...TOOLS, echo], t, { now: T0, addUnlisted: false });
    expect(job.map((x) => x.tool)).toEqual(['antigravity']);
  });

  it('with no route answer the picker is exactly as before', () => {
    const s = flat();
    expect(withRuntime([s], [], t)).toEqual([s]);
  });

  it('fixes and account tabs are data, not a branch per tool', () => {
    expect(blockerFix('signed-out', 'antigravity')).toBe('antigravity-signin');
    expect(blockerFix('signed-out', 'echo')).toBeNull();
    expect(accountsTarget('antigravity')).toBe('accounts-antigravity');
    expect(accountsTarget(BOOT_DEFAULT_TOOL)).toBe('accounts');
  });
});

describe('the picker draws the note and the footer (approved drawings 1 and 2)', () => {
  const base = (tools: PickerToolState[]): ModelPickerProps => ({
    tools, currentTool: 'antigravity', model: 'gemini-3.8-flash-high', effort: '',
    onModelChange: () => {}, onEffortChange: () => {}, onCrossTool: () => {},
    accounts: [], activeAccountId: '', onOpenSettings: () => {}, close: () => {},
  });
  const html = (p: ModelPickerProps) => renderToStaticMarkup(createElement(I18nProvider, null, createElement(ModelPicker, p)));

  it('the marked row says "şu an kapasite yok", stays pickable; the chips pick exact ids; the footer says when it is tried again', () => {
    const tools = withRuntime([flat()], TOOLS, t, { now: T0 });
    const out = html({ ...base(tools), now: T0 });
    // The provider renders in English here; the Turkish words are pinned in the i18n table below.
    expect(out).toContain('data-testid="model-picker-row-note"');
    expect(out).toContain('no capacity right now');
    expect(out).toContain('data-testid="model-picker-capacity-foot"');
    expect(out).toContain('Gemini 4 Hydrogen is tried again in 15 minutes');
    expect(out).toContain('>Gemini<');
    // One row per model, named by its model, never "(High)".
    expect(out).toContain('<span class="mp-row-name">Gemini 3.8 Flash</span>');
    expect(out).not.toContain('Gemini 3.8 Flash (High)');
    // The chat's model's efforts as chips, each its own sent id; the one in use is on; a marked one says so.
    expect(out).toContain('data-testid="model-picker-variants"');
    expect(out).toMatch(/aria-checked="true"[^>]*data-variant="gemini-3\.8-flash-high"|data-variant="gemini-3\.8-flash-high"[^>]*aria-checked="true"/);
    expect(out).toMatch(/class="mp-effort is-marked"[^>]*data-variant="gemini-3\.8-flash-medium"/);
    // The marked row is not disabled: the owner may still try it.
    expect(out).not.toMatch(/disabled=""[^>]*>[^<]*<span class="mp-row-name">Gemini 4 Hydrogen/);
  });

  it('a tool this surface cannot run on is passive in the rail and says why, never hidden', () => {
    const tools = withRuntime([codexState({ tool: 'antigravity', label: 'Antigravity', ready: true, installed: true, signedIn: true, nodeOk: true, models: [] })], TOOLS, t, { now: T0 });
    const out = html({ ...base(tools), currentTool: 'claude', unavailable: { antigravity: 'Super lideri bugün yalnız Claude\'da çalışır.' } });
    expect(out).toMatch(/data-tool="antigravity"/);
    expect(out).toContain('Gemini (Super lideri bugün yalnız Claude&#x27;da çalışır.)');
  });
});

describe('the grey fallback line (C5 frame, D6 words; approved drawing 3)', () => {
  const capacity = { type: 'system', subtype: 'dc_fallback', reason: 'capacity', from: { model: 'gemini-4-hydrogen', effort: 'high', account: 'primary' }, to: { model: 'gemini-3.8-flash', effort: 'high', account: 'primary' }, ranTools: [] };

  it('the chat parses the frame into its own event', () => {
    const ev = parseChatLine(JSON.stringify(capacity));
    expect(ev).toEqual({ kind: 'fallback', frame: { reason: 'capacity', from: capacity.from, to: capacity.to, ranTools: [] } });
    expect(parseChatLine(JSON.stringify({ ...capacity, from: null }))).toMatchObject({ kind: 'ignored' });
  });

  it('says the D6 capacity sentence with the tool\'s own names and vendor', () => {
    expect(fallbackLine(fallbackOf(capacity)!, 'antigravity', t, TOOLS))
      .toBe('Gemini 4 Hydrogen şu an Google tarafında kapasite vermiyor; bu tur Gemini 3.8 Flash (high) ile cevaplandı.');
  });

  it('says the D6 limit sentence with the accounts\' labels, never an email', () => {
    const limit = { ...capacity, reason: 'limit', from: { model: 'm', effort: null, account: 'primary' }, to: { model: 'm', effort: null, account: 'acct-0b2a' } };
    expect(fallbackLine(fallbackOf(limit)!, 'antigravity', t, TOOLS)).toBe('Ana hesap hesabının sınırı doldu; bu tur acct-0b2a ile cevaplandı.');
  });

  it('a stopped ladder says what already ran', () => {
    const stopped = { ...capacity, to: null, ranTools: ['Bash', 'Edit'] };
    expect(fallbackLine(fallbackOf(stopped)!, 'antigravity', t, TOOLS))
      .toBe('Gemini 4 Hydrogen şu an Google tarafında kapasite vermiyor; tur durdu. Önce çalışan: Bash, Edit.');
  });

  it('the adapter\'s own sentence, when the frame carries one, wins', () => {
    expect(fallbackLine(fallbackOf({ ...capacity, text: 'Kendi cümlesi.' })!, 'antigravity', t, TOOLS)).toBe('Kendi cümlesi.');
  });

  it('is drawn where it happened, as one line, from the conversation model', () => {
    const session = read('components/sleepy/chatSession.ts');
    expect(session).toMatch(/case 'fallback': \{/);
    expect(session).toMatch(/fallbacks\?: Array<\{ at: number; frame: FallbackWire \}>;/);
    const pane = read('components/sleepy/ChatPane.tsx');
    expect(pane).toMatch(/<FallbackLine key=\{`notice-fallback-\$\{i\}`\} frame=\{f\.frame\} tool=\{session\.tool\} \/>/);
    expect(read('components/sleepy/chat/Banners.tsx')).toMatch(/export function FallbackLine\(/);
  });

  it('the Turkish copy is the approved one, with no em dash', () => {
    const i18n = read('context/I18nContext.tsx');
    for (const k of Object.keys(TR)) expect(i18n).toContain(`'${k}': '${TR[k]!.replace(/'/g, "\\'")}'`);
    expect(Object.values(TR).join(' ')).not.toContain('—');
  });
});

describe('the dashboard reads the route through one hook', () => {
  it('useRuntimeTools fetches /agent-runtime/tools and remembers the list', () => {
    const hooks = read('hooks/useAgentCapabilities.ts');
    expect(hooks).toMatch(/export function useRuntimeTools\(\)/);
    expect(hooks).toMatch(/api\.get<RuntimeToolsResponse>\('\/agent-runtime\/tools'\)/);
    expect(hooks).toMatch(/rememberRuntimeTools\(tools\)/);
  });

  it('the picker, the Super cards and the settings chip share one builder over it', () => {
    expect(read('hooks/usePickerTools.ts')).toMatch(/return withRuntime\(states, rt, t, \{ effort, addUnlisted \}\);/);
    expect(read('components/sleepy/ChatPaneHost.tsx')).toMatch(/usePickerTools\(undefined, \{ addUnlisted: true, effort, modelConfig: claudeConfig, tools \}\)/);
    expect(read('components/sleepy/ChatPaneHost.tsx')).toMatch(/capOf\(x\.tool, 'super', /);
  });
});
