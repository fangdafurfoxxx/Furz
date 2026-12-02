PRAGMA foreign_keys = ON;

-- A one-way follow graph, separate from mutual friend requests.
-- This is the foundation for Mastodon-style following and home timelines.
CREATE TABLE IF NOT EXISTS follows (
  follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followed_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (follower_id, followed_id),
  CHECK (follower_id <> followed_id)
);

CREATE INDEX IF NOT EXISTS follows_followed_idx
  ON follows(followed_id, created_at DESC);

CREATE INDEX IF NOT EXISTS follows_follower_idx
  ON follows(follower_id, created_at DESC);
