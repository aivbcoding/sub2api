-- Apply after the invitation schemas. Removing a record from the console must not
-- release a used email/IP binding or let a previously issued code be reused.
CREATE TABLE IF NOT EXISTS registration_invite_deletions (
  invite_id  INTEGER PRIMARY KEY REFERENCES registration_invites(id) ON DELETE CASCADE,
  deleted_at TEXT NOT NULL
);
