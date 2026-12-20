-- dc_edge v2: every DNS record a lease holds (D11, C1). Down step: migrations/down/0002_lease_hosts.sql.
-- The source of truth for counting the two pools and for deleting a lease's records. `label` is the
-- record's one DNS label (`<slug>` or `<slug>-<key>`), so it is unique across the zone.
CREATE TABLE lease_hosts (
  label TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  record_id TEXT NOT NULL UNIQUE,
  pool TEXT NOT NULL CHECK (pool IN ('base', 'apps')),
  created_at INTEGER NOT NULL
);
CREATE INDEX lease_hosts_slug ON lease_hosts(slug);
CREATE INDEX lease_hosts_pool ON lease_hosts(pool);

-- A lease written before this table holds exactly its base record (leases.record_id).
INSERT INTO lease_hosts (label, slug, lease_id, record_id, pool, created_at)
  SELECT slug, slug, lease_id, record_id, 'base', created_at FROM leases;
