import { useEffect, type ReactNode } from 'react';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { AppApiScope } from '../../context/VaultContext';
import { bindChangeFeed, createInstanceQueryClient, registerInstanceClient } from '../../lib/instanceQueryClient';

/**
 * One project's Lab on the phone (insight-widget I6): the Lab hooks key their queries by slug
 * alone (`['lab', slug]`), so two projects with the same slug would share one cache entry in the
 * window's client. Every lab subtree on the phone gets its project's own QueryClient (cached by
 * project name, so a face, the sheet and the picker of one project share it) and that project's
 * API scope. The client rides the window's change hub for its project while any subtree of it is
 * mounted, so a sync elsewhere redraws it without a timer.
 */
const clients = new Map<string, QueryClient>();
const mounted = new Map<string, { n: number; off: () => void }>();

export function labClientFor(vault: string): QueryClient {
  let c = clients.get(vault);
  if (!c) {
    c = createInstanceQueryClient();
    clients.set(vault, c);
  }
  return c;
}

/** Bind the project's client to the change hub once, however many subtrees of it are mounted. */
function holdFeed(vault: string): () => void {
  const held = mounted.get(vault);
  if (held) held.n++;
  else {
    const qc = labClientFor(vault);
    const unreg = registerInstanceClient(qc);
    const unbind = bindChangeFeed(qc, vault);
    mounted.set(vault, { n: 1, off: () => { unbind(); unreg(); } });
  }
  return () => {
    const h = mounted.get(vault);
    if (!h) return;
    h.n--;
    if (h.n <= 0) { mounted.delete(vault); h.off(); }
  };
}

export function LabScope({ vault, children }: { vault: string; children: ReactNode }) {
  useEffect(() => holdFeed(vault), [vault]);
  return (
    <QueryClientProvider client={labClientFor(vault)}>
      <AppApiScope vault={vault}>{children}</AppApiScope>
    </QueryClientProvider>
  );
}
