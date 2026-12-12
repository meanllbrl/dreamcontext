import { UpgradeRelaunchBanner } from '../components/layout/UpgradeRelaunchBanner';
import { ProjectSwitcher } from '../components/search/ProjectSwitcher';
import { LauncherPage } from './LauncherPage';

/** Today's launcher: the banner, the project list and the switcher (components/layout/LauncherRoot.tsx
 *  draws it through the `windows` part, so the phone's first screen never loads the list page). */
export function TodayLauncher() {
  return (
    <>
      <UpgradeRelaunchBanner />
      <LauncherPage />
      <ProjectSwitcher />
    </>
  );
}
