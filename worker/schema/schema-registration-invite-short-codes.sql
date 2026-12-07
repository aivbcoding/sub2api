-- Apply after schema-registration-invites.sql. Existing codes and bindings stay untouched.
-- A random seed lets the server restore a short code with its private key without storing the code itself.
CREATE TABLE IF NOT EXISTS registration_invite_short_codes (
  code_hash TEXT PRIMARY KEY NOT NULL REFERENCES registration_invites(code_hash) ON DELETE CASCADE,
  seed TEXT NOT NULL CHECK (length(seed) = 32),
  key_id TEXT NOT NULL CHECK (length(key_id) = 64)
);

-- Never issue the same visible code under a different key if configuration drifts.
CREATE TRIGGER IF NOT EXISTS trg_registration_invite_key_stability
BEFORE INSERT ON registration_invite_short_codes
WHEN NEW.key_id <> (SELECT key_id FROM registration_invite_short_codes LIMIT 1)
BEGIN
  SELECT RAISE(ABORT, 'Registration invite key changed');
END;

-- Short codes have fewer possibilities. Count attempts across all entries for the same network.
CREATE TABLE IF NOT EXISTS registration_invite_attempts (
  client_key TEXT PRIMARY KEY NOT NULL,
  window_id INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts > 0)
);
CREATE INDEX IF NOT EXISTS idx_registration_invite_attempts_window
  ON registration_invite_attempts(window_id);
