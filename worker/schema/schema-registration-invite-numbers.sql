-- Reusable admin-facing numbers, separate from immutable invitation row IDs.
-- Apply after schema-registration-invite-deletions.sql, before running the new Worker.
CREATE TABLE IF NOT EXISTS registration_invite_numbers (
  number    INTEGER PRIMARY KEY CHECK (number > 0),
  invite_id INTEGER UNIQUE REFERENCES registration_invites(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_registration_invite_numbers_free
  ON registration_invite_numbers(number) WHERE invite_id IS NULL;

-- Keep existing visible numbers; deleted records supply the initial free slots.
-- Once initialized, slots are never removed, so a repeat run cannot invent new numbers.
INSERT INTO registration_invite_numbers (number, invite_id)
SELECT i.id, CASE WHEN d.invite_id IS NULL THEN i.id ELSE NULL END
FROM registration_invites AS i
LEFT JOIN registration_invite_deletions AS d ON d.invite_id = i.id
WHERE NOT EXISTS (SELECT 1 FROM registration_invite_numbers);

-- Both manual and automatic issuance use the same transaction and number pool.
CREATE TRIGGER IF NOT EXISTS trg_registration_invite_assign_number
AFTER INSERT ON registration_invites
BEGIN
  UPDATE registration_invite_numbers SET invite_id = NEW.id
  WHERE number = (SELECT number FROM registration_invite_numbers WHERE invite_id IS NULL ORDER BY number LIMIT 1);

  INSERT INTO registration_invite_numbers (number, invite_id)
  SELECT (SELECT COALESCE(MAX(number), 0) + 1 FROM registration_invite_numbers), NEW.id
  WHERE NOT EXISTS (SELECT 1 FROM registration_invite_numbers WHERE invite_id = NEW.id);
END;

-- Release the display number only. The old invitation row still prevents code reuse.
CREATE TRIGGER IF NOT EXISTS trg_registration_invite_release_number
AFTER INSERT ON registration_invite_deletions
BEGIN
  UPDATE registration_invite_numbers SET invite_id = NULL WHERE invite_id = NEW.invite_id;
END;
