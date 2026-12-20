#!/usr/bin/env node
/**
 * Read-only live check of dc-edge after go-live (no secret needed):
 *   1. https://edge.<zone>/v1/health answers 200 {ok:true, hosts:true}  (the Mac offers a fixed address
 *      only then; `hosts` = the build with App hosts is live, the Macs pick it up by themselves)
 *   2. https://<zone>/ serves the apex page naming abuse@<zone>
 *   3. a random never-leased https://<slug>.<zone>/ answers Cloudflare's 530 (park tunnel + wildcard)
 *
 *   node services/edge/scripts/verify-live.mjs [--zone dreamcontext.app]
 * Exit 0 = all three pass.
 */
import { randomBytes } from 'node:crypto';

const i = process.argv.indexOf('--zone');
const zone = i >= 0 ? process.argv[i + 1] : 'dreamcontext.app';
const get = async (url) => {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    return { status: res.status, text: await res.text() };
  } catch (e) {
    return { status: 0, text: e instanceof Error ? e.message : String(e) };
  }
};

const checks = [
  ['edge health', async () => {
    const r = await get(`https://edge.${zone}/v1/health`);
    let ok = false;
    try { const b = JSON.parse(r.text); ok = r.status === 200 && b.ok === true && b.hosts === true; } catch { /* not JSON */ }
    return [ok, `HTTP ${r.status} ${r.text.slice(0, 80)}`];
  }],
  ['apex page', async () => {
    const r = await get(`https://${zone}/`);
    return [r.status === 200 && r.text.includes(`abuse@${zone}`), `HTTP ${r.status}`];
  }],
  ['unleased address parks (530)', async () => {
    // A wildcard made seconds ago may not resolve yet (HTTP 0 = no DNS/TLS): retry for up to 90 s.
    let slug = '', r = { status: 0, text: '' };
    for (let i = 0; i < 10; i++) {
      slug = `golive-${randomBytes(4).toString('hex')}`;
      r = await get(`https://${slug}.${zone}/`);
      if (r.status !== 0) break;
      await new Promise((ok) => setTimeout(ok, 9_000));
    }
    return [r.status === 530, `${slug}: HTTP ${r.status}${r.status === 0 ? ` ${r.text}` : ''}`];
  }],
];

let failed = 0;
for (const [name, run] of checks) {
  const [ok, detail] = await run();
  if (!ok) failed++;
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${detail})\n`);
}
process.exit(failed ? 1 : 0);
