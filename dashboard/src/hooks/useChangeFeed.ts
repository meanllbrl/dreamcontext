import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { bindChangeFeed } from '../lib/instanceQueryClient';
import type { HubScope } from '../lib/changeFeedHub';

/**
 * Tie a query client to the window's change hub while the component that owns it is mounted
 * (plan yeniden-indirme-kok C4). `scope` is the client's project NAME, or `'global'` for the
 * window, Team and Threads clients. Every owner of an instance query client calls it.
 */
export function useChangeFeed(client: QueryClient, scope: HubScope): void {
  useEffect(() => bindChangeFeed(client, scope), [client, scope]);
}
