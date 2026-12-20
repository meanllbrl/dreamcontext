-- Down step of migrations/0002_lease_hosts.sql (run by hand with `wrangler d1 execute dc_edge --file`).
-- Run it only once no lease is left (every Mac's DELETE /v1/lease, or the reaper): App host records
-- are known only through this table, and a base-false lease's leases.record_id holds the sentinel
-- '-', which is not a record id the v1 code could delete.
DROP INDEX IF EXISTS lease_hosts_pool;
DROP INDEX IF EXISTS lease_hosts_slug;
DROP TABLE IF EXISTS lease_hosts;
