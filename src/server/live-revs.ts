/**
 * The in-memory halves of the change numbers (plan yeniden-indirme-kok C2): the chat registry's
 * live-list counter, the App requests' state and the App runtimes' state, handed to `change-stamps.ts` as its counters.
 * One place, so the route and its tests read the same thing.
 */
import { chatLiveRevision } from '../lib/assistant/chat-registry.js';
import { lateListRevision } from '../lib/last-known.js';
import { appRequestsStamp } from '../lib/apps/share/app-request.js';
import { appsRuntimeStamp } from '../lib/apps/supervisor.js';
import { widgetsStamp } from './apps/widget-stamp.js';
import type { LiveCounters } from '../lib/live-data/change-stamps.js';

export const serverCounters: LiveCounters = {
  live: () => `${chatLiveRevision()}/${lateListRevision()}`,
  lists: () => lateListRevision(),
  apps: () => `${appRequestsStamp()}/${appsRuntimeStamp()}`,
  widgets: () => widgetsStamp(),
};
