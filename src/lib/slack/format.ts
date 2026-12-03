/**
 * Text going into Slack (slack-izin-profili S3, build notes): plain words, escaped so nothing can
 * become a mention (`<!channel>`, `<@U…>`) or a link the writer did not mean; then the few marks an
 * answer uses (bold, links) turned into Slack's own; secrets and this Mac's paths removed; split at
 * SLACK_TEXT_MAX.
 */
import { homedir } from 'node:os';
import { redactSecrets } from '../telegram/format.js';
import { SLACK_TEXT_MAX } from './contract.js';

/** Slack's three control characters (`&`, `<`, `>`): after this nothing in the text is markup. */
export function escapeSlack(text: string): string {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A home folder path in the text becomes `~` (the Mac's user name never leaves). */
function scrubHome(text: string, home: string): string {
  if (!home || home === '/' || home.length < 3) return text;
  return text.split(home).join('~');
}

/**
 * An answer as Slack shows it. Escaped FIRST, so `**bold**` and `[label](https://…)` are the only
 * marks that come back as markup: a link only for an http(s) URL, its label escaped.
 */
export function slackText(text: string, o: { home?: string } = {}): string {
  const clean = scrubHome(redactSecrets(String(text ?? '')), o.home ?? homedir());
  return escapeSlack(clean)
    .replace(/\*\*([^*\n]{1,300})\*\*/g, '*$1*')
    .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()<>|]{1,500})\)/g, (_m, label: string, url: string) => `<${url}|${label.replace(/\|/g, '/')}>`);
}

/** One Slack message per piece, at most SLACK_TEXT_MAX characters, broken at a line where it can be. */
export function splitSlack(text: string, max = SLACK_TEXT_MAX): string[] {
  const out: string[] = [];
  let rest = String(text ?? '');
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max);
    if (cut < max / 2) cut = max;
    // Never cut inside an escape (`&amp;`) or a link (`<…>`).
    const amp = rest.lastIndexOf('&', cut);
    if (amp > cut - 6 && rest.indexOf(';', amp) >= cut) cut = amp;
    const lt = rest.lastIndexOf('<', cut);
    if (lt > rest.lastIndexOf('>', cut - 1) && lt > 0) cut = lt;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest.trim()) out.push(rest);
  return out.filter((p) => p.length > 0);
}
