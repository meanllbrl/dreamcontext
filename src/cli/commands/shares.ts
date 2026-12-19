import type { Command } from 'commander';
import chalk from 'chalk';
import { request } from 'node:http';
import { error, info, success } from '../../lib/format.js';
import { serverHint } from './handsfree-mac.js';
import type { EdgeStatus } from '../../lib/shares/edge/contract.js';

/**
 * `dreamcontext shares list|close` — live links from the terminal (plan D8). Shares live inside the
 * desktop app's server, so both subcommands call its `/api/shares` routes on loopback. The list
 * never carries a link, token or password; opening a link (and reading it back) is the owner's own
 * click in the app, never a CLI or agent call.
 */

export interface ShareRow {
  id: string; kind: 'app' | 'board'; vault: string; slug: string; name: string;
  state: string; stage: string | null; error?: string; people: number; password: boolean; ai: boolean; openedAt: string;
  access?: 'view' | 'comment' | 'edit';
  /** A quick link: connected guests' names. A fixed App link: its devices (app-sabit-pwa C7). */
  guests?: Array<string | { chain: string; label: string; lastSeen: string }>;
  /** The App's permanent link (app-sabit-pwa D1); false = a quick link. */
  fixed?: boolean;
  reason?: string;
}

const ACCESS: Record<string, string> = { view: 'view only', comment: 'comment', edit: 'edit' };
/** An app link's two levels (app-link-salt-okur). */
const APP_ACCESS: Record<string, string> = { view: 'view only', edit: 'can use' };
/** A guest name as plain, labelled text (a guest typing the owner's name cannot pass as the owner). */
const guestLabel = (n: string): string => `${[...n.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')].slice(0, 40).join('')} (misafir / guest)`;

export class SharesCliError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export function callShares<T>(method: 'GET' | 'POST', path: string, body?: unknown, home?: string): Promise<T> {
  const hint = serverHint(home);
  if (!hint) return Promise.reject(new SharesCliError('no_app', 'Open the dreamcontext desktop app first: live links run inside it.'));
  const payload = body === undefined ? '' : JSON.stringify(body);
  return new Promise<T>((resolveCall, reject) => {
    const req = request({
      host: '127.0.0.1', port: hint.port, method, path: `/api/shares${path}`,
      headers: { Host: `127.0.0.1:${hint.port}`, ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}) },
      timeout: 30_000,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let parsed: Record<string, unknown> = {};
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* empty */ }
        if ((res.statusCode ?? 500) >= 400) reject(new SharesCliError(String(parsed.error ?? 'failed'), String(parsed.message ?? `HTTP ${res.statusCode}`)));
        else resolveCall(parsed as T);
      });
    });
    req.on('error', (e) => reject(new SharesCliError('no_app', `Could not reach the desktop app: ${e.message}`)));
    req.on('timeout', () => req.destroy(new Error('timed out')));
    if (payload) req.write(payload);
    req.end();
  });
}

const STATE: Record<string, string> = { starting: 'starting', open: 'open', closing: 'closing', broken: 'connection lost', closed: 'closed (link kept)' };
const REASON: Record<string, string> = {
  edge_unreachable: 'dreamcontext.app unreachable, retrying',
  edge_full: 'dreamcontext.app is full, retrying; the link stays the same',
  no_fixed_address: 'quick link: this Mac has no permanent address',
  host_cap: 'quick link: past the allowance (this Mac\'s live App addresses are all held by open shares)',
  edge_outdated: 'dreamcontext.app has no permanent App links yet (edge redeploy pending)',
};
const SHARE_ID_RE = /^[A-Za-z0-9]{1,32}$/;

/** One line per share: what, state, people, password yes/no. Never a link. */
export function formatShareRow(s: ShareRow): string {
  const what = `${s.kind === 'app' ? 'app' : 'board'} ${s.name} (${s.vault}/${s.slug})${s.fixed ? ' permanent' : ''}`;
  const names = (s.guests ?? []).filter((g): g is string => typeof g === 'string');
  const devices = (s.guests ?? []).filter((g): g is { chain: string; label: string; lastSeen: string } => typeof g === 'object' && g !== null);
  const state = s.state === 'starting' && s.stage ? `starting: ${s.stage}` : (STATE[s.state] ?? s.state);
  const extra = [
    s.access ? (s.kind === 'app' ? APP_ACCESS[s.access] : ACCESS[s.access]) ?? s.access : null,
    s.state === 'open' ? `${s.people} connected` : null,
    s.state === 'open' && names.length ? names.map(guestLabel).join(', ') : null,
    s.fixed ? `${devices.length} device${devices.length === 1 ? '' : 's'}` : null,
    s.password ? 'password' : 'no password',
    s.ai ? 'AI on' : null,
    s.error ? `error: ${s.error}` : null,
    // A quick link opened while the pool is full is never retried into a fixed one: say so.
    s.reason === 'edge_full' && !s.fixed ? 'quick link: dreamcontext.app is full'
      : s.reason === 'edge_outdated' && !s.fixed ? 'quick link: dreamcontext.app has no permanent App links yet'
        : s.reason ? REASON[s.reason] ?? s.reason : null,
  ].filter(Boolean).join(', ');
  return `${chalk.bold(s.id)}  ${what}  [${state}]  ${extra}`;
}

