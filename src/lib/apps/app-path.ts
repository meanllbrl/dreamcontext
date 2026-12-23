/**
 * The PATH of everything an App starts (build, backend, stdio MCP server): the owner's, plus the
 * folder of a Node that works at the END. A Mac with only the desktop app has no `node` anywhere
 * (it runs on its own bundled one), and an App or a user with their own Node keeps theirs.
 */
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { findTool, isExecutableFile, pathWithDirs, type ToolSearch } from '../tool-finder.js';

const NODE_NAME = process.platform === 'win32' ? 'node.exe' : 'node';

/**
 * The server's own Node (bundled, managed, npm or Windows `runtime\node.exe`). When that file is
 * not called `node` (a distro's `nodejs`) or is gone (a Homebrew upgrade under a long-running
 * server), an installed one is looked for.
 */
export function nodeDir(execPath: string = process.execPath, o: ToolSearch = {}): string | null {
  if (basename(execPath).toLowerCase() === NODE_NAME && isExecutableFile(execPath)) return dirname(execPath);
  const hit = findTool([NODE_NAME], { loginPath: null, ...o });
  return hit ? dirname(hit) : null;
}

export function appPath(base: string): string {
  return pathWithDirs(base, [nodeDir(process.execPath, { path: base })]);
}

const hasNode = (path: string): boolean => path.split(delimiter).some((d) => isAbsolute(d) && isExecutableFile(join(d, NODE_NAME)));

/** Plain words for a command that could not start for want of a program; null = another failure. */
export function missingProgramMessage(command: string, code: number | null, path: string): string | null {
  if (code === 0 || code === null) return null;
  if (/^\s*(node|npm|npx)(\s|$)/.test(command) && !hasNode(path)) {
    return 'Node.js was not found on this computer. Install it from nodejs.org, then quit dreamcontext and open it again.';
  }
  // 127 is the shell's "command not found"; cmd.exe says 9009.
  if (code !== 127 && code !== 9009) return null;
  return `"${command}" needs a program that is not installed on this computer (the log names it). Install it, then quit dreamcontext and open it again.`;
}
