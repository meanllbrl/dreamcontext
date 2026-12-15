import { createContext, Fragment, useContext, useEffect, useState, type ReactNode } from 'react';
import { useApi, useVaultId } from './VaultContext';

interface HealthResponse {
  ok: boolean;
  contextRoot: string;
}

interface ProjectContextValue {
  projectId: string;
  contextRoot: string;
}

const ProjectContext = createContext<ProjectContextValue>({
  projectId: '',
  contextRoot: '',
});

function hashString(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash).toString(36);
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; value: ProjectContextValue };

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const ROOT_KEY_PREFIX = 'dreamcontext:project-root:';

function storage(): StorageLike | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

function valueOf(contextRoot: string): ProjectContextValue {
  return { contextRoot, projectId: hashString(contextRoot) };
}

/**
 * The project's root as this window last heard it, so opening a project draws at once
 * (masaustu-proje-hiz, owner 2026-12-08: "Loading project..." for seconds). The whole project
 * used to wait for `/api/health` only to learn this string, and with the server's loop held by
 * other work that one answer took 0.2 to 16 s. A root seldom changes, so the kept copy is drawn
 * and health confirms it behind. Failing storage is silent: the open then waits as before.
 */
export function readKeptRoot(vault: string | null, store: StorageLike | null = storage()): string | null {
  if (!store) return null;
  try { return store.getItem(ROOT_KEY_PREFIX + (vault ?? '')); } catch { return null; }
}

export function keepRoot(vault: string | null, root: string, store: StorageLike | null = storage()): void {
  if (!store) return;
  try { store.setItem(ROOT_KEY_PREFIX + (vault ?? ''), root); } catch { /* quota or private mode */ }
}

/** The first state: the kept root when there is one (drawn at once), else loading. */
export function initialProjectState(vault: string | null, store: StorageLike | null = storage()): LoadState {
  const kept = readKeptRoot(vault, store);
  return kept ? { kind: 'ready', value: valueOf(kept) } : { kind: 'loading' };
}

/**
 * What health's answer does to the state. The same root keeps the same object (no redraw); a
 * different one replaces it, and the subtree remounts on the new id (below) so every
 * `usePersistedState` re-reads under the right project. A failed health keeps a drawn project
 * as it is; with nothing drawn it renders unscoped, as it always did.
 */
export function settleProjectState(prev: LoadState, contextRoot: string | null): LoadState {
  if (contextRoot == null) return prev.kind === 'ready' ? prev : { kind: 'ready', value: { contextRoot: '', projectId: '' } };
  if (prev.kind === 'ready' && prev.value.contextRoot === contextRoot) return prev;
  return { kind: 'ready', value: valueOf(contextRoot) };
}

export function ProjectProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const { vault } = useVaultId();
  const [state, setState] = useState<LoadState>(() => initialProjectState(vault));

  useEffect(() => {
    let live = true;
    api.get<HealthResponse>('/health').then((data) => {
      if (!live) return;
      if (data.contextRoot) keepRoot(vault, data.contextRoot);
      setState((prev) => settleProjectState(prev, data.contextRoot ?? ''));
    }).catch(() => {
      // Fallback: no project scoping (still render the app), or the kept project stays.
      if (live) setState((prev) => settleProjectState(prev, null));
    });
    return () => { live = false; };
  }, [api, vault]);

  if (state.kind === 'loading') {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100vh',
          color: 'var(--color-text-secondary, #888)',
          fontSize: '14px',
        }}
      >
        Loading project…
      </div>
    );
  }

  return (
    <ProjectContext.Provider value={state.value}>
      <Fragment key={state.value.projectId}>{children}</Fragment>
    </ProjectContext.Provider>
  );
}

export function useProject(): ProjectContextValue {
  return useContext(ProjectContext);
}
