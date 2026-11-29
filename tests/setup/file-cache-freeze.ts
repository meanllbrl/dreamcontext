// The live-data file cache (src/lib/live-data/file-cache.ts) shares what it keeps between callers,
// and no caller may change it. Under the suite every kept value is deep-frozen, so a caller that
// mutates one throws in its own tests instead of corrupting the next reader in production.
process.env.DC_FILE_CACHE_FREEZE = '1';
