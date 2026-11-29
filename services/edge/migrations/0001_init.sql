-- dc_edge v1: registry, leases, device key lists, nonces, counters and rate windows.
-- Down step: migrations/down/0001_init.sql. No IP, body, token or tunnel secret is ever stored.

-- One row per slug, forever: a released or banned slug stays (tombstone), so it is never issued again.
CREATE TABLE macs (
  slug TEXT PRIMARY KEY,
  pub TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'banned')),
  created_at INTEGER NOT NULL,
  client_version TEXT
);

-- At most one live lease per slug. `net` is a day-salted hash of the client /24 (IPv4) or /48 (IPv6).
CREATE TABLE leases (
  slug TEXT PRIMARY KEY REFERENCES macs(slug),
  lease_id TEXT NOT NULL UNIQUE,
  tunnel_id TEXT NOT NULL UNIQUE,
  record_id TEXT NOT NULL,
  net TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  zero_seen_at INTEGER
);
CREATE INDEX leases_net ON leases(net);

-- The published wake keys of a slug's kept devices (public JWKs only).
CREATE TABLE devices (
  slug TEXT PRIMARY KEY REFERENCES macs(slug),
  v INTEGER NOT NULL,
  keys TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Every signed call's nonce (Mac calls and wakes), until it can no longer pass the clock check.
CREATE TABLE nonces (
  nonce TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX nonces_expiry ON nonces(expires_at);

-- Rate windows: key (a hashed client, a slug, or 'global'), window id, count.
CREATE TABLE rates (
  k TEXT NOT NULL,
  w TEXT NOT NULL,
  n INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (k, w)
);
CREATE INDEX rates_expiry ON rates(expires_at);

-- Alerting counters: per code per UTC day (no IP, body or token).
CREATE TABLE counters (
  code TEXT NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (code, day)
);

-- The per-day salt every client hash uses (random, never leaves D1).
CREATE TABLE salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);
