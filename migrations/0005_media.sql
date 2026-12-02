CREATE TABLE IF NOT EXISTS media (
  object_key TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm')),
  size_bytes INTEGER NOT NULL CHECK(size_bytes > 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE posts ADD COLUMN media_key TEXT REFERENCES media(object_key);
CREATE INDEX IF NOT EXISTS posts_media_idx ON posts(media_key);
CREATE TABLE IF NOT EXISTS media_storage (
  id INTEGER PRIMARY KEY CHECK(id=1),
  bytes INTEGER NOT NULL DEFAULT 0 CHECK(bytes >= 0)
);
INSERT OR IGNORE INTO media_storage(id,bytes) VALUES(1,0);
CREATE TABLE IF NOT EXISTS media_operations (
  month TEXT PRIMARY KEY,
  uploads INTEGER NOT NULL DEFAULT 0 CHECK(uploads >= 0)
);

CREATE TABLE IF NOT EXISTS media_daily_reads (
  day TEXT PRIMARY KEY,
  reads INTEGER NOT NULL DEFAULT 0 CHECK(reads >= 0)
);
