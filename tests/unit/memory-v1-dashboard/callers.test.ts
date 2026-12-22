/**
 * Plan hafiza-v2-ayar, lane C (W2 check): every dashboard caller of a version-split symbol or text
 * picks by the project's memory. The mode chip and menu take the version as a prop, so they are
 * rendered with it; the About sections are rendered with the version mocked; AgentSurface,
 * Composer and Settings › Sleep need a whole app around them, so their pick is pinned by source.
 * Rendered with react-dom/server (root vitest has no DOM).
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../../dashboard/node_modules/react-dom/server.node.js';

const state = vi.hoisted(() => ({ version: 1 as 1 | 2 | undefined }));

vi.mock('../../../dashboard/src/hooks/useMemoryVersion.js', () => ({
  useMemoryVersion: () => ({ data: state.version === undefined ? undefined : { version: state.version } }),
}));
vi.mock('../../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ t: (k: string) => k, locale: 'en', setLocale: () => {} }),
}));

const { ModeMenu, ModeTrigger } = await import('../../../dashboard/src/components/sleepy/chat/ComposerMenus.js');
const { HowItWorksSection } = await import('../../../dashboard/src/components/about/HowItWorksSection.js');
const { FeaturesShowcase } = await import('../../../dashboard/src/components/about/FeaturesShowcase.js');

const DASH = join(__dirname, '..', '..', '..', 'dashboard', 'src');
const read = (rel: string) => readFileSync(join(DASH, rel), 'utf-8');

const menu = (memoryVersion?: 1 | 2) => renderToStaticMarkup(createElement(ModeMenu, {
  mode: 'plan' as never,
  onModeChange: () => {},
  permission: 'auto',
  onPermissionChange: () => {},
  bypassReloads: true,
  close: () => {},
  ...(memoryVersion ? { memoryVersion } : {}),
}));
const chip = (memoryVersion?: 1 | 2) => renderToStaticMarkup(createElement(ModeTrigger, {
  mode: 'plan' as never,
  agent: '',
  agentName: '',
  hasPhoto: false,
  permissionMode: 'auto',
  open: false,
  onToggle: () => {},
  ...(memoryVersion ? { memoryVersion } : {}),
}));
const renderWith = (version: 1 | 2 | undefined, component: unknown): string => {
  state.version = version;
  return renderToStaticMarkup(createElement(component as never));
};

/**
 * Each row's name and version cell, in menu order. Read from the cells, never the whole markup:
 * the rows' mascot SVG carries numbers of its own (a `strokeWidth="2.6"`).
 */
const rowVersions = (html: string): Array<[string, string]> =>
  [...html.matchAll(/<span class="chat-cmp-pickrow-name">([^<]*)<\/span><span class="chat-cmp-pickrow-version">([^<]*)<\/span>/g)]
    .map((m) => [m[1], m[2]]);

describe('the chat-mode chip and menu', () => {
  it('a V1 project sees 8a99127b4\'s brief versions, a V2 project the current ones', () => {
    expect(chip(1)).toContain('Mode Planner 2.6');
    expect(chip(2)).toContain('Mode Planner 2.7');
    expect(rowVersions(menu(1))).toEqual([['Basic', '1.0'], ['Planner', '2.6'], ['Developer', '2.0'], ['Train Me', '0.1']]);
    expect(rowVersions(menu(2))).toEqual([['Basic', '1.0'], ['Planner', '2.7'], ['Developer', '2.1'], ['Train Me', '0.2']]);
  });

  it('with no version given they stay on the current rows (callers outside a project)', () => {
    expect(chip()).toContain('Mode Planner 2.7');
    expect(menu()).toBe(menu(2));
  });

  it('Composer reads the project\'s memory and hands it to both', () => {
    const composer = read('components/sleepy/chat/Composer.tsx');
    expect(composer).toContain('const memoryVersion = useMemoryVersionNumber();');
    expect(composer.match(/memoryVersion=\{memoryVersion\}/g)?.length).toBe(2);
    const menus = read('components/sleepy/chat/ComposerMenus.tsx');
    expect(menus).toContain('const modeRow = chatModeRow(mode, memoryVersion);');
    expect(menus).toContain('{chatModeRows(memoryVersion).map((row) => {');
    expect(menus).not.toContain('CHAT_MODE_ROWS');
  });
});

