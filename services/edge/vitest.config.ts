/**
 * Worker tests: run inside workerd through the Workers Vitest pool. Every `fetch` the Worker makes
 * to the Cloudflare API lands in the fake in test/fake-cf.ts (Miniflare's outbound service), so no
 * test ever reaches Cloudflare. Needs Node >= 22 (wrangler 4 / miniflare).
 */
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { fakeCf } from './test/fake-cf.js';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.toml' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            CF_API_BASE: 'https://fake-cf.test/client/v4',
            CF_API_TOKEN: 'test-token',
            ADMIN_KEY: 'test-admin-key',
            STATS_KEY: 'test-stats-key',
            ZONE_ID: 'zone-test',
            ACCOUNT_ID: 'acct-test',
            MIN_CLIENT_VERSION: '0.41.0',
            // The record path is what most files test; route.test.ts sets ROUTE_KEYS per case.
            ROUTE_KEYS: '',
          },
          outboundService: fakeCf,
        },
      }),
    ],
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/apply-migrations.ts'],
      testTimeout: 20000,
      // One fake Cloudflare state serves every file: files run one after another so a reset in one
      // never lands in another's test.
      fileParallelism: false,
    },
  };
});
