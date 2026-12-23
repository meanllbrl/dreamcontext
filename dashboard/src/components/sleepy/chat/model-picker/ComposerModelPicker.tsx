/**
 * The r29 picker in the composer (Track T W4): the part that reads the machine. Mounted only
 * while the menu is open, so the auto-switch flag costs nothing otherwise.
 */
import { useMemo, useState } from 'react';
import { useVaultId, emitInstance } from '../../../../context/VaultContext';
import { useI18n } from '../../../../context/I18nContext';
import { useClaudeAccounts, useToolAccounts } from '../../../../hooks/useAgentCapabilities';
import { OPEN_TOOL_CHAT_EVENT, type OpenToolChatDetail } from '../../../../lib/chatToolBinding';
import { OPENROUTER_RAIL, defaultToolId, isDefaultTool, railOf, wireToolOfRail } from '../../../../lib/runtimeTools';
import { useToolRule } from '../../../../lib/toolRules';
import { useEmbed } from '../../../embed/embedMode';
import type { AccountOption, ToolPick } from '../ComposerMenus';
import { claudeAccountOptions, toolAccountOptions } from '../accountOptions';
import { ModelPicker, type SettingsTarget } from './ModelPicker';
import { effortsFor, type PickerTool } from './pickerModel';

export function ComposerModelPicker({ pick, model, effort, onModelChange, onEffortChange, accounts, activeAccountId, onAccountChange, newChatsLine, onSetDefault, savedDefault, close }: {
  pick: ToolPick;
  model: string;
  effort: string;
  onModelChange: (id: string) => void;
  onEffortChange: (level: string) => void;
  accounts: AccountOption[];
  activeAccountId: string;
  onAccountChange?: (id: string) => void;
  newChatsLine?: string;
  onSetDefault?: () => void;
  savedDefault: boolean;
  close: () => void;
}) {
  const { bus } = useVaultId();
  // An embed has no chat surface to open a new chat in.
  const embedded = !!useEmbed();
  const current = pick.current || defaultToolId();
  // The switch is the rule the server applies to this chat's tool (lib/toolRules.ts): its own
  // entry when it has one (Codex), else the default tool's (Gemini today). Never another tool's.
  const rule = useToolRule(current);
  const toggleAutoSwitch = (): void => { if (rule.on !== undefined) void rule.set(!rule.on); };
  // The rail's other tool: its accounts, and the one a new chat there starts on, for the chip.
  const { t } = useI18n();
  // The rail this chat sits in (an OpenRouter model's chat runs on Codex but is OpenRouter's rail).
  const ownRail = railOf(current, model);
  const [rail, setRail] = useState<PickerTool>(ownRail);
  // OpenRouter has no accounts: it runs on the owner's key.
  const other = rail !== ownRail && rail !== OPENROUTER_RAIL ? rail : null;
  const otherIsDefault = !!other && isDefaultTool(other);
  const otherClaude = useClaudeAccounts(otherIsDefault).data;
  const otherTool = useToolAccounts(other && !otherIsDefault ? other : '', !!other && !otherIsDefault).data;
  const railAccounts = useMemo(() => {
    if (!other) return undefined;
    const accounts = otherIsDefault ? claudeAccountOptions(otherClaude?.accounts) : toolAccountOptions(other, otherTool?.accounts, t);
    const startsId = (otherIsDefault ? otherClaude?.nextSessionAccountId : otherTool?.nextSessionAccountId) ?? null;
    return { accounts, startsId };
  }, [other, otherIsDefault, otherClaude, otherTool, t]);
  const openSettings = (target: SettingsTarget): void => emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'settings', id: target });

  // A version without this chat's effort lands on one it has: the CLI would take the old value
  // silently, and the chip would name a level that model does not run.
  const changeModel = (id: string): void => {
    const own = pick.tools.find((t) => t.tool === ownRail);
    // An OpenRouter model's switch restarts the chat, which settles its level (AgentSurface).
    const levels = own && !own.openRouter ? effortsFor(own, id) : [];
    if (levels.length > 0 && !levels.includes(effort)) onEffortChange(levels.includes('high') ? 'high' : levels[levels.length - 1]!);
    onModelChange(id);
  };

  return (
    <ModelPicker
      tools={pick.tools}
      currentTool={current}
      model={model}
      effort={effort}
      onModelChange={changeModel}
      onEffortChange={onEffortChange}
      onCrossTool={(m) => { const wire = wireToolOfRail(m.tool); pick.onPick(isDefaultTool(wire) ? '' : wire, m.id); }}
      lock={pick.lock && {
        ...pick.lock,
        onOpen: embedded ? undefined : (tool) => { const wire = wireToolOfRail(tool); if (!isDefaultTool(wire)) emitInstance<OpenToolChatDetail>(bus, OPEN_TOOL_CHAT_EVENT, { tool: wire }); },
      }}
      unavailable={pick.unavailable}
      accounts={accounts}
      activeAccountId={activeAccountId}
      onAccountChange={onAccountChange}
      onRailChange={setRail}
      railAccounts={railAccounts}
      autoSwitch={rule.on === undefined || embedded ? undefined : {
        enabled: rule.on,
        onToggle: toggleAutoSwitch,
        ...(rule.error ? { error: rule.error } : {}),
        ...(rule.shared ? { shared: rule.shared } : {}),
      }}
      newChatsLine={newChatsLine}
      onSetDefault={onSetDefault}
      savedDefault={savedDefault}
      onOpenSettings={openSettings}
      close={close}
    />
  );
}
