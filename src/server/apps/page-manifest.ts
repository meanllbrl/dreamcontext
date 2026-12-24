/**
 * The install identity of an App's own page on its fixed host. Chrome on Android installs a page only
 * from the first `<link rel="manifest">` of its `<head>` (Document::LinkManifest); with none, or with one
 * that cannot be read, its menu says "This app cannot be installed". Only the door's install page carried
 * one, so an App opened from the phone app could not be installed from the page itself. The gateway puts
 * the door's manifest link first in the head of every App page it serves on that host.
 *
 * `use-credentials`: a browser fetches a manifest without cookies unless told to, and the door names the
 * App (and its home token) only to a live session.
 */
import { Transform } from 'node:stream';

const ATTRS = `(?:"[^"]*"|'[^']*'|[^>"'])*`;
const GAP = '(?:\\s|<!--[\\s\\S]*?-->)*';
/** Everything a page may hold before its head's first child, from byte 0 (BOM, comments, doctype, `<html>`, `<head>`). */
const PREFIX = new RegExp(`^(?:\\xEF\\xBB\\xBF)?${GAP}(?:<!doctype[^>]*>)?${GAP}(?:<html(?:\\s${ATTRS})?>)?${GAP}(<head(?:\\s${ATTRS})?>)?`, 'i');
/** What follows the prefix so far is nothing, or the unfinished start of a comment, doctype, `<html>` or `<head>`. */
const OPENING = /^(?:$|<(?:$|!|(?:h|ht|htm|html|he|hea|head)(?:\s|$)))/i;
/** A page that has not opened its `<head>` by here has none: the link goes in after its doctype and `<html>`. */
const LOOK_BYTES = 16 * 1024;

export function manifestLink(href: string): string {
  return `<link rel="manifest" crossorigin="use-credentials" href="${href}">`;
}

/** Puts {@link manifestLink} first in the head of an HTML body; every other byte passes as it came. */
export function manifestInjector(href: string): Transform {
  let held: Buffer | null = Buffer.alloc(0);
  const place = (buf: Buffer, end: boolean): Buffer | null => {
    // UTF-16 (by its BOM): ASCII bytes would garble it.
    if (buf.length >= 2 && ((buf[0] === 0xfe && buf[1] === 0xff) || (buf[0] === 0xff && buf[1] === 0xfe))) return buf;
    // latin1: one character per byte, so the match length is a byte offset in any ASCII-based encoding.
    const m = PREFIX.exec(buf.toString('latin1', 0, LOOK_BYTES));
    const at = m ? m[0].length : 0;
    // Wait only while a `<head>` can still come: a page without one, sent bit by bit, is never held back.
    if (!m?.[1] && !end && buf.length < LOOK_BYTES && OPENING.test(buf.toString('latin1', at, LOOK_BYTES))) return null;
    return Buffer.concat([buf.subarray(0, at), Buffer.from(manifestLink(href)), buf.subarray(at)]);
  };
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      if (!held) { cb(null, chunk); return; }
      held = Buffer.concat([held, chunk]);
      const out = place(held, false);
      if (!out) { cb(); return; }
      held = null;
      cb(null, out);
    },
    flush(cb) {
      const rest = held;
      held = null;
      if (rest?.length) cb(null, place(rest, true)); else cb();
    },
  });
}
