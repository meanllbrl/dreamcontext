/**
 * Settings window → Models (task settings-konuya-gore-17-menuye…, wave 3): one chip per job on
 * its existing key, sleep helpers that follow the Sleep line until pinned, one tab per tool with
 * its own accounts and limit rules, and no select anywhere.
 *
 * The Sleep row pinned here is V2's. A memory V1 project (plan hafiza-v2-ayar) gets 8a99127b4's
 * Sleep line and helper chips from dashboard/src/memory-v1/JobChipV1.tsx, pinned in
 * tests/unit/memory-v1-dashboard/sleep-settings-and-models.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { thresholdChoices } from '../../dashboard/src/components/settings/window/ToolRules';

const read = (rel: string) => readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', rel), 'utf-8');
const chip = read('components/settings/window/ModelChip.tsx');
const jobs = read('components/settings/window/JobChip.tsx');
const page = read('components/settings/window/pages/ModelsPage.tsx');
const rules = read('components/settings/window/ToolRules.tsx');
const win = read('components/settings/window/SettingsWindow.tsx');

describe('one chip per job', () => {
  it('every job writes its existing key', () => {
    // Chat: the tool and that tool's own default, through the settings' one patch rule
    // (agentSettings.ts `chatDefaultPatch`, pinned in dashboard-tools-as-data.test.ts).
    expect(jobs).toMatch(/onPick=\{\(tool, model\) => write\(chatDefaultPatch\(tool, model\)\)\}/);
    expect(jobs).toMatch(/onEffort=\{\(effort\) => write\(chatDefaultEffortPatch\(cfg, effort\)\)\}/);
    // Super: its tool WITH its model, one pair (agentSettings.ts `superDefaultPatch`, end review r1).
    expect(jobs).toMatch(/write\(superDefaultPatch\(to, model, to === saved\.tool \? undefined : ''\)\)/);
    expect(jobs).toMatch(/write\(\{ superEffort: effort \}\)/);
    expect(jobs).toMatch(/saveProfile\(patch\)/);
    // Sleep: the one write (useConfig.ts `sleepModelPatch`), through /api/config.
    expect(jobs).toMatch(/update\.mutateAsync\(sleepModelPatch\(field, value\)\)/);
  });

  it('Super, Assistant and Sleep show every other tool passive with the reason, from data (D14)', () => {
    // The Super chip writes a tool the setting stores with its model; every other tool is passive (`others`, by capability).
    expect(jobs).toMatch(/!isDefaultTool\(id, runtime\) && !savesDefault\(id\)/);
    expect(jobs).toMatch(/lockedTools: others, \.\.\.\(saved\.tool \? \{\} : \{ efforts: \[\.\.\.SUPER_EFFORT_CHOICES\] \}\)/);
    expect(jobs).toMatch(/lockedTools: othersLocked\(runtime, t\('shell\.sw\.locked\.assistant'\)\)/);
    // One Sleep row (D20): one chip, never a helper row per sleep agent.
    expect(jobs.match(/lockedTools: othersLocked\(runtime, t\('shell\.sw\.locked\.sleep'\)\)/g)?.length).toBe(1);
    expect(jobs).not.toMatch(/\bcodex:/);
    expect(jobs).toMatch(/efforts: \[\.\.\.SLEEP_EFFORT_OPTIONS\]/);
  });

  it('a pick writes a saved default only: no chat is touched and no select is drawn', () => {
    for (const src of [chip, jobs, page, rules]) {
      expect(src).not.toMatch(/<select/);
      expect(src).not.toMatch(/setModel\(|onModelChange=\{onModelChange\}|pickTool\(/);
    }
    // The caller's target, plus OpenRouter locked with its reason on a passive chip.
    expect(chip).toMatch(/: target \?\? \{\};/);
    expect(chip).toMatch(/target=\{pickerTarget\}/);
  });

  it('Esc closes the picker only: the window steps aside for `.sw-popover`', () => {
    expect(chip).toMatch(/className="sw-popover"/);
    const at = chip.indexOf("if (e.key !== 'Escape') return;");
    expect(chip.slice(at, at + 200)).toMatch(/e\.stopPropagation\(\);\s*setOpen\(false\);/);
    expect(win).toMatch(/document\.querySelector\('\.sw-popover, \[data-sw-modal\], \.sw \.ss-pop'\)/);
  });

  it('every page\'s model row is the same chip', () => {
    expect(win).toMatch(/<JobChip job=\{job\}/);
  });
});

describe('one Sleep row (D20)', () => {
  it('shows what the coordinator runs on and writes the line with its pin cleared', async () => {
    expect(jobs).toMatch(/const cur = sleepModelView\(config\?\.sleep\);/);
    expect(jobs).not.toMatch(/inherited=\{!pinned\}|sleep: \{ specialists: \{ \[name\]/);
    const { sleepModelView, sleepModelPatch, SLEEP_AGENT } = await import('../../dashboard/src/hooks/useConfig');
    // The coordinator's pin outranks the line; without one, the line shows.
    expect(sleepModelView({ model: 'sonnet', specialists: { [SLEEP_AGENT]: { model: 'opus' } } } as never).model).toBe('opus');
    expect(sleepModelView({ model: 'sonnet' } as never).model).toBe('sonnet');
    expect(sleepModelView(undefined)).toEqual({ model: '', effort: '' });
    // A pick sets the line and clears the pin for that field; empty returns to the installed default.
    expect(sleepModelPatch('model', 'opus')).toEqual({ sleep: { model: 'opus', specialists: { [SLEEP_AGENT]: { model: null } } } });
    expect(sleepModelPatch('effort', '')).toEqual({ sleep: { effort: null, specialists: { [SLEEP_AGENT]: { effort: null } } } });
  });
});

describe('tool tabs', () => {
  // Plan gemini-esitlik W3: the tabs are the registry's tools as data (`/api/agent-runtime/tools`),
  // never a list kept by hand, so a new adapter gets its tab with no edit here.
  it('Defaults, then one tab per registered tool in registry order; OpenCode is gone', async () => {
    const { modelsTabs } = await import('../../dashboard/src/components/settings/window/pages/ModelsPage');
    const rt = (id: string, label: string, storedIds: string[] = []) => ({ id, label, storedIds, ready: true, capabilities: {}, accounts: [], models: [] });
    const tabs = modelsTabs([rt('claude', 'Claude'), rt('gemini', 'Gemini', ['antigravity']), rt('codex', 'Codex'), rt('echo', 'Echo')], []);
    expect(tabs.map((x) => x.id)).toEqual(['defaults', 'claude', 'antigravity', 'codex', 'echo']);
    expect(tabs.map((x) => x.name)).toEqual(['', 'Claude', 'Gemini', 'Codex', 'Echo']);
    // Before the route answers, the bridge tools stand in behind the default one.
    expect(modelsTabs([], [{ tool: 'codex' }, { tool: 'antigravity' }] as never).map((x) => x.id)).toEqual(['defaults', 'claude', 'codex', 'antigravity']);
    expect(page).not.toMatch(/opencode|OpenCode|LaterTab/);
  });

  it('each tool tab: whether it is used, its accounts, its own limit rules', () => {
    expect(page).toMatch(/<ClaudeAccounts policy=\{false\} \/>/);
    expect(page).toMatch(/<ToolRules tool=\{tool\} toolName=\{name\} accountCount=\{n\} \/>/);
    expect(page).toMatch(/<CodexAccounts tool=\{tool\} \/>/);
    // The default tool is always on; another shows its state, never a "Use" toggle.
    expect(page).not.toMatch(/<Toggle/);
  });

  it('another tool: its real state and its accounts; limit rules only where the rules store keeps some for it', () => {
    const other = page.slice(page.indexOf('function ToolTab'));
    expect(other).toMatch(/useAgentTools\(\)\.data\?\.find\(\(x\) => sameTool\(x\.tool, tool\)\)/);
    expect(other).toMatch(/state=\{toolState\(info, t\)\}/);
    expect(other).toMatch(/const hasRules = !!useToolRules\(\)\.data\?\.\[tool\];/);
    expect(other).toMatch(/\{hasRules && <ToolRules/);
    // Every tool tab carries its mark.
    expect(page).toMatch(/\{x\.id !== 'defaults' && <span className="sw-tab-mark"><ToolMark tool=\{x\.id\} \/><\/span>\}/);
  });

  it('the composer\'s "Add ›" for any tool lands on its tab', async () => {
    const { swTarget } = await import('../../dashboard/src/components/settings/window/sections');
    const { modelsTabFor } = await import('../../dashboard/src/components/settings/window/pages/ModelsPage');
    expect(swTarget('accounts-antigravity')).toEqual({ page: 'models', tab: 'antigravity' });
    expect(swTarget('accounts-echo')).toEqual({ page: 'models', tab: 'echo' });
    expect(modelsTabFor('accounts-antigravity')).toBe('antigravity');
    expect(modelsTabFor('models')).toBe('defaults');
    expect(win).toMatch(/setTab\(modelsTabFor\(target\)\)/);
  });

  it('every group carries its tab, so a search hit jumps there', () => {
    expect(page).toMatch(/<SettingGroup tab="defaults">/);
    expect(page).toMatch(/<SettingGroup tab=\{tool\}>/);
    expect(rules).toMatch(/<SettingGroup tab=\{tool\} title=\{t\('shell\.sw\.rules'\)\}>/);
  });
});

describe('limit rules', () => {
  it('write one tool at a time through the rules route', () => {
    expect(rules).toMatch(/api\.post<RulesResponse>\('\/agent\/accounts\/rules', \{ tool, patch \}\)/);
    for (const k of ['autoSwitch: v', 'strategy: v', 'agentThreshold: Number(v)', 'onExhausted: v']) expect(rules).toContain(`post({ ${k} })`);
  });

  it('When every account is out defaults to Stop', () => {
    expect(rules).toMatch(/value=\{r\?\.onExhausted \?\? 'stop'\}/);
  });

  it('a weight commits only itself', () => {
    expect(rules).toMatch(/onSave\(\{ \[k\]: n \}\)/);
  });

  it('a stored threshold outside 70/80/90/100 stays an option, and 100 ("use it all") is a choice', () => {
    expect(thresholdChoices(80)).toEqual([70, 80, 90, 100]);
    expect(thresholdChoices(75)).toEqual([70, 75, 80, 90, 100]);
    expect(thresholdChoices(undefined)).toEqual([70, 80, 90, 100]);
  });
});

describe('a passive Assistant chip says why in its row', () => {
  it('the row carries the reason when there is no assistant', () => {
    const models = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'components', 'settings', 'window', 'pages', 'ModelsPage.tsx'), 'utf-8');
    expect(models).toMatch(/why=\{j\.job === 'assistant' && noAssistant \? t\('shell\.sw\.models\.noAssistant'\) : undefined\}/);
  });
});
