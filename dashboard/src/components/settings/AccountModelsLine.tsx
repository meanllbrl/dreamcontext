import { useI18n } from '../../context/I18nContext';
import { useModelCatalog, type CatalogAccountModels } from '../../hooks/useAgentCapabilities';

const TOOL_NAME: Record<'claude' | 'codex' | 'antigravity', string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** The words of the line, without React (tests/unit/account-models-line.test.ts). */
export function accountModelsText(
  entry: CatalogAccountModels,
  tool: 'claude' | 'codex' | 'antigravity',
  t: (key: string) => string,
): { models: string; older: string; when: string; offline: boolean } {
  // Every current model by name; "N older" counts the Legacy rows only (a number says what it counts).
  const named = entry.models.filter((m) => !m.legacy).map((m) => m.label);
  const rest = entry.models.filter((m) => m.legacy).length;
  const older = rest > 0 ? t('settings.accountModels.older').replace('{n}', String(rest)) : '';
  const name = TOOL_NAME[tool];
  const offline = entry.source !== 'tool';
  if (!offline && entry.asOf) return { models: named.join(' · '), older, when: t('settings.accountModels.from').replace('{tool}', name).replace('{time}', hhmm(entry.asOf)), offline };
  const last = entry.lastErrorAt ?? entry.asOf;
  const when = last
    ? t('settings.accountModels.offline').replace('{tool}', name).replace('{time}', hhmm(last))
    : t('settings.accountModels.offlineNever').replace('{tool}', name);
  return { models: named.join(' · '), older, when, offline: true };
}

/**
 * One muted line on an account card in Settings > Models (model-listesi-abonelik, D14): the
 * models this account is offered, as its tool last said, and when. "Offline list" when the tool
 * has not answered for this account and the list is the build's or the tool's old cache.
 */
export function AccountModelsLine({ tool, accountId }: { tool: 'claude' | 'codex' | 'antigravity'; accountId: string }) {
  const { t } = useI18n();
  const entry = useModelCatalog().data?.tools?.[tool]?.find((e) => e.accountId === accountId);
  if (!entry || !entry.models.length) return null;
  const { models, older, when, offline } = accountModelsText(entry, tool, t);
  return (
    <p className="dc-acct-models" data-testid={`account-models-${tool}-${accountId}`}>
      <span className="dc-acct-models-label">{t('settings.accountModels.label')}</span>
      {models}
      {older && <span className="dc-acct-models-muted">{` · ${older}`}</span>}
      <span className={offline ? 'dc-acct-models-offline' : 'dc-acct-models-muted'}>{` · ${when}`}</span>
    </p>
  );
}
