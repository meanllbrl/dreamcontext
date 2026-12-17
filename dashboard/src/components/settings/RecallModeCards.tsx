import { useI18n } from '../../context/I18nContext';
import type { RecallMode } from '../../hooks/useSleep';
import { MaturityTag } from '../common/MaturityTag';
import { BrandMark } from '../brand/BrandMark';
import { SettingChoice } from './SettingRow';
import './RecallModeCards.css';

/**
 * Settings → Memory search: how the right notes are found for each message. A "dreamcontext Memory" card
 * names what runs now, then the three ways to run it as one radio list: the Smart picker (default), the
 * fast keyword search and off. The local meaning search (e5) and the cloud tiers left on 17 Dec (measured:
 * neither found a needed file the keywords missed, in one language or across languages); a vault that
 * still has one stored reads as the Smart picker, so nothing here has to explain it.
 */

const OPTIONS: readonly RecallMode[] = ['haiku', 'raw', 'off'];
const DEFAULT_MODE: RecallMode = 'haiku';

/** A stored mode this build no longer offers (the old `hybrid`) is the default, as the server reads it. */
function shownMode(mode: RecallMode | string): RecallMode {
  return (OPTIONS as readonly string[]).includes(mode) ? mode as RecallMode : DEFAULT_MODE;
}

export interface RecallModeCardsProps {
  recallMode: RecallMode;
  /** True while a recall-mode change is being saved. */
  saving: boolean;
  onSelectMode: (mode: RecallMode) => void;
}

export function RecallModeCards({ recallMode, saving, onSelectMode }: RecallModeCardsProps) {
  const { t } = useI18n();
  const active = shownMode(recallMode);
  const name = (id: RecallMode): string => t(`settings.recall.opt.${id}.label`);

  return (
    <div className="recall-cards">
      {/* It is also the section's head: one name, one sentence, as every Settings section has. */}
      <section className="memory-hero" aria-label={t('settings.nav.recall')}>
        <div className="memory-hero-head">
          <BrandMark size={36} glow />
          <div className="memory-hero-id">
            <h2 className="memory-hero-name">{t('settings.nav.recall')}</h2>
            <span className="memory-hero-tag">{t('settings.desc.recall')}</span>
          </div>
        </div>
        <div className="memory-hero-stats">
          <div className="memory-stat">
            <span className="memory-stat-k">{t('settings.recall.hero.now')}</span>
            <span className="memory-stat-v">{name(active)}</span>
          </div>
        </div>
      </section>
      <div className="setting-choices" role="radiogroup" aria-label={t('settings.nav.recall')}>
        {OPTIONS.map((id) => (
          <div key={id} className="recall-card">
            <SettingChoice
              name="recall-mode"
              value={id}
              checked={active === id}
              onSelect={() => { if (id !== active) onSelectMode(id); }}
              title={name(id)}
              hint={t(`settings.recall.opt.${id}.hint`)}
              badge={(
                <>
                  {id === DEFAULT_MODE && <MaturityTag label={t('settings.recall.opt.default')} />}
                  {active === id && saving && <span className="recall-saving">{t('settings.recall.saving')}</span>}
                </>
              )}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
