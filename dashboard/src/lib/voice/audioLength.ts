/**
 * An audio file's length in ms, read from its first bytes: 0 when the file does not say, null when
 * the page cannot load it. One probe per file, shared by everyone who asks at the same moment (the
 * player that shows the length, the fallback card that wants to know it failed), and let go once it
 * answered, so it never downloads beside the play itself.
 */
const asked = new Map<string, Promise<number | null>>();
/** A file can be written again under the same name: a later mount asks again. */
const KEEP_MS = 10_000;

export function audioLength(url: string): Promise<number | null> {
  const have = asked.get(url);
  if (have) return have;
  const p = new Promise<number | null>((resolve) => {
    const a = new Audio();
    const done = (ms: number | null) => {
      a.onloadedmetadata = null;
      a.onerror = null;
      a.removeAttribute('src');
      a.load();
      resolve(ms);
      // A failure is asked again at once: "Allow access" and "Try again" build a new player.
      if (ms === null) asked.delete(url);
      else setTimeout(() => { asked.delete(url); }, KEEP_MS);
    };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration * 1000) : 0);
    a.onerror = () => done(null);
    a.src = url;
  });
  asked.set(url, p);
  return p;
}
