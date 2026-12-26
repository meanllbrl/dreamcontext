import { onServerBack } from '../api/client';

/** The moments a thing that failed is worth trying again at once: the window comes back (shown or
 *  focused), the network does, or the server answers after a silence. Returns the unsubscribe. */
export function onWake(fn: () => void): () => void {
  const offs = [onServerBack(fn)];
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const shown = () => { if (document.visibilityState !== 'hidden') fn(); };
    window.addEventListener('focus', fn);
    window.addEventListener('online', fn);
    document.addEventListener('visibilitychange', shown);
    offs.push(() => {
      window.removeEventListener('focus', fn);
      window.removeEventListener('online', fn);
      document.removeEventListener('visibilitychange', shown);
    });
  }
  return () => { for (const off of offs) off(); };
}
