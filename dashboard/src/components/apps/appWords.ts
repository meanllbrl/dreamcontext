/**
 * The command words a hand-off line names an app by (apps-tek-yer): its slug, plus
 * `--project <its project>` when the window is another project's. A hand-off chat runs in the
 * window's project, and the CLI resolves a bare slug there first, so without the project a
 * duplicate slug would send Claude to the window's namesake instead of the app on the sheet.
 * Every line handed to Claude about one app (settings, publish, icon, start failure, data)
 * builds its words here, and `apps job` carries the same `--project` into every step it prints.
 * Only the slug ([a-z0-9-]) and a project name are in them.
 */

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PLAIN_RE = /^[A-Za-z0-9._-]{1,64}$/;
// Control characters and the two Unicode line separators: never part of a command word.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f\u2028\u2029]/g;

export function appWords(slug: string, appVault?: string | null, windowVault?: string | null): string {
  if (!SLUG_RE.test(slug)) throw new Error('bad slug');
  if (!appVault || appVault === windowVault) return slug;
  // A project name may hold a space or a quote: one shell word either way (the CLI's
  // `shellProjectWord` rule). Control characters are dropped, never thrown on inside a click.
  const clean = appVault.replace(CONTROL_RE, '');
  const v = PLAIN_RE.test(clean) ? clean : `'${clean.replace(/'/g, `'\\''`)}'`;
  return `${slug} --project ${v}`;
}