describe('the Sleep button', () => {
  const surface = read('components/sleepy/AgentSurface.tsx');

  it('asks for this project\'s cycle: the V1 fan-out on V1, the coordinator on V2', () => {
    expect(surface).toContain('const sleepPrompt = sleepAgentPrompt(useMemoryVersionNumber());');
    expect(surface).toContain('resubmitPrompt(existing.id, sleepPrompt);');
    expect(surface.match(/spawn\(bypass, [^\n]*sleepPrompt, /g)?.length).toBe(2);
    expect(surface).not.toContain('SLEEP_AGENT_PROMPT');
    // The callback re-reads the prompt when the project moves.
    expect(surface).toMatch(/resubmitPrompt, focusedSessionId, sleepPrompt\]\);/);
  });

  it('the spawn gate stays version-free: both row lists carry the same ids and flags', async () => {
    const { CHAT_MODE_ROWS, CHAT_MODE_ROWS_V1 } = await import('../../../dashboard/src/lib/chatModes');
    const gate = (rows: typeof CHAT_MODE_ROWS) => rows.map((r) => [r.id, !!r.disabled]);
    expect(gate(CHAT_MODE_ROWS_V1)).toEqual(gate(CHAT_MODE_ROWS));
  });
});

describe('About', () => {
  it('How it works: V1 draws parallel specialists, V2 one sleep agent', () => {
    expect(renderWith(1, HowItWorksSection)).toContain('RemSleep — parallel specialists');
    expect(renderWith(2, HowItWorksSection)).toContain('RemSleep: one sleep agent');
    expect(renderWith(undefined, HowItWorksSection)).toContain('RemSleep — parallel specialists');
  });

  it('the feature cards: V1 shows 8a99127b4\'s RemSleep card, V2 the current one', () => {
    const v1 = renderWith(1, FeaturesShowcase);
    const v2 = renderWith(2, FeaturesShowcase);
    expect(v1).toContain('one command fans out to three parallel specialists');
    expect(v1).not.toContain('one sleep agent reviews only what changed');
    expect(v2).toContain('one sleep agent reviews only what changed');
    expect(v2).not.toContain('one command fans out to three parallel specialists');
  });

  it('the showcase picks its cards inside the component', () => {
    const src = read('components/about/FeaturesShowcase.tsx');
    expect(src).toContain('const features = featuresFor(useMemoryVersionNumber());');
    expect(src).toContain('const CORE = features.filter((f) => f.defaultOpen);');
  });
});

describe('Settings › Sleep (window)', () => {
  it('titles the model group "Helpers" on V1 and "Sleep model" on V2 through memoryKey', () => {
    const pages = read('components/settings/window/pages/SimplePages.tsx');
    expect(pages).toContain('const memory = useMemoryVersionNumber();');
    expect(pages).toContain("<SettingGroup title={t(memoryKey('shell.sw.sleep.model', memory))}>");
  });
});

describe('the sweep', () => {
  it('no dashboard file outside the version-split modules reads a V2-only symbol unpicked', () => {
    // Every reader the W2 sweep found, with how it picks. A new reader of these names must pick too.
    const readers: Record<string, RegExp[]> = {
      'components/sleepy/AgentSurface.tsx': [/sleepAgentPrompt\(useMemoryVersionNumber\(\)\)/],
      'components/sleepy/chat/ComposerMenus.tsx': [/chatModeRows\(memoryVersion\)/, /chatModeRow\(mode, memoryVersion\)/],
      'components/about/HowItWorksSection.tsx': [/howItWorksSpec\(useMemoryVersionNumber\(\)\)/],
      'components/about/FeaturesShowcase.tsx': [/featuresFor\(useMemoryVersionNumber\(\)\)/],
      'components/about/SleepFlowSection.tsx': [/useMemoryVersionNumber\(\) === 2 \? <SleepFlowSectionV2 \/> : <SleepFlowSectionV1 \/>/],
      'components/settings/window/pages/SimplePages.tsx': [/memoryKey\('shell\.sw\.sleep\.model', memory\)/],
    };
    for (const [rel, picks] of Object.entries(readers)) {
      const src = read(rel);
      for (const re of picks) expect(src, rel).toMatch(re);
    }
  });
});
