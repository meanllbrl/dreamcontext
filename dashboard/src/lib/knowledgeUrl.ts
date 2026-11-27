/**
 * A knowledge slug placed in a request path. Slugs are existing file names ("existing shapes are
 * law"), so a page may be called `c#-notes`, `faq?` or `100%-done`: raw in a URL, `#` and `?` end
 * the path and `%` breaks the server's one `decodeURIComponent` of the `*slug` match. Each segment
 * is encoded on its own and `/` stays the separator, so the server gets back the exact slug.
 */
export function slugPath(slug: string): string {
  return slug.split('/').map(encodeURIComponent).join('/');
}
