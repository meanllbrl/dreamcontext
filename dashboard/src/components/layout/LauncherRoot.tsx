/**
 * The launcher window's root (moved from pages/LauncherRoot.tsx, telefon-kucuk-paket C7: the phone's
 * first screen reaches it, never the launcher page itself).
 */
import { useEffect, useState } from 'react';
import { NewProjectLandContext, useShellMode } from '../../lib/uxMode';
import { readLayoutPrefs, writeLayoutPrefs } from '../../lib/launcherPrefs';
import { appLinksDrained } from '../../lib/appLink';
import { findWindowForVault } from '../../lib/windowRegistry';
import { emitStartIntent, focusWindow, isDesktop, landInFreshWindow, nativeDropWindow, openVaultWindow, vaultWindowLabel } from '../../lib/desktop';
import { handoffAction } from '../../lib/handoffPlan';
import { useShellProjects, type ShellProject } from '../../hooks/useShellProjects';
import { WindowChrome } from './WindowChrome';
import { Part } from '../../lib/parts';

/** The order the launcher window tries projects in: the last one shown, then by recency.
 *  Only registered projects whose folder still exists. Pure, for launcher-root.test.ts. */
export function launchCandidates(vaults: readonly ShellProject[], lastVault: string | null): string[] {
  const live = vaults.filter((v) => v.exists);
  const byRecency = [...live].sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '')).map((v) => v.name);
  const last = lastVault && live.some((v) => v.name === lastVault) ? [lastVault] : [];
  return [...last, ...byRecency.filter((n) => n !== lastVault)];
}

/** Held by another OS window (by its label, and by the window registry). */
async function heldElsewhere(name: string): Promise<boolean> {
  if (findWindowForVault(name)) return true;
  if (!isDesktop()) return false;
  try {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    return !!(await WebviewWindow.getByLabel(vaultWindowLabel(name)));
  } catch {
    return false;
  }
}

/** Today's launcher (the project list): a `windows` part, never on the phone's first screen. */
function TodayLauncher() {
  return <Part of="windows" render={(m) => <m.TodayLauncher />} />;
}

/**
 * The launcher window's root. Classic (or still settling): exactly today's launcher. The new
 * shell: the window opens on the last project instead — `lastVault`, else the most recent —
 * skipping projects another window holds, once a cold-start link has had its chance (the boot
 * drain, capped at 3 s). No candidate, or the list failed: today's launcher.
 */
export function LauncherRoot() {
  const mode = useShellMode();
  const newShell = mode === 'new';
  // The tunnel's chosen projects, else the launcher's list.
  const { data, isError } = useShellProjects(newShell);
  const [pick, setPick] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!newShell || pick !== undefined) return;
    if (isError) { setPick(null); return; }
    if (!data) return;
    let live = true;
    void (async () => {
      await appLinksDrained();
      for (const name of launchCandidates(data.vaults, readLayoutPrefs().lastVault)) {
        if (!(await heldElsewhere(name))) { if (live) setPick(name); return; }
      }
      if (live) setPick(null);
    })();
    return () => { live = false; };
  }, [newShell, data, isError, pick]);

  // A project made here (the app's first, most often) opens in THIS window, on its chat, with the
  // drawer beside it: never a second window over a launcher nobody needs any more.
  const [landed, setLanded] = useState<{ name: string; how?: 'initializer' | 'existing' | 'super-landing' } | null>(null);
  if (landed) {
    // A Super landing sends NO drawer intent: `open-window` shows the panes, and seeded beside the
    // start it raced it (whichever ran last won; verify 2026-11-20: "No open chats" instead of
    // the stage). The landing itself expands the surface and shows the stage.
    return <WindowChrome initialVault={landed.name} initialStart={landed.how === 'initializer' || landed.how === 'super-landing' ? landed.how : null}
      initialIntent={landed.how === 'super-landing' ? undefined : landed.how ? { kind: 'open-window' } : { kind: 'new-window' }} />;
  }
  if (!newShell) return <TodayLauncher />;
  if (pick === null) {
    return (
      <NewProjectLandContext.Provider value={(name, how) => {
        void (async () => {
          // One project, one home: a project another window holds comes forward there.
          // The registry first: a project held as a chip sits under its window's label, not its own.
          // A landing intent rides along on every path (C8): the holder hears it as a broadcast
          // after it comes forward, a window built for it reads it off its URL.
          const start = how === 'initializer' || how === 'super-landing' ? how : undefined;
          const holder = findWindowForVault(name);
          if (holder && await focusWindow(holder)) {
            if (start) await emitStartIntent(name, start);
            return;
          }
          if (await heldElsewhere(name)) {
            const result = await openVaultWindow(name, undefined, start ? { start } : {});
            if (start && handoffAction(result) === 'emit-start-intent') await emitStartIntent(name, start);
            return;
          }
          const expanded = readLayoutPrefs().drawerExpanded ?? [];
          if (!expanded.includes(name)) writeLayoutPrefs({ drawerExpanded: [...expanded, name] });
          // The first-run window keeps the OS drop handler on (C7): the project gets a fresh
          // window of the same frame instead, where Kanban drag works.
          if (nativeDropWindow()) { await landInFreshWindow(name, start); return; }
          setLanded({ name, how });
        })().catch((err) => console.warn('[launcher] could not open the project:', err));
      }}>
        <TodayLauncher />
      </NewProjectLandContext.Provider>
    );
  }
  if (pick === undefined) return null;
  return <WindowChrome initialVault={pick} />;
}
