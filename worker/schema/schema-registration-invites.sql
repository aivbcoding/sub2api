-- Registration invitations. Safe to run repeatedly after the base schema.
CREATE TABLE IF NOT EXISTS registration_invites (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  code_hash    TEXT NOT NULL UNIQUE,
  code_hint    TEXT NOT NULL,
  email        TEXT COLLATE NOCASE,
  ip_address   TEXT,
  note         TEXT NOT NULL DEFAULT '',
  wechat_owner TEXT,
  wechat_seed  TEXT,
  claim_id     TEXT UNIQUE,
  used_at      TEXT,
  revoked_at   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  CHECK ((email IS NULL) = (ip_address IS NULL)),
  CHECK ((wechat_owner IS NULL) = (wechat_seed IS NULL)),
  CHECK ((claim_id IS NULL) = (used_at IS NULL)),
  CHECK (used_at IS NULL OR (email IS NOT NULL AND revoked_at IS NULL))
);

-- Consume permanently once used. Revoking an unused code releases its pre-bound pair.
CREATE UNIQUE INDEX IF NOT EXISTS idx_registration_invites_email_live
  ON registration_invites(email) WHERE email IS NOT NULL AND revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_registration_invites_ip_live
  ON registration_invites(ip_address) WHERE ip_address IS NOT NULL AND revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_registration_invites_wechat_live
  ON registration_invites(wechat_owner) WHERE wechat_owner IS NOT NULL AND revoked_at IS NULL;
