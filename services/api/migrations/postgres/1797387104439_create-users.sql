-- Users: account.v1 User records (packages/proto rule 8). Signed-in users only.

-- Up Migration
CREATE TABLE users (
  id text PRIMARY KEY,
  tier text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

-- Down Migration
DROP TABLE users;
