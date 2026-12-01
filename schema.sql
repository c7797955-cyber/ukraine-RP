CREATE TABLE IF NOT EXISTS factions(
  id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL, logo TEXT DEFAULT '',
  balance BIGINT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now());
INSERT INTO factions(name) VALUES ('Національна поліція'),('Медицина'),('Міська адміністрація'),('Служба порятунку') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS players(
  id SERIAL PRIMARY KEY, username TEXT NOT NULL, pass_hash TEXT NOT NULL,
  cash BIGINT NOT NULL DEFAULT 5000 CHECK(cash>=0),
  coins BIGINT NOT NULL DEFAULT 0 CHECK(coins>=0),
  role TEXT NOT NULL DEFAULT 'player',
  faction_id INT REFERENCES factions(id) ON DELETE SET NULL, faction_rank INT DEFAULT 0,
  x REAL DEFAULT 0, y REAL DEFAULT 0, z REAL DEFAULT 10, ry REAL DEFAULT 0,
  playtime INT DEFAULT 0, banned_until TIMESTAMPTZ, muted_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS players_name ON players(lower(username));
CREATE TABLE IF NOT EXISTS economy_log(
  id BIGSERIAL PRIMARY KEY, admin_id INT, target_id INT, currency TEXT, mode TEXT,
  amount BIGINT, balance_after BIGINT, reason TEXT, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS admin_log(
  id BIGSERIAL PRIMARY KEY, admin_id INT, action TEXT, target TEXT, details TEXT,
  created_at TIMESTAMPTZ DEFAULT now());
