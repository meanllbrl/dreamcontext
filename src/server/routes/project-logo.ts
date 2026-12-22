import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { findContainedVaultLogo } from '../../lib/vault-logo.js';
import { sendError } from '../middleware.js';

/**
 * GET /api/project-logo — the REQUEST project's own logo (`?vault=`, resolved by the vault gate),
 * for the phone's `<img>`. `/api/launcher/logo` reads any registered project and stays off the
 * phone; this one reads only the project the gate let the request name.
 */
export async function handleProjectLogo(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const logo = findContainedVaultLogo(contextRoot);
    if (!logo) {
      sendError(res, 404, 'no_logo', 'This project has no logo.');
      return;
    }
    const bytes = readFileSync(logo.path);
    const stamped = new URL(req.url ?? '', 'http://localhost').searchParams.has('ts');
    res.writeHead(200, {
      'Content-Type': logo.mime,
      'Content-Length': bytes.length,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      // `ts` is the file's mtime: a replaced logo gets a new URL, so a stamped one is kept.
      'Cache-Control': stamped ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    });
    res.end(bytes);
  } catch {
    sendError(res, 404, 'no_logo', 'This project has no logo.');
  }
}
