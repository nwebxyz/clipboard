-- Devices: device.v1 DeviceRecord records (packages/proto rule 8). Registered, signed-in devices only.

-- Up Migration
CREATE TABLE devices (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  info jsonb NOT NULL,
  signing_public_key bytea NOT NULL,
  signing_algorithm text NOT NULL,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX devices_user_id_created_at ON devices (user_id, created_at);

-- Down Migration
DROP TABLE devices;
