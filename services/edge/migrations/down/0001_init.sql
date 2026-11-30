-- Down step of migrations/0001_init.sql (run by hand with `wrangler d1 execute dc_edge --file`).
DROP TABLE IF EXISTS salts;
DROP TABLE IF EXISTS counters;
DROP INDEX IF EXISTS rates_expiry;
DROP TABLE IF EXISTS rates;
DROP INDEX IF EXISTS nonces_expiry;
DROP TABLE IF EXISTS nonces;
DROP TABLE IF EXISTS devices;
DROP INDEX IF EXISTS leases_net;
DROP TABLE IF EXISTS leases;
DROP TABLE IF EXISTS macs;
