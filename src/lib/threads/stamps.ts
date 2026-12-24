import { lstatSync, readdirSync, type BigIntStats } from 'node:fs';
import { join } from 'node:path';

/**
 * The Threads feed's "has anything changed?" question, asked of the disk on every request (never a
 * watcher, never a timer: the CLI writes these files from other processes, and an `lstat` cannot
 * miss a write). One pass is one request: a path is statted at most once in it.
 *
 * A stamp is taken BEFORE the files are read, so a file that changes in between leaves an older
 * stamp behind and the next request reads it again.
 */
export class StampPass {
  private stats = new Map<string, BigIntStats | string>();

  private stat(path: string): BigIntStats | string {
    let s = this.stats.get(path);
    if (s === undefined) {
      try { s = lstatSync(path, { bigint: true, throwIfNoEntry: false }) ?? '-'; } catch (err) { s = `!${(err as NodeJS.ErrnoException).code ?? 'ERR'}`; }
      this.stats.set(path, s);
    }
    return s;
  }

  /** WHICH node sits at `path` (its inode and type), whatever is inside it: a folder replaced by
   *  another one or by a link changes it, a file added to it does not. */
  node(path: string): string {
    const s = this.stat(path);
    return typeof s === 'string' ? s : `${s.dev}:${s.ino}:${s.mode >> 12n}`;
  }

  /** The file's own content stamp (an edit, a replace, a chmod). */
  file(path: string): string {
    const s = this.stat(path);
    return typeof s === 'string' ? s : `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  }

  private names(dir: string): string[] | string {
    try { return readdirSync(dir).sort(); } catch (err) { return `!${(err as NodeJS.ErrnoException).code ?? 'ERR'}`; }
  }

  /** The folder and the content stamp of each entry `match` keeps. */
  files(dir: string, match: (name: string) => boolean = () => true): string {
    const names = this.names(dir);
    if (typeof names === 'string') return `${this.node(dir)} ${names}`;
    return [this.node(dir), ...names.filter(match).map((n) => `${n}=${this.file(join(dir, n))}`)].join('\n');
  }

  /** The folder and which entries it holds (their contents not looked at). */
  nodes(dir: string): string {
    const names = this.names(dir);
    if (typeof names === 'string') return `${this.node(dir)} ${names}`;
    return [this.node(dir), ...names.map((n) => `${n}=${this.node(join(dir, n))}`)].join('\n');
  }

  /** {@link files} of every folder directly under `dir`. */
  filesBelow(dir: string): string {
    const names = this.names(dir);
    if (typeof names === 'string') return `${this.node(dir)} ${names}`;
    return [this.node(dir), ...names.map((n) => `${n}/${this.files(join(dir, n))}`)].join('\n');
  }
}