/** D10: connecting is the owner's click in the share sheet; the CLI never takes a token. */
export const EDGE_CONNECT_REFUSAL = 'Bağlantı uygulamadaki paylaşım penceresinden yapılır. / Connect from the share sheet in the app.';

/** The edge status as lines: never the token, account id or namespace id (C1-WIRE). */
export function formatEdgeStatus(s: EdgeStatus): string[] {
  if (!s.connected) return ['Cloudflare: not connected (connect from the share sheet in the app).'];
  return [
    `Cloudflare: connected${s.account ? ` to ${s.account.name}` : ''}${s.address ? `, ${s.address}` : ''}${s.version ? `, Worker ${s.version}` : ''}`,
    `Agent guard: ${s.protected ? 'in place' : `MISSING${s.unprotected?.length ? ` (cannot read: ${s.unprotected.join(', ')})` : ''}`}`,
    `KV writes today (${s.usage.day}): ${s.usage.writes} of 1000`,
    ...(s.lastError ? [`Last error: ${s.lastError}`] : []),
    ...s.pendingRevokes.map((p) => `Copy not deleted yet: ${p.board} (since ${new Date(p.since).toISOString()})`),
  ];
}

export function registerSharesCommand(program: Command): void {
  const shares = program
    .command('shares')
    .description('Live links (an app on its permanent address, or a whiteboard over its own tunnel): list, close and renew them. Opening one is the owner\'s click in the app');

  shares
    .command('list')
    .description('List live links: what is shared, the guests\' level, state, people connected (named guests labelled), password yes/no (never the link)')
    .option('--json', 'JSON output')
    .action(async (opts: { json?: boolean }) => {
      try {
        const out = await callShares<{ shares: ShareRow[] }>('GET', '');
        if (opts.json) { console.log(JSON.stringify(out.shares, null, 2)); return; }
        if (!out.shares.length) { info('No live links.'); return; }
        for (const s of out.shares) console.log(formatShareRow(s));
      } catch (e) {
        error((e as Error).message);
        process.exitCode = 1;
      }
    });

  shares
    .command('close')
    .description('Close a live link now (its guests see "Bu paylaşım kapandı"); `all` closes every one')
    .argument('<id>', 'The share id from `shares list`, or `all`')
    .action(async (id: string) => {
      try {
        if (!SHARE_ID_RE.test(id)) throw new SharesCliError('bad_id', 'Give a share id from `dreamcontext shares list`.');
        await callShares('POST', `/${id}/close`, { via: 'cli' });
        success(id === 'all' ? 'Every live link is closed.' : `Live link ${id} is closed.`);
      } catch (e) {
        error((e as Error).message);
        process.exitCode = 1;
      }
    });

  shares
    .command('renew')
    .description('"Linki yenile" for a permanent App link: a new link, every guest device out (the password stays). The new link is shown only in the app')
    .argument('<id>', 'The share id from `shares list`')
    .action(async (id: string) => {
      try {
        if (!SHARE_ID_RE.test(id) || id === 'all') throw new SharesCliError('bad_id', 'Give a share id from `dreamcontext shares list`.');
        await callShares('POST', `/${id}/renew`, {});
        success(`Live link ${id} has a new link; every guest device is out. Copy the new link from the share sheet in the app.`);
      } catch (e) {
        error(e instanceof SharesCliError && e.code === 'not_fixed' ? 'Only a permanent App link can be renewed; a quick link is new at every open.' : (e as Error).message);
        process.exitCode = 1;
      }
    });

  const edge = shares
    .command('edge')
    .description('The board copy on your Cloudflare account that a link shows while the Mac sleeps: status and disconnect (connect is in the app)');

  edge
    .command('status')
    .description('Connected or not, the account name and address, the agent guard, today\'s KV writes (never the key)')
    .option('--json', 'JSON output')
    .action(async (opts: { json?: boolean }) => {
      try {
        const s = await callShares<EdgeStatus>('GET', '/edge');
        if (opts.json) { console.log(JSON.stringify(s, null, 2)); return; }
        for (const line of formatEdgeStatus(s)) console.log(line);
      } catch (e) {
        error((e as Error).message);
        process.exitCode = 1;
      }
    });

  edge
    .command('disconnect')
    .description('Delete this Mac\'s copies from Cloudflare and the saved key (refused while a copy-backed link is open)')
    .action(async () => {
      try {
        await callShares('POST', '/edge/disconnect', {});
        success('Cloudflare is disconnected: the copies and the saved key are deleted. Revoke the key on Cloudflare\'s token page too.');
      } catch (e) {
        error(e instanceof SharesCliError && e.code === 'open_copies' ? 'Açık link varken kesilemez; önce linkleri kapat. / Close the open links first.' : (e as Error).message);
        process.exitCode = 1;
      }
    });

  edge
    .command('connect')
    .description('Not here: connecting is your click in the app\'s share sheet')
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .action(() => {
      error(EDGE_CONNECT_REFUSAL);
      process.exitCode = 2;
    });
}
